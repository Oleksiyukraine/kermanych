// apps/api/src/git-host/github.ts
// GitHub's GitHost (docs/specs/2026-12-07-git-providers.md). The merged-PR check builds one per
// check with the bound project's `GIT_TOKEN` or none: a public repository answers anonymously (60
// requests per hour per IP), a private one 404. «Петля після ПР» reads through a GitHostEtagCache:
// a conditional request answered 304 does not count against the rate limit. GitHub offers a
// fine-grained token no «Checks» permission, so refused check runs fall back to the head's GitHub
// Actions jobs read through the Actions API («Actions: read»).
import { createHash } from "node:crypto";
import { EVIDENCE_TITLE, evidenceMarkdown, isTrustedAuthor, mergeableOf, type GitRepo, type PrLoopCheck, type PrLoopComment, type PullRef, type RepoRef, checkRunState, commentKey, commitStatusState } from "@kermanych/core";
import {
  GIT_HOST_TIMEOUT_MS,
  GIT_HOST_UPLOAD_TIMEOUT_MS,
  GitHostHttpError,
  GitHostRefusal,
  type EvidencePublication,
  type EvidenceShot,
  type GitHost,
  type HostChecks,
  type HostCiLog,
  type HostComments,
  type HostPull,
  type HostReview,
} from "./git-host";

const API_URL = "https://api.github.com";
// Where an attachment's bytes go: the web uploader's host, not the REST API's.
const UPLOADS_URL = "https://uploads.github.com";

// A refused artifact write (404 on the reservation or the artifact): the preview is per user, so
// the likeliest cause is that the token's owner has not turned it on.
const ARTIFACTS_OFF =
  "GitHub refused the pull request artifact (404): its preview is off for the account of the project's Git token, or the token cannot write to this repository. " +
  "The token's owner turns it on in GitHub → profile picture → Feature preview → «Pull Request Artifacts».";

type GithubUser = { login: string; type?: string };

// `merged_at` is null until merged; `mergeable_state` (`clean`, `dirty`, `unknown`, …) comes only
// from the single-PR endpoint, not from a listing.
type GithubPull = {
  number: number;
  html_url: string;
  title: string;
  state: "open" | "closed";
  merged_at: string | null;
  created_at: string;
  head: { sha: string; ref: string };
  base: { ref: string };
  mergeable_state?: string | null;
};

type GithubCheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  details_url?: string | null;
  started_at: string | null;
  created_at?: string | null;
  output?: { summary?: string | null } | null;
  app?: { slug?: string } | null;
};

type GithubCommitStatus = { context: string; state: string; target_url: string | null; description: string | null; created_at: string };

// A GitHub Actions workflow run of a commit (`/actions/runs?head_sha=`) and one of its jobs
// (`/actions/runs/{id}/jobs`). A job is what the check-runs endpoint lists as a check run, with the
// same id.
type GithubWorkflowRun = { id: number; name: string | null; status: string | null; conclusion: string | null; html_url: string; run_started_at?: string | null; created_at: string };
type GithubWorkflowJob = { id: number; name: string; status: string; conclusion: string | null; html_url: string | null; started_at: string | null; created_at?: string | null };

type GithubReview = { id: number; user: GithubUser | null; body: string | null; state: string; html_url: string; submitted_at: string | null; author_association?: string };
// An inline review comment (`/pulls/{n}/comments`); `line` is null on an outdated diff.
type GithubReviewComment = { id: number; user: GithubUser | null; body: string; html_url: string; created_at: string; path?: string; line?: number | null; original_line?: number | null; author_association?: string };
// A conversation comment (`/issues/{n}/comments`).
type GithubIssueComment = { id: number; user: GithubUser | null; body: string | null; html_url: string; created_at: string; author_association?: string };

type GithubRepoBody = { full_name: string; clone_url: string; private: boolean; default_branch: string; description: string | null; pushed_at: string | null };

// The picker lists at most this many pages of 100, most recently pushed first: an account that
// sees more than 500 repositories finds the rest by URL.
const MAX_REPO_PAGES = 5;
// Listings follow `Link: rel="next"` this far (500 comments or checks).
const MAX_LIST_PAGES = 5;
// A log is cut to its last this many characters: the failure is at the end.
export const CI_LOG_TAIL = 60_000;

type CachedAnswer = { etag: string; body: unknown; next: string | null };

// The last ETag and body of each GET, keyed by a hash of the token and the path — never the
// token itself. A 304 to `If-None-Match` hands back the cached body. Bounded: the oldest entry
// goes first once full.
export class GitHostEtagCache {
  private map = new Map<string, CachedAnswer>();
  constructor(private readonly max = 1000) {}

  key(token: string, path: string): string {
    return createHash("sha256").update(token).update("\n").update(path).digest("hex");
  }
  get(key: string): CachedAnswer | undefined {
    return this.map.get(key);
  }
  set(key: string, v: CachedAnswer): void {
    this.map.delete(key);
    this.map.set(key, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

const enc = encodeURIComponent;

function repoPath(r: RepoRef): string {
  const [owner, name] = r.path.split("/");
  return `/repos/${enc(owner!)}/${enc(name!)}`;
}

function toPull(p: GithubPull): HostPull {
  return {
    number: p.number,
    url: p.html_url,
    title: p.title,
    state: p.merged_at ? "merged" : p.state === "closed" ? "closed" : "open",
    headSha: p.head.sha,
    headBranch: p.head.ref,
    base: p.base.ref,
    createdAt: p.created_at,
    ...(p.merged_at ? { mergedAt: p.merged_at } : {}),
    ...(p.mergeable_state !== undefined ? { mergeable: mergeableOf(p.mergeable_state) } : {}),
  };
}

export class GithubHost implements GitHost {
  readonly provider = "github" as const;
  readonly host = "github.com";

  constructor(
    private readonly token = "",
    private readonly etags?: GitHostEtagCache,
  ) {}

  user(): Promise<{ login: string }> {
    return this.get("/user");
  }

  // Own, collaborator and organization repositories, most recently pushed first. A GitHub App's
  // user token (`ghu_…`, «Git-акаунти», docs/specs/2026-12-22-git-account-sign-in.md, decision 12)
  // reaches only the repositories of the App's installations the person can see, so those are
  // listed instead: `/user/installations`, then each one's repositories.
  async repos(): Promise<GitRepo[]> {
    const byName = new Map<string, GitRepo>();
    const add = (r: GithubRepoBody) =>
      byName.set(r.full_name, { fullName: r.full_name, cloneUrl: r.clone_url, private: r.private, defaultBranch: r.default_branch, description: r.description, pushedAt: r.pushed_at });
    if (this.token.startsWith("ghu_")) {
      const installations = (await this.list<{ installations?: { id: number }[] }>("/user/installations?per_page=100")).flatMap((p) => p.installations ?? []);
      for (const i of installations) {
        const pages = await this.list<{ repositories?: GithubRepoBody[] }>(`/user/installations/${i.id}/repositories?per_page=100`);
        for (const r of pages.flatMap((p) => p.repositories ?? [])) add(r);
      }
    } else {
      for (let page = 1; page <= MAX_REPO_PAGES; page++) {
        const q = new URLSearchParams({ per_page: "100", sort: "pushed", affiliation: "owner,collaborator,organization_member", page: String(page) });
        const batch = await this.get<GithubRepoBody[]>(`/user/repos?${q}`);
        for (const r of batch) add(r);
        if (batch.length < 100) break;
      }
    }
    // A push between two page reads can move a repository across the page boundary — seen twice,
    // or out of order: keep one of each, order the whole list again, never-pushed ones last.
    return [...byName.values()].sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
  }

  async pull(ref: PullRef): Promise<HostPull> {
    return toPull(await this.get<GithubPull>(`${repoPath(ref)}/pulls/${ref.number}`));
  }

  async pullsByBranch(repo: RepoRef, branch: string, state: "open" | "closed" | "all"): Promise<HostPull[]> {
    const owner = repo.path.split("/")[0]!;
    const q = new URLSearchParams({ state, head: `${owner}:${branch}`, per_page: "100" });
    return (await this.get<GithubPull[]>(`${repoPath(repo)}/pulls?${q}`)).map(toPull);
  }

  // A 403 on one CI source (not a spent rate limit) drops that source alone, so the loop goes on
  // with CI marked denied instead of failing as no_access.
  async checks(repo: RepoRef, pull: HostPull): Promise<HostChecks> {
    const denied = <T>(read: Promise<T>): Promise<T | null> =>
      read.catch((err: unknown) => {
        if (err instanceof GitHostHttpError && err.status === 403 && !err.rateLimited) return null;
        throw err;
      });
    const base = repoPath(repo);
    const sha = enc(pull.headSha);
    const [runs, statuses] = await Promise.all([
      denied(this.list<{ check_runs: GithubCheckRun[] }>(`${base}/commits/${sha}/check-runs?per_page=100`).then((p) => p.flatMap((x) => x.check_runs ?? []))),
      denied(this.get<{ statuses?: GithubCommitStatus[] }>(`${base}/commits/${sha}/status`).then((b) => b.statuses ?? [])),
    ]);
    const jobs = runs ? null : await denied(this.actionsJobs(repo, pull.headSha));
    const checks: PrLoopCheck[] = [
      ...(runs ?? jobs ?? []).map((r) => {
        const url = r.html_url ?? r.details_url;
        const started = r.started_at ?? r.created_at;
        return {
          name: r.name,
          state: checkRunState(r.status, r.conclusion),
          ...(url ? { url } : {}),
          ...(r.output?.summary ? { summary: r.output.summary } : {}),
          ...(started ? { startedAt: started } : {}),
          id: `check:${r.id}`,
        };
      }),
      ...(statuses ?? []).map((st) => ({
        name: st.context,
        state: commitStatusState(st.state),
        ...(st.target_url ? { url: st.target_url } : {}),
        ...(st.description ? { summary: st.description } : {}),
        startedAt: st.created_at,
      })),
    ];
    return { checks, ...((runs || jobs) && statuses ? {} : { denied: true as const }), ...(jobs ? { via: "actions" as const } : {}) };
  }

  // The GitHub Actions jobs of a commit, as check runs. A run with no job yet (queued) stands for
  // itself.
  private async actionsJobs(repo: RepoRef, sha: string): Promise<GithubCheckRun[]> {
    const base = `${repoPath(repo)}/actions/runs`;
    const runs = (await this.list<{ workflow_runs?: GithubWorkflowRun[] }>(`${base}?head_sha=${enc(sha)}&per_page=100`)).flatMap((p) => p.workflow_runs ?? []);
    const perRun = await Promise.all(
      runs.map(async (run): Promise<GithubCheckRun[]> => {
        const jobs: GithubWorkflowJob[] = (await this.list<{ jobs?: GithubWorkflowJob[] }>(`${base}/${run.id}/jobs?filter=latest&per_page=100`)).flatMap((p) => p.jobs ?? []);
        if (jobs.length) return jobs;
        return [{ id: run.id, name: run.name ?? `run ${run.id}`, status: run.status ?? "queued", conclusion: run.conclusion, html_url: run.html_url, started_at: run.run_started_at ?? run.created_at }];
      }),
    );
    return perRun.flat();
  }

  async reviews(repo: RepoRef, pull: HostPull): Promise<HostReview[]> {
    const reviews = (await this.list<GithubReview[]>(`${repoPath(repo)}/pulls/${pull.number}/reviews?per_page=100`)).flat();
    return reviews
      .filter((r) => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED")
      .map((r) => ({ user: r.user?.login ?? "", state: r.state as HostReview["state"] }));
  }

  // Three kinds: an inline review comment, a review's own body, a conversation comment. A review
  // still being written (PENDING) has no submitted_at and is nobody's feedback yet.
  async comments(repo: RepoRef, pull: HostPull): Promise<HostComments> {
    const base = repoPath(repo);
    const n = pull.number;
    const [reviews, inline, conversation] = await Promise.all([
      this.list<GithubReview[]>(`${base}/pulls/${n}/reviews?per_page=100`).then((p) => p.flat()),
      this.list<GithubReviewComment[]>(`${base}/pulls/${n}/comments?per_page=100`).then((p) => p.flat()),
      this.list<GithubIssueComment[]>(`${base}/issues/${n}/comments?per_page=100`).then((p) => p.flat()),
    ]);
    const comment = (
      kind: PrLoopComment["kind"],
      c: { id: number; user: GithubUser | null; body: string | null; html_url: string; author_association?: string },
      createdAt: string,
      extra: { path?: string; line?: number } = {},
    ): PrLoopComment => ({
      key: commentKey(kind, c.id),
      kind,
      id: c.id,
      author: c.user?.login ?? "ghost",
      trusted: isTrustedAuthor(c.author_association, c.user?.type),
      body: c.body ?? "",
      url: c.html_url,
      createdAt,
      ...extra,
    });
    return {
      comments: [
        ...inline.map((c) => {
          const line = c.line ?? c.original_line;
          return comment("inline", c, c.created_at, { ...(c.path ? { path: c.path } : {}), ...(line ? { line } : {}) });
        }),
        ...reviews.filter((r) => r.submitted_at).map((r) => comment("review", r, r.submitted_at!)),
        ...conversation.map((c) => comment("conversation", c, c.created_at)),
      ],
    };
  }

  async openPull(repo: RepoRef, p: { head: string; base: string; title: string; body: string; draft?: boolean }): Promise<HostPull> {
    const body = { title: p.title, head: p.head, base: p.base, body: p.body, ...(p.draft ? { draft: true } : {}) };
    return toPull(await this.send<GithubPull>("POST", `${repoPath(repo)}/pulls`, body));
  }

  async editPull(ref: PullRef, p: { title?: string; body?: string }): Promise<HostPull> {
    return toPull(await this.send<GithubPull>("PATCH", `${repoPath(ref)}/pulls/${ref.number}`, p));
  }

  async reply(ref: PullRef, to: { kind: PrLoopComment["kind"]; id: number }, body: string): Promise<{ url: string }> {
    const base = repoPath(ref);
    const made =
      to.kind === "inline"
        ? await this.send<{ html_url: string }>("POST", `${base}/pulls/${ref.number}/comments/${to.id}/replies`, { body })
        : await this.send<{ html_url: string }>("POST", `${base}/issues/${ref.number}/comments`, { body });
    return { url: made.html_url };
  }

  // `check:<id>`: a GitHub Actions job keeps its log (the check run's id is the job's); a check
  // run of another App only has its page.
  async ciLog(repo: RepoRef, checkId: string): Promise<HostCiLog> {
    const m = /^check:(\d+)$/.exec(checkId);
    if (!m) throw new GitHostRefusal(`unknown check id ${checkId}`);
    const base = repoPath(repo);
    const run = await this.get<GithubCheckRun>(`${base}/check-runs/${m[1]}`).catch((err: unknown) => {
      // The check-runs endpoint refuses a fine-grained token; the job itself may still read.
      if (err instanceof GitHostHttpError && err.status === 403 && !err.rateLimited) return null;
      throw err;
    });
    const url = run?.html_url ?? run?.details_url ?? undefined;
    if (run && run.app?.slug && run.app.slug !== "github-actions") return url ? { url } : {};
    const text = await this.text(`${base}/actions/jobs/${m[1]}/logs`);
    return { text: text.slice(-CI_LOG_TAIL), ...(url ? { url } : {}) };
  }

  // «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 5): the artifact
  // `Screenshots` on the PR's «Artifacts» tab, tied to its head commit. Each new shot is uploaded
  // as the gh-pr-artifact extension does it: a per-file upload token reserved on the PR, then the
  // bytes to uploads.github.com, whose answer is the URL the Markdown links. PUT by name creates
  // the artifact or saves a new version of it.
  async publishEvidence(ref: PullRef, shots: EvidenceShot[], prior: { urls: Record<string, string> }): Promise<EvidencePublication> {
    const base = repoPath(ref);
    const pull = await this.get<{ head: { sha: string }; base: { repo: { id: number } } }>(`${base}/pulls/${ref.number}`);
    const repoId = pull.base.repo.id;
    const urls: Record<string, string> = {};
    try {
      for (const s of shots) {
        const known = prior.urls[s.name];
        if (known) {
          urls[s.name] = known;
          continue;
        }
        const grant = await this.send<{ upload_token?: string }>("POST", `/repositories/${repoId}/pulls/${ref.number}/artifacts/attachment-uploads`, {
          name: s.name,
          size: s.bytes.length,
          content_type: s.mimeType,
        });
        if (!grant.upload_token) throw new GitHostRefusal("GitHub returned no upload token for the screenshot.");
        urls[s.name] = await this.upload(s, repoId, grant.upload_token);
      }
      const body = evidenceMarkdown(shots.map((s) => ({ caption: s.caption, url: urls[s.name]! })), false);
      const artifact = await this.send<{ number: number; html_url?: string }>("PUT", `${base}/pulls/${ref.number}/artifacts/${enc(EVIDENCE_TITLE)}`, {
        type: "generic",
        body,
        commit_oid: pull.head.sha,
      });
      const url = artifact.html_url || `https://github.com/${ref.path}/pull/${ref.number}/artifacts/${artifact.number}`;
      return { url, urls };
    } catch (err) {
      if (err instanceof GitHostHttpError && err.status === 404) throw new GitHostRefusal(ARTIFACTS_OFF);
      throw err;
    }
  }

  // One attachment's bytes; answers the asset URL. The token rides only to GitHub's own host.
  private async upload(s: EvidenceShot, repoId: number, uploadToken: string): Promise<string> {
    const q = new URLSearchParams({ name: s.name, content_type: s.mimeType, repository_id: String(repoId), upload_token: uploadToken });
    const res = await fetch(`${UPLOADS_URL}/user-attachments/assets?${q}`, {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/octet-stream" },
      body: new Uint8Array(s.bytes),
      signal: AbortSignal.timeout(GIT_HOST_UPLOAD_TIMEOUT_MS),
    });
    if (res.status === 422) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new GitHostRefusal(`GitHub refused the screenshot ${s.name}: ${err.message || "422 Unprocessable Entity"}`);
    }
    if (!res.ok) throw GithubHost.fail(res);
    const asset = (await res.json()) as { url?: string };
    if (!asset.url) throw new GitHostRefusal(`GitHub returned no URL for the screenshot ${s.name}.`);
    return asset.url;
  }

  // ── HTTP ─────────────────────────────────────────────────────────────────────────────────

  // Every page of a listing, following `Link: rel="next"` up to MAX_LIST_PAGES. Only a next link
  // on api.github.com is followed, so the token never leaves for another host.
  private async list<T>(path: string): Promise<T[]> {
    const pages: T[] = [];
    let next: string | null = path;
    for (let i = 0; next && i < MAX_LIST_PAGES; i++) {
      const page: { body: T; next: string | null } = await this.request<T>(next);
      pages.push(page.body);
      next = page.next;
    }
    return pages;
  }

  private async get<T>(path: string): Promise<T> {
    return (await this.request<T>(path)).body;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private static fail(res: Response): GitHostHttpError {
    const rateLimited = res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
    return new GitHostHttpError(res.status, `GitHub ${res.status} ${res.statusText}`.trim(), rateLimited);
  }

  private async request<T>(path: string): Promise<{ body: T; next: string | null }> {
    const headers = this.headers();
    const key = this.etags?.key(this.token, path);
    const cached = key ? this.etags!.get(key) : undefined;
    if (cached) headers["If-None-Match"] = cached.etag;
    const res = await fetch(`${API_URL}${path}`, { headers, signal: AbortSignal.timeout(GIT_HOST_TIMEOUT_MS) });
    if (res.status === 304 && cached) return { body: cached.body as T, next: cached.next };
    if (!res.ok) throw GithubHost.fail(res);
    const body = (await res.json()) as T;
    const next = nextLink(res.headers.get("link"));
    const etag = res.headers.get("etag");
    if (key && etag) this.etags!.set(key, { etag, body, next });
    return { body, next };
  }

  // A write. GitHub's 422 says why in `message` / `errors[].message` (no commits between the
  // branches, a PR that already exists, a branch not pushed): that sentence is the refusal.
  private async send<T>(method: "POST" | "PATCH" | "PUT", path: string, body: unknown): Promise<T> {
    const res = await fetch(`${API_URL}${path}`, {
      method,
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GIT_HOST_TIMEOUT_MS),
    });
    if (res.status === 422) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; errors?: { message?: string }[] };
      const why = [err.message, ...(err.errors ?? []).map((e) => e.message)].filter(Boolean).join(": ");
      throw new GitHostRefusal(`GitHub refused: ${why || "422 Unprocessable Entity"}`);
    }
    if (!res.ok) throw GithubHost.fail(res);
    return (await res.json()) as T;
  }

  // A plain-text body (a job log); the redirect to the log's storage is followed without the token.
  private async text(path: string): Promise<string> {
    const res = await fetch(`${API_URL}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(GIT_HOST_TIMEOUT_MS) });
    if (!res.ok) throw GithubHost.fail(res);
    return res.text();
  }
}

// The path of a `Link` header's `rel="next"` target on api.github.com; null without one.
function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (!m) continue;
    try {
      const u = new URL(m[1]!);
      return u.origin === API_URL ? `${u.pathname}${u.search}` : null;
    } catch {
      return null;
    }
  }
  return null;
}
