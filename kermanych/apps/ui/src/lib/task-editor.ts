// The one task form (docs/specs/2026-12-08-unified-task-form.md): what a card starts as in each
// place the editor opens from, and the card the form's fields write. Every flow that files a
// card — the editor itself, and the chat actions, «Дослідження» ▶ and «Синергія»
// «Імплементувати» that file one without it — builds the insert here.
//
// Two renamings live here and nowhere else: the form's `text` is the card's `description`, and
// the fork base is `tasks.branch` (createSessionFromTask feeds it in as the base).
import type { Task, TaskInsert, TaskPatch, TaskSource } from '@kermanych/cloud';
import { BRANCH_PREFIXES, FEATURE_PORT_CARD_KIND, INVESTIGATION_CARD_KIND, type BranchPrefix, type FindingKind, type FindingTarget, type ThinkingLevel } from '@kermanych/core';
import { cardModesFromCard, cardTypeOf, estimateMinutesFromText, estimateTextFromMinutes, type CardType, type NewTaskMode } from './tasks-view';
import { taskRepoIds } from './task-repos';
import type { DocChip } from './doc-task';

/**
 * Where the editor opened. It decides the starting «Виконавець», whether the launch parameters
 * start folded, and what happens after «Створити»; product analytics gets it as
 * `task_created.via`, so a new origin goes into docs/analytics/tracking-plan.md too.
 * - `agents`: «Нова задача» on «Агенти», its ▾ modes, a card of «Задачі».
 * - `board`: «Нова задача» on «Дошка», a card there.
 * - `selection`: a text selection or «Дослідження»'s ⊕.
 * - `slip`: «Створити задачу» of a ЦТ schedule slip.
 * - `doc`: «Задача з документа». `synergy`: Синергія «Задача →».
 * - `finding`: a finding. `testRun`: a test run's problems.
 * - `portGuide`: «Створити задачу →» under a «Перенесення фічі» guide.
 * - `delegation`: a «Доручення» — «Правити», or «Запустити» on its card without the form.
 */
export type TaskEditorOrigin = 'agents' | 'board' | 'selection' | 'slip' | 'doc' | 'synergy' | 'finding' | 'testRun' | 'portGuide' | 'delegation';

/** The form, as typed. Blank strings mean «за замовчуванням» / «не призначено» / «не оцінено». */
export type TaskFields = {
  title: string;
  text: string;
  /** «Репозиторії»: the first is the project the card's row is filed under. */
  repos: string[];
  assigneeId: string;
  model: string;
  effort: ThinkingLevel | '';
  prefix: BranchPrefix;
  /** «Гілка» after the prefix; blank: the launch names the branch from the task. */
  branchSlug: string;
  /** The fork base (`tasks.branch`); blank: the project's default branch. */
  baseBranch: string;
  /** «Оцінка, год» as typed. */
  estimate: string;
  worktree: boolean;
  hidden: boolean;
  deepAnalysis: boolean;
  marketer: boolean;
  /** «Розслідування» (docs/specs/2026-12-14-investigation-card.md): `tasks.kind = 'investigation'`. */
  investigation: boolean;
  /** «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): `tasks.kind = 'feature-port'`. */
  featurePort: boolean;
  autoRun: boolean;
};

/** A project's «за замовчуванням» launch settings (Запуск задач), local or cloud row alike. */
export type ProjectDefaults = { defaultModel?: string | undefined; defaultEffort?: ThinkingLevel | undefined };

/** What an opener knows about a NEW card before the operator types anything. */
export type TaskFieldsSeed = {
  repos?: string[] | undefined;
  title?: string | undefined;
  text?: string | undefined;
  /** The «Нова задача» ▾ item: seeds «Глибокий аналіз» or «Маркетолог». */
  mode?: NewTaskMode | undefined;
  prefix?: BranchPrefix | undefined;
  baseBranch?: string | undefined;
  /** Instead of the project's defaults; '' is «за замовчуванням», picked on purpose. */
  model?: string | undefined;
  effort?: ThinkingLevel | '' | undefined;
};

// Per origin: whether a new card's launch parameters start folded — the places the operator
// files from on the way to something else (decision 4) — and whether it starts as the operator's
// own. «Задачі» on «Агенти» is the operator's own list, and a selection or a slip is filed by the
// operator for themselves; «Дошка», a document, a prototype and a finding go to the shared
// backlog (decision 5).
const ORIGINS: Record<TaskEditorOrigin, { folded: boolean; own: boolean }> = {
  agents: { folded: false, own: true },
  board: { folded: false, own: false },
  selection: { folded: true, own: true },
  slip: { folded: true, own: true },
  doc: { folded: true, own: false },
  synergy: { folded: true, own: false },
  finding: { folded: true, own: false },
  testRun: { folded: true, own: false },
  portGuide: { folded: true, own: true },
  // Open at once: which model runs the task is the choice a delegation is about.
  delegation: { folded: false, own: true },
};

/** Whether the launch parameters start folded: a context flow's new card. Editing shows them all. */
export function foldedAtOpen(origin: TaskEditorOrigin, editing: boolean): boolean {
  return !editing && ORIGINS[origin].folded;
}

/** Who holds a new card until the operator picks someone: «я» or «не призначено» (''). */
export function defaultAssignee(origin: TaskEditorOrigin, userId: string): string {
  return ORIGINS[origin].own ? userId : '';
}

/** A finding's card: a bug or a vulnerability is a fix, the rest a feature. */
export function findingPrefix(kind: FindingKind): BranchPrefix {
  return kind === 'bug' || kind === 'security' ? 'fix' : 'feature';
}

/** The form as it opens on a stored card: the card's own values. */
export function fieldsFromCard(card: Task): TaskFields {
  return {
    title: card.title,
    text: card.description ?? '',
    repos: taskRepoIds(card),
    assigneeId: card.assigneeId ?? '',
    model: card.model ?? '',
    effort: card.effort ?? '',
    // The cloud stores the prefix as free text; core's vocabulary is the authority, exactly as
    // createSessionFromTask validates it server-side.
    prefix: (BRANCH_PREFIXES as readonly string[]).includes(card.prefix ?? '') ? (card.prefix as BranchPrefix) : 'feature',
    branchSlug: card.branchSlug ?? '',
    baseBranch: card.branch ?? '',
    estimate: estimateTextFromMinutes(card.estimateMinutes),
    worktree: card.worktree,
    hidden: card.hidden,
    ...cardModesFromCard(card),
  };
}

/**
 * The form as it opens on a NEW card: the seed, the first repository's project defaults, and the
 * origin's «Виконавець».
 */
export function newTaskFields(origin: TaskEditorOrigin, seed: TaskFieldsSeed, project: ProjectDefaults | undefined, userId: string): TaskFields {
  return {
    title: seed.title ?? '',
    text: seed.text ?? '',
    repos: [...(seed.repos ?? [])],
    assigneeId: defaultAssignee(origin, userId),
    model: seed.model ?? project?.defaultModel ?? '',
    effort: seed.effort ?? project?.defaultEffort ?? '',
    prefix: seed.prefix ?? 'feature',
    branchSlug: '',
    baseBranch: seed.baseBranch ?? '',
    estimate: '',
    worktree: true,
    hidden: false,
    ...cardModesFromCard(undefined, seed.mode),
  };
}

/** Whether the form may be written: a title, a repository, an estimate it can read. */
export function fieldsProblem(f: TaskFields): 'noTitle' | 'noRepo' | 'estimate' | undefined {
  if (!f.title.trim()) return 'noTitle';
  if (!f.repos.length) return 'noRepo';
  if (estimateMinutesFromText(f.estimate) === 'invalid') return 'estimate';
  return undefined;
}

// A multi-repo card always runs in worktrees, and the base is one repository's: several fork
// each from its own default branch. An investigation works in one repository and reads the
// checkout as it is (docs/specs/2026-12-14-investigation-card.md, decisions 2 and 7); so does a
// feature port (docs/specs/2026-12-15-feature-port-guide.md, decision 2).
function launchShape(f: TaskFields): { projectId: string; linked: string[]; worktree: boolean; base: string } {
  const [projectId = '', ...rest] = f.repos;
  const checkout = f.investigation || f.featurePort;
  const linked = checkout ? [] : rest;
  const worktree = f.worktree || linked.length > 0;
  return { projectId, linked, worktree, base: worktree && !linked.length && !checkout ? f.baseBranch.trim() : '' };
}

// The modes exclude each other (docs/specs/2026-12-02-marketer-agent.md, decision 10); a stored
// pair from an older client keeps the kind first (an investigation, then a feature port), then
// deep analysis.
function modesOf(f: TaskFields): { deepAnalysis: boolean; marketer: boolean; investigation: boolean; featurePort: boolean; autoRun: boolean } {
  const investigation = f.investigation;
  const featurePort = f.featurePort && !investigation;
  const kind = investigation || featurePort;
  const deepAnalysis = f.deepAnalysis && !kind;
  const marketer = f.marketer && !kind && !deepAnalysis;
  return { deepAnalysis, marketer, investigation, featurePort, autoRun: f.autoRun && !kind && !deepAnalysis && !marketer };
}

// The card's own kind for its mode; '' when the form has neither.
function modeKind(modes: { investigation: boolean; featurePort: boolean }): string {
  return modes.investigation ? INVESTIGATION_CARD_KIND : modes.featurePort ? FEATURE_PORT_CARD_KIND : '';
}

/** Columns only an opener knows (the document a card came from, the finding, the prototype). */
export type TaskInsertExtra = {
  source?: TaskSource[] | undefined;
  findingKind?: FindingKind | undefined;
  synergyBranch?: string | undefined;
  /** Overrides the form's base: a pushed prototype goes back to the branch it forked from. */
  branch?: string | undefined;
};

/** The new card the form describes. Absent optional values send no key at all. */
export function taskInsertFromFields(f: TaskFields, extra: TaskInsertExtra = {}): TaskInsert {
  const { projectId, linked, worktree, base } = launchShape(f);
  const modes = modesOf(f);
  const estimate = estimateMinutesFromText(f.estimate);
  const branch = extra.branch ?? base;
  return {
    projectId,
    title: f.title.trim(),
    description: f.text.trim(),
    ...(f.model.trim() ? { model: f.model.trim() } : {}),
    ...(f.effort ? { effort: f.effort } : {}),
    prefix: f.prefix,
    worktree,
    hidden: f.hidden,
    deepAnalysis: modes.deepAnalysis,
    ...(modes.marketer ? { marketer: true } : {}),
    ...(modeKind(modes) ? { kind: modeKind(modes) } : {}),
    autoRun: modes.autoRun,
    ...(linked.length ? { linkedProjectIds: [...linked] } : {}),
    ...(f.branchSlug.trim() ? { branchSlug: f.branchSlug.trim() } : {}),
    ...(typeof estimate === 'number' ? { estimateMinutes: estimate } : {}),
    ...(branch ? { branch } : {}),
    ...(f.assigneeId ? { assigneeId: f.assigneeId } : {}),
    ...(extra.source?.length ? { source: extra.source } : {}),
    ...(extra.findingKind ? { findingKind: extra.findingKind } : {}),
    ...(extra.synergyBranch ? { synergyBranch: extra.synergyBranch } : {}),
  };
}

// ── Editing a stored card (docs/specs/2026-12-31-concurrent-card-edits.md) ───────────────────
// The form sends what the operator changed and nothing else, and a card two people edit keeps
// both edits. Three versions meet here: the card as the form opened on it, the form as it is now,
// and the card as the server has it at the moment of the write.

/** A field of the form, as «чиє лишити» asks about it: the exclusive modes are one, «Тип задачі». */
export type TaskField = 'title' | 'text' | 'type' | 'model' | 'effort' | 'repos' | 'prefix' | 'branchSlug' | 'baseBranch' | 'worktree' | 'estimate' | 'hidden';

// In the form's own order. The assignee is not here: the editor writes it at once, as the board
// always did.
const FIELD_KEYS: Record<TaskField, readonly (keyof TaskFields)[]> = {
  title: ['title'],
  text: ['text'],
  type: ['deepAnalysis', 'marketer', 'investigation', 'featurePort', 'autoRun'],
  model: ['model'],
  effort: ['effort'],
  repos: ['repos'],
  prefix: ['prefix'],
  branchSlug: ['branchSlug'],
  baseBranch: ['baseBranch'],
  worktree: ['worktree'],
  estimate: ['estimate'],
  hidden: ['hidden'],
};
const TASK_FIELDS = Object.keys(FIELD_KEYS) as TaskField[];

// Fields that decide one another (launchShape): several repositories force the worktree and drop
// the base, an investigation works in one repository.
const SHAPE_FIELDS: readonly TaskField[] = ['type', 'repos', 'baseBranch', 'worktree'];

// What tasks_guard() counts as the content auto-run endorses, of the fields this form has. A launch
// from the form endorses the same.
const ENDORSED_FIELDS: readonly TaskField[] = TASK_FIELDS.filter((x) => x !== 'type' && x !== 'estimate' && x !== 'hidden');

function pickFields(f: TaskFields, of: readonly TaskField[]): Partial<TaskFields> {
  return Object.fromEntries(of.flatMap((x) => FIELD_KEYS[x]).map((k) => [k, f[k]]));
}

/** «Тип задачі» as the form would file it. */
export function fieldsCardType(f: TaskFields): CardType {
  return cardTypeOf(modesOf(f));
}

// A field's value as the card would store it, so «1.5» and «1,50», or a trailing space, are no change.
function fieldValue(f: TaskFields, field: TaskField): string {
  if (field === 'type') return fieldsCardType(f);
  if (field === 'repos') return f.repos.join(' ');
  if (field === 'estimate') return String(estimateMinutesFromText(f.estimate));
  return String(f[field]).trim();
}

function differs(a: TaskFields, b: TaskFields, field: TaskField): boolean {
  return fieldValue(a, field) !== fieldValue(b, field);
}

/** The form with the fields that decide one another settled, as the card stores them. */
export function shapedFields(f: TaskFields): TaskFields {
  const { projectId, linked, worktree, base } = launchShape(f);
  return { ...f, ...modesOf(f), repos: [projectId, ...linked], worktree, baseBranch: base };
}

/** Of the asked fields, those whose stored value differs: a base branch that several repositories or
 *  an investigation drop is the same on both sides, whatever the form still holds. */
export function visibleConflicts(mine: TaskFields, theirs: TaskFields, asked: readonly TaskField[]): TaskField[] {
  const [a, b] = [shapedFields(mine), shapedFields(theirs)];
  return asked.filter((x) => differs(a, b, x));
}

// Every column the form owns. A refused estimate (the form does not save it) has none.
function columnsOf(f: TaskFields): TaskPatch {
  const { projectId, linked, worktree, base } = launchShape(f);
  const modes = modesOf(f);
  const estimate = estimateMinutesFromText(f.estimate);
  return {
    projectId,
    linkedProjectIds: linked,
    title: f.title.trim(),
    description: f.text.trim(),
    model: f.model.trim(),
    effort: f.effort,
    prefix: f.prefix,
    worktree,
    hidden: f.hidden,
    deepAnalysis: modes.deepAnalysis,
    marketer: modes.marketer,
    // `tasks.kind` carries other cards' own kinds too. Those read as '' on both sides of the
    // comparison below, so only an investigation's or a feature port's is ever written or cleared.
    kind: modeKind(modes),
    autoRun: modes.autoRun,
    branch: base,
    branchSlug: f.branchSlug.trim(),
    ...(estimate === 'invalid' ? {} : { estimateMinutes: estimate }),
  };
}

/** What the form is compared with: the card it opened on, and itself as it opened. */
export type TaskFormBase = { card: Task; fields: TaskFields };

/** The edit to write onto `current`, or the fields to ask about first (then `patch` is empty). */
export type TaskEdit = { patch: TaskPatch; conflicts: TaskField[] };

/**
 * The operator's edit of a stored card, written onto `current` — the card as it is now, which
 * somebody else may have changed since the form opened on `base.card`.
 *
 * The patch holds the columns whose value changes and no other: a field the operator left alone is
 * not sent, a cleared one travels as '' / `null` / `[]` (an absent key means «leave the column
 * alone»), and a column sent without need can make tasks_guard() refuse the whole save.
 *
 * A field is a conflict when both sides changed it and to different values. Three more cases would
 * lose or approve something nobody was shown, and are asked about as well:
 * - their change and the operator's cannot both hold (they added a repository, the operator made
 *   the card an investigation, which has one);
 * - the operator turns auto-run on, which endorses the card's content for an unattended run, and
 *   the content is no longer what the form shows;
 * - the save goes on to start the agent (`launch`), which endorses the content the same way.
 */
export function mergeTaskEdit(now: TaskFields, base: TaskFormBase, current: Task, launch = false): TaskEdit {
  const before = fieldsFromCard(base.card);
  const theirs = fieldsFromCard(current);
  const mine = TASK_FIELDS.filter((x) => differs(now, base.fields, x));
  const others = TASK_FIELDS.filter((x) => differs(theirs, before, x));
  // Content the operator endorses is theirs to answer for, edited or not.
  const endorses = launch || (mine.includes('type') && modesOf(now).autoRun);
  const held = TASK_FIELDS.filter((x) => mine.includes(x) || (endorses && others.includes(x) && ENDORSED_FIELDS.includes(x)));
  const merged: TaskFields = { ...theirs, ...pickFields(now, held) };

  const ask = new Set(others.filter((x) => held.includes(x)));
  const myShape = SHAPE_FIELDS.filter((x) => held.includes(x));
  const theirShape = SHAPE_FIELDS.filter((x) => others.includes(x));
  if (myShape.length && theirShape.length) {
    const kept = shapedFields(merged);
    const lost = myShape.some((x) => differs(kept, shapedFields(now), x)) || theirShape.some((x) => !held.includes(x) && differs(kept, shapedFields(theirs), x));
    if (lost) for (const x of [...myShape, ...theirShape]) ask.add(x);
  }

  const conflicts = TASK_FIELDS.filter((x) => ask.has(x) && differs(now, theirs, x));
  if (visibleConflicts(now, theirs, conflicts).length) return { patch: {}, conflicts };
  // A new type is compared with the row's own flags: an older client could leave two of them on,
  // and the one the form does not show would become the card's type.
  const { deepAnalysis, marketer, autoRun } = current;
  const is = { ...columnsOf(theirs), ...(mine.includes('type') ? { deepAnalysis, marketer, autoRun } : {}) };
  const patch = Object.fromEntries(
    Object.entries(columnsOf(merged)).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(is[k as keyof TaskPatch])),
  ) as TaskPatch;
  return { patch, conflicts: [] };
}

/**
 * The operator's answer to a conflict with `current`: the form and its base as if it had opened on
 * that card, with the asked fields theirs or still the operator's. The rest of the edit stays.
 */
export function settleConflict(now: TaskFields, base: TaskFormBase, current: Task, asked: readonly TaskField[], keep: 'mine' | 'theirs'): { now: TaskFields; base: TaskFormBase } {
  const theirs = pickFields(fieldsFromCard(current), asked);
  return {
    now: keep === 'theirs' ? { ...now, ...theirs } : now,
    base: { card: current, fields: { ...base.fields, ...theirs } },
  };
}

/** An image the card goes without: its file name, and why in the operator's language. */
export type SkippedImage = { name: string; error: string };
export type LoadedImages = { files: File[]; skipped?: SkippedImage[] };

/** What an opener hands the editor; every field but `origin` is optional. */
export type TaskEditorRequest = {
  origin: TaskEditorOrigin;
  /** The card being edited; absent: a new card. */
  card?: Task | undefined;
  /** A new card's seed: repositories, title, text, ▾ mode, prefix, base. */
  seed?: TaskFieldsSeed | undefined;
  /** The workspace whose projects «Репозиторії» offers while none is picked. */
  workspaceId?: string | undefined;
  /**
   * No workspace at all: «Репозиторії» offers every workspace's projects until the first pick, and
   * the form neither seeds the selected project nor falls back to the selected workspace (a
   * «Перенесення фічі» guide going to another client's project).
   */
  anyWorkspace?: boolean | undefined;
  /** Only these projects are offered («Задача з документа»: the other side). */
  repoChoices?: string[] | undefined;
  /** The modal's title; by default «Нова задача» (its mode's) or the card's. */
  heading?: string | undefined;
  /** A line above the form saying where the text came from. */
  sourceNote?: string | undefined;
  /** A note above the buttons (Синергія: the session closes after «Створити»). */
  footNote?: string | undefined;
  /**
   * The draft slot of the title and text (lib/drafts.ts); `null` keeps none. Absent: a new card's
   * project slot (shared by «Агенти» and «Дошка»), an edited card's own.
   */
  draftKey?: string | null | undefined;
  /** Read after the editor opened, before the title and text show («Задача →»: its document). */
  load?: (() => Promise<TaskEditorLoaded>) | undefined;
  /** Images read after the editor opened (a design's or a prototype's screens). */
  loadImages?: (() => Promise<LoadedImages>) | undefined;
  /** Images the card starts with (a test run's screenshots). */
  images?: File[] | undefined;
  /** A finding's or a test run's issue kind and labels for Jira / Plane; absent: a plain task (`Task`, no labels). */
  tracker?: { kind: FindingKind; labels: string[] } | undefined;
  /** Columns the opener adds to the insert. */
  insert?: TaskInsertExtra | undefined;
  /** «Копіювати» beside the buttons: the text goes to the clipboard. */
  copyable?: boolean | undefined;
  /** `false`: no «Запустити» (Синергія «Задача →», where «Імплементувати» does that). */
  launchable?: boolean | undefined;
  /** «Режим» only «Керманич» (a prototype's continuation). */
  managedOnly?: boolean | undefined;
  /** Before the card is written; its answer joins the insert (Синергія: the pushed branch). */
  before?: (() => Promise<TaskInsertExtra>) | undefined;
  /** After the card is written (Синергія: the session closes). A throw stays in the editor. */
  after?: ((card: Task) => Promise<void>) | undefined;
  /** The finding's record of where it went; a throw stays in the editor. */
  record?: ((target: FindingTarget) => Promise<void>) | undefined;
  /** Once, for the card «Створити» wrote (a slip: the run is taken, its findings filed). */
  onCreated?: ((card: Task) => void) | undefined;
  /** The toast after «Створити»; by default «Задачу створено» with «Відкрити». */
  createdMessage?: ((card: Task) => string) | undefined;
  /** «Позначити зупиненою» on a stuck card: the board's own dialog. */
  forceStop?: ((card: Task) => void) | undefined;
};

/** What a request's `load` answers: the text it read and what it learned from it. */
export type TaskEditorLoaded = {
  title?: string | undefined;
  text?: string | undefined;
  /** Documents the card starts with, read (docs/specs/2026-12-15-task-from-doc-picker.md, decision 14). */
  docs?: DocChip[] | undefined;
  repos?: string[] | undefined;
  repoChoices?: string[] | undefined;
  deepAnalysis?: boolean | undefined;
  insert?: TaskInsertExtra | undefined;
};

/** The insert of a card filed without the form: the same start as the editor's, as it opens. */
export function quickTaskInsert(
  origin: TaskEditorOrigin,
  seed: TaskFieldsSeed & { assigneeId?: string | undefined },
  project: ProjectDefaults | undefined,
  userId: string,
  extra: TaskInsertExtra = {},
): TaskInsert {
  const fields = newTaskFields(origin, seed, project, userId);
  return taskInsertFromFields(
    {
      ...fields,
      ...(seed.assigneeId !== undefined ? { assigneeId: seed.assigneeId } : {}),
    },
    extra,
  );
}
