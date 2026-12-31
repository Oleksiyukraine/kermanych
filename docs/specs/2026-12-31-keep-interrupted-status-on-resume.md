# A wake does not turn interrupted work into «готово»

- **Date:** 2026-12-31
- **Branch:** `feature/keep-interrupted-status-on-resume`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

Bringing a session's child back without a message — ↻ in the composer, «Перезапустити» of a stalled
turn, any other caller of `liveOrResume` / `resumeSession` — must not make interrupted work read
«готово».

## Context (before the change)

- `SupervisorService.doResume` rested a woken session at `stopped` only for a turn the app's restart
  cut (`turnOpenAt` or `restartHold` on the row), kept `in_review` and `paused_limit`, and wrote
  `done` over everything else: `stopped`, `conflict` and `error` too.
- A child that died mid-turn closed the turn (`closeTurn`) and left `error`; its reason lived on the
  in-memory `Live` only. After a wake nothing said that a turn had been cut.
- `restartSession` stops the child through the same `onExit`, so a restarted turn ended `done` too.
- «Продовжити» on the status line needs `stopped`.
- Tests written first showed each of these on the old code.

## Decisions

1. **`restartHold` carries the new reasons**, no new column and no new session status. Beside
   `setting` and `cap`: `died` (the child exited mid-turn), `restarted` («Перезапустити» mid-turn),
   `unfinished` (decision 4). A row with a hold wakes at `stopped`, with the reason's note in the log.
2. **Only the app's own restart counts as one.** `cutByAppRestart` (core) is true for `setting` and
   `cap` alone. Two readers took any hold for a restart: «Продовжити» picks `RESTART_RESUME_PROMPT`
   («Kermanych was restarted…»), and `delegationNext` never calls such a stop a result. A died or
   restarted turn gets `STOPPED_RESUME_PROMPT`, and its delegation is «зупинено» after the grace,
   woken since or not.
3. **`conflict` is checked at the wake** with the check a turn's end makes (`midMerge`: the
   session's tree and its linked repositories'). An `error` row without a hold is checked as well: a
   conflicted session whose idle child is restarted or whose wake failed passes through `error`.
   With nothing unmerged it wakes `done`, a session with an open PR included, as before.
4. **A failed wake does not lose the interruption.** It writes `error` over the `stopped` or
   `paused_limit` that held it, so an interrupted row without a reason gets `unfinished`. For the same purpose a delivery
   clears the hold only once the child is up; the note then stays in the log above the message.
5. **After «Перезапустити» the session waits for «Продовжити»** (decided in the task). Rejected:
   continuing by itself — a turn that hangs every time would hang again. A message omp had not taken
   yet counts as a cut turn: it goes with the child.
6. **A hold ends** with a message that goes in, with the first frame of any turn, and with a reopen
   of a finished session. Otherwise a turn omp starts by itself would end `done` and wake `stopped`.
7. **The words of the death are kept in memory** (`deathReasons`). After a restart of the app the
   note still says that the agent's process ended mid-turn, without what it printed. Persisting the
   text belongs to the task about `error`, which is out of scope here.
8. **The operator's ■ is told by a flag** (`Live.operatorStop`), not by the status: omp closes an
   aborted tool call as it exits, and that frame puts the status back to `thinking`, so the stop
   read as a death. A message omp had not taken when its child died counts as a cut turn here too.
9. **Two guards a woken `stopped` session needs.** The row keeps its status while a turn runs, so
   `continueStopped` now also refuses a running or starting turn (a second press would send a second
   prompt). And a message to a stopped session whose omp is signed out still ends in `error`: before,
   the wake's `done` made that exit visible.

The cloud card mirrors the session's status (`CloudSyncService.onSession`, on every
`session_update`), so a wake that keeps the status pushes nothing new to it. After a death mid-turn
the card follows the session from `error` to `stopped`; both are in the board's closed column.

## Changes

- **core:** `RestartHold` values, `cutByAppRestart`, `delegationNext`; notice codes `turn_died`,
  `turn_died_reason`, `turn_restarted`, `turn_unfinished`.
- **api, `supervisor.service.ts`:** `restAfterWake` (where a wake rests), `midMerge` (shared with
  `checkTurnEnd`), `holdTurn` / `releaseHold`, `holdNotice`; `onExit`, `restartSession`,
  `deliverNow`, `continueStopped`, `stopSession`, `reopenSession`.
- **ui:** the four notices in both catalogs; `KPanel` shows «Продовжити» under the log of a stopped
  session where the host has no status line (`SynergyPage`, `ResearchAssistant`).

Unchanged: `in_review`, `paused_limit`, a turn the app's restart cut
(`2026-12-05-resume-agents-after-restart.md`, decision 8), the transient statuses → `done`, native
sessions.

## Verification

- `supervisor.restart-resume.spec.ts`, «a wake without a message»: 11 new tests, 7 of which failed
  on the old code (the other 4 hold behaviour that must stay). After the review before the pull
  request: one more test and two extended, all three failing before the fixes. The file: 32 passed.
- The 73 api spec files that use `SupervisorService` (`--maxWorkers=4`): 923 passed.
- core `delegation.spec.ts`: 10 passed. The whole ui suite: 1483 passed.
- `pnpm --filter @kermanych/api typecheck` and `pnpm --filter @kermanych/ui typecheck`: clean.
- Real omp 19.9.0 under a real `SupervisorService` and git repository (a throwaway spec, deleted): a
  turn inside `sleep 60` restarted → `stopped` with `turn_restarted`; continued, its child killed
  with `SIGKILL` → `error`, woken → `stopped` with `turn_died_reason`; a message → `done`, the hold
  gone; a real merge conflict → `conflict` after a restart, `done` once resolved.
- Preview, `#/kit`: a stopped `KPanel` shows «Продовжити» and its click emits `continue`.
- **Not verified:** the button on «Синергія» and in a «Дослідження», and the notes, on a live session
  in the app; a real cloud card. The real-omp run came before the review's fixes.

## Documentation impact

`kermanych/README.md`: «Interrupted turns» (new, beside «Restart»), its «Продовжити» and API lines,
the status line. `2026-12-05-resume-agents-after-restart.md`: a pointer where `restart_hold` is defined.
