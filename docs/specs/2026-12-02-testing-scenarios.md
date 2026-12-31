# «Тестування»: saved scenarios an agent runs in the live app

- **Branch:** `feature/add-testing-workflow-feature`
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-02) and
  approved the same day; implementation on this branch (plan: `docs/plans/2026-12-02-testing-scenarios.md`).
- **Scope:** `supabase/migrations` (scenarios, runs, screenshot bucket), `packages/cloud`,
  `packages/core` (scenario and run shapes, step expansion, the agent and its contract),
  `apps/api` (testing worktrees, run launch and queue, MCP tools, step drafting, cleanup),
  `apps/ui` (the «Тестування» page, the shared «Створити задачу» dialog), i18n `uk` / `en`,
  `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-11-04-qa-tester-agent.md`, `docs/specs/2026-11-04-tester-mobile-device.md`,
  `docs/specs/2026-11-18-faster-tester-runs.md`, `docs/specs/2026-11-06-synergy.md`,
  `docs/specs/2026-10-13-agent-findings.md`.

## Goal

The operator (2026-12-02): a new main-menu tab «Тестування», right after «Синергія». It is a more
advanced tester that runs tests in a session. The user opens «Тестування», then «Створити нове
тестування» or runs an existing one. A new one is described as a workflow, e.g. «залогінитись →
створити товар → активувати/деактивувати». The agent performs every action itself, notes every
problem, and at the end of the run a task can be created.

## Context (before this change)

- **«Тестувальник»** (`packages/core/src/tester.ts`, `SupervisorService.runTester`,
  `apps/api/src/tester/tester-tools.ts`) walks a card's QA checklist. It is a `kind: "review"`
  child of a doer session, stamped `tester: true`, with `read/grep/glob`, the browser or device
  tools, `preview_*` acting on the parent, `browser_type_credential` / `device_type_credential`
  (the model never sees a password) and `report_qa_result`. It runs in a temporary in-memory
  browser partition `kermanych-tester-<id>`. Accounts, sign-in path, notes, model and effort are
  machine-local per project (SQLite `tester_accounts`, `tester_settings`), default model
  `claude-sonnet-5-5` at `low`. It needs a session with a card; it cannot test a branch on its own.
- **«Синергія»** (`SynergyPage.vue`) is a tab of its own with three columns: a rail of sessions, a
  centre with the toolbar, a step strip and `KBrowserPane`, and a right column with «Лог» and the
  composer. It does not take an agent slot.
- **Findings** (`SessionFindings.vue`) carry the «Створити задачу →» dialog for the board, Jira and
  Plane; the dialog lives inside that component (and `ScheduleSlipView.vue` reuses the component).
- **Cloud roles** per project: owner (`projects.owner_id`) and members (`project_members`); RLS on
  `tasks` lets any member read, insert (as themselves), update and delete
  (`20260821090200_team_cloud_rls.sql`). Images of cards live in the `task_images` bucket.
- **One-shot model calls** go through the assistant pool (`ScheduleService.oneShot`: a child with
  a restricted toolset, driven for one turn, then reset).
- There is no earlier attempt at this feature in the history.

## Decisions

### 1. What a run tests: a branch or an existing session

The run form offers two targets:

- **Гілка** (default: the project's base branch, any branch selectable). The run works in a
  testing copy of `origin/<branch>` (decision 7) with its own live preview from
  `.kermanych/preview.json`. Data comes from whatever back end the copy's `.env` names.
- **Сесія** — an open agent session of the project. The run drives that session's worktree and
  preview, exactly as «Тестувальник» drives its doer's today; no copy is made.

Rejected for now: an external address of a deployed environment (the agent would create data on a
shared environment; a new project setting; no Mobile).

### 2. Scenarios live in the cloud, per project

A new table `test_scenarios`; every member of the project sees and runs them. Credentials stay
machine-local: a step names an account by its name («адмін»), and each machine types its own
password.

Rejected: local SQLite (colleagues and other machines do not see them); files in the repository
(saving from the UI dirties the checkout and needs a commit; a scenario made on one branch is
missing on others).

### 3. A scenario is a list of steps with expected results

The operator writes free text. On «Розбити на кроки» Kermanych makes one short model call (the
tester's model and effort, `claude-sonnet-5-5` / `low` by default, through the assistant pool, no
separate paid service) that turns it into numbered steps, each with an action and an expected
result. The operator edits the list (add, remove, reorder, rewrite) and saves. Steps can also be
written by hand without the model. Every run gives each step ✓ passed, ✗ failed or ⏸ blocked with a
note, and a screenshot for a failure, so runs can be compared step by step.

Rejected: text only (the agent splits it differently every time; runs are not comparable); steps
drafted by the agent at every run and not saved.

### 4. A step can be another scenario, by live reference

A step is either an action or a reference to another scenario of the same project («Залогінитись»
→ anything else). At run start the references are expanded into the current steps of the
referenced scenario, any depth. Results show a referenced scenario as a group with a verdict per
inner step; the group fails when any inner step fails. When a group fails or is blocked, every
following step is ⏸ «заблоковано: не пройдено "<назва>"» and the agent does not try to go on.

The database refuses a cycle (A → B → A) and refuses to delete a scenario another one references;
the UI shows where it is used.

Rejected: copying the steps in (a login fix would have to be repeated everywhere); one level only.

### 5. Run history lives in the cloud, with screenshots

A new table `test_runs`: who ran it, the target (branch and commit, or session name and branch),
status, start and end, the expanded steps as they were at run start with their verdicts, the side
problems (decision 6) and the agent's summary. Failure screenshots go to a new storage bucket
`test_run_images` (the `task_images` pattern). The agent session itself (log, transcript) stays
local like any session.

Rejected: results in the cloud with local screenshots; everything local.

### 6. Problems and tasks: one task per run and one per problem

A run's problems are its ✗ / ⏸ steps and the side problems the agent records with a tool while
going (a console error, a broken layout, a slow page) — stored in the run, in the cloud.

At the end of a run:

- **«Створити задачу»** opens the dialog prefilled for the whole run: title «Тестування
  "<сценарій>": N проблем», a description with every selected problem (step, expected, actual,
  note), the target branch, a link to the run and the screenshots; problems are ticked in or out.
- **«Створити задачу →»** next to each problem opens the same dialog for that one problem.

The dialog is the findings one (board, Jira, Plane), extracted from `SessionFindings.vue` into a
shared component. A problem that became a task carries its card number or issue key, so it is not
filed twice.

### 7. A persistent testing copy per project and branch, cleaned after 7 idle days

In the «Гілка» mode the run uses one testing worktree per project and branch, on detached HEAD.
Before each run Kermanych runs `git fetch` and resets it to `origin/<branch>` (the agent never
edits code there), then restarts the preview, so `setup` reuses the installed dependencies. A copy
not used for 7 days, or whose remote branch is gone, is removed by Kermanych's housekeeping; the
page also has «Очистити» for a copy. The gain of a repeated `setup` over the first one is measured
on this repository during implementation and recorded under «Verification».

Rejected: a fresh copy per run (full `setup` every time); a copy kept forever.

### 8. Test data: a cleanup block and a mark

- A scenario has an optional block **«Після запуску»**: steps (actions or scenario references) that
  run always, also after a failure, and are shown as their own group in the results.
- The contract tells the agent to put the mark `[kermanych-test]` with the date and time into the
  name of everything it creates (`[kermanych-test] Товар 2026-12-02 14:03`), so leftovers can be
  found and removed by hand or by a scenario.

Rejected: no handling at all; «the agent always cleans up after itself» as an unwritten rule.

### 9. A run does not take an agent slot

Like «Синергія», a run starts at once and is not counted against the machine's agent limit.
Its agent has 60 minutes since `2026-12-31-post-verdict-time-caps.md`.

### 10. The operator may write; the agent never asks

The run has a composer (with dictation): the operator can help («я сам увійшов через Google,
продовжуй») and act in the run's browser. The ask tool is off for the agent: on an obstacle it marks
the step ⏸ with the reason and goes on, so a run always reaches its end unattended. «Зупинити» ends
the run at once.

### 11. The page follows the «Синергія» layout

- **Left rail:** the project's scenarios with the last run's result (✓ / ✗ / ⏸, when, which
  branch), «+ Нове тестування», a search.
- **Centre, a scenario:** title, «Запустити» (target: branch or session), «Редагувати», and the
  tabs «Кроки» (the step editor with scenario references and the «Після запуску» block) and
  «Запуски» (history).
- **A run** (live or past): the centre shows its toolbar («Зупинити», «Створити задачу») and the
  browser; the right column has the tabs «Кроки» (verdicts live, problems, «Створити задачу →») and
  «Лог» with the composer.

A design folder `docs/design/2026-12-02-testing/` with screenshots is made and shown to the
operator before the page is built.

### 12. Platforms and builds: as «Тестувальник»

A project with a browser runs in the desktop app; a Mobile project runs on the device in either
build; a back-end project cannot be run. Where a run is impossible (web build for a browser
project, a back-end project) scenarios and history can still be viewed and edited and tasks can be
filed; «Запустити» is disabled with the reason.

Rejected for now: back-end scenarios through `curl` (a shell for the test agent, a separate
feature).

### 13. A new agent «Тестування за сценарієм» that shares the tester's settings

A new `AGENTS` entry `scenario-tester` with its own editable instruction in «ШІ-команда → Агенти»
and its own appended contract (steps, references, «Після запуску», the mark, side problems, no
questions, no code edits). Accounts, sign-in path, notes, model and effort come from the project's
«Тестувальник» settings page. The QA-checklist tester is unchanged.

Rejected: the same `tester` agent with a mode switch (one instruction for two jobs); separate
settings (accounts entered twice); merging the QA checklist into scenarios (a migration and a change
to «Завершити» nobody asked for).

### 14. Manual runs only

Runs start from «Запустити». Scheduled runs («Розклад») and runs after «Створити ПР» are left for
later; the data model does not block them.

### 15. Access: the board's rules

- Scenarios: any project member reads, creates, edits and deletes (as `tasks`).
- Runs: any member reads; a member creates a run as themselves; only the member who started a run
  writes its verdicts and problems; the run's author or the project owner deletes it.
- No new role.

### 16. One run at a time per testing copy and per session

A second run on the same branch waits with «Чекає: на гілці <branch> іде "<сценарій>"» and starts
when the first ends; runs on different branches go in parallel. In the «Сесія» mode one run per
session at a time, together with that session's QA-checklist tester runs (the same lock).

Rejected: parallel runs on one preview (they disturb each other's data); a batch «Запустити кілька»
(later, on top of this queue).

### Settled without a separate question (open to correction)

- **A run snapshots its steps.** The expanded steps are copied into the run at its start, so the
  history keeps its meaning after a scenario is edited.
- **«Зупинити»** stops the agent at once; the «Після запуску» block is not run, unreached steps are
  «не виконано», the run's status is `stopped`.
- **Statuses.** Run: `queued` (waiting for its copy or session), `preparing` (fetch, reset, preview),
  `running`, `passed`, `failed`, `stopped`, `error`. Step: `passed`, `failed`, `blocked`,
  `skipped` (not reached).
- **Retention.** Runs are kept until deleted; no automatic pruning.
- **Run sessions** appear only on «Тестування», not on «Агенти»; the agent works with
  `read/grep/glob`, the browser or device tools, `preview_*`, the credential tools and the run's
  tools, in a temporary browser partition as the tester does. Notes are written in the agent
  communication language.

## Implementation notes

Details settled while building, within the decisions above:

- **The run's agent** is a `review` child session stamped `tester: true` and `testRun: <cloud run
  id>`. The `tester` stamp gives it the QA tester's temporary browser partition, credential tools,
  preview of the parent and Mobile clean start unchanged; `testRun` swaps the QA tools for
  `report_step_result` / `report_test_problem`, drops the findings tools and keeps it off the agent
  slots. A review child has no ask tool, which is decision 10's «never asks».
- **A testing copy is a machine-local row**, not a session: SQLite `testing_copies` (project,
  branch, worktree path, last use), a detached worktree of `origin/<branch>`. The preview and device
  services resolve a copy id like a session id, and a branch run's agent is the copy's child.
- **A run session's end.** A run's agent session stays `merged` after the run for its «Лог». It is
  deleted (row, omp conversation file, screenshots) when its run is deleted on the machine that ran
  it (`DELETE /testing/runs/:id/session`, called by the UI after the cloud row goes), when its
  testing copy is removed (by hand or by housekeeping), or with its tested session. Housekeeping
  also deletes a run session whose parent is neither a session nor a copy (a copy removed by an
  older build), and the session of a finished run whose cloud row is gone: deleted from another
  machine, or with its scenario. It asks the cloud at start (again when a token arrives, until one
  read succeeds) and every 6 h, for all finished runs at once. A failed read deletes nothing, nor
  does a missing run whose project the user cannot read.
- **Screenshots** are taken by Kermanych, not saved as files: the agent passes `screenshot: true`
  and the api captures the run's page (or the device screen) and uploads it to `test-run-images`.
- **The reference FK** is `deferrable initially deferred` rather than `restrict`: with `restrict`
  deleting a whole project whose scenarios reference each other failed before the cascade reached
  the referencing rows. Deleting one referenced scenario is still refused.
- **«The project owner»** of decision 15 is the workspace owner (`is_workspace_owner`): projects no
  longer carry an owner of their own.
- **The page** (design: `docs/design/2026-12-02-testing/`): a finished run shows its summary and
  issues with screenshots in the centre instead of the browser, which is gone with the run; on a
  window narrower than 1200 px a run's view hides the scenario rail.

## Changes

### Cloud (`supabase/migrations`, `packages/cloud`)

- `test_scenarios(id, project_id, title, description, steps jsonb, cleanup jsonb, created_by,
  updated_by, created_at, updated_at)`. A step: `{ id, kind: "action", text, expected }` or
  `{ id, kind: "scenario", scenarioId }`.
- `test_scenario_refs(scenario_id, ref_id)` kept by a trigger from `steps` and `cleanup`; the
  reference FK on `ref_id` refuses deleting a referenced scenario, and the same trigger refuses a
  cycle, a missing scenario and one of another project.
- `test_runs(id, scenario_id, project_id, started_by, target jsonb, status, steps jsonb,
  problems jsonb, summary, started_at, finished_at)`.
- Bucket `test_run_images` with member policies like `task_images`.
- RLS per decision 15; `packages/cloud` wrappers and row mapping.

### Core (`packages/core`)

- New `testing.ts`: scenario, step, run, verdict and problem types; step expansion with groups and
  cycle guard; the blocked-after-failed-group rule; the run's task description text.
- `agents.ts`: the `scenario-tester` entry and instruction; its contract.

### API (`apps/api`)

- Testing worktrees: create, fetch and reset to `origin/<branch>`, last-used stamp in SQLite,
  removal after 7 idle days or a gone branch (housekeeping), «Очистити».
- Run launch for both targets, the per-copy and per-session queue (decision 16), no agent slot,
  the run session marker, the tester's settings for model, effort and accounts, ask tool off.
- MCP tools for a run session: `report_step_result(stepId, status, note, screenshot?)`,
  `report_test_problem(title, details, screenshot?)`; screenshots uploaded to `test_run_images`.
- Step drafting: `POST` route doing the one-shot model call (decision 3).
- Routes for runs (start, stop, clean a copy) and a socket event for run updates.

### UI (`apps/ui`)

- Route `testing`, a `VIEWS` row right after «Синергія» (`MainLayout.vue`), icon.
- New `TestingPage.vue` (decision 11) with `useAsyncAction`, `usePending`, `useLoadPhase` +
  `KSkeleton` for every load and action (AGENTS.md, README → Async states).
- The «Створити задачу» dialog extracted from `SessionFindings.vue` into a shared component used by
  findings and runs.
- «ШІ-команда»: the new agent in the catalogue; i18n `uk` / `en`.

### Docs

- `kermanych/README.md`: a «Тестування» section next to «Тестувальник» (QA runs).

## Verification

- Core unit tests: step expansion (depth, groups), cycle refusal, blocked-after-failed-group,
  task description text.
- Migration applied locally: RLS as a member, a non-member and the owner; delete of a referenced
  scenario refused; cycle refused; verdict write by a member who did not start the run refused.
- Api tests: run launch for both targets, the queue on one branch, no slot taken, ask tool off,
  `report_step_result` / `report_test_problem`, testing-copy reset and cleanup.
- Measured: first and repeated `setup` time of a testing copy of this repository.
- Live preview (web build, seeded data): the tab after «Синергія», the rail, the step editor, the
  history and the task dialog; «Запустити» disabled with the reason in the web build.
- Not reachable from the web preview: a real run in the desktop app (session browser); asked of the
  operator at the end.

## Documentation impact

- `kermanych/README.md`: the «Тестування» section (scenarios, references, runs, targets, testing
  copies, cleanup block and mark, tasks, access, platforms, routes).
- This spec.
