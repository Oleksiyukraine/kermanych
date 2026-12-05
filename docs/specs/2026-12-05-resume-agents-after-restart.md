# «Продовжити після перезапуску»: a turn the app's restart cut continues on its own

- **Date:** 2026-12-05
- **Branch:** `feature/resume-agents-after-restart`
- **Source:** finding `e18c54de` («Пропозиція фічі: «Робота крізь перезапуск»»), scheduled competitor
  analysis of 2026-12-04. Step 2 of that finding (agents survive the quit itself) is split off as
  finding `954d8a8d` (decision 1).

## Goal

Quitting, updating or crashing Kermanych kills every agent mid-turn, and nothing wakes them: the omp
logs (August – 4 December) show 84 turns cut in 71 sessions, 18 of them followed by the operator
typing «Продовжуй роботу» (median wait 37 min, up to 10.5 h), 45 never continued. `pnpm dev:app`
restarts the app every 10–15 minutes on top of that. Unattended runs have nobody to type it: a
«Розклад» run fails with «Kermanych was restarted during the run», a «Посіпака» run starts over at
`work`, attended.

The ask: after the app starts again, every session whose turn the restart cut gets one Kermanych
continue message and finishes its turn — the operator sees a notice in its log saying so; a
scheduled run and a minion run go on where they were; the operator can switch it off.

## Context (what the code does today)

- `before-quit` → `nest.close()` → `SupervisorService.onModuleDestroy` stops every omp child
  (`electron-main.ts:400-418`, `supervisor.service.ts:777-789`). With `destroyed` set, `wireLive`'s
  `onExit` leaves the row as it was.
- **The registry never holds `thinking` / `tool`.** Those live only on the in-memory `Live`;
  `registry.updateSession` writes a status only when a turn settles (`done`, `in_review`,
  `paused_limit`, …) or at launch (`queued`). A session cut on its first turn rests at `queued`, one cut
  on a later turn at `done` (checked on the live registry: this very session, mid-turn, reads `queued`).
  So the finding's «rows left in `thinking`/`tool`» cannot be detected — a marker is needed (decision 2).
- `restoreSlotQueue` (`supervisor.service.ts:1129`) replays only parked messages (`pending_prompt`)
  and `queued` launches that never had a child (`!ompSessionFile`). A cut turn is neither.
- `doResume` (`supervisor.service.ts:6110`) rests every woken session at `done` unless it was
  `in_review` / `paused_limit`.
- `MinionRun` is memory-only (`supervisor.service.ts:342-375`); `minionRun()` recreates a missing one
  as `{ phase: "work", attended: true }`.
- `ScheduleService.recoverInterrupted` (`schedule.service.ts:657`) fails every `running` run and
  retires its session. `scheduleRuns` (the supervisor's run map, which makes the session unattended
  and arms the 2-hour cap) is memory-only too.
- Native sessions: `NativeSessionService.onModuleDestroy` writes `stopped` for every running pty
  (`native-session.service.ts:476`); `onModuleInit` turns active native rows `stopped` after a crash.
  `start(session, { prompt, resume: true })` already relaunches a harness on its saved conversation
  with a prompt (`claude --resume <id> "…"`, `codex resume …`, `omp --resume <file> …`).
- «Пауза на ліміті» (`docs/specs/2026-12-03-usage-limit-pause.md`) is the pattern this reuses: a
  Kermanych prompt through `deliver` (slots, notice, not the operator's message), a consecutive
  counter capped at 3, a machine-local switch in Settings → «ШІ-провайдер».
- omp continues a session whose file ends on an unanswered tool call: the 18 «Продовжуй роботу»
  cases above are exactly that, resumed through `switch_session` + a prompt, and the agents went on.
- The update banner's confirm says «Перезапуск їх зупинить» (`apps/ui/src/i18n/uk/index.ts:1685`).

## Decisions

The operator asked for the agent's own proposal rather than an interview; every point below is the
agent's recommendation, to be corrected before implementation.

1. **Scope: step 1 only.** This task makes a cut turn continue after the start. Step 2 — a
   background owner of the omp children so a quit or an update does not cut the turn at all — is a
   separate deep analysis (finding `954d8a8d`): it moves the MCP bridge (api port + in-memory token,
   `browser-mcp.service.ts:864`), the `ask_decisions` host tool (child stdio), native ptys and the child
   ledger out of the Electron main process, and needs a protocol stable across app versions. Step 1 is
   needed either way: a reboot or a crash kills such a host too, which is why Orca has both.
   The finding's last acceptance criterion (an update no longer stops agents) therefore moves to
   `954d8a8d`; here the banner only stops promising a loss (decision 11).
2. **Detection: a turn marker, `sessions.turn_open_at`** (ISO, targeted column like `pending_prompt`).
   Set when Kermanych hands omp a turn — the opening prompt (`spawnLaunched`, `reviewSession`,
   `startTester`) and `deliverNow` — and for a native session when its hooks report the turn active.
   Cleared when the turn ends in any way the app did not cause: the terminal `agent_end` (any settle,
   `paused_limit` included), the operator's ■, a child that died while the app was not quitting
   (`error`), finish / delete / retire / archive. A quit leaves it (`destroyed`), and so does a
   crash or `kill -9` — the row was written before. At start, a row with the marker is a cut turn.
   *Rejected:* parsing the tail of the omp session file (what the log analysis did) — a heuristic
   that cannot tell a pending `ask_decisions` from a finished exchange and does not cover native
   harnesses; persisting `thinking` / `tool` as the row status — every `done`/active consumer (cloud
   status, analytics, `merge()`) would read a dead session as running whenever the switch is off.
   *Accepted gap:* turns started by a build without the marker (the restart that installs this
   version) are not detected, once.
3. **Which sessions:** every session with the marker — managed agents («Посіпака», «Розклад»,
   «Тестувальник», «Тестування», «Синергія» included), «Керманич» chats, discussion / review forks — and
   native sessions (Claude Code, Codex, native omp). The rule has no exceptions; a native one is relaunched with
   `start(session, { prompt, resume: true })`, visible in its terminal as after «Продовжити».
4. **The continue is Kermanych's own prompt** (`RESTART_RESUME_PROMPT`, core
   `restart-resume.ts`), sent through `deliver(…, fromOperator: false, { notice })`: not the
   operator's message (no triggers or helpers; a minion or scheduled run stays unattended). Text:
   «Kermanych was restarted while you were working, and your turn was cut off. The last tool call may
   not have finished, and whatever you had running (a command, a dev server, a question to the
   operator) is gone. Check the state of the working tree, then continue the work from where you
   stopped.» A session that was waiting on `ask_decisions` thus asks again.
5. **When:** right after the start, once the api listens (the same hook `restoreSlotQueue` uses), in
   the order the turns were opened (`turn_open_at`). They go through the slot queue, parked ahead of
   the restored waiting launches — they held slots before the restart — with the existing rule that a
   scheduled run yields to operator sessions. ■ on a session waiting for its continue unparks it and
   clears the marker. *Rejected:* asking first («Продовжити N сесій?») — unattended runs at night
   would wait for a click; a delay with a cancel button — the operator already has ■ and the switch.
6. **At most 3 automatic continues in a row** (`RESTART_RESUME_MAX`, counter
   `sessions.restart_resumes`). Reset to 0 when a turn ends by itself (terminal `agent_end`) or the
   operator writes to the session. The 4th cut in a row is not continued (decision 8). The finding
   proposed «once»; under `pnpm dev:app`, which restarts every 10–15 min, a long turn would then be
   dropped at its second cut. Three still stops a loop where the continue itself crashes the app.
7. **What the operator sees.** While the continue waits for a slot: `queued` with «чекає на слот»,
   as any parked message. When it goes out, the log gets a notice (code `restart_resumed`):
   «Керманич перезапустився посеред ходу — агент продовжує роботу (N з 3 поспіль).» The card goes
   back to active with the turn. A reloaded history shows the continue prompt as Kermanych's message,
   as `LIMIT_RESUME_PROMPT` does.
8. **Not continued** (switch off, or the cap of decision 6): the row rests at `stopped`, never `done`,
   and the marker is cleared. `doResume` rests a row that still had the marker at `stopped` too, so
   opening a cut session never reads it as finished (finding's acceptance criterion 2). When it is
   opened, the log gets a notice (`restart_cut_off` / `restart_cut_cap`): «Перезапуск Kermanych
   обірвав цей хід. Автопродовження вимкнено в налаштуваннях — напиши агенту, щоб продовжити.» /
   «…Автопродовжень після перезапуску вже було 3 поспіль — напиши агенту, щоб продовжити.» The
   notice is appended in `doResume`, after the rehydrate — the moment the log is actually read.
   `stopped` is an existing status (cloud `task_status` has it), so no migration.
9. **«Посіпака» keeps its phase.** The durable part of `MinionRun` — `phase`, `verdict`, `attended`,
   `docsSent`, `capped`, `takeover`, and the time cap's and grace timer's deadlines — is persisted on
   every change as `sessions.minion_run` (JSON). After the start the run is rebuilt from it instead
   of `{ phase: "work", attended: true }`, and the cap and grace timers are re-armed with what was
   left at the cut (`deadline − last_activity_at`): the clock stands still while Kermanych is closed,
   as it does in a usage-limit pause. The continue then ends the phase's turn, and `onMinionTurnEnd`
   handles it as usual (a verdict reported before the cut is still consumed). Switch off or cap: the run
   goes to `idle` with the reason, as a stop does today.
10. **«Розклад».**
    - *A run in a project:* `recoverInterrupted` no longer fails a `running` run whose session has
      the marker. It adopts it — `supervisor.adoptScheduledRun(sessionId, scheduleId, capLeftMs)`
      rebuilds the `scheduleRuns` entry, so the session wakes unattended, before the continue goes
      out — with what was left of the 2-hour cap at the cut (`schedule_runs.cap_deadline`, new column,
      minus the session's `last_activity_at`). The run then ends like any run. If the task's next
      occurrence came while the app was closed, the run ends `skipped` with a new reason
      `app_restart` («Пропущено: Kermanych перезапускався»), is retired, and the next occurrence runs
      fresh, mirroring the usage-limit rule.
    - *A run without a project* (one-shot child on the chat pool, read-only tools and web search, no
      session file worth continuing): it runs again from the start, once, under the same run row,
      unless the next occurrence has already come (then `skipped` / `app_restart`).
    - Switch off, or the session was already continued 3 times: failed as today.
11. **The update banner.** With the switch on, the confirm reads «Зараз працюють агенти: {count}.
    Перезапуск перерве їхні ходи, а після оновлення вони самі продовжать роботу.» With it off, the
    current text. The banner reads the switch from the api.
12. **A switch in Settings, on by default** («Налаштування → ШІ-провайдер → «Продовжити після
    перезапуску»», machine-local `restart_resume_settings`, `GET` / `PUT /api/account/restart-resume`
    `{ autoResume: boolean }`), beside «Пауза на ліміті». Read at the start, when the cut turns are
    collected.
13. **Unchanged:** the quit itself (children still stopped within 15 s), the child ledger sweep,
    the «Петля після ПР» flags (memory-only today; a continued loop turn is an ordinary Kermanych
    turn), the worktree-setup restart (`setup.restartInterrupted` runs before, and a continue waits
    for it like any delivery).
    *Rejected:* sending omp `abort` at quit so the session file ends on a clean aborted turn — the
    18 resumed cases show omp continues a dangling tool call, and an abort would settle the turn
    through `agent_end` during the quit and clear the marker.

## Edge cases

- A row with both the marker and a parked `pending_prompt`: the operator's parked message is the
  continue (it is replayed as today); no Kermanych prompt, the counter resets.
- The wake fails (worktree retired, project on another branch, omp signed out): `doResume` marks
  the row `error` as today and the marker is cleared; nothing retries.
- A cut «Тестувальник» / «Тестування» run: its preview died with the app; the agent restarts it
  through `preview_start` as part of «check the state».
- Many cut sessions with no slot limit (the resource profile declined): they all wake at once, as
  they were all running before the restart.

## Changes

- **core:** `restart-resume.ts` (`RESTART_RESUME_PROMPT`, `RESTART_RESUME_MAX`); `Session.turnOpenAt`,
  `Session.restartResumes`; `RestartResumeSettings`; `ScheduleRunReason` + `app_restart`; notice codes
  `restart_resumed`, `restart_cut_off`, `restart_cut_cap`.
- **api:**
  - `registry.service.ts`: columns `sessions.turn_open_at`, `sessions.restart_resumes`,
    `sessions.minion_run`, `schedule_runs.cap_deadline` with targeted setters; table
    `restart_resume_settings`.
  - `supervisor.service.ts`: marker set / clear; `resumeCutTurns()` after `restoreSlotQueue`;
    `doResume` rests a marked row at `stopped` with the notice; minion run persisted and rebuilt;
    `adoptScheduledRun`; the counter reset on a self-ended turn and an operator message.
  - `native-session.service.ts`: the marker from the hooks' status; `onModuleDestroy` /
    `onModuleInit` keep it.
  - `schedule.service.ts`: `recoverInterrupted` adopts / reruns / skips; `cap_deadline` written when
    the cap is armed.
  - `GET` / `PUT /api/account/restart-resume`.
- **ui:** the switch in Settings (with `useOptimisticValue`, as its neighbours); the banner text;
  notices and the schedule reason in both catalogs.
- **remote:** the schedule reason word, if the remote shows reasons.

## Verification

- `pnpm --filter @kermanych/core build`, `pnpm --filter @kermanych/api typecheck`,
  `pnpm --filter @kermanych/ui typecheck`.
- api `supervisor.restart-resume.spec.ts` (new): the marker is set on a prompt and cleared on
  `agent_end`, ■ and an error exit, and kept by a quit; a start with two marked rows continues both
  in `turn_open_at` order through the slots with the notice; the 4th cut in a row rests `stopped` with
  the cap notice; switch off rests `stopped` and the wake does not write `done`; an operator message
  resets the counter; a parked message wins over the continue; a minion run rebuilt at `docs` sends its
  continue there with the cap re-armed from what was left; a native row is started with
  `resume: true` and the prompt.
- api `schedules.spec.ts` (+): a project run cut mid-turn is adopted and finishes `done`; one whose
  next occurrence has passed is `skipped` / `app_restart` and retired; a one-shot run reruns once;
  switch off fails as before.
- Existing specs touching restart, resume, slots, minion, limit pause, native, schedules.
- Live: in the preview, start an agent on a long `sleep`-ing command, restart the api service
  (`preview_start` with `restart`), and see the session continue with the notice; switch off and
  repeat — the session rests «Зупинено» with the cut-off notice when opened.

## Documentation impact

`kermanych/README.md`: «Processes and disk housekeeping» (a cut turn continues after the start, not
«wakes on the next start»); a new subsection «Restart («Продовжити після перезапуску»)» beside «Plan
usage limit» (what continues, the cap, the switch, native sessions); the «Посіпака» and «Розклад»
sections (phase kept, `app_restart`).
