-- Kermanych team cloud — what a card is attached to.
--
-- docs/specs/2026-12-23-task-assets.md. The task form's «Документ» and a session's «Документація»
-- mark the documents a card already took: named in its description or in its `source`. They read
-- the descriptions of up to a thousand cards for that, whole documents included. The database now
-- finds the paths once, when the card is written, and the clients read only them.
--
-- `task_assets` is one row per thing a card is attached to. Today the only `type` is 'doc', a
-- Markdown file of a repository, and every row is derived from the card by the trigger below:
--   origin 'mention'  a path under docs/ the description names; which repository is not known;
--   origin 'source'   a document the card was filed from (tasks.source), with its repository.
-- Files, links and what a person attaches by hand come as new types and a new origin. The trigger
-- rewrites its own two origins only, so it never touches such rows.
--
-- Additive only. Push it before shipping a client that knows the table; older clients keep
-- reading the descriptions.

create table public.task_assets (
  id         uuid primary key default gen_random_uuid(),
  task_id    uuid not null references public.tasks(id) on delete cascade,
  type       text not null check (type in ('doc')),
  origin     text not null check (origin in ('mention', 'source')),
  -- The repository the file is in; null when not known. No foreign key, as in tasks.source: a
  -- card may outlive the project its document came from, and must still save.
  project_id uuid,
  -- From the repository's root. Capped so that a row always fits the index below.
  path       text not null check (char_length(path) between 1 and 500),
  created_at timestamptz not null default now(),
  -- Also the index the cards' rows are looked up by.
  unique nulls not distinct (task_id, type, origin, project_id, path)
);

comment on table public.task_assets is
  'What a card is attached to; today the documents it names or was filed from, derived by tasks_assets_sync() (docs/specs/2026-12-23-task-assets.md).';

-- ── Who reads it ─────────────────────────────────────────────────────────────
-- Whoever sees the card: the subquery runs under the caller's own tasks policies. Nobody writes:
-- the rows are the trigger's.
alter table public.task_assets enable row level security;
revoke all on table public.task_assets from public, anon, authenticated;
grant select on table public.task_assets to authenticated;

create policy task_assets_select_member on public.task_assets
  for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));

-- ── The documents of one card ────────────────────────────────────────────────
-- A mention runs from `docs/` to the last `.md` / `.mdx` before a space, a quote or another
-- character that ends a path in prose, Markdown or JSON. A bracket ends it too, unless the pair
-- closes inside the path (`docs/[todo]sign-in.md`). `source` is an object or an array of them; a
-- client wrote it, so an unusable entry is skipped rather than failing the card.
create or replace function public.task_doc_assets(p_description text, p_source jsonb)
returns table (origin text, project_id uuid, path text)
language sql immutable set search_path = public as $$
  select 'mention', null::uuid, m[1]
  from regexp_matches(
    coalesce(p_description, ''),
    '(docs/(?:[^][:space:][`''"«»“”„(){}<>|*,;:\\]'
      || '|\[[^][:space:][`''"«»“”„(){}<>|*,;:\\]*\]'
      || '|\([^][:space:][`''"«»“”„(){}<>|*,;:\\]*\))+\.[mM][dD][xX]?)', 'g') m
  where char_length(m[1]) <= 500
  union
  select 'source', (e ->> 'projectId')::uuid, e ->> 'doc'
  from jsonb_array_elements(
    case jsonb_typeof(p_source)
      when 'array' then p_source
      when 'object' then jsonb_build_array(p_source)
      else '[]'::jsonb
    end) e
  where e ->> 'projectId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and char_length(e ->> 'doc') between 1 and 500
$$;

revoke all on function public.task_doc_assets(text, jsonb) from public, anon, authenticated;

-- ── Kept in step with the card ───────────────────────────────────────────────
-- security definer: members only read the table. `source` is frozen after the insert
-- (tasks_guard, rule 4), so an update only has the description to look at.
create or replace function public.tasks_assets_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.description is not distinct from old.description then
    return null;
  end if;
  delete from public.task_assets a
  where a.task_id = new.id and a.type = 'doc' and a.origin in ('mention', 'source')
    and not exists (
      select 1 from public.task_doc_assets(new.description, new.source) d
      where d.origin = a.origin and d.project_id is not distinct from a.project_id and d.path = a.path);
  insert into public.task_assets (task_id, type, origin, project_id, path)
  select new.id, 'doc', d.origin, d.project_id, d.path
  from public.task_doc_assets(new.description, new.source) d
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.tasks_assets_sync() from public, anon, authenticated;

create trigger tasks_assets_sync
  after insert or update of description on public.tasks
  for each row execute function public.tasks_assets_sync();

-- ── The cards filed before the table ─────────────────────────────────────────
insert into public.task_assets (task_id, type, origin, project_id, path)
select t.id, 'doc', d.origin, d.project_id, d.path
from public.tasks t, public.task_doc_assets(t.description, t.source) d;
