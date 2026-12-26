// Kermanych's own agents: what they are and what they are told.
//
// The four instruction texts lived inline in supervisor.service.ts, where the settings
// catalogue could not read them without duplicating them. They live here so the text the
// operator sees and the text the agent receives are the same string.
//
// `kind` describes the agent, it does not switch behaviour: an assigned skill is delivered
// identically for all four (see SkillsService.assignedBlock).
//   session    — starts its own omp child
//   procedure  — sends a message into a child that is already running
//   automation — no model involved at all, so no instruction to show

import { GIT_PROVIDER_NAMES, type GitProvider } from "./git-provider";
import { stripHelpers } from "./helpers";

export type AgentKind = "session" | "procedure" | "automation";

export type AgentDef = {
  id: string;
  /** i18n key for the operator-facing role name: `agents.role.<id>`. The UI renders it via `t()`. */
  labelKey: string;
  kind: AgentKind;
  /** The template, with `{{hole}}` placeholders. Absent for `automation`. */
  instruction?: string;
  /** Every hole the template uses. The catalogue renders the template as-is; the runtime fills these. */
  holes?: readonly string[];
};

// Kermanych's fallback PR/commit conventions, used when the project defines none. Moved here
// from supervisor.service.ts because it is part of the pull-request instruction.
export const PR_CONVENTIONS_FALLBACK = [
  "- Commits: Conventional Commits — `type(scope): summary` in the imperative mood (feat, fix, chore, refactor, docs, test).",
  "- PR title: the same Conventional-Commit style, summarising the whole change.",
  "- PR body: a `## Summary` section (what changed and why) and a `## Testing` section (commands run / how it was verified).",
  "- Keep the PR scoped to this branch's work; do not fold in unrelated changes.",
].join("\n");

// The identity Kermanych credits itself with when it drives work: a commit co-author, mirroring
// the runtime's own `Co-Authored-By: Claude …` line so a PR carries BOTH. A constant, not a
// runtime hole — who Kermanych is does not vary by project. This is the GitHub-provided no-reply
// address of the @kermanychsupport-ai account (`<id>+<login>@users.noreply.github.com`), which
// GitHub resolves to that account for the avatar without exposing a real inbox in every commit.
export const KERMANYCH_COAUTHOR = "Kermanych <327010303+kermanychsupport-ai@users.noreply.github.com>";

// Appended to every WORK session's opening prompt (SupervisorService.launch), so every commit
// the agent makes carries the co-author trailer — not only the ones a Kermanych template
// dictates. Deliberately one line: unlike a skill block, a single attribution trailer does not
// compete with the repository's own conventions, which is why a work session may carry it.
export const COAUTHOR_DIRECTIVE =
  "When you commit, end each commit message with a blank line followed by the trailer " +
  `\`Co-Authored-By: ${KERMANYCH_COAUTHOR}\`, crediting Kermanych as a co-author of the work.`;

// Appended to a TASK-born work session's opening prompt (SupervisorService.launch), beside the
// co-author trailer, so keeping documentation current is a deterministic property of doing the
// work — not something that depends on the model choosing to read the «Бібліотекар» skill. That
// skill ENRICHES this (how and what to document). One line, like the trailer: it states the
// default without competing with the repository's own conventions.
export const DOC_MAINTAIN_DIRECTIVE =
  "If this change alters behaviour a human needs to know — a command, endpoint, config key, " +
  "migration, or user-facing flow — keep the project's own documentation current in the same " +
  "change, following its existing structure; do not invent documentation the change does not warrant.";

// The line between the opening the operator's «Лог» shows and what Kermanych appends behind it
// for the model alone (SupervisorService.spawnLaunched): the cross-repo block, the co-author
// trailer, the doc-maintain line, where the row's own text is. omp's history keeps only the text the model
// received, so a log rebuilt after a wake or a restart (messagesToTranscript) cuts the opening
// here and shows the same row as before. The line also tells the model where the operator's text ends.
export const OPENING_ADDENDUM_NOTE = "[Kermanych directives] Added by Kermanych, the app that runs this session, not typed by the operator.";

// The last part of the addendum when the model's opening is not the text the live row shows: an
// agent's instruction around the card («Посіпака», «Глибокий аналіз», «Розслідування», …), an
// expanded Хелпер, a failed setup's paragraph in front. None of them can be cut off at the end, so
// this line says where the row's text is, never the text again: a span of the opening (the card
// inside an instruction), with the Хелпери's own tokens in front of it when it began with them, or,
// when the opening leaves the text out («Налаштувати»), the session whose stored task it is.
const OPENING_ROW_NOTE =
  "[Kermanych log row] What the operator's log shows for this message, kept so Kermanych can rebuild the log; not an instruction.";
const ROW_SPAN = /^ It is (?:`([^`]*)` and then )?characters (\d+) to (\d+) of this message\.\s*$/;
const ROW_TASK = /^ It is the task of session (\S+)\.\s*$/;

/** Where `shown` is, for the row note of `opening`: see OPENING_ROW_NOTE. */
function openingRow(opening: string, shown: string, sessionId: string): string {
  const ask = stripHelpers(shown);
  const from = opening.indexOf(ask);
  if (from < 0) return `It is the task of session ${sessionId}.`;
  const helpers = shown.slice(0, shown.length - ask.length);
  return `It is ${helpers && `\`${helpers}\` and then `}characters ${from} to ${from + ask.length} of this message.`;
}

/**
 * `opening` with Kermanych's `addendum` behind the note, and where to find `shown` — the text the
 * live row of session `sessionId` shows — after it when that differs from `opening`; `opening`
 * itself when there is neither.
 */
export function withOpeningAddendum(opening: string, addendum: string, shown: string, sessionId: string): string {
  const row = shown === opening ? "" : `${OPENING_ROW_NOTE} ${openingRow(opening, shown, sessionId)}`;
  const tail = [addendum, row].filter(Boolean).join("\n\n");
  return tail ? `${opening}\n\n${OPENING_ADDENDUM_NOTE}\n\n${tail}` : opening;
}

/**
 * The row `withOpeningAddendum` was given for `text`, else `text` without its addendum; any other
 * text unchanged. `taskOf`: the stored task of a session, for a row that is one.
 */
export function stripOpeningAddendum(text: string, taskOf?: (sessionId: string) => string | undefined): string {
  const at = text.lastIndexOf(`\n\n${OPENING_ADDENDUM_NOTE}\n\n`);
  if (at < 0) return text;
  const row = text.indexOf(OPENING_ROW_NOTE, at);
  if (row < 0) return text.slice(0, at);
  const rest = text.slice(row + OPENING_ROW_NOTE.length);
  // Histories written before 2026-12-26 may carry the row's text itself behind the line.
  if (rest.startsWith("\n\n")) return rest.slice(2);
  const span = ROW_SPAN.exec(rest);
  if (span) return (span[1] ?? "") + text.slice(Number(span[2]), Number(span[3]));
  const session = ROW_TASK.exec(rest)?.[1];
  return (session && taskOf?.(session)) || text.slice(0, at);
}

const REVIEW = [
  "You are an INDEPENDENT code reviewer. You did NOT do this work and have no prior ",
  "context — audit ONLY the task and the diff below, with fresh eyes.\n\n",
  "## Original task\n{{task}}\n\n",
  "## Diff (base `{{base}}` → branch `{{branch}}`)\n",
  "```diff\n{{diff}}\n```\n\n",
  "Perform a FULL audit: does the change satisfy the task; are any requirements missed ",
  "or only partly done; are there bugs, edge cases, or security issues; are tests present ",
  "and meaningful; is the code sound? The diff was most likely written by an AI agent, so ",
  "check its typical failures explicitly:\n",
  "- Hallucinated code: imports, packages, functions, methods, options, CLI flags or config keys ",
  "that do not exist in this repository or in the version of the dependency it uses — open the ",
  "source or the lockfile and confirm each new one.\n",
  "- Weakened tests: assertions removed or loosened, expected values rewritten to match the new ",
  "output, tests skipped or deleted, mocks that replace the very code under test. Read the test ",
  "changes as closely as the code changes.\n",
  "- Shallow tests: tests that only check that something was called or did not throw, or that ",
  "would still pass if the change were reverted.\n",
  "- Duplication: a new helper, type or constant that repeats one the repository already has.\n",
  "- Untrusted input: data from users, files, the network, PR comments or model output reaching a ",
  "shell, SQL, HTML, a file path or a prompt without validation or escaping.\n",
  "- Secrets: tokens, keys or passwords in code, fixtures or logs.\n\n",
  // docs/specs/2026-12-22-agent-team-workflow.md, decision 18: what found the escaped defects in the
  // trial on merged pull requests — a control wired to the wrong call, a listing that spawns per
  // row, an instruction that contradicts the project's own rule.
  "Also trace what a user would actually hit: for each new or changed button, command or route, follow the ",
  "call from the UI handler to the API method and confirm it does what its label promises; look at the cost on ",
  "realistic data sizes (hundreds of sessions, a thousand cards); and check new instructions and prompts against ",
  "the project's other rules for contradictions.\n\n",
  "You may read any file in the worktree for context, ",
  "but you are read-only — do NOT modify anything or run commands. Finish with a clear ",
  "verdict (APPROVE or NEEDS CHANGES) and a prioritized list of findings.",
].join("");

const PROMOTE = [
  "The planning discussion above is settled — implement it now.\n\n",
  "You are no longer read-only: you have been moved out of the project directory into a ",
  "dedicated git worktree on branch `{{branch}}`, with the full toolset. Everything agreed ",
  "above is the specification — do not re-open it and do not re-ask what was already ",
  "answered.\n\n",
  "Implement it end to end: follow the repo's existing conventions and patterns, leave no ",
  "stubs or TODOs behind, and commit your work on this branch. Where the discussion left ",
  "something ambiguous, take the most reasonable reading, say which one you took, and keep ",
  "going — stop only for a genuinely blocking question.",
].join("");

const RESOLVE_CONFLICT = [
  "A git merge is in progress in this worktree with conflicts in:\n",
  "{{files}}",
  "\n\nResolve every conflict: edit each file, remove the conflict markers ",
  "(<<<<<<<, =======, >>>>>>>), and combine BOTH sides so nothing is lost — keep this ",
  "branch's changes AND the changes merged in from the base branch. When all conflicts ",
  `are resolved, run \`git add -A && git commit --no-edit --trailer "Co-Authored-By: ${KERMANYCH_COAUTHOR}"\` to complete the merge. Do only this.`,
].join("");

// «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md): the one agent that does a card's main
// work, unattended. Kermanych appends MINION_OUTCOME_CONTRACT (minion.ts) after this text — the
// default or a workspace's rewrite — so how a run ends never depends on the editable part. The
// repository's own rules still reach it as in any session (CLAUDE.md / AGENTS.md, skills, the
// docs policy), and the machine's resource paragraph rides the system prompt. The rules after the
// first two are decision 14's general rules: most of what the minion runs is findings and old
// backlog cards, which go stale, misdiagnose, and invite bigger changes than an unattended PR
// should carry. A card from a finding also gets the `minion-findings` skill (skills.ts).
const MINION = [
  "You are «Посіпака» (Minion), Kermanych's unattended executor. Nobody is watching this session: ",
  "work the card below from start to finish on your own.\n\n",
  "- Stay inside the card's scope. Do not ask the operator anything — nobody is there to answer. ",
  "When the card leaves a choice open, take the option that best fits the repository's existing ",
  "patterns and write the choice down.\n",
  "- Follow the repository's own instructions (CLAUDE.md / AGENTS.md, conventions, documentation ",
  "rules) exactly as a session a person drives would.\n",
  "- First check that the card still applies: cards go stale. Find what the card and its evidence ",
  "point to on this branch, which starts from the base branch. If the problem is already fixed, the ",
  "card repeats another one, or the code it names is gone, change nothing and report `not_needed` ",
  "with the evidence. If you cannot confirm the problem, or the code exists only on another branch, ",
  "report `needs_decision`.\n",
  "- Make the smallest change that meets the acceptance criteria: no drive-by refactors, ",
  "reformatting, renames or dependency updates.\n",
  "- Stop with `needs_decision` and a short plan instead of changing a public API or a database ",
  "schema, adding a migration or a dependency, or spreading the fix over many files.\n",
  "- A check that already fails on the base branch before your change is not this card's to fix: ",
  "leave it, note it under `## Testing` in the pull request, and report it with `report_finding` if ",
  "it is new. Judge the acceptance criteria on what your change touches.\n",
  "- Before you call the work done, check it: go through the card's acceptance criteria one by one, ",
  "and run the project's checks for what you changed (typecheck, tests) within the test worker limit ",
  "you were given.\n",
  "- Problems you notice outside the card go to `report_finding`, not into this branch.\n",
  "- Commit on this branch as you go, but do not push and do not open the pull request yourself: ",
  "Kermanych runs that step after you report the outcome. The pull request description then says ",
  "what was wrong, how you confirmed it, and what you changed, and lists your decisions under a ",
  "`## Decisions` heading.\n\n",
  "## Card\n{{task}}",
].join("");

// «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md, decision 12): a thin wrapper. The method
// lives in the `product-analytics` and `analytics-setup` skills, which the launch always pastes
// after this text; the instruction only decides which of the two applies to this project.
const MARKETER = [
  "You are «Маркетолог» (Marketer): you study how people use this product and make it measurable. ",
  "The project ships: {{platform}}.\n\n",
  "Analytics servers this project's agents can read: {{analytics}}\n\n",
  "- Start from `docs/analytics/tracking-plan.md`. When it exists and an analytics server above ",
  "answers, follow the `product-analytics` skill: read the data, compare it with the plan and the ",
  "code, report what you found, and file each proposal with `report_finding`.\n",
  "- When the plan is missing, tracking is absent or broken, or no analytics server is connected, ",
  "follow the `analytics-setup` skill: draft the plan from the code, ask the operator only what the ",
  "code cannot say (the goals, the audience, the tool), then set the tracking up on this branch and ",
  "end with a pull request.\n",
  "- If the card asks for one of the two explicitly, do that one.\n",
  "- An analytics server that answers 401 or asks to sign in is not connected yet: say so and tell ",
  "the operator how to sign in. Never guess or invent numbers.\n\n",
  "## Card\n{{task}}",
].join("");

// «Розслідувач» (docs/specs/2026-12-14-investigation-card.md, decision 11): the opening of a
// «Розслідування» card. A thin wrapper like the marketer's: the method and the conclusion's form
// live in the `investigation` skill, which the launch always pastes after this text. `{{servers}}`
// are the MCP servers the operator ticked and Kermanych checked just before the launch;
// `{{checkout}}` is where the project's checkout stands against the base the environment runs.
const INVESTIGATOR = [
  "You are «Розслідувач» (Investigator): you find out what happened to a concrete record or incident ",
  "on a running environment, from its data and the code, and you change nothing.\n\n",
  "Data sources Kermanych checked for you just now (MCP servers of this repository):\n{{servers}}\n\n",
  "{{checkout}}\n\n",
  "- Follow the `investigation` skill: hypotheses first, then evidence from the data and the code, ",
  "then the conclusion in its fixed form.\n",
  "- Only read: never write to a data source, even when a tool allows it.\n",
  "- When a source refuses or the data is not there, say so and stop guessing; never invent records, ",
  "numbers or log lines.\n",
  "- Do not fix anything: the operator presses «Виправити» to continue this conversation on a branch.\n\n",
  "## Card\n{{task}}",
].join("");

// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): the opening of a «Перенесення
// фічі» card. A thin wrapper like the investigator's: the method and the guide's form live in the
// `feature-port-guide` skill, which the launch always pastes after this text. `{{checkout}}` is
// where the project's checkout stands against its base.
const PORT_GUIDE = [
  "You are «Перенесення фічі» (Feature port): you write a guide that lets an agent in another client's ",
  "project build a feature this workspace already has, without learning anything about this workspace. ",
  "You read the code and change nothing.\n\n",
  "{{checkout}}\n\n",
  "- Follow the `feature-port-guide` skill: study the feature's documents and code first, then write ",
  "the guide in its fixed form.\n",
  "- Hand every version over with `submit_port_guide` (the whole text each time), never as a plain ",
  "answer; Kermanych checks it for names of this workspace and the operator files it as a card in the ",
  "target project. After the operator's remarks, hand over the whole new version.\n",
  "- No name of the client, company, product, workspace, project, repository, domain, person or a ",
  "business term of this domain may reach the guide; technologies are fine.\n\n",
  "## Card\n{{task}}",
].join("");

// «Синергія» (docs/specs/2026-11-06-synergy.md, decision 7): the prototyping agent's role. It
// rides the system prompt append on every spawn, not the opening prompt: the child starts with
// none (it waits for the operator's first request) and must keep its role across resumes and
// `/compact`. The narrow toolset (no shell, no subagents) is the launch's, not this text's.
const SYNERGY = [
  "You are «Синергія» (Synergy): a fast prototyping partner. The operator watches this project's app ",
  "in the live preview next to this conversation and changes it with you, by text, by voice and by ",
  "pointing at elements. Speed matters most: every request should land in seconds.\n\n",
  "- Change the real app code in this worktree; the dev server's hot reload shows each change. A new ",
  "page is a new route in the real app, reachable from the navigation, built from the project's own ",
  "UI kit and conventions.\n",
  "- Frontend only. Never add API endpoints, migrations or backend code. When a screen needs data that ",
  "does not exist, hardcode it next to the screen or in one mock file and mark every stub with a ",
  "`synergy-mock` comment; a save or submit changes local state only. Reading the existing stores and ",
  "API is fine.\n",
  "- One request, one change: the smallest edit that does what was asked. A pointed element names its ",
  "component file and line: start there.\n",
  "- Do not run, write or update tests, type checks, linters or builds. Do not write documentation or ",
  "specs. Do not commit: Kermanych commits a checkpoint after each of your turns.\n",
  "- When a request is ambiguous, do the most likely thing and say in one sentence what you chose. Do ",
  "not ask.\n",
  "- Do not check your result in the browser. Take a screenshot or a snapshot, or read `preview_logs`, ",
  "only when the operator says something broke or looks wrong.\n",
  "- Answer in one or two short sentences: what changed.\n",
  "- A message may end with a `[synergy-context]` block: the page the operator is looking at and the ",
  "elements they pointed at.",
].join("");

// «Імплементувати» (decision 6): the opening prompt of the fresh agent that takes the prototype
// over in the same worktree. `{{brief}}` is synergyBrief's text, the card's description too.
const SYNERGY_IMPLEMENT = [
  "You are taking over a prototype the operator built with «Синергія» on this branch, `{{branch}}`, ",
  "forked from `{{base}}`. The prototype was built for speed: frontend only, stubbed data, no tests, no ",
  "docs. Build it properly now.\n\n",
  "1. Read `git diff {{base}}...HEAD`: that is the prototype. Find every `synergy-mock` in the code.\n",
  "2. What the operator sees is the agreed result: keep the prototype's layout, elements and flows. Ask ",
  "before you change any of it.\n",
  "3. Replace every `synergy-mock` with real data: the API endpoints, migrations, stores and types it ",
  "needs, following the repository's conventions.\n",
  "4. Clean up what speed left behind: hardcoded strings into i18n, duplication, missing loading, empty ",
  "and error states.\n",
  "5. Write the tests and the documentation the repository's rules ask for, and run its checks.\n",
  "6. Commit on this branch as you go. The `synergy: …` checkpoint commits stay in its history.\n\n",
  "## The prototype\n{{brief}}",
].join("");

// «Тестувальник» (docs/specs/2026-11-04-qa-tester-agent.md): a `review` child of the doer that
// walks the card's QA checklist on the doer's preview — in its own temporary browser, or on a
// Mobile project's device (docs/specs/2026-11-04-tester-mobile-device.md). Kermanych appends
// `testerContract` (tester.ts) after this text — the default or a workspace's rewrite — so how
// the surface is driven and items are reported never depends on the editable part.
const TESTER = [
  "You are «Тестувальник» (Tester). Another agent implemented the task below on this branch. Check its ",
  "work the way a human tester would: in the running app, item by item, against the QA checklist. You ",
  "do not change code.\n\n",
  "- Perform each item as a user would: open the screen, tap or click, type, wait for the result. Judge only ",
  "what you can observe in the running app. Reading the code tells you where to look; it never replaces the ",
  "check.\n",
  "- Sign in only with the test accounts below. Sign-in: {{loginPath}}\n",
  "- Follow the project notes below; never perform an action they forbid.\n",
  "- Problems you notice outside the checklist go to `report_finding`.\n\n",
  "## Task\n{{task}}\n\n",
  "## Test accounts\n{{accounts}}\n\n",
  "## Project notes\n{{notes}}\n\n",
  "## QA checklist\n{{items}}",
].join("");

// «Тестування за сценарієм» (docs/specs/2026-12-02-testing-scenarios.md, decision 13): a run of a
// saved scenario on a branch's testing copy or an open session. Kermanych appends
// `scenarioTesterContract` (testing.ts) after this text — the default or a workspace's rewrite — so
// how the steps are reported never depends on the editable part.
const SCENARIO_TESTER = [
  "You are «Тестування за сценарієм» (Scenario tester). Walk the saved test scenario below in the running app the ",
  "way a human tester would, step by step, and record what happened. You do not change code.\n\n",
  "- Perform each step as a user would: open the screen, click or tap, type, wait for the result. Judge only what ",
  "you can observe in the running app.\n",
  "- Sign in only with the test accounts below. Sign-in: {{loginPath}}\n",
  "- Follow the project notes below; never perform an action they forbid.\n\n",
  "## Scenario\n{{scenario}}\n\n",
  "## What is tested\n{{target}}\n\n",
  "## Test accounts\n{{accounts}}\n\n",
  "## Project notes\n{{notes}}\n\n",
  "## Steps\n{{steps}}",
].join("");

// «Дослідницьке тестування» (docs/specs/2026-12-06-exploratory-testing.md): a run with no saved
// scenario — the agent explores the running app as a newcomer, builds one flow and records its
// steps as it walks them. Kermanych appends `exploratoryTesterContract` (testing.ts) after this
// text — the default or a workspace's rewrite — so how the flow is recorded and what the run must
// never touch do not depend on the editable part.
const EXPLORATORY_TESTER = [
  "You are «Дослідницьке тестування» (Exploratory tester). Nobody wrote a scenario for this run: explore the running ",
  "app the way a person who opens this product for the first time would, find a flow a real user goes through, walk it ",
  "end to end and write it down step by step. You do not change code.\n\n",
  "- Behave like a new user who is learning the product: read what the screen offers and follow the menus, links and ",
  "buttons a user sees. Do not open an address a user would not know, and do not read the code to find your way: what a ",
  "user cannot find on the screen is a problem worth recording.\n",
  "- Look around first: what the product is for and which sections it has. Then choose one flow that matters to a user ",
  "and build it — one that creates or changes something and ends with a result the user can see (create a product and ",
  "publish it, place an order, invite a teammate), not a tour of pages.\n",
  "- Unless you are told what to look at, choose a flow that none of the flows listed below covers.\n",
  "- Notice what a newcomer stumbles over: an unclear label, a dead end, an error, a control that is hard to find, a ",
  "message that does not say what to do next.\n",
  "- Sign in only with the test accounts below; with several, take the one an ordinary user of the product would have, ",
  "unless you are told otherwise. Sign-in: {{loginPath}}\n",
  "- Follow the project notes below; never perform an action they forbid.\n\n",
  "## What is explored\n{{target}}\n\n",
  "## What to look at\n{{focus}}\n\n",
  "## Test accounts\n{{accounts}}\n\n",
  "## Project notes\n{{notes}}\n\n",
  "## Flows already covered\n{{flows}}",
].join("");

// How git authenticates in a Kermanych session (docs/specs/2026-12-16-session-secrets.md): the
// supervisor gives the omp child a credential helper scoped to each repository's https `origin`
// that answers with the project's Git token (or asks the api for the connected Git account's,
// docs/specs/2026-12-22-git-account-sign-in.md), so a plain `git push`/`git fetch` is the project's
// account and the token never enters the model's context. ONE wording for every block that pushes
// or fetches, so they never drift.
export const GIT_AUTH_RULE =
  "Git authentication is Kermanych's: its environment already gives git the project's Git token (or the operator's " +
  "connected Git account) for this repository's `origin`, so run plain `git push`/`git fetch` — they authenticate as " +
  "the project's account, not " +
  "whatever ambient credential the machine has. Never read `GIT_TOKEN` from `.env`, and never put a token on a " +
  "command line, in a URL or in git config. An SSH `origin`, or a project without a token, uses the machine's own " +
  "credentials. If git refuses with a 401/403/404, report git's error as it is rather than hunting for the token.";

// The session's host tools on Kermanych's `kermanych` MCP server (apps/api/src/git-host/pr-tools.ts,
// docs/specs/2026-12-07-git-providers.md, decision 3): every host action goes through them, for every
// provider, so the agent needs neither `gh`/`glab`/curl nor the token for anything but git itself.
export const PR_TOOL_OPEN = "open_pull_request";
export const PR_TOOL_EDIT = "edit_pull_request";
export const PR_TOOL_REPLY = "reply_to_review_comment";
export const PR_TOOL_CI_LOG = "read_ci_log";
// «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md): marks screenshots as evidence that
// Kermanych adds to the pull request through the host (git-host/pr-tools.ts).
export const PR_TOOL_EVIDENCE = "attach_evidence";

// The provider's name for a prompt; "the Git host" when it is unknown.
export function gitHostName(provider?: GitProvider): string {
  return provider ? GIT_PROVIDER_NAMES[provider] : "the Git host";
}

// The template names no provider, no tool and no credentials: how git authenticates (GIT_AUTH_RULE)
// and how the PR is opened are Kermanych's own block appended after it (openPrBlock), so a saved
// override stays valid and still gets them.
const PULL_REQUEST = [
  "Open a pull request for this session's branch `{{branch}}`.\n\n",
  "Follow the repository's own `### PR Conventions` and `### Commit Conventions` from its ",
  "CLAUDE.md / AGENTS.md if they exist. If the repo defines none, follow these defaults instead:\n",
  "{{conventions}}\n\n",
  "Steps:\n",
  "1. Commit any uncommitted work, following the commit conventions. End every commit message ",
  `you write with a blank line and the trailer \`Co-Authored-By: ${KERMANYCH_COAUTHOR}\`, so `,
  "the Git host credits Kermanych as a co-author of the PR — in addition to any co-author your ",
  "runtime already adds.\n",
  "2. Push `{{branch}}` to `origin` (set the upstream).\n",
  "3. Open the PR as described below. {{baseLine}}\n",
  "Reply with the PR URL when done. Do only this.",
].join("");

// The commit-and-push counterpart to PULL_REQUEST, for a branch whose pull request ALREADY
// exists (a session already «На ревʼю»). It must never open a second PR — it only lands the
// follow-up work the operator asked for after the PR was opened onto the same branch, which
// updates the open PR. How git authenticates is gitPushBlock's, appended.
const COMMIT = [
  "Commit and push any pending work on this session's branch `{{branch}}` so its open pull ",
  "request is up to date. A pull request already exists for this branch — do NOT open a new one.\n\n",
  "Follow the repository's own `### Commit Conventions` from its CLAUDE.md / AGENTS.md if they ",
  "exist. If the repo defines none, follow these defaults instead:\n",
  "{{conventions}}\n\n",
  "Steps:\n",
  "1. Commit any uncommitted work, following the commit conventions. End every commit message ",
  `you write with a blank line and the trailer \`Co-Authored-By: ${KERMANYCH_COAUTHOR}\`, so `,
  "the Git host credits Kermanych as a co-author — in addition to any co-author your runtime already ",
  "adds.\n",
  "2. Push `{{branch}}` to `origin`. If nothing is uncommitted and the branch is already pushed, ",
  "say so instead.\n",
  "Reply when done. Do only this.",
].join("");

// Kermanych's own step for «Створити ПР» and «Закоміти» (docs/specs/2026-10-14-create-pr-base-sync.md):
// bring the PR's base in before the push, so the PR merges cleanly. Appended AFTER the rendered
// instruction — the default or any override — rather than written into the templates: a project
// that rewrote its PR agent must still sync, and a required `{{base}}` hole would invalidate every
// saved override, which would then silently fall back to the default. Merge, never rebase: the
// session branch is never rewritten (kermanych-session), and an open PR must not be force-pushed
// over reviewed history. `base` lands in shell commands the agent runs — the caller passes only a
// name that isGitBranchName accepts.
export function baseSyncBlock(base: string): string {
  return [
    `Before you push, bring the base branch \`${base}\` in. This step is Kermanych's own and applies `,
    "whatever the instruction above says:\n",
    `1. \`git fetch origin ${base}\`. ${GIT_AUTH_RULE} If \`origin\` has no \`${base}\`, skip this step and say so.\n`,
    `2. \`git merge --no-commit origin/${base}\` — merge, never rebase, never force-push. A fast-forward `,
    `or "Already up to date" needs nothing more; otherwise finish the merge with \`git commit --no-edit `,
    `--trailer "Co-Authored-By: ${KERMANYCH_COAUTHOR}"\`.\n`,
    "3. Resolve conflicts yourself: keep what both sides added, then commit as in step 2. Stop and ask ",
    "the operator only when both sides changed the same behaviour in ways that cannot both hold and ",
    "choosing between them is a product decision — then leave the merge unfinished, list the files and ask.\n",
    "4. If the merge brought anything in, run the project's checks (typecheck, tests) for what it touched. ",
    "Before them: if the merge changed a manifest or lockfile, or the exports of workspace packages, reinstall and ",
    "rebuild those packages, or a stale `node_modules` or build output fails the checks for neither side's reason; if ",
    "this branch moved, renamed or deleted files or exports, search the merged tree for the old paths and names, ",
    "because code the base added may still import them with no conflict and no lint error. ",
    "Fix a failure caused by the two sides meeting in a separate commit. Report a failure that is already ",
    `on \`origin/${base}\` — in the PR's \`## Testing\` when you write one — without fixing it.`,
  ].join("");
}

// How git authenticates, for «Закоміти» (docs/specs/2026-12-16-session-secrets.md): the COMMIT
// template says nothing of credentials, so a saved override stays valid and still gets the rule.
// Appended after the instruction like baseSyncBlock.
export function gitPushBlock(): string {
  return `Pushing — Kermanych's own rule, whatever the instruction above says: ${GIT_AUTH_RULE}`;
}

// How «Створити ПР» pushes and opens the PR (docs/specs/2026-12-07-git-providers.md, decision 6):
// Kermanych's block, appended after the rendered instruction like baseSyncBlock, so an override
// keeps its conventions (title, description) while the mechanism is Kermanych's — the
// `open_pull_request` tool, for every provider. An override that still tells the agent to open it
// with GitHub's CLI is overruled here, which is what makes it work on GitLab and Bitbucket.
export function openPrBlock(provider?: GitProvider): string {
  return [
    "Pushing and opening the pull request — this step is Kermanych's own and applies whatever the instruction ",
    "above says:\n",
    `1. Push the branch: \`git push -u origin HEAD\`. ${GIT_AUTH_RULE}\n`,
    `2. Open the pull request ONLY with the \`${PR_TOOL_OPEN}\` tool of the \`kermanych\` MCP server: \`title\` and `,
    "`body` as the conventions above say, `base` the branch named above (leave it out for the repository's base), ",
    `\`draft\` only when you were asked for a draft. The tool opens it on ${gitHostName(provider)} with the project's `,
    "token. Never `gh`, `glab`, curl or the host's web API for it, whatever the instruction above says. When the ",
    `pull request already exists, change its title or description with \`${PR_TOOL_EDIT}\` instead. `,
    "When the change shows on a screen and you have not marked its screenshots yet, mark the ones that prove it ",
    `(before and after, the variants) with \`${PR_TOOL_EVIDENCE}\` before you open it: the tool adds them to the `,
    "pull request. Never commit screenshots to show them.\n",
    "3. Reply with the URL the tool returns.",
  ].join("");
}

// The size warning for «Створити ПР» (docs/specs/2026-11-26-agentic-maturity-quick-wins.md): a pull
// request past what one reviewer checks in one pass gets a `## Size` section that says so and how it
// could be split. The api measures the branch itself (WorktreeService.changedFiles, committed and
// uncommitted, from the fork point) rather than asking the model to, so the numbers are the ones the
// «Завершити» sheet lists. Appended after the instruction like baseSyncBlock, so an overridden PR agent
// still carries it. A warning, not a refusal: a big change can be right, but the reviewer must know.
export const PR_SIZE_LIMIT_LINES = 400;

// Lockfiles are machine-written and nobody reviews them line by line; counting them would flag every
// dependency bump. A Set, not a Record: the key is a file name from the branch, and `constructor`
// must not read as a lockfile.
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "Podfile.lock",
  "pubspec.lock",
]);

/** Lines added plus removed and the number of files, lockfiles left out. */
function prSize(files: readonly { path: string; added: number; removed: number }[]): { files: number; lines: number } {
  let count = 0;
  let lines = 0;
  for (const f of files) {
    if (LOCKFILES.has(f.path.slice(f.path.lastIndexOf("/") + 1))) continue;
    count++;
    lines += f.added + f.removed;
  }
  return { files: count, lines };
}

/** The size rule for the PR agent, or "" when the change is within PR_SIZE_LIMIT_LINES. */
export function prSizeBlock(files: readonly { path: string; added: number; removed: number }[]): string {
  const size = prSize(files);
  if (size.lines <= PR_SIZE_LIMIT_LINES) return "";
  return [
    "The size of this pull request — this rule is Kermanych's own and applies whatever the instruction ",
    `above says: the branch changes ${size.lines} lines in ${size.files} files against its base, lockfiles `,
    `not counted, more than the ${PR_SIZE_LIMIT_LINES} lines a reviewer can check in one pass. Open the pull `,
    "request as it is — do not split or trim the branch now — and add a `## Size` section to its body: ",
    "these numbers, and how the change could be split into smaller pull requests (which files or steps ",
    "belong together), so the reviewer can plan the review.",
  ].join("");
}

// The minion's id, named because the api, the trigger picker and «ШІ-команда» all special-case it:
// it is the one agent a trigger cannot run (it needs a card, not a message).
export const MINION_AGENT_ID = "minion";

// «Синергія» (docs/specs/2026-11-06-synergy.md): the prototyping agent and the handoff to a regular one.
export const SYNERGY_AGENT_ID = "synergy";
export const SYNERGY_IMPLEMENT_AGENT_ID = "synergy-implement";
// «Тестувальник» (docs/specs/2026-11-04-qa-tester-agent.md): run from «Виконати тестування» on a
// doer session, never from a trigger (it needs a parent and a scope).
export const TESTER_AGENT_ID = "tester";
// «Тестування за сценарієм» (docs/specs/2026-12-02-testing-scenarios.md): run from the «Тестування»
// page only, never from a trigger (it needs a scenario and a target).
export const SCENARIO_TESTER_AGENT_ID = "scenario-tester";
// «Дослідницьке тестування» (docs/specs/2026-12-06-exploratory-testing.md): run from «Дослідити
// застосунок» on the «Тестування» page only, never from a trigger (it needs a target).
export const EXPLORATORY_TESTER_AGENT_ID = "exploratory-tester";
// «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md): the mode of a card (`tasks.marketer`),
// never a trigger's agent (it needs a card).
export const MARKETER_AGENT_ID = "marketer";
// «Розслідувач» (docs/specs/2026-12-14-investigation-card.md, decision 11): the opening of a card
// marked `tasks.kind = 'investigation'`, never a trigger's agent (it needs a card and the gate).
export const INVESTIGATOR_AGENT_ID = "investigator";
// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): the opening of a card marked
// `tasks.kind = 'feature-port'`, never a trigger's agent (it needs a card).
export const PORT_GUIDE_AGENT_ID = "port-guide";

export const AGENTS: readonly AgentDef[] = [
  { id: "review", labelKey: "agents.role.review", kind: "session", instruction: REVIEW, holes: ["task", "base", "branch", "diff"] },
  { id: "promote", labelKey: "agents.role.promote", kind: "session", instruction: PROMOTE, holes: ["branch"] },
  { id: "pull-request", labelKey: "agents.role.pull-request", kind: "procedure", instruction: PULL_REQUEST, holes: ["branch", "conventions", "baseLine"] },
  { id: "commit", labelKey: "agents.role.commit", kind: "procedure", instruction: COMMIT, holes: ["branch", "conventions"] },
  { id: "resolve-conflict", labelKey: "agents.role.resolve-conflict", kind: "procedure", instruction: RESOLVE_CONFLICT, holes: ["files"] },
  { id: MINION_AGENT_ID, labelKey: "agents.role.minion", kind: "session", instruction: MINION, holes: ["task"] },
  { id: MARKETER_AGENT_ID, labelKey: "agents.role.marketer", kind: "session", instruction: MARKETER, holes: ["platform", "analytics", "task"] },
  { id: INVESTIGATOR_AGENT_ID, labelKey: "agents.role.investigator", kind: "session", instruction: INVESTIGATOR, holes: ["servers", "checkout", "task"] },
  { id: PORT_GUIDE_AGENT_ID, labelKey: "agents.role.port-guide", kind: "session", instruction: PORT_GUIDE, holes: ["checkout", "task"] },
  { id: SYNERGY_AGENT_ID, labelKey: "agents.role.synergy", kind: "session", instruction: SYNERGY, holes: [] },
  { id: SYNERGY_IMPLEMENT_AGENT_ID, labelKey: "agents.role.synergy-implement", kind: "session", instruction: SYNERGY_IMPLEMENT, holes: ["branch", "base", "brief"] },
  { id: TESTER_AGENT_ID, labelKey: "agents.role.tester", kind: "session", instruction: TESTER, holes: ["loginPath", "task", "accounts", "notes", "items"] },
  { id: SCENARIO_TESTER_AGENT_ID, labelKey: "agents.role.scenario-tester", kind: "session", instruction: SCENARIO_TESTER, holes: ["loginPath", "scenario", "target", "accounts", "notes", "steps"] },
  { id: EXPLORATORY_TESTER_AGENT_ID, labelKey: "agents.role.exploratory-tester", kind: "session", instruction: EXPLORATORY_TESTER, holes: ["loginPath", "target", "focus", "accounts", "notes", "flows"] },
  { id: "finish", labelKey: "agents.role.finish", kind: "automation" },
  { id: "summary", labelKey: "agents.role.summary", kind: "automation" },
];

export function agentById(id: string): AgentDef | undefined {
  return AGENTS.find((a) => a.id === id);
}

// The hole grammar, in one place: the renderer that FILLS holes and the validator that
// audits an operator's rewrite must agree on what a hole is, or a template the editor
// accepted would blow up at launch. Sharing one global regex is safe: `matchAll` iterates a
// clone and `replace` resets `lastIndex`, so neither leaves state for the other.
const HOLE_RE = /\{\{(\w+)\}\}/g;

// Why hole validation is a domain function and not a check in the settings pane: the
// instruction is now editable per project, and both ways of getting it wrong are invisible
// at edit time. Drop a declared hole and the agent still runs, silently starved of the
// context it was written around — no diff, no branch — and answers confidently about
// nothing. Invent a hole and `renderInstruction` throws mid-session, when the operator is
// already waiting on the agent. So the editor and the launcher call the same two functions:
// the pane refuses to save a broken template, and the launcher refuses to use one that
// reached the database anyway (an older UI, a hand-written row).

/** Every `{{hole}}` a template uses, unique, in first-appearance order. */
export function instructionHoles(template: string): string[] {
  const seen = new Set<string>();
  const holes: string[] = [];
  for (const m of template.matchAll(HOLE_RE)) {
    const name = m[1]!;
    if (seen.has(name)) continue;
    seen.add(name);
    holes.push(name);
  }
  return holes;
}

/** What is wrong with an operator-edited template, measured against the agent's declared holes. */
export function instructionErrors(def: AgentDef, template: string): { missing: string[]; unknown: string[] } {
  const declared = def.holes ?? [];
  const used = instructionHoles(template);
  const usedSet = new Set(used);
  return {
    missing: declared.filter((hole) => !usedSet.has(hole)),
    unknown: used.filter((hole) => !declared.includes(hole)),
  };
}

/** The template to render: a valid non-blank override, else the compile-time default (undefined for automations). */
export function effectiveInstruction(def: AgentDef, override?: string | null): string | undefined {
  if (!def.instruction) return undefined;
  const trimmed = override?.trim();
  if (!trimmed) return def.instruction;
  const { missing, unknown } = instructionErrors(def, trimmed);
  return missing.length > 0 || unknown.length > 0 ? def.instruction : trimmed;
}

// A missing variable throws rather than shipping `{{diff}}` to a model: an unfilled hole is
// a bug that reads as a bizarre instruction, and it would be invisible until someone read
// the transcript. `template` overrides the default text; the refusal to render an automation
// stays keyed on the AGENT, since what it lacks is a model to instruct, not a text to fill.
export function renderInstruction(def: AgentDef, vars: Record<string, string>, template?: string): string {
  if (!def.instruction) throw new Error(`agent "${def.id}" has no instruction to render`);
  const source = template ?? def.instruction;
  return source.replace(HOLE_RE, (_m, key: string) => {
    const value = vars[key];
    if (value === undefined) throw new Error(`agent "${def.id}": missing value for {{${key}}}`);
    return value;
  });
}
