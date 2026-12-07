import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoRef } from "@kermanych/core";
import { GitHostEtagCache, GitHostRefusal, hostFailure } from "../src/git-host";
import { GithubHost } from "../src/git-host/github";

// GitHub's GitHost (docs/specs/2026-12-07-git-providers.md) on recorded-shape fixtures.
const REPO: RepoRef = { provider: "github", host: "github.com", path: "o/r" };
const SHA = "a".repeat(40);
const PULL = { number: 7, url: "https://github.com/o/r/pull/7", state: "open" as const, title: "t", headSha: SHA, headBranch: "b", base: "main", createdAt: "2026-12-01T00:00:00Z" };

type Seen = { method: string; path: string; headers: Record<string, string>; body?: unknown };
let seen: Seen[];
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// A fake api.github.com: `routes` maps "METHOD /path" (no query) to an answer.
function stub(routes: Record<string, (u: URL) => Response>): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    seen.push({ method, path: u.pathname + u.search, headers: { ...(init.headers as Record<string, string>) }, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const route = routes[`${method} ${u.pathname}`];
    return route ? route(u) : new Response("", { status: 404, statusText: "Not Found" });
  });
}

beforeEach(() => {
  seen = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GithubHost", () => {
  it("a 304 to If-None-Match reuses the cached body; the token is hashed, not kept", async () => {
    let n = 0;
    stub({
      "GET /repos/o/r/pulls/7/reviews": () => json([]),
      "GET /repos/o/r/pulls/7/comments": () => json([]),
      "GET /repos/o/r/issues/7/comments": () =>
        n++ === 0
          ? json([{ id: 1, user: { login: "u", type: "User" }, body: "hi", html_url: "h", created_at: "c", author_association: "MEMBER" }], 200, { etag: '"v1"' })
          : new Response(null, { status: 304 }),
    });
    const cache = new GitHostEtagCache();
    const h = new GithubHost("ghp_secret", cache);
    const first = await h.comments(REPO, PULL);
    const second = await h.comments(REPO, PULL);
    expect(second).toEqual(first);
    expect(first.comments).toMatchObject([{ kind: "conversation", id: 1, trusted: true, body: "hi" }]);
    const conv = seen.filter((s) => s.path.startsWith("/repos/o/r/issues/7/comments"));
    expect(conv[0]!.headers["If-None-Match"]).toBeUndefined();
    expect(conv[1]!.headers["If-None-Match"]).toBe('"v1"');
    expect(cache.key("ghp_secret", "/x")).not.toContain("ghp_secret");
  });

  it("follows Link rel=next on api.github.com only", async () => {
    const comment = (id: number) => ({ id, user: { login: "u" }, body: "b", html_url: "h", created_at: "c", path: "f.ts", line: id });
    stub({
      "GET /repos/o/r/pulls/7/reviews": () => json([]),
      "GET /repos/o/r/issues/7/comments": () => json([]),
      "GET /repos/o/r/pulls/7/comments": (u) => {
        const page = Number(u.searchParams.get("page") ?? "1");
        const link = page === 1 ? '<https://api.github.com/repos/o/r/pulls/7/comments?per_page=100&page=2>; rel="next"' : '<https://evil.example/x?page=3>; rel="next"';
        return json([comment(page)], 200, { link });
      },
    });
    const { comments } = await new GithubHost("t").comments(REPO, PULL);
    expect(comments.map((c) => [c.kind, c.id, c.line])).toEqual([
      ["inline", 1, 1],
      ["inline", 2, 2],
    ]);
    expect(seen.filter((s) => s.path.includes("/pulls/7/comments"))).toHaveLength(2);
  });

  it("a 422 on open is a refusal in GitHub's words", async () => {
    stub({ "POST /repos/o/r/pulls": () => json({ message: "Validation Failed", errors: [{ message: "A pull request already exists for o:b." }] }, 422) });
    const err = await new GithubHost("t").openPull(REPO, { head: "b", base: "main", title: "T", body: "B", draft: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHostRefusal);
    expect((err as Error).message).toBe("GitHub refused: Validation Failed: A pull request already exists for o:b.");
    expect(seen[0]!.body).toEqual({ title: "T", head: "b", base: "main", body: "B", draft: true });
  });

  it("answers an inline comment in its thread and anything else in the conversation", async () => {
    stub({
      "POST /repos/o/r/pulls/7/comments/5/replies": () => json({ html_url: "https://github.com/o/r/pull/7#discussion_r6" }, 201),
      "POST /repos/o/r/issues/7/comments": () => json({ html_url: "https://github.com/o/r/pull/7#issuecomment-8" }, 201),
    });
    const h = new GithubHost("t");
    const ref = { ...REPO, number: 7 };
    expect(await h.reply(ref, { kind: "inline", id: 5 }, "fixed")).toEqual({ url: "https://github.com/o/r/pull/7#discussion_r6" });
    expect(await h.reply(ref, { kind: "review", id: 9 }, "ok")).toEqual({ url: "https://github.com/o/r/pull/7#issuecomment-8" });
    expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([
      ["POST", "/repos/o/r/pulls/7/comments/5/replies", { body: "fixed" }],
      ["POST", "/repos/o/r/issues/7/comments", { body: "ok" }],
    ]);
  });

  it("refused check runs fall back to the head's GitHub Actions jobs", async () => {
    stub({
      [`GET /repos/o/r/commits/${SHA}/check-runs`]: () => json({ message: "Resource not accessible" }, 403),
      [`GET /repos/o/r/commits/${SHA}/status`]: () => json({ statuses: [{ context: "ext", state: "success", target_url: "https://ci/1", description: "ok", created_at: "c" }] }),
      "GET /repos/o/r/actions/runs": () => json({ workflow_runs: [{ id: 11, name: "CI", status: "completed", conclusion: "failure", html_url: "r", created_at: "c" }] }),
      "GET /repos/o/r/actions/runs/11/jobs": () => json({ jobs: [{ id: 21, name: "test", status: "completed", conclusion: "failure", html_url: "j", started_at: "s" }] }),
    });
    expect(await new GithubHost("t").checks(REPO, PULL)).toEqual({
      checks: [
        { name: "test", state: "failure", url: "j", startedAt: "s", id: "check:21" },
        { name: "ext", state: "success", url: "https://ci/1", summary: "ok", startedAt: "c" },
      ],
      via: "actions",
    });
  });

  it("a 403 with no budget left is a spent rate limit, not no access", async () => {
    stub({ "GET /user": () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) });
    expect(hostFailure(await new GithubHost("t").user().catch((e: unknown) => e))).toBe("rate_limited");
  });
});
