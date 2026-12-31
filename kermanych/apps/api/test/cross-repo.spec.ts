// apps/api/test/cross-repo.spec.ts
// A multi-repo session (docs/specs/2026-12-05-multi-repo-tasks.md) over two real git repositories
// that sit in one folder: the session folder and «Файли» rooted in it, «Зміни» per repository,
// conflicts in any of them, finish / reopen / delete of every worktree, and the merged-PR check
// that waits for every PR (a fake GitHub, `fetch` stubbed). A card launched for real (the omp
// child a fake, the cloud's task calls in memory) shows what its spawn leaves in the session folder.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_DOCS_POLICY, multiRepoFolder, type Session } from "@kermanych/core";
import type { CloudProject, Task } from "@kermanych/cloud";
import { PrLoopService } from "../src/pr-loop/pr-loop.service";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { EnvFileService } from "../src/env/env-file.service";
import { GitHostEtagCache } from "../src/git-host";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";
import { stubModels } from "./models-stub";
import type { AuthService } from "../src/auth/auth.service";

// The omp child: `failStart` makes the next start fail, as a child that dies on launch does.
let failStart = false;
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    private alive = true;
    onEvent() {}
    onExit() {}
    async start() {
      if (failStart) {
        failStart = false;
        throw new Error("omp died on start");
      }
    }
    async getState() {
      return {};
    }
    async getAllMessages() {
      return [];
    }
    isAlive() {
      return this.alive;
    }
    async stop() {
      this.alive = false;
    }
    async switchSession() {}
    async setThinkingLevel() {}
    prompt() {}
    followUp() {}
    steer() {}
  }
  return { RpcSession: FakeRpc };
});

// The cloud's side of a launch, in memory: the card, its claim and the projects' config.
const cloudTasks = new Map<string, Task>();
const cloudProjects: CloudProject[] = [];
vi.mock("@kermanych/cloud", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getTask: async (_client: unknown, id: string) => cloudTasks.get(id),
  claimTaskForLaunch: async (_client: unknown, id: string, userId: string) => {
    const next = { ...cloudTasks.get(id)!, status: "queued", assigneeId: userId } as Task;
    cloudTasks.set(id, next);
    return next;
  },
  releaseLaunchClaim: async (_client: unknown, id: string, previous: { status: Task["status"] }) => {
    cloudTasks.set(id, { ...cloudTasks.get(id)!, status: previous.status });
  },
  patchTask: async (_client: unknown, id: string, patch: Partial<Task>) => {
    cloudTasks.set(id, { ...cloudTasks.get(id)!, ...patch });
  },
  listProjects: async () => cloudProjects,
}));

const FE = "11111111-aaaa-4aaa-8aaa-111111111111";
const BE = "22222222-bbbb-4bbb-8bbb-222222222222";
const BRANCH = "feature/cross";
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const write = (dir: string, rel: string, body: string): void => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
};

const wt = new WorktreeService();
let trash: string[];
let reg: RegistryService;
let sup: SupervisorService;
let fe: string;
let be: string;

function repo(root: string, name: string, origin: string): string {
  const dir = join(root, name);
  mkdirSync(dir);
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: dir });
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "remote", "add", "origin", origin);
  write(dir, "README.md", `${name}\n`);
  write(dir, ".gitignore", ".env\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

beforeEach(() => {
  // The product folder: not a repository, it only holds the two.
  const root = mkdtempSync(join(tmpdir(), "kmq-multi-"));
  trash = [root];
  fe = repo(root, "fe", "git@github.com:o/fe.git");
  be = repo(root, "be", "https://github.com/o/be.git");
  reg = new RegistryService(":memory:");
  reg.upsertProject({ id: FE, name: "FE", localRepoPath: fe, platform: "web" });
  reg.upsertProject({ id: BE, name: "BE", localRepoPath: be, platform: "backend" });
  sup = new SupervisorService(reg, wt, offlineAuth(), stubSkills(), undefined as never, undefined, undefined, undefined, undefined, undefined, undefined, new EnvFileService(wt));
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of trash) rmSync(d, { recursive: true, force: true });
});

// A session with a worktree on BRANCH of each repository in its session folder, as launch leaves it.
async function seed(patch: Partial<Session> = {}): Promise<{ id: string; folder: string; feWt: string; beWt: string }> {
  const folder = multiRepoFolder([fe, be], BRANCH, "");
  const feWt = join(folder, "fe");
  const beWt = join(folder, "be");
  await wt.addWorktree(fe, feWt, BRANCH, "dev");
  await wt.addWorktree(be, beWt, BRANCH, "dev");
  const s = reg.createSession({
    projectId: FE, name: "task", task: "t", worktreePath: feWt, branch: BRANCH, baseBranch: "dev",
    extraRepos: [{ projectId: BE, worktreePath: beWt, baseBranch: "dev" }],
  });
  if (Object.keys(patch).length) reg.updateSession(s.id, patch);
  return { id: s.id, folder, feWt, beWt };
}

describe("the session folder", () => {
  it("sits beside the repositories, and «Файли» lists them as its top-level folders", async () => {
    const { id, folder, beWt } = await seed();
    expect(folder).toBe(join(dirname(fe), ".worktrees", "feature", "cross"));
    write(beWt, "src/api.ts", "export const api = 1;\n");

    expect((await sup.sessionTree(id, "")).map((e) => e.name)).toEqual(["be", "fe"]);
    expect((await sup.sessionFile(id, "be/src/api.ts")).content).toBe("export const api = 1;\n");
    // The same file by its repository, as «Зміни» and «Документація» name it.
    expect((await sup.sessionFile(id, "src/api.ts", BE)).content).toBe("export const api = 1;\n");
    expect((await sup.sessionFile(id, "README.md", FE)).content).toBe("fe\n");
    // A «Файли» path opens the diff of the repository its first segment names.
    expect(await sup.fileDiff(id, "be/src/api.ts")).toEqual(await sup.fileDiff(id, "src/api.ts", BE));
    await expect(sup.fileDiff(id, "src/api.ts")).rejects.toThrow("names no repository");
  });
});

describe("«Зміни» per repository", () => {
  it("lists every repository's changes and opens a diff by repository", async () => {
    const { id, beWt } = await seed();
    write(beWt, "src/api.ts", "export const api = 1;\n");

    const info = await sup.finishInfo(id);
    expect(info.files).toEqual([]);
    expect(info.repos).toEqual([
      { projectId: BE, name: "BE", path: beWt, branch: BRANCH, target: "dev", ahead: 0, behind: 0, dirty: true, conflicts: [], files: [{ path: "src/api.ts", added: 1, removed: 0 }] },
    ]);
    const diff = await sup.fileDiff(id, "src/api.ts", BE);
    expect(JSON.stringify(diff)).toContain("export const api = 1;");
    await expect(sup.fileDiff(id, "src/api.ts", "33333333-cccc-4ccc-8ccc-333333333333")).rejects.toThrow("no worktree in that repository");
  });

  it("a conflict in any repository blocks finishing", async () => {
    const { id, beWt } = await seed();
    write(be, "README.md", "base side\n");
    git(be, "commit", "-qam", "base side");
    write(beWt, "README.md", "branch side\n");
    git(beWt, "commit", "-qam", "branch side");
    try {
      git(beWt, "merge", "dev");
    } catch {
      /* the conflict is the point */
    }

    expect((await sup.finishInfo(id)).repos![0]!.conflicts).toEqual(["README.md"]);
    await expect(sup.finishSession(id)).rejects.toThrow("unresolved merge conflicts");
    expect(existsSync(beWt)).toBe(true);
  });
});

describe("the session's life across repositories", () => {
  it("finish commits loose work and retires every worktree and the session folder; reopen brings each back on the branch; delete removes them", async () => {
    const { id, folder, feWt, beWt } = await seed();
    write(beWt, "src/api.ts", "export const api = 1;\n");

    await sup.finishSession(id);
    expect(existsSync(feWt)).toBe(false);
    expect(existsSync(beWt)).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(git(be, "show", `${BRANCH}:src/api.ts`)).toBe("export const api = 1;");
    expect(reg.listSessions()[0]!.extraRepos).toEqual([{ projectId: BE, worktreePath: "", baseBranch: "dev" }]);

    await sup.reopenSession(id);
    const back = reg.listSessions()[0]!;
    expect(back.worktreePath).toBe(feWt);
    expect(back.extraRepos![0]!.worktreePath).toBe(beWt);
    expect(git(beWt, "rev-parse", "--abbrev-ref", "HEAD")).toBe(BRANCH);
    expect(existsSync(join(beWt, "src/api.ts"))).toBe(true);

    await sup.deleteSession(id);
    expect(existsSync(feWt)).toBe(false);
    expect(existsSync(beWt)).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(git(be, "branch", "--list", BRANCH)).toBe("");
  });
});

// The agent of a multi-repo card starts in its session folder, so its spawn writes Kermanych's
// `.omp/secrets.yml` there (docs/specs/2026-12-16-session-secrets.md, decision 2), outside every
// worktree. A rolled-back launch, a delete and «Завершити» take it and the folder away, so the
// card launches again on the same branch.
describe("a launched card's session folder", () => {
  const USER = "33333333-cccc-4ccc-8ccc-333333333333";
  const WS = "00000000-0000-4000-8000-0000000000w1";
  const cloud = (id: string, name: string): CloudProject => ({
    id, name, carryFiles: [".env"], platform: "web", envKeys: [], docFolders: [], docsRequired: false, docsPolicy: DEFAULT_DOCS_POLICY, defaultBranch: "dev", workspaceId: WS, createdAt: "2026-12-23T00:00:00.000Z",
  });

  it("leaves no secrets file and no folder after a rolled-back launch, a delete and «Завершити»", async () => {
    // No origin: the fork asks none, and nothing reaches the network.
    for (const d of [fe, be]) git(d, "remote", "remove", "origin");
    writeFileSync(join(be, ".env"), "JWT_SECRET=jwt-secret-value-1\n");
    cloudProjects.splice(0, cloudProjects.length, cloud(FE, "FE"), cloud(BE, "BE"));
    const card: Task = {
      id: "card-1", projectId: FE, title: "Cross", description: "t", status: "backlog", createdBy: USER, assigneeId: USER,
      createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T00:00:00.000Z", worktree: true, autoRun: false, prefix: "feature", branchSlug: "cross", linkedProjectIds: [BE],
    };
    const auth = { current: () => ({ userId: USER, accessToken: "token" }), cloudClient: () => ({}) } as unknown as AuthService;
    const models = Object.assign(stubModels(), { validModel: async (wanted?: string) => wanted });
    const live = new SupervisorService(reg, wt, auth, stubSkills(), models, undefined, undefined, undefined, undefined, undefined, undefined, new EnvFileService(wt));
    const folder = multiRepoFolder([fe, be], BRANCH, "");
    const secrets = join(folder, ".omp", "secrets.yml");
    const launch = () => {
      cloudTasks.set(card.id, card);
      return live.createSessionFromTask(card.id, USER);
    };

    failStart = true;
    await expect(launch()).rejects.toThrow("omp died on start");
    expect(existsSync(folder)).toBe(false);

    const first = await launch();
    expect(first.branch).toBe(BRANCH);
    expect(readFileSync(secrets, "utf8")).toContain("jwt-secret-value-1");
    await live.deleteSession(first.id);
    expect(existsSync(folder)).toBe(false);

    const second = await launch();
    expect(second.branch).toBe(BRANCH);
    expect(existsSync(secrets)).toBe(true);
    await live.finishSession(second.id);
    expect(existsSync(folder)).toBe(false);
  });
});

// Decision 13: «Задача →» hands a document over mid-task and after «Завершити».
describe("a document for «Задача →»", () => {
  const DOC = "docs/handoffs/orders.md";

  it("is read from the worktree with the commit it is at, without one while it is edited, and from the branch once the session is finished", async () => {
    const { id, beWt } = await seed();
    write(beWt, DOC, "# Orders\n");
    // Never committed: the text goes, no commit names it.
    expect(await sup.sessionDoc(id, DOC, BE)).toEqual({ path: DOC, content: "# Orders\n", binary: false, truncated: false, projectId: BE });

    git(beWt, "add", "-A");
    git(beWt, "commit", "-q", "-m", "handoff");
    const sha = git(beWt, "rev-parse", "--short", "HEAD");
    expect(await sup.sessionDoc(id, DOC, BE)).toMatchObject({ content: "# Orders\n", projectId: BE, sha });
    write(beWt, DOC, "# Orders v2\n");
    expect(await sup.sessionDoc(id, DOC, BE)).not.toHaveProperty("sha");

    // «Завершити» commits the edit and retires the worktrees: the card lists the document by its
    // repository's folder, and the branch still has it.
    await sup.finishSession(id);
    const finished = await sup.sessionDoc(id, `be/${DOC}`);
    expect(finished).toMatchObject({ path: DOC, content: "# Orders v2\n", projectId: BE });
    expect(finished.sha).toBe(git(be, "rev-parse", "--short", BRANCH));
    expect(await sup.sessionDoc(id, DOC, BE)).toEqual(finished);
    await expect(sup.sessionDoc(id, "be/docs/handoffs/none.md")).rejects.toThrow(`the branch ${BRANCH} has no docs/handoffs/none.md`);
    await expect(sup.sessionDoc(id, DOC)).rejects.toThrow("names no repository");
  });
});

// docs/specs/2026-12-15-task-from-doc-picker.md, decision 1: what the task form's «Документ» offers.
describe("documents for the task form's «Документ»", () => {
  const WS = "33333333-cccc-4ccc-8ccc-333333333333";
  const OLD = "docs/handoffs/old.md";
  const NEW = "docs/handoffs/new.md";

  it("lists the default branch's Markdown under docs/ and what a session of this machine wrote, live, finished and merged", async () => {
    // No origin: the base is the local default branch, and nothing goes to the network.
    for (const d of [fe, be]) git(d, "remote", "remove", "origin");
    reg.upsertProject({ id: FE, name: "FE", localRepoPath: fe, platform: "web", workspaceId: WS });
    reg.upsertProject({ id: BE, name: "BE", localRepoPath: be, platform: "backend", workspaceId: WS });
    write(be, OLD, "# Old\n");
    write(be, "docs/schema.txt", "not markdown\n");
    git(be, "add", "-A");
    git(be, "commit", "-q", "-m", "old handoff");
    const baseSha = git(be, "rev-parse", "--short", "HEAD");
    const { id, beWt } = await seed();
    write(beWt, NEW, "# New\n");
    write(beWt, "src/api.ts", "export const api = 1;\n");

    const live = await sup.handoverDocs(WS);
    expect(live).toContainEqual({ projectId: BE, path: OLD, from: { kind: "base", branch: "dev", sha: baseSha } });
    expect(live).toContainEqual({ projectId: BE, path: NEW, from: { kind: "session", sessionId: id, branch: BRANCH, title: "task", finished: false } });
    expect(live.map((d) => d.path)).not.toContain("docs/schema.txt");
    expect(live.map((d) => d.path)).not.toContain("src/api.ts");
    expect(await sup.handoverDocs("another-workspace")).toEqual([]);
    expect(await sup.baseDoc(BE, OLD)).toEqual({ path: OLD, content: "# Old\n", binary: false, truncated: false, projectId: BE, branch: "dev", sha: baseSha });

    // «Завершити» retires the worktree: the document is listed from the session's branch.
    await sup.finishSession(id);
    expect(await sup.handoverDocs(WS)).toContainEqual({ projectId: BE, path: NEW, from: { kind: "session", sessionId: id, branch: BRANCH, title: "task", finished: true } });

    // Merged and its branch deleted here: the document is on the default branch, and read there.
    git(be, "merge", "-q", "--no-ff", "-m", "merge", BRANCH);
    git(be, "branch", "-D", BRANCH);
    reg.updateSession(id, { status: "merged" });
    expect(await sup.sessionDoc(id, NEW, BE)).toMatchObject({ path: NEW, content: "# New\n", projectId: BE });
  });
});

// Decision 7: each repository answers to its own project's documentation policy.
describe("the documentation gate per repository", () => {
  const SPEC = "docs/specs/2026-01-01-task.md";
  const NO_IMPACT = "# Task\n\n## Documentation impact\n\nNone: nothing about the service changes.\n";

  it("fails for the repository whose project requires documents, names it, and is not satisfied by another repository's document", async () => {
    reg.patchProject(BE, { docsRequired: true });
    const { id, feWt, beWt } = await seed();
    write(feWt, "src/page.ts", "export const page = 1;\n");
    write(beWt, "src/api.ts", "export const api = 1;\n");
    const failing = { enabled: true, failures: ["task-spec", "docs-impact"], repos: [{ projectId: BE, name: "BE", folder: "be", failures: ["task-spec", "docs-impact"] }] };

    expect((await sup.finishInfo(id)).docsGate).toEqual(failing);
    await expect(sup.finishSession(id)).rejects.toThrow(/^documentation required: BE: task-spec, docs-impact/);
    // The front end's task document is the front end's: the back end still has none.
    write(feWt, SPEC, NO_IMPACT);
    expect(await sup.docsGate(id)).toEqual(failing);

    write(beWt, SPEC, NO_IMPACT);
    expect(await sup.docsGate(id)).toEqual({ enabled: true, failures: [] });
  });

  it("is off when no repository's project requires documents, and asks nothing of a repository the task did not change", async () => {
    const { id, feWt } = await seed();
    write(feWt, "src/page.ts", "export const page = 1;\n");
    expect(await sup.docsGate(id)).toEqual({ enabled: false, failures: [] });

    reg.patchProject(BE, { docsRequired: true });
    expect(await sup.docsGate(id)).toEqual({ enabled: true, failures: [] });
  });
});

describe("the preview's repository", () => {
  it("marks the picked repository, clears the mark for the first one, and refuses a back end or a stranger", async () => {
    const { id } = await seed();
    await expect(sup.setPreviewRepo(id, BE)).rejects.toThrow("backend project has no live preview");
    await expect(sup.setPreviewRepo(id, "33333333-cccc-4ccc-8ccc-333333333333")).rejects.toThrow("no worktree in that repository");

    reg.patchProject(BE, { platform: "web" });
    await sup.setPreviewRepo(id, BE);
    expect(reg.listSessions()[0]!.extraRepos![0]!.preview).toBe(true);
    // The first repository with a preview is the default: picking it leaves no mark.
    await sup.setPreviewRepo(id, FE);
    expect(reg.listSessions()[0]!.extraRepos![0]).not.toHaveProperty("preview");
  });
});

describe("prCheck over every PR", () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  const pull = (repo: string, number: number, merged: boolean) => ({
    number,
    html_url: `https://github.com/o/${repo}/pull/${number}`,
    state: merged ? "closed" : "open",
    merged_at: merged ? later : null,
    created_at: later,
    head: { sha: "0".repeat(40), ref: BRANCH },
    base: { ref: "dev" },
  });
  function github(beMerged: boolean): void {
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (u.pathname === "/repos/o/fe/pulls/1") return json(pull("fe", 1, true));
      if (u.pathname === "/repos/o/be/pulls/2") return json(pull("be", 2, beMerged));
      if (u.pathname.endsWith("/pulls")) return json([]);
      return new Response("", { status: 500 });
    });
  }

  it("a partly merged card stays open and says which PR is not merged; all merged closes it", async () => {
    const { id, beWt } = await seed({ status: "in_review", prOpened: true, prUrl: "https://github.com/o/fe/pull/1" });
    reg.updateSession(id, { extraRepos: [{ projectId: BE, worktreePath: beWt, baseBranch: "dev", prUrl: "https://github.com/o/be/pull/2" }] });

    github(false);
    const partial = await sup.prCheck(id);
    expect(partial).toMatchObject({
      state: "open",
      url: "https://github.com/o/fe/pull/1",
      pulls: [
        { projectId: FE, state: "merged", number: 1 },
        { projectId: BE, state: "open", number: 2 },
      ],
    });
    await expect(sup.closeMerged(id)).rejects.toThrow("pr is not merged");

    github(true);
    expect(await sup.prCheck(id)).toMatchObject({ state: "merged", pulls: [{ state: "merged" }, { state: "merged" }] });
    await sup.closeMerged(id);
    expect(reg.listSessions()[0]!.status).toBe("merged");
    // Finished, its worktrees are gone, and a «Доручення» still reads every pull request.
    for (const r of [fe, be]) writeFileSync(join(r, ".env"), "GIT_TOKEN=ghp_secret\n");
    expect(await sup.prOutcome(id, new GitHostEtagCache())).toMatchObject({ state: "merged", pulls: [{ projectId: FE, number: 1 }, { projectId: BE, number: 2 }] });
  });

  // docs/specs/2026-12-31-auto-close-merged-sessions.md
  it("«Петля після ПР» closes the session only with its last merged PR", async () => {
    const { id, feWt, beWt } = await seed({ status: "in_review", prOpened: true, prUrl: "https://github.com/o/fe/pull/1", minion: true });
    reg.updateSession(id, { extraRepos: [{ projectId: BE, worktreePath: beWt, baseBranch: "dev", prUrl: "https://github.com/o/be/pull/2" }] });
    for (const r of [fe, be]) writeFileSync(join(r, ".env"), "GIT_TOKEN=ghp_secret\n");
    const heads = { fe: git(feWt, "rev-parse", "HEAD"), be: git(beWt, "rev-parse", "HEAD") };
    const host = (merged: { fe: boolean; be: boolean }) =>
      vi.stubGlobal("fetch", async (url: string) => {
        const path = new URL(url).pathname;
        const m = /^\/repos\/o\/(fe|be)\/pulls\/(\d)$/.exec(path);
        const repo = m?.[1] as "fe" | "be" | undefined;
        const body = repo
          ? { ...pull(repo, Number(m![2]), merged[repo]), head: { sha: heads[repo], ref: BRANCH }, mergeable_state: "clean" }
          : path.endsWith("/check-runs") ? { check_runs: [] } : path.endsWith("/status") ? { statuses: [] } : [];
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      });
    host({ fe: false, be: false });
    const loop = new PrLoopService(reg, sup);
    await loop.tick(id);
    const news: unknown[] = [];
    sup.events$.subscribe((e) => e.type === "pr_loop_update" && e.state?.afterMerge && news.push([e.repo, e.state.afterMerge]));

    host({ fe: true, be: false });
    await loop.tick(id);
    expect(news).toEqual([[undefined, "pulls"]]);
    expect(reg.getSession(id)!.status).toBe("in_review");

    host({ fe: true, be: true });
    await loop.tick(id);
    expect(news.slice(1)).toEqual([[BE, "closed"]]);
    expect([reg.getSession(id)!.status, existsSync(feWt), existsSync(beWt)]).toEqual(["merged", false, false]);
  });

  it("a repository with no PR and nothing on its branch does not hold the card", async () => {
    const { id } = await seed({ status: "in_review", prOpened: true, prUrl: "https://github.com/o/fe/pull/1" });
    github(false);
    expect(await sup.prCheck(id)).toMatchObject({ state: "merged", pulls: [{ projectId: FE, state: "merged" }] });
  });
});
