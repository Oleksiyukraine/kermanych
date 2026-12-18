// apps/api/test/omp-services.spec.ts
import { afterEach, beforeEach, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeDir } from "@kermanych/core";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { StartupGcService } from "../src/gc/startup-gc.service";
import { OmpServices, setOmpServices, type RunOmp } from "../src/runtime/omp-services";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" });

type Unit = { id: string; dir: string; kind?: string; pids?: number[] };

// omp's daemon as `omp ps` shows it: units grouped by the scope they were started in. A stop
// is recorded, never carried out.
function daemon(units: Unit[]): { run: RunOmp; stopped: string[] } {
  const stopped: string[] = [];
  const run: RunOmp = async (args) => {
    if (args.join(" ") === "ps --all --json") {
      const dirs = [...new Set(units.map((u) => u.dir))];
      const reports: unknown[] = dirs.map((dir) => ({
        scope: { kind: "project", dir },
        units: units.filter((u) => u.dir === dir).map((u) => ({ id: u.id, kind: u.kind ?? "proc", key: u.id, pids: u.pids ?? [4242] })),
      }));
      // A session-scoped unit (an eval kernel) belongs to no tree.
      reports.push({ scope: { kind: "session", id: "s" }, units: [{ id: "kernel", kind: "external", key: "python-eval", pids: [4243] }] });
      return JSON.stringify({ daemon: { pid: 1 }, reports });
    }
    if (args[0] === "ps" && args[1] === "stop") {
      stopped.push(args[2]!);
      return "{}";
    }
    return undefined;
  };
  return { run, stopped };
}

const wt = new WorktreeService();
let repo: string;
let legacy: string;
let trash: string[];
const prevDb = process.env.KERMANYCH_DB;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kmq-omp-svc-"));
  legacy = mkdtempSync(join(tmpdir(), "kmq-omp-svc-legacy-"));
  trash = [repo, legacy];
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: repo });
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  delete process.env.KERMANYCH_DB;
});
afterEach(() => {
  setOmpServices(undefined);
  if (prevDb === undefined) delete process.env.KERMANYCH_DB;
  else process.env.KERMANYCH_DB = prevDb;
  for (const d of trash) rmSync(d, { recursive: true, force: true });
});

test("removing a worktree stops the omp services filed under it, and only those", async () => {
  const tree = worktreeDir(repo, "feature/harness");
  await wt.addWorktree(repo, tree, "feature/harness", "dev");
  const sibling = worktreeDir(repo, "feature/harness-2");
  const { run, stopped } = daemon([
    { id: "in-tree", dir: tree },
    { id: "in-subfolder", dir: join(tree, "apps", "api") },
    // omp may file the scope under the resolved path (`/private/var/...` for `/var/...`).
    { id: "resolved-path", dir: join(realpathSync(tree), "apps") },
    { id: "exited", dir: tree, pids: [] },
    { id: "mcp-server", dir: tree, kind: "mcp" },
    { id: "sibling", dir: sibling },
    { id: "operators-own", dir: repo },
  ]);
  setOmpServices(new OmpServices(run));

  await wt.removeWorktree(repo, tree);

  expect(stopped.sort()).toEqual(["in-subfolder", "in-tree", "resolved-path"]);
  expect(existsSync(tree)).toBe(false);
});

test("a worktree is still removed when omp cannot be asked", async () => {
  const tree = worktreeDir(repo, "feature/no-omp");
  await wt.addWorktree(repo, tree, "feature/no-omp", "dev");
  setOmpServices(new OmpServices(async () => undefined));

  await wt.removeWorktree(repo, tree);

  expect(existsSync(tree)).toBe(false);
});

test("the startup sweep stops the services of a removed Kermanych worktree; a living tree's and a stranger's stay", async () => {
  const reg = new RegistryService(":memory:");
  reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  const gc = new StartupGcService(reg, wt);
  const native = mkdtempSync(join(tmpdir(), "kmq-omp-svc-native-"));
  trash.push(native);
  gc.opts.legacyRoot = legacy;
  gc.opts.nativeRoot = native;
  gc.opts.home = native;
  gc.opts.ompSessionsRoot = join(native, "no-omp-sessions");
  gc.opts.shotsRoot = join(native, "shots");

  // A finished session whose tree was removed while its dev server kept running.
  const done = reg.createSession({ projectId: "p1", name: "done", task: "t", worktreePath: "", branch: "feature/done", baseBranch: "dev" });
  reg.updateSession(done.id, { status: "merged" });
  const gone = worktreeDir(repo, "feature/done");
  // A session at work: its tree is on disk.
  const live = worktreeDir(repo, "feature/live");
  await wt.addWorktree(repo, live, "feature/live", "dev");
  reg.createSession({ projectId: "p1", name: "live", task: "t", worktreePath: live, branch: "feature/live", baseBranch: "dev" });
  // A tree of the older layout, gone, and one the operator made by hand at a path no row names.
  const legacyTree = join(legacy, randomUUID());
  const strangers = worktreeDir(repo, "feature/operators-own");
  const elsewhere = join(tmpdir(), `kmq-omp-svc-nowhere-${randomUUID()}`);

  const { run, stopped } = daemon([
    { id: "gone-tree", dir: join(gone, "kermanych", "apps", "api") },
    { id: "gone-tree-resolved", dir: worktreeDir(realpathSync(repo), "feature/done") },
    { id: "legacy-tree", dir: legacyTree },
    { id: "live-tree", dir: live },
    { id: "strangers-tree", dir: strangers },
    { id: "elsewhere", dir: elsewhere },
    { id: "main-checkout", dir: repo },
  ]);
  setOmpServices(new OmpServices(run));

  await gc.run();

  expect(stopped.sort()).toEqual(["gone-tree", "gone-tree-resolved", "legacy-tree"]);
  expect(existsSync(live)).toBe(true);
});

test("with KERMANYCH_DB set the startup sweep stops no service", async () => {
  process.env.KERMANYCH_DB = join(repo, "other.sqlite");
  const reg = new RegistryService(":memory:");
  reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  reg.updateSession(reg.createSession({ projectId: "p1", name: "done", task: "t", worktreePath: "", branch: "feature/done", baseBranch: "dev" }).id, { status: "merged" });
  const { run, stopped } = daemon([{ id: "gone-tree", dir: worktreeDir(repo, "feature/done") }]);
  setOmpServices(new OmpServices(run));

  await new StartupGcService(reg, wt).onModuleInit();

  expect(stopped).toEqual([]);
});
