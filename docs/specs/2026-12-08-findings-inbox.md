# «Скринька знахідок»: every finding of a project in one list, one finding per problem

> Superseded in part by docs/specs/2026-12-27-no-findings-limit.md: a session has no limit on open findings, so there are no slots to use (decision 4).
> Superseded in part by docs/specs/2026-12-31-findings-resolve-on-merge.md: a dismissal can be undone («Out of scope»), and a sighting of a resolved finding opens it again (decision 4).

- **Date:** 2026-12-08
- **Scope:** `packages/core` (finding shape, similarity, base-check line), `apps/api` (registry,
  findings tools, `GET /findings`, minion launch), `apps/ui` (board tab, inbox, session tab), README.
- **Builds on:** `docs/specs/2026-10-13-agent-findings.md` (findings, decision 5 left «a
  cross-session page» for later), `docs/specs/2026-10-23-minion-auto-run.md` (finding cards),
  `docs/specs/2026-11-23-scheduled-task-run-memory.md` (the scheduled run's earlier findings).

## Goal

A scheduled «Аналіз конкурентів» run (2026-12-08) filed this as a finding: findings get lost.
On this machine's `session_findings` of 2026-12-08:

- 489 findings; 251 decided (226 filed, 25 dismissed), 238 still open, among them 140 bugs and 27
  vulnerabilities. 230 of the 238 belong to sessions whose PR is merged.
- In 114 of the 233 sessions with findings the operator decided none. «Розклад» runs left 70 of 89
  open, «Посіпака» runs 33 of 71.
- The operator decides fast or never: the median decision comes 1 h after the report, only 30 of
  251 came after a day, and 180 open findings are older than a week.
- Triage is a walk through sessions: 28 decisions in 17 sessions on 10.11, 19 in 14 on 2.12.
- Duplicates: 20 groups, 38 extra findings, 10 extra board cards. One locale problem was
  reported 11 times; the `rpc-session.compact.spec` failure 5 times on one day. «Посіпака» took
  some of those cards and ended them `not_needed`, because the problem was already fixed.

Acceptance criteria of the finding:

1. One «Знахідки» list per project and per workspace: the open findings of every session
   (merged, archived, «Посіпака», «Розклад» included), filtered by kind, project and age.
2. In that list a finding is filed to the board, Jira or Plane, or dismissed, with the same
   dialog as in the session's tab, without opening the session.
3. `list_findings` shows the agent the open and filed findings of the whole project, so it does
   not report again what someone already reported.
4. A report similar to an existing finding is offered to join it as one more piece of evidence;
   the list shows «бачили N сесій».
5. Before «Посіпака» takes a finding, Kermanych checks whether it is fixed on the base branch
   already, and shows it to the operator.

## Context

- A finding lives in `session_findings` (local SQLite), owned by its session. The only list was
  the session's «Знахідки» tab (`SessionFindings.vue`, `GET /sessions/:id/findings`); «Аналітика»
  shows counts only.
- `list_findings` returned `registry.listFindings(sessionId)` — the calling session's own
  (`apps/api/src/findings/findings-tools.ts`). Scheduled runs worked around it with the
  «Findings earlier runs reported» block (`schedules/schedule-prompt.ts`); ordinary sessions and
  «Посіпака» had nothing.
- A finding filed to the board is a card whose id is the finding's `target.taskId`. «Посіпака»
  launches such a card with `findingKind` stamped on the session and gets `minionFindingLine`
  plus the `minion-findings` skill (`SupervisorService.openingPrompt`).
- The board page (`BoardPage.vue`) already switches between views: «Задачі», and «Jira»,
  «Linear», «Plane» when those are connected.

## Decisions

1. **The list is a «Знахідки» tab on the board** — the operator's choice, next to «Задачі»,
   «Jira», «Linear», «Plane». The switcher now always shows, since «Знахідки» always exists. The
   scope is the sidebar's (workspace, project, or all projects), computed as «Аналітика» does.
   Rejected: a new top-level section (one more item in an already long nav), a block in
   «Аналітика» (a triage list hidden under charts), a mode on «Агенти» (already crowded).

2. **One read route, decisions stay per session.** `GET /api/findings?projectIds=&status=open|all`
   returns `ProjectFinding[]` (the finding plus its project, session name and branch, and
   `sessionOrigin` `minion` / `schedule`), newest first. Filing and dismissing keep using
   `POST /sessions/:id/findings/:findingId/filed|dismiss`, so the reporting session's open counter
   moves exactly as before and arrives as a `session_update`. Kind, project and age filter on the
   client: a scope holds hundreds of rows, not thousands. Rejected: new decision routes keyed by
   finding id alone — a second path to the same state change.

3. **`list_findings` covers the project.** This session's findings first (in report order), then
   the project's other sessions' newest first, capped at 50 (`PROJECT_FINDINGS_LISTED`), each with
   its id, report day and «seen by N sessions». An optional `search` (every word must appear in the
   title, context or evidence) reaches past the cap. Rejected: the workspace — a finding belongs to
   one repository, and a workspace list would be mostly noise for the agent. Rejected: no cap —
   500 lines of findings is ~12k tokens on every call. The scheduled run's «Findings earlier runs
   reported» block stays: a workspace task's runs report into several projects.

4. **A similar report is refused with the candidates; the agent decides.** The operator's
   choice. `report_finding` compares the report with every finding of the project (all states) by
   `findingSimilarity` (core): Jaccard of stemmed title words (first five letters, stop words of
   both languages dropped) ≥ 0.4, or ≥ 0.25 when at least half of the files named in the title and
   evidence (basename, parent folder for a generic one) are shared. On a match it records nothing
   and names up to three findings; the agent calls again with `duplicateOf: <id>` (its evidence
   joins that finding as a sighting, no new finding, no open slot used) or `distinct: true`. A
   `duplicateOf` of another project's finding is refused; of the session's own finding, a no-op.
   Sightings live in `finding_sightings` (finding, session, evidence, time), go with their
   finding and with the session that added them, and reach every reader as
   `AgentFinding.sightings`. `findingSeenBy` counts distinct sessions; `findingEvidence` merges the
   evidence; the filed description carries the merged evidence and «Seen again in N more sessions».
   Tuned on the 489 findings above: it flags 92 pairs in 61 findings, the repeats among them, and
   leaves apart different problems in one file. Rejected: record and let the operator merge (the
   38 duplicates would still reach the operator). Rejected: merging automatically (a false match
   silently buries a separate problem). Rejected: embeddings or a model call — the agent already
   decides, so a cheap deterministic proposal is enough.

5. **Kermanych is the only party that knows a card came from a finding.** The finding is found by
   its board target (`findingForTask`: `status = 'filed'`, `target.kind = 'board'`,
   `target.taskId = card`). A card filed on another machine, or to Jira/Plane, has no local
   finding and gets no check.

6. **The base check informs the run and the operator; it does not skip the card.** The operator's
   choice. Right before a «Посіпака» run of a finding card starts, `findingBaseCheck` runs
   `git log --max-count=20 --since=<reported> --format=%H%x09%cI%x09%s HEAD -- <paths>` in the
   run's fresh worktree (forked from the base, so `HEAD` is the base), where the paths are the
   repository-relative files the evidence and sightings name (`findingEvidencePaths`: no absolute
   paths, no `..`, `:line` stripped). The result (`FindingBaseCheck`: time, paths, commits) is
   stored on the finding (`session_findings.base_check`) and shown in its row, and
   `minionBaseCheckLine` goes into the run's opening prompt after the kind line: the commits, then
   «check first whether the problem is still there; if one of these commits fixed it, finish with
   `not_needed` and name it», or a line that the files did not change. A failed git call or no
   file in the evidence leaves the run as before. Rejected: not taking the card until the operator
   decides — a file changes for many reasons, and the card would wait on a person, which is what
   «Посіпака» exists to avoid. Rejected: checking every open finding in the list — one git call per
   finding per view, and the answer is the same weak signal.

### Out of scope

- A team (cloud) list of findings; findings stay on the machine that reported them.
- Merging two findings that are already both recorded; undoing a dismissal.
- Similarity across projects.

## Changes

- **Core** (`packages/core/src/findings.ts`, `minion.ts`): `FindingSighting`, `FindingBaseCheck`,
  `FindingBaseCommit`, `ProjectFinding`, `FindingSessionOrigin`; `AgentFinding.sightings` and
  `.baseCheck`; `findingSeenBy`, `findingEvidence`, `findingSimilarity`, `similarFindings`,
  `findingMatches`, `findingEvidencePaths`; `renderFindingDescription` merges sightings;
  `minionBaseCheckLine`, `MINION_BASE_COMMITS_MAX`.
- **API:**
  - Registry: `session_findings.base_check` column; `finding_sightings` table with indexes, removed
    with the session that added a sighting and with the finding's session or project;
    `listProjectFindings`, `getFinding`, `sessionProjectId`, `addFindingSighting`,
    `findingForTask`, `setFindingBaseCheck`; every finding read carries its sightings.
  - `findings/findings-tools.ts`: `report_finding` gains `duplicateOf` / `distinct` and the
    similarity refusal; `list_findings` covers the project and takes `search`. A deleted session is
    answered here (`BrowserMcpService.callFinding` no longer reads the whole session list).
  - `findings/findings.controller.ts`: `GET /findings`.
  - `findings/finding-base-check.ts` and `SupervisorService.minionBaseCheck`, called from the
    minion branch of `openingPrompt`.
  - `preview/seed.ts`: findings on a merged, an archived, a done and an in-review session (open, filed to
    Jira, filed to the board with a base check, dismissed, one with a sighting), so the preview's
    «Знахідки» tab has every kind of row.
- **UI:**
  - `BoardPage.vue`: the view switcher always renders; «Знахідки» (`'findings'`) is remembered
    per workspace like the tracker tabs (no workspace selected: its own key), and its label
    carries the scope's open count, summed from `Session.openFindings` without a request.
  - `composables/useFindingsScope.ts`: the scope as «Аналітика» computes it, its key, and the open
    count with a signature that moves whenever any in-scope session's count moves.
  - `components/findings/FindingsInbox.vue`: the list. Status is the request; kind, project (shown
    only with more than one project) and age (`будь-яка`, older than a day / a week / 3 weeks)
    filter on the client (`lib/findings.ts` `filterFindings`). A late reply for an old scope is
    dropped; skeleton before the first answer, an error with a retry, two different empty texts.
    A row's head: title, kind, project, session with the «Посіпака» / «Розклад» mark, age,
    «бачили N сесій», where it went; it opens to the body and the actions. «Сесія →» reveals the
    session (`orchestrator.revealSession`) and opens it on «Агенти» on its «Знахідки» tab.
  - `components/findings/FindingBody.vue`, `FindingFoot.vue`, `FindingState.vue` and
    `composables/useFindingDecisions.ts`: the finding's body (merged evidence, the base check with
    its commits), its actions, its filed/dismissed state, the board-card titles and the filing
    dialog wiring — shared by the inbox and `SessionFindings.vue`, which now shows sightings and the
    base check as well.
  - `api.findings`, uk/en strings.
- **Docs:** README «Agent findings («Знахідки»)» (list_findings scope, one problem one finding,
  the board tab, `GET /api/findings`) and «Посіпака» (the base check).

## Verification

- `pnpm --filter @kermanych/core exec vitest run test/findings.spec.ts`: 15 passed — similarity on
  real repeats and on different problems in one file, ranking and cap, `findingMatches`,
  `findingEvidencePaths` (no absolute, `~` or `..` paths), sightings in the count, the evidence and
  the description, `minionBaseCheckLine` with commits, without, and capped.
- `apps/api`, `vitest run test/findings.spec.ts test/minion.spec.ts test/browser-mcp.spec.ts
  test/seed.spec.ts test/schedules.spec.ts`: 147 passed; then `test/tester.spec.ts
  test/testing.spec.ts test/analytics.spec.ts test/registry.migration.spec.ts`: 48 passed. New in
  `findings.spec.ts`: the project-wide `list_findings` (no other project's, `search`), the
  similarity refusal → `duplicateOf` (sighting, «2 sessions», no counter move) → `distinct`, a
  foreign or own `duplicateOf` and a bad flag, sightings removed with either session, `GET
  /findings` (scope, `open` / `all`, merged + archived session, `minion` origin, 400), and
  `findingBaseCheck` on a real git repository (commits after the report only, sightings' files,
  no commits, no files). New in `minion.spec.ts`: a minion run of a finding card in a real git
  worktree gets the base-check line after the kind line, and the finding keeps the check.
- `tsc --noEmit` in `apps/api`: clean. `vue-tsc --noEmit` in `apps/ui`: only the 4
  `src-electron` «Cannot find module '@kermanych/api'» errors of an unbuilt api package.
- `apps/ui`, `vitest run test/findings.spec.ts test/i18n-completeness.spec.ts`: 25 passed (also,
  during the UI work, `runtime-messages`, `analytics`, `agents-board`, `board-sync`: 81 passed in 6
  files).
- Preview (seeded, no cloud): «Дошка» showed «Задачі | Знахідки 3»; the tab listed the three open
  findings of the merged and archived sessions, the leaked-token one with «бачили 2 сесії» and both
  sessions' evidence; «Усі» added the Jira-filed and the dismissed rows; «Відхилити» turned the
  label into «Знахідки 2» at once; «Створити задачу →» opened the dialog with the merged evidence
  and «Seen again in 1 more session.» in the description; a board-filed finding showed «Перед
  «Посіпакою» 8 грудня: файли з доказів змінено на базі — 1 коміт» with its commit; «Сесія →»
  opened that session on «Агенти» on its «Знахідки» tab, which showed the same base check.
- Similarity on this machine's 496 findings (read from a copy of the database, deleted after): 92
  similar pairs within a project, 61 later findings with an earlier similar one.
- Not verified: a real agent answering a refusal with `duplicateOf` / `distinct` (the tool
  contract is covered by tests, the agent's judgement is not); a real «Посіпака» run (the launch
  path is covered with a fake runtime and a real git worktree); filing to the board, Jira or Plane
  from the inbox (the preview has no cloud project or tracker token — the dialog is the same
  component as the session tab's).

## Documentation impact

`kermanych/README.md`: «Agent findings («Знахідки»)» — `list_findings` covers the project, «One
problem, one finding», the board's «Знахідки» tab, `GET /api/findings`; «Посіпака» — «A finding
that may be fixed already».
