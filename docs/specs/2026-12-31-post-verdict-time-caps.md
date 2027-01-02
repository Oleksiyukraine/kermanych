# Time caps for a «Посіпака» run after its verdict and for a «Тестування» run

- **Date:** 2026-12-31
- **Branch:** `feature/add-post-verdict-and-testing-time-caps`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».
- **Extended:** 2027-01-02, `feature/cap-post-verdict-work-turn`: the rest of the work turn after the
  verdict (decisions 11-15), the one case the first change left without a cap.

## Goal

An unattended run must not hold an agent slot or a queue without end. Before the change, «Посіпака»'s
time cap covered only the work up to the first verdict, and a «Тестування» run had no cap at all.

## Context (before the change)

- `MINION_TIME_CAP_MS` (2 h) and `MINION_GRACE_MS` (10 min) in `packages/core/src/minion.ts`.
  `onMinionVerdict` stopped the clock, and `advanceMinion` then drove the check, the docs turn and the PR
  turn with none.
- **«Перевірка перед ПР»** already limits each turn of «Ревізор» (`REVIEW_TURN_CAP_MS`, 30 min: the
  review and the recheck); past it the check ends `failed` and the run goes on. The run's **own** turn on
  the findings (the check's state `fixing`) had no limit.
- `TestingService.watch()` waited only for the status of the run's session. A turn that hung held every
  later run on that branch copy or session. Only the preview's start (20 min) was limited.

## Decisions

1. **Each turn Kermanych starts after the verdict has 30 minutes** (`MINION_TURN_CAP_MS`): the answer to
   «Ревізор»'s findings, the documentation, the PR. Each turn gets its own 30 minutes. The time «Ревізор»
   works does not count: its own cap covers it.
2. **Past it, the same path as the cap of the work**: `MINION_TIME_CAP_PROMPT`, then `MINION_GRACE_MS`,
   then the turn is stopped and the session rests on `in_review`. The result is `needs_decision` with
   `review_time_cap`, `docs_time_cap` or `pr_time_cap`, and it counts as a failed run. A turn that ends by
   itself within the grace gives the same result, with the agent's report as `reason`; the run goes no
   further.
3. **A pull request that did open is the result** (`pr`, or `review_blocker` when «Ревізор» left one
   open), and the run still counts as failed. This is the rule the cap of the work already had
   (`2026-10-23-minion-auto-run.md`, decision 9); a card that says «no time for the PR» beside an open PR
   would mislead.
4. **A report does not stop this clock.** The first `report_outcome` ends the clock of the work and
   starts the one of decision 11. In a later turn only the end of the turn stops the clock: an agent
   that reports and then hangs is stopped too.
5. **A turn past its cap in `review` ends the check** as `cancelled` / `stopped`, like the agent's own
   `needs_decision` in that turn. Unlike a reviewer's timeout, it does not go on to the PR: the findings
   were not answered.
6. **The clock starts where the message goes in** (`deliverNow`), so the wait for an agent slot does not
   count, and neither does a pause on the plan's usage limit or the time the app is closed: both were
   already kept by the run's frozen clocks (`run-state.ts`), which needed no change.
7. **A run the operator leads has no cap**, as before (`attended`), also in the docs and PR turns that
   follow a later `ready`.
8. **A «Тестування» run has 60 minutes from its agent's start** (`TEST_RUN_CAP_MS`). Past it the agent
   is stopped (`stopSession`, as «Зупинити» does), the run ends `error` with the note `time_cap`, and the
   next run on the target starts. There is no request to finish: the steps reported so far are already
   on the run. A pause on the plan's usage limit does not count.
9. **Writing to a «Тестування» agent does not lift its cap.** The page invites a word during the run («я
   сам увійшов через Google»), and the run still holds its target's queue.
10. Both caps are constants; there is no setting.

Added on 2027-01-02. An agent that reported in the work turn and then hung (a model request, a command)
held its slot without end: the clock of the work was gone and no new turn had started.

11. **The rest of the work turn has `MINION_TURN_CAP_MS` from the first verdict.** Not what was left of
    the 2 hours: that is anything from a minute to almost two hours, and the agent only has to end its
    answer. No new constant.
12. **A second report moves nothing**, before the cap or within the grace; its summary becomes the
    verdict's. A first verdict within the grace of the work's own cap starts the 30 minutes too, so the
    turn is asked to stop once more if it goes on.
13. **Past it, the path of decision 2, with a code of its own, `verdict_time_cap`**: `needs_decision`, the
    verdict's summary as `reason`, a failed run. `time_cap` keeps its meaning, a work cap reached with no
    verdict. A turn that ends by itself within the grace gives the same result.
14. **The run does not go on with the verdict it has**, whatever that verdict is. Rejected: taking the
    stop for the end of the turn. It was forced, so whether everything is committed is unknown, and a
    person decides.
15. **The other rules of the clocks hold** (decisions 6 and 7), and the saved state keeps its format. A
    row an older build saved holds the verdict and no clock: the turn that continues it gets the whole
    30 minutes.

Unchanged: the work up to the verdict, «Розклад» runs, the slot queue, the detection of a hung turn.

## Changes

- **core:** `MINION_TURN_CAP_MS`, four values in `MINION_REASON_CODES`, `TEST_RUN_CAP_MS`,
  `TestRunNote` value `time_cap`.
- **api:** `supervisor.service.ts` — `startMinionTurnClock`, `minionTimeCap`, `minionAbort`,
  `onMinionVerdict`, `onMinionTurnEnd`, `minionCapResult`, `minionPrResult`;
  `testing.service.ts` — `startCap`, `holdCap`, `timeUp`.
- **ui:** the texts of the four codes and of the note in both catalogs; «Як працює» of «Посіпака»
  names the limits.
- **Data:** no migration. `test_runs.note` and `session_report` are free-form `jsonb`; a build older than
  this one drops an unknown code and shows «потрібне рішення» without a reason, or the run's stored
  `error`.

## Verification

- **api, with a fake clock and a driven child:** `minion.spec.ts` (a docs and a PR turn past the cap →
  the request, the stop after the grace, the code, one failure; a report that does not stop the clock; a
  PR opened past the cap; a fresh cap per turn; the answer to «Ревізор»; the usage-limit pause; the
  operator's message), `supervisor.restart-resume.spec.ts` (a restart 10 minutes into the docs turn keeps
  the other 20), `testing.spec.ts` (the cap ends the run and starts the next one; the pause; a run that
  ends in time).
- The 74 api spec files that use `SupervisorService` or `TestingService` (`--maxWorkers=4`): 1017 passed.
  core: 825 passed. ui, the specs on these texts and both catalogs: 124 passed.
- `tsc` of api and ui: clean, after `pnpm --filter @kermanych/core build` and the api's build.
- **Preview:** the «Посіпака» page shows both limits; the four reasons and the run's note were read from
  the running bundle in both languages.
- **Not verified:** a real «Посіпака» or «Тестування» run that reaches a cap (tests with a driven child
  only), and the reasons on a real card and a real run page (they need a signed-in user).

The work turn after its verdict (2027-01-02):

- **api, with a fake clock and a driven child:** `minion.spec.ts` (a turn that ends in time goes on to the
  PR; one that never ends → the request at 30 minutes, the stop after the grace, the code with the
  summary, one failure, a free slot, also for a verdict a minute before the work's own cap; an end within
  the grace → one result; a second report; a first verdict within the grace of the work's cap; the
  usage-limit pause; the operator's message), `supervisor.restart-resume.spec.ts` (a restart 10 minutes
  after the verdict keeps the other 20; a row of an older build gets the whole cap). Both files: 106
  passed.
- ui, `minion-view.spec.ts` and the specs on both catalogs: 123 passed. `tsc` of api and `vue-tsc` of ui: clean.
- **Not verified:** a real «Посіпака» run that hangs after its verdict, and the new reason on a real card
  (tests only).

## Documentation impact

`kermanych/README.md`: «Пауза на ліміті», «Продовжити після перезапуску», «Посіпака» (time limits, when it
pauses, `/minion`), «Розклад», «Тестування». Pointers in `2026-10-23-minion-auto-run.md` and
`2026-12-02-testing-scenarios.md`. On 2027-01-02: the «Time limits» item of «Посіпака» and the first of
those pointers.
