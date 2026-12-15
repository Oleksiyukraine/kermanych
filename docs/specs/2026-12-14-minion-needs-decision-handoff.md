# «Посіпака»: продовжити «потрібне рішення» з оператором

- **Date:** 2026-12-14
- **Branch:** `feature/minion-needs-decision-handoff`
- **Builds on:** `docs/specs/2026-10-23-minion-auto-run.md` (decisions 9, 12),
  `docs/specs/2026-11-09-minion-takeover.md` (`/minion`, the opposite direction).
- **Findings:** 86d35f6d («потрібне рішення» — тупик), 25dfa1ed (`report_outcome` пише підсумок
  лише англійською).

## Goal

«Аналіз фічі проєкту» (2026-12-14): of 214 minion runs, 21 ended with `needs_decision`, and none
of them reached a PR in the same session. 19 cards were closed without a PR, 5 tasks were filed
again from scratch, and the minion's analysis was lost each time. The operator needs to take a
stopped minion session back into an ordinary conversation — or a «Глибокий аналіз» — on the same
conversation and branch, instead of filing the card again. And the «потрібне рішення» reason the
board shows must be in the operator's language and say first which decision is needed.

## Context

- A minion run's row carries `minion: true`. `SupervisorService.unattended()` reads it, and
  `spawnOpts` gives every spawn of such a row the no-ask overlay and no `ask_decisions` /
  `hand_to_operator`. The `kermanych` MCP server lists `report_outcome` for it.
- A message from the operator only marks the `MinionRun` `attended` (no time cap). The row stays
  `minion`, so every wake of the child starts it again without the ask tools, with the card
  instruction (rule 3: stop before a public API or schema change) in its context.
- `/minion` (`handToMinion`) turns an ordinary session into a minion run; nothing turns a minion
  session back.
- `report_outcome`'s `summary` is described as «A paragraph or two in English». It becomes
  `minionResult.reason` and the tooltip of KDecisionMark on the card, in the session header and on
  «Карта агентів».

## Decisions

1. **Two commands, mirrors of `/minion`:** `/take` («Продовжити зі мною») and `/deep`
   («Продовжити як глибокий аналіз»). Text after the command reaches the agent as the operator's
   words. They go through the ordinary message path (`sendMessage` → `takeBackFromMinion`), like
   `/minion`, so a button and the composer are one code path.
2. **Buttons** beside «потрібне рішення»: in the session header (AgentsPage) and on the «Дошка»
   card when the card's session lives on this machine. A board click sends the command and opens
   the session in «Агенти». *Rejected:* a «Схвалити план» quick reply — the operator declined
   quick-reply buttons twice; the gap is that the run cannot become a conversation at all.
3. **Which sessions:** an open minion session (`minion`, not merged, not archived), in any phase.
   A run still working on its own is taken too — it is the operator's session; its turn is cut,
   like ■. Anything else is refused with `minion_takeback_unsupported`.
4. **What changes on the row:** `minion` off and `minionResult` cleared; `/deep` also sets
   `deepAnalysis`. The `MinionRun` is forgotten (phase, clock). The child is stopped (its exit is
   neither an `error` nor a failed run) and woken on the same conversation: `spawnOpts` then gives
   it the ask tools back, and the MCP server no longer lists `report_outcome`.
5. **The prompt** (`minionTakebackPrompt`, core): the operator took the session back from
   «Посіпака»; the analysis and the report above are the starting point, not to be redone; the
   «Посіпака» card rules (smallest change, stop before an API or schema change, `report_outcome`)
   no longer apply; ask the decision the report named before implementing what it settles. `/deep`
   wraps it in `deepAnalysisPrompt` plus the resolved `deep-analysis` skill, as a deep-analysis
   card's first prompt: document and questions first, code after approval.
6. **The card:** the card report is written again at once, without `minion`, so «потрібне рішення»
   leaves the card; its status follows the session's new turn into the working lane. The minion's
   report stays in the transcript (its `report_outcome` call and last message), and a notice says
   the session was taken back.
7. **Counts:** nothing is emitted on `minionResult$`, so the run counts toward neither the
   failures nor the pause. In «Аналітика» the session now counts as the ordinary agent session it
   became, not as a minion run with `needs_decision`; the usage hours already ledgered keep their
   `minion` class. *Rejected:* a separate column to keep the session in the minion counts — one more
   flag on every row for one count, while the work is the operator's from here.
8. **A failed wake or send** puts `minion`, `minionResult` and `deepAnalysis` back, keeps the run
   idle and attended, and drops a child woken without the minion's mode — the same restore as
   `/minion`.
9. **The running count:** `MinionService` recomputes it on any session update while a run is
   counted, so a run taken back mid-work frees its place in the cap at once.
10. **The verdict's language:** `report_outcome`'s description asks for the summary in the
    operator's agent language (resolved like the findings tools), and a `needs_decision` summary
    opens with one sentence naming the decision needed, the evidence after it. The outcome
    contract says the same.
11. **A plain answer** to a stopped run is unchanged (decision 9 of the 2026-10-23 spec): the run
    stays the minion's, attended. `/take` is the way out of the minion's rules.
12. **`/deep` is a command only in a minion session** (amended 2026-12-15). `/deep` is also the
    helper «Думай глибше» (`ultrathink`). As a command everywhere, it refused every `/deep` in an
    ordinary session. So `deep` is `minionOnly` in `DEFAULT_COMMANDS`: `parseCommand(text,
    { minion })` resolves it only for a session with `minion`, and the composer's `/` list offers
    it only there (and hides the helper of the same name there). Anywhere else `/deep` is the
    helper, as before. `/take` has no helper and stays refused outside a minion run.

## Changes

- **core**
  - `commands.ts`: `take`, `deep` in `DEFAULT_COMMANDS`.
  - `minion.ts`: `minionTakebackAllowed(session)`, `minionTakebackPrompt(note, { deep })`;
    `MINION_OUTCOME_CONTRACT` — the decision first.
  - `i18n-codes.ts`: notices `minion_takeback_started`, `minion_takeback_deep_started`; error
    `minion_takeback_unsupported`.
- **api**
  - `supervisor.service.ts`: `sendMessage` routes `/take` and `/deep` to `takeBackFromMinion`;
    `stopForRespawn` shared with `handToMinion`; the deep-analysis skill block shared with the
    first prompt (`deepAnalysisBlock`).
  - `minion/outcome-tool.ts`: `outcomeTool(language)` instead of the constant;
    `browser/browser-mcp.service.ts` lists it with the session's language.
  - `minion/minion.service.ts`: the running count after a take-back.
  - `test/minion.spec.ts`: the take-back cases.
  - `preview/seed.ts`: a minion session stopped on «потрібне рішення», so the preview shows the
    mark and both actions.
- **ui**
  - `lib/minion.ts`: `takebackCommand(mode)`.
  - `pages/AgentsPage.vue`: «Продовжити зі мною» and «Глибокий аналіз» beside «потрібне рішення».
  - `components/kit/KKanbanCard.vue`, `pages/BoardPage.vue`: the same two actions on a card whose
    session is on this machine.
  - `i18n/{uk,en}/index.ts`: the buttons, the commands' notices and the error.
- **docs:** README «Посіпака» — `needs_decision` and «Take a session back: `/take`, `/deep`»;
  `docs/specs/2026-10-23-minion-auto-run.md` decision 9 points here.

## Verification

- api `vitest run test/minion.spec.ts test/compact.deliver.spec.ts test/questionnaire.spec.ts
  test/human-step.spec.ts`: 59 passed, two of them new:
  - `needs_decision` → `/deep start with S1`: the minion's child is stopped without turning
    `error`; the respawned one has no no-ask overlay, gets `ask_decisions` and `hand_to_operator`,
    and the MCP server lists no `report_outcome`; the row is `minion` off, no `minionResult`,
    `deepAnalysis` on; the prompt is `deepAnalysisPrompt(minionTakebackPrompt(note, { deep: true }))`
    with the operator's words; the transcript has the `minion_takeback_deep_started` notice; the
    card report queued carries no `minion`; a turn that ends without a verdict records nothing, and
    the failure count stays where it was;
  - `/take` on a poll-started run still working: its child is stopped, the new one gets
    `minionTakebackPrompt("", { deep: false })` and the ask tools, the running count drops to 0;
    `/take` on a session that is no minion run is refused with `minion_takeback_unsupported`;
    `/deep` on the session just taken back is the helper (`ultrathink`), per decision 12.
- core `vitest run`: 683 passed (the code-list exhaustiveness spec included).
- ui `vitest run test/i18n-completeness.spec.ts test/minion-view.spec.ts`: 27 passed.
- `tsc --noEmit` (api) and `vue-tsc --noEmit` (ui): clean.
- Live preview (seed data), 1680 px wide: the seeded «Ліміт запитів до API» shows «посіпака» and
  «потрібне рішення» with «Продовжити зі мною» (primary) and «Глибокий аналіз» left of ✓ in the
  header. Pressing «Продовжити зі мною» reached `takeBackFromMinion`, whose wake failed on the
  seed's missing project folder as a toast, and the header kept both marks and both buttons (the
  restore).

Not verified: a real omp child taken back end to end (the preview has no omp on PATH and its
sessions have no folders); the «Дошка» card buttons (the preview has no cloud board, so no card
carries a session report); the English strings on screen; the summary language of a real
`report_outcome` call.

## Documentation impact

`kermanych/README.md`, section «Посіпака» (autonomous runs): `needs_decision` and the new «Take a
session back: `/take`, `/deep`» item; `docs/specs/2026-10-23-minion-auto-run.md` decision 9.
