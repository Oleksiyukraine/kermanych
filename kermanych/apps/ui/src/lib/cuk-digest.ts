// apps/ui/src/lib/cuk-digest.ts
// What ЦУК is told about the app every turn, pure: the session, board and scheduled-task rows of
// the context block, and how the executor finds a session the model named by its `ref`
// (docs/specs/2026-11-04-cuk-control-console.md, decision 5;
// docs/specs/2026-11-06-scheduled-tasks.md, «Defaults → Skills»). Also the work state — the open
// findings, the plan's windows, the pull requests, the schedule's last results, the roster's names
// (docs/specs/2027-01-02-cuk-work-state-digest.md).
import {
  describeSchedule,
  FINDING_KINDS,
  formatZonedWall,
  type CukBoardRow,
  type CukFindings,
  type CukPlanRow,
  type CukPrCi,
  type CukPrRow,
  type CukScheduleRow,
  type CukSessionRow,
  type FindingKind,
  type PrLoopCi,
  type PrLoopState,
  type ProjectFinding,
  type ScheduledTask,
  type ScheduleRunReason,
  type Session,
  type SubscriptionUsage,
} from '@kermanych/core';
// Directly from core's status module, like lib/attention.ts (see the note there).
import { shownStatus } from '@kermanych/core/status';
import type { Task, WorkspaceMember } from '@kermanych/cloud';
import { handleOf } from './members';
import { prNumberFromUrl } from './status-line';
import { boardTasks } from './tasks-view';

// How many rows of each a turn carries. Enough for any one person's machine and board; the
// count of the rest travels too, so «їх більше» can be said honestly.
export const CUK_MAX_SESSIONS = 60;
export const CUK_MAX_ARCHIVED = 10;
export const CUK_MAX_BOARD = 50;
export const CUK_MAX_FINDINGS = 20;
export const CUK_MAX_MEMBERS = 100;

// The handle a session is named by in the prompt: the head of its id. Eight characters of a
// uuid are unique on one machine by a wide margin; `findSessionByRef` refuses a clash anyway.
export function sessionRef(id: string): string {
  return id.slice(0, 8);
}

// Statuses that say a card on the board is finished; the digest leaves those cards out.
const CLOSED_TASK: Record<string, true> = { merged: true, done: true };

// Live sessions first — the ones waiting for an answer at the very top, then the rest by
// latest activity — and after them the most recent archived ones, so «розархівуй» has a
// session to name. Merged sessions, project chats and «Тестування» runs' agents (`testRun`,
// that page's own) are not the console's business.
export function cukSessionRows(
  sessions: readonly Session[],
  projectName: (projectId: string) => string,
  previewOn: (sessionId: string) => boolean,
  prsOf: (session: Session) => CukPrRow[] = () => [],
): { rows: CukSessionRow[]; omitted: number } {
  const eligible = sessions.filter((s) => s.kind !== 'chat' && !s.testRun && s.status !== 'merged');
  const waiting = (s: Session): boolean => shownStatus(s) === 'waiting_input' || !!s.pendingUiRequest;
  const recent = (a: Session, b: Session): number => b.lastActivityAt.localeCompare(a.lastActivityAt);
  const live = eligible.filter((s) => !s.archived).sort((a, b) => Number(waiting(b)) - Number(waiting(a)) || recent(a, b));
  const archived = eligible.filter((s) => s.archived).sort(recent);
  const picked = [...live.slice(0, CUK_MAX_SESSIONS), ...archived.slice(0, CUK_MAX_ARCHIVED)];
  return {
    rows: picked.map((s) => {
      const pr = prsOf(s);
      return {
        ref: sessionRef(s.id),
        project: projectName(s.projectId),
        name: s.name,
        kind: s.synergy ? 'synergy' : s.kind,
        status: s.status,
        waiting: waiting(s),
        archived: !!s.archived,
        ...(previewOn(s.id) ? { preview: true } : {}),
        ...(pr.length ? { pr } : {}),
      };
    }),
    omitted: eligible.length - picked.length,
  };
}

// The CI as the status line weighs it (lib/status-line.ts `prStages`): a failure first, then a check
// that hangs. A part the token may not read leaves «green» and «no checks» unproven.
function prCi(ci: PrLoopCi): CukPrCi {
  if (ci.state === 'failure') return 'failure';
  if (ci.stuckMin !== undefined) return 'stuck';
  return ci.checksDenied && ci.state !== 'pending' ? 'unknown' : ci.state;
}

// One pull request from the loop's state; without one (not polled yet, no token, the host silent) only
// the number its stored address names.
function prRow(state: PrLoopState | undefined, url: string | undefined, repo: string | undefined): CukPrRow | undefined {
  const number = state?.pr?.number ?? prNumberFromUrl(url);
  if (number === undefined) return undefined;
  const row: CukPrRow = { number, ...(repo ? { repo } : {}) };
  if (!state?.pr) return row;
  row.state = state.pr.state;
  if (state.pr.state !== 'open') return row;
  const comments = state.review.pending + state.review.untrusted.length;
  return {
    ...row,
    ci: prCi(state.ci),
    review: state.review.decision,
    ...(comments ? { comments } : {}),
    ...(state.mergeable === 'conflict' ? { conflict: true } : {}),
    ...(state.loop.phase === 'paused' || state.loop.phase === 'manual_ready' ? { waits: true } : {}),
  };
}

// A session's pull requests: its own repository's, then each linked one's under its project's name.
export function cukPrRows(
  s: Pick<Session, 'prUrl' | 'extraRepos'>,
  own: PrLoopState | undefined,
  linked: Readonly<Record<string, PrLoopState>> = {},
  projectName: (projectId: string) => string,
): CukPrRow[] {
  const urls = new Map((s.extraRepos ?? []).map((r) => [r.projectId, r.prUrl]));
  const repos = new Set([...urls.keys(), ...Object.keys(linked)]);
  return [prRow(own, s.prUrl, undefined), ...[...repos].map((id) => prRow(linked[id], urls.get(id), projectName(id) || id))].filter((p) => p !== undefined);
}

// The open findings as `GET /findings` lists them, newest first: the titles of the newest, and how
// many of each kind there are in all. The context and the evidence stay in «Знахідки».
export function cukFindings(list: readonly ProjectFinding[], projectName: (projectId: string) => string, timeZone: string): CukFindings {
  const counts = Object.fromEntries(FINDING_KINDS.map((k) => [k, 0])) as Record<FindingKind, number>;
  for (const f of list) counts[f.kind]++;
  return {
    rows: list.slice(0, CUK_MAX_FINDINGS).map((f) => ({
      kind: f.kind,
      title: f.title,
      project: projectName(f.projectId),
      date: formatZonedWall(new Date(f.createdAt), timeZone).slice(0, 10),
    })),
    counts,
  };
}

// The plan's windows, resets on the operator's wall clock. A window whose reset has passed since the
// last poll tells a figure that no longer holds: it is left out until the next one.
export function cukPlanRows(usage: SubscriptionUsage | undefined, timeZone: string, now: Date): CukPlanRow[] {
  return (usage?.providers ?? []).flatMap((p) => {
    const windows = p.windows
      .filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now.getTime())
      .map((w) => ({ label: w.label, usedPercent: w.usedPercent, ...(w.resetsAt ? { resets: formatZonedWall(new Date(w.resetsAt), timeZone) } : {}) }));
    return windows.length ? [{ provider: p.provider, windows }] : [];
  });
}

// The names a card may be assigned to, as the board shows them. Someone whose profile cannot be read
// has only an id, and a name that is an e-mail address is one too: neither leaves the app (decision 10).
export function cukMemberNames(roster: readonly WorkspaceMember[]): string[] {
  return roster
    .filter((m) => handleOf(m) !== m.userId && !handleOf(m).includes('@'))
    .map(handleOf)
    .slice(0, CUK_MAX_MEMBERS);
}

// The board's open cards, the ones the kanban itself would show, newest first.
export function cukBoardRows(
  tasks: readonly Task[],
  projectName: (projectId: string) => string,
  assigneeName: (task: Task) => string,
): { rows: CukBoardRow[]; omitted: number } {
  const open = boardTasks([...tasks]).filter((t) => !CLOSED_TASK[t.status]);
  return {
    rows: open.slice(0, CUK_MAX_BOARD).map((t) => ({
      title: t.title,
      project: projectName(t.projectId),
      status: t.status,
      assignee: assigneeName(t),
    })),
    omitted: Math.max(0, open.length - CUK_MAX_BOARD),
  };
}

// Every scheduled task, enabled or paused — «увімкни вітаміни» must find a paused one. `when` is
// in Ukrainian whatever the screen's language: it is the model's reading, like the prompt. `next`
// is the wall clock in the task's own zone, and so is the last run's start. `reasonWords`: the
// screens' sentence for why a run was skipped or failed.
export function cukScheduleRows(
  tasks: readonly ScheduledTask[],
  projectName: (projectId: string) => string,
  reasonWords: (reason: ScheduleRunReason) => string,
): CukScheduleRow[] {
  return tasks.map((t) => {
    const last = t.lastRun;
    return {
      ref: sessionRef(t.id),
      name: t.name,
      type: t.kind,
      projects: t.projectIds.map(projectName).filter(Boolean),
      when: describeSchedule(t.schedule, 'uk'),
      ...(t.nextAt ? { next: formatZonedWall(new Date(t.nextAt), t.timeZone) } : {}),
      ...(last
        ? {
            last: {
              at: formatZonedWall(new Date(last.startedAt), t.timeZone),
              status: last.status,
              ...(last.reason ? { reason: reasonWords(last.reason) } : {}),
              ...(last.summary ? { summary: last.summary } : {}),
            },
          }
        : {}),
      enabled: t.enabled,
    };
  });
}

// The session a `ref` names: an exact id, or the one session whose id starts with it. Two
// matches name nobody — the executor says so rather than picking one. A «Тестування» run's agent
// is never named: the digest leaves it out, so the console must not act on it either.
export function findSessionByRef(sessions: readonly Session[], ref: string): Session | undefined {
  const wanted = ref.trim().toLowerCase();
  if (!wanted) return undefined;
  const named = sessions.filter((s) => !s.testRun);
  const exact = named.find((s) => s.id.toLowerCase() === wanted);
  if (exact) return exact;
  const hits = named.filter((s) => s.id.toLowerCase().startsWith(wanted));
  return hits.length === 1 ? hits[0] : undefined;
}
