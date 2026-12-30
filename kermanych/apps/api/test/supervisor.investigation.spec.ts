// apps/api/test/supervisor.investigation.spec.ts
// «Розслідування» (docs/specs/2026-12-14-investigation-card.md): a card marked
// `tasks.kind = 'investigation'` launches read-only in the project's checkout behind an access
// gate over its MCP servers, finishes without git, and «Виправити» promotes the same row.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CloudProject, Task } from "@kermanych/cloud";
import { DEFAULT_DOCS_POLICY, INVESTIGATION_FINDING_ASK, type McpCheckResult } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { SkillsService } from "../src/skills/skills.service";
import type { McpService } from "../src/mcp/mcp.service";
import type { NativeSessionService } from "../src/native/native-session.service";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";

type SpawnOpts = { cwd: string; fork?: string; tools?: string[]; appendSystemPrompt?: string };
const started: SpawnOpts[] = [];
const prompts: string[] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    constructor(opts: SpawnOpts) {
      started.push(opts);
    }
    onEvent() {}
    onExit() {}
    async start() {}
    async getState() {
      return { sessionId: "omp", sessionFile: "/tmp/inv.jsonl" };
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
    prompt(text: string) {
      prompts.push(text);
    }
    followUp() {}
    steer() {}
  }
  return { RpcSession: FakeRpc };
});

const cloudTasks = new Map<string, Task>();
const cloudProjects: CloudProject[] = [];
const patches: { taskId: string; patch: Partial<Task> }[] = [];
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_client: unknown, taskId: string) => cloudTasks.get(taskId),
  claimTaskForLaunch: async (_client: unknown, taskId: string, userId: string) => {
    const t = cloudTasks.get(taskId);
    if (!t) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cloudTasks.set(taskId, next);
    return next;
  },
  releaseLaunchClaim: async () => {},
  patchTask: async (_client: unknown, taskId: string, patch: Partial<Task>) => {
    patches.push({ taskId, patch });
    const t = cloudTasks.get(taskId);
    if (!t) throw new Error("task not found");
    // `kind: ""` clears the column, as packages/cloud's patch mapping does.
    const next = { ...t, ...patch };
    if (patch.kind === "") delete next.kind;
    cloudTasks.set(taskId, next);
  },
  listProjects: async () => cloudProjects,
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { stubSkills } from "./skills-stub";

const USER = "11111111-1111-1111-1111-111111111111";
const PROJECT = "33333333-3333-3333-3333-333333333333";
const NOW = "2026-12-14T10:00:00.000Z";
const RESEARCH_TOOLS = ["read", "grep", "glob", "web_search"];

const ok = (tools: string[]): McpCheckResult => ({ ok: true, tools: tools.map((name) => ({ name, description: "" })), ms: 1 });
const bad = (error: string): McpCheckResult => ({ ok: false, error, stderr: [], ms: 1 });

function make(checks: Record<string, McpCheckResult>, servers = Object.keys(checks), withNative = false) {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    addWorktree: vi.fn().mockResolvedValue(undefined),
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    removeBranch: vi.fn().mockResolvedValue(undefined),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    checkout: vi.fn().mockResolvedValue(undefined),
    commitAll: vi.fn().mockResolvedValue(undefined),
    // The checkout sits on a feature branch: an investigation must neither mind nor touch it.
    currentBranch: vi.fn().mockResolvedValue("feature/x"),
    forkStart: vi.fn(async (_repo: string, base: string) => ({ ref: base, stale: false })),
    hasUncommitted: vi.fn().mockResolvedValue(true),
    uncommittedFiles: vi.fn().mockResolvedValue(["wip.ts"]),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    listBranches: vi.fn().mockResolvedValue([]),
    checkoutState: vi.fn().mockResolvedValue({ branch: "feature/x", sha: "abc1234", base: "dev", ref: "origin/dev", behind: 16, ahead: 0 }),
  };
  const auth = { current: () => ({ userId: USER, accessToken: "t" }), cloudClient: () => ({}) } as unknown as AuthService;
  // Each agent's block names the extra skills its launch asked for, so a test can see them.
  const skills = Object.assign(stubSkills(), {
    assignedFor: async (_scope: unknown, _agent: string, _cwd: string, extra: readonly string[] = []) => ({ block: extra.length ? `\n\n<skill ${extra.join(",")}>` : "", view: [], missing: [] }),
  }) as unknown as SkillsService;
  const models = { validModel: async (w: string | undefined) => w } as unknown as ModelsService;
  const gated: string[][] = [];
  const mcp = {
    rootServerNames: async () => servers,
    gate: async (_projectId: string, names: readonly string[]) => {
      gated.push([...names]);
      return Object.fromEntries(names.map((n) => [n, checks[n]!]));
    },
  } as unknown as McpService;
  const none = undefined;
  // A native service only so a native launch gets as far as the investigation's own refusal.
  const native = withNative ? ({ events$: { subscribe: () => {} }, usePrLookup: () => {} } as unknown as NativeSessionService) : none;
  const sup = new SupervisorService(
    registry, worktree as unknown as WorktreeService, auth, skills, models,
    native, none, none, none, none, none, none, none, none, none, none, none, none, mcp,
  );
  // The local row caches the cloud project's default branch, as every online launch leaves it.
  registry.upsertProject({ id: PROJECT, name: "Platinum OS - BE", localRepoPath: "/tmp/proj", carryFiles: [".env"], platform: "backend", defaultBranch: "dev", createdAt: NOW });
  cloudProjects.push({
    id: PROJECT, name: "Platinum OS - BE", carryFiles: [".env"], platform: "backend", envKeys: [], docFolders: [],
    docsRequired: false, docsPolicy: DEFAULT_DOCS_POLICY, defaultBranch: "dev", createdAt: NOW,
  });
  return { sup, registry, worktree, gated };
}

function card(over: Partial<Task> = {}): Task {
  const t: Task = {
    id: "task-1", projectId: PROJECT, title: "Ордер 51234 з ретерном", description: "Чому ордер 51234 повернувся з ретерном?",
    status: "backlog", createdBy: USER, createdAt: NOW, updatedAt: NOW, worktree: true, hidden: false,
    deepAnalysis: false, marketer: false, autoRun: false, kind: "investigation", ...over,
  } as Task;
  cloudTasks.set(t.id, t);
  return t;
}

// An investigation that already answered: a row with its conversation file and no live child.
function answered(registry: RegistryService) {
  card({ status: "done", assigneeId: USER });
  return registry.createSession({
    projectId: PROJECT, taskId: "task-1", name: "Ордер 51234 з ретерном", task: "Чому ордер 51234 повернувся з ретерном?",
    worktreePath: "", branch: "", worktree: false, kind: "agent", runtime: "omp", status: "done",
    ompSessionFile: "/tmp/inv.jsonl", investigation: true,
  });
}

beforeEach(() => {
  started.length = 0;
  prompts.length = 0;
  patches.length = 0;
  cloudTasks.clear();
  cloudProjects.length = 0;
});

describe("launching a «Розслідування» card", () => {
  it("reads the checkout as it is: no worktree, no branch, the research tools, the investigator's opening", async () => {
    const { sup, registry, worktree, gated } = make({ "dev-db": ok(["query"]), cloudwatch: ok(["execute_log_insights_query"]), "nestjs-docs": ok([]) });
    card();

    const session = await sup.createSessionFromTask("task-1", USER, undefined, undefined, ["dev-db", "cloudwatch"]);

    expect(gated).toEqual([["dev-db", "cloudwatch"]]);
    const row = registry.listSessions().find((s) => s.id === session.id)!;
    expect(row).toMatchObject({ investigation: true, worktree: false, branch: "", kind: "agent", taskId: "task-1" });
    expect(row.baseBranch ?? undefined).toBeUndefined();
    expect(worktree.addWorktree).not.toHaveBeenCalled();
    expect(worktree.createBranchHere).not.toHaveBeenCalled();
    // A dirty checkout on a feature branch does not refuse it: none of the in-place guards apply.
    expect(started.at(-1)).toMatchObject({ cwd: "/tmp/proj", tools: RESEARCH_TOOLS });
    expect(started.at(-1)!.appendSystemPrompt).toContain("«Розслідування»");
    const opening = prompts.at(-1)!;
    expect(opening).toContain("«Розслідувач»");
    expect(opening).toContain("- `dev-db`: query");
    expect(opening).toContain("- `cloudwatch`: execute_log_insights_query");
    expect(opening).not.toContain("nestjs-docs");
    expect(opening).toContain("16 commit(s) behind `origin/dev`");
    expect(opening).toContain("<skill investigation>");
    expect(opening).toContain("Чому ордер 51234 повернувся з ретерном?");
    // It commits nothing, so neither the co-author trailer nor the doc-maintain line rides along.
    expect(opening).not.toContain("Co-Authored-By");
    // A log rebuilt from what the model received shows the live row, not the investigator's opening.
    const live = sup.getTranscript(session.id).find((e) => e.kind === "user_text");
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text: opening }] }]).entries[0];
    expect(live).toMatchObject({ kind: "user_text", text: "Чому ордер 51234 повернувся з ретерном?" });
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "Чому ордер 51234 повернувся з ретерном?" });
    expect(cloudTasks.get("task-1")).toMatchObject({ status: "queued", assigneeId: USER });
  });

  it("gates every server of the repository when the request names none", async () => {
    const { sup, gated } = make({ "dev-db": ok([]), cloudwatch: ok([]) });
    card();

    await sup.createSessionFromTask("task-1", USER);

    expect(gated).toEqual([["dev-db", "cloudwatch"]]);
  });

  it("refuses, before the claim, when a ticked server does not answer", async () => {
    const { sup, registry } = make({ "dev-db": ok([]), cloudwatch: bad("не задано: CLOUDWATCH_AWS_ACCESS_KEY_ID") });
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, undefined, ["dev-db", "cloudwatch"])).rejects.toMatchObject({
      code: "investigation_access",
      params: { servers: "cloudwatch: не задано: CLOUDWATCH_AWS_ACCESS_KEY_ID" },
    });
    expect(registry.listSessions()).toHaveLength(0);
    expect(started).toHaveLength(0);
    expect(cloudTasks.get("task-1")?.status).toBe("backlog");
  });

  it("names a server waiting for an OAuth sign-in apart, for the UI to word", async () => {
    const { sup } = make({ "dev-db": { ok: false, error: "401", auth: true, stderr: [], ms: 1 } as McpCheckResult, cloudwatch: bad("HTTP 500") });
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, undefined, ["dev-db", "cloudwatch"])).rejects.toMatchObject({
      code: "investigation_access",
      params: { servers: "cloudwatch: HTTP 500", oauth: "dev-db" },
    });
  });

  it("names a server whose token was rejected apart from the sign-ins, with the variable to replace", async () => {
    const rejected = (token: { var?: string }): McpCheckResult => ({ ok: false, error: "HTTP 401: Invalid access token", token, stderr: [], ms: 1 });
    const { sup } = make({ supabase: rejected({ var: "SUPABASE_MCP_TOKEN" }), linear: rejected({}), cloudwatch: bad("HTTP 500") });
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, undefined, ["supabase", "linear", "cloudwatch"])).rejects.toMatchObject({
      code: "investigation_access",
      message: expect.stringContaining("supabase: сервер відхилив токен із SUPABASE_MCP_TOKEN"),
      params: { servers: "cloudwatch: HTTP 500", tokens: "supabase=SUPABASE_MCP_TOKEN, linear=" },
    });
  });

  it("starts with an unticked broken server", async () => {
    const { sup } = make({ "dev-db": ok([]), cloudwatch: bad("HTTP 500") });
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, undefined, ["dev-db"])).resolves.toMatchObject({ investigation: true });
  });

  it("refuses a repository without MCP servers, and an empty selection", async () => {
    const empty = make({}, []);
    card();
    await expect(empty.sup.createSessionFromTask("task-1", USER)).rejects.toMatchObject({ code: "investigation_no_servers" });

    cloudProjects.length = 0;
    const some = make({ "dev-db": ok([]) });
    await expect(some.sup.createSessionFromTask("task-1", USER, undefined, undefined, [])).rejects.toMatchObject({ code: "investigation_no_servers" });
  });

  it("refuses a native harness", async () => {
    const { sup } = make({ "dev-db": ok([]) }, ["dev-db"], true);
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, "claude")).rejects.toMatchObject({ code: "investigation_native" });
  });
});

describe("an investigation after its launch", () => {
  it("wakes in the checkout with the research tools, whatever branch the checkout is on", async () => {
    const { sup, registry } = make({ "dev-db": ok([]) });
    const row = answered(registry);

    await sup.resume(row.id);

    expect(started.at(-1)).toMatchObject({ cwd: "/tmp/proj", tools: RESEARCH_TOOLS });
  });

  it("finishes without git: no commit, no checkout, the row at merged", async () => {
    const { sup, registry, worktree } = make({ "dev-db": ok([]) });
    const row = answered(registry);

    await expect(sup.finishSession(row.id)).resolves.toEqual({ finished: true, branch: "" });

    expect(worktree.commitAll).not.toHaveBeenCalled();
    expect(worktree.checkout).not.toHaveBeenCalled();
    expect(registry.listSessions().find((s) => s.id === row.id)?.status).toBe("merged");
  });

  it("«Знахідка» asks the agent to file the conclusion", async () => {
    const { sup, registry } = make({ "dev-db": ok([]) });
    const row = answered(registry);

    await sup.fileInvestigationFinding(row.id);

    expect(prompts.at(-1)).toContain(INVESTIGATION_FINDING_ASK);
  });

  it("«Виправити» turns the same row into an agent on a fix branch and clears the card's mode", async () => {
    const { sup, registry, worktree } = make({ "dev-db": ok([]) });
    const row = answered(registry);

    const fixed = await sup.fixInvestigation(row.id);

    expect(fixed.id).toBe(row.id);
    const now = registry.listSessions().find((s) => s.id === row.id)!;
    expect(now.investigation).toBeUndefined();
    expect(now).toMatchObject({ worktree: true, prefix: "fix", baseBranch: "dev" });
    expect(now.branch).toMatch(/^fix\//);
    expect(worktree.addWorktree).toHaveBeenCalledOnce();
    expect(started.at(-1)).toMatchObject({ fork: "/tmp/inv.jsonl" });
    expect(started.at(-1)!.tools).toBeUndefined();
    expect(cloudTasks.get("task-1")?.kind).toBeUndefined();
  });

  it("«Виправити» puts the row and the card back when the launch fails", async () => {
    const { sup, registry, worktree } = make({ "dev-db": ok([]) });
    const row = answered(registry);
    worktree.addWorktree.mockRejectedValueOnce(new Error("disk full"));

    await expect(sup.fixInvestigation(row.id)).rejects.toThrow("disk full");

    expect(registry.listSessions().find((s) => s.id === row.id)).toMatchObject({ investigation: true, worktree: false, branch: "", status: "done" });
    expect(cloudTasks.get("task-1")?.kind).toBe("investigation");
  });
});
