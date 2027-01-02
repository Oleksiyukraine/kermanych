// apps/ui/src/lib/agents-board.ts
// The Агенти board's list decisions, kept out of the .vue file (the tasks-view.ts rule):
// what the search box matches, and what «newest at the top» means for the two kinds of row
// the column holds — a local session and a cloud backlog card. Pure functions over the two
// types; no store, no i18n, no DOM.
import type { Session } from '@kermanych/core';
// Directly from core's status module, like lib/attention.ts (see the note there).
import { shownStatus, turnFailed, waitingDelegations } from '@kermanych/core/status';
import type { Task } from '@kermanych/cloud';

// Both filters tokenise the way every other list in the app does (menu.ts's filterByQuery,
// jira-view's filterIssues): whitespace splits the query and EVERY token must appear
// somewhere in the row, in any order — so «auth opus» finds the auth agent that also runs
// Opus, with the two words landing in different fields.
//
// Sessions: the haystack is what the card SHOWS — its name, its branch, its model — plus the brief
// the agent was launched with. `task` is the operator's own plain text, unlike the
// server-rendered markup filterIssues deliberately refuses, and «what did I ask that one to
// do» is the question a board of thirty rows gets searched with. The status is NOT in it:
// the word on screen («працює», «помилка») is an i18n lookup this module has no business
// making, and the rail's buckets already filter by exactly that.
//
// An empty query returns the input array itself, not a copy: this runs on every keystroke
// and the resting state is «nothing typed yet».
export function filterSessions(sessions: readonly Session[], query: string): readonly Session[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return sessions;
  return sessions.filter((s) => {
    const hay = `${s.name} ${s.branch} ${s.model ?? ''} ${s.task}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

// The backlog inbox's half of the same box. A card has no branch of its own to name (its
// `branch` is the BASE branch it would fork from) and no activity — title, description and
// model are everything it carries.
export function filterTaskCards(tasks: readonly Task[], query: string): readonly Task[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return tasks;
  return tasks.filter((c) => {
    const hay = `${c.title} ${c.description ?? ''} ${c.model ?? ''}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

// Timestamps arrive from two sources — the api's `new Date().toISOString()` and Postgres
// `timestamptz` — whose text forms differ in the fraction and the zone suffix
// («…:00Z» vs «…:00.123456+00:00»). Parsed rather than compared as strings, so rows from the
// two never order by punctuation. An unparseable stamp sorts as the epoch instead of
// poisoning the comparator with NaN, which would leave the whole list in arbitrary order.
function instant(iso: string): number {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? 0 : at;
}

/**
 * Newest first: the freshest row leads, the stalest closes the list.
 *
 * A session's freshness is `lastActivityAt` — the api stamps it on every event — so the row
 * the operator is most likely to want is the one under the cursor, and a finished agent
 * sinks as newer work arrives. `createdAt` breaks a tie, which is what keeps two rows
 * stamped in the same millisecond (a batch launch) in a stable order rather than swapping
 * places on every re-render.
 */
export function byNewestSession(a: Session, b: Session): number {
  const byActivity = instant(b.lastActivityAt) - instant(a.lastActivityAt);
  return byActivity !== 0 ? byActivity : instant(b.createdAt) - instant(a.createdAt);
}

/**
 * Launch order, newest first: the order inside each group of the «Агенти» tab.
 *
 * Every running agent stamps `lastActivityAt` on each event, so ordering live rows by it made
 * two agents working at once swap places on every tool call — the card under the cursor
 * jumped away. `createdAt` never moves while an agent runs: a row keeps its slot for the
 * whole run, and only a new launch (which lands at the top) or a change of group changes the
 * list. The id breaks a same-millisecond tie (a batch launch), so the
 * order never depends on the order the store happened to hand the rows over.
 */
export function byNewestLaunch(a: Session, b: Session): number {
  const byLaunch = instant(b.createdAt) - instant(a.createdAt);
  if (byLaunch !== 0) return byLaunch;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The same order for backlog cards, whose only activity is being edited: `updatedAt`. */
export function byNewestTask(a: Task, b: Task): number {
  const byUpdate = instant(b.updatedAt) - instant(a.updatedAt);
  return byUpdate !== 0 ? byUpdate : instant(b.createdAt) - instant(a.createdAt);
}

/**
 * How fresh a whole group is — the newest row in it — so that under a workspace scope the
 * per-project runs of cards keep the same «newest at the top» promise the rows inside them
 * do. Empty group: the epoch, i.e. last.
 */
export function newestActivityAt(rows: readonly Session[]): number {
  let newest = 0;
  for (const s of rows) {
    const at = instant(s.lastActivityAt);
    if (at > newest) newest = at;
  }
  return newest;
}

/** The launch-order equivalent: a group leads on its newest launch, which never moves mid-run. */
export function newestLaunchAt(rows: readonly Session[]): number {
  let newest = 0;
  for (const s of rows) {
    const at = instant(s.createdAt);
    if (at > newest) newest = at;
  }
  return newest;
}

/** The card equivalent, over `updatedAt`. */
export function newestUpdateAt(rows: readonly Task[]): number {
  let newest = 0;
  for (const c of rows) {
    const at = instant(c.updatedAt);
    if (at > newest) newest = at;
  }
  return newest;
}

// The states in which an agent cannot move on without the operator: it asked a question (through a
// form or in plain text, core `shownStatus`), it crashed, an error of the model's provider ended its
// turn (`turnFailed`), its turn hangs (`stalled`), or its worktree is mid-merge. And one whose proposed
// tasks wait for a decision (`waitingDelegations`): they start only with the operator's click. It is no
// failure, so `dotStatus` below leaves its dot as it is. «Агенти» puts these first — with the sidebar's
// «Помилки N» gone, the list's top is the one place such an agent is shown without the
// operator having to spot a red dot among twenty green ones.
const NEEDS_HUMAN: readonly Session['status'][] = ['waiting_input', 'error', 'conflict'];
export function needsHuman(s: Session): boolean {
  return NEEDS_HUMAN.includes(shownStatus(s)) || turnFailed(s) || !!s.stalled || waitingDelegations(s) > 0;
}

/** The status a session's dot is coloured by: a turn that hangs is red, not the blue of one at work. */
export function dotStatus(s: Session): Session['status'] {
  return s.stalled ? 'error' : shownStatus(s);
}

/**
 * The session a row hangs off: the agent it was forked from (a discussion, a review), or the
 * author whose agent delegated its task («Доручення»). A delegated task's session is independent
 * everywhere else — it has a branch, a worktree and a tab of its own — so this link only says
 * where it is SHOWN (docs/specs/2026-12-28-agents-grouped-by-author.md).
 */
export function hostOf(s: Session): string | undefined {
  return s.parentSessionId ?? s.delegatedBy;
}

function pushTo(map: Map<string, Session[]>, key: string, s: Session): void {
  const list = map.get(key);
  if (list) list.push(s);
  else map.set(key, [s]);
}

/**
 * Rows as FAMILIES: every row right under the one it hangs off. `by` orders the families and the
 * rows inside them; a family with a row that `leads`, at any level, goes before those without.
 *
 * Under an author its own forks come first — they are its conversation — then its executors, where
 * the ones that lead go first again: the fifth executor's question must not wait under four quiet
 * ones. Forks keep `by` alone.
 *
 * Executors whose author is not in `rows` (a research, another project, another tab, filtered
 * out) stay one family, placed by its first row. A fork without its parent heads its own.
 */
function inFamilies(rows: readonly Session[], by: (a: Session, b: Session) => number, leads: (s: Session) => boolean): Session[] {
  const ids = new Set(rows.map((s) => s.id));
  const children = new Map<string, Session[]>();
  const handedOver = new Map<string, Session[]>();
  const families: Session[][] = [];
  for (const s of rows) {
    const host = hostOf(s);
    if (host && ids.has(host)) pushTo(children, host, s);
    else if (host && !s.parentSessionId) pushTo(handedOver, host, s);
    else families.push([s]);
  }
  families.push(...handedOver.values());

  const leading = (s: Session): boolean => leads(s) || !!children.get(s.id)?.some(leading);
  const rank = new Map(rows.map((s) => [s.id, leading(s) ? 0 : 1]));
  const ranked = (a: Session, b: Session): number => rank.get(a.id)! - rank.get(b.id)! || by(a, b);
  const siblings = (a: Session, b: Session): number =>
    Number(!!a.delegatedBy) - Number(!!b.delegatedBy) || (a.delegatedBy ? ranked(a, b) : by(a, b));

  const out: Session[] = [];
  const place = (s: Session): void => {
    out.push(s);
    children.get(s.id)?.sort(siblings).forEach(place);
  };
  for (const family of families) family.sort(ranked);
  families.sort((a, b) => ranked(a[0]!, b[0]!));
  for (const family of families) family.forEach(place);
  return out;
}

/**
 * The order of the «Агенти» tab: the families that need a human first, then the rest, each part
 * in launch order. A card moves only when it enters or leaves the first part — exactly the
 * moment worth noticing — and two agents working at once never trade places. An author keeps its
 * slot when it delegates one more task: the new card appears under it.
 */
export function agentsOrder(rows: readonly Session[]): Session[] {
  return inFamilies(rows, byNewestLaunch, needsHuman);
}

/**
 * The order of the other tabs: the freshest family first. They hold work that has stopped moving,
 * so recency is stable there and means «the one that finished last leads».
 */
export function historyOrder(rows: readonly Session[]): Session[] {
  return inFamilies(rows, byNewestSession, () => false);
}

/** How a row of the board hangs in its family — what KSessionCard draws. */
export interface BranchMark {
  // 0: on its own. 1: hangs off the author or the agent above it. 2: a fork of a level-1 row.
  depth: 0 | 1 | 2;
  // A sibling follows: the spine runs on to it.
  continues: boolean;
  // Level 2 only: the family's own spine runs past this row to a later level-1 one.
  rail: boolean;
  // The first of the executors whose author is not in the list: the row that names it goes above.
  author?: string;
}

/**
 * The marks of an ordered run of rows. Both orders put a row right under the one it hangs off, and
 * neither an executor delegates nor a fork forks, so two levels are all there is. A fork whose
 * parent is not there is a plain row: an elbow would tie it to a stranger. So are the executors of
 * a deleted author (`known` says no), which nothing on screen could name.
 */
export function branchMarks(rows: readonly Session[], known: (id: string) => boolean): BranchMark[] {
  const marks: BranchMark[] = [];
  let root: string | undefined;
  let branch: string | undefined;
  for (const s of rows) {
    const host = hostOf(s);
    if (host && host === branch) {
      marks.push({ depth: 2, continues: false, rail: false });
      continue;
    }
    if (host && host === root) {
      marks.push({ depth: 1, continues: false, rail: false });
      branch = s.id;
    } else if (host && !s.parentSessionId && known(host)) {
      marks.push({ depth: 1, continues: false, rail: false, author: host });
      root = host;
      branch = s.id;
    } else {
      marks.push({ depth: 0, continues: false, rail: false });
      root = s.id;
      branch = undefined;
    }
  }
  // From the bottom up, so each row knows whether a sibling of either level follows it.
  let more1 = false;
  let more2 = false;
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i]!;
    if (m.depth === 2) {
      m.continues = more2;
      m.rail = more1;
      more2 = true;
    } else {
      m.continues = m.depth === 1 && more1;
      more1 = m.depth === 1 && !m.author;
      more2 = false;
    }
  }
  return marks;
}

/**
 * The rows of each project, for the headings under a workspace scope, in the order of `rows`. A
 * family is never split: an executor working in another project stays under its author.
 */
export function familiesByProject(rows: readonly Session[]): Map<string, Session[]> {
  const ids = new Set(rows.map((s) => s.id));
  const groups = new Map<string, Session[]>();
  let home = '';
  for (const s of rows) {
    const host = hostOf(s);
    if (!host || !ids.has(host)) home = s.projectId;
    pushTo(groups, home, s);
  }
  return groups;
}

/**
 * Group order for the «Агенти» tab under a workspace scope: a project with a row that needs
 * the operator leads, the rest follow by their newest launch — the tab's own rule one level
 * up, so the top of the column is the top of the list inside it.
 */
export function byAgentsGroup(a: readonly Session[], b: readonly Session[]): number {
  const urgent = Number(b.some(needsHuman)) - Number(a.some(needsHuman));
  return urgent !== 0 ? urgent : newestLaunchAt(b) - newestLaunchAt(a);
}
