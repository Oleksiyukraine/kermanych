import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRef, RepoRef } from "@kermanych/core";
import { GitHostRefusal, hostFailure, type HostPull } from "../src/git-host";
import { GitlabHost } from "../src/git-host/gitlab";

// GitLab's GitHost (docs/specs/2026-12-07-git-providers.md, decision 12) on fixtures shaped from
// docs.gitlab.com/api (merge_requests, commits statuses, discussions, members, approvals, jobs).
const HOST = "gitlab.example.org";
const REPO: RepoRef = { provider: "gitlab", host: HOST, path: "g/sub/r" };
const REF: PullRef = { ...REPO, number: 3 };
const P = "/api/v4/projects/g%2Fsub%2Fr";
const SHA = "b".repeat(40);

type Seen = { method: string; path: string; headers: Record<string, string>; body?: unknown };
let seen: Seen[];
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function stub(routes: Record<string, (u: URL) => Response>): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    seen.push({ method, path: u.pathname + u.search, headers: { ...(init.headers as Record<string, string>) }, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    expect(u.origin).toBe(`https://${HOST}`);
    const route = routes[`${method} ${u.pathname}`];
    return route ? route(u) : json({ message: "404 Not Found" }, 404);
  });
}

beforeEach(() => {
  seen = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const mr = (over: Record<string, unknown> = {}) => ({
  id: 99,
  iid: 3,
  project_id: 5,
  title: "Add a thing",
  state: "opened",
  created_at: "2026-12-01T10:00:00.000Z",
  merged_at: null,
  target_branch: "main",
  source_branch: "kermanych/s1",
  sha: SHA,
  web_url: `https://${HOST}/g/sub/r/-/merge_requests/3`,
  detailed_merge_status: "mergeable",
  has_conflicts: false,
  ...over,
});
const user = (id: number, username: string, bot?: boolean) => ({ id, username, name: username, state: "active", ...(bot !== undefined ? { bot } : {}) });
const PULL: HostPull = { number: 3, url: `https://${HOST}/g/sub/r/-/merge_requests/3`, state: "open", title: "t", headSha: SHA, headBranch: "kermanych/s1", base: "main", createdAt: "c" };

// A poll of «Петля після ПР»: the pull request, its CI, its reviews and its comments.
const pollRoutes = (): Record<string, (u: URL) => Response> => ({
  [`GET ${P}/merge_requests/3`]: () => json(mr()),
  [`GET ${P}/repository/commits/${SHA}/statuses`]: () =>
    json([
      { id: 90, name: "test", status: "failed", allow_failure: false, target_url: `https://${HOST}/g/sub/r/-/jobs/90`, description: null, created_at: "2026-12-01T10:01:00Z", started_at: "2026-12-01T10:02:00Z" },
      { id: 91, name: "test", status: "success", allow_failure: false, target_url: `https://${HOST}/g/sub/r/-/jobs/91`, description: null, created_at: "2026-12-01T10:05:00Z", started_at: null },
      { id: 92, name: "lint", status: "failed", allow_failure: true, target_url: `https://${HOST}/g/sub/r/-/jobs/92`, description: null, created_at: "c", started_at: "s" },
      { id: 93, name: "jenkins", status: "running", target_url: "https://jenkins.example.org/job/7", description: "Building", created_at: "c", started_at: null },
      { id: 94, name: "deploy", status: "manual", target_url: `https://${HOST}/g/sub/r/-/jobs/94`, description: null, created_at: "c", started_at: null },
      { id: 95, name: "docs", status: "canceled", target_url: null, description: null, created_at: "c", started_at: null },
    ]),
  [`GET ${P}/merge_requests/3/approvals`]: () => json({ approved: true, approved_by: [{ user: user(1, "alice") }] }),
  [`GET ${P}/merge_requests/3/reviewers`]: () =>
    json([
      { user: user(2, "bob"), state: "requested_changes", created_at: "c" },
      { user: user(1, "alice"), state: "approved", created_at: "c" },
    ]),
  [`GET ${P}/merge_requests/3/discussions`]: () =>
    json([
      { id: "d1", individual_note: true, notes: [{ id: 301, type: null, body: "added 1 commit", author: user(1, "alice"), created_at: "c1", system: true }] },
      {
        id: "d2",
        individual_note: false,
        notes: [
          { id: 302, type: "DiffNote", body: "rename this", author: user(1, "alice"), created_at: "c2", system: false, position: { new_path: "src/a.ts", old_path: "src/a.ts", new_line: 12, old_line: null } },
          { id: 303, type: "DiffNote", body: "and this", author: user(3, "guest"), created_at: "c3", system: false, position: { new_path: "src/a.ts", old_path: "src/a.ts", new_line: null, old_line: 4 } },
        ],
      },
      { id: "d3", individual_note: true, notes: [{ id: 304, type: null, body: "please add tests", author: user(4, "project_5_bot_abc", true), created_at: "c4", system: false }] },
      { id: "d4", individual_note: true, notes: [{ id: 305, type: null, body: "drive-by", author: user(5, "stranger"), created_at: "c5", system: false }] },
      { id: "d5", individual_note: true, notes: [{ id: 306, type: null, body: "again", author: user(1, "alice"), created_at: "c6", system: false }] },
    ]),
  [`GET ${P}/members/all/1`]: () => json({ id: 1, username: "alice", access_level: 30 }),
  [`GET ${P}/members/all/3`]: () => json({ id: 3, username: "guest", access_level: 20 }),
});

describe("GitlabHost", () => {
  it.each([
    ["an access token", "glpat-x"],
    ["a Git account's OAuth token", "0a1b2c3d4e5f"],
  ])("sends %s as Authorization: Bearer", async (_kind, token) => {
    stub({ "GET /api/v4/user": () => json(user(1, "alice")) });
    expect(await new GitlabHost(HOST, token).user()).toEqual({ login: "alice" });
    expect(seen[0]!.headers).toEqual({ Authorization: `Bearer ${token}` });
  });

  it("maps 401/403/404/429", async () => {
    const fail = (status: number, headers: Record<string, string> = {}) => {
      stub({ "GET /api/v4/user": () => json({ message: "x" }, status, headers) });
      return new GitlabHost(HOST, "t").user().catch((e: unknown) => hostFailure(e));
    };
    expect(await fail(401)).toBe("no_access");
    expect(await fail(403)).toBe("no_access");
    expect(await fail(404)).toBe("no_access");
    expect(await fail(429)).toBe("rate_limited");
    expect(await fail(403, { "RateLimit-Remaining": "0" })).toBe("rate_limited");
  });

  it.each([
    [{ state: "opened", detailed_merge_status: "mergeable" }, { state: "open", mergeable: "clean" }],
    [{ state: "opened", detailed_merge_status: "conflict", has_conflicts: true }, { state: "open", mergeable: "conflict" }],
    [{ state: "opened", detailed_merge_status: "not_approved", has_conflicts: true }, { state: "open", mergeable: "conflict" }],
    [{ state: "opened", detailed_merge_status: "checking" }, { state: "open", mergeable: "unknown" }],
    [{ state: "opened", detailed_merge_status: "unchecked" }, { state: "open", mergeable: "unknown" }],
    [{ state: "merged", merged_at: "2026-12-02T00:00:00Z" }, { state: "merged", mergedAt: "2026-12-02T00:00:00Z" }],
    [{ state: "closed" }, { state: "closed" }],
    [{ state: "locked" }, { state: "open" }],
  ])("maps a merge request %j", async (over, want) => {
    stub({ [`GET ${P}/merge_requests/3`]: () => json(mr(over)) });
    const pull = await new GitlabHost(HOST, "t").pull(REF);
    expect(pull).toMatchObject({ number: 3, headSha: SHA, headBranch: "kermanych/s1", base: "main", url: mr().web_url, ...want });
  });

  it("lists a branch's merge requests; closed includes merged", async () => {
    stub({ [`GET ${P}/merge_requests`]: () => json([mr({ iid: 1, state: "merged" }), mr({ iid: 2, state: "closed" }), mr({ iid: 3, state: "opened" })]) });
    const h = new GitlabHost(HOST, "t");
    expect((await h.pullsByBranch(REPO, "kermanych/s1", "closed")).map((p) => [p.number, p.state])).toEqual([
      [1, "merged"],
      [2, "closed"],
    ]);
    await h.pullsByBranch(REPO, "kermanych/s1", "open");
    const q = seen.map((s) => new URLSearchParams(s.path.split("?")[1]));
    expect([q[0]!.get("source_branch"), q[0]!.get("state")]).toEqual(["kermanych/s1", "all"]);
    expect(q[1]!.get("state")).toBe("opened");
    expect((await h.pullsByBranch(REPO, "b", "all")).every((p) => p.mergeable === undefined)).toBe(true);
  });

  it("maps the head's statuses: the newest per name, a job's id, external ones without", async () => {
    stub(pollRoutes());
    const { checks } = await new GitlabHost(HOST, "t").checks(REPO, PULL);
    expect(checks).toEqual([
      { name: "test", state: "success", url: `https://${HOST}/g/sub/r/-/jobs/91`, startedAt: "2026-12-01T10:05:00Z", id: "job:91" },
      { name: "lint", state: "neutral", url: `https://${HOST}/g/sub/r/-/jobs/92`, startedAt: "s", id: "job:92" },
      { name: "jenkins", state: "pending", url: "https://jenkins.example.org/job/7", summary: "Building", startedAt: "c" },
      { name: "deploy", state: "pending", url: `https://${HOST}/g/sub/r/-/jobs/94`, startedAt: "c", id: "job:94" },
      { name: "docs", state: "neutral", startedAt: "c" },
    ]);
    expect(seen[0]!.path).toContain("all=true");
  });

  it("a 403 on statuses leaves CI denied", async () => {
    stub({ [`GET ${P}/repository/commits/${SHA}/statuses`]: () => json({ message: "403 Forbidden" }, 403) });
    expect(await new GitlabHost(HOST, "t").checks(REPO, PULL)).toEqual({ checks: [], denied: true });
  });

  it("reads approvals and requested changes", async () => {
    stub(pollRoutes());
    expect(await new GitlabHost(HOST, "t").reviews(REPO, PULL)).toEqual([
      { user: "alice", state: "APPROVED" },
      { user: "bob", state: "CHANGES_REQUESTED" },
    ]);
  });

  it("maps discussions: system notes skipped, diff notes inline, trust by Developer+ or bot", async () => {
    stub(pollRoutes());
    const { comments, trustUnknown } = await new GitlabHost(HOST, "t").comments(REPO, PULL);
    expect(trustUnknown).toBeUndefined();
    expect(comments.map((c) => [c.key, c.author, c.trusted, c.path, c.line])).toEqual([
      ["inline:302", "alice", true, "src/a.ts", 12],
      ["inline:303", "guest", false, "src/a.ts", 4],
      ["conversation:304", "project_5_bot_abc", true, undefined, undefined],
      ["conversation:305", "stranger", false, undefined, undefined],
      ["conversation:306", "alice", true, undefined, undefined],
    ]);
    expect(comments[0]!.url).toBe(`${PULL.url}#note_302`);
    // Each author's membership is asked once; the bot's not at all.
    expect(seen.filter((s) => s.path.includes("/members/all/")).map((s) => s.path.split("/").pop())).toEqual(["1", "3", "5"]);
  });

  it("a token that may not read members trusts nobody and says so", async () => {
    stub({ ...pollRoutes(), [`GET ${P}/members/all/1`]: () => json({}, 403), [`GET ${P}/members/all/3`]: () => json({}, 403), [`GET ${P}/members/all/5`]: () => json({}, 403) });
    const { comments, trustUnknown } = await new GitlabHost(HOST, "t").comments(REPO, PULL);
    expect(trustUnknown).toBe(true);
    expect(comments.filter((c) => c.trusted).map((c) => c.author)).toEqual(["project_5_bot_abc"]);
  });

  it("opens a draft as a `Draft:` title and edits title and description", async () => {
    stub({ [`POST ${P}/merge_requests`]: () => json(mr({ title: "Draft: T" }), 201), [`PUT ${P}/merge_requests/3`]: () => json(mr({ title: "T2" })) });
    const h = new GitlabHost(HOST, "t");
    expect(await h.openPull(REPO, { head: "kermanych/s1", base: "main", title: "T", body: "B", draft: true })).toMatchObject({ number: 3, title: "Draft: T", url: mr().web_url });
    await h.editPull(REF, { title: "T2", body: "B2" });
    expect(seen.map((s) => [s.method, s.body])).toEqual([
      ["POST", { source_branch: "kermanych/s1", target_branch: "main", title: "Draft: T", description: "B" }],
      ["PUT", { title: "T2", description: "B2" }],
    ]);
  });

  it("a 409 on open is a refusal in GitLab's words", async () => {
    stub({ [`POST ${P}/merge_requests`]: () => json({ message: ["Another open merge request already exists for this source branch: !1"] }, 409) });
    const err = await new GitlabHost(HOST, "t").openPull(REPO, { head: "b", base: "main", title: "T", body: "" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHostRefusal);
    expect((err as Error).message).toBe("GitLab refused: Another open merge request already exists for this source branch: !1");
  });

  it("answers an inline note in its discussion and anything else as a new note", async () => {
    stub({
      ...pollRoutes(),
      [`POST ${P}/merge_requests/3/discussions/d2/notes`]: () => json({ id: 400 }, 201),
      [`POST ${P}/merge_requests/3/notes`]: () => json({ id: 401 }, 201),
    });
    const h = new GitlabHost(HOST, "t");
    expect(await h.reply(REF, { kind: "inline", id: 303 }, "done")).toEqual({ url: `https://${HOST}/g/sub/r/-/merge_requests/3#note_400` });
    expect(await h.reply(REF, { kind: "conversation", id: 305 }, "ok")).toEqual({ url: `https://${HOST}/g/sub/r/-/merge_requests/3#note_401` });
    expect(seen.filter((s) => s.method === "POST").map((s) => [s.path, s.body])).toEqual([
      [`${P}/merge_requests/3/discussions/d2/notes`, { body: "done" }],
      [`${P}/merge_requests/3/notes`, { body: "ok" }],
    ]);
  });

  it("reads a job's trace tail; an external status has no log", async () => {
    stub({ [`GET ${P}/jobs/91/trace`]: () => new Response("x".repeat(70_000) + "FAILED at the end", { status: 200 }) });
    const h = new GitlabHost(HOST, "t");
    const log = await h.ciLog(REPO, "job:91");
    expect(log.url).toBe(`https://${HOST}/g/sub/r/-/jobs/91`);
    expect(log.text!.endsWith("FAILED at the end")).toBe(true);
    expect(log.text!.length).toBe(60_000);
    await expect(h.ciLog(REPO, "check:1")).rejects.toBeInstanceOf(GitHostRefusal);
  });

  it("lists repositories by x-next-page, at most five pages", async () => {
    stub({
      "GET /api/v4/projects": (u) => {
        const page = Number(u.searchParams.get("page"));
        const repo = { path_with_namespace: `g/r${page}`, http_url_to_repo: `https://${HOST}/g/r${page}.git`, visibility: page === 1 ? "public" : "internal", default_branch: "main", description: null, last_activity_at: `2026-12-0${page}T00:00:00Z` };
        return json([repo], 200, { "x-next-page": String(page + 1) });
      },
    });
    const repos = await new GitlabHost(HOST, "t").repos();
    expect(seen).toHaveLength(5);
    expect(repos.map((r) => [r.fullName, r.private])).toEqual([
      ["g/r5", true],
      ["g/r4", true],
      ["g/r3", true],
      ["g/r2", true],
      ["g/r1", false],
    ]);
    expect(new URLSearchParams(seen[0]!.path.split("?")[1]).get("membership")).toBe("true");
  });

  // Decision 13: the requests one loop poll makes.
  it("one poll costs pull + statuses + approvals + reviewers + discussions + one members read per human author", async () => {
    stub(pollRoutes());
    const h = new GitlabHost(HOST, "t");
    const pull = await h.pull(REF);
    await Promise.all([h.checks(REPO, pull), h.reviews(REPO, pull), h.comments(REPO, pull)]);
    expect(seen).toHaveLength(5 + 3);
  });
});
