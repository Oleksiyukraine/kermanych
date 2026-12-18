// apps/api/src/git-host/git-host.ts
// The api's one door to a repository's git host (docs/specs/2026-12-07-git-providers.md): GitHub,
// GitLab (gitlab.com or self-managed) or Bitbucket Cloud. Every reader — the project wizard, the
// merged-PR check, «Петля після ПР», «Виправити» on a PR conflict, the session's PR tools — talks to
// a GitHost and never to a provider's REST API directly; each provider is one adapter (github.ts,
// gitlab.ts, bitbucket.ts) that normalises its answers into the shapes below. The token rides only
// in the Authorization header; it is never logged and never part of an error message.
import type { GitProvider, GitRepo, PrLoopCheck, PrLoopComment, PullRef, RepoRef } from "@kermanych/core";

/** Requests time out after this long. */
export const GIT_HOST_TIMEOUT_MS = 10_000;
/** A file upload (a full-page screenshot runs to megabytes) gets longer. */
export const GIT_HOST_UPLOAD_TIMEOUT_MS = 60_000;

// A non-2xx answer. `rateLimited` marks a 429, or a provider's own way of saying the budget is
// spent (GitHub's 403 with `x-ratelimit-remaining: 0`), which must not read as "no access".
export class GitHostHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly rateLimited = false,
  ) {
    super(message);
  }
}

/**
 * A request the host refused for a reason the caller states in words (`open_pull_request` before
 * the branch was pushed, a check whose log the host does not keep). Its message is the agent's.
 */
export class GitHostRefusal extends Error {}

// A failed request in the words the UI shows (docs/specs/2026-10-26-pr-merged-close-prompt.md,
// decision 6). A spent rate limit is read first. `fetch` rejects with a TypeError when the network
// is down and with a TimeoutError/AbortError when the signal fires.
export function hostFailure(err: unknown): "no_access" | "rate_limited" | "offline" | "error" {
  if (err instanceof GitHostHttpError) {
    if (err.rateLimited) return "rate_limited";
    return [401, 403, 404].includes(err.status) ? "no_access" : "error";
  }
  const name = (err as { name?: unknown } | null)?.name;
  if (err instanceof TypeError || name === "TimeoutError" || name === "AbortError") return "offline";
  return "error";
}

/**
 * A pull request (a GitLab merge request) as every reader needs it. `mergeable` comes only from
 * `pull()` — a listing may leave it out; `conflict` means the host says it conflicts with its base.
 */
export type HostPull = {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  title: string;
  headSha: string;
  headBranch: string;
  base: string;
  createdAt: string;
  mergedAt?: string;
  mergeable?: "clean" | "conflict" | "unknown";
};

/**
 * The head commit's CI. `denied`: the token may not read a CI source that has no substitute, so the
 * list counts only what it could read. `via: "actions"`: GitHub's check runs were refused and the
 * head's GitHub Actions jobs were read in their place (checks of other GitHub Apps not seen).
 */
export type HostChecks = { checks: PrLoopCheck[]; denied?: true; via?: "actions" };

/** One reviewer's verdict, in core `reviewDecision`'s words. */
export type HostReview = { user: string; state: "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED" };

/**
 * The comments of a pull request, normalised (core PrLoopComment, `trusted` decided by the adapter
 * per decision 8: GitHub write access or an App bot; GitLab Developer+ or a bot; Bitbucket a member
 * of the repository's workspace). `trustUnknown`: the token could not read who may be trusted
 * (Bitbucket without `read:workspace`), so every comment is untrusted and the UI says why.
 * Loop noise (empty, or carrying PR_LOOP_MARKER) is left to the caller.
 */
export type HostComments = { comments: PrLoopComment[]; trustUnknown?: true };

/** A log of a CI job: its tail, or only where to read it when the host keeps none. */
export type HostCiLog = { text?: string; url?: string };

/** A marked screenshot to publish (docs/specs/2026-12-18-agent-screenshots.md): its shot name, caption and bytes. */
export type EvidenceShot = { name: string; caption: string; bytes: Buffer; mimeType: string };

/**
 * What a publish left on the pull request: the page to open, each shot's uploaded URL, and the
 * comment that carries them where the host has no artifacts (GitLab, Bitbucket).
 */
export type EvidencePublication = { url: string; urls: Record<string, string>; comment?: number };

export interface GitHost {
  readonly provider: GitProvider;
  /** The web host the adapter talks to (`github.com`, `gitlab.example.com`, `bitbucket.org`). */
  readonly host: string;
  /** Whose token this is. A 401 is a token the host does not know (or an expired one). */
  user(): Promise<{ login: string }>;
  /** The repositories the token can read, most recently pushed first, at most 500. */
  repos(): Promise<GitRepo[]>;
  /** One pull request, with `mergeable`. */
  pull(ref: PullRef): Promise<HostPull>;
  /** The pull requests whose source is `branch` of the same repository; the first page of 100. */
  pullsByBranch(repo: RepoRef, branch: string, state: "open" | "closed" | "all"): Promise<HostPull[]>;
  /** The CI of the pull request's head commit. */
  checks(repo: RepoRef, pull: HostPull): Promise<HostChecks>;
  /** Each reviewer's verdicts, in the order the host lists them. */
  reviews(repo: RepoRef, pull: HostPull): Promise<HostReview[]>;
  comments(repo: RepoRef, pull: HostPull): Promise<HostComments>;
  /** Open a pull request from `head` (already pushed) into `base`. */
  openPull(repo: RepoRef, p: { head: string; base: string; title: string; body: string; draft?: boolean }): Promise<HostPull>;
  editPull(ref: PullRef, p: { title?: string; body?: string }): Promise<HostPull>;
  /**
   * Answer a comment where it was left: in its thread for an inline comment (GitHub's review
   * comment, GitLab's discussion, Bitbucket's parent), else as a new conversation comment.
   */
  reply(ref: PullRef, to: { kind: PrLoopComment["kind"]; id: number }, body: string): Promise<{ url: string }>;
  /** The log of a check by its PrLoopCheck `id`. */
  ciLog(repo: RepoRef, checkId: string): Promise<HostCiLog>;
  /**
   * Put the marked screenshots on the pull request as one document (decision 5), replacing what
   * `prior` published there: GitHub's artifact, else one comment edited in place. Uploads only the
   * shots `prior.urls` has no URL for.
   */
  publishEvidence(ref: PullRef, shots: EvidenceShot[], prior: { urls: Record<string, string>; comment?: number }): Promise<EvidencePublication>;
}
