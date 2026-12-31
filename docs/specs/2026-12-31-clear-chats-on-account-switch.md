# The chats are emptied when the account changes

- **Date:** 2026-12-31
- **Branch:** `feature/clear-chat-feeds-on-account-switch`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; the finding «Стрічки ЦУК
  і чату «Менеджменту» не очищаються після виходу: їх бачить наступний акаунт».

## Goal

After a sign-out and a sign-in with another account in the same window, the previous account's
conversations with ЦУК and with the Менеджмент assistant are not on screen and do not reach the new
account's assistant.

## Context (before the change)

- The transcripts live in the window's memory: `entries` in `stores/cuk-chat.ts`, `byWorkspace` in
  `stores/management-chat.ts`. Only «×» emptied them, and signing out does not reload the window.
- The first message of a turn sends the last 8 messages of the transcript as `history`
  ([chat-history-after-restart](./2026-12-31-chat-history-after-restart.md)).
- Both stores go on working after an `await`: a turn, a confirmed card, «Скасувати», «×». An answer
  that arrives after the switch would write into the next account's transcript and run its actions
  under that account.

## Decisions

1. **`watch(() => auth.user?.id)` in both stores,** as in `advice`, `schedules` and `testing`. A
   refreshed token sets a new `user` object with the same id, so nothing is emptied.
2. **`flush: 'sync'`,** unlike those stores: with a deferred watcher an answer could arrive between the
   new `user` and the clearing. `stores/board.ts` does the same for its scope.
3. **Work in flight belongs to the account that started it.** `forAccount()` is taken when the work
   starts; after the account changes its lines are dropped, its remaining actions do not run, a message
   whose context is still being read is not sent, and its end does not unlock the next account's turn.
4. **The composer is free at once:** `busy`, `writing`, `resetting` and the tool step are cleared too.
5. **The api is not told.** It keeps the assistants' processes by user. A turn already running there
   finishes on its own; its answer is dropped here.

## Changes

- `apps/ui/src/stores/cuk-chat.ts`, `apps/ui/src/stores/management-chat.ts` — the watcher and
  `forAccount()`. With the ЦУК transcript go its action cards and the «Скасувати» of its lines.
- `apps/ui/test/chat-restart.spec.ts` — the cases below, for both chats.

## Limits

- Every sign-out empties the transcripts, also one the operator did not ask for (an expired session),
  even when the same user signs in again.
- An action that was already sent when the account changed (a launch, a ticket) is carried out; only its
  result line is lost.
- Other data of an account that outlives the sign-out is outside this task and reported as findings:
  the composers' drafts and prompt history, the Action List, the workspace tree, release-note jobs.

## Verification

- `vitest run` on `chat-restart`, `cuk-navigate`, `management-risks`, `management-tickets`,
  `management-todo`, `management-capacity-digest`: 52 passed. New cases, 11: another account starts
  empty and sends no `history`; a sign-out alone empties; a fresh token keeps the transcript; a late
  answer, a late error and a confirmed card of the previous account write nothing; words are not sent
  after their account left. With the old stores 9 of the 11 fail; the two fresh-token cases pass there
  too.
- `vue-tsc --noEmit` in `apps/ui`: clean.
- **Not verified live:** switching accounts in the app. It needs two signed-in accounts, and none are
  configured for this project.

## Documentation impact

`kermanych/README.md`: «One conversation for the whole app» and the Менеджмент assistant's conversation
now say that the transcript stays until you sign out. The «Limits» of
`2026-12-31-chat-history-after-restart.md` point here.
