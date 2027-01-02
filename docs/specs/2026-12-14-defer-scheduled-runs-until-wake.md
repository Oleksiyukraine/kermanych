# «Задачі за розкладом» after a sleep: wait for a full wake, retry what the network broke

- **Date:** 2026-12-14
- **Branch:** `feature/defer-scheduled-runs-until-wake`
- **Source:** finding `be41ae07` («Розклад»: коли Mac спить о часі запуску, агенти стартують у
  темному пробудженні й падають без повтору), scheduled feature analysis of 2026-12-12. It also covers
  the «JWT expired» findings `055af0b7`, `3f144e15`, `0863d3fe`: the same late-start pattern.

## Goal

When the Mac sleeps at a task's time (lid closed, on battery), the tick fires in a dark wake
(DarkWake / Power Nap): 6–7 seconds with no network, then asleep again. 23 of the 26 failed runs in
`schedule_runs` match it. Every launch error was final (`launch_failed`), one hung `createTask` (23
min) held every other task behind it, and the slip said «TypeError: fetch failed» instead of «the
computer was asleep». The ask:

1. A run due during a sleep or a dark wake does not start until the machine is fully awake and the
   network answers; it then runs as a catch-up within decision 8's window.
2. A transient launch error (`fetch failed`, a timeout, `JWT expired`) is tried again, with a wait,
   within the catch-up window, instead of failing at once.
3. The launch's cloud calls time out, and a launch that hangs holds no other task.
4. A run whose omp child died across a sleep is launched once more.
5. The notification says why in words.

## Context (what the code did)

- `ScheduleService.tickOnce` awaited each task's `fire` in turn; `createTask` and
  `claimTaskForLaunch` had no timeout (`schedule.service.ts:398-405, 472-500` before the change).
- Any launch error became `launch_failed`; only an app restart re-ran a run (one-shot runs, once).
- The desktop app handed the api keep-awake (`prevent-app-suspension`) and presence, but nothing
  about sleep. Keep-awake only prevents idle sleep: it neither wakes the Mac nor keeps a dark wake up.
- `docs/specs/2026-11-06-scheduled-tasks.md` decision 4 promised «handled by decision 8 after wake»;
  the run in fact started inside the dark wake.

## Decisions

1. **The wake gate is the minute timer's own beat, on every OS.** Node's timers run on a monotonic
   clock that stops while the machine sleeps (macOS and Linux), so the first beat after a sleep comes
   long after the previous one by the wall clock. A gap over 2 × `SCHEDULE_TICK_MS` closes the gate.
   It opens once a beat comes on time at least `SCHEDULE_TICK_MS / 2` after the last wake *and* the
   cloud answers (`GET <SUPABASE_URL>/auth/v1/health`, any HTTP answer, 10 s). A dark wake lasts
   seconds, and the beat after it comes only after the next wake, so it never opens the gate.
   - Rejected as the main signal: Electron's `powerMonitor` `resume`. On macOS Chromium maps it to
     IOKit's `kIOMessageSystemWillPowerOn`, which arrives in a dark wake too
     (`base/power_monitor/power_monitor_device_source_mac.mm`); on Linux it comes from
     systemd-logind's `PrepareForSleep` and is missing without systemd.
   - Rejected: `unlock-screen` / `user-did-become-active` — macOS/Windows only, and a closed-lid Mac
     would then never run its tasks.
2. **The power events are a second signal.** The desktop app hands `suspend` / `resume` in through
   `bootstrap({ power })`. `suspend` closes the gate at once and `resume` counts as a wake, so a sleep
   shorter than the beat's gap is seen too. `resume` never opens the gate by itself.
3. **Only agent tasks wait.** A reminder needs no network: it lands on the first tick, as before.
   «Запустити зараз» is the operator's own and is never held.
4. **Nothing is claimed while the gate is closed.** The occurrence stays unclaimed, so at the opening
   decision 8 decides as usual: a catch-up inside the window, «Пропущено» past it.
5. **Launches run side by side.** The tick writes every claim before it returns and starts the
   launches without waiting for one before the next. Each task is still read again right before it
   is weighed.
6. **The launch's cloud calls time out after 30 s** (`LAUNCH_CALL_TIMEOUT_MS`). A card that
   `createTask` files after its timeout is deleted when it arrives.
7. **Transient errors are tried again after 1, 2 and 5 minutes** (`LAUNCH_RETRY_MS`), only while the
   next try still falls inside the occurrence's catch-up window. Transient: `fetch failed`, `timed
   out`, connection resets and DNS failures, `JWT expired`. The run stays `running` meanwhile
   (keep-awake held, the next occurrence an overlap). Tries wait for the wake gate too. When they run
   out, the run fails as `offline` (since 2027-01-02 as `not_signed_in` when nobody refreshes the
   expired token: [signout-after-sleep](./2027-01-02-signout-after-sleep.md), decision 6). Every
   other launch error is still `launch_failed` at once.
   Waiting tries live in memory: an app restart fails such a run as before («Kermanych was restarted
   during the run»).
8. **A child that died across a sleep gets one more launch.** A project run's session that ends
   `failed` (not by the operator), or a one-shot run whose turn throws (not on its time cap), while
   the gate is closed or after a sleep that ended past the run's start, is launched again through the
   wake gate. It shares the counter of decision 10 of the restart spec (`restarts`), so a run is
   launched again once, whichever of the two cut it. A project run gets a new hidden card and session.
   The old session is retired as any ended run.
9. **Two new run reasons in core.**
   - `asleep` — not a failure. Set on a run the gate held back whose occurrence fell inside the
     sleep. It stays on a `done` run, and a failure replaces it. The slip shows «після пробудження ·
     комп’ютер спав о <час>» instead of «із запізненням · за розкладом: <час>», and the run history
     shows «після пробудження». The card asked for «запущено о 10:13» as well. A slip carries no start
     time, and a new column was not worth it: the slip's own time and the run history show it.
   - `offline` — the tries ran out: «Не виконано: не було зв’язку з хмарою — комп’ютер спав або
     мережа не працювала, і повторні спроби не допомогли». The raw error stays in the run's
     `detail`.
   No database change: both are values of the existing `reason` text column.
10. **Not done: a «чекає пробудження Mac» row state.** No acceptance criterion asks for it, and the
    gate stays closed for one to two minutes after a wake.

## Changes

- **core** `schedules.ts`: `ScheduleRunReason` gains `asleep` and `offline`.
- **api**
  - `schedules/wake-gate.ts` (new): `WakeGate` (beat, suspend, resume, `open`, `sleptThrough`,
    `sleptSince`) and the power-event plumbing (`PowerSource`, `setPowerSource`, `onPowerEvent`,
    `emitPowerEvent`).
  - `main.ts`: `bootstrap({ power })`; `PowerEvent` / `PowerSource` exported.
  - `schedules/schedule.service.ts`: the beat feeds the gate before each tick; the tick skips agent
    tasks while it is closed and starts the launches side by side; `bounded()` times out
    `createTask` / `claimTaskForLaunch`; `retryLater` / `pending` / `relaunch` for transient errors
    and for children a sleep killed; `asleep` on held-back runs; `offline` when the tries run out.
- **desktop** `src-electron/electron-main.ts`: `power` subscribes the api to `powerMonitor`
  `suspend` / `resume`.
- **ui**: `lib/schedules.ts` (the two reasons), `ScheduleSlipCard.vue` / `ScheduleSlipView.vue`
  (the «після пробудження» mark and «комп’ютер спав о …»), `ScheduleTaskView.vue` (the history
  mark), i18n `uk` / `en` (`cuk.schedule.reason.asleep|offline`,
  `cuk.notifications.slip.afterWake|sleptAt`).

## Verification

- `apps/api`: `npx vitest run test/schedules.spec.ts --maxWorkers=4` passes 44 of 44. The seven new
  tests fail against the old `schedule.service.ts` (with only that file stashed) and pass with the
  change:
  - a hung launch holds no other task;
  - retries after 1 and 2 min, then the launch goes through;
  - the tries run out and the run fails as `offline` with a worded slip;
  - the 30 s timeout, with the card filed late deleted;
  - a dark wake holds the run until a settled beat and an answering cloud, and it then runs as a
    catch-up with `asleep`;
  - `suspend` / `resume` hold a run through a short sleep;
  - a child that died across a sleep gets one more session, and only one.
- `apps/api`: `tsc --noEmit` is clean. `apps/ui`: `vue-tsc --noEmit` is clean (with
  `@kermanych/api` built), and `test/i18n-completeness.spec.ts`, `test/notification-center.spec.ts`
  and `test/schedules.spec.ts` pass (34 tests).
- Not verified:
  - the slip and history marks were not viewed in the running app (no test account to sign in);
  - nothing ran on a real sleeping Mac or Linux machine, so the dark-wake timing is the
    `pmset -g log` record of 10.12 and 12.12, replayed with fake timers;
  - Electron's `resume` firing in a dark wake is read from Chromium's source, not observed.

## Documentation impact

`docs/specs/2026-11-06-scheduled-tasks.md`: decision 4's sleep note, «Keep-awake» and the tick's
implementation line now point here.
