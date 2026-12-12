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
