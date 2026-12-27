// apps/api/test/sessions.from-task.spec.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { CloudProject, Task } from "@kermanych/cloud";
import { COAUTHOR_DIRECTIVE, DEFAULT_DOCS_POLICY, DEFAULT_HELPERS, DOC_MAINTAIN_DIRECTIVE, docsPolicyAppend, deepAnalysisPrompt } from "@kermanych/core";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";

// The model guard (ModelsService.validModel) is not under test here; an identity
// stub returns the wanted model unchanged so createSessionFromTask keeps task.model as before.
function stubModels(): ModelsService {
  return { validModel: async (w: string | undefined) => w } as unknown as ModelsService;
}

// Capture every spawned RpcSession so a test can prove whether a launch happened.
const started: unknown[] = [];
// launch() delivers the opening message as rpc.prompt(text, images); the attachments are
// only observable here.
const prompts: unknown[][] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    constructor(opts: unknown) {
      started.push(opts);
    }
    onEvent() {}
    onExit() {}
    async start() {}
    async getState() {
      return { sessionId: "omp", sessionFile: "/tmp/s.jsonl" };
    }
    async getAllMessages() {
      return [];
    }
    private alive = true;
    isAlive() {
      return this.alive;
    }
    async stop() {
      this.alive = false;
    }
    async switchSession() {}
    async setThinkingLevel() {}
    prompt(...args: unknown[]) {
      prompts.push(args);
    }
    followUp() {}
    steer() {}
  }
  return { RpcSession: FakeRpc };
});

// Fake cloud: an in-memory `tasks` map + the project list. Mocked wholesale (no
// importOriginal) so this unit test never needs packages/cloud built and can flip the
// claim race by hand. `claimTaskForLaunch` reproduces the DB's predicate (the status read
// before, assignee null or the caller) and sets `queued` + the assignee in one go: losing the
// race is zero rows, i.e. `undefined`, not an exception. `rival` is what the winner of a lost
// race did to the card. `releaseLaunchClaim` puts the status back, then frees the assignee only
// when the card had none.
const cloudTasks = new Map<string, Task>();
const cloudProjects: CloudProject[] = [];
let claimWins = true;
let rival: Partial<Task> | undefined;
const releases: { taskId: string; previous: { status: Task["status"]; assigneeId?: string } }[] = [];
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_client: unknown, taskId: string) => cloudTasks.get(taskId),
  claimTaskForLaunch: async (_client: unknown, taskId: string, userId: string, from: Task["status"]) => {
    const t = cloudTasks.get(taskId);
    if (t && rival) cloudTasks.set(taskId, { ...t, ...rival });
    if (!t || rival || !claimWins || t.status !== from || (t.assigneeId && t.assigneeId !== userId)) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cloudTasks.set(taskId, next);
    return next;
  },
  releaseLaunchClaim: async (_client: unknown, taskId: string, previous: { status: Task["status"]; assigneeId?: string }) => {
    releases.push({ taskId, previous });
    const t = cloudTasks.get(taskId);
    if (!t) throw new Error("task not found");
    cloudTasks.set(taskId, { ...t, status: previous.status, ...(previous.assigneeId ? {} : { assigneeId: undefined }) });
  },
  patchTask: async (_client: unknown, taskId: string, patch: Partial<Task>) => {
    const t = cloudTasks.get(taskId);
    if (!t) throw new Error("task not found");
    cloudTasks.set(taskId, { ...t, ...patch });
  },
  listProjects: async () => cloudProjects,
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { stubSkills } from "./skills-stub";
import type { BranchNameService } from "../src/supervisor/branch-name.service";

const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const PROJECT = "33333333-3333-3333-3333-333333333333";
const NOW = "2026-08-21T10:00:00.000Z";

function make(branchNames?: BranchNameService) {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    addWorktree: vi.fn(),
    // The launch-failure rollback awaits `.catch()` on these, so they must be thenable.
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    removeBranch: vi.fn().mockResolvedValue(undefined),
    createBranchHere: vi.fn(),
    checkout: vi.fn(),
    currentBranch: vi.fn().mockResolvedValue("main"),
    forkStart: vi.fn(async (_repo: string, base: string) => ({ ref: base, stale: false })),
    attachRemoteBranch: vi.fn().mockResolvedValue(undefined),
    hasUncommitted: vi.fn().mockResolvedValue(false),
    listBranches: vi.fn().mockResolvedValue([]),
    moveWorktree: vi.fn().mockResolvedValue(undefined),
    readCopy: vi.fn(async (repo: string) => ({ path: `${repo}/.worktrees/kermanych-read`, sha: "abc1234567", stale: false })),
    fetchBranch: vi.fn().mockResolvedValue("fetched"),
  };
  // The launch path only forwards this client to @kermanych/cloud, which is mocked above.
  const auth = {
    current: () => ({ userId: USER, accessToken: "token" }),
    cloudClient: () => ({}),
  } as unknown as AuthService;
  // The deep-analysis launch resolves its skill by name; none resolves here, so the wrapper
  // goes out with an empty block (stubSkills leaves the name resolver out on purpose).
  const skills = Object.assign(stubSkills(), { assignedForNames: async () => ({ block: "", view: [], missing: [] }) });
  const sup = new SupervisorService(
    registry,
    worktree as unknown as WorktreeService,
    auth,
    skills,
    stubModels(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    branchNames,
  );
  return { sup, registry, worktree };
}

function task(over: Partial<Task> = {}): Task {
  const t: Task = {
    id: "task-1",
    projectId: PROJECT,
    title: "Add login",
    description: "wire GitHub OAuth",
    status: "backlog",
    createdBy: OTHER,
    createdAt: NOW,
    updatedAt: NOW,
    worktree: true,
    autoRun: false,
    ...over,
  };
  cloudTasks.set(t.id, t);
  return t;
}

function bind(registry: RegistryService, localRepoPath = "/tmp/proj"): void {
  registry.upsertProject({
    id: PROJECT,
    name: "stale local name",
    localRepoPath,
    carryFiles: [".env"],
    platform: "backend",
    createdAt: NOW,
  });
  cloudProjects.push({
    id: PROJECT,
    name: "kermanych",
    carryFiles: [".env", ".env.local"],
    platform: "web",
    envKeys: ["GITHUB_TOKEN"],
    docFolders: [],
    docsRequired: false,
    docsPolicy: DEFAULT_DOCS_POLICY,
    defaultBranch: "main",
    workspaceId: "00000000-0000-4000-8000-000000000ws1",
    createdAt: NOW,
  });
}

beforeEach(() => {
  started.length = 0;
  prompts.length = 0;
  cloudTasks.clear();
  cloudProjects.length = 0;
  claimWins = true;
  rival = undefined;
  releases.length = 0;
});

describe("createSessionFromTask", () => {
  it("refuses a task assigned to somebody else", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: OTHER });

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("task assigned to someone else");
    expect(started).toHaveLength(0);
    expect(registry.listSessions()).toHaveLength(0);
  });

  it("refuses an unknown task", async () => {
    const { sup } = make();

    await expect(sup.createSessionFromTask("nope", USER)).rejects.toThrow("task not found");
    expect(started).toHaveLength(0);
  });

  it("claims an unassigned task — queued and self-assigned in one update — and launches it", async () => {
    const { sup, registry } = make();
    bind(registry);
    task();

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(cloudTasks.get("task-1")).toMatchObject({ assigneeId: USER, status: "queued" });
    expect(session.taskId).toBe("task-1");
    expect(session.projectId).toBe(PROJECT);
    expect(started).toHaveLength(1);
    expect(registry.listSessions()).toHaveLength(1);
  });

  // docs/specs/2026-10-23-minion-auto-run.md, decision 7: a card already assigned to the runner
  // takes the same claim, so a ▶ here and «Посіпака» on another machine cannot both start it.
  it("claims the runner's own card too: its status goes to queued", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, status: "stopped" });

    await sup.createSessionFromTask("task-1", USER);

    expect(cloudTasks.get("task-1")).toMatchObject({ assigneeId: USER, status: "queued" });
  });

  it("refuses when the atomic claim loses the race", async () => {
    const { sup, registry } = make();
    bind(registry);
    task();
    claimWins = false;

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("task already claimed");
    expect(started).toHaveLength(0);
    expect(registry.listSessions()).toHaveLength(0);
    expect(releases).toHaveLength(0);
  });

  it("says the card is running when the race was lost to a start elsewhere", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER });
    // The minion on another machine of the same user claimed it between the read and the claim.
    rival = { status: "queued" };

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("task is already running");
    expect(started).toHaveLength(0);
    expect(registry.listSessions()).toHaveLength(0);
  });

  it("refuses a task that is already running somewhere", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, status: "thinking" });

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("task is already running");
    expect(started).toHaveLength(0);
    expect(registry.listSessions()).toHaveLength(0);
  });

  it("still launches a task left in a terminal status", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, status: "stopped" });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.taskId).toBe("task-1");
    expect(started).toHaveLength(1);
    expect(registry.listSessions()).toHaveLength(1);
  });

  it("refuses a stale-backlog task this machine is already running", async () => {
    const { sup, registry } = make();
    bind(registry);
    // The cloud still says `backlog` (a push has not landed yet) but the local registry
    // already holds a live session for the card — a second launch would duplicate it.
    task({ assigneeId: USER });
    registry.createSession({
      projectId: PROJECT,
      taskId: "task-1",
      name: "Add login",
      task: "wire GitHub OAuth",
      worktreePath: "/tmp/wt",
      branch: "feature/add-login",
      status: "thinking",
    });

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("task is already running");
    expect(started).toHaveLength(0);
    expect(registry.listSessions()).toHaveLength(1);
  });

  it("refuses when the project has no local binding", async () => {
    const { sup, registry } = make();
    task({ assigneeId: USER });

    // No local row at all.
    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("project not bound");

    // Row exists but the path is empty (created by a cloud sync, never bound on this machine).
    bind(registry, "");
    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("project not bound");
    expect(started).toHaveLength(0);
  });

  it("launches the assignee's task, carrying task fields onto the session", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({
      assigneeId: USER,
      model: "opus-5",
      prefix: "fix",
      branch: "release/2026-08",
    });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.name).toBe("Add login");
    expect(session.task).toBe("wire GitHub OAuth");
    expect(session.model).toBe("opus-5");
    expect(session.prefix).toBe("fix");
    expect(session.kind).toBe("agent");
    expect(session.branch).toBe("fix/add-login");
    expect(session.baseBranch).toBe("release/2026-08");
    expect(session.worktree).toBe(true);
    // Exactly one omp child, spawned in the session's worktree.
    expect(started).toHaveLength(1);
    expect(worktree.addWorktree).toHaveBeenCalledTimes(1);
    // Step 5 of the spec: the local config cache is refreshed from the cloud project.
    const local = registry.listProjects().find((p) => p.id === PROJECT)!;
    expect(local.name).toBe("kermanych");
    expect(local.carryFiles).toEqual([".env", ".env.local"]);
    expect(local.localRepoPath).toBe("/tmp/proj");
    // The platform is the project's (docs/specs/2026-11-03-session-browser-preview.md, decision 9).
    expect(local.platform).toBe("web");
    expect(session).not.toHaveProperty("platform");
  });

  it("names the branch from the task through the namer, under the card's prefix", async () => {
    const suggest = vi.fn(async () => "add-github-oauth");
    const { sup, registry } = make({ suggest } as unknown as BranchNameService);
    bind(registry);
    task({ assigneeId: USER, title: "Додати вхід через GitHub", prefix: "fix" });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(suggest).toHaveBeenCalledWith({ title: "Додати вхід через GitHub", description: "wire GitHub OAuth" });
    expect(session.branch).toBe("fix/add-github-oauth");
  });

  it("falls back to the transliterated title when the namer has no answer", async () => {
    const { sup, registry } = make({ suggest: async () => undefined } as unknown as BranchNameService);
    bind(registry);
    task({ assigneeId: USER, title: "Додати вхід" });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.branch).toBe("feature/dodaty-vkhid");
  });

  it("launches under the card's own branch name without asking the namer, slugified and de-duplicated", async () => {
    const suggest = vi.fn(async () => "add-github-oauth");
    const { sup, registry } = make({ suggest } as unknown as BranchNameService);
    bind(registry);
    registry.createSession({ projectId: PROJECT, name: "taken", task: "t", worktreePath: "", branch: "fix/kan-42-login", worktree: true });
    task({ assigneeId: USER, prefix: "fix", branchSlug: " KAN-42 Login " });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(suggest).not.toHaveBeenCalled();
    expect(session.branch).toBe("fix/kan-42-login-2");
  });

  // «Оцінка vs факт» compares the estimate the card carried at launch
  // (docs/specs/2026-11-09-task-estimate.md, decision 3); «Аналітика» reads it from the local row.
  it("stamps the card's estimate on the local session, and leaves an unestimated one without it", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, estimateMinutes: 150 });
    const estimated = await sup.createSessionFromTask("task-1", USER);
    task({ id: "task-2", assigneeId: USER });
    const plain = await sup.createSessionFromTask("task-2", USER);

    const rows = registry.analyticsRows(undefined, "2000-01-01T00:00:00.000Z", new Date().toISOString()).sessions;
    expect(rows.find((r) => r.id === estimated.id)?.estimateMinutes).toBe(150);
    expect(rows.find((r) => r.id === plain.id)).not.toHaveProperty("estimateMinutes");
  });

  it("falls back to the task title and safe launch defaults", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, description: undefined, prefix: "nonsense" });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.task).toBe("Add login");
    expect(session.prefix).toBe("feature");
    // Cloud task carried no branch → the refreshed project default is used.
    expect(session.baseBranch).toBe("main");
  });

  it("rolls the session row back when the launch fails", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER });
    worktree.addWorktree.mockRejectedValueOnce(new Error("fatal: invalid reference"));

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("fatal: invalid reference");
    expect(registry.listSessions()).toHaveLength(0);
    expect(started).toHaveLength(0);
  });

  it("releases a claim it made itself when the launch fails: backlog again, unassigned", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task();
    worktree.addWorktree.mockRejectedValueOnce(new Error("fatal: invalid reference"));

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("fatal: invalid reference");
    // Nobody could pick the card up again if the failed claim stuck to us.
    expect(cloudTasks.get("task-1")).toMatchObject({ status: "backlog", assigneeId: undefined });
    expect(releases).toEqual([{ taskId: "task-1", previous: { status: "backlog", assigneeId: undefined } }]);
    expect(registry.listSessions()).toHaveLength(0);
    expect(started).toHaveLength(0);
  });

  it("restores the previous status and leaves a pre-existing assignment alone when the launch fails", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, status: "stopped" });
    worktree.addWorktree.mockRejectedValueOnce(new Error("fatal: invalid reference"));

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("fatal: invalid reference");
    expect(cloudTasks.get("task-1")).toMatchObject({ status: "stopped", assigneeId: USER });
  });

  it("releases the claim when the project turns out not to be bound here", async () => {
    const { sup, registry } = make();
    bind(registry, "");
    task();

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("project not bound");
    expect(cloudTasks.get("task-1")).toMatchObject({ status: "backlog", assigneeId: undefined });
  });

  it("runs in place when the card's own author asks for it", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER, worktree: false });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.worktree).toBe(false);
    expect(worktree.addWorktree).not.toHaveBeenCalled();
  });

  // The invariant the old hardcoded `true` stated: a shared card must never commandeer
  // another developer's checkout.
  it("forces a worktree when the runner did not file the card", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: OTHER, worktree: false });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(session.worktree).toBe(true);
    expect(worktree.addWorktree).toHaveBeenCalled();
  });

  it("forwards the launcher's images into the first prompt", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER });

    await sup.createSessionFromTask("task-1", USER, [{ data: "aGk=", mimeType: "image/png" }]);

    const [text, images] = prompts.at(-1) as [string, unknown];
    // The task is the head of the sent prompt; the co-author directive rides behind it so every
    // commit this executor makes credits Kermanych. Images are forwarded untouched.
    expect(text).toMatch(/^wire GitHub OAuth\n\n/);
    expect(text).toMatch(/Co-Authored-By: Kermanych </);
    expect(images).toEqual([{ data: "aGk=", mimeType: "image/png" }]);
  });

  // After a wake or a restart the log is rebuilt from omp's history, which holds only what the
  // model received: the first row must still read as the live one, without Kermanych's directives.
  it("rebuilds the opening row without the directives the model received", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER });

    const session = await sup.createSessionFromTask("task-1", USER);

    const [text] = prompts.at(-1) as [string];
    expect(text).toContain(COAUTHOR_DIRECTIVE);
    expect(text).toContain(DOC_MAINTAIN_DIRECTIVE);
    const live = sup.getTranscript(session.id).find((e) => e.kind === "user_text");
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text }] }]).entries[0];
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
    expect(live).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
  });

  // «Глибокий аналіз» (docs/specs/2026-10-08-deep-analysis-task.md): the same launch, but the
  // model's opening turn is the task wrapped in the deep-analysis instruction. The operator's
  // transcript still shows the raw task, and the flag is stamped on the row for good.
  it("opens a deep-analysis card with the wrapped prompt", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER, deepAnalysis: true });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(registry.listSessions().find((s) => s.id === session.id)?.deepAnalysis).toBe(true);
    const [text] = prompts.at(-1) as [string];
    expect(text.startsWith(deepAnalysisPrompt("wire GitHub OAuth", { questionnaire: true, delegate: true }))).toBe(true);
    expect(text).toContain("## Task\n\nwire GitHub OAuth");
    expect(text).toMatch(/Co-Authored-By: Kermanych </);
    const first = sup.getTranscript(session.id).find((e) => e.kind === "user_text");
    expect(first).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
    // A log rebuilt from what the model received shows the same row, not the wrapper.
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text }] }]).entries[0];
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
  });

  // «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md, decisions 4 and 12): the card's mode is
  // stamped on the row, and the model's opening turn is the marketer's instruction around the card,
  // with what the project ships filled in. The operator's transcript still shows the raw task.
  it("opens a marketer card with the marketer's instruction", async () => {
    const { sup, registry } = make();
    bind(registry);
    registry.upsertProject({ ...registry.listProjects().find((p) => p.id === PROJECT)!, platform: "web" });
    task({ assigneeId: USER, createdBy: USER, marketer: true });

    const session = await sup.createSessionFromTask("task-1", USER);

    const row = registry.listSessions().find((s) => s.id === session.id)!;
    expect(row.marketer).toBe(true);
    expect(row.deepAnalysis).toBeUndefined();
    const [text] = prompts.at(-1) as [string];
    expect(text).toMatch(/^You are «Маркетолог»/);
    expect(text).toContain("The project ships: a web front end.");
    expect(text).toContain("## Card\nAdd login\n\nwire GitHub OAuth");
    expect(text).not.toContain("{{");
    const first = sup.getTranscript(session.id).find((e) => e.kind === "user_text");
    expect(first).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text }] }]).entries[0];
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "wire GitHub OAuth" });
  });

  // «Задача →» from «Синергія» (docs/specs/2026-11-09-merge-design-into-synergy.md, decision 5): the
  // card continues the prototype's pushed branch in a worktree, whatever prefix and in-place choice
  // it carries; its base stays the card's, so the pull request targets it; the opening turn is the
  // «Імплементувати Синергію» instruction around the card's brief.
  it("continues a «Синергія» card on its pushed branch with the implement instruction", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER, synergyBranch: "synergy/orders", branch: "dev", prefix: "fix", worktree: false, description: "1. Додай фільтр" });

    const session = await sup.createSessionFromTask("task-1", USER);

    const row = registry.listSessions().find((s) => s.id === session.id)!;
    expect(row).toMatchObject({ branch: "synergy/orders", baseBranch: "dev", prefix: "synergy", worktree: true });
    expect(worktree.attachRemoteBranch).toHaveBeenCalledWith("/tmp/proj", expect.any(String), "synergy/orders");
    expect(worktree.addWorktree).not.toHaveBeenCalled();
    expect(worktree.createBranchHere).not.toHaveBeenCalled();
    const [text] = prompts.at(-1) as [string];
    expect(text).toMatch(/^You are taking over a prototype the operator built with «Синергія» on this branch, `synergy\/orders`, forked from `dev`/);
    expect(text).toContain("## The prototype\n1. Додай фільтр");
  });

  it("refuses a «Синергія» card that names a branch outside synergy/ and frees the card", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER, synergyBranch: "feature/orders" });

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow(/invalid «Синергія» branch/);

    expect(cloudTasks.get("task-1")?.status).toBe("backlog");
    expect(registry.listSessions()).toEqual([]);
    expect(worktree.attachRemoteBranch).not.toHaveBeenCalled();
  });

  // A Хелпер picked in the launcher or the board editor sits at the head of the card's text;
  // the launch expands it like a chat message, so the token is never sent to the model as-is.
  it("expands a leading helper in the card's text and says so in the transcript", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER, description: "/el10 wire GitHub OAuth" });

    const session = await sup.createSessionFromTask("task-1", USER);

    const el10 = DEFAULT_HELPERS.find((h) => h.name === "el10")!;
    const [text] = prompts.at(-1) as [string];
    expect(text.startsWith(`${el10.body.uk.trim()}\n\nwire GitHub OAuth\n\n`)).toBe(true);
    const entries = sup.getTranscript(session.id);
    expect(entries.find((e) => e.kind === "user_text")).toMatchObject({ text: "/el10 wire GitHub OAuth" });
    expect(entries.find((e) => e.kind === "notice")).toMatchObject({ code: "helper_added_instruction" });
    // The model reads the task once.
    expect(text.split("wire GitHub OAuth")).toHaveLength(2);
    // After a wake or a restart the row keeps the slash too, not the expanded instruction.
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text }] }]).entries[0];
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "/el10 wire GitHub OAuth" });
  });

  // docs/specs/2026-10-14-create-pr-base-sync.md, decision 4: origin could not be asked before
  // the fork, so the session starts from the last-known origin base and the transcript says so.
  it("says in the transcript when the base could not be refreshed from origin", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER });
    worktree.forkStart.mockResolvedValueOnce({ ref: "refs/remotes/origin/main", stale: true });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(worktree.addWorktree).toHaveBeenCalledWith(expect.any(String), expect.any(String), session.branch, "refs/remotes/origin/main");
    expect(registry.listSessions().find((s) => s.id === session.id)!.baseBranch).toBe("main");
    const notice = sup.getTranscript(session.id).find((e) => e.kind === "notice");
    expect(notice).toMatchObject({ level: "warn", code: "base_fetch_failed", params: { base: "main", ref: "origin/main" } });
  });

  it("adds no notice when origin answered", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER });

    const session = await sup.createSessionFromTask("task-1", USER);

    expect(sup.getTranscript(session.id).some((e) => e.kind === "notice")).toBe(false);
  });

  it("leaves a plain card's session unflagged", async () => {
    const { sup, registry } = make();
    bind(registry);
    task({ assigneeId: USER, createdBy: USER });

    const session = await sup.createSessionFromTask("task-1", USER);

    const plain = registry.listSessions().find((s) => s.id === session.id)!;
    expect("deepAnalysis" in plain).toBe(false);
    expect((prompts.at(-1) as [string])[0]).toMatch(/^wire GitHub OAuth\n\n/);
  });

  // The from-task refresh is how a teammate's documentation policy reaches this machine
  // before its first launch; the launch then carries the policy in its system prompt.
  it("refreshes the documentation policy from the cloud and launches with it", async () => {
    const { sup, registry } = make();
    bind(registry);
    cloudProjects[0]!.docsRequired = true;
    cloudProjects[0]!.docsPolicy = { ...DEFAULT_DOCS_POLICY, plan: "required" };
    task({ assigneeId: USER, createdBy: USER });

    await sup.createSessionFromTask("task-1", USER);

    expect(registry.listProjects()[0]!.docsRequired).toBe(true);
    expect(registry.listProjects()[0]!.docsPolicy!.plan).toBe("required");
    expect(started.at(-1)).toMatchObject({ appendSystemPrompt: expect.stringContaining(docsPolicyAppend({ ...DEFAULT_DOCS_POLICY, plan: "required" })) });
  });
});

// docs/specs/2026-12-05-multi-repo-tasks.md: a card that names several repositories of its workspace.
describe("multi-repo cards", () => {
  const BE = "44444444-4444-4444-8444-444444444444";
  function bindBe(registry: RegistryService, opts: { path?: string; workspaceId?: string } = {}): void {
    registry.upsertProject({ id: BE, name: "local BE", localRepoPath: opts.path ?? "/tmp/be", carryFiles: [".env"], createdAt: NOW });
    cloudProjects.push({
      id: BE,
      name: "Platinum BE",
      carryFiles: [".env", ".env.test"],
      platform: "backend",
      envKeys: [],
      docFolders: [],
      docsRequired: false,
      docsPolicy: DEFAULT_DOCS_POLICY,
      defaultBranch: "dev",
      workspaceId: opts.workspaceId ?? "00000000-0000-4000-8000-000000000ws1",
      createdAt: NOW,
    });
  }

  it("puts a worktree of each repository side by side in one session folder and starts the agent there", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    bindBe(registry);
    // The card asks for no worktree, and the projects are not linked in any way: a multi-repo
    // card gets worktrees anyway, and one workspace is all the repositories need to share.
    task({ assigneeId: USER, createdBy: USER, worktree: false, linkedProjectIds: [BE] });

    await sup.createSessionFromTask("task-1", USER);

    expect(worktree.createBranchHere).not.toHaveBeenCalled();
    expect(worktree.addWorktree).toHaveBeenCalledTimes(2);
    const [own, be] = worktree.addWorktree.mock.calls as [string, string, string, string][];
    const row = registry.listSessions()[0]!;
    // Both repositories sit in /tmp, so the session folder is /tmp's own `.worktrees/<branch>`.
    const folder = `/tmp/.worktrees/${row.branch}`;
    expect(own).toEqual(["/tmp/proj", `${folder}/proj`, row.branch, "main"]);
    expect(be).toEqual(["/tmp/be", `${folder}/be`, row.branch, "dev"]);
    expect(row.worktree).toBe(true);
    expect(row.extraRepos).toEqual([{ projectId: BE, worktreePath: `${folder}/be`, baseBranch: "dev" }]);
    // The other project's local cache was refreshed from the cloud like the card's own.
    expect(registry.listProjects().find((p) => p.id === BE)).toMatchObject({ name: "Platinum BE", carryFiles: [".env", ".env.test"] });
    expect(started.at(-1)).toMatchObject({ cwd: folder, addDirs: [`${folder}/proj`, `${folder}/be`], appendSystemPrompt: expect.stringContaining("No repository is the main one") });
    const opening = prompts.at(-1)![0] as string;
    expect(opening).toContain(`Your working directory \`${folder}\` is the session folder`);
    expect(opening).toContain("**kermanych** (web front end): `proj/` — pull requests target `main`");
    expect(opening).toContain("**Platinum BE** (back end): `be/` — pull requests target `dev`");
  });

  // «Базова гілка» is one repository's: a card that still carries one (filed before it named a
  // second repository) forks every repository from that repository's own default branch.
  it("forks each repository from its own default branch, whatever base the card carries", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    bindBe(registry);
    task({ assigneeId: USER, branch: "release/1", linkedProjectIds: [BE] });

    await sup.createSessionFromTask("task-1", USER);

    const bases = (worktree.addWorktree.mock.calls as [string, string, string, string][]).map((c) => c[3]);
    expect(bases).toEqual(["main", "dev"]);
    expect(registry.listSessions()[0]!.baseBranch).toBe("main");
  });

  it("keeps the session folder under Kermanych's home, by workspace, when the repositories sit in different folders", async () => {
    vi.stubEnv("KERMANYCH_SKILLS_HOME", "/tmp/kmq-home");
    try {
      const { sup, registry, worktree } = make();
      bind(registry);
      // The local row knows its workspace, as the UI's project sync leaves it.
      registry.upsertProject({ id: PROJECT, name: "kermanych", localRepoPath: "/tmp/proj", workspaceId: "00000000-0000-4000-8000-000000000ws1", createdAt: NOW });
      bindBe(registry, { path: "/srv/code/be" });
      task({ assigneeId: USER, linkedProjectIds: [BE] });

      await sup.createSessionFromTask("task-1", USER);

      const [own, be] = worktree.addWorktree.mock.calls as [string, string, string, string][];
      const folder = `/tmp/kmq-home/multi-repo/00000000-0000-4000-8000-000000000ws1/.worktrees/${registry.listSessions()[0]!.branch}`;
      expect(own[1]).toBe(`${folder}/proj`);
      expect(be[1]).toBe(`${folder}/be`);
      expect(started.at(-1)).toMatchObject({ cwd: folder });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a project of another workspace, and one not bound here, before any git", async () => {
    const first = make();
    bind(first.registry);
    bindBe(first.registry, { workspaceId: "00000000-0000-4000-8000-000000000ws2" });
    task({ assigneeId: USER, linkedProjectIds: [BE] });
    await expect(first.sup.createSessionFromTask("task-1", USER)).rejects.toMatchObject({ code: "repo_other_workspace", params: { project: "Platinum BE" } });
    expect(first.worktree.addWorktree).not.toHaveBeenCalled();
    expect(first.registry.listSessions()).toHaveLength(0);
    // The claim went back: the card is launchable again.
    expect(cloudTasks.get("task-1")).toMatchObject({ status: "backlog" });

    cloudProjects.length = 0;
    const second = make();
    bind(second.registry);
    bindBe(second.registry, { path: "" });
    await expect(second.sup.createSessionFromTask("task-1", USER)).rejects.toMatchObject({ code: "repo_not_bound" });
    expect(second.worktree.addWorktree).not.toHaveBeenCalled();
  });

  it("rolls back both repositories when the second worktree cannot be made", async () => {
    const { sup, registry, worktree } = make();
    bind(registry);
    bindBe(registry);
    worktree.addWorktree.mockImplementation(async (repo: string) => {
      if (repo === "/tmp/be") throw new Error("git worktree add failed: branch exists");
    });
    task({ assigneeId: USER, linkedProjectIds: [BE] });

    await expect(sup.createSessionFromTask("task-1", USER)).rejects.toThrow("branch exists");
    expect(worktree.removeWorktree).toHaveBeenCalledWith("/tmp/proj", expect.any(String));
    expect(worktree.removeBranch).toHaveBeenCalledWith("/tmp/proj", expect.any(String));
    expect(registry.listSessions()).toHaveLength(0);
    expect(started).toHaveLength(0);
  });

  // Decision 8: «Додати репозиторій» to a session that rests between its agent's turns.
  describe("a repository added to a running session", () => {
    const ADMIN = "55555555-5555-4555-8555-555555555555";
    const WS = "00000000-0000-4000-8000-000000000ws1";
    const FOLDER = "/tmp/.worktrees/feature/add-repo";

    // A resting session with its saved conversation, as an api restart leaves it: of one
    // repository in its own worktree, or (`multi`) of two in their session folder.
    function seed(registry: RegistryService, multi = false): string {
      registry.upsertProject({ id: PROJECT, name: "FE", localRepoPath: "/tmp/proj", workspaceId: WS, platform: "web", createdAt: NOW });
      registry.upsertProject({ id: BE, name: "BE", localRepoPath: "/tmp/be", workspaceId: WS, defaultBranch: "dev", createdAt: NOW });
      registry.upsertProject({ id: ADMIN, name: "Admin", localRepoPath: "/srv/code/be", workspaceId: WS, createdAt: NOW });
      const s = registry.createSession({
        projectId: PROJECT, name: "task", task: "t", branch: "feature/add-repo", baseBranch: "main",
        worktreePath: multi ? `${FOLDER}/proj` : "/tmp/proj/.worktrees/feature/add-repo",
        ...(multi ? { extraRepos: [{ projectId: BE, worktreePath: `${FOLDER}/be`, baseBranch: "dev" }] } : {}),
      });
      registry.updateSession(s.id, { status: "done", taskId: "task-1", ompSessionFile: "/tmp/old.jsonl" });
      task({ assigneeId: USER });
      return s.id;
    }

    it("moves a single-repository session into a session folder and starts its agent there on a fork of the conversation", async () => {
      const { sup, registry, worktree } = make();
      const id = seed(registry);

      await sup.addSessionRepo(id, BE);

      expect(worktree.addWorktree).toHaveBeenCalledWith("/tmp/be", `${FOLDER}/be`, "feature/add-repo", "dev");
      expect(worktree.moveWorktree).toHaveBeenCalledWith("/tmp/proj", "/tmp/proj/.worktrees/feature/add-repo", `${FOLDER}/proj`);
      expect(registry.listSessions()[0]).toMatchObject({
        worktreePath: `${FOLDER}/proj`,
        extraRepos: [{ projectId: BE, worktreePath: `${FOLDER}/be`, baseBranch: "dev" }],
      });
      // The workspace's third repository stays what it was: a copy to read.
      expect(started.at(-1)).toMatchObject({ cwd: FOLDER, fork: "/tmp/old.jsonl", addDirs: [`${FOLDER}/proj`, `${FOLDER}/be`, "/srv/code/be/.worktrees/kermanych-read"] });
      const told = prompts.at(-1)![0] as string;
      expect(told).toContain("added the repository **BE**");
      expect(told).toContain("the worktree you worked in moved into it");
      // A relaunch of the card takes the same repositories.
      expect(cloudTasks.get("task-1")!.linkedProjectIds).toEqual([BE]);
    });

    it("gives a multi-repo session the new worktree in its folder, under a folder name of its own, and resumes its conversation", async () => {
      const { sup, registry, worktree } = make();
      const id = seed(registry, true);

      await sup.addSessionRepo(id, ADMIN);

      // Its checkout's folder is `be` too; with no default branch its base is the branch it is on.
      expect(worktree.addWorktree).toHaveBeenCalledWith("/srv/code/be", `${FOLDER}/be-2`, "feature/add-repo", "main");
      expect(worktree.moveWorktree).not.toHaveBeenCalled();
      expect(registry.listSessions()[0]!.extraRepos!.map((r) => r.worktreePath)).toEqual([`${FOLDER}/be`, `${FOLDER}/be-2`]);
      expect(started.at(-1)).toMatchObject({ cwd: FOLDER, addDirs: [`${FOLDER}/proj`, `${FOLDER}/be`, `${FOLDER}/be-2`] });
      expect(started.at(-1)).not.toHaveProperty("fork");
      expect(prompts.at(-1)![0]).not.toContain("moved into it");
      expect(cloudTasks.get("task-1")!.linkedProjectIds).toEqual([BE, ADMIN]);
    });

    it("refuses, before any git, a repository the task has, one of another workspace, one not bound here and one that has the branch", async () => {
      const { sup, registry, worktree } = make();
      const id = seed(registry, true);
      await expect(sup.addSessionRepo(id, BE)).rejects.toMatchObject({ code: "repo_already_added" });
      registry.upsertProject({ id: "66666666-6666-4666-8666-666666666666", name: "Elsewhere", localRepoPath: "/tmp/else", workspaceId: "00000000-0000-4000-8000-000000000ws2", createdAt: NOW });
      await expect(sup.addSessionRepo(id, "66666666-6666-4666-8666-666666666666")).rejects.toMatchObject({ code: "repo_other_workspace" });
      registry.upsertProject({ id: "77777777-7777-4777-8777-777777777777", name: "Unbound", workspaceId: WS, createdAt: NOW });
      await expect(sup.addSessionRepo(id, "77777777-7777-4777-8777-777777777777")).rejects.toMatchObject({ code: "repo_not_bound" });
      worktree.listBranches.mockResolvedValue(["feature/add-repo"]);
      await expect(sup.addSessionRepo(id, ADMIN)).rejects.toMatchObject({ code: "repo_branch_taken", params: { project: "Admin", branch: "feature/add-repo" } });

      expect(worktree.addWorktree).not.toHaveBeenCalled();
      expect(registry.listSessions()[0]!.extraRepos).toHaveLength(1);
    });

    it("leaves the session as it was when its worktree cannot be moved", async () => {
      const { sup, registry, worktree } = make();
      const id = seed(registry);
      worktree.moveWorktree.mockRejectedValueOnce(new Error("git worktree move failed: locked"));

      await expect(sup.addSessionRepo(id, BE)).rejects.toThrow("locked");

      expect(worktree.removeWorktree).toHaveBeenCalledWith("/tmp/be", `${FOLDER}/be`);
      expect(worktree.removeBranch).toHaveBeenCalledWith("/tmp/be", "feature/add-repo");
      const row = registry.listSessions()[0]!;
      expect(row).toMatchObject({ worktreePath: "/tmp/proj/.worktrees/feature/add-repo", status: "done", ompSessionFile: "/tmp/old.jsonl" });
      expect(row.extraRepos).toBeUndefined();
      expect(cloudTasks.get("task-1")!.linkedProjectIds).toBeUndefined();
      expect(started).toHaveLength(0);
    });

    it("refuses while the agent's turn runs", async () => {
      const { sup, registry } = make();
      bind(registry);
      bindBe(registry);
      task({ assigneeId: USER });
      const launched = await sup.createSessionFromTask("task-1", USER);
      await expect(sup.addSessionRepo(launched.id, BE)).rejects.toMatchObject({ code: "repo_add_busy" });
    });
  });

  // Decisions 10–12: the other repositories of the workspace, as read-only copies.
  describe("the rest of the workspace, for reading", () => {
    const WS = "00000000-0000-4000-8000-000000000ws1";
    const COPY = "/tmp/be/.worktrees/kermanych-read";

    // A card of one repository, in a workspace whose other repository is bound here too.
    function neighbour(registry: RegistryService): void {
      // The local rows carry their workspace, as the projects sync leaves them.
      bind(registry);
      registry.upsertProject({ id: PROJECT, name: "kermanych", workspaceId: WS, createdAt: NOW });
      cloudProjects[0]!.docsRequired = true;
      registry.upsertProject({ id: BE, name: "Platinum BE", localRepoPath: "/tmp/be", workspaceId: WS, platform: "backend", defaultBranch: "dev", createdAt: NOW });
      task({ assigneeId: USER });
    }

    it("gives a single-repository agent the neighbour's copy, names it in the system prompt and the log, and keeps the project's documentation policy", async () => {
      const { sup, registry, worktree } = make();
      neighbour(registry);

      const s = await sup.createSessionFromTask("task-1", USER);

      expect(worktree.readCopy).toHaveBeenCalledWith("/tmp/be", "dev");
      const opts = started[0] as { addDirs?: string[]; appendSystemPrompt: string };
      expect(opts.addDirs).toEqual([COPY]);
      expect(opts.appendSystemPrompt).toContain(`- **Platinum BE** (back end): \`${COPY}\` — \`dev\` at \`abc1234567\``);
      expect(opts.appendSystemPrompt).toContain("## Documentation policy (this project)");
      // The opening prompt is the task alone: a copy is not a repository of the task.
      expect(prompts[0]![0]).not.toContain("kermanych-read");
      expect(sup.getTranscript(s.id).find((e) => e.kind === "notice")).toMatchObject({ code: "read_repos", params: { repos: "Platinum BE (dev @ abc1234567)" } });
    });

    it("starts the agent without a copy that could not be made", async () => {
      const { sup, registry, worktree } = make();
      neighbour(registry);
      worktree.readCopy.mockRejectedValue(new Error("git worktree add failed"));

      await sup.createSessionFromTask("task-1", USER);

      expect(started).toHaveLength(1);
      expect(started[0]).toHaveProperty("addDirs", undefined);
      expect(started[0]).toMatchObject({ appendSystemPrompt: expect.not.stringContaining("read-only copy") });
    });

    it("gives none to a repository the task works in", async () => {
      const { sup, registry, worktree } = make();
      bind(registry);
      bindBe(registry);
      task({ assigneeId: USER, linkedProjectIds: [BE] });

      await sup.createSessionFromTask("task-1", USER);

      expect(worktree.readCopy).not.toHaveBeenCalled();
    });
  });

  // Decision 14: a card filed from a document with «Задача →» knows where it came from.
  describe("a card filed from a document", () => {
    const WS = "00000000-0000-4000-8000-000000000ws1";
    const source = { projectId: BE, branch: "feature/orders", doc: "docs/handoffs/orders.md", sha: "abc1234" };

    function filed(registry: RegistryService): void {
      bind(registry);
      registry.upsertProject({ id: PROJECT, name: "kermanych", workspaceId: WS, createdAt: NOW });
      registry.upsertProject({ id: BE, name: "Platinum BE", localRepoPath: "/tmp/be", workspaceId: WS, platform: "backend", defaultBranch: "dev", createdAt: NOW });
      task({ assigneeId: USER, description: "the handoff text", source: [source] });
    }

    it("asks origin for the source branch and ends the opening prompt with where to read the document in the read-only copy", async () => {
      const { sup, registry, worktree } = make();
      filed(registry);

      await sup.createSessionFromTask("task-1", USER);

      expect(worktree.fetchBranch).toHaveBeenCalledWith("/tmp/be", "feature/orders");
      const opening = prompts[0]![0] as string;
      expect(opening).toContain("the handoff text");
      expect(opening).toContain("of the project **Platinum BE**, written on the branch `feature/orders` (commit `abc1234`)");
      expect(opening).toContain("`git -C /tmp/be/.worktrees/kermanych-read show origin/feature/orders:docs/handoffs/orders.md`");
    });

    it("says the branch was merged or deleted when origin no longer has it", async () => {
      const { sup, registry, worktree } = make();
      filed(registry);
      worktree.fetchBranch.mockResolvedValue("absent");

      await sup.createSessionFromTask("task-1", USER);

      expect(prompts[0]![0]).toContain("no longer on origin: it was merged or deleted");
    });

    it("launches a card whose source project is not on this machine, and says so", async () => {
      const { sup, registry, worktree } = make();
      bind(registry);
      task({ assigneeId: USER, description: "the handoff text", source: [source] });

      await sup.createSessionFromTask("task-1", USER);

      expect(worktree.fetchBranch).not.toHaveBeenCalled();
      expect(prompts[0]![0]).toContain("That repository is not on this machine");
    });
  });
});
