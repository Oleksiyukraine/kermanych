// apps/api/src/gc/startup-gc.service.ts
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { lstat, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { worktreeDir, WORKTREE_FOLDERS, type Project, type Session } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { WorktreeService } from "../worktree/worktree.service";
import { sessionLayout } from "../worktree/session-folder";
import { ompServices } from "../runtime/omp-services";
import { worktreeTrash } from "../worktree/worktree-trash";
import { shotsRoot } from "../shots/shot-store";

export type StartupGcOptions = {
  // Where Kermanych once kept every worktree, one `<uuid>/` folder each, before they moved into
  // the project's own worktrees folder (WORKTREE_FOLDERS).
  legacyRoot: string;
  // Where native sessions write their per-session claude MCP config (native-hooks.ts).
  nativeRoot: string;
  // omp's conversations, one folder per working directory, named after the directory's path
  // relative to `home` with every separator turned into `-`.
  ompSessionsRoot: string;
  // The sessions' screenshot folders, one `<sessionId>/` each (shots/shot-store.ts).
  shotsRoot: string;
  home: string;
};

// The real path, so a tree git registered under `/private/var/...` and a row that stored it as
// `/var/...` (macOS links the temp folders) compare equal. A path that is gone keeps its
// resolved form: nothing on disk can be confused with it any more.
async function canon(p: string): Promise<string> {
  return realpath(p).catch(() => resolve(p));
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// What a long-running Kermanych leaves on disk and nothing else ever deletes: the trees finished
// sessions left behind, rows that never learned their tree's path, the leftovers of the older
// `~/.kermanych/worktrees/` layout and the omp conversations of those trees nothing names any
// more, and native sessions' MCP configs, each holding a live bearer. Swept once per start,
// before the api listens — no launch can add a worktree its row does not name yet while the
// sweep is deciding which trees are orphans — and before the supervisor restores its slot queue
// from the rows adoption repairs (`ready()`).
// Every step is best effort: a failure is logged and the next step still runs, and the api
// starts either way. Uncommitted work is never deleted; such a tree stays and is named in the log.
@Injectable()
export class StartupGcService implements OnModuleInit {
  readonly opts: StartupGcOptions = {
    legacyRoot: join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "worktrees"),
    nativeRoot: join(tmpdir(), "kermanych-native"),
    ompSessionsRoot: join(homedir(), ".omp", "agent", "sessions"),
    shotsRoot: shotsRoot(),
    home: homedir(),
  };
  private sweep?: Promise<void>;

  constructor(
    private registry: RegistryService,
    private worktrees: WorktreeService,
  ) {}

  onModuleInit(): Promise<void> {
    return this.ready();
  }

  // The one sweep of this start, begun by whoever asks first: Nest runs the init hooks of one
  // module side by side, so the supervisor may ask before this service's own hook has run.
  // PreviewService.sweep's rule: only the api on the machine's own registry sweeps. One on a
  // custom KERMANYCH_DB (preview mode, a test) knows none of the real sessions and would take
  // their worktrees and configs for orphans.
  ready(): Promise<void> {
    this.sweep ??= process.env.KERMANYCH_DB ? Promise.resolve() : this.run();
    return this.sweep;
  }

  // Adoption goes first: a row it repairs names its tree before the sweep that follows would
  // take that tree for an orphan. The legacy conversations follow the legacy trees, whose
  // removal makes theirs orphans too.
  async run(): Promise<void> {
    await this.step("emptying the worktree trash", async () => worktreeTrash()?.sweep());
    await this.step("adopting worktrees of interrupted launches", () => this.adopt());
    await this.step("sweeping project worktrees", () => this.sweepProjects());
    await this.step(`sweeping ${this.opts.legacyRoot}`, () => this.sweepLegacy());
    await this.step("stopping omp services of removed worktrees", () => this.stopServicesOfRemovedTrees());
    await this.step(`sweeping legacy conversations in ${this.opts.ompSessionsRoot}`, () => this.sweepLegacyConversations());
    await this.step(`sweeping ${this.opts.nativeRoot}`, () => this.sweepNativeConfigs());
    await this.step(`sweeping ${this.opts.shotsRoot}`, () => this.sweepShots());
  }

  private async step(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      console.warn(`[gc] ${what} failed: ${errText(err)}`);
    }
  }

  // The launch's crash window (SupervisorService.launch): `addWorktree` ran, the process died
  // before `updateSession` stored the path. The row then owns a tree it cannot see — delete
  // skips it, and `branch -D` fails on a branch checked out there. The tree is exactly where
  // the launch put it, on the row's own branch, in the current worktrees folder or, for a launch
  // from before the move, `.gitworktree/` — so the row is given its path back rather than the
  // work being thrown away.
  private async adopt(): Promise<void> {
    const repos = new Map(this.registry.listProjects().filter((p) => p.localRepoPath).map((p) => [p.id, p.localRepoPath] as const));
    const sessions = this.registry.listSessions();
    const owned = new Set(await Promise.all(sessions.filter((s) => s.worktreePath).map((s) => canon(s.worktreePath))));
    for (const s of sessions) {
      if (!s.worktree || s.worktreePath || s.status === "merged" || !s.branch) continue;
      const repo = repos.get(s.projectId);
      if (!repo) continue;
      try {
        if (s.extraRepos?.length) {
          await this.adoptMulti(s, owned);
          continue;
        }
        const trees = await this.worktrees.listWorktrees(repo);
        for (const folder of WORKTREE_FOLDERS) {
          const dir = worktreeDir(repo, s.branch, folder);
          const want = await canon(dir);
          if (owned.has(want)) continue;
          const match = await Promise.all(trees.map(async (t) => t.branch === s.branch && (await canon(t.path)) === want));
          if (!match.includes(true) || !(await stat(dir).catch(() => undefined))?.isDirectory()) continue;
          this.registry.updateSession(s.id, { worktreePath: dir });
          owned.add(want);
          console.warn(`[gc] session ${s.id} adopted its worktree ${dir}, left unrecorded by an interrupted launch`);
          break;
        }
      } catch (err) {
        console.warn(`[gc] adopting the worktree of session ${s.id} failed: ${errText(err)}`);
      }
    }
  }

  // A multi-repo session's trees, where the launch lays them out (worktree/session-folder.ts):
  // project id → tree, side by side in the session folder. `rootOf` picks the form of each
  // repository's path the layout is told from. Empty for a single-repository session, and when a
  // repository of the session is not bound here any more — the layout cannot be told then.
  private multiTrees(s: Session, rootOf: (p: Project) => string = (p) => p.localRepoPath): Map<string, string> {
    const projects = this.registry.listProjects();
    const all = [s.projectId, ...(s.extraRepos ?? []).map((r) => r.projectId)].map((id) => projects.find((p) => p.id === id));
    if (!s.extraRepos?.length || all.some((p) => !p?.localRepoPath)) return new Map();
    try {
      const { dirs } = sessionLayout(all.map((p) => ({ ...p!, localRepoPath: rootOf(p!) })), s.branch);
      return new Map(all.map((p, i) => [p!.id, dirs[i]!] as const));
    } catch {
      return new Map(); // not a branch name the layout accepts: Kermanych never made a tree for it
    }
  }

  // The same crash window of a multi-repo launch: its trees sit side by side in the session folder
  // and the row stores none of them. Each one found there on the row's branch goes back onto the
  // row — once the row's own repository's is among them, since the session folder hangs off it.
  private async adoptMulti(s: Session, owned: Set<string>): Promise<void> {
    const projects = this.registry.listProjects();
    const found = new Map<string, string>();
    for (const [projectId, dir] of this.multiTrees(s)) {
      const want = await canon(dir);
      if (owned.has(want)) continue;
      const trees = await this.worktrees.listWorktrees(projects.find((p) => p.id === projectId)!.localRepoPath);
      const match = await Promise.all(trees.map(async (t) => t.branch === s.branch && (await canon(t.path)) === want));
      if (match.includes(true) && (await stat(dir).catch(() => undefined))?.isDirectory()) found.set(projectId, dir);
    }
    const own = found.get(s.projectId);
    if (!own) return;
    this.registry.updateSession(s.id, { worktreePath: own, extraRepos: s.extraRepos!.map((r) => ({ ...r, worktreePath: found.get(r.projectId) ?? r.worktreePath })) });
    for (const dir of found.values()) owned.add(await canon(dir));
    console.warn(`[gc] session ${s.id} adopted its worktrees in ${dirname(own)}, left unrecorded by an interrupted launch`);
  }

  // Paths no sweep may delete: every row's worktree (each repository's of a multi-repo session),
  // every «Тестування» testing copy (its tree sits in the worktrees folder on no session's branch,
  // docs/specs/2026-12-02-testing-scenarios.md) and every bound checkout — a project can be bound
  // to a linked worktree of another project's
  // repository, and then lives inside that repository's worktrees folder. A candidate that is one
  // of them, or contains one, stays.
  private async protectedPaths(): Promise<string[]> {
    const paths = [
      ...this.registry.listSessions().flatMap((s) => [s.worktreePath, ...(s.extraRepos ?? []).map((r) => r.worktreePath)]),
      ...this.registry.listTestingCopies().map((c) => c.worktreePath),
      ...this.registry.listProjects().map((p) => p.localRepoPath),
    ].filter(Boolean);
    return Promise.all(paths.map(canon));
  }

  private static holds(candidate: string, kept: string[]): boolean {
    return kept.some((p) => p === candidate || p.startsWith(candidate + sep));
  }

  // `<repo>/.worktrees/` (and the older `.gitworktree/`) is not Kermanych's alone: the operator,
  // omp and other tools put their own worktrees there too, under any folder name and on any
  // branch. So a tree no row names is NOT an orphan by itself — only one Kermanych provably made:
  // it sits at `worktreeDir(repo, branch)`, in either folder, of a session row of this repository
  // — or, for a multi-repo session, at the repository's place in the session folder — and that
  // row does not own it any more (a finished session whose retirement left the tree behind).
  // Never the main checkout, a locked tree, or a tree with uncommitted work. A deleted session's
  // tree is not provable once its row is gone; deleteSession removes it before the row, so only
  // a crash in between could leave one.
  private async sweepProjects(): Promise<void> {
    const kept = await this.protectedPaths();
    const sessions = this.registry.listSessions();
    const seen = new Set<string>();
    for (const project of this.registry.listProjects()) {
      const repo = project.localRepoPath;
      if (!repo) continue;
      try {
        const key = await canon(repo);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!(await this.worktrees.isGitRepo(repo))) continue;
        await this.worktrees.pruneWorktrees(repo);
        // Every project bound to this checkout, and the trees their agents would have been given:
        // inside the repository for a single-repository session, in the session folder for a
        // multi-repo one (docs/specs/2026-12-05-multi-repo-tasks.md, decision 5).
        const projects = new Set<string>();
        for (const p of this.registry.listProjects()) if (p.localRepoPath && (await canon(p.localRepoPath)) === key) projects.add(p.id);
        const made = new Set<string>();
        for (const s of sessions) {
          if (!s.worktree || !s.branch) continue;
          if (!projects.has(s.projectId) && !s.extraRepos?.some((r) => projects.has(r.projectId))) continue;
          if (s.extraRepos?.length) {
            for (const [id, dir] of this.multiTrees(s)) if (projects.has(id)) made.add(await canon(dir));
            continue;
          }
          try {
            for (const folder of WORKTREE_FOLDERS) made.add(await canon(worktreeDir(repo, s.branch, folder)));
          } catch {
            /* not a branch name worktreeDir accepts: Kermanych never made a tree for it */
          }
        }
        const [, ...linked] = await this.worktrees.listWorktrees(repo);
        for (const tree of linked) {
          const path = await canon(tree.path);
          if (!made.has(path) || tree.locked || StartupGcService.holds(path, kept)) continue;
          await this.removeIfClean(repo, path);
        }
      } catch (err) {
        console.warn(`[gc] sweeping the worktrees of ${repo} failed: ${errText(err)}`);
      }
    }
  }

  // The older layout: one `<uuid>/` folder per worktree. What no row names is a leftover — a
  // folder without `.git` that a surviving process wrote back into, a tree whose repository's
  // registration is gone (its `.git` file points at a git directory that no longer exists), or
  // a still-registered tree, removed through its own repository so git forgets it too. A folder
  // whose `.git` is a directory is a standalone clone Kermanych never made, and stays.
  private async sweepLegacy(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.opts.legacyRoot);
    } catch {
      return;
    }
    const kept = await this.protectedPaths();
    for (const name of names) {
      const dir = join(this.opts.legacyRoot, name);
      try {
        if (!(await lstat(dir)).isDirectory()) continue;
        const path = await canon(dir);
        if (StartupGcService.holds(path, kept)) continue;
        const dotGit = await lstat(join(path, ".git")).catch(() => undefined);
        if (dotGit?.isDirectory()) continue;
        if (!dotGit || !(await this.gitdirExists(path))) {
          await rm(path, { recursive: true, force: true, maxRetries: 3 });
          continue;
        }
        const main = await this.worktrees.mainCheckout(path);
        if (!main) {
          console.warn(`[gc] kept ${path}: its repository could not be resolved`);
          continue;
        }
        await this.removeIfClean(main, path);
      } catch (err) {
        console.warn(`[gc] sweeping ${dir} failed: ${errText(err)}`);
      }
    }
  }

  // A tree that is gone — removed before Kermanych stopped the services in it, or deleted by hand —
  // can still have services omp's daemon runs from it (runtime/omp-services.ts): they hold their
  // ports and run a deleted branch's code. Only a tree Kermanych provably made counts, by
  // sweepProjects' rule (`worktreeDir(repo, branch)` of a session row of that repository, in
  // either folder; a multi-repo session's trees and its session folder) or a folder of the legacy
  // root; a service of any other scope stays. A tree still on disk keeps its services: a live
  // session may use them, and the sweeps above stopped those of every tree they removed.
  private async stopServicesOfRemovedTrees(): Promise<void> {
    const omp = ompServices();
    if (!omp) return;
    // Each tree under the repository's path as written and as resolved: omp files a scope under
    // the cwd it was given, and a gone tree no longer resolves through a link (`/var` →
    // `/private/var`).
    const bases = new Map<string, Set<string>>();
    const resolved = new Map<string, string>();
    for (const p of this.registry.listProjects()) {
      if (!p.localRepoPath) continue;
      resolved.set(p.id, await canon(p.localRepoPath));
      bases.set(p.id, new Set([p.localRepoPath, resolved.get(p.id)!]));
    }
    const made = new Set<string>();
    for (const s of this.registry.listSessions()) {
      if (!s.worktree || !s.branch) continue;
      if (s.extraRepos?.length) {
        // A multi-repo session's agent runs in the session folder itself, so that counts too.
        for (const dir of [...this.multiTrees(s).values(), ...this.multiTrees(s, (p) => resolved.get(p.id)!).values()]) {
          made.add(resolve(dir));
          made.add(dirname(resolve(dir)));
        }
        continue;
      }
      for (const base of bases.get(s.projectId) ?? []) {
        for (const folder of WORKTREE_FOLDERS) {
          try {
            made.add(resolve(worktreeDir(base, s.branch, folder)));
          } catch {
            /* not a branch name worktreeDir accepts: Kermanych never made a tree for it */
          }
        }
      }
    }
    const legacy = new Set([resolve(this.opts.legacyRoot), await canon(this.opts.legacyRoot)]);
    // Is the Kermanych tree the scope lies in (the scope itself or one of its parents) gone?
    const goneTree = async (scope: string): Promise<boolean> => {
      for (let dir = resolve(scope); dir !== dirname(dir); dir = dirname(dir)) {
        if (!made.has(dir) && !legacy.has(dirname(dir))) continue;
        return !(await stat(dir).then(() => true, () => false));
      }
      return false;
    };
    await omp.stopWhere(goneTree, "its worktree was removed");
  }

  // omp keeps a legacy tree's conversations in `<sessions>/-<legacy root, home-relative>-<uuid>/`.
  // The legacy root is Kermanych's alone, so such a folder is Kermanych's too, and once its tree
  // is gone and no row's `ompSessionFile` lies inside, nothing can open it again: a deleted
  // session's history. A retired session's stays — its row still reads its transcript and can be
  // reopened. Folders of the project-root and worktrees-folder layouts are never touched: the
  // operator's own omp conversations live under the same names. Off when the legacy root is not
  // under home (a custom KERMANYCH_SKILLS_HOME, a spec): its folders' names are not knowable.
  private async sweepLegacyConversations(): Promise<void> {
    const rel = relative(this.opts.home, this.opts.legacyRoot);
    if (!rel || rel.startsWith("..") || resolve(this.opts.home, rel) !== resolve(this.opts.legacyRoot)) return;
    const prefix = `-${rel.split(sep).join("-")}-`;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    let names: string[];
    try {
      names = await readdir(this.opts.ompSessionsRoot);
    } catch {
      return;
    }
    const files = this.registry.listSessions().map((s) => s.ompSessionFile).filter((f): f is string => !!f);
    for (const name of names) {
      const id = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      if (!uuid.test(id)) continue;
      const dir = join(this.opts.ompSessionsRoot, name);
      if (await stat(join(this.opts.legacyRoot, id)).then(() => true, () => false)) continue;
      if (files.some((f) => f.startsWith(dir + sep))) continue;
      await rm(dir, { recursive: true, force: true }).catch((err: unknown) => console.warn(`[gc] removing ${dir} failed: ${errText(err)}`));
    }
  }

  // A linked worktree's `.git` is a file, `gitdir: <path>`, relative to the tree when not absolute.
  private async gitdirExists(dir: string): Promise<boolean> {
    const text = await readFile(join(dir, ".git"), "utf8").catch(() => "");
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (!m) return false;
    return (await stat(resolve(dir, m[1]!.trim())).catch(() => undefined)) !== undefined;
  }

  // Uncommitted work outranks disk: such a tree stays, named in the log for the operator. A
  // failing `git status` reads as dirty here (its error text is output), which keeps the tree too.
  private async removeIfClean(repo: string, dir: string): Promise<void> {
    if (await this.worktrees.hasUncommitted(dir)) {
      console.warn(`[gc] kept orphaned worktree ${dir}: it has uncommitted changes`);
      return;
    }
    await this.worktrees.removeWorktree(repo, dir);
  }

  // The screenshot folders whose session row is gone (docs/specs/2026-12-18-agent-screenshots.md,
  // decision 8): a delete that failed half-way, or a row removed by an older build.
  private async sweepShots(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.opts.shotsRoot);
    } catch {
      return;
    }
    const ids = new Set(this.registry.listSessions().map((s) => s.id));
    for (const name of names) {
      if (ids.has(name)) continue;
      await rm(join(this.opts.shotsRoot, name), { recursive: true, force: true }).catch((err: unknown) =>
        console.warn(`[gc] removing the screenshots of ${name} failed: ${errText(err)}`),
      );
    }
  }

  // `mcp-<session id>.json` holds that session's browser bearer and is rewritten on every native
  // launch; once its row is gone, nothing reads it again. Other files there are shared hook
  // scripts and settings, and stay.
  private async sweepNativeConfigs(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.opts.nativeRoot);
    } catch {
      return;
    }
    const ids = new Set(this.registry.listSessions().map((s) => s.id));
    for (const name of names) {
      const m = /^mcp-(.+)\.json$/.exec(name);
      if (!m || ids.has(m[1]!)) continue;
      await rm(join(this.opts.nativeRoot, name), { force: true }).catch((err: unknown) =>
        console.warn(`[gc] removing ${name} failed: ${errText(err)}`),
      );
    }
  }
}
