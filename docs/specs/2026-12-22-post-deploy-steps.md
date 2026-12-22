# «Після деплою»: post-deploy steps on the card, reminded after the merge

- **Date:** 2026-12-22
- **Branch:** `feature/add-post-deploy-checklist`
- **Origin:** the finding «Пропозиція фічі: «Після деплою»» (`25266d50`) from the scheduled
  «Аналіз конкурентів» run of 2026-12-21 (a «Глибокий аналіз» card).
- **Builds on:** `docs/plans/2026-11-04-qa-tester-agent.md` (the card's QA checklist and its SQL
  functions), `docs/specs/2026-11-23-pr-feedback-loop.md` (the background PR poller),
  `docs/specs/2026-10-26-pr-merged-close-prompt.md` (the merged-PR check, «Закрити задачу»),
  `docs/specs/2026-11-24-mobile-remote-control.md` (push to «Пульт»).

## Goal

An agent often ends its work with «після деплою зробіть X»: `npm run m-up`, a CLI backfill,
`sync-index`, a variable in Cloud Run or SSM, `terraform apply`, `supabase db push` to the cloud.
That instruction lives only in the last message or in the card's QA checklist. After the merge the
session is closed and nothing brings it back.

Measured by the finding (omp logs since 1.11, cloud `tasks`, local registry): 33 sessions left such
steps (≈15 FaynoSoft, ≈11 Platinum, ≈7 Kermanych itself — its Supabase migrations); 17 more steps
from 14 sessions were written into `qa-checklist`, a pre-merge list, although they can only be done
after the deploy. Two confirmed misses, both ending in bugs on dev: `npm run m-up` (11.11, found
missing 17.11, hotfix `fix/accept-legacy-variant-group-id`) and `sync-index` (09.12, found 14.12).

The agent records these steps separately; they become a checklist on the card; Kermanych reminds
when the PR is merged and again a day later while steps are left.

## Context (read in the code and the repositories)

- **The card's QA checklist** is the pattern to follow. The agent emits a fenced
  `kermanych-action` block `{ "kind": "qa-checklist", "items": [...] }` on «Створити ПР»
  (`QA_CHECKLIST_DIRECTIVE`, `packages/core/src/task-actions.ts`); `SupervisorService.onRpcEvent`
  parses it (`parseTaskActions`, first block per kind wins via `Live.captured`) and
  `applyTaskArtifact` writes `tasks.qa_checklist` (jsonb) through `qa_checklist_set_if_empty`.
  Ticks go through `qa_checklist_patch_items` (`security invoker`): any member who can read the card
  ticks it, `tasks_guard()` does not object (`20260910090000_task_qa_checklist.sql`,
  `20261104090000_qa_checklist_item_functions.sql`). Only managed task-born sessions get the
  directive; a native session has no event stream to capture the block from.
- **The merge is noticed in two places, both on the machine that holds the session:**
  `PrLoopService` polls every open PR of a session with `prOpened` every 2 min (GitHub, GitLab,
  Bitbucket, with the project's `GIT_TOKEN`) and stops once the PR is merged or closed
  (`pr-loop.service.ts:390`); `SupervisorService.prCheck` / `closeMerged` check on demand when the
  operator opens the session, and «Закрити задачу» retires it (`finishSession`, status `merged`,
  card → «Завершені»).
- **The card's status belongs to the session**: only the assignee's machine writes it
  (`pushTaskStatus`, `tasks_guard`).
- **«Пульт»** pushes per session (`RemoteService.push`, `kind` in `RemotePush`), only while the
  operator is away from the computer.
- **How the workspace's projects deploy** (all on GitHub):
  - fs-back-end: no dev contour since 01.12 (`CLAUDE.md:344`, `deploy-dev.yml` removed); a feature
    merges into `dev`, prod deploys only on a `dev → main` release (`deploy.yml`, 10 releases since
    1.11) — days after the merge;
  - plat-back-end / plat-front-end: Actions «Deploy» on push to `dev`, no `environment:` (no GitHub
    Deployment);
  - platinum-os, fs-admin, kermanych-landing: Vercel (GitHub Deployments); platinum-os also Actions
    `deploy-*` on `master`;
  - Kermanych: no deploy; `supabase db push` is run by hand (`kermanych/README.md`, «Applying a
    migration to the team's project»), so its steps are due right at the merge.
- No earlier attempt: `feature/post-deploy-checklist-reminders` and «Доробка»'s
  `feature/follow-up-task-for-merged-feature` carry no commits.

## Decisions

Settled with the operator in two waves.

1. **Scope: everything but handing steps to the agent.** The `post-deploy` action, the checklist on
   the card, the notification at the merge and the reminder. A person ticks steps (and copies the
   command).
   *Deferred:* «Передати агенту» for dev steps — it rests on how a merged session is resumed, which
   «Доробка» settles. *Rejected:* a minimum without any notifications.
2. **Steps are due at the merge, not at a detected deploy.** Kermanych does not read deployments or
   deploy workflows; the person knows when the deploy happened. Decision 7 covers a deploy that
   comes days later.
   *Rejected:* per-project deploy settings (environments mapped to a merged PR, a GitHub
   Deployment or a workflow on a branch) — recommended, the operator chose the simpler rule;
   GitHub Deployments only (misses plat-*, which has no `environment:`).
3. **The card shows it with a badge, not a status.** The card stays in its column («Завершені» after
   «Закрити задачу») and carries «Після деплою 0/3». Before the merge the badge is neutral; after it,
   amber; once the reminder time passed (decision 6/7), red. All steps done → the badge goes (a
   small ✓ 3/3 stays in the editor). The steps are a block «Після деплою» in the task editor, beside
   the QA checklist. No `task_status` change.
   *Rejected:* a new status / column «Чекає деплою» (enum, `tasks_guard`, Jira/Linear «where next»
   prompts, the session's `merged` transition all change).
4. **Existing QA checklists are left as they are.** No backfill, no one-off command at the deploy of
   this change.
   *Rejected:* a one-off model classification moving the 17 steps out of `qa_checklist`.
5. **The session's own machine watches.** The merge is noticed by `PrLoopService` and by
   `prCheck` / `closeMerged`, as today; that machine writes the merge time onto the card, so every
   teammate's board shows the badge, and it alone fires the notifications. With the app closed,
   the check happens on the next start (the loop's start-up poll).
   *Rejected:* any member's machine (several machines polling one PR, races in the cloud).
6. **A step is: `text` (required), `command`, `environment`, `verify`.** `environment` is a free
   label («dev», «prod», «Supabase cloud»), shown, never matched against anything. `command` gets a
   «Копіювати» button.
   *Rejected:* a single line of text like a QA item.
7. **Notify at the merge and once a day later.** At the merge: a system notification on the
   session's machine «ПР змерджено: N кроків після деплою» and a «Пульт» push when the operator is
   away. 24 h after the merge, with steps left: the badge turns red and the notification + push fire
   once more, once.
   *Rejected:* only the 24 h reminder; only the badge.
8. **«Нагадати завтра».** On the card's block (and as the notification's action where the platform
   allows): moves the reminder 24 h ahead, the badge goes back to amber; any number of times. This
   is the answer for fs-back-end, whose deploy comes with a later release.
   *Rejected:* no snooze; a date picker.
9. **Any project member ticks a step**, as in the QA checklist: who and when is kept on the step.
   No new access rule — the same RLS and `tasks_guard()` as `qa_checklist`.
   *Rejected:* the assignee only (a new check in SQL; prod steps are often run by somebody else).
10. **A later block replaces the list until the merge.** The directive tells the agent to emit the
    block again, in full, whenever the steps change (a migration added after review). Kermanych
    replaces the steps and keeps the tick of a step whose `text` and `command` are unchanged. After
    the merge new blocks are ignored.
    *Rejected:* the QA rule, first block wins.

### Defaults taken without a separate question

- **Which sessions:** managed task-born sessions, as the QA checklist (decision 1 there). Native
  sessions and sessions without a card are not asked; «Посіпака» runs are (they are task-born).
- **When the agent is asked:** `POST_DEPLOY_DIRECTIVE` rides the «Створити ПР» prompt beside the QA
  directive, and the «Закоміти» prompt (decision 10). It says: steps that can only be done after
  the deploy go here, never into the QA checklist; no steps → no block. `QA_CHECKLIST_DIRECTIVE`
  gains the same exclusion.
- **A PR closed without merging:** the steps stay on the card, the badge stays neutral, nothing is
  reminded.
- **The reminder clock** runs on the session's machine: a tick every 10 min (beside the loop's) over
  its task-born sessions whose card has a merge time and open steps; due = `remindAt` or
  `mergedAt + 24 h`; fired once per due time (`remindedAt`), so a restart does not repeat it. A
  snooze written by a teammate is honoured by the next tick.
- **The notification** opens the card in «Дошка». Its texts follow the agent language of the UI
  (`i18n/uk`, `i18n/en`); «Пульт» gets a `post_deploy` push kind with its line.
- **Storage:** `tasks.post_deploy jsonb not null default '{}'`, an additive column; older desktop
  clients ignore it.

## Design of the change

- **core** `task-actions.ts`: `POST_DEPLOY_KIND = "post-deploy"`; `TaskAction` gains
  `{ kind, steps: { text, command?, environment?, verify? }[] }` (validated tolerant, as today:
  blank text dropped, at most 30 steps); types `PostDeployStep` (`id`, the four fields, `done`,
  `doneBy?`, `doneAt?`) and `PostDeploy` (`generatedAt`, `sessionId?`, `prUrl?`, `mergedAt?`,
  `remindAt?`, `remindedAt?`, `steps`); `buildPostDeploy`, `mergePostDeploySteps(prev, next)`
  (decision 10), `postDeployPhase(pd, now)` → `none | pending | due | overdue | done` (the badge,
  decisions 3, 7, 8); `POST_DEPLOY_DIRECTIVE`; the QA directive's exclusion. `Task.postDeploy`.
- **cloud**: migration `…_task_post_deploy.sql` — the column and `security invoker` functions like
  the QA ones: `post_deploy_set(task, value)` (refuses once `mergedAt` is set, keeps ticks by
  decision 10), `post_deploy_patch_steps(task, ids, done)`, `post_deploy_mark_merged(task, at,
  pr_url)` (set once), `post_deploy_snooze(task, remind_at)`, `post_deploy_reminded(task, at)`;
  `toTask` / wrappers in `packages/cloud/src/tasks.ts`; RLS spec beside the QA one.
- **api**: `onRpcEvent` — the `post-deploy` kind is not «first wins»: each new block (by content)
  goes to `applyTaskArtifact` → `post_deploy_set`; a new `post_deploy_update` server event. A small
  `PostDeployService` (the `ScheduleService` shape): listens for the merge from `PrLoopService`
  (a state with `pr.state === "merged"`) and from `prCheck` / `closeMerged`, marks the card merged
  and emits `post_deploy_due`; the 10-min reminder tick (defaults above); pushes `post_deploy` to
  «Пульт». HTTP: tick / untick a step, «Нагадати завтра».
- **ui**: `KKanbanCard` badge (decision 3); `TaskEditor` block «Після деплою» (steps, environment
  chip, command with «Копіювати», `verify`, checkbox, «Нагадати завтра» via `useAsyncAction`,
  ticks via `useOptimisticValue`); a store listener for `post_deploy_due` → dock bounce +
  `Notification` (as `stores/pr-loop.ts`); Kit gallery entries for each badge phase; i18n.
- **remote**: the `post_deploy` push line.
- **docs**: `kermanych/README.md` — the QA checklist paragraph gains «Після деплою»; the merge
  section; «Пульт» push kinds. The migration itself needs `supabase db push` after the merge — the
  first step this feature will carry.

## Verification

- core: parser (valid / blank / unknown / several blocks), `mergePostDeploySteps` keeps ticks only
  for unchanged steps, `postDeployPhase` at each boundary (merge, 24 h, snooze, all done).
- cloud RLS spec: a member ticks, a non-member cannot; `post_deploy_set` refused after the merge;
  `mark_merged` set once.
- api: a block in the output lands on the card; a second block replaces and keeps ticks; a merged
  PR from the loop marks the card and emits `post_deploy_due` once; the 24 h tick fires once and
  not again after a restart; a snooze moves it; a closed-unmerged PR fires nothing.
- ui: `i18n-completeness`, the editor block and badge in the live preview (Kit gallery and a seeded
  card), screenshots of each phase; `vue-tsc`, `tsc`.

## Measurement

Two weeks after release, over managed sessions started after it: cards with `post_deploy`, steps
ticked, cards still red after 3 days, and QA-checklist items that look like post-deploy steps
(the finding's search) — they should fall to near zero.

## Out of scope

- «Передати агенту» (decision 1) — with «Доробка».
- Detecting deploys (decision 2), per-project deploy settings.
- Moving existing QA items (decision 4).
- Native sessions; sessions without a card.
