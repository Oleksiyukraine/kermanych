# ЦУК sees the findings, the plan's limit, the pull requests and the schedule's results

- **Date:** 2027-01-02
- **Branch:** `feature/cuk-digest-findings-usage-prs-runs`
- **Scope:** `packages/core` (the digest's types, `assignee`), `apps/api` (the digest's rebuild, the
  prompt, `lastRun` in the schedule list), `apps/ui` (the digest's rows, the executor, the action
  card, i18n `uk` / `en`), `kermanych/README.md`. No cloud migration.
- **Status:** the decisions came settled with the delegated task (the ЦУК part of step 2 and step 3 of
  T20 in the functional analysis); implemented on this branch.

## Goal

ЦУК answers from a digest of the app's state that the browser sends with every turn. The digest had
the sessions, the board, the schedule, the projects' setup and the tips, but not what the operator asks
about daily: the open findings, what is left of the plan, the state of the sessions' pull requests, how
the last scheduled runs ended. «Що в мене горить?» could name neither a red CI nor a run that failed at
night. And `task.create` / `agent.start` could not name an assignee.

## Context

- The type is `CukContext` (`packages/core/src/cuk-actions.ts`), built in `context()`
  (`apps/ui/src/stores/cuk-chat.ts`) from the pure rows of `apps/ui/src/lib/cuk-digest.ts`. The api does
  not forward it: `cukContext` (`apps/api/src/http/cuk.controller.ts`) rebuilds it field by field, and
  `contextBlock` (`apps/api/src/cuk/cuk-prompt.ts`) prints it.
- **The plan** was polled by `useSubscriptionUsage`, whose answer lived inside each component that
  mounted it. The shell's chip (`MainLayout.vue`) polls once a minute while the app is open.
- **The pull requests** are in `stores/pr-loop.ts`: `states` by session, `repos` by session and linked
  project. An `unavailable` state carries no `pr`. A check that hangs counts as neither running nor
  failed, so such a CI can be `success` with `stuckMin`.
- **The schedule's runs** are in `stores/schedules.ts` only for tasks whose view was opened.
- **Only a card's assignee can launch it.** `claimTaskForLaunch` (`packages/cloud/src/tasks.ts`) takes a
  card that is unassigned or the caller's; «Нова задача» blocks «Запустити» for anyone else's
  (`taskEditor.launchOther`).

## Decisions

Settled by the task, with what the implementation chose inside them.

1. **Reading only.** No new action on a finding, a pull request or a run. ЦУК answers and opens the
   place (`board:findings`, or the session).
2. **Findings:** `findings?: { rows, counts }` — the newest 20 (`kind · title · project · date`) and the
   count of each kind over all of them; the prompt derives «і ще N». The scope is the selected
   workspace's projects, whatever project is selected, or every project on this machine. Titles only.
   Read from the local api each turn, as the setup rows are.
3. **The plan:** `plan?` — each provider's windows, percent used, reset in the operator's zone; the
   prompt prints what is left too, so the model does no arithmetic. `lastSubscriptionUsage`
   (`useSubscriptionUsage.ts`) keeps the newest answer of any poll, so a turn asks for nothing. A window whose reset
   has passed since that poll is left out.
4. **Pull requests:** `CukSessionRow.pr?` is a list, one entry per repository with a pull request.
   - The CI follows the status line's order: failed, then hanging («CI завис»), then the rest; one the
     token cannot read whole is «невідомий», never green.
   - New comments count both kinds the status line counts: those the loop passes and those from authors
     without access. «Петля чекає оператора» is the loop's `paused` or `manual_ready`.
   - A merged or closed pull request says only that. One the host was not read for has the number from its
     stored address and «стан невідомий».
5. **The schedule's results:** `CukScheduleRow.last?` from a new `ScheduledTask.lastRun?`, which the api
   adds to the task list: one query for all tasks (`RegistryService.lastScheduleRuns`). The store could
   not give it (it has the runs of opened tasks only), and N requests per turn were ruled out. The list is
   already published on every change of a run, so it stays current. The reason is the screens' own sentence
   (`cuk.schedule.reason.*`); the raw error text (`detail`) stays in the task's history.
   - *Rejected:* reading `scheduleRuns(id)` per task; keeping the last run in the store from
     `schedule_run_update` alone (empty after every start).
6. **The assignee:** `assignee?` is a name from `members?`, the selected workspace's names (100 at most).
   - It is resolved in the workspace of the **project** the card is filed in (`findAssignee`): as the
     roster prints it, else either of the person's names, else a word of one. Nobody, or several, is a
     refusal in the transcript instead of a card. Two people with the same display name are several.
   - It is resolved when the answer arrives, so the card shows the person's full name as the board has it, and
     again on «Виконати»; if the roster cannot be read then, the card goes back to waiting.
   - Core refuses an `assignee` that is not a string (`field_not_name_string`).
   - **`agent.start` accepts only the operator.** For another person the launch would file the card and
     then fail on the claim. ЦУК says so and offers `task.create`; if the model sends it anyway, the
     executor refuses before filing.
     *Rejected:* filing for the operator, launching, then reassigning: the database refuses an assignee
     change of an active card.
   - Without a name, or with «я», the card is the operator's, as before.
7. **Compatibility:** every new field is optional. An older window sends none and the prompt prints
   «невідомо» for the findings, the plan and the members, «запусків не видно» for a task without `last`.
   An empty findings list is «жодної», a different answer.
8. **Caps** (`cuk.controller.ts`): 20 findings, 100 members, 10 pull requests per session, 10 providers
   and 10 windows each; a title and a reason 200 characters, a summary 600.
9. **Contract:** three rules (what «що горить?» looks at; the limit only from the windows; nothing
   promised that is not in the vocabulary) and the `assignee` field.
10. **Privacy:** names only. A member whose profile cannot be read (the board would show an id) and a
    name that contains `@` are left out of `members`, and the board rows, which printed the id, now leave
    the assignee empty for such a person.

## Changes

- **core:** `CukPrRow`, `CukPrCi`, `CukFindingRow`, `CukFindings`, `CukPlanRow`, `CukScheduleLast`;
  `CukContext.findings / plan / members`; `ScheduleLastRun`, `ScheduledTask.lastRun`; `assignee` in
  `task.create` / `agent.start`.
- **api:** `lastScheduleRuns`, `lastRun` in `GET /api/schedules` and `schedules_update`; the rebuild and
  the caps; the prompt's lines and rules.
- **ui:** `cukPrRows`, `cukFindings`, `cukPlanRows`, `cukMemberNames`, `cukScheduleRows` with the last
  run; `lib/cuk-assignee.ts`; `stores/cuk-chat.ts` (`propose`, `assigneeOf`); «Виконавець» on
  `CukActionCard.vue`; five `cuk.*` strings in each language.

## The digest's size

`buildCukTurn` without the contract, before and after, on one synthetic set: 30 sessions (20 with a pull
request), 30 board cards, 20 findings, 10 scheduled tasks with a last run, one provider with two windows,
8 members.

| | Characters | Bytes (UTF-8) |
|---|---|---|
| Before | 9 125 | 13 531 |
| After, an older window's digest | 9 445 | 14 114 |
| After, everything sent | 13 875 (+52 %) | 21 256 |

Of the 4 430 characters over the older window's digest: findings 2 482, last runs 966, pull requests 687,
the plan 160, members 135. The contract, sent once per conversation, was 11 119 characters and 12 731 when
measured; about 60 more were added after (how to word a reset time).

## Verification

- **Tests.** New or extended: `cuk-actions.spec.ts` (core); `cuk-chat.spec.ts`, `cuk-controller.spec.ts`,
  `schedules.spec.ts`, `registry.schedules.spec.ts` (api); `cuk-work-state.spec.ts`, `schedules.spec.ts`
  (ui). Three more ui specs only got mocks for the stores ЦУК now reads. Runs: core 853 passed, ui 1 758
  passed, the four api specs above 99 passed; the whole api suite was left to CI. Typecheck of core (its
  build), api and ui is clean.
- **Live preview** (seeded sessions and findings, a real `omp`; the scheduled tasks and their runs were
  written into the preview's own database):
  - «що горить?» named the pull request with a red CI and a conflict, the one whose loop waits, the three
    waiting sessions, the failed night run with its time, and the findings by kind with the
    vulnerability first;
  - «скільки лишилось ліміту?» gave both windows of the real plan. The first answer printed the reset as
    an ISO time, so the contract now asks for words, and the second said «сьогодні о 15:10»;
  - «що зробив розклад?» told the failed run, the finished one with its summary, and that the reminder
    has no runs;
  - «заведи … на olia-dev» made a card with «Виконавець»; «Виконати» passed her id to the board store
    and wrote the line with her name. «На Марію» was answered with who is there; «запусти агента,
    виконавець — olia-dev» with the rule and a `task.create` card instead.
- **Injected, not real, in the preview:** the pull requests' states, the workspace with its members, and
  the board's insert (the preview has no cloud and no Git host).
- **Not verified:** a card with an assignee written to the real cloud board; the pull requests' states
  from a real host; the action card and the answers in English; the Electron build.

## Documentation impact

- `kermanych/README.md`, «ЦТ — the avatar's central terminal»: what ЦУК knows of the work's state, and a
  card for someone else. The other mentions of ЦУК in the README were read; none describes its digest.
- `docs/specs/2026-11-04-cuk-control-console.md`: a note that decisions 3 and 5 are extended here.
