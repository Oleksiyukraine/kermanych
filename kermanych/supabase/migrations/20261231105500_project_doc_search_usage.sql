-- How often a project's documentation is searched, and when it last was.
--
-- docs/specs/2026-12-31-docs-index-on-demand-refresh.md. A Pull refreshes the cloud index only of a
-- project somebody searches, and this is where a client learns that.
--
-- Additive only, nothing is backfilled: a project counts as never searched until its next search.
-- Until this is applied a client cannot read the table and refreshes after every Pull, as before.
-- The number is below 20261231110000 on purpose: that file stops `supabase db push` until its
-- release is out, and nothing after it would be applied.

create table public.project_doc_search_usage (
  project_id       uuid primary key references public.projects(id) on delete cascade,
  search_count     bigint not null default 1,
  last_searched_at timestamptz not null default now());

comment on table public.project_doc_search_usage is
  'Searches of a project''s documentation: how many and when the last one was. No row: never searched. Written only by record_project_doc_search(), read by the project''s members.';

-- No write for clients: the count changes only through the function below.
alter table public.project_doc_search_usage enable row level security;
revoke all on table public.project_doc_search_usage from public, anon, authenticated;
grant select on table public.project_doc_search_usage to authenticated;

create policy project_doc_search_usage_select_member on public.project_doc_search_usage
  for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- security definer: clients cannot write the table, so the membership check is made here.
create or replace function public.record_project_doc_search(p_project_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_project_member(p_project_id, auth.uid()) then
    raise exception 'not a member of this project' using errcode = '42501';
  end if;
  insert into public.project_doc_search_usage as u (project_id)
  values (p_project_id)
  on conflict (project_id) do update
    set search_count = u.search_count + 1, last_searched_at = now();
end;
$$;

comment on function public.record_project_doc_search(uuid) is
  'Counts one search of a project''s documentation. Members of the project only.';

revoke all on function public.record_project_doc_search(uuid) from public, anon;
grant execute on function public.record_project_doc_search(uuid) to authenticated;
