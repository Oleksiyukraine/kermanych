# «Завершити» races a wake and strands the session

## Goal

The finish sheet of a session showed `session has no worktree — reopen it to continue`, an empty
«Гілка» and a disabled «Завершити»: the session could not be finished. Find why the row ended up
like that and let the operator finish it.

## Context

Seen on session `feature/human-step-terminal-handoff`: the row was `in_review`, `worktree = 1`,
`worktree_path = ''`, with a live omp child. Its omp log shows the sequence:

1. 06:55:41 — `session_exit`: `finishSession` (through «Закрити задачу») stopped the child.
2. `finishSession` went on to `removeWorktree`, which deletes a tree with `node_modules`; the row
   still held `worktreePath` and `in_review` until it returned.
3. 06:56:52 — `session_activation`: a wake (the UI resumes a session it opens) passed `doResume`'s
   «no worktree» check, because the row still had its path, and spawned a child in the tree being
   deleted.
4. `finishSession` wrote `merged` and `worktreePath: ""`; then the wake's settle wrote the status it
   had read before — `in_review` — over `merged`.

From there `finishInfo` and `finishSession` refused the row (`session has no worktree`), so the
sheet had no branch data and no way out; the operator's later messages went to the child running in
a deleted directory.

## Decisions

- `finishSession` marks the session `retiring` (the set `retireScheduledRun` already used) from its
  checks until the row is `merged`. `resume`, `deliver` and `doResume` refuse a retiring session
  (`session is being finished — wait for it to end`). A wake already in flight is awaited first, so
  its child is the one finish stops. Rejected: re-reading the row in `doResume` before its settle —
  it leaves a child running in the deleted tree.
- A worktree session whose tree is gone and which is not `merged` can be finished: nothing to commit,
  check or remove, so only the rest of the retirement runs (stop the child, retire testers, preview,
  setup, reports) and the row lands on `merged`. The documentation gate is skipped for it: it guards
  commits the branch can no longer get from Kermanych. A second finish of a `merged` row is refused
  with `session is already finished`. Rejected: a startup sweep flipping such rows to `merged` —
  a launch still `queued` has the same empty path, and the operator would not see why the row moved.
- The finish sheet does not ask `finishInfo` for such a session (it still refuses a tree that is
  gone); it shows the branch, says the tree is gone and what «Завершити» does, hides the testing and
  PR steps, and enables «Завершити».

## Changes

- `apps/api/src/supervisor/supervisor.service.ts` — `refuseRetiring`; `finishSession` holds
  `retiring`, awaits an in-flight wake, finishes a row whose tree is gone; `resume`, `deliver`,
  `doResume` refuse while retiring.
- `apps/ui/src/components/agents/FinishSheet.vue` — the «tree gone» state.
- `apps/ui/src/i18n/{uk,en}/index.ts` — `agents.finish.treeGone`.
- `apps/api/test/finish.spec.ts` — a wake and a message during finish are refused and the row ends
  `merged`; a stranded row finishes, a second finish is refused.
- `README.md` — the finish paragraph of the board flow.

## Verification

- `npx vitest run test/finish.spec.ts test/reopen.spec.ts` (apps/api): 21 passed.
- `npx vitest run test/supervisor.pr-merged.spec.ts test/supervisor.docs-gate.spec.ts test/cross-repo.spec.ts test/supervisor.task-reports.spec.ts test/supervisor.discard.spec.ts` (apps/api): 67 passed.
- `npx tsc --noEmit` (apps/api): clean.
- `npx vue-tsc --noEmit` (apps/ui): no errors besides the pre-existing `Cannot find module
  '@kermanych/api'` in `src-electron/` (the api package is not built in this worktree).
- `npx vitest run test/i18n-compile.spec.ts test/i18n-completeness.spec.ts test/finish-closes-chat.spec.ts` (apps/ui): 15 passed.

Not verified: the sheet's «tree gone» state in a browser — the preview needs a signed-in user and a
stranded row.

## Documentation impact

`README.md` — the board flow's «Завершити» paragraph: a session takes no message or wake while it
retires, and a session whose worktree is gone still finishes.
