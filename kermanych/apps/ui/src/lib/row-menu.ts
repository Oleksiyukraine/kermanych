// The sidebar row menu's contents (docs/specs/2026-12-12-sidebar-item-menu.md): what «⋮» or a
// right click on a workspace or project row offers. Pure, so which item shows for which row —
// a project connected here or not, one whose cloud row is gone, one that cannot move — is pinned
// down in test/row-menu.spec.ts rather than by clicking through the states. MainLayout owns
// what each id does; KRowMenu only draws the list.
import type { KIconName } from '../components/kit/KIcon.vue';
import { SETTINGS_CATEGORIES, type SettingsScope } from './settings';
import type { AnchorRect } from './menu';

// What a row hands up when its menu is asked for: where to pin it, the «⋮» that opened it (none
// for a right click), and where focus returns when the keyboard closes it.
export type RowMenuRequest = { anchor: AnchorRect; opener?: HTMLElement; focusBack: HTMLElement };

// The request a «⋮» click makes: pinned under the button, focus back onto it.
export function buttonMenuRequest(button: HTMLElement): RowMenuRequest {
  const r = button.getBoundingClientRect();
  return { anchor: { top: r.top, bottom: r.bottom, left: r.left, width: r.width }, opener: button, focusBack: button };
}

// The request a right click makes: pinned at the pointer, focus back onto the row's control.
export function pointMenuRequest(e: MouseEvent, focusBack: HTMLElement): RowMenuRequest {
  return { anchor: { top: e.clientY, bottom: e.clientY, left: e.clientX, width: 0 }, focusBack };
}

// ── Shortcuts (docs/specs/2026-12-12-sidebar-item-menu.md, decision 12) ──────────────────────
// A combination shown right of an item. It runs the item for the menu's row while the menu is
// open (KRowMenu), and for the selected project or workspace anywhere else (MainLayout). Matched
// on the physical key (`code`), so ⌥ on a Mac (which turns `key` into «˜», «®»…) and a
// Ukrainian layout both still match.
export interface RowShortcut {
  code: string;
  // What the label prints for the key.
  key: string;
  alt?: boolean;
  shift?: boolean;
  // Control itself on every platform (the terminal's Ctrl+`), not ⌘-or-Ctrl.
  ctrl?: boolean;
}

export const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

// By item id; the same id means the same thing in the project and the workspace menu («Нова
// задача», the first settings section). Terminal and files are the app's existing bindings.
export const ROW_SHORTCUTS: Readonly<Record<string, RowShortcut>> = {
  newTask: { code: 'KeyN', key: 'N', alt: true },
  editor: { code: 'KeyE', key: 'E', shift: true },
  reveal: { code: 'KeyR', key: 'R', alt: true },
  copyPath: { code: 'KeyC', key: 'C', alt: true },
  pull: { code: 'KeyP', key: 'P', shift: true },
  terminal: { code: 'Backquote', key: '`', ctrl: true },
  files: { code: 'KeyB', key: 'B' },
  'settings:project-basics': { code: 'Comma', key: ',' },
  'settings:workspace-basics': { code: 'Comma', key: ',' },
};

// «⌥⌘N» on a Mac, «Ctrl+Alt+N» elsewhere — the way each platform writes its own menus.
export function shortcutLabel(sc: RowShortcut, mac: boolean): string {
  if (mac) return `${sc.ctrl ? '⌃' : ''}${sc.alt ? '⌥' : ''}${sc.shift ? '⇧' : ''}${sc.ctrl ? '' : '⌘'}${sc.key}`;
  return ['Ctrl', sc.alt ? 'Alt' : '', sc.shift ? 'Shift' : '', sc.key].filter(Boolean).join('+');
}

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

function matches(e: KeyLike, sc: RowShortcut): boolean {
  if (e.code !== sc.code || e.altKey !== !!sc.alt || e.shiftKey !== !!sc.shift) return false;
  // ⌘ or Ctrl, as the app's other bindings (⌘B, ⌘\) accept either.
  return sc.ctrl ? e.ctrlKey && !e.metaKey : e.metaKey || e.ctrlKey;
}

// The item a key press runs: one the list offers and does not block. An item the row lacks
// (an unbound project's editor, an orphan's new task) is not run by its keys either.
export function shortcutItem(e: KeyLike, entries: readonly RowMenuEntry[]): string | undefined {
  for (const entry of entries) {
    if (entry.kind !== 'item' || entry.disabled) continue;
    const sc = ROW_SHORTCUTS[entry.id];
    if (sc && matches(e, sc)) return entry.id;
  }
  return undefined;
}

export type RowMenuEntry =
  | { kind: 'heading'; label: string }
  | { kind: 'separator' }
  | {
      kind: 'item';
      id: string;
      label: string;
      // A drawn mark, or a text glyph where the footer already uses one for the same thing
      // (↓ Pull, >_ terminal): the menu repeats the mark the operator knows from there.
      icon?: KIconName;
      glyph?: string;
      danger?: boolean;
      // Running right now (Pull): the item is blocked and says so in `hint`.
      disabled?: boolean;
      hint?: string;
      // Opens another list in the same menu instead of acting.
      drill?: boolean;
    };

type T = (key: string, named?: Record<string, unknown>) => string;

/** A settings item's id: the section key it opens. */
export const SETTINGS_PREFIX = 'settings:';
/** «Перемістити у воркспейс…» list: one id per target workspace. */
export const MOVE_PREFIX = 'moveTo:';

function settingsEntries(scope: Exclude<SettingsScope, 'app'>, deleteLabel: string, t: T): RowMenuEntry[] {
  const sections = SETTINGS_CATEGORIES.filter((c) => c.scope === scope);
  const danger = sections.find((c) => c.danger);
  return [
    { kind: 'separator' },
    { kind: 'heading', label: t('kit.rowMenu.settings') },
    ...sections
      .filter((c) => !c.danger)
      .map((c): RowMenuEntry => ({ kind: 'item', id: SETTINGS_PREFIX + c.key, label: t(`settings.categories.${c.key}.label`) })),
    // Deleting stays in «Небезпечна зона» with its owner check and confirmation (decision 7):
    // this item only opens it.
    ...(danger
      ? ([
          { kind: 'separator' },
          { kind: 'item', id: SETTINGS_PREFIX + danger.key, label: deleteLabel, glyph: '✕', danger: true },
        ] satisfies RowMenuEntry[])
      : []),
  ];
}

export interface ProjectMenuContext {
  state: 'bound' | 'unbound' | 'orphan';
  // The local row has a folder on this machine (bound, or an orphan that still has one).
  hasFolder: boolean;
  // It may move to another workspace: the drag would be allowed and there is somewhere to go.
  canMove: boolean;
  mac: boolean;
  pulling: boolean;
}

export function projectMenu(ctx: ProjectMenuContext, t: T): RowMenuEntry[] {
  const entries: RowMenuEntry[] = [];
  // An orphan's cloud project is gone: nothing new starts there (decision 4).
  if (ctx.state !== 'orphan') entries.push({ kind: 'item', id: 'newTask', label: t('kit.rowMenu.newTask'), icon: 'plus' });
  if (ctx.hasFolder) {
    entries.push(
      { kind: 'item', id: 'editor', label: t('kit.rowMenu.editor'), glyph: '⧉' },
      { kind: 'item', id: 'reveal', label: t(ctx.mac ? 'kit.rowMenu.revealMac' : 'kit.rowMenu.reveal'), icon: 'folder' },
      { kind: 'item', id: 'copyPath', label: t('kit.rowMenu.copyPath'), icon: 'copy' },
      {
        kind: 'item',
        id: 'pull',
        label: 'Pull',
        glyph: '↓',
        disabled: ctx.pulling,
        ...(ctx.pulling ? { hint: t('kit.rowMenu.pulling') } : {}),
      },
      { kind: 'item', id: 'terminal', label: t('kit.rowMenu.terminal'), glyph: '>_' },
      { kind: 'item', id: 'files', label: t('kit.rowMenu.files'), glyph: '◧' },
    );
  } else if (ctx.state === 'unbound') {
    entries.push({ kind: 'item', id: 'connect', label: t('kit.rowMenu.connect'), icon: 'folder' });
  }
  if (ctx.state !== 'orphan' && ctx.canMove) {
    entries.push({ kind: 'item', id: 'move', label: t('kit.rowMenu.move'), glyph: '⇄', drill: true });
  }
  // How fully the project is set up (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 6).
  if (ctx.state !== 'orphan') entries.push({ kind: 'item', id: 'setup', label: t('kit.rowMenu.setup'), glyph: '✓' });
  return [...entries, ...settingsEntries('project', t('kit.rowMenu.deleteProject'), t)];
}

export function workspaceMenu(t: T): RowMenuEntry[] {
  return [
    { kind: 'item', id: 'newTask', label: t('kit.rowMenu.newWorkspaceTask'), icon: 'plus' },
    { kind: 'item', id: 'newProject', label: t('kit.rowMenu.newProject'), icon: 'folder' },
    ...settingsEntries('workspace', t('kit.rowMenu.deleteWorkspace'), t),
  ];
}

// The «Перемістити у воркспейс…» list: back first, then the targets in sidebar order.
export function moveMenu(targets: readonly { id: string; name: string }[], t: T): RowMenuEntry[] {
  return [
    { kind: 'item', id: 'back', label: t('kit.rowMenu.back'), icon: 'chevronLeft' },
    { kind: 'separator' },
    { kind: 'heading', label: t('kit.rowMenu.moveTo') },
    ...targets.map((w): RowMenuEntry => ({ kind: 'item', id: MOVE_PREFIX + w.id, label: w.name })),
  ];
}
