import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRef, RepoRef } from "@kermanych/core";
import { GitHostRefusal, hostFailure } from "../src/git-host";
import { BitbucketHost } from "../src/git-host/bitbucket";

// Bitbucket Cloud's GitHost (docs/specs/2026-12-07-git-providers.md, decision 12) on fixtures shaped
// from developer.atlassian.com/cloud/bitbucket/rest (pullrequests, commit statuses, workspaces,
// pipelines).
const REPO: RepoRef = { provider: "bitbucket", host: "bitbucket.org", path: "ws/slug" };
const REF: PullRef = { ...REPO, number: 4 };
const R = "/2.0/repositories/ws/slug";
const SHA = "c0ffee123456";
const WEB = "https://bitbucket.org/ws/slug/pull-requests/4";

type Seen = { method: string; url: string; path: string; headers: Record<string, string>; body?: unknown };
let seen: Seen[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const page = <T>(values: T[], next?: string) => json({ pagelen: 10, values, ...(next ? { next } : {}) });

function stub(routes: Record<string, (u: URL) => Response>): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    seen.push({ method, url, path: u.pathname + u.search, headers: { ...(init.headers as Record<string, string>) }, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const route = routes[`${method} ${u.pathname}`];
    return route ? route(u) : json({ type: "error", error: { message: "Not found" } }, 404);
  });
}

beforeEach(() => {
  seen = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const bbUser = (uuid: string, nickname: string) => ({ type: "user", uuid, nickname, display_name: nickname, account_id: uuid });
const pr = (over: Record<string, unknown> = {}) => ({
  type: "pullrequest",
  id: 4,
  title: "Add a thing",
  state: "OPEN",
  source: { branch: { name: "kermanych/s1" }, commit: { hash: SHA } },
  destination: { branch: { name: "main" }, commit: { hash: "deadbeef0000" } },
  links: { html: { href: WEB } },
  created_on: "2026-12-01T10:00:00.000000+00:00",
  updated_on: "2026-12-02T10:00:00.000000+00:00",
  participants: [
    { user: bbUser("{a}", "alice"), role: "REVIEWER", approved: true, state: "approved" },
    { user: bbUser("{b}", "bob"), role: "REVIEWER", approved: false, state: "changes_requested" },
    { user: bbUser("{c}", "carol"), role: "PARTICIPANT", approved: false, state: null },
  ],
  ...over,
});

const pollRoutes = (): Record<string, (u: URL) => Response> => ({
  [`GET ${R}/pullrequests/4`]: () => json(pr()),
  [`GET ${R}/commit/${SHA}/statuses`]: () =>
    page([
      { type: "build", key: "4a1b", name: "Pipeline #42 for kermanych/s1", state: "FAILED", url: "https://bitbucket.org/ws/slug/addon/pipelines/home#!/results/42", description: "Failed", created_on: "c1" },
      { type: "build", key: "jenkins", name: "Jenkins", state: "INPROGRESS", url: "https://jenkins.example.org/job/7", description: null, created_on: "c2" },
      { type: "build", key: "lint", name: "", state: "STOPPED", url: null, created_on: "c3" },
      { type: "build", key: "ok", name: "OK", state: "SUCCESSFUL", url: "https://bitbucket.org/ws/slug/pipelines/results/43", created_on: "c4" },
    ]),
  [`GET ${R}/pullrequests/4/comments`]: () =>
    page([
      { id: 11, content: { raw: "rename this" }, user: bbUser("{a}", "alice"), created_on: "c1", inline: { path: "src/a.ts", from: null, to: 12 }, links: { html: { href: `${WEB}#comment-11` } } },
      { id: 12, content: { raw: "old line" }, user: bbUser("{x}", "stranger"), created_on: "c2", inline: { path: "src/a.ts", from: 4, to: null }, links: { html: { href: `${WEB}#comment-12` } } },
      { id: 13, content: { raw: "" }, user: bbUser("{a}", "alice"), created_on: "c3", deleted: true, links: {} },
      { id: 14, content: { raw: "looks good" }, user: bbUser("{b}", "bob"), created_on: "c4", links: { html: { href: `${WEB}#comment-14` } } },
    ]),
  "GET /2.0/workspaces/ws/members": () => page([{ type: "workspace_membership", user: bbUser("{a}", "alice") }, { type: "workspace_membership", user: bbUser("{b}", "bob") }]),
});

describe("BitbucketHost", () => {
  it("reads the user with a Bearer token and maps 401/403/404/429", async () => {
    stub({ "GET /2.0/user": () => json({ uuid: "{a}", nickname: "alice", display_name: "Alice" }) });
    expect(await new BitbucketHost("ATATT-x").user()).toEqual({ login: "alice" });
    expect(seen[0]!.headers.Authorization).toBe("Bearer ATATT-x");
    expect(seen[0]!.url).toBe("https://api.bitbucket.org/2.0/user");

    const fail = (status: number) => {
      stub({ "GET /2.0/user": () => json({ type: "error" }, status) });
      return new BitbucketHost("t").user().catch((e: unknown) => hostFailure(e));
    };
    expect(await fail(401)).toBe("no_access");
    expect(await fail(403)).toBe("no_access");
    expect(await fail(404)).toBe("no_access");
    expect(await fail(429)).toBe("rate_limited");
  });

  it.each([
    [{ state: "OPEN" }, { state: "open" }],
    [{ state: "MERGED" }, { state: "merged", mergedAt: "2026-12-02T10:00:00.000000+00:00" }],
    [{ state: "DECLINED" }, { state: "closed" }],
    [{ state: "SUPERSEDED" }, { state: "closed" }],
  ])("maps a pull request %j, mergeable left to the loop", async (over, want) => {
    stub({ [`GET ${R}/pullrequests/4`]: () => json(pr(over)) });
    const pull = await new BitbucketHost("t").pull(REF);
    expect(pull).toMatchObject({ number: 4, url: WEB, headSha: SHA, headBranch: "kermanych/s1", base: "main", ...want });
    expect(pull.mergeable).toBeUndefined();
  });

  it("looks a branch up by Bitbucket's filter; closed is merged, declined or superseded", async () => {
    stub({ [`GET ${R}/pullrequests`]: () => page([pr({ state: "MERGED" })]) });
    const h = new BitbucketHost("t");
    expect((await h.pullsByBranch(REPO, 'kermanych/s"1', "closed")).map((p) => p.state)).toEqual(["merged"]);
    await h.pullsByBranch(REPO, "kermanych/s1", "open");
    const q = seen.map((s) => new URL(s.url).searchParams);
    expect(q[0]!.get("q")).toBe('source.branch.name="kermanych/s\\"1"');
    expect(q[0]!.getAll("state")).toEqual(["MERGED", "DECLINED", "SUPERSEDED"]);
    expect(q[1]!.getAll("state")).toEqual(["OPEN"]);
  });

  it("maps commit statuses; a Pipelines result carries its build number", async () => {
    stub(pollRoutes());
    expect((await new BitbucketHost("t").checks(REPO, { ...(await new BitbucketHost("t").pull(REF)) })).checks).toEqual([
      { name: "Pipeline #42 for kermanych/s1", state: "failure", url: "https://bitbucket.org/ws/slug/addon/pipelines/home#!/results/42", summary: "Failed", startedAt: "c1", id: "pipeline:42" },
      { name: "Jenkins", state: "pending", url: "https://jenkins.example.org/job/7", startedAt: "c2" },
      { name: "lint", state: "neutral", startedAt: "c3" },
      { name: "OK", state: "success", url: "https://bitbucket.org/ws/slug/pipelines/results/43", startedAt: "c4", id: "pipeline:43" },
    ]);
  });

  it("reads participants' verdicts", async () => {
    stub(pollRoutes());
    const h = new BitbucketHost("t");
    expect(await h.reviews(REPO, await h.pull(REF))).toEqual([
      { user: "alice", state: "APPROVED" },
      { user: "bob", state: "CHANGES_REQUESTED" },
    ]);
  });

  it("maps comments: deleted skipped, inline with path and line, trust by workspace membership", async () => {
    stub(pollRoutes());
    const h = new BitbucketHost("t");
    const { comments, trustUnknown } = await h.comments(REPO, await h.pull(REF));
    expect(trustUnknown).toBeUndefined();
    expect(comments.map((c) => [c.key, c.author, c.trusted, c.path, c.line, c.url])).toEqual([
      ["inline:11", "alice", true, "src/a.ts", 12, `${WEB}#comment-11`],
      ["inline:12", "stranger", false, "src/a.ts", 4, `${WEB}#comment-12`],
      ["conversation:14", "bob", true, undefined, undefined, `${WEB}#comment-14`],
    ]);
  });

  it("a token without read:workspace trusts nobody and says so", async () => {
    stub({ ...pollRoutes(), "GET /2.0/workspaces/ws/members": () => json({ type: "error", error: { message: "Forbidden" } }, 403) });
    const h = new BitbucketHost("t");
    const { comments, trustUnknown } = await h.comments(REPO, await h.pull(REF));
    expect(trustUnknown).toBe(true);
    expect(comments.some((c) => c.trusted)).toBe(false);
  });

  it("opens, edits and replies with Bitbucket's bodies", async () => {
    stub({
      [`POST ${R}/pullrequests`]: () => json(pr(), 201),
      [`PUT ${R}/pullrequests/4`]: () => json(pr({ title: "T2" })),
      [`POST ${R}/pullrequests/4/comments`]: () => json({ id: 15, content: { raw: "done" }, user: bbUser("{a}", "alice"), created_on: "c", links: { html: { href: `${WEB}#comment-15` } } }, 201),
    });
    const h = new BitbucketHost("t");
    expect(await h.openPull(REPO, { head: "kermanych/s1", base: "main", title: "T", body: "B", draft: true })).toMatchObject({ number: 4, url: WEB });
    await h.editPull(REF, { body: "B2" });
    expect(await h.reply(REF, { kind: "inline", id: 11 }, "done")).toEqual({ url: `${WEB}#comment-15` });
    await h.reply(REF, { kind: "conversation", id: 14 }, "ok");
    expect(seen.map((s) => [s.method, s.body])).toEqual([
      ["POST", { title: "T", description: "B", source: { branch: { name: "kermanych/s1" } }, destination: { branch: { name: "main" } }, draft: true }],
      ["PUT", { description: "B2" }],
      ["POST", { content: { raw: "done" }, parent: { id: 11 } }],
      ["POST", { content: { raw: "ok" }, parent: { id: 14 } }],
    ]);
  });

  it("a 400 on open is a refusal in Bitbucket's words", async () => {
    stub({ [`POST ${R}/pullrequests`]: () => json({ type: "error", error: { message: "There are no changes to be pulled", fields: { source: ["branch not found"] } } }, 400) });
    const err = await new BitbucketHost("t").openPull(REPO, { head: "b", base: "main", title: "T", body: "" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHostRefusal);
    expect((err as Error).message).toBe("Bitbucket refused: There are no changes to be pulled; source: branch not found");
  });

  it("reads the failed steps' logs of a pipeline; an external status has no log", async () => {
    const U = "%7B11111111-2222%7D";
    stub({
      [`GET ${R}/pipelines/42`]: () => json({ uuid: "{11111111-2222}", build_number: 42 }),
      [`GET ${R}/pipelines/${U}/steps`]: () =>
        page([
          { uuid: "{s1}", name: "Build", state: { name: "COMPLETED", result: { name: "SUCCESSFUL" } } },
          { uuid: "{s2}", name: "Test", state: { name: "COMPLETED", result: { name: "FAILED" } } },
        ]),
      [`GET ${R}/pipelines/${U}/steps/%7Bs2%7D/log`]: () => new Response("npm test\n1 failing", { status: 200 }),
    });
    const h = new BitbucketHost("t");
    expect(await h.ciLog(REPO, "pipeline:42")).toEqual({ text: "── Test ──\nnpm test\n1 failing", url: "https://bitbucket.org/ws/slug/pipelines/results/42" });
    expect(seen.map((s) => s.path)).toContain(`${R}/pipelines/%7B11111111-2222%7D/steps/%7Bs2%7D/log`);
    await expect(h.ciLog(REPO, "job:1")).rejects.toBeInstanceOf(GitHostRefusal);
  });

  it("follows `next` on api.bitbucket.org only, at most five pages", async () => {
    const repo = (n: number) => ({ full_name: `ws/r${n}`, is_private: n % 2 === 0, description: "", updated_on: `u${n}`, mainbranch: { name: "main" }, links: { clone: [{ name: "https", href: `https://alice@bitbucket.org/ws/r${n}.git` }, { name: "ssh", href: `git@bitbucket.org:ws/r${n}.git` }] } });
    stub({ "GET /2.0/repositories": (u) => {
      const n = Number(u.searchParams.get("page") ?? "1");
      return page([repo(n)], `https://api.bitbucket.org/2.0/repositories?role=member&page=${n + 1}`);
    } });
    const repos = await new BitbucketHost("t").repos();
    expect(seen).toHaveLength(5);
    expect(repos[0]).toEqual({ fullName: "ws/r1", cloneUrl: "https://bitbucket.org/ws/r1.git", private: false, defaultBranch: "main", description: null, pushedAt: "u1" });
    expect(new URL(seen[0]!.url).searchParams.get("role")).toBe("member");

    seen = [];
    stub({ "GET /2.0/repositories": () => page([repo(1)], "https://evil.example/2.0/repositories?page=2") });
    await new BitbucketHost("t").repos();
    expect(seen).toHaveLength(1);
  });

  // Decision 13: the requests one loop poll makes. reviews() reuses the pull request pull() read.
  it("one poll costs pull + statuses + comments + workspace members", async () => {
    stub(pollRoutes());
    const h = new BitbucketHost("t");
    const pull = await h.pull(REF);
    await Promise.all([h.checks(REPO, pull), h.reviews(REPO, pull), h.comments(REPO, pull)]);
    expect(seen.map((s) => s.path.split("?")[0])).toEqual([`${R}/pullrequests/4`, `${R}/commit/${SHA}/statuses`, `${R}/pullrequests/4/comments`, "/2.0/workspaces/ws/members"]);
  });
});
