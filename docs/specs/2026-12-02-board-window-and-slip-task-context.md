# The board reads a window of its workspace; a slip's task carries the whole run

- **Date:** 2026-12-02
- **Branch:** `feature/fix-notification-task-creation`
- **Scope:** `packages/cloud` (task reads), `apps/ui` (board store, «Дошка», the slip view, the
  findings pane, i18n `uk` / `en`), `apps/api` (a project run keeps its whole answer),
  `kermanych/README.md`. No migration.
- **Builds on:** `docs/specs/2026-11-24-notification-panel-actions.md` (the slip's «Створити
  задачу»), `docs/specs/2026-12-01-schedule-run-findings-in-slip.md` (the run's findings in its
  slip), `docs/specs/2026-10-13-agent-findings.md` («Знахідки»).
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-02).

## Goal

The operator opened the slip of the scheduled run «Аналіз конкурентів» (1 Dec, 10:05), filed its
finding «Наскрізна картка» with «Створити задачу →», and the finding now says «на дошці: картка».
Two things went wrong:

1. **The card is not on the board.** «Беклог», «В роботі», «Чекає відповіді» and «На рев'ю» are
   all empty; only old cards show under «Завершені».
2. **«Створити задачу» at the bottom of the slip carries almost nothing**: a header and one line.

## Context (measured on the operator's machine and cloud, 2026-12-02)

- **The card exists.** Finding `133847d4` is `filed` → card `17f3e1a0`, created 07:43 in
  `Multiagent-app`, `backlog`, not hidden, assigned to the operator, 3748-character description.
- **The board reads one list of every project the user can see** (`stores/board.ts` `load()` →
  `packages/cloud/src/tasks.ts` `listTasks`, all 10 projects of 6 workspaces, `created_at`
  ascending) and narrows it in the browser (`boardTasks`, `filterTasks`, columns by status).
- **Supabase answers at most 1000 rows** (`max_rows = 1000`, `supabase/config.toml:22`). The user
  sees 1151 cards, so the 151 newest — every card since 25 Nov — never reach the board.
  `listTaskVersions` (the reconcile) has no order at all, so it gets an arbitrary 1000 and drops
  the rest as deleted: a card that arrived through Realtime can vanish at the next reconcile.
- Of the 1151 cards, 39 are unfinished; 1112 are finished (merged 935, stopped 112, done 47,
  error 18). Of the 100 newest cards of the `Multiagent-app` workspace, 40 are ones the board
  never shows (hidden schedule-run cards, Jira / Linear / Plane shadows).
- **`board.tasks` is shared** (loaded once by `MainLayout`): «Агенти → Задачі»
  (`myBacklogTasks`), a session's card (`linkedTask`, QA tab, «Документація» / «Сесія» reports,
  `QaRunButton`), the Jira / Linear / Plane views and merge prompts, ЦУК's and Менеджмент's board
  context, the findings pane's card title.
- **A project run keeps only the first line of its answer.** `schedule.service.ts`
  `onProjectRunEnd` writes `text = firstLine(answer)` and no `body`; a run without a project
  keeps `body`. The slip's «Створити задачу» (`ScheduleSlipView.vue` `taskSeed`) seeds
  `body ?? text`. In this run the answer was one line; the substance was in the finding.

## Decisions

### The board

1. **The board's read is scoped to the selected workspace.** A selected project means its
   workspace; the project itself stays a browser-side filter, as today. (Operator.)
   - Rejected: scoping the read to the selected project (each project click a new read);
     paging the whole list (still reads every finished card, slow and costly); raising
     `max_rows` (postpones the same break).
2. **No workspace selected → no read.** The columns stay, empty, with the hint «Виберіть
   воркспейс у сайдбарі»; the heading shows no count; «Нова задача» stays. (Operator.)
   - Rejected: a hint instead of the columns; auto-selecting a workspace.
3. **The read is the 100 newest cards, newest first, and «Завантажити ще» adds the next 100.**
   The limit counts every card of the workspace, whatever its status. (Operator.)
   - Accepted consequence: an unfinished card older than the loaded window appears only after
     «Завантажити ще» (today: 23 of the 39 unfinished cards across all workspaces, e.g. the
     September backlog of Platinum OS).
   - Rejected: always loading every unfinished card and windowing only «Завершені»
     (recommended; the operator chose the simpler rule).
4. **Hidden and shadow cards count towards the 100.** The server returns the newest 100 rows;
   `boardTasks` keeps dropping hidden and Jira / Linear / Plane shadow cards in the browser, so
   fewer than 100 show. (Operator.)
   - Rejected: filtering them out on the server so 100 means 100 visible cards (recommended).
5. **Every other screen reads the same window.** «Агенти → Задачі», a session's card, the Jira /
   Linear / Plane views, ЦУК and Менеджмент take what the board's window holds; a card outside it
   is simply absent there. (Operator.) The one exception is decision 11.
   - Accepted consequence (measured): the operator's 8 assigned backlog cards are all inside
     their workspaces' windows; 461 of 692 unarchived sessions have a card outside, all `merged`,
     so their QA tab and reports go blank.
   - Rejected: per-screen reads by id and a dedicated «Задачі» query (recommended).
6. **«Завантажено N з M · Завантажити ще» sits in the heading, beside the count.** N is the
   cards loaded, M every card of the workspace; both include hidden and shadow cards
   (decision 4), which is why the label says «завантажено» rather than the «показано» of the
   interview. M rides each page read (`count: 'exact'`), so it costs no request of its own, and
   moves as cards arrive or leave. Once everything is loaded the button goes and the heading
   reads the visible count, as before. The button spins while it reads. (Operator.)
   - Rejected: the button at the bottom of «Завершені»; one per column.
7. **Realtime and the reconcile are scoped to the selected workspace too.** The channel listens
   to the workspace's projects and is rebuilt when the workspace changes. A new or changed card
   of the workspace lands at once and joins the window. The reconcile checks the loaded cards
   plus anything newer than the newest loaded one; cards older than the window are not read
   until «Завантажити ще». (Operator.)
   - Rejected: keeping the channel on every project and dropping foreign events in the browser;
     no Realtime on the board.

### The slip's «Створити задачу»

8. **The description is the run's whole answer plus its open findings.** A project run now
   keeps its whole answer (without the notes) as the slip's `body`, as a run without a project
   does, and the slip shows it. The seed is the header, the answer, then every **open** finding
   of the run's session rendered as its own card would be (`renderFindingDescription`). Filed
   or dismissed findings are left out. (Operator.)
   - Rejected: only the whole answer (would not have helped here); only the findings (opening a
     finding's own dialog).
9. **Existing slips stay as they are.** Their `body` is not recovered; they seed their first
   line plus the open findings, which are read from the session at click time. No backfill, no
   command after deploy. (Operator.)
   - Rejected: a one-off recovery of `body` from the omp session files (many are deleted with
     the retired run).
10. **Findings that went into the card are marked filed on it.** When the card is created (the
    same moment the run gets «Взято в роботу»), each finding included in the seed is filed with
    `{ kind: 'board', taskId }` (`POST /sessions/:id/findings/:findingId/filed`). Their rows then
    read «на дошці: …» and the slip's «⚑ N» drops. (Operator.)
    - Accepted consequence: the popup does not track edits, so a finding whose text the operator
      deleted from the description is still marked filed.
    - Rejected: leaving them open (a second filing duplicates the card).

### The finding's link

11. **«на дошці: …» opens the card itself.** The link goes to «Дошка» with `?task=<id>`; the
    board switches to the card's workspace, reads the card by id (`getTask`) when it is not in
    the window, and opens its editor. The link's label is the card's title, read by id when the
    window does not hold it. (Operator.)
    - Rejected: a link to the board in general (the card outside the window is again «not on the
      board»).

## Defaults not raised in the interview

- **Paging is by cursor, not offset**: «Завантажити ще» asks for the 100 cards created before the
  oldest loaded one (`created_at`, then `id` for ties), so cards arriving meanwhile do not shift
  the page.
- **Switching the workspace replaces the window**: the store drops the previous workspace's cards,
  shows the skeleton while the new read runs, and the window starts again at 100.
- **A card opened by id (decision 11) stays in the store** while it is open, outside the window
  count, so the editor does not lose it on the next reconcile.
- **The finding's link closes ЦТ** before routing, as the slip's «Створити задачу» does.

## Changes

- `packages/cloud/src/tasks.ts`: `listTasks` becomes a windowed read (project ids, limit,
  optional cursor; newest first); a count of a project set's cards; `listTaskVersions` takes the
  loaded ids (plus «newer than») instead of every project.
- `apps/ui`:
  - `stores/board.ts`: the selected workspace's window, `loadMore`, the total, Realtime and the
    reconcile scoped to the workspace, re-read on a workspace change, a card held by id.
  - `pages/BoardPage.vue`: the hint without a workspace, «Завантажено N з M · Завантажити ще», the
    `?task=` route query.
  - `components/agents/SessionFindings.vue`: the link with `?task=`, the title read by id, ЦТ
    closed on click.
  - `components/assistant/ScheduleSlipView.vue`: the seed with the open findings; filing them on
    `onCreated`, which now receives the card.
  - `stores/orchestrator.ts`, `pages/AgentsPage.vue`: `onCreated(card)`.
  - i18n `uk` / `en`: the hint, the heading's «Завантажено … з …», «Завантажити ще», the findings
    block heading inside the seed.
- `apps/api/src/schedules/schedule.service.ts`: a project run's slip keeps `body`.
- `kermanych/README.md`: «The shared board» (the window, the workspace scope, «Завантажити ще»),
  «Розклад» (the whole answer, the findings in «Створити задачу»), «Agent findings» (the link
  opens the card).

## Verification

- `packages/cloud` and `apps/ui` typecheck; `apps/ui` `vitest run --maxWorkers=4` on
  `board-sync`, `tasks-view`, `findings`, `notification-center`, `schedules`,
  `i18n-completeness`; `apps/api` `schedules.spec`.
- Tests for the edge cases: a workspace with more than 100 cards (first window, «Завантажити ще»
  by cursor, a Realtime insert during paging), no workspace selected (no read), a workspace
  switch, a reconcile that must not drop a card outside the window, the seed with open / filed /
  dismissed findings, the findings filed on `onCreated`.
- Against the real cloud, read-only, with the operator's token: the window query returns the
  100 newest rows of `Multiagent-app` and the count returns the total.
- Live: the preview has no cloud (`KERMANYCH_PREVIEW`), so the board is checked in the
  operator's signed-in app: card `17f3e1a0` in «Беклог» of `Multiagent-app`, «Завантажено 100 з …»,
  «Завантажити ще», the finding's link opening the card; the slip flow in the preview with a
  seeded slip and findings.
