# «Запустити» shows a colleague's changes before the agent starts

- **Date:** 2026-12-31
- **Branch:** `feature/confirm-launch-on-concurrent-edits`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».
- **Builds on:** `2026-12-31-concurrent-card-edits.md`; replaces its decision 9.

## Goal

The operator does not start an agent on a text they have not seen. If somebody else changed what the
card asks for while the form was open, «Запустити» shows those changes first.

## Context (before the change)

- `mergeTaskEdit` (`kermanych/apps/ui/src/lib/task-editor.ts`) merged a colleague's change of a field
  the operator left alone without a question, for a launch as for a save. Only turning
  «Автовиконання» on asked about changed content (`ENDORSED_FIELDS`).
- **Found on the way:** with nothing to write, `board.saveTask` returned the card the form had opened
  on without asking the server. On an untouched form `mergeTaskEdit` therefore never saw the
  colleague's row, and the api, which reads the card itself, started the agent on their text.

## Decisions

1. **A launch endorses the content, like turning auto-run on** (decided in the task). Every field of
   `ENDORSED_FIELDS` that somebody else changed is asked about: name, text, model, effort,
   repositories, branch type, branch name, base branch, worktree. The rule lives in `mergeTaskEdit`,
   which is told that this is a launch.
2. **The estimate, «Приховати з дошки» and the type do not stop a launch** by themselves (decided in
   the task).
3. **The type joins the question when the operator's answer could not hold without it.** A colleague
   made the card an investigation, which dropped its second repository: «Зберегти моє» about the
   repositories alone would lose the second one again without a word. This is the existing rule for
   changes that cannot both hold, applied to the endorsed fields too.
4. **A launch with nothing to write reads the card first** (`saveTask(…, fresh)`): one extra request,
   and only when the save itself sends none. A save with an empty patch still sends nothing.
5. **Same dialog, same texts** (decided in the task). The answer continues the launch, and a third
   change made while the question was open is asked about again.

Out of scope: a change that lands after the check and before the api reads the card. That gap is one
request long, or as long as the upload when the form has new images. Closing it needs the api to
compare the card's version.

## Changes

- `apps/ui/src/lib/task-editor.ts`: `mergeTaskEdit(now, base, current, launch)`.
- `apps/ui/src/stores/board.ts`: the `fresh` argument of `saveTask`.
- `apps/ui/src/components/tasks/TaskEditor.vue`: `saveCard` passes `launch` to both.

## Verification

- `pnpm --filter @kermanych/ui exec vitest run test/task-editor.spec.ts test/board-save-task.spec.ts --maxWorkers=4`:
  51 tests pass. New cases: the question on an untouched form and beside another edited field, no
  question for the estimate, «hidden» and the type, both answers and a third change, decision 3, and
  the read before a launch (changed text, changed estimate only, deleted card).
- `pnpm --filter @kermanych/ui typecheck` passes.
- **Not verified live:** the form with a second user. This session had no test accounts and no local
  Supabase stack.

## Documentation impact

`kermanych/README.md`, «One task form»: what «Запустити» asks about.
