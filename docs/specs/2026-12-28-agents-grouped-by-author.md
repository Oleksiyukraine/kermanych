# Delegated tasks stand under the session that delegated them

- **Branch:** `feature/group-agents-by-parent-session`
- **Builds on / amends:** `docs/specs/2026-12-24-agent-task-delegation.md` (decision 6),
  `docs/specs/2026-10-29-agents-tab-and-focus-mode.md` (the order of «Агенти»),
  `docs/specs/2026-10-22-agent-map.md`.

## Goal

With 2–4 sessions in parallel, each delegating tasks, «Агенти» fills with agents whose names are often
alike, and nothing says which one delegated which (operator). The list must show whose child each
agent is.

## Context

- A discussion or a review carries `parentSessionId`, and the list already drew it under its agent.
  An executor of a «Доручення» carries `delegatedBy` instead, on purpose: it is an independent
  session with its own branch, worktree and tab. The list ignored that field.
- The list goes by launch, and an executor is always launched after its author. So executors of
  several authors stood mixed at the top, and each author somewhere below them.
- The author was named only on the executor's «Сесія» tab.
- «Карта агентів» built its tree by `parentSessionId` too, so an executor hung off the project.

## Decisions

1. **An executor stands under its author,** indented and tied by the line forks already have. A
   discussion or a review of the executor goes one level deeper. Two levels are all there is: an
   executor cannot delegate, and a fork cannot be forked.
   *Rejected:* the author's name on every executor card (the cards stay mixed, and the eye has to
   read each one); a colour per author (it says «same family», not who is the parent, and the list
   already uses colour for states); setting `parentSessionId` (other code reads it as «not a session
   of its own», see the delegation spec, decision 6).
2. **The link is for showing only** (`hostOf` in `lib/agents-board.ts`). Tabs, counts, scopes and
   everything in the api treat an executor as before.
3. **The family is what is ordered.** It goes to the top when any member needs the operator, and
   otherwise keeps the slot of the author's launch: one more delegated task does not move it. Under
   the author its own forks come first, then the executors, those that need the operator before the
   others. Forks keep launch order, as before.
4. **An author that is not in the list is named by a row above its executors** («Доручив …»), with
   its status dot; a click opens it. It happens with a research (it lives in the avatar window), an
   author in another project or tab, and a search that matches only the executors. The row is not
   counted. Executors of a deleted author stay next to each other as plain cards.
   *Rejected:* listing the author's card there as well (one session in two tabs, and the tab's count
   would no longer be the list under it).
5. **Under a workspace a family is not split by project.** An executor in another repository stands
   under its author, in the author's project, and its card names its own. Without the author's card it
   stands under its own project.
6. **The open executor's header names the author** («↑ …»), as a fork's names its agent. By name, not
   by branch: a research has no branch.
7. **«Карта агентів» follows the same link,** and an executor drawn under another project's author
   says which project is its own.

The other tabs now use the same rule, by last activity instead of launch. One thing changes there: a
fork whose parent is not listed takes its place by recency instead of going to the end.

Not done: folding a family in the list. Merged executors leave «Агенти» by themselves; the map folds.

## Changes

- `apps/ui/src/lib/agents-board.ts`: `hostOf`, `historyOrder`, `branchMarks` (was `forkMarks`),
  `familiesByProject`; `agentsOrder` orders families of two levels. `neediestSession`
  (`lib/attention.ts`) reads `agentsOrder`, so the session opened on a project switch follows it.
- `components/kit/KSessionCard.vue`: `depth` (was `fork`) and `forkRail`; the lit line of an open
  branch ends at its own card instead of running to the card's bottom edge.
- `pages/AgentsPage.vue`: the author row, the project's name on an executor from another project, the
  author in the header.
- `lib/agentMap.ts`, `components/agents/AgentMap.vue`: executors under their author, `away`.
- `apps/api/src/preview/seed.ts`: a second author with three executors, one of them in the other
  project.

## Verification

- `apps/ui`: `vue-tsc --noEmit` passed. The whole suite (`vitest run --maxWorkers=4`): 1474 of 1475
  passed; `dictation-store.spec.ts` ran into its 5 s timeout under load and passed on its own. After
  the last edit `agents-board`, `agent-map`, `attention`, `switch-project`, `i18n-completeness` and
  `dictation-store` passed again (101 tests). New cases: two authors with interleaved launches, an
  executor's question lifting its family, an unlisted and a deleted author, the lines of both levels,
  a family across projects, the map.
- `apps/api`: `tsc --noEmit` passed; `seed.spec.ts` and `delegation.spec.ts` — 32 passed.
- Browser, live preview with seeded sessions, dark and light theme:
  - before: the author fifth in the list, one executor first and another eighth; after: both under it,
    with the line passing an executor's review on its way to the next executor;
  - «Kermanych» shows «Доручив Рефактор стора →» above the executor of an «Acme Web» author; a click
    switched to «Acme Web» and opened the author; the same row in «Завершені» and in a search;
  - ↑ in an executor's header opened its author;
  - under a workspace (its scope set by hand in the page, the preview has no cloud) the executor from
    «Kermanych» stood under its author with that project's name;
  - the map drew the same tree.
- Not verified: an executor of a research in the browser (the unlisted author is covered by the unit
  tests), delegations launched for real, the packaged app.

## Documentation impact

- `kermanych/README.md`: the tabs of «Агенти», «Карта агентів», «Delegated tasks».
- `docs/specs/2026-12-24-agent-task-delegation.md`: a pointer to this document at decision 6.
