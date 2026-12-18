// apps/api/test/startup-gc.spec.ts
import { afterEach, beforeEach, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeDir, WORKTREE_FOLDERS } from "@kermanych/core";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { StartupGcService } from "../src/gc/startup-gc.service";
import { sessionLayout } from "../src/worktree/session-folder";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

const wt = new WorktreeService();
let repo: string;
let legacy: string;
let native: string;
let reg: RegistryService;
let gc: StartupGcService;
let trash: string[];
const prevDb = process.env.KERMANYCH_DB;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kmq-gc-"));
  legacy = mkdtempSync(join(tmpdir(), "kmq-gc-legacy-"));
  native = mkdtempSync(join(tmpdir(), "kmq-gc-native-"));
  trash = [repo, legacy, native];
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: repo });
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  reg = new RegistryService(":memory:");
  reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  gc = new StartupGcService(reg, wt);
  gc.opts.legacyRoot = legacy;
  gc.opts.nativeRoot = native;
  // Never the operator's own omp conversations: a home of its own, with no sessions folder.
  gc.opts.home = native;
  gc.opts.ompSessionsRoot = join(native, "no-omp-sessions");
  // Never the operator's own screenshots either.
  gc.opts.shotsRoot = join(native, "shots");
  delete process.env.KERMANYCH_DB;
});
afterEach(() => {
  if (prevDb === undefined) delete process.env.KERMANYCH_DB;
  else process.env.KERMANYCH_DB = prevDb;
  for (const d of trash) rmSync(d, { recursive: true, force: true });
});

async function tree(branch: string, folder: (typeof WORKTREE_FOLDERS)[number] = WORKTREE_FOLDERS[0]): Promise<string> {
  const dir = worktreeDir(repo, branch, folder);
  await wt.addWorktree(repo, dir, branch, "dev");
  return dir;
}

function session(branch: string, worktreePath: string): string {
  return reg.createSession({ projectId: "p1", name: branch, task: "t", worktreePath, branch, baseBranch: "dev" }).id;
}

const registered = (): string => git(repo, "worktree", "list", "--porcelain");

// `.worktrees/` is shared with the operator and other tools: a tree Kermanych did not make is
// never touched, however unreferenced and clean it is.
test("a worktree no session made is kept, even unreferenced and clean", async () => {
  const dir = await tree("feature/operators-own");
  await gc.run();
  expect(existsSync(dir)).toBe(true);
  expect(registered()).toContain("feature/operators-own");
  // The main checkout is never a candidate.
  expect(existsSync(join(repo, "file.txt"))).toBe(true);
});

test("a finished session's leftover tree with uncommitted changes is kept", async () => {
  const dir = await tree("feature/dirty");
  reg.updateSession(session("feature/dirty", ""), { status: "merged" });
  writeFileSync(join(dir, "wip.txt"), "unsaved\n");
  await gc.run();
  expect(existsSync(join(dir, "wip.txt"))).toBe(true);
  expect(registered()).toContain("feature/dirty");
});

test("a worktree a session row names is kept", async () => {
  const dir = await tree("feature/live");
  session("feature/live", dir);
  await gc.run();
  expect(existsSync(dir)).toBe(true);
  expect(registered()).toContain("feature/live");
});

test("a row left without its path by an interrupted launch adopts its tree, which then stays", async () => {
  const dir = await tree("feature/crash");
  const id = session("feature/crash", "");
  await gc.run();
  expect(reg.listSessions().find((s) => s.id === id)!.worktreePath).toBe(dir);
  expect(existsSync(dir)).toBe(true);
  expect(registered()).toContain("feature/crash");
});

test("a finished row does not adopt the tree on its branch: it is a leftover, removed with its branch kept", async () => {
  const dir = await tree("feature/done");
  const id = session("feature/done", "");
  reg.updateSession(id, { status: "merged" });
  await gc.run();
  expect(reg.listSessions().find((s) => s.id === id)!.worktreePath).toBe("");
  expect(existsSync(dir)).toBe(false);
  expect(registered()).not.toContain("feature/done");
  expect(await wt.refExists(repo, "refs/heads/feature/done")).toBe(true);
});

// Sessions made before the move to `.worktrees/` left their trees in `.gitworktree/`.
test("a finished session's leftover in the older .gitworktree folder is removed, prefix folder too", async () => {
  const dir = await tree("feature/old-layout", ".gitworktree");
  reg.updateSession(session("feature/old-layout", ""), { status: "merged" });
  await gc.run();
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(repo, ".gitworktree", "feature"))).toBe(false);
  expect(registered()).not.toContain("feature/old-layout");
});

test("legacy leftovers go; a referenced legacy path and a dirty legacy tree stay", async () => {
  const bare = join(legacy, "no-git");
  mkdirSync(join(bare, "node_modules", ".cache"), { recursive: true });
  writeFileSync(join(bare, "node_modules", ".cache", "x"), "x");
  const dangling = join(legacy, "dangling");
  mkdirSync(dangling);
  writeFileSync(join(dangling, ".git"), "gitdir: /private/tmp/kmq-gc-gone/.git/worktrees/x\n");
  const referenced = join(legacy, "referenced");
  mkdirSync(referenced);
  writeFileSync(join(referenced, "keep.txt"), "x");
  session("feature/legacy-live", referenced);
  const linked = join(legacy, "linked");
  await wt.addWorktree(repo, linked, "feature/legacy-clean", "dev");
  const dirty = join(legacy, "dirty");
  await wt.addWorktree(repo, dirty, "feature/legacy-dirty", "dev");
  writeFileSync(join(dirty, "wip.txt"), "unsaved\n");

  await gc.run();

  expect(existsSync(bare)).toBe(false);
  expect(existsSync(dangling)).toBe(false);
  expect(existsSync(join(referenced, "keep.txt"))).toBe(true);
  expect(existsSync(linked)).toBe(false);
  expect(registered()).not.toContain("feature/legacy-clean");
  expect(await wt.refExists(repo, "refs/heads/feature/legacy-clean")).toBe(true);
  expect(existsSync(join(dirty, "wip.txt"))).toBe(true);
  expect(registered()).toContain("feature/legacy-dirty");
});

test("a native MCP config of an unknown session is deleted; a known session's and other files stay", async () => {
  const id = session("feature/native", "");
  writeFileSync(join(native, "mcp-gone-session.json"), "{}");
  writeFileSync(join(native, `mcp-${id}.json`), "{}");
  writeFileSync(join(native, "hook.sh"), "#!/bin/sh\n");
  await gc.onModuleInit();
  expect(existsSync(join(native, "mcp-gone-session.json"))).toBe(false);
  expect(existsSync(join(native, `mcp-${id}.json`))).toBe(true);
  expect(existsSync(join(native, "hook.sh"))).toBe(true);
});

test("with KERMANYCH_DB set nothing is swept", async () => {
  process.env.KERMANYCH_DB = join(repo, "other.sqlite");
  const dir = await tree("feature/orphan");
  reg.updateSession(session("feature/orphan", ""), { status: "merged" });
  const crashId = session("feature/crash", "");
  const crash = await tree("feature/crash");
  const bare = join(legacy, "no-git");
  mkdirSync(bare);
  writeFileSync(join(native, "mcp-gone-session.json"), "{}");

  await gc.onModuleInit();

  expect(existsSync(dir)).toBe(true);
  expect(existsSync(crash)).toBe(true);
  expect(reg.listSessions().find((s) => s.id === crashId)!.worktreePath).toBe("");
  expect(existsSync(bare)).toBe(true);
  expect(existsSync(join(native, "mcp-gone-session.json"))).toBe(true);
});

// docs/specs/2026-12-18-agent-screenshots.md, decision 8.
test("screenshot folders of sessions that are gone go; a living session's stay", async () => {
  const living = session("feature/shots", "");
  const gone = randomUUID();
  for (const id of [living, gone]) {
    mkdirSync(join(gc.opts.shotsRoot, id), { recursive: true });
    writeFileSync(join(gc.opts.shotsRoot, id, "0123456789abcdef.png"), "png");
  }
  await gc.run();
  expect(existsSync(join(gc.opts.shotsRoot, living, "0123456789abcdef.png"))).toBe(true);
  expect(existsSync(join(gc.opts.shotsRoot, gone))).toBe(false);
});

test("conversations of legacy trees nothing names go; a row's and a living tree's stay", async () => {
  const home = mkdtempSync(join(tmpdir(), "kmq-gc-home-"));
  trash.push(home);
  gc.opts.home = home;
  gc.opts.legacyRoot = join(home, ".kermanych", "worktrees");
  gc.opts.ompSessionsRoot = join(home, ".omp", "agent", "sessions");
  const conv = (id: string) => join(gc.opts.ompSessionsRoot, `-.kermanych-worktrees-${id}`);
  const [gone, retired, living] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [gone, retired, living]) {
    mkdirSync(conv(id), { recursive: true });
    writeFileSync(join(conv(id), "2026-01-01_x.jsonl"), "{}\n");
  }
  const projectRoot = join(gc.opts.ompSessionsRoot, "-Documents-app");
  mkdirSync(projectRoot);
  // A retired session: its tree is gone, its row still reads the conversation.
  reg.updateSession(session("feature/retired", ""), { status: "merged", ompSessionFile: join(conv(retired), "2026-01-01_x.jsonl") });
  // A living legacy tree a row still names.
  mkdirSync(join(gc.opts.legacyRoot, living), { recursive: true });
  session("feature/living", join(gc.opts.legacyRoot, living));

  await gc.run();

  expect(existsSync(conv(gone))).toBe(false);
  expect(existsSync(conv(retired))).toBe(true);
  expect(existsSync(conv(living))).toBe(true);
  expect(existsSync(projectRoot)).toBe(true);
});

// A multi-repo session's trees sit side by side in its session folder, not inside the
// repositories (docs/specs/2026-12-05-multi-repo-tasks.md, decision 5).
async function twoRepos(): Promise<{ fe: string; be: string }> {
  const root = mkdtempSync(join(tmpdir(), "kmq-gc-multi-"));
  trash.push(root);
  const make = (name: string): string => {
    const dir = join(root, name);
    mkdirSync(dir);
    execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: dir });
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "file.txt"), "base\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    return dir;
  };
  const [fe, be] = [make("fe"), make("be")];
  reg.upsertProject({ id: "fe", name: "FE", localRepoPath: fe });
  reg.upsertProject({ id: "be", name: "BE", localRepoPath: be });
  return { fe, be };
}

test("a multi-repo launch interrupted before its row was written adopts every tree in its session folder", async () => {
  const { fe, be } = await twoRepos();
  const { dirs } = sessionLayout(reg.listProjects().filter((p) => p.id !== "p1"), "feature/both");
  await wt.addWorktree(fe, dirs[0]!, "feature/both", "dev");
  await wt.addWorktree(be, dirs[1]!, "feature/both", "dev");
  const id = reg.createSession({
    projectId: "fe", name: "both", task: "t", worktreePath: "", branch: "feature/both", baseBranch: "dev",
    extraRepos: [{ projectId: "be", worktreePath: "", baseBranch: "dev" }],
  }).id;

  await gc.run();

  const row = reg.listSessions().find((s) => s.id === id)!;
  expect(row.worktreePath).toBe(dirs[0]);
  expect(row.extraRepos).toEqual([{ projectId: "be", worktreePath: dirs[1], baseBranch: "dev" }]);
  expect(existsSync(dirs[0]!)).toBe(true);
  expect(existsSync(dirs[1]!)).toBe(true);
});

test("a finished multi-repo session's leftover tree goes with its session folder; another branch's tree beside it stays", async () => {
  const { fe, be } = await twoRepos();
  const projects = reg.listProjects().filter((p) => p.id !== "p1");
  const { folder, dirs } = sessionLayout(projects, "feature/done-both");
  await wt.addWorktree(be, dirs[1]!, "feature/done-both", "dev");
  const id = reg.createSession({
    projectId: "fe", name: "both", task: "t", worktreePath: "", branch: "feature/done-both", baseBranch: "dev",
    extraRepos: [{ projectId: "be", worktreePath: "", baseBranch: "dev" }],
  }).id;
  reg.updateSession(id, { status: "merged" });
  // Not a session's: the operator's own tree in the same worktrees folder.
  const own = join(folder, "..", "operators-own");
  await wt.addWorktree(fe, own, "feature/operators-own", "dev");

  await gc.run();

  expect(existsSync(dirs[1]!)).toBe(false);
  expect(existsSync(folder)).toBe(false);
  expect(await wt.refExists(be, "refs/heads/feature/done-both")).toBe(true);
  expect(existsSync(own)).toBe(true);
});
