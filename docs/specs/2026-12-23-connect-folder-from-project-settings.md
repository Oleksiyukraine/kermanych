# «Підключити теку…» on every project settings section that needs the folder

## Goal

Operator's report: a workspace admin created the project «Knowledge base»; a teammate who already
had the repository cloned opened the project's settings and found no way to set the folder or clone
the repository.

## Context

- The action existed, in one place of the settings: «Локальна тека цієї машини» in «Основне», the
  last block of the form, below the «Документація» subsection and out of view. Its button said only
  «Обрати…», although for an unconnected project it opens the project wizard, which also clones
  (`2026-11-18-first-run-and-project-wizard.md`, decision 7).
- «Git Налаштування», «Файли сесії» and «Змінні середовища» say «Прив'яжіть локальну теку
  репозиторію» and offered no action and no pointer to «Основне».
- The path button in the footer opens the top of «Основне», where the block was not visible.

## Decisions

1. **One notice above the section, with the button**, in the three sections whose fields read the
   folder. The hints under the fields stay: each says what that field needs the folder for.
   Rejected: *a link in every hint* — «Git Налаштування» alone has three of them.
2. **The folder block is first in «Основне»**, for connected projects too: the footer's path button
   lands there to change the folder.
3. **The same wizard, no second flow.** An unconnected project's button reads «Підключити теку…», as
   in the sidebar menu and the task form. A connected one keeps «Обрати…» and the plain folder picker.
4. **The notice waits for the first snapshot** (`snapshotReceived`), so it never flashes on a
   connected project while the list loads. The folder block in «Основне» shows a skeleton until then.

## Changes

- `kermanych/apps/ui/src/pages/SettingsPage.vue` — the notice (`connectOffered`), the moved block,
  the button's label and variant by binding state.
- `kermanych/apps/ui/src/i18n/{uk,en}/index.ts` — `settings.project.connect`, `connectTitle`,
  `connectHint`.

## Verification

- Live preview with an unconnected project «Knowledge base» and an existing clone: the notice shows
  in «Git Налаштування» and «Змінні середовища»; its button → «Пропустити» → «Вже є на цій машині» →
  the folder → «Підключити» connected the project. After that the notice is gone and «Основне»
  shows the path with «Обрати…».
- `pnpm typecheck` in `apps/ui`; `vitest` on `i18n-compile`, `i18n-completeness` and `settings`.
- Not verified: the clone path from this entry, a project synced from the real cloud (the preview
  has no sign-in), and the notice in «Файли сесії» (same condition as the other two).

## Documentation impact

`kermanych/README.md` → «The project wizard», connect mode: where the settings offer it.
