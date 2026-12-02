# «Маркетолог»: user-behaviour analytics for any project

- **Date:** 2026-12-02
- **Branch:** `feature/add-user-behavior-analytics`
- **Scope:** `packages/core` (the `marketer` agent and its prompt, two default skills, the CUK
  action flag, analytics-server detection), `packages/cloud` (the `marketer` column),
  `supabase/migrations` (one migration), `apps/api` (launch prompt, SQLite session flag, the
  minion's candidate filter, CUK prompt), `apps/ui` (the «Нова задача» menu and launcher, card
  and session marks, the CUK action card, the MCP catalog's «Аналітика» group, the «Маркетолог»
  agent page, i18n `uk` / `en`), `kermanych/README.md`.
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-02),
  approved the same day; implemented on this branch.
- **Builds on:** `docs/specs/2026-10-08-deep-analysis-task.md` (a card mode with its own opening
  prompt), `docs/specs/2026-11-14-project-mcp-servers.md` and `docs/specs/2026-11-16-mcp-catalog.md`
  (MCP lives in the repository; the catalog), `docs/specs/2026-11-03-ai-team-agent-pages.md`,
  `docs/specs/2026-11-06-scheduled-tasks.md`, `docs/specs/2026-10-13-agent-findings.md`.

## Goal

The operator wants to analyse how people use a product — first Kermanych itself, then any project
Kermanych drives (their examples: `fs-admin`, `grano/landing`, Platinum OS FE). The question was
whether to integrate GA4 / PostHog and add a «Маркетолог» agent, or to collect user data in
Kermanych itself.

The answer: Kermanych collects nothing. It connects the analytics a project already has (PostHog,
GA4) to its agents through MCP, and adds a «Маркетолог» agent that either **analyses** that data
against the code or **sets up tracking** where there is none.

## Context (before this change)

- **The operator's projects already track users, with two different tools:**
  `fs-admin` loads PostHog with `identify`/`reset` on login (`src/boot/posthog.ts`);
  `grano/landing` loads GA4 with UTM capture and `click_phone` / `data-track` events
  (`components/analytics/google-analytics.tsx`); Platinum OS FE and Kermanych track nothing.
  None of them has a `.mcp.json`, so no agent can read that data today.
- **Agents already get the project's MCP servers.** The root `.mcp.json` (and codex's
  `.codex/config.toml`) reach managed, native, research, «Посіпака», tester and scheduled runs;
  secrets are `${VAR}` placeholders resolved from the project's `.env`
  (README → «MCP servers»). «ШІ-команда → MCP-сервери» edits those files and has a catalog
  (`apps/ui/src/lib/mcp-catalog.ts`) with groups `browser, work, docs, design, backend, web`;
  each entry is pinned and a test holds it to saving cleanly and reaching codex.
- **«Аналітика» (top nav) is unrelated:** it is the developer's analytics of agent work
  (`docs/specs/2026-11-07-developer-analytics.md`).
- **A card mode is a boolean column** (`tasks.deep_analysis`, `tasks.design`, `tasks.auto_run`),
  read by every launch (`createSessionFromTask`), stamped on the SQLite session
  (`sessions.deep_analysis`) and turned into the opening prompt in
  `SupervisorService` (`supervisor.service.ts:~1937`, `deepAnalysisPrompt` + the resolved
  `deep-analysis` skill). «Посіпака» runs use an `AGENTS` entry instead: `agentPrompt(projectId,
  MINION_AGENT_ID, cwd, extraSkills)` → editable template + assigned-skill block →
  `renderInstruction`. `auto_run` already excludes `deep_analysis` (launcher, `listMinionCandidates`
  / `claimMinionTask` filter `deep_analysis = false`, `packages/cloud/src/tasks.ts:~444, ~468`).
  `tasks_guard()` (last redefined in `20261104110000_task_branch_slug.sql`) switches `auto_run` off
  when someone else changes what the card asks for.
- **«Розклад»** stores a task text and a list of **skill names** (`schedules.skills`); a project
  run analyses only, cannot ask anything, and reports findings into the slip
  (`packages/core/src/schedules.ts`). It has no «agent» field.
- **ЦУК** creates cards and starts agents with `task.create` / `agent.start`, which carry an
  optional `deepAnalysis` (`packages/core/src/cuk-actions.ts:82-84`, `apps/api/src/cuk/cuk-prompt.ts:47-48`);
  the action card shows the toggle (`CukActionCard.vue:154`).
- **Vendors (checked 2026-12-02):**
  - PostHog MCP is hosted at `https://mcp.posthog.com/mcp`, signs in with OAuth (or a `phx_`
    personal key), routes to the US/EU region by account, is free; it supports `?readonly=true`
    and `?features=<categories>` (https://posthog.com/docs/model-context-protocol/faq). PostHog's
    free plan: 1M events and 5,000 recordings a month (https://posthog.com/faq).
  - Google's official GA4 MCP (`analytics-mcp` 1.1.0 on PyPI, Python ≥ 3.10) runs locally, is
    read-only and authenticates with Application Default Credentials from a JSON file
    (`GOOGLE_APPLICATION_CREDENTIALS`) plus a GCP project with the Analytics Admin and Data APIs
    enabled (`GOOGLE_CLOUD_PROJECT`) (https://developers.google.com/analytics/devguides/MCP).
    Google has no documented hosted endpoint with a browser sign-in.
  - Stape hosts a read-only open-source fork of Google's server with Google OAuth built in, free:
    `https://mcp-google-analytics.stape.io/mcp` (https://github.com/stape-io/google-analytics-mcp,
    https://stape.io/solutions/mcp-server-ga4); it answers 401 without a sign-in.
  - This machine has `python3` 3.13 but no `pipx`, `uvx` or `gcloud`.
- **No earlier attempt:** no spec, commit or code mentions PostHog, GA4 or a marketer.

## Decisions

### 1. Kermanych collects nothing; it connects the project's own analytics

Kermanych reads the analytics a project already sends to PostHog or GA4 through MCP servers, and
teaches its agents to read it.

*Rejected:* Kermanych's own collection (an SDK per platform, an ingestion endpoint, storage,
funnels, retention, replay, consent) — a second PostHog, on a cloud whose binding constraint is
already egress on the Supabase Free plan; a hybrid «MCP now, own collector later» — nothing the
two vendors miss has come up.

### 2. The marketer analyses and sets up tracking

- **Analysis** (read-only): reads the data, compares it with the code, screens and the tracking
  plan, writes a report and files proposals as findings.
- **Setup**: for a project without tracking or with gaps — a tracking plan, the SDK for the
  project's platform (Web, Mobile, Back-end), events, identify, cookie consent — on the task's
  branch, ending with a pull request like any task.

*Rejected:* analysis only (Platinum OS FE and Kermanych have nothing to read); setup only.

### 3. Analytics is connected through «MCP-сервери»

The MCP catalog gets a new group **«Аналітика»** (`analytics`) and writes to the repository's
root `.mcp.json` + codex table as every entry does; secrets go to `.env`. Every session of the
project sees the server — a regular agent may look at the data too.

*Rejected:* a separate «Аналітика продукту» project setting injected only into marketer sessions
(a second MCP mechanism beside `.mcp.json`, injection per runtime, teammates get nothing);
`.mcp.json` with the server hidden from non-marketer sessions (a per-role MCP filter that native
claude/codex cannot enforce reliably).

### 4. A card mode «Маркетолог»

A new card column `tasks.marketer boolean not null default false`, stamped on the SQLite session
(`sessions.marketer`, additive column, `Session.marketer?: true`). A marketer session's opening
prompt is the `marketer` agent's instruction (decision 12) rendered with the task. The mode
survives «В беклог», a launch from «Задачі», the board's ▶ and a teammate's launch, as
«Глибокий аналіз» does. Works on every runtime (Керманич, omp, claude, codex) the way a
deep-analysis prompt does.

*Rejected:* skills only, no mode (the model reads a skill only when it decides to; no mark on the
card); a separate «Аналіз поведінки» button that starts a cardless read-only session.

### 5. The analysis report stays in the session; proposals become findings

The report is the session's answer (or a scheduled run's slip). Each actionable proposal is a
finding (`report_finding`), which becomes a card visible to the team in one click. Nothing is
committed for an analysis.

*Rejected:* a committed `docs/analytics/YYYY-MM-DD-<topic>.md` per report (a PR per report,
stale snapshots, and scheduled runs cannot commit anyway); a cloud column
`tasks.analytics_report` (a migration and egress for text that ages in a week; can be added later
without changing the rest).

### 6. Product context and the tracking plan live in one repository file

`docs/analytics/tracking-plan.md` with three sections: «Продукт і аудиторія», «Ключові воронки і
цілі», «Події» (name, where it is sent, properties). The first marketer run in a project without
it drafts it from the code (screens, routes, forms) and asks the operator only what the code
cannot say: goals and audience. It is committed with the setup PR and changes only through PRs.
Every analysis (manual or scheduled) measures against the same goals.

*Rejected:* per-machine fields on the agent page (teammates do not see them, and the event list
must live beside the code anyway); no stored context (conclusions drift run to run).

### 7. PostHog: aggregates and SQL, no persons or replay

The catalog's PostHog entry is

```
https://mcp.posthog.com/mcp?readonly=true&features=workspace,insights,product_analytics,web_analytics,events,data_schema,actions,annotations,experiments,flags,error_tracking,sql
```

`persons` and `replay` (people's emails, names, recorded input) are left out, so they never reach
the transcript or the model provider. SQL (HogQL) stays for arbitrary questions; the skill forbids
selecting personal properties (`person.properties.email` and the like) and naming individual
people. A project that needs replay adds it to `features` through «Змінити». PostHog's
AI-powered tools (`replay_vision`, summaries) are billed as PostHog AI spend and are not in the
list.

*Rejected:* `persons` + `replay` by default (personal data in transcripts — a GDPR question for
every client); no `sql` (no cohort or «did A but not B» questions).

### 8. Kermanych's own analytics is a separate task, done by the marketer

Not in this change. Once it ships, a «Маркетолог» card on Multiagent-app sets up tracking in
Kermanych (tracking plan, PostHog in `apps/ui`, a «Надсилати статистику використання» switch, no
task text, prompts, repository names or paths in events) — the first real test of setup mode.

*Rejected:* instrumenting Kermanych by hand in this PR (twice the size, and the feature would not
be exercised on a real case).

### 9. The agent proposes the tool; the operator decides

For a project with no analytics, the marketer recommends PostHog for an app with sign-in and for a
back end, GA4 for a landing / marketing site, both for a hybrid, explains why in its interview,
and installs what the operator chooses (PostHog: 1M events a month free; GA4 Standard: free).

*Rejected:* always PostHog (landings lose traffic sources and the Google Ads link); a project
setting «Інструмент аналітики» (one more field to fill).

### 10. «Маркетолог» excludes «Глибокий аналіз» and «Дозволити автовиконання»

The marketer conducts its own short interview (goals, audience, tool), so it is not combined with
a deep analysis; it may need a person, so «Посіпака» never takes it. The launcher disables both
checkboxes while «Маркетолог» is on, with the reason in a tooltip, as it does today for
auto-run vs. deep analysis. `listMinionCandidates` / `claimMinionTask` add
`.eq("marketer", false)`. Autonomous recurring runs go through «Розклад».

*Rejected:* combining with deep analysis (two instructions to reconcile, one more document);
combining with auto-run (a «needs a person» path for little gain over «Розклад»).

### 11. Existing cards stay as they are

The migration's default `false` makes every existing card an ordinary task. No backfill, no
command or manual step after the deploy. A card becomes a marketer card by opening it from
«Задачі» and switching the mode on. The migration also adds `marketer` to the «what the card asks
for» list in `tasks_guard()`, so a change of mode by anyone but the author switches `auto_run` off.
Apply the migration to the team's project before shipping a client that selects the column.

*Rejected:* a one-off script that guesses marketer cards from their text.

### 12. The method lives in two default skills; the instruction is a thin wrapper

- `product-analytics` — how to read PostHog / GA4 through MCP, compare with
  `tracking-plan.md` and the code, spot broken or missing events, the PII rule of decision 7,
  how to file findings, the report's shape.
- `analytics-setup` — choosing the tool (decision 9), writing `tracking-plan.md` (decision 6),
  the SDK per platform (Web, Mobile, Back-end), identify / reset, cookie consent, env keys not
  committed, adding the analytics MCP server to `.mcp.json` in the same PR so the team's agents
  can read the data, and the PR.

A new `AGENTS` entry `marketer` (`kind: "session"`, holes `task`, `platform`, `analytics`) is
editable in «ШІ-команда → Агенти» at workspace scope like every agent. It is rendered through
`agentPrompt(projectId, MARKETER_AGENT_ID, cwd, ["product-analytics", "analytics-setup"])`, the
«Посіпака» path, so both skills are always pasted. `{{platform}}` is the project's platform;
`{{analytics}}` lists the analytics servers found in the project's root MCP files (decision 15's
detection) or says there are none, so the agent knows at once whether it can read data or must
start with setup (and how to connect: «ШІ-команда → MCP-сервери» → «Аналітика»).

«Розклад» needs no change: «щопонеділка о 9:00 аналізуй поведінку користувачів у FE навичкою
product-analytics» schedules a run with that skill. «Дослідження» reaches the same skills from the
library. A project or workspace overrides either skill by name.

*Rejected:* an «agent» field on schedules (schema, validation, ЦУК and card changes for one
agent); the method only in the instruction (schedules and research would not get it).

### 13. UI: a third item in the ▾ menu and a third checkbox in the launcher

Screens: `docs/design/2026-12-02-marketer-agent/screens/` (`*-current@1280.png` is today,
`*-proposed@1280.png` marks the spot).

- «Нова задача» ▾ gets a third item «Маркетолог» — «Аналіз поведінки або налаштування
  трекінгу» — which opens the launcher with the mode on.
- The launcher gets a checkbox «Маркетолог» under «Глибокий аналіз» / «Дозволити
  автовиконання»; on, it disables both (decision 10) and the dialog title reads «Маркетолог».
- Marketer cards and sessions carry a chart mark where deep analysis has its magnifier: on
  «Агенти» (`KSessionCard`), on «Дошка» (`KKanbanCard`) and in the agent's header. The board's own
  create/edit form does not change the mode, as for deep analysis.

*Rejected:* the checkbox only (hard to find); the menu item only (a backlog card could not be
switched).

### 14. ЦУК can create marketer tasks

`task.create` and `agent.start` accept `marketer?: true` (core parser, CUK prompt text with an
example such as «налаштуй аналітику в Platinum OS FE»); `deepAnalysis` and `marketer` together
are refused by the parser. The action card shows a «Маркетолог» toggle beside «Глибокий аналіз»,
mutually exclusive. «Дослідження» → promote and the document task dialog stay unchanged.

*Rejected:* the launcher only; every place deep analysis appears (research promote and the doc
dialog rarely lead to analytics work).

### 15. The «Аналітика» catalog group has three entries

| Entry | Definition | Sign-in |
| --- | --- | --- |
| PostHog | `http` `https://mcp.posthog.com/mcp?readonly=true&features=…` (decision 7) | OAuth in the agent on first use (`auth: 'oauth'`) |
| Google Analytics (Stape) | `http` `https://mcp-google-analytics.stape.io/mcp` | OAuth with Google on first use |
| Google Analytics (Google) | `stdio` `uvx --from analytics-mcp==1.1.0 google-analytics-mcp`, env `GOOGLE_APPLICATION_CREDENTIALS=${…}`, `GOOGLE_CLOUD_PROJECT=${…}` | a credentials file: a service-account key or `gcloud auth application-default login`; the card explains both and says it needs `brew install uv` and a GCP project with the two Analytics APIs |

The Stape card says that reports pass through Stape's server; the Google card says the data comes
straight from Google. The local entry is pinned (`==1.1.0`), the catalog test's pin rule extends
from `npx …@<version>` to `uvx --from <pkg>==<version>`. A missing `uvx` shows in «Перевірити»
as the spawn error with the hint.

**Detection** (`packages/core`, used by the agent page and `{{analytics}}`): a server is an
analytics server when its URL host is `mcp.posthog.com`, `mcp-eu.posthog.com` or
`mcp-google-analytics.stape.io`, or its stdio arguments name `analytics-mcp`.

*Rejected:* Stape only (no option without a third party); Google's server only (Python, GCP and a
key file on every machine for a landing's numbers).

### 16. The agent page

`/ai-team/agents/marketer`, grouped under «Виконання». Workspace scope: instruction and skills,
as every agent. Project scope: read-only instruction plus a block «Аналітика проєкту» — the
analytics servers detected in the bound checkout's root MCP files with the existing check status
(«Перевірити»), or «Не підключено» with a link to «MCP-сервери» and the path «Додати сервер» →
«Аналітика» in words. (Implementation note: the catalog dialog has no deep link to one group;
adding one for this link alone was not worth a route parameter through three components.)
No machine-local settings.

## Order of work

1. `packages/core`: `MARKETER_AGENT_ID`, the `marketer` `AGENTS` entry and instruction, the two
   default skills, `Task.marketer` / `Session.marketer`, CUK action field and parser,
   analytics-server detection; i18n role name.
2. Migration `supabase/migrations/20261203090000_task_marketer.sql` (column + `tasks_guard()`);
   `packages/cloud` column list, mapping, patch, minion filters.
3. `apps/api`: SQLite column, launch prompt via `agentPrompt`, unattended launches never marketer,
   CUK prompt, preview seed card.
4. `apps/ui`: menu item, launcher checkbox and exclusions, marks, CUK action card toggle, catalog
   group and entries, agent page block, i18n `uk` / `en`.
5. `kermanych/README.md`: the mode, the catalog group, the agent page, the migration note.

## Verification

- Unit: core — instruction holes and rendering, CUK parser (`marketer`, refusal with
  `deepAnalysis`), detection; cloud — row mapping and minion filters; api — a marketer card's
  opening prompt carries the instruction and both skills, a minion / schedule launch never does;
  ui — launcher exclusions, catalog entries save cleanly, reach codex, are pinned.
- Live preview (desktop width): the ▾ item, the launcher checkbox and its exclusions, the marks,
  the catalog group, the agent page at both scopes.
- Not verifiable here: a real PostHog / GA4 sign-in (needs the operator's accounts). The first
  real run is decision 8's Kermanych card, and a marketer card on `fs-admin` or `grano/landing`.
- **Unmeasured assumption:** a marketer run costs about as much as an average agent task
  (20–60 tool calls). Measure in «Аналітика» after the first runs.

## Risks

- PostHog and Stape are third parties whose endpoints or parameters may change; the catalog
  entries are data, fixed by a reviewed edit.
- HogQL can still select personal data; the guard is the skill's rule, not a technical block
  (decision 7).
- `.mcp.json` with an OAuth server: each teammate signs in on first use; until then the agent
  sees a 401 and must say so rather than guess numbers.
