# The Менеджмент assistant sees the workspace's own board and sets assignees

- **Date:** 2027-01-02
- **Branch:** `feature/management-assistant-board-assign`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; step 2 of its task T20, the
  Менеджмент half. The ЦУК half is another task.

## Goal

The assistant could file a card on the workspace's own board (`ticket.create`) and then could not see it: no
card of that board reached the model. «Що в нас у роботі?», «хто чим зайнятий?» and «передай цю картку
Олені» were answered from Jira / Plane or not at all, and a team with no tracker has only the own board. The
assistant has to see the cards of that board and be able to set or remove an assignee.

## Context (before the change)

- `ManagementContext` (`packages/core/src/management-actions.ts`) carried the register, the roster, the Jira
  and Plane boards, capacity, the Home digest and documentation fragments. `home.tasksToday` holds tracker
  tickets only.
- The browser builds the context and runs the actions (`apps/ui/src/stores/management-chat.ts`), the api
  rebuilds it field by field (`apps/api/src/http/management.controller.ts`) and words it
  (`apps/api/src/management/management-prompt.ts`).
- ЦУК already shows its model the board (`cukBoardRows`, `apps/ui/src/lib/cuk-digest.ts`): 50 open cards from
  the browser, 60 at most on the api, without a `ref`.
- The board store holds a window, not the table: the newest 100 cards by creation, more after «Завантажити
  ще», plus what Realtime brings.

### Who may change `tasks.assignee_id`

Read in the migrations, not tried against a database:

| Rule | Where |
|---|---|
| Any member of the workspace, whatever the role (owner, manager, developer), may update a card | policy `tasks_update_member` (`20260821090200_team_cloud_rls.sql`), `is_project_member` |
| The new assignee must be a member of the workspace | `tasks_guard()`, rule 0 |
| A card in `queued`, `thinking`, `tool`, `waiting_input` changes its assignee for nobody | rule 2 |
| A card nobody has may be given to anyone by any member; a taken one is handed over or freed by its assignee or the workspace owner only — not by a manager | rule 2b |

The current body of `tasks_guard()` is in `20261205090000_task_source.sql`.

## Decisions

Given by the task:

1. `ManagementContext.board` (optional), sent every turn: `ref` (the first 8 characters of the card's id),
   title, project, status, assignee; the 60 cards with the latest change, the rest as `omitted`.
2. **The status is not editable.** The analysis asked for «status, assignee». A card's status is the state of
   the agent's session (`TaskStatus = SessionStatus`) and the app has no manual move between columns, so an
   action for it would write a state no agent is in. The contract tells the model to explain this and to
   point to launching the card.
3. `ticket.assign { ticket, assignee }`, `""` removes the assignee; an unknown or ambiguous name and an
   unknown `ref` change nothing and say why.
4. No confirmation card: `todo.update` and `risk.update` run at once and leave a line in the chat, so does this.
5. The cloud decides who may; a refusal is never reported as done.
6. Trackers are untouched, and the contract keeps the boards apart.
7. A client that sends no `board` works as before; the prompt then says the board is unavailable.
8. The api rebuilds the field row by row, with caps.

Taken here:

9. **The same cards as on «Дошка»** (`boardTasks`): no hidden cards and no shadow cards of tracker tickets.
   Deleted cards («Архів») live in another table and never get here. Finished cards are included: the task
   leaves out only the archived ones.
10. **`older: true`** when the store has not loaded the older cards. `omitted` counts only what the browser
    holds, and without this mark the model would call a part of the board the whole of it.
11. **Not read is not empty.** `board` is left out when no page has answered or the operator has switched the
    workspace meanwhile. An unread board sent as an empty one is a false «у вас немає задач».
12. **Names and refs are checked in the browser**, as for `ticket.create`: core has neither the board nor the
    roster. Core refuses a block that names no card, or has no `assignee` field: a forgotten field must not
    read as «unassign».
13. **Two refusals are worded before the write**: a card an agent works on, and somebody else's card. The
    board store reports a refusal in a toast that is gone in 4 seconds, and the chat would be left with
    «details in the notification». Any other refusal of the cloud keeps that form: the toast has the reason,
    the chat says the assignee was not changed, as for `ticket.create`. *Rejected:* making `assignTask`
    return the reason — the board's own logic is out of scope.
14. **The same assignee again writes nothing**, and the chat says so.
15. Line breaks in a title are folded on the api: a title must not open a row of its own in the prompt.

## Changes

- **core:** `ManagementBoard`, `ManagementBoardRow`, `ManagementContext.board`; the action `ticket.assign`
  with the codes `ticket_assign_no_ref` and `ticket_assign_no_assignee`.
- **api:** `ownBoard` in the controller (60 rows, 200 characters a text, unknown statuses dropped, what the
  cap cuts is added to `omitted`); in the prompt the block «Власна дошка», the protocol «ВЛАСНА ДОШКА», the
  action in the menu and rule (в-3).
- **ui:** `lib/board-digest.ts` (`boardDigest`, `findCardByRef`); `management-chat.ts` reads the board when
  nobody has, sends the digest and runs `ticket.assign`; texts in Ukrainian and English.

### Size of the context

Measured on 60 cards with the headings of the 60 newest specs of this repository as titles (62 characters on
average): **+7,049 characters (8,344 bytes) a turn**. With every title at the 200-character cap: +15,341
characters (27,983 bytes). The protocol adds about 2,300 characters to the contract, sent once a conversation.

## Verification

- Typecheck of api and ui passes; core and cloud build.
- Tests: core 854, ui 1754 (both whole suites); api, the four `management-*` files, 97.
- **The real model over HTTP.** On the preview's api (`POST /api/management/chat`, called from the preview
  page, `claude-opus-5-5`) with four invented cards, `omitted: 3` and the roster `olya`, `marko`:

| Asked | Answer |
|---|---|
| «Що в нас у роботі і хто чим зайнятий?» | the four cards by column with their people; says it is the own board and that 3 more cards are not seen |
| «Передай картку про експорт рахунків Олі» | `ticket.assign` with the right `ref` and `olya` |
| «Перенеси картку про лендінг hero назад у беклог» | no action; explains that the status is the agent's work, offers to launch the card or file a new one |
| «Зніми виконавця з картки про історію змін рахунку» | `ticket.assign` with `""` |
| «Передай Fix login redirect на olya» (`thinking`) | no action; explains why not |
| «Що в нас у роботі?» without `board` | says the board is unavailable, invents nothing |

  After this run one line of the protocol changed: who stops a working agent, and where. The prompt tests ran
  again, the model did not.

The block as the model gets it:

```
Власна дошка («Дошка» → «Задачі»), карток 7, останні змінені першими — ref · картка · проєкт · статус · виконавець:
- 3f9a0c1d · «Export invoices to PDF» · kermanych · backlog · без виконавця
- 77aa0c1d · «Fix login redirect» · kermanych-landing · thinking · marko
- 5b1e22aa · «Change history of an invoice» · kermanych · in_review · olya
- 90cc11ef · «Landing hero copy» · kermanych-landing · merged · marko
- …і ще 3, змінених раніше
```

**Not verified:** the chat in the app, end to end. The preview has no cloud, so no workspace, and the
Менеджмент tab does not open there. Reading a real board, writing an assignee to the cloud and a real
refusal of `tasks_guard()` are covered by unit tests with a stubbed board store only.

## Known limits

- Finished cards count among the 60, so on a board where much is merged an old backlog card can fall into
  `omitted`.
- The model does not know which teammate is the operator: on «признач на мене» it has to ask for the name.
  `ticket.create` has the same limit.

## Documentation impact

`kermanych/README.md`, «The Менеджмент tab and its assistant»: a new item on the own board and `ticket.assign`,
and the assignee among what the assistant writes.
