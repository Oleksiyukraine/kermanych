// apps/api/src/git-host/pr-tools.ts
// The session's host tools (docs/specs/2026-12-07-git-providers.md, decision 3): `open_pull_request`,
// `edit_pull_request`, `reply_to_review_comment` and `read_ci_log` on the session's `kermanych` MCP
// server (browser/browser-mcp.service.ts), so every harness gets them. Every host action of an agent
// goes through them, for every provider, GitHub included: the api calls the host's API with the
// project's `GIT_TOKEN`, and the agent needs neither `gh`/`glab`/curl nor the token for anything but
// `git push`/`git fetch`. Like the outcome tool, a description is the agent's instruction for the
// call. Results are plain text; a refusal is an `isError` result whose sentence never holds the token.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  GIT_PROVIDER_NAMES,
  PR_LOOP_MARKER,
  PR_TOOL_CI_LOG,
  PR_TOOL_EDIT,
  PR_TOOL_OPEN,
  PR_TOOL_REPLY,
  minionPrTitle,
  type GitProvider,
  type PrLoopComment,
  type PullRef,
  type RepoRef,
  type Session,
} from "@kermanych/core";
import type { RegistryService } from "../registry/registry.service";
import type { PrSource, SessionPrRepo } from "../supervisor/supervisor.service";
import { createGitHost } from "./index";
import { GitHostHttpError, GitHostRefusal, hostFailure, type GitHost, type HostPull } from "./git-host";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/**
 * What the tools need of the supervisor: the session's repositories, where each one's pull request
 * lives, whether a branch reached `origin`, and the one write that records an opened PR on the
 * session. SupervisorService implements it and hands itself over (BrowserMcpService.usePrTools).
 */
export interface PrToolsPort {
  prRepos(s: Session): SessionPrRepo[];
  prSource(r: { prUrl?: string; repoPath: string; projectId: string }): Promise<PrSource>;
  sessionPulls(s: Session, base: string, pulls: HostPull[]): HostPull[];
  branchPushed(dir: string, branch: string): Promise<boolean>;
  recordPullRequest(sessionId: string, projectId: string, url: string): void;
}

export const PR_TOOL_NAMES: ReadonlySet<string> = new Set([PR_TOOL_OPEN, PR_TOOL_EDIT, PR_TOOL_REPLY, PR_TOOL_CI_LOG]);

const REPOSITORY = {
  type: "string",
  description:
    "Only in a task that spans several repositories: the name of the repository (as the task lists it) the call is about. Leave it out for the session's own repository.",
};

export const PR_TOOLS = [
  {
    name: PR_TOOL_OPEN,
    description:
      "Open the pull request (a GitLab merge request) of this session's branch on the project's Git host — GitHub, GitLab or Bitbucket — with the project's token. " +
      "Push the branch to `origin` first: the tool refuses while `origin` does not have it. " +
      "This is the only way to open it: never `gh`, `glab`, curl or the host's web API. " +
      "Returns the pull request's URL; reply with it. When the branch already has an open pull request, returns that one's URL instead of opening a second.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The title, as the repository's PR conventions say." },
        body: { type: "string", description: "The description in Markdown, as the repository's PR conventions say." },
        base: { type: "string", description: "The branch to merge into. Leave it out for the base Kermanych knows for this repository." },
        draft: { type: "boolean", description: "Open it as a draft. Only when you were asked for a draft." },
        repository: REPOSITORY,
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
  },
  {
    name: PR_TOOL_EDIT,
    description:
      "Change the title or the description of a pull request on the project's Git host, e.g. to add a `## Related pull requests` section. " +
      "By default it is this session's pull request in the repository; pass `number` for another one of the same repository. " +
      "`body` replaces the whole description. Never `gh`, `glab` or curl for it. Returns the pull request's URL.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The new title; leave it out to keep the current one." },
        body: { type: "string", description: "The new description, whole, in Markdown; leave it out to keep the current one." },
        number: { type: "integer", minimum: 1, description: "The pull request's number. Leave it out for this session's own." },
        repository: REPOSITORY,
      },
      additionalProperties: false,
    },
  },
  {
    name: PR_TOOL_REPLY,
    description:
      "Answer a review comment of this session's pull request where it was left: in its thread for an inline comment, else as a comment on the pull request. " +
      "`comment` is the key Kermanych's message prints in the comment's heading, e.g. `inline:123`. " +
      "Kermanych marks the reply as yours itself. Never `gh`, `glab` or curl for it. Returns the reply's URL.",
    inputSchema: {
      type: "object",
      properties: {
        comment: { type: "string", description: "The comment's key: `inline:<id>`, `review:<id>` or `conversation:<id>`." },
        body: { type: "string", description: "Your answer in Markdown: what you changed (with the commit sha) or why you did not." },
        repository: REPOSITORY,
      },
      required: ["comment", "body"],
      additionalProperties: false,
    },
  },
  {
    name: PR_TOOL_CI_LOG,
    description:
      "Read the log of a failed CI check of this session's pull request: the tail of a GitHub Actions job, a GitLab job trace or a Bitbucket Pipelines step. " +
      "`check` is the id Kermanych's message lists beside the check. A check of an external CI keeps no log on the host: then the tool returns its link.",
    inputSchema: {
      type: "object",
      properties: {
        check: { type: "string", description: "The check's id, as Kermanych's message lists it." },
        repository: REPOSITORY,
      },
      required: ["check"],
      additionalProperties: false,
    },
  },
];

// The machine's own `gh` login, for a GitHub project without GIT_TOKEN: what such projects relied on
// before the tools existed. Short timeout; the output is never logged. "" when `gh` is missing, not
// signed in, or slow.
export async function ghAuthToken(): Promise<string> {
  try {
    return (await promisify(execFile)("gh", ["auth", "token"], { timeout: 5_000 })).stdout.trim();
  } catch {
    return "";
  }
}

export type PrToolsDeps = { registry: RegistryService; port: PrToolsPort; ghToken: () => Promise<string> };

class Refused extends Error {}

function text(t: string): ToolResult {
  return { content: [{ type: "text", text: t }] };
}

function refused(t: string): ToolResult {
  return { content: [{ type: "text", text: t }], isError: true };
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

// A failed host request in the agent's words. GitHostRefusal is the adapter's own sentence; the
// rest follow hostFailure. An adapter's message never holds the token.
function failure(err: unknown, provider: GitProvider, repo: RepoRef | null): string {
  if (err instanceof Refused || err instanceof GitHostRefusal) return err.message;
  const name = GIT_PROVIDER_NAMES[provider];
  const msg = (err as Error)?.message ?? String(err);
  switch (hostFailure(err)) {
    case "no_access": {
      const status = err instanceof GitHostHttpError ? ` (${err.status})` : "";
      return `${name} refused the request${status}: the project's Git token cannot do this on ${repo?.path ?? "this repository"}. Check the token and its permissions in the project's settings → Git.`;
    }
    case "rate_limited":
      return `${name}'s API rate limit for this token is spent. Try again later.`;
    case "offline":
      return `${name} unreachable: ${msg}`;
    default:
      return `${name} answered with an error: ${msg}`;
  }
}

type Target = { s: Session; r: SessionPrRepo; provider: GitProvider; host: GitHost; remote: RepoRef | null; stored: PullRef | null };

// The repository a call is about: `repository` by name, else the session's own.
function repoOf(port: PrToolsPort, s: Session, name: string): SessionPrRepo {
  const repos = port.prRepos(s);
  if (!repos.length) throw new Refused("This session's project has no repository on this machine.");
  const r = name ? (repos.find((x) => x.name === name) ?? repos.find((x) => x.name.toLowerCase() === name.toLowerCase())) : repos.find((x) => !x.linked);
  if (!r) throw new Refused(`This task has no repository named «${name}». Its repositories: ${repos.map((x) => `«${x.name}»`).join(", ")}.`);
  return r;
}

async function targetOf(deps: PrToolsDeps, sessionId: string, args: Record<string, unknown>): Promise<Target> {
  const s = deps.registry.listSessions().find((x) => x.id === sessionId);
  if (!s) throw new Refused("This session no longer exists.");
  if (s.kind !== "agent") throw new Refused(`The pull-request tools are only for agent sessions (this is a ${s.kind}).`);
  const r = repoOf(deps.port, s, str(args.repository));
  const src = await deps.port.prSource(r);
  if (!src.provider || !src.host)
    throw new Refused(`Kermanych does not know which Git host «${r.name}» is on: set its Git provider in the project's settings → Git.`);
  let host = src.host;
  if (!src.token) {
    // A GitHub project that relied on the machine's `gh` login keeps working; the loop does not.
    const fallback = src.provider === "github" ? await deps.ghToken() : "";
    if (!fallback) throw new Refused(`«${r.name}» has no Git token: set GIT_TOKEN in the project's settings → Git.`);
    host = createGitHost(src.provider, src.host.host, fallback);
  }
  return { s, r, provider: src.provider, host, remote: src.remote, stored: src.stored };
}

function remoteOf(t: Target): RepoRef {
  if (!t.remote) throw new Refused(`Kermanych cannot tell which repository \`origin\` of «${t.r.name}» names on ${GIT_PROVIDER_NAMES[t.provider]}.`);
  return t.remote;
}

// The session's pull request in the target repository: the one stored on it, else the open one of
// its branch the session opened.
async function sessionPull(port: PrToolsPort, t: Target): Promise<PullRef> {
  if (t.stored) return t.stored;
  const remote = remoteOf(t);
  const open = t.s.branch ? await t.host.pullsByBranch(remote, t.s.branch, "open") : [];
  const pull = port.sessionPulls(t.s, t.r.base, open)[0] ?? open[0];
  if (!pull) throw new Refused(`This session has no pull request in «${t.r.name}» yet: open it with ${PR_TOOL_OPEN}.`);
  return { ...remote, number: pull.number };
}

async function open(deps: PrToolsDeps, t: Target, args: Record<string, unknown>): Promise<ToolResult> {
  const title = str(args.title);
  if (!title) throw new Refused("`title` is required.");
  const base = str(args.base) || t.r.base;
  if (!base) throw new Refused(`Kermanych knows no base branch for «${t.r.name}»: pass \`base\`.`);
  const branch = t.s.branch;
  if (!branch) throw new Refused("This session has no branch to open a pull request from.");
  if (!(await deps.port.branchPushed(t.r.dir, branch)))
    throw new Refused(`\`origin/${branch}\` does not exist in «${t.r.name}»: push the branch first (\`git push -u origin HEAD\` in its worktree), then call ${PR_TOOL_OPEN} again.`);
  const remote = remoteOf(t);
  // One pull request per branch: a second call (a retried turn) gets the open one back.
  const existing = (await t.host.pullsByBranch(remote, branch, "open")).find((p) => p.base === base);
  if (existing) {
    deps.port.recordPullRequest(t.s.id, t.r.projectId, existing.url);
    return text(`${existing.url}\nThis branch already has this open pull request; change it with ${PR_TOOL_EDIT} if needed.`);
  }
  const pull = await t.host.openPull(remote, {
    head: branch,
    base,
    title: t.s.minion ? minionPrTitle(title) : title,
    body: typeof args.body === "string" ? args.body : "",
    ...(args.draft === true ? { draft: true } : {}),
  });
  deps.port.recordPullRequest(t.s.id, t.r.projectId, pull.url);
  return text(pull.url);
}

async function edit(port: PrToolsPort, t: Target, args: Record<string, unknown>): Promise<ToolResult> {
  const title = str(args.title);
  const body = typeof args.body === "string" ? args.body : undefined;
  if (!title && body === undefined) throw new Refused("Pass `title`, `body` or both.");
  const n = args.number;
  if (n !== undefined && !(Number.isInteger(n) && (n as number) > 0)) throw new Refused("`number` must be a pull request's number.");
  const ref: PullRef = n !== undefined ? { ...remoteOf(t), number: n as number } : await sessionPull(port, t);
  const pull = await t.host.editPull(ref, {
    ...(title ? { title: t.s.minion ? minionPrTitle(title) : title } : {}),
    ...(body !== undefined ? { body } : {}),
  });
  return text(pull.url);
}

const COMMENT_KEY = /^(inline|review|conversation):(\d+)$/;

async function reply(port: PrToolsPort, t: Target, args: Record<string, unknown>): Promise<ToolResult> {
  const m = COMMENT_KEY.exec(str(args.comment));
  if (!m) throw new Refused("`comment` must be a comment's key as Kermanych's message prints it: `inline:<id>`, `review:<id>` or `conversation:<id>`.");
  const body = str(args.body);
  if (!body) throw new Refused("`body` is required.");
  const ref = await sessionPull(port, t);
  // The marker tells the loop the agent's replies from people's (isLoopNoise).
  const { url } = await t.host.reply(ref, { kind: m[1] as PrLoopComment["kind"], id: Number(m[2]) }, `${body}\n\n${PR_LOOP_MARKER}`);
  return text(url);
}

async function ciLog(t: Target, args: Record<string, unknown>): Promise<ToolResult> {
  const check = str(args.check);
  if (!check) throw new Refused("`check` is required: the id Kermanych's message lists beside the check.");
  const log = await t.host.ciLog(remoteOf(t), check);
  if (log.text) return text(log.text);
  if (log.url) return text(`${GIT_PROVIDER_NAMES[t.provider]} keeps no log of this check that Kermanych can read. Open it: ${log.url}`);
  throw new Refused(`${GIT_PROVIDER_NAMES[t.provider]} has no log for check \`${check}\`.`);
}

/** One call of a PR tool for `sessionId`. Never throws: a refusal is an `isError` result. */
export async function callPrTool(deps: PrToolsDeps, sessionId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  let t: Target | undefined;
  try {
    t = await targetOf(deps, sessionId, args);
    if (name === PR_TOOL_OPEN) return await open(deps, t, args);
    if (name === PR_TOOL_EDIT) return await edit(deps.port, t, args);
    if (name === PR_TOOL_REPLY) return await reply(deps.port, t, args);
    if (name === PR_TOOL_CI_LOG) return await ciLog(t, args);
    return refused(`Unknown tool: ${name}.`);
  } catch (err) {
    if (!t) return refused(err instanceof Refused ? err.message : `Not done: ${(err as Error)?.message ?? String(err)}`);
    return refused(failure(err, t.provider, t.remote));
  }
}
