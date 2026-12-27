# Project and workspace settings in a modal, the gear for the app only

## Goal

New users do not tell project, workspace and app settings apart. The operator asked for:

1. In the sidebar row menu (a project or a workspace), the whole «Налаштування» group becomes one
   item, «Налаштування».
2. That item opens a modal with every setting of that project or workspace.
3. The header gear always opens the app's settings.

## Context

- All three scopes lived on one screen, `pages/SettingsPage.vue` (3 800 lines, `/settings/:section?`),
  behind a Проєкт / Воркспейс / Застосунок switch at the top of the rail.
- The gear opened a different scope each time: the selected project, else the selected workspace,
  else the app (`openSettings` in `MainLayout.vue`). The same icon led to three places.
- The row menu listed every section (`lib/row-menu.ts`, `settingsEntries`), so «Основне» and
  «Небезпечна зона» of a project read as peers of «Термінал» and «Файли». Picking one selected the
  row and left the current screen for the settings screen.
- The screen always configured the SELECTED project or workspace, not the one it was opened for.
- Other ways in: the footer's folder path, the avatar tile, «Пульт» in the footer, ЦУК's `navigate`
  (`lib/cuk-places.ts`), the setup list (`SetupAdviceView.vue`), the «Розпочати» card «Запросити
  учасника» (`stores/onboarding.ts`), «Ревізор» in «ШІ-команда» (`AiAgentPage.vue`).

## Decisions

1. **One «Налаштування» item per row menu**, with the ⌘, the first section had. This reverses
   decision 6 of `2026-12-12-sidebar-item-menu.md` (each section its own item) at the operator's
   request.
   Its mark is a pair of sliders, not a gear: the gear means the app's settings and nothing else.
2. **«Видалити проєкт…» / «Видалити воркспейс…» stay in the menu**, last and in the danger colour.
   They are an action, not a settings section, and still only open «Небезпечна зона» of the modal.
3. **A modal over the current screen, for the row it was opened from.** It names its project or
   workspace in the title and takes its id, so opening it no longer changes the selection or leaves
   the screen. This reverses «Settings select the row first» (decision 8 of the same spec).
4. **No switch between scopes anywhere.** The modal of a project shows project sections only, the
   modal of a workspace its own, the screen behind the gear the app's own. A line in the app
   screen's rail says where project and workspace settings are, for those used to the switch.
   Rejected: keeping the switch as a second way in; it is the thing that mixed the three.
5. **App settings stay a screen** (`/settings/:section?`). The operator asked for a modal for
   projects and workspaces only, and the different shape helps to tell them apart.
6. **Unsaved edits hold the modal**: Esc, a click outside, ✕, a link that leads away and opening
   other settings all ask «Відкинути зміни?» first. While a write runs the modal cannot be closed.
   Going to another screen closes it the same way; the screen under it changing its own address
   does not. «Тестування» rewrites its query when the selected project changes, and ЦУК selects a
   project right before it opens that project's settings.
   A link to a screen that shows the selected project («ШІ-команда → Навички») selects the modal's
   project first.
7. **The modal is opened through a store** (`stores/settings-dialog.ts`), like the task form and the
   project wizard, not through the URL. An old `/settings/project-…` address (a bookmark, the last
   screen restored after an update) opens the app settings.
8. **⌘, keeps its meaning**: the settings of the selected project, else workspace. With the sidebar
   hidden (focus mode) it and the footer's folder path are the ways to the project's settings.

## Changes

- `apps/ui/src/stores/settings-dialog.ts` (new): what the modal shows, the unsaved-edits guard, and
  the `$pageview` its sections used to send as a screen (`trackModalScreen` in `lib/telemetry.ts`).
- `apps/ui/src/components/settings/`: `SettingsDialog.vue` (the modal, mounted once in `MainLayout`),
  `ProjectSettings.vue` and `WorkspaceSettings.vue` (moved out of `SettingsPage.vue`),
  `SettingsFrame.vue` (rail, heading and save bar shared with the app screen), `settings-form.scss`
  (the shared form styles).
- `apps/ui/src/pages/SettingsPage.vue`: app sections only.
- `apps/ui/src/lib/settings.ts`: `settingsSection(scope, key)` resolves a key inside one scope.
- `apps/ui/src/lib/row-menu.ts`: items `settings` and `delete`; `KIcon` `sliders`.
- `apps/ui/src/components/kit/KModal.vue`: `noRouteDismiss`, so that this modal decides itself which
  route change closes it.
- `apps/ui/src/layouts/MainLayout.vue`: the gear, the footer's path and the row menu.
- `apps/ui/src/lib/cuk-places.ts`, `stores/cuk-chat.ts`, `SetupAdviceView.vue`,
  `stores/onboarding.ts`, `OnboardingChecklist.vue`, `AiAgentPage.vue`: open the modal where they
  used to navigate.
- i18n uk/en, and every text that spelled a path to a setting («Налаштування → Застосунок → …»),
  in `apps/ui`, `apps/api` and `apps/remote`.
- Two defects of the old screen, fixed on the way: saving a project with an empty name showed
  «Налаштування збережено» beside the error, and a refused save showed its reason at the end of the
  scrolled section, out of view; the reason now stands above the save bar.

## Verification

- `apps/ui`: `pnpm typecheck` clean; `vitest run` on `settings-dialog` (new), `settings`,
  `row-menu`, `cuk-places`, `cuk-navigate`, `i18n-completeness`, `i18n-compile`, `telemetry`,
  `advice-store`, `confirm`, `notification-center`: 104 pass. `apps/api`: `project-worktree-setup`
  and `voice.service` pass. `apps/remote`: `pnpm typecheck` clean.
- Live preview, a project:
  - «Налаштування» of a project that was not selected opened its modal over «Агенти»; the selection
    and the screen stayed. «Видалити проєкт…» opened it on «Небезпечна зона».
  - Every section but «Запуск задач» was opened. A `GIT_TOKEN` typed in «Git Налаштування» was
    written to the project's `.env`; a refused write showed the reason and kept the modal.
  - With unsaved edits Esc, ✕ and the link to «ШІ-команда → Навички» asked first; «Скасувати» kept
    the text. Going to another screen closed a clean modal.
  - With «Тестування» under it, selecting another project and opening its settings at once, as ЦУК
    does: the page replaced its query (`scenario=sa` → `scenario=sb`) and the modal stayed. The
    scenarios were put into the page's store by hand.
  - The «ШІ-команда → Навички» link of a project that was not selected, and with nothing selected,
    opened that project's skills, also when the page had been left at «Користувач».
  - The folder picker and the project wizard open over the modal, and Esc closes only them.
  - At 1024×620 only the columns scroll.
- Live preview, the ways in: the gear opened «Загальне» with a project selected; ⌘, and the footer's
  path (in focus mode too) opened the selected project's modal; with nothing selected ⌘, did nothing.
  The setup list's «Доступ до git», «Ревізор» in «ШІ-команда» and the «Запросити учасника» card opened
  their sections. An old `/settings/project-basics` address opened the app's «Загальне».
- Live preview, the app screen: a «Ресурси машини» draft was saved with ⌘S; ⌘S in a modal over that
  screen did not save the draft under it.
- The preview has no cloud, so workspaces, members and cloud projects were put into the page's store
  by hand, with the writes (`patch`, `patchWorkspace`, `remove`) stubbed. With them: the workspace
  modal, its rename, the member list, a project's rename and delete, and a workspace that disappears
  while its modal is open (the modal closes).
- Not verified: these writes against the real cloud (inviting and removing members, moving a project
  to another workspace, a refusal by the server), «Налаштувати» of the worktree setup (it starts an
  agent), ЦУК opening a section in a live conversation (its executor is unit-tested), and the
  desktop build.

## Documentation impact

- `kermanych/README.md`: new «Three kinds of settings», «The sidebar row menu», and every path to a
  setting.
- `docs/analytics/tracking-plan.md`: where the settings' `$pageview` comes from.
- `docs/specs/2026-12-12-sidebar-item-menu.md`: a note that its settings decisions are superseded.
