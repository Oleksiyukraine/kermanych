# «Перенесення фічі»: an anonymised guide for building a feature in another client's project

- **Date:** 2026-12-15
- **Branch:** `feature/add-feature-port-guide-tool`
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-15);
  approved the same day and implemented on this branch (see «Verification results»).
- **Scope:** `packages/core` (the card kind, the `port-guide` agent and its instruction, the
  `feature-port-guide` default skill, the leak check, the framing text, the session flag),
  `packages/cloud` (the minion filter), `apps/api` (launch without a branch, the guide tool, the
  checks, finish), `apps/ui` (the ▾ item and the form's mode, the guide block in «Лог», the hand-over
  into the task form, the session header and marks), i18n `uk` / `en`, `kermanych/README.md`.
  No migration.
- **Builds on:** `2026-12-14-investigation-card.md` (a read-only card mode without a branch, marked by
  `tasks.kind`; this change copies its launch, tools, finish and exclusions),
  `2026-11-07-cross-agent-request-handoff-framing.md` (a framing paragraph for the receiving agent),
  `2026-12-08-unified-task-form.md` (one task form), `2026-12-02-decision-questionnaire.md` (a tool
  call rendered as its own block in «Лог»).

## Goal

The operator often has to build a feature in one project that already exists in another, usually
another client's. Today the operator opens a session in the source project, asks the agent for an
anonymised guide «без згадування цього проєкту», copies it out of the chat and pastes it as the task
text in the target project. Kermanych should do this as a tool: one card mode in the source, a guide
checked for leaks, and a button that turns it into a card in any project.

## Context

### What the operator does today (local SQLite and omp transcripts)

- **2026-12-07, AI assistant, `[FS]BE` → Platinum `BE` + `FE`.** Session `4f10293e` («…не можна, щоб
  той агент бодай щось знав про цей проєкт. Дай інструкції загального характеру») ran as an ordinary
  multi-repo agent with worktrees and the branch `feature/port-ai-assistant-feature`, which got no
  commit and no PR. The agent read the feature's specs and code and answered with a 51k-character
  guide inside a ```` ```markdown ```` fence. The operator pasted it as the task of `158a01fa` in
  Platinum `BE` (multi-repo with `FE`; PRs plat-back-end#373, plat-front-end#389). Afterwards the
  operator asked both the source agent («Я передав інструкції… Підкажи, що треба зробити мені») and
  the target agent («давай для мене інструкції крок за кроком») for the manual steps: a knowledge-base
  repository, secrets, accounts.
- **2026-12-08, voice input, Kermanych → two targets.** Session `efdd9996` («Зроби інструкції просто
  текстом у чат, але без згадування, що це взято з керманича») answered with a 24k-character guide.
  It was pasted twice: `59d3036a` in `[FS]BE` (fs-back-end#341, fs-admin#270) and `144096f9` in
  Platinum `BE` (#386, #400).
- Every transfer crossed workspaces (FaynoSoft → Platinum, Multiagent-app → FaynoSoft and Platinum).
  None of the three target sessions had «Глибокий аналіз»; the guides themselves asked the target
  agent to agree the open decisions with the operator first.
- Neither pasted guide names its source (checked by search: only technologies such as Electron,
  MongoDB, Voyage). Anonymity rested on the agent alone; nothing checked it.

### What the code already has

- **«Задача →» on a handoff or an API request** (`apps/ui/src/lib/doc-task.ts`, README «Project
  documentation») files a card from a committed document, but only into the same workspace
  (`docTaskTargets`), and it writes an origin line and `tasks.source` (project, branch, path, commit).
  For a transfer between clients that is exactly the leak to avoid.
- **«Розслідування»** (`packages/core/src/investigation.ts`): a card marked `tasks.kind`, a session
  with `worktree: false`, `branch: ""`, the tools `RESEARCH_TOOLS` (`read`, `grep`, `glob`,
  `web_search`; `apps/api/src/supervisor/chat-tools.ts`), the workspace's other bound projects in the
  system append, a finish without commits, «Посіпака» skipping the kind
  (`packages/cloud/src/tasks.ts`, `UNATTENDED_KIND`), «Керманич» only.
- **The task form** offers every project while no repository is picked and the form has no
  workspace (`repoOptions` in `apps/ui/src/lib/task-repos.ts`); after the first pick it offers that
  project's workspace.
- **One-shot model calls:** `runOneShot` (`apps/api/src/runtime/one-shot.ts`) runs one tool-less omp
  child; the branch namer uses it with `pi/smol` (`branch-name.service.ts`).
- **Agent tools served by Kermanych:** `report_finding` (`apps/api/src/findings/findings-tools.ts`)
  and `ask_decisions`, whose call «Лог» renders as its own block.
- **No earlier attempt:** no spec, commit or code mentions porting a feature or anonymising text.

## Decisions

1. **A card mode «Перенесення фічі».** A fifth item in the «Нова задача» ▾ menu («Перенесення
   фічі» — «Анонімна інструкція, щоб зробити таку саму фічу в іншому проєкті») opens the task form with
   the mode on; the form has a «Перенесення фічі» checkbox beside the other modes. The task text says
   which feature to carry over. The card lives in the source project, on «Дошка» and in «Задачі»
   like any card (and can be hidden with «Приховати з дошки»). *Rejected:* a button in a session's
   «Документація» tab (needs the session that built the feature; in both cases the feature was built
   weeks earlier); both entries; a card on the target side that runs the source step itself (the
   target team would see where the feature came from, and two agents in one card).

2. **The source agent only reads, without a branch.** As «Розслідування»: the session runs in the
   bound checkout of the card's repository as it is, no worktree, no branch, the tools `read`,
   `grep`, `glob`, `web_search` (plus the guide tool, decision 4), and the code of the workspace's
   other bound projects through the same system append, so a feature split across BE and FE is read
   whole. The opening names the checkout's branch and its drift from `origin/<base>` (investigation's
   `checkoutLine`), and the form shows the same warning line. *Rejected:* an ordinary agent in a
   worktree (the empty `feature/port-ai-assistant-feature` branch of 07.12, and the documentation
   rules at finish).

3. **The guide is the agent's answer in the chat.** The agent studies the feature and answers with
   the guide in «Лог». The operator reads it; remarks go into the chat as ordinary messages, and the
   agent answers with a new version. Nothing is committed to the source repository and nothing is
   written to the cloud: the versions live with the session on this machine (decision 4).
   *Rejected:* a separate «Інструкція» tab; a commit to `docs/port-guides/` in the source (needs a
   branch and a PR); a cloud column `tasks.port_guide` (a migration and egress for a text that is
   only handed over from this machine).

4. **The agent marks the answer that is the guide.** It hands each version over with a Kermanych
   tool, `submit_port_guide({ title, markdown })`, served beside `report_finding`. «Лог» renders the
   call as the agent's answer (the Markdown, full width) followed by the hand-over section
   (decision 7). Each call is a new version; earlier ones are marked «застаріла» and lose the
   section's buttons. Other answers (questions, «what do I do now») get no section and no checks. The
   versions are stored in a local SQLite table (session, version, title, text, check result), so they
   survive `/compact`, an API restart and «Завершити». *Rejected:* a section under every answer
   (checks on every short reply); under the last answer only (one follow-up question and the button
   takes the wrong text).

5. **The leak check: identifying words.** On every version Kermanych searches the guide for the
   words that identify the source, gathered from:
   - the source workspace's name and the names of all its projects;
   - each bound project's `origin` owner and repository name (`Platinum-Commerce`,
     `plat-back-end`, `faynosoftua`) and its checkout folder's name;
   - `name` in the root manifests (`package.json`, `composer.json`, `pyproject.toml`, `go.mod`'s
     module, `Cargo.toml`);
   - host names in the bound checkouts' `.env*` files and in the `homepage` / `repository` manifest
     fields, minus public hosts (`github.com`, `npmjs.com`, cloud providers' API hosts and the
     like); only the host names are kept, never the values;
   - the display names and e-mail local parts of the workspace's members.

   Matching ignores case and treats `-`, `_`, `.`, a space and none alike (`platinum-commerce` =
   `Platinum Commerce` = `platinumcommerce`). Words of three characters or fewer and generic names
   (`BE`, `FE`, `api`, `web`, `admin`, `app`, `backend`, `frontend`, `landing`, `mobile` and the like)
   are not searched. A place a longer word covers counts for that word alone (`api.acme-shop.io` is
   one hit, not also `acme-shop` and `acme` inside it). Pure, in core, no cost. *Rejected:* an extra list of words typed into the
   workspace settings or the form (the operator: not needed; a word can be named to the agent in the
   task or a remark).

6. **The leak check: a model review.** After the word check, Kermanych asks the provider's fast
   model (`pi/smol`, as the branch namer) through `runOneShot`, with no tools: the guide, the
   identifying words of decision 5 and the instruction to list the fragments that would let a
   reader recognise the source (business-specific terms, unique numbers, client or product names the
   word list missed), each as a verbatim quote with a one-line reason. Quotes that are not in the text
   are dropped. It runs automatically on every version, in about 10–30 s, for about 15–25k tokens
   per version (an estimate; measured during implementation on the two guides above). A failed or
   timed-out review says so in the section with «Ще раз» and does not block. *Rejected:* the session's
   model (slower, several times the cost per token); a review only on a button.

7. **The hand-over section: the operator decides.** Under the current version:
   - the checks' state: a skeleton while they run; ✓ «Назв джерела не знайдено»; or the word hits
     (the word, how often, under which heading) and the reviewer's notes (the quote and why);
   - «Попросити прибрати» sends the agent a message listing the hits and notes, as if the operator
     wrote it;
   - «Копіювати»;
   - «Створити задачу →» (decision 8). It always works; with open hits or notes it asks first
     «Створити попри N збігів?».
   Nothing is returned to the agent by itself. *Rejected:* returning hits to the agent before the
   operator sees the version; a button blocked until every hit is fixed or dismissed.

8. **«Створити задачу →» opens the task form for any project.** The usual form opens with no
   repository picked and no workspace fixed, so every project of every workspace of the operator is
   offered, and one or several repositories of one workspace can be picked (BE + FE). The title is
   the guide's first heading; the description is a framing paragraph, then the guide; «Глибокий
   аналіз» is ticked; the card is the operator's; model and effort are the target project's defaults.
   No origin line and no `tasks.source`: the target card and its board know nothing of the source.
   The button can be pressed again for another target (voice went to two). The framing (uk; en in
   the same sense, by the UI language): «Це інструкція, як зробити фічу, що вже працює в іншому
   проєкті. Архітектура, рішення й пастки в ній перевірені, але назви файлів, маршрутів, таблиць і
   змінних — лише приклади. Спершу вивчи цей проєкт і роби все за його конвенціями; рішення, які
   інструкція виносить на погодження, і все, що в цьому проєкті влаштовано інакше, погодь з
   оператором до коду.» *Rejected:* deep analysis off (the guide asks for agreed decisions anyway);
   keeping `tasks.source` as a handoff does (the source's name on the target's board).
   *Amended 2026-12-16:* the list does not narrow to the picked workspace — a wrong pick could not be
   undone, since the last repository is never unpicked. Every workspace's projects stay offered,
   each named with its workspace («BE (Platinum OS)»); a project of the picked workspace joins the
   picks, one of another workspace replaces them, and «Куди» and «Виконавець» follow the new
   workspace (its trackers; the card back to the operator).

9. **The source agent is not told about the target.** The operator names the target's stack in the
   task text when it matters; the target is picked only in the task form. One guide serves several
   targets. *Rejected:* an optional «Куди переносимо» field that tells the agent the target's
   platform and frameworks (a guide fitted to one target).

### Decided during the analysis, not asked (the review can overrule)

- **The card's mark** is `tasks.kind = 'feature-port'` (no migration; `kind` is already in
  `tasks_guard()`'s list). «Посіпака»'s `UNATTENDED_KIND` filter skips it beside `investigation`.
- **Exclusions.** The mode excludes «Глибокий аналіз», «Маркетолог», «Розслідування» and «Дозволити
  автовиконання» (the operator reads and remarks, so a person is always there). ЦУК does not file
  or start one.
- **«Керманич» only.** The tool set rides omp's `--tools`, and the guide tool rides Kermanych's MCP
  server; in this mode the form hides «Режим», and the API refuses a native launch, as for an
  investigation.
- **The form.** With the mode on, the right column hides «Гілка» with the worktree and «Режим», keeps
  one repository (the workspace's other bound projects are readable anyway, decision 2) and shows the
  checkout's drift line. The heading reads «Перенесення фічі».
- **The session row** is `kind: "agent"` with a new flag `featurePort: true` (SQLite additive column),
  `worktree: false`, `branch: ""`; `launchToolsFor` gives it `RESEARCH_TOOLS` on every spawn and wake.
  It takes an agent slot; the in-place guards do not apply (it neither switches the branch nor
  commits).
- **The header.** ✓ «Завершити» ends it without commits, a documentation check or a pull request,
  and the card goes to «Завершені» (`merged`); reopening brings it back to `done`. «Зміни»,
  «Документація», «QA» and «Передати Посіпаці» are hidden. The card and the session carry a «перенесення»
  mark where deep analysis has its magnifier.
- **The agent and the skill.** A new `AGENTS` entry «Перенесення фічі» (`port-guide`, `kind:
  "session"`, holes `task`, `checkout`), editable in «ШІ-команда → Агенти», rendered with the default
  skill `feature-port-guide`, which a project, workspace or repository can override by name. The
  skill holds the method and the form, built from the two guides that worked:
  - study the feature's specs and code first; may ask the operator through «Анкета рішень» which
    parts and optional extras the guide covers;
  - no name of the client, product, workspace, project, repository, domain, person or business
    term; technologies are fine; every name of a file, route, table, enum or variable is an example;
  - sections: how to use the guide (the target's own rules win; names are examples); what we build;
    reconnaissance — what to find out in the target, per side (BE / FE / mobile); decisions to agree
    with the operator, each with a recommendation; the architecture and the contract; the phases,
    each with its check; the pitfalls found in the source; **«Що зробити людині»** (accounts,
    repositories, keys, secrets, deploy settings, in order — asked for afterwards in both cases); how
    to verify it is done;
  - hand every version over with `submit_port_guide`, never as plain text; after a remark, hand over
    the whole new version.
- **Language.** The guide is written in the session's agent communication language, as every answer.
- **Documentation rules** are appended as for «Розслідування»; with no branch there is nothing to
  check before work leaves it.

## Out of scope

- Reading the target project from the source session, or the source from the target session.
- A committed or cloud copy of the guide; sharing it with teammates on other machines.
- A workspace-level list of identifying words.
- ЦУК, «Посіпака», «Розклад» and native harnesses.
- Carrying images or files with the guide.

## Changes

1. **core:** `FEATURE_PORT_CARD_KIND = "feature-port"`; the `port-guide` `AGENTS` entry, its
   instruction and holes; the `feature-port-guide` default skill; `Session.featurePort`; the leak
   check (`identifyingTerms` from the gathered sources, `findLeaks(text, terms)` with the
   normalisation and the stop list); the reviewer's prompt and the parser of its answer; the target
   framing; labels and ▾ strings (uk / en).
2. **cloud:** `UNATTENDED_KIND` skips `feature-port`.
3. **api:**
   - `createSessionFromTask`: a feature-port card → no `resolveLaunchParams`, no worktree, the flag,
     the opening from the `port-guide` agent with `{{task}}` and `{{checkout}}`; native refused.
   - `launchToolsFor` and the system append (the workspace's projects, read-only rules).
   - The `submit_port_guide` tool on Kermanych's MCP server, only for feature-port sessions; the
     `port_guides` SQLite table; the word check and the one-shot review per version; the result pushed
     to the UI like other session updates.
   - Routes: `GET /sessions/:id/port-guides` (versions and checks), `POST
     /sessions/:id/port-guides/:version/review` («Ще раз»), `POST
     /sessions/:id/port-guides/:version/ask-fix` («Попросити прибрати»).
   - Finish without commit, docs check or PR → `merged`; reopen → `done`.
4. **ui:** the ▾ item and the form's mode with its exclusions and hidden blocks; the guide block and
   its section in «Лог» (Markdown, the checks with skeletons, the hits, «Ще раз», «Попросити
   прибрати», «Копіювати», «Створити задачу →» with the confirmation); opening `TaskEditor` with no
   workspace, the title, the framing + guide and «Глибокий аналіз» ticked; the session header and the
   mark on `KSessionCard`, `KKanbanCard` and the header. Async states per README «Design → Async
   states».
5. **docs:** `kermanych/README.md` — the mode under «One task form» beside «Розслідування», the agent
   and the skill under «ШІ-команда».

## Verification

- **core:** unit tests for `findLeaks`: separators and case (`Platinum-Commerce` in
  `platinum commerce`), the stop list (`BE` is not a hit), short words skipped, a public host
  ignored, the heading a hit falls under; the reviewer parser drops a quote that is not in the text;
  the framing text; the agent registry test.
- **cloud:** the minion predicate names `feature-port`.
- **api:** a launch has no worktree or branch and gets the research tools plus the guide tool; native
  refused; `submit_port_guide` stores versions in order and runs both checks; a failed review
  leaves the word result and an error; «Попросити прибрати» sends the message listing the hits;
  finish neither commits nor checks out.
- **ui:** `vue-tsc --noEmit`; the form's mode mapping and exclusions; the hand-over opens the form with
  no workspace, every workspace's projects offered, the framing, the guide and deep analysis ticked,
  and no source.
- **Live preview:** the ▾ item and the form; a seeded feature-port session with two versions (the
  older «застаріла»), one with a word hit and a reviewer note; «Створити задачу →» with its
  confirmation, landing in the form.
- **Measured:** the reviewer's time and tokens on the two real guides of 07.12 and 08.12, and whether
  it flags anything in them (the word check found none).

## Verification results

- **core** (`vitest run --maxWorkers=4`): 701 passed, among them `test/feature-port.spec.ts` (the
  word sources and their stop list, separators and case, whole words, a place counted once for the
  longest word, headings outside code fences, env hosts without values, manifest names, the review
  parser dropping invented quotes, the fix ask) and the agent registry with `port-guide`; `tsc` build
  clean.
- **cloud** `test/tasks.spec.ts`: 72 passed (the minion predicate names `feature-port`).
- **api** `tsc --noEmit` clean. `test/supervisor.feature-port.spec.ts` (8): a launch reads the
  checkout with no worktree or branch, the research tools and the role in the append, the
  `port-guide` opening with the drift line and `<skill feature-port-guide>` and no co-author line,
  the card's stale deep analysis dropped; a native launch refused with `feature_port_native` before
  the claim; a wake keeps the research tools; finish neither commits nor checks out; versions stored
  in order with the workspace's words (cloud workspace and members, the `origin`, the manifest, the
  `.env` host; `api.openai.com` ignored) and the review's verbatim notes; a failed review kept apart
  and «Ще раз» re-running it; empty, oversized and non-feature-port calls refused; «Попросити
  прибрати» sending the hits and notes; versions removed with their session. The investigation,
  browser MCP, findings, registry, from-task, create-guards, minion, native and worktree-setup suites
  (20 files, 338 tests) pass.
- **ui** `vue-tsc --noEmit` clean; 15 test files (221 tests) pass, with new cases for the mode's
  exclusions and kind mapping, the card insert and patch, the hand-over request (no workspace,
  repositories or source; framing + guide; deep analysis) and the calls ↔ versions match from the
  end. The «Нова задача» ▾ menu now grows to its five items instead of scrolling at 320 px
  (`KSplitButton` places it as a command menu).
- **The review, measured** on the two real guides (`pi/smol`, which resolves to Claude Opus 5.5 on
  this machine): the 51k-character assistant guide — 8.7 s, ~29.5k input tokens (cache write +
  read), 830 output, $0.22 at API prices; it flagged «щодо доз — звірятися з офіційними
  джерелами» as pointing at the source's domain. The 24k-character voice guide — 5.7 s, ~16.6k input,
  356 output, $0.10, no notes. The word check found nothing in either.
- **Live preview** (seeded api; «Acme Web» given a git checkout with `origin`
  `acme-shop/acme-web`, a `package.json` and an `.env`; a feature-port session with an omp
  conversation of two hand-overs, resumed without a turn): «Лог» showed «Інструкція · версія 1» as
  «застаріла» and «версія 2» with «Перевірка анонімності» ✓, «Копіювати», «Створити задачу →»; the
  real word check of version 1 listed «Acme Web», «acme-shop» and «api.acme-shop.io» under their
  headings, and the real review «Ресторан «Ситна тарель»» and «поріг 0.42». With a hit and a note on
  the latest version, «Попросити прибрати» appeared, «Створити задачу →» asked «Створити попри 2
  збіги?» and then opened the task form with the framing, the guide's title, «Глибокий аналіз»
  ticked, no repository and «я». The header showed the «перенесення» mark and ✓ «Завершити
  перенесення», the tabs Лог, Сесія, Знахідки, Браузер. The ▾ item opened the form with the mode on
  and «Гілка» and «Режим» gone. «Попросити прибрати» woke the real agent, which read the
  `feature-port-guide` skill and, asked to, handed version 3 over through `submit_port_guide` on the
  `kermanych` MCP server; it appeared in «Лог» with its checks done.
- **Not exercised here** (the preview has no cloud board): a real launch from a card and filing the
  target card (covered by the api and ui tests).

## Risks

- **No check proves anonymity.** The word list misses what is not a name, and the fast model may
  miss an indirect detail (a unique business rule). The operator's reading stays the last gate; the
  section says what was checked, not that the text is clean.
- **False positives.** A project named with a common word (a product called «Assistant») makes
  hits in every guide; the confirmation lets the operator go on.
- **The review runs on whatever `pi/smol` is.** On this machine that is Opus: about $0.10–0.22 per
  version at API prices (measured above), from the plan's limits on a subscription.
- **The checkout may not be the code that runs.** The drift line shows it, as for an investigation.
- **The source's code reaches the model provider,** as it does in every session today.

## Documentation impact

`kermanych/README.md` as listed in «Changes».
