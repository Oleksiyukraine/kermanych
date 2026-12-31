-- Kermanych team cloud — a deleted card goes to the archive.
--
-- docs/specs/2026-12-31-task-archive.md. Deleting a card used to lose it with its QA checklist and
-- reports, for whoever pressed the button first. A delete stays a real DELETE, so no reader of
-- `tasks` changes and older clients get the archive without an update; a trigger keeps a snapshot
-- of the row, and any member can bring the card back.
--
-- Additive only: tasks_delete_member and tasks_guard() stay as they are. Push it before shipping a
-- client that has «Архів». The number is below 20261231110000 on purpose: that file stops
-- `supabase db push` until its release is out, and nothing after it would be applied.

-- ── the archive ──────────────────────────────────────────────────────────────
create table public.task_archive (
  task_id       uuid primary key,
  -- The archive goes with its project.
  project_id    uuid not null references public.projects(id) on delete cascade,
  -- to_jsonb of the whole row: a column added to `tasks` later is kept without touching this file.
  snapshot      jsonb not null,
  -- The mirrored tickets the card was launched from: [{ tracker, integration_id, issue_id }].
  -- Their own `task_id` is `on delete set null`, so the link is gone once the card is.
  tracker_links jsonb not null default '[]',
  deleted_by    uuid references public.profiles(id) on delete set null,
  deleted_at    timestamptz not null default now());

-- «Архів» lists the newest first, a page at a time.
create index task_archive_project_idx on public.task_archive (project_id, deleted_at desc, task_id desc);

comment on table public.task_archive is
  'Deleted cards, one snapshot each. Written only by the trigger tasks_archive on tasks, brought back by restore_archived_task(); its author or the workspace owner deletes one for good.';

-- ── who reads it, who deletes for good ───────────────────────────────────────
-- No INSERT and no UPDATE for clients: an entry cannot be forged or edited. service_role is a
-- maintainer's and the tests' way in.
alter table public.task_archive enable row level security;
revoke all on table public.task_archive from public, anon, authenticated;
grant select, delete on table public.task_archive to authenticated;
grant select, insert, update, delete on table public.task_archive to service_role;

create policy task_archive_select_member on public.task_archive
  for select to authenticated
  using (public.is_project_member(project_id, auth.uid()));

-- The author, or the workspace's owner (the predicate of tasks_guard, rule 1). An author who left
-- the workspace is no longer a member and deletes nothing.
create policy task_archive_delete_author_or_owner on public.task_archive
  for delete to authenticated
  using (
    public.is_project_member(project_id, auth.uid())
    and (
      (snapshot ->> 'created_by')::uuid = auth.uid()
      or exists (
        select 1 from public.projects p
        join public.workspaces w on w.id = p.workspace_id
        where p.id = task_archive.project_id and w.owner_id = auth.uid())));

-- ── a delete leaves a snapshot ───────────────────────────────────────────────
-- BEFORE, not AFTER: by the time an AFTER trigger runs, `on delete set null` has already cleared
-- the mirrors' links. When tasks_guard refuses the delete, the snapshot is rolled back with it.
-- security definer: clients cannot write the table. A card deleted because its project was is not
-- kept: the project's row is already gone here.
create or replace function public.tasks_archive() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  links jsonb;
begin
  if not exists (select 1 from public.projects p where p.id = old.project_id) then
    return old;
  end if;

  -- The keys come first: `task_id` has no index on the mirrors, and a card without a key was
  -- never launched from a ticket.
  select coalesce(jsonb_agg(l), '[]') into links from (
    select 'jira' as tracker, i.integration_id, i.issue_id
      from public.jira_issues i where old.jira_key is not null and i.task_id = old.id
    union all
    select 'linear', i.integration_id, i.issue_id
      from public.linear_issues i where old.linear_key is not null and i.task_id = old.id
    union all
    select 'plane', i.integration_id, i.issue_id
      from public.plane_issues i where old.plane_key is not null and i.task_id = old.id) l;

  insert into public.task_archive (task_id, project_id, snapshot, tracker_links, deleted_by)
  values (old.id, old.project_id, to_jsonb(old), links, auth.uid());
  return old;
end;
$$;

revoke all on function public.tasks_archive() from public, anon, authenticated;

create trigger tasks_archive
  before delete on public.tasks
  for each row execute function public.tasks_archive();

-- ── bringing a card back ─────────────────────────────────────────────────────
-- Any member of the project. Returns the card's row as jsonb, or null when the archive holds no
-- such card for this caller: restored or deleted for good meanwhile, or not theirs to see.
--
-- security definer: tasks_insert_member admits only a card the caller wrote, and this one keeps
-- its own author. The archive's row is taken first, so of two callers one gets the card.
--
-- The insert names only the columns the snapshot has: one added to `tasks` since then takes its
-- default, one dropped since then is ignored. Four values are not the snapshot's:
--   auto_run     off: «Посіпака» must not take a card somebody has just brought back;
--   assignee_id  cleared when they left the workspace (tasks_guard, rule 0, would refuse);
--   created_by   cleared when the account is gone, as `on delete set null` does to a live card;
--   updated_at   now: a board that still holds the card compares it to see that the row changed.
create or replace function public.restore_archived_task(p_task uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.task_archive;
  snap jsonb;
  cols text;
  restored jsonb;
begin
  delete from public.task_archive t
   where t.task_id = p_task and public.is_project_member(t.project_id, auth.uid())
  returning * into a;
  if not found then return null; end if;

  snap := a.snapshot || jsonb_build_object(
    'auto_run', false,
    'assignee_id', (select p.id from public.profiles p
                     where p.id = (a.snapshot ->> 'assignee_id')::uuid
                       and public.is_project_member(a.project_id, p.id)),
    'created_by', (select p.id from public.profiles p where p.id = (a.snapshot ->> 'created_by')::uuid),
    'updated_at', now());

  select string_agg(format('%I', c.attname), ', ') into cols
    from pg_attribute c
   where c.attrelid = 'public.tasks'::regclass and c.attnum > 0
     and not c.attisdropped and c.attgenerated = '' and snap ? c.attname::text;

  execute format(
    'insert into public.tasks as t (%1$s) select %1$s from jsonb_populate_record(null::public.tasks, $1) returning to_jsonb(t)',
    cols) into restored using snap;

  -- The ticket it was launched from, unless another card has taken the ticket since.
  update public.jira_issues i set task_id = p_task
    from jsonb_to_recordset(a.tracker_links) as l(tracker text, integration_id uuid, issue_id text)
   where l.tracker = 'jira' and i.integration_id = l.integration_id and i.issue_id = l.issue_id and i.task_id is null;
  update public.linear_issues i set task_id = p_task
    from jsonb_to_recordset(a.tracker_links) as l(tracker text, integration_id uuid, issue_id text)
   where l.tracker = 'linear' and i.integration_id = l.integration_id and i.issue_id = l.issue_id and i.task_id is null;
  update public.plane_issues i set task_id = p_task
    from jsonb_to_recordset(a.tracker_links) as l(tracker text, integration_id uuid, issue_id text)
   where l.tracker = 'plane' and i.integration_id = l.integration_id and i.issue_id = l.issue_id and i.task_id is null;

  return restored;
end;
$$;

comment on function public.restore_archived_task(uuid) is
  'Moves an archived card back to tasks under its own id, author, creation date and status, with auto-run off. Any member of the project; null when the archive holds no such card for the caller.';

revoke all on function public.restore_archived_task(uuid) from public, anon;
grant execute on function public.restore_archived_task(uuid) to authenticated;
