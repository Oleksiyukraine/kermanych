# Sidebar: «⋮» menu on workspace and project rows

## Goal

A workspace or project row in the left sidebar gets a «⋮» button on hover. It opens a
context menu with links to that row's settings and the actions people reach for on a
project or a workspace, so they no longer have to select the row first, then find the ⚙ in
the header, then the right settings section, or the right button in the footer.

## Context

- `apps/ui/src/layouts/MainLayout.vue` draws the tree: `KWorkspaceRow` per workspace, then
  `KRailItem` per project (grouped and «local-only» lists).
- `components/kit/KWorkspaceRow.vue`: chevron, body (selects the scope) and a 28px right slot
  shared by the attention mark and the «+» (new project, opens the project wizard). The «+»
  shows on hover or focus and hides the mark (`visibility: hidden`).
- `components/kit/KRailItem.vue`: the whole row is ONE `<button>`, so a second button cannot
  live inside it (nested interactive content is invalid HTML).
- Settings (`pages/SettingsPage.vue`, `lib/settings.ts`) always configure the SELECTED project
  (`store.selectedProjectId`) or workspace (`store.selectedWorkspaceId`); the URL holds only
  the section key. Project sections: `project-basics`, `project-git`, `project-files`,
  `project-defaults`, `project-env`, `project-danger`; workspace sections: `workspace-basics`,
  `workspace-members`, `workspace-danger`. Delete buttons there are owner-only, with a
  confirmation; a workspace can be deleted only when empty.
- Existing actions the menu reuses: the task editor (`stores/task-editor.ts`, opened from
  anywhere with a `seed`), the project wizard (`onb.openWizard`, modes `create` / `connect`),
  the footer Pull (`store.pullProject`, `lib/git-pull.ts` toast), the terminal panel
  (`toggleTerminal`), the file manager (`store.toggleFileManager`), the project move behind the
  drag-and-drop (`projects.moveProject`, `canDropProject`, `useKeyedAction` in MainLayout).
- «Відкрити в редакторі» exists for sessions only (`POST /sessions/:id/editor`,
  `SupervisorService.openInEditor`: `$KERMANYCH_EDITOR` or `code`). There is no route to open a
  project's folder in the editor or the file manager.
- Menus: `lib/menu.ts` (`placeMenu`, `isAnchorOffscreen`) places the app's popups as
  `position: fixed` nodes under `<body>`; `KSplitButton`, `KProjectSwitcher`, `KChipSelect` use
  it; `useOverlayOpen` treats `[role="menu"]` as an open overlay.
- The app runs in the browser and as the desktop app on macOS and Linux; the api runs on the
  same machine in both cases.
- No earlier attempt at a sidebar menu in the history. The header used to have separate
  workspace/project ⚙ buttons; they were merged into one gear that follows the selection —
  this menu does not bring them back, it links into the same settings screen.

## Decisions

1. **Same row behaviour for workspace and project.** On hover (or keyboard focus inside the
   row) the right slot shows a «⋮» button (vertical dots, a drawn `KIcon`, Lucide
   `ellipsis-vertical`) in place of the attention mark, the way the workspace «+» does today.
   The mark stays in the row's tooltip and accessible name. The menu contents differ by row
   type.
2. **The workspace row loses its «+».** «Новий проєкт…» moves into the workspace menu. The «+»
   beside the «Воркспейси» heading (new workspace) stays.
   Rejected: «+» and «⋮» side by side — the operator wants the two rows to behave the same.
3. **Two ways to open the menu:** a click on «⋮» and a right click anywhere on the row. In the
   minified rail (76px, initials only) there is no room for «⋮», so the right click is the way
   there. `Escape` and a click outside close it; focus returns to «⋮».
   Rejected: «⋮» only — the minified rail would have no menu.
4. **Project menu** (top to bottom):
   - «Нова задача» — the task editor seeded with this repository (`seed.repos: [id]`,
     `workspaceId` of the project).
   - «Відкрити в редакторі» — new `POST /projects/:id/editor`: the project's `localRepoPath` in
     `$KERMANYCH_EDITOR` or `code`, the same rule as for sessions.
   - «Показати теку» — new `POST /projects/:id/reveal`: opens the folder in the system file
     manager (`open <dir>` on macOS, `xdg-open <dir>` on Linux). Label «Показати в Finder» on
     macOS, «Відкрити теку» elsewhere.
   - «Копіювати шлях до теки» — `localRepoPath` to the clipboard, with a toast.
   - «Pull» — the footer's pull for this project, the same toast text (`pullSummary`).
   - «Термінал» — opens the terminal panel for this project.
   - «Файли» — opens the file manager on the side it was last docked.
   - «Перемістити у воркспейс…» — the menu swaps its list for the other workspaces (with a
     «‹ Назад» row); picking one does what dropping the row on it does, with the same
     refusals. Only where the drag is allowed (a cloud project, the cloud list read).
   - Group «Налаштування»: Основне, Git Налаштування, Файли сесії, Запуск задач, Змінні
     середовища — each a separate item that opens that section.
   - «Видалити проєкт…» (danger colour, last) — opens «Небезпечна зона»; the owner check and
     the confirmation stay there.

   A project NOT connected on this machine (`unbound`) shows «Підключити теку…» (the wizard in
   `connect` mode) instead of the five folder actions (editor, folder, path, Pull, terminal).
   An `orphan` (its cloud project is gone) has no «Нова задача» and no «Перемістити»: nothing
   new should start there.
5. **Workspace menu** (top to bottom): «Нова задача у воркспейсі» (task editor with the
   workspace, repositories picked in the form), «Новий проєкт…» (the project wizard, as the
   «+» did), group «Налаштування»: Основне, Учасники, then «Видалити воркспейс…» (danger,
   opens «Небезпечна зона»).
   Rejected: collapse/expand-all items.
   *Superseded for the settings, here and in decisions 4, 6 and 8, by
   `2026-12-27-settings-scopes-modal.md`: one «Налаштування» item that opens a modal for the row,
   without selecting it.*
6. **Settings links: each section is its own item** under a «Налаштування» heading in the
   menu. Rejected: one «Налаштування» item; a «Налаштування ›» submenu.
7. **Delete items only lead to «Небезпечна зона»**; no new delete logic, no second
   confirmation path. Rejected: deleting straight from the menu; no delete item at all.
8. **What changes the selection:** items that open a screen or a panel tied to the selection
   — every settings item, «Термінал», «Файли» — select the row first (project:
   `store.selectProject`; workspace: `store.selectWorkspace`), then open it. Everything else
   («Нова задача», editor, folder, copy path, Pull, move, new project, connect) runs on the
   row's own id and leaves the selection as it is. Rejected: every item selects the row —
   copying a path or pulling another project would switch «Агенти» to it.
9. **One menu component** in the kit (`KRowMenu.vue` or similar): items with an optional icon,
   heading, separator, danger tone, disabled state with a reason tooltip; `role="menu"` /
   `menuitem`, arrow keys, `Home`/`End`, `Escape`; placed with `placeMenu` under `<body>`.
   MainLayout builds the item lists and owns the actions; `KWorkspaceRow` and `KRailItem` only
   render the «⋮» and emit `menu` with the anchor (button rect or the right-click point).
   `KRailItem` becomes a wrapper with the row `<button>` and the «⋮» `<button>` as siblings,
   like `KWorkspaceRow`; its look, drag and click behaviour stay the same.
10. **Async feedback** per the README «Async states» rules: Pull, editor, folder and move run
    through `useAsyncAction` / `useKeyedAction`; a failure is a toast with the api's message
    (e.g. no editor binary: the api reports it instead of swallowing the spawn error).
11. **The header project switcher (`KProjectSwitcher`) gets no menu** — out of scope.
12. **Shortcuts right of the items** (added 2026-12-13 at the operator's request). Each one
    works everywhere, for the selected project (else the selected workspace), and, while the
    menu is open, for that menu's row — like the «Агенти» ⋯ menu, whose ⌘E/⌘D work whenever a
    session is selected. Never while typing in a field, never under a dialog or another menu,
    and only through an item the row's menu offers at that moment (an unbound project has no
    ⇧⌘E). Listed in Settings → «Гарячі клавіші». Matched on the physical key, so ⌥ on a Mac and
    the Ukrainian layout match too. Labels are `⌥⌘N` on macOS, `Ctrl+Alt+N` on Linux.

    | Item | Keys | Why this one |
    |---|---|---|
    | Нова задача (project / workspace) | ⌥⌘N | ⌘N is the browser's new window and never reaches the page |
    | Відкрити в редакторі | ⇧⌘E | ⌘E already opens a session in the editor on «Агенти» |
    | Показати в Finder / Відкрити теку | ⌥⌘R | VS Code's «Reveal in Finder» |
    | Копіювати шлях до теки | ⌥⌘C | VS Code's «Copy Path»; in a Chrome tab DevTools takes it, the desktop app is free |
    | Pull | ⇧⌘P | — |
    | Термінал | Ctrl+` | the existing binding (toggles) |
    | Файли | ⌘B | the existing binding (toggles) |
    | Налаштування → Основне (project / workspace) | ⌘, | the macOS settings key |

    Other settings sections, «Перемістити…» and «Видалити…» have none.
    Rejected: keys only while the menu is open; labels for the two existing bindings only.

## Changes

- `apps/api`: `ProjectsController` — `POST :id/editor`, `POST :id/reveal`;
  `SupervisorService.openProjectFolder(id, target)` over the new `supervisor/open-folder.ts`
  (command per target and platform; resolves on `spawn`, rejects with a readable reason on
  `error`, e.g. a missing editor binary). Unbound or unknown project → 400.
  Test: `test/open-folder.spec.ts`.
- `apps/ui/src/components/kit/KIcon.vue` — `moreVertical` and `folder` icons.
- `apps/ui/src/lib/row-menu.ts` (new) — the item lists (`projectMenu`, `workspaceMenu`,
  `moveMenu`) and the open request a row emits. Test: `test/row-menu.spec.ts`.
- `apps/ui/src/components/kit/KRowMenu.vue` (new) — the menu: teleported, placed by
  `placeMenu`, arrows / Home / End / Esc / Tab, closes on an outside press, scroll or resize.
- `apps/ui/src/lib/menu.ts` — `placeMenu` takes an optional height cap; the row menu passes
  `Infinity`, so its ~15 items show whole instead of scrolling at the 320px list cap.
- `KWorkspaceRow.vue` — «+» replaced by «⋮», `menu` event, right click; `add-project` event
  removed.
- `KRailItem.vue` — a wrapper around the row button and the «⋮» (`menu` prop, off in the
  header switcher); `inheritAttrs: false` keeps the fallthrough attributes on the row button.
- `layouts/MainLayout.vue` — menu state and actions. The footer Pull became a keyed action
  (`pulling`) shared with the menu; a pull of a project other than the selected one names it in
  the toast («Pull «Acme Web»: …»). `toggleTerminal` split off `showTerminal`.
- `lib/api.ts`, `stores/orchestrator.ts` — `openProjectFolder`.
- i18n uk/en `kit.rowMenu.*`, `kit.workspaceRow.menu` (replaces `addProject`),
  `kit.railItem.menu`, the kit gallery's tree caption, and the «Задачі» empty state that pointed
  at the sidebar «+»; the kit gallery opens both menus.
- `kermanych/README.md` — «Workspaces, projects and tasks» (new «The sidebar row menu») and «The
  project wizard».

## Verification

- `apps/ui`: `vitest run test/row-menu.spec.ts test/menu.spec.ts test/i18n-completeness.spec.ts
  test/i18n-compile.spec.ts test/git-pull.spec.ts` — pass; `vue-tsc --noEmit` — clean.
- `apps/api`: `tsc --noEmit` — clean; `vitest run test/open-folder.spec.ts
  test/docs-raw-route.spec.ts` — pass. `POST /api/projects/nope/editor` → 400 «project not found».
- Live preview (`KERMANYCH_PREVIEW`): hover shows «⋮» in place of the mark; «⋮» and a right
  click open the menu, a second «⋮» press closes it, Esc closes and returns focus to «⋮»;
  End / ArrowDown wrap, Enter picks; «Git Налаштування» of a non-selected project selected it
  and opened `/settings/project-git`; «Pull» of a non-selected project ran with the named toast
  and kept the selection; «Нова задача» opened the task form with that repository and kept the
  selection; «Термінал» selected the project and opened its shell; the collapsed rail opens the
  menu by right click; the header switcher's rows are still `menuitem` buttons without «⋮».
  The workspace menu was checked in the kit gallery (`/kit`): the preview has no cloud
  workspaces, so neither the workspace rows nor «Перемістити у воркспейс…» show in the sidebar
  there. «Відкрити в редакторі» / «Показати в Finder» were not clicked live (they open apps on
  the operator's machine); the command choice and the missing-binary error are unit-tested.

## Documentation impact

`kermanych/README.md` — the sidebar's row menu and the moved «Новий проєкт…».
