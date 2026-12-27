# «Поради»: Kermanych checks how fully a project is set up and suggests unused features

- **Date:** 2026-12-25
- **Branch:** `feature/extend-tsuk-setup-and-usage-hints`
- **Scope:** `packages/core` (the rules, the types, the ЦУК context rows), `apps/api` (local tables,
  the daily check, routes, a socket event), `apps/ui` (a feed kind in «Центр сповіщень», the setup
  view over the console, the toast, the project menu item, two Settings switches, ЦУК places and
  context, the local feature counter, i18n `uk` / `en`), `kermanych/README.md`,
  `docs/analytics/tracking-plan.md`. No cloud migration.
- **Status:** decisions agreed with the operator in the deep-analysis interview (two forms,
  2026-12-24 and 2026-12-25). Task 1 implemented on `feature/add-project-setup-advice` (2026-12-26),
  see «Task 1: what was built». Task 2 implemented on `feature/feature-usage-advice` (2026-12-27), see
  «Task 2: what was built»; «Task 2: additions» holds what the merged code and the operator's answer
  of 2026-12-27 added to it. The order of the two kinds in one check was changed after task 2, on
  this branch: see «After task 2».
- **Mockup:** `docs/design/2026-12-25-cuk-advice/setup-card-and-view@1280.png` (on the branch
  `feature/extend-tsuk-setup-and-usage-hints` only): the yellow frames (①) are the chosen shape; the blue cards (②) are the rejected one.

## Goal

The operator asked for two additions to ЦУК:

1. From time to time Kermanych checks how fully a project is set up and suggests finishing it
   (worktree, «Посіпака», integrations, MCP, …).
2. From time to time Kermanych suggests features, based on how the user actually uses the app.

## Context

- **What exists today.**
  - Passive marks: the «Посіпака» and MCP icons on a sidebar project row
    (`docs/specs/2026-12-17-sidebar-minion-link.md`, `2026-12-18-sidebar-mcp-link.md`), the
    «Підготовка worktree» block in Settings → Проєкт → «Файли сесії» with its agent-run
    «Налаштувати» (`docs/specs/2026-12-03-project-worktree-setup.md`).
  - The «Розпочати» checklist (`stores/onboarding.ts`): 9 cards, 8 of them manual "seen it" ticks.
  - «Центр сповіщень», the left column of ЦТ: one feed of three kinds
    (`lib/notification-feed.ts`: `skill-improvement`, `schedule-slip`, `app-update`), an unread
    count and the avatar's dot (`stores/notification-center.ts`). A view opens over the console,
    one at a time (`AssistantLauncher.vue:152-186`).
  - A slip's arrival is announced by `announceSlip` (`notification-center.ts:189-208`): a toast
    with «Переглянути», a Dock bounce and a system notification while the window is unfocused.
- **What does not exist.** No tips surface, no local record of feature use, no project-level read
  of `.kermanych/preview.json` (only `ProjectWorktreeSetup.previewSetup`, which cannot tell a
  missing file from a valid one without `setup`), no system schedule (every slip belongs to a
  user-created task). No earlier attempt at this feature was found;
  `docs/specs/2026-11-18-first-run-and-project-wizard.md` only defers «ЦУК як довідник».
- **PostHog cannot feed this.** `lib/telemetry.ts` only sends; reading needs a personal API key
  users do not have, and it is off without `VITE_POSTHOG_KEY` or when the user switches it off.
- **The api can read everything the check needs.** Local SQLite (`registry.service.ts`), the
  bound checkouts, and the cloud through `AuthService.cloudClient()` (as
  `SupervisorService.projectWorktreeSetup` does, `supervisor.service.ts:7232-7257`).
- **Integrations are connected by the workspace owner only**
  (`ManagementIntegrationsPage.vue:609-610`, `canConnect = isOwner`); other members can only add
  their own token to an integration that exists.
- **ЦУК navigates only to `places()`** (`stores/cuk-chat.ts:167-190`): 6 tabs, the Менеджмент
  sections and the 18 settings panes. It cannot open «Тестування», a «ШІ-команда» section, the
  project's MCP servers or the «Посіпака» page.
- **The operator's machine on 2026-12-24** (read-only look at `~/.kermanych/kermanych.sqlite` and
  the main checkouts, so the file numbers are approximate): 11 bound projects; `worktree.json` in
  2–3; `preview.json` in 4 of 6 Web/Mobile; MCP in 5; «Посіпака» active in 6; test accounts in 4;
  one project without `GIT_TOKEN`. In 30 days, 476 sessions: 145 schedule, 85 minion, 72 deep
  analysis, 42 where the agent installed dependencies itself, 0 native, 0 tester, 0 synergy and 0
  test runs ever.

## Decisions

Settled with the operator unless marked otherwise.

1. **A tip is a card in «Центр сповіщень» plus an in-app toast.** A new feed kind, counted as new
   and marked by the avatar's dot like the others. The toast has «Переглянути», which opens ЦТ on
   the card.
   - *Rejected:* a card without a toast (my recommendation; the operator chose the toast); ЦУК
     writing into its conversation (the transcript lives in memory and «Новий чат» clears it); a
     line in ЦУК's greeting (seen only before the first message).
2. **The toast is in-app only.** No Dock bounce and no system notification. A tip raised while
   the window is unfocused or hidden shows its toast when the window gets focus again.
   - *Rejected:* all three signals like a schedule slip (a tip is not urgent); toast plus Dock.
3. **Rules in code, no model.** A fixed catalogue of setup checks and of feature tips, each with
   a condition on real state; the texts are i18n keys (`uk` / `en`). Nothing is spent from the
   subscription and it works without `omp`. The model takes part only when the operator asks ЦУК
   (decision 11).
   - *Rejected:* a fast-model call wording every tip; a built-in scheduled agent that analyses
     weekly (a full agent session from every user's plan).
4. **A quiet check once a day; cards are rare.**
   - The check runs 2 minutes after start when the last one is 24 hours old or older, then hourly
     with the same rule. The time of the last check is stored, so a restart does not repeat it.
   - A setup card for a project: at most once in 7 days per project.
   - A feature tip: at most one in 3 days, over all tips.
   - «Пізніше» hides the card for 14 days. «Не цікаво» turns that item off for good.
   - What is fixed disappears by itself: a card whose reason is gone is removed at the next check
     and whenever its view is opened.
   - *Rejected:* a weekly digest (one long record is easy to ignore whole); on request only.
5. **The setup list has three groups.** Only the first two count in «налаштовано на N з M».

   | Group | Item (`key`) | Applies to | Done when | The button opens |
   |---|---|---|---|---|
   | Обов'язкове | Тека на цій машині (`folder`) | every project | the project is bound and the folder exists | the project wizard in connect mode |
   | Обов'язкове | Доступ до git (`git`) | bound | `GitCredentials.source(project)` is a token, or an account that is signed in and that the host says can see the repository (amended 2026-12-27) | Settings → Проєкт → «Git Налаштування» |
   | Рекомендоване | Підготовка worktree (`worktree`) | bound | `.kermanych/worktree.json` on the fork ref parses and has `setup` | Settings → Проєкт → «Файли сесії» (its «Налаштувати» launches the agent) |
   | Рекомендоване | Живе прев'ю (`preview`) | platform Web or Mobile | `.kermanych/preview.json` on the same ref passes `parsePreviewConfig` | «Агенти» with the project selected; the text says: a session's «Прев'ю» row → «Доручити агенту» |
   | Рекомендоване | MCP-сервери (`mcp`) | bound | `McpService.summary()` lists at least one server | «ШІ-команда» → «MCP-сервери», project scope |
   | Рекомендоване | Тест-акаунти (`testAccounts`) | platform Web or Mobile | `tester_accounts` has a row for the project | «Тестування» → its settings (`testingSettingsRoute`) |
   | Рекомендоване | Політика документації (`docsPolicy`) | every project | `docs_required` is on | Settings → Проєкт → «Основне» |
   | За потреби | «Посіпака» (`minion`) | bound | the project is in `minion_projects` | «ШІ-команда» → «Агенти» → «Посіпака», project scope |
   | За потреби | Трекер (`tracker`) | the workspace | a Jira, Linear or Plane integration exists and this machine has its token | Менеджмент → «Integrations» |
   | За потреби | Slack (`slack`) | the workspace | the Slack integration exists | Менеджмент → «Integrations» |
   | За потреби | Навички й тригери проєкту (`projectSkills`) | bound | a project-scope skill or trigger, or a repository skill, exists | «ШІ-команда» → «Навички», project scope |
   | За потреби | «Пульт» (`remote`) | this machine | the remote is on and a phone is paired | Settings → Застосунок → «Пульт» |

   - *Rejected:* only the four items the task names plus git; the wide list with everything
     counted (a project where «Посіпака» is off by choice never reaches 100 %).
6. **One card per project, opening the list over the console.** The card reads «<проєкт>
   налаштовано на N з M. Бракує: …» with «Пізніше» and «Не цікаво». A click opens the list in
   three groups over ЦУК, each missing item with its button (mockup, ①).
   - The same list opens at any time from the project's sidebar menu: **⋮ → «Стан
     налаштування»**.
   - «Не цікаво» on one item in the list takes it out of the count for that project; the item
     stays in the list, greyed, with «Повернути».
   - «Не цікаво» on the card turns setup cards off for that project. The menu item still opens
     the list.
   - *Rejected:* a card per missing item (four gaps give four cards and no overall picture); one
     card for all projects (11 projects in one window on the operator's machine).
7. **Nobody sees an item they cannot act on.**
   - `tracker`: the owner sees «Підключити» while no integration exists. Any other member sees
     the item only when an integration exists and this machine has no token for it («Додати
     токен»).
   - `slack`: only the owner sees it while it is not connected.
   - *Rejected:* showing them to everyone with «підключає власник воркспейсу»; the same button
     for everyone, which ends in a refusal.
8. **Feature tips rest on a local counter of feature use and on session data.** Kermanych records
   locally, in SQLite, which feature was used on which day, at the same call sites that send the
   PostHog event but regardless of the PostHog switch. Nothing leaves the machine. Session-shaped
   features are read from the `sessions` table, which already has history.
   - *Rejected:* session data only (blind to voice, the terminal, the session browser, screen
     capture, ЦУК); a rotating «порада дня» with no link to use.
9. **Two lists of tips; the ones with a reason come first.** A tip shows only when its feature
   was not used in the last 30 days.

   With a reason (a signal says the feature is needed now):

   | Tip (`code`) | Condition, over the last 30 days | The button opens |
   |---|---|---|
   | `worktree-setup` | the agent installed dependencies itself (`sessions.self_install`) in 3+ sessions of a project without a worktree `setup` | Settings → Проєкт → «Файли сесії» of that project |
   | `minion` | 5+ cards in the backlog of bound projects, and «Посіпака» is active in none of them | the «Посіпака» page |
   | `tester` | 5+ sessions opened a PR in Web or Mobile projects, and no «Тестувальник» run | «ШІ-команда» → «Агенти» → «Тестувальник» |
   | `live-preview` | a Web or Mobile project has a valid `preview.json` and 3+ sessions, and no preview was started | «Агенти» |
   | `deep-analysis` | 10+ sessions launched from a task, none with «Глибокий аналіз» | «Агенти» (the text names the switch in «Нова задача») |
   | `remote` | agents waited for the operator longer than 30 minutes 10+ times, and «Пульт» is off | Settings → Застосунок → «Пульт» |
   | `dictation` | 50+ messages sent to agents, none dictated | Settings → Застосунок → «Голос» |
   | `findings` | 10+ findings wait for a decision | «Дошка» → «Знахідки» |
   | `schedule` | 20+ sessions and no scheduled task | ЦТ → «Розклад» |

   Introductions (no signal; the feature was never used on this machine): «Синергія»,
   «Тестування» (scenarios), «Дослідження», «Розслідування», «Маркетолог», «Знімок у сесію»
   (desktop only), the terminal, the session browser (Web projects), native sessions, skill
   import.

   - A tip with a reason carries its number in the text («42 сесії за місяць самі ставили
     залежності»).
   - A tip with a reason that was shown and left alone may come back after 30 days if its
     condition still holds. An introduction is shown once.
   - When no tip with a reason is due, one introduction is shown. When the list is exhausted,
     tips stop until a new reason appears.
   - A tip whose feature gets used is removed.
   - *Rejected:* tips with a reason only (Kermanych would never mention «Синергія» or
     «Тестування»); introductions only (a tip would not say why now).
10. **Tips start at once after the update; there is no warm-up and no backfill.** The counter
    starts empty, so a feature without session history (voice, terminal, session browser, screen
    capture, the live preview, skill import) counts as never used on the first day. The operator
    chose this knowingly.
    - *Rejected:* two weeks of collecting before the first counter-based tip (my
      recommendation); filling the counter once from `localStorage` traces.
11. **ЦУК knows the same facts and leads to the exact screen.** Its per-turn context gains the
    setup state of the checked projects and the open tips. Asked «що доналаштувати?», it names
    the missing items and gives `navigate` to each one's place. `places()` gains what it cannot
    open today: «Тестування», the «ШІ-команда» sections (agents, triggers, skills, MCP, helpers),
    the «Посіпака» page and the selected project's testing settings; the ones that are per
    project open at the project scope. No new action kind.
12. **A button opens the right screen; the only agent launch is the existing one.** Worktree
    setup keeps its «Налаштувати» with the «ШІ» mark. Project-level agent setup for
    `preview.json` and MCP is a possible later task, not this one.
    - *Rejected:* building those launches here; tips with text only.
13. **Two switches, on by default,** in Settings → Застосунок → «Сповіщення»: «Пропонувати
    доналаштувати проєкти» and «Радити можливості Керманича». An off switch stops new cards and
    toasts of that kind and removes the ones in the feed; the project menu's «Стан налаштування»
    keeps working.
    - *Rejected:* one switch for both; no switch.

### Settled without a question

- **Name.** The feature is «Поради». The setup card's head is «Налаштування · <проєкт>», a
  feature tip's is «Порада». Wording is a starting point; the operator judges it in the preview.
- **Which projects get a setup card.** Bound on this machine, with a session in the last 30 days
  or with no session at all. An unbound project gets no card (the welcome screen and the wizard
  own that); its list, opened from the menu, shows `folder` as missing with «Підключити» and the
  rest as «після підключення».
- **At most one setup card is raised per day**, the project with the latest session activity
  first, so the first check on a machine with 11 projects does not raise 11 toasts. A card is
  raised only when a counted item (the first two groups) is missing; the third group never
  raises one.
- **One live card per project and per tip.** Raising again updates the record and marks it new.
- **A state that cannot be read is `unknown`.** The item is left out of the count and the list
  says «не вдалося перевірити»; it never shows as missing. Cases: the git host does not answer,
  the cloud does not answer, the fetch fails and no last-known ref exists.
- **`na` items are not listed** (the preview for a Back-end project, the tracker for a
  non-owner).
- **Platform «Не визначено»** gets neither `preview` nor `testAccounts`.
- **State is per signed-in user and per machine,** in the local SQLite, like schedule slips: a
  tip dismissed here can show on another machine. No cloud table.
- **The checks run one project at a time.** The worktree and preview read reuses
  `WorktreeService.forkStart` and `showFile`, with their bounded fetch and per-repository lock.
- **The view reads fresh state** when it opens (`useLoadPhase` + `KSkeleton`); the card shows the
  numbers of the last check.
- **The «Розпочати» checklist does not change.**
- **Retention.** The newest 50 tip records; counter rows for 400 days, as the analytics ledger.
- **A preview build** (`KERMANYCH_PREVIEW`) has no cloud: cloud-backed items are `unknown`.
- **Product analytics.** Two events join the tracking plan: `advice_shown` (`kind`, `code`) and
  `advice_action` (`kind`, `code`, `action`: `view` / `open` / `later` / `dismiss` /
  `mute_item`). The counter needs no new `Feature` value: «Дослідження» is read from the sessions
  (`kind = 'chat'`), and every other counted feature already has one.

## Implementation

- **core** (`packages/core/src/advice.ts`, pure and tested):
  - types: `SetupItemKey`, `SetupGroup`, `SetupItemState` (`done` / `missing` / `unknown` /
    `na`), `SetupItem`, `ProjectSetup` (`items`, `done`, `total`, `checkedAt`), `Advice`
    (`id`, `kind: "setup" | "feature"`, `code`, `projectId?`, `params`, `at`, `seen`),
    `AdviceSettings`, the fact shapes the rules take;
  - rules: `setupItems(facts)`, `setupScore(items)`, `featureTips(facts)`,
    `dueAdvice(state, now)` (decisions 4 and 9 and the one-per-day rule);
  - the cadence constants;
  - `cuk-actions.ts`: `CukContext` gains `setup` rows and `advice` rows.
- **api** (`apps/api/src/advice/`):
  - registry tables, additive: `advice` (the records), `advice_state` (per user: last check, per
    project and per code the last raise, snooze-until, muted, muted items), `advice_settings`,
    `feature_use` (`user_id`, `feature`, `day`, `count`);
  - `AdviceService`: the hourly tick with the 24-hour rule, the fact gathering, the routes'
    logic; it publishes `advice_update` (the whole list) on the socket;
  - `http/advice.controller.ts`:
    - `GET /advice`, `POST /advice/seen`, `POST /advice/:id/later`, `POST /advice/:id/dismiss`;
    - `GET /advice/setup` (the last check's summaries, for ЦУК), `GET /advice/setup/:projectId`
      (fresh, for the view), `POST` and `DELETE /advice/setup/:projectId/items/:key/mute`;
    - `GET` and `PUT /advice/settings`;
    - `POST /advice/features/used` (task 2);
  - `cuk/cuk-prompt.ts`: the context lines and one rule on answering setup questions.
- **ui:**
  - `stores/advice.ts`; `lib/notification-feed.ts` gains `{ kind: "advice" }` (time, unseen,
    project for the scope filter); `stores/notification-center.ts`: the feed, the toast
    (decision 2), `openSetupProjectId` among the one-at-a-time views;
  - `components/assistant/AdviceCard.vue` (both kinds), `SetupAdviceView.vue` (the list),
    hosted by `AssistantLauncher.vue`; async actions through `useAsyncAction`;
  - `lib/row-menu.ts` `projectMenu`: «Стан налаштування»; `MainLayout.vue` handles it;
  - `SettingsPage.vue`, «Сповіщення»: the two checkboxes, outside the `hasDock` block so the web
    build has them too;
  - `stores/cuk-chat.ts`: the new places and the context rows; `CukAssistant.vue`: the template
    «Що доналаштувати в цьому проєкті?» in the group «Стан»;
  - `lib/telemetry.ts`: the two events; in task 2 `trackFeature` also records locally (a
    fire-and-forget call, not gated by `telemetryOn`), and `prompt_sent` is counted too;
  - i18n `uk` / `en`.

## Order of work

Two tasks, each leaving the product working:

1. **Setup completeness and the «Поради» plumbing.** Decisions 1–7, 11–13 (the first switch),
   the tables except `feature_use`, the card and the view for the setup kind, the menu item, the
   ЦУК places and setup context, the two analytics events, the docs.
2. **Feature tips.** Decisions 8–10, `feature_use` and the local recording, the tip catalogue,
   the feature card, the second switch, the tips in ЦУК's context, the docs.

## Verification

- **core tests:** every item's state from its facts, per platform and per role; the score leaves
  out the third group, muted, `unknown` and `na` items; the cadence (7 days per project, one card
  a day, 3 days between tips, 14 days of «Пізніше», the 30-day return, an introduction only
  once); every tip's condition at and just under its threshold.
- **api tests,** against a temporary git repository with an `origin`: `worktree` and `preview`
  read from the fork ref, not the working tree; an unreachable host gives `unknown`; the check
  does not repeat after a restart inside 24 hours; «Пізніше», «Не цікаво», the item mute and the
  switches; a fixed item removes its card; the counter sums by day.
- **ui tests:** the feed merge and the new count with the new kind; both locales have every item
  and tip key.
- **Live preview:** the card and its toast; the list over the console in three groups; a button
  opening its screen with the project selected; «Пізніше» and «Не цікаво»; the menu item; the
  switches; ЦУК answering «що доналаштувати в цьому проєкті?» with the missing items and a
  working `navigate`; dark and light themes. Leave the preview on ЦТ with a setup card open.
- Typecheck of `apps/api` and `apps/ui`.

## Risks

- **A card that is read and left alone comes back weekly.** That is decision 4; «Не цікаво» and
  the switch are the way out.
- **First-day introductions can name a feature the user already uses** (decision 10). It happens
  once per feature, and using the feature removes the tip.
- **The daily check fetches every bound repository's base branch** and asks the git host about
  each project's credential. Both are bounded by existing timeouts and run one project at a
  time; a failure gives `unknown`, not a wrong tip.

## Documentation impact

- `kermanych/README.md`: «ЦТ — the avatar's central terminal» gains «Поради» (what is checked,
  the groups, the cadence, the switches, the menu item, that the counter is local); the sidebar
  row menu list gains «Стан налаштування»; the ЦУК paragraph lists the new places.
- `docs/analytics/tracking-plan.md`: the two events and the new `Feature` values.

## Task 1: what was built (2026-12-26)

Decisions 1–7, 11–13 (the first switch) and «Settled without a question», as written above except
for what follows.

### Different from the text above

- **A fifth item state, `blocked`.** «Після підключення» needs a state of its own: `na` rows are not
  listed and `unknown` says «не вдалося перевірити». Without the folder every other listed item is
  `blocked`, so the count is «0 з 1».
- **`SetupItem` also carries `reason` and `note`.** `reason` (`invalid`, `no_token`) changes the row's
  words and button; `note` is what was found (the path, the `setup` command, the login, the
  servers' names), as the mockup shows on done rows.
- **`advice_settings` is per user**, not one row per machine like the neighbouring settings, because
  the rest of the state is per signed-in user.
- **A git account the host did not answer about is `unknown`.** A signed-in account the host says
  cannot see the repository (`reachable: false`) is still `done`: decision 5 asks only that the
  account is signed in. Reconsidered on 2026-12-27: see «Task 2: additions».
- **A project whose workspace does not list the signed-in user is not checked and gets no card.** The
  local registry can hold projects of another account of the same machine.
- **A card stays when an item it names cannot be read at the next check.** «Gone» needs an answer, not a
  failure.
- **ЦУК reads the selected project's setup at once when no check has reached it yet**, one time; the
  other projects come from the last check.
- **ЦУК's places moved to `lib/cuk-places.ts`**, beside the map from a setup item to its place, so the
  list's buttons and `navigate` cannot lead to different screens.
- **The analytics `action`:** `view` is «Переглянути» in the toast, `open` is the card (`code: setup`) or
  an item's button (`code` = the item key). «Повернути» sends nothing.

### Verified

- `packages/core/test/advice.spec.ts`: every item's state per platform and role, the count, the cadence.
- `apps/api/test/advice.spec.ts`, against a temporary repository with an `origin`: both files read from
  the fork ref and not from the checkout; an unreachable origin, host and cloud; no second check
  within 24 hours after a restart; one card a day and one in 7 days per project; «Пізніше», «Не
  цікаво», the item mute, the switch; a finished item removes the card.
- `apps/ui`: the whole suite, with new tests for the feed, the toast held until focus, the store, the
  places and both locales' item texts. Typecheck of `apps/api` and `apps/ui`.
- Live preview, with a project bound to a temporary repository: the first check at 2 minutes raised the
  card and the toast; «Переглянути» opened ЦТ on it; six item buttons (preview, MCP, test accounts,
  documentation policy, «Посіпака», «Пульт») opened their screens with the project selected; the mute
  and «Повернути»; «Пізніше» and «Не цікаво»; the project menu item; the switch in the web build; the dark
  and light themes; ЦУК answered «Що доналаштувати в цьому проєкті?» and opened the first item's screen.
- **Not verified live:** the tracker, Slack and the project's skills and triggers, because a preview has
  no cloud (covered by the api tests against a fake cloud); the desktop build.

## Task 2: additions (2026-12-27)

Written after task 1 merged (PR #475), from the merged code and one answer of the operator.

### Decided by the operator

- **A signed-in git account that cannot see the repository is `missing`.** Today `gitItem`
  (`packages/core/src/advice.ts`) returns `done` for `reachable: false`. It becomes `missing` with
  the reason `no_access` and the note `@login`; the row says the account does not see the
  repository, and its button opens the same place, Settings → Проєкт → «Git Налаштування».
  `reachable: undefined` stays `unknown`.
  - *Rejected:* leaving it green (a session with such access cannot push or open a pull request).

### Settled without a question

- **Where each tip's facts come from.** «30 days» is the window of every count below.

  | Tip | Read from |
  |---|---|
  | `worktree-setup` | `sessions.self_install`, per project; the project's `worktree` item is not `done` |
  | `minion` | the cloud's backlog cards of the bound projects; `minion_projects` |
  | `tester` | `sessions.pr_opened` in Web and Mobile projects; `sessions.tester` |
  | `live-preview` | the project's `preview` item is `done`; its sessions; the counter (`live_preview`, `device_preview`) |
  | `deep-analysis` | `sessions.task_id`; `sessions.deep_analysis` |
  | `remote` | `activity_spans` of kind `waiting` longer than 30 minutes; `remote_settings.enabled` |
  | `dictation` | the counter: `prompt_sent`, `voice_dictation` |
  | `findings` | `session_findings` with the status `open` |
  | `schedule` | the sessions; the `schedules` table |
  | «Синергія» | `sessions.synergy` |
  | «Тестування» | `sessions.test_run`, `test_runs_local` |
  | «Дослідження» | `sessions.kind = 'chat'` |
  | «Розслідування», «Маркетолог» | `sessions.investigation`, `sessions.marketer` |
  | native sessions | `sessions.native` |
  | «Знімок у сесію», the terminal, the session browser, skill import | the counter: `screen_capture`, `terminal`, `session_browser`, `skill_imported` |

- **A fact that cannot be read raises no tip** (the cloud does not answer for `minion`), as with
  the setup items.
- **Desktop-only tips.** The api does not know whether its client is the desktop app. The counter
  call carries the client (`desktop` / `web`), and «Знімок у сесію» is due only when a desktop
  client reported in the last 30 days.
- **A tip's project.** `worktree-setup` and `live-preview` name one project (the one with the
  highest count) and carry its `projectId`, so the feed's scope filter and the button use it. The
  other tips are for the machine.
- **One card per check.** A check raises a setup card when one is due, otherwise a feature tip,
  so one check never raises two toasts. The order was reversed after task 2: see «After task 2».
- **The button.** Each tip opens a `cukPlaces()` id (`lib/cuk-places.ts`). A feature with no place
  of its own (the terminal, the session browser, «Знімок у сесію», native sessions) opens «Агенти»,
  and the tip's text says where the control is.
- **The card.** Head «Порада», the text with the tip's number, one button named after the place,
  «Пізніше» and «Не цікаво». It has no view over the console.
- **State.** `advice_state` rows with the scope `feature:<code>` (raised, snoozed, dismissed), as
  the executor of task 1 suggested; `advice_settings` gains the second column through
  `ALTER TABLE`; `AdviceSettings` becomes `{ setup, feature }`.
- **ЦУК.** `CukContext` gains the open tips as rows (code, the words' parameters, the place), and
  the prompt gains their lines beside the setup lines.

### What task 1 left to extend

- `packages/core/src/advice.ts`: `FeatureAdvice` is declared and never created; `dueAdvice`
  returns only `{ kind: "setup" }`; `AdviceState` has no feature part.
- `apps/api/src/advice/advice.service.ts`: `check()`, `later`, `dismiss` and `card()` handle the
  setup kind only.
- `apps/ui`: `AdviceCard.vue`, `CukNotifications.vue` (line 112) and `toastAdvice` in
  `stores/notification-center.ts` (line 260) render and announce `kind === 'setup'` only; the
  switch lives in `SettingsPage.vue` (the `advicePhase` block of «Сповіщення»).

## Task 2: what was built (2026-12-27)

Decisions 8–10, 13 (the second switch) and «Task 2: additions», as written above except for what
follows. The catalogue is `FEATURE_TIPS` in `packages/core/src/advice.ts`; `featureTips(facts)` answers
for every tip `due`, `off` or `unknown`, and `dueAdvice` picks the one card of the check.

### Different from the text above

- **The backlog and the open findings are counted as they are now,** not as of the last 30 days: the
  number in the card is then the one the screen behind its button shows. The findings are those of every
  project here, so that button (and ЦУК's `navigate` to `board:findings`) clears the header's selection:
  the inbox lists the selected scope only. Findings of another account's projects on this machine are
  not in the number.
- **An introduction needs a feature never used here,** as decision 9 says, not only unused for 30 days.
  «Never» is what the sessions table and the 400 days of the counter still know.
- **A session in the counts is an agent's own** (`kind = 'agent'`): forks, reviews and chats are not. A
  tip leaves out the projects of a workspace the signed-in user is not in, as the setup check does.
- **A `worktree` item the operator took out of the count raises no `worktree-setup` tip:** they already
  answered it.
- **«Пізніше» on an introduction brings it back once after 14 days.** «Shown once» is for one left alone.
- **A live tip is kept true:** each check updates its number and project without marking it new. The card
  goes at once when the counter hears its feature, or when the open setup list finds the worktree setup
  done; for a feature known from the sessions, at the next daily check.
- **The desktop client is a row of `feature_use`,** `client:desktop`, so the table keeps its four columns.
  The route refuses it as a feature's name.
- **`PUT /advice/settings` takes only the switches it changes,** so two flipped at once cannot undo each
  other.
- **ЦУК gets a tip's words, not their parameters:** the texts are the ui's i18n keys, which the api does
  not have.
- **New places, no new action:** `board:findings`, `ai-team:tester`, and two inside the central terminal
  itself, `terminal:schedule` and `terminal:research`. «Дослідження» therefore has a place of its own. The
  board opens «Знахідки» from `?view=findings`. The setup list, the tip's button and ЦУК's `navigate` open
  a place through one function, `lib/open-place.ts`.
- **`countBacklogCards` in `packages/cloud`** is one count query without rows; no migration.

### Known limit

One check raises one card and the setup comes first. With seven or more projects in use that lack
something and whose cards are left unanswered, a setup card is due every day, so no feature tip is ever
raised. «Не цікаво» on a card, or the first switch, makes room. Removed after task 2: see «After
task 2».

### Verified

- `packages/core/test/advice.spec.ts`: every tip with a reason at its threshold and just under it, in use
  and used before; unknown facts; the desktop rule and the Web rule; the priority, 3 days, one card a
  check, 30 days, «Пізніше», «Не цікаво»; `gitItem` for `reachable: false`.
- `apps/api/test/advice.spec.ts`: the counter by day and user and its 400 days; seven of the nine tips from
  recorded rows at the threshold and under it, `live-preview` from a real repository and `dictation` from
  the counter; removal by the counter, by a session and by the setup list; an unreachable cloud; both
  switches; the column added to an old database; the routes' refusals.
- `packages/cloud/test/tasks.spec.ts`: the count query. The whole `apps/ui` suite, with new tests for the
  local counter without a key and with the switch off, the feed and the new count, the toast, the places
  and both locales' tip texts, ЦУК's rows. Typecheck of `apps/api` and `apps/ui`.
- Live preview: after 64 counted messages the first check raised the `dictation` card and its toast;
  «Переглянути» led to it; the button of each of the 19 tips opened its place; «Пізніше» and «Не цікаво»;
  the second switch removed the cards; ЦУК named the open tips on «що порадиш спробувати?» and opened the
  first one's screen; dark and light themes, both locales. All cards but `dictation` were written into the
  preview's database for this.
- **Not verified live:** the desktop build («Знімок у сесію» and the `desktop` client), the backlog count
  against the real cloud (a preview has none), and the `no_access` row.

## After task 2 (2026-12-27)

Changed on `feature/extend-tsuk-setup-and-usage-hints`, after both tasks merged.

- **In one check a feature tip goes before the setup card** (decided by the operator). `dueAdvice`
  asks for the tip first: when its 3 days have passed and one is due, the check raises it;
  otherwise the check is the setup's. One check still raises one card and one toast.
  - Why: with «setup first», seven or more projects in use that lack something keep a setup card
    due every day, so a feature tip was never raised. The operator's machine has 9 candidate
    projects (8 bound with a session in the last 30 days, one with none).
  - What it costs: on a machine where both are always due, setup cards come two days in three
    instead of daily, and the first card after the update is a feature tip, the setup card
    follows the next day.
  - *Rejected:* each kind on its own clock (two cards and two toasts on some days); leaving the
    setup first.
- Two edits of «Task 2: additions» that the merge of task 2 dropped are back: decision 10 names
  the live preview, not «Дослідження», among the features without history, and the analytics note
  says the counter needs no new `Feature` value.
