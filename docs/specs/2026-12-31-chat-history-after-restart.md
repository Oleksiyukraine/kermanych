# A chat keeps the thread after its assistant restarts

- **Date:** 2026-12-31
- **Branch:** `feature/restore-chat-history-after-restart`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

ЦУК and the Менеджмент assistant run in an `omp` child that stops after 15 minutes of silence. The
transcript stays on screen, so the next message went to a child that knew nothing of it, and nothing
said so. A new child now gets the conversation's last turns, and the transcript says it restarted.

## Context (before the change)

- `RpcChatPool` (`apps/api/src/assistant/rpc-chat-pool.ts`) drops a child on: the idle stop
  (`IDLE_TTL_MS`, 15 min), the machine profile's resident cap (`idleChildren`), a turn that timed out
  or whose `omp` exited, and the app's shutdown. A child that died between turns is replaced too.
- A new child has `greeted: false`; its first prompt carried the contract, the context and the message.
- The transcripts live in the memory of the window (`stores/cuk-chat.ts`, `stores/management-chat.ts`),
  apart from the child.
- One Менеджмент transcript has **two** children: `management-chat.service.ts` answers
  «Проєктна документація» from its own child, under the key `<conversation>#docs`.
- «Нігті», «Розклад» and the drafts of «Тестування» use the same pool without a transcript.

## Decisions

Given by the task:

1. The browser sends the last turns with every message; the api stores nothing.
2. At most 8 turns (the operator's and the assistant's), each at most 2000 characters, text only.
3. The api uses them only for a child that has heard nothing yet, when the list is not empty: a block
   after the contract, and `restarted: true` in the reply. A live child is never told again.
4. One quiet line in the transcript, uk and en.
5. «×» clears the transcript, so nothing is sent and the conversation starts from nothing.
6. `IDLE_TTL_MS` and the resident cap do not change.

Made here:

7. **Each Менеджмент child gets only its own turns.** With the whole transcript, the first question in
   «Проєктна документація» after a talk in another section would find a new child and a non-empty
   history, and the transcript would say «перезапустився» about an assistant that had never started.
   The store marks a message asked in that section (`docs`), and an answer belongs to the message above it.
8. **The line stands above the message the new child answered,** between what it did not hear and what
   it did. It appears when the reply arrives, because the flag is in the reply. A turn that fails has no
   reply and no line; its child is dropped, so the next answer brings the line.
9. **The limits are one function in core** (`chatHistory`), called by both stores and again by both
   controllers: the api does not trust the body. The cut never splits a surrogate pair.
10. **The block tells the model it is background:** do not carry it out again, do not claim the result
    of an earlier action, files of those turns are available only when named further down.

## Changes

- `packages/core/src/chat-history.ts` — `ChatHistoryTurn`, the limits, `chatHistory`. `history` in
  `CukChatAsk` and `ManagementChatAsk`, `restarted` in both replies.
- `apps/api/src/assistant/chat-history.ts` — `missedHistory` (which turns this child must be given) and
  `historyBlock`; used by both services and both prompt builders. The pool is unchanged.
- `apps/ui/src/lib/chat-restart.ts` — `transcriptHistory` and `markRestart`; used by both stores.
- i18n: `management.assistant.restarted`.

## Limits

- The transcript is not saved, so it is gone after the window reloads or the desktop app restarts, and
  there is no history to send. The history helps when the api restarts under a window that stays.
- The line says «після простою» also after a timeout or a crash of `omp`: the text is given by the task.
- The Менеджмент chat's attached files are deleted with an idle child, as before.
- Signing out did not clear the transcripts, so the next account signed in within the same window saw
  them and its first message sent their last turns. Fixed in
  `docs/specs/2026-12-31-clear-chats-on-account-switch.md`.

## Verification

- `tsc --noEmit` in `apps/api` and `vue-tsc --noEmit` in `apps/ui`: clean.
- core: `vitest run test/chat-history.spec.ts` — 3 passed.
- api: `vitest run` on `cuk-chat`, `cuk-controller`, `management-chat`, `management-controller`,
  `management-prompt`, `management-runtime` — 117 passed. New cases: a child after the idle stop, no
  history, a live child, the limits.
- ui: `vitest run` on `chat-restart` (new), `cuk-navigate`, `management-*`, `assistant-stream`,
  `i18n-*` — 108 passed. New cases for both chats: the line once and in its place, nothing sent after
  «×», the two Менеджмент children.
- Live, ЦУК in the preview with a real `omp` (`claude-sonnet-5`): asked for the capital and the main
  river of France, killed the chat's `omp` process, wrote «а тепер те саме для Єгипту». The new child
  answered «Каїр … Ніл», the line stood above that message, and a third message («а для Польщі?»)
  added no second line.
- **Not verified live:** the 15-minute stop itself (the process was killed instead; the tests run the
  real sweep with a shifted clock) and the Менеджмент chat, which needs a signed-in workspace.

## Documentation impact

`kermanych/README.md`: «Resident processes», «One conversation for the whole app» (it said that the
conversation lives until the app restarts) and «Its conversation» of the Менеджмент assistant. The
other two matches of «until the app restarts» are about the log's error text and the feed's scope, and
stay true.
