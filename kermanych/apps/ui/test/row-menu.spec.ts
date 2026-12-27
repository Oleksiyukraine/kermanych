import { describe, expect, it } from 'vitest';
import { ROW_SHORTCUTS, moveMenu, projectMenu, shortcutItem, shortcutLabel, workspaceMenu, type ProjectMenuContext, type RowMenuEntry } from '../src/lib/row-menu';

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
      'setup',
      ...PROJECT_SETTINGS,
      'settings:project-danger',
    ]);
  });

  it('offers «Підключити теку…» instead of the folder actions when this machine has no folder', () => {
    const got = ids(projectMenu({ ...base, state: 'unbound', hasFolder: false }, t));
    expect(got).toContain('connect');
    expect(got).toContain('setup');
  });

  it('starts nothing new on an orphan: no new task, no move, but its folder stays usable', () => {
    const got = ids(projectMenu({ ...base, state: 'orphan', canMove: true }, t));
    expect(got).not.toContain('newTask');
    expect(got).not.toContain('move');
    expect(got).not.toContain('connect');
    expect(got).not.toContain('setup');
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

describe('row menu shortcuts', () => {
  const key = (code: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
    code,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
  });

  it('writes ⌘ glyphs on a Mac and Ctrl+ elsewhere', () => {
    expect(shortcutLabel(ROW_SHORTCUTS.newTask!, true)).toBe('⌥⌘N');
    expect(shortcutLabel(ROW_SHORTCUTS.newTask!, false)).toBe('Ctrl+Alt+N');
    expect(shortcutLabel(ROW_SHORTCUTS.editor!, true)).toBe('⇧⌘E');
    expect(shortcutLabel(ROW_SHORTCUTS.terminal!, true)).toBe('⌃`');
    expect(shortcutLabel(ROW_SHORTCUTS.terminal!, false)).toBe('Ctrl+`');
  });

  it('finds the item by the physical key, with ⌘ or Ctrl', () => {
    const entries = projectMenu(base, t);
    expect(shortcutItem(key('KeyE', { meta: true, shift: true }), entries)).toBe('editor');
    expect(shortcutItem(key('KeyR', { ctrl: true, alt: true }), entries)).toBe('reveal');
    expect(shortcutItem(key('Comma', { meta: true }), entries)).toBe('settings:project-basics');
    expect(shortcutItem(key('Comma', { meta: true }), workspaceMenu(t))).toBe('settings:workspace-basics');
  });

  it('needs the exact modifiers: ⌘E is the session editor, not this one', () => {
    expect(shortcutItem(key('KeyE', { meta: true }), projectMenu(base, t))).toBeUndefined();
    expect(shortcutItem(key('KeyN', { meta: true }), projectMenu(base, t))).toBeUndefined();
  });

  it('runs only what the row offers and does not block', () => {
    const editor = key('KeyE', { meta: true, shift: true });
    expect(shortcutItem(editor, projectMenu({ ...base, state: 'unbound', hasFolder: false }, t))).toBeUndefined();
    expect(shortcutItem(key('KeyN', { meta: true, alt: true }), projectMenu({ ...base, state: 'orphan' }, t))).toBeUndefined();
    expect(shortcutItem(key('KeyP', { meta: true, shift: true }), projectMenu({ ...base, pulling: true }, t))).toBeUndefined();
  });

  it('takes the terminal on Control only, never ⌘', () => {
    const entries = projectMenu(base, t);
    expect(shortcutItem(key('Backquote', { ctrl: true }), entries)).toBe('terminal');
    expect(shortcutItem(key('Backquote', { meta: true }), entries)).toBeUndefined();
  });
});
