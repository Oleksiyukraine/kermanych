# Native session: a PR the agent opened on its own

## Goal

Finding `a997dce5`: a native Claude Code / omp / codex session marked `prOpened` only for a PR
opened after «Створити ПР». An operator whose agent opens the PR by itself (a repository skill
running `gh pr create --base dev` on the branch Kermanych created) got none of it: the card never
reached «На рев'ю», «Петля після ПР» and the «Закрити задачу» merge check skipped it, «Аналітика»
counted it `stopped`, and closing the TUI wrote `stopped` even over `in_review`. In the cloud, 147 of
172 native cards were `stopped`, none `in_review`.

## Context

- `NativeSessionService.readTurn` (`apps/api/src/native/native-session.service.ts`) took the first
  `PR_URL_RE` match since arming, only while `run.prRequested`.
- `onExit` and `onModuleDestroy` persisted `stopped` for every native run.
- `watchedProject` (`pr-loop.service.ts`), `prCheck` (`supervisor.service.ts`) and
  `sessionOutcome` (`packages/core/src/analytics.ts`) all key on `prOpened`.

## Decisions

1. **The git host decides, not the text.** After every turn of a session without `prOpened`,
   the host lists the PRs whose source is the session's branch (`pullsByBranch(remote, branch,
   "all")`). One counts when its `headBranch` is the session's branch, it is open or merged, and it
   was opened no earlier than the session. A PR URL in the conversation only picks between several
   such PRs (then an open one, then any). Rejected: `pull(url)` per URL found in the text — a PR
   opened by hand in the browser leaves no URL, and every foreign URL costs a request.
2. **No request before the push.** The lookup (`SupervisorService.nativePrHost`, handed over with
   `NativeSessionService.usePrLookup`) answers only for a branch that is not the session's base
   and whose `refs/remotes/origin/<branch>` exists in the worktree; it reuses `prRepos`/`prSource`,
   so the provider, `GIT_TOKEN` and repository are the ones the merged-PR check uses. A host failure
   is "no PR this turn"; the next turn asks again.
3. **The armed «Створити ПР» path is unchanged** (first URL since arming, no host request); the
   host lookup runs when it finds nothing.
4. **Closing keeps review.** A pty exit and the app's quit write `in_review` for a run at rest on
   `in_review`; anything else (a turn cut mid-way, a rest without a PR, `error`, `conflict`) is
   `stopped` as before. Rejected: `done` for every run at rest — the board would stop showing
   «Продовжити» for closed sessions without a PR, which this finding did not ask to change.
5. Cards already `stopped` are not swept: the PR is found on the session's next turn.

## Changes

- `native-session.service.ts`: `NativePrLookup`/`NativePrHost`, `usePrLookup`, `branchPrUrl`;
  `readTurn` records `prOpened`/`prUrl`/`prOpenedAt` from either path and moves a `done` run to
  `in_review`; `onExit`/`onModuleDestroy` keep `in_review`.
- `supervisor.service.ts`: `nativePrHost`, registered in the constructor.
- `docs/specs/2026-10-05-native-sessions.md`, `docs/specs/2026-10-16-native-codex.md`: status table
  and after-turn reads.

## Verification

- `pnpm vitest run test/native-session.spec.ts` (apps/api): new cases — a claude-code session whose
  history holds a `gh pr create` result gets `prOpened`, the host's URL and `in_review` (an older PR
  of the same branch name is ignored); another branch's PR URL in the text changes nothing; a PR of
  the branch closed unmerged does not count; a host failure records nothing and still emits the
  transcript; a pty exit and a quit keep `in_review`, a turn cut mid-way is `stopped`. 37 passed.
- The supervisor specs with a fake native service (`supervisor.slots`, `supervisor.restart-resume`,
  `supervisor.task-reports`, `supervisor.feature-port`, `supervisor.investigation`,
  `supervisor.native`), `analytics` and `pr-loop`: 150 passed with the above; `tsc --noEmit` clean.
- Not verified: a real GitHub/GitLab/Bitbucket listing against a live native session, and
  `nativePrHost` itself (no spec drives it; it composes `prRepos`, `branchPushed` and `prSource`,
  each covered elsewhere).

## Documentation impact

Updated `docs/specs/2026-10-05-native-sessions.md` and `docs/specs/2026-10-16-native-codex.md`
(statuses at pty exit and quit, PR detection after a turn).
