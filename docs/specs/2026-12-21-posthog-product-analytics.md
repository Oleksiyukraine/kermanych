# Product analytics with PostHog

- **Date:** 2026-12-21
- **Scope:** `apps/ui` (`lib/telemetry.ts`, `boot/telemetry.ts`, the router, stores and components
  that send events, Settings → Застосунок → «Загальне»), `.github/workflows/release.yml`,
  `.mcp.json`, `kermanych/README.md`, `docs/analytics/tracking-plan.md`.

## Goal

The operator wants to understand Kermanych's users better:

1. their first steps — whether it is clear how to start working;
2. which features they use and which they do not know about;
3. where they run into problems.

## Context

- Kermanych had no product analytics. `lib/analytics.ts` and the «Аналітика» page compute
  statistics of the operator's own sessions, locally; PostHog appeared only in the MCP catalog,
  for the «Маркетолог» of client projects (`lib/mcp-catalog.ts`).
- The UI is a Quasar SPA run in Electron (`file://`, hash router) and, for development, in a
  browser. Sign-in is Supabase OAuth (`stores/auth.ts`); the first run is the welcome screen, the
  project wizard and the «Розпочати» checklist (`docs/specs/2026-11-18-first-run-and-project-wizard.md`).
- Every local api request passes `lib/api.ts` `send()`, every toast `orchestrator.notify()`, every
  session change the `session_update` branch of `orchestrator.reduce()`, every screen change
  `Router.afterEach`. There was no global error handler.
- Releases are built by `.github/workflows/release.yml`; Vite inlines `VITE_*` variables from the
  build's environment.

## Decisions

The operator chose 1–4 in the decision form; the others follow from the code.

1. **PostHog US Cloud** (`https://us.i.posthog.com`), where the team's PostHog account already is.
   EU Cloud was chosen first; it would need a separate account and a new project, since PostHog
   cannot move a project between regions. `VITE_POSTHOG_HOST` overrides the host.
2. **On by default, with a switch** in Налаштування → Застосунок → «Загальне» («Надсилати статистику
   використання»), with a note saying what is and is not sent. Device-local (`persisted`,
   `kermanych.telemetry`), like the other screen preferences. Rejected: a consent dialog on first
   launch (gaps in exactly the first-steps funnel the team needs) and opt-in only (almost no data).
3. **Clicks and errors, no screen recording.** Autocapture with `mask_all_text` and
   `mask_all_element_attributes`, rage clicks, dead clicks, exception autocapture plus Vue's
   `app.config.errorHandler`. Session replay, surveys, web experiments and feature flags are off.
   Rejected: session replay — the window shows code, transcripts, terminals and secrets.
4. **Technical person properties only.** The distinct id is the Supabase `user.id`; person
   properties are `sign_in_provider` and `agent_provider`. No email, name or GitHub handle.
   `person_profiles: 'identified_only'`; `reset()` on sign-out.
5. **Off without a key.** `VITE_POSTHOG_KEY` is compiled in; the release workflow sets it from
   the repository *variable* `POSTHOG_PROJECT_KEY` (a project key is public, so not a secret).
   Without it — dev, preview (`IS_PREVIEW`), tests — PostHog is never initialised.
6. **`posthog-js/full/no-external`**: the extensions (exception and dead-click capture) are
   bundled, nothing is loaded from PostHog's CDN at runtime; the desktop app runs no remote code.
7. **No real URLs.** Pageviews are sent by hand from the router with the route name and its
   `section` param only; `before_send` rewrites `$current_url`/`$pathname` (and their `$initial_*`
   person copies) of every event to `kermanych://app/<route>[/<section>]`, drops referrers, and
   replaces `/Users/<name>` / `/home/<name>` in exception stacks. A hash URL carries ids, and the
   desktop app's `file://` path can carry the user's home folder.
8. **Problems are reported without user content.** Failed local api requests send a path template
   (any segment that is not a lowercase route word becomes `:id`, the query is dropped) with the
   status (`0`: the api was unreachable) and the error code; 401s are reported once as
   `session_expired`. Error toasts send their text through `scrub()` (URLs, emails, anything with
   a slash, hex ids, long numbers removed; 200 characters). Both are throttled to once a minute per
   distinct value, so a failing poll does not flood the project.
9. **One event for feature adoption.** `feature_used` with a typed `feature` property, so adoption
   is one breakdown; the funnel steps are separate events. Event and feature names are TypeScript
   unions in `lib/telemetry.ts`, so the code cannot send a name the plan does not list.
10. **Session events from the store, not from launch sites.** `session_started`, `pr_opened`,
    `session_merged`, `session_failed`, `session_paused_by_limit` come from `session_update`
    transitions (pure `sessionEvents(before, after)`), after the snapshot, so they cover every way
    a session starts (task form, trackers, ЦУК, minion, schedules) and never count a session that
    already existed.
11. **Read access for agents.** `.mcp.json` and `.codex/config.toml` register PostHog's read-only
    MCP server (`mcp.posthog.com`) with the same feature set the MCP catalog uses for the
    «Маркетолог». It signs in with a personal API key (`Authorization: Bearer
    ${POSTHOG_PERSONAL_API_KEY}`, the value in the gitignored `.env`; key scopes Read only, one
    project), not OAuth: OAuth needs an interactive `/mcp` sign-in inside each harness, which
    Kermanych's UI does not offer, while a key works at once in omp, Claude Code and codex.

## Changes

- `apps/ui/package.json`: `posthog-js`.
- `apps/ui/src/lib/telemetry.ts` (new): init, the switch, `track`, `trackFeature`, `identifyUser`,
  `forgetUser`, `trackScreen`, `trackSession`, `trackPrompt`, `trackApiFailure`, `trackErrorShown`,
  `captureError`, the scrubbing (`apiPathTemplate`, `scrub`, `sanitizeEvent`).
- `apps/ui/src/boot/telemetry.ts` (new) and `quasar.config.ts`: the boot after `i18n`, before
  `supabase`; registers `app_version`, `client`, `ui_language` and follows the locale; installs the
  Vue error handler on a configured build only.
- `apps/ui/src/env.d.ts`, `apps/ui/.env.example`: `VITE_POSTHOG_KEY`, `VITE_POSTHOG_HOST`.
- Events, per `docs/analytics/tracking-plan.md`: `router/index.ts`, `stores/auth.ts` (also exposes
  `signInProvider`), `pages/LoginPage.vue`, `layouts/MainLayout.vue`, `stores/onboarding.ts`,
  `components/onboarding/WelcomeScreen.vue`, `components/onboarding/ProjectWizard.vue`,
  `stores/board.ts` (`createTask` takes a `via`, passed by the ЦУК, Менеджмент, research and
  Синергія callers), `stores/orchestrator.ts`, `lib/api.ts`, `stores/feedback.ts`,
  `pages/ManagementIntegrationsPage.vue`, and the `feature_used` sites (voice, dictation, browser,
  terminal, remote, MCP editor, skills, findings, testing, assistant overlay, ЦУК, schedules,
  Менеджмент chat, decision form, break game).
- `pages/SettingsPage.vue`, `i18n/{uk,en}/index.ts`: the switch and its note.
- `.github/workflows/release.yml`: `VITE_POSTHOG_KEY: ${{ vars.POSTHOG_PROJECT_KEY }}` in Build.
- `.mcp.json`, `.codex/config.toml`: the `posthog` server, with the bearer key from `.env`.
- `apps/ui/test/telemetry.spec.ts` (new): the gate, the init config, the switch, sign-out reset,
  throttling, path templates, scrubbing, URL rewriting, session transitions.

## Verification

- `pnpm --filter @kermanych/ui typecheck` (vue-tsc): passes.
- `vitest run` in `apps/ui` (`--maxWorkers=4`): 128 files, 1377 tests pass, including the new
  `test/telemetry.spec.ts` (8 tests).
- A dev web build with `VITE_POSTHOG_KEY=phc_localtest` and `VITE_POSTHOG_HOST` pointed at a local
  capture server: opening the login screen sent `$pageview` with `$current_url`
  `kermanych://app/login`, `screen: login`, `app_version: 1.7.0`, `client: web`, `ui_language: uk`;
  pressing «Увійти через GitHub» sent `$autocapture` with no `$el_text` and an element chain of
  tags and positions only, then `sign_in_started` with `provider: github`.
- Live preview, Налаштування → Застосунок → «Загальне»: the switch shows, on by default, with its
  note; turning it off and on writes `0` / `1` to `kermanych.telemetry`.
- PostHog MCP with the operator's read-only key from `.env`: connected (one `exec` tool), and
  `execute-sql` over `events` in project 834080 answered (no rows yet — nothing has been released
  with the key).

Not verified here: the packaged desktop app (`file://` origin) sending to PostHog US, and events
that need a signed-in account (no test account in this environment).

## Documentation impact

- `kermanych/README.md` → new «Product analytics (PostHog)» section (variables, switch, what is
  sent, how to add an event, the MCP server).
- `docs/analytics/tracking-plan.md` (new): the tracking plan.
- `apps/ui/.env.example`: the two optional variables.
