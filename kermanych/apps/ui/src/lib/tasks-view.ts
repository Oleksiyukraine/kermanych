// The board's task decisions that are worth a test, kept out of the .vue files: the
// launcher-draft ↔ cloud-card mapping, the «Задачі» inbox filter, and the two permission
// mirrors. The permission functions duplicate rules that the API and tasks_guard() enforce
// for real — their job is to grey a control out before the refusal, never to be the
// refusal.
import type { Task, TaskInsert, TaskPatch } from '@kermanych/cloud';
import type { BranchPrefix, ThinkingLevel } from '@kermanych/core';
import { taskRepoIds } from './task-repos';

// The optional fields spell out `| undefined` because the launcher CLEARS a select by
// assigning undefined, and exactOptionalPropertyTypes refuses that against a bare `?:`.
export type LauncherDraft = {
  name: string;
  task: string;
  model?: string | undefined;
  effort?: ThinkingLevel | undefined;
  prefix: BranchPrefix;
  worktree: boolean;
  hidden: boolean;
  // «Глибокий аналіз»: the card runs its agent through the interview and the task document
  // before any code. A card field, not a launch choice, so a later launch keeps it.
  deepAnalysis: boolean;
  // «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md): the card's agent analyses how people
  // use the product or sets its tracking up. A card field like deepAnalysis; absent = off, so the
  // forms that never offer it (research, Синергія, ЦУК's own) need not name it.
  marketer?: boolean | undefined;
  // «Дозволити автовиконання»: «Посіпака» on the author's machine may take the card by itself
  // (docs/specs/2026-10-23-minion-auto-run.md, decision 3). Never together with deepAnalysis or
  // marketer: those agents interview the operator, and nobody is there.
  autoRun: boolean;
  baseBranch?: string | undefined;
  // The agent's own branch after the prefix, typed in the launcher's «Гілка». Blank or absent:
  // the launch names it from the task.
  branchSlug?: string | undefined;
  // «Оцінка, год» as typed (docs/specs/2026-11-09-task-estimate.md). Blank or absent: «не
  // оцінено». The forms refuse a value estimateMinutesFromText calls invalid before they save.
  estimate?: string | undefined;
  // «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1 and 3): the card's other
  // repositories, projects of its workspace. The card's own project travels beside the draft.
  // Absent or empty = a card of one repository. A multi-repo card always runs in a worktree.
  linked?: string[] | undefined;
};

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

// The three card modes exclude each other (docs/specs/2026-12-02-marketer-agent.md, decision 10),
// as one triple so every form flips them the same way.
export type CardModes = { deepAnalysis: boolean; marketer: boolean; autoRun: boolean };

// Checking one mode clears the other two; unchecking touches only itself.
export function withDeepAnalysis(modes: CardModes, on: boolean): CardModes {
  return on ? { deepAnalysis: true, marketer: false, autoRun: false } : { ...modes, deepAnalysis: false };
}

export function withMarketer(modes: CardModes, on: boolean): CardModes {
  return on ? { deepAnalysis: false, marketer: true, autoRun: false } : { ...modes, marketer: false };
}

export function withAutoRun(modes: CardModes, on: boolean): CardModes {
  return on ? { deepAnalysis: false, marketer: false, autoRun: true } : { ...modes, autoRun: false };
}

/** How a NEW card starts: the «Нова задача» menu's items. */
export type NewTaskMode = 'task' | 'deepAnalysis' | 'marketer';

// A card → the launcher's or the board form's triple. `mode` seeds a NEW card (the «Нова задача»
// menu); a stored card keeps its own. A stored card that somehow carries two (an older client
// wrote one of them) shows deep analysis first, then the marketer: the minion skips both anyway.
export function cardModesFromCard(card: Task | undefined, mode: NewTaskMode = 'task'): CardModes {
  const deep = card ? card.deepAnalysis : mode === 'deepAnalysis';
  const marketer = !deep && (card ? card.marketer : mode === 'marketer');
  return { deepAnalysis: deep, marketer, autoRun: !deep && !marketer && !!card?.autoRun };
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

// Two renamings live here and nowhere else: name/task are the card's title/description,
// and the fork base is `tasks.branch` (the board labels that field «Базова гілка», and
// createSessionFromTask feeds it in as the base).
export function taskInsertFromDraft(
  draft: LauncherDraft,
  projectId: string,
  assigneeId: string,
): TaskInsert & { assigneeId: string } {
  const linked = draft.linked ?? [];
  const worktree = draft.worktree || linked.length > 0;
  // The base is one repository's: a multi-repo card forks each from its own default branch.
  const base = worktree && !linked.length ? draft.baseBranch?.trim() : undefined;
  const estimate = estimateMinutesFromText(draft.estimate);
  return {
    projectId,
    title: draft.name.trim(),
    description: draft.task.trim(),
    ...(draft.model ? { model: draft.model } : {}),
    ...(draft.effort ? { effort: draft.effort } : {}),
    prefix: draft.prefix,
    worktree,
    hidden: draft.hidden,
    deepAnalysis: draft.deepAnalysis,
    ...(draft.marketer && !draft.deepAnalysis ? { marketer: true } : {}),
    autoRun: draft.autoRun && !draft.deepAnalysis && !draft.marketer,
    ...(linked.length ? { linkedProjectIds: [...linked] } : {}),
    ...(draft.branchSlug?.trim() ? { branchSlug: draft.branchSlug.trim() } : {}),
    ...(typeof estimate === 'number' ? { estimateMinutes: estimate } : {}),
    ...(base ? { branch: base } : {}),
    assigneeId,
  };
}

// Unlike the insert, a patch sends every editable field: an absent key means «leave the
// column alone», so clearing the model in the editor has to travel as an empty string,
// which toTaskRow turns into NULL. The one exception is `autoRun`, sent only when this form
// changed it (`openedAutoRun` is the switch as the form opened): the author may flip it while a
// colleague's form is open, and a stale copy would either undo the author's change or — sent as
// `true` by a non-author — make tasks_guard() refuse the whole save. `projectId`: the first of
// the card's repositories when the form replaced it (decision 1); absent leaves the card where
// it is.
export function taskPatchFromDraft(draft: LauncherDraft, openedAutoRun: boolean, projectId?: string): TaskPatch {
  const autoRun = draft.autoRun && !draft.deepAnalysis && !draft.marketer;
  const linked = draft.linked ?? [];
  const worktree = draft.worktree || linked.length > 0;
  const estimate = estimateMinutesFromText(draft.estimate);
  return {
    ...(projectId ? { projectId } : {}),
    title: draft.name.trim(),
    description: draft.task.trim(),
    model: draft.model ?? '',
    effort: draft.effort ?? '',
    prefix: draft.prefix,
    worktree,
    hidden: draft.hidden,
    deepAnalysis: draft.deepAnalysis,
    marketer: !!draft.marketer && !draft.deepAnalysis,
    ...(autoRun !== openedAutoRun ? { autoRun } : {}),
    // The base is one repository's: a multi-repo card forks each from its own default branch.
    branch: (worktree && !linked.length ? draft.baseBranch?.trim() : '') ?? '',
    branchSlug: draft.branchSlug?.trim() ?? '',
    // Always sent, so unpicking every other repository clears the card's selection.
    linkedProjectIds: [...linked],
    // A blank field clears the estimate; a refused one (the form should not have saved) leaves it.
    ...(estimate === 'invalid' ? {} : { estimateMinutes: estimate }),
  };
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
