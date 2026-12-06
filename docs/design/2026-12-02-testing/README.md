# «Тестування»

## Purpose — who uses the screen and for what

A developer or tester of the project's team keeps the app's key user flows as saved scenarios
(«залогінитись → створити товар → активувати/деактивувати») and has an agent walk one in the live
app — on a fresh copy of a branch or on an open agent session — then files tasks from what failed.
Spec: `docs/specs/2026-12-02-testing-scenarios.md`.

## References

- The operator's request (2026-12-02): a main-menu tab right after «Синергія»; «створити нове
  тестування» or run an existing one; the workflow described in words; the agent performs it,
  notes the problems, a task can be filed at the end.
- «Синергія» (`apps/ui/src/pages/SynergyPage.vue`) — taken: the three-column frame (rail, stage
  with the session browser, a right column with tabs), the bar with the title and actions, the
  resizable seams.
- «Тестувальник» QA verdicts (`QaVerdict.vue`) — taken: ✓ / ✗ / ⏸ marks and colours.
- «Знахідки» «Створити задачу →» (`SessionFindings.vue`) — taken: one filing dialog for the board,
  Jira and Plane.

## Screens

One page, route `/#/testing`, implemented in `kermanych/apps/ui/src/pages/TestingPage.vue` with
`components/testing/` (`TestPlanList`, `TestScenarioEditor`, `TestStepEditor`, `TestRunView`,
`TestRunStartDialog`). The prototype these screenshots were taken from (`?state=` and its strip of
dashed buttons) is deleted; the differences of the built page are listed in
`docs/specs/2026-12-03-testing-page-implementation.md`.

- **Rail** — «+ Нове тестування», «✦ Дослідити застосунок», search, «Зараз» (running and queued
  runs of this machine), then the project's scenarios with the last run's mark, when and on what,
  the step count and how many scenarios it references (↳), then «Дослідження» (the team's finished
  exploratory runs, newest first, the first six and «Усі (N)»; a flow saved as a scenario names it);
  «⚙ Налаштування тестування» pinned at the bottom.
- **Налаштування тестування** (`?settings=<projectId>`) — the project's test accounts, sign-in page,
  notes, model and effort on this machine, in the centre; moved here from «ШІ-команда →
  Тестувальник» by `docs/specs/2026-12-03-testing-settings-on-testing-page.md` (screens of that
  change: `docs/design/2026-12-03-testing-settings/screens/`).
- **Scenario** — the bar (title, who changed it, «▶ Запустити», «Редагувати», ⋯ with «Видалити»),
  tabs «Кроки» (the description, the steps with referenced scenarios expanded as a group, «Після
  запуску», where it is used) and «Запуски» (every run of the team, newest first).
- **Editor** (edit and new) — title, «Опис воркфлоу», «✦ Розбити на кроки», the step list (action +
  expected result, a reference row «↳ <сценарій>» with open / move / remove), «+ Крок», «↳
  Сценарій…», the «Після запуску» block with the same controls.
- **Start** — a modal: «Гілка» (branch picker) or «Сесія» (open agent sessions of the project).
  Opened by «✦ Дослідити застосунок» it has no scenario: a lead on what the agent will do and the
  optional «На що звернути увагу» (`docs/specs/2026-12-06-exploratory-testing.md`).
- **Run** — the bar (← back to the scenario, when, target and commit, live status, «■ Зупинити» or
  «Створити задачу» / «↻ Запустити знову»). Live: the session browser in the centre. Finished: the
  agent's summary and every issue (failed / blocked steps and problems noticed on the way) with its
  screenshot and «Створити задачу →». Right column: «Кроки» (verdicts live, groups nested) and «Лог»
  with the composer (the agent never waits for an answer).
- **Exploratory run** — the same run screen, «← Тестування» in place of the scenario. Live: the
  steps appear on the right as the agent records them («іде · записано N кроків»). Finished: the
  summary, «Збудований сценарій» (the flow's title, description, step count, the operator's hint)
  and the issues; the bar has «Зберегти як сценарій» (or «Відкрити сценарій» once saved) and
  «↻ Дослідити ще раз». «Зберегти як сценарій» opens the editor of a new scenario filled with the
  flow (`?new=1&from=<runId>`); a scenario saved this way shows «✦ Збудовано агентом під час
  дослідження <дата>» under its description.
- **Створити задачу** — the findings dialog with the run's issues ticked in or out; an issue already
  filed is shown with its key and cannot be ticked.

## States

| State | Screenshot |
|---|---|
| scenario, data | `screens/scenario-data@1280.png` |
| scenario, «Запуски» | `screens/scenario-history@1280.png` |
| edit | `screens/scenario-edit@1280.png` |
| new, empty | `screens/new-empty@1280.png` |
| start modal | `screens/start-branch@1280.png` |
| a run queued behind another on the same branch (rail «Зараз») | `screens/rail-queued@1280.png` |
| run, live | `screens/run-running@1280.png`, `screens/run-running@1024.png` |
| run, finished with failures | `screens/run-done-failed@1280.png` |
| filing dialog | `screens/run-task-dialog@1280.png` |
| web build: «Запустити» disabled with the reason | `screens/scenario-web-build@1280.png` |
| no scenarios | `screens/empty@1280.png` |
| loading | `screens/loading@1280.png` |
| exploration, start modal | `screens/explore-start@1280.png` |
| exploration, live (web build: no browser in the centre) | `screens/exploration-running@1280.png` |
| exploration, finished with a failed step; rail «Дослідження» | `screens/exploration-done@1280.png` |
| new scenario filled from an exploration | `screens/exploration-save@1280.png` |

Narrow width: the app shell (MainLayout with the project sidebar) has no layout for 390, like
«Синергія»; the smallest checked window is 1024, where a run's view hides the scenario rail and
keeps the browser and the steps.

## Decisions

- The «Синергія» frame, not three separate screens (spec, decision 11).
- A finished run shows its result in the centre, not the browser: the run's temporary browser is
  gone with it.
- References render as a nested group with ↳; in the editor a reference is one row (its steps are
  edited in its own scenario).
- The run's right column is «Кроки» first: verdicts are what the operator watches; «Лог» second.

## Open questions

None.

## Acceptance criteria

- «Тестування» is the tab right after «Синергія».
- Every list, the scenario and the run show a skeleton while loading, never an empty state.
- A web-build or back-end project shows «Запустити» disabled with the reason; scenarios and history
  stay viewable and editable.
- A live run's steps update as the agent reports them; a group shows its own mark.
- From a finished run, a task can be filed for all chosen issues or for one; a filed issue shows its
  key.
- An exploratory run's steps appear as the agent records them; a finished one with at least one
  step offers «Зберегти як сценарій», and once saved leads to that scenario instead.

## Kit gaps

None: `KTabs`, `KBtn`, `KModal`, `KField`, `KSelect`, `KToggle`, `KCheckbox`, `KSkeleton`,
`KBrowserPane`, `KPanel`, `KRequestBlock` cover it.
