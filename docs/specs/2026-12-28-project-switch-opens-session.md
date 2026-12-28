# Switching to a project opens the session that needs you most

## Goal

After a switch to another project, the session that needs the most attention becomes the selected one
at once. A project with a single session opens that session.

## Context

`selectProject` (`stores/orchestrator.ts`) clears the selected session, so every switch ended on
«Виберіть сесію зі списку» and cost a second click. What needs the operator is already defined twice:
the sidebar marks (`lib/attention.ts`) and the order of the «Агенти» list (`agentsOrder` in
`lib/agents-board.ts`).

## Decisions

1. **The order:** a question (`waiting_input`), a failure (`error`, `conflict`), an unread result
   (`done`, `in_review`), a working agent, the rest. The states are the marks' own, but not their
   order: a mark puts a working agent above a failure so that live work stays visible, while a
   working agent needs nothing from the operator yet.
2. **Equals go by the «Агенти» list, from the top.** That holds for the last group too, so a project
   where nothing waits still opens its topmost session, and the single-session rule needs no case of
   its own. Rejected: leaving the pane empty when nothing waits — the second click again.
3. **Only sessions the project's «Агенти» tab lists count:** no archived or merged agents, backlog
   cards, researches, «Синергія» prototypes, «Тестування» runs or tasks of several repositories. With
   none of them, no session opens, also when the project's only session is merged.
4. **What counts as a switch:** the sidebar (the row and its menu's items that select the project),
   the header switcher and ЦУК's `scope.select`. Flows that select a project on the way to something
   of their own (a board card, a settings link, a notification's session) keep the plain
   `selectProject`.
5. **A click on the project already selected** still closes the open session: nothing is switched.
6. **The «Агенти» / «Завершені» / «Задачі» tab stays.** An operator walking the projects' «Задачі»
   would lose it on every click. The opened session is then in the detail pane only.
7. The list scrolls to its top on a project switch, where the cards that wait stand.

What follows from a session being open, unchanged: the caret goes to its composer, an unread result
opened this way counts as read (while «Агенти» is on screen), the file dock shows its worktree, and
«Знімок у сесію» goes to it.

## Changes

- `apps/ui/src/lib/attention.ts`: `neediestSession`.
- `apps/ui/src/lib/switch-project.ts` (new): `switchProject`, used by `layouts/MainLayout.vue` and
  `stores/cuk-chat.ts`.
- `apps/ui/src/pages/AgentsPage.vue`: the scroll reset.
- `apps/ui/test/switch-project.spec.ts` (new); `cuk-navigate.spec.ts`: its store mock.

## Verification

- `apps/ui`: `vue-tsc --noEmit` passed; `switch-project`, `attention`, `cuk-navigate` and
  `agents-board` specs — 52 passed.
- Browser, live preview with seeded sessions:
  - «Acme Web» in the sidebar opened «Аналітика онбордингу» (a question) although a conflict stands
    above it in the list, with the caret in the composer;
  - «Kermanych», in the sidebar and in the header switcher, opened its working agent;
  - the list scrolled down before the switches was at its top after them;
  - a second click on «Acme Web» closed the session;
  - on «Завершені» the switch opened the session and kept the tab;
  - «Файли» in the row menu of another project opened its session and the dock on its worktree.
- Not verified: ЦУК's «перемкни на проєкт» with a live model (its spec covers the action), a native
  session, the packaged app.

## Documentation impact

`kermanych/README.md`: a paragraph after the header switcher's.
