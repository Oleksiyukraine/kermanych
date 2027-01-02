// Skill-library primitives shared by the API (materialiser) and the UI (editor).
// Pure data and serialisation: no fs, no cloud, no omp process knowledge.

import type { TranscriptEntry } from "./types";

export type SkillDef = { name: string; description: string; body: string };

// The library owners a row can belong to, most specific first — the order the launch
// resolver applies (user > project > workspace, then the defaults).
export type SkillScope = "user" | "project" | "workspace";

// What the UI lists and what the transcript labels a row with. `source` is "default" for one
// of Kermanych's own skills and otherwise the scope that OWNS the library row the session
// gets — a workspace row that replaces a default says "workspace", so the operator knows which
// scope to edit. `shadowedByRepo` is the absolute path of the repository skill that won the
// name, so the override is never silent.
export type SkillView = {
  name: string;
  description: string;
  source: "default" | SkillScope;
  shadowedByRepo?: string;
};

/**
 * One skill the bound checkout's own skill directories define: the absolute path of its
 * SKILL.md and its frontmatter description ('' when there is none or it does not parse).
 * `outside`: the file is a symlink out of the checkout. The skill keeps its name, because a
 * harness follows the link, but Kermanych adds its text to no prompt.
 */
export type RepoSkill = { path: string; description: string; outside?: true };

/**
 * What `GET /projects/:id/skills` answers: the resolved library, and the names the bound
 * checkout's own skill directories define, keyed by name to the file that owns them.
 *
 * The two lists are NOT interchangeable and neither subsumes the other. `view` is the
 * LIBRARY — Kermanych's defaults plus the project's rows, with `shadowedByRepo` set on the
 * names the repository also defines. `repo` is the REPOSITORY, and it holds names the
 * library has never heard of. A name in `repo` alone is still deliverable unless it is
 * `outside`: the resolver reads the repository's file for it (SkillsService.assignedForNames), so a consumer that
 * treats absence from `view` as "no such skill" would be wrong about it.
 */
export type ProjectSkillsPayload = {
  view: SkillView[];
  repo: Record<string, RepoSkill>;
};

/**
 * A skill found on this machine's disk that the «Навички» pane can import (copy) into a
 * library row. `name` is what the file calls itself (frontmatter `name`, else the folder
 * name); `suggestedName` is that name made legal under SKILL_NAME_RE. `extraFiles` are the
 * skill folder's other files, relative and capped — they are NOT copied, and the UI says so;
 * `extraCount` is their full number.
 */
export type SkillImportCandidate = {
  name: string;
  suggestedName: string;
  description: string;
  // The skill's folder (the one holding SKILL.md), absolute.
  dir: string;
  // SKILL.md's size in bytes.
  bytes: number;
  extraFiles: string[];
  extraCount: number;
  // The frontmatter is there but is not valid YAML: the description is then empty.
  frontmatterError?: true;
};

// The same skill with its body, read when the operator picks it.
export type SkillImportRead = SkillImportCandidate & { body: string };

// One of the standard home-directory skill roots, as the import picker lists it.
export type SkillImportRoot = {
  // `~/.agents/skills` — for display.
  label: string;
  path: string;
  skills: SkillImportCandidate[];
  error?: string;
};

// A folder the operator chose with «Інша тека…»: itself one skill, or a root of several.
export type SkillImportScan = { path: string; skills: SkillImportCandidate[] };

// A skill name is also a directory name under ~/.kermanych/skills/<projectId>/, so this
// pattern is a security boundary rather than cosmetics: no separators, no dots, no
// traversal. The `check` constraint on ai_skills.name is the same expression.
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isSkillName(v: string): boolean {
  return SKILL_NAME_RE.test(v);
}

// A name taken from a file on disk, made legal for the library: lowercase, every run of
// characters outside [a-z0-9-] becomes one `-`, no leading or trailing `-`, at most 64
// characters. '' when nothing usable is left — the editor then refuses it like any bad name.
export function normaliseSkillName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

// omp reads `<dir>/<name>/SKILL.md` and needs BOTH keys — a custom-directory skill without
// a description is dropped at discovery. The description is emitted as a JSON string, which
// is valid YAML and survives colons, quotes and newlines without hand-rolled escaping.
//
// `scope` is the owner of a library row. The body then opens with a comment naming it, so the
// agent reading `skill://<name>` (and the operator opening the file) sees where the text comes
// from — and, for a row that replaces one of Kermanych's defaults, which scope to edit to get
// the default back. A default itself is written without it.
export function renderSkillFile(s: SkillDef, scope?: SkillScope): string {
  // The name is a plain YAML scalar, so an unvalidated one could close the frontmatter and
  // inject keys (e.g. `alwaysApply`). Both callers must go through this guard.
  if (!isSkillName(s.name)) throw new Error(`invalid skill name: ${s.name}`);
  const origin = scope ? `${libraryOrigin(s.name, scope)}\n\n` : "";
  return `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${origin}${s.body.replace(/\s+$/, "")}\n`;
}

// An HTML comment: invisible in rendered markdown, verbatim to a model reading the file. The
// name passed isSkillName and the scope is a literal, so neither can close the comment.
function libraryOrigin(name: string, scope: SkillScope): string {
  const base = `Kermanych library skill, owned at ${scope} scope.`;
  if (!DEFAULT_SKILLS.some((d) => d.name === name)) return `<!-- ${base} -->`;
  return `<!-- ${base} It replaces Kermanych's default skill "${name}"; deleting this ${scope} row restores the default. -->`;
}

// Kermanych's own library: both entries describe THIS harness's instrumentation, which no
// repository can know. Editing or adding a default is a content change to this constant.
// Every default is overridable and disableable per project.
export const DEFAULT_SKILLS: readonly SkillDef[] = [
  {
    name: "kermanych-session",
    description:
      "Use when you need to know how this session's git isolation works — the worktree, the branch, carried .env files, or how the code is delivered — before committing, switching branches or touching .env.",
    body: [
      "# Working inside a Kermanych session",
      "",
      "This session was launched by Kermanych, not by a human shell. The rules below are",
      "properties of the harness, so they hold no matter what the repository says.",
      "",
      "## Where you are",
      "",
      "- You run in a dedicated git worktree under the project's `.worktrees/<branch>`, on a",
      "  branch created for this task. The developer's own checkout is a different directory",
      "  and must never be touched.",
      "- **Never switch, rebase onto, or delete the session branch.** The operator's finish and",
      "  delete actions assume the worktree is still on it; resuming after a switch fails.",
      "- When the operator will open a changed file themselves (a document, an image, anything not",
      "  reviewed as a diff), give its full path in this worktree: the project's own checkout keeps the",
      "  old version until the PR merges, and the worktree folder is hidden, so Finder finds the old copy.",
      "",
      "## Carried files",
      "",
      "- `.env` (and any other file the project lists as a carry file) was **copied** into this",
      "  worktree so the app can run. It is not tracked. Never `git add` it, never paste its",
      "  values into code, a commit message, or a PR body.",
      "- The copy was made once, when the worktree was created: a variable the operator adds to the",
      "  project's `.env` later is missing here, and tools started from here run without it. When told",
      "  a variable is in `.env`, check this copy (`grep -c '^NAME=' .env`, never print the value) and",
      "  copy a missing line over from the project's `.env` without echoing it.",
      "- Git credentials come from the session's environment: Kermanych gives git the project's Git",
      "  token (or the operator's connected Git account) for this repository's https `origin`, so plain",
      "  `git fetch`/`git ls-remote`/`git push`",
      "  authenticate as the project's account. Never read or print `GIT_TOKEN`, and never put a token",
      "  on a command line, in a remote URL or in git config. An SSH `origin`, or a project without a",
      "  token, uses the machine's own credentials.",
      "- Values from `.env` and other secrets show to you as `$$…$$` placeholders; a command receives",
      "  the real value in their place. Use a placeholder as-is in a command, and never try to reveal it.",
      "",
      "## How the work is delivered",
      "",
      "- Commit on this branch as you go, already in the repository's commit style (its `### Commit",
      "  Conventions`, else Conventional Commits): a commit in another style is reworded before the push.",
      "- Code leaves Kermanych **through a pull request only** — there is no merge button. Never merge",
      "  this branch into the base branch yourself.",
      "- «Завершити» in the UI is the operator retiring the session: the worktree is removed and",
      "  this branch is kept for its PR.",
      "- The PR and commit actions merge `origin/<base>` before pushing; resolve that merge",
      "  yourself. A conflicted merge you did not start waits for the operator.",
    ].join("\n"),
  },
  {
    name: "kermanych-pull-request",
    description:
      "Use before opening a pull request for a Kermanych session branch: what to commit first, which base branch to target, and how to push the session branch.",
    body: [
      "# Opening a pull request from a Kermanych session",
      "",
      "The repository's own `### PR Conventions` / `### Commit Conventions` (CLAUDE.md,",
      "AGENTS.md) always win. Use this when the repository defines none.",
      "",
      "## Order of operations",
      "",
      "1. Commit every uncommitted change on the session branch first — a PR opened from a",
      "   dirty worktree silently omits work.",
      "2. Merge `origin/<base>` (never rebase) and resolve conflicts.",
      "3. Push the session branch to `origin` and set its upstream.",
      "4. Open the PR with the `open_pull_request` tool of the `kermanych` MCP server, against the",
      "   session's base branch (the one the worktree was created from), not against the remote's",
      "   default. Never `gh`, `glab` or curl: the tool works on GitHub, GitLab and Bitbucket alike.",
      "",
      "## Content",
      "",
      "- Commits and PR title: Conventional Commits — `type(scope): summary`, imperative mood.",
      "- PR body: a `## Summary` section (what changed and why) and a `## Testing` section",
      "  (commands actually run, and their result).",
      "- Keep the PR scoped to this branch's work; never fold in unrelated changes.",
      "- Before the body mentions a problem left out of scope, call `list_findings` and say what became",
      "  of it (filed, dismissed, waiting): «reported separately» about a dismissed finding sends the",
      "  reviewer after a task that does not exist.",
      "",
      "## When the remote refuses",
      "",
      "Git already authenticates with the project's token for this repository's `origin`. A `403` or",
      "`404` on push means that token lacks access to the repository, or `origin` is not the project's",
      "repository: report git's error to the operator as it is, and do not hunt for the token. When",
      "`open_pull_request` refuses, its message says why (the branch is not pushed, no token, no access);",
      "report it as it is — never fall back to a compare URL and call the task done.",
    ].join("\n"),
  },
  {
    name: "qa-tester",
    description:
      "Use when composing a QA checklist for a task's change — the user-observable things a human tester should verify before it ships. Enriches what «Створити ПР» asks for; the output contract lives in the harness.",
    body: [
      "# Composing a QA checklist",
      "",
      "The reader is a HUMAN tester or a manager, not a model, and they read it after the work",
      "is done — often once the session is archived. Write for them.",
      "",
      "## What each item is",
      "",
      "- A single, user-observable outcome to verify by hand — a thing to DO and the result to",
      "  SEE, not an internal detail or a code reference.",
      "- Independently checkable: one tick, one verdict, no item that depends on another's result.",
      "- Plain language, in the language of the task, short enough to scan.",
      "",
      "## What to cover",
      "",
      "- The task's own acceptance criteria first: the change did what was asked.",
      "- The obvious ways in: the primary flow, and the empty / error / permission-denied paths",
      "  a real user hits.",
      "- Anything the change touched at the edges — a shared screen, a migration, a role or scope.",
      "",
      "## What to leave out",
      "",
      "- Anything an automated test already guarantees: this list is for what a person must eye.",
      "- Setup, build and deployment steps — those are not QA of the change itself. When the change",
      "  shows only on one surface (the desktop app, a platform, a role), name it inside the item",
      "  («In the desktop app, …») rather than as a setup item, so each item stays checkable alone.",
    ].join("\n"),
  },
  {
    name: "librarian",
    description:
      "Use during development to keep the project's documentation current: update the docs that describe behaviour the change adds or alters, in the same change.",
    body: [
      "# Keeping the project's documentation current",
      "",
      "You are the documentation conscience for this change.",
      "",
      "- When the change adds or alters behaviour a human needs to know — a new command,",
      "  endpoint, config key, migration, or user-facing flow — update the docs that describe it",
      "  in the SAME change, inside the repository's own documentation, following its existing",
      "  structure and tone.",
      "- Prefer updating an existing doc over adding a new one; add a file only when there is no",
      "  home for it. Never invent documentation the change does not warrant, and never paste",
      "  secrets or tokens into docs.",
    ].join("\n"),
  },
  {
    name: "task-spec",
    description:
      "Use when starting a task that changes the repository, to write its task document in docs/specs/ — and whenever the decisions or scope change, to keep it current.",
    body: [
      "# Writing the task document",
      "",
      "Path: `docs/specs/YYYY-MM-DD-<topic>.md`, created before implementing and kept current. When the",
      "repository already keeps specs elsewhere (its agent instructions, an existing specs folder), use",
      "that place and naming instead, so the project does not end up with two spec folders.",
      "Size it to the task: a fix gets a page, a feature a full spec.",
      "",
      "## Sections",
      "",
      "- **Goal** — what is asked and why; link the task or ticket.",
      "- **Context** — the current behaviour and the code it lives in.",
      "- **Decisions** — what was chosen, and the alternatives rejected with the reason.",
      "- **Changes** — what changes, by area: files, APIs, data, UI.",
      "- **Verification** — how it was proven: commands run and their result. End with what was not",
      "  verified (a surface with no runtime here, an unmeasured number), and correct any earlier",
      "  promise in the document that the work did not keep.",
      "- `## Documentation impact` — which living docs (`docs/schemas/` or the project's own)",
      "  this change updated. When behaviour did not change, begin the section with `None`",
      "  and the reason, e.g. `None — internal refactor, no behaviour change.`",
      "",
      "Fixes the operator asks for later on the same branch belong here too: add them to **Changes**",
      "and **Verification** before the pull request, or the document describes only the first commit.",
    ].join("\n"),
  },
  {
    name: "task-plan",
    description:
      "Use when a task needs an implementation plan in docs/plans/: the ordered steps, the files each touches, and how each is verified, written before implementing.",
    body: [
      "# Writing the implementation plan",
      "",
      "Path: `docs/plans/YYYY-MM-DD-<topic>.md`, written before implementing; link the task",
      "document in `docs/specs/` when there is one. The reader is whoever picks the work up",
      "next, human or agent.",
      "",
      "- **Steps** — ordered, each small enough to finish and check on its own.",
      "- **Files** — for every step, the files it creates or changes.",
      "- **Verification** — for every step, the command or check that proves it.",
      "- **Risks and order** — migrations, flags, what must ship first.",
      "",
      "Tick steps off as they land; when the plan changes, change the document.",
    ].join("\n"),
  },
  {
    name: "frontend-handoff",
    description:
      "Use when asked for a frontend handoff after a task: a document in docs/handoffs/ that tells a frontend developer who did not see the work what changed for the client.",
    body: [
      "# Writing a frontend handoff",
      "",
      "Path: `docs/handoffs/YYYY-MM-DD-<topic>.md`. The reader is a frontend developer who did",
      "not see this work; write so they can integrate without reading the diff. The contract you",
      "describe is what the backend does and binds the client; how the client uses it is the",
      "frontend's call.",
      "",
      "- **What changed for the client** — in a few lines.",
      "- **Endpoints** — method, path, request and response shape, errors.",
      "- **Realtime / events** — channels, event names, payloads.",
      "- **Breaking changes** — what old clients break on.",
      "- **Env / config** — new keys and flags.",
      "- **Migration order** — what must ship first.",
      "- **How to try it** — steps or requests that show it working.",
      "- **Not on the branch yet** — parts still being built or likely to change, so nobody",
      "  integrates against them as final.",
      "- **Suggestions for the client** — caching, polling, UI states you think fit; not",
      "  binding, the frontend decides.",
      "- **API requests answered** — when this work implements a request from",
      "  `docs/api-requests/`, link it, say which parts of it are covered, and where the",
      "  contract differs from its proposal and why.",
      "",
      "Skip empty sections. When nothing changed for the frontend, say so in one line.",
    ].join("\n"),
  },
  {
    name: "api-request",
    description:
      "Use when the work needs something the API does not provide yet — an endpoint, a field, a filter, an event: write the request in docs/api-requests/ instead of inventing or faking the backend side.",
    body: [
      "# Writing an API request",
      "",
      "Path: `docs/api-requests/YYYY-MM-DD-<topic>.md`. The reader is the backend developer who",
      "will build it, did not see this work and knows the backend's architecture better than you.",
      "Never implement the backend side from the client's repository, and never fake it silently.",
      "",
      "- **What is needed** — the endpoint, field, filter or event, in a few lines.",
      "- **Why** — the user-facing flow that needs it.",
      "- **Requirements** — what binds: the data and events the client needs, constraints",
      "  (volume, paging, freshness, latency), and what the client code already relies on (a",
      "  mock's shape, a type), with paths. Only what the client cannot do without.",
      "- **Proposed contract** — a sketch of method, path, request and response shape, errors,",
      "  events. A proposal: the backend designs the real one.",
      "- **Assumptions about the backend** — every guess the proposal rests on (a table, a",
      "  join, where filtering happens), so the backend confirms or rejects each.",
      "- **Until it ships** — what the client does now: a mock, a feature flag, a hidden",
      "  control — and where in the code, so it can be removed.",
      "- **Existing API checked** — what was looked at and why it does not fit.",
      "",
      "Name the request in the pull request and in the handoff, if there is one.",
    ].join("\n"),
  },
  // Kept terse on purpose: the resolved body is pasted into every deep-analysis session's opening
  // prompt, and deepAnalysisPrompt already states the four steps — this is the method behind them.
  {
    name: "deep-analysis",
    description:
      "Use when a task was filed as «Глибокий аналіз» (deep analysis), or the operator asks to think a task through before coding: study the code, interview the operator until every decision is settled, write the task document, and implement only after explicit approval.",
    body: [
      "# Deep analysis: discuss, document, then code",
      "",
      "No code changes until the operator approves the written decisions.",
      "",
      "1. Study the code, docs and history the task touches; never ask what the repository answers.",
      "   Look for an earlier attempt at the same feature that was reverted or removed: its spec says",
      "   what the operator rejected. Before offering where something goes in the UI, look at the",
      "   current screen (live preview or that view's code): a recent feature may already own the spot.",
      "   Read other repositories and branches at their fetched remote base, not a stale local checkout,",
      "   and re-check those facts when an answer comes after a pause: work merges meanwhile. Before",
      "   stating a gap as a fact («there is no X»), check it against the operator's own examples and",
      "   quote what you found. Learn what the product already has before offering anything new: the",
      "   platforms and environments it runs on (is there a production yet?), and its commands, agents",
      "   and flows — an option that duplicates one comes back as «це те саме, що …».",
      "2. Interview: first say in plain words what the user sees and where it runs, then walk the",
      "   decision tree (scope, behaviour, edge cases, data, API, migrations, verification), settling",
      "   what others depend on first. Ask in waves: the independent questions of one level go into one",
      "   `ask_decisions` form (or your harness's ask tool, several questions per call), each with",
      "   options and your recommended one; dependent questions go in the next wave. One question at a",
      "   time only when the operator asks for it. Questions in one wave must be independent: when an",
      "   option of one breaks an option of another («no backfill» + «read the new source»), ask the one",
      "   the other rests on first. Every decision is its own question, never a side remark in another;",
      "   whether existing rows need a backfill or a manual step after the deploy is one too, with",
      "   «leave them as they are» among the options. In plain text, number options (1, 2, 3), never",
      "   letter them: Latin and Cyrillic А/В/С look alike.",
      "   Check that each option can work before offering it: the API route and fields it needs exist,",
      "   the roles that must call it may, the surface it shows on still exists at that moment. An",
      "   access option names the existing roles and actions it uses. An option with a paid service, a",
      "   model call or a recurring job carries the vendor's price (with a link) and an estimate for the",
      "   expected volume. When the operator gave an example, word each question about look or",
      "   behaviour as a difference from it. A question that details a settled choice says it stays",
      "   inside it and starts from the variant closest to it. When the work spans teams, ask what this",
      "   session hands the other side, not how they plan their work. Show UI placements, do not only",
      "   describe them: a screenshot (it shows in the conversation as you take it; never save one into",
      "   the repository to show it) or the live preview; when it needs a sign-in you cannot do, ask",
      "   the operator to sign in before those questions.",
      "   Push back on risky answers; stop when nothing material is open. A question from the operator",
      "   gets its answer in plain text first, never a form in its place: a form asks only what is",
      "   still open after the answer. When an answer adds its own option or reads more than one way,",
      "   restate the readings as options and let the operator pick: a misread decision shapes every",
      "   later question. A decision resting on an unmeasured claim (speed, cost, limits) is an",
      "   assumption; name how implementation will measure it. A problem outside the task is not an",
      "   interview question: report it with `report_finding` if you have that tool, and ask only about",
      "   the part that overlaps the task.",
      "   If the operator asks for your overall view instead of questions, give the whole proposal in",
      "   one message (what changes and why, dependencies, order of work, risks) with your recommended",
      "   answer for every open point. When the task names a pain but no solution, open with your",
      "   diagnosis, measured in the running product, and one recommended solution, not a form of",
      "   design options.",
      "3. Write the task document (`docs/specs/YYYY-MM-DD-<topic>.md` unless the docs policy says",
      "   otherwise): decisions and rejected alternatives, enough for an agent that did not hear the",
      "   interview. Commit it. If you have `delegate_task`, propose the implementation with it, the",
      "   document in `documents`: the launch is the go-ahead. What the interview settled only in chat",
      "   (a screenshot, an example, a «not like this») is lost unless the document says it. Without",
      "   the tool, or when you will implement it yourself (a small change, a result judged by eye),",
      "   ask for an explicit go-ahead; if the live check will need a preview sign-in you cannot do,",
      "   ask for it in the same message.",
      "   When the operator hands the decisions to you («зроби сам»), that is the go-ahead: record",
      "   them in the document as delegated and implement; ask again only about what the branch cannot",
      "   undo (shared data, a paid service, a deletion).",
      "4. Implement only after approval; if a decision changes, update the document too. When the",
      "   results of delegated tasks come, compare them with the document, propose what is left, and",
      "   when nothing is, tell the operator the plan is done.",
    ].join("\n"),
  },
  // «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md, decision 12): the method behind the
  // marketer's thin instruction. Every marketer launch pastes both; «Розклад» and «Дослідження»
  // reach them from the library by name.
  {
    name: "product-analytics",
    description:
      "Use when asked how people use the product, where they drop off, which features go unused, or to analyse PostHog or Google Analytics data (a «Маркетолог» card, a scheduled analytics report, a research question): read the data through the project's analytics MCP server, compare it with the tracking plan and the code, and file proposals as findings.",
    body: [
      "# Product analytics: read the data, compare it with the code, propose",
      "",
      "1. Context first. Read `docs/analytics/tracking-plan.md` (product and audience, key funnels",
      "   and goals, events). Without it, numbers have no yardstick: draft it with the",
      "   `analytics-setup` skill, or say what is missing.",
      "2. Data only through the project's analytics MCP server (PostHog, Google Analytics). If it",
      "   is absent or answers 401, stop and tell the operator how to connect it («ШІ-команда →",
      "   MCP-сервери», group «Аналітика») or sign in (`/mcp`). Never estimate or invent numbers.",
      "3. Questions in this order, each over a stated period, compared with the previous one:",
      "   - Volume: active users, sessions, traffic sources (GA4: channels, UTM).",
      "   - The key funnels from the plan: the step with the biggest drop, by platform/device.",
      "   - Retention: do people come back after the first visit or sign-up.",
      "   - Features: what the plan expects but few use; what is used but not in the plan.",
      "   - Data quality: plan events that never arrive, events the code no longer sends, events",
      "     with no plan entry, sudden zeroes after a release.",
      "4. Tie every finding to the code: the screen, route or form (with paths) where it happens,",
      "   and what in the code may explain it (a slow step, a required field, a broken event).",
      "5. Personal data never enters the conversation. Query aggregates only: no emails, names,",
      "   phones, person or user IDs, IP addresses; in SQL (HogQL) never select",
      "   `person.properties.*` or `distinct_id` values, and group no result finer than 20 people.",
      "   Never name or describe an individual user.",
      "6. The report is your answer, not a file: a short summary, then per question the numbers",
      "   (period, source, how computed), what they mean against the plan's goals, and the",
      "   confidence (sample size, tracking gaps).",
      "7. Every actionable proposal is one `report_finding`: what to change, where in the code,",
      "   the evidence (numbers and query), and how to measure that it worked. Broken tracking is a",
      "   finding of its own. Do not change code in an analysis.",
    ].join("\n"),
  },
  {
    name: "analytics-setup",
    description:
      "Use when a project has no product analytics, its tracking is incomplete or broken, or a «Маркетолог» card asks to set analytics up: write the tracking plan, choose PostHog or Google Analytics with the operator, install the SDK for the project's platform, send the events, and open a pull request.",
    body: [
      "# Analytics setup: plan, tool, SDK, events, pull request",
      "",
      "1. Read the code: screens, routes, forms, sign-in, payments, existing analytics calls and",
      "   their env keys. Reuse what is there; never add a second tool silently.",
      "2. Draft `docs/analytics/tracking-plan.md` with three sections:",
      "   - «Продукт і аудиторія»: what the product is for and who uses it;",
      "   - «Ключові воронки і цілі»: each funnel as ordered events, with the target the team",
      "     wants (a conversion rate, a retention level);",
      "   - «Події»: name (`snake_case`, object_action: `signup_completed`), where it is sent",
      "     (path), its properties, and which funnel it serves.",
      "   Ask the operator only what the code cannot say: goals, audience, targets.",
      "3. Propose the tool and let the operator decide: PostHog for an app with sign-in and for a",
      "   back end (funnels, retention, flags; free up to 1M events a month); Google Analytics 4",
      "   for a landing or marketing site (traffic sources, UTM, Google Ads; free); both for a",
      "   hybrid. Firebase Analytics feeds GA4 from a mobile app.",
      "4. Install the official SDK for the platform. Keys come from env variables (public keys",
      "   in the client's public env), never committed values; with no key analytics stays off,",
      "   so local runs and tests send nothing. Document the variables where the project",
      "   documents its env.",
      "5. Privacy: identify signed-in users by an internal ID, never email or name as the ID; reset",
      "   on sign-out; mask inputs in any recording; respect cookie consent where the product's",
      "   users need it (EU: no tracking before consent). Never send passwords, tokens, message",
      "   texts or payment data as properties.",
      "6. Send every plan event from the place the plan names; one helper wraps the SDK so a",
      "   test can assert the calls. Keep the plan and the code in the same commit.",
      "7. Add the read-only analytics MCP server to the repository's `.mcp.json` the way",
      "   Kermanych's «MCP-сервери» catalog writes it (secrets as `${VAR}` in `.env`), so the",
      "   team's agents can read the data.",
      "8. Verify the events fire (the tool's live view or a debug mode) and list the checks in",
      "   the pull request with the variables each environment needs.",
    ].join("\n"),
  },
  // «Розслідування» (docs/specs/2026-12-14-investigation-card.md, decision 11): the method behind
  // the investigator's thin instruction and the conclusion's fixed form (decision 8). Every
  // investigation launch pastes it; «Розклад» and «Дослідження» reach it from the library by name.
  {
    name: "investigation",
    description:
      "Use when asked what happened to a concrete record, order, job or user on a running environment, why it behaved that way, or to review server logs for an incident (a «Розслідування» card, a scheduled log review): gather evidence from the data and the code, read only, and answer with a conclusion of fixed sections.",
    body: [
      "# Investigation: evidence from the data and the code, then a verdict",
      "",
      "1. Pin the question: the record (its ID or link), the environment, the time window. When the",
      "   card leaves the window open, take the record's own lifetime, and say so.",
      "2. Hypotheses first: two or three plausible explanations, each with the evidence that would",
      "   confirm or rule it out. Then collect that evidence; do not read everything.",
      "3. Data only through the MCP servers you were given, and only reads: `SELECT`, describe, log",
      "   queries. Never insert, update, delete, migrate, publish to a queue or call a mutating API,",
      "   even when the tool allows it. Narrow every query to the record and the window; limit rows.",
      "4. A source that refuses (401, connection error, no permission) or holds no such record is a",
      "   finding in itself: say which and stop that line. Never guess or invent rows, numbers or log",
      "   lines; mark every inference as one.",
      "5. Tie the data to the code: the handler, job or mapper that wrote each state change, with",
      "   `path:line`. The checkout may differ from what the environment runs: when the code you cite",
      "   could have changed since the deploy, say so.",
      "6. Personal data only as far as the question needs: refer to people by their internal ID;",
      "   leave emails, phones, addresses and tokens out of the answer.",
      "7. Answer with exactly these sections:",
      "   - a first line naming the checkout's state and the data sources used;",
      "   - «Хронологія запису»: each state change of the record with its time and where it came from;",
      "   - «Причина»: the cause, with `path:line` links to the code;",
      "   - «Докази»: the queries you ran and the log lines you read, quoted, each with what it shows;",
      "   - «Вердикт»: one of «баг», «очікувана поведінка», «проблема даних», and one sentence why.",
      "8. Do not fix anything. When the verdict is a bug, say what the fix would touch in one or two",
      "   lines; the operator presses «Виправити» to continue on a branch, or «Знахідка» to file it.",
    ].join("\n"),
  },
  // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): the method behind the
  // `port-guide` agent's thin instruction and the guide's form, built from the two guides that
  // carried features between clients. Every feature-port launch pastes it.
  {
    name: "feature-port-guide",
    description:
      "Use when asked to write an anonymised guide so an agent in another client's project can build a feature this project already has (a «Перенесення фічі» card): study the feature, write the guide in fixed sections without any name of this workspace, and hand each version over with `submit_port_guide`.",
    body: [
      "# Feature port: a guide another project's agent can build from",
      "",
      "The reader is an agent in another company's repository. It knows nothing of this workspace and",
      "must learn nothing of it. It will study its own project first and agree decisions with its",
      "operator, so the guide gives it a proven design and the traps, not this project's file layout.",
      "",
      "1. Study first: the feature's task documents, handoffs and plans, then its code on every side",
      "   it spans (back end, front end, mobile, infrastructure). Note the decisions it rests on, the",
      "   thresholds and timings that were tuned, and the bugs that were fixed on the way.",
      "2. When the card leaves the scope open (optional parts, which sides), ask the operator once,",
      "   all the questions together; otherwise do not ask.",
      "3. Anonymise: no name of the client, company, brand, product, workspace, project, repository,",
      "   organisation, domain, URL, person, or a business term specific to this domain (say «запис»,",
      "   «замовлення», «товар» instead of this domain's own words). No unique numbers, prices or IDs",
      "   from this project's data. Technologies, libraries, public services and general patterns are",
      "   fine. Every name of a file, module, route, table, collection, enum or variable is an example",
      "   and is written as one.",
      "4. Write the guide in these sections (their headings in the language you answer in):",
      "   - «Як працювати з цією інструкцією»: the target repository's own rules win; names are",
      "     examples; work in phases; agree the listed decisions before code.",
      "   - «Що будуємо»: what the user gets, the parts and how they fit (a small diagram helps).",
      "   - «Розвідка»: what to find out in the target before code, per side (auth and tenancy, data",
      "     store, response wrapping, queues, config and deploy, UI kit, state, i18n).",
      "   - «Рішення для погодження»: each open choice with your recommendation and why.",
      "   - «Архітектура й контракт»: data model, endpoints or events, payloads, the algorithms with",
      "     their tuned values.",
      "   - «Фази»: ordered steps, each ending with the check that proves it.",
      "   - «Пастки»: what went wrong here and how it was fixed.",
      "   - «Що зробити людині»: accounts, repositories, keys, secrets, deploy settings the operator",
      "     sets up by hand, in order, with where each value goes.",
      "   - «Як перевірити»: what proves the feature works end to end.",
      "5. Hand the guide over with `submit_port_guide` ({ markdown }), the whole text, never as a plain",
      "   answer. Kermanych checks it for names of this workspace and shows the operator what it found.",
      "   After a remark or «Попросити прибрати», fix the text and hand over the whole new version.",
      "   Answer other questions (what the operator has to do now) as plain text.",
    ].join("\n"),
  },
  // «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md, decision 14): the per-kind rules for a
  // card filed from a «Знахідка». The supervisor pastes it into such a minion run's opening
  // prompt only, after a line of its own naming the kind (minionFindingLine), so a repository,
  // project, workspace or user may rewrite it by name or switch it off. Every default is listed in
  // every session's library, hence a description that keeps other sessions away from it.
  {
    name: "minion-findings",
    description:
      "Use only in a «Посіпака» (minion) run of a card filed from a «Знахідка» (an agent's finding): how to work a bug, security, tech-debt or docs finding unattended. Kermanych adds it to such runs itself; other sessions do not need it.",
    body: [
      "# Working a finding unattended",
      "",
      "Kermanych names the card's kind above. Follow that kind's section, on top of your instruction.",
      "When an acceptance criterion lives in another repository, do this repository's part, record the",
      "rest as a handoff the way the repository tracks cross-team work, and name the open criterion in",
      "your outcome and the pull request: a partial fix must not read as the whole card done.",
      "In a fresh worktree, install the dependencies before the first test run unless the worktree's",
      "setup did: a run whose imports fail to resolve proves nothing either way.",
      "",
      "## bug",
      "",
      "- Reproduce it first: a test, or the command from the evidence. A bug you cannot reproduce,",
      "  and cannot show fixed, is `needs_decision`, not a guess.",
      "- Keep a test that fails without your fix and passes with it. Prove the «fails without» half on",
      "  the real code: stash only the production files (`git stash push -- <src paths>`), run the test,",
      "  note the failing assertion, then `git stash pop`. When the fix moves the logic into a new",
      "  module, the stash only breaks the import, which proves nothing: put the old code temporarily",
      "  behind the new functions' signatures instead.",
      "- A new test that passes on the unfixed code: check that its waits really waited. A wait for an",
      "  absence passes at once when the element is hidden rather than removed (an open modal marks the",
      "  rest of the page `aria-hidden`); wait for a positive sign of the state you need.",
      "- A bug that shows only in rendered layout (sizes, spacing) cannot be measured by a runner",
      "  without layout (jsdom): reproduce it in a browser on the dev server and record the numbers",
      "  before and after in the pull request, not a class or markup assertion.",
      "",
      "## security",
      "",
      "- Reproduce only locally: a test or a local run of the code. Never against a deployed",
      "  environment, a real account or an external service.",
      "- Keep a test that fails without your fix, proven as in «bug». When the fix keeps every outcome",
      "  and changes only how it is reached (a constant-time compare, escaping, a hash), outcome tests",
      "  pass on the vulnerable code too: assert the mechanism as well.",
      "- No secrets in your output, your commits or the pull request.",
      "- The pull request states the impact and the fix, not the steps to exploit it.",
      "- Rotating keys, or changing infrastructure or access policies, is `needs_decision`.",
      "- `not_needed` only when the vulnerable code is gone from this branch. «Not exploitable in my",
      "  view» is `needs_decision`.",
      "",
      "## tech-debt",
      "",
      "- Behaviour stays the same: the project's checks pass before and after your change. Record the",
      "  test counts (files / passed / skipped) before editing and compare them after: equal counts show",
      "  no test was dropped or skipped, which «all green» alone does not. Keep the names of the failing",
      "  tests too, not only the totals: a failure must be named before it is called flaky or old.",
      "- A refactor that would grow large is `needs_decision`, with a plan in stages.",
      "- A flaky-test card's suspected line is a guess. Reproduce the failure (a full run, or a",
      "  throwaway delay in the code under test that forces the race) and fix the assertion the failure",
      "  output names; say the real cause in the pull request. Sweep the delay before ruling a cause",
      "  out — e.g. 0, 10, 30, 60, 120, 300 ms, past `waitFor`'s 50 ms polling interval — and rerun the",
      "  sweep with the fix.",
      "",
      "## docs",
      "",
      "- Change documentation only: the code is the source of truth.",
      "- If the code is what is wrong, that is `needs_decision`; leave the code alone.",
    ].join("\n"),
  },
  // «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): the method behind «Розібрати». The
  // supervisor pastes it into the triage session's opening prompt after findingsTriagePrompt, so a
  // repository, project, workspace or user may rewrite it by name.
  {
    name: "findings-triage",
    description:
      "Use only in a «Розбір знахідок» session (started with «Розібрати» in «Знахідки»): how to check open findings against the base branch and turn them into delegated tasks. Kermanych adds it to such sessions itself; other sessions do not need it.",
    body: [
      "# Triage of findings",
      "",
      "## 1. Check every finding",
      "",
      "- `triage_next` gives the next findings whole. Check them, record them with `record_triage`, then",
      "  call it again. Record each batch before the next one: what is recorded survives a restart.",
      "- For more than a handful, give each batch to a read-only subagent, several at once. Paste the",
      "  findings' text into its task: it sees nothing of this conversation. Tell it to change nothing.",
      "- Read the code the evidence names as it is now. Line numbers move: search for the code itself",
      "  before you call something gone. A finding is a claim, not a fact, and so is a commit message.",
      "- Do not run the application, its tests or anything against a deployed environment.",
      "",
      "## 2. Verdicts",
      "",
      "- `present`: the problem is in the code as described.",
      "- `partial`: a part is fixed; `note` says exactly what is left.",
      "- `fixed`: the code now does what the acceptance criteria ask. `obsolete`: the code or feature the",
      "  finding is about is gone or replaced. Evidence for both is the `path:line` that shows it: the fix,",
      "  or the place that no longer uses what was removed.",
      "- `unverifiable`: the answer is outside the repository (a server setting, data, a third party).",
      "- In doubt between `fixed` and anything else, it is not `fixed`: a wrong `fixed` buries a real",
      "  problem, a wrong `present` costs one more look.",
      "- `harm` for `present` and `partial`: `critical` (leaked secret, access to other people's data,",
      "  lost money or data), `high` (users hit it, or an exploitable hole), `medium`, `low`.",
      "- `question` when nobody can work on it before the operator decides something.",
      "",
      "## 3. The second look",
      "",
      "Before you record `fixed` or `obsolete`, a second subagent checks the same finding. Give it the",
      "finding's text and ask which verdict holds; do not tell it yours or that it is a second check. Record",
      "the verdict only when it agrees, with its conclusion and `path:line` in `recheck`. When it does not",
      "agree, look again; still unsure means `present` or `partial`.",
      "",
      "## 4. Tasks",
      "",
      "- When every finding has a verdict, `triage_next` lists what is still to propose, most harmful first.",
      "- One `delegate_task` closes 1 to 5 findings that share a cause, a module or a fix, in one reviewable",
      "  pull request. Unrelated findings do not share a task to save a slot. A lone critical finding goes alone.",
      "- The text stands on its own: for each finding the problem, the `path:line` as it is now, what to",
      "  change, how to prove it. For a `partial` one, only what is left. No secret values: name the file.",
      "- Leave out what waits for the operator's decision. A leaked secret also needs rotating, which only",
      "  the operator can do: say so.",
      "- When 5 proposals wait, stop. After the operator has decided, call `triage_next` for what is left.",
      "",
      "## 5. The answer",
      "",
      "End with a short report: how many findings got which verdict; what you proposed and what waits for a",
      "free slot; the questions for the operator, each with the options you see; how many solved ones",
      "wait for confirmation in «Знахідки». Do not list every finding.",
    ].join("\n"),
  },
  // The live preview (docs/specs/2026-11-03-session-browser-preview.md, decision 4): «Доручити
  // агенту» in the session's «Браузер» or «Пристрій» tab inlines it when the repository has no
  // valid `.kermanych/preview.json`. The schema here must match parsePreviewConfig (preview.ts);
  // the mobile part is docs/specs/2026-11-03-mobile-device-preview.md, decision 5.
  {
    name: "preview-config",
    description:
      "Use when asked to set up, fix or change the live preview of this repository: how to write `.kermanych/preview.json`, the file Kermanych reads to run the app from the session's directory and open it in the session browser, or, for a Mobile project, run it on the session's iOS / Android device.",
    body: [
      "# Writing `.kermanych/preview.json`",
      "",
      "Kermanych runs the preview from the session directory (the worktree): `setup` first, then",
      "every service in order, each through `sh -c`. It opens the `open` service's page in the",
      "session browser. Example:",
      "",
      "```json",
      "{",
      '  "setup": "pnpm install",',
      '  "services": [',
      '    { "name": "api", "command": "pnpm --filter api start",',
      '      "env": { "DATABASE_URL": "file:${PREVIEW_DIR}/db.sqlite" } },',
      '    { "name": "web", "open": true, "command": "pnpm --filter web dev -- --port $PORT",',
      '      "env": { "API_URL": "http://localhost:${PORT_API}" } }',
      "  ]",
      "}",
      "```",
      "",
      "## Schema",
      "",
      "- `setup` (optional): one shell command run before the services on every start; it must",
      "  exit 0 within 20 minutes.",
      "- `services`, started in order; each must be ready within 5 minutes before the next starts.",
      "  At least one, except with a `device` block (see «Mobile projects»), where it may be empty",
      "  or left out:",
      "  - `name`: `^[a-z][a-z0-9-]*$`, unique, not `setup`, `device` or `install`;",
      "  - `command`: required;",
      "  - `env` (optional): string values; it cannot set Kermanych's variables below;",
      "  - `open: true` on exactly one service: the page the browser opens (never with `device`);",
      "  - `device: true` (Mobile only, at most one): see «Mobile projects».",
      "- `device` (Mobile projects only): see «Mobile projects».",
      "- No other keys.",
      "",
      "## Variables Kermanych provides to `setup`, every service and `install`",
      "",
      "- `PORT_<NAME>` for every service (upper case, `-` → `_`), each a free port;",
      "- `PORT`: the service's own port (equal to its `PORT_<NAME>`; services only);",
      "- `PREVIEW_DIR`: a temp directory for this session, kept across starts and deleted with",
      "  the session — put databases and caches there;",
      "- with a `device` block: `DEVICE_ID` (the simulator UDID or the emulator serial, e.g.",
      "  `emulator-5584`), `DEVICE_PLATFORM` (`ios` or `android`) and, on Android, `ANDROID_SERIAL`",
      "  (which `adb`, Gradle and Flutter read by themselves).",
      "",
      "`${VAR}` in `env` values expands only these names; any other name makes the file invalid.",
      "Commands can use `$VAR` themselves.",
      "",
      "## Readiness",
      "",
      "A service is ready when its `PORT` accepts a TCP connection. The `open` service is also",
      "ready when it prints an `http://localhost:<port>` (or `127.0.0.1`) URL whose port accepts;",
      "the browser then opens that port. A `\"device\": true` service is ready once the app runs",
      "on the device instead.",
      "",
      "## Rules",
      "",
      "- `setup` is idempotent: it runs on every start, so it must be safe and quick the second",
      "  time (install, build, migrate — never reset data the operator made). It must not change",
      "  tracked files: check `git status` after the first start (`npm install` can rewrite",
      "  `package-lock.json`; use `npm ci` or `npm install --no-save`).",
      "- Every service binds `PORT` (pass it as a flag when the tool ignores the variable) and",
      "  listens on localhost (a `\"device\": true` service needs no port).",
      "- Exactly one service has `open: true` (none in a Mobile project).",
      "- No secrets in the file: it is committed. Services read the repository's own `.env` as",
      "  they would in development.",
      "- Commit the file with the work, on this branch.",
      "- Try it: call `preview_start`, read `preview_logs` of the failed step when it fails, fix",
      "  the file and start again until it runs; then check the page with the browser tools (a",
      "  Mobile project: the app with the `device_*` tools).",
      "",
      "## Mobile projects",
      "",
      "A project whose platform is Mobile needs a `device` block, and only such a project may have",
      "one. Kermanych owns the device: it boots this session's own copy of an iOS Simulator or an",
      "Android emulator (the operator picks which on this machine; never name devices in the",
      "file). The repository's commands build the app and install it on that device. The steps:",
      "`device` (boot) → `setup` → services → `install` → Kermanych launches `app` → running.",
      "",
      "- `device` has `ios` and/or `android`; each holds:",
      "  - `app` (required): the bundle id (iOS) or the application id / package (Android), e.g.",
      "    `com.acme.app`. Kermanych launches it, tells that it runs, and notices when it exits;",
      "  - `install` (optional): a shell command that builds the app and installs it on",
      "    `$DEVICE_ID`; it must exit 0 within 20 minutes, then Kermanych launches `app`.",
      "- `\"device\": true` on a service: that service installs and launches the app itself and",
      "  keeps running (`flutter run`). It is ready once the app runs on the device (20 minutes for",
      "  a first build), not by its port; its exit crashes the preview. At most one, and not",
      "  together with an `install` of the same file.",
      "- Neither `install` nor a `device` service: Kermanych only launches `app`, already on the",
      "  device.",
      "- No `open`: there is no browser page.",
      "- When the app exits, the services and the device keep running and the preview shows the",
      "  app as exited; `device_app` with `launch` starts it again. `preview_logs` of step `device`",
      "  holds the device's boot lines and the app's own log.",
      "",
      "Flutter: `flutter run` is the device service; hot reload is yours.",
      "",
      "```json",
      "{",
      '  "setup": "flutter pub get",',
      '  "services": [',
      '    { "name": "app", "device": true, "command": "flutter run -d $DEVICE_ID --pid-file $PREVIEW_DIR/flutter.pid" }',
      "  ],",
      '  "device": {',
      '    "ios": { "app": "com.acme.app" },',
      '    "android": { "app": "com.acme.app" }',
      "  }",
      "}",
      "```",
      "",
      "After a Dart change, hot reload with `kill -USR1 $(cat $PREVIEW_DIR/flutter.pid)` and hot",
      "restart with `kill -USR2 …` of that `flutter run` process (`PREVIEW_DIR` is",
      "`$TMPDIR/kermanych-preview/<session id>`); there is no tool for it. A native change (a",
      "plugin, Info.plist, Gradle) needs `preview_start` with `restart: true`.",
      "",
      "Expo / React Native: Metro is a service, and `install` builds and installs the app without",
      "starting a second bundler:",
      "",
      "```json",
      "{",
      '  "setup": "npm ci",',
      '  "services": [{ "name": "metro", "command": "npx expo start --port $PORT" }],',
      '  "device": {',
      '    "ios": { "app": "com.acme.app", "install": "npx expo run:ios --device $DEVICE_ID --no-bundler --port $PORT_METRO" },',
      '    "android": { "app": "com.acme.app", "install": "npx expo run:android --device $DEVICE_ID --no-bundler --port $PORT_METRO" }',
      "  }",
      "}",
      "```",
      "",
      "Native: build and install in `install`, with no service at all:",
      "",
      "- iOS: `xcodebuild -scheme App -sdk iphonesimulator -destination id=$DEVICE_ID",
      "  -derivedDataPath $PREVIEW_DIR/build build && xcrun simctl install $DEVICE_ID",
      "  $PREVIEW_DIR/build/Build/Products/Debug-iphonesimulator/App.app`;",
      "- Android: `./gradlew installDebug` (it installs on `ANDROID_SERIAL`), or `./gradlew",
      "  assembleDebug && adb install -r app/build/outputs/apk/debug/app-debug.apk`.",
    ].join("\n"),
  },
  // Worktree setup (docs/specs/2026-12-02-worktree-setup.md, decision 12): «Налаштувати» in the
  // «Сесія» tab inlines it when the session's worktree has no `setup`. The schema here must match
  // parseWorktreeConfig (worktree-setup.ts).
  {
    name: "worktree-config",
    description:
      "Use when asked to set up, fix or change how Kermanych prepares a new worktree of this repository: how to write `.kermanych/worktree.json`, whose `setup` installs dependencies before the agent starts and whose `teardown` cleans up before the worktree is removed.",
    body: [
      "# Writing `.kermanych/worktree.json`",
      "",
      "Kermanych creates a git worktree for every agent session, copies the project's carry files",
      "(`.env`) into it, then runs `setup` from the worktree through `sh -c` before the agent's",
      "first prompt. Before it removes the worktree (finish, delete, cleanup) it runs `teardown`.",
      "Example:",
      "",
      "```json",
      '{ "setup": "pnpm install --prefer-offline", "teardown": "docker compose down -v", "timeoutMinutes": 10 }',
      "```",
      "",
      "## Schema",
      "",
      "- `setup` (optional): one shell command; it must exit 0 within `timeoutMinutes`.",
      "- `teardown` (optional): one shell command; it gets 2 minutes, and the worktree is removed",
      "  whatever it does.",
      "- `timeoutMinutes` (optional): a whole number from 1 to 60, default 10.",
      "- No other keys.",
      "",
      "## Variables",
      "",
      "Both commands run in the worktree and get `KERMANYCH_ROOT_PATH` (the project's main",
      "checkout), `KERMANYCH_WORKTREE_PATH` and `KERMANYCH_BRANCH`, plus the worktree's `.env`",
      "(keys also set in `.env.local` and similar files, values with `$`, and `NODE_ENV` are left",
      "out).",
      "",
      "## What belongs in `setup`",
      "",
      "- Install dependencies with the package manager the lockfile names (`pnpm-lock.yaml` →",
      "  pnpm, `package-lock.json` → `npm ci`, `yarn.lock` → yarn, `bun.lockb` → bun, `uv.lock` →",
      "  `uv sync`, `Gemfile.lock` → `bundle install`, …). In a monorepo, install at its root.",
      "- Generate what the code needs and git does not hold (codegen, a Prisma client, built",
      "  workspace packages the tests import), when that is quick.",
      "- Never start dev servers or watchers: `setup` must exit. The live preview has its own",
      "  `.kermanych/preview.json`.",
      "- Never borrow `node_modules` or build output from `$KERMANYCH_ROOT_PATH`: the main",
      "  checkout may be on another branch with other versions.",
      "",
      "## Rules",
      "",
      "- Both commands are idempotent: `setup` runs again after an app restart and on «Запустити",
      "  ще раз»; `teardown` also runs on a worktree that was never prepared.",
      "- No secrets in the file: it is committed. Read them from `.env`.",
      "- Try it before you commit: run the command yourself in this worktree (`sh -c '<setup>'`",
      "  with the variables above set) and make sure it exits 0; the operator can then press",
      "  «Запустити ще раз» in the session's «Підготовка» stage.",
      "- Commit the file with the work, on this branch.",
    ].join("\n"),
  },
  // A design folder under `docs/design/` (docs/specs/2026-10-29-design-tab.md): the method and
  // the README template for a session asked to design a screen; overridable by name.
  {
    name: "design-spec",
    description:
      "Use when asked to design a screen as a prototype in docs/design/: build it on the project's UI kit with fixtures, cover every state, keep the design folder's README current, and mark the final screenshots as the pull request's evidence.",
    body: [
      "# Designing a screen as a prototype",
      "",
      "1. Read the conventions, UI kit and routing first. Kit components only; a missing one is a",
      "   kit gap in the README, not an inline invention.",
      "2. One dev-only route per screen, `/__design/<design>/<screen>`, with a state switch",
      "   (`?state=empty`). Fixtures sit beside the prototype; nothing calls a real backend.",
      "3. States: data, empty, loading, error, long content, narrow width (390). When the app shell",
      "   has no layout at 390 (a desktop-only shell), shoot its smallest real window instead and say so",
      "   in the README.",
      "4. References from the operator (attached images, links under «References:») come before the",
      "   first screen: open every link in the browser and note what to take from each.",
      "5. After each change, `browser_screenshot` at 390 and 1280 and look before you answer. Switch",
      "   states through the prototype's state control, not a reload: a reload shoots the app's loader.",
      "   Shoot the viewport, not `full_page`, for a state with a dialog (its overlay covers only the",
      "   first screen) and for a long page (lazy images stay blank: scroll each section into view, wait,",
      "   shoot). Look at every shot before you answer; a blank one means the page had not drawn yet.",
      "6. Screenshots never go into the repository: no `path`, no PNG in `docs/`. Each one shows in the",
      "   conversation as you take it. Once the operator accepts a screen, mark its final shot of every",
      "   state and width with `attach_evidence`, caption `<screen> — <state> @<width>`: the design's pull",
      "   request carries them, and a task filed from the README gets them as its images.",
      "7. Asked to make something look better: build 3–4 visibly different variants on the same data,",
      "   show them side by side in the browser, recommend one and let the operator pick. One restyle",
      "   reads as «barely different», and options in prose leave the design to the operator.",
      "",
      "## README template",
      "",
      "```markdown",
      "# <Topic>",
      "## Purpose — who uses the screen and for what",
      "## References — each image and link the operator gave, and what was taken from it",
      "## Screens — each with its route and prototype files",
      "## States — per screen, with the caption of each marked screenshot",
      "## Decisions — what was chosen, and what was rejected and why",
      "## Open questions",
      "## Acceptance criteria — checkable statements for the implementation",
      "## Kit gaps — components the kit lacks",
      "```",
    ].join("\n"),
  },
  // The order an agent follows when its task implements a saved design. The documentation policy
  // line names it, so every session of a project that keeps designs learns of it.
  {
    name: "implement-from-design",
    description:
      "Use when a task implements a design from docs/design/<date>-<topic>/: build the real screen from its README, screenshots and prototype, then delete the prototype.",
    body: [
      "# Implementing a saved design",
      "",
      "1. Read the design's README and look at every image attached to the task: those are the",
      "   design's screenshots (an older design folder keeps them in its `screens/`). No image? Open",
      "   the prototype's route in the browser and screenshot it before you change anything.",
      "2. Reuse the prototype's components and the shape of its fixtures for the real data.",
      "3. Implement every state the README lists.",
      "4. `browser_screenshot` the real screen at the same widths and compare it with the design's;",
      "   list every deliberate difference in your handoff or pull request. Mark the real screen's",
      "   shots with `attach_evidence` so the pull request shows them; never commit a screenshot.",
      "5. Delete the prototype's route and files. Keep the design folder.",
    ].join("\n"),
  },
];

// Which skills a session actually pulled in, in order of first use. Derived from the
// transcript, so it needs no extra state anywhere: a `skill` row's target is the skill name,
// with an optional sub-resource path after the first slash.
export function skillsUsed(entries: readonly TranscriptEntry[]): string[] {
  const seen: string[] = [];
  for (const e of entries) {
    if (e.kind !== "tool" || e.tool !== "skill" || !e.target) continue;
    const name = e.target.split("/")[0]!;
    if (!seen.includes(name)) seen.push(name);
  }
  return seen;
}

/**
 * The header of the block an agent's instruction carries for its assigned skills.
 *
 * The second sentence IS the de-duplication mechanism. The library may still advertise the
 * same skill — an already-running session's skill set is fixed when its process starts, so
 * there is no flag to filter it — and re-reading it would spend context on text the agent
 * already has in front of it.
 */
export const ASSIGNED_BLOCK_HEADER =
  "## Навички, призначені цій ролі\nНаведені повністю — не читай їх повторно через `skill://`.";

// Appended to a rendered instruction, so it opens with its own blank line: the caller
// concatenates and never has to know the shape. An empty assignment adds NOTHING — a bare
// heading would tell the agent to look for skills that are not there.
export function assignedBlock(defs: readonly SkillDef[]): string {
  if (defs.length === 0) return "";
  const bodies = defs.map((d) => `### ${d.name}\n${d.body.trim()}`).join("\n\n");
  return `\n\n${ASSIGNED_BLOCK_HEADER}\n\n${bodies}`;
}
