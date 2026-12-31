# Відгуки в Телеграм

- **Date:** 2026-12-20
- **Branch:** `feature/add-feedback-viewing-page`
- **Scope:** `supabase/migrations` (a trigger), `kermanych/README.md`.
- **Status:** asked by the operator on 2026-12-20, after learning that reports are read only in
  the Supabase dashboard: «А може простіше буде відправляти повідомлення в Телеграм бот??»

## Goal

Maintainers should learn about a new «Надіслати відгук» report without opening the Supabase
dashboard. Every report is posted to the maintainers' Telegram chat by the team's bot.

## Context

- Reports are rows in `public.app_feedback`. Screenshots are in the private bucket
  `feedback-images` (`20261113090000_app_feedback.sql`, `docs/specs/2026-11-13-feedback-form.md`).
  Clients may only insert, and maintainers read the rows in the dashboard.
- The hosted project already has `pg_net` and Vault. `20261017100000_routines_cloud_runner.sql`
  used both, with its inputs in Vault. `20261019090000_drop_routines.sql` removed that feature
  and left the extensions in place.

## Decisions

1. **The database sends the message.** An `after insert` trigger on `app_feedback` calls the Bot
   API's `sendMessage` through `net.http_post`. No client changes, so every installed app is
   covered as soon as the migration is pushed.
   - Rejected: sending from the client. The bot token would ship in every app.
   - Rejected: an Edge Function. It is a second deployable and secret store for one HTTP call.
2. **Text only. Screenshots are counted, not attached** (operator, 2026-12-20). A trigger cannot
   read a private bucket's objects. Attaching them would need an Edge Function with the service
   role (`sendMediaGroup`), and that can be added later without a client change.
3. **The bot's inputs live in Vault:** `feedback_telegram_bot_token` and
   `feedback_telegram_chat_id`. They are set by hand in the SQL Editor, never in a migration.
   Without them, or without `pg_net` or Vault, the trigger does nothing. That keeps the local
   stack, CI and forks silent.
4. **Best effort.** `pg_net` queues the request and sends it after the commit, so nothing waits
   for Telegram. A report that rolls back sends nothing. An error while queueing is logged as a
   warning with its SQLSTATE only, because the URL carries the token, and the insert goes on. The
   table stays the archive.
5. **Plain text, no `parse_mode`.** A report is user text, and markup in it must not be read as
   formatting. Link previews are off. Telegram caps a message at 4096 characters, so the report is
   cut at 3500 and marked «обрізано».
6. **No page in the app** (operator, 2026-12-20). An in-app inbox would need an app-wide
   maintainer role that the schema does not have. Telegram and the dashboard are enough.

## Changes

- **migration `20261220090000_app_feedback_telegram.sql`:**
  - `create extension if not exists pg_net`, where it is available.
  - `app_feedback_telegram_text(app_feedback)` builds the message: kind and `@github-name`; the
    version, client, locale and screen; the screenshot count; the trimmed report; the row `id`.
  - The `security definer` trigger function `app_feedback_notify_telegram()` and the trigger
    `app_feedback_notify_telegram`.
  - Both functions are revoked from `public`, `anon` and `authenticated`.
- **README:** a «Telegram» part of «Feedback» covering what is sent, the one-time setup (BotFather,
  chat id, `vault.create_secret`), changing or switching it off, and reading `net._http_response`
  when a report did not arrive. The migration is also listed under «Applying a migration to the
  team's project». `docs/specs/2026-11-13-feedback-form.md` decision 1 points here.

Later, `docs/specs/2026-12-31-app-log-diagnostics.md` adds the line «Діагностика: є» to the message.

## Verification

Run on 2026-12-20 against the local stack (`supabase start`, then `supabase migration up --local`,
which applied the new migration), with `psql` in `supabase_db_kermanych`:

- **No secrets:** an insert as `authenticated` (JWT claims of a test user) succeeded, and
  `net.http_request_queue` stayed empty.
- **With fake secrets** (`123456:FAKE-token`, `-1001234567890`): an insert as `authenticated`
  queued one `POST https://api.telegram.org/bot123456:FAKE-token/sendMessage` with the chat id,
  `link_preview_options.is_disabled = true` and this text:
  `🐞 Помилка · @octocat` / `1.7.0 · desktop · uk · екран: session` /
  `Знімків: 1 (Storage → feedback-images)` / the trimmed report, with its `<b>` kept as text and
  the link as text / `app_feedback.id: …`. Telegram answered `401 Unauthorized` (in
  `net._http_response`), so the request reached the real Bot API.
- **The message builder** on a row with no profile, no context, two screenshots and a
  5000-character report: `🐞 Помилка · без GitHub-імені`, no context line, `Знімків: 2`, the
  report cut at 3500 characters with the «обрізано» note. The whole text is 3667 characters.
- **Rollback:** an insert rolled back queued nothing, and no response appeared.
- **Access:** `authenticated` gets `permission denied` on `vault` and cannot call the builder on
  the table.
- **`@kermanych/cloud`:** all 19 files and 331 tests pass against the same stack with the fake
  secrets set (`pnpm test`, `--maxWorkers=4`). `net._http_response` then held 11 `401` answers,
  one for each accepted report. The 11th and the back-dated reports in the rate-limit test sent
  nothing.
- Not verified:
  - a message delivered to a real chat (no bot token here);
  - the migration on the hosted project, which is not pushed;
  - the `warning` path, because no queueing failure could be forced.
- `pg_net` grants its queue table to `PUBLIC`, so `authenticated` can `select` it in SQL. That
  covers a queued URL with the token for the seconds before the worker sends it. PostgREST
  exposes only `public` and `graphql_public` (`supabase/config.toml`), so no client reaches it.

## Documentation impact

`kermanych/README.md`: the «Telegram» part of «Feedback» and the migration note under
«Applying a migration to the team's project». `docs/specs/2026-11-13-feedback-form.md`:
decision 1 links this spec.
