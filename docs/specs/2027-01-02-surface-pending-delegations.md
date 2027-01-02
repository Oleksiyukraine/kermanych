# Proposed delegations stay in sight until they are decided

- **Date:** 2027-01-02
- **Branch:** `feature/surface-pending-delegations`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `1f80810b-b278-457f-99be-6e997ba7ad30` (seen by three sessions). Builds on
  `2026-12-24-agent-task-delegation.md`.

## Goal

Launching a «Доручення» is the one step left to the operator, and almost nothing reminded them of it:
cards waited 14 to 40 hours, and an agent was refused new proposals three times («5 proposals already
wait») while the operator talked to it in the same session. Proposals that wait for a decision have to
be visible outside the author's session and inside it.

## Context (before the change)

- `Session.delegations.proposed` reached the UI, and only the counter of the session's «Доручення» tab
  showed it.
- The author rests at `done` after it proposed. Its mark (`lib/attention.ts`) was that of an unread
  result and went away when the session was opened; `needsHuman` (`lib/agents-board.ts`) did not lift it.
- `RemoteSession` had no delegations, so the phone showed none.
- On hover a sidebar row's «⋮» takes the place of the attention mark, and the mark is not a control.

## Decisions

Given by the task:

1. A session with proposals waiting needs a person: a mark of its own in the sidebar, in «Агенти» (among
   the sessions on top) and in the Dock's number. Opening the session does not clear it; only the
   decisions do. A finished or archived author has no mark.
2. In the open session a strip over the composer says how many wait and opens the tab, where they stand first.
3. At `OPEN_DELEGATIONS_LIMIT` the strip adds that the agent cannot propose more.
4. A click on the mark opens the session on «Доручення».
5. «Пульт» shows the number in the list and in the conversation, and launches nothing.
6. No new notification.

Taken here:

7. **One rule, core `waitingDelegations(session)`**, read by the marks, the order, the strip and the phone.
8. **The mark stands beside the session's other state**, where every other state excludes the rest: an
   author at work still counts as «працює», a failed one as failed. So the tally has a field of its own
   for the Dock, `yourTurn`, in which a session counts once however many marks it has. *Rejected:* one
   state per session, as before — an author that failed or asks a question would lose the mark, against
   decision 1, and one at work would drop out of «працює».
9. **The look is the waiting colour in outline**, without the pulse: the operator is needed, but no agent
   sits idle, and it is no failure. The card's dot keeps the session's status. In the sidebar the number is
   of agents, as in the other marks; on the card, of proposals.
10. **Order of the marks:** a question, proposals, agents at work, a failure, a result. Below a working
    agent's pill proposals would stay hidden for hours.
11. **The mark is a button only where it is «чекає рішення»**, and on such a row the «⋮» comes up left of
    it: in its usual place it would cover the button under the pointer. A project or workspace row with
    several authors opens the topmost card of «Агенти». The header's switcher only selects, as for the
    other marks.
12. **The strip is outside the scrolled log**, so it stays in sight; `KUndelivered`, whose look it has,
    scrolls with the log.
13. **On the phone an author with proposals is «потребує уваги»** and is listed with the results to look at.

### Not covered: researches

A research can delegate too. The sidebar, «Агенти», the Dock and the phone leave researches out (core
`isTracked`), and the research window has no «Доручення» tab, so its proposals are still seen only as cards
in the conversation.

## Changes

- **core:** `waitingDelegations` (`status.ts`); `RemoteSession.waitingDelegations`, filled by `toRemoteSession`.
- **api:** `remote-feed.ts` sorts such a session among those that need the operator.
- **ui:**
  - `lib/attention.ts`: state `proposal`, field `yourTurn` (replaces `yourTurnCount`), `proposingSession`;
    `lib/agents-board.ts` `needsHuman`; `lib/delegation.ts` `delegationsOrder`.
  - `KAttentionBadge`, `KAttentionLegend` and the tooltip's marks draw the new state; `KRailItem`
    (`proposalLink`) and `KWorkspaceRow` make it a button; `KSessionCard` has the row «чекає рішення».
  - `WaitingDelegations.vue`, the strip, in the new `above-composer` slot of `KPanel`.
  - `useOpenSession(session, tab)`: `revealSession` keeps the tab asked for, `AgentsPage` takes it once.
- **remote:** the number in the list's row and over the composer; `tierOf`.

`OPEN_DELEGATIONS_LIMIT`, `propose`, `autoCloseMerged` and the minion's clocks are untouched.

## Verification

**Tests** (`--maxWorkers=4`): ui, 17 files on the marks, the order, delegations, switching and texts, 213
passed; phone 40; api, 7 files (`remote-*`, `delegation`, `seed`), 115; core, 3 files, 24. Typecheck of ui,
phone and api: clean. New cases: a `done` author with `proposed: 2`, read or not, is marked, counted once
in `yourTurn` and listed on top; `proposed: 0` is as before; a finished or archived author has no mark; an
author at work, failed, stopped or asking keeps the mark beside that state; the order of the tab; the tab
asked for is handed over once; `RemoteSession.waitingDelegations` through `RemoteFeed`.

**The live preview**, no sign-in, its registry given one more project (an author at `done` with proposals
decided and not, an agent at work, a plain `done`):

| Step | Seen |
|---|---|
| The author opened | the mark stays in the sidebar and on the card; the strip «2 доручення чекають вашого рішення» |
| A click on the sidebar mark: with the author open on «Лог», from another project, from the settings page | the author on «Доручення» each time |
| A click on the card's mark with another session open | the same |
| The tab, with a rejected proposal newer than the waiting ones | the waiting ones first |
| 5 proposals | the strip adds «Агент не може подати нові, доки ви не вирішите хоча б одне з них» |
| «Відхилити» on each | the card's number goes down; after the last one both marks are gone |

The light theme, the legend in the settings and the workspace row (kit gallery) were looked at too. The
phone page was opened at 390 px from its build, on a throwaway server that answered with the real
`RemoteFeed` over the preview's registry.

**Not verified live:** the Dock's number (no desktop window here; its value is `yourTurn`, tested); «Запустити»
and «Правити» (they create a cloud card, and no account was signed in), which lower the same counter as
«Відхилити»; the phone through Tailscale; a click on a workspace's mark in the real sidebar (the preview has
no workspaces).

## Documentation impact

`kermanych/README.md`: «Delegated tasks» (what is visible while proposals wait), the table of sidebar
marks, the order of «Агенти» and of the project switch, the Dock's number, «Пульт».
