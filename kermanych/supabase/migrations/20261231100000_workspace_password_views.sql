-- Workspace password vault, fifth pass: who opened a secret, and no reading after leaving.
--
-- Step 1 of 2 (docs/specs/2026-12-31-vault-view-log.md). This file only ADDS: a client that
-- still reads workspace_password_secrets directly keeps working. Step 2,
-- 20261231110000_workspace_password_secret_columns.sql, closes that direct read and is applied
-- only after min_app_version is raised to the first release that reads through the functions
-- below. Until then a read by an older client leaves no entry in the log.
--
-- Secrets are NOT encrypted, by the owner's decision: the vault's protection is who may read,
-- and a record of who did.

-- ── 1. the view log ───────────────────────────────────────────────────────────
-- One row per opening. Goes with its password (on delete cascade): an entry about a password
-- that no longer exists names nothing. Outlives the viewer's account (on delete set null), so
-- an opening does not vanish with whoever made it. `id` is a sequence, not a uuid: it breaks
-- ties between two openings in the same instant.
create table public.workspace_password_views (
  id bigint generated always as identity primary key,
  password_id uuid not null references public.workspace_passwords(id) on delete cascade,
  viewer_id uuid references public.profiles(id) on delete set null,
  kind text not null check (kind in ('secret', 'file')),
  viewed_at timestamptz not null default now());

create index workspace_password_views_password_idx
  on public.workspace_password_views (password_id, id desc);

comment on table public.workspace_password_views is
  'Who opened a vault password''s secret or asked for its file, and when. Written only by open_password_secret and open_password_file, read only through list_password_views; no client role holds any privilege on it, so an entry cannot be forged, edited or removed.';

alter table public.workspace_password_views enable row level security;
revoke all on table public.workspace_password_views from public, anon, authenticated;

-- ── 2. reading a secret records the reading ───────────────────────────────────
-- Null when there is no such password or the caller may not read it — the vault's usual
-- «refused read is empty» — and nothing is logged then.
--
-- Returns ONE jsonb value, not a row, on purpose. PostgREST lets the caller cast a returned
-- column in the query string (`?select=secret::int`); the failed cast prints the secret in the
-- error and rolls the log entry back with the transaction. A scalar result has no columns to
-- cast.
create or replace function public.open_password_secret(p_password_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.can_read_password_secret(p_password_id, auth.uid()) then return null; end if;

  select to_jsonb(s) into result
    from public.workspace_password_secrets s
   where s.password_id = p_password_id;
  if result is null then return null; end if;

  insert into public.workspace_password_views (password_id, viewer_id, kind)
  values (p_password_id, auth.uid(), 'secret');
  return result;
end;
$$;

comment on function public.open_password_secret(uuid) is
  'Returns one password''s contents (the workspace_password_secrets row as jsonb) and records the opening in workspace_password_views, in one transaction. Null, with nothing recorded, when the caller may not read it.';

revoke all on function public.open_password_secret(uuid) from public, anon;
grant execute on function public.open_password_secret(uuid) to authenticated;

-- The file: records the request and returns the object's path, which the client then signs.
-- Storage signs the link, not this database, and a SELECT fires no trigger, so a client that
-- signs a path it already knows leaves no entry. This one record depends on the client.
create or replace function public.open_password_file(p_password_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  path text;
begin
  if not public.can_read_password_secret(p_password_id, auth.uid()) then return null; end if;

  select s.file_path into path
    from public.workspace_password_secrets s
   where s.password_id = p_password_id;
  if path is null then return null; end if;

  insert into public.workspace_password_views (password_id, viewer_id, kind)
  values (p_password_id, auth.uid(), 'file');
  return path;
end;
$$;

comment on function public.open_password_file(uuid) is
  'Records a request for one password''s file in workspace_password_views and returns the object path to sign. Null, with nothing recorded, when there is no file or the caller may not read it.';

revoke all on function public.open_password_file(uuid) from public, anon;
grant execute on function public.open_password_file(uuid) to authenticated;

-- ── 3. reading the log ────────────────────────────────────────────────────────
-- Whoever manages the vault (can_manage_workspace_passwords, through can_manage_password); an
-- empty set for anyone else. Profile fields ride along because a viewer may have left the
-- workspace since, and the roster alone could no longer name them.
create or replace function public.list_password_views(p_password_id uuid)
returns table (
  id bigint,
  viewer_id uuid,
  kind text,
  viewed_at timestamptz,
  github_username text,
  display_name text,
  avatar_url text)
language sql
security definer
stable
set search_path = public
as $$
  select v.id, v.viewer_id, v.kind, v.viewed_at, pr.github_username, pr.display_name, pr.avatar_url
    from public.workspace_password_views v
    left join public.profiles pr on pr.id = v.viewer_id
   where v.password_id = p_password_id
     and public.can_manage_password(p_password_id, auth.uid())
   order by v.id desc
   limit 50;
$$;

comment on function public.list_password_views(uuid) is
  'The latest 50 openings of one password (secret or file), newest first, with the viewer''s public profile fields. Workspace owner and managers only; empty for anyone else.';

revoke all on function public.list_password_views(uuid) from public, anon;
grant execute on function public.list_password_views(uuid) to authenticated;

-- ── 4. a grant reads only while its holder is a member ────────────────────────
-- Same function, one more condition on the grant branch. The secrets' read policy and the
-- password-files read policy both call it, so both follow.
create or replace function public.can_read_password_secret(p_password_id uuid, u uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.workspace_passwords p
    where p.id = p_password_id
      and public.can_manage_workspace_passwords(p.workspace_id, u))
  or exists (
    select 1 from public.workspace_password_access a
    join public.workspace_passwords p on p.id = a.password_id
    where a.password_id = p_password_id
      and a.requester_id = u
      and a.status = 'approved'
      and public.is_workspace_member(p.workspace_id, u));
$$;

-- Leaving takes the ledger rows along — grants, open requests and declines — so a member who
-- is invited back starts with no access. `security definer`: the ledger has no DELETE grant.
create or replace function public.workspace_members_drop_password_access() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.workspace_password_access
   where workspace_id = old.workspace_id and requester_id = old.user_id;
  return null;
end;
$$;

revoke all on function public.workspace_members_drop_password_access() from public, anon, authenticated;

create trigger workspace_members_drop_password_access
  after delete on public.workspace_members
  for each row execute function public.workspace_members_drop_password_access();

-- Rows left by people removed before the trigger existed: they would read again on re-invite.
delete from public.workspace_password_access a
 where not exists (
   select 1 from public.workspace_members m
    where m.workspace_id = a.workspace_id and m.user_id = a.requester_id);
