# «Завершити» waits for `node_modules` to be deleted

## Goal

The operator reports that closing a task, which used to take 2–5 s, now takes up to 10 s. Find what
the time goes to and take it out of the wait.

## Context

`SupervisorService.finishSession` («Завершити», «Закрити задачу») answers only after
`WorktreeService.removeWorktree` has deleted the whole tree: `git worktree remove --force`, one
thread unlinking one file after another. Every other step measured on the same machine is short:

| Step | Time |
| --- | --- |
| `omp` child exits after stdin EOF (idle; also with a 20 MB conversation) | 20–35 ms |
| `omp ps --all --json` (services of the tree) | 50 ms |
| `git status`, `git diff --numstat`, `git ls-files --others` | 20 ms each |
| `git worktree remove` of this repository's tree (57 000 entries, warm cache) | 3.0 s |

The deletion grows with the tree. Since the worktree setup
([2026-12-02-worktree-setup.md](./2026-12-02-worktree-setup.md)) a project with a `setup` has its
dependencies installed in every worktree: 57 000–73 000 entries in the live trees of those
projects, against 1 700 for a bare checkout of this repository. The largest live tree has 87 500.
Up to 29 sessions a day now share the disk, which slows the unlinking further.

«Закрити задачу» also asks the Git host whether the pull request is merged; that request stays.

## Decisions

1. **Move the tree aside, delete it in the background.** `removeWorktree` renames the tree into
   `~/.kermanych/trash/<uuid>` and runs `git worktree prune`; a detached `rm -rf` deletes it there.
   The rename does not depend on the tree's size, and the old path and the branch are free at once,
   so a reopen does not wait either. Teardown and the stop of the tree's services still run first.
   *Rejected:* finishing the row first and calling `removeWorktree` unawaited — a reopen or a branch
   delete would race a tree still being deleted at its real path; deleting with Node's `rm` — tens of
   thousands of calls through the api's own file threads and event loop.
2. **One trash in Kermanych's home**, not one per `.worktrees/` folder: nothing appears inside the
   operator's repositories, and one folder has to be swept. A repository on another volume cannot be
   renamed there (`EXDEV`); its tree is deleted in place, as before.
3. **The start sweeps the trash** without waiting for it: a crash or a reboot can cut the `rm`.
4. **`bootstrap()` installs the trash**, as it does the child ledger and the omp services client, so
   specs delete in place and never touch the operator's home.

## Changes

- `apps/api/src/worktree/worktree-trash.ts` — the trash: `take`, `sweep`.
- `apps/api/src/worktree/worktree.service.ts` — `removeWorktree` moves the tree there first. All its
  callers gain: finish, close, delete, retired runs, testing copies, a launch's rollback.
- `apps/api/src/gc/startup-gc.service.ts`, `apps/api/src/main.ts` — the sweep and the installation.
- `apps/api/test/worktree-trash.spec.ts` — path and branch free at once, the fallback in place, a
  main checkout untouched, the sweep.

## Verification

- `removeWorktree` on a copy of this repository's tree with `node_modules`: 3 902 ms in place,
  21 ms with the trash; the background deletion ended after 3 549 ms.
- `npx tsc --noEmit` (apps/api): clean.
- `npx vitest run` (apps/api) on `worktree-trash`, `worktree`, `worktree-setup`, `omp-services`,
  `startup-gc`, `finish`, `reopen`, `supervisor.pr-merged`, `cross-repo`: 123 passed.

Not verified: the button in the running app (the preview needs a signed-in user), and the
operator's own 10 s case was not timed step by step.

## Documentation impact

`kermanych/README.md`, «Processes and disk housekeeping»: where a removed worktree is deleted, and
the start's sweep of the trash.
