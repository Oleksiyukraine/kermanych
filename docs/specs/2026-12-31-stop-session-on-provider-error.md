# A turn the model's provider ended with an error is not «готово»

- **Date:** 2026-12-31
- **Branch:** `feature/stop-session-on-provider-error`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

A turn that an error of the model's provider ended (not the plan's usage limit) must not read
«готово». The operator sees the reason and goes on with one click; a «Посіпака» and a «Розклад» run
record a failure.

## Context (before the change)

- `SupervisorService.onRpcEvent` looked at the last assistant message only for the plan's usage limit
  (`limitStopOf`). Every other `stopReason: "error"` followed the normal end of a turn: `done` or
  `in_review`, the minion's verdict consumed, the scheduled run recorded done with half an answer,
  a check's reviewer read as «no verdict».
- The log kept only the «обірвано» mark on a cut text. `errorMessage` was shown nowhere.
- `ScheduleService.oneShot` (a run without a project, on its own child) had the same gap.
- `TestingService` reads any `stopped` session as the operator's stop.

### What omp sends (omp 19.9.0, `--mode rpc`, a local server as the provider)

| Case | Frames |
| --- | --- |
| HTTP 400, HTTP 401 | `message_end` with `stopReason: "error"`, `errorStatus`, `errorMessage`, no `retryRecovery`; then `agent_end` with `isTerminal: true` |
| The stream breaks after some text, every time | each attempt: `message_end` with the error (no `errorStatus`), `agent_end` with `isTerminal: false`; the last attempt ends `isTerminal: true` |
| The stream breaks once, the retry succeeds | the error and `isTerminal: false`; then `stopReason: "stop"` and `isTerminal: true` |
| HTTP 500 every time, connection refused | the error, `auto_retry_start`, `isTerminal: false`, a new attempt; the final end was not reached in the 45 s the run allowed |

So the facts of the task hold: the end of a failed turn is an ordinary terminal `agent_end`, and the
last assistant message tells it apart. A failed attempt that omp retries carries no `retryRecovery` in
its frame; it is told by `isTerminal: false` and by the message that follows it. For HTTP 400
`errorMessage` has a second line, `raw-http-request=<path on this machine>`.

## Decisions

1. **`stopped` with the reason `failed` in `RestartHold`** (given by the task): no new status, no
   automatic retry. `cutByAppRestart("failed")` is false, so «Продовжити» sends
   `STOPPED_RESUME_PROMPT`, and a delegation of such a session is «зупинено» after the grace.
2. **The last assistant message decides** (`turnErrorOf`, core), as for the usage limit, which is
   checked first.
3. **The provider's text as it is, at most 600 characters**, without omp's `raw-http-request=` line: a
   local path, not the provider's words.
4. **The text is not persisted by Kermanych.** While the app runs it is in memory (`holdReasons`).
   After a restart it is read from omp's own session file, where the failed message is
   (`recallTurnError`). Rejected: a column for a text that omp already keeps.
5. **`turnFailed(session)` (core) is what surfaces ask.** The status stays `stopped`, but the operator
   did not stop it: the sidebar mark, the order of «Агенти», the Dock, the pop-up, the phone's order
   and push count it as a failure. A notification comes only when a running turn ends that way, not when
   such a session is woken.
6. **The unattended work ends as on a death of the child**: a minion run `failed` / `session_error`, a
   scheduled run `failed` / `run_failed`, a reviewer's check `failed` / `reviewer_error`, a
   «Тестування» run `error`.
7. **The minion's verdict is kept, not consumed** — unlike a death, which drops it. The child and its
   conversation live on, and the continue prompt says «if nothing was left to do, say so»: a run that had
   reported `ready` goes on to its pull request after «Продовжити». A message of the operator's own drops
   the verdict: it may ask for something else, and the old one must not open a pull request behind it.
8. **An error omp words while the operator's ■ or the app's quit ends the turn is neither**: the first
   stays a plain stop, the second a turn the next start continues.
9. As in a usage-limit pause: `prRequested`, `reviewPending` and an asked pull request wait for the turn
   that goes on, a «Синергія» checkpoint too, and the conflict and base checks are not run.

A failed docs, PR or review-answer turn of a minion ends the run in the same way; after «Продовжити» it
is the operator's turn, so Kermanych does not send the steps that were left (the same as after a death).

## Changes

- **core:** `turn-error.ts` (`turnErrorOf`, `TURN_ERROR_MAX`, `TURN_ERROR_UNKNOWN`),
  `unrecoveredError` in `usage-limit.ts`, `RestartHold` value `failed`, `turnFailed` in `status.ts`,
  notice codes `turn_failed` and `turn_failed_reason`, `RemoteSession.turnFailed`, `remotePushKind`.
- **api:** `supervisor.service.ts` — `failTurn`, `recallTurnError`, `holdNotice`, `merge` (the text as
  the session's `error` while the turn is failed), `onMinionDeath(…, keepVerdict)`;
  `schedule.service.ts` (`oneShot`), `testing.service.ts`, `remote-feed.ts`.
- **ui:** `attention.ts`, `agents-board.ts`, `status-line.ts`, the notification in `orchestrator.ts`,
  the texts in both catalogs, a sample in `#/kit`.
- **remote:** the order of the phone's list.

Unchanged: the usage-limit pause, an attempt omp recovered, the operator's ■, a normal end, native
sessions. `session_failed` in the analytics still counts only the status `error`.

## Verification

- **Tests first.** The new tests on the old code: 8 failed, 175 passed. The 8 are the ones on a failed
  turn (`done` or `in_review` instead of `stopped`); the retried attempt, the ■ and the quit passed.
- **api:** the 77 spec files that use `SupervisorService`, the phone's feed or its service
  (`--maxWorkers=4`): 1003 passed, 20 failed in 5 files on a machine with a load of 32. Those 5 files
  (`advice`, `delegation`, `findings`, `review-check`, `testing`) run alone: 150 passed.
- **Whole suites:** core 813 passed, ui 1507 passed, remote 40 passed.
- `pnpm --filter @kermanych/core build`; typecheck of api, ui and remote: clean.
- **Real omp 19.9.0** under a real `SupervisorService`, with a local server as the provider and a mocked
  `WorktreeService` (a throwaway spec, deleted): HTTP 400 → `thinking` → `stopped`, `restartHold: failed`,
  the provider's words in the log; a second supervisor on the same registry read them again out of omp's
  file; «Продовжити» sent `STOPPED_RESUME_PROMPT` and the turn ended `done`, the hold gone.
- **Preview, `#/kit`:** the status line of such a session (red «Агент», the text in the tooltip,
  «Продовжити») and the note in the log.
- **After the review before the pull request** (the operator's own message drops the verdict; the status
  line hears the reason when the log is opened after a restart): one new test and one extended.
  `minion`, `review-check` and `supervisor.restart-resume` specs: 123 passed with a 60 s test timeout, the
  machine being overloaded (with the default 5 s, 4 tests of `review-check` failed on the same code).
  `supervisor.limit-pause` and `schedules` specs passed, api typecheck clean.
- **Not verified:** the pop-up, the Dock and the phone's push on a live failure; a real «Посіпака»,
  «Розклад» or «Ревізор» run (tests with a driven child only); a real provider's outage; the end of
  omp's own retries on HTTP 500 and on a refused connection.

## Documentation impact

`kermanych/README.md`: «Interrupted turns» (the new case), «Пауза на ліміті», the sidebar marks,
«Агенти», «Перевірка перед ПР», «Посіпака» → «When it pauses», «Розклад».
`2026-12-03-usage-limit-pause.md`: a pointer where its test of «another error» is described.
