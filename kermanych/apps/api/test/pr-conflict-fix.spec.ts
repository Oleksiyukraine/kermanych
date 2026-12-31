// apps/api/test/pr-conflict-fix.spec.ts
// docs/specs/2026-12-02-status-line-conflict-fix.md against real repositories: a bare origin, the
// project's checkout and a teammate's clone that moves origin's `dev` after the session's PR opened.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Subject } from "rxjs";
import type { ServerEvent } from "@kermanych/core";
import type { NativeEvent, NativeSessionService } from "../src/native/native-session.service";

const prompts: string[] = [];
const eventCbs: ((e: unknown) => void)[] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    onEvent(cb: (e: unknown) => void) { eventCbs.push(cb); }
    onExit() {}
    async start() {}
    async switchSession() {}
    async getState() { return { sessionId: "c", sessionFile: "/tmp/c.jsonl" }; }
    async getAllMessages() { return []; }
    async stop() {}
    isAlive() { return true; }
    prompt(text: string) { prompts.push(text); }
    followUp(text: string) { prompts.push(text); }
    steer(text: string) { prompts.push(text); }
  }
  return { RpcSession: FakeRpc };
});

import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

function commit(cwd: string, file: string, text = `${file}\n`): void {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", file);
}

const wt = new WorktreeService();
let root: string;
let origin: string;
let repo: string;
let mate: string;
let reg: RegistryService;
let sup: SupervisorService;
let fixes: Extract<ServerEvent, { type: "conflict_fix" }>[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kmq-pr-conflict-"));
  origin = join(root, "origin.git");
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q", "--bare", origin]);
  repo = join(root, "repo");
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q", repo]);
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  commit(repo, "base.txt");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");
  mate = join(root, "mate");
  execFileSync("git", ["clone", "-q", origin, mate], { stdio: "pipe" });
  git(mate, "config", "user.email", "m@m");
  git(mate, "config", "user.name", "m");
  reg = new RegistryService(":memory:");
  sup = new SupervisorService(reg, wt, offlineAuth(), stubSkills());
  fixes = [];
  sup.events$.subscribe((e) => {
    if (e.type === "conflict_fix") fixes.push(e);
  });
  prompts.length = 0;
  eventCbs.length = 0;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function teammateMerges(file: string, text?: string): void {
  git(mate, "pull", "-q", "--ff-only");
  commit(mate, file, text);
  git(mate, "push", "-q", "origin", "dev");
}

// A session on review: its branch committed and pushed as the PR's head.
async function reviewSession(change: { file: string; text?: string }, native = false): Promise<{ id: string; dir: string }> {
  const g = reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  const dir = join(root, "wt");
  await wt.addWorktree(repo, dir, "feature/s1", "dev");
  const s = reg.createSession({ projectId: g.id, name: "s1", task: "t", worktreePath: dir, branch: "feature/s1", baseBranch: "dev", ...(native ? { native } : {}) });
  reg.updateSession(s.id, { ompSessionFile: "/tmp/s1.jsonl", status: "in_review", prUrl: "https://github.com/o/r/pull/7" });
  commit(dir, change.file, change.text);
  git(dir, "push", "-q", "origin", "feature/s1");
  return { id: s.id, dir };
}

const status = (id: string) => sup.snapshot().sessions.find((x) => x.id === id)!.status;
const pushedHead = (): string => git(origin, "rev-parse", "refs/heads/feature/s1").trim();
const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();
const hasDev = (dir: string): boolean => {
  try {
    git(dir, "merge-base", "--is-ancestor", "refs/remotes/origin/dev", "HEAD");
    return true;
  } catch {
    return false;
  }
};

function endTurn(): void {
  for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
}

// The agent's side of «Вирішувач конфліктів»: both sides kept, the merge committed.
function agentResolves(dir: string): void {
  writeFileSync(join(dir, "base.txt"), "both\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-edit");
}

describe("«Виправити» on a PR conflict", () => {
  it("refuses with uncommitted changes and leaves the tree alone (decision 3)", async () => {
    const { id, dir } = await reviewSession({ file: "s.txt" });
    teammateMerges("t.txt");
    writeFileSync(join(dir, "wip.txt"), "wip\n");
    const before = head(dir);

    await expect(sup.fixPrConflict(id)).rejects.toMatchObject({ code: "pr_conflict_dirty", params: { count: 1, files: "wip.txt" } });
    expect(head(dir)).toBe(before);
  });

  it("commits a clean merge with the co-author trailer and pushes it, with no agent (decision 4)", async () => {
    const { id, dir } = await reviewSession({ file: "s.txt" });
    teammateMerges("t.txt");

    await expect(sup.fixPrConflict(id)).resolves.toEqual({ outcome: "pushed" });

    expect(prompts).toEqual([]);
    expect(hasDev(dir)).toBe(true);
    expect(pushedHead()).toBe(head(dir));
    expect(git(dir, "log", "-1", "--format=%B")).toContain("Co-Authored-By: Kermanych");
    expect(fixes).toEqual([
      expect.objectContaining({ sessionId: id, ok: true, notice: expect.objectContaining({ code: "conflict_fix_merged_clean", params: { base: "dev", branch: "feature/s1" } }) }),
    ]);
  });

  it("hands conflicts to «Вирішувач конфліктів» and pushes once its turn completes the merge (decision 1)", async () => {
    const { id, dir } = await reviewSession({ file: "base.txt", text: "ours\n" });
    teammateMerges("base.txt", "theirs\n");
    const before = pushedHead();

    await expect(sup.fixPrConflict(id)).resolves.toEqual({ outcome: "agent" });
    expect(prompts.at(-1)).toContain("A git merge is in progress");
    expect(prompts.at(-1)).toContain("- base.txt");
    expect(pushedHead()).toBe(before);

    agentResolves(dir);
    endTurn();

    await vi.waitFor(() => expect(fixes).toHaveLength(1));
    expect(fixes[0]).toMatchObject({ ok: true, notice: { code: "conflict_fix_pushed" } });
    expect(pushedHead()).toBe(head(dir));
    expect(sup.getTranscript(id).find((e) => e.kind === "notice")).toMatchObject({ level: "info", code: "conflict_fix_pushed" });
  });

  it("keeps the push armed across a turn that stops mid-merge (decision 5)", async () => {
    const { id, dir } = await reviewSession({ file: "base.txt", text: "ours\n" });
    teammateMerges("base.txt", "theirs\n");
    const before = pushedHead();
    await sup.fixPrConflict(id);

    // The agent asks the operator instead of choosing.
    endTurn();
    await vi.waitFor(() => expect(status(id)).toBe("conflict"));
    expect(fixes).toEqual([]);
    expect(pushedHead()).toBe(before);

    // The operator answers; this turn completes the merge.
    await sup.sendMessage(id, "лиши обидва", "prompt");
    agentResolves(dir);
    endTurn();

    await vi.waitFor(() => expect(fixes).toHaveLength(1));
    expect(fixes[0]!.ok).toBe(true);
    expect(pushedHead()).toBe(head(dir));
  });

  it("drops the push when the merge was aborted (decision 5)", async () => {
    const { id, dir } = await reviewSession({ file: "base.txt", text: "ours\n" });
    teammateMerges("base.txt", "theirs\n");
    const before = pushedHead();
    await sup.fixPrConflict(id);

    const checked = vi.spyOn(wt, "isAncestor");
    try {
      git(dir, "merge", "--abort");
      endTurn();
      await vi.waitFor(() => expect(checked).toHaveBeenCalled());
      await expect(checked.mock.results[0]!.value).resolves.toBe(false);
    } finally {
      checked.mockRestore();
    }

    // A later turn that merges nothing pushes nothing either: the flag is gone.
    await sup.sendMessage(id, "ще щось", "prompt");
    commit(dir, "more.txt");
    endTurn();
    await sleep(300);
    expect(fixes).toEqual([]);
    expect(pushedHead()).toBe(before);
  });

  it("says why when the push fails, and keeps the committed merge (decision 6)", async () => {
    const { id, dir } = await reviewSession({ file: "s.txt" });
    teammateMerges("t.txt");
    git(dir, "fetch", "-q", "origin");
    // A push origin refuses: somebody else moved the PR's branch.
    git(mate, "fetch", "-q", "origin", "feature/s1");
    git(mate, "checkout", "-q", "-b", "feature/s1", "origin/feature/s1");
    commit(mate, "theirs.txt");
    git(mate, "push", "-q", "origin", "feature/s1");

    await expect(sup.fixPrConflict(id)).resolves.toEqual({ outcome: "push_failed" });
    expect(fixes[0]).toMatchObject({ ok: false, notice: { code: "conflict_fix_push_failed", params: { branch: "feature/s1" } } });
    expect(hasDev(dir)).toBe(true); // the merge is committed, only the push is missing
  });

  it("a native session's open TUI is no running turn: it refuses only while the turn runs", async () => {
    let turn = true;
    const native = {
      events$: new Subject<NativeEvent>(),
      isRunning: () => true,
      inTurn: () => turn,
      runningIds: () => [],
      live: () => ({ status: turn ? "thinking" : "in_review", terminalId: "t1" }),
      usePrLookup: () => {},
    } as unknown as NativeSessionService;
    sup = new SupervisorService(reg, wt, offlineAuth(), stubSkills(), undefined as never, native);
    const { id, dir } = await reviewSession({ file: "s.txt" }, true);
    teammateMerges("t.txt");

    await expect(sup.fixPrConflict(id)).rejects.toMatchObject({ code: "pr_conflict_busy" });
    turn = false;
    await expect(sup.fixPrConflict(id)).resolves.toEqual({ outcome: "pushed" });
    expect(pushedHead()).toBe(head(dir));
  });

  it("refuses while the agent works", async () => {
    const { id } = await reviewSession({ file: "s.txt" });
    await sup.sendMessage(id, "працюй", "prompt");
    for (const cb of eventCbs) cb({ type: "agent_start" });

    await expect(sup.fixPrConflict(id)).rejects.toMatchObject({ code: "pr_conflict_busy" });
  });
});

// Bitbucket says nothing of a PR's conflict: «Петля після ПР» asks the supervisor, which fetches
// both branches and merges them in the object store (docs/specs/2026-12-07-git-providers.md,
// decision 12). git 2.38+ has `merge-tree --write-tree`.
describe("local mergeability of a PR", () => {
  it("says conflict or clean as origin's branches stand, and merges each pair of heads once", async () => {
    await reviewSession({ file: "base.txt", text: "ours\n" });
    const merged = vi.spyOn(wt, "mergeTreeConflict");
    try {
      expect(await sup.prMergeable({ repoPath: repo }, "dev", "feature/s1", "bitbucket")).toBe("clean");
      teammateMerges("base.txt", "theirs\n");
      expect(await sup.prMergeable({ repoPath: repo }, "dev", "feature/s1", "bitbucket")).toBe("conflict");
      expect(await sup.prMergeable({ repoPath: repo }, "dev", "feature/s1", "bitbucket")).toBe("conflict");
      expect(merged).toHaveBeenCalledTimes(2);
    } finally {
      merged.mockRestore();
    }
  });

  it("is unknown for a branch origin does not have", async () => {
    await reviewSession({ file: "s.txt" });
    expect(await sup.prMergeable({ repoPath: repo }, "dev", "feature/gone", "bitbucket")).toBe("unknown");
  });
});
