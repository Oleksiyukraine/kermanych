# «Тестування»: test accounts and settings on the testing page

- **Branch:** `feature/move-test-credentials-to-testing`
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-03) and
  approved the same day; implemented on this branch.
- **Scope:** `apps/ui` only (the «Тестування» page, the «ШІ-команда» agent pages, «Увійти як», the
  run start dialog), i18n `uk` / `en`, `kermanych/README.md`, the «Тестування» design README. No api,
  database or cloud change.
- **Builds on:** `docs/specs/2026-12-02-testing-scenarios.md` (decision 13: the scenario agent shares
  the tester's settings), `docs/specs/2026-12-03-testing-page-implementation.md`,
  `docs/specs/2026-11-04-qa-tester-agent.md` (decisions 4, 5, 14: the settings card),
  `docs/specs/2026-11-18-faster-tester-runs.md` (model and effort),
  `docs/specs/2026-11-08-synergy-login-and-session-env.md` («Увійти як»).

## Goal

The operator (2026-12-03), after trying «Тестування»: entering test credentials on «ШІ-команда →
Агенти → Тестувальник» is inconvenient, and «Тестування» itself has no way to do it. Move the
credentials and testing settings into «Тестування».

## Context (before this change)

- `components/settings/TesterPanel.vue` — «На цій машині: тестові акаунти, нотатки й модель»: accounts
  (name or role, login, password, note; ↑ / ↓ / ✕), «Сторінка входу», «Нотатки для тестувальника»,
  «Модель», «Зусилля», Save / Cancel. Rendered only by `AiAgentPage.vue` for `tester` at the project
  scope, at the bottom of a long page about the agent
  (`docs/design/2026-12-03-testing-settings/screens/ai-team-tester-panel-current@1280.png`).
- The data is machine-local per project: `GET` / `PUT /api/tester/projects/:id`, SQLite
  `tester_accounts`, `tester_settings`. Three consumers read it: the QA-checklist «Тестувальник», the
  scenario agent «Тестування за сценарієм», and «Увійти як» in every session browser of the project.
- `TestingPage.vue` has no entry to these settings
  (`docs/design/2026-12-03-testing-settings/screens/testing-current@1280.png`). Its start dialog says in
  plain text «Модель і акаунти — з налаштувань «Тестувальника» проєкту»; the scenario agent's page
  in «ШІ-команда» has no settings block at all.
- `KSignInBar.vue` with no accounts links to `/ai-team/agents/tester` («Додати у «Тестувальнику»»).
- No earlier attempt at this move in the history.

## Decisions

The proposed spots were shown on the live page
(`docs/design/2026-12-03-testing-settings/screens/testing-proposed-spots@1280.png`).

### 1. The settings move to «Тестування»; «ШІ-команда» keeps a link

The form lives only on «Тестування». The «Тестувальник» and «Тестування за сценарієм» pages in
«ШІ-команда → Агенти» (project scope) show one line instead: «Акаунти, сторінка входу, нотатки й
модель — у «Тестування» → Налаштування» with a link that opens them for that project.

Rejected: the same form in both places (two homes for one set of data); removing it without a trace
(the old path dead-ends).

### 2. Entry: a row pinned to the bottom of the rail

«⚙ Налаштування тестування», a labelled row pinned under the scenario list in the left rail, always
visible while the rail is. Disabled with no project selected, like «+ Нове тестування».

Rejected: an icon-only ⚙ next to the rail title (easy to miss — the very complaint).

### 3. The form opens in the centre, like the scenario editor

The centre shows the settings; the URL carries `?settings=<projectId>`; the rail stays. Leaving with
unsaved changes (another scenario, a run, «+ Нове тестування», another tab) asks first, exactly as the
editor does. The bar has «Закрити» (back to the remembered scenario), «Скасувати зміни» (the form
returns to what is saved) and «Зберегти».

Rejected: a modal (cramped for the account list, and it hides the scenarios whose steps name the
accounts).

### 4. Everything moves, unchanged

Accounts, sign-in page, notes for the tester, model and effort — one block for both testing agents and
«Увійти як». Same storage, same api, same behaviour (passwords masked, «Показати», Save / Cancel, the
api drops rows without a name or login). Only the title and lead text say that the settings serve both
testers and «Увійти як».

Rejected: only accounts and sign-in page (settings split across two pages).

### 5. Every pointer leads to the new place, and the start dialog warns about no accounts

- «▶ Запустити»: the plain-text hint becomes a link «Налаштування тестування» that closes the dialog and
  opens the settings. When the project has no accounts on this machine, the dialog also shows «Акаунтів
  на цій машині немає — агент проходитиме без входу». Not a refusal: a public app needs none. While the
  settings are read nothing is shown (no empty state while loading); a failed read shows the error
  line.
- «Увійти як» with no accounts links to the new place for the session's project.
- Texts naming «налаштування «Тестувальника»» (the `noForm` notice of «Увійти як», the agents' «Що
  отримує» inputs) name «Тестування → Налаштування» instead.

Rejected: links only, without the warning (a run without accounts is found out mid-run).

### Settled without a separate question (open to correction)

- **A link into another project.** `?settings=<projectId>` selects that project once when it differs
  from the sidebar's, as a `?run=` link does today; picking another project afterwards closes the
  settings (what was open belongs to the old project).
- **During a run.** Saving changes affects runs started afterwards; a running agent got its account
  list at start, but a password it types later is read when it types it — as today.
- **Both builds.** The settings work wherever the local api runs, as now: desktop app and web build.
- **No backfill, no migration.** The data stays where it is.

## Changes

### UI (`apps/ui`)

- `components/settings/TesterPanel.vue` → `components/testing/TestingSettings.vue`: the same form, a
  `dirty` emit for the page's leave guard, a title and lead for the centre of the page. The old file is
  deleted.
- `pages/TestingPage.vue`: the rail's bottom row, the `settings` mode in the URL (also kept out of the
  «nothing open → remembered scenario» redirect), the leave guard extended to it, the one-time project
  switch for a link into another project.
- `components/settings/AiAgentPage.vue`: the link line instead of `TesterPanel` for `tester` and
  `scenario-tester` at the project scope.
- `components/testing/TestRunStartDialog.vue`: the settings link and the no-accounts warning (read with
  `useLoadPhase`, per AGENTS.md / README → Async states).
- `components/kit/KSignInBar.vue`: the empty-state link to the new place.
- A route helper next to `testRunRoute` in `lib/tester.ts` (`testingSettingsRoute(projectId)`) used by
  every link.
- i18n `uk` / `en`: the panel's keys move from `tester.panel.*` to `testing.settings.*`; the new rail
  row, link line, start-dialog link and warning; the changed texts of decision 5.

### Docs

- `kermanych/README.md`: «Тестувальник» → **Settings** (where they are now), «Тестування» (the
  settings row, the start dialog warning), «Агенти» (the link instead of the block).
- `docs/design/2026-12-02-testing/README.md`: the settings view in «Screens».

## Verification

- `pnpm exec vue-tsc --noEmit` in `apps/ui` — clean.
- `vitest run --maxWorkers=4 test/i18n-completeness.spec.ts test/i18n-plural.spec.ts test/sign-in.spec.ts
  test/tester-view.spec.ts test/testing-store.spec.ts test/testing-view.spec.ts` — 63 tests pass.
- Live preview (`.kermanych/preview.json`), 1280 wide; screens in
  `docs/design/2026-12-03-testing-settings/screens/`:
  - no project → «⚙ Налаштування тестування» disabled;
  - «ШІ-команда → Агенти → Тестувальник» (project scope) shows the link line instead of the form
    (`ai-team-tester-link@1280.png`);
  - `?settings=<Acme Web>` opened with «Kermanych» selected switches to «Acme Web» and shows its
    settings (`testing-settings@1280.png`); picking «Kermanych» in the sidebar afterwards closes
    them and does not switch back;
  - an account added → «+ Нове тестування» asks «Відкинути зміни?» with the settings' text;
    «Скасувати» keeps the form; «Зберегти», reload — the account is there;
  - with a scenario put into the store from the console (the preview has no cloud) and the start
    dialog opened from the console (the web build disables «▶ Запустити»): with one account no
    warning; its link closes the dialog and opens the settings; with the account removed the
    warning shows (`start-no-accounts@1280.png`); «Закрити» returns to the remembered scenario.
- Not verified here: the «Увійти як» empty-state link — the session browser exists only in the
  desktop app; it uses the same `testingSettingsRoute` as the checked links.
