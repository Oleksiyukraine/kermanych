-- A member may leave a workspace, and invitations are limited per hour
-- (docs/specs/2027-01-02-workspace-leave-invite-limit.md).
--
-- An invitation seats its target at once, without asking them, and only the owner could delete a
-- membership row: a person added against their will had no way out. And invite_workspace_member
-- answers whether an address has an account; «only the owner invites» stops nobody from asking it
-- about address after address, because anyone signed in can own a workspace.

-- ── leaving ───────────────────────────────────────────────────────────────────
-- A second permissive DELETE policy beside workspace_members_delete_owner. The owner's own seat
-- stays undeletable through either: see the invariant at workspace_members_delete_owner. What goes
-- with the row is the same as when the owner removes the member
-- (workspace_members_drop_password_access).
create policy workspace_members_delete_self on public.workspace_members
  for delete to authenticated
  using (user_id = auth.uid()
         and not public.is_workspace_owner(workspace_id, auth.uid()));

-- ── the ledger of invitation attempts ─────────────────────────────────────────
-- Who tried and when, never whom. Only invite_workspace_member touches it: RLS is on with no
-- policy, and no client role holds a privilege.
create table public.workspace_invite_attempts (
  inviter_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

comment on table public.workspace_invite_attempts is
  'Invitation attempts of the last day per inviter, counted by invite_workspace_member for its hourly limit. No client reads or writes it.';

create index workspace_invite_attempts_inviter_created
  on public.workspace_invite_attempts (inviter_id, created_at);

alter table public.workspace_invite_attempts enable row level security;
revoke all on table public.workspace_invite_attempts from public, anon, authenticated;

-- ── 20 attempts per user per hour ─────────────────────────────────────────────
-- The body of 20260901100000_workspace_member_roles.sql plus the limit. An address with no account
-- no longer raises: an exception would roll the attempt's own ledger row back, and the misses are
-- exactly the attempts worth counting. It returns NULL, which PostgREST hands a client as an object
-- whose every field is null, not as `null`. `create or replace` keeps the existing grants.
create or replace function public.invite_workspace_member(p_workspace_id uuid, p_email text)
returns public.workspace_members
language plpgsql
security definer
set search_path = public
as $$
declare
  norm text := lower(nullif(trim(p_email), ''));
  target uuid;
  membership public.workspace_members;
begin
  if norm is null then raise exception 'email is required'; end if;

  if not exists (
       select 1 from public.workspaces w
       where w.id = p_workspace_id and w.owner_id = auth.uid()) then
    raise exception 'only the workspace owner can invite';
  end if;

  -- One inviter's attempts run one at a time: calls sent together would otherwise each count the
  -- ledger before any of the others had committed its row, and all pass.
  perform pg_advisory_xact_lock(hashtextextended('workspace_invite:' || auth.uid()::text, 0));

  if (
    select count(*) from public.workspace_invite_attempts
    where inviter_id = auth.uid() and created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'invite_rate_limited' using errcode = 'P0001';
  end if;

  insert into public.workspace_invite_attempts (inviter_id) values (auth.uid());
  delete from public.workspace_invite_attempts
   where inviter_id = auth.uid() and created_at < now() - interval '1 day';

  select u.id into target
    from auth.users u
    join public.profiles pr on pr.id = u.id
   where lower(u.email) = norm
   limit 1;

  if target is null then return null; end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (p_workspace_id, target, 'developer')
  on conflict (workspace_id, user_id) do nothing
  returning * into membership;

  if membership is null then
    select * into membership from public.workspace_members
     where workspace_id = p_workspace_id and user_id = target;
  end if;

  return membership;
end;
$$;

comment on function public.invite_workspace_member(uuid, text) is
  'Adds the holder of an email address to a workspace as ''developer''. Owner-only. NULL when no Kermanych account holds the address; no pending-invitation state exists. Idempotent. Never returns an email. At most 20 attempts per user per hour, misses included: invite_rate_limited.';
