# «Тестування»: disputing a step's verdict in the run's «Обговорення»

- **Branch:** `feature/add-testing-verdict-dispute-chat`
- **Status:** decisions agreed with the operator (2026-12-14); implemented on this branch.
- **Scope:** `supabase/migrations`, `packages/core` (`testing.ts`), `packages/cloud` (`testing.ts`),
  `apps/api` (`testing/`, `http/testing.controller.ts`), `apps/ui` (the run view, the store, i18n),
  `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-12-02-testing-scenarios.md`, `docs/specs/2026-12-06-exploratory-testing.md`.

## Goal

Users of «Тестування» (2026-12-14): the testing agent sometimes makes a wrong call and marks a
correct flow as a failure, and the developers have no way to correct it. «Maybe add a chat somewhere
next to the logs.»

## Context (before this change)

- A run's verdicts are written only while it runs, by its agent (`report_step_result`,
  `record_flow_step`) through the machine of the member who started it (`TestRunRecorder`). When
  the agent's turn ends the plan is closed (`finalizePlan`), the status set (`finishedRunStatus`) and
  the agent session retired (`TestingService.finish`).
- RLS on `test_runs` lets only the member who started a run update it
  (`20261202090000_testing_scenarios.sql`, decision 15 of the testing spec).
- The run view's right column (`TestRunView.vue`) has «Кроки» and «Лог». «Лог» is the run session's
  transcript; it exists only on the machine that started the run, and its composer is enabled only
  while the run is active.
- So after a run nobody can change a verdict, and a teammate cannot even talk to the agent.

## Decisions

1. **Only the agent changes a verdict.** A member argues in the run's «Обговорення»; the tester agent
   answers and either changes the verdict itself or explains why it keeps it. There is no
   «change the verdict» button for people.
   Rejected: a human override with a reason (the operator chose that the agent stays the one that
   judges); both.
2. **Any member of the project may dispute.** Messages live in a new cloud table any member reads
   and writes as themselves, like `test_run_filings`. The verdict change goes through a
   `security definer` function, so a member who did not start the run can have it changed.
   Rejected: only the run's author (that is exactly the complaint).
3. **The run's status follows the corrected verdicts.** A finished run (`passed` / `failed`) is
   recomputed by the `finishedRunStatus` rule: `failed` while any step is ✗ or ⏸, else `passed`.
   A `stopped` or `error` run keeps its status: it says how the run ended, not what it found. The
   step leaves (or joins) the run's issues. The agent's original verdict stays visible on the step,
   struck through, with who disputed it and when; the new note is the agent's reason.
   Steps Kermanych blocked after a failed group (`blockedBy`) stay ⏸: nobody walked them, so a
   rerun is needed to know.
   Rejected: a «disputed» badge only (the run stays red after the agent agreed).
4. **Any step verdict can be disputed**: ✓, ✗ and ⏸ the agent gave. Not a step the agent never
   reported (`skipped`) or one Kermanych blocked (`blockedBy`), and not a ⚑ problem (it does not
   fail the run; it is simply not filed).
5. **Nothing is carried forward.** A correction changes this run only; the scenario and later runs
   are not changed. «✦ Уточнити кроки» stays as it is.
   Rejected: offering «Уточнити кроки» with the discussion; feeding corrections into later runs'
   prompts.

### Settled without a separate question (open to correction)

- **Where.** A third tab «Обговорення» in the run's right column, next to «Кроки» and «Лог», shown
  once the run has ended (during a run the «Лог» composer already talks to the live agent). It works
  on every machine of the team, not only the one that ran the test. «Оскаржити» on a step (in
  «Кроки») and on a step issue (in the centre) opens the tab with that step chosen; a message can also
  be about the run as a whole.
- **Who answers.** The run's agent session is gone once the run ends, so the reply is one model call
  on the machine of the member who wrote, through the assistant pool, as «Розбити на кроки» does:
  the project's tester model, the tester's effort (`medium` when none is chosen), read-only tools in
  the project's checkout (none when it has no checkout there). It is given the run (every step with
  its id, expected result, verdict and note, the summary), the discussion so far, and the disputed
  step's screenshot as an image. It cannot open the app again; it is told so and says when only a
  rerun would settle it. It answers in the language of the member's message.
- **Trust.** «Only the agent changes a verdict» is a product rule, not a security boundary: a
  member's machine makes the model call and records the reply, as the starter's machine records the
  verdicts during a run today. The function refuses everything a reply cannot do: change a running
  run, a step that is not the agent's verdict, a status other than ✓ / ✗ / ⏸.
- **Waiting.** The reply takes as long as a model turn (up to 5 min). The member's message is saved
  first; while the agent answers the tab shows «Тестувальник переглядає…». An unreadable answer is
  an error toast; the message stays and can be followed by another.
- **Seeing teammates' messages.** The thread is read when the tab opens and after each send;
  there is no live push from other machines (runs are not pushed either).

## Changes

### Cloud (`supabase/migrations/20261214090000_testing_verdict_disputes.sql`, `packages/cloud`)

- `test_run_messages(id, run_id, author 'member' | 'agent', member_id, step_id, text, verdict,
  created_at)`. Members read the messages of their projects' runs and insert their own (columns
  `run_id`, `step_id`, `text` only; the run must have ended). No update, no delete; the run's
  deletion takes them.
- `record_test_run_reply(p_run_id, p_text, p_step_id, p_verdict)` (`security definer`): the agent's
  reply as a message and, with `p_verdict` (`{ stepId, status, note }`), the step's result rewritten
  (`revised: { from, note, by, at }` keeps the first verdict) and the run's status recomputed, under
  a row lock. A verdict equal to the current one is recorded as a reply without a change.
- `packages/cloud`: `listTestRunMessages`, `insertTestRunMessage`, `recordTestRunReply`,
  `downloadTestRunImage`.

### Core (`packages/core/src/testing.ts`)

- `TestStepResult.revised`, `TestRunMessage`, `TEST_RUN_MESSAGE_MAX`, `isDisputable`,
  `disputeReplyPrompt`, `parseDisputeReply`.

### API

- `POST /api/testing/runs/:id/messages` (`{ text, stepId? }` → `{ message, reply, run }`):
  `TestingService.discuss`; the run is also pushed as `test_run_update`.

### UI

- `TestRunDiscussion.vue`: the thread, the step picker and the composer; `TestRunView.vue`: the tab
  and «Оскаржити»; `TestPlanList.vue`: «Оскаржити» on a step (shown on a failed step and on hover
  of the others, so it does not crowd the column) and the revised verdict; the store's
  `messages`, `loadMessages`, `discuss`; i18n `uk` / `en`.

## Verification

- `packages/core`: `vitest run test/testing.spec.ts` — 28 passed, 4 new: what can be disputed, the
  prompt (ids, verdicts, notes, what cannot change, an earlier change, the discussion), the
  answer's parsing (a verdict dropped for a blocked or skipped step, the same status, `skipped`).
- `apps/api`: `vitest run test/testing.spec.ts` — 20 passed, 3 new: the message saved first, the
  tester's model with read-only tools, `medium` effort by default and the settings' effort when set,
  the step's screenshot as an image, the changed verdict recorded and pushed as `test_run_update`;
  refusals (active run, a skipped step, an empty message); an unreadable answer keeps the message.
- `packages/cloud`: `vitest run test/testing-rls.spec.ts test/testing.spec.ts` against a local
  Supabase stack (`supabase start`, then `supabase migration up --local`) — 27 passed, 1 new:
  no message while the run is active; a colleague who did not start the run writes and gets a
  verdict changed; an outsider neither writes nor reads; a forged `author` or `member_id` and a
  direct update of the run are refused; the function refuses a blocked step, `skipped`, an unknown
  step, an outsider; a step inside a group changes and keeps the run's verdict in `revised`
  through a second change; the same verdict changes nothing; ✓ → ✗ fails a passed run and back
  passes it; the run stays `failed` while a Kermanych-blocked step remains. After deleting the run,
  `psql` counted 0 orphaned messages.
- `apps/api` `tsc --noEmit`, `apps/ui` `vue-tsc --noEmit`: clean. `apps/ui` `testing-store`,
  `testing-view` and the i18n specs: 57 passed.
- UI in the live preview (it has no cloud, so a run and a thread were put into the store from the
  browser console): the «Обговорення» tab beside «Кроки» / «Лог», «Оскаржити» on the issue opening
  it with the step chosen, the empty state, messages of members and of the tester with the verdict
  change, the struck-through verdict on a changed step, the «Тестувальник переглядає вердикт…» wait,
  and the preview's refusal giving the draft back.

Not verified: a real model's reply (the api test drives a fake model) and a send through the
desktop app against the team's cloud — the preview has no cloud and no test account is configured.

## Documentation impact

`kermanych/README.md`, «Тестування» (scenario runs): «Shared with the team», «After a run» and
«Routes» describe the discussion, the new table and the route.
