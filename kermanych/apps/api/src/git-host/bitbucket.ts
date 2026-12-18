// apps/api/src/git-host/bitbucket.ts
// Bitbucket Cloud's GitHost (docs/specs/2026-12-07-git-providers.md, decision 12): api.bitbucket.org
// `/2.0`, an Atlassian API token as `Authorization: Bearer` (decision 11). A repository is
// `workspace/repo_slug`. Bitbucket allows 1,000 repository-data requests an hour (decision 13), so
// one adapter instance reuses the pull request it read for the reviewers' verdicts. Bitbucket
// reports no conflict on a pull request: `mergeable` stays unset and the loop checks locally.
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

const API_URL = "https://api.bitbucket.org";
const API = `${API_URL}/2.0`;
// Listings follow `next` this far.
const MAX_PAGES = 5;

type BbUser = { uuid: string; username?: string; nickname?: string; display_name?: string };
type BbPage<T> = { values?: T[]; next?: string };

// `source.commit.hash` is the short (12-character) hash Bitbucket gives everywhere in a PR.
type BbPull = {
  id: number;
  title: string;
  state: "OPEN" | "MERGED" | "DECLINED" | "SUPERSEDED";
  source: { branch: { name: string }; commit?: { hash: string } | null };
  destination: { branch: { name: string } };
  links: { html: { href: string } };
  created_on: string;
  updated_on: string;
  closed_on?: string | null;
  participants?: { user: BbUser; approved?: boolean; state?: string | null }[];
};

// A commit status; Bitbucket Pipelines' own point at the pipeline's result page.
type BbStatus = { key: string; name?: string | null; state: string; url?: string | null; description?: string | null; created_on: string };

type BbComment = {
  id: number;
  content: { raw: string };
  user: BbUser;
  created_on: string;
  deleted?: boolean;
  pending?: boolean;
  inline?: { path: string; from?: number | null; to?: number | null } | null;
  links: { html?: { href: string } };
};

type BbRepo = {
  full_name: string;
  is_private: boolean;
  description?: string | null;
  updated_on: string | null;
  mainbranch?: { name: string } | null;
  links: { clone?: { name: string; href: string }[] };
};

type BbStep = { uuid: string; name?: string | null; state?: { name: string; result?: { name: string } | null } | null };

const enc = encodeURIComponent;

function repoPath(r: RepoRef): string {
  const [ws, slug] = r.path.split("/");
  return `/repositories/${enc(ws!)}/${enc(slug!)}`;
}

function toPull(p: BbPull): HostPull {
  const mergedAt = p.state === "MERGED" ? (p.closed_on ?? p.updated_on) : undefined;
  return {
    number: p.id,
    url: p.links.html.href,
    title: p.title,
    state: p.state === "OPEN" ? "open" : p.state === "MERGED" ? "merged" : "closed",
    headSha: p.source.commit?.hash ?? "",
    headBranch: p.source.branch.name,
    base: p.destination.branch.name,
    createdAt: p.created_on,
    ...(mergedAt ? { mergedAt } : {}),
  };
}

function statusState(state: string): PrLoopCheck["state"] {
  if (state === "SUCCESSFUL") return "success";
  if (state === "FAILED") return "failure";
  if (state === "STOPPED") return "neutral";
  return "pending";
}

// The build number of a Bitbucket Pipelines result page: `…/addon/pipelines/home#!/results/42`
// (what Pipelines puts on the commit status) or `…/pipelines/results/42`. An external CI's page
// gives none.
function pipelineNumber(url: string | null | undefined): string | null {
  const m = /^https:\/\/bitbucket\.org\/[^/]+\/[^/]+\/(?:addon\/pipelines\/home#!\/results|pipelines\/results)\/(\d+)(?:[/?#]|$)/.exec(url ?? "");
  return m ? m[1]! : null;
}

export class BitbucketHost implements GitHost {
  readonly provider = "bitbucket" as const;
  readonly host = "bitbucket.org";
  // The pull requests this instance read, for reviews() of the same head.
  private readonly read = new Map<string, BbPull>();

  constructor(private readonly token = "") {}

  // Bitbucket no longer shows `username` to every caller; the nickname stands in.
  async user(): Promise<{ login: string }> {
    const u = await this.get<BbUser>("/user");
    return { login: u.username ?? u.nickname ?? u.display_name ?? u.uuid };
  }

  async repos(): Promise<GitRepo[]> {
    const repos = await this.list<BbRepo>("/repositories?role=member&sort=-updated_on&pagelen=100");
    return repos.map((r) => {
      const https = r.links.clone?.find((c) => c.name === "https")?.href ?? `https://bitbucket.org/${r.full_name}.git`;
      return {
        fullName: r.full_name,
        // Bitbucket names the reading user in the link (`https://user@bitbucket.org/…`).
        cloneUrl: https.replace(/^https:\/\/[^@/]+@/, "https://"),
        private: r.is_private,
        defaultBranch: r.mainbranch?.name ?? "main",
        description: r.description || null,
        pushedAt: r.updated_on,
      };
    });
  }

  async pull(ref: PullRef): Promise<HostPull> {
    const p = await this.get<BbPull>(`${repoPath(ref)}/pullrequests/${ref.number}`);
    this.read.set(`${ref.path}#${ref.number}`, p);
    return toPull(p);
  }

  // Bitbucket's own filter language for the branch; `state` repeated (closed: merged, declined or
  // superseded, as GitHub's closed listing includes merged).
  async pullsByBranch(repo: RepoRef, branch: string, state: "open" | "closed" | "all"): Promise<HostPull[]> {
    const states = state === "open" ? ["OPEN"] : state === "closed" ? ["MERGED", "DECLINED", "SUPERSEDED"] : ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
    const q = new URLSearchParams({ q: `source.branch.name="${branch.replace(/["\\]/g, "\\$&")}"`, pagelen: "50" });
    for (const s of states) q.append("state", s);
    const page = await this.get<BbPage<BbPull>>(`${repoPath(repo)}/pullrequests?${q}`);
    return (page.values ?? []).map(toPull);
  }

  // A 403 (no `read:pipeline`/repository access to statuses) leaves CI marked denied.
  async checks(repo: RepoRef, pull: HostPull): Promise<HostChecks> {
    let statuses: BbStatus[];
    try {
      statuses = await this.list<BbStatus>(`${repoPath(repo)}/commit/${enc(pull.headSha)}/statuses?pagelen=100`);
    } catch (err) {
      if (err instanceof GitHostHttpError && err.status === 403 && !err.rateLimited) return { checks: [], denied: true };
      throw err;
    }
    return {
      checks: statuses.map((s) => {
        const n = pipelineNumber(s.url);
        return {
          name: s.name || s.key,
          state: statusState(s.state),
          ...(s.url ? { url: s.url } : {}),
          ...(s.description ? { summary: s.description } : {}),
          startedAt: s.created_on,
          ...(n ? { id: `pipeline:${n}` } : {}),
        };
      }),
    };
  }

  // Each participant's current verdict, from the pull request (the one pull() read, if this head).
  async reviews(repo: RepoRef, pull: HostPull): Promise<HostReview[]> {
    const cached = this.read.get(`${repo.path}#${pull.number}`);
    const p = cached && cached.source.commit?.hash === pull.headSha ? cached : await this.get<BbPull>(`${repoPath(repo)}/pullrequests/${pull.number}`);
    const reviews: HostReview[] = [];
    for (const x of p.participants ?? []) {
      const user = x.user.nickname ?? x.user.display_name ?? x.user.uuid;
      if (x.state === "changes_requested") reviews.push({ user, state: "CHANGES_REQUESTED" });
      else if (x.approved || x.state === "approved") reviews.push({ user, state: "APPROVED" });
    }
    return reviews;
  }

  // Inline when `inline` is set, else the conversation; deleted and unpublished ones skipped.
  // Trusted per decision 8: a member of the repository's workspace. A token without
  // `read:workspace` (401/403) trusts nobody and says so.
  async comments(repo: RepoRef, pull: HostPull): Promise<HostComments> {
    const raw = (await this.list<BbComment>(`${repoPath(repo)}/pullrequests/${pull.number}/comments?pagelen=100`)).filter((c) => !c.deleted && !c.pending);
    if (!raw.length) return { comments: [] };
    const ws = repo.path.split("/")[0]!;
    let members: Set<string> | null;
    try {
      members = new Set((await this.list<{ user: BbUser }>(`/workspaces/${enc(ws)}/members?pagelen=100`)).map((m) => m.user.uuid));
    } catch (err) {
      if (!(err instanceof GitHostHttpError) || err.rateLimited || (err.status !== 401 && err.status !== 403)) throw err;
      members = null;
    }
    const comments = raw.map((c): PrLoopComment => {
      const kind = c.inline ? "inline" : "conversation";
      const line = c.inline?.to ?? c.inline?.from;
      return {
        key: commentKey(kind, c.id),
        kind,
        id: c.id,
        author: c.user.nickname ?? c.user.display_name ?? c.user.uuid,
        trusted: members?.has(c.user.uuid) ?? false,
        body: c.content.raw,
        url: c.links.html?.href ?? `${pull.url}#comment-${c.id}`,
        createdAt: c.created_on,
        ...(c.inline?.path ? { path: c.inline.path } : {}),
        ...(line ? { line } : {}),
      };
    });
    return { comments, ...(members ? {} : { trustUnknown: true as const }) };
  }

  async openPull(repo: RepoRef, p: { head: string; base: string; title: string; body: string; draft?: boolean }): Promise<HostPull> {
    const body = { title: p.title, description: p.body, source: { branch: { name: p.head } }, destination: { branch: { name: p.base } }, ...(p.draft ? { draft: true } : {}) };
    return toPull(await this.send<BbPull>("POST", `${repoPath(repo)}/pullrequests`, body));
  }

  async editPull(ref: PullRef, p: { title?: string; body?: string }): Promise<HostPull> {
    const body = { ...(p.title !== undefined ? { title: p.title } : {}), ...(p.body !== undefined ? { description: p.body } : {}) };
    return toPull(await this.send<BbPull>("PUT", `${repoPath(ref)}/pullrequests/${ref.number}`, body));
  }

  // Bitbucket threads every comment by its parent, inline or not.
  async reply(ref: PullRef, to: { kind: PrLoopComment["kind"]; id: number }, body: string): Promise<{ url: string }> {
    const made = await this.send<BbComment>("POST", `${repoPath(ref)}/pullrequests/${ref.number}/comments`, { content: { raw: body }, parent: { id: to.id } });
    return { url: made.links.html?.href ?? `${pullWebUrl(ref)}#comment-${made.id}` };
  }

  // `pipeline:<build number>`: the logs of the pipeline's failed steps (every step when none
  // failed), each under its name. An external CI keeps no log in Bitbucket.
  async ciLog(repo: RepoRef, checkId: string): Promise<HostCiLog> {
    const m = /^pipeline:(\d+)$/.exec(checkId);
    if (!m) throw new GitHostRefusal(`unknown check id ${checkId}`);
    const base = `${repoPath(repo)}/pipelines`;
    // The pipeline endpoint takes the build number where it documents the uuid.
    const pipeline = await this.get<{ uuid: string }>(`${base}/${m[1]}`);
    const steps = await this.list<BbStep>(`${base}/${enc(pipeline.uuid)}/steps?pagelen=100`);
    const failed = steps.filter((s) => s.state?.result?.name === "FAILED" || s.state?.result?.name === "ERROR");
    const logs: string[] = [];
    for (const s of failed.length ? failed : steps)
      logs.push(`── ${s.name ?? s.uuid} ──\n${await this.text(`${base}/${enc(pipeline.uuid)}/steps/${enc(s.uuid)}/log`)}`);
    return { text: logs.join("\n").slice(-CI_LOG_TAIL), url: `https://bitbucket.org/${repo.path}/pipelines/results/${m[1]}` };
  }

  // «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 5): Bitbucket Cloud has
  // no pull request attachments, so each new shot is a repository download (`kermanych-<shot>`,
  // served to the repository's readers), and one PR comment holds them all, edited in place on the
  // next publish — a fresh one when the old was deleted.
  async publishEvidence(ref: PullRef, shots: EvidenceShot[], prior: { urls: Record<string, string>; comment?: number }): Promise<EvidencePublication> {
    const urls: Record<string, string> = {};
    for (const s of shots) urls[s.name] = prior.urls[s.name] ?? (await this.upload(ref, s));
    const raw = evidenceMarkdown(shots.map((s) => ({ caption: s.caption, url: urls[s.name]! })), true);
    const comments = `${repoPath(ref)}/pullrequests/${ref.number}/comments`;
    let made: BbComment | null = null;
    if (prior.comment !== undefined)
      made = await this.send<BbComment>("PUT", `${comments}/${prior.comment}`, { content: { raw } }).catch((err: unknown) => {
        if (err instanceof GitHostHttpError && err.status === 404) return null;
        throw err;
      });
    made ??= await this.send<BbComment>("POST", comments, { content: { raw } });
    return { url: made.links.html?.href ?? `${pullWebUrl(ref)}#comment-${made.id}`, urls, comment: made.id };
  }

  private async upload(ref: RepoRef, s: EvidenceShot): Promise<string> {
    const name = `kermanych-${s.name}`;
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(s.bytes)], { type: s.mimeType }), name);
    const res = await fetch(`${API}${repoPath(ref)}/downloads`, {
      method: "POST",
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(GIT_HOST_UPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw BitbucketHost.fail(res);
    return `https://bitbucket.org/${ref.path}/downloads/${enc(name)}`;
  }

  // ── HTTP ─────────────────────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    return { Accept: "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) };
  }

  private static fail(res: Response): GitHostHttpError {
    return new GitHostHttpError(res.status, `Bitbucket ${res.status} ${res.statusText}`.trim(), res.status === 429);
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    return fetch(url, { ...init, headers: { ...this.headers(), ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(GIT_HOST_TIMEOUT_MS) });
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.call(`${API}${path}`);
    if (!res.ok) throw BitbucketHost.fail(res);
    return (await res.json()) as T;
  }

  // Every page's `values`, following `next` up to MAX_PAGES — only on api.bitbucket.org, so the
  // token never leaves for another host.
  private async list<T>(path: string): Promise<T[]> {
    const values: T[] = [];
    let next: string | null = `${API}${path}`;
    for (let i = 0; next && i < MAX_PAGES; i++) {
      const res = await this.call(next);
      if (!res.ok) throw BitbucketHost.fail(res);
      const page = (await res.json()) as BbPage<T>;
      values.push(...(page.values ?? []));
      next = page.next && new URL(page.next).origin === API_URL ? page.next : null;
    }
    return values;
  }

  // A step log answers with a redirect to its storage; fetch follows it.
  private async text(path: string): Promise<string> {
    const res = await this.call(`${API}${path}`);
    if (!res.ok) throw BitbucketHost.fail(res);
    return res.text();
  }

  // A write. Bitbucket says why it refuses in `error.message` (and `error.fields`): a branch that
  // does not exist, no changes between the branches.
  private async send<T>(method: "POST" | "PUT", path: string, body: unknown): Promise<T> {
    const res = await this.call(`${API}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 400 || res.status === 409 || res.status === 422) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string; fields?: Record<string, string[] | string> } };
      const fields = Object.entries(err.error?.fields ?? {}).map(([k, v]) => `${k}: ${[v].flat().join(", ")}`);
      const why = [err.error?.message, ...fields].filter(Boolean).join("; ");
      throw new GitHostRefusal(`Bitbucket refused: ${why || `${res.status} ${res.statusText}`.trim()}`);
    }
    if (!res.ok) throw BitbucketHost.fail(res);
    return (await res.json()) as T;
  }
}
