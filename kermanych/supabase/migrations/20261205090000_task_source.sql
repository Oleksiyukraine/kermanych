-- Kermanych team cloud — the document a card was filed from.
--
-- docs/specs/2026-12-05-multi-repo-tasks.md, decisions 14 and 15. «Задача →» turns a document of
-- one project's session (a frontend handoff, an API request, a design README) into a card on
-- another project's board. The card now remembers where it came from:
--
--   source  { "projectId": uuid, "branch": text, "doc": text, "taskId"?: uuid, "sha"?: text }
--           the project and the session branch the document was written on, the document's path
--           in that repository, the card of the session that wrote it, and the commit the
--           document was at.
--
-- The launch reads it to fetch that branch and tell the agent where the document and the code it
-- describes are; «Сесія» and the card editor show it as «Джерело». It lives on the CARD because
-- the card is what every launch reads — a teammate's ▶ and «Посіпака» get the same origin.
--
-- Nullable with no default: a card nobody filed from a document has no source, and the cards
-- filed before this column keep none — no backfill (decision 15). The grants are table-level and
-- the tasks policies predicate on rows, so the existing RLS covers the new column at once. The
-- client selects this column on every task read: apply the migration before shipping a client
-- that knows it.
alter table public.tasks
  add column if not exists source jsonb;

-- ── tasks_guard with the source frozen in rule 4 ─────────────────────────────
-- Where a card came from is a fact of its insert, like its author and the finding it was filed
-- from: a later write that sends another value is ignored rather than refused. Reproduced
-- verbatim from 20261203090000_task_marketer.sql plus `source` in rule 4. Same name, same
-- signature, so the policies and the trigger stay as they are. The column is added above first:
-- rule 4 names it on every UPDATE.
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
    new.source := old.source;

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
            new.prefix, new.worktree, new.image_paths, new.deep_analysis, new.marketer, new.kind, new.linked_project_ids)
           is distinct from
           (old.title, old.description, old.project_id, old.branch, old.branch_slug, old.model, old.effort,
            old.prefix, old.worktree, old.image_paths, old.deep_analysis, old.marketer, old.kind, old.linked_project_ids) then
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
