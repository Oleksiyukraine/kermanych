// apps/ui/src/lib/attention.ts
// What a sidebar row tells the operator about a project: does it need them, and how badly.
// One rule for the project rows and the workspace rows above them, so a folded workspace
// and the projects it hides can never disagree. The Dock icon's number and bounce
// (docs/specs/2026-11-01-dock-attention.md) read the same rule.
import { isTracked, reviewCheckActive, type Session, type SessionStatus } from '@kermanych/core';
// Import from core's status module directly (not the barrel): @kermanych/core is a CJS
// workspace dep whose named exports vite/rollup only sees once its dist is commonjs-
// transformed (see quasar.config commonjsOptions.include); status.js has a direct export.
import { awaitsReply, shouldNotify, turnFailed, waitingDelegations } from '@kermanych/core/status';
// `isTracked` (which sessions are work the operator tracks) is core's (packages/core/src/buckets.ts):
// the phone of «Пульт» lists exactly the sessions these marks count.
import { agentsOrder } from './agents-board';
import { listedUnder, sessionOwner, sessionRepoIds } from './task-repos';

// How many of the project's sessions sit in each state that deserves a mark.
//   input   — waits for the operator's answer: blocked on an interactive question
//             (`waiting_input`), or its turn ended on one asked in plain text (core `awaitsReply`)
//   error   — crashed, conflicted, stopped by an error of the model's provider (core `turnFailed`),
//             or silent mid-turn for so long that the api marked it (`stalled`); a human has to untangle it
//   proposal — its agent handed tasks over («Доручення») and they wait for a decision; opening the
//             session does not clear it, only the decisions do
//   running — queued or working
//   result  — finished (`done` / `in_review`) and not opened since it last moved; opening it does
//             not clear `input`, only an answer does
// A session is in one of them, except that `proposal` stands beside any other: an agent at work, or
// one that failed, may have tasks waiting too.
export type AttentionState = 'input' | 'proposal' | 'running' | 'error' | 'result';
// `yourTurn` — the sessions with anything but `running`, each counted once however many states it is
// in («ваш хід»): the Dock icon's number, the sidebar's marks without «працює».
export type Attention = Record<AttentionState | 'yourTurn', number>;

// The mark a row wears: the highest-priority state with a non-zero count, or nothing.
export type AttentionLevel = AttentionState | 'idle';

// Priority order, highest first. «Needs an answer» outranks «running»: next to a working
// agent the blocked one is what needs the operator, and a count of working ones must not hide it.
// Nor must it hide proposed tasks: they wait for hours without one more notification.
// The pills outrank the error dot: an old crash nobody archived must not
// hide that a project has agents at work right now. The error is not lost under a pill —
// `flagsError` puts the dot on the pill's corner — and it outranks the unread ring, because
// nothing will fix it on its own.
export const ATTENTION_ORDER: readonly AttentionState[] = ['input', 'proposal', 'running', 'error', 'result'];

export const NO_ATTENTION: Readonly<Attention> = Object.freeze({ input: 0, proposal: 0, running: 0, error: 0, result: 0, yourTurn: 0 });
const COUNTS = Object.keys(NO_ATTENTION) as (keyof Attention)[];

export function levelOf(a: Attention): AttentionLevel {
  return ATTENTION_ORDER.find((k) => a[k] > 0) ?? 'idle';
}

// A pill (input / proposal / running) is the mark, yet something also failed: the pill carries the
// error dot on its corner, so neither live agents nor a crash disappear behind the other.
export function flagsError(a: Attention): boolean {
  const level = levelOf(a);
  return (level === 'input' || level === 'proposal' || level === 'running') && a.error > 0;
}

export function sumAttention(list: Iterable<Attention>): Attention {
  const total = { ...NO_ATTENTION };
  for (const a of list) for (const k of COUNTS) total[k] += a[k];
  return total;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

// The rows of a sidebar row's tooltip: every non-zero state, highest first, because the mark itself
// only carries the top one. Each stands beside its own mark (lib/tip.ts draws it), so the tooltip
// is also where a colour is explained. Count-agnostic phrasing («працює: 3») — Ukrainian would
// otherwise need three plural forms per state. `t` is vue-i18n's, passed in so this stays a plain
// module the tests can load.
export function attentionRows(a: Attention, t: Translate): { mark: AttentionState; text: string }[] {
  return ATTENTION_ORDER.filter((k) => a[k] > 0).map((k) => ({ mark: k, text: t(`kit.attention.${k}`, { count: a[k] }) }));
}

// The same in one line: the row's accessible name, and a tooltip of plain text.
export function describeAttention(a: Attention, t: Translate): string {
  const parts = attentionRows(a, t).map((r) => r.text);
  return ` · ${parts.length ? parts.join(' · ') : t('kit.attention.none')}`;
}

// A result is unread when the session moved after the operator last looked at it. The
// baseline stands in for «looked at» on every session the operator never opened on this
// machine since the mark existed — without it, every historic `done` would light up.
// Compared as instants rather than strings: the api writes toISOString(), but a string
// comparison would silently break on the first timestamp that arrives in another offset.
export function isUnseen(lastActivityAt: string, seenAt: string | undefined, baseline: string): boolean {
  const moved = Date.parse(lastActivityAt);
  const seen = Math.max(Date.parse(baseline), seenAt ? Date.parse(seenAt) : -Infinity);
  return moved > seen;
}

// Per project, over the tracked sessions. `stopped` gets no mark — the operator stopped it, so
// there is nothing new to read — unless an error of the model's provider did. A «Тестування» run's
// agent (`testRun`) and a «Синергія» prototype are not tracked (core `isTracked`): each lives on its
// own page only.
//   all  — a session counts once, under its own project, so the per-project figures can be summed
//          into a workspace's or the Dock's.
//   rows — the marks beside a project's own row, which leave a multi-repo session (and whatever
//          hangs off it) out: it is listed under its workspace only
//          (docs/specs/2026-12-05-multi-repo-tasks.md, decision 4 as amended on 2026-12-07), so the
//          workspace's sum is the one mark it raises.
export type AttentionViews = { all: Map<string, Attention>; rows: Map<string, Attention> };

// Both views in ONE pass. `previous`: the last result — a project whose counts did not change
// keeps its very `Attention` object, and a view where nothing changed is that same Map (and both
// unchanged → the same `AttentionViews`), so the sidebar rows fed from it do not re-render on a
// session event that moved no mark.
export function attentionViews(
  sessions: readonly Session[],
  unseen: (s: Session) => boolean,
  previous?: AttentionViews,
): AttentionViews {
  const byId = new Map<string, Session>();
  for (const s of sessions) byId.set(s.id, s);
  const parent = (id: string): Session | undefined => byId.get(id);
  const all = new Map<string, Attention>();
  const rows = new Map<string, Attention>();
  const bump = (map: Map<string, Attention>, projectId: string, states: readonly AttentionState[]): void => {
    let a = map.get(projectId);
    if (!a) map.set(projectId, (a = { ...NO_ATTENTION }));
    for (const k of states) a[k]++;
    if (states.some((k) => k !== 'running')) a.yourTurn++;
  };
  for (const s of sessions) {
    if (!isTracked(s, parent)) continue;
    const states = statesOf(s, unseen);
    if (!states.length) continue;
    bump(all, s.projectId, states);
    if (sessionRepoIds(sessionOwner(s, parent)).length <= 1) bump(rows, s.projectId, states);
  }
  const next = { all: reuseAttention(all, previous?.all), rows: reuseAttention(rows, previous?.rows) };
  return previous && next.all === previous.all && next.rows === previous.rows ? previous : next;
}

const sameAttention = (a: Attention, b: Attention): boolean => COUNTS.every((k) => a[k] === b[k]);

// Swaps every entry equal to the previous one for that previous object; the previous Map itself
// when nothing differs. Also for maps derived from these (MainLayout's workspace sums).
export function reuseAttention(next: Map<string, Attention>, prev: Map<string, Attention> | undefined): Map<string, Attention> {
  if (!prev) return next;
  let same = next.size === prev.size;
  for (const [id, a] of next) {
    const old = prev.get(id);
    if (old && sameAttention(old, a)) next.set(id, old);
    else same = false;
  }
  return same ? prev : next;
}

// The moment a tracked session's turn passes to the operator: it moves INTO `waiting_input`,
// `error`, `conflict`, `done` or `in_review` from another status, or its running turn ends in an
// error of the model's provider (core `turnFailed`). The Dock bounces on it, and the pop-up fires on
// it. Not tied to «unread»: a result that lands in the agent open on screen is read at once, yet the
// operator may be in another app — and macOS bounces only then anyway.
// A turn «Петля після ПР» started (`loopTurn`) settling at `done` / `in_review` is not the
// operator's turn: the loop announces what needs them on its own (stores/pr-loop.ts,
// docs/specs/2026-11-23-pr-feedback-loop.md, decision 10). A question, a failure or a conflict
// in that turn still is. Nor is a turn that ends `done` while «Перевірка перед ПР» runs: the agent
// answered the findings, and «Ревізор» has the ball (docs/specs/2026-12-22-agent-team-workflow.md) —
// or before it starts, when the agent asked for its PR and Kermanych goes on (`prPending`).
export function isYourTurnEvent(
  prev: SessionStatus | undefined,
  s: Session,
  parent: (id: string) => Session | undefined,
): boolean {
  if (s.loopTurn && (s.status === 'in_review' || s.status === 'done')) return false;
  if (s.status === 'done' && (s.prPending || reviewCheckActive(s.check))) return false;
  // A «Тестування» run's agent settles on that page; its runs announce nothing here.
  const failed = turnFailed(s) && prev !== undefined && isRunningStatus(prev);
  return !s.testRun && (failed || shouldNotify(prev, s.status)) && isTracked(s, parent);
}

// The api's watchdog has just marked the running turn as stalled
// (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md). Beside the tracked sessions it is
// announced for a «Тестування» run too: nobody watches one, and it would hang to its time limit.
export function isStallEvent(before: Session | undefined, s: Session, parent: (id: string) => Session | undefined): boolean {
  return !!s.stalled && !before?.stalled && (!!s.testRun || isTracked(s, parent));
}

// Which session a switch to a project opens. Unlike the mark's order, a failure and an unread
// result come before a working agent: that one needs nothing from the operator yet.
const PICK_ORDER: readonly AttentionState[] = ['input', 'error', 'proposal', 'result', 'running'];

// The session of the project that needs the operator most, among those «Агенти» lists under it.
// Equals — and sessions that need nothing — go by the list's own order, so the pick is the topmost
// such card; a project's only session is therefore always the pick. `undefined`: the list is empty.
export function neediestSession(
  sessions: readonly Session[],
  projectId: string,
  parent: (id: string) => Session | undefined,
  unseen: (s: Session) => boolean,
): Session | undefined {
  const listed = sessions.filter(
    (s) => isTracked(s, parent) && listedUnder(sessionRepoIds(sessionOwner(s, parent)), projectId),
  );
  let best: Session | undefined;
  let bestRank = Infinity;
  for (const s of agentsOrder(listed)) {
    const rank = Math.min(PICK_ORDER.length, ...statesOf(s, unseen).map((k) => PICK_ORDER.indexOf(k)));
    if (rank < bestRank) {
      best = s;
      bestRank = rank;
    }
  }
  return best;
}

// The session a click on a row's `proposal` mark opens: the topmost card of «Агенти» with proposed
// tasks waiting, among the sessions the mark counts (`inRow`).
export function proposingSession(
  sessions: readonly Session[],
  inRow: (s: Session) => boolean,
  parent: (id: string) => Session | undefined,
): Session | undefined {
  return agentsOrder(sessions.filter((s) => waitingDelegations(s) > 0 && isTracked(s, parent) && inRow(s)))[0];
}

// The header switcher's mark: everything that needs the operator in the projects they are
// NOT looking at. In focus mode the sidebar's per-project marks are off screen, and this is
// the one place a question asked in another project can still be seen without opening the
// list. The projects in scope are left out — their agents are already the list on screen.
export function attentionOutside(
  byProject: ReadonlyMap<string, Attention>,
  projectIds: Iterable<string>,
  inScope: ReadonlySet<string>,
): Attention {
  const others: Attention[] = [];
  for (const id of projectIds) {
    const a = byProject.get(id);
    if (a && !inScope.has(id)) others.push(a);
  }
  return sumAttention(others);
}

/** `queued` / `thinking` / `tool`: the agent is working (or about to). Shared with the
 *  selected session card, whose frame runs exactly while this holds. */
export function isRunningStatus(status: SessionStatus): boolean {
  return status === 'queued' || status === 'thinking' || status === 'tool';
}

function statesOf(s: Session, unseen: (s: Session) => boolean): AttentionState[] {
  const own = stateOf(s, unseen);
  return [...(own ? [own] : []), ...(waitingDelegations(s) ? (['proposal'] as const) : [])];
}

function stateOf(s: Session, unseen: (s: Session) => boolean): Exclude<AttentionState, 'proposal'> | undefined {
  if (s.stalled) return 'error';
  if (isRunningStatus(s.status)) return 'running';
  switch (s.status) {
    case 'waiting_input':
      return 'input';
    case 'error':
    case 'conflict':
      return 'error';
    case 'done':
    case 'in_review':
      if (awaitsReply(s)) return 'input';
      return unseen(s) ? 'result' : undefined;
    case 'stopped':
      return turnFailed(s) ? 'error' : undefined;
    default:
      return undefined;
  }
}
