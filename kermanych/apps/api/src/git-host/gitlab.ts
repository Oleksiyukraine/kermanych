// apps/api/src/git-host/gitlab.ts
// GitLab's GitHost, gitlab.com or a self-managed server (same `/api/v4`; docs/specs/2026-12-07-git-
// providers.md, decision 12). A project is addressed by its URL-encoded path, subgroups included;
// a merge request by its `iid`, the number in its web URL. The token is a personal, project or
// group access token with scope `api` (decision 11), or the OAuth token of a connected gitlab.com
// Git account. Both go as `Authorization: Bearer`: GitLab takes no OAuth token in `PRIVATE-TOKEN`.
// No conditional requests: GitLab.com allows 2,000 authenticated requests a minute (decision 13).
import { commentKey, evidenceMarkdown, pullWebUrl, type GitRepo, type PrLoopCheck, type PrLoopComment, type PullRef, type RepoRef } from "@kermanych/core";
import { CI_LOG_TAIL } from "./github";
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

type GitlabUser = { id: number; username: string; bot?: boolean };

// `detailed_merge_status` (GitLab 15.6+) says `conflict`, or `checking`/`unchecked` while GitLab
// has not looked yet; `has_conflicts` is the older flag. `state` `locked` is a merge in progress.
type GitlabMr = {
  iid: number;
  web_url: string;
  title: string;
  state: "opened" | "closed" | "merged" | "locked";
  sha: string;
  source_branch: string;
  target_branch: string;
  created_at: string;
  merged_at?: string | null;
  detailed_merge_status?: string | null;
  has_conflicts?: boolean;
};

// A commit status: a pipeline job (its `id` is the job's, `target_url` the job's page) or one
// set by an external CI through `POST /statuses/:sha` (its own `target_url`, no log in GitLab).
type GitlabStatus = {
  id: number;
  name: string;
  status: string;
  allow_failure?: boolean;
  target_url: string | null;
  description: string | null;
  created_at: string;
  started_at: string | null;
};

// A note of a discussion. A DiffNote carries the diff `position` it was left on; `system` notes
// are GitLab's own («added 1 commit»).
type GitlabNote = {
  id: number;
  type: string | null;
  body: string;
  author: GitlabUser;
  created_at: string;
  system: boolean;
  position?: { new_path?: string | null; old_path?: string | null; new_line?: number | null; old_line?: number | null } | null;
};
type GitlabDiscussion = { id: string; notes: GitlabNote[] };

type GitlabProject = {
  path_with_namespace: string;
  http_url_to_repo: string;
  visibility: string;
  default_branch: string | null;
  description: string | null;
  last_activity_at: string | null;
};

// Listings are read at most this many pages of 100: the picker's 500 repositories, 500 statuses
// or discussions.
const MAX_PAGES = 5;
// Developer: the lowest role that may push, and the one decision 8 trusts.
const DEVELOPER_ACCESS = 30;

function toPull(m: GitlabMr, withMergeable: boolean): HostPull {
  const conflict = m.detailed_merge_status === "conflict" || m.has_conflicts === true;
  const unknown = !m.detailed_merge_status || m.detailed_merge_status === "checking" || m.detailed_merge_status === "unchecked";
  return {
    number: m.iid,
    url: m.web_url,
    title: m.title,
    state: m.state === "merged" ? "merged" : m.state === "closed" ? "closed" : "open",
    headSha: m.sha,
    headBranch: m.source_branch,
    base: m.target_branch,
    createdAt: m.created_at,
    ...(m.state === "merged" && m.merged_at ? { mergedAt: m.merged_at } : {}),
    ...(withMergeable ? { mergeable: conflict ? "conflict" : unknown ? "unknown" : "clean" } : {}),
  };
}

// A commit status's state; a job allowed to fail does not fail the head.
function statusState(s: GitlabStatus): PrLoopCheck["state"] {
  if (s.status === "success") return "success";
  if (s.status === "failed") return s.allow_failure ? "neutral" : "failure";
  if (s.status === "canceled" || s.status === "skipped") return "neutral";
  return "pending";
}

export class GitlabHost implements GitHost {
  readonly provider = "gitlab" as const;
  private readonly api: string;

  constructor(
    readonly host: string,
    private readonly token = "",
  ) {
    this.api = `https://${host}/api/v4`;
  }

  user(): Promise<{ login: string }> {
    return this.get<GitlabUser>("/user").then((u) => ({ login: u.username }));
  }

  // Projects the token's user is a member of, most recently active first.
  async repos(): Promise<GitRepo[]> {
    const q = new URLSearchParams({ membership: "true", order_by: "last_activity_at", sort: "desc", simple: "true", per_page: "100" });
    const byName = new Map<string, GitRepo>();
    for (const r of (await this.list<GitlabProject[]>(`/projects?${q}`)).flat())
      byName.set(r.path_with_namespace, {
        fullName: r.path_with_namespace,
        cloneUrl: r.http_url_to_repo,
        private: r.visibility !== "public",
        defaultBranch: r.default_branch ?? "main",
        description: r.description,
        pushedAt: r.last_activity_at,
      });
    return [...byName.values()].sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
  }

  async pull(ref: PullRef): Promise<HostPull> {
    return toPull(await this.get<GitlabMr>(`${project(ref)}/merge_requests/${ref.number}`), true);
  }

  // GitHub's closed listing includes merged pull requests, so `closed` here is closed or merged:
  // one `all` read, filtered.
  async pullsByBranch(repo: RepoRef, branch: string, state: "open" | "closed" | "all"): Promise<HostPull[]> {
    const q = new URLSearchParams({ source_branch: branch, state: state === "open" ? "opened" : "all", per_page: "100" });
    const pulls = (await this.get<GitlabMr[]>(`${project(repo)}/merge_requests?${q}`)).map((m) => toPull(m, false));
    return state === "closed" ? pulls.filter((p) => p.state !== "open") : pulls;
  }

  // Every status of the head (`all=true`, a retried job is listed again), the newest of each name.
  // A 403 (no access to CI) leaves the list empty and marked denied, as GitHub's does.
  async checks(repo: RepoRef, pull: HostPull): Promise<HostChecks> {
    let statuses: GitlabStatus[];
    try {
      statuses = (await this.list<GitlabStatus[]>(`${project(repo)}/repository/commits/${enc(pull.headSha)}/statuses?all=true&per_page=100`)).flat();
    } catch (err) {
      if (err instanceof GitHostHttpError && err.status === 403 && !err.rateLimited) return { checks: [], denied: true };
      throw err;
    }
    const latest = new Map<string, GitlabStatus>();
    for (const s of statuses) if ((latest.get(s.name)?.id ?? -1) < s.id) latest.set(s.name, s);
    return {
      checks: [...latest.values()].map((s) => {
        const started = s.started_at ?? s.created_at;
        return {
          name: s.name,
          state: statusState(s),
          ...(s.target_url ? { url: s.target_url } : {}),
          ...(s.description ? { summary: s.description } : {}),
          ...(started ? { startedAt: started } : {}),
          ...(isJob(s) ? { id: `job:${s.id}` } : {}),
        };
      }),
    };
  }

  // Approvals say who approved; a reviewer's `requested_changes` (GitLab 16.9+) who asked for
  // changes. The change request is listed last, so it is that reviewer's latest verdict.
  async reviews(repo: RepoRef, pull: HostPull): Promise<HostReview[]> {
    const base = `${project(repo)}/merge_requests/${pull.number}`;
    const [approvals, reviewers] = await Promise.all([
      this.get<{ approved_by?: { user: GitlabUser }[] }>(`${base}/approvals`),
      this.get<{ user: GitlabUser; state?: string }[]>(`${base}/reviewers`),
    ]);
    return [
      ...(approvals.approved_by ?? []).map((a) => ({ user: a.user.username, state: "APPROVED" as const })),
      ...reviewers.filter((r) => r.state === "requested_changes").map((r) => ({ user: r.user.username, state: "CHANGES_REQUESTED" as const })),
    ];
  }

  // Every note of every discussion but GitLab's own. A note on the diff is inline; the rest is the
  // conversation. Trusted per decision 8: a bot, or a project member with Developer or higher —
  // asked once per author. A token that may not read members (403) trusts nobody and says so.
  async comments(repo: RepoRef, pull: HostPull): Promise<HostComments> {
    const notes = (await this.discussions(repo, pull.number)).flatMap((d) => d.notes).filter((n) => !n.system);
    const access = new Map<number, Promise<boolean | null>>();
    const trustOf = (u: GitlabUser): Promise<boolean | null> => {
      if (u.bot) return Promise.resolve(true);
      let p = access.get(u.id);
      if (!p) {
        p = this.get<{ access_level: number }>(`${project(repo)}/members/all/${u.id}`).then(
          (m) => m.access_level >= DEVELOPER_ACCESS,
          (err: unknown) => {
            if (err instanceof GitHostHttpError && !err.rateLimited && err.status === 404) return false;
            if (err instanceof GitHostHttpError && !err.rateLimited && err.status === 403) return null;
            throw err;
          },
        );
        access.set(u.id, p);
      }
      return p;
    };
    const trust = await Promise.all(notes.map((n) => trustOf(n.author)));
    const comments = notes.map((n, i): PrLoopComment => {
      const kind = n.position ? "inline" : "conversation";
      const path = n.position?.new_path ?? n.position?.old_path;
      const line = n.position?.new_line ?? n.position?.old_line;
      return {
        key: commentKey(kind, n.id),
        kind,
        id: n.id,
        author: n.author.username,
        trusted: trust[i] === true,
        body: n.body,
        url: `${pull.url}#note_${n.id}`,
        createdAt: n.created_at,
        ...(path ? { path } : {}),
        ...(line ? { line } : {}),
      };
    });
    return { comments, ...(trust.includes(null) ? { trustUnknown: true as const } : {}) };
  }

  // A draft is a title prefixed `Draft: `, GitLab's own convention.
  async openPull(repo: RepoRef, p: { head: string; base: string; title: string; body: string; draft?: boolean }): Promise<HostPull> {
    const body = { source_branch: p.head, target_branch: p.base, title: p.draft ? `Draft: ${p.title}` : p.title, description: p.body };
    return toPull(await this.send<GitlabMr>("POST", `${project(repo)}/merge_requests`, body), false);
  }

  async editPull(ref: PullRef, p: { title?: string; body?: string }): Promise<HostPull> {
    const body = { ...(p.title !== undefined ? { title: p.title } : {}), ...(p.body !== undefined ? { description: p.body } : {}) };
    return toPull(await this.send<GitlabMr>("PUT", `${project(ref)}/merge_requests/${ref.number}`, body), false);
  }

  // An inline note is answered in its discussion (the diff thread); anything else as a new note.
  async reply(ref: PullRef, to: { kind: PrLoopComment["kind"]; id: number }, body: string): Promise<{ url: string }> {
    const base = `${project(ref)}/merge_requests/${ref.number}`;
    let path = `${base}/notes`;
    if (to.kind === "inline") {
      const thread = (await this.discussions(ref, ref.number)).find((d) => d.notes.some((n) => n.id === to.id));
      if (!thread) throw new GitHostRefusal(`no discussion holds note ${to.id} on !${ref.number}`);
      path = `${base}/discussions/${enc(thread.id)}/notes`;
    }
    const note = await this.send<{ id: number }>("POST", path, { body });
    return { url: `${pullWebUrl(ref)}#note_${note.id}` };
  }

  // `job:<id>`: the job's trace. An external status keeps no log in GitLab.
  async ciLog(repo: RepoRef, checkId: string): Promise<HostCiLog> {
    const m = /^job:(\d+)$/.exec(checkId);
    if (!m) throw new GitHostRefusal(`unknown check id ${checkId}`);
    const text = await this.text(`${project(repo)}/jobs/${m[1]}/trace`);
    return { text: text.slice(-CI_LOG_TAIL), url: `https://${repo.host}/${repo.path}/-/jobs/${m[1]}` };
  }

  // «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 5): each new shot is a
  // project upload (`/uploads`, answered with a project-relative URL the notes render), then one
  // MR comment holds them all and is edited in place on the next publish — a fresh one when the
  // old was deleted.
  async publishEvidence(ref: PullRef, shots: EvidenceShot[], prior: { urls: Record<string, string>; comment?: number }): Promise<EvidencePublication> {
    const urls: Record<string, string> = {};
    for (const s of shots) urls[s.name] = prior.urls[s.name] ?? (await this.upload(ref, s));
    const body = evidenceMarkdown(shots.map((s) => ({ caption: s.caption, url: urls[s.name]! })), true);
    const notes = `${project(ref)}/merge_requests/${ref.number}/notes`;
    let id = prior.comment;
    if (id !== undefined) {
      const edited = await this.send<{ id: number }>("PUT", `${notes}/${id}`, { body }).catch((err: unknown) => {
        if (err instanceof GitHostHttpError && err.status === 404) return null;
        throw err;
      });
      if (!edited) id = undefined;
    }
    id ??= (await this.send<{ id: number }>("POST", notes, { body })).id;
    return { url: `${pullWebUrl(ref)}#note_${id}`, urls, comment: id };
  }

  private async upload(ref: RepoRef, s: EvidenceShot): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(s.bytes)], { type: s.mimeType }), s.name);
    const res = await fetch(`${this.api}${project(ref)}/uploads`, {
      method: "POST",
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(GIT_HOST_UPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw this.fail(res);
    const made = (await res.json()) as { url?: string };
    if (!made.url) throw new GitHostRefusal(`GitLab returned no URL for the screenshot ${s.name}.`);
    return made.url;
  }

  private discussions(repo: RepoRef, iid: number): Promise<GitlabDiscussion[]> {
    return this.list<GitlabDiscussion[]>(`${project(repo)}/merge_requests/${iid}/discussions?per_page=100`).then((p) => p.flat());
  }

  // ── HTTP ─────────────────────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private fail(res: Response): GitHostHttpError {
    const rateLimited = res.status === 429 || res.headers.get("ratelimit-remaining") === "0";
    return new GitHostHttpError(res.status, `GitLab ${res.status} ${res.statusText}`.trim(), rateLimited);
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${this.api}${path}`, { ...init, headers: { ...this.headers(), ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(GIT_HOST_TIMEOUT_MS) });
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.call(path);
    if (!res.ok) throw this.fail(res);
    return (await res.json()) as T;
  }

  // Every page of an offset-paginated listing, by `x-next-page`, up to MAX_PAGES.
  private async list<T>(path: string): Promise<T[]> {
    const pages: T[] = [];
    let page: string | null = "1";
    for (let i = 0; page && i < MAX_PAGES; i++) {
      const res = await this.call(`${path}${path.includes("?") ? "&" : "?"}page=${enc(page)}`);
      if (!res.ok) throw this.fail(res);
      pages.push((await res.json()) as T);
      page = res.headers.get("x-next-page") || null;
    }
    return pages;
  }

  private async text(path: string): Promise<string> {
    const res = await this.call(path);
    if (!res.ok) throw this.fail(res);
    return res.text();
  }

  // A write. GitLab says why it refuses in `message` (a string, a list, or a field → sentences
  // map) or `error`: a merge request that already exists (409), a missing branch (400/422).
  private async send<T>(method: "POST" | "PUT", path: string, body: unknown): Promise<T> {
    const res = await this.call(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if ([400, 409, 422].includes(res.status)) {
      const err = (await res.json().catch(() => ({}))) as { message?: unknown; error?: unknown };
      throw new GitHostRefusal(`GitLab refused: ${sentences(err.message ?? err.error) || `${res.status} ${res.statusText}`.trim()}`);
    }
    if (!res.ok) throw this.fail(res);
    return (await res.json()) as T;
  }
}

const enc = encodeURIComponent;

function project(r: RepoRef): string {
  return `/projects/${enc(r.path)}`;
}

// A status is a pipeline job's when its page is that job's: `/-/jobs/<id>` (`/builds/<id>` on old
// servers). An external CI's status points wherever that CI lives.
function isJob(s: GitlabStatus): boolean {
  return !!s.target_url && new RegExp(`/(?:-/jobs|builds)/${s.id}(?:[/?#]|$)`).test(s.target_url);
}

function sentences(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(sentences).filter(Boolean).join("; ");
  if (v && typeof v === "object")
    return Object.entries(v)
      .map(([k, x]) => `${k} ${sentences(x)}`)
      .join("; ");
  return "";
}
