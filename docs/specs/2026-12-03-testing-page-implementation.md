# «Тестування»: the real page instead of the prototype

- **Branch:** `feature/fix-testing-feature-interactions`
- **Builds on:** `docs/specs/2026-12-02-testing-scenarios.md` (plan step 5,
  `docs/plans/2026-12-02-testing-scenarios.md`), design `docs/design/2026-12-02-testing/`.

## Goal

The operator tried «Тестування» and reported:

1. A new test with a title and a description can be neither saved nor split into steps.
2. The scenarios in the left rail cannot be clicked or deleted.
3. The rail does not change with the selected project, though scenarios are not shared between
   projects.

## Context

The route `testing` (`apps/ui/src/router/routes.ts`) still pointed at the design prototype
`pages/design/testing/TestingDesignPage.vue`: fixtures, a `?state=` strip, buttons with no handlers.
Plan step 5 (the real page) was never built. The store (`stores/testing.ts`), the api routes, the
cloud tables and the filing dialog (`TaskFilingDialog.vue`) were already in place and unused by any
screen. All three reports are this one cause.

## Decisions

- Build plan step 5 now rather than patch the prototype: the prototype has no data path at all.
- **Rail and «Видалити»:** the design's «⋯» menu is a plain «Видалити» button — the kit has no menu
  component, and one action does not need one.
- **Reordering** is ↑ / ↓ buttons instead of drag handles: the same outcome, keyboard-reachable, no
  drag-and-drop dependency.
- **A reference row in the editor** has move and remove but no «open»: opening another scenario
  from the editor would drop the unsaved edits. Read view groups open their scenario.
- **«Очистити» a testing copy** (spec decision 7) lives in the start dialog, next to the branch it
  belongs to.
- **A Mobile project's branch run** shows its step verdicts and log, but not the device: the
  device belongs to the testing copy, which is not a session the device pane can show. A session
  run shows that session's device.
- **Step numbers** follow the list («1.2», «3»), also in issue titles and in the filing dialog; the
  plan's action ids run through the groups and are not shown.
- The live run's progress reads «виконано N з M кроків» rather than «крок N з M»: the action count
  and the list position differ once a group is expanded.

## Changes

- `apps/ui/src/pages/TestingPage.vue` — the page: the rail (search, «Зараз», scenarios with the
  last run), the scenario view (steps with expanded references, «Після запуску», where it is used,
  «Запуски» table), the editor, the run view. The open item lives in the URL (`?scenario=`,
  `?run=`, `?edit=1`, `?new=1`) and the last scenario per project in `localStorage`
  (`kermanych.testing.selected`). Switching the project drops what was open and shows that
  project's scenarios; a `?run=` link into another project switches to it once.
- `apps/ui/src/components/testing/` — `TestPlanList` (step tree with verdicts), `TestScenarioEditor`
  and `TestStepEditor` (title, description, «✦ Розбити на кроки», steps, references, cleanup;
  validation through core `testScenarioError`), `TestRunStartDialog` (branch or session, testing
  copy «Очистити», refusals), `TestRunView` (bar with stop / rerun / delete / «Створити задачу»,
  live browser or device, result with screenshots, steps and log with the composer, filing dialog
  with issue picks and screenshots for a board card).
- `apps/ui/src/lib/testing-view.ts` — pure rules of the page; `apps/ui/test/testing-view.spec.ts`.
- `apps/ui/src/router/routes.ts` — the route renders `TestingPage.vue`; the prototype
  `pages/design/testing/` is deleted.
- i18n `uk` / `en`: `testing.*`.
- `docs/design/2026-12-02-testing/README.md` — points at the built page.

## Verification

- `pnpm exec vue-tsc --noEmit` in `apps/ui` — clean.
- `vitest run test/testing-view.spec.ts test/testing-store.spec.ts test/i18n-completeness.spec.ts
  test/i18n-plural.spec.ts test/tester-view.spec.ts` — 59 tests pass.
- Live preview (`.kermanych/preview.json`, 1280 and 1024 wide):
  - no project → «Обери проєкт…»; a project with no scenarios → the empty rail;
  - «+ Нове тестування» → the editor; «Зберегти» refuses a scenario without steps and outlines an
    empty step; «+ Крок», ↑ / ↓, ✕, a reference picked into «Після запуску»; «Скасувати» with edits
    asks first;
  - «✦ Розбити на кроки» and «Зберегти» reach the store and show its answer (in the preview: «no
    team cloud»);
  - with scenarios and runs put into the store from the console: the rail selects the remembered
    scenario, a card opens its scenario, «Запуски» lists runs, a row opens the run, a finished run
    shows the summary and issues, «Створити задачу» opens the filing dialog and unticking an issue
    rewrites the title and description, the live run shows the spinner on its current step;
    switching the project in the sidebar swaps the rail and switching back restores it; at 1024 the
    run view hides the rail.
- Not verified here: a real cloud save, the model draft, a real run with its browser, device and
  log, filing to the board / Jira / Plane — the preview has no cloud and no session browser. These
  need the desktop app signed in to the team cloud.

## Documentation impact

None in `kermanych/README.md`: its «Тестування» section already describes this page's behaviour. The
design README now points at the built page instead of the prototype.
