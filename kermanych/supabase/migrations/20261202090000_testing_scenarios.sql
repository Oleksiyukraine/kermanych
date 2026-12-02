-- «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): saved test scenarios of a project, the
-- runs an agent made of them, where each run's problems were filed, and the runs' screenshots.
--
-- Shape of trust (decision 15, the board's rules):
--   scenarios — any project member reads, creates (as themselves), edits and deletes;
--   runs      — any member reads; a member creates a run as themselves; only the member who
--               started a run writes it (verdicts, problems, status); the author or the
--               project's owner (the workspace owner) deletes it;
--   filings   — any member reads and records one as themselves; nobody rewrites or removes one.
--
-- A step references another scenario by id inside `steps`/`cleanup` jsonb (packages/core
-- `TestRefStep`). The references are mirrored into `test_scenario_refs` by a trigger, so the
-- database itself refuses a cycle, a reference into another project, and the deletion of a
-- scenario another one still uses (the FK on `ref_id`).
--
-- Additive only: new tables and a new bucket, nothing existing is altered.

-- ── 1. scenarios ──────────────────────────────────────────────────────────────

create table public.test_scenarios (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 120),
  -- The operator's free text the steps were drafted from.
  description text not null default '' check (char_length(description) <= 4000),
  -- packages/core `TestStep[]`; the core reader (`readTestSteps`) drops malformed entries, the
  -- checks here only keep the column an array.
  steps       jsonb not null default '[]' check (jsonb_typeof(steps) = 'array'),
  -- «Після запуску»: run always, also after a failure (decision 8).
  cleanup     jsonb not null default '[]' check (jsonb_typeof(cleanup) = 'array'),
  created_by  uuid not null default auth.uid() references public.profiles(id),
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- The target of test_runs' (scenario_id, project_id) key: a run names a scenario of its own
  -- project.
  unique (id, project_id)
);

comment on table public.test_scenarios is
  'Saved test scenarios of a project («Тестування», docs/specs/2026-12-02-testing-scenarios.md).';

create index test_scenarios_project_idx on public.test_scenarios (project_id, title);

-- Server-owned stamps. On update the project and the authorship stay as they were: moving a
-- scenario to another project would carry its references across.
create or replace function public.test_scenarios_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.updated_by := null;
  else
    new.project_id := old.project_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := auth.uid();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.test_scenarios_touch() from public, anon, authenticated;

create trigger test_scenarios_touch
  before insert or update on public.test_scenarios
  for each row execute function public.test_scenarios_touch();

-- ── 2. references between scenarios ──────────────────────────────────────────
-- Written ONLY by the trigger below. `on delete cascade` on the referencing side: a deleted
-- scenario's own references go with it. The referenced side refuses: a scenario another one uses
-- cannot be deleted (23503), the UI shows where it is used. Checked at COMMIT (`deferrable
-- initially deferred`), not per row: deleting a project cascades to all its scenarios in one
-- statement, and a per-row check (`restrict`, or `no action` at the end of that cascade) sees
-- scenario A gone while B → A is still there because B's own cascade has not run yet. By commit
-- B → A is gone with B; deleting A alone still fails, at the end of its request's transaction.
create table public.test_scenario_refs (
  scenario_id uuid not null references public.test_scenarios(id) on delete cascade,
  ref_id      uuid not null references public.test_scenarios(id) on delete no action
    deferrable initially deferred,
  primary key (scenario_id, ref_id)
);

comment on table public.test_scenario_refs is
  'Scenario → scenario references mirrored from test_scenarios.steps/cleanup by test_scenarios_refs_sync(); refuses cycles and deletion of a used scenario.';

-- «Where is it used» and the FK check on delete.
create index test_scenario_refs_ref_idx on public.test_scenario_refs (ref_id);

-- Rewrites the scenario's references from its steps and cleanup, then refuses:
--   a reference to a missing scenario or to one of another project (23503);
--   a cycle — the scenario reachable from its own references, itself included (23514).
-- security definer: members only read the refs table, and the walk must see every scenario of
-- the project. A per-project advisory lock serialises the check, so two concurrent saves cannot
-- each close half of a cycle the other cannot see yet.
create or replace function public.test_scenarios_refs_sync() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  refs uuid[];
  bad  text;
begin
  perform pg_advisory_xact_lock(hashtext('test_scenario_refs'), hashtext(new.project_id::text));

  select e ->> 'scenarioId' into bad
  from jsonb_array_elements(new.steps || new.cleanup) e
  where jsonb_typeof(e) = 'object' and e ->> 'kind' = 'scenario'
    and coalesce(e ->> 'scenarioId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  limit 1;
  if found then
    raise exception 'test_scenario_ref_missing: %', coalesce(bad, 'null') using errcode = '23503';
  end if;

  select coalesce(array_agg(distinct (e ->> 'scenarioId')::uuid), '{}') into refs
  from jsonb_array_elements(new.steps || new.cleanup) e
  where jsonb_typeof(e) = 'object' and e ->> 'kind' = 'scenario';

  if new.id = any (refs) then
    raise exception 'test_scenario_cycle: %', new.id using errcode = '23514';
  end if;

  select r::text into bad
  from unnest(refs) r
  where not exists (
    select 1 from public.test_scenarios s where s.id = r and s.project_id = new.project_id)
  limit 1;
  if found then
    raise exception 'test_scenario_ref_missing: %', bad using errcode = '23503';
  end if;

  delete from public.test_scenario_refs where scenario_id = new.id;
  insert into public.test_scenario_refs (scenario_id, ref_id)
    select new.id, r from unnest(refs) r;

  -- `union`, not `union all`: the walk stops at a node it has seen, so an existing cycle (none
  -- can exist, but) could not loop it.
  if exists (
    with recursive reach(id) as (
      select ref_id from public.test_scenario_refs where scenario_id = new.id
      union
      select t.ref_id from public.test_scenario_refs t join reach on t.scenario_id = reach.id)
    select 1 from reach where id = new.id) then
    raise exception 'test_scenario_cycle: %', new.id using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function public.test_scenarios_refs_sync() from public, anon, authenticated;

create trigger test_scenarios_refs_sync
  after insert or update of steps, cleanup on public.test_scenarios
  for each row execute function public.test_scenarios_refs_sync();

-- ── 3. runs ───────────────────────────────────────────────────────────────────

create table public.test_runs (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects(id) on delete cascade,
  scenario_id    uuid not null,
  -- The scenario's title at the run's start; the history keeps it after a rename.
  scenario_title text not null,
  started_by     uuid not null default auth.uid() references public.profiles(id),
  -- packages/core `TestRunTarget`.
  target         jsonb not null check (
    jsonb_typeof(target) = 'object' and target ->> 'kind' in ('branch', 'session')),
  status         text not null check (
    status in ('queued', 'preparing', 'running', 'passed', 'failed', 'stopped', 'error')),
  -- packages/core `TestRunPlan`: the expanded steps as they were at the start, with verdicts.
  plan           jsonb not null check (jsonb_typeof(plan) = 'object'),
  problems       jsonb not null default '[]' check (jsonb_typeof(problems) = 'array'),
  summary        text not null default '',
  error          text,
  -- The run's local agent session, on the machine that started it.
  session_id     text,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  -- A run names a scenario of its own project; it goes with the scenario.
  foreign key (scenario_id, project_id)
    references public.test_scenarios(id, project_id) on delete cascade
);

comment on table public.test_runs is
  'Runs of test scenarios («Тестування»): target, status, the expanded plan with verdicts, side problems, summary.';

create index test_runs_project_idx on public.test_runs (project_id, started_at desc);
create index test_runs_scenario_idx on public.test_runs (scenario_id, started_at desc);

-- ── 4. where a run's problems were filed ─────────────────────────────────────
-- `ref` is a step id or a problem id of the run (core `runIssues`); one filing per problem, so a
-- problem is never filed twice.
create table public.test_run_filings (
  run_id     uuid not null references public.test_runs(id) on delete cascade,
  ref        text not null check (char_length(ref) between 1 and 100),
  -- packages/core `FindingTarget`.
  target     jsonb not null check (
    jsonb_typeof(target) = 'object' and target ->> 'kind' in ('board', 'jira', 'plane')),
  filed_by   uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (run_id, ref)
);

comment on table public.test_run_filings is
  'The task or issue each problem of a test run became; insert-only.';

-- ── 5. access ─────────────────────────────────────────────────────────────────

alter table public.test_scenarios     enable row level security;
alter table public.test_scenario_refs enable row level security;
alter table public.test_runs          enable row level security;
alter table public.test_run_filings   enable row level security;

-- Supabase's default privileges grant new public tables to anon and authenticated in full;
-- narrow them to the verbs the policies below can allow. Updates are column grants: the stamps,
-- the project, the author and the run's scenario are not the client's to write.
revoke all on table public.test_scenarios     from anon, authenticated;
revoke all on table public.test_scenario_refs from anon, authenticated;
revoke all on table public.test_runs          from anon, authenticated;
revoke all on table public.test_run_filings   from anon, authenticated;

grant select, insert, delete on table public.test_scenarios to authenticated;
grant update (title, description, steps, cleanup) on table public.test_scenarios to authenticated;
grant select on table public.test_scenario_refs to authenticated;
grant select, insert, delete on table public.test_runs to authenticated;
grant update (status, plan, problems, summary, error, session_id, finished_at, target)
  on table public.test_runs to authenticated;
grant select, insert on table public.test_run_filings to authenticated;

-- scenarios: the board's rules (any member).
create policy test_scenarios_select_member on public.test_scenarios for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

create policy test_scenarios_insert_member on public.test_scenarios for insert to authenticated
  with check (public.is_project_member(project_id, auth.uid()) and created_by = auth.uid());

create policy test_scenarios_update_member on public.test_scenarios for update to authenticated
  using (public.is_project_member(project_id, auth.uid()))
  with check (public.is_project_member(project_id, auth.uid()));

create policy test_scenarios_delete_member on public.test_scenarios for delete to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- refs: read-only for members («where is it used»); only the definer trigger writes.
create policy test_scenario_refs_select_member on public.test_scenario_refs for select to authenticated
  using (exists (
    select 1 from public.test_scenarios s
    where s.id = scenario_id and public.is_project_member(s.project_id, auth.uid())));

-- runs: any member reads; the starter writes; the starter or the project's owner deletes.
create policy test_runs_select_member on public.test_runs for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

create policy test_runs_insert_member on public.test_runs for insert to authenticated
  with check (public.is_project_member(project_id, auth.uid()) and started_by = auth.uid());

create policy test_runs_update_starter on public.test_runs for update to authenticated
  using (started_by = auth.uid() and public.is_project_member(project_id, auth.uid()))
  with check (started_by = auth.uid() and public.is_project_member(project_id, auth.uid()));

create policy test_runs_delete_starter_or_owner on public.test_runs for delete to authenticated
  using (
    public.is_project_member(project_id, auth.uid())
    and (started_by = auth.uid() or exists (
      select 1 from public.projects p
      where p.id = project_id and public.is_workspace_owner(p.workspace_id, auth.uid()))));

-- filings: any member reads and records one as themselves; no update, no delete.
create policy test_run_filings_select_member on public.test_run_filings for select to authenticated
  using (exists (
    select 1 from public.test_runs r
    where r.id = run_id and public.is_project_member(r.project_id, auth.uid())));

create policy test_run_filings_insert_member on public.test_run_filings for insert to authenticated
  with check (
    filed_by = auth.uid()
    and exists (
      select 1 from public.test_runs r
      where r.id = run_id and public.is_project_member(r.project_id, auth.uid())));

-- ── 6. screenshots ────────────────────────────────────────────────────────────
-- Private, like task-images: paths are `{project_id}/{run_id}/{uuid}.png` and the first folder is
-- what membership is checked against. 10 MiB per object and the formats a screenshot comes in.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'test-run-images',
  'test-run-images',
  false,
  10485760,
  array['image/png','image/jpeg','image/webp'])
on conflict (id) do nothing;

create policy test_run_images_select_member on storage.objects
  for select to authenticated
  using (
    bucket_id = 'test-run-images'
    and public.is_project_member(((storage.foldername(name))[1])::uuid, auth.uid()));

create policy test_run_images_insert_member on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'test-run-images'
    and public.is_project_member(((storage.foldername(name))[1])::uuid, auth.uid()));

create policy test_run_images_delete_member on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'test-run-images'
    and public.is_project_member(((storage.foldername(name))[1])::uuid, auth.uid()));
