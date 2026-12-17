-- «Тестування» in the operator's language: what a run's `error` says — the run ahead a queued run
-- waits for, or an exploration that recorded no step — also stored structured, so the UI words it
-- in its own locale instead of showing the Ukrainian sentence the starter's machine wrote.
--
-- Shape of trust: unchanged. Only the member who started a run writes it, the note included.
--
-- Nothing to backfill: an earlier run has no note and shows its `error` as written.

-- packages/core `TestRunNote`: `{ code: "waiting", title? }` or `{ code: "no_flow" }`.
alter table public.test_runs
  add column note jsonb
    check (note is null or jsonb_typeof(note) = 'object');

comment on column public.test_runs.note is
  'What the run''s error says, structured for the UI to word: the run ahead a queued run waits for, or an exploration that recorded no step.';

grant update (note) on table public.test_runs to authenticated;
