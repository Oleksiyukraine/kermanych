# «Чекає відповіді» for a question asked in plain text, and one colour per state

## Goal

An agent that ends its turn on a question must look like one that waits, until it is answered; and a
state must have the same colour wherever it shows. Two findings of the scheduled analysis of
2026-12-29: `40b15f88` (a question in plain text has no «чекає відповіді» mark, and opening the
session clears the reminder) and `2068a8ed` (green means «working» beside a project and «finished» on
a card).

## Context

- The orange pill counted `waiting_input` only: `ask_decisions`, `hand_to_operator` and omp's own
  dialogs. A question in text ends the turn at `done` / `in_review`, which `lib/attention.ts` read as
  an unread result: a ring that `useMarkSeen` clears once the session is open. Since #481 a project
  switch opens the session by itself.
- The other surfaces read the status on their own: `needsHuman` (`lib/agents-board.ts`), `waiting`
  (`lib/cuk-digest.ts`), the notification (`STATUS_LABEL_KEY` in `stores/orchestrator.ts`),
  `awaitsOperator` / `remotePushKind` (`packages/core/src/remote.ts`).
- The analysis counted 66 answers to questions in text against 163 forms and steps; 25 of the 66
  messages had a question mark. Its numbers come from the finding, they were not measured again here.
- Colours: the project pill used `--k-success` for running, `KStatusDot` / `KStatusLine` `--k-accent`;
  the dot drew `conflict` in warning, the badge in danger.

## Decisions

1. **A stored field, not a new status.** `Session.awaitingReply: { text, since }`, column
   `sessions.awaiting_reply`. The session stays `done` / `in_review`, so finishing, archiving, the PR
   flow, the reaper and the cloud card work as before. *Rejected:* resting at `waiting_input` — that
   status means a live turn (`ACTIVE_STATUSES`): it holds a slot and refuses archiving.
2. **The agent says it: host tool `await_reply { ask }`,** beside `ask_decisions`. It returns at once;
   the text is taken at the terminal `agent_end`. Called before the final message, so that message
   stays the turn's reply; `finalReply` reads across the call either way.
3. **Fallback: the reply's last line ends with a question mark** (`closingQuestion`; code blocks
   aside). Alone it would miss most requests. A wrong hit costs one click on «Відповідь не потрібна».
4. **What clears it:** the operator's message (not `/compact`), a new turn, ■, reopening a finished
   session, «Відповідь не потрібна» (`POST /sessions/:id/reply/dismiss`). Opening the session does not.
5. **Who gets it:** managed sessions a person drives. Not «Посіпака», a scheduled run in flight,
   «Тестувальник», a «Тестування» run, «Ревізор», chats, «Синергія». Not a turn Kermanych started of
   its own accord: a round of «Петля після ПР», «Ревізор»'s findings, a delegated task's result, a
   command the watchdog killed (`ownTurns`). A turn behind an operator's button («Створити ПР») is the
   operator's; one continued after the plan's limit keeps whose it was. After a restart `ownTurns` is
   empty, as `loopTurns` is: a cut turn that Kermanych continues counts as the operator's.
   A scheduled session the operator goes on with is an ordinary one.
6. **Native sessions are out.** They get nothing of Kermanych's in their context, and their text is
   read from the harness's file after the turn's end was announced.
7. **One rule in core** (`status.ts`): `awaitsReply(s)`, and `shownStatus(s)` — the status as the
   operator reads it, `waiting_input` for such a session. Every surface uses one of the two.
8. **A delegated task's result still goes to an author that waits for a reply** and starts a turn,
   which clears the mark. A form holds results back; a question in text does not, because the merge is
   often the very thing the author asked for.
9. **One token per state** (`tokens.css`): `--k-state-running`, `-waiting`, `-error`, `-done`. Running
   is blue in every theme: the accent is next to danger's red, and in «Матриця» it equals success.
   `conflict` is red on the dot too; `waiting_input` is a filled dot, `in_review` a ring.
10. **The legend** is the row's own tooltip — each state after its mark — plus
    `KAttentionLegend` in «Налаштування → Сповіщення».
11. The phone keeps «потребує уваги» on finished turns, since it has no read state; a question goes
    first, reads «потрібна відповідь» and pushes `input`. The `turn` push no longer says the agent waits.

## Changes

- `packages/core`: `awaiting-reply.ts`; `status.ts`, `decision-tool.ts` (`awaitReplyTool`),
  `final-reply.ts`, `remote.ts`, `types.ts`.
- `packages/tokens`: `--k-state-*`.
- `apps/api`: the column and `setAwaitingReply` (`registry`); `asksOperator`, `settleReply`,
  `clearReply`, `dismissReply`, `ownTurns`, `sendAsKermanych`'s options (`supervisor`); the route; a
  seeded session «Документ про архів».
- `apps/ui`: `attention.ts`, `agents-board.ts`, `cuk-digest.ts`, `status-line.ts`, `tip.ts` (rows with
  marks), `KStatusLine` (the button; a card says «чекає відповіді»), `KStatusDot`, `KAttentionBadge`,
  `KAttentionLegend` (new), the running colour on cards, the panel strip, the agent map, the setup and
  check panels; the gallery shows the dots beside the badges.
- `apps/remote`: the tier, status word and dot colours, the push texts.

## Verification

- `tsc --noEmit` / `vue-tsc --noEmit` in `apps/api`, `apps/ui`, `apps/remote`: no errors. Tests: the
  whole of `packages/core` (798), `apps/ui` (1481) and `apps/remote` (40); in `apps/api` the 66 files
  around sessions, the minion, schedules, forms, the check, the PR loop, delegation and «Пульт» (767).
- New specs: `apps/api/test/awaiting-reply.spec.ts` (what sets and clears the mark, a second
  supervisor on the same registry, who never gets it), `packages/core/test/awaiting-reply.spec.ts`,
  `apps/ui/test/awaiting-reply.spec.ts` (notification, project switch, ЦУК).
- One turn each of a real omp child on `haiku`: a request without a question mark called
  `await_reply`; a plain answer did not.
- Browser, seeded preview: a click on «Kermanych» opened «Документ про архів» and the project kept its
  orange «1»; «Відповідь не потрібна» turned it into the blue «2» of its working agents; the tooltip
  with marks; the legend in the settings and the gallery; dark and light themes.
- Contrast of the running colour, digits on the pill / colour on `--k-surface`: dark 7.1 / 6.2, light
  5.9 / 5.9, «Матриця» 7.4 / 6.7, Hermes 7.4 / 7.0.
- Not verified: the packaged app (the Dock, a system notification), a real phone, «Матриця» and Hermes
  on screen, how often agents on other models call `await_reply`. Sessions that asked before this
  version get no mark: only a turn's end sets it.

## Documentation impact

`kermanych/README.md`: the marks table and a section on questions in plain text, the switch order, the
Dock, the status line, «Пульт», the agent map.
