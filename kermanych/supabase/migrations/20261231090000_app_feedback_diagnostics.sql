-- «Додати діагностику» in «Надіслати відгук» (docs/specs/2026-12-31-app-log-diagnostics.md).
--
-- The desktop app can attach the tail of its own log to a report: at most 200 lines and 32 KB,
-- masked on the user's machine, shown to them before sending, and only when they tick the box.
-- NULL: nothing was attached. The web build never sends it.
--
-- Additive only: the client names the column only for a report that carries diagnostics, so older
-- clients, and reports without diagnostics, do not notice it.

alter table public.app_feedback
  add column diagnostics text check (octet_length(diagnostics) <= 32768);

comment on column public.app_feedback.diagnostics is
  'The tail of the desktop app''s log, attached by the author''s choice (docs/specs/2026-12-31-app-log-diagnostics.md).';

-- The Telegram message only says that diagnostics exist: the log lines stay in the table. The rest
-- of the function is as in 20261220090000_app_feedback_telegram.sql.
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
    case when f.diagnostics is not null then 'Діагностика: є' end,
    '',
    body,
    '',
    'app_feedback.id: ' || f.id);
end;
$$;
