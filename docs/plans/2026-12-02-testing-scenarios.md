# Plan: «Тестування» — saved scenarios an agent runs in the live app

Task document: `docs/specs/2026-12-02-testing-scenarios.md` (approved 2026-12-02).

## Architecture in one paragraph

A run's agent is a `review` child session stamped `tester: true` (so it inherits the QA tester's
temporary browser, credential tools, preview-of-the-parent and Mobile clean start) and `testRun:
<cloud run id>` (which swaps the QA tools for the run tools, drops the findings tools and takes it
off the agent slots). Its parent is either the chosen agent session or a **testing copy**: a
machine-local row (`testing_copies`) owning a detached worktree of `origin/<branch>`, which the
preview and device services resolve like a session. Scenarios, runs, filings and screenshots live in
the cloud; the api writes a run (only its starter may), the UI writes scenarios and filings.

## Steps

| # | Step | Files | Verification |
|---|------|-------|--------------|
| 1 | Core contract: shapes, expansion, finalize, issues, task text, refusal, prompt pieces, drafting; `Session.testRun`; `test_run_update`; the `scenario-tester` agent | `packages/core/src/testing.ts`, `agents.ts`, `types.ts`, `index.ts`, `test/testing.spec.ts` | `vitest run test/testing.spec.ts test/agents.spec.ts`, `tsc` |
| 2 | Cloud: tables `test_scenarios`, `test_scenario_refs` (trigger: refs, cycle, same project), `test_runs`, `test_run_filings`, bucket `test-run-images`, RLS by decision 15; wrappers | `supabase/migrations/20261202090000_testing_scenarios.sql`, `packages/cloud/src/testing.ts`, `index.ts`, tests | local stack: RLS suite; unit suite; `tsc` |
| 3 | Api: registry (`sessions.test_run`, `testing_copies`, `test_runs_local`), testing copies (create, reset, clean, 7-day housekeeping), preview/device resolve copies, run queue and lifecycle, MCP run tools, supervisor hooks (no slot, spawn, retire, cwd), step drafting, routes | `apps/api/src/testing/*`, `registry/registry.service.ts`, `preview/preview.service.ts`, `device/device.service.ts`, `browser/browser-mcp.service.ts`, `supervisor/supervisor.service.ts`, `http/testing.controller.ts`, `app.module.ts`, tests | `vitest run test/testing*.spec.ts` + touched suites, `tsc --noEmit` |
| 4 | Design prototype of the page, screenshots, operator review | `docs/design/2026-12-02-testing/`, dev route | screenshots at 390 / 1280 |
| 5 | UI: route and nav after «Синергія», `TestingPage.vue` (rail, scenario editor with references and «Після запуску», runs history, live run with browser, steps, log, composer), store, the shared «Створити задачу» dialog extracted from `SessionFindings.vue`, «ШІ-команда» entry, run sessions hidden from «Агенти», i18n uk/en | `apps/ui/src/...` | `vue-tsc --noEmit`, touched vitest files, live preview |
| 6 | Docs: README «Тестування» section; spec «Verification» | `kermanych/README.md`, the spec | — |

## Risks and order

- Step 2's migration must be applied to the team's Supabase project before the UI reaches users
  (`kermanych/README.md` → «Applying a migration to the team's project»).
- Steps 2 and 3 run in parallel against the cloud signatures fixed in step 1's contract.
- A real run needs the desktop app (session browser); the web preview covers only the page, the
  editor, the history and the disabled «Запустити».
