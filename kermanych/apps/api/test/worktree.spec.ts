// apps/api/test/worktree.spec.ts
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorktreeService, runGit } from "../src/worktree/worktree.service";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

const wt = new WorktreeService();
let repo: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kmq-wt-"));
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: repo });
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("hasNewWork: committing what was there and merging the base are not new work, a commit after them is", async () => {
  const write = (name: string, text: string) => writeFileSync(join(repo, name), text);
  git(repo, "checkout", "-q", "-b", "feature/x");
  write("file.txt", "mine\n");
  git(repo, "commit", "-aqm", "mine");
  git(repo, "checkout", "-q", "dev");
  write("file.txt", "theirs\n");
  write("other.txt", "theirs\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "theirs");
  git(repo, "checkout", "-q", "feature/x");
  // Work not committed yet, a new file included.
  write("a-new.txt", "new\n");
  const before = await wt.workMark(repo, "dev", await wt.forkPoint(repo, "dev"));
  expect(await wt.hasNewWork(before)).toBe(false);

  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "the rest");
  expect(await wt.hasNewWork(before)).toBe(false);

  expect(() => execFileSync("git", ["merge", "-q", "dev"], { cwd: repo, stdio: "ignore" })).toThrow();
  const conflicted = await wt.workMark(repo, "dev", await wt.forkPoint(repo, "dev"));
  write("file.txt", "both\n");
  git(repo, "commit", "-aqm", "merge dev");
  expect(await wt.hasNewWork(before)).toBe(false);
  expect(await wt.hasNewWork(conflicted)).toBe(false);

  write("button.txt", "export\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "an export button");
  expect(await wt.hasNewWork(before)).toBe(true);
  expect(await wt.hasNewWork(conflicted)).toBe(true);
});

test("createBranchHere creates and switches to the branch in place", async () => {
  await wt.createBranchHere(repo, "feature/x");
  expect(git(repo, "branch", "--show-current").trim()).toBe("feature/x");
});

test("checkout switches branches; force checkout discards uncommitted work", async () => {
  await wt.createBranchHere(repo, "feature/x");
  writeFileSync(join(repo, "file.txt"), "dirty\n"); // uncommitted change on the branch
  await wt.checkout(repo, "dev", { force: true });
  expect(git(repo, "branch", "--show-current").trim()).toBe("dev");
  expect(git(repo, "show", "dev:file.txt").trim()).toBe("base"); // discarded
});

test("workingBranch names a renamed branch, the branch a stopped rebase rewrites, and nothing on a bare detach", async () => {
  const wtDir = join(repo, "..", `${repo.split("/").pop()}-wt`);
  git(repo, "worktree", "add", "-q", "-b", "feature/old", wtDir);
  try {
    git(wtDir, "branch", "-m", "feature/PLAT-1-renamed");
    expect(await wt.workingBranch(wtDir)).toBe("feature/PLAT-1-renamed");

    // A rebase that stops on a conflict leaves HEAD detached until it is continued.
    writeFileSync(join(wtDir, "file.txt"), "mine\n");
    git(wtDir, "commit", "-aqm", "mine");
    writeFileSync(join(repo, "file.txt"), "theirs\n");
    git(repo, "commit", "-aqm", "theirs");
    expect(() => git(wtDir, "rebase", "-q", "dev")).toThrow();
    expect(await wt.currentBranch(wtDir)).toBe("");
    expect(await wt.workingBranch(wtDir)).toBe("feature/PLAT-1-renamed");

    git(wtDir, "rebase", "--abort");
    git(wtDir, "checkout", "-q", "--detach");
    expect(await wt.workingBranch(wtDir)).toBe("");
  } finally {
    rmSync(wtDir, { recursive: true, force: true });
  }
});

// removeWorktree deletes whatever git leaves at the path; the project's own checkout must
// never qualify, whatever path a caller hands it.
test("removeWorktree never deletes a main checkout", async () => {
  await wt.removeWorktree(repo, repo);
  expect(readFileSync(join(repo, "file.txt"), "utf8")).toBe("base\n");
  expect(git(repo, "status", "--porcelain")).toBe("");
});

test("diff captures the branch's committed and uncommitted changes from the fork point", async () => {
  await wt.createBranchHere(repo, "feature/x");
  writeFileSync(join(repo, "file.txt"), "base\ncommitted\n");
  git(repo, "commit", "-aqm", "committed work");
  writeFileSync(join(repo, "file.txt"), "base\ncommitted\nuncommitted\n");

  const out = await wt.diff(repo, "dev");

  expect(out).toContain("+committed");
  expect(out).toContain("+uncommitted");
});

test("diff shows only the branch's own changes, not commits the base gained after forking", async () => {
  await wt.createBranchHere(repo, "feature/x");
  writeFileSync(join(repo, "file.txt"), "base\nfeature\n");
  git(repo, "commit", "-aqm", "feature work");
  await wt.checkout(repo, "dev");
  writeFileSync(join(repo, "other.txt"), "base-only\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base moves on");
  await wt.checkout(repo, "feature/x");

  const out = await wt.diff(repo, "dev");

  expect(out).toContain("+feature");
  expect(out).not.toContain("base-only");
});

test("addWorktree forks the new branch from the given base ref", async () => {
  // A second branch with distinct content; the project stays on dev.
  await wt.createBranchHere(repo, "release");
  writeFileSync(join(repo, "file.txt"), "release-content\n");
  git(repo, "commit", "-aqm", "release work");
  await wt.checkout(repo, "dev");

  const wtDir = join(tmpdir(), "kmq-wtadd-" + Math.random().toString(36).slice(2));
  try {
    await wt.addWorktree(repo, wtDir, "feature/x", "release");
    // Cut from release → carries release's content, and the branch points at release's tip.
    expect(readFileSync(join(wtDir, "file.txt"), "utf8").trim()).toBe("release-content");
    expect(git(repo, "rev-parse", "feature/x").trim()).toBe(git(repo, "rev-parse", "release").trim());
  } finally {
    rmSync(wtDir, { recursive: true, force: true });
  }
});

test("addWorktree without a base forks from the project's current HEAD", async () => {
  const wtDir = join(tmpdir(), "kmq-wtadd-" + Math.random().toString(36).slice(2));
  try {
    await wt.addWorktree(repo, wtDir, "feature/y");
    expect(git(repo, "rev-parse", "feature/y").trim()).toBe(git(repo, "rev-parse", "dev").trim());
  } finally {
    rmSync(wtDir, { recursive: true, force: true });
  }
});

// docs/specs/2026-12-05-multi-repo-tasks.md, decision 8: a single-repository session's worktree
// goes into its session folder when a second repository joins it.
test("moveWorktree takes the tree elsewhere with its branch, its uncommitted and its ignored files, and leaves no empty folder behind", async () => {
  const from = join(repo, ".worktrees", "feature", "z");
  const to = join(tmpdir(), "kmq-wtmove-" + Math.random().toString(36).slice(2), "session", "repo");
  try {
    await wt.addWorktree(repo, from, "feature/z");
    writeFileSync(join(from, "file.txt"), "edited\n");
    writeFileSync(join(from, ".env"), "SECRET=1\n");

    await wt.moveWorktree(repo, from, to);

    expect(existsSync(join(repo, ".worktrees", "feature"))).toBe(false);
    expect(git(to, "branch", "--show-current").trim()).toBe("feature/z");
    expect(git(to, "status", "--porcelain").trim()).toBe("M file.txt\n?? .env");
    expect((await wt.listWorktrees(repo)).map((t) => t.branch)).toEqual(["dev", "feature/z"]);
    // A tree git cannot move is an error, not a silent no-op.
    await expect(wt.moveWorktree(repo, from, to)).rejects.toThrow("git worktree move failed");
  } finally {
    rmSync(join(to, "..", ".."), { recursive: true, force: true });
  }
});

// docs/specs/2026-12-05-multi-repo-tasks.md, decision 11: the copy of a repository that sessions
// working elsewhere read.
test("readCopy keeps one detached copy at the base's tip: shared for two minutes, then reset over whatever a reader left, and made anew when it is gone", async () => {
  const clock = vi.spyOn(Date, "now");
  const t0 = 1_800_000_000_000;
  clock.mockReturnValue(t0);
  const dir = join(repo, ".worktrees", "kermanych-read");
  const tip = (): string => git(repo, "rev-parse", "dev").trim().slice(0, 10);
  try {
    const first = await wt.readCopy(repo, "dev");
    expect(first).toEqual({ path: dir, sha: tip(), stale: false });
    expect(git(dir, "branch", "--show-current").trim()).toBe("");
    // The operator's own checkout does not see the copy: not in its status, nothing committed.
    expect(git(repo, "status", "--porcelain").trim()).toBe("");

    // A reader's leftovers, and the base moving on.
    writeFileSync(join(dir, "file.txt"), "scribbled\n");
    writeFileSync(join(dir, "junk.txt"), "junk\n");
    writeFileSync(join(repo, "file.txt"), "next\n");
    git(repo, "commit", "-aqm", "next");

    clock.mockReturnValue(t0 + 60_000);
    expect((await wt.readCopy(repo, "dev")).sha).toBe(first.sha);

    clock.mockReturnValue(t0 + 121_000);
    expect((await wt.readCopy(repo, "dev")).sha).toBe(tip());
    expect(readFileSync(join(dir, "file.txt"), "utf8")).toBe("next\n");
    expect(existsSync(join(dir, "junk.txt"))).toBe(false);
    expect(git(repo, "branch", "--show-current").trim()).toBe("dev");

    rmSync(dir, { recursive: true, force: true });
    clock.mockReturnValue(t0 + 300_000);
    expect(await wt.readCopy(repo, "dev")).toEqual({ path: dir, sha: tip(), stale: false });
    expect(readFileSync(join(dir, "file.txt"), "utf8")).toBe("next\n");
  } finally {
    clock.mockRestore();
  }
});

test("removeReadCopy takes the copy away without running the repository's teardown in it", async () => {
  mkdirSync(join(repo, ".kermanych"));
  writeFileSync(join(repo, ".kermanych", "worktree.json"), JSON.stringify({ teardown: 'touch "$KERMANYCH_ROOT_PATH/torn-down"' }));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "worktree config");
  const copy = await wt.readCopy(repo, "dev");

  await wt.removeReadCopy(repo);

  expect(existsSync(copy.path)).toBe(false);
  expect(existsSync(join(repo, ".worktrees", "kermanych-read"))).toBe(false);
  expect(existsSync(join(repo, "torn-down"))).toBe(false);
  expect(await wt.listWorktrees(repo)).toHaveLength(1);
});

test("readCopy rejects when the base names nothing, so the caller goes on without a copy", async () => {
  await expect(wt.readCopy(repo, "no-such-branch")).rejects.toThrow("git worktree add failed");
});

test("listBranches returns the repo's local branch names", async () => {
  await wt.createBranchHere(repo, "feature/x");
  await wt.checkout(repo, "dev");
  const branches = await wt.listBranches(repo);
  expect(branches).toContain("dev");
  expect(branches).toContain("feature/x");
});

test("incoming counts upstream commits the branch lacks, seen only once fetched", async () => {
  // `repo` plays the remote; `local` is the operator's bound checkout tracking it.
  const local = mkdtempSync(join(tmpdir(), "kmq-wt-clone-"));
  try {
    git(local, "clone", "-q", repo, ".");
    expect(await wt.incoming(local, true)).toBe(0);

    for (const n of ["a", "b"]) {
      writeFileSync(join(repo, "file.txt"), `${n}\n`);
      git(repo, "commit", "-qam", n);
    }
    expect(await wt.incoming(local, false)).toBe(0); // remote-tracking ref not refreshed yet
    expect(await wt.incoming(local, true)).toBe(2);

    // A local commit of our own is ahead, not incoming.
    writeFileSync(join(local, "other.txt"), "x\n");
    git(local, "add", "-A");
    git(local, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "mine");
    expect(await wt.incoming(local, false)).toBe(2);

    git(local, "reset", "-q", "--hard", "HEAD~1");
    expect((await wt.pull(local)).ok).toBe(true);
    expect(await wt.incoming(local, false)).toBe(0);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});

test("pull fired beside the footer's background fetch still fast-forwards", async () => {
  // The window coming back to the front fetches (incoming(…, true)) right as the operator
  // clicks Pull; run side by side, the two git processes fought over FETCH_HEAD and the
  // remote-tracking ref, and the pull failed ("Cannot fast-forward to multiple branches").
  const local = mkdtempSync(join(tmpdir(), "kmq-wt-clone-"));
  try {
    git(local, "clone", "-q", repo, ".");
    for (const n of ["a", "b", "c", "d", "e"]) {
      writeFileSync(join(repo, "file.txt"), `${n}\n`);
      git(repo, "commit", "-qam", n);
      const [, pulled] = await Promise.all([wt.incoming(local, true), wt.pull(local)]);
      expect(pulled.out).not.toMatch(/fatal|error/);
      expect(pulled.ok).toBe(true);
      expect(readFileSync(join(local, "file.txt"), "utf8")).toBe(`${n}\n`);
    }
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});

test("incoming is 0 for a branch with no upstream", async () => {
  expect(await wt.incoming(repo, true)).toBe(0);
});

// A remote's transport (ssh for a real remote, here an `ext::` script) is git's own child and
// inherits its stderr. A deadline that kills git alone leaves the transport holding that pipe:
// the call never settled, and every later remote call of the repo queued behind it for good.
test("a remote call past its deadline settles and takes its transport down with it", async () => {
  const pidFile = join(repo, "transport.pid");
  const transport = join(repo, "slow-transport.sh");
  writeFileSync(transport, `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 30\n`, { mode: 0o755 });
  const started = Date.now();
  const r = await runGit(repo, ["-c", "protocol.ext.allow=always", "fetch", `ext::${transport}`], { timeoutMs: 3_000 });
  expect(r.ok).toBe(false);
  // Well past the deadline, far short of the transport's 30 s: the call did not wait for it.
  expect(Date.now() - started).toBeLessThan(10_000);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  await new Promise((done) => setTimeout(done, 100));
  expect(() => process.kill(pid, 0)).toThrow();
}, 20_000);
