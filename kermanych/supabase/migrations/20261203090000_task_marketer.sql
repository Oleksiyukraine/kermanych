-- Kermanych team cloud — «Маркетолог» on a task card.
--
-- docs/specs/2026-12-02-marketer-agent.md. A third way to start a task beside «Нова задача» and
-- «Глибокий аналіз»: the launch opens with the «Маркетолог» instruction, which analyses how people
-- use the product (PostHog / GA4 through the project's MCP servers) or sets its tracking up. The
-- choice lives on the CARD because the card is what every launch reads (createSessionFromTask
-- re-reads it): a card filed into the backlog and started later from «Задачі», from the board's ▶
-- or by a teammate must still run as the marketer.
--
-- NOT NULL with a `false` default, following `deep_analysis` (20261008100000): every existing card
-- is an ordinary task, which is exactly what the default says — no backfill (decision 11). The
-- grants are table-level and the tasks policies predicate on rows, so the existing RLS covers the
-- new column at once. The client selects this column on every task read: apply the migration
-- before shipping a client that knows it.
alter table public.tasks
  add column if not exists marketer boolean not null default false;

-- ── tasks_guard with the marketer mode in rule 6 ─────────────────────────────
-- A colleague who switches the card into or out of «Маркетолог» changes WHAT the card asks for, so
-- the author's auto-run endorsement goes, as for a changed «Глибокий аналіз». Reproduced verbatim
-- from 20261202090000_cross_repo_cards.sql plus `marketer` in rule 6. Same name, same signature, so
-- the policies and the trigger stay as they are. The column is added above first: rule 6 names it
-- on every UPDATE of an auto-run card.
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
