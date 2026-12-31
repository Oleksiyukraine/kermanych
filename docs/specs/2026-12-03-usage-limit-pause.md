# «Пауза на ліміті»: an agent stopped by the plan's usage limit continues on its own

- **Date:** 2026-12-03
- **Branch:** `feature/auto-resume-on-usage-limit`
- **Source:** finding `5c59ae30` («Пропозиція фічі: «Пауза на ліміті»»), scheduled competitor analysis of 2026-12-03.

## Goal

When the subscription's rate-limit window runs out (Anthropic `429 rate_limit_error`, 5-hour
window), omp gives up on the turn and every parallel session stops at once. The operator then
types «Продовжуй роботу» into each one after the reset; the omp logs show 11 such stops in 7
sessions, ~1170 agent-minutes lost waiting for the operator after the window had already reset.
Unattended work («Розклад», «Посіпака», «Петля після ПР») has nobody to type it at all.

The ask: a turn cut by the plan limit is a pause, not an end. The session shows «Пауза на ліміті»
with the time it continues, frees its agent slot, and Kermanych sends the continue message itself
once the limit resets — in stop order, within the slots, at most 3 times in a row without a human.

## Context

- omp ends a turn it could not finish with an assistant `message_end` carrying
  `stopReason: "error"`, `errorStatus: 429` and `errorMessage: "429 {…rate_limit_error…}
  retry-after-ms=6452000"`, then a terminal `agent_end`. omp retries short limits itself
  (`retry.maxDelayMs` = 5 min) and gives up on longer ones; `retry.waitForUsageReset` is off.
- `onRpcEvent` (`supervisor.service.ts`) settled every terminal `agent_end` at
  `done` / `in_review` / `queued` without reading `stopReason`, so:
  - the card read `done` — the work looked finished;
  - `onScheduleTurnEnd` recorded the run as `done` with the partial text as its answer;
  - `onMinionTurnEnd` counted a turn without a verdict as a failed run (`no_outcome`);
  - the transcript reducers dropped `errorMessage`, so the Лог showed nothing.
- `omp usage --json` (`UsageService`) already reports every plan window's `resetsAt`.
- Native Claude Code ≥ 2.1.234 has its own `autoContinueAtUsageLimit` setting (default on).

## Decisions

1. **A new session status `paused_limit`.** Settled — not in `ACTIVE_STATUSES`, so it holds no
   agent slot and the reaper may stop its idle child — but not finished. *Rejected:* keeping
   `done` with a flag — the board, analytics and every `done` consumer would still read the work
   as finished, which is the bug.
2. **Detection** (`limitStopOf`, core `usage-limit.ts`): the last assistant message of a terminal
   turn has `stopReason: "error"` and either `errorStatus: 429` or an `errorMessage` naming
   `rate_limit_error` / `usage_limit_reached` / a leading `429`. A message omp itself superseded
   by a retry (`retryRecovery.status` `superseded` / `recovered`) is not a stop.
3. **When it continues.** `retry-after-ms` from the error, counted from the message's timestamp;
   without one, the latest `resetsAt` among the plan windows `omp usage` reports as used up (≥ 99 %);
   without either, 30 minutes. The continue goes out a minute after that (`LIMIT_RESUME_GRACE_MS`),
   so the provider's window has really turned over.
4. **The continue is Kermanych's own prompt** (`LIMIT_RESUME_PROMPT`): «The plan's usage limit
   has reset. Continue the work from where you stopped.» It goes through `deliver`, so it waits for
   a slot like any message; a 30-second tick sends every due session in the order they paused, so
   the slot queue grants them in that order. It is not the operator's message: triggers and
   helpers do not run, a «Посіпака» run stays unattended, and a PR-loop turn stays the loop's.
5. **At most 3 automatic continues in a row** (`LIMIT_AUTO_RESUME_MAX`). The counter
   (`limitResumes`) resets when the operator writes to the session or presses «Продовжити зараз».
   The fourth limit stop in a row pauses without a timer (`hold: "cap"`).
6. **The operator's controls** on a paused session (status line): «Продовжити зараз» sends the
   continue at once and counts as a human action; «Скасувати автопродовження» keeps the pause and
   drops the timer (`hold: "cancelled"`). Any message the operator writes ends the pause too.
7. **A switch in Settings, on by default** («Налаштування → ШІ-провайдер → «Пауза на ліміті»»,
   machine-local `limit_pause_settings`, like «Анкета рішень»). Off: a limit stop still pauses
   (never `done`), with `hold: "setting"` and no timer. The switch is read when a turn pauses.
8. **Persisted.** `limit_pause` (JSON `{ resumeAt, pausedAt, hold? }`) and `limit_resumes` are
   targeted columns on `sessions`, like `pending_prompt`, so an api restart keeps the pause and
   the tick continues it. A wake of the session (opening it) keeps `paused_limit`.
9. **«Розклад».** A project run paused on the limit stays `running` and continues, its 2-hour
   cap frozen for the pause. When the limit resets only after the task's next occurrence — or the
   pause has no timer — the run ends `skipped` with the new reason `usage_limit` («Пропущено:
   ліміт плану») and is retired, so the next occurrence runs fresh. A run without a project
   (one-shot chat child) cannot wait for hours in the one-shot queue: a limit stop records it
   `skipped` / `usage_limit` instead of `done` with a partial answer.
10. **«Посіпака».** A limit stop is not the end of a minion turn: no verdict is consumed, no
    `no_outcome`, no failure counted. The time cap and the grace timer are frozen for the pause
    and resume with what was left. A paused minion run still counts toward the minion's cap, and a
    paused card counts as running, so it is not launched twice.
11. **«Петля після ПР».** A paused session is busy: the loop does not send a round into it.
12. **The card.** The cloud `task_status` enum gains `paused_limit` (migration
    `20261203120000_task_status_paused_limit.sql`); the board shows it in the «В роботі» lane.
    `tasks_guard` is untouched: nothing runs during a pause, so the card stays reassignable, like
    `in_review`.
13. **The Лог.** At the pause the session's log gets a notice with the time it continues (or why it
    will not), and each automatic continue gets one with its count. A reloaded history shows a
    notice for the limit stop itself, rebuilt from omp's saved message.
14. **Native sessions.** A native Claude Code session gets `autoContinueAtUsageLimit` from the same
    switch through the `--settings` file Kermanych already passes: claude waits and continues in
    its own TUI (which keeps its slot while it lives). Native omp and Codex sessions are not
    covered: their harness reports only «error», and their own TUI owns the turn.
    *Rejected:* turning on omp's `retry.waitForUsageReset` — the child would hold its slot and
    process for hours while Kermanych shows a running turn.

## Changes

- **core:** `usage-limit.ts` (`limitStopOf`, `LimitPause`, `LIMIT_*` constants,
  `LIMIT_RESUME_PROMPT`, `limitClock`); `SessionStatus` + `paused_limit`; `Session.limitPause`,
  `Session.limitResumes`; `LimitPauseSettings`; the `message_end` message type gains
  `errorMessage`, `errorStatus`, `timestamp`, `retryRecovery`; `ScheduleRunReason` + `usage_limit`;
  notice codes `usage_limit_*`; analytics `outcomeOf` reads a pause as active.
- **cloud:** migration adding `paused_limit` to `task_status`.
- **api:**
  - `registry.service.ts`: `limit_pause` / `limit_resumes` columns, `setLimitPause`,
    `setLimitResumes`; `limit_pause_settings` table with `getLimitPauseSettings` /
    `setLimitPauseSettings`.
  - `GET` / `PUT /api/account/limit-pause` (`{ autoResume: boolean }`);
    `POST /api/sessions/:id/limit/resume`, `POST /api/sessions/:id/limit/cancel`.
  - `supervisor.service.ts`: limit detection on `message_end`, the pause branch of the terminal
    `agent_end`, `pauseOnLimit`, `continueAfterLimit`, `cancelLimitResume`, the 30-second
    `limitTick`, frozen minion and schedule clocks, `scheduleRunPause$`; the pause survives a
    wake (`doResume`), the reaper and the child's exit; it ends on any delivery, stop, finish,
    delete.
  - `schedule.service.ts`: `onProjectRunPaused` (continue or skip as `usage_limit`), one-shot runs
    skipped as `usage_limit`.
  - `pr-loop.service.ts`: a paused session is busy.
  - `messages-to-transcript.ts`: the limit stop notice in reloaded history.
  - `native-hooks.ts`: `autoContinueAtUsageLimit` in the claude settings file.
- **ui:** the status word, the dot (a new `paused` kind: warning frame, lower half filled — unlike
  `waiting`, nobody owes the session anything), the panel label and its «продовжу о HH:MM» line;
  the status line's note with the resume time or the reason it waits, and its two actions (the
  actions row now wraps in a narrow pane); the board's «В роботі» lane; the composer sends a
  follow-up, not a steer; the switch in Settings; the notices and the schedule reason in both
  catalogs; kit gallery samples; a `paused_limit` row in the preview seed.
- **remote:** the status word.

## Verification

- `pnpm --filter @kermanych/core build`; core `usage-limit.spec.ts` (new: the 429 with
  `retry-after-ms` verbatim from an omp session file, other errors, a retried attempt, the clock
  format), `analytics`, `i18n-codes`, `status` specs — 36 passed.
- `pnpm --filter @kermanych/api typecheck` — clean.
- api `supervisor.limit-pause.spec.ts` (new, 10 tests): pause instead of `done` with the
  provider's reset and the log notice; another error still settles `done` (since 2026-12-31 it stops the session: `2026-12-31-stop-session-on-provider-error.md`); the freed slot starts a
  waiting launch; two paused sessions continue after reset + grace, in pause order, the second
  waiting for the one slot, no double send; the 4th stop in a row holds (`cap`) and an operator
  message resets the count; switch off holds (`setting`); cancel holds and «Продовжити зараз»
  sends at once; ■ settles `stopped`; a reaped child exits clean and a wake keeps `paused_limit`
  with the history notice; a minion run counts nothing, stays in the cap count and its time cap
  freezes and thaws.
- api `schedules.spec.ts` (+3): a project run pauses with its cap frozen and finishes `done` after
  the continue; a reset after the next occurrence skips it as `usage_limit` and retires it; a
  one-shot run is skipped as `usage_limit`. With the slot, minion, PR-loop, reap, resume,
  restart, native, transcript, controllers and seed specs: 19 files, 262 passed.
- `pnpm --filter @kermanych/ui typecheck` (after `nest build` of the api, which the electron
  sources import) and `pnpm --filter @kermanych/remote typecheck` — clean. UI `status-line.spec.ts`
  (+1: the paused notes), `schedules`, `i18n-completeness`, `settings`, `agents-board` specs — passed.
- Live preview: the seeded paused session shows «Продовжити зараз» / «Скасувати автопродовження»
  and «Пауза на ліміті · продовжу о HH:MM»; the kit gallery shows the dot and both status-line
  samples (the cancel button first overflowed a narrow line — fixed by wrapping the actions row);
  the Settings switch round-trips through `PUT /api/account/limit-pause`, which refuses a non-boolean.
- `seed.spec.ts` asserted 17 seeded sessions while the seed already made 18 (failing before this
  change); it now asserts the 19 that include the paused row.

Not verified: a real plan limit against a live provider (the 429 shape comes from omp session
files, not from a reproduced stop); the `omp usage` fallback for a 429 without `retry-after`;
native Claude Code reading `autoContinueAtUsageLimit` from `--settings` (taken from its settings
reference, not run); the cloud migration (not applied to the team's project — it must be pushed
per README «Applying a migration» before release); opening a paused session in the preview wakes it
and the preview's unreachable worktree turns it to `error`, as it does every seeded session.

## Documentation impact

`kermanych/README.md`: new section «Plan usage limit («Пауза на ліміті»)» under «Machine
resources» (what pauses, when it continues, the switch, the controls, native sessions, the
migration, the API), and the «Посіпака» and «Розклад» sections mention the pause.
