-- «Обговорення» of a «Тестування» run (docs/specs/2026-12-14-testing-verdict-dispute.md): a member
-- disputes a verdict of a finished run, and the tester agent answers — and may change the verdict.
--
-- Shape of trust: any member of the project writes in the discussion as themselves (decision 2).
-- Only the agent's reply changes a verdict (decision 1), so the plan of a run that is not yours is
-- written only through record_test_run_reply, which refuses whatever a reply cannot do. The reply
-- is made on a member's machine, as the starter's machine writes the verdicts during the run: it is
-- a product rule, not a security boundary.
--
-- Nothing to backfill: earlier runs simply have no messages, and no step a `revised` key.

-- ── 1. the discussion ─────────────────────────────────────────────────────────

create table public.test_run_messages (
  id         uuid primary key default gen_random_uuid(),
  run_id     uuid not null references public.test_runs(id) on delete cascade,
  author     text not null default 'member' check (author in ('member', 'agent')),
  -- Who wrote it; for the agent's reply, the member whose machine asked for it.
  member_id  uuid not null default auth.uid() references public.profiles(id),
  -- The step (core `TestRunAction.id`) the message is about; null for the run as a whole.
  step_id    text check (step_id is null or char_length(step_id) between 1 and 100),
  -- core TEST_RUN_MESSAGE_MAX.
  text       text not null check (char_length(text) between 1 and 4000),
  -- The verdict the agent's reply changed: `{ stepId, from, to }`.
  verdict    jsonb check (verdict is null or (author = 'agent' and jsonb_typeof(verdict) = 'object')),
  created_at timestamptz not null default now()
);

comment on table public.test_run_messages is
  'The «Обговорення» of a finished test run: members dispute verdicts, the tester agent replies and may change one; insert-only.';

create index test_run_messages_run_idx on public.test_run_messages (run_id, created_at);

alter table public.test_run_messages enable row level security;

-- Supabase's default privileges grant new public tables in full; members insert only what is
-- theirs to say: the author, the stamps and the verdict are not the client's to write.
revoke all on table public.test_run_messages from anon, authenticated;
grant select on table public.test_run_messages to authenticated;
grant insert (run_id, step_id, text) on table public.test_run_messages to authenticated;

create policy test_run_messages_select_member on public.test_run_messages for select to authenticated
  using (exists (
    select 1 from public.test_runs r
    where r.id = run_id and public.is_project_member(r.project_id, auth.uid())));

-- A member's own message, on a run that has ended: while it runs, «Лог» talks to the live agent.
create policy test_run_messages_insert_member on public.test_run_messages for insert to authenticated
  with check (
    author = 'member'
    and member_id = auth.uid()
    and verdict is null
    and exists (
      select 1 from public.test_runs r
      where r.id = run_id
        and public.is_project_member(r.project_id, auth.uid())
        and r.status not in ('queued', 'preparing', 'running')));

-- ── 2. the agent's reply ──────────────────────────────────────────────────────

-- `nodes` (core `TestRunNode[]`) with the action `p_step_id`'s result replaced, any depth.
create or replace function public.test_plan_with_result(nodes jsonb, p_step_id text, p_result jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  out_nodes jsonb := '[]'::jsonb;
  n jsonb;
begin
  for n in
    select e.value from jsonb_array_elements(coalesce(nodes, '[]'::jsonb)) with ordinality as e(value, i) order by e.i
  loop
    if n ->> 'kind' = 'action' and n ->> 'id' = p_step_id then
      n := jsonb_set(n, '{result}', p_result);
    elsif n ->> 'kind' = 'group' then
      n := jsonb_set(n, '{children}', public.test_plan_with_result(n -> 'children', p_step_id, p_result));
    end if;
    out_nodes := out_nodes || jsonb_build_array(n);
  end loop;
  return out_nodes;
end;
$$;

revoke all on function public.test_plan_with_result(jsonb, text, jsonb) from public, anon, authenticated;

-- The agent's reply to the discussion of run `p_run_id`, about step `p_step_id` (null: the run).
-- With `p_verdict` (`{ stepId, status, note }`) the step's result becomes that verdict: the agent's
-- verdict from the run is kept in `revised` (`{ from, note, by, at }`, the first one through later
-- changes), and a run that ended `passed` / `failed` takes the status core finishedRunStatus gives
-- (decision 3). A verdict equal to the step's current one changes nothing: the reply is recorded
-- without a change (a dispute answered twice at once).
-- security definer: the caller may not have started the run, and only the starter updates it.
create or replace function public.record_test_run_reply(p_run_id uuid, p_text text, p_step_id text default null, p_verdict jsonb default null)
returns public.test_run_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.test_runs;
  v_step text;
  v_status text;
  cur jsonb;
  next_result jsonb;
  next_plan jsonb;
  change jsonb;
  msg public.test_run_messages;
begin
  select * into r from public.test_runs where id = p_run_id for update;
  if not found or auth.uid() is null or not public.is_project_member(r.project_id, auth.uid()) then
    raise exception 'test_run_not_found' using errcode = 'P0002';
  end if;
  if r.status in ('queued', 'preparing', 'running') then
    raise exception 'test_run_active: the run has not ended yet' using errcode = 'P0001';
  end if;

  if p_verdict is not null then
    v_step := p_verdict ->> 'stepId';
    v_status := p_verdict ->> 'status';
    if v_status is null or v_status not in ('passed', 'failed', 'blocked') then
      raise exception 'test_verdict_status: % is not a verdict', coalesce(v_status, 'null') using errcode = 'P0001';
    end if;
    cur := jsonb_path_query_first(r.plan, 'lax $.** ? (@.kind == "action" && @.id == $id).result', jsonb_build_object('id', v_step));
    -- Only a verdict the agent gave: not a step it never reached, not one Kermanych blocked.
    if cur is null or jsonb_typeof(cur) <> 'object' or cur ->> 'status' = 'skipped' or cur ? 'blockedBy' then
      raise exception 'test_verdict_step: step % has no verdict of the agent''s', coalesce(v_step, 'null') using errcode = 'P0001';
    end if;
    if cur ->> 'status' <> v_status then
      next_result := (cur - 'revised') || jsonb_build_object(
        'status', v_status,
        'note', left(coalesce(p_verdict ->> 'note', ''), 4000),
        'revised', jsonb_build_object(
          'from', coalesce(cur -> 'revised' -> 'from', cur -> 'status'),
          'note', coalesce(cur -> 'revised' -> 'note', cur -> 'note', '""'::jsonb),
          'by', auth.uid(),
          'at', now()));
      next_plan := r.plan || jsonb_build_object(
        'main', public.test_plan_with_result(r.plan -> 'main', v_step, next_result),
        'cleanup', public.test_plan_with_result(r.plan -> 'cleanup', v_step, next_result));
      update public.test_runs
      set plan = next_plan,
          status = case
            when r.status not in ('passed', 'failed') then r.status
            when jsonb_path_exists(next_plan, 'lax $.** ? (@.kind == "action" && (@.result.status == "failed" || @.result.status == "blocked"))') then 'failed'
            else 'passed'
          end
      where id = r.id;
      change := jsonb_build_object('stepId', v_step, 'from', cur ->> 'status', 'to', v_status);
    end if;
  end if;

  insert into public.test_run_messages (run_id, author, member_id, step_id, text, verdict)
  values (r.id, 'agent', auth.uid(), coalesce(p_step_id, case when change is not null then v_step end), left(p_text, 4000), change)
  returning * into msg;
  return msg;
end;
$$;

revoke all on function public.record_test_run_reply(uuid, text, text, jsonb) from public, anon;
grant execute on function public.record_test_run_reply(uuid, text, text, jsonb) to authenticated;
