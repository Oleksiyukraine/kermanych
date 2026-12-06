-- «Дослідницьке тестування» (docs/specs/2026-12-06-exploratory-testing.md): a «Тестування» run
-- with no saved scenario — its agent explores the app as a new user, builds one flow and records
-- the steps into the run's plan — and the scenario an operator saves from such a run.
--
-- Shape of trust: unchanged (docs/specs/2026-12-02-testing-scenarios.md, decision 15). Only the
-- member who started a run writes it, now also the title and the description its agent gave the
-- flow; any member saves a scenario, now optionally naming the run it came from.
--
-- Existing rows keep their meaning: every earlier run has a scenario and no scenario has a source
-- run, so there is nothing to backfill.

-- ── 1. runs: one that walks no scenario ───────────────────────────────────────

alter table public.test_runs alter column scenario_id drop not null;

-- packages/core `TestExploration`: `{ hint, description }`. Present for an exploratory run, whose
-- `scenario_title` is the title its agent gave the flow it built (empty until then).
alter table public.test_runs
  add column exploration jsonb
    check (exploration is null or jsonb_typeof(exploration) = 'object');

comment on column public.test_runs.exploration is
  'Present for an exploratory run (no scenario): the operator''s hint and the description its agent gave the flow it built.';

-- A run walks a saved scenario or explores.
alter table public.test_runs
  add constraint test_runs_scenario_or_exploration
    check (scenario_id is not null or exploration is not null);

-- The starter's machine writes the flow's title and description as its agent names them (the
-- update policy still lets only the starter write the run).
grant update (scenario_title, exploration) on table public.test_runs to authenticated;

-- ── 2. scenarios: the exploratory run one was saved from ──────────────────────

-- The target of test_scenarios' (source_run_id, project_id) key: a scenario names a run of its
-- own project.
alter table public.test_runs
  add constraint test_runs_id_project_key unique (id, project_id);

alter table public.test_scenarios add column source_run_id uuid;

comment on column public.test_scenarios.source_run_id is
  'The exploratory run this scenario was saved from («Зберегти як сценарій»); null for one written by hand or once that run is deleted.';

-- `set null (source_run_id)`: deleting the run leaves the scenario without its origin; the
-- project half of the key is not the FK's to clear.
alter table public.test_scenarios
  add constraint test_scenarios_source_run_fkey
    foreign key (source_run_id, project_id)
    references public.test_runs (id, project_id)
    on delete set null (source_run_id);

-- «Збережено як …» on a run, and the FK's own lookup when a run is deleted.
create index test_scenarios_source_run_idx on public.test_scenarios (source_run_id)
  where source_run_id is not null;

-- The stamps trigger of 20261202090000, plus one rule. Members have no column grant on
-- `source_run_id`, so on update only the FK above writes it: the run the scenario was saved from
-- was deleted. That is not an edit of the scenario, and its «змінено: хто · коли» stays.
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
    if new.source_run_id is distinct from old.source_run_id then
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      return new;
    end if;
    new.updated_by := auth.uid();
  end if;
  new.updated_at := now();
  return new;
end;
$$;
