-- Kermanych team cloud — cross-repo cards.
--
-- docs/specs/2026-12-02-cross-repo-cards.md. A project may be linked to other projects of its
-- workspace (an FE↔BE pair), and a card may take some of its project's linked projects along: one
-- session then works on the same branch in a worktree of each repository.
--
--   projects.linked_project_ids  NEW. uuid[] not null default '{}', so no backfill. Symmetric by
--                                construction: only set_project_links() below writes it from the
--                                client, and it updates both ends in one statement. No FK (arrays
--                                cannot carry one): the trigger below drops a deleted project from
--                                every list, and readers ignore an id they cannot see.
--   tasks.linked_project_ids     NEW. uuid[] not null default '{}': the launcher's «Пов'язані
--                                репозиторії». The launching machine checks each id against the
--                                card project's own list, so a stale pick never reaches git.
--
-- The grants are table-level and the projects/tasks policies predicate on rows, so the existing
-- RLS covers both columns at once. The client selects them on every project and task read: apply
-- the migration before shipping a client that knows them.

alter table public.projects
  add column if not exists linked_project_ids uuid[] not null default '{}';

alter table public.tasks
  add column if not exists linked_project_ids uuid[] not null default '{}';

-- ── set_project_links ────────────────────────────────────────────────────────
-- Link `p_project` to exactly `p_linked`: its own list becomes the set, every project it gained
-- gets it added, every project it lost gets it removed. Deliberately NOT `security definer`: each
-- UPDATE runs under the caller's projects_update_member, so only a member of the workspace can
-- link its projects. Projects of another workspace are refused rather than silently dropped.
create or replace function public.set_project_links(p_project uuid, p_linked uuid[])
returns void
language plpgsql
as $$
declare
  ws uuid;
  wanted uuid[];
  previous uuid[];
begin
  select workspace_id, linked_project_ids into ws, previous from public.projects where id = p_project;
  if ws is null then
    raise exception 'project not found';
  end if;
  select coalesce(array_agg(distinct x), '{}') into wanted
    from unnest(coalesce(p_linked, '{}')) as x
    where x is distinct from p_project;
  if exists (
    select 1 from unnest(wanted) as x
    where not exists (select 1 from public.projects p where p.id = x and p.workspace_id = ws)) then
    raise exception 'linked projects must belong to the same workspace';
  end if;

  update public.projects set linked_project_ids = wanted where id = p_project;
  -- Gained: add this project to theirs (once).
  update public.projects
     set linked_project_ids = array_append(linked_project_ids, p_project)
   where id = any (wanted) and not (p_project = any (linked_project_ids));
  -- Lost: drop it from theirs.
  update public.projects
     set linked_project_ids = array_remove(linked_project_ids, p_project)
   where id = any (previous) and not (id = any (wanted));
end;
$$;

grant execute on function public.set_project_links(uuid, uuid[]) to authenticated;

-- ── a deleted project leaves every list ──────────────────────────────────────
-- Runs as the deleting workspace owner, who may update every project of the workspace.
create or replace function public.projects_unlink_deleted()
returns trigger
language plpgsql
as $$
begin
  update public.projects
     set linked_project_ids = array_remove(linked_project_ids, old.id)
   where old.id = any (linked_project_ids);
  return old;
end;
$$;

drop trigger if exists projects_unlink_deleted on public.projects;
create trigger projects_unlink_deleted
  after delete on public.projects
  for each row execute function public.projects_unlink_deleted();

-- ── tasks_guard with the linked projects in rule 6 ───────────────────────────
-- A colleague who changes which repositories the card spans changes WHAT the card asks for, so the
-- author's auto-run endorsement goes, as for a changed branch. Reproduced verbatim from
-- 20261104110000_task_branch_slug.sql plus `linked_project_ids` in rule 6. Same name, same
-- signature, so the policies and the trigger stay as they are. The column is added above first:
-- rule 6 names it on every UPDATE of an auto-run card.
create or replace function public.tasks_guard()
returns trigger
language plpgsql
as $$
declare
  active_statuses task_status[] := array['queued','thinking','tool','waiting_input']::task_status[];
begin
  -- 0. An assignee must belong to the task's workspace. Checked on INSERT and on every CHANGE
  --    of assignee_id, never on an unrelated UPDATE: a member who later leaves the workspace
  --    must not freeze the cards they still hold.
  if new.assignee_id is not null
     and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and not public.is_project_member(new.project_id, new.assignee_id) then
    raise exception 'assignee is not a workspace member';
  end if;

  if tg_op = 'UPDATE' then
    -- 1. Only the assignee moves a task's status. The self-assign case is allowed because
    --    claim + status can land in one statement, in which case the new assignee is the
    --    caller — which is exactly how a launch now claims a card (claimTaskForLaunch,
    --    claimMinionTask). One exception: the WORKSPACE's owner may force 'stopped'.
    if new.status is distinct from old.status
       and auth.uid() is distinct from old.assignee_id
       and auth.uid() is distinct from new.assignee_id
       and not (
         new.status = 'stopped'::task_status
         and exists (
           select 1 from public.projects p
           join public.workspaces w on w.id = p.workspace_id
           where p.id = old.project_id and w.owner_id = auth.uid())) then
      raise exception 'only the assignee can change status';
    end if;
    -- 2. An active task cannot be handed to someone else mid-run.
    if new.assignee_id is distinct from old.assignee_id
       and old.status = any (active_statuses) then
      raise exception 'task is active';
    end if;
    -- 2b. A taken card is not up for grabs. `null -> X` stays open to any member (the claim);
    --     `X -> anything` is X's own call or the workspace owner's.
    if new.assignee_id is distinct from old.assignee_id
       and old.assignee_id is not null
       and auth.uid() is distinct from old.assignee_id
       and not exists (
         select 1 from public.projects p
         join public.workspaces w on w.id = p.workspace_id
         where p.id = old.project_id and w.owner_id = auth.uid()) then
      raise exception 'task assigned to someone else';
    end if;
    -- 3. updated_at is server-owned; the UI reads its age for the stale hint.
    new.updated_at := now();

    -- 4. Authorship and origin are facts of the insert. A client that sends them anyway
    --    is ignored rather than refused, so a full-row write from an editor needs no special
    --    case.
    new.created_by := old.created_by;
    new.finding_kind := old.finding_kind;

    -- 5. Only the author allows automatic execution: the minion runs the card with the
    --    author's account, machine and tokens. Anyone may switch it off.
    if new.auto_run and not old.auto_run
       and auth.uid() is distinct from old.created_by then
      raise exception 'only the author can allow auto-run';
    end if;

    -- 6. Anyone else who changes WHAT the card asks for takes the author's endorsement
    --    away: colleagues may still edit the card, the minion just stops trusting it. Status,
    --    assignee, `hidden`, the QA checklist and the reports are not content — a status push,
    --    a claim, a tester's tick or a report write never clears the switch.
    if new.auto_run
       and auth.uid() is distinct from old.created_by
       and (new.title, new.description, new.project_id, new.branch, new.branch_slug, new.model, new.effort,
            new.prefix, new.worktree, new.image_paths, new.deep_analysis, new.kind, new.linked_project_ids)
           is distinct from
           (old.title, old.description, old.project_id, old.branch, old.branch_slug, old.model, old.effort,
            old.prefix, old.worktree, old.image_paths, old.deep_analysis, old.kind, old.linked_project_ids) then
      new.auto_run := false;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- 2 (delete half). Stop the board first, then delete the card.
    if old.status = any (active_statuses) then
      raise exception 'task is active';
    end if;
    return old;
  end if;

  return new;
end;
$$;
