# CI: typecheck and tests on every pull request

- **Date:** 2026-12-31
- **Branch:** `feature/add-pr-ci-workflow`

## Goal

Every pull request into `dev` is type-checked and tested automatically. Until now the only workflow
was `release.yml`, which builds the app on a `v*` tag and runs no test. The task was delegated by
the session «Зроби загальний аналіз функціоналу.».

## Context

The state of `dev` at `cda84686`, measured before any change:

- **macOS:** the tests of all five packages pass, and so does the typecheck of `api` and `remote`.
  `ui`'s typecheck fails in a tree where `@kermanych/api` is not built (TS2307, four files of
  `src-electron`) and passes after the build.
- **Linux** (`node:24-bookworm`): two tests of `apps/api` fail on every run, everything else passes.

The red tests the task listed from open findings are all fixed in `dev` already. The unstable
«reads each task again before firing it…» no longer exists: `ab19bdf8` (2026-12-14) replaced it.
`schedules.spec.ts` passed 10 runs out of 10.

## Decisions

1. **One job, a step per package.** A red check names the package. After a successful build every
   step runs even when an earlier one failed, so one run shows all that is broken.
2. **The build comes first.** It is the type check of `core` and `cloud`, and `ui` cannot be
   type-checked without `api`'s `dist/`.
3. **The packages' own `test` scripts**, not a bare `vitest run`: CI and a developer run the same
   command. The price is a repeated build of the dependencies, some seconds per package.
4. **`concurrency` by `github.ref`**, not by the head branch's name: two forks may both send a
   branch called `patch-1`, and one would cancel the other's run.
5. **`persist-credentials: false`** on the checkout: the job runs code from pull requests, and
   nothing in it needs git access to the remote.
6. **Under dash a «Крок для людини» runs without `-i`.** `dash -i -c` answers Ctrl+C with a prompt
   of its own, so the step never ended and the agent got no result; bash and zsh exit. Without
   `-i` dash ends with the interrupted command. The price, for dash only: after a program that
   handles Ctrl+C itself (`psql`) dash waits for it to end, then exits by SIGINT, so the rest of
   the command line does not run and the agent reads code 130. Running such steps in bash instead
   was rejected: it would ignore the shell the user chose.

## Changes

- `.github/workflows/ci.yml`: new.
- `apps/api/src/runtime/shell-step.ts`: `stopShellStep` waits, for a second at most, until the
  process group is gone after SIGKILL. It returned right after sending the signal when the group's
  leader (`sh`) had already died of the SIGTERM, so a stopped preview server could still hold its
  port. macOS hid it: its `sh` replaces itself with a lone command, dash does not.
- `apps/api/test/preview.spec.ts`: the service's command keeps `sh` as the leader, so the test
  catches that defect on macOS too.
- `apps/api/src/terminal/terminal.service.ts`: `openStep` starts dash without `-i`. The existing
  Ctrl+C test in `human-step.spec.ts` covers it on Linux, where its `/bin/sh` is dash.

No test is guarded by platform.

## Verification

- `preview.spec.ts` with the new command and without the fix fails on macOS 3 times out of 3.
- Before `origin/dev` was merged in, with the `stopShellStep` fix and the human-step tests on bash:
  `apps/api` in full on Linux with 2 CPUs passes 8 runs out of 8.
- The final code with `origin/dev` at `fa950756` merged in, every step of the workflow, on macOS
  and in a clean Linux container: all pass. Tests on both: core 808, cloud 244 (102 skipped),
  remote 40, ui 1505, api 2134 (4 skipped). The four `api` files that start and stop real processes
  passed 3 more runs on each.
- dash without `-i` under a program that handles Ctrl+C itself: the program runs to its end, the
  rest of the command line does not, and the shell exits by SIGINT.
- `actionlint` reports nothing on `ci.yml`.
- The workflow itself can only be proven on its pull request; the result is in the pull request.
- Not verified: Linux x64 before the pull request (the local container was arm64).

## Documentation impact

`kermanych/README.md`: new section «Checks on a pull request (CI)» under «Setup & run»; the
description of «Крок для людини» says that dash runs without `-i`.
