// apps/api/test/supervisor.pr-merged.spec.ts
// The merged-PR check and «Закрити задачу» (docs/specs/2026-10-26-pr-merged-close-prompt.md)
// over a real git worktree and a fake host (`fetch` stubbed, as the Jira/Linear client specs do):
// which PR is found, on which provider (docs/specs/2026-12-07-git-providers.md), how the host's
// failures read, what work the merged PR is missing, and that closing skips the documentation gate
// only after a confirmed merge.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PrLoopAutoClose, PrLoopState, Session } from "@kermanych/core";
import { DelegationService } from "../src/delegation/delegation.service";
import { PrLoopService } from "../src/pr-loop/pr-loop.service";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { EnvFileService } from "../src/env/env-file.service";
import { GitHostEtagCache } from "../src/git-host";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const P = "55555555-5555-4555-8555-555555555555";
const BRANCH = "kermanych/s1";
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const write = (dir: string, rel: string, body: string): void => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
};

const wt = new WorktreeService();
let repo: string;
let trash: string[];
let reg: RegistryService;
let sup: SupervisorService;

// The fake GitHub: `answer` maps a request URL to a response; every request is recorded.
type Answer = { status?: number; json?: unknown; headers?: Record<string, string> } | Error;
let calls: { url: string; headers: Record<string, string> }[];
function github(answer: (url: URL) => Answer): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, headers: { ...(init.headers as Record<string, string>) } });
    const a = answer(new URL(url));
    if (a instanceof Error) throw a;
    return new Response(a.json === undefined ? "" : JSON.stringify(a.json), {
      status: a.status ?? 200,
      headers: { "content-type": "application/json", ...a.headers },
    });
  });
}

const later = new Date(Date.now() + 60_000).toISOString();
const pull = (number: number, o: { merged?: boolean; state?: "open" | "closed"; sha?: string; base?: string; created?: string } = {}) => ({
  number,
  html_url: `https://github.com/o/r/pull/${number}`,
  state: o.state ?? (o.merged ? "closed" : "open"),
  merged_at: o.merged ? later : null,
  created_at: o.created ?? later,
  head: { sha: o.sha ?? "0".repeat(40), ref: BRANCH },
  base: { ref: o.base ?? "dev" },
});
// A route: the stored PR's own endpoint, and the closed-by-branch listing.
const isPull = (u: URL, n: number) => u.pathname === `/repos/o/r/pulls/${n}`;
const isList = (u: URL) => u.pathname === "/repos/o/r/pulls" && u.searchParams.get("state") === "closed";

beforeEach(() => {
  calls = [];
  repo = mkdtempSync(join(tmpdir(), "kmq-pr-merged-"));
  trash = [repo];
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: repo });
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "remote", "add", "origin", "git@github.com:o/r.git");
  write(repo, "src/app.ts", "export const a = 1;\n");
  write(repo, ".gitignore", ".env\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  reg = new RegistryService(":memory:");
  sup = new SupervisorService(
    reg, wt, offlineAuth(), stubSkills(), undefined as never,
    undefined, undefined, undefined, undefined, undefined, undefined, new EnvFileService(wt),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of trash) rmSync(d, { recursive: true, force: true });
});

// An agent session that opened its PR, on a real worktree branched off `dev` with one commit of
// code (no task document, so the documentation gate fails when the project requires it).
async function seed({ taskId, ...patch }: Partial<Session> = {}, docsRequired = false): Promise<{ id: string; wtDir: string; head: string }> {
  reg.upsertProject({ id: P, name: "g", localRepoPath: repo, docsRequired });
  const parent = mkdtempSync(join(tmpdir(), "kmq-pr-merged-wt-"));
  trash.push(parent);
  const wtDir = join(parent, "wt");
  await wt.addWorktree(repo, wtDir, BRANCH);
  write(wtDir, "src/app.ts", "export const a = 2;\n");
  git(wtDir, "add", "-A");
  git(wtDir, "commit", "-q", "-m", "work");
  const s = reg.createSession({ projectId: P, name: "task", task: "t", worktreePath: wtDir, branch: BRANCH, baseBranch: "dev", ...(taskId ? { taskId } : {}) });
  reg.updateSession(s.id, { status: "in_review", prOpened: true, ...patch });
  return { id: s.id, wtDir, head: git(wtDir, "rev-parse", "HEAD") };
}

describe("prCheck: finding the PR", () => {
  it("reports a stored URL's merged PR without a branch lookup", async () => {
    const { id, head } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    github((u) => (isPull(u, 7) ? { json: pull(7, { merged: true, sha: head }) } : { status: 500 }));

    expect(await sup.prCheck(id)).toEqual({
      state: "merged", url: "https://github.com/o/r/pull/7", number: 7, provider: "github", leftover: { dirty: false, unpushed: false },
    });
    expect(calls.map((c) => c.url)).toEqual(["https://api.github.com/repos/o/r/pulls/7"]);
  });

  it.each(["open", "closed"] as const)("reports a stored URL's %s PR when the branch has no merged one", async (state) => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    github((u) => (isPull(u, 7) ? { json: pull(7, { state }) } : isList(u) ? { json: [] } : { status: 500 }));

    expect(await sup.prCheck(id)).toEqual({ state, url: "https://github.com/o/r/pull/7", number: 7, provider: "github" });
  });

  it("finds the merged replacement of a stored PR that was closed", async () => {
    const { id, head } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    github((u) =>
      isPull(u, 7) ? { json: pull(7, { state: "closed" }) }
      : isList(u) ? { json: [pull(7, { state: "closed" }), pull(9, { merged: true, sha: head })] }
      : { status: 500 },
    );

    expect(await sup.prCheck(id)).toMatchObject({ state: "merged", number: 9, url: "https://github.com/o/r/pull/9" });
  });

  it("without a URL counts only a merged PR into the session's base opened since the session", async () => {
    const { id, head } = await seed();
    github((u) =>
      isList(u)
        ? {
            json: [
              pull(1, { merged: true, base: "main" }), // another base
              pull(2, { merged: true, created: "2020-01-01T00:00:00Z" }), // a reused branch name's old PR
              pull(3, { state: "closed" }), // closed without merging
              pull(4, { merged: true, sha: head }),
            ],
          }
        : { status: 500 },
    );

    expect(await sup.prCheck(id)).toMatchObject({ state: "merged", number: 4 });
    const q = new URL(calls[0]!.url).searchParams;
    expect(q.get("head")).toBe(`o:${BRANCH}`);
    expect(q.get("per_page")).toBe("100");
  });

  it("without a URL reports a matching closed PR as closed, and nothing as not found", async () => {
    const { id } = await seed();
    github((u) => (isList(u) ? { json: [pull(3, { state: "closed" }), pull(1, { merged: true, base: "main" })] } : { status: 500 }));
    expect(await sup.prCheck(id)).toEqual({ state: "closed", url: "https://github.com/o/r/pull/3", number: 3, provider: "github" });

    github(() => ({ json: [] }));
    expect(await sup.prCheck(id)).toEqual({ state: "not_found", provider: "github" });
  });

  // A GitLab merge request as /api/v4 answers it.
  const mr = (iid: number, host: string, o: { state: "opened" | "merged"; sha?: string }) => ({
    iid,
    web_url: `https://${host}/o/r/-/merge_requests/${iid}`,
    title: "t",
    state: o.state,
    sha: o.sha ?? "0".repeat(40),
    source_branch: BRANCH,
    target_branch: "dev",
    created_at: later,
    merged_at: o.state === "merged" ? later : null,
  });

  it.each(["merged", "open"] as const)("asks GitLab for a gitlab.com remote and reports its %s merge request", async (state) => {
    const { id, head } = await seed({ prUrl: "https://gitlab.com/o/r/-/merge_requests/3" });
    git(repo, "remote", "set-url", "origin", "git@gitlab.com:o/r.git");
    github((u) =>
      u.host !== "gitlab.com" ? { status: 500 }
      : u.pathname === "/api/v4/projects/o%2Fr/merge_requests/3" ? { json: mr(3, "gitlab.com", { state: state === "open" ? "opened" : "merged", sha: head }) }
      : u.pathname === "/api/v4/projects/o%2Fr/merge_requests" ? { json: [] }
      : { status: 500 },
    );

    expect(await sup.prCheck(id)).toEqual({
      state,
      url: "https://gitlab.com/o/r/-/merge_requests/3",
      number: 3,
      provider: "gitlab",
      ...(state === "merged" ? { leftover: { dirty: false, unpushed: false } } : {}),
    });
    expect(calls[0]!.url).toBe("https://gitlab.com/api/v4/projects/o%2Fr/merge_requests/3");
  });

  it("does not check a host that names no provider", async () => {
    const { id } = await seed();
    git(repo, "remote", "set-url", "origin", "git@git.company.com:o/r.git");
    github(() => ({ json: [] }));

    expect(await sup.prCheck(id)).toEqual({ state: "unsupported" });
    expect(calls).toHaveLength(0);
  });

  it("asks the self-managed GitLab the project's override names", async () => {
    const { id, head } = await seed();
    reg.patchProject(P, { gitProvider: "gitlab" });
    git(repo, "remote", "set-url", "origin", "git@git.company.com:o/r.git");
    github((u) =>
      u.host === "git.company.com" && u.pathname === "/api/v4/projects/o%2Fr/merge_requests" ? { json: [mr(5, "git.company.com", { state: "merged", sha: head })] } : { status: 500 },
    );

    expect(await sup.prCheck(id)).toEqual({
      state: "merged",
      url: "https://git.company.com/o/r/-/merge_requests/5",
      number: 5,
      provider: "gitlab",
      leftover: { dirty: false, unpushed: false },
    });
    expect(new URL(calls[0]!.url).searchParams.get("source_branch")).toBe(BRANCH);
  });
});

describe("prCheck: host failures", () => {
  it.each([
    [{ status: 401 }, "no_access"],
    [{ status: 403 }, "no_access"],
    [{ status: 404 }, "no_access"],
    [{ status: 403, headers: { "x-ratelimit-remaining": "0" } }, "rate_limited"],
    [{ status: 429 }, "rate_limited"],
    [{ status: 502 }, "error"],
    [new TypeError("fetch failed"), "offline"],
    [Object.assign(new Error("timed out"), { name: "TimeoutError" }), "offline"],
  ] as const)("maps %o to %s", async (answer, state) => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    github(() => answer);

    expect(await sup.prCheck(id)).toEqual({ state, provider: "github" });
  });

  it("maps a refused branch lookup to no access", async () => {
    const { id } = await seed();
    github(() => ({ status: 404 }));
    expect(await sup.prCheck(id)).toEqual({ state: "no_access", provider: "github" });
  });
});

describe("prCheck: which sessions are checked", () => {
  it.each<[string, Partial<Session>]>([
    ["an active one", { status: "thinking" }],
    ["a waiting one", { status: "waiting_input" }],
    ["a retired one", { status: "merged" }],
    ["one without a PR", { prOpened: false }],
    ["a non-agent one", { kind: "review" }],
  ])("skips %s", async (_name, patch) => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7", ...patch });
    github(() => ({ json: pull(7, { merged: true }) }));

    expect(await sup.prCheck(id)).toEqual({ state: "unsupported" });
    expect(calls).toHaveLength(0);
  });

  it("refuses an unknown session", async () => {
    await expect(sup.prCheck("nope")).rejects.toThrow(/session not found/);
  });
});

// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md, decision 8) follows a pull request
// past the session's end.
describe("prOutcome", () => {
  it("reads the pull request of a finished session, whose worktree is gone", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7", status: "merged", worktreePath: "" });
    write(repo, ".env", "GIT_TOKEN=ghp_secret\n");
    github((u) => (isPull(u, 7) ? { json: pull(7, { merged: true }) } : { status: 500 }));
    expect(await sup.prOutcome(id, new GitHostEtagCache())).toMatchObject({ state: "merged", number: 7, url: "https://github.com/o/r/pull/7" });
  });

  it("asks nobody about a session that opened none", async () => {
    const { id } = await seed({ prOpened: false });
    github(() => ({ status: 500 }));
    expect(await sup.prOutcome(id, new GitHostEtagCache())).toEqual({ state: "unsupported" });
    expect(calls).toHaveLength(0);
  });

  // Asked every two minutes for as long as the pull request is open.
  it("asks again with the last answer's ETag, which costs nothing of the API limit", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    write(repo, ".env", "GIT_TOKEN=ghp_secret\n");
    const etags = new GitHostEtagCache();
    github((u) => ({ json: isPull(u, 7) ? pull(7) : [], headers: { etag: `"${u.pathname}"` } }));
    expect(await sup.prOutcome(id, etags)).toMatchObject({ state: "open", number: 7 });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, headers: { ...(init.headers as Record<string, string>) } });
      return new Response(null, { status: 304 });
    });
    calls = [];
    expect(await sup.prOutcome(id, etags)).toMatchObject({ state: "open", number: 7 });
    expect(calls.map((c) => c.headers["If-None-Match"])).toEqual(['"/repos/o/r/pulls/7"', '"/repos/o/r/pulls"']);
  });

  it("asks with the machine's `gh` login when the project has no token", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    sup.ghToken = async () => "gho_login";
    github((u) => (isPull(u, 7) ? { json: pull(7, { merged: true }) } : { status: 500 }));
    expect(await sup.prOutcome(id, new GitHostEtagCache())).toMatchObject({ state: "merged", number: 7 });
    expect(calls[0]!.headers["Authorization"]).toContain("gho_login");
  });

  it("does not poll the host with neither a token nor a `gh` login", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    sup.ghToken = async () => "";
    github(() => ({ json: pull(7) }));
    expect(await sup.prOutcome(id, new GitHostEtagCache())).toEqual({ state: "unsupported", provider: "github" });
    expect(calls).toHaveLength(0);
  });
});

describe("prCheck: credentials", () => {
  it("sends the project's GIT_TOKEN as a bearer token", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    write(repo, ".env", "GIT_TOKEN=ghp_secret\n");
    github(() => ({ json: pull(7, { state: "open" }) }));

    const res = await sup.prCheck(id);

    expect(calls[0]!.headers.Authorization).toBe("Bearer ghp_secret");
    expect(calls[0]!.headers.Accept).toBe("application/vnd.github+json");
    expect(JSON.stringify(res)).not.toContain("ghp_secret");
  });

  it("asks anonymously without one", async () => {
    const { id } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    write(repo, ".env", "OTHER=1\n");
    github(() => ({ json: pull(7, { state: "open" }) }));

    await sup.prCheck(id);

    expect(calls[0]!.headers).not.toHaveProperty("Authorization");
  });
});

describe("prCheck: work the merged PR does not carry", () => {
  const merged = async (sha: (head: string) => string, after?: (wtDir: string) => void) => {
    const { id, wtDir, head } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    after?.(wtDir);
    github(() => ({ json: pull(7, { merged: true, sha: sha(head) }) }));
    return (await sup.prCheck(id)).leftover;
  };

  it("finds nothing on a clean branch equal to the PR head", async () => {
    expect(await merged((h) => h)).toEqual({ dirty: false, unpushed: false });
  });

  it("finds nothing when the PR head is ahead of the local branch", async () => {
    // The PR got a commit on GitHub that this clone has fetched: local is its ancestor.
    const { id, wtDir } = await seed({ prUrl: "https://github.com/o/r/pull/7" });
    write(wtDir, "src/b.ts", "b\n");
    git(wtDir, "add", "-A");
    git(wtDir, "commit", "-q", "-m", "pushed later");
    const ahead = git(wtDir, "rev-parse", "HEAD");
    git(wtDir, "reset", "-q", "--hard", "HEAD~1");
    github(() => ({ json: pull(7, { merged: true, sha: ahead }) }));
    expect((await sup.prCheck(id)).leftover).toEqual({ dirty: false, unpushed: false });
  });

  it("flags a commit made after the PR head", async () => {
    expect(
      await merged((h) => h, (d) => {
        write(d, "src/c.ts", "c\n");
        git(d, "add", "-A");
        git(d, "commit", "-q", "-m", "after the push");
      }),
    ).toEqual({ dirty: false, unpushed: true });
  });

  it("flags a PR head this clone does not know", async () => {
    expect(await merged(() => "f".repeat(40))).toEqual({ dirty: false, unpushed: true });
  });

  it("flags uncommitted changes", async () => {
    expect(await merged((h) => h, (d) => write(d, "src/app.ts", "export const a = 3;\n"))).toEqual({ dirty: true, unpushed: false });
  });
});

describe("closeMerged", () => {
  it("finishes a merged session even though the documentation gate fails", async () => {
    const { id, wtDir, head } = await seed({ prUrl: "https://github.com/o/r/pull/7" }, true);
    github(() => ({ json: pull(7, { merged: true, sha: head }) }));

    // The public finish keeps the gate.
    await expect(sup.finishSession(id)).rejects.toThrow(/^documentation required/);
    expect(existsSync(wtDir)).toBe(true);

    expect(await sup.closeMerged(id)).toEqual({ finished: true, branch: BRANCH });
    expect(existsSync(wtDir)).toBe(false);
    expect(reg.listSessions().find((s) => s.id === id)).toMatchObject({ status: "merged", worktreePath: "" });
    expect(git(repo, "rev-parse", BRANCH)).toBe(head); // the branch is kept
  });

  // docs/specs/2026-12-31-findings-resolve-on-merge.md
  const fileAs = (sessionId: string, taskId: string): string => {
    const f = reg.addFinding(sessionId, { title: "t", kind: "bug", context: "c", evidence: ["src/app.ts:1"], acceptanceCriteria: ["a"] });
    reg.resolveFinding(sessionId, f.id, { status: "filed", target: { kind: "board", taskId } });
    return f.id;
  };

  it("resolves the findings filed as the session's card with the merged PR, and tells the lists", async () => {
    const { id, head } = await seed({ prUrl: "https://github.com/o/r/pull/7", taskId: "card" });
    const reporter = reg.createSession({ projectId: P, name: "r", task: "t", worktreePath: "", branch: "r" });
    const [mine, other] = [fileAs(reporter.id, "card"), fileAs(reporter.id, "other-card")];
    github(() => ({ json: pull(7, { merged: true, sha: head }) }));
    const changed = vi.fn();
    sup.events$.subscribe((e) => e.type === "findings_changed" && changed());

    await sup.closeMerged(id);
    expect(reg.getFinding(mine)).toMatchObject({ status: "resolved", target: { kind: "board", taskId: "card" }, prs: ["https://github.com/o/r/pull/7"] });
    expect(reg.getFinding(other)!.status).toBe("filed");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("leaves the finding filed when the session is finished without a confirmed merge", async () => {
    const { id } = await seed({ taskId: "card" });
    const f = fileAs(id, "card");
    await sup.finishSession(id);
    expect(reg.getFinding(f)!.status).toBe("filed");
  });

  // docs/specs/2026-12-31-auto-close-merged-sessions.md: the loop sees the merge and closes the
  // session with nobody looking, or says why it did not.
  describe("by «Петля після ПР»", () => {
    // Everything the loop reads of PR #7: its state, and no CI, reviews or comments.
    const host = (state: "open" | "merged" | "closed", sha: string): void =>
      github((u) => {
        // With `mergeable_state`, as the PR's own endpoint answers: without it the loop merges the branches itself.
        if (isPull(u, 7)) return { json: { ...pull(7, { merged: state === "merged", state: state === "open" ? "open" : "closed", sha }), mergeable_state: "clean" } };
        if (u.pathname.endsWith("/check-runs")) return { json: { check_runs: [] } };
        return { json: u.pathname.endsWith("/status") ? { statuses: [] } : [] };
      });
    const states = (): (PrLoopState | null)[] => {
      const seen: (PrLoopState | null)[] = [];
      sup.events$.subscribe((e) => e.type === "pr_loop_update" && seen.push(e.state));
      return seen;
    };
    const statusOf = (id: string) => reg.getSession(id)!.status;
    async function watched(patch: Partial<Session> = {}, autoClose?: PrLoopAutoClose) {
      const s = await seed({ prUrl: "https://github.com/o/r/pull/7", minion: true, ...patch });
      write(repo, ".env", "GIT_TOKEN=ghp_secret\n");
      if (autoClose) reg.setPrLoopSettings(P, { mode: "auto", maxRounds: 3, autoClose });
      host("open", s.head);
      const loop = new PrLoopService(reg, sup);
      await loop.tick(s.id);
      return { ...s, loop, seen: states() };
    }

    it("closes a minion's session, resolves its findings and says so before the session leaves the loop", async () => {
      const { id, wtDir, head, loop, seen } = await watched({ taskId: "card" });
      const f = fileAs(id, "card");
      host("merged", head);
      await loop.tick(id);
      expect(existsSync(wtDir)).toBe(false);
      expect(statusOf(id)).toBe("merged");
      expect(git(repo, "rev-parse", BRANCH)).toBe(head);
      expect(reg.getFinding(f)!.status).toBe("resolved");
      expect(seen.map((s) => s && [s.pr?.state, s.afterMerge])).toEqual([["merged", "closed"], null]);
    });

    const delegate = (from: string) => reg.addDelegation(from, { title: "t", text: "x", projectIds: [P], findingIds: [] });
    // Another session handed the card «card» over: whoever runs it is an executor.
    const handOver = (taskId = "card"): string => {
      const author = reg.createSession({ projectId: P, name: "author", task: "t", worktreePath: "", branch: "a", status: "done" });
      reg.saveDelegation({ ...delegate(author.id), status: "filed", taskId });
      return author.id;
    };

    it("takes the sessions the project's setting names", async () => {
      let n = 0;
      const run = async (who: "own" | "minion" | "executor", autoClose?: PrLoopAutoClose) => {
        const taskId = `card-${n++}`;
        const { id, head, wtDir, loop, seen } = await watched({ minion: who === "minion", taskId }, autoClose);
        if (who === "executor") handOver(taskId);
        host("merged", head);
        await loop.tick(id);
        const out = [seen[0]!.afterMerge, statusOf(id)];
        if (existsSync(wtDir)) await wt.removeWorktree(repo, wtDir);
        await wt.removeBranch(repo, BRANCH);
        return out;
      };
      // With nothing chosen: the minion's runs (above) and the delegated tasks.
      expect(await run("own")).toEqual(["off", "in_review"]);
      expect(await run("executor")).toEqual(["closed", "merged"]);
      expect(await run("executor", "minion")).toEqual(["off", "in_review"]);
      expect(await run("minion", "never")).toEqual(["off", "in_review"]);
      expect(await run("own", "always")).toEqual(["closed", "merged"]);
    });

    const other = (s: { id: string }, patch: Partial<Session>): void => {
      const child = reg.createSession({ projectId: P, name: "fork", task: "", worktreePath: "", branch: "", worktree: false, kind: "discussion", parentSessionId: s.id });
      reg.updateSession(child.id, patch);
    };
    it.each<[string, string, (s: { id: string; wtDir: string }) => void]>([
      ["uncommitted changes", "uncommitted", (s) => write(s.wtDir, "src/app.ts", "export const a = 3;\n")],
      ["a commit the PR does not have", "unpushed", (s) => void git(s.wtDir, "commit", "-q", "--allow-empty", "-m", "late")],
      ["a running turn", "busy", (s) => reg.updateSession(s.id, { status: "thinking" })],
      ["a pause on the usage limit", "busy", (s) => reg.updateSession(s.id, { status: "paused_limit" })],
      ["a turn a restart cut", "busy", (s) => reg.setTurnOpen(s.id, new Date().toISOString())],
      ["a fork that works", "busy", (s) => other(s, { status: "thinking" })],
      ["an open question", "waiting", (s) => reg.updateSession(s.id, { status: "waiting_input" })],
      ["a question in plain text", "waiting", (s) => reg.setAwaitingReply(s.id, { text: "?", since: new Date().toISOString() })],
      ["a decision the minion asked for", "waiting", (s) => reg.updateSession(s.id, { minionResult: { outcome: "needs_decision", reason: "?" } })],
      ["a queued message", "queued", (s) => reg.setPendingPrompt(s.id, "go on")],
      ["tasks it delegated", "delegation", (s) => void delegate(s.id)],
      ["a delegated task and uncommitted changes", "uncommitted", (s) => { handOver(); write(s.wtDir, "src/app.ts", "export const a = 3;\n"); }],
      ["a delegated task and an open question", "waiting", (s) => { handOver(); reg.updateSession(s.id, { status: "waiting_input" }); }],
      ["a delegated task and a queued message", "queued", (s) => { handOver(); reg.setPendingPrompt(s.id, "go on"); }],
      ["a delegated task and tasks it delegated itself", "delegation", (s) => { handOver(); delegate(s.id); }],
    ])("keeps a session with %s open and says why", async (_what, why, hold) => {
      const s = await watched({ taskId: "card" }, "always");
      hold(s);
      const before = statusOf(s.id);
      host("merged", s.head);
      await s.loop.tick(s.id);
      expect(s.seen.map((x) => x?.afterMerge)).toEqual([why]);
      expect(statusOf(s.id)).toBe(before);
      expect(existsSync(s.wtDir)).toBe(true);
    });

    // docs/specs/2027-01-02-auto-close-delegated-sessions.md: what the author gets is read when the
    // executor's worktree and process are gone. The host and the executor's file are asked for real.
    it("a closed executor's result still reaches its author: the PR, and its last answer from its file", async () => {
      const { id, wtDir, head, loop } = await watched({ minion: false, taskId: "card" });
      const author = handOver();
      const file = join(repo, "executor.jsonl");
      writeFileSync(file, JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Filter fixed." }] } }));
      reg.updateSession(id, { ompSessionFile: file });
      const sent: string[] = [];
      sup.sendDelegationResults = async (to, text, settled) => {
        sent.push(`${to}: ${text}`);
        settled("sent");
      };
      host("merged", head);
      await loop.tick(id);
      expect([statusOf(id), existsSync(wtDir)]).toEqual(["merged", false]);

      const delegations = new DelegationService(reg, sup, offlineAuth());
      await delegations.tick();
      await delegations.tick();
      expect(delegations.list(author)[0]).toMatchObject({ status: "merged", executorId: id, pulls: [{ number: 7, state: "merged" }], report: { from: "reply", summary: "Filter fixed." } });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatch(new RegExp(`^${author}: [\\s\\S]*#7 https://github\\.com/o/r/pull/7 \\(merged\\)[\\s\\S]*Filter fixed\\.`));
    });

    it("a turn that starts while the host is asked again keeps the session open", async () => {
      const { id, head, loop, seen } = await watched();
      host("merged", head);
      const check = sup.prCheck.bind(sup);
      sup.prCheck = async (x) => {
        const pr = await check(x);
        reg.updateSession(id, { status: "thinking" });
        return pr;
      };
      await loop.tick(id);
      expect([seen[0]!.afterMerge, statusOf(id)]).toEqual(["busy", "thinking"]);
    });

    it("a second check the host does not answer leaves the session open and says it was not closed", async () => {
      const { id, wtDir, head, loop, seen } = await watched();
      host("merged", head);
      sup.prCheck = async () => ({ state: "offline" });
      await loop.tick(id);
      expect([seen[0]!.afterMerge, statusOf(id), existsSync(wtDir)]).toEqual(["failed", "in_review", true]);
    });

    it("a blocker the merged PR carried no longer holds the minion's session", async () => {
      const { id, head, loop } = await watched({ minionResult: { outcome: "needs_decision", code: "review_blocker" } });
      host("merged", head);
      await loop.tick(id);
      expect(statusOf(id)).toBe("merged");
    });

    it("a PR closed without a merge closes nothing and announces nothing", async () => {
      const { id, wtDir, head, loop, seen } = await watched({}, "always");
      host("closed", head);
      await loop.tick(id);
      expect(seen.map((s) => [s!.pr?.state, s!.afterMerge])).toEqual([["closed", undefined]]);
      expect([statusOf(id), existsSync(wtDir)]).toEqual(["in_review", true]);
    });

    it("a merge while the host did not answer is still announced", async () => {
      const { id, head, loop, seen } = await watched();
      github(() => new Error("offline"));
      await loop.tick(id);
      host("merged", head);
      await loop.tick(id);
      expect(seen.map((s) => s && (s.unavailable ?? s.afterMerge))).toEqual(["error", "closed", null]);
    });

    it("a merge while the app was closed closes the session without an announcement", async () => {
      const { id, head } = await watched();
      const seen = states();
      host("merged", head);
      await new PrLoopService(reg, sup).tick(id);
      expect(statusOf(id)).toBe("merged");
      expect(seen.map((s) => s && [s.pr?.state, s.afterMerge])).toEqual([["merged", undefined], null]);
    });

    it("a PR first seen merged closes nothing", async () => {
      const { id, head } = await seed({ prUrl: "https://github.com/o/r/pull/7", minion: true });
      write(repo, ".env", "GIT_TOKEN=ghp_secret\n");
      host("merged", head);
      await new PrLoopService(reg, sup).tick(id);
      expect(statusOf(id)).toBe("in_review");
    });

    it.each(["the operator, before the merge", "the loop"])("a session closed by %s and reopened after the merge stays open", async (who) => {
      const { id, head, loop } = await watched();
      if (who === "the loop") host("merged", head);
      else await sup.finishSession(id);
      await loop.tick(id);
      expect(statusOf(id)).toBe("merged");
      host("merged", head);
      await sup.reopenSession(id);
      await loop.tick(id);
      await loop.tick(id);
      expect(statusOf(id)).toBe("done");
    });

    it("«Продовжити петлю» that finds the merge announces it before the session leaves the loop", async () => {
      const { id, head, loop, seen } = await watched();
      host("merged", head);
      expect(await loop.resume(id)).toMatchObject({ afterMerge: "closed" });
      await loop.tick(id);
      expect(seen.map((s) => s && s.afterMerge)).toEqual(["closed", null]);
    });
  });

  it("refuses a PR that is still open", async () => {
    const { id, wtDir } = await seed({ prUrl: "https://github.com/o/r/pull/7", taskId: "card" });
    const f = fileAs(id, "card");
    github((u) => (isPull(u, 7) ? { json: pull(7, { state: "open" }) } : { json: [] }));

    await expect(sup.closeMerged(id)).rejects.toThrow("pr is not merged");
    expect(reg.getFinding(f)!.status).toBe("filed");
    expect(existsSync(wtDir)).toBe(true);
    expect(reg.listSessions().find((s) => s.id === id)!.status).toBe("in_review");
  });
});
