// apps/api/src/worktree/worktree.service.ts
import { Injectable } from "@nestjs/common";
import { spawn } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { addedFileDiff, splitDiff, type SplitDiff } from "./split-diff";
import { isGitBranchName, worktreeDir, WORKTREE_FOLDERS, type CheckoutState, type GitProvider, type TreeEntry, type FileContent, type ReleaseCommit } from "@kermanych/core";
import { credentialEnv } from "../git/git-credentials";
import { ompServices, within } from "../runtime/omp-services";
import { runWorktreeTeardown } from "./worktree-config";
import { worktreeTrash } from "./worktree-trash";
import { dropLoneSessionSecrets } from "../secrets/session-secrets";

export type ChangedFile = { path: string; added: number; removed: number };

// A branch's work at one moment (workMark): the commit it stood at and its changes against the
// fork point `from`, uncommitted ones included. `base` is the branch its pull request targets.
export type WorkMark = { dir: string; base: string; from: string; head: string; patch: string };

// A diff with its files' patches in a fixed order: a new file moves from the end of diff() to its
// alphabetical place once it is committed, and that commit changes nothing a reader would see.
export function orderedPatches(diff: string): string {
  return diff.split(/^(?=diff --git )/m).sort().join("");
}

// What a single-branch fetch from `origin` came to. `absent`: origin has no such branch.
// `skipped`: nothing was asked — no `origin` remote, or a name git would not take as a branch.
export type BranchFetch = "fetched" | "absent" | "failed" | "skipped";

// A published documentation folder and the checkout it must stay inside, for the docs readers.
export type DocsRoot = { repo: string; dir: string };

// A documentation file whose real path is outside the folder it is read under.
export class DocOutsideError extends Error {}

// A path that round-tripped through the browser, relative to the folder it is read under ("" is
// that folder): no absolute path, no `..` hop out of it. A check of the text only; it does not
// see symlinks.
function guardedPath(rel: string): string {
  const p = rel.trim();
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split(/[\\/]/).includes("..")) {
    throw new Error("invalid path");
  }
  return p;
}

// Upper bound on a changed-files listing: the Зміни tab is a summary, and an agent that
// touched thousands of paths must not turn one tab open into an unbounded walk.
const MAX_CHANGED_FILES = 500;

// Head slice git itself inspects when deciding whether a blob is binary.
const BINARY_SNIFF_BYTES = 8000;
const MAX_COUNT_BYTES = 4 * 1024 * 1024;

// Keep git from octal-escaping non-ASCII paths, so a Cyrillic filename reaches the UI
// as itself instead of "\321\204...".
const RAW_PATHS = ["-c", "core.quotePath=false"];

// A pathspec that comes back from the UI is a literal file name: without this git would
// read `*`, `[` or a leading `:` in a name as a glob or as pathspec magic.
const LITERAL_PATHS = ["--literal-pathspecs"];

// Ceiling on the footer's background `git fetch`: a hung remote must not keep the request
// (and the per-repo in-flight slot) open forever.
const FETCH_TIMEOUT_MS = 30_000;

// Ceiling on a single-branch fetch the api makes on its own — before a worktree forks and
// after a pull-request turn. Shorter than the footer's: a launch waits on this one.
const BRANCH_FETCH_TIMEOUT_MS = 15_000;

// Ceiling on the api's own push of a «Синергія» branch: a prototype is small, but the operator
// waits on it in the «Задача →» dialog.
const PUSH_TIMEOUT_MS = 60_000;

// Ceiling on the footer's Pull: like the push, the operator waits on it, and it holds the repo's
// serialRemote slot, so a hung remote must not queue every later fetch behind it.
const PULL_TIMEOUT_MS = 60_000;

// A repository's read-only copy (docs/specs/2026-12-05-multi-repo-tasks.md, decision 11): its
// folder under the repository's worktrees folder, and how long a refresh is good for — sessions
// that start within it share one.
export const READ_COPY_FOLDER = "kermanych-read";
const READ_COPY_REFRESH_MS = 120_000;

/** A read-only copy as it stands: where, at which commit, and whether origin could not be asked. */
export type ReadCopy = { path: string; sha: string; stale: boolean };

// What baseDocs answers: the ref it read, its commit (abbreviated) and the documents' paths.
export type BaseDocList = { ref: string; sha: string; paths: string[] };

// A document the task form offers: Markdown, under `docs/` by the callers' pathspec.
const MARKDOWN_RE = /\.mdx?$/i;

// A small extension→MIME table for the docs raw route. Anything not listed streams as
// application/octet-stream, which a browser downloads rather than mis-renders.
const DOC_MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif", ".ico": "image/x-icon",
  ".bmp": "image/bmp", ".pdf": "application/pdf",
};

// `opts` is for the few calls that talk to a remote: `env` to refuse credential prompts,
// `timeoutMs` so an unreachable host cannot pin a request open (git is killed, `ok` false).
//
// The deadline must take down git's transport too, not git alone. ssh is git's own child and
// inherits its stdout/stderr, so killing only git (what spawn's `timeout` does) leaves ssh
// holding those pipes — 'close' never fires, the call never settles, and serialRemote queues
// every later fetch of the repo behind it for good (a launch spinning forever after the
// machine slept mid-fetch). So a bounded call runs in its own process group and the deadline
// kills the whole group, then settles without waiting for the pipes. Windows has no process
// groups to kill this way; there it falls back to killing git and still settles.
function git(
  cwd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<{ ok: boolean; out: string; code?: number | null }> {
  const { promise, resolve } = Promise.withResolvers<{ ok: boolean; out: string; code?: number | null }>();
  const group = opts.timeoutMs !== undefined && process.platform !== "win32";
  const p = spawn("git", ["-C", cwd, ...args], { env: opts.env, detached: group });
  const chunks: Buffer[] = [];
  const output = () => Buffer.concat(chunks).toString("utf8");
  p.stdout.on("data", (b: Buffer) => chunks.push(b));
  p.stderr.on("data", (b: Buffer) => chunks.push(b));
  const timer =
    opts.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          try {
            if (group && p.pid !== undefined) process.kill(-p.pid, "SIGKILL");
            else p.kill("SIGKILL");
          } catch {
            // Already gone: nothing left to kill.
          }
          p.stdout.destroy();
          p.stderr.destroy();
          resolve({ ok: false, out: `${output()}\ngit ${args[0] ?? ""} timed out after ${opts.timeoutMs} ms` });
        }, opts.timeoutMs);
  p.on("error", (e) => {
    clearTimeout(timer);
    resolve({ ok: false, out: String(e) });
  });
  p.on("close", (code) => {
    clearTimeout(timer);
    resolve({ ok: code === 0, out: output(), code });
  });
  return promise;
}

// Like `git`, but stdout only. A diff is content: a stray warning on stderr merged into
// the patch would be parsed as part of the file. stderr is still drained, or a chatty
// command would block on a full pipe.
function gitStdout(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const { promise, resolve } = Promise.withResolvers<{ ok: boolean; out: string }>();
  const p = spawn("git", ["-C", cwd, ...args]);
  const chunks: Buffer[] = [];
  p.stdout.on("data", (b: Buffer) => chunks.push(b));
  p.stderr.resume();
  p.on("error", () => resolve({ ok: false, out: "" }));
  p.on("close", (code) => resolve({ ok: code === 0, out: Buffer.concat(chunks).toString("utf8") }));
  return promise;
}

// A never-added file has no blob to diff against, so its added-line count is measured
// here the way numstat would: `\n`-terminated lines, with a final unterminated line
// still counting as one. A NUL byte in the head marks the file binary (0, git's "-");
// unreadable or oversized files also report 0 rather than sinking the whole listing.
async function addedLines(file: string): Promise<number> {
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size === 0 || st.size > MAX_COUNT_BYTES) return 0;
    const buf = await readFile(file);
    if (buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return 0;
    let lines = 0;
    for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) lines++;
    return buf[buf.length - 1] === 10 ? lines : lines + 1;
  } catch {
    return 0;
  }
}

// workingBranch from git's files, without a git process: `<dir>/.git` is a linked worktree's
// pointer file (`gitdir: <path>`) or the repository's own directory, and its `HEAD` reads
// `ref: refs/heads/<branch>`, or a commit id while detached — then a rebase in progress names its
// branch in `rebase-merge/head-name` or `rebase-apply/head-name` beside it, and none means a plain
// detached checkout (""). undefined when the layout is anything else (no `.git`, a reftable store
// whose HEAD names `.invalid`, a symref outside refs/heads): the caller asks git.
const HEAD_REF = "ref: refs/heads/";
async function headFromFiles(dir: string): Promise<string | undefined> {
  const dotGit = join(dir, ".git");
  const st = await stat(dotGit).catch(() => undefined);
  if (!st) return undefined;
  let gitDir = dotGit;
  if (st.isFile()) {
    const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8").catch(() => ""));
    if (!m) return undefined;
    gitDir = resolve(dir, m[1].trim());
  }
  const head = (await readFile(join(gitDir, "HEAD"), "utf8").catch(() => "")).trim();
  if (head.startsWith(HEAD_REF)) {
    const branch = head.slice(HEAD_REF.length);
    return branch && branch !== ".invalid" ? branch : undefined;
  }
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return undefined;
  for (const state of ["rebase-merge", "rebase-apply"]) {
    const ref = (await readFile(join(gitDir, state, "head-name"), "utf8").catch(() => "")).trim();
    if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  }
  return "";
}

@Injectable()
export class WorktreeService {
  // In-flight `git fetch` per repo directory, shared by concurrent `incoming` calls.
  private readonly fetching = new Map<string, Promise<{ ok: boolean; out: string }>>();
  // One remote operation per repo directory at a time: the footer's fetch, a launch's fetch of
  // the base and the post-PR check all write the same remote-tracking refs, and two concurrent
  // fetches fail on each other's ref locks.
  private readonly remoteTail = new Map<string, Promise<unknown>>();

  private serialRemote<T>(repoDir: string, run: () => Promise<T>): Promise<T> {
    const next = (this.remoteTail.get(repoDir) ?? Promise.resolve()).then(run, run);
    this.remoteTail.set(repoDir, next);
    const release = () => {
      if (this.remoteTail.get(repoDir) === next) this.remoteTail.delete(repoDir);
    };
    next.then(release, release);
    return next;
  }

  async isGitRepo(dir: string): Promise<boolean> {
    return (await git(dir, ["rev-parse", "--is-inside-work-tree"])).ok;
  }

  // `base` is the ref the new branch forks from; omit it to fork from the repo's current HEAD.
  // `--no-track`: a remote start point (`refs/remotes/origin/<base>`, see forkStart) would
  // otherwise make the session branch track origin's base, and `git status` / `pull` inside the
  // session would compare against it.
  async addWorktree(repoDir: string, wtDir: string, branch: string, base?: string): Promise<void> {
    const args = ["worktree", "add", "--no-track", wtDir, "-b", branch];
    if (base) args.push(base);
    const r = await git(repoDir, args);
    if (!r.ok) throw new Error(`git worktree add failed: ${r.out}`);
  }

  // Check an EXISTING branch out into a new worktree — the reopen path, where finish kept the
  // session's branch for its pull request. `-b` cannot be used here: the branch already exists.
  async attachWorktree(repoDir: string, wtDir: string, branch: string): Promise<void> {
    const r = await git(repoDir, ["worktree", "add", wtDir, branch]);
    if (!r.ok) throw new Error(`git worktree add failed: ${r.out}`);
  }

  // A «Синергія» card (docs/specs/2026-11-09-merge-design-into-synergy.md, decision 5): the
  // prototype's pushed branch, fetched from origin and checked out into a new worktree tracking
  // it. A local branch of that name is reset to origin's only when origin already holds all of it;
  // one with commits origin lacks is refused, so nothing local is overwritten and a launch that
  // fails later may delete the local branch.
  async attachRemoteBranch(repoDir: string, wtDir: string, branch: string): Promise<void> {
    const fetched = await this.fetchBranch(repoDir, branch);
    if (fetched === "skipped") throw new Error(`cannot take ${branch}: the repository has no origin remote`);
    if (fetched === "absent") throw new Error(`origin has no branch ${branch}: it was deleted or never pushed`);
    if (fetched === "failed") throw new Error(`could not fetch ${branch} from origin`);
    const remote = `refs/remotes/origin/${branch}`;
    if ((await this.refExists(repoDir, `refs/heads/${branch}`)) && !(await this.isAncestor(repoDir, `refs/heads/${branch}`, remote)))
      throw new Error(`the local branch ${branch} has commits origin does not have: push or delete it first`);
    const r = await git(repoDir, ["worktree", "add", "-B", branch, wtDir, remote]);
    if (!r.ok) throw new Error(`git worktree add failed: ${r.out}`);
  }

  // A «Тестування» testing copy (docs/specs/2026-12-02-testing-scenarios.md, decision 7): `ref`
  // checked out on a detached HEAD, so no branch is created or held by the copy.
  async addDetachedWorktree(repoDir: string, wtDir: string, ref: string): Promise<void> {
    const r = await git(repoDir, ["worktree", "add", "--detach", wtDir, ref]);
    if (!r.ok) throw new Error(`git worktree add failed: ${r.out}`);
  }

  // Before each run on a testing copy: `ref` forced over whatever the last run left, and the
  // untracked files gone — NOT the ignored ones (`-x`), so the installed dependencies stay and the
  // preview's `setup` reuses them.
  async resetDetached(dir: string, ref: string): Promise<void> {
    const r = await git(dir, ["checkout", "--force", "--detach", ref]);
    if (!r.ok) throw new Error(`git checkout failed: ${r.out}`);
    const c = await git(dir, ["clean", "-fd"]);
    if (!c.ok) throw new Error(`git clean failed: ${c.out}`);
  }

  // The repository's read-only copy (docs/specs/2026-12-05-multi-repo-tasks.md, decision 11): one
  // detached worktree, `<repo>/.worktrees/kermanych-read`, shared by every session that reads
  // this repository without working in it — so no agent has a reason to fetch, switch or scan
  // branches in the operator's own checkout. Made, or reset to the commit a session launched now
  // would fork from (forkStart of `base`, the default branch; HEAD when there is none), with
  // whatever a reader left in it thrown away. No carried files, no setup: it is read, never run.
  // Refreshes of one repository run one after another, and a result is good for two minutes:
  // sessions that start together share one fetch. Rejects when the copy cannot be made; the
  // caller starts its session without it.
  private readCopies = new Map<string, { at: number; copy: Promise<ReadCopy> }>();

  readCopy(repoDir: string, base: string): Promise<ReadCopy> {
    const known = this.readCopies.get(repoDir);
    if (known && Date.now() - known.at < READ_COPY_REFRESH_MS) return known.copy;
    const refresh = () => this.refreshReadCopy(repoDir, base);
    const copy = known ? known.copy.then(refresh, refresh) : refresh();
    this.readCopies.set(repoDir, { at: Date.now(), copy });
    return copy;
  }

  private async refreshReadCopy(repoDir: string, base: string): Promise<ReadCopy> {
    const dir = worktreeDir(repoDir, READ_COPY_FOLDER);
    const from = base ? await this.forkStart(repoDir, base) : { ref: "HEAD", stale: false };
    const there = await stat(join(dir, ".git")).then(() => true, () => false);
    if (!there || !(await this.resetDetached(dir, from.ref).then(() => true, () => false))) {
      // No copy yet, or one git no longer takes (removed by hand, its registration gone): anew.
      await this.dropReadCopy(repoDir, dir);
      await this.addDetachedWorktree(repoDir, dir, from.ref);
      await this.excludeReadCopy(repoDir);
    }
    return { path: dir, sha: (await this.revParse(dir, "HEAD")).slice(0, 10), stale: from.stale };
  }

  // Where `dir` sits in its git repository: `sub/folder/`, or "" at the root. A project may be bound
  // to a subfolder, while a worktree always starts at the root.
  async repoPrefix(dir: string): Promise<string> {
    const r = await gitStdout(dir, ["rev-parse", "--show-prefix"]);
    if (!r.ok) throw new Error("its folder on this machine is not a readable git checkout");
    return r.out.replace(/\n$/, "");
  }

  // The copy is Kermanych's, not the repository's: in a repository whose `.gitignore` does not
  // name the worktrees folder, a rule in its own `info/exclude` — local, nothing committed —
  // keeps the copy out of the operator's `git status` there.
  private async excludeReadCopy(repoDir: string): Promise<void> {
    const rel = `${WORKTREE_FOLDERS[0]}/${READ_COPY_FOLDER}`;
    if (await this.isIgnored(repoDir, rel)) return;
    const [prefix, exclude] = await Promise.all([gitStdout(repoDir, ["rev-parse", "--show-prefix"]), gitStdout(repoDir, ["rev-parse", "--git-path", "info/exclude"])]);
    if (!prefix.ok || !exclude.ok) return;
    const file = resolve(repoDir, exclude.out.trim());
    await mkdir(dirname(file), { recursive: true });
    const current = await readFile(file, "utf8").catch(() => "");
    await appendFile(file, `${current && !current.endsWith("\n") ? "\n" : ""}/${prefix.out.trim()}${rel}/\n`);
  }

  // Not removeWorktree: the copy holds the repository's `.kermanych/worktree.json`, and a
  // `teardown` must never run in a tree whose `setup` never did.
  private async dropReadCopy(repoDir: string, dir: string): Promise<void> {
    await git(repoDir, ["worktree", "remove", "--force", dir]);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    await git(repoDir, ["worktree", "prune"]);
  }

  // The copy goes with its project.
  async removeReadCopy(repoDir: string): Promise<void> {
    this.readCopies.delete(repoDir);
    await this.dropReadCopy(repoDir, worktreeDir(repoDir, READ_COPY_FOLDER));
  }

  // Push a local branch to origin and set its upstream (docs/specs/2026-11-09-merge-design-into-
  // synergy.md, decision 2). `token`, the project's GIT_TOKEN, reaches git as a credential helper
  // (credentialEnv), so an https origin authenticates as the project's account; without one, and
  // over SSH, the machine's own credentials do. No prompt, a timeout; git's own message on failure.
  // `provider`, the project's git provider, picks the token's username; without it, origin's host.
  async pushBranch(repoDir: string, branch: string, token: string, provider?: GitProvider): Promise<void> {
    if (!isGitBranchName(branch)) throw new Error(`not a branch name: ${branch}`);
    const env = await this.remoteEnv(repoDir, token, provider);
    const r = await this.serialRemote(repoDir, () =>
      git(repoDir, ["push", "--quiet", "--set-upstream", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { env, timeoutMs: PUSH_TIMEOUT_MS }),
    );
    if (!r.ok) throw new Error(`git push of ${branch} failed: ${r.out.trim() || "timed out"}`);
  }

  // Local branch names (refs/heads), for choosing a worktree's fork base. Empty on a
  // non-repo or error so callers can degrade to "no branches to pick from".
  async listBranches(repoDir: string): Promise<string[]> {
    const r = await git(repoDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    if (!r.ok) return [];
    return r.out.split("\n").map((s) => s.trim()).filter(Boolean);
  }

  // A removed worktree must leave nothing behind: `git worktree remove` drops git's registration
  // even when it cannot delete every file (something still writing into the tree), and a process
  // that outlived its session — a dev server, a watcher — recreates directories by absolute path
  // after the fact. Either leftover makes the next `git worktree add` on this path (reopen) fail
  // with "already exists". So whatever is still there is deleted outright, and git forgets any
  // registration whose tree is gone. Never a main checkout: its `.git` is a directory, where a
  // linked worktree's is a file and a leftover has none. Best effort, like the git call: it never
  // throws, and a tree that cannot be deleted surfaces as git's own error at the next add.
  // The tree is moved to the trash and deleted there after this returns (worktree-trash.ts); where
  // it cannot be moved, git deletes it in place.
  // The services the tree's agents started through omp's daemon go first: they outlive the agent,
  // and would keep their ports and run the removed branch's code (runtime/omp-services.ts).
  // Before anything goes, the tree's own `teardown` runs (docs/specs/2026-12-02-worktree-setup.md,
  // decision 9) while its files and services are still there. Its failure never stops the removal,
  // and only the api log tells it: the session is being retired or is gone, with no log open.
  async removeWorktree(repoDir: string, wtDir: string): Promise<void> {
    if (!wtDir) return;
    const failed = await runWorktreeTeardown(repoDir, wtDir);
    if (failed) console.warn(`[worktree] teardown of ${wtDir} failed, removing it anyway: ${failed}`);
    const roots = [resolve(wtDir), await realpath(wtDir).catch(() => resolve(wtDir))];
    await ompServices()?.stopWhere((dir) => roots.some((root) => within(resolve(dir), root)), "its worktree is being removed");
    const dotGit = await stat(join(wtDir, ".git")).catch(() => undefined);
    if (!dotGit?.isDirectory() && !(await worktreeTrash()?.take(wtDir))) {
      await git(repoDir, ["worktree", "remove", "--force", wtDir]);
      await rm(wtDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
    await git(repoDir, ["worktree", "prune"]);
    await this.dropEmptyParents(wtDir);
  }

  // `git worktree move`: the tree goes to `to` with its branch, its index and its untracked and
  // ignored files (docs/specs/2026-12-05-multi-repo-tasks.md, decision 8: a single-repository
  // session's worktree moves into its session folder). The services omp's daemon runs from the
  // old path stop first — they would keep serving a directory that is gone — and the folders the
  // old path leaves empty go, like after a removal.
  async moveWorktree(repoDir: string, from: string, to: string): Promise<void> {
    const roots = [resolve(from), await realpath(from).catch(() => resolve(from))];
    await ompServices()?.stopWhere((dir) => roots.some((root) => within(resolve(dir), root)), "its worktree is being moved");
    await mkdir(dirname(to), { recursive: true });
    const r = await git(repoDir, ["worktree", "move", from, to]);
    if (!r.ok) throw new Error(`git worktree move failed: ${r.out}`);
    await this.dropEmptyParents(from);
  }

  // A branch-named worktree nests (`.worktrees/feature/x`, worktreeDir): the prefix folders it
  // leaves behind go too once empty, up to — never including — the worktrees folder itself (the
  // current one or the older `.gitworktree`, WORKTREE_FOLDERS). rmdir removes only an empty
  // folder, so a sibling worktree under the same prefix stops the walk. A multi-repo session
  // folder with no worktree left loses Kermanych's `.omp/secrets.yml` first (dropLoneSessionSecrets).
  private async dropEmptyParents(wtDir: string): Promise<void> {
    const folders = new Set<string>(WORKTREE_FOLDERS);
    if (!resolve(wtDir).split(/[\\/]/).some((part) => folders.has(part))) return;
    for (let dir = dirname(resolve(wtDir)); !folders.has(basename(dir)) && dir !== dirname(dir); dir = dirname(dir)) {
      await dropLoneSessionSecrets(dir);
      if (!(await rmdir(dir).then(() => true, () => false))) return;
    }
  }

  async removeBranch(repoDir: string, branch: string): Promise<void> {
    await git(repoDir, ["branch", "-D", branch]);
  }

  // Forgets every registration whose tree is gone from disk, so a later listing names only
  // trees that are really there.
  async pruneWorktrees(repoDir: string): Promise<void> {
    await git(repoDir, ["worktree", "prune"]);
  }

  // Every worktree git has registered for the repo, the main checkout first: its path as git
  // stores it, the branch it has checked out ("" on a detached HEAD) and whether someone locked
  // it. Empty on a non-repo or any git failure. stdout only, like the other parsed listings.
  async listWorktrees(repoDir: string): Promise<{ path: string; branch: string; locked: boolean }[]> {
    const r = await gitStdout(repoDir, ["worktree", "list", "--porcelain"]);
    if (!r.ok) return [];
    const trees: { path: string; branch: string; locked: boolean }[] = [];
    for (const block of r.out.split("\n\n")) {
      let path = "";
      let branch = "";
      let locked = false;
      for (const line of block.split("\n")) {
        if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
        else if (line.startsWith("branch refs/heads/")) branch = line.slice("branch refs/heads/".length);
        else if (line === "locked" || line.startsWith("locked ")) locked = true;
      }
      if (path) trees.push({ path, branch, locked });
    }
    return trees;
  }

  // The main checkout a linked worktree belongs to: the parent of the repository's shared
  // `.git` directory. Empty when `dir` is no worktree, or when the repository is bare (its git
  // directory is not a `.git` folder inside a checkout).
  async mainCheckout(dir: string): Promise<string> {
    const r = await gitStdout(dir, ["rev-parse", "--git-common-dir"]);
    if (!r.ok) return "";
    const common = resolve(dir, r.out.trim());
    return basename(common) === ".git" ? dirname(common) : "";
  }

  // Empty string on a detached HEAD (symbolic-ref fails) so callers can treat it as "no branch".
  async currentBranch(repoDir: string): Promise<string> {
    const r = await git(repoDir, ["symbolic-ref", "--short", "HEAD"]);
    return r.ok ? r.out.trim() : "";
  }

  // The branch a worktree is working on: HEAD's, or — while a rebase holds HEAD detached —
  // the one the rebase is rewriting, which git keeps in `rebase-merge/head-name` (or
  // `rebase-apply/` for `git am`-style rebases). Empty for a plain detached checkout.
  // Read from git's own files when the layout is the usual one — it runs after every tool call
  // of an agent, and a git process per call is what it would cost otherwise; git is asked only
  // when the files say something unexpected.
  async workingBranch(dir: string): Promise<string> {
    const fromFiles = await headFromFiles(dir);
    if (fromFiles !== undefined) return fromFiles;
    const head = await this.currentBranch(dir);
    if (head) return head;
    for (const state of ["rebase-merge", "rebase-apply"]) {
      const p = await gitStdout(dir, ["rev-parse", "--git-path", `${state}/head-name`]);
      if (!p.ok) continue;
      const ref = (await readFile(resolve(dir, p.out.trim()), "utf8").catch(() => "")).trim();
      if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
    }
    return "";
  }

  // The commits a release note is generated from: one branch, an inclusive date range,
  // merges excluded (a merge restates the commits it carries). Newest first, as git hands
  // them out. NUL-framed records with unit-separator fields, because a commit body is free
  // text that can contain any line-based delimiter this method could otherwise pick.
  // `%aN`, not `%an`: the author as the repository's .mailmap names them, so one person who
  // committed under two spellings is one person in a per-person note.
  //
  // `gitStdout`, not `git`: the output is CONTENT — a stray stderr warning merged into the
  // stream would be parsed as part of somebody's commit message.
  async logRange(repoDir: string, branch: string, from: string, to: string): Promise<ReleaseCommit[]> {
    const r = await gitStdout(repoDir, [
      "log",
      branch,
      "--no-merges",
      "--date=short",
      `--since=${from} 00:00:00`,
      `--until=${to} 23:59:59`,
      "--pretty=format:%x00%ad%x1f%aN%x1f%s%x1f%b",
    ]);
    if (!r.ok) return [];
    return r.out
      .split("\0")
      .filter((rec) => rec.length > 0)
      .map((rec) => {
        const [date = "", author = "", subject = "", ...body] = rec.split("\x1f");
        // `%b` cannot contain \x1f only by convention; re-joining the tail keeps a body
        // that somehow does from silently losing everything after it.
        return { date, author, subject, body: body.join("\x1f").trim() };
      });
  }

  async hasUncommitted(dir: string): Promise<boolean> {
    return (await git(dir, ["status", "--porcelain"])).out.trim().length > 0;
  }

  // The paths `git status` reports — modified, staged, deleted, untracked — in git's order.
  // A rename or copy lists its new path only.
  async uncommittedFiles(dir: string): Promise<string[]> {
    const r = await git(dir, ["status", "--porcelain", "-z"]);
    if (!r.ok) throw new Error(`git status failed: ${r.out}`);
    const records = r.out.split("\0");
    const files: string[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]!;
      if (rec.length < 4) continue;
      files.push(rec.slice(3));
      // `-z` puts a rename's or copy's source path in the record that follows.
      if (rec[0] === "R" || rec[0] === "C") i++;
    }
    return files;
  }

  async commitAll(dir: string, message: string): Promise<void> {
    await git(dir, ["add", "-A"]);
    const r = await git(dir, ["commit", "-m", message]);
    if (!r.ok) throw new Error(`git commit failed: ${r.out}`);
  }

  // «Синергія» (docs/specs/2026-11-06-synergy.md, decision 4): a checkpoint commits everything,
  // untracked files included. `--no-verify`: a target project's hooks would cost the seconds
  // this mode exists for. Throws with git's own words, so the caller can put them in a notice.
  async checkpointAll(dir: string, message: string): Promise<void> {
    const add = await git(dir, ["add", "-A"]);
    if (!add.ok) throw new Error(`git add failed: ${add.out}`);
    const r = await git(dir, ["commit", "--no-verify", "-m", message]);
    if (!r.ok) throw new Error(`git commit failed: ${r.out}`);
  }

  // «Повернутися сюди»: the tree of `sha` becomes the working tree and the index — files added
  // since are deleted too, which a plain `checkout <sha> -- .` would keep — and lands as a NEW
  // commit, so history is never rewritten. The caller checkpoints first, so nothing uncommitted
  // is lost. `--allow-empty`: going back to the step the tree is already at is still the
  // operator's step on the strip.
  async restoreTreeCommit(dir: string, sha: string, message: string): Promise<void> {
    const read = await git(dir, ["read-tree", "-u", "--reset", sha]);
    if (!read.ok) throw new Error(`git read-tree failed: ${read.out}`);
    const r = await git(dir, ["commit", "--no-verify", "--allow-empty", "-m", message]);
    if (!r.ok) throw new Error(`git commit failed: ${r.out}`);
  }

  // The commits after `from` up to HEAD, oldest first, with their full messages: the steps
  // strip parses them (core synergySteps). NUL-framed records with unit-separator fields, like
  // logRange, because a message is free text; stdout only, for the same reason.
  async commitsSince(dir: string, from: string): Promise<{ sha: string; at: string; message: string }[]> {
    const r = await gitStdout(dir, ["log", "--reverse", "--format=%x00%H%x1f%cI%x1f%B", `${from}..HEAD`]);
    if (!r.ok) return [];
    return r.out
      .split("\0")
      .filter((rec) => rec.length > 0)
      .map((rec) => {
        const [sha = "", at = "", ...message] = rec.split("\x1f");
        return { sha, at, message: message.join("\x1f").trim() };
      });
  }

  // The parent of the oldest commit on HEAD with a line starting with `prefix` (plain text, no
  // regex characters): the fork point of a branch whose base is unknown or gone. "" when there is
  // no such commit (or it is a root commit).
  async parentOfOldest(dir: string, prefix: string): Promise<string> {
    const r = await gitStdout(dir, ["log", "--format=%H", `--grep=^${prefix}`, "HEAD"]);
    const oldest = r.ok ? r.out.trim().split("\n").filter(Boolean).at(-1) : undefined;
    return oldest ? this.revParse(dir, `${oldest}^`) : "";
  }

  // The session's own commits: on the branch, in neither `<base>` nor `origin/<base>`. A merge
  // that brought origin's newer base in must not count the teammates' commits it carries.
  async aheadCount(repoDir: string, base: string, branch: string): Promise<number> {
    const args = ["rev-list", "--count", branch, `^${base}`];
    const remote = `refs/remotes/origin/${base}`;
    if (isGitBranchName(base) && (await this.refExists(repoDir, remote))) args.push(`^${remote}`);
    const n = Number((await git(repoDir, args)).out.trim());
    return Number.isFinite(n) ? n : 0;
  }

  // Commits of `origin/<base>` that `head` does not have yet: what «Створити ПР» / «Закоміти»
  // will bring in or, with the pushed branch as `head`, what the open PR is missing. Counted
  // against the last-known remote-tracking ref, without a fetch; 0 without one.
  async behindCount(dir: string, base: string, head = "HEAD"): Promise<number> {
    if (!isGitBranchName(base)) return 0;
    const r = await git(dir, ["rev-list", "--count", `${head}..refs/remotes/origin/${base}`]);
    const n = r.ok ? Number(r.out.trim()) : 0;
    return Number.isFinite(n) ? n : 0;
  }

  // The commit a session's changes are counted from (docs/specs/2026-10-14-create-pr-base-sync.md,
  // decision 5): the newer of the branch's merge-base with the local `<base>` and with
  // `origin/<base>`; when the two diverge, origin's, because that is what the pull request
  // shows. Counted from the local `<base>` alone, a branch that merged a newer origin/<base>
  // listed the teammates' files as its own. "" when neither resolves — callers keep their own
  // fallback.
  async forkPoint(dir: string, base: string): Promise<string> {
    if (!base) return "";
    const [local, remote] = await Promise.all(
      [base, isGitBranchName(base) ? `refs/remotes/origin/${base}` : ""].map(async (ref) => {
        if (!ref) return "";
        const r = await git(dir, ["merge-base", "HEAD", ref]);
        return r.ok ? r.out.trim() : "";
      }),
    );
    if (!local || !remote || local === remote) return remote || local || "";
    return (await this.isAncestor(dir, remote, local)) ? local : remote;
  }

  // True when commit `a` is reachable from `b`.
  async isAncestor(dir: string, a: string, b: string): Promise<boolean> {
    return (await git(dir, ["merge-base", "--is-ancestor", a, b])).ok;
  }

  // Everything the session has produced since it forked off `base`: commits on the
  // branch, staged and unstaged edits, and files never added to the index. An agent
  // is normally mid-flight with nothing committed yet, so diffing `base...HEAD` would
  // report an empty session; the working tree is the right-hand side instead, taken
  // against the merge-base (like `diff()`) so commits that landed on `base` afterwards
  // don't leak in. Untracked paths are collected separately because git omits them
  // from a diff entirely. Any git failure degrades to what was gathered so far.
  async changedFiles(dir: string, base: string): Promise<ChangedFile[]> {
    // On a vanished or unrelated `base` the fork point is unknowable; fall back to HEAD,
    // which still reports the uncommitted half rather than an error string used as a ref.
    const forkPoint = await git(dir, ["merge-base", "HEAD", base || "HEAD"]);
    const mergeBase = (forkPoint.ok && forkPoint.out.trim()) || "HEAD";
    const files: ChangedFile[] = [];

    // `--no-renames` keeps every listed path a real path: a rename is reported as a delete
    // plus an add instead of git's `src/{old => new}.ts` shorthand, which names no file the
    // operator could open.
    const tracked = await git(dir, [...RAW_PATHS, "diff", "--numstat", "--no-renames", mergeBase]);
    if (tracked.ok) {
      for (const line of tracked.out.split("\n")) {
        if (files.length >= MAX_CHANGED_FILES) return files;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const path = parts.slice(2).join("\t");
        if (!path) continue;
        // Binary files report "-" for both counts; anything unparseable counts as 0.
        const added = Number(parts[0]);
        const removed = Number(parts[1]);
        files.push({
          path,
          added: added > 0 ? added : 0,
          removed: removed > 0 ? removed : 0,
        });
      }
    }

    const untracked = await git(dir, [...RAW_PATHS, "ls-files", "--others", "--exclude-standard"]);
    if (untracked.ok) {
      for (const path of untracked.out.split("\n")) {
        if (files.length >= MAX_CHANGED_FILES) return files;
        if (!path) continue;
        files.push({ path, added: await addedLines(join(dir, path)), removed: 0 });
      }
    }
    return files;
  }

  // One changed file as side-by-side rows, for the Зміни tab. Same right-hand side as
  // `changedFiles` — the working tree against the fork point — so the agent's committed and
  // uncommitted edits to that file show up in one view. An untracked file has no blob to
  // diff against and is read from disk instead.
  async fileDiff(dir: string, base: string, path: string): Promise<SplitDiff> {
    // The listed path travelled to the UI and comes back verbatim when the operator opens
    // that file, so it is re-checked here before reaching git or the filesystem:
    // worktree-relative only, no absolute path and no `..` hop out of the session's tree.
    const rel = path.trim();
    if (!rel || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel) || rel.split(/[\\/]/).includes("..")) {
      throw new Error("invalid path");
    }

    const forkPoint = await git(dir, ["merge-base", "HEAD", base || "HEAD"]);
    const mergeBase = (forkPoint.ok && forkPoint.out.trim()) || "HEAD";
    // `--no-ext-diff` keeps a user's configured difftool out of the pipe.
    const patch = await gitStdout(dir, [
      ...RAW_PATHS,
      ...LITERAL_PATHS,
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-renames",
      mergeBase,
      "--",
      rel,
    ]);
    const diff = patch.ok ? splitDiff(patch.out) : { hunks: [], binary: false, truncated: false };
    if (diff.hunks.length || diff.binary) return diff;

    // git had nothing to say. An untracked file has no blob on either side, so git omits it
    // from a diff entirely and its own content IS the diff; a tracked path that produced no
    // hunks is genuinely unchanged. `ls-files` tells the two apart, and only here — asking
    // it first would miss a file `git rm`/`git mv` took out of the index, which git diffs
    // perfectly well as a deletion.
    const listed = await git(dir, [...RAW_PATHS, ...LITERAL_PATHS, "ls-files", "--", rel]);
    if (listed.out.trim()) return diff;
    // Git also knows nothing of a file opened through a linked folder: it has it under its real
    // path, so that is the one to ask about. Only now, because a folder the session replaced with
    // a link still has its deleted files under the path as given.
    const real = await this.behindLinkedFolders(dir, rel);
    if (real === undefined) return diff;
    return real === rel ? this.untrackedDiff(join(dir, rel)) : this.fileDiff(dir, base, real);
  }

  // `rel` with the links among its folders resolved; the last name stays as it is, since git tracks
  // a linked file as the link. Undefined when that is outside `dir`, or the folder is not there.
  private async behindLinkedFolders(dir: string, rel: string): Promise<string | undefined> {
    try {
      const [root, folder] = await Promise.all([realpath(dir), realpath(dirname(join(dir, rel)))]);
      return within(folder, root) ? join(relative(root, folder), basename(rel)) : undefined;
    } catch {
      return undefined;
    }
  }

  // Every line of a never-added file is an addition. Binary or oversized content reports a
  // flag rather than a body, the same way the listing counts it as 0 added lines; so does a
  // path that vanished between the listing and the click.
  private async untrackedDiff(file: string): Promise<SplitDiff> {
    try {
      const st = await stat(file);
      if (st.isFile() && st.size > MAX_COUNT_BYTES) {
        return { hunks: [], binary: false, truncated: true };
      }
      if (st.isFile() && st.size > 0) {
        const buf = await readFile(file);
        return buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)
          ? { hunks: [], binary: true, truncated: false }
          : addedFileDiff(buf.toString("utf8"));
      }
    } catch {
      // unreadable, or gone since the listing — nothing to show
    }
    return { hunks: [], binary: false, truncated: false };
  }

  // One level of the worktree tree, for the Файли tab's lazy expand. `rel` is
  // worktree-relative ("" is the root) and travelled through the browser, so it is guarded
  // the same way fileDiff's path is — no absolute path, no `..` hop out of the session's
  // tree. `.git` is hidden (bookkeeping, never something to open); everything else is
  // shown, folders first then files, each side alphabetical. A symlink to a folder inside
  // `dir` is a "dir"; any other symlink is a "file", also one to a folder outside.
  async listTree(dir: string, rel: string): Promise<TreeEntry[]> {
    const at = join(dir, guardedPath(rel));
    const ents = (await readdir(at, { withFileTypes: true })).filter((e) => e.name !== ".git");
    const root = ents.some((e) => e.isSymbolicLink()) ? await realpath(dir) : "";
    const entries = await Promise.all(
      ents.map(async (e): Promise<TreeEntry> => {
        const folder = e.isDirectory() || (e.isSymbolicLink() && (await this.isFolderInside(join(at, e.name), root)));
        return { name: e.name, type: folder ? "dir" : "file" };
      }),
    );
    return entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  }

  // Whether a path leads to a folder inside `root`, itself a real path. False for a dangling link.
  private async isFolderInside(path: string, root: string): Promise<boolean> {
    try {
      const real = await realpath(path);
      return within(real, root) && (await stat(real)).isDirectory();
    } catch {
      return false;
    }
  }

  // A single file opened read-only in the Файли tab. Same guard as listTree, plus a
  // non-empty check because this one must name a file. Binary or oversized content reports a
  // flag and an empty body, exactly as untrackedDiff does for the same blobs — the viewer
  // shows a notice instead of megabytes of bytes or mojibake.
  async readFileContent(dir: string, rel: string): Promise<FileContent> {
    const p = guardedPath(rel);
    if (!p) throw new Error("invalid path");
    const abs = join(dir, p);
    const st = await stat(abs);
    if (!st.isFile()) throw new Error("not a file");
    if (st.size > MAX_COUNT_BYTES) return { path: p, content: "", binary: false, truncated: true };
    const buf = await readFile(abs);
    if (buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return { path: p, content: "", binary: true, truncated: false };
    }
    return { path: p, content: buf.toString("utf8"), binary: false, truncated: false };
  }

  // Raw bytes of a file under `dir`, for the docs image/binary route. Same rel guard as
  // readFileContent; `null` when the path is not a readable file so the caller answers 404
  // instead of throwing. A blob larger than MAX_COUNT_BYTES also returns null (capped at that
  // ceiling) so one oversized file cannot stream forever.
  async readFileBytes(dir: string, rel: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const p = guardedPath(rel);
    if (!p) throw new Error("invalid path");
    const abs = join(dir, p);
    try {
      const st = await stat(abs);
      if (!st.isFile() || st.size > MAX_COUNT_BYTES) return null;
      const dot = p.lastIndexOf(".");
      const ext = dot === -1 ? "" : p.slice(dot).toLowerCase();
      return { bytes: await readFile(abs), contentType: DOC_MIME[ext] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }

  // The docs readers: the three above for a PUBLISHED folder, whose content leaves this machine
  // through the docs index. A commit can bring in a symlink, so here the real path decides: the
  // folder must lie in the repository and the file in the folder. The «Файли» readers above keep
  // following links on purpose (docs/specs/2026-12-31-docs-symlink-escape.md).

  // The folder's real path; throws when it is a link out of the repository.
  private async realDocsDir(root: DocsRoot): Promise<string> {
    const [repo, dir] = await Promise.all([realpath(root.repo), realpath(root.dir)]);
    if (!within(dir, repo)) throw new Error("the doc folder is outside the repository");
    return dir;
  }

  // Where a file of the folder really is, relative to the folder's real path; throws when that
  // is outside the folder or nothing is there.
  async realDocPath(root: DocsRoot, rel: string): Promise<string> {
    const p = guardedPath(rel);
    const [dir, file] = await Promise.all([this.realDocsDir(root), realpath(join(root.dir, p))]);
    if (!within(file, dir)) throw new DocOutsideError("the path is outside the doc folder");
    return relative(dir, file);
  }

  // listTree without the links that lead out of the folder or nowhere.
  async listDocs(root: DocsRoot, rel: string): Promise<TreeEntry[]> {
    await this.realDocPath(root, rel);
    const [dir, entries] = await Promise.all([this.realDocsDir(root), this.listTree(root.dir, rel)]);
    // listTree gives a link as a "dir" only when it stays inside, so only the files can lead out.
    const kept = await Promise.all(
      entries.map((e) => e.type === "dir" || realpath(join(root.dir, rel.trim(), e.name)).then((real) => within(real, dir), () => false)),
    );
    return entries.filter((_, i) => kept[i]);
  }

  async readDoc(root: DocsRoot, rel: string): Promise<FileContent> {
    await this.realDocPath(root, rel);
    return this.readFileContent(root.dir, rel);
  }

  // `null` for a file outside the folder, as for one that is not there.
  async readDocBytes(root: DocsRoot, rel: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const p = guardedPath(rel);
    const inside = await this.realDocPath(root, p).then(() => true, () => false);
    return inside ? this.readFileBytes(root.dir, p) : null;
  }

  // Unified diff of a worktree against where its branch forked from `base`: what «Ревізор» reads.
  // The merge-base captures the session's committed work, and diffing from there also folds in
  // changes still uncommitted in the tree. Files never added to the index follow as new-file
  // patches: git leaves them out of a diff, and a file the agent created and has not committed
  // yet is part of its work (docs/specs/2026-12-22-agent-team-workflow.md). Empty string when
  // nothing differs.
  async diff(dir: string, base: string): Promise<string> {
    const ref = base || "HEAD";
    const mergeBase = (await git(dir, ["merge-base", "HEAD", ref])).out.trim() || "HEAD";
    const parts = [(await git(dir, ["diff", mergeBase])).out];
    const untracked = await git(dir, [...RAW_PATHS, "ls-files", "--others", "--exclude-standard"]);
    if (!untracked.ok) return parts[0]!;
    for (const path of untracked.out.split("\n").filter(Boolean).slice(0, MAX_CHANGED_FILES)) {
      const size = await stat(join(dir, path)).then((st) => (st.isFile() ? st.size : -1), () => -1);
      if (size < 0 || size > MAX_COUNT_BYTES) continue;
      // `--no-index` exits 1 when the sides differ, so stdout alone says whether there is a patch.
      const patch = await gitStdout(dir, [...RAW_PATHS, "diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", path]);
      if (patch.out) parts.push(patch.out);
    }
    return parts.join("");
  }

  // Remember the branch's work as it stands, for hasNewWork. `from` is its fork point.
  async workMark(dir: string, base: string, from: string): Promise<WorkMark> {
    // The head first: a commit made while the diff is read then holds what the diff shows.
    const head = await this.revParse(dir, "HEAD");
    if (!head) throw new Error(`no commit is checked out in ${dir}`);
    const fork = await git(dir, ["merge-base", head, from || "HEAD"]);
    const at = (fork.ok && fork.out.trim()) || head;
    return { dir, base, from: at, head, patch: orderedPatches(await this.diff(dir, at)) };
  }

  // Whether the branch got commits of its own since `mark`. Bringing the base in is none, however
  // its conflicts were resolved: a merge commit and the base's own commits do not count. Neither is
  // committing what the tree already held at the mark. A branch git cannot read counts as changed.
  async hasNewWork(mark: WorkMark): Promise<boolean> {
    const { dir, base, from, head, patch } = mark;
    const refs = isGitBranchName(base) ? [`refs/heads/${base}`, `refs/remotes/origin/${base}`] : [];
    const known = await Promise.all(refs.map((ref) => this.refExists(dir, ref)));
    const own = await gitStdout(dir, ["rev-list", "--topo-order", "--no-merges", "HEAD", `^${head}`, ...refs.filter((_, i) => known[i]).map((ref) => `^${ref}`)]);
    if (!own.ok) return true;
    const last = own.out.trim().split("\n")[0];
    if (!last) return false;
    const now = await git(dir, ["diff", from, last]);
    return !now.ok || orderedPatches(now.out) !== patch;
  }

  // Create a branch and switch to it in `dir` (in-place mode: no separate worktree).
  async createBranchHere(dir: string, branch: string): Promise<void> {
    const r = await git(dir, ["checkout", "-b", branch]);
    if (!r.ok) throw new Error(`git checkout -b failed: ${r.out}`);
  }

  // Switch `dir` to `ref`. `force` (-f) discards local changes — used when retiring
  // an in-place session, where the working-tree changes belong to that session.
  async checkout(dir: string, ref: string, opts?: { force?: boolean }): Promise<void> {
    const args = opts?.force ? ["checkout", "-f", ref] : ["checkout", ref];
    const r = await git(dir, args);
    if (!r.ok) throw new Error(`git checkout failed: ${r.out}`);
  }

  // Paths with unresolved merge conflicts in a worktree. stdout only, and nothing on a failed
  // call (the folder is gone): git's error text is not a list of paths, and a session must not
  // read as mid-merge because of one.
  async unmergedFiles(dir: string): Promise<string[]> {
    const r = await gitStdout(dir, [...RAW_PATHS, "diff", "--name-only", "--diff-filter=U"]);
    const out = r.ok ? r.out.trim() : "";
    return out ? out.split("\n") : [];
  }

  // True when `path` is git-ignored in `dir` (exit 0 from check-ignore). Works
  // on non-existent paths too, so it can validate a file we are about to create.
  async isIgnored(dir: string, path: string): Promise<boolean> {
    return (await git(dir, ["check-ignore", "-q", "--", path])).ok;
  }

  // Fast-forward the project's current branch from its upstream. Returns git's own output so
  // the footer can surface "Already up to date", a diverged-branch refusal, or a missing
  // upstream verbatim. `--ff-only` keeps it non-destructive: a diverged branch is reported,
  // never silently merged. There is no push counterpart — a branch reaches the remote through
  // the PR flow, which is the agent's own `git push` inside its worktree.
  // A pull is a fetch too, so it queues behind the repo's other remote calls (serialRemote): run
  // beside the footer's background `git fetch` — which fires when the window comes back to the
  // front, i.e. right as the operator clicks Pull — both write FETCH_HEAD and the remote-tracking
  // ref, and the pull fails with "Cannot fast-forward to multiple branches" or a ref-lock error.
  async pull(repoDir: string): Promise<{ ok: boolean; out: string }> {
    return this.serialRemote(repoDir, () =>
      git(repoDir, ["pull", "--ff-only"], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        timeoutMs: PULL_TIMEOUT_MS,
      }),
    );
  }

  // Commits on the current branch's upstream that HEAD does not have yet — the count the
  // footer Pull button badges. With `fetch` the remote is asked first (`git fetch` of the
  // branch's own remote), so the number reflects what a pull would bring; a fetch that fails
  // (offline, auth) still counts against the last-known remote-tracking ref, like the pull
  // itself would. Concurrent fetches of one repo share a single run: two would race on the
  // same ref locks. 0 on a detached HEAD, a branch without upstream, or any git failure.
  async incoming(repoDir: string, fetch: boolean): Promise<number> {
    if (fetch) {
      let run = this.fetching.get(repoDir);
      if (!run) {
        run = this.serialRemote(repoDir, () =>
          git(repoDir, ["fetch", "--quiet"], {
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
            timeoutMs: FETCH_TIMEOUT_MS,
          }),
        ).finally(() => this.fetching.delete(repoDir));
        this.fetching.set(repoDir, run);
      }
      await run;
    }
    const r = await git(repoDir, ["rev-list", "--count", "HEAD..@{upstream}"]);
    const n = r.ok ? Number(r.out.trim()) : 0;
    return Number.isFinite(n) ? n : 0;
  }

  // Every local branch by its name under refs/heads, in one process: what a list asks of many
  // branches at once instead of a `refExists` each. Empty on a non-repo or error.
  async localBranches(repoDir: string): Promise<Set<string>> {
    const r = await gitStdout(repoDir, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
    if (!r.ok) return new Set();
    return new Set(r.out.split("\n").flatMap((ref) => (ref.startsWith("refs/heads/") ? [ref.slice("refs/heads/".length)] : [])));
  }

  // True when `ref` resolves — tells a reopen whether the session's own branch is still there.
  async refExists(repoDir: string, ref: string): Promise<boolean> {
    return (await git(repoDir, ["rev-parse", "--verify", "--quiet", ref])).ok;
  }

  // The commit `ref` names, or "" when it does not resolve. The merged-PR check compares the
  // session branch's local head with the merged PR's head commit.
  async revParse(repoDir: string, ref: string): Promise<string> {
    const r = await gitStdout(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return r.ok ? r.out.trim() : "";
  }

  // Where a checkout stands against the base an environment runs
  // (docs/specs/2026-12-14-investigation-card.md, decision 3): its branch and short commit, and
  // the commits it lacks from / has over forkRef's pick of `<base>` / `origin/<base>`, as the last
  // fetch left them. No network. `base` absent or unknown to git: no comparison.
  async checkoutState(repoDir: string, base: string | undefined): Promise<CheckoutState> {
    const [branch, sha] = await Promise.all([this.currentBranch(repoDir), gitStdout(repoDir, ["rev-parse", "--short", "HEAD"])]);
    const state: CheckoutState = { ...(branch ? { branch } : {}), sha: sha.ok ? sha.out.trim() : "", behind: 0, ahead: 0 };
    const ref = base ? await this.forkRef(repoDir, base) : undefined;
    if (!base || !ref) return state;
    const count = async (range: string) => {
      const r = await gitStdout(repoDir, ["rev-list", "--count", range]);
      const n = r.ok ? Number(r.out.trim()) : 0;
      return Number.isFinite(n) ? n : 0;
    };
    const [behind, ahead] = await Promise.all([count(`HEAD..${ref}`), count(`${ref}..HEAD`)]);
    return { ...state, base, ref: ref.replace(/^refs\/remotes\//, ""), behind, ahead };
  }

  // A file as `ref` holds it, without a checkout; undefined when the tree has no such file (or
  // the ref does not resolve). The project's worktree setup is read from the base this way
  // (docs/specs/2026-12-03-project-worktree-setup.md). Stdout only: it is content.
  async showFile(repoDir: string, ref: string, path: string): Promise<string | undefined> {
    const r = await gitStdout(repoDir, ["show", `${ref}:${path}`]);
    return r.ok ? r.out : undefined;
  }

  // The commit a file is at, abbreviated: the last one of `ref` that touched it. Without `ref`
  // it is asked of a worktree, and the answer is "" while the file there differs from HEAD —
  // edited, staged or never committed — since that commit would not name the text being read.
  // "" as well when no commit holds the file.
  async fileCommit(dir: string, path: string, ref?: string): Promise<string> {
    if (!ref) {
      const st = await gitStdout(dir, [...LITERAL_PATHS, "status", "--porcelain", "--", path]);
      if (!st.ok || st.out.trim()) return "";
    }
    const r = await gitStdout(dir, [...LITERAL_PATHS, "log", "-1", "--format=%h", ref ?? "HEAD", "--", path]);
    return r.ok ? r.out.trim() : "";
  }

  // The `origin` remote's URL, or "" without one. Stdout only: a stderr warning must not be
  // parsed as part of the URL the merged-PR check reads the GitHub owner and repo from.
  async originUrl(repoDir: string): Promise<string> {
    const r = await gitStdout(repoDir, ["remote", "get-url", "origin"]);
    return r.ok ? r.out.trim() : "";
  }

  // Refresh `origin/<branch>` alone: no prompt, a timeout. The machine's own credentials, or with
  // `token` (the project's GIT_TOKEN) a credential helper that answers with it, as pushBranch does
  // — «Виправити» on a PR conflict fetches the base this way (docs/specs/2026-12-02-status-line-
  // conflict-fix.md). The explicit refspec writes the remote-tracking ref even in a clone whose
  // configured refspec does not cover the branch, and a `+refs/heads/…` argument can never be
  // read as an option. `provider` as in pushBranch.
  async fetchBranch(repoDir: string, branch: string, token = "", provider?: GitProvider): Promise<BranchFetch> {
    const remotes = await git(repoDir, ["remote"]);
    const hasOrigin = remotes.ok && remotes.out.split("\n").some((name) => name.trim() === "origin");
    if (!hasOrigin || !isGitBranchName(branch)) return "skipped";
    const env = await this.remoteEnv(repoDir, token, provider);
    const r = await this.serialRemote(repoDir, () =>
      git(repoDir, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {
        env,
        timeoutMs: BRANCH_FETCH_TIMEOUT_MS,
      }),
    );
    if (r.ok) return "fetched";
    return /couldn't find remote ref/i.test(r.out) ? "absent" : "failed";
  }

  // credentialEnv for a call to origin. Only a token needs origin's URL: its helper answers for
  // that URL's host alone.
  private async remoteEnv(repoDir: string, token: string, provider: GitProvider | undefined): Promise<NodeJS.ProcessEnv> {
    return credentialEnv(token, token ? await this.originUrl(repoDir) : undefined, provider);
  }

  // «Виправити» on a PR conflict: `origin/<base>` merged into the session's branch without a
  // commit, as the base-sync block asks the agent to. Conflicts leave `ok` false and the tree
  // mid-merge (unmergedFiles lists them); any other refusal leaves it as it was, git's words in
  // `out`. A fast-forward or «Already up to date» is `ok` with nothing to commit.
  async mergeBase(dir: string, base: string): Promise<{ ok: boolean; out: string }> {
    if (!isGitBranchName(base)) return { ok: false, out: `not a branch name: ${base}` };
    return git(dir, ["merge", "--no-commit", `refs/remotes/origin/${base}`]);
  }

  // Whether `origin/<head>` merges into `origin/<base>` as the refs stand (fetch both first), for a
  // host that says nothing of a PR's conflict — Bitbucket (docs/specs/2026-12-07-git-providers.md,
  // decision 12). `git merge-tree --write-tree` (git 2.38+) merges in the object store alone, no
  // tree or index touched: exit 0 clean, 1 conflicted. Anything else — an older git that knows no
  // `--write-tree`, a ref that does not resolve — is unknown.
  async mergeTreeConflict(repoDir: string, base: string, head: string): Promise<"clean" | "conflict" | "unknown"> {
    if (!isGitBranchName(base) || !isGitBranchName(head)) return "unknown";
    const r = await git(repoDir, ["merge-tree", "--write-tree", "--no-messages", `refs/remotes/origin/${base}`, `refs/remotes/origin/${head}`]);
    return r.code === 0 ? "clean" : r.code === 1 ? "conflict" : "unknown";
  }

  // True while a merge waits for its commit (`MERGE_HEAD` exists), conflicted or not.
  async mergeInProgress(dir: string): Promise<boolean> {
    return (await git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).ok;
  }

  // Put a document into a tree that does not have it. A different version there is never
  // overwritten: what to do about it is the caller's.
  async placeDoc(dir: string, rel: string, content: string): Promise<"placed" | "same" | "differs"> {
    const abs = join(dir, rel);
    await mkdir(dirname(abs), { recursive: true });
    try {
      await writeFile(abs, content, { flag: "wx" });
      return "placed";
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      return (await readFile(abs, "utf8")) === content ? "same" : "differs";
    }
  }

  // Commit these files and nothing else that is in the tree. `--no-verify`: a hook of the project
  // is not worth holding a launch for a document.
  async commitPaths(dir: string, paths: readonly string[], message: string): Promise<void> {
    const add = await git(dir, [...LITERAL_PATHS, "add", "--", ...paths]);
    if (!add.ok) throw new Error(`git add failed: ${add.out}`);
    const r = await git(dir, [...LITERAL_PATHS, "commit", "--no-verify", "-m", message, "--", ...paths]);
    if (!r.ok) throw new Error(`git commit failed: ${r.out}`);
  }

  // Commit the merge in progress with git's own message and the Kermanych co-author trailer.
  // `--no-verify`: the two sides were each committed through the project's hooks already.
  async commitMerge(dir: string, coauthor: string): Promise<void> {
    const r = await git(dir, ["commit", "--no-edit", "--no-verify", "--trailer", `Co-Authored-By: ${coauthor}`]);
    if (!r.ok) throw new Error(`git commit failed: ${r.out.trim()}`);
  }

  // Where a new session branch starts (docs/specs/2026-10-14-create-pr-base-sync.md, decision 4):
  // `origin/<base>` when it contains the local `<base>` — the local branch is only behind — else
  // the local `<base>`, as before: ahead of origin or diverged, and the sync before the PR closes
  // that gap. `stale`: origin could not be asked, so the pick is over the last-known
  // `origin/<base>` and the base may not be the latest.
  async forkStart(repoDir: string, base: string): Promise<{ ref: string; stale: boolean }> {
    const fetched = await this.fetchBranch(repoDir, base);
    if (fetched === "skipped" || fetched === "absent") return { ref: base, stale: false };
    return { ref: (await this.forkRef(repoDir, base)) ?? base, stale: fetched === "failed" };
  }

  // forkStart's pick over the refs as the last fetch left them, without asking origin: the
  // commit a session launched now would fork from (decision 4 above), as a ref git takes. The
  // MCP section reads the servers sessions get from it. Undefined when neither branch exists.
  async forkRef(repoDir: string, base: string): Promise<string | undefined> {
    if (!isGitBranchName(base)) return undefined;
    const local = `refs/heads/${base}`;
    const remote = `refs/remotes/origin/${base}`;
    const [hasLocal, hasRemote] = await Promise.all([this.refExists(repoDir, local), this.refExists(repoDir, remote)]);
    if (!hasRemote) return hasLocal ? base : undefined;
    if (!hasLocal) return remote;
    if (await this.isAncestor(repoDir, remote, local)) return base;
    return (await this.isAncestor(repoDir, local, remote)) ? remote : base;
  }

  // The text of each of `paths` (relative to the repository root) in the commit `ref` names; a
  // path the commit does not hold as a file is absent. One `ls-tree` and a `cat-file` per file found.
  async filesAt(repoDir: string, ref: string, paths: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const tree = await gitStdout(repoDir, [...LITERAL_PATHS, "ls-tree", "-z", "--full-tree", `${ref}^{commit}`, "--", ...paths]);
    if (!tree.ok) return out;
    for (const entry of tree.out.split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
      if (!m) continue;
      const blob = await gitStdout(repoDir, ["cat-file", "blob", m[1]!]);
      if (blob.ok) out.set(m[2]!, blob.out);
    }
    return out;
  }

  // The task form's «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md, decision 1): the
  // Markdown under `docs/` of the commit a session launched now would fork from (forkStart of
  // `base`, the default branch; HEAD without one) — the commit the read-only copy is reset to —
  // read from the object store, no checkout. One answer per repository is good for two minutes,
  // like the copy's refresh: a form that opens again soon asks origin once. An empty list when
  // the repository has no such commit.
  private baseDocLists = new Map<string, { at: number; list: Promise<BaseDocList> }>();

  baseDocs(repoDir: string, base: string): Promise<BaseDocList> {
    const known = this.baseDocLists.get(repoDir);
    if (known && Date.now() - known.at < READ_COPY_REFRESH_MS) return known.list;
    const list = this.readBaseDocs(repoDir, base);
    this.baseDocLists.set(repoDir, { at: Date.now(), list });
    // A failure is not remembered: the next form asks again.
    list.catch(() => this.baseDocLists.delete(repoDir));
    return list;
  }

  private async readBaseDocs(repoDir: string, base: string): Promise<BaseDocList> {
    const ref = base ? (await this.forkStart(repoDir, base)).ref : "HEAD";
    const sha = await gitStdout(repoDir, ["rev-parse", "--short", `${ref}^{commit}`]);
    if (!sha.ok) return { ref, sha: "", paths: [] };
    const tree = await gitStdout(repoDir, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", `${ref}^{commit}`, "--", "docs"]);
    return { ref, sha: sha.out.trim(), paths: tree.ok ? tree.out.split("\0").filter((p) => MARKDOWN_RE.test(p)) : [] };
  }

  // The Markdown under `docs/` a session created or changed since `from` and still has: in its
  // worktree (`dir`, committed or not, untracked included) or, with `branch`, on that branch of the
  // repository (`dir` its checkout) once «Завершити» retired the worktree. Empty on any git failure.
  async changedDocs(dir: string, from: string, branch?: string): Promise<string[]> {
    const range = branch ? [`${from}...refs/heads/${branch}`] : [from];
    const [tracked, untracked] = await Promise.all([
      gitStdout(dir, [...RAW_PATHS, "diff", "--name-only", "-z", "--no-renames", "--diff-filter=AM", ...range, "--", "docs"]),
      branch ? Promise.resolve({ ok: false, out: "" }) : gitStdout(dir, [...RAW_PATHS, "ls-files", "-z", "--others", "--exclude-standard", "--", "docs"]),
    ]);
    const paths = [...(tracked.ok ? tracked.out.split("\0") : []), ...(untracked.ok ? untracked.out.split("\0") : [])];
    return [...new Set(paths.filter((p) => MARKDOWN_RE.test(p)))];
  }
}

// The remote-call helper, for the regression test of its deadline.
export { git as runGit };
