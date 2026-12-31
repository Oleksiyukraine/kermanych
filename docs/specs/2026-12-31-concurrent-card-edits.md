# Two people editing one card keep both edits

- **Date:** 2026-12-31
- **Branch:** `feature/save-changed-task-fields-detect`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

A save of the task form must not silently undo what somebody else changed on the card while the form
was open. Whoever changed only the estimate used to write back the old name and text as well.

## Context (before the change)

- `taskPatchFromFields` (`apps/ui/src/lib/task-editor.ts`) sent every field of the form except
  `autoRun` and `projectId`; `patchTask` (`packages/cloud/src/tasks.ts`) updated the row by id alone.
- `updated_at` is server-owned: `tasks_guard()` sets `now()` on every update.
- The assignee, the status and the QA ticks are written on their own, outside this save.
- `addTaskImages` appended to the image list this client held, so it could drop an image added
  meanwhile.
- **Found on the way:** Realtime leaves a large value out of an UPDATE that did not touch it (Postgres
  does not log an unchanged TOASTed value). Checked against a local stack: after `hidden` changed on a
  card with a 25 kB description, the event came without `description`. The board took that as «no
  description», the form opened blank, and a save cleared the text in the database.

## Decisions

1. **The save is conditional on the row's version**, in the UPDATE's own `WHERE`:
   `id = … and updated_at = <the value read>` (`patchTaskAt`). Zero rows means the version moved; the
   answer then carries the row as it is now, or nothing when the card is gone. The timestamp goes back
   as the string it came as: it has microseconds that a `Date` would drop. No version column and no
   migration (decided in the task).
2. **A three-way comparison in one pure function**, `mergeTaskEdit(now, base, current)`: the form as it
   is, the card and the form as they were at opening, the card on the server. It answers the patch, or
   the fields to ask about. The patch holds only columns whose value changes.
3. **On a moved version the save starts over** on the row the server answered with (`board.saveTask`),
   at most five times, then says so. It is not optimistic: until the answer nobody knows which edit the
   card holds.
4. **One answer for all the fields that diverged** (decided in the task). It moves the form's base to
   the row that was shown, so a third change of the same field after the question is asked about again.
5. **«Тип задачі» is one field.** The modes are several columns but exclude each other: merged column by
   column, «Глибокий аналіз» and «Маркетолог» from two people would both end up on.
6. **Changes that cannot both hold are asked about**, though the fields differ: type, repositories, base
   branch and worktree decide one another (an investigation has one repository, several repositories
   force the worktree and drop the base).
7. **Turning auto-run on asks when the card's content changed meanwhile.** `tasks_guard()` clears
   auto-run when a colleague edits the content, because the switch is the author's approval of that
   content. A silent merge would approve a text the author never saw.
8. **The base branch the form fills in by itself is not a change.** The picker shows the project's
   default for a card that names none; it was saved as the operator's pick before.
9. **A launch does not ask more than a save does.** «Запустити» runs the merged card, colleagues' changes
   of other fields included. *Superseded by `2026-12-31-confirm-launch-on-concurrent-edits.md`: a launch
   asks about any content somebody else changed.*
10. **A Realtime event that came without some columns makes the board read the card by id.** Keeping the
    held value under the event's version was rejected: when the event that changed the text was missed,
    a stale text would carry a current `updated_at`, and neither the reconcile nor the conditional save
    would notice. Until the read lands the card keeps its old version, so a save still finds the change.
11. **The question shows only fields whose stored values differ.** A base branch that several
    repositories or an investigation drop is the same on both sides.
12. **«Режим» goes back to «Керманич»** when the card a save brought in cannot run in a native harness
    (a colleague made it an investigation or added a repository).

Out of scope, as the task says: live co-editing, a history of changes, locking a card. Also left alone:

- **Issues of Jira, Linear and Plane.** This form does not edit them: they have `JiraIssueEditor`,
  `LinearIssueEditor` and `PlaneIssueEditor`, which write to the tracker's API, and the board leaves out
  the shadow cards their launches create. Reported as a finding.
- **«Синергія» → «Імплементувати»** retried after a failure writes the name and the text of the card it
  created itself a moment ago (`updateTaskFields`), unconditionally.

## Changes

- `packages/cloud/src/tasks.ts`: `patchTaskAt`, `TaskSave`; `TaskChange.partial` marks a
  Realtime event that left columns out.
- `apps/ui/src/lib/task-editor.ts`: `mergeTaskEdit`, `settleConflict`, `visibleConflicts`, `shapedFields`,
  `fieldsCardType` in place of `taskPatchFromFields`.
- `apps/ui/src/stores/board.ts`: `saveTask`; `addTaskImages` appends through it; `reread`.
- `apps/ui/src/components/tasks/TaskConflictDialog.vue`: the question. In the `#/kit` gallery too.
- `apps/ui/src/components/tasks/TaskEditor.vue`: saves through them, then shows the server's row. A
  refused save now gives its reason inside the form instead of a toast plus a generic line.
- Texts in Ukrainian and English. No migration.

## Verification

- `apps/ui`: the typecheck passes; the whole suite passes (1530 tests), with new cases for the patch,
  the conflicts and both answers, the write loop, the images and the Realtime event.
- `packages/cloud` with a local Supabase stack: the whole suite passes (352 tests), among them a stale
  version that changes nothing and eight simultaneous conditional writes of which one gets through. CI
  skips these RLS tests. The local database was behind by three migrations; they were applied with
  `supabase migration up --local`.
- The real form in a browser against that stack, with a second user writing through the API. Each result
  was read back from the database:

| What happened while the form was open | Result |
|---|---|
| They changed the name and the text, I the estimate | saved without a question; all three changes are on the card and on the board |
| Both changed the name and the estimate (I emptied mine), I the text too | the question names the two fields; the row is untouched |
| «Повернутися до форми» | the form keeps my values, nothing written |
| A third name arrives while the question is open, then «Зберегти моє» | asked again, with the third name |
| «Зберегти моє» | my name, no estimate, my text |
| Both changed the name, I the estimate; «Залишити їхнє» | their name, my estimate |
| They changed the estimate of a card with a 41 kB text | the form opens with the whole text and it survives a save |
| They changed the text, I turned «Автовиконання» on | asked about the text; with «Залишити їхнє» auto-run is on with their text |
| They added a repository, I made the card an investigation; «Залишити їхнє» | asked about the type and the repositories, no row for the base branch; the card stays theirs |
| They made the card a «Перенесення фічі», I changed the name in the «claude» mode and pressed «Запустити» | my name and their type are saved, and the launch request goes out for «Керманич» (its answer was stubbed) |
| They deleted the card | the form says the card is gone, and it leaves the board |

Not verified in a browser: a launch that really starts an agent after a conflict, a Realtime event missed
while the channel was down (a unit test covers it), and attaching images (unit tests).

## Documentation impact

`kermanych/README.md`, «One task form»: what a save writes and the question about diverged fields.
