import { describe, expect, it } from 'vitest';
import type { Task } from '@kermanych/cloud';
import {
  autoRunSwitchLocked,
  boardTasks,
  canAllowAutoRun,
  canAssignTask,
  canRunTask,
  cardModesFromCard,
  myBacklogTasks,
  estimateMinutesFromText,
  estimateTextFromMinutes,
  taskInsertFromDraft,
  taskPatchFromDraft,
  withAutoRun,
  withDeepAnalysis,
  withMarketer,
  type LauncherDraft,
} from '../src/lib/tasks-view';

const ME = 'u-me';
const OTHER = 'u-other';

function task(over: Partial<Task> & { id: string }): Task {
  return {
    projectId: 'p1',
    title: over.id,
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: '2026-08-30T10:00:00.000Z',
    updatedAt: '2026-08-30T10:00:00.000Z',
    ...over,
  } as Task;
}

const draft: LauncherDraft = {
  name: '  Add login  ',
  task: '  wire GitHub OAuth  ',
  model: 'opus-5',
  effort: 'high',
  prefix: 'feature',
  worktree: true,
  hidden: false,
  deepAnalysis: false,
  autoRun: false,
  baseBranch: 'develop',
  branchSlug: '  kan-42-login  ',
  estimate: ' 1,5 ',
};

describe('taskInsertFromDraft', () => {
  // The launcher's vocabulary and the board's columns differ in two places, and both used
  // to be resolved by hand at the call site: `name`/`task` are `title`/`description`, and
  // the base branch is `tasks.branch` (the board labels that field «Базова гілка»).
  it('maps the launcher draft onto a card assigned to its author', () => {
    expect(taskInsertFromDraft(draft, 'p1', ME)).toEqual({
      projectId: 'p1',
      title: 'Add login',
      description: 'wire GitHub OAuth',
      model: 'opus-5',
      effort: 'high',
      prefix: 'feature',
      worktree: true,
      hidden: false,
      deepAnalysis: false,
      autoRun: false,
      branch: 'develop',
      branchSlug: 'kan-42-login',
      estimateMinutes: 90,
      assigneeId: ME,
    });
  });

  // An in-place run has no fork base to record, and a blank one must not become the string
  // "undefined" or an empty column value the API would later read as a branch name.
  it('drops the base branch for an in-place card', () => {
    const insert = taskInsertFromDraft({ ...draft, worktree: false }, 'p1', ME);
    expect(insert.worktree).toBe(false);
    expect('branch' in insert).toBe(false);
  });

  it('omits absent optional params instead of sending undefined keys', () => {
    const insert = taskInsertFromDraft(
      { name: 'T', task: 'body', prefix: 'fix', worktree: true, hidden: false, deepAnalysis: false, autoRun: false },
      'p1',
      ME,
    );
    expect(Object.keys(insert).sort()).toEqual(
      ['assigneeId', 'autoRun', 'deepAnalysis', 'description', 'hidden', 'prefix', 'projectId', 'title', 'worktree'].sort(),
    );
  });
});

describe('taskPatchFromDraft', () => {
  it('sends every editable field, so clearing one clears the column', () => {
    // A blanked «Гілка» travels as "", so the card goes back to a model-named branch; a blanked
    // «Оцінка» travels as null, «не оцінено».
    expect(taskPatchFromDraft({ ...draft, model: undefined, branchSlug: ' ', estimate: '' }, false)).toEqual({
      title: 'Add login',
      description: 'wire GitHub OAuth',
      model: '',
      effort: 'high',
      prefix: 'feature',
      worktree: true,
      hidden: false,
      deepAnalysis: false,
      marketer: false,
      branch: 'develop',
      branchSlug: '',
      linkedProjectIds: [],
      estimateMinutes: null,
    });
  });

  it('leaves the estimate alone when the typed one is refused', () => {
    expect(taskPatchFromDraft({ ...draft, estimate: 'soon' }, false)).not.toHaveProperty('estimateMinutes');
  });
});

// docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1 and 3.
describe('the other repositories of a card', () => {
  // A multi-repo card always runs in worktrees (the launch ignores «без worktree» for it), and
  // «Базова гілка» is one repository's: several fork each from its own default branch.
  it('sends them on a new card only when there are some, forces the worktree and drops the base', () => {
    expect(taskInsertFromDraft(draft, 'p1', ME)).not.toHaveProperty('linkedProjectIds');
    expect(taskInsertFromDraft({ ...draft, linked: [] }, 'p1', ME)).not.toHaveProperty('linkedProjectIds');
    expect(taskInsertFromDraft(draft, 'p1', ME).branch).toBe('develop');
    const insert = taskInsertFromDraft({ ...draft, worktree: false, linked: ['p2'] }, 'p1', ME);
    expect(insert).toMatchObject({ linkedProjectIds: ['p2'], worktree: true });
    expect(insert).not.toHaveProperty('branch');
  });

  // An absent key would leave the column alone, so unpicking every other repository has to travel as [].
  it('always sends them on an edit, so unpicking clears them', () => {
    expect(taskPatchFromDraft({ ...draft, linked: ['p2', 'p3'] }, false).linkedProjectIds).toEqual(['p2', 'p3']);
    expect(taskPatchFromDraft({ ...draft, linked: [] }, false).linkedProjectIds).toEqual([]);
    expect(taskPatchFromDraft({ ...draft, worktree: false, linked: ['p2'] }, false)).toMatchObject({
      worktree: true,
      branch: '',
    });
  });

  it('moves the card only when its first repository was replaced', () => {
    expect(taskPatchFromDraft(draft, false)).not.toHaveProperty('projectId');
    expect(taskPatchFromDraft({ ...draft, linked: ['p1'] }, false, 'p2')).toMatchObject({ projectId: 'p2', linkedProjectIds: ['p1'] });
  });

  it('lists a backlog card in the inbox under any of its repositories', () => {
    const card = task({ id: 'both', assigneeId: ME, linkedProjectIds: ['p2'] });
    expect(myBacklogTasks([card], ME, ['p2']).map((t) => t.id)).toEqual(['both']);
    expect(myBacklogTasks([card], ME, ['p3'])).toEqual([]);
  });
});

describe('«Оцінка, год»', () => {
  it('reads hours with a comma or a dot, blank as «не оцінено», and refuses the rest', () => {
    expect(estimateMinutesFromText('2')).toBe(120);
    expect(estimateMinutesFromText('1,5')).toBe(90);
    expect(estimateMinutesFromText(' 0.25 ')).toBe(15);
    expect(estimateMinutesFromText('  ')).toBeNull();
    expect(estimateMinutesFromText(undefined)).toBeNull();
    expect(estimateMinutesFromText('0')).toBe('invalid');
    expect(estimateMinutesFromText('-2')).toBe('invalid');
    expect(estimateMinutesFromText('2h')).toBe('invalid');
    // Rounds to no minute at all.
    expect(estimateMinutesFromText('0.001')).toBe('invalid');
  });

  it('writes a card back into the field in the same notation', () => {
    expect(estimateTextFromMinutes(90)).toBe('1,5');
    expect(estimateTextFromMinutes(120)).toBe('2');
    expect(estimateTextFromMinutes(80)).toBe('1,33');
    expect(estimateTextFromMinutes(undefined)).toBe('');
    expect(estimateMinutesFromText(estimateTextFromMinutes(90))).toBe(90);
  });
});

// «Приховати» is a board-visibility flag, so it travels on both writes — the launcher is
// the only editor a hidden card has, and a patch that omitted the key could never un-hide
// one.
describe('hidden on a launcher draft', () => {
  it('sends hidden:true on create, so the card is off the board from birth', () => {
    expect(taskInsertFromDraft({ ...draft, hidden: true }, 'p1', ME).hidden).toBe(true);
  });

  it('sends hidden on every patch, in both directions', () => {
    expect(taskPatchFromDraft({ ...draft, hidden: true }, false).hidden).toBe(true);
    expect(taskPatchFromDraft({ ...draft, hidden: false }, false).hidden).toBe(false);
  });
});

// «Глибокий аналіз» is a card field the launch reads, and the launcher is the only place it is
// edited: it travels on both writes, so a backlog card can be switched either way.
describe('deepAnalysis on a launcher draft', () => {
  it('sends deepAnalysis:true on create, so whoever launches the card gets the interview', () => {
    expect(taskInsertFromDraft({ ...draft, deepAnalysis: true }, 'p1', ME).deepAnalysis).toBe(true);
  });

  it('sends deepAnalysis on every patch, in both directions', () => {
    expect(taskPatchFromDraft({ ...draft, deepAnalysis: true }, false).deepAnalysis).toBe(true);
    expect(taskPatchFromDraft({ ...draft, deepAnalysis: false }, false).deepAnalysis).toBe(false);
  });
});

// «Дозволити автовиконання» (docs/specs/2026-10-23-minion-auto-run.md, decision 3): a card field
// on both writes, never together with «Глибокий аналіз», and switched on only by the author.
describe('autoRun on a launcher draft', () => {
  it('sends autoRun on create, and on a patch only when the form changed it', () => {
    expect(taskInsertFromDraft({ ...draft, autoRun: true }, 'p1', ME).autoRun).toBe(true);
    expect(taskPatchFromDraft({ ...draft, autoRun: true }, false).autoRun).toBe(true);
    expect(taskPatchFromDraft({ ...draft, autoRun: false }, true).autoRun).toBe(false);
    // Untouched: a stale copy must neither undo the author's switch nor be refused by the guard.
    expect(taskPatchFromDraft({ ...draft, autoRun: false }, false)).not.toHaveProperty('autoRun');
    expect(taskPatchFromDraft({ ...draft, autoRun: true }, true)).not.toHaveProperty('autoRun');
  });

  it('never writes autoRun beside deepAnalysis or marketer', () => {
    const both = { ...draft, deepAnalysis: true, autoRun: true };
    expect(taskInsertFromDraft(both, 'p1', ME)).toMatchObject({ deepAnalysis: true, autoRun: false });
    expect(taskPatchFromDraft(both, true)).toMatchObject({ deepAnalysis: true, autoRun: false });
    const marketer = { ...draft, marketer: true, autoRun: true };
    expect(taskInsertFromDraft(marketer, 'p1', ME)).toMatchObject({ deepAnalysis: false, marketer: true, autoRun: false });
    expect(taskPatchFromDraft(marketer, true)).toMatchObject({ deepAnalysis: false, marketer: true, autoRun: false });
  });

  // docs/specs/2026-12-02-marketer-agent.md, decision 10: the three modes exclude each other.
  it('checking one mode clears the other two; unchecking leaves them alone', () => {
    const none = { deepAnalysis: false, marketer: false, autoRun: false };
    expect(withAutoRun({ ...none, deepAnalysis: true }, true)).toEqual({ ...none, autoRun: true });
    expect(withAutoRun({ ...none, marketer: true }, true)).toEqual({ ...none, autoRun: true });
    expect(withDeepAnalysis({ ...none, autoRun: true }, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withDeepAnalysis({ ...none, marketer: true }, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withMarketer({ ...none, deepAnalysis: true }, true)).toEqual({ ...none, marketer: true });
    expect(withMarketer({ ...none, autoRun: true }, true)).toEqual({ ...none, marketer: true });
    expect(withAutoRun({ ...none, autoRun: true }, false)).toEqual(none);
    expect(withDeepAnalysis({ ...none, deepAnalysis: true }, false)).toEqual(none);
    expect(withMarketer({ ...none, marketer: true }, false)).toEqual(none);
  });

  it('reads the triple from a card, and seeds a new one from the menu', () => {
    const none = { deepAnalysis: false, marketer: false, autoRun: false };
    expect(cardModesFromCard(task({ id: 'a', autoRun: true }))).toEqual({ ...none, autoRun: true });
    expect(cardModesFromCard(task({ id: 'b', deepAnalysis: true, autoRun: true }))).toEqual({ ...none, deepAnalysis: true });
    expect(cardModesFromCard(task({ id: 'c', marketer: true, autoRun: true }))).toEqual({ ...none, marketer: true });
    expect(cardModesFromCard(task({ id: 'd', deepAnalysis: true, marketer: true }))).toEqual({ ...none, deepAnalysis: true });
    expect(cardModesFromCard(undefined, 'deepAnalysis')).toEqual({ ...none, deepAnalysis: true });
    expect(cardModesFromCard(undefined, 'marketer')).toEqual({ ...none, marketer: true });
    expect(cardModesFromCard(undefined)).toEqual(none);
  });

  it('lets only the author switch it on, and anyone switch it off', () => {
    const mine = task({ id: 'a', createdBy: ME });
    const theirs = task({ id: 'b', createdBy: OTHER, autoRun: true });
    expect(canAllowAutoRun(undefined, ME)).toBe(true);
    expect(canAllowAutoRun(mine, ME)).toBe(true);
    expect(canAllowAutoRun(theirs, ME)).toBe(false);
    expect(canAllowAutoRun(task({ id: 'c' }), ME)).toBe(false);
    expect(autoRunSwitchLocked(false, theirs, ME)).toBe(true);
    expect(autoRunSwitchLocked(true, theirs, ME)).toBe(false);
    expect(autoRunSwitchLocked(false, mine, ME)).toBe(false);
  });
});

describe('myBacklogTasks', () => {
  it('keeps only my backlog cards, and only in scope', () => {
    const mine = task({ id: 'a', assigneeId: ME });
    const theirs = task({ id: 'b', assigneeId: OTHER });
    const unclaimed = task({ id: 'c' });
    const running = task({ id: 'd', assigneeId: ME, status: 'thinking' });
    const elsewhere = task({ id: 'e', assigneeId: ME, projectId: 'p9' });

    const rows = myBacklogTasks([mine, theirs, unclaimed, running, elsewhere], ME, ['p1']);

    expect(rows.map((t) => t.id)).toEqual(['a']);
  });

  // The whole contract of «приховати»: off the team board, still in my own list. If this
  // ever filtered, the flag would silently discard work instead of quietening it — and the
  // sidebar badge, which calls this same function, would agree with the wrong list.
  it('keeps a hidden card — the flag is the board\'s business, not the inbox\'s', () => {
    const rows = myBacklogTasks([task({ id: 'a', assigneeId: ME, hidden: true })], ME, ['p1']);
    expect(rows.map((t) => t.id)).toEqual(['a']);
  });

  it('is empty for a signed-out reader rather than showing everyone', () => {
    expect(myBacklogTasks([task({ id: 'a', assigneeId: ME })], '', ['p1'])).toEqual([]);
  });
});

describe('boardTasks', () => {
  // The kanban's whole guest list. Order is preserved — the columns rely on the board store's
  // `created_at` ascending — and the two exclusions are the card's own properties, not the
  // operator's filters, which is why they are decided before filterTasks runs.
  it('drops hidden cards and tracker shadows, keeps everything else in order', () => {
    const plain = task({ id: 'a', assigneeId: ME });
    const hidden = task({ id: 'b', assigneeId: ME, hidden: true });
    const shadow = task({ id: 'c', jiraKey: 'KAN-42' });
    const theirs = task({ id: 'd', assigneeId: OTHER });
    const planeShadow = task({ id: 'e', planeKey: 'WEB-7' });

    expect(boardTasks([plain, hidden, shadow, theirs, planeShadow]).map((t) => t.id)).toEqual(['a', 'd']);
  });

  // A hidden card that is RUNNING is still hidden: the flag is about the board, not about
  // the backlog column, so a launched errand does not reappear as a «в роботі» card.
  it('hides a hidden card in every status, not just backlog', () => {
    const running = task({ id: 'a', assigneeId: ME, hidden: true, status: 'thinking' });
    expect(boardTasks([running])).toEqual([]);
  });
});

describe('canRunTask', () => {
  // Mirrors supervisor.service.ts («task assigned to someone else») so the button is grey
  // BEFORE the POST instead of explaining itself in a toast afterwards.
  it('allows an unclaimed card and my own, refuses somebody else’s', () => {
    expect(canRunTask(task({ id: 'a' }), ME)).toBe(true);
    expect(canRunTask(task({ id: 'b', assigneeId: ME }), ME)).toBe(true);
    expect(canRunTask(task({ id: 'c', assigneeId: OTHER }), ME)).toBe(false);
  });
});

describe('canAssignTask', () => {
  // Mirrors tasks_guard rule 2b: `null -> X` open, `X -> anything` only X or the owner.
  it('follows the database rule, including the owner hatch', () => {
    expect(canAssignTask(task({ id: 'a' }), ME, false)).toBe(true);
    expect(canAssignTask(task({ id: 'b', assigneeId: ME }), ME, false)).toBe(true);
    expect(canAssignTask(task({ id: 'c', assigneeId: OTHER }), ME, false)).toBe(false);
    expect(canAssignTask(task({ id: 'd', assigneeId: OTHER }), ME, true)).toBe(true);
  });
});
