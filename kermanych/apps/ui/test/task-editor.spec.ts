import { describe, expect, it } from 'vitest';
import type { Task } from '@kermanych/cloud';
import {
  defaultAssignee,
  fieldsFromCard,
  fieldsProblem,
  findingPrefix,
  foldedAtOpen,
  newTaskFields,
  quickTaskInsert,
  taskInsertFromFields,
  taskPatchFromFields,
  type TaskEditorOrigin,
  type TaskFields,
} from '../src/lib/task-editor';

const ME = 'u-me';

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

const fields: TaskFields = {
  title: '  Add login  ',
  text: '  wire GitHub OAuth  ',
  repos: ['p1'],
  assigneeId: ME,
  model: 'opus-5',
  effort: 'high',
  prefix: 'feature',
  branchSlug: '  kan-42-login  ',
  baseBranch: 'develop',
  estimate: ' 1,5 ',
  worktree: true,
  hidden: false,
  deepAnalysis: false,
  marketer: false,
  investigation: false,
  featurePort: false,
  autoRun: false,
};

describe('taskInsertFromFields', () => {
  // The form's vocabulary and the card's columns differ in two places: `text` is the
  // description, and the fork base is `tasks.branch`.
  it('maps the form onto a new card', () => {
    expect(taskInsertFromFields(fields)).toEqual({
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

  // «не призначено», «за замовчуванням», no estimate, no slug: no key at all, so the column
  // keeps its default instead of a blank the API would read as a value.
  it('sends no key for a blank optional field', () => {
    const insert = taskInsertFromFields({ ...fields, assigneeId: '', model: ' ', effort: '', branchSlug: '', estimate: '', baseBranch: '' });
    expect(Object.keys(insert).sort()).toEqual(
      ['autoRun', 'deepAnalysis', 'description', 'hidden', 'prefix', 'projectId', 'title', 'worktree'].sort(),
    );
  });

  it('drops the base branch for an in-place card', () => {
    const insert = taskInsertFromFields({ ...fields, worktree: false });
    expect(insert.worktree).toBe(false);
    expect(insert).not.toHaveProperty('branch');
  });

  // docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1 and 3: several repositories always run
  // in worktrees, and the base is one repository's.
  it('sends the other repositories only when there are some, forces the worktree and drops the base', () => {
    expect(taskInsertFromFields(fields)).not.toHaveProperty('linkedProjectIds');
    const insert = taskInsertFromFields({ ...fields, worktree: false, repos: ['p1', 'p2'] });
    expect(insert).toMatchObject({ projectId: 'p1', linkedProjectIds: ['p2'], worktree: true });
    expect(insert).not.toHaveProperty('branch');
  });

  it('never writes auto-run beside deep analysis or the marketer, nor the marketer beside deep analysis', () => {
    expect(taskInsertFromFields({ ...fields, deepAnalysis: true, autoRun: true })).toMatchObject({ deepAnalysis: true, autoRun: false });
    const both = taskInsertFromFields({ ...fields, deepAnalysis: true, marketer: true });
    expect(both.deepAnalysis).toBe(true);
    expect(both).not.toHaveProperty('marketer');
    expect(taskInsertFromFields({ ...fields, marketer: true, autoRun: true })).toMatchObject({ marketer: true, autoRun: false });
    expect(taskInsertFromFields({ ...fields, hidden: true }).hidden).toBe(true);
  });

  // docs/specs/2026-12-14-investigation-card.md, decisions 7, 12 and 15: the mode is the card's
  // kind, one repository, no fork base, and it excludes every other mode.
  it('writes an investigation as its kind, in one repository, without a base or another mode', () => {
    const insert = taskInsertFromFields({ ...fields, investigation: true, deepAnalysis: true, autoRun: true, repos: ['p1', 'p2'] });
    expect(insert).toMatchObject({ kind: 'investigation', deepAnalysis: false, autoRun: false, projectId: 'p1' });
    expect(insert).not.toHaveProperty('linkedProjectIds');
    expect(insert).not.toHaveProperty('branch');
    expect(taskInsertFromFields(fields)).not.toHaveProperty('kind');
  });

  // docs/specs/2026-12-15-feature-port-guide.md: the same shape as an investigation, its own kind.
  it('writes a feature port as its kind, in one repository, without a base or another mode', () => {
    const insert = taskInsertFromFields({ ...fields, featurePort: true, deepAnalysis: true, marketer: true, autoRun: true, repos: ['p1', 'p2'] });
    expect(insert).toMatchObject({ kind: 'feature-port', deepAnalysis: false, autoRun: false, projectId: 'p1' });
    expect(insert).not.toHaveProperty('marketer');
    expect(insert).not.toHaveProperty('linkedProjectIds');
    expect(insert).not.toHaveProperty('branch');
  });

  // A pushed prototype goes back to the branch it forked from, whatever the form says.
  it('takes the opener\'s columns, and its base over the form\'s', () => {
    const source = [{ projectId: 'p0', branch: 'feature/api', doc: 'docs/api-requests/x.md' }];
    expect(taskInsertFromFields(fields, { source, findingKind: 'bug', synergyBranch: 'synergy/x', branch: 'main' })).toMatchObject({
      source,
      findingKind: 'bug',
      synergyBranch: 'synergy/x',
      branch: 'main',
    });
  });
});

describe('taskPatchFromFields', () => {
  it('sends every editable field, so clearing one clears the column', () => {
    // A blanked «Гілка» travels as "", so the card goes back to a model-named branch; a blanked
    // «Оцінка» travels as null, «не оцінено». The assignee is not in it: the editor writes it at once.
    expect(taskPatchFromFields({ ...fields, model: '', branchSlug: ' ', estimate: '' }, false, task({ id: 'a' }))).toEqual({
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
    expect(taskPatchFromFields({ ...fields, estimate: 'soon' }, false, task({ id: 'a' }))).not.toHaveProperty('estimateMinutes');
  });

  // Untouched: a stale copy must neither undo the author's switch nor be refused by the guard.
  it('sends auto-run only when this form changed it', () => {
    const card = task({ id: 'a' });
    expect(taskPatchFromFields({ ...fields, autoRun: true }, false, card).autoRun).toBe(true);
    expect(taskPatchFromFields({ ...fields, autoRun: false }, true, card).autoRun).toBe(false);
    expect(taskPatchFromFields({ ...fields, autoRun: false }, false, card)).not.toHaveProperty('autoRun');
    expect(taskPatchFromFields({ ...fields, autoRun: true }, true, card)).not.toHaveProperty('autoRun');
  });

  it('moves the card only when its first repository was replaced, and always sends the others', () => {
    const card = task({ id: 'a' });
    expect(taskPatchFromFields(fields, false, card)).not.toHaveProperty('projectId');
    expect(taskPatchFromFields({ ...fields, repos: ['p2', 'p1'] }, false, card)).toMatchObject({ projectId: 'p2', linkedProjectIds: ['p1'] });
    expect(taskPatchFromFields({ ...fields, worktree: false, repos: ['p1', 'p2'] }, false, card)).toMatchObject({ worktree: true, branch: '' });
  });

  // `tasks.kind` carries other kinds too: only an investigation's is written or cleared.
  it('writes the investigation kind on, clears only its own kind off, and leaves other kinds alone', () => {
    expect(taskPatchFromFields({ ...fields, investigation: true }, false, task({ id: 'a' }))).toMatchObject({ kind: 'investigation', linkedProjectIds: [] });
    expect(taskPatchFromFields(fields, false, task({ id: 'b', kind: 'investigation' }))).toMatchObject({ kind: '' });
    expect(taskPatchFromFields(fields, false, task({ id: 'c', kind: 'worktree-setup' }))).not.toHaveProperty('kind');
    expect(taskPatchFromFields(fields, false, task({ id: 'd' }))).not.toHaveProperty('kind');
  });

  it('writes the feature-port kind on, clears only its own kind off, and swaps it for an investigation', () => {
    expect(taskPatchFromFields({ ...fields, featurePort: true }, false, task({ id: 'a' }))).toMatchObject({ kind: 'feature-port', linkedProjectIds: [], branch: '' });
    expect(taskPatchFromFields(fields, false, task({ id: 'b', kind: 'feature-port' }))).toMatchObject({ kind: '' });
    expect(taskPatchFromFields({ ...fields, investigation: true }, false, task({ id: 'c', kind: 'feature-port' }))).toMatchObject({ kind: 'investigation' });
    expect(taskPatchFromFields({ ...fields, featurePort: true }, false, task({ id: 'd', kind: 'investigation' }))).toMatchObject({ kind: 'feature-port' });
  });
});

// docs/specs/2026-12-08-unified-task-form.md, decisions 4 and 5.
describe('where the editor opened', () => {
  const origins: TaskEditorOrigin[] = ['agents', 'board', 'selection', 'slip', 'doc', 'synergy', 'finding', 'testRun', 'portGuide', 'delegation'];

  it('starts a new card as mine from «Агенти», a selection or a slip, nobody\'s from anywhere else', () => {
    const mine = origins.filter((o) => defaultAssignee(o, ME) === ME);
    expect(mine).toEqual(['agents', 'selection', 'slip', 'portGuide', 'delegation']);
    expect(origins.filter((o) => defaultAssignee(o, ME) === '')).toEqual(['board', 'doc', 'synergy', 'finding', 'testRun']);
  });

  it('folds the launch parameters of a context flow\'s new card only', () => {
    expect(origins.filter((o) => foldedAtOpen(o, false))).toEqual(['selection', 'slip', 'doc', 'synergy', 'finding', 'testRun', 'portGuide']);
    expect(origins.filter((o) => foldedAtOpen(o, true))).toEqual([]);
  });

  it('seeds a new card from the opener and the project\'s defaults', () => {
    const f = newTaskFields('board', { repos: ['p1'], title: 'T', text: 'body', mode: 'deepAnalysis' }, { defaultModel: 'opus-5', defaultEffort: 'low' }, ME);
    expect(f).toMatchObject({ repos: ['p1'], title: 'T', text: 'body', assigneeId: '', model: 'opus-5', effort: 'low', prefix: 'feature', worktree: true, deepAnalysis: true });
    expect(newTaskFields('agents', {}, undefined, ME)).toMatchObject({ repos: [], assigneeId: ME, model: '', effort: '' });
  });

  it('opens a stored card on its own values, an unknown prefix as feature', () => {
    const f = fieldsFromCard(task({ id: 'a', prefix: 'nonsense', estimateMinutes: 90, branch: 'develop', linkedProjectIds: ['p2'], assigneeId: ME }));
    expect(f).toMatchObject({ prefix: 'feature', estimate: '1,5', baseBranch: 'develop', repos: ['p1', 'p2'], assigneeId: ME });
    expect(fieldsFromCard(task({ id: 'b', prefix: 'fix' })).prefix).toBe('fix');
  });

  it('refuses a form with no title, no repository or an estimate it cannot read', () => {
    expect(fieldsProblem(fields)).toBeUndefined();
    expect(fieldsProblem({ ...fields, title: ' ' })).toBe('noTitle');
    expect(fieldsProblem({ ...fields, repos: [] })).toBe('noRepo');
    expect(fieldsProblem({ ...fields, estimate: '2h' })).toBe('estimate');
  });
});

describe('a card filed without the form', () => {
  // A finding's card as the editor would file it untouched: a fix for a bug or a vulnerability,
  // the project's model, nobody's, the finding's kind recorded.
  it('files a finding as the editor would', () => {
    expect(findingPrefix('security')).toBe('fix');
    expect(findingPrefix('docs')).toBe('feature');
    const insert = quickTaskInsert('finding', { repos: ['p1'], title: ' Leak ', text: 'd', prefix: findingPrefix('security') }, { defaultModel: 'opus-5' }, ME, {
      findingKind: 'security',
    });
    expect(insert).toEqual({
      projectId: 'p1',
      title: 'Leak',
      description: 'd',
      model: 'opus-5',
      prefix: 'fix',
      worktree: true,
      hidden: false,
      deepAnalysis: false,
      autoRun: false,
      findingKind: 'security',
    });
  });

  it('takes an explicit assignee and model over the origin\'s', () => {
    expect(quickTaskInsert('agents', { repos: ['p1'], title: 'T', assigneeId: '' }, undefined, ME)).not.toHaveProperty('assigneeId');
    expect(quickTaskInsert('board', { repos: ['p1'], title: 'T', assigneeId: 'u2', model: 'haiku' }, { defaultModel: 'opus-5' }, ME)).toMatchObject({
      assigneeId: 'u2',
      model: 'haiku',
    });
  });
});
