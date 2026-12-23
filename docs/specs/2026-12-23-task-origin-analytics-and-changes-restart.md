# `task_created.via` by origin, and no «Зміни» read before the snapshot

- **Date:** 2026-12-23
- **Scope:** `apps/ui` (`stores/board.ts`, `lib/task-editor.ts`, `components/tasks/TaskEditor.vue`,
  `pages/AgentsPage.vue`), `docs/analytics/tracking-plan.md`.

## Goal

Two findings of the scheduled project analysis of 2026-12-23:

1. `task_created.via` is always `form` for a card filed through the task form, so cards filed from
   findings and documents cannot be told from the ones a person wrote (finding 5a7d8e48).
2. After a restart with a retired session selected, «Агенти» sends `GET /sessions/:id/finish` before
   the first snapshot and gets a 400, which adds noise to `api_request_failed` (finding ea029017).

## Context

- `board.createTask(input, images, via = 'form')` sends `task_created`. The assistants passed their
  own `via`; `TaskEditor.vue` passed none, although the request it opened with names its `origin`.
- `selectedSessionId` is restored from `localStorage` before the socket's snapshot. The «Зміни»
  watcher was keyed on that id and ran immediately. `worktreeGone` reads the session row, which is
  not there yet, so it was `false` and the read went out.

## Decisions

1. **`via` carries the editor's origin.** `TaskVia` is `TaskEditorOrigin` plus `cuk`, `management`
   and `research`. Rejected: a separate `origin` property beside `via = form`, since every breakdown
   would then need two properties to answer one question.
2. **`via` and `images` are required arguments.** The default is what hid the missing value; a new
   caller now fails to compile without one. `form` is gone.
3. **`synergy` covers both ways out of «Синергія»**: «Задача →» (the form) and «Імплементувати»
   (no form).
4. **The first-run funnel leaves out `via in (finding, testRun)`**: those cards come from a problem an
   agent found, not from a task the person thought of.
5. **«Зміни» is keyed on the resolved session's id**, as the merged-PR check on the same page already
   is, so a restored selection loads when its row arrives. One computed, `changesSessionId` (the row
   is here and its worktree is not retired), guards all three reads: on selection, on opening the
   pane, and the delayed refresh, which did not check for a worktree retired while it waited.

## Changes

- `stores/board.ts`: `TaskVia`, the `createTask` signature.
- `components/tasks/TaskEditor.vue`: passes `req.origin`.
- `lib/task-editor.ts`: the comment on `TaskEditorOrigin` points at the tracking plan.
- `pages/AgentsPage.vue`: `changesSessionId` and the three reads.
- `test/telemetry.spec.ts`: the sample event no longer uses the removed `form`.

## Verification

- `vue-tsc --noEmit` in `apps/ui`: passes.
- `vitest run` of `telemetry`, `task-editor`, `board-task-images`, `management-tickets`, `images`:
  45 tests pass.
- Live preview, a seeded session with its `worktree_path` cleared, selected in `localStorage`, page
  reloaded. Old page code: `GET /sessions/:id/finish` → 400. New code: no `/finish` request, «Зміни»
  shows «Робоче дерево цієї сесії прибрано».
- Same preview, a session with a live worktree: one `/finish` → 200 after the reload and the listing
  shows. Switching to the retired session sends none; switching back reads again.
- Same preview, `board.createTask` replaced by a recorder, the form submitted with «Створити»:
  origins `finding`, `doc`, `selection`, `agents`, `board` arrive as the same `via`.

Not verified: the events in PostHog itself (a preview sends none, and the breakdown by `via` needs a
release with this change), and the packaged desktop app. The other origins (`slip`, `synergy`,
`testRun`, `portGuide`) take the same path and were not submitted one by one.

## Documentation impact

- `docs/analytics/tracking-plan.md`: the `task_created.via` table, the first-run funnel's filter.
