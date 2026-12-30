# «Розслідування»: a card that asks what happened to a record, with checked data access and a fixed conclusion

- **Date:** 2026-12-14
- **Branch:** `feature/add-investigation-card-type`
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-13 – 14);
  approved on 2026-12-14 and implemented on this branch (see «Verification»). The backfill of the
  36 cards in the appendix was written on 2026-12-14 after the operator's review.
- **Origin:** finding `747945f7` from the scheduled run «Аналіз конкурентів» of 2026-12-13.
- **Scope:** `packages/core` (the card kind, the `investigator` agent and its instruction, the
  `investigation` default skill, the session flag), `packages/cloud` (the minion filter),
  `apps/api` (launch without a branch, the access gate, finish, «Виправити», the tool set),
  `apps/ui` (the ▾ item, the form's mode and «Доступ до даних», the session header and marks),
  i18n `uk` / `en`, `kermanych/README.md`. No migration.
- **Builds on:** `2026-11-16-research-mode.md` (a read-only session, promotion into an agent),
  `2026-12-02-marketer-agent.md` (a card mode with its own agent and skills),
  `2026-11-14-project-mcp-servers.md` and `2026-12-03-mcp-servers-from-base-branch.md` (MCP lives
  in the repository; «Перевірити»), `2026-12-08-unified-task-form.md` (one task form),
  `2026-12-03-project-worktree-setup.md` (a card marked by `tasks.kind`).
- **Screens:** `docs/design/2026-12-13-investigation/screens/` — `new-task-menu-current@preview.png`
  (the ▾ menu today), `task-form-investigation-mock@1280.png` and
  `session-header-investigation-mock@1280.png` (mock-ups made over the live preview, DOM only).

## Goal

The team increasingly asks an agent not to build something but what happened to a concrete record
or incident on a running environment: «дебаг BOX-000767», «чому цей ордер з ретерном і не в
боксі», a link to a shipping run in the admin, «переглянь логи сервера за 3 дні». Kermanych runs
each of these as an ordinary task: a worktree, a `feature/debug-*` branch, documentation rules, a
pull request. Nobody sees before the start whether the agent can reach the database or the logs.

## Context

### What the data shows (cloud `tasks`, from 2026-11-01)

- 53 of 893 cards are investigations of a runtime record or incident that need environment data
  (classified by a model over title and description): Oleksiy 30, Stanislav 21, Makarevych 2. By
  week W45–W50: 7, 9, 7, 6, 7, 17. By project: Platinum OS - BE 26, Multiagent-app 16, BE (fs) 7,
  Platinum OS - FE 2, FE (fs) 2. Status: 49 merged, 1 done, 1 stopped, 2 backlog.
- In Platinum, 28 of them cost $182: 18 ended without a pull request ($54), and 16 of those 18 still
  got a worktree and a branch. 10 became a fix PR ($128). So «found the cause → fix it» is needed,
  but not always.
- Stanislav started a session 5 times only to learn whether the agent sees the dev database or
  CloudWatch (10.11 three times, 9.12, 11.12).
- On 30.11 an agent wrote «доступу до БД dev немає, а Supabase MCP відмовляє (Unauthorized)» and
  drew conclusions without data.
- «Дослідження» has been opened 4 times since 16.11, the last on 19.11.
- The 16 Multiagent-app investigations («Чому у мене знімались реальні кредити…», «Перевір: сесія
  ПР вже злита, а status-line…») read Kermanych's local state (`~/.kermanych/kermanych.sqlite`, omp
  sessions), for which there is no MCP server.

### What the code already has

- **A read-only session.** «Дослідження» is `kind: "chat"`: no worktree, no branch, no card, tools
  `RESEARCH_TOOLS = read, grep, glob, web_search` on every spawn and wake
  (`apps/api/src/supervisor/chat-tools.ts`, `launchToolsFor`). MCP tools are not filtered by
  `--tools`, so the session sees the project's servers. A system append lists the other bound
  projects of the workspace by path (`researchProjects`, `researchAppend`).
- **Promotion.** `promoteChatToAgent` (`supervisor.service.ts`) turns the same row into an agent:
  a worktree and a branch from `resolveLaunchParams`, the omp conversation forked into it, the full
  tool set, the `promote` instruction.
- **Card modes.** `tasks.deep_analysis` and `tasks.marketer` are booleans read by
  `createSessionFromTask` and stamped on the SQLite session. The worktree-setup card is marked by
  the existing text column `tasks.kind = 'worktree-setup'`, which the minion filters already skip
  (`packages/cloud/src/tasks.ts`, `kind.neq.…`), and `kind` is already in `tasks_guard()`'s «what
  the card asks for» list. The «Маркетолог» mode opens with an `AGENTS` entry rendered through
  `agentPrompt(…, ["product-analytics", "analytics-setup"])`, with a hole listing detected servers.
- **MCP check.** `checkMcpServer` (`apps/api/src/mcp/mcp-check.ts`) starts a server the way a
  session would, in the checkout's git root with the referenced `.env` variables, asks
  `initialize` and `tools/list`, and stops it (60 s limit). `McpService.check` also falls back to
  the base branch's definition. It runs on the machine of whoever presses it, so its answer is
  that member's access.
- **The checkout's drift.** `WorktreeService.forkRef`, `behindCount`, `aheadCount` and
  `currentBranch` answer from local git which branch the checkout is on and how far it is from
  `origin/<base>`.
- **Finishing an agent without a worktree** commits everything in the checkout (`commitAll`).
- **The launch** happens only from the task form (`TaskEditor.vue` → `POST /sessions/from-task`),
  ЦУК's `agent.start`, «Посіпака» and «Розклад».

### The operator's projects

| Project | MCP servers (root `.mcp.json`, `origin/<base>`) | Environments |
| --- | --- | --- |
| Platinum OS - BE | `dev-db` (postgres-mcp, `--access-mode=unrestricted`, `DATABASE_URI=${DEV_DB_RO_URI}`), `cloudwatch` (`/platinum-os/dev/app`), `supabase-v1` (the old system, `--read-only`), `nestjs-docs` | only `dev`: `deploy.yml` deploys `dev` on push; `infra/environments/` has only `dev` |
| Platinum OS - FE | `nextjs-docs` | — |
| BE (fs) | `gcp-observability`, `mongodb` (`MDB_MCP_READ_ONLY=true`) | one value per server in `.env` |
| Multiagent-app | `project-docs` | local |

There is no notion of an environment beside the servers: each server reaches whatever its `.env`
variable points to on that machine.

## Decisions

1. **A card mode, «Розслідування», in «Нова задача» ▾ and the task form.** A fourth item in the
   ▾ menu («Розслідування» — «Що сталося із записом чи інцидентом: дані й код, без гілки») opens
   the form with the mode on, and the form has a «Розслідування» checkbox beside the other modes.
   The card lives on «Дошка» and in «Задачі» like any card, and a teammate can launch it.
   *Rejected:* extending «Дослідження» (cardless, hardly used, invisible on the board); both.

2. **The agent reads the project's checkout as it is.** The session runs in the bound checkout of
   the card's repository, on whatever branch it is, like «Дослідження». No worktree, no branch.
   *Rejected (recommended in the interview, the operator chose otherwise):* a detached read-only
   worktree at `origin/<base>`.

3. **The checkout's drift is told to the agent and shown in the form.** The opening names the
   checkout's branch and commit, and how many commits it is behind or ahead of `origin/<base>` as
   of the last fetch (local git, no network). The agent puts it in the conclusion's header. The
   form shows one warning line under the servers («Тека на `feature/x`, на 16 комітів позаду
   `origin/dev`»). It never blocks the launch. *Rejected:* saying nothing.

4. **Tools: «Дослідження»'s set plus the project's MCP servers.** `read, grep, glob, web_search`;
   no bash, no edit, no write. MCP servers are not filtered by omp, so the agent reaches the
   database and logs through them. The instruction and the skill forbid writing to any data
   source; Kermanych cannot enforce it on MCP tools (see «Risks»). *Rejected:* adding bash (git
   history, `gh`, cloud CLIs with the person's keys — and no way to keep it read-only).

5. **Only «Керманич» (omp).** The tool restriction rides omp's `--tools`. In this mode the form
   hides «Режим», and the API refuses a native launch of an investigation card. *Rejected:* every
   harness (codex has no such flag; claude needs its own `--allowedTools` path).

6. **The access gate: every ticked server must work.** The form's «Доступ до даних» lists the MCP
   servers of the card's repository (the git root's and the base branch's, as «ШІ-команда →
   MCP-сервери» lists them), each with a checkbox (all ticked by default), ✓ or ✗ and the reason
   (the error, an unset variable, «вимагає входу (OAuth)», a rejected token by its variable since
   `2026-12-30-mcp-rejected-token.md`). A server not needed for this question
   (`nestjs-docs`) can be unticked. While any ticked server is ✗, «Запустити» is disabled and the
   footer says which and why; «Створити» always works. No «середовище» field. *Rejected:* a
   warning only (the 30.11 case: conclusions without data); a «середовище» field mapped to servers
   through a new repository file (another file to keep, and no production exists yet).

7. **One repository's servers, the whole workspace's code.** The agent works in the card's
   repository, with that repository's MCP servers, and reads the code of the workspace's other
   bound projects through the same system append «Дослідження» uses. A repository without any MCP
   server cannot host an investigation: the form says «У <проєкт> немає MCP-серверів — виберіть
   репозиторій, де вони є, або додайте сервер у «ШІ-команда → MCP-сервери»», and «Запустити» is
   disabled. Investigations of Kermanych's own local state stay ordinary tasks. *Rejected:* the
   servers of every repository of the card (a new path to merge and hand MCP configs to omp, name
   clashes, two `.env` files); allowing a launch without servers (it is «Дослідження» with a form).

8. **The conclusion has fixed sections and stays in the session.** The answer has: a header (the
   checkout's state, the servers used), «Хронологія запису», «Причина» with `path:line` links,
   «Докази» (the queries and log lines, quoted), «Вердикт»: баг, очікувана поведінка or проблема
   даних. Nothing is committed and no cloud column is added. *Rejected:* a
   `tasks.investigation_report` column (a migration and Supabase egress for text the finding
   already carries).

9. **«Знахідка» files the conclusion as a finding.** The button sends the agent a message asking
   it to file the conclusion through `report_finding`, with the kind the verdict suggests (a bug →
   `bug`; a data problem → `tech-debt`; expected behaviour that surprised people → `docs`, when the
   docs or UI mislead). From there it is an ordinary finding in «Знахідки»: a card, Jira or Plane.

10. **«Виправити»: the same card and the same session.** It clears the card's mode (`kind` → null),
    and the same session row becomes an agent: a worktree and a `fix/…` branch named from the card
    (`resolveLaunchParams`), the omp conversation forked into it, the full tool set, and the
    existing `promote` instruction («build what was just discussed»). From there it is an ordinary
    task: documentation rules, «Створити ПР», the PR loop. One card from question to pull request.
    A failed launch puts the row and the card's `kind` back, as `promoteChatToAgent` reverts today.
    *Rejected:* a new fix card from the conclusion (two cards, and the new agent sees only the text).

11. **The method: an `investigator` agent and an `investigation` default skill.** A new `AGENTS`
    entry «Розслідувач» (`kind: "session"`, holes `task`, `servers`, `checkout`), editable in
    «ШІ-команда → Агенти» like the marketer, rendered through `agentPrompt(projectId,
    INVESTIGATOR_AGENT_ID, cwd, ["investigation"])`. `{{servers}}` lists the ticked servers with
    their tools, `{{checkout}}` is decision 3's line. The skill `investigation` holds the method:
    hypotheses first, then evidence from the data and the code; never write to a data source;
    personal data only as far as the question needs; the conclusion's form (decision 8); when the
    data is out of reach, say so and stop instead of guessing. A project may override the skill by
    name; «Розклад» and «Дослідження» can use it too. *Rejected:* a wrapper hard-coded in core like
    the deep-analysis one (the form could change only with a release).

12. **«Розслідування» excludes «Глибокий аналіз», «Маркетолог» and «Дозволити автовиконання».**
    The mode always starts with a person who sees the gate. «Посіпака» never takes such a card (its
    candidate filters skip `kind = 'investigation'` beside `worktree-setup`). A recurring log
    review is «Розклад» with the `investigation` skill. *Rejected:* auto-run with the gate checked by
    «Посіпака».

13. **The form (`task-form-investigation-mock@1280.png`).** With the mode on, the right column
    hides «Гілка» with «Ізолювати у worktree» and «Режим», and shows «Доступ до даних» under
    «Репозиторії й виконавець». «Репозиторії» takes one repository in this mode (decision 7: the
    others are readable anyway). The heading reads «Розслідування». The check starts when the mode
    is switched on or the repository changes: all servers in parallel, a skeleton per row, up to
    60 s each. The ticks apply to this launch only and are not stored on the card. The launch
    request carries the ticked server names; the API checks them again (reusing a result of the
    last few minutes for the same definition and variables) and refuses with the same reasons if
    any is ✗, so a stale form cannot start an agent without data. *Rejected:* a separate dialog
    after «Запустити».

14. **The session (`session-header-investigation-mock@1280.png`).** The header shows «Виправити»
    (primary), «Знахідка» and ✓ «Завершити розслідування»; both new buttons are disabled while the
    agent's turn runs. «Передати Посіпаці» is hidden (it needs a branch), and so are the «Зміни»,
    «Документація» and «QA» tabs. In place of the branch chip there is a «Розслідування» mark; the
    same mark sits on the card on «Агенти» and «Дошка», where deep analysis has its magnifier.
    ✓ ends the session without commits, a documentation check or a pull request; the card goes to
    «Завершені» (`merged`).

15. **The card is marked by `tasks.kind = 'investigation'`.** No migration, no schema change.
    «Виправити» sets `kind` to null in the same step as the promotion. An older client of a
    teammate ignores `kind` and would launch the card as an ordinary task; the same holds for a new
    column, so nothing is lost by not adding one. *Rejected:* a `tasks.investigation` boolean
    (a migration and a new `tasks_guard()` for no extra behaviour).

16. **Backfill: closed investigation cards in repositories with servers, reviewed first.** During
    implementation the classification is run again over the cards since 2026-11-01 (the same
    model question as in the finding; the run's own list was not kept). The candidates — closed
    (`merged`, `done`, `stopped`) cards of projects whose repository has MCP servers (Platinum OS -
    BE, Platinum OS - FE, BE (fs); `fs-admin` has none) — 36 cards, are listed in the appendix
    below (id, date, project, status, title).
    After the operator approves the list, `kind = 'investigation'` is set on exactly those rows in
    one REST request with the operator's own token (RLS `tasks_update_member` lets any member update
    a card). The `backlog` card and the Multiagent-app cards are left as they are. No script in
    the repository, no step after the deploy. Side effect: `tasks_guard()` sets `updated_at = now()`,
    so these cards show as just changed on «Дошка» and move up in their columns.
    *Cost:* estimated in the interview at up to $1; the run cost $4.08 (896 cards, the judge ran on
    Claude Opus). *Rejected:* leaving them as they are (recommended in the interview; the operator
    chose to mark them); marking all 51 closed or all 53; writing without review; a committed script.

### Decided during the analysis, not asked (the review can overrule)

- **The session row** is `kind: "agent"` with a new flag `investigation: true` (SQLite additive
  column, `Session.investigation?: true`), carrying the card's `taskId` from the start, so the board
  mirrors its status like any agent's. `worktree: false`, `branch: ""`. `launchToolsFor` gives it
  `RESEARCH_TOOLS` on every spawn and wake; «Виправити» clears the flag, and the next spawn gets the
  full set.
- **It takes an agent slot**, like any card's agent (it costs as much as one).
- **The in-place guards do not apply.** They protect a checkout from an agent that switches its
  branch and commits; an investigation does neither, so a dirty checkout or another in-place agent
  does not block it, and it does not hold the in-place slot for a real in-place agent either.
- **Reopening** a finished investigation («↻» in «Завершені») puts it back to `done` as it was:
  there is no git to bring back, and the next message wakes it in the checkout.
- **A turn end** does not check the checkout for an unfinished merge: a merge there is the
  operator's, not the investigation's.
- **Documentation rules** are appended as they are for «Дослідження»; with no branch, there is
  nothing to check before work leaves it.

## Out of scope

- ЦУК creating or starting investigations (`task.create` / `agent.start` get no new flag).
- Native harnesses.
- A «середовище» concept; production environments (none exist yet).
- Servers of several repositories in one investigation; reading Kermanych's local state.
- Storing the conclusion on the card.
- The MCP catalog for logs and databases (finding `419e82bf`, a separate task).

## Changes

1. **core:** `INVESTIGATION_CARD_KIND = "investigation"`; the `investigator` `AGENTS` entry, its
   instruction and holes; the `investigation` default skill; `Session.investigation`; the label
   and the ▾ menu strings (uk / en).
2. **cloud:** the minion candidate and claim filters skip `kind = 'investigation'`.
3. **api:**
   - `createSessionFromTask`: an investigation card → no `resolveLaunchParams`, no worktree, the
     session flag, the access gate over the request's ticked servers, the opening from the
     `investigator` agent with `{{servers}}` and `{{checkout}}`; native refused.
   - `McpService`: a short-lived cache of check results keyed by the server's expanded definition
     and variables; a `checkout` read (branch, commit, behind / ahead of `origin/<base>`).
   - `launchToolsFor` / the system append for investigations (the workspace's projects, read-only
     rules).
   - Finish of an investigation: no commit, no docs check, `merged`.
   - «Виправити»: `POST /sessions/:id/fix` — promotion of an investigation row (worktree, `fix`
     prefix, fork, `promote` instruction) and the card's `kind` cleared; reverted on failure.
   - «Знахідка»: the message to the agent (a fixed prompt from core).
4. **ui:** the ▾ item; `TaskEditor` — the mode, its exclusions, «Доступ до даних» (checks, ticks,
   the drift line, the no-servers message), the hidden blocks, one repository, the launch with the
   ticked servers; `lib/task-editor.ts` — the mode ↔ `kind`; the session header buttons, hidden
   actions and tabs; the «Розслідування» mark on `KSessionCard`, `KKanbanCard` and the header.
   Async states per `README → Design → Async states`.
5. **docs:** `kermanych/README.md` — the mode under «Workspaces, projects and tasks», the gate under
   «MCP servers», the agent and skill under «ШІ-команда».

## Verification

- **Plan:** unit tests for core, cloud, api and the ui's form mapping; the live preview for the
  form and the session header; the backfill list reviewed by the operator before the write.
- **core** (`vitest run --maxWorkers=4`, the package): 679 passed, including the new
  `test/investigation.spec.ts` (the checkout line both ways, level, detached; the gate's refusals;
  the holes; the card's kind) and the updated agent registry test. `tsc` build clean.
- **cloud** `test/tasks.spec.ts`: 72 passed (the minion predicate now names both kinds).
- **api** `tsc --noEmit` clean. `test/supervisor.investigation.spec.ts` (11): a launch reads the
  checkout with no worktree or branch and the research tools on a dirty feature-branch checkout;
  the opening carries the investigator, the checked servers with tools, the drift line and the
  `investigation` skill, without the co-author or doc lines; no `servers` gates every server; a ✗
  ticked server refuses with `investigation_access` before the claim; an unticked broken one does
  not; no servers or an empty selection → `investigation_no_servers`; a native harness →
  `investigation_native`; a wake keeps the research tools whatever the checkout's branch; finish
  neither commits nor checks out; «Знахідка» sends the ask; «Виправити» keeps the row, makes a
  worktree on `fix/…` from the default branch, forks the conversation with the full tools and
  clears the card's kind; a failed launch puts the row and the kind back. `test/mcp.spec.ts` (16),
  new case: the gate reuses «Перевірити»'s answer, re-runs after the `.env` value changed, and
  names an unknown server as a failed check. The chat, from-task, create-guards, registry, minion,
  worktree-setup and native suites (140) pass unchanged.
- **ui** `vue-tsc --noEmit` clean (but for `src-electron`'s unbuilt `@kermanych/api`). The
  task-editor, tasks-view, ai-team, settings, native-session and i18n suites pass, with new cases:
  the modes exclude each other with the investigation, a card's `kind` reads as the mode and wins
  over stale flags, the insert writes `kind` in one repository with no base, the patch writes or
  clears only the investigation's kind.
- **Live preview** (seeded api; the demo project «Acme Web» given a git checkout three commits
  behind its `origin/main` and a `.mcp.json` with two working servers and one with an unset
  variable): «Нова задача» ▾ shows «Розслідування» with its caption; it opens «Розслідування» with
  the mode ticked, «Гілка», the worktree and «Режим» gone, «Доступ до даних» listing `dev-db` ✓ «працює
  · 2 інструменти», `cloudwatch` ✗ «не задано: CLOUDWATCH_AWS_ACCESS_KEY_ID_DEMO» with «Ще раз»,
  `nestjs-docs` ✓, and «Тека на main, на 3 коміти позаду origin/main». With the text typed,
  «Запустити» stayed disabled with «Не працює: cloudwatch — задайте змінні або зніміть позначку»
  in the footer; unticking `cloudwatch` enabled it. A seeded session turned into an investigation
  showed the «розслідування» mark, «Виправити», «Знахідка» and ✓ in the header, and the tabs Лог,
  Сесія, Знахідки, Браузер; ✓ left it `merged` with the checkout untouched (no commit, still on
  `main`, the untracked `.mcp.json` in place), and `POST /sessions/:id/reopen` brought it back to
  `done` as an investigation.
- **Not exercised here** (the preview has no cloud board): a real launch and «Виправити» end to end
  (covered by the api tests) and «Знахідка» against a real omp.
- **Backfill:** written on 2026-12-14 with the operator's token, one `PATCH` guarded by
  `kind is null` (all 36 had none). A read of those ids afterwards shows `kind = 'investigation'`
  on all 36, with `status` and `auto_run` unchanged.

## Risks

- **MCP tools can write.** `dev-db` runs postgres-mcp with `--access-mode=unrestricted`; only the
  database user behind `DEV_DB_RO_URI` keeps it read-only. Kermanych cannot filter MCP tools, so
  «only reads» rests on the instruction, the skill and the credentials each project chooses.
- **The checkout may not be the deployed code** (decision 2). The drift line makes it visible; it
  does not fix it.
- **A check costs up to 60 s per server** (`npx` / `uvx` downloading on first use). The form shows
  progress; the cache keeps the launch from paying it twice.
- **Personal data** from databases and logs enters the transcript and the model provider, as it
  already does when these cards run as ordinary tasks.

## Documentation impact

`kermanych/README.md` as listed in «Changes».

## Appendix: backfill candidates

The classification ran again on 2026-12-14 over the 896 cards created from 2026-11-01 to 2026-12-13:
53 came out as investigations that need environment data (Platinum OS - BE 27, Multiagent-app 14,
BE (fs) 8, Platinum OS - FE 2, FE (fs) 2). By decision 16, 36 of them are candidates: the closed
cards of Platinum OS - BE, Platinum OS - FE and BE (fs). Left out: the 14 Multiagent-app cards, the 2
of FE (fs) — `fs-admin` has no MCP server on its checkout or on `origin/main` — and one `backlog`
card of Platinum OS - BE.

| id | created | project | status | title |
| --- | --- | --- | --- | --- |
| `64181a3a-72f3-49c4-b501-4528b4939137` | 2026-11-10 | BE | merged | Ми робили зміни в онлайн оплати і синхронізацію з Poster. |
| `28c8674e-8019-4334-bbda-36d747b68417` | 2026-11-10 | Platinum OS - FE | merged | Привіт треба подебажити один кейс, скажи чи підключений у те |
| `96f22271-82a4-4924-8f52-b05eeb1f437e` | 2026-11-10 | Platinum OS - BE | merged | Привіт. треба подебаєити один кейс, перевір чи підключений у |
| `a740882b-450a-4412-be24-48b0c690b335` | 2026-11-10 | Platinum OS - BE | merged | Привіт. треба подебаєити один кейс, перевір чи підключений у |
| `864db6f8-bb9e-4dd4-bf1e-e0ea20b55bd6` | 2026-11-10 | BE | merged | Щойно зареєстрував нове господарство через додаток. В додатк |
| `01596887-f836-4847-9f15-de0732521056` | 2026-11-11 | Platinum OS - BE | merged | Привіт у тебе має бути мсп сервер підключений до нашої бази |
| `6155e4e2-285f-4a61-992c-a8886caa6cb2` | 2026-11-11 | Platinum OS - BE | merged | Дебаг кенсел ордерів. а підкажи у мене сьоголні закенселилис |
| `8b1d858d-dbc3-4415-9e8e-d4c4a50d23db` | 2026-11-11 | Platinum OS - BE | merged | Дебаг боксування по версіям. вот бокс в який потрапили два з |
| `431d3f00-b733-4a23-99be-649f36411dad` | 2026-11-13 | Platinum OS - BE | merged | Дебаг прінта бокса є бокс який я тобі скинув на скріні, і йо |
| `dab70576-3cca-499d-ae1c-39df1db0c60a` | 2026-11-16 | BE | merged | Сьогодні ходив в "Ситна тарель". Робив замовлення онлайн. |
| `b860784b-7fcc-4ec8-b095-530e5d7cc923` | 2026-11-17 | Platinum OS - BE | merged | Аналіз шіпменту бандл сетів. Зараз в базі є створений бокс з |
| `44b50314-dbb7-4125-8633-d957b2aa9d83` | 2026-11-18 | Platinum OS - BE | merged | Якщо я правильно розумію то це значить що сервак упав |
| `15b80835-5ca8-4c91-bc15-4eef8e809616` | 2026-11-18 | BE | merged | INITIATOR: BACK-END; |
| `83d24927-6706-48c4-a143-fa135b622ad0` | 2026-11-19 | Platinum OS - BE | merged | треба перевірити чи правильно відпрацбвала логіка боксування |
| `f5011ffe-a757-40fb-a7d4-3f7c477560e2` | 2026-11-23 | BE | merged | Запит від клієнта "Молочна королева". Можливо у неї ці пробл |
| `eeae9538-871d-4658-9c98-d475d957d6db` | 2026-11-23 | BE | merged | Мені пише оператор з рестрану "Ситна тарель". |
| `d2a44bcf-3bf3-4a3b-99d0-82ea9555dd26` | 2026-11-27 | Platinum OS - FE | merged | а ти моежш перевірити звідки взялись ці закенселені бокси |
| `d16908b3-629d-471f-900f-7e1101f6f21a` | 2026-12-02 | Platinum OS - BE | merged | дебаг, а перевір що не так, є вот такий бокс в якому має бут |
| `427f39a9-d197-4803-a464-2eca038ee8b8` | 2026-12-04 | Platinum OS - BE | merged | дебаг в дю ордерс зараз показує проблему що один з ордерів н |
| `49b29cf6-ee6a-4c22-b3e5-da848021907e` | 2026-12-04 | Platinum OS - BE | merged | Дебаг боксування тік ток замовленя по покупцю і зіп. Ми дода |
| `32557fe0-425a-4efe-88df-717942e6a60c` | 2026-12-07 | Platinum OS - BE | merged | Привіт. Давай зробимо аналіз того як БД працювали на вихідни |
| `0b93721e-dcd7-4aa6-8421-d86fc0038255` | 2026-12-07 | Platinum OS - BE | merged | Привіт. Переглянь логи на сервері за останні 3-и дні. Сформу |
| `a87d5ab4-b18e-4611-b9e7-8487f14b4fc5` | 2026-12-07 | Platinum OS - BE | stopped | Products sync TikTok-магазину: пошук listings на кожен продукт без придатного індексу, 2–… |
| `177df6bf-c5a0-4d8f-9ee3-aac4bfed1de4` | 2026-12-07 | Platinum OS - BE | merged | деюмаг. А перевір вот цей бокс, я його наче запакував але ст |
| `c62f75e5-7fc9-4bf0-a884-f8d73d24c285` | 2026-12-07 | BE | merged | Знайшов це в логах |
| `5d84525e-0fe2-4a63-8ec2-783df556f2a2` | 2026-12-08 | BE | merged | Ми недавно зробили задачу яка мала би ввести поняття "сезон" |
| `2c36b0d2-0a4f-41e2-a83c-f441d49bd224` | 2026-12-08 | Platinum OS - BE | merged | Повторний push трекінгу в TikTok: sent-рядок channel_shipment_syncs soft-видаляється і ст… |
| `d4d1f333-ad04-4252-ba03-93040e989fca` | 2026-12-08 | Platinum OS - BE | merged | Дебаг фло. BOX-000766 - вот цей бокс зараз в нід етеншен, ал |
| `0034d6d9-1ff6-4388-b984-f5f0d51ac4e1` | 2026-12-09 | Platinum OS - BE | merged | Server logs |
| `0806ed02-38e8-40da-bdc6-81ee831d241d` | 2026-12-09 | Platinum OS - BE | merged | дебаг BOX-000767 - а скжаи що сталось з цим боксом, і які бу |
| `13be02cd-51c5-4cf9-a434-63d2bc289c39` | 2026-12-09 | Platinum OS - BE | merged | Дбеаг, для девшопплат3 висів бокс з якиимо телевізором всере |
| `b0aec6d2-1bfd-4e16-b9c2-9918c5d0d070` | 2026-12-10 | Platinum OS - BE | merged | Підклюення тестововго шопу перевір чи це тестовий шоп у нас |
| `d896d26c-c50e-4a67-bf48-fc9fe56139f2` | 2026-12-11 | Platinum OS - BE | merged | дебаг  а скажи чому це ордер з ретерном, і чому він не в бок |
| `1d61834a-5fb8-4e0c-ab75-2db7bc55f4fe` | 2026-12-11 | Platinum OS - BE | merged | чек перевір чи є у тебе доступ до бази в2, і клаудвотч |
| `1b1f311f-2ff6-4806-86c7-8634dd220c13` | 2026-12-11 | Platinum OS - BE | merged | https://admin.dev.platinumcommerce.com/shipping/runs/01a2618 |
| `13963cdb-804e-446a-82e6-c2d8bef62986` | 2026-12-12 | Platinum OS - BE | done | Аналіз функціоналу. Сьогодні я запустив симулятор тік тока я |
