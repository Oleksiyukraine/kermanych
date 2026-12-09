# «Куди: Дошка / Jira / Plane» in every new task

- **Date:** 2026-12-09
- **Scope:** `apps/ui` (`components/tasks/TaskEditor.vue`, `composables/useTrackerTargets.ts`,
  `lib/findings.ts`, `lib/task-editor.ts`, i18n), `kermanych/README.md`.
- **Supersedes:** decision 8 of `2026-12-08-unified-task-form.md`.

## Goal

The operator: «В новому уніфікованому вікні створення задачі в деяких сценаріях є секція з jira,
plane а в деяких немає. Я думаю варто зробити так, щоб ця секція показувалась завжди».

## Context

The task editor showed «Куди» only when its request carried `tracker` — a session's «Знахідки»,
«Знахідки» on «Дошка», a test run's problems (`useFindingDecisions.ts`, `TestRunView.vue`).
«Нова задача» on «Агенти» and «Дошка», a selection, ⊕, a document, Синергія «Задача →» and a slip
had no «Куди», so the same form looked different depending on where it opened.

## Decisions

1. **«Куди» is in every new task.** Shown while the editor has no card (`v-if="!card"`); the
   trackers are probed on every new-task open, as they were for findings.
2. **An existing card has no «Куди».** The card already exists on the board; filing it to a tracker
   would create a second item, not move it.
3. **A plain task is filed as `Task`, with no labels, Plane priority `none`.** `tracker` stays
   optional on the request and now only carries a finding's or a test run's kind and labels;
   without it `pickFindingIssueType` / `pickPlaneFindingIssueType` look for `Task` and
   `planeFindingPriority` answers `none`.
4. **Board-only when the request's hooks need the card.** A request with `before`, `after` or
   `onCreated` (Синергія «Задача →»: pushes the branch the card carries and closes the session; a
   slip: takes the run and files its findings onto the card) shows «Куди» with Jira and Plane
   disabled and the ⓘ saying why; its trackers are not probed. Rejected: running those hooks for a
   Jira or Plane issue — they take a `Task` and act on it.

## Changes

- `TaskEditor.vue`: «Куди» shown for every new card; `boardOnly` disables Jira and Plane and sets
  the ⓘ text; probes run for every new card that is not board-only; `fileIssue` no longer needs
  `request.tracker` (labels default to none).
- `useTrackerTargets.ts`: `kind` may be `undefined` (a plain task).
- `lib/findings.ts`: the issue-type and priority pickers take `FindingKind | undefined`.
- i18n uk/en: `taskEditor.tracker.boardOnly`.
- `kermanych/README.md`: «Куди» paragraph of «One task form».

## Verification

- `vitest run --maxWorkers=4 test/findings.spec.ts test/task-editor.spec.ts`: 34 passed, including
  two new cases (a plain task picks `Task` in Jira and Plane).
- `vue-tsc --noEmit` in `apps/ui`: clean.
- Preview (seeded, no cloud): «Агенти» → «Нова задача» shows «Куди» above «Репозиторії й
  виконавець»; Jira and Plane are disabled, the ⓘ says «Jira тут недоступна: немає звʼязку з
  хмарою» / «Plane тут недоступний…».
- Not verified (the preview has no cloud and no cards): editing an existing card (no «Куди»), a
  real Jira or Plane filing of a plain task, Синергія «Задача →» and a slip's board-only state.

## Documentation impact

`kermanych/README.md` — the «Куди» item of «One task form»; `2026-12-08-unified-task-form.md`
decision 8 marked superseded.
