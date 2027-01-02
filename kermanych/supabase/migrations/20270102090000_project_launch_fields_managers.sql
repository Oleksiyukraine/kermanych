-- The project fields that decide what runs on a colleague's machine belong to the workspace's
-- owner and managers, and so does bringing a project into a workspace.
--
-- projects_update_member (20260827100000_workspaces.sql) lets any member update any column. Before
-- a launch every machine copies the cloud row into its own registry, forks the worktree off
-- `default_branch` and runs the `setup` command that branch holds; `conventions` goes into the
-- agent's turns, and `git_remote_url` is what a colleague clones. So a member who can push a
-- branch could run a command on every teammate's machine.
--
-- RLS sees rows, not columns, hence a trigger:
--
--   1. default_branch, conventions and git_remote_url change only by the owner or a manager of the
--      workspace the project is in NOW. An update that carries the same values passes for everyone.
--   2. workspace_id changes only by the owner or a manager of the DESTINATION. Without it rule 1 is
--      walked around: take the project to a workspace of one's own, edit it there, bring it back.
--
-- Left open on purpose: any member may take a project OUT to a workspace they manage, and may
-- create a project with any values. A statement with no user (service role, migrations) passes.
--
-- Installed clients: a developer's older app sends all three fields on every settings save and sets
-- the base branch of a new project with an update, so a changed value is refused there with the raw
-- error. Push this together with the release that knows the rule.

-- «May u manage workspace w?»: its owner, or a member seated 'manager'. The same shape as
-- can_manage_workspace_passwords, under a name that is not one feature's.
create or replace function public.is_workspace_manager(w uuid, u uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.workspaces ws
    where ws.id = w and ws.owner_id = u)
  or exists (
    select 1 from public.workspace_members m
    where m.workspace_id = w and m.user_id = u and m.role = 'manager');
$$;

revoke all on function public.is_workspace_manager(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_manager(uuid, uuid) to authenticated;

-- A BEFORE trigger runs ahead of the policy's WITH CHECK, so a move into a workspace the caller is
-- not even a member of is refused here too, with this error rather than the policy's.
create or replace function public.projects_guard_managers()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if (new.default_branch is distinct from old.default_branch
      or new.conventions is distinct from old.conventions
      or new.git_remote_url is distinct from old.git_remote_url)
     and not public.is_workspace_manager(old.workspace_id, auth.uid()) then
    raise exception 'project_launch_fields_managers_only' using errcode = '42501';
  end if;

  if new.workspace_id is distinct from old.workspace_id
     and not public.is_workspace_manager(new.workspace_id, auth.uid()) then
    raise exception 'project_move_in_managers_only' using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.projects_guard_managers() from public, anon, authenticated;

create trigger projects_guard_managers
  before update on public.projects
  for each row execute function public.projects_guard_managers();
