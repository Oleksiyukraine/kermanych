-- «Надіслати відгук» → Telegram (docs/specs/2026-12-20-feedback-telegram.md).
--
-- Every report that lands in public.app_feedback is also posted, as one text message, to the
-- maintainers' Telegram chat by the team's bot. The database sends it (pg_net), so no client
-- changes and every installed app is covered at once. The table stays the archive: screenshots
-- are only counted in the message, and a text over 3500 characters is cut there.
--
-- The bot's two inputs live in Supabase Vault, set once by a maintainer (README «Feedback»),
-- never in a migration:
--   feedback_telegram_bot_token  — the token @BotFather gave the bot
--   feedback_telegram_chat_id    — the chat the bot posts to (a group's id is negative)
-- Without either, or where pg_net or Vault is missing, the trigger does nothing.
--
-- Best effort by design: pg_net queues the request and sends it after the commit, so a slow or
-- failing Telegram never delays or refuses a report. A report that rolls back sends nothing.
--
-- Additive only: no client reads any of this.

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end;
$$;

-- ── the message ───────────────────────────────────────────────────────────────
-- Plain text, no parse_mode: the report is user text and must not be read as markup.
--   🐞 Помилка · @octocat
--   1.7.0 · desktop · uk · екран: session
--   Знімків: 2 (Storage → feedback-images)
--
--   <the report>
--
--   app_feedback.id: <uuid>
-- Telegram takes up to 4096 characters; the report is cut at 3500, the rest stays short.
create or replace function public.app_feedback_telegram_text(f public.app_feedback)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  author text := (select '@' || p.github_username from public.profiles p where p.id = f.user_id);
  context text := concat_ws(' · ', f.app_version, f.client, f.locale, 'екран: ' || f.screen);
  body text := btrim(f.message);
begin
  if char_length(body) > 3500 then
    body := left(body, 3500) || '… (обрізано, повний текст — у app_feedback)';
  end if;
  return concat_ws(E'\n',
    case f.kind when 'bug' then '🐞 Помилка' when 'idea' then '💡 Ідея' else '💬 Інше' end
      || ' · ' || coalesce(author, 'без GitHub-імені'),
    nullif(context, ''),
    case when cardinality(f.image_paths) > 0
      then 'Знімків: ' || cardinality(f.image_paths) || ' (Storage → feedback-images)' end,
    '',
    body,
    '',
    'app_feedback.id: ' || f.id);
end;
$$;

revoke all on function public.app_feedback_telegram_text(public.app_feedback) from public, anon, authenticated;

-- ── the trigger ───────────────────────────────────────────────────────────────
-- security definer: the author can read neither Vault nor public.profiles of others, and the
-- trigger runs in their insert.
create or replace function public.app_feedback_notify_telegram()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  bot_token text;
  chat_id text;
begin
  -- A plpgsql statement is parsed when it first runs, so Vault and pg_net are named only past
  -- this check.
  if to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then
    return null;
  end if;
  select decrypted_secret into bot_token from vault.decrypted_secrets where name = 'feedback_telegram_bot_token';
  select decrypted_secret into chat_id from vault.decrypted_secrets where name = 'feedback_telegram_chat_id';
  if nullif(btrim(bot_token), '') is null or nullif(btrim(chat_id), '') is null then
    return null;
  end if;

  -- A notification must never cost the report: anything that stops the request from being
  -- queued is logged and swallowed. Only the SQLSTATE is logged, the URL carries the token.
  begin
    perform net.http_post(
      url := 'https://api.telegram.org/bot' || btrim(bot_token) || '/sendMessage',
      body := jsonb_build_object(
        'chat_id', btrim(chat_id),
        'text', public.app_feedback_telegram_text(new),
        'link_preview_options', jsonb_build_object('is_disabled', true)),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 10000
    );
  exception when others then
    raise warning 'app_feedback_notify_telegram: the Telegram request was not queued (SQLSTATE %)', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.app_feedback_notify_telegram() from public, anon, authenticated;

create trigger app_feedback_notify_telegram
  after insert on public.app_feedback
  for each row execute function public.app_feedback_notify_telegram();
