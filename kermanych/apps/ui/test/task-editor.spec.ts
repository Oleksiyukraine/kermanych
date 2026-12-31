import { describe, expect, it } from 'vitest';
import type { Task } from '@kermanych/cloud';
import {
  defaultAssignee,
  fieldsFromCard,
  fieldsProblem,
  findingPrefix,
  foldedAtOpen,
  mergeTaskEdit,
  newTaskFields,
  quickTaskInsert,
  settleConflict,
  taskInsertFromFields,
  visibleConflicts,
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

// docs/specs/2026-12-31-concurrent-card-edits.md: what a save sends, and what it asks about.
describe('mergeTaskEdit', () => {
  const card = task({
    id: 'a',
    title: 'Add login',
    description: 'wire GitHub OAuth',
    model: 'opus-5',
    effort: 'high',
    prefix: 'feature',
    branch: 'develop',
    branchSlug: 'login',
    estimateMinutes: 90,
    linkedProjectIds: [],
  });
  /** The form opened on `on`, edited by `edit`, saved over `current`; `launch`: by «Запустити». */
  function save(edit: Partial<TaskFields>, current: Task = card, on: Task = card, launch = false) {
    const opened = fieldsFromCard(on);
    return mergeTaskEdit({ ...opened, ...edit }, { card: on, fields: opened }, current, launch);
  }
  const patchOf = (edit: Partial<TaskFields>, on: Task = card) => save(edit, on, on).patch;

  it('sends only what the operator changed, and nothing for an untouched form', () => {
    expect(save({})).toEqual({ patch: {}, conflicts: [] });
    expect(patchOf({ estimate: '3' })).toEqual({ estimateMinutes: 180 });
    expect(patchOf({ title: ' Add SSO ', hidden: true })).toEqual({ title: 'Add SSO', hidden: true });
  });

  it('does not take another spelling of the same value for a change', () => {
    expect(patchOf({ title: 'Add login ', text: ' wire GitHub OAuth\n', estimate: '1.50' })).toEqual({});
  });

  // An absent key means «leave the column alone», so a clear has to travel as a value.
  it('sends a cleared field as a clear', () => {
    expect(patchOf({ model: '', effort: '', branchSlug: ' ', estimate: '', text: '' })).toEqual({
      model: '',
      effort: '',
      branchSlug: '',
      estimateMinutes: null,
      description: '',
    });
    expect(patchOf({ repos: ['p1'] }, { ...card, linkedProjectIds: ['p2'] })).toMatchObject({ linkedProjectIds: [] });
  });

  // The picker shows the project's default branch for a card that names none.
  it('does not save the base branch the form filled in by itself', () => {
    const on = task({ id: 'b' });
    const opened = { ...fieldsFromCard(on), baseBranch: 'main' };
    expect(mergeTaskEdit({ ...opened, title: 'x' }, { card: on, fields: opened }, on).patch).toEqual({ title: 'x' });
    expect(mergeTaskEdit({ ...opened, baseBranch: 'release' }, { card: on, fields: opened }, on).patch).toEqual({ branch: 'release' });
  });

  it('leaves the estimate alone when the typed one is refused', () => {
    expect(patchOf({ estimate: 'soon' })).not.toHaveProperty('estimateMinutes');
  });

  // A stale copy must neither undo the author's switch nor be refused by the guard.
  it('sends auto-run only when this form changed it', () => {
    const on = { ...card, autoRun: true };
    expect(patchOf({ autoRun: true })).toEqual({ autoRun: true });
    expect(patchOf({ autoRun: false }, on)).toEqual({ autoRun: false });
    expect(save({ title: 'x' }, card, on)).toEqual({ patch: { title: 'x' }, conflicts: [] });
    expect(save({ title: 'x' }, on, card)).toEqual({ patch: { title: 'x' }, conflicts: [] });
  });

  it('moves the card only when its first repository was replaced', () => {
    expect(patchOf({ repos: ['p1', 'p2'] })).toEqual({ linkedProjectIds: ['p2'], branch: '' });
    expect(patchOf({ repos: ['p2', 'p1'], worktree: false })).toEqual({ projectId: 'p2', linkedProjectIds: ['p1'], branch: '' });
  });

  // `tasks.kind` carries other kinds too: only the form's own two are written or cleared.
  it('writes and clears its own kinds and leaves the others alone', () => {
    expect(patchOf({ investigation: true })).toEqual({ kind: 'investigation', branch: '' });
    expect(patchOf({ investigation: false }, { ...card, kind: 'investigation' })).toMatchObject({ kind: '' });
    expect(patchOf({ investigation: false, featurePort: true }, { ...card, kind: 'investigation' })).toMatchObject({ kind: 'feature-port' });
    expect(patchOf({ title: 'x' }, { ...card, kind: 'worktree-setup' })).toEqual({ title: 'x' });
  });

  // An older client could leave two modes on; the one the form does not show must not surface.
  it('switches a hidden second mode off with the type', () => {
    expect(patchOf({ deepAnalysis: false }, { ...card, deepAnalysis: true, marketer: true })).toEqual({ deepAnalysis: false, marketer: false });
  });

  it('keeps a colleague\'s change of other fields, without a question', () => {
    const current = { ...card, title: 'Add SSO', description: 'wire SAML', updatedAt: '2026-08-30T10:05:00.000Z' };
    expect(save({ estimate: '3' }, current)).toEqual({ patch: { estimateMinutes: 180 }, conflicts: [] });
  });

  it('asks about a field both changed, and writes nothing until then', () => {
    const current = { ...card, title: 'Add SSO', estimateMinutes: 240 };
    expect(save({ title: 'Add login page', estimate: '', hidden: true }, current)).toEqual({ patch: {}, conflicts: ['title', 'estimate'] });
  });

  it('does not ask when both made the same change', () => {
    expect(save({ title: 'Add SSO', hidden: true }, { ...card, title: 'Add SSO' })).toEqual({ patch: { hidden: true }, conflicts: [] });
  });

  it('treats two different modes as one field', () => {
    expect(save({ deepAnalysis: true }, { ...card, marketer: true })).toEqual({ patch: {}, conflicts: ['type'] });
  });

  // Different fields, but one save cannot keep both changes.
  it('asks when a colleague\'s change and the operator\'s cannot both hold', () => {
    const twoRepos = { ...card, linkedProjectIds: ['p2'], branch: undefined } as unknown as Task;
    expect(save({ investigation: true }, twoRepos).conflicts).toEqual(['type', 'repos', 'baseBranch']);
    expect(save({ worktree: false }, twoRepos).conflicts).toEqual(['repos', 'baseBranch', 'worktree']);
    expect(save({ repos: ['p1', 'p2'] }, { ...card, branch: 'release' }).conflicts).toEqual(['repos', 'baseBranch']);
    // These two do hold together.
    expect(save({ baseBranch: 'release' }, { ...card, marketer: true })).toEqual({ patch: { branch: 'release' }, conflicts: [] });
  });

  // The base is dropped on both sides: a row with the same value twice is no choice.
  it('shows only the asked fields whose stored values differ', () => {
    const twoRepos = { ...card, linkedProjectIds: ['p2'], branch: undefined } as unknown as Task;
    const shown = (edit: Partial<TaskFields>) => visibleConflicts({ ...fieldsFromCard(card), ...edit }, fieldsFromCard(twoRepos), save(edit, twoRepos).conflicts);
    expect(shown({ investigation: true })).toEqual(['type', 'repos']);
    expect(shown({ worktree: false })).toEqual(['repos', 'worktree']);
  });

  it('does not ask when the only difference is a base neither card keeps', () => {
    const twoRepos = { ...card, linkedProjectIds: ['p2'], branch: undefined } as unknown as Task;
    expect(save({ repos: ['p1', 'p2'], baseBranch: 'release', hidden: true }, twoRepos)).toEqual({ patch: { hidden: true }, conflicts: [] });
  });

  // Auto-run endorses what the author read: a text changed meanwhile has to be shown first.
  it('asks before auto-run is allowed for content the form does not show', () => {
    expect(save({ autoRun: true }, { ...card, description: 'rm -rf, but politely' }).conflicts).toEqual(['text']);
    expect(save({ autoRun: true }, { ...card, estimateMinutes: 240 })).toEqual({ patch: { autoRun: true }, conflicts: [] });
  });

  describe('a launch', () => {
    const launch = (edit: Partial<TaskFields>, current: Task) => save(edit, current, card, true);

    it('asks about content somebody else changed, though the operator changed nothing or another field', () => {
      const changed = { ...card, description: 'their text' };
      expect(launch({}, changed)).toEqual({ patch: {}, conflicts: ['text'] });
      expect(launch({ model: 'sonnet-5' }, changed)).toEqual({ patch: {}, conflicts: ['text'] });
      expect(launch({}, { ...changed, title: 'Theirs', estimateMinutes: 240 }).conflicts).toEqual(['title', 'text']);
    });

    it('does not stop for the estimate, «hidden» or the type', () => {
      expect(launch({}, { ...card, estimateMinutes: 240, hidden: true, deepAnalysis: true })).toEqual({ patch: {}, conflicts: [] });
      expect(launch({ title: 'x' }, { ...card, estimateMinutes: 240 })).toEqual({ patch: { title: 'x' }, conflicts: [] });
    });

    it('does not ask when both made the same change', () => {
      expect(launch({ text: 'same' }, { ...card, description: 'same' })).toEqual({ patch: {}, conflicts: [] });
    });

    it('a save of the same edit still merges without a question', () => {
      expect(save({ model: 'sonnet-5' }, { ...card, description: 'their text' })).toEqual({ patch: { model: 'sonnet-5' }, conflicts: [] });
    });

    // Their new type leaves room for one repository: «mine» about the repositories alone would be lost.
    it('asks about their type too when the operator\'s repositories cannot hold under it', () => {
      const two = { ...card, linkedProjectIds: ['p2'], branch: undefined } as unknown as Task;
      const theirs = { ...two, linkedProjectIds: [], kind: 'investigation' } as unknown as Task;
      const opened = fieldsFromCard(two);
      const base = { card: two, fields: opened };
      const { conflicts } = mergeTaskEdit(opened, base, theirs, true);
      expect(conflicts).toEqual(['type', 'repos']);
      const mine = settleConflict(opened, base, theirs, conflicts, 'mine');
      expect(mergeTaskEdit(mine.now, mine.base, theirs, true)).toEqual({ patch: { linkedProjectIds: ['p2'], kind: '' }, conflicts: [] });
    });

    it('goes on with the content the answer picked, and asks again about a third change', () => {
      const opened = fieldsFromCard(card);
      const base = { card, fields: opened };
      const changed = { ...card, description: 'their text' };
      const mine = settleConflict(opened, base, changed, ['text'], 'mine');
      expect(mergeTaskEdit(mine.now, mine.base, changed, true)).toEqual({ patch: { description: 'wire GitHub OAuth' }, conflicts: [] });
      const theirs = settleConflict(opened, base, changed, ['text'], 'theirs');
      expect(theirs.now.text).toBe('their text');
      expect(mergeTaskEdit(theirs.now, theirs.base, changed, true)).toEqual({ patch: {}, conflicts: [] });
      expect(mergeTaskEdit(theirs.now, theirs.base, { ...changed, description: 'third text' }, true).conflicts).toEqual(['text']);
    });
  });

  describe('settleConflict', () => {
    const opened = fieldsFromCard(card);
    const base = { card, fields: opened };
    const now = { ...opened, title: 'Mine', hidden: true };
    const current = { ...card, title: 'Theirs', model: 'sonnet-5' };

    it('«mine» writes the asked field over theirs and keeps their other changes', () => {
      const s = settleConflict(now, base, current, ['title'], 'mine');
      expect(mergeTaskEdit(s.now, s.base, current)).toEqual({ patch: { title: 'Mine', hidden: true }, conflicts: [] });
    });

    it('«theirs» drops the asked field only', () => {
      const s = settleConflict(now, base, current, ['title'], 'theirs');
      expect(s.now.title).toBe('Theirs');
      expect(mergeTaskEdit(s.now, s.base, current)).toEqual({ patch: { hidden: true }, conflicts: [] });
    });

    it('a third change of the same field after the answer is asked about again', () => {
      const s = settleConflict(now, base, current, ['title'], 'mine');
      expect(mergeTaskEdit(s.now, s.base, { ...current, title: 'Third' }).conflicts).toEqual(['title']);
    });

    it('auto-run after the answer goes with the content the operator chose', () => {
      const endorsed = { ...opened, autoRun: true };
      const changed = { ...card, description: 'their text' };
      const mine = settleConflict(endorsed, base, changed, ['text'], 'mine');
      expect(mergeTaskEdit(mine.now, mine.base, changed).patch).toEqual({ description: 'wire GitHub OAuth', autoRun: true });
      const theirs = settleConflict(endorsed, base, changed, ['text'], 'theirs');
      expect(mergeTaskEdit(theirs.now, theirs.base, changed).patch).toEqual({ autoRun: true });
    });

    it('either answer settles changes that cannot both hold', () => {
      const twoRepos = { ...card, linkedProjectIds: ['p2'], branch: undefined } as unknown as Task;
      const asked = ['type', 'repos', 'baseBranch'] as const;
      const investigation = { ...opened, investigation: true };
      const mine = settleConflict(investigation, base, twoRepos, asked, 'mine');
      expect(mergeTaskEdit(mine.now, mine.base, twoRepos)).toEqual({ patch: { linkedProjectIds: [], kind: 'investigation' }, conflicts: [] });
      const theirs = settleConflict(investigation, base, twoRepos, asked, 'theirs');
      expect(mergeTaskEdit(theirs.now, theirs.base, twoRepos)).toEqual({ patch: {}, conflicts: [] });
    });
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
