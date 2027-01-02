// apps/ui/src/stores/management-chat.ts
// The Менеджмент assistant, browser side: one transcript per scoped workspace, one turn
// through the local api, and the executor that applies the model's validated actions.
//
// The transcript is keyed by WORKSPACE and not by project because every subject of this
// conversation already is: the register the assistant talks about (`workspace_risks`), the
// membership that decides who may read it (`workspace_members`), and the repositories it
// greps (every project of the workspace) all belong to the group. A per-project transcript
// was narrower than every subject in it — the operator had to re-ask one team's question
// once per project to hear about the team.
//
// Three properties of this file are the product, not implementation detail:
//
//   1. it runs through `omp` (api.managementChat → apps/api/src/management), so a turn here
//      is debited to the same provider plan every agent is debited to — the composer says so
//      out loud, and this store is why that sentence is true;
//   2. a refusal states the reason recorded in the section table (@kermanych/core
//      `MANAGEMENT_SECTIONS.limitation`) and NEVER a sentence the model supplied. A model
//      that would rather be agreeable invents a plausible limitation, and an invented reason
//      is worse than no answer at all;
//   3. the WRITING actions execute in the BROWSER, under the user's own Supabase JWT — so
//      RLS, not trust in the model, decides what a given member may change. The Risk
//      Registry branch in `run()` below calls `useRisks().create(workspaceId, …)`; the
//      Release Notes branch hands `useReleaseNotes().generate(…)` a job and that store does
//      the writing. The api deliberately holds no write path of its own and no cloud
//      credentials for either table. The trackers are the one exception, and not cloud tables:
//      Jira and Plane writes are signed with the operator's personal token, which lives in this
//      machine's local registry and never reaches the browser, so the api's tracker tools make
//      them during the turn and the reply reports each one in `trackerChanges`.
//
// Two sections say `read_write` in @kermanych/core, so four actions reach something:
// `risk.create` / `risk.update` write a row, and `release.notes` STARTS a generation — the
// local api writes the document from git history (it is the only party that can: the commits
// and omp are on THIS machine) and stores/release-notes.ts lands it in the workspace. That
// run is a job of that store, not of this turn: it outlives the chat, reports its own
// outcome and can be retried, so this store only records that it started one. Every other
// section can only be answered with `unsupported`, and its refusal quotes the section table.
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { findMemberByName, findProjectByName, findRiskByCode, refusalText } from './management-actions';
import { renderTicketDescription } from '@kermanych/core';
import type {
  ChatHistoryTurn,
  ManagementAction,
  ManagementBoard,
  ManagementCapacity,
  ManagementChatAsk,
  ManagementHome,
  ManagementJiraBoard,
  ManagementPlaneBoard,
  ManagementMember,
  ManagementDocs,
  ManagementReleaseNotes,
  ManagementRiskExport,
  ManagementRiskRow,
  ManagementTicketAssign,
  ManagementTicketCreate,
  ManagementWorkspaceProject,
} from '@kermanych/core';
import type { AttachedFile } from '../lib/files';
import { globalTr } from '../boot/i18n';
import { localizeNotice, localizeRejection } from '../lib/i18n-coded';
import { trackFeature } from '../lib/telemetry';
import { locale } from '../lib/locale';
import { api } from '../lib/api';
import { markRestart, transcriptHistory } from '../lib/chat-restart';
import { StreamedAnswer, type AssistantStep, type AssistantTurnEntry } from '../lib/streamed-answer';
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import { handleOf, resolveAssignee as assigneeOf } from '../lib/members';
import { boardDigest, findCardByRef } from '../lib/board-digest';
import { canAssignTask } from '../lib/tasks-view';
import { quickTaskInsert } from '../lib/task-editor';
import {
  capacityDigest,
  capacityReport,
  digestRange,
  todayIso,
  type CapacityIssue,
  type CapacityRange,
  type CapacityWorklog,
} from '../lib/capacity';
import { pickTrackerSource, trackerSourceKey, type TrackerKind } from '../lib/tracker-source';
import { readCapacityPrefs } from '../lib/capacity-prefs';
import { readLayout, visibleTiles } from '../lib/dashboard';
import { useHomeTodo } from './home-todo';
import { homeDigest, todayTaskGroups } from '../lib/home-digest';
import { todoPlainText } from '../lib/home-todo';
import { useBoard } from './board';
import { useJira } from './jira';
import { usePlane } from './plane';
import { useOrchestrator } from './orchestrator';
import { useProjects } from './projects';
import { useReleaseNotes } from './release-notes';
import { useRisks } from './risks';
import { useProjectDocs } from './project-docs';
import { useAuth } from './auth';
import { sortRisks } from '../lib/risk';
import type { RiskExportContext } from '../lib/risk-export';
import { saveRiskRegister } from '../lib/export-file';
import type { Task, WorkspaceRisk } from '@kermanych/cloud';
import { getDocIndexState, searchProjectDocs } from '@kermanych/cloud';

// One line of the conversation. `result` is neither the user's words nor the model's: it is
// what the APP did (or refused to do) about them, which is why it is a third kind with its
// own level rather than an assistant turn with a prefix — the operator must be able to tell
// «я створив ризик» from «ризик створено» at a glance.
export type MgmtChatEntry =
  // `files` is what travelled with the words — name always, data URL for images so the
  // bubble can echo the thumbnail. The payloads themselves are not kept on the entry: a
  // transcript holding megabytes of base64 per turn would bloat every deep watch of it.
  // `docs`: asked in «Проєктна документація», see `historyFor`.
  | { kind: 'user'; id: string; at: number; text: string; files?: MgmtEntryFile[]; docs?: true }
  // Grows while the answer streams (lib/streamed-answer.ts).
  | AssistantTurnEntry
  | { kind: 'result'; id: string; at: number; level: 'info' | 'warn' | 'error'; text: string };

export type MgmtEntryFile = { name: string; url?: string };

export type MgmtResultLevel = Extract<MgmtChatEntry, { kind: 'result' }>['level'];

const DOCS_SECTION = 'management-docs';

// Same shape the api keys its omp children by: one conversation per scoped workspace.
function conversationId(workspaceId: string): string {
  return `management:${workspaceId}`;
}

// The toast store's id idiom — monotonic enough for a `:key` and unique enough for two
// entries appended in the same millisecond.
function entryId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// This store runs outside a component, so it localizes a reply's notices through the global
// i18n adapter (`globalTr`) rather than `useI18n()`. Notices become static `result` lines
// the moment they land — like every other line this transcript keeps — so they render in the
// locale that was active when the turn answered, which is the locale the operator asked in.

export const useManagementChat = defineStore('management-chat', () => {
  const store = useOrchestrator();
  const projects = useProjects();
  // The register the write actions land in — and the same store the Risk Registry screen
  // renders, so a risk the assistant files appears on that screen without a refetch.
  const risks = useRisks();
  // The note store the release action lands in — and the same store the Release Notes screen
  // renders, so a note the assistant generated is in that list without a refetch.
  const releaseNotes = useReleaseNotes();
  // The board the native ticket lands on — and the same store «Дошка» renders, so a card the
  // assistant filed is on that screen without a refetch.
  const board = useBoard();
  // The Jira mirror: read for which boards exist and whether this machine may write to them,
  // for the capacity and home digests, and reloaded after a turn whose tools wrote to Jira.
  const jira = useJira();
  // The Plane mirror: jira's twin for which projects exist and whether this machine may write
  // to them, and reloaded after a turn whose tools wrote to Plane.
  const plane = usePlane();
  // The Action List tile's list — the same reactive copy HomeTodoWidget renders, so a change
  // the assistant makes is on the dashboard before its notice prints.
  const homeTodo = useHomeTodo();
  // The Проєктна документація screen's selection: which project a docs question is about,
  // and the openFile() a citation click routes through.
  const docsStore = useProjectDocs();
  // The browser Supabase client for documentation retrieval (index state + the docs-rag
  // Edge Function). Retrieval runs under the operator's own JWT, so RLS scopes it.
  const auth = useAuth();

  // Keyed by workspace id, because the conversation id is `management:<workspaceId>`: picking
  // another workspace in the sidebar switches the conversation the api talks to, so it has to
  // switch the conversation on screen too. Keeping one flat list would show the operator a
  // transcript the model no longer has.
  const byWorkspace = ref<Record<string, MgmtChatEntry[]>>({});
  const busy = ref(false);
  // The streamed turn (docs/specs/2026-11-15-faster-assistant-answers.md, decisions 4–6): the
  // tool the model is running, and whether prose has arrived since — the «Думаю…» line shows
  // the step, and steps aside while the answer is being written. `turnWorkspace` is whose
  // conversation the running turn belongs to, which «Зупинити» names.
  const step = ref<AssistantStep | undefined>(undefined);
  const writing = ref(false);
  let turnWorkspace: string | undefined;
  // «Новий чат» in flight: the composer stays locked until the api has dropped the old
  // conversation, or the next question would land in the memory being cleared. Separate from
  // `busy`, which also drives the «Думає…» line — nothing is thinking during a reset.
  const resetting = ref(false);

  const entries = computed<MgmtChatEntry[]>(() => {
    const id = store.selectedWorkspaceId;
    return (id ? byWorkspace.value[id] : undefined) ?? [];
  });

  const hasConversation = computed(() => entries.value.length > 0);

  function push(workspaceId: string, entry: MgmtChatEntry): void {
    const list = byWorkspace.value[workspaceId];
    if (list) list.push(entry);
    else byWorkspace.value[workspaceId] = [entry];
  }

  // The stored (reactive) copy, which a streaming answer keeps writing to.
  function appendAnswer(workspaceId: string, entry: AssistantTurnEntry): AssistantTurnEntry {
    push(workspaceId, entry);
    const list = byWorkspace.value[workspaceId]!;
    return list[list.length - 1] as AssistantTurnEntry;
  }

  // The last turns the assistant of this section has heard. The api answers documentation from
  // its own child (management-chat.service.ts `childKey`), so one transcript holds two
  // conversations: each is sent only its own turns, or the first documentation question would
  // read as a restart. An answer belongs to the message above it.
  function historyFor(workspaceId: string, section: string): ChatHistoryTurn[] {
    const docs = section === DOCS_SECTION;
    let inDocs = false;
    return transcriptHistory(
      (byWorkspace.value[workspaceId] ?? []).filter((e) => {
        if (e.kind === 'user') inDocs = e.docs === true;
        return inDocs === docs;
      }),
    );
  }

  function result(workspaceId: string, level: MgmtResultLevel, text: string): void {
    push(workspaceId, { kind: 'result', id: entryId(), at: Date.now(), level, text });
  }

  // The conversations belong to the account that wrote them (docs/specs/2026-12-31-clear-chats-on-account-switch.md):
  // a sign-out or another user empties them all, a refreshed token of the same user does not. What
  // was in flight goes on without this store: the composer is free for whoever signs in next.
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      byWorkspace.value = {};
      busy.value = false;
      turnWorkspace = undefined;
      step.value = undefined;
      writing.value = false;
      resetting.value = false;
    },
    // No gap in which a late answer could still pass for the new account's.
    { flush: 'sync' },
  );

  // For work that awaits: taken when it starts. Its lines are dropped, and `current()` turns
  // false, once the account that started it is gone.
  function forAccount() {
    const mine = account;
    const current = (): boolean => mine === account;
    return {
      current,
      result: (...line: Parameters<typeof result>): void => {
        if (current()) result(...line);
      },
    };
  }

  // Requirement 3: the assistant carries every repository of the scoped workspace, not just
  // the screen in front of the operator. Only the id and the cloud row's git remote travel —
  // the api joins them against its own local registry for the on-disk path, so the prompt
  // cannot be talked into naming a directory nobody bound.
  //
  // There is no single-project fallback, because at workspace scope that case cannot arrive:
  // a local-only project resolves to NO workspace, and the shell then refuses to render the
  // chat at all. An empty array is a legitimate answer — a workspace that owns no projects
  // yet — and the api handles it.
  function workspaceProjects(workspaceId: string): ManagementWorkspaceProject[] {
    return projects.projects
      .filter((p) => p.workspaceId === workspaceId)
      .map((p) => ({ id: p.id, ...(p.gitRemoteUrl ? { gitRemoteUrl: p.gitRemoteUrl } : {}) }));
  }

  // The register as the assistant is shown it. Read from the SAME store the Risk Registry
  // screen renders, so the list in the prompt is the list on screen — including the row the
  // assistant filed one turn ago, which is how it learns the code Postgres minted. Empty for a
  // developer, who may not open the register: the assistant must not read it out to them
  // (RLS returns no rows to them anyway, so this is the same answer without the query).
  function riskDigest(workspaceId: string): ManagementRiskRow[] {
    if (!projects.canManageWorkspace(workspaceId)) return [];
    return (risks.byWorkspace[workspaceId] ?? []).map((r) => ({
      code: r.code,
      kind: r.kind,
      category: r.category,
      event: r.event,
      probability: r.probability,
      impact: r.impact,
      response: r.response,
      status: r.status,
    }));
  }

  // The one action that is not a database write. A release note is GENERATED by the local
  // api — git history of the bound repo plus its own one-shot omp child, neither of which
  // exists in the browser — and only then stored in the workspace under the operator's own
  // JWT. Neither half is done here: ./release-notes.ts owns the run as a JOB, and this is
  // the second way to start one — the form on ManagementReleasesPage is the first, and it
  // hands `generate` exactly the same job.
  //
  // Deliberately NOT awaited. That store's whole point is that a generation outlives the
  // screen that asked for it: it keeps the in-flight row, announces its own outcome with a
  // toast that finds the operator wherever they walked to, and keeps a retryable row with
  // the reason if it failed. Awaiting here would hold the chat busy for a minute and put the
  // operator back in front of a surface they no longer need to watch — the exact wait that
  // design removed. So the line below is the app's account of what it DID, which is start a
  // generation; the outcome is the job's to report.
  function startReleaseNotes(workspaceId: string, action: ManagementReleaseNotes): void {
    const rows = projects.projects.filter((p) => p.workspaceId === workspaceId);
    const project = findProjectByName(rows, action.project);
    if (!project) {
      // The names it could have meant, so the operator answers in one message instead of
      // guessing which list the assistant was reading.
      const known = rows.map((p) => p.name).join(', ');
      result(
        workspaceId,
        'warn',
        globalTr.t('management.chat.releaseNotesNoProject', { project: action.project }) +
          (known ? globalTr.t('management.chat.releaseNotesKnownProjects', { known }) : ''),
      );
      return;
    }
    void releaseNotes.generate({
      workspaceId,
      // What only the cloud knows travels from here; the api resolves the project id against
      // its own registry for the path. Paths never leave a client.
      workspaceName: projects.workspaceById.get(workspaceId)?.name ?? '',
      // The chat names one project; the form is where several are picked.
      sources: [{ projectId: project.id, projectName: project.name, branch: action.branch }],
      rangeFrom: action.rangeFrom,
      rangeTo: action.rangeTo,
      groupBy: action.groupBy ?? 'topic',
    });
    result(
      workspaceId,
      'info',
      globalTr.t('management.chat.releaseNotesStarted', {
        project: project.name,
        branch: action.branch,
        from: action.rangeFrom,
        to: action.rangeTo,
      }),
    );
  }

  // The register as a file — the Risk Registry's Export dialog, asked for in words. Built from
  // the register this store already holds (the rows the screen renders) by the same
  // `saveRiskRegister` the dialog calls, so the chat's file is the button's file. Rows come in
  // the screen's default order, by exposure: the chat has no table sort of its own to follow.
  //
  // A named code the register does not hold refuses the WHOLE export — the rule an unknown
  // assignee follows for a ticket. A file quietly missing a row the operator asked for gets
  // forwarded as if it were complete, and nobody reads a file back against the request.
  async function exportRegister(workspaceId: string, action: ManagementRiskExport): Promise<void> {
    const { result } = forAccount();
    const register = sortRisks(risks.byWorkspace[workspaceId] ?? [], 'exposure');
    let rows: WorkspaceRisk[] = register;
    if (action.codes) {
      const picked = new Set<string>();
      const missing: string[] = [];
      for (const code of action.codes) {
        const row = findRiskByCode(register, code);
        if (row) picked.add(row.id);
        else missing.push(code);
      }
      if (missing.length) {
        result(workspaceId, 'warn', globalTr.t('management.chat.riskExportNotFound', { codes: missing.join(', ') }));
        return;
      }
      rows = register.filter((r) => picked.has(r.id));
    }
    if (!rows.length) {
      result(workspaceId, 'warn', globalTr.t('management.chat.riskExportEmpty'));
      return;
    }
    const roster = projects.members[workspaceId] ?? [];
    const ctx: RiskExportContext = {
      t: (key, named) => globalTr.t(key, named),
      // The Risk Registry screen's own owner label (ManagementRisksPage `memberOptions`), so
      // an owner reads the same in this file as in the one the button makes.
      memberName: (id) => {
        const m = roster.find((x) => x.userId === id);
        return m?.profile?.displayName ?? m?.profile?.githubUsername ?? id;
      },
      workspaceName: projects.workspaceById.get(workspaceId)?.name ?? '',
      scope: action.codes ? 'selected' : 'all',
      nowMs: Date.now(),
    };
    try {
      const saved = await saveRiskRegister(rows, ctx, action.format);
      result(
        workspaceId,
        'info',
        saved.via === 'print'
          ? globalTr.t('management.chat.riskExportPrinting', { n: rows.length }, rows.length)
          : globalTr.t('management.chat.riskExportSaved', { n: rows.length, file: saved.fileName }, rows.length),
      );
    } catch (e) {
      result(workspaceId, 'error', globalTr.t('management.risks.export.failed', { error: errorText(e) }));
    }
  }

  // The roster as the assistant is shown it, and the list `findMemberByName` resolves an
  // assignee against one moment later. Read from the SAME store the Risk Registry screen
  // renders its owner pickers from, so the names in the prompt are the names on screen.
  function memberDigest(workspaceId: string): ManagementMember[] {
    return (projects.members[workspaceId] ?? []).map((m) => ({ name: handleOf(m), role: m.role }));
  }

  // The cards the board store holds for this workspace. It follows the SELECTED workspace, which
  // the operator may have switched while a turn ran: then it holds none of this one's.
  function boardCards(workspaceId: string): Task[] {
    const ids = new Set(projects.projects.filter((p) => p.workspaceId === workspaceId).map((p) => p.id));
    return board.tasks.filter((t) => ids.has(t.projectId));
  }

  // The own board as the assistant is shown it, from the store «Дошка» renders. Undefined when it
  // was not read — no page has answered (`total`), or the store has moved to another workspace —
  // because an unread board sent as an empty one is «у вас немає задач».
  function boardDigestFor(workspaceId: string): ManagementBoard | undefined {
    if (board.total === undefined || store.selectedWorkspaceId !== workspaceId) return undefined;
    const names = new Map(projects.projects.map((p) => [p.id, p.name]));
    const roster = projects.members[workspaceId] ?? [];
    return boardDigest(boardCards(workspaceId), {
      projectName: (id) => names.get(id) ?? '',
      assigneeName: (t) => assigneeOf(t.assigneeId, roster)?.name ?? '',
      older: board.hasMore,
    });
  }

  // The workspace's Jira boards, or nothing — the only thing that tells the model the second
  // board exists. `canWrite` is the token on THIS machine: a member who can SEE the mirror
  // but has no personal token cannot write anything to Jira, because every Jira write is
  // signed with the acting user's own credentials, and an assistant that offered a ticket
  // there would be promising something the api's Jira tools refuse one call later. Nothing
  // else about a board travels: the assistant reads issues, assignees and options live
  // through those tools, so a snapshot taken here would only be a stale second copy.
  async function jiraDigest(): Promise<ManagementJiraBoard[]> {
    const boards = jira.integrations;
    if (!boards.length) return [];
    // canWrite = «does this machine hold a token for the board's site». The ACTIVE board's is
    // the store's own flag (already probed); the OTHER boards need a local registry read per
    // unique site — cheap, and usually one call because boards often share a site. Both
    // degrade to false on failure.
    const others = boards.filter((b) => b.id !== jira.activeId);
    const present: Record<string, boolean> = {};
    await Promise.all(
      [...new Set(others.map((b) => b.siteUrl))].map(async (s) => {
        try {
          present[s] = (await api.jiraTokenStatus(s)).present;
        } catch {
          present[s] = false;
        }
      }),
    );
    return boards.map((b) => ({
      projectKey: b.projectKey,
      boardName: b.boardName,
      canWrite: b.id === jira.activeId ? jira.tokenPresent : (present[b.siteUrl] ?? false),
    }));
  }

  // The workspace's Plane projects, or nothing — jiraDigest's twin, for its reasons. A Plane
  // token is keyed by the Plane address AND the Plane workspace slug, so `canWrite` is answered
  // per pair: the ACTIVE project's is the store's own (already probed) flag, the others' a
  // local registry read per unique pair — usually one, because projects share a workspace.
  async function planeDigest(): Promise<ManagementPlaneBoard[]> {
    const rows = plane.integrations;
    if (!rows.length) return [];
    const pair = (p: { siteUrl: string; workspaceSlug: string }) => `${p.siteUrl}\n${p.workspaceSlug}`;
    const others = new Map(rows.filter((p) => p.id !== plane.activeId).map((p) => [pair(p), p]));
    const present: Record<string, boolean> = {};
    await Promise.all(
      [...others.entries()].map(async ([key, p]) => {
        try {
          present[key] = (await api.planeTokenStatus(p.siteUrl, p.workspaceSlug)).present;
        } catch {
          present[key] = false;
        }
      }),
    );
    return rows.map((p) => ({
      projectIdentifier: p.projectIdentifier,
      projectName: p.projectName,
      siteUrl: p.siteUrl,
      workspaceSlug: p.workspaceSlug,
      canWrite: p.id === plane.activeId ? plane.tokenPresent : (present[pair(p)] ?? false),
    }));
  }

  // The tracker the capacity and home digests read: the same pick the Team Capacity screen and
  // the Home tiles show for this workspace (lib/tracker-source.ts), so the assistant quotes the
  // numbers the operator is looking at. Undefined when neither Jira nor Plane is connected.
  function digestSource(
    workspaceId: string,
  ): { issues: readonly CapacityIssue[]; fetchWorklogs: (r: CapacityRange) => Promise<CapacityWorklog[]> } | undefined {
    const available: TrackerKind[] = [];
    if (jira.integration) available.push('jira');
    if (plane.integration) available.push('plane');
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(trackerSourceKey(workspaceId));
    } catch {
      /* private mode: the default pick */
    }
    const kind = pickTrackerSource(available, stored);
    return kind === 'plane' ? plane : kind === 'jira' ? jira : undefined;
  }

  // The Home overview as the assistant is shown it: the SAME data the dashboard tiles render
  // (lib/home-digest.ts) — the operator's tile layout, their Action List, today's tasks and
  // the recent release notes. The capacity and risks tiles are not repeated here; their data
  // already travels in `capacity` and `risks`. Always present: a workspace with no Jira and
  // no notes still has a layout and an Action List to describe. The notes read is spent only
  // when the store is cold and degrades to an empty list — an unreachable cloud costs the
  // assistant one tile, not the answer.
  async function homeDigestFor(workspaceId: string): Promise<ManagementHome> {
    if (!releaseNotes.byWorkspace[workspaceId])
      try {
        await releaseNotes.load(workspaceId);
      } catch {
        /* no notes this turn */
      }
    return homeDigest({
      // The tiles the operator actually sees: a developer's Home has no Risk Registry tile.
      layout: visibleTiles(readLayout(workspaceId), projects.canManageWorkspace(workspaceId)),
      todo: homeTodo.listFor(workspaceId),
      groups: (() => {
        const source = digestSource(workspaceId);
        return source ? todayTaskGroups(source.issues, todayIso(Date.now())) : [];
      })(),
      notes: releaseNotes.byWorkspace[workspaceId] ?? [],
    });
  }

  // Team Capacity as the assistant is shown it: the same `capacityReport` the screen renders,
  // over the fixed digest window, by week. The operator's own view of the team travels with
  // it — the inactive marks (`excluded`) and the configured hours — so the assistant reasons
  // about the people who actually count and quotes the same capacity the screen does, not a
  // roster padded with muted or non-participating accounts. Only with a Jira board or a Plane
  // project — the native board has no estimates — and never fatal: a failed read costs the
  // assistant this one block, and the prompt then says capacity is unavailable rather than
  // inventing it.
  async function capacityDigestFor(workspaceId: string): Promise<ManagementCapacity | undefined> {
    const source = digestSource(workspaceId);
    if (!source) return undefined;
    try {
      const today = todayIso(Date.now());
      const range = digestRange(today);
      const worklogs = await source.fetchWorklogs(range);
      const prefs = readCapacityPrefs(workspaceId, auth.user?.id);
      const excluded = Array.isArray(prefs?.excluded) ? prefs.excluded : [];
      const hoursPerDay = typeof prefs?.teamHoursPerDay === 'number' ? prefs.teamHoursPerDay : undefined;
      const hoursPerDayByPerson = prefs?.capacityMode === 'member' && prefs.memberHours ? prefs.memberHours : undefined;
      return capacityDigest(
        capacityReport(source.issues, worklogs, {
          range,
          today,
          granularity: 'week',
          excluded,
          ...(hoursPerDay !== undefined ? { hoursPerDay } : {}),
          ...(hoursPerDayByPerson ? { hoursPerDayByPerson } : {}),
        }),
      );
    } catch {
      return undefined;
    }
  }

  // The documentation retrieval block for a turn, or undefined when it does not apply. Only
  // the Проєктна документація section with a project selected retrieves; every other section
  // omits the block entirely. When a project has no index the block is "not-indexed" (the
  // prompt then makes the assistant say so plainly instead of grepping); otherwise one Edge
  // Function call embeds the question and searches, degrading to full-text if Voyage is down.
  //
  // Where the project is bound, the api also compares the index with the checkout and refreshes it
  // in the background (docs/specs/2026-12-31-docs-index-on-demand-refresh.md, decision 4). The
  // answer comes from the index as it is; the block says that a refresh or the first index is on
  // its way. A comparison that failed leaves the block as if there were no checkout.
  async function docsDigest(section: string, query: string): Promise<ManagementDocs | undefined> {
    if (section !== DOCS_SECTION) return undefined;
    const projectId = docsStore.activeProjectId;
    if (!projectId) return undefined;
    const projectName = projects.projects.find((p) => p.id === projectId)?.name ?? '';
    const bound = store.projects.some((p) => p.id === projectId && p.localRepoPath);
    const comparing = bound ? api.refreshDocs(projectId).catch(() => undefined) : undefined;
    try {
      const state = await getDocIndexState(auth.client, projectId);
      const searching = state.fileCount ? searchProjectDocs(auth.client, { projectId, query }) : undefined;
      const [refresh, res] = await Promise.all([comparing, searching]);
      // `indexed` over what was read above: the first run may have written some files by then.
      if (!res || refresh?.indexed === false)
        return { status: refresh?.updating && refresh.behind ? 'indexing' : 'not-indexed', projectName, fragments: [] };
      return {
        status: res.status,
        projectName,
        fragments: res.fragments,
        // Under a hold the difference says nothing about the index's age: it may be the newer one.
        ...(refresh?.behind && !refresh.hold ? { behind: { files: refresh.behind, updating: refresh.updating } } : {}),
      };
    } catch {
      // Retrieval unreachable this turn (network). Omit the block rather than block the
      // question; the model answers from the rest of the context.
      return undefined;
    }
  }

  // The assignee a ticket named, resolved to the uuid the row carries — or a refusal.
  //
  // A named-but-unresolvable assignee refuses the whole ticket rather than filing it
  // unassigned, and that is the deliberate half: «створи тікет на Олю» has exactly one right
  // outcome, and a card that silently lands in nobody's queue is the one failure the operator
  // would not notice. Not naming an assignee is different and perfectly fine — an unassigned
  // card is the board's normal state.
  function resolveAssignee(workspaceId: string, name: string | undefined): string | undefined | { error: string } {
    if (name === undefined) return undefined;
    const roster = projects.members[workspaceId] ?? [];
    const member = findMemberByName(roster, name);
    if (member) return member.userId;
    const known = roster.map(handleOf).join(', ');
    return {
      error:
        globalTr.t('management.chat.ticketMemberMissing', { name }) +
        (known ? globalTr.t('management.chat.releaseNotesKnownProjects', { known }) : ''),
    };
  }

  // One card on the workspace's own board — the DEFAULT board, and a plain `tasks` insert
  // under the operator's own JWT, exactly like the board's own «Нова задача» form. `board`
  // is the same store BoardPage renders, so a ticket filed here is on «Дошка» without a
  // refetch.
  //
  // The description is NOT the model's prose: `renderTicketDescription` builds it from the
  // five validated slots, so every ticket from this chat has the same headings in the same
  // order whichever turn produced it.
  async function createBoardTicket(workspaceId: string, action: ManagementTicketCreate): Promise<void> {
    const { result } = forAccount();
    const rows = projects.projects.filter((p) => p.workspaceId === workspaceId);
    const project = findProjectByName(rows, action.project);
    if (!project) {
      const known = rows.map((p) => p.name).join(', ');
      result(
        workspaceId,
        'warn',
        globalTr.t('management.chat.ticketProjectMissing', { project: action.project }) +
          (known ? globalTr.t('management.chat.releaseNotesKnownProjects', { known }) : ''),
      );
      return;
    }
    const assignee = resolveAssignee(workspaceId, action.assignee);
    if (assignee !== undefined && typeof assignee !== 'string') {
      result(workspaceId, 'warn', assignee.error);
      return;
    }
    // `createTask` reports its own failures through a toast and answers `undefined`; it never
    // throws. The transcript still has to say the ticket did not land, because the operator
    // asked for it here. The card starts as the board's «Нова задача» would (lib/task-editor.ts):
    // the project's model and effort, nobody's unless the manager named someone.
    const created = await board.createTask(
      quickTaskInsert(
        'board',
        {
          repos: [project.id],
          title: action.ticket.title,
          text: renderTicketDescription(action.ticket),
          ...(action.prefix ? { prefix: action.prefix } : {}),
          ...(assignee ? { assigneeId: assignee } : {}),
        },
        store.projects.find((p) => p.id === project.id) ?? project,
        auth.user?.id ?? '',
      ),
      [],
      'management',
    );
    if (!created) {
      result(workspaceId, 'error', globalTr.t('management.chat.ticketCreateFailed', { title: action.ticket.title }));
      return;
    }
    result(
      workspaceId,
      'info',
      assignee
        ? globalTr.t('management.chat.ticketCreatedAssigned', {
            title: created.title,
            project: project.name,
            assignee: action.assignee,
          })
        : globalTr.t('management.chat.ticketCreatedUnassigned', { title: created.title, project: project.name }),
    );
    // `tasks` has no attachment storage, so a card on this board cannot carry a file at all.
    // The prompt says so and tells the assistant to say it in prose — this line is the belt
    // and braces, in the app's own voice: a ticket filed silently without the file the
    // operator asked for is indistinguishable from an upload that failed.
    if (action.attachments?.length)
      result(
        workspaceId,
        'warn',
        globalTr.t('management.chat.boardAttachUnsupported', {
          names: action.attachments.map((n) => `«${n}»`).join(', '),
          count: action.attachments.length,
        }),
      );
  }

  // The assignee of one card on the own board, written by the store «Дошка» writes it with. The
  // two refusals this browser can foresee are the board's own (tasks_guard), named here because
  // the store reports them in a toast that is gone in seconds; whatever else the cloud refuses
  // stays the store's to word, and the transcript says the change did not land.
  async function assignTicket(workspaceId: string, action: ManagementTicketAssign): Promise<void> {
    const { result } = forAccount();
    const card = findCardByRef(boardCards(workspaceId), action.ticket);
    if (!card) {
      result(workspaceId, 'warn', globalTr.t('management.chat.ticketAssignNoCard', { ticket: action.ticket }));
      return;
    }
    const { title } = card;
    const roster = projects.members[workspaceId] ?? [];
    const member = action.assignee ? findMemberByName(roster, action.assignee) : undefined;
    if (action.assignee && !member) {
      const known = roster.map(handleOf).join(', ');
      result(
        workspaceId,
        'warn',
        globalTr.t('management.chat.ticketAssignNoMember', { name: action.assignee, title }) +
          (known ? globalTr.t('management.chat.releaseNotesKnownProjects', { known }) : ''),
      );
      return;
    }
    if (card.assigneeId === member?.userId) {
      result(workspaceId, 'info', globalTr.t('management.chat.ticketAssignUnchanged', { title }));
      return;
    }
    if (ACTIVE_STATUSES.includes(card.status)) {
      result(workspaceId, 'warn', globalTr.t('management.chat.ticketAssignActive', { title }));
      return;
    }
    if (!canAssignTask(card, auth.user?.id ?? '', projects.isWorkspaceOwner(workspaceId))) {
      const assignee = assigneeOf(card.assigneeId, roster)?.name ?? '';
      result(workspaceId, 'warn', globalTr.t('management.chat.ticketAssignForeign', { title, assignee }));
      return;
    }
    if (!(await board.assignTask(card.id, member?.userId ?? null))) {
      result(workspaceId, 'error', globalTr.t('management.chat.ticketAssignFailed', { title }));
      return;
    }
    result(
      workspaceId,
      'info',
      member
        ? globalTr.t('management.chat.ticketAssigned', { title, assignee: handleOf(member) })
        : globalTr.t('management.chat.ticketUnassigned', { title }),
    );
  }

  // One validated action -> one result line. Never throws: an action that fails must not
  // swallow the actions after it, and a batch where the second is refused still has to
  // report the others.
  //
  // Every line it writes is the APP's account of what happened, never the model's. The model
  // is told (rule (а) of the prompt) not to claim a write succeeded — this is the only place
  // «Ризик R-004 занесено» or «Реліз-ноти готові» may be said, because this is the only place
  // that knows it.
  async function run(workspaceId: string, action: ManagementAction): Promise<void> {
    const { result } = forAccount();
    // The register is the owner's and managers' (core `managersOnly`). A developer's turn
    // carries no register, so a risk action is the model working from nothing — refused with
    // the reason here rather than as a row-level-security error from PostgREST.
    if (action.kind.startsWith('risk.') && !projects.canManageWorkspace(workspaceId)) {
      result(workspaceId, 'warn', globalTr.t('management.chat.riskManagersOnly'));
      return;
    }
    if (action.kind === 'risk.create') {
      try {
        // No cast and no mapping: `ManagementRiskFields` is deliberately the subset of
        // `WorkspaceRiskInsert` a model may state, field for field. The day the two disagree,
        // this line is the compile error that says so.
        const created = await risks.create(workspaceId, action.risk);
        result(
          workspaceId,
          'info',
          globalTr.t('management.chat.riskCreated', {
            code: created.code,
            event: created.event,
            probability: created.probability,
            impact: created.impact,
          }),
        );
      } catch (e) {
        // The reason, verbatim: an RLS refusal, a CHECK constraint and an unreachable
        // Supabase are three different problems with three different fixes.
        result(workspaceId, 'error', globalTr.t('management.chat.riskCreateFailed', { error: errorText(e) }));
      }
      return;
    }
    if (action.kind === 'risk.update') {
      const row = findRiskByCode(risks.byWorkspace[workspaceId] ?? [], action.code);
      if (!row) {
        result(workspaceId, 'warn', globalTr.t('management.chat.riskNotFound', { code: action.code }));
        return;
      }
      try {
        const saved = await risks.save(workspaceId, row.id, action.patch);
        result(workspaceId, 'info', globalTr.t('management.chat.riskUpdated', { code: saved.code, fields: Object.keys(action.patch).join(', ') }));
      } catch (e) {
        result(workspaceId, 'error', globalTr.t('management.chat.riskUpdateFailed', { code: row.code, error: errorText(e) }));
      }
      return;
    }
    if (action.kind === 'risk.delete') {
      // Resolved against the register the browser already holds, exactly as `risk.update`
      // resolves it — and for a sharper reason here. A delete sends only an id, and postgrest
      // answers a delete that matched no row the same way it answers one that matched, so
      // «R-999» would otherwise be reported as a successful deletion of nothing.
      const row = findRiskByCode(risks.byWorkspace[workspaceId] ?? [], action.code);
      if (!row) {
        result(workspaceId, 'warn', globalTr.t('management.chat.riskNotFound', { code: action.code }));
        return;
      }
      try {
        await risks.remove(workspaceId, row.id);
        // The code AND the statement, unlike the update line: after this call the row is
        // gone from the register, so the transcript is the only place left that says what
        // R-004 actually was. A bare code would leave the operator unable to tell what they
        // had just agreed to lose.
        result(
          workspaceId,
          'info',
          globalTr.t('management.chat.riskDeleted', { code: row.code, event: row.event }),
        );
      } catch (e) {
        // Verbatim, and the one refusal here an operator can act on is a permission one:
        // delete is workspace-owner while everything else in this register is member-level,
        // so «row-level security» in this line means «ask the owner», not «try again».
        result(
          workspaceId,
          'error',
          globalTr.t('management.chat.riskDeleteFailed', { code: row.code, error: errorText(e) }),
        );
      }
      return;
    }
    if (action.kind === 'risk.export') {
      await exportRegister(workspaceId, action);
      return;
    }
    if (action.kind === 'release.notes') {
      startReleaseNotes(workspaceId, action);
      return;
    }
    if (action.kind === 'ticket.create') {
      await createBoardTicket(workspaceId, action);
      return;
    }
    if (action.kind === 'ticket.assign') {
      await assignTicket(workspaceId, action);
      return;
    }
    // The Home overview's create write. Rows land in the same store the Action List tile renders —
    // on the dashboard before this notice prints — and in this browser's localStorage only,
    // which is exactly what the prompt told the model about the list's scope. Nothing here
    // can fail short of a private-mode write, which lib/home-todo swallows by design.
    if (action.kind === 'todo.create') {
      const made = homeTodo.append(workspaceId, action.items);
      result(
        workspaceId,
        'info',
        globalTr.t(
          'management.chat.todoAdded',
          { n: made.length, items: action.items.map((i) => `«${i.text}»`).join(', ') },
          made.length,
        ),
      );
      return;
    }
    // Change one Action List row, addressed by the #N position the digest printed. A position
    // that names no row changed nothing, and the notice says exactly that rather than claiming
    // an edit — `warn`, because the operator's ask did not land.
    if (action.kind === 'todo.update') {
      const item = homeTodo.updateAt(workspaceId, action.index, action.patch);
      result(
        workspaceId,
        item ? 'info' : 'warn',
        item
          ? globalTr.t('management.chat.todoUpdated', { index: action.index, text: todoPlainText(item.html) })
          : globalTr.t('management.chat.todoIndexMissing', { index: action.index }),
      );
      return;
    }
    // Remove one row, addressed the same way. The notice quotes what went — the tile may be
    // scrolled out of view when it prints — or says the position named none.
    if (action.kind === 'todo.delete') {
      const removed = homeTodo.removeAt(workspaceId, action.index);
      result(
        workspaceId,
        removed ? 'info' : 'warn',
        removed
          ? globalTr.t('management.chat.todoDeleted', { index: action.index, text: todoPlainText(removed.html) })
          : globalTr.t('management.chat.todoIndexMissing', { index: action.index }),
      );
      return;
    }
    // Nothing was written, and that IS the outcome: the assistant needs a decision only the
    // operator can make, so the ticket stays unfiled until the next turn answers. Stated in
    // the app's own voice and numbered, because a question the operator reads past is a
    // ticket they will keep waiting for. `warn`, not `info` — this is work that did not
    // happen.
    if (action.kind === 'ticket.questions') {
      result(
        workspaceId,
        'warn',
        globalTr.t('management.chat.ticketNeedsAnswers', {
          ticket: action.forTicket,
          questions: action.questions.map((q, i) => `${i + 1}) ${q}`).join(' '),
        }),
      );
      return;
    }
    result(workspaceId, 'warn', refusalText(action));
  }

  // `section` is passed in rather than read from the router: Quasar builds the router in a
  // factory (`defineRouter`), so there is no module-level instance to import, and `useRouter()`
  // inside a store's setup depends on a component injection context this setup does not have.
  // ManagementPage already knows the active section from its own `useRoute()`, so it hands it
  // over — one source of truth, no second router lookup that could disagree with the strip.
  async function send(text: string, section: string, attachments: AttachedFile[] = []): Promise<void> {
    const workspaceId = store.selectedWorkspaceId;
    const body = text.trim();
    // Nothing to say, nothing to say it about, or a turn already in flight. Silent because
    // the composer disables its own send disc in exactly these three states. A turn of
    // files alone is a legitimate message — «ось документ» often has no words.
    if (busy.value || resetting.value || (!body && !attachments.length) || !workspaceId) return;
    trackFeature('management_assistant_message', { section, files: attachments.length });
    const { current, result } = forAccount();

    // Appended before the request, so the operator's words are on screen while the model
    // thinks — a turn that takes twenty seconds must not look like a dropped keystroke.
    const history = historyFor(workspaceId, section);
    const messageId = entryId();
    push(workspaceId, {
      kind: 'user',
      id: messageId,
      at: Date.now(),
      text: body,
      ...(section === DOCS_SECTION ? { docs: true as const } : {}),
      ...(attachments.length
        ? { files: attachments.map((f) => ({ name: f.name, ...(f.url ? { url: f.url } : {}) })) }
        : {}),
    });
    busy.value = true;
    turnWorkspace = workspaceId;
    step.value = undefined;
    writing.value = false;
    const answer = new StreamedAnswer((entry) => appendAnswer(workspaceId, entry), entryId);
    try {
      // The roster first: it is what a TICKET needs, and it is also what says whether this
      // caller may see the register at all (a developer may not — core `managersOnly`). The
      // Jira board list is fetched on the same once-per-workspace terms, and each is cached
      // by its own store. `probe` answers which Jira boards the workspace has and whether this
      // machine holds a Jira token, which decides whether the assistant may offer Jira at all.
      //
      // Sequential rather than parallel on purpose: three requests fired at one Supabase
      // project on the first keystroke of a conversation buys nothing a person can perceive.
      // `loadMembers` THROWS on a cloud failure — the membership screen wants to know — while
      // this turn does not: an unreachable roster costs the assistant the ability to assign a
      // ticket (and, for a non-owner, the register), not the ability to answer. Swallowed, and
      // the context block then prints «список недоступний», which is the honest sentence for it.
      if (!projects.members[workspaceId])
        try {
          await projects.loadMembers(workspaceId);
        } catch {
          /* no roster this turn */
        }
      // The register travels with the question, so the assistant can see what is already
      // filed before it files another one. Fetched once per workspace: after that this store
      // IS the local copy — `useRisks().create/save` upsert into it — and refetching every
      // turn would flash the Risk Registry screen's loading state on each message.
      if (projects.canManageWorkspace(workspaceId) && !risks.byWorkspace[workspaceId])
        await risks.load(workspaceId);
      // The layout reads the board at start; a question asked before that read answered waits for
      // one. It never throws: a board that could not be read is left out of the turn.
      if (!board.loaded) await board.load();
      if (jira.integration === undefined) await jira.probe(workspaceId);
      if (plane.integration === undefined) await plane.probe(workspaceId);
      // The active board's mirror, loaded ONCE for the turn: the capacity and home digests
      // read whichever tracker this workspace's capacity view shows, and a board nobody has
      // opened yet is otherwise empty here.
      if (jira.integration && !jira.issues.length) await jira.loadBoard();
      if (plane.integration && !plane.issues.length) await plane.loadBoard();
      const jiraBoards = await jiraDigest();
      const planeBoards = await planeDigest();
      const capacity = await capacityDigestFor(workspaceId);
      // Documentation retrieval, ONLY in the Проєктна документація section and only once a
      // project is selected: embed the question and search, in one Edge Function round trip,
      // so the model is handed passages instead of the tools to go grep for them. Retrieval
      // happens BEFORE the turn on purpose — that is what removes the agent loop. A total
      // failure (network) leaves `docs` undefined and the turn answers without the block; the
      // Voyage-down case does NOT throw — the function returns status "fulltext".
      const docs = await docsDigest(section, body);
      const home = await homeDigestFor(workspaceId);
      // Last, after everything that waits, so a card moved meanwhile is sent as it stands now.
      const boardNow = boardDigestFor(workspaceId);
      const ask: ManagementChatAsk = {
        conversationId: conversationId(workspaceId),
        workspaceId,
        workspaceProjects: workspaceProjects(workspaceId),
        text: body,
        context: {
          workspaceName: projects.workspaceById.get(workspaceId)?.name ?? '',
          section,
          risks: riskDigest(workspaceId),
          members: memberDigest(workspaceId),
          ...(boardNow ? { board: boardNow } : {}),
          ...(jiraBoards.length ? { jira: jiraBoards } : {}),
          ...(planeBoards.length ? { plane: planeBoards } : {}),
          ...(capacity ? { capacity } : {}),
          home,
          ...(docs ? { docs } : {}),
        },
        // The model is told to answer in the operator's active locale (api rule ґ); the
        // prompt body stays Ukrainian.
        locale: locale.value,
        ...(history.length ? { history } : {}),
        ...(attachments.length
          ? { attachments: attachments.map((f) => ({ name: f.name, mimeType: f.mimeType, data: f.data })) }
          : {}),
      };

      // Reading the context took a while: the words of an account that left are not sent.
      if (!current()) return;
      const reply = await api.managementChat(ask, (p) => {
        if (!current()) return;
        if (p.type === 'step') {
          step.value = { tool: p.tool, ...(p.target === undefined ? {} : { target: p.target }) };
          writing.value = false;
          return;
        }
        answer.delta(p.text);
        step.value = undefined;
        writing.value = true;
      });
      if (!current()) return;
      answer.finish(reply);
      if (reply.restarted) markRestart(byWorkspace.value[workspaceId]!, messageId);

      // Rejections first, then notices: a block that did not validate is the closest thing
      // to a lost instruction, and an operator who believes something was recorded when it
      // was not is exactly how that ends. Notices are omp's own asides and rank below it.
      for (const line of reply.rejected) result(workspaceId, 'warn', localizeRejection(globalTr, line));
      for (const line of reply.notices) result(workspaceId, 'info', localizeNotice(globalTr, line));
      // Tracker writes the assistant already made through its tools, in the order it made them.
      // Printed before the actions run, because they happened first — during the turn.
      for (const line of reply.trackerChanges) result(workspaceId, 'info', localizeNotice(globalTr, line));
      // The mirrors are what the Jira and Plane views, Team Capacity and the home tiles render,
      // so each tracker the turn wrote to (the line's code names it) is reloaded. `loadBoard`
      // never throws — a failed read lands in the store's own `loadError`, which the view shows
      // — so a stale board can never turn a turn that did its work into an error line.
      const wrote = (tracker: 'jira_' | 'plane_') => reply.trackerChanges.some((n) => n.code?.startsWith(tracker));
      if (wrote('jira_') && jira.integration) await jira.loadBoard();
      if (wrote('plane_') && plane.integration) await plane.loadBoard();
      // In order and one at a time: the model may file two risks in one turn, and the codes
      // Postgres mints depend on the order they arrive in. Awaited, so the transcript's
      // result lines follow the actions rather than racing them. A stopped turn carries none.
      for (const action of reply.actions) {
        if (!current()) return;
        await run(workspaceId, action);
      }
    } catch (e) {
      // The api failing is news, and news belongs in the transcript. A chat that swallows a
      // dead api looks exactly like a model with nothing to say. What was already written
      // stays, marked as cut off.
      answer.fail();
      result(workspaceId, 'error', errorText(e));
    } finally {
      if (current()) {
        busy.value = false;
        turnWorkspace = undefined;
        step.value = undefined;
        writing.value = false;
      }
    }
  }

  // «Зупинити» / Esc (docs/specs/2026-11-15-faster-assistant-answers.md, decision 8): the api
  // ends the running turn, whose stream then closes with a `stopped` reply — `send` writes the
  // mark. Throws for the caller's useAsyncAction to show.
  async function stop(): Promise<void> {
    if (!busy.value || !turnWorkspace) return;
    await api.stopManagementChat(conversationId(turnWorkspace));
  }

  // «Новий чат»: clears what is on screen AND drops the omp child behind the conversation,
  // because a cleared transcript in front of a model that still remembers the last twenty
  // turns is the opposite of a new chat.
  async function reset(): Promise<void> {
    const workspaceId = store.selectedWorkspaceId;
    if (busy.value || resetting.value || !workspaceId) return;
    const { current, result } = forAccount();
    byWorkspace.value[workspaceId] = [];
    resetting.value = true;
    try {
      await api.resetManagementChat(conversationId(workspaceId));
    } catch (e) {
      // Reported, never thrown: the screen is already clear, and the operator needs to know
      // that the model's memory is not — otherwise the next answer refers to a conversation
      // that visibly never happened.
      result(workspaceId, 'error', globalTr.t('management.chat.resetFailed', { error: errorText(e) }));
    } finally {
      if (current()) resetting.value = false;
    }
  }

  return { entries, busy, step, writing, resetting, hasConversation, send, stop, reset };
});
