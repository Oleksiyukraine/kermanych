// apps/api/test/session-doc-symlink.spec.ts
// A session's document leaves this machine with «Задача →» and «Доручення», so a symlink to
// something else is refused (docs/specs/2026-12-31-session-doc-symlink-escape.md). Real git
// repository and worktree, real services.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { sessionFailure } from "../src/http/session-failure";
import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const SECRET = "API_KEY=do-not-leak";
const BRANCH = "feature/x";

let root: string;
let repo: string;
let tree: string;
let registry: RegistryService;
let sup: SupervisorService;
let id: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kermanych-session-doc-"));
  repo = join(root, "repo");
  tree = join(root, "tree");
  mkdirSync(join(repo, "docs", "sub"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), ".env\n");
  writeFileSync(join(repo, "docs", "plan.md"), "# Plan\n");
  writeFileSync(join(repo, "docs", "sub", "issue#12.md"), "# Issue\n");
  git(repo, "-c", "init.defaultBranch=dev", "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--no-verify", "-m", "base");
  git(repo, "worktree", "add", "-q", "-b", BRANCH, tree);
  writeFileSync(join(root, ".env"), SECRET);
  writeFileSync(join(root, "notes.md"), SECRET);
  writeFileSync(join(tree, ".env"), SECRET);

  registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "P", localRepoPath: repo, defaultBranch: "dev" });
  sup = new SupervisorService(registry, new WorktreeService(), offlineAuth(), stubSkills());
  id = registry.createSession({ projectId: "p1", name: "s", task: "t", worktreePath: tree, branch: BRANCH, baseBranch: "dev" }).id;
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const link = (target: string, path: string) => symlinkSync(target, join(tree, path));

async function expectRefused(path: string): Promise<void> {
  const err: unknown = await sup.sessionDoc(id, path).then((d) => d, (e: unknown) => e);
  // What the route answers: a code the form localizes, with the document's name.
  expect(sessionFailure(err).getResponse()).toMatchObject({ code: "session_doc_refused", params: { path } });
}

test("a link out of the repository is refused, whatever the file outside is called", async () => {
  link("../../.env", "docs/x.md");
  link("../../notes.md", "docs/y.md");
  link("../..", "docs/up");
  await expectRefused("docs/x.md");
  await expectRefused("docs/y.md");
  await expectRefused("docs/up/notes.md");
});

test("a link to a file of the repository that is not a document is refused", async () => {
  link("../.env", "docs/x.md");
  await expectRefused("docs/x.md");
  // A chain is judged by its end.
  link("x.md", "docs/chain.md");
  await expectRefused("docs/chain.md");
});

// isDocPath takes every file under a docs/ folder, and a docs site keeps its own .env there.
test("a link to a .env inside a docs folder is refused", async () => {
  writeFileSync(join(tree, "docs", ".env"), SECRET);
  link(".env", "docs/x.md");
  await expectRefused("docs/x.md");
});

test("a link to another document of the repository is read under its own path", async () => {
  link("plan.md", "docs/alias.md");
  expect(await sup.sessionDoc(id, "docs/alias.md")).toEqual({ path: "docs/alias.md", content: "# Plan\n", binary: false, truncated: false, projectId: "p1" });
});

test("an ordinary document is read as before, and a missing one is missing", async () => {
  const sha = git(tree, "rev-parse", "--short", "HEAD");
  expect(await sup.sessionDoc(id, "docs/plan.md")).toEqual({ path: "docs/plan.md", content: "# Plan\n", binary: false, truncated: false, projectId: "p1", sha });
  expect((await sup.sessionDoc(id, "docs/sub/issue#12.md")).content).toBe("# Issue\n");
  await expect(sup.sessionDoc(id, "docs/none.md")).rejects.toThrow("ENOENT");
  await expect(sup.sessionDoc(id, "../notes.md")).rejects.toThrow("invalid path");
});

test("«Файли» still opens the same link", async () => {
  link("../../.env", "docs/x.md");
  expect((await sup.sessionFile(id, "docs/x.md")).content).toBe(SECRET);
});

test("once the worktree is retired, git gives the link's own text and nothing through a linked folder", async () => {
  link("../../.env", "docs/x.md");
  link("../..", "docs/up");
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "--no-verify", "-m", "links");
  // The target is there to be followed from the checkout too.
  writeFileSync(join(repo, "..", ".env"), SECRET);
  git(repo, "worktree", "remove", "--force", tree);
  registry.updateSession(id, { worktreePath: "" });

  expect((await sup.sessionDoc(id, "docs/x.md")).content).toBe("../../.env");
  await expect(sup.sessionDoc(id, "docs/up/notes.md")).rejects.toThrow("has no docs/up/notes.md");
});
