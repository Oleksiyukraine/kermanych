import { describe, expect, it } from 'vitest';
import { moveMenu, projectMenu, workspaceMenu, type ProjectMenuContext, type RowMenuEntry } from '../src/lib/row-menu';

const t = (key: string) => key;
const ids = (entries: RowMenuEntry[]) => entries.flatMap((e) => (e.kind === 'item' ? [e.id] : []));
const base: ProjectMenuContext = { state: 'bound', hasFolder: true, canMove: true, mac: false, pulling: false };

const PROJECT_SETTINGS = [
  'settings:project-basics',
  'settings:project-git',
  'settings:project-files',
  'settings:project-defaults',
  'settings:project-env',
];

describe('projectMenu', () => {
  it('offers the folder actions, the move, every settings section and delete for a connected project', () => {
    expect(ids(projectMenu(base, t))).toEqual([
      'newTask',
      'editor',
      'reveal',
      'copyPath',
      'pull',
      'terminal',
      'files',
      'move',
      ...PROJECT_SETTINGS,
      'settings:project-danger',
    ]);
  });

  it('offers «Підключити теку…» instead of the folder actions when this machine has no folder', () => {
    const got = ids(projectMenu({ ...base, state: 'unbound', hasFolder: false }, t));
    expect(got).toContain('connect');
  });

  it('starts nothing new on an orphan: no new task, no move, but its folder stays usable', () => {
    const got = ids(projectMenu({ ...base, state: 'orphan', canMove: true }, t));
    expect(got).not.toContain('newTask');
    expect(got).not.toContain('move');
    expect(got).not.toContain('connect');
    expect(got).toContain('editor');
  });

  it('leaves the move out when the drag would be refused', () => {
    expect(ids(projectMenu({ ...base, canMove: false }, t))).not.toContain('move');
  });

  it('blocks Pull with the reason while one runs', () => {
    const pull = projectMenu({ ...base, pulling: true }, t).find((e) => e.kind === 'item' && e.id === 'pull');
    expect(pull).toMatchObject({ disabled: true, hint: 'kit.rowMenu.pulling' });
  });

  it('names Finder on a Mac', () => {
    const label = (mac: boolean) =>
      projectMenu({ ...base, mac }, t).find((e) => e.kind === 'item' && e.id === 'reveal');
    expect(label(true)).toMatchObject({ label: 'kit.rowMenu.revealMac' });
    expect(label(false)).toMatchObject({ label: 'kit.rowMenu.reveal' });
  });

  it('marks delete as danger and has it open «Небезпечна зона»', () => {
    const last = projectMenu(base, t).at(-1);
    expect(last).toMatchObject({ kind: 'item', id: 'settings:project-danger', danger: true, label: 'kit.rowMenu.deleteProject' });
  });
});

describe('workspaceMenu', () => {
  it('offers a task, a project, its settings sections and delete', () => {
    expect(ids(workspaceMenu(t))).toEqual([
      'newTask',
      'newProject',
      'settings:workspace-basics',
      'settings:workspace-members',
      'settings:workspace-danger',
    ]);
  });
});

describe('moveMenu', () => {
  it('lists «Назад» first, then the targets in the order given', () => {
    expect(ids(moveMenu([{ id: 'w2', name: 'Особисте' }, { id: 'w3', name: 'AAA' }], t))).toEqual(['back', 'moveTo:w2', 'moveTo:w3']);
  });
});
