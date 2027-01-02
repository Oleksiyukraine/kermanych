# A queued message is not lost when it fails, and the api notices a hung turn

- **Date:** 2026-12-31
- **Branch:** `feature/queued-prompt-failure-stall-watchdog`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

1. An operator's message that waited for an agent slot does not vanish when its delivery fails.
2. The api notices a turn that hangs and tells the operator, with no session window open and on the phone.

## Context (before the change)

### The queue

`SupervisorService.unpark` took the text off the row and out of the log, then `runWaiter` replayed the
parked calls; a failure was only a `console.warn`. Its comment said that the replayed call had already put
its own error state on the session. Checked for each place that parks a call:

| Parked by | On a failure, before |
| --- | --- |
| `withSlot` / `park`: a message, managed | `error` when the child was spawned and died (`doResume`). When the wake was refused before a child existed (project not bound, branch of an in-place agent not checked out, worktree retired) the row kept its old status. The text was gone in both cases |
| the same: a message to, or «Продовжити» of, a native session | `NativeSessionService.start` throws and leaves the row as it was |
| the same: a «Тестувальник» run | the row was removed: the run disappeared without a word |
| `launch`, `implementSynergy` (also behind a worktree setup) | `error` (`deferredLaunch`), the reason in the console only |
| `restoreSlotQueue` | a launch refused before `deferredLaunch` (project not bound) stayed `queued` for good: its `pendingPrompt` was already cleared. A tester run disappeared |
| `resumeCutTurns` | refused before a child existed, the row kept `thinking` or `tool` with no process and no mark of a cut turn |

So the comment was true for a launch and for a wake that got as far as a child, and false for the rest.

### What omp does

omp 19.9.1, `--mode rpc`, a local server as the provider, `get_state` every 2 s, 430 s per run:

| Case | Events | `get_state` |
| --- | --- | --- |
| `bash` with `sleep 400` | `tool_execution_start`, one `tool_execution_update` at once, then nothing until 60.3 s. At 60 s omp moves the command to the background: `tool_execution_end`, the model answers, `agent_end` with `isTerminal: false`. Then nothing until 401 s, when the command ended and the agent woke | `isStreaming: true` to 60 s, `false` from 62 s |
| The provider accepts the request and never answers | nothing after `message_end` of the user's message, for all 430 s | `isStreaming: true` throughout |
| The stream breaks off after some text, the connection open | the text at 45 s, nothing for 300 s, then omp's own error «stream stalled» and a new attempt | `isStreaming: true` throughout |

The task said that the api's clock counts the agent's own events only. The code also moved it on every poll
that reported `isStreaming`, so:

- a provider that hung **never** aged the clock: the 60 s banner could not appear for the case it was made for;
- a command past a minute **did** look like a stall, since omp was then idle and waiting for its background job.

## Decisions

### Undelivered messages

1. **`Session.undelivered`** (`{ text, at, reason, images?, launch? }`), a column of its own, written by a targeted
   setter. Not `pendingPrompt`: that one means «queued» everywhere and is replayed by a start.
2. **The operator's own row stays in the log**, marked «не доставлено», the reason under it, at the time it was
   sent. It is synthesised where the log is built, like the note about a cut turn.
3. **«Надіслати ще раз» in the api, not the text back in the composer.** For a send that fails at once the product
   puts the text back in the composer, and that stays. Here the composer is no substitute: a native session has
   none, and an agent's opening prompt sent as a plain message would lose what a launch adds (the role's
   instruction, the task's documents, the terms of a «Доручення»). The original calls are kept in memory, so a
   resend repeats them whole, images included; after a restart one is rebuilt from the text (`launch` says as what).
   «Прибрати» is there because a message nobody needs any more would otherwise stay for ever.
4. **The message stays on the row until it is through**, so the operator sees it during the attempt, and a quit in
   between loses nothing and sends nothing.
5. **A text in the queue leaves the row only when its call is through** (`runJobs`), not when the slot is
   granted. An app that quits or crashes during the wake sends it after the next start: it has not failed.
6. **After a failure the operator's later messages are held back with the failed one.** Before, the next one was
   tried too, and an agent whose launch had failed would start on a follow-up without its task.
7. **One place settles a failed call** (`replayFailed`): `error` with the reason, an interrupted turn marked as
   unfinished, an unattended run ended as failed. `deferredLaunch` and the catch in `continueCutTurn` are gone. A
   session with a live process keeps its status. A scheduled run's prompt is not kept: the run is retired.
8. **A «Тестувальник» run that waited and did not start keeps its row** at `error`, since nobody awaits the start.
   One that fails at once is removed as before: the operator gets the error in the answer.

### The watchdog

9. **One definition of silence**, `silentMs` in `packages/core/src/status.ts`, over one clock, `lastEventAt`.
   `STALL_BANNER_MS` (60 s) and `STALL_NOTIFY_MS` (5 min) are both there.
10. **The clock moves on the agent's events, and while omp is busy with what gives no events:** a tool that runs
    (counted by its calls, not by the status, which reads `thinking` once the first of two parallel tools ends), a
    compaction, a background job with no run active (`hasPendingAsyncWork`), a wait announced by
    `auto_retry_start`. `isStreaming` no longer moves it. It needs omp's answer: a child that stops answering in
    the middle of a tool does age.
11. **`Session.stalled`, live only, no new status.** Set once per stall by a 15 s tick; the update that carries it is
    what the desktop and the phone notify on. Gone with the next event or the end of the turn.
12. **The computer's sleep is not silence:** a gap of over a minute between ticks starts the clock over.
13. **It counts as a failure where the operator is told of one** (`turnFailed`'s surfaces): the red dot, the top of
    «Агенти», the Dock, the phone's order.
14. **Announced for tracked sessions and «Тестування» runs.** The phone does not list the latter, so its push opens
    the list. A «Дослідження» and a «Синергія» prototype announce nothing today and still do not.

Rejected: a restart by Kermanych (given by the task); a limit on a tool's own time (a test suite may run for an hour).

## Changes

- **core:** `status.ts` (`silentMs`, `looksStalled`, the two thresholds), `Session.undelivered`, `Session.stalled`,
  `user_text.undelivered`, notice codes `message_undelivered` and `message_undelivered_images`,
  `RemotePush.kind` `stalled` with `unlisted`, `RemoteSession.stalled`, `remotePushKind` takes the previous session.
- **api:** `supervisor.service.ts` (`runJobs`, `replayFailed`, `restAtError`, `resendUndelivered`,
  `discardUndelivered`, `stallTick`, the clock in `refreshState`), column `sessions.undelivered`,
  `POST /sessions/:id/undelivered/resend` and `/discard`, `remote.service.ts`, `remote-feed.ts`. A pull request
  merged meanwhile does not close a session with an undelivered message (`waiting`).
- **ui:** `KUndelivered`, the mark in `KRequestBlock`, «завис» in the cards, the agent map and the status line, the
  notification and the toast, both catalogs, samples in `#/kit`.
- **phone:** the word, the dot, the order, the push texts.

## Verification

**Real omp 19.9.1** under a real `SupervisorService`, a local server as the provider, a mocked `WorktreeService`
(a throwaway spec, deleted):

- `sleep 400` in `bash`: never marked in 430 s; the clock's largest silence was 1 s, the time in the background
  included.
- A request the provider never answers: marked once, 315 s after the start, and still marked at 426 s. (The server saw
  omp drop the first request after 45 s and repeat it, with no event.)
- A message with an image waiting for a slot, `omp` gone from `PATH` when its turn came: `error`, «spawn omp ENOENT»,
  the message in the log under the saved conversation. With `PATH` back, «Надіслати ще раз» delivered it, image
  included, and the turn ended.

**Preview:** «Надіслати ще раз» (spins, the mark stays, a failure is a toast) and «Прибрати» against the running api, on a seeded session
whose folder does not exist. The seed's own launch failed the same way at the start and showed as undelivered. The
card «завис» and the native session's block were seen with the state put into the window's store by hand.

**Tests:** core 826, phone 40, ui 1635 passed. api: the 117 spec files that touch the supervisor, the registry or the
phone, 1602 of 1603 passed; the one failure and two in an earlier run were tests that ran while the Mac slept
(`pmset -g log`), and their files pass on their own. Typecheck of api, ui and remote: clean. New:
`supervisor.undelivered.spec.ts` (each kind of parked call), the watchdog in `supervisor.stall.spec.ts`,
`stalled-undelivered.spec.ts` (ui). The old assertion that `isStreaming` keeps the clock fresh is replaced.

**Not verified:** a push on a real phone, a system pop-up and a Dock bounce (tests only); a real provider's outage;
compaction and a retry's wait on real omp (from its documented events; the wait has a test with a driven child); a
real «Посіпака», «Розклад» or «Тестування» run that hangs; the computer's sleep (test with a moved clock).

## Documentation impact

`kermanych/README.md`: «Machine resources» (an undelivered message), a new «Stalled turns», «Interrupted turns», the
sidebar marks, the pop-ups, the status line, the phone's notifications.
