# Nothing is typed into a native TUI before it is ready, and the resident cap spares an open one

- **Date:** 2027-01-02
- **Branch:** `feature/native-session-readiness-resident-cap`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `713cd80e-00e9-4377-be6c-9cc720b696b1`. Follows `2026-12-31-native-slot-by-turn.md` (#510).

## Goal

1. A message does not land in a dialog the harness shows at its start (Claude Code: the folder's trust,
   new MCP servers), where its Enter answers the dialog, the text is lost and the session reads
   `queued`, holding an agent slot, until the operator steps in.
2. The resident cap does not stop a TUI whose terminal is open in a window: text typed there and not
   sent would be lost.

## Context (before the change)

- `NativeSessionService.doStart` put a session started without a prompt at rest (`done`) right after the
  pty's spawn. `send` looked at the status alone, pasted, and set `queued`.
- The harness's own signals were read for the session's id only: `SessionStart` of Claude Code, `session`
  of the omp extension (its `session_start`). Codex sends `SessionStart` with the first prompt
  (`2026-10-16-native-codex.md`), so it gives no signal before a turn.
- `capResident` took every resting TUI, whether viewed or not.

### Measured: from the pty's spawn to the signal

This machine (48 GB, other agents running), through the real `TerminalService`, 80×24:

| Harness | Folder | Seconds |
|---|---|---|
| Claude Code 2.1.285 | trusted, no `.mcp.json` | 0.45 0.44 0.43 0.41 0.42 |
| Claude Code 2.1.285 | trusted, `.mcp.json` with 3 servers, already enabled | 0.42 0.46 0.46 0.40 0.44 |
| omp 19.9.1 | no `.mcp.json` | 0.99 0.94 0.96 0.96 0.98 |
| omp 19.9.1 | `.mcp.json` with 3 servers | 0.95 3.42 0.95 0.94 |
| Claude Code | new folder, or servers not answered yet | no signal while the dialog stands (12 s and 5 × 30 s watched) |

The worst is 3.42 s, so 30 s leaves a factor of almost nine for a loaded or slower machine.

## Decisions

Given by the task: a dialog at the start is «the harness waits for a person», so `waiting_input` and no new
status; a message waits for readiness rather than being refused at once; Kermanych never answers the dialog.

1. **`Run.startup`: `starting` → `ready`, or `held` after `READY_TIMEOUT_MS` (30 s).** Codex is `ready` from
   its spawn: it has no signal to wait for, so a message into a dialog of codex is still possible.
2. **One clock, from the launch**, for a message and for `waiting_input` alike. A message sent at second 10
   waits at most 20 more; one sent to a session that is already `held` is refused at once. A clock per
   message would make everyone wait 30 s in front of a dialog that is known to stand there: the operator,
   the next one in the slot queue (the wait holds a slot), and the PR loop, which handles its sessions one
   after another.
3. **Any hook but `Notification` means ready**, not `SessionStart` alone. Each hook is a request of its own
   and they can arrive out of order; a notification can come from a dialog.
4. **A message to a session launched with a prompt and not ready yet is refused at once**
   (`native_starting`). Once ready it would be busy with its own prompt, so waiting could not help.
5. **A harness that exits at its dialog refuses the waiting message** and is not started again with it:
   «No, exit» and «Зупинити» were meant.
6. **A message sent while the launch is still being prepared waits** for it, where it met `native_busy`.
7. **The memory watchdog takes its baseline only once the harness is ready.** It took it at the second change
   of a session, and `waiting_input` at a dialog would now be that change: the MCP servers that start after
   the dialog would become candidates for a kill.
8. **The watchdog's own message (`typeRaw`) is not typed before readiness** either.
9. **The cap does not count a viewed TUI**, so it may be exceeded by the number of open terminals.

Rejected: `OMP_SKIP_SETUP=1` for omp (see below). It would take the sign-in screen out of the terminal, and
that is the operator's to answer.

### Known limit: omp's setup screen

omp sends `session_start` while its setup screen shows: at its first launch, and after an update that adds
steps. Seen with a config folder of its own: the message went into «Sign in to your providers». omp gives an
extension nothing to tell the two apart (`ctx.ui.composer` and its decorators behave the same under that
screen). So there the old failure stays. Reported as a finding.

### Every caller of `send`

`SupervisorService.deliverNative` is the only one. What reaches it, and what a `native_starting` does:

| Caller | On a refusal |
|---|---|
| The operator's message (`sendMessage`), the browser picks | a toast in the UI's language; the picks stay in the tray |
| «Пульт» (`remote-phone.ts`) | relayed as `failed` with the code as its reason, worded by the phone; the text stays in the composer |
| «Петля після ПР», a round | the comments stay unseen and the round is not counted; the next tick (2 min) tries again |
| «Передати агенту» of the loop | the error. Its controller dropped every code; now it passes them (`loopFailure`) |
| «Створити ПР», «Закоміти» | the error; the flags that read the turn's outcome are armed only after the send |
| «Вирішити автоматично» | the error, nothing changed |
| «Виправити» | the error, with the merge of the base already begun in the worktree; «Виправити» again carries it on |
| «Доповнити документацію», «Написати…», the live preview's and the worktree setup's «Доручити агенту» | the error, nothing changed |
| A «Тестувальник» run's result | the error; the run is already retired then, its verdicts are on the card |
| A message that waited for a slot (`runJobs`) | kept on the session as undelivered, with the reason and «Надіслати ще раз» (`2026-12-31-queued-prompt-failure-stall-watchdog.md`). Decision 8 of #510 holds: it still waits for a turn started by hand to end |
| «Надіслати ще раз» | it stays undelivered, with the new reason |
| The continue after a restart of the app (`continueCutTurn`) | not met: no TUI runs then, so the prompt goes on the command line |

Never native: a «Посіпака» or «Розклад» run, a «Доручення» result, the continue after the plan's limit,
«Ревізор»'s findings, a discussion's conclusion.

## Changes

- **core:** `ApiErrorCode` `native_starting`.
- **api:** `native-session.service.ts` (`Run.startup`, `holdStart`, `markReady`, `isReady`, `send`, `typeRaw`),
  `supervisor.service.ts` (`capResident`, `onNativeChange`), `pr-loop.controller.ts`.
- **ui, phone:** the refusal's words, uk and en.

The slot queue (`park`, `unpark`, `runWaiter`, `drainSlots`) is untouched.

## Verification

**Real harnesses** under a real `SupervisorService`, `TerminalService`, `NativeController` and hook endpoint, a
mocked `WorktreeService`, limit 2 (a throwaway script, deleted). Claude Code 2.1.285; omp updated itself from
19.9.1 to 19.9.2 on this machine during the work, so the measurements are of 19.9.1 and the later runs most
likely of 19.9.2:

| Case | Seen |
|---|---|
| Claude Code, new folder, message 3 s after the start | 4 s later the trust dialog is unchanged, status `done`. «Yes, I trust this folder» → the message goes in, the agent answers it |
| The same, «No, exit» | the message is refused, the session is `stopped`, nothing starts again |
| Claude Code, `.mcp.json` with 3 new servers | 30 s after the start the message is refused with `native_starting`; all three ticks still set, status `done`, 0 slots held. A second message is refused at once. After «Enable selected» a third one is delivered and answered |
| Claude Code, new folder, started with a prompt | `queued`, after 30 s `waiting_input`; trust given → `queued` → `thinking` → `done`, the prompt answered |
| A message right after «Продовжити», 3 in a row in one conversation | Claude Code and omp, with `.mcp.json` and without: 12 of 12 delivered at the signal and answered |
| omp started with a prompt, `.mcp.json` | answered, never `waiting_input`. omp showed no dialog for the file |
| omp, a config folder of its own | the setup screen took the message: the known limit above |

**Tests** (`--maxWorkers=4`): api, the 81 spec files that touch the supervisor, native sessions, the loop or the
phone: 1158 passed. core 826, phone 40, the ui's 40 files on texts and errors 357. Typecheck of api, ui and
phone: clean. New cases in `native-session.spec.ts` (nothing typed before readiness, delivery after it, the
refusal past the limit, `waiting_input` and back, order of hooks, an exit at the dialog, codex),
`supervisor.native-slots.spec.ts` (slots, an undelivered message, the cap with an open terminal),
`supervisor.slots.spec.ts` (the watchdog's baseline), `pr-loop.spec.ts` (the code passes the controller).

**Not verified:** codex (not installed here); the desktop window, so the toast and the pop-up of a session that
turns `waiting_input` were not looked at; the cap with a really open terminal and the phone's text (tests and
typecheck only); a start on a machine short of memory.

## Documentation impact

`kermanych/README.md`: «Machine resources» (resident processes), «Native sessions» (readiness, a resting
TUI). Decision 3 of `2026-12-31-native-slot-by-turn.md`; pointers in `2026-10-05-native-sessions.md` and
`2026-12-17-performance-16gb.md`.
