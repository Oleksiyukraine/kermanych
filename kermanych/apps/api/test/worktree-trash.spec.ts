// apps/api/test/worktree-trash.spec.ts
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeDir } from "@kermanych/core";
import { WorktreeService } from "../src/worktree/worktree.service";
import { setWorktreeTrash, WorktreeTrash } from "../src/worktree/worktree-trash";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" });

const wt = new WorktreeService();
let home: string;
let repo: string;
let root: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kmq-trash-"));
  repo = join(home, "repo");
  root = join(home, "trash");
  mkdirSync(repo);
  git(repo, "-c", "init.defaultBranch=dev", "init", "-q");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
});
afterEach(() => {
  setWorktreeTrash(undefined);
  rmSync(home, { recursive: true, force: true });
});

const branch = "feature/x";
async function tree(): Promise<string> {
  const dir = worktreeDir(repo, branch);
  await wt.addWorktree(repo, dir, branch, "dev");
  mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "dep", "index.js"), "x\n");
  return dir;
}

test("a removed worktree frees its path and branch at once, and its files are deleted from the trash", async () => {
  setWorktreeTrash(new WorktreeTrash(root));
  const dir = await tree();

  await wt.removeWorktree(repo, dir);

  // The empty `feature/` folder goes too, and git forgets the tree: the branch can be reopened here.
  expect(existsSync(join(repo, ".worktrees", "feature"))).toBe(false);
  git(repo, "worktree", "add", "-q", dir, branch);
  expect(readFileSync(join(dir, "file.txt"), "utf8")).toBe("base\n");
  expect(existsSync(join(dir, "node_modules"))).toBe(false);
  await vi.waitFor(() => expect(readdirSync(root)).toEqual([]), 5_000);
});

test("a worktree that cannot be moved to the trash is deleted in place", async () => {
  // A file where the trash folder should be: the move fails, as it does across volumes.
  writeFileSync(root, "");
  setWorktreeTrash(new WorktreeTrash(root));
  const dir = await tree();

  await wt.removeWorktree(repo, dir);

  expect(existsSync(dir)).toBe(false);
  expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(branch);
});

test("a main checkout is never moved to the trash", async () => {
  setWorktreeTrash(new WorktreeTrash(root));
  await wt.removeWorktree(repo, repo);
  expect(readFileSync(join(repo, "file.txt"), "utf8")).toBe("base\n");
});

test("the sweep deletes what an interrupted deletion left", async () => {
  mkdirSync(join(root, "left", "node_modules"), { recursive: true });
  writeFileSync(join(root, "left", "node_modules", "a.js"), "x\n");
  await new WorktreeTrash(root).sweep();
  await vi.waitFor(() => expect(readdirSync(root)).toEqual([]), 5_000);
});
