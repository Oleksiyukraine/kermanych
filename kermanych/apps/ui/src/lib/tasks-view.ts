// The board's task decisions that are worth a test, kept out of the .vue files: the estimate
// and the card modes the task editor writes, the «Задачі» inbox filter, staleness, and the
// permission mirrors. The permission functions duplicate rules that the API and tasks_guard()
// enforce for real — their job is to grey a control out before the refusal, never to be the
// refusal. The form → card mapping is lib/task-editor.ts.
import type { Task } from '@kermanych/cloud';
import { SELF_DRIVING_TASK_STATUSES } from '@kermanych/cloud';
import { FEATURE_PORT_CARD_KIND, INVESTIGATION_CARD_KIND } from '@kermanych/core';
import { taskRepoIds } from './task-repos';

/**
 * «Оцінка, год» → minutes. Blank is `null` («не оцінено»); `1,5` and `1.5` are both 90; anything
 * that is not a positive number of hours, or rounds to less than a minute, is `'invalid'`.
 */
export function estimateMinutesFromText(text: string | undefined): number | null | 'invalid' {
  const typed = (text ?? '').trim().replace(',', '.');
  if (!typed) return null;
  if (!/^\d+(\.\d+)?$/.test(typed)) return 'invalid';
  const minutes = Math.round(Number(typed) * 60);
  return minutes >= 1 ? minutes : 'invalid';
}

/** A card's minutes back into the field: hours, at most two decimals, `1,5` style. */
export function estimateTextFromMinutes(minutes: number | undefined): string {
  if (!minutes) return '';
  return String(Math.round((minutes / 60) * 100) / 100).replace('.', ',');
}

// The card modes exclude each other (docs/specs/2026-12-02-marketer-agent.md, decision 10;
// docs/specs/2026-12-14-investigation-card.md, decision 12; docs/specs/2026-12-15-feature-port-guide.md),
// as one set so every form flips them the same way.
export type CardModes = { deepAnalysis: boolean; marketer: boolean; investigation: boolean; featurePort: boolean; autoRun: boolean };

const NO_MODES: CardModes = { deepAnalysis: false, marketer: false, investigation: false, featurePort: false, autoRun: false };

// Turning deep analysis on clears the others; turning it off touches only itself.
export function withDeepAnalysis(modes: CardModes, on: boolean): CardModes {
  return on ? { ...NO_MODES, deepAnalysis: true } : { ...modes, deepAnalysis: false };
}

/** The task form's «Тип задачі»: a plain task, or one of the modes. */
export type CardType = 'task' | keyof CardModes;

// The type the modes read as: the first one on (the form keeps at most one), else a plain task.
export function cardTypeOf(modes: CardModes): CardType {
  return (Object.keys(modes) as (keyof CardModes)[]).find((k) => modes[k]) ?? 'task';
}

// Picking a type clears every other mode.
export function withCardType(type: CardType): CardModes {
  return type === 'task' ? { ...NO_MODES } : { ...NO_MODES, [type]: true };
}

/** How a NEW card starts: the «Нова задача» menu's items. */
export type NewTaskMode = 'task' | 'deepAnalysis' | 'marketer' | 'investigation' | 'featurePort';

// A card → the task form's modes. `mode` seeds a NEW card (the «Нова задача» menu); a stored
// card keeps its own. A stored card that somehow carries two (an older client wrote one of them)
// shows its kind first (an investigation or a feature port: the kind decides the launch), then deep
// analysis, then the marketer: the minion skips them all anyway.
export function cardModesFromCard(card: Task | undefined, mode: NewTaskMode = 'task'): CardModes {
  const investigation = card ? card.kind === INVESTIGATION_CARD_KIND : mode === 'investigation';
  const featurePort = card ? card.kind === FEATURE_PORT_CARD_KIND : mode === 'featurePort';
  const kind = investigation || featurePort;
  const deep = !kind && (card ? card.deepAnalysis : mode === 'deepAnalysis');
  const marketer = !kind && !deep && (card ? card.marketer : mode === 'marketer');
  return { deepAnalysis: deep, marketer, investigation, featurePort, autoRun: !kind && !deep && !marketer && !!card?.autoRun };
}

// tasks_guard(): only the author switches auto-run ON; anyone may switch it off. A new card is
// the operator's own. The mirror greys the switch out before the refusal.
export function canAllowAutoRun(card: Task | undefined, userId: string): boolean {
  return !card || (!!userId && card.createdBy === userId);
}

// The switch is locked only in the direction the guard refuses: an ON switch stays clickable.
export function autoRunSwitchLocked(on: boolean, card: Task | undefined, userId: string): boolean {
  return !on && !canAllowAutoRun(card, userId);
}

// Which cards the team's kanban columns are allowed to render, before the operator's own
// scope/project/assignee narrowing (lib/scope.filterTasks) is applied. Two rules, both
// properties of the CARD rather than of the current selection — which is why they live
// here and not in `filterTasks`:
//
// - `!t.jiraKey` / `!t.linearKey` / `!t.planeKey`: a shadow task minted by a Jira-, Linear-
//   or Plane-ticket launch belongs to that provider's view, where the ticket card wears its
//   status chip; the native columns must not show the same work twice.
// - `!t.hidden`: its author checked «Приховати з дошки». The row is untouched everywhere
//   else — its assignee still works it from «Задачі», it still launches and still pushes
//   status — so THIS is the only place the flag is read.
//
// Neither is user-toggleable, and neither is authorization: a hidden card is still a
// project member's card, and the api launches it through the same getTask/claimTask path.
export function boardTasks(tasks: Task[]): Task[] {
  return tasks.filter((t) => !t.jiraKey && !t.linearKey && !t.planeKey && !t.hidden);
}

// «Задачі» in Агенти is my inbox — the cards I have to work, including ones a colleague
// assigned to me. Unclaimed team cards live on Дошка, so they are deliberately absent.
// Deliberately blind to `hidden`: «приховати» takes a card off the TEAM board, and this is
// the assignee's own list — the one place a hidden card must stay reachable from, or the
// flag would delete work rather than quieten it.
// It filters WITHOUT sorting, so the rows keep the order they arrive in — the board store's own
// `created_at` ascending — which is where the inbox's ordering is decided, not here.
export function myBacklogTasks(tasks: Task[], userId: string, scopedProjectIds: string[]): Task[] {
  if (!userId) return [];
  const inScope = new Set(scopedProjectIds);
  // `!t.jiraKey` / `!t.linearKey` / `!t.planeKey`: a shadow task minted by a Jira-, Linear-
  // or Plane-ticket launch lives on that provider's view; surfacing it here would offer the
  // same work twice. A multi-repo card matches any of its repositories: under a project's scope
  // «Агенти» sets it aside and points to the workspace that lists it.
  return tasks.filter(
    (t) =>
      t.status === 'backlog' &&
      !t.jiraKey &&
      !t.linearKey &&
      !t.planeKey &&
      t.assigneeId === userId &&
      taskRepoIds(t).some((id) => inScope.has(id)),
  );
}

// Stale = the card claims to be working, but nothing has moved for a while. The age of
// `updated_at` is the signal — tasks_guard() overwrites it with now() on every push, so that age
// measures time since the executing machine last PUSHED, which is exactly the thing that goes
// quiet. A live machine re-pushes a self-driving status every TASK_STATUS_KEEPALIVE_MS (45 s,
// CloudSyncService), so STALE_MS must stay well above that. Only self-driving statuses qualify:
// `waiting_input` is legitimately idle for hours, and `backlog` and the end states are not moving
// by definition.
const STALE_MS = 90_000;
export function isStaleTask(task: Pick<Task, 'status' | 'updatedAt'>, now: number): boolean {
  return SELF_DRIVING_TASK_STATUSES.includes(task.status) && now - new Date(task.updatedAt).getTime() > STALE_MS;
}

// supervisor.createSessionFromTask refuses `task assigned to someone else`; this is the
// same question asked before the click.
export function canRunTask(task: Task, userId: string): boolean {
  return !task.assigneeId || task.assigneeId === userId;
}

// tasks_guard rule 2b: `null -> X` is open to any member, `X -> anything` belongs to X or
// to the workspace owner. Whether the card is ACTIVE is a separate question the callers
// already ask (an active card cannot be reassigned at all).
export function canAssignTask(task: Task, userId: string, isWorkspaceOwner: boolean): boolean {
  return !task.assigneeId || task.assigneeId === userId || isWorkspaceOwner;
}
