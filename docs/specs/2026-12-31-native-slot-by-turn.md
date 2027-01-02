# A native session holds an agent slot for its turn, not for its terminal

- **Date:** 2026-12-31
- **Branch:** `feature/native-session-turn-slot-release`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

A native session (the TUI of Claude Code, Codex or omp in a terminal) stops holding an agent slot for
as long as its terminal lives. On a profile with two slots, two forgotten TUIs blocked every launch,
and only the operator could stop them by hand.

## Context (before the change)

- `SupervisorService.turnRunning` answered «the TUI is alive» for a native session, and `holdsSlot`
  and `slotCounts` stood on it.
- `NativeSessionService` knew the turn's real state from the harness's hooks (`Run.status`).
- The idle stop (`reapIdleChildren`), the resident cap (`capResident`) and archiving saw managed
  children only.
- «Продовжити» of a live TUI, a message to it and its restart never waited for a slot, because a live
  TUI held one by definition.

## Decisions

Given by the task: 1–6.

1. **The slot follows the hooks.** A native session holds one while its status is `queued`, `thinking`,
   `tool` or `waiting_input`, and while it starts. A turn's end moves the queue, as a managed one's does.
   Codex ends some turns with no hook: the session stays busy and keeps the slot until the next prompt.
   One slot too many beats a limit exceeded.
2. **A turn the operator starts by hand in a TUI is neither stopped nor queued.** It counts as a taken
   slot, so the limit is exceeded by one for as long as it runs, and later launches wait.
3. **The resident cap counts TUIs at rest** beside managed children: the longest idle goes first, never
   one mid-turn, never the most recently active. Nor one whose terminal a window shows: it may hold
   text typed and not sent. Such TUIs are not counted, so the cap may be exceeded by as many, on
   purpose. (Changed by `2027-01-02-native-startup-readiness.md`: at first the exception for an open
   terminal was the idle stop's alone.)
4. **An hour of rest stops a TUI** (`NATIVE_IDLE_TTL_MS`): no turn, no input and no output, and no
   window attached to its terminal. The api knows the last one from the socket rooms of the `/terminal`
   gateway.
5. **Archiving stops the TUI**, as it stops a managed child.
6. **The row keeps its status** after 3–5, and the log shows «Продовжити».

Taken while building:

7. **The idle stop needs two ticks in a row past the limit.** After the machine sleeps, the timer can
   fire before the window's socket is back, and an open terminal then looks closed.
8. **A message that waited for a slot goes in after a turn started by hand in the same TUI.** Before,
   such a session never waited, because its TUI held a slot. Without this rule the replayed message met
   `native_busy` with nobody left to tell, and was lost. It is dropped, with a warning in the api's log,
   when the harness exits during that turn. The slot queue itself is untouched: another task changes it.
9. **A native session counts for the slots while it waits**, unlike a managed one: the turn started by
   hand beside its waiting message is real work.
10. **A prompt or «Продовжити» that comes while a TUI is being stopped waits for its exit** and starts it
    again. Before, the prompt went into the dying terminal.
11. **The cap is checked after a native turn's history was read**, not at the turn's end: claude and
    codex still write their files then.
12. **`conflict` survives a stop at rest and «Продовжити»**: the merge is still to finish.

### Every use of `turnRunning`

It now means «a turn runs» for a native session too. Each caller, by what it needs:

| Caller | Native session |
|---|---|
| `holdsSlot` (`slotCounts`, `withSlot`) | the turn — the point of this task |
| `autoCloseHold` (through `holdsSlot`) | the turn: a merged session whose TUI rests is now closed; a TUI used to keep it open |
| `fixPrConflict` («Виправити») | the turn: it refused with «агент зараз працює» while the TUI only rested |
| `continueStopped` | no difference: a row reads `stopped` only with no TUI |
| `deliver` | no difference: a native prompt has one way in |
| `capResident`, over `this.map` | managed only |
| `tellKilled`, `endKeptStep`, `endMinionRun`, `minionTimeCap`, `minionRunning` | never native |
| `restoreSynergy`, `implementSynergy`, `pushSynergy`, `addSessionRepo` | never native |
| `fixInvestigation`, `fileInvestigationFinding`, `askPortGuideFix` | never native |

«The TUI is alive» stays where it is meant: `stopSession` (`isRunning`), `slotCandidates` and
`rowsInPlay` (`runningIds`). `resume` asks it now too: opening a TUI that runs needs no slot.

## Changes

- **api, `native-session.service.ts`:** `inTurn`, `atRest`, `residents`; `stop(id, { keepStatus })`;
  `start` and `send` during a stop; `markConflict` and the found PR also reach a row whose TUI has
  just been stopped.
- **api, `terminal.service.ts`:** `lastActivity`, `viewed` (set by `terminal.gateway.ts`).
- **api, `supervisor.service.ts`:** `turnRunning`, `slotCounts`, `capResident`, `reapIdleNative`,
  `resume`, `deliver`, `setArchived`.
- **ui:** the resident cap's label and note in «Ресурси машини» no longer speak of omp only.

An `error` keeps its status too, but its text goes with the TUI, as after a restart of the app.

## Verification

- **api:** the 75 spec files that use `SupervisorService`, `native-session` and `terminal`
  (`--maxWorkers=4`): 77 files, 1067 passed. New: `supervisor.native-slots.spec.ts` (the real
  `NativeSessionService` over a fake pty, driven by hooks), and cases in `native-session`, `terminal`
  (the real gateway and a real shell) and `pr-conflict-fix`. The old test «archiving a native agent
  leaves its harness running» is gone with that rule.
- **ui:** `machine-resources`, `i18n` and `native-session` specs: 111 passed. Typecheck of api and ui: clean.
- **Real omp 19.9.1 and Claude Code 2.1.285** under a real `SupervisorService`, `TerminalService` and
  hook endpoint, limit 2 (a throwaway spec, deleted): both TUIs at rest gave `running: 0`, and a third,
  managed session started at once. With a turn in both TUIs a fourth launch waited, and it started when a
  turn ended. The idle stop, called with a clock 61 minutes ahead, stopped both TUIs; the rows stayed
  `done` and their transcripts were read from the harness's files. «Продовжити» started both again, and
  archiving stopped them.
- **A resting TUI is silent:** omp printed nothing for the 60 s measured, Claude Code nothing in the last
  260 s of 280.
- **Not verified:** Codex (not installed here); a real hour of rest; a real sleep of the machine; the
  desktop window (the preview needs a signed-in user), so the log tab after an idle stop and the new label
  in «Ресурси машини» were not looked at.

## Documentation impact

`kermanych/README.md`: idle children, archiving, «Ресурси машини» (slots, resident processes, the
table), «Native sessions». Pointers in `2026-10-05-native-sessions.md`,
`2026-10-21-machine-resource-profile.md` and `2026-12-17-performance-16gb.md`.
