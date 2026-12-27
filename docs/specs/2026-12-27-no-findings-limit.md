# «Знахідки»: a session reports as many as it finds

- **Date:** 2026-12-27
- **Scope:** `packages/core`, `apps/api` (`report_finding`), README.
- **Builds on:** `docs/specs/2026-10-13-agent-findings.md` (this removes the limit of its
  decision 7), `docs/specs/2026-12-08-findings-inbox.md` (decision 4, the similarity check).

## Goal

The operator's report: when developers connect an existing project, above all an old one, agents
find so many problems that they do not fit into the 20 open findings a session may hold. He
proposed to remove the limit, or to change how findings are reported.

## Context

- `report_finding` refused a new finding while 20 of the session's findings were open
  (`OPEN_FINDINGS_LIMIT`). Its description told the agent that number up front. The limit was
  meant to stop a runaway agent.
- On this machine it stopped none. `session_findings`, read on 2026-12-27, holds 787 findings of
  393 sessions, and no title appears twice in one session or in one project. Two sessions reached
  20, both audits the operator had asked for.
- The refusal was the smaller harm. The agents knew the number and planned around it, as their
  transcripts show:
  - A code audit (22.12) filed 20 findings and wrote about 40 more confirmed problems into a
    document of the audited repository, where the «Знахідки» list does not show them. Two problems
    it met on the next two days were refused.
  - A UI audit (23.11) grouped its cosmetic defects to stay under 20. The next day it did not
    report a failing test, because the limit was full.
- Since 2026-12-08 a repeat is caught another way: a report that looks like a finding the project
  already has, the session's own included, is refused and that finding is named.

## Decisions

1. **No limit.** The constant, the refusal and the number in the description are gone. An agent
   that repeats itself is still stopped by the similarity check, and the operator sees the
   session's ⚑ count grow live and can stop the session.
   - Rejected: a higher number, or a project setting. The agent plans around any number it is
     told, and nobody knows in advance how many problems an old project has.
   - Rejected: a high limit the agent is not told about. It guards against a loop that has not
     happened, and it would cut a real audit without warning.
   - Rejected: one summary finding per audit. Findings are filed, dismissed, delegated and matched
     with their repeats one by one, and a summary allows none of that.
2. **The description says there is no limit and asks for one finding per problem.** A session that
   was refused earlier still has «Stop reporting» in its history, and an agent may merge or leave
   out problems by habit. What counts as a finding does not change: a real problem seen in code or
   output, no style advice.
3. **`list_findings` keeps showing all of the session's own findings.** An audit session works
   through them one by one, so a cut list would hide part of its queue. A line is about 180
   characters, so 60 findings take about 11,000. Other sessions' findings stay at the latest 50.

Two places grow with the number of findings and stay as they are:

- `report_finding` compares a report with every finding of the project. The comparison takes 12 ms
  for 787 findings and 29 ms for 2,000.
- «Створити задачу» on a scheduled run's notification puts all open findings of the run into one
  card's description. A run with many findings makes a long text, which the operator sees in the
  task form before creating the card.

## Changes

- **Core** (`findings.ts`, `index.ts`): `OPEN_FINDINGS_LIMIT` removed.
- **API:** `findings/findings-tools.ts` — the refusal removed, the description as in decision 2.
  `registry.service.ts` — `countOpenFindings` removed, nothing else read it. The counter the UI
  shows is `Session.openFindings`, unchanged.
- **Docs:** README; a «Superseded in part» line in the three specs that name the limit:
  `2026-10-13-agent-findings.md`, `2026-12-08-findings-inbox.md`,
  `2026-12-24-agent-task-delegation.md`.

## Verification

- `pnpm --filter '@kermanych/api^...' build` (core, cloud, remote), then `tsc --noEmit` in
  `apps/api`: clean.
- `apps/api`, `vitest run test/findings.spec.ts test/delegation.spec.ts test/browser-mcp.spec.ts`:
  105 passed. In `findings.spec.ts` a new test replaces the one of the limit: one session reports
  60 findings through the MCP handler, all are recorded, the session's counter says 60,
  `list_findings` names every one, and a repeat of one of them is refused.
- The numbers in Context come from read-only queries of this machine's database and a search of
  its omp and Claude Code transcripts for the refusal's text. The comparison time is the median of
  25 runs of `similarFindings` over the same findings.
- Not verified: a real agent that reports more than 20 findings with the new description. The UI
  code did not change and was not checked in a browser.

## Documentation impact

`kermanych/README.md`: «Agent findings («Знахідки»)» — no limit on how many a session reports;
«Delegated tasks («Доручення»)» — launching a task no longer frees a place among 20.
