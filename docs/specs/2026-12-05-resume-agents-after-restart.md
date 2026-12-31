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

The operator asked for the agent's own proposal rather than an interview and approved it on
2026-12-05. Decisions 2, 3, 7, 8, 9 and 10 were then refined while implementing; each says what
changed and why.

1. **Scope: step 1 only.** This task makes a cut turn continue after the start. Step 2 — a
   background owner of the omp children so a quit or an update does not cut the turn at all — is a
   separate deep analysis (finding `954d8a8d`): it moves the MCP bridge (api port + in-memory token,
   `browser-mcp.service.ts:864`), the `ask_decisions` host tool (child stdio), native ptys and the child
   ledger out of the Electron main process, and needs a protocol stable across app versions. Step 1 is
   needed either way: a reboot or a crash kills such a host too, which is why Orca has both.
   The finding's last acceptance criterion (an update no longer stops agents) therefore moves to
   `954d8a8d`; here the banner only stops promising a loss (decision 11).
2. **Detection: a turn marker, `sessions.turn_open_at`** (ISO, targeted column like `pending_prompt`).
   Set by the first frame in which omp reports the turn running (`thinking` / `tool`, in
   `onRpcEvent`), cleared when the turn ends in any way the app did not cause: the terminal
   `agent_end` (any settle, `paused_limit` included), the operator's ■, a child that died while the
   app was not quitting (`error`), finish / delete / retire. A quit leaves it (`destroyed`) — even
   when omp closes the turn with an `agent_end` on its way down — and so does a crash or `kill -9`:
   the row was written before. At start, a row with the marker is a cut turn. A «Посіпака» run held
   between two of its turns keeps the marker until it comes to rest: a restart there cuts the run
   just the same.
   *Changed while implementing:* the proposal set the marker when Kermanych hands omp the prompt.
   Every prompt path (launch, fork, tester, deliver, steer) would have needed its own write and its
   own undo on a failed send; omp's own status has one place and cannot mark a turn that never
   started. A native row is marked only as the app goes down or finds it after a crash
   (`NativeSessionService.onModuleDestroy` / `onModuleInit`), from the status its hooks last wrote.
   *Rejected:* parsing the tail of the omp session file (what the log analysis did) — a heuristic
   that cannot tell a pending `ask_decisions` from a finished exchange and does not cover native
   harnesses; persisting `thinking` / `tool` as the row status — every `done`/active consumer (cloud
   status, analytics, `merge()`) would read a dead session as running whenever the switch is off.
   *Accepted gaps:* turns started by a build without the marker (the restart that installs this
   version) are not detected, once; nor is a turn cut in the moment between the prompt's write and
   omp's first frame of it.
3. **Which sessions:** every session with the marker whose conversation is saved — managed agents
   («Посіпака», «Розклад», «Тестувальник», «Синергія» included), «Керманич» chats, discussion / review
   forks — and native sessions (Claude Code, Codex, native omp); a native one is relaunched with
   `start(session, { prompt, resume: true })`, visible in its terminal as after «Продовжити».
   *Changed while implementing — not continued, the marker just dropped:* a «Тестування» run
   (`testRun`: `TestingService` already ends it as «Kermanych restarted during the run» and its
   preview is gone), a row of the removed managed claude-code backend, a hidden or merged session,
   and a row with no saved conversation to reload. A launch cut before omp saved its session file
   is still `queued` without a handle, and `restoreSlotQueue` starts it again from its task, as before.
4. **The continue is Kermanych's own prompt** (`RESTART_RESUME_PROMPT`, core
   `restart-resume.ts`), sent through `deliverNow(…, fromOperator: false, { notice })`: not the
   operator's message (no triggers or helpers; a minion or scheduled run stays unattended). Text:
   «Kermanych, the app that runs this session, was restarted while you were working, and your turn
   was cut off. The last tool call may not have finished, and anything you had running (a command, a
   dev server, a question to the operator) is gone. Check the state you left the work in, then
   continue from where you stopped. If nothing was left to do, say so in one line.» A session that
   was waiting on `ask_decisions` thus asks again.
   *Changed on 2026-12-16* (`2026-12-16-persist-decision-questionnaire.md`): a turn that waited on
   an `ask_decisions` form or a `hand_to_operator` step whose command had not run is not continued;
   the form or step is shown again and the operator's answer goes on with the turn.
5. **When:** right after the start, once the api listens (the same hook `restoreSlotQueue` uses, so
   every service has had its say about the run a turn belonged to), in the order the turns were
   opened (`turn_open_at`). They go through the slot queue, parked ahead of the restored waiting
   launches — they held slots before the restart — with the existing rule that a scheduled run
   yields to operator sessions. ■ on a session waiting for its continue unparks it and clears the
   marker. *Rejected:* asking first («Продовжити N сесій?») — unattended runs at night would wait
   for a click; a delay with a cancel button — the operator already has ■ and the switch.
6. **At most 3 automatic continues in a row** (`RESTART_RESUME_MAX`, counter
   `sessions.restart_resumes`). Reset to 0 when a turn ends by itself (terminal `agent_end`) or the
   operator writes to the session. The 4th cut in a row is not continued (decision 8). The finding
   proposed «once»; under `pnpm dev:app`, which restarts every 10–15 min, a long turn would then be
   dropped at its second cut. Three still stops a loop where the continue itself crashes the app.
7. **What the operator sees.** While the continue waits for a slot: `queued` with «чекає на слот»,
   as any parked message. When it goes out, the log shows Kermanych's prompt and, under it, a notice
   (code `restart_resumed`): «Керманич перезапустився посеред ходу — продовжив роботу (N з 3
   автопродовжень)». Under the prompt, not above it: the log folds every turn but the last, and a
   notice above would sit at the end of the folded one (seen in the live check; the same order now
   holds for the notice of a continue after the plan's usage limit, which shares `deliverNow`). The
   card goes back to active with the turn. A reloaded history shows the continue prompt as a
   message, as `LIMIT_RESUME_PROMPT` does.
8. **Not continued** (switch off, or the cap of decision 6): the row rests at `stopped`, never `done`,
   and the marker is cleared. `doResume` rests a row that still has the marker at `stopped` too, so
   opening a cut session never reads it as finished (finding's acceptance criterion 2). The reason
   is kept on the row (`sessions.restart_hold`: `setting` / `cap`) and shown as a notice where the
   log is built (since 2026-12-31 `restart_hold` also holds reasons that are no restart of the app:
   `2026-12-31-keep-interrupted-status-on-resume.md`) — after a wake's rehydrate, after a native session's history — (`restart_cut_off` /
   `restart_cut_cap`): «перезапуск Керманича обірвав цей хід · автопродовження вимкнено в
   Налаштуваннях — напишіть агенту або натисніть «Продовжити»» / «… · це вже 3 автопродовження
   поспіль — …». The next message delivered to the session, or the status line's «Продовжити»,
   clears it.
   *Changed after release:* «Продовжити» of a managed `stopped` session used to call the wake
   (`POST /sessions/:id/resume`), which only rehydrates the log — on a session already open the
   button spun for a second and did nothing. It now calls `POST /sessions/:id/continue`
   (`SupervisorService.continueStopped`): the operator's action, so both continue counters go to 0,
   and Kermanych's own prompt goes out through `sendAsKermanych` with the notice
   `session_continued` — `RESTART_RESUME_PROMPT` when the row has a `restartHold`, else
   `STOPPED_RESUME_PROMPT` (a session the operator stopped with ■). A native session still only
   starts its harness on the saved conversation. Refused unless the row is `stopped`.
   *Changed while implementing:* the proposal appended the notice once in `doResume`; a notice kept
   only in memory would be gone after the next wake, and a native session has no `doResume`.
   `stopped` is an existing status (cloud `task_status` has it), so no migration. The reaper now
   also takes the idle child of a `stopped` session: opened to read why it stopped, it would
   otherwise keep its omp process.
9. **«Посіпака» keeps its phase.** The durable part of `MinionRun` — `phase`, `verdict`, `attended`,
   `docsSent`, `capped`, `takeover`, and the time cap's and grace timer's deadlines — is saved on
   every change in `sessions.run_state` (JSON, `supervisor/run-state.ts`). After the start the run is
   rebuilt from it (`restoreRuns`) instead of `{ phase: "work", attended: true }`, and the cap and
   grace timers get what was left at the session's last activity before the cut
   (`deadline − last_activity_at`), frozen until the continue is delivered: the clock stands still
   while Kermanych is closed, as it does in a usage-limit pause. The continue then ends the phase's
   turn, and `onMinionTurnEnd` handles it as usual (a verdict reported before the cut is still
   consumed). Switch off or cap: the run ends the way the operator's stop ends it (`stopped`,
   counted neither way). *Changed while implementing:* one opaque `run_state` column for both
   unattended kinds instead of `sessions.minion_run` plus `schedule_runs.cap_deadline`.
10. **«Розклад».**
    - *A run in a project:* `recoverInterrupted` no longer fails a `running` run whose session goes
      on by itself — the supervisor says so (`scheduledRunGoesOn`): the restart cut its turn and
      Kermanych continues it, or its launch still waits for a slot, or the plan's usage limit paused
      it and its continue is due. The supervisor puts the run back in flight (`restoreRuns`:
      unattended, behind the operator in the slot queue) with what was left of the 2-hour cap
      (`run_state`). The run then ends like any run. If a newer occurrence of the task is already
      due to fire, the run ends `skipped` with the new reason `app_restart` («Пропущено: Керманич
      перезапускався під час запуску, а вже настав час наступного.»), is retired, and that
      occurrence runs fresh, mirroring the usage-limit rule.
    - *A run without a project* (one-shot child on the chat pool, read-only tools and web search, no
      session file worth continuing): it runs again from the start, once (`schedule_runs.restarts`),
      under the same run row, unless a newer occurrence is already due (then `skipped` /
      `app_restart`).
    - Switch off, the session already continued 3 times, or a second cut of a one-shot run: failed
      as before.
    - *Changed while implementing:* no `adoptScheduledRun` and no `schedule_runs.cap_deadline` — the
      scheduler asks, the supervisor rebuilds from the row. Keeping a run whose launch was parked or
      which the limit paused is beyond the approved text: both were failed at every restart before,
      although their sessions were about to go on.
    - *Accepted gap:* a project run cut during its launch, before the run row names its session,
      fails as before.
11. **The update banner.** With the switch on, the confirm reads «Зараз працюють агенти: {count}.
    Перезапуск перерве їхні ходи, а після оновлення Керманич сам продовжить їхню роботу.» With it
    off (or when the api does not answer), the current text. The banner reads the switch from the
    api when «Перезапустити» is pressed.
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
  the row `error` as today and the marker is cleared; nothing retries; a minion or scheduled run in
  flight has failed.
- A cut «Тестувальник» run: its preview died with the app; the agent restarts it through
  `preview_start` as part of «check the state».
- Many cut sessions with no slot limit (the resource profile declined): they all wake at once, as
  they were all running before the restart.
- The app quits again while a continue is being delivered: the marker stays and the next start
  tries again; the count grows only once the prompt is in.
- A command the cut turn was running: on a quit omp aborts the tool call and the command with it
  (seen with a `sleep`); after a `kill -9` of the app a detached command may outlive it — the
  prompt tells the agent to check the state first.

## Evidence gathered before implementing

omp 19.4.4, a haiku session driven over RPC by hand: a turn opens with `agent_start`; on stdin EOF
in the middle of a tool call omp writes an aborted tool result and `message_end` with
`stopReason: "aborted"`, and no `agent_end` before it exits; after that cut, and after a `SIGKILL`
that leaves a dangling tool call in the file, `switch_session` + a plain `prompt` continues the
conversation. omp also has an RPC `resume` and `--restore`; a plain prompt works on every version
and for every harness, so they are not used.

## Changes

- **core:** `restart-resume.ts` (`RESTART_RESUME_PROMPT`, `RESTART_RESUME_MAX`, `RestartHold`);
  `Session.turnOpenAt`, `restartResumes`, `restartHold`; `RestartResumeSettings`;
  `ScheduleRunReason` + `app_restart`; notice codes `restart_resumed`, `restart_cut_off`,
  `restart_cut_cap`.
- **api:**
  - `registry.service.ts`: columns `sessions.turn_open_at`, `restart_resumes`, `restart_hold`,
    `run_state` and `schedule_runs.restarts` with targeted setters; table `restart_resume_settings`.
  - `supervisor/run-state.ts` (new): the stored shape of an unattended run and its tolerant reader.
  - `supervisor.service.ts`: marker set / clear (`closeTurn`); `restoreRuns` before
    `restoreSlotQueue`, `resumeCutTurns` once the api listens; `cutTurnOf`, `continueCutTurn`,
    `holdCutTurn`, `restartCutNotice`, `scheduledRunGoesOn`; cut waiters first in the slot queue;
    `doResume` rests a cut row at `stopped`; minion and scheduled runs saved on every change; the
    counter reset on a self-ended turn and an operator message; the reaper takes `stopped` children;
    `deliverNow` puts its notice under the message.
  - `native-session.service.ts`: the marker at quit and after a crash.
  - `schedule.service.ts`: `recoverInterrupted` keeps / reruns / skips.
  - `GET` / `PUT /api/account/restart-resume`.
- **ui:** the switch in Settings → «ШІ-провайдер» (`useLoadPhase` + `useOptimisticValue`, as its
  neighbours); the banner text (`useAsyncAction`); notices and the schedule reason in both catalogs.
- **remote:** nothing — it shows no notice texts or schedule reasons of its own.

## Verification

Run on 2026-12-06, after the last code change unless said otherwise.

- `pnpm --filter '@kermanych/ui^...' build` (core, cloud, remote with `vue-tsc`, api `nest build`),
  `pnpm --filter @kermanych/api typecheck`, `pnpm --filter @kermanych/ui typecheck`: clean.
- api, whole suite (`vitest run --maxWorkers=4`): 156 files, 1709 tests passed, 4 skipped as before.
  New in it:
  - `supervisor.restart-resume.spec.ts` (17): the marker from the first frame to the turn's end,
    gone with ■ and a dead child, kept through a quit even when omp closes the turn; cut turns
    continued in the order they started, within the slots, ahead of a restored waiter, with the
    notice and the count; three continues in a row, then `stopped` with the cap notice until the
    operator writes; switch off → `stopped`, the wake does not write `done`; a parked operator
    message wins; nothing to continue with → the marker dropped; a failed wake is not retried; ■ on
    a parked continue; the reaper takes a `stopped` child; a native row gets the prompt through
    `NativeSessionService.send`; a «Посіпака» run back at its phase with its verdict, with what was
    left of its cap, and ended as stopped when the switch is off; the stored run state's reader.
  - `schedules.spec.ts` (+6): a cut project run continued unattended to `done` and retired; skipped
    as `app_restart` when the next occurrence is due, which then fires; with one slot the cut run
    first, then the run whose launch waited; a limit-paused run kept and continued after the reset;
    a one-shot run again once, failed at the second cut; switch off fails both kinds.
  - `native-session.spec.ts` (+2): the marker after a crash and at a quit, not for an idle harness.
  - `account.controller.spec.ts` (+1): the switch's default, write and refusal.
- core `vitest run`: 44 files, 581 tests passed. ui `i18n-completeness`, `i18n-plural`,
  `runtime-messages`, `schedules`, `settings`, `notification-center` specs: 92 passed. (core and ui
  were run before the last api-only change, the notice order in `deliverNow`.)
- Real omp 19.4.4 under two supervisors on one sqlite file (a throwaway spec, deleted): a haiku
  agent cut by `onModuleDestroy` inside `sleep 40 && echo finished > marker.txt` kept the marker;
  the second supervisor's start delivered the prompt with the notice (1 of 3); the agent found no
  `marker.txt`, ran the command again and answered; the row ended `done` with the marker and the
  count cleared.
- Live preview (the real Nest app, real omp, a seeded row pointed at a real conversation):
  - Settings → «ШІ-провайдер»: the switch renders on, a click saves (`PUT` 200, `GET` reads it
    back), a non-boolean `PUT` answers 400.
  - A message with a long `sleep`, `preview_start` with `restart` in the middle of the tool call:
    after the start the session went on by itself, the log showed the aborted tool call, the
    prompt, the notice «… (1 з 3 автопродовжень)» and the agent re-running the command; the turn
    ended `done` with the marker cleared.
  - Switch off, the same cut: the session rested «Зупинено» with «Продовжити» on its stage bar and
    the `restart_cut_off` notice in its log; a new message went in and cleared the reason.
- **Not verified live:** the update banner's confirm (it needs the desktop app with a downloaded
  update; typechecked only); the cap notice in the UI (covered by the spec and the catalog check);
  a native session, a «Посіпака» run and a «Розклад» run in the running app (covered by specs with
  a fake child); a crash (`kill -9`) of the packaged app.

## Documentation impact

`kermanych/README.md`: «Processes and disk housekeeping» (a cut turn continues after the start, not
«wakes on the next start»); a new subsection «Restart («Продовжити після перезапуску»)» beside «Plan
usage limit» (what continues, the cap, the switch, native sessions); the «Посіпака» and «Розклад»
sections (phase kept, `app_restart`).
