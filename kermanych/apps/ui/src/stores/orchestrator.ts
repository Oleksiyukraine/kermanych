// apps/ui/src/stores/orchestrator.ts
import { defineStore } from 'pinia';
import { ref, shallowRef, watch } from 'vue';
import type { Socket } from 'socket.io-client';
import type {
  NativeHarness,
  ImageInput,
  Project,
  Session,
  TranscriptEntry,
  SubagentNode,
  ThinkingLevel,
  ServerEvent,
  RpcExtensionUIResponse,
  ModelOption,
  DocsWriteKind,
  MachineAlert,
  PreviewState,
  DevicePlatform,
  QaRunScope,
  TesterSettings,
  SynergyStepsView,
  PortGuideVersion,
  Delegation,
} from '@kermanych/core';
import { connectSocket } from '../lib/socket';
import { locale } from '../lib/locale';
import { api, type MessageMode } from '../lib/api';
import { applyTranscriptUpdate } from './transcript-update';
import { machineAlertView } from '../lib/machine-alert';
import { docIndexFailureText } from '../lib/doc-index';
import { globalTr } from '../boot/i18n';
import { localizeNotice } from '../lib/i18n-coded';
import { readBucket } from '../lib/buckets';
import { persisted } from '../lib/persisted';
import { bucketOf, isTracked, reviewCheckActive, unresolvedFindings } from '@kermanych/core';
import type { Bucket } from '@kermanych/core';
// Directly from core's status module, like lib/attention.ts (see the note there).
import { awaitsReply, shownStatus, turnFailed } from '@kermanych/core/status';
import { unsettledOutgoing, type OutgoingMessage } from '../lib/outgoing';
import { PENDING_TIMEOUT_MS } from './pending';
import { confirmAction } from '../lib/confirm';
import { isStallEvent, isYourTurnEvent } from '../lib/attention';
import { sessionOwner, sessionRepoIds } from '../lib/task-repos';
import { bounceDock } from '../lib/dock';
import { synergyOutgoing, type SynergyContext } from '../lib/synergy-outgoing';
import { trackErrorShown, trackFeature, trackPrompt, trackSession } from '../lib/telemetry';
import type { Task } from '@kermanych/cloud';

// The persisted selection (see `savedSelection` in the store). Guarded both ways: a missing
// or unreadable value is simply «nothing selected».
const SELECTION_KEY = 'kermanych.selection';
// A bucket saved before «Активні», «Очікують» and «Помилки» merged reads as «Агенти»
// (lib/buckets.ts readBucket), so the operator lands where those cards went.
type SavedSelection = { workspace?: string; project?: string; session?: string; bucket?: Bucket };
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
function readSelection(): SavedSelection {
  try {
    const raw = JSON.parse(localStorage.getItem(SELECTION_KEY) ?? '{}') as Record<string, unknown>;
    const out: SavedSelection = {};
    const workspace = str(raw.workspace);
    const project = str(raw.project);
    const session = str(raw.session);
    const bucket = readBucket(raw.bucket);
    if (workspace) out.workspace = workspace;
    if (project) out.project = project;
    if (session) out.session = session;
    if (bucket) out.bucket = bucket;
    return out;
  } catch {
    return {};
  }
}
function writeSelection(sel: { workspace: string | undefined; project: string | undefined; session: string | undefined; bucket: Bucket }): void {
  try {
    localStorage.setItem(SELECTION_KEY, JSON.stringify(sel));
  } catch {
    // storage refused: the selection still holds until the next reload
  }
}

// How many loaded transcripts stay in memory at once. The api broadcasts every session's output
// to every window and an entry can carry base64 images of up to 20 MB, so an unbounded map grew
// with every agent the operator ever opened. A dozen keeps flipping back and forth between the
// agents in play instant (no reload), while a long day of opening sessions one after another
// costs at most a dozen logs; one evicted is simply loaded again when it is opened next.
export const TRANSCRIPT_CAP = 12;

// `action`: one button on the toast (the watchdog's «Зупинити команду»); pressing it runs
// `run` and dismisses the toast.
export type Toast = {
  id: string;
  message: string;
  kind: 'error' | 'info';
  action?: { label: string; run: () => void | Promise<void> };
};

// i18n keys for the attention-worthy statuses shouldNotify() fires on. Resolved through
// globalTr at notification time (point-in-time copy), the same adapter the api client uses.
const STATUS_LABEL_KEY: Partial<Record<Session['status'], string>> = {
  waiting_input: 'agents.sessionStatus.waiting_input',
  error: 'agents.sessionStatus.error',
  conflict: 'agents.sessionStatus.conflict',
  done: 'agents.sessionStatus.done',
  in_review: 'agents.sessionStatus.in_review',
};

export const useOrchestrator = defineStore('orchestrator', () => {
  // LOCAL project rows, streamed from the api over the socket. Each row is a cloud
  // project's offline config cache plus this machine's binding (localRepoPath, "" when
  // unbound). Cloud-side project metadata and membership live in stores/projects.ts.
  const projects = ref<Project[]>([]);
  // Every session row, as the api streamed it. Shallow: a session object is never mutated, an
  // update replaces that one item (`putSession`), so the ~1000 rows of a long-used registry are not
  // made deeply reactive and a change re-runs each reader once. An item keeps its position on
  // update; a new id appends. Views order rows themselves (lib/agents-board.ts and friends).
  const sessions = shallowRef<Session[]>([]);
  // id → position in `sessions`, valid for the array it was built from. Rebuilt lazily whenever
  // `sessions` holds a different array, so a wholesale replacement needs no bookkeeping.
  let indexed: readonly Session[] | undefined;
  const sessionIndex = new Map<string, number>();
  function indexOfSession(id: string): number | undefined {
    const list = sessions.value;
    if (indexed !== list) {
      sessionIndex.clear();
      list.forEach((s, i) => sessionIndex.set(s.id, i));
      indexed = list;
    }
    return sessionIndex.get(id);
  }
  // A session by id, through the index (reactive: it reads `sessions`).
  function sessionById(id: string | undefined): Session | undefined {
    if (!id) return undefined;
    const i = indexOfSession(id);
    return i === undefined ? undefined : sessions.value[i];
  }
  // The one writer of a single row: replaces it where it stands, or appends a new one.
  function putSession(s: Session): void {
    const i = indexOfSession(s.id);
    const next = sessions.value.slice();
    if (i === undefined) next.push(s);
    else next[i] = s;
    sessions.value = next;
    // The positions did not move: carry the index over to the new array.
    if (i === undefined) sessionIndex.set(s.id, next.length - 1);
    indexed = next;
  }
  // The transcripts of the sessions the operator OPENED, keyed by session id; `undefined` means
  // «not loaded» and the page loads the full history (`loadTranscript`). Live output is applied
  // only to loaded ones, and at most TRANSCRIPT_CAP stay resident (see `evictTranscripts`).
  const transcripts = ref<Record<string, TranscriptEntry[]>>({});
  // The loaded transcripts' ids, least recently used first (a Set keeps insertion order; a touch
  // re-inserts). Plain, not reactive: only `transcripts` drives a view.
  const transcriptRecency = new Set<string>();
  // How many places show (or follow live) each session's transcript — the open pane of «Агенти»,
  // «Дослідження», «Дизайн», «Синергія», the voice conversation. A held transcript is never evicted:
  // the pane would drop to a skeleton under the operator's eyes. See `holdTranscript`.
  const transcriptHolds = new Map<string, number>();
  // Messages sent from the composer that the transcript does not hold yet — rendered as the
  // «надсилаю…» bubble (lib/outgoing.ts). Keyed by session id, like `transcripts`.
  const outgoing = ref<Record<string, OutgoingMessage[]>>({});
  // The socket's first `snapshot` has arrived. Until then an empty `sessions` / `projects`
  // means «not loaded», not «none», and the board / sidebar show a skeleton.
  const snapshotReceived = ref(false);
  // Per-session subagent tree for the agent map: the socket snapshot carries every live
  // session's tree, `subagents_update` keeps each fresh. Keyed by session id, as `transcripts`.
  const subagents = ref<Record<string, SubagentNode[]>>({});
  // The selection (workspace / project / agent) and the Агенти bucket survive a reload and a
  // restart: read once here, written on every change below. An id that no longer exists is
  // dropped once the first snapshot shows what does (see `reduce`).
  const savedSelection = readSelection();
  const selectedProjectId = ref<string | undefined>(savedSelection.project);
  const selectedWorkspaceId = ref<string | undefined>(savedSelection.workspace);
  // projectId -> workspaceId, pushed in by useProjects.load(). This store must NOT
  // import useProjects — that store already depends on this one for notify() and the
  // registry sync — so the map travels one way, downwards.
  const projectWorkspace = ref<Record<string, string>>({});
  const selectedSessionId = ref<string | undefined>(savedSelection.session);
  // A tab of a session's pane asked for from outside «Агенти» (revealSession), until the page takes it.
  const tabRequest = ref<{ sessionId: string; tab: string }>();
  // Every session's live-preview state, owned by the api (docs/specs/2026-11-03-session-browser-
  // preview.md, decision 7): the snapshot carries it and `preview_update` keeps it fresh, so a
  // reloaded window shows what runs. No entry = not started since the api started.
  const previews = ref<Record<string, PreviewState>>({});
  // «Синергія» (docs/specs/2026-11-06-synergy.md, decision 4): bumped per session on every
  // `synergy_steps` (a checkpoint or a restore was committed), so the open strip re-reads the
  // steps. The steps themselves are read on demand, never held here.
  const synergyStepsRev = ref<Record<string, number>>({});
  // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): each feature-port session's
  // guide versions, ascending; read when the session opens, kept current by `port_guide_update`.
  // Absent: not read yet.
  const portGuides = ref<Record<string, PortGuideVersion[]>>({});
  // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): the tasks each session's agent
  // handed over, oldest first; read when a card or the tab first shows, kept current by
  // `delegation_update`. Absent: not read yet.
  const delegations = ref<Record<string, Delegation[]>>({});
  // «Знахідки»: bumped when a triage recorded verdicts or the operator decided on them
  // (docs/specs/2026-12-30-findings-triage.md); an open list reads again. No session's count moves then.
  const findingsRev = ref(0);
  // By project: bumped when a background documentation index starts or ends.
  const docsIndexRev = ref<Record<string, number>>({});
  const toasts = ref<Toast[]>([]);
  // The omp model catalog for THIS machine (see loadModels). Empty until it lands, and while omp
  // is missing or signed out: the pickers then hold only «за замовчуванням», with the reason under
  // them (components/ModelCatalogNote.vue).
  const models = ref<ModelOption[]>([]);
  const modelsLoading = ref(false);
  let modelsInFlight: Promise<void> | undefined;
  // Which «Агенти» tab the page shows. Lives here, not in AgentsPage, because launching from
  // «Дослідження» (promote, «В беклог») picks the tab before the page mounts. See lib/buckets.ts for
  // what each bucket holds.
  const selectedBucket = ref<Bucket>(savedSelection.bucket ?? 'agents');
  watch(
    [selectedWorkspaceId, selectedProjectId, selectedSessionId, selectedBucket],
    ([workspace, project, session, bucket]) => writeSelection({ workspace, project, session, bucket }),
  );
  function setBucket(b: Bucket): void { selectedBucket.value = b; }

  // File-manager dock: a global panel (KFileManager) that shows the selected session's
  // worktree tree — or, with no session selected, the selected project's checkout — docked
  // to the left of or right of the page, VS Code / Zed style. It used to be the «Файли» tab
  // of the detail panel; lifting it to the shell lets it stand beside any view. Visibility
  // and side persist so a reload keeps the operator's layout.
  const fileManagerVisible = ref(localStorage.getItem('kermanych.fileManager.visible') === '1');
  const fileManagerSide = ref<'left' | 'right'>(
    localStorage.getItem('kermanych.fileManager.side') === 'right' ? 'right' : 'left',
  );
  // One control per side. Clicking the side the panel is already docked to collapses it;
  // clicking the other side moves it there (and opens it if it was closed).
  function toggleFileManager(side: 'left' | 'right'): void {
    if (fileManagerVisible.value && fileManagerSide.value === side) {
      fileManagerVisible.value = false;
    } else {
      fileManagerSide.value = side;
      fileManagerVisible.value = true;
    }
    localStorage.setItem('kermanych.fileManager.visible', fileManagerVisible.value ? '1' : '0');
    localStorage.setItem('kermanych.fileManager.side', fileManagerSide.value);
  }
  // The tree the operator picked in the dock's worktree selector (composables/useFileSource),
  // tagged with the selection it was made under: a different project or session drops it, and
  // the dock follows the selection again.
  const fileSourcePick = ref<{ scope: string; key: string } | undefined>();
  function pickFileSource(scope: string, key: string): void {
    fileSourcePick.value = { scope, key };
  }
  // A file the operator asked to see from outside the dock — a link in an agent's log
  // (KLogBlock): open the dock if it is shut; KFileManager switches to the session's tree,
  // opens the file full screen and clears the request. A fresh object per click, so the same
  // link clicked twice opens it again.
  const fileOpenRequest = ref<{ sessionId: string; path: string } | undefined>();
  function openSessionFile(sessionId: string, path: string): void {
    fileOpenRequest.value = { sessionId, path };
    if (!fileManagerVisible.value) toggleFileManager(fileManagerSide.value);
  }
  // «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md, decision 5): a capture goes to
  // the agent session opened last — remembered apart from the selection, which a project switch
  // clears, and across restarts. A research (`chat`) and a «Синергія» session live on other
  // screens and are never the target.
  const captureSessionId = persisted<string | undefined>('kermanych.capture.session', undefined, (raw) => raw || null, (id) => id ?? '');
  watch(selectedSessionId, (id) => {
    const s = sessionById(id);
    if (s && s.kind !== 'chat' && !s.synergy) captureSessionId.value = s.id;
  });
  // A finished capture waiting for AgentsPage: the image goes to that session's composer, or its
  // path to a native session's terminal; the page clears the request once it has delivered it.
  const captureRequest = ref<{ sessionId: string; file: File; path: string } | undefined>();

  let socket: Socket | undefined;

  // Stores that keep a slice of the api's state of their own (stores/minion.ts) listen here
  // rather than being imported: they need `notify` from this store, and an import both ways
  // would make the two modules circular. Called after `reduce` has applied the event.
  const listeners = new Set<(e: ServerEvent) => void>();
  function onServerEvent(fn: (e: ServerEvent) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function dispatch(e: ServerEvent): void {
    reduce(e);
    for (const fn of listeners) fn(e);
  }

  // Reduce a ServerEvent into state — mirrors the legacy MVP store exactly.
  function reduce(e: ServerEvent): void {
    if (e.type === 'snapshot') {
      projects.value = e.projects;
      sessions.value = e.sessions;
      // The snapshot is the whole truth on (re)connect: trees of sessions gone meanwhile go too.
      subagents.value = e.subagents;
      // So do their transcripts and «надсилаю…» bubbles: the `session_removed` that would have
      // freed them was sent while this window was disconnected.
      const known = new Set(e.sessions.map((x) => x.id));
      dropTranscripts(Object.keys(transcripts.value).filter((id) => !known.has(id)));
      const goneOutgoing = Object.keys(outgoing.value).filter((id) => !known.has(id));
      if (goneOutgoing.length) outgoing.value = withoutKeys(outgoing.value, goneOutgoing);
      // A restored selection may name a project or agent deleted since (here or by a teammate).
      if (selectedProjectId.value && !e.projects.some((p) => p.id === selectedProjectId.value)) {
        selectedProjectId.value = undefined;
      }
      if (selectedSessionId.value && !e.sessions.some((x) => x.id === selectedSessionId.value)) {
        selectedSessionId.value = undefined;
      }
      snapshotReceived.value = true;
      previews.value = e.previews;
      // What moved while this window was disconnected is unknown: what is on screen reads again.
      delegations.value = {};
    } else if (e.type === 'project_update') {
      projects.value = [
        ...projects.value.filter((p) => p.id !== e.project.id),
        e.project,
      ];
    } else if (e.type === 'project_removed') {
      projects.value = projects.value.filter((p) => p.id !== e.projectId);
      sessions.value = sessions.value.filter((x) => x.projectId !== e.projectId);
      // The selected project just vanished (pruned here or deleted in the cloud) — fall
      // back to its WORKSPACE scope, not to nothing: an undefined workspace makes
      // scopedProjectIds() return every project id, so clearing it here would swap the
      // board from this group's tasks to every group's. selectWorkspace() models exactly
      // this state (group highlighted, no project) on purpose.
      if (selectedProjectId.value === e.projectId) {
        selectedProjectId.value = undefined;
        selectedSessionId.value = undefined;
      }
    } else if (e.type === 'session_update') {
      const before = sessionById(e.session.id);
      const prev = before?.status;
      putSession(e.session);
      // Product analytics: started, PR opened, merged, failed. Only after the snapshot, so a
      // session that already existed is never counted as a new one.
      if (snapshotReceived.value) trackSession(before, e.session);
      announceCheck(before, e.session);
      // A completed session («Завершити», a merged discussion/review) closes its chat pane:
      // there is nothing left to do in it. Only on the transition, so opening an already
      // merged card from «Завершені» (to read it or ↻ restore it) still shows the chat.
      // Covers every source — this window's finish, another window, the api — because the
      // api echoes each status change here.
      if (prev !== undefined && prev !== 'merged' && e.session.status === 'merged' && selectedSessionId.value === e.session.id) {
        selectedSessionId.value = undefined;
      }
      // The operator's turn (docs/specs/2026-11-01-dock-attention.md, decisions 4 and 7): one Dock
      // bounce, and a native notification while the window is unfocused — same trigger for both,
      // over the sessions the sidebar tracks. Guarded so the browser build (no Notification) never
      // throws. A snapshot (every socket (re)connect) never gets here: it only sets the number.
      if (isYourTurnEvent(prev, e.session, sessionById)) {
        // A turn that ended on a question says so, and what it asks; one the provider's error ended
        // is a failure, with what the provider answered.
        const failed = turnFailed(e.session);
        const status = failed ? 'error' : shownStatus(e.session);
        const key = STATUS_LABEL_KEY[status];
        const text = key ? globalTr.t(key) : status;
        const said = awaitsReply(e.session) ? e.session.awaitingReply!.text : failed ? e.session.error : undefined;
        announceTurn(e.session, said ? `${text}: ${said}` : text);
      }
      // A turn that hangs: a toast as well, since the operator may be on another page of this very window.
      if (isStallEvent(before, e.session, sessionById)) {
        const s = e.session;
        const text = globalTr.t('agents.notify.stalled');
        announceTurn(s, text);
        notify(`${s.name}: ${text}`, 'error', 15_000, s.testRun ? undefined : { label: globalTr.t('reviewCheck.notify.open'), run: () => { scopeTo(s); selectSession(s.id); } });
      }
    } else if (e.type === 'session_heartbeat') {
      // A running turn's liveness tick: only the silence clock moved (the api sends a full
      // `session_update` for anything else), so only `lastEventAt` is patched.
      const s = sessionById(e.sessionId);
      if (s && s.lastEventAt !== e.lastEventAt) putSession({ ...s, lastEventAt: e.lastEventAt });
    } else if (e.type === 'session_removed') {
      sessions.value = sessions.value.filter((x) => x.id !== e.sessionId);
      if (previews.value[e.sessionId]) previews.value = withoutKey(previews.value, e.sessionId);
      // Free the removed session's transcript too. Left behind, the map kept every
      // deleted/merged session's entries for the window's whole life, and a long-running board
      // only ever added to it.
      dropTranscripts([e.sessionId]);
      if (portGuides.value[e.sessionId]) portGuides.value = withoutKey(portGuides.value, e.sessionId);
      if (delegations.value[e.sessionId]) delegations.value = withoutKey(delegations.value, e.sessionId);
      // Free the removed session's subagent tree too, exactly as the transcript above.
      if (subagents.value[e.sessionId]) {
        const next = { ...subagents.value };
        delete next[e.sessionId];
        subagents.value = next;
      }
    } else if (e.type === 'transcript_append') {
      const list = transcripts.value[e.sessionId];
      if (list) {
        putTranscript(e.sessionId, [...list, e.entry]);
        settleOutgoing(e.sessionId);
      } else {
        // Never loaded: the api broadcasts every session's output to every window, and keeping
        // it built a transcript per session that ever spoke — one that, holding only what came
        // since the window opened, then passed for loaded and hid the history when the session
        // was opened. Opening it loads the whole log. A bubble the operator sent to it still
        // settles on its own entry.
        settleOutgoing(e.sessionId, [e.entry]);
      }
    } else if (e.type === 'transcript_reset') {
      // The whole log, unlike an append: storing it is correct even for a session not opened yet.
      putTranscript(e.sessionId, e.entries);
      settleOutgoing(e.sessionId);
    } else if (e.type === 'transcript_update') {
      const list = transcripts.value[e.sessionId];
      if (list) {
        const next = applyTranscriptUpdate(list, e);
        if (next !== list) putTranscript(e.sessionId, next);
      }
    } else if (e.type === 'subagents_update') {
      subagents.value = { ...subagents.value, [e.sessionId]: e.subagents };
    } else if (e.type === 'machine_alert') {
      onMachineAlert(e.alert);
    } else if (e.type === 'preview_update') {
      previews.value = e.state ? { ...previews.value, [e.sessionId]: e.state } : withoutKey(previews.value, e.sessionId);
    } else if (e.type === 'synergy_steps') {
      synergyStepsRev.value = { ...synergyStepsRev.value, [e.sessionId]: (synergyStepsRev.value[e.sessionId] ?? 0) + 1 };
    } else if (e.type === 'port_guide_update') {
      // A new version, or a version whose review finished. Only a read session keeps them: one
      // never opened reads them all when it opens.
      putPortGuide(e.sessionId, e.guide);
    } else if (e.type === 'delegation_update') {
      putDelegation(e.delegation);
    } else if (e.type === 'findings_changed') {
      findingsRev.value++;
    } else if (e.type === 'conflict_fix') {
      // «Виправити» on a PR conflict (docs/specs/2026-12-02-status-line-conflict-fix.md, decision 6):
      // the api's push, done or failed. The only word a native session gets of it.
      notify(localizeNotice(globalTr, e.notice), e.ok ? 'info' : 'error', e.ok ? 4000 : 10_000);
    } else if (e.type === 'pr_ask_failed') {
      // The turn's own end was not announced (`prPending`): Kermanych meant to go on, and could not.
      const s = sessionById(e.sessionId);
      if (s && isTracked(s, sessionById)) {
        const text = localizeNotice(globalTr, e.notice);
        announceTurn(s, text);
        notify(`${s.name}: ${text}`, 'info', 15_000, { label: globalTr.t('reviewCheck.notify.open'), run: () => { scopeTo(s); selectSession(s.id); } });
      }
    } else if (e.type === 'docs_index_changed') {
      docsIndexRev.value[e.projectId] = (docsIndexRev.value[e.projectId] ?? 0) + 1;
    } else if (e.type === 'docs_index_failed') {
      // Named when it is not the selected project, like the Pull toast it follows.
      const name = e.projectId === selectedProjectId.value ? undefined : projects.value.find((p) => p.id === e.projectId)?.name;
      const text = e.failed.length
        ? docIndexFailureText(e.failed, (k, named) => globalTr.t(k, named ?? {}), 3)
        : globalTr.t('docsPage.reindexFail', { error: e.error ?? '' });
      notify(name ? `«${name}»: ${text}` : text, 'error', 10_000);
    }
  }

  // The operator's turn in a session: one Dock bounce, and a native notification while the window
  // is unfocused, whose click opens the session.
  function announceTurn(s: Session, body: string): void {
    bounceDock();
    if (typeof document === 'undefined' || document.hasFocus() || typeof Notification === 'undefined') return;
    const n = new Notification(s.name, { body });
    n.onclick = () => {
      window.kermanych?.focus();
      // «Агенти» lists no «Тестування» run: it lives on that page.
      if (s.testRun) return;
      scopeTo(s);
      selectSession(s.id);
    };
  }

  function withoutKey<T>(map: Record<string, T>, key: string): Record<string, T> {
    const next = { ...map };
    delete next[key];
    return next;
  }

  function withoutKeys<T>(map: Record<string, T>, keys: readonly string[]): Record<string, T> {
    const next = { ...map };
    for (const key of keys) delete next[key];
    return next;
  }

  // Every write of a loaded transcript goes through here, so recency and the cap follow it.
  function putTranscript(id: string, entries: TranscriptEntry[]): void {
    transcripts.value = { ...transcripts.value, [id]: entries };
    touchTranscript(id);
    evictTranscripts();
  }

  // Only loaded ids count: a fresh map for nothing would re-run every view that reads the map.
  function dropTranscripts(ids: readonly string[]): void {
    const loaded = ids.filter((id) => transcripts.value[id] !== undefined);
    if (!loaded.length) return;
    for (const id of loaded) transcriptRecency.delete(id);
    transcripts.value = withoutKeys(transcripts.value, loaded);
  }

  function touchTranscript(id: string): void {
    transcriptRecency.delete(id);
    transcriptRecency.add(id);
  }

  // Past the cap, the least recently used transcripts that nothing holds go. The key is deleted,
  // so the session reads as «not loaded» and its pane loads the history again when opened.
  function evictTranscripts(): void {
    let over = transcriptRecency.size - TRANSCRIPT_CAP;
    if (over <= 0) return;
    const evicted: string[] = [];
    for (const id of transcriptRecency) {
      if (over === 0) break;
      if (transcriptHolds.has(id)) continue;
      evicted.push(id);
      over--;
    }
    dropTranscripts(evicted);
  }

  // Keep a session's transcript resident while it is on screen; returns the release (safe to
  // call twice). Ref-counted: two panes on one session hold it independently. Holding and
  // releasing count as use, so the log just looked at is the last to go.
  function holdTranscript(id: string): () => void {
    transcriptHolds.set(id, (transcriptHolds.get(id) ?? 0) + 1);
    if (transcripts.value[id] !== undefined) touchTranscript(id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (transcriptHolds.get(id) ?? 1) - 1;
      if (left > 0) transcriptHolds.set(id, left);
      else transcriptHolds.delete(id);
      if (transcripts.value[id] !== undefined) touchTranscript(id);
      evictTranscripts();
    };
  }

  // A watchdog finding (spec decision 7): an in-app toast, plus a Dock bounce and a native
  // notification while the window is unfocused — the operator is likely in the very app eating
  // the memory.
  function onMachineAlert(alert: MachineAlert): void {
    const view = machineAlertView(alert, (k, named) => globalTr.t(k, named ?? {}));
    const { sessionId, pid } = alert;
    const action =
      view.killable && sessionId && pid !== undefined
        ? { label: globalTr.t('machineAlert.kill'), run: () => void confirmKill(view.message, sessionId, pid) }
        : undefined;
    // Long enough to read a command name and reach for the button.
    notify(view.message, view.kind, 15_000, action);
    // A warn-level kill is the echo of the operator's own click: they are looking already.
    const ownKill = alert.killed && alert.level === 'warn';
    if (!ownKill) bounceDock();
    if (!ownKill && typeof document !== 'undefined' && !document.hasFocus() && typeof Notification !== 'undefined') {
      const n = new Notification(globalTr.t('machineAlert.title'), { body: view.message });
      n.onclick = () => {
        window.kermanych?.focus();
        const s = sessionById(sessionId);
        if (s) {
          selectProject(s.projectId);
          selectSession(s.id);
        }
      };
    }
  }

  // The toast's «Kill» asks first, quoting the alert (which names the command): killing a
  // process is not undoable, and the agent sees its command fail.
  async function confirmKill(alertText: string, sessionId: string, pid: number): Promise<void> {
    const ok = await confirmAction({
      title: globalTr.t('confirmations.killCommand.title'),
      message: globalTr.t('confirmations.killCommand.message', { alert: alertText }),
      confirmLabel: globalTr.t('confirmations.label.kill'),
    });
    if (ok) await killAgentCommand(sessionId, pid);
  }

  // Success needs no toast here: the api echoes it as a `machine_alert` with `killed`.
  async function killAgentCommand(sessionId: string, pid: number): Promise<void> {
    try {
      const { ok } = await api.killAgentCommand(sessionId, pid);
      if (!ok) notify(globalTr.t('machineAlert.killGone'), 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  function connect(): void {
    if (socket) return;
    // The api names what it creates (session names, card titles) in the UI's language: it is
    // told on every (re)connect — a restarted api has it from its registry, but a switch made
    // while it was down has not reached it — and on every switch. A failed put is retried by
    // the next connect or switch; nothing on screen depends on it.
    const putLocale = (): void => void api.setUiLocale(locale.value).catch(() => undefined);
    socket = connectSocket(dispatch, putLocale);
    watch(locale, putLocale);
    // The catalog describes this machine's omp install, not registry state, so the connect
    // that warms the store pulls it too.
    void loadModels();
  }

  function setProjectWorkspaces(map: Record<string, string>): void {
    projectWorkspace.value = map;
    // The invariant is "a selected project carries its own workspace", so a map that
    // arrives or changes after the click has to re-resolve it — otherwise a move, a
    // refresh, or a cold start that resolves after the first click leaves the scope
    // pointing at the wrong group, or at none, which silently widens the board to every
    // workspace. Guarded on the project: selectWorkspace()'s deliberately project-less
    // selection must stay untouched.
    if (selectedProjectId.value) selectedWorkspaceId.value = map[selectedProjectId.value];
  }

  // Scope = a workspace. Clears the project so every project-scoped screen falls back
  // to its "nothing selected" shell instead of showing a stale project. Optional id —
  // same shape as selectSession() below — because a deleted workspace has to leave the
  // scope empty, and there is no other writer: store state is only ever mutated through
  // these actions.
  function selectWorkspace(id?: string): void {
    selectedWorkspaceId.value = id;
    selectedProjectId.value = undefined;
    selectedSessionId.value = undefined;
  }

  // Scope = a project, which ALWAYS carries its own workspace: both rows highlight in
  // the tree, and the board's scope stays the group while «Проєкти» narrows it.
  // One argument on purpose — the notification handler above has only a projectId, and
  // an optional workspace argument would let it highlight a group that does not
  // contain this project. A local-only project has no cloud row, so the map has no
  // entry and the workspace clears, which is the honest answer.
  function selectProject(id: string): void {
    selectedProjectId.value = id;
    selectedWorkspaceId.value = projectWorkspace.value[id];
    selectedSessionId.value = undefined;
  }

  function selectSession(id?: string): void {
    selectedSessionId.value = id;
  }

  // The scope that lists a session: its project — or, for a multi-repo session and whatever hangs
  // off it, its workspace, the only scope that lists it (docs/specs/2026-12-05-multi-repo-tasks.md,
  // decision 4 as amended on 2026-12-07). A scope that already lists it stays: a workspace that
  // holds the project keeps showing it. With none picked «Агенти» shows no agents at all.
  function scopeTo(s: Session): void {
    const workspaceId = projectWorkspace.value[s.projectId];
    if (workspaceId && sessionRepoIds(sessionOwner(s, sessionById)).length > 1) {
      if (selectedProjectId.value || selectedWorkspaceId.value !== workspaceId) selectWorkspace(workspaceId);
      return;
    }
    const inScope =
      selectedProjectId.value === s.projectId ||
      (!selectedProjectId.value && !!selectedWorkspaceId.value && workspaceId === selectedWorkspaceId.value);
    if (!inScope) selectProject(s.projectId);
  }

  // Show a session where it lives: the scope that lists it (scopeTo). A «Синергія» session is
  // only scoped — its page opens it from the route — any other one gets its «Агенти» tab and is
  // selected. The caller routes.
  // `tab` — the tab of its pane to show, instead of the one it was left on.
  function revealSession(s: Session, tab?: string): void {
    scopeTo(s);
    if (s.synergy) return;
    setBucket(bucketOf(s, sessionById));
    selectSession(s.id);
    if (tab) tabRequest.value = { sessionId: s.id, tab };
  }

  // The tab asked for, once; nothing when the operator has gone to another session since.
  function takeTabRequest(): string | undefined {
    const ask = tabRequest.value;
    tabRequest.value = undefined;
    return ask?.sessionId === selectedSessionId.value ? ask?.tab : undefined;
  }

  function setProjectBinding(id: string, localRepoPath: string) {
    return api.setProjectBinding(id, localRepoPath);
  }

  function syncProjects(cloud: Parameters<typeof api.syncProjects>[0], prune = false) {
    return api.syncProjects(cloud, prune);
  }

  function createChat(projectId: string) {
    return api.createChat(projectId);
  }

  function promoteChat(id: string, taskId: string) {
    return api.promoteChat(id, taskId);
  }

  function setOutgoing(id: string, list: OutgoingMessage[]): void {
    const next = { ...outgoing.value };
    if (list.length) next[id] = list;
    else delete next[id];
    outgoing.value = next;
  }

  // Drops the bubbles the transcript now shows as real entries. `entries`: what to settle
  // against when the transcript is not loaded (the one entry just appended).
  function settleOutgoing(id: string, entries: readonly TranscriptEntry[] = transcripts.value[id] ?? []): void {
    const list = outgoing.value[id];
    if (!list?.length) return;
    const left = unsettledOutgoing(list, entries);
    if (left.length !== list.length) setOutgoing(id, left);
  }

  // «Синергія», decision 8: the picks tray and the session browser's URL live in
  // stores/browser.ts, which imports this store; it hands them in here instead (the
  // `onServerEvent` direction), so the decoration stays in the one send every path uses.
  let synergyContextOf: ((id: string) => SynergyContext & { clear: () => void }) | undefined;
  function provideSynergyContext(fn: (id: string) => SynergyContext & { clear: () => void }): void {
    synergyContextOf = fn;
  }

  // The bubble shows at once; the real user entry replaces it when the transcript reports it.
  // A failed send removes the bubble and rethrows, so the caller can hand the text back to the
  // composer. A bubble the transcript never confirms (a native session pastes into its TUI and
  // records nothing) is dropped after PENDING_TIMEOUT_MS. A Синергія session's message gets the
  // current page and the picks tray (lib/synergy-outgoing.ts); the tray empties once it went.
  async function sendMessage(id: string, text: string, mode: MessageMode, images?: ImageInput[], opts: { voice?: boolean } = {}) {
    const ctx = sessionById(id)?.synergy ? synergyContextOf?.(id) : undefined;
    if (ctx) ({ text, images } = synergyOutgoing(text, images ?? [], ctx, globalTr));
    const msg: OutgoingMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      text,
      images: images ?? [],
      at: Date.now(),
    };
    setOutgoing(id, [...(outgoing.value[id] ?? []), msg]);
    const drop = () => setOutgoing(id, (outgoing.value[id] ?? []).filter((m) => m.id !== msg.id));
    try {
      const res = await api.sendMessage(id, text, mode, images, opts.voice);
      trackPrompt(sessionById(id), { mode, voice: !!opts.voice, has_images: !!images?.length });
      if (ctx?.picks.length) ctx.clear();
      settleOutgoing(id);
      if (outgoing.value[id]?.some((m) => m.id === msg.id)) setTimeout(drop, PENDING_TIMEOUT_MS);
      return res;
    } catch (e) {
      drop();
      throw e;
    }
  }

  // The composer's effort chip. No optimistic patch: the api answers with the saved row AND
  // broadcasts `session_update`, so the chip follows what omp actually accepted.
  function setEffort(id: string, level: ThinkingLevel) {
    return api.setEffort(id, level);
  }

  // Read until it has models, then kept for the window's life. An empty answer is not final: omp
  // may be installed or signed in while the window is open, so stores/omp-check.ts calls this again
  // whenever its check finds omp working. Failures are swallowed: the pickers name the cause.
  function loadModels(): Promise<void> {
    if (models.value.length) return Promise.resolve();
    modelsInFlight ??= readModels().finally(() => {
      modelsInFlight = undefined;
    });
    return modelsInFlight;
  }

  async function readModels(): Promise<void> {
    modelsLoading.value = true;
    try {
      models.value = await api.models();
    } catch {
      // Left empty on purpose — see above.
    } finally {
      modelsLoading.value = false;
    }
  }

  // Change a running session's model/effort from the composer. Nothing swallowed: the api's
  // 400 carries omp's own sentence and the caller has a form to keep open.
  function setSessionModel(id: string, patch: { model?: string; provider?: string; effort?: ThinkingLevel }) {
    return api.setSessionModel(id, patch);
  }

  function answerUi(id: string, res: RpcExtensionUIResponse) {
    return api.answerUi(id, res);
  }

  function stopSession(id: string) {
    return api.stopSession(id);
  }

  function deleteSession(id: string) {
    return api.deleteSession(id);
  }

  function branchSession(id: string) {
    return api.branchSession(id);
  }

  function reviewSession(id: string) {
    return api.reviewSession(id);
  }

  function mergeBranch(id: string, summary?: string) {
    return api.mergeBranch(id, summary);
  }

  // «Виконати тестування» (docs/specs/2026-11-04-qa-tester-agent.md): the api answers with the
  // tester child, which the caller selects. The child's own row also arrives as session_update.
  function runTester(id: string, scope: QaRunScope) {
    trackFeature('qa_run');
    return api.runTester(id, scope);
  }

  function getTesterSettings(projectId: string) {
    return api.getTesterSettings(projectId);
  }

  function putTesterSettings(projectId: string, settings: TesterSettings) {
    return api.putTesterSettings(projectId, settings);
  }

  function archiveSession(id: string) {
    return api.archiveSession(id);
  }

  function unarchiveSession(id: string) {
    return api.unarchiveSession(id);
  }

  function renameSession(id: string, name: string) {
    return api.renameSession(id, name);
  }

  // One version, new or changed, into a session whose versions were read (see `portGuides`).
  function putPortGuide(sessionId: string, guide: PortGuideVersion): void {
    const list = portGuides.value[sessionId];
    if (!list) return;
    const next = [...list.filter((v) => v.version !== guide.version), guide].sort((a, b) => a.version - b.version);
    portGuides.value = { ...portGuides.value, [sessionId]: next };
  }

  // A feature-port session's guide versions (see `portGuides`). The api's answer replaces the list.
  // A first read that fails leaves an empty list, so the log falls back to plain tool rows instead
  // of a skeleton that never ends; the caller reports the error.
  async function loadPortGuides(id: string): Promise<void> {
    try {
      const versions = await api.portGuides(id);
      portGuides.value = { ...portGuides.value, [id]: versions };
    } catch (e) {
      if (!portGuides.value[id]) portGuides.value = { ...portGuides.value, [id]: [] };
      throw e;
    }
  }

  // One delegation, new or moved on, into a session whose list was read (see `delegations`).
  function putDelegation(d: Delegation): void {
    const list = delegations.value[d.sessionId];
    if (!list) return;
    const next = list.some((x) => x.id === d.id) ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d];
    delegations.value = { ...delegations.value, [d.sessionId]: next };
  }

  // Several cards of one log ask at once: one request answers them all. A failed first read leaves
  // an empty list, as `loadPortGuides` does.
  const delegationReads = new Map<string, Promise<void>>();
  function loadDelegations(id: string): Promise<void> {
    const running = delegationReads.get(id);
    if (running) return running;
    const read = api
      .delegations(id)
      .then((list) => void (delegations.value = { ...delegations.value, [id]: list }))
      .catch((e: unknown) => {
        delegations.value = { ...delegations.value, [id]: [] };
        notify(e instanceof Error ? e.message : String(e), 'error');
      })
      .finally(() => delegationReads.delete(id));
    delegationReads.set(id, read);
    return read;
  }

  async function loadTranscript(id: string) {
    const entries = await api.loadTranscript(id);
    putTranscript(id, entries);
    settleOutgoing(id);
    return entries;
  }

  // Wake a dormant session and pull its history back. The server broadcasts
  // `transcript_reset` from the resume itself, so the refetch is belt-and-braces: it also
  // covers the already-live case, where the server has nothing new to announce.
  async function resumeSession(id: string) {
    await api.resumeSession(id);
    return loadTranscript(id);
  }

  // «Продовжити» of a `stopped` session: the agent goes on, not only its log comes back.
  async function continueSession(id: string) {
    const s = await api.continueSession(id);
    putSession(s);
  }

  // A message that waited for a slot and was not delivered. Each returns the row, which also
  // arrives as `session_update`; the log arrives as `transcript_reset`.
  async function resendUndelivered(id: string): Promise<Session> {
    const s = await api.resendUndelivered(id);
    putSession(s);
    return s;
  }

  async function discardUndelivered(id: string): Promise<void> {
    putSession(await api.discardUndelivered(id));
  }

  // «Запустити зараз» on a session waiting for an agent slot: the api starts it past the
  // limit and returns the row, which also arrives as `session_update`.
  async function runSessionNow(id: string) {
    const s = await api.runSessionNow(id);
    putSession(s);
  }

  // A session paused on the plan's usage limit (docs/specs/2026-12-03-usage-limit-pause.md,
  // decision 6): «Продовжити зараз» and «Скасувати автопродовження». Each returns the row, which
  // also arrives as `session_update`.
  async function resumeAfterLimit(id: string) {
    const s = await api.resumeAfterLimit(id);
    putSession(s);
  }

  async function cancelLimitResume(id: string) {
    const s = await api.cancelLimitResume(id);
    putSession(s);
  }

  // «Відповідь не потрібна» (docs/specs/2026-12-29-awaiting-reply.md): the mark goes, the session stays.
  async function dismissReply(id: string) {
    const s = await api.dismissReply(id);
    putSession(s);
  }

  // The answer of a start/stop comes first; the state change it causes arrives as
  // `preview_update`. Each resolves once the store shows that change (or after the pending
  // cap), so the ▶ / ◼ keeps spinning until the row can show the result.
  function untilPreview(id: string, done: (s: PreviewState | undefined) => boolean): Promise<void> {
    if (done(previews.value[id])) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        stop();
        clearTimeout(timer);
        resolve();
      };
      const stop = watch(() => previews.value[id], (s) => {
        if (done(s)) finish();
      });
      const timer = setTimeout(finish, PENDING_TIMEOUT_MS);
    });
  }
  const previewLive = (s: PreviewState | undefined): boolean => s?.phase === 'starting' || s?.phase === 'running';

  // `restart`: stop first (↻). An already starting/running preview answers with its state.
  // `device`: the platform and base device of a Mobile start (KDevicePane); a base other than
  // the session's clone re-clones it (docs/specs/2026-11-03-mobile-device-preview.md, decision 6).
  async function startPreview(id: string, restart = false, device: { platform?: DevicePlatform; base?: string } = {}) {
    const before = previews.value[id];
    const state = await api.startPreview(id, { restart, ...device });
    trackFeature(device.platform ? 'device_preview' : 'live_preview', { restart, ...(device.platform ? { platform: device.platform } : {}) });
    if (restart || !previewLive(before)) await untilPreview(id, (s) => s !== before && s !== undefined);
    return state;
  }

  // «Запустити застосунок» after the app exited (decision 11): resolves once the store shows a
  // state other than the one it was pressed on — the app running again, or anything that ended it.
  async function launchPreviewApp(id: string) {
    const before = previews.value[id];
    await api.previewApp(id, 'launch');
    await untilPreview(id, (s) => s !== before);
  }

  async function stopPreview(id: string) {
    await api.stopPreview(id);
    await untilPreview(id, (s) => !previewLive(s));
  }

  function previewInfo(id: string) {
    return api.previewInfo(id);
  }

  function previewLogs(id: string, step: string, since: number) {
    return api.previewLogs(id, step, since);
  }

  function configurePreview(id: string) {
    return api.configurePreview(id);
  }

  // «Репозиторій» of the preview row (multi-repo decision 7); the pick arrives as `session_update`.
  function setPreviewRepo(id: string, projectId: string) {
    return api.setPreviewRepo(id, projectId);
  }

  // «Додати репозиторій» (multi-repo decision 8); the session with its new set arrives as `session_update`.
  function addSessionRepo(id: string, projectId: string) {
    return api.addSessionRepo(id, projectId);
  }

  function worktreeSetup(id: string) {
    return api.worktreeSetup(id);
  }

  function worktreeSetupLogs(id: string, since: number) {
    return api.worktreeSetupLogs(id, since);
  }

  function rerunWorktreeSetup(id: string) {
    return api.rerunWorktreeSetup(id);
  }

  function configureWorktreeSetup(id: string) {
    return api.configureWorktreeSetup(id);
  }

  function projectWorktreeSetup(projectId: string) {
    return api.projectWorktreeSetup(projectId);
  }

  // The launched session is applied at once, as its `session_update` will be, so opening it right
  // after (cuk.openSession reads `sessions`) finds the row.
  async function configureProjectWorktreeSetup(projectId: string): Promise<Session> {
    const session = await api.configureProjectWorktreeSetup(projectId);
    reduce({ type: 'session_update', session });
    return session;
  }

  async function startFindingsTriage(projectId: string, findingIds: readonly string[]): Promise<Session> {
    const session = await api.startFindingsTriage(projectId, findingIds);
    reduce({ type: 'session_update', session });
    return session;
  }

  function listBranches(id: string) {
    return api.listBranches(id);
  }

  function pullProject(id: string) {
    return api.pullProject(id);
  }

  function openProjectFolder(id: string, target: 'editor' | 'reveal') {
    return api.openProjectFolder(id, target);
  }

  function getEnv(id: string, file?: string) {
    return api.getEnv(id, file);
  }

  function saveEnv(id: string, patch: { file?: string; set?: Record<string, string>; remove?: string[] }) {
    return api.saveEnv(id, patch);
  }

  function getSessionEnv(id: string) {
    return api.getSessionEnv(id);
  }

  function saveSessionEnv(id: string, edits: { set?: Record<string, string>; remove?: string[] }) {
    return api.saveSessionEnv(id, edits);
  }

  function finishInfo(id: string) {
    return api.finishInfo(id);
  }

  function prCheck(id: string) {
    return api.prCheck(id);
  }

  // `repo`: one repository of a multi-repo session (its project id); absent = a «Файли» path.
  function fileDiff(id: string, path: string, repo?: string) {
    return api.fileDiff(id, path, repo);
  }

  function sessionTree(id: string, path: string) {
    return api.sessionTree(id, path);
  }

  function sessionFile(id: string, path: string, repo?: string) {
    return api.sessionFile(id, path, repo);
  }

  function sessionRaw(id: string, path: string, repo?: string) {
    return api.sessionRaw(id, path, repo);
  }

  function projectTree(id: string, path: string) {
    return api.projectTree(id, path);
  }

  function projectFile(id: string, path: string) {
    return api.projectFile(id, path);
  }

  function projectRaw(id: string, path: string) {
    return api.projectRaw(id, path);
  }

  // The api stops the preview on finish and on close; `preview_update` reports it.
  function finishSession(id: string) {
    return api.finish(id);
  }

  function closeMerged(id: string) {
    return api.closeMerged(id);
  }

  function createPr(id: string, skipCheck = false) {
    return api.createPr(id, skipCheck);
  }

  function skipCheck(id: string) {
    return api.skipCheck(id);
  }

  function handCheckFindings(id: string) {
    return api.handCheckFindings(id);
  }
  function fileCheckFinding(id: string, finding: number) {
    return api.fileCheckFinding(id, finding);
  }

  function commitChanges(id: string) {
    return api.commitChanges(id);
  }

  function completeDocs(id: string) {
    return api.completeDocs(id);
  }

  function writeDoc(id: string, kind: DocsWriteKind) {
    return api.writeDoc(id, kind);
  }

  // «Синергія» (docs/specs/2026-11-06-synergy.md).
  function createSynergy(body: Parameters<typeof api.createSynergy>[0]) {
    return api.createSynergy(body);
  }

  function synergySteps(id: string): Promise<SynergyStepsView> {
    return api.synergySteps(id);
  }

  function restoreSynergy(id: string, sha: string): Promise<SynergyStepsView> {
    return api.restoreSynergy(id, sha);
  }

  // The row comes back without `synergy`: applied at once, as its `session_update` will be, so
  // selecting it on «Агенти» right after does not bounce back to «Синергія» (MainLayout's
  // redirect reads the row).
  async function implementSynergy(id: string, taskId: string): Promise<Session> {
    const session = await api.implementSynergy(id, taskId);
    reduce({ type: 'session_update', session });
    return session;
  }

  // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decision 9): a check
  // that ends with findings left open, or that did not happen, is announced once, on the
  // transition — and so is the end of the operator's own ⚖, which nothing else follows. The toast
  // opens the session, where the «Перевірка» stage lists the findings. `info`: none of these is
  // an error of the app.
  function announceCheck(before: Session | undefined, s: Session): void {
    const c = s.check;
    if (!c || !reviewCheckActive(before?.check) || before?.check?.id !== c.id) return;
    const open = { label: globalTr.t('reviewCheck.notify.open'), run: () => { scopeTo(s); selectSession(s.id); } };
    if (c.state === 'unresolved') notify(globalTr.t('reviewCheck.notify.unresolved', { name: s.name, n: unresolvedFindings(c.findings).length }), 'info', 15_000, open);
    else if (c.state === 'failed') notify(globalTr.t('reviewCheck.notify.failed', { name: s.name, reason: globalTr.t(`reviewCheck.reason.${c.reason ?? 'reviewer_error'}`) }), 'info', 15_000, open);
    else if (c.state === 'passed' && c.trigger === 'manual') notify(globalTr.t('reviewCheck.notify.passed', { name: s.name }), 'info', 8000, open);
  }

  // Minimal transient notifications. notify() pushes a toast that auto-dismisses;
  // components read `toasts` and may dismiss one early.
  function notify(message: string, kind: Toast['kind'] = 'info', ms = 4000, action?: Toast['action']) {
    if (kind === 'error') trackErrorShown(message);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    toasts.value = [...toasts.value, { id, message, kind, ...(action ? { action } : {}) }];
    setTimeout(() => dismissToast(id), ms);
  }

  function dismissToast(id: string) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  function openEditor(id: string) {
    return api.openEditor(id);
  }

  function resolveConflict(id: string) {
    return api.resolveConflict(id);
  }

  function fixPrConflict(id: string) {
    return api.fixPrConflict(id);
  }

  function restartSession(id: string) {
    return api.restartSession(id);
  }

  function reopenSession(id: string) {
    return api.reopenSession(id);
  }

  return {
    projects,
    sessions,
    sessionById,
    transcripts,
    portGuides,
    loadPortGuides,
    putPortGuide,
    delegations,
    loadDelegations,
    putDelegation,
    outgoing,
    snapshotReceived,
    selectedProjectId,
    selectedSessionId,
    selectedWorkspaceId,
    projectWorkspace,
    setProjectWorkspaces,
    selectWorkspace,
    selectedBucket,
    setBucket,
    fileManagerVisible,
    fileManagerSide,
    toggleFileManager,
    fileSourcePick,
    pickFileSource,
    fileOpenRequest,
    openSessionFile,
    connect,
    onServerEvent,
    selectProject,
    selectSession,
    tabRequest,
    takeTabRequest,
    revealSession,
    captureSessionId,
    captureRequest,
    createChat,
    promoteChat,
    sendMessage,
    resendUndelivered,
    discardUndelivered,
    provideSynergyContext,
    setEffort,
    models,
    modelsLoading,
    loadModels,
    setSessionModel,
    answerUi,
    stopSession,
    deleteSession,
    branchSession,
    reviewSession,
    mergeBranch,
    runTester,
    getTesterSettings,
    putTesterSettings,
    reopenSession,
    loadTranscript,
    holdTranscript,
    subagents,
    resumeSession,
    continueSession,
    runSessionNow,
    resumeAfterLimit,
    cancelLimitResume,
    dismissReply,
    previews,
    synergyStepsRev,
    startPreview,
    stopPreview,
    previewInfo,
    previewLogs,
    configurePreview,
    setPreviewRepo,
    addSessionRepo,
    worktreeSetup,
    worktreeSetupLogs,
    rerunWorktreeSetup,
    configureWorktreeSetup,
    projectWorktreeSetup,
    configureProjectWorktreeSetup,
    startFindingsTriage,
    findingsRev,
    docsIndexRev,
    launchPreviewApp,
    setProjectBinding,
    syncProjects,
    listBranches,
    pullProject,
    openProjectFolder,
    getEnv,
    saveEnv,
    getSessionEnv,
    saveSessionEnv,
    finishInfo,
    prCheck,
    fileDiff,
    sessionTree,
    sessionFile,
    sessionRaw,
    projectTree,
    projectFile,
    projectRaw,
    finishSession,
    closeMerged,
    createPr,
    skipCheck,
    handCheckFindings,
    fileCheckFinding,
    commitChanges,
    completeDocs,
    writeDoc,
    createSynergy,
    synergySteps,
    restoreSynergy,
    implementSynergy,
    archiveSession,
    unarchiveSession,
    renameSession,
    toasts,
    notify,
    dismissToast,
    openEditor,
    resolveConflict,
    fixPrConflict,
    restartSession,
  };
});
