// apps/api/test/supervisor.feature-port.spec.ts
// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): a card marked
// `tasks.kind = 'feature-port'` launches read-only in the project's checkout, the agent hands its
// guide over with `submit_port_guide`, Kermanych stores each version with a word check and a model
// review, «Попросити прибрати» asks for a new version, and finishing touches no git.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import type { CloudProject, Task } from "@kermanych/cloud";
import { DEFAULT_DOCS_POLICY, PORT_GUIDE_MAX, type PortGuideVersion } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { SkillsService } from "../src/skills/skills.service";
import type { NativeSessionService } from "../src/native/native-session.service";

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
      return { sessionId: "omp", sessionFile: "/tmp/port.jsonl" };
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
  patchTask: async () => {},
  listProjects: async () => cloudProjects,
  listWorkspaces: async () => [{ id: "ws-1", name: "FaynoSoft" }],
  listMembers: async () => [{ workspaceId: "ws-1", userId: "u", role: "owner", addedAt: "", profile: { id: "u", displayName: "Oleksii Motornyi", githubUsername: "oleksiyukraine" } }],
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { PortGuideService } from "../src/port-guide/port-guide.service";
import { callPortGuideTool } from "../src/port-guide/port-guide-tools";
import { stubSkills } from "./skills-stub";

const USER = "11111111-1111-1111-1111-111111111111";
const PROJECT = "33333333-3333-3333-3333-333333333333";
const NOW = "2026-12-15T10:00:00.000Z";
const RESEARCH_TOOLS = ["read", "grep", "glob", "web_search"];

let repo = "";
beforeEach(async () => {
  started.length = 0;
  prompts.length = 0;
  cloudTasks.clear();
  cloudProjects.length = 0;
  repo = await mkdtemp(join(tmpdir(), "fs-back-end-"));
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "@grano/back-end", homepage: "https://grano.farm" }));
  await writeFile(join(repo, ".env"), "API_URL=https://api.granofarm.io/v1\nOPENAI_URL=https://api.openai.com\n");
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

function make(opts: { native?: boolean; review?: (prompt: string) => Promise<string> } = {}) {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    addWorktree: vi.fn().mockResolvedValue(undefined),
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    removeBranch: vi.fn().mockResolvedValue(undefined),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    checkout: vi.fn().mockResolvedValue(undefined),
    commitAll: vi.fn().mockResolvedValue(undefined),
    currentBranch: vi.fn().mockResolvedValue("feature/x"),
    forkStart: vi.fn(async (_repo: string, base: string) => ({ ref: base, stale: false })),
    hasUncommitted: vi.fn().mockResolvedValue(true),
    uncommittedFiles: vi.fn().mockResolvedValue(["wip.ts"]),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    listBranches: vi.fn().mockResolvedValue([]),
    checkoutState: vi.fn().mockResolvedValue({ branch: "dev", sha: "abc1234", base: "dev", ref: "origin/dev", behind: 2, ahead: 0 }),
    originUrl: vi.fn().mockResolvedValue("git@github.com:faynosoftua/fs-back-end.git"),
  };
  const auth = { current: () => ({ userId: USER, accessToken: "t" }), cloudClient: () => ({}) } as unknown as AuthService;
  const skills = Object.assign(stubSkills(), {
    assignedFor: async (_scope: unknown, _agent: string, _cwd: string, extra: readonly string[] = []) => ({ block: extra.length ? `\n\n<skill ${extra.join(",")}>` : "", view: [], missing: [] }),
  }) as unknown as SkillsService;
  const models = { validModel: async (w: string | undefined) => w } as unknown as ModelsService;
  const guides = new PortGuideService(registry, worktree as unknown as WorktreeService, auth);
  const reviewed: string[] = [];
  guides.review = async (prompt) => {
    reviewed.push(prompt);
    return opts.review ? opts.review(prompt) : '{"notes":[]}';
  };
  const changes: PortGuideVersion[] = [];
  guides.changes$.subscribe(({ guide }) => changes.push(guide));
  const none = undefined;
  const native = opts.native ? ({ events$: { subscribe: () => {} }, usePrLookup: () => {} } as unknown as NativeSessionService) : none;
  const sup = new SupervisorService(
    registry, worktree as unknown as WorktreeService, auth, skills, models,
    native, none, none, none, none, none, none, none, none, none, none, none, none, none, guides,
  );
  registry.upsertProject({ id: PROJECT, name: "[FS]BE", localRepoPath: repo, carryFiles: [".env"], platform: "backend", defaultBranch: "dev", workspaceId: "ws-1", createdAt: NOW });
  cloudProjects.push({
    id: PROJECT, name: "[FS]BE", carryFiles: [".env"], platform: "backend", envKeys: [], docFolders: [], workspaceId: "ws-1",
    docsRequired: false, docsPolicy: DEFAULT_DOCS_POLICY, defaultBranch: "dev", createdAt: NOW,
  });
  return { sup, registry, worktree, guides, reviewed, changes };
}

function card(over: Partial<Task> = {}): Task {
  const t = {
    id: "task-1", projectId: PROJECT, title: "ШІ-асистент", description: "Перенеси ШІ-асистента в проєкт на NestJS + Next.js.",
    status: "backlog", createdBy: USER, createdAt: NOW, updatedAt: NOW, worktree: true, hidden: false,
    deepAnalysis: true, marketer: false, autoRun: false, kind: "feature-port", ...over,
  } as Task;
  cloudTasks.set(t.id, t);
  return t;
}

function answered(registry: RegistryService) {
  card({ status: "done", assigneeId: USER });
  return registry.createSession({
    projectId: PROJECT, taskId: "task-1", name: "ШІ-асистент", task: "Перенеси ШІ-асистента.",
    worktreePath: "", branch: "", worktree: false, kind: "agent", runtime: "omp", status: "done",
    ompSessionFile: "/tmp/port.jsonl", featurePort: true,
  });
}

// The review runs after the tool answers; a turn of the event loop lets the stubbed one land.
const settle = () => sleep(0);

describe("launching a «Перенесення фічі» card", () => {
  it("reads the checkout as it is with the research tools and opens with the port-guide instruction", async () => {
    const { sup, registry, worktree } = make();
    card();

    const session = await sup.createSessionFromTask("task-1", USER);

    const row = registry.listSessions().find((s) => s.id === session.id)!;
    expect(row).toMatchObject({ featurePort: true, worktree: false, branch: "", kind: "agent", taskId: "task-1" });
    // The card's stale «Глибокий аналіз» does not ride along: the mode excludes it.
    expect(row.deepAnalysis).toBeUndefined();
    expect(worktree.addWorktree).not.toHaveBeenCalled();
    expect(worktree.createBranchHere).not.toHaveBeenCalled();
    expect(started.at(-1)).toMatchObject({ cwd: repo, tools: RESEARCH_TOOLS });
    expect(started.at(-1)!.appendSystemPrompt).toContain("«Перенесення фічі»");
    expect(started.at(-1)!.appendSystemPrompt).toContain("`submit_port_guide`");
    const opening = prompts.at(-1)!;
    expect(opening).toContain("You are «Перенесення фічі»");
    expect(opening).toContain("2 commit(s) behind `origin/dev`");
    expect(opening).toContain("<skill feature-port-guide>");
    expect(opening).toContain("Перенеси ШІ-асистента в проєкт на NestJS + Next.js.");
    expect(opening).not.toContain("Co-Authored-By");
  });

  it("refuses a native harness before the claim", async () => {
    const { sup, registry } = make({ native: true });
    card();

    await expect(sup.createSessionFromTask("task-1", USER, undefined, "claude")).rejects.toMatchObject({ code: "feature_port_native" });
    expect(registry.listSessions()).toHaveLength(0);
    expect(cloudTasks.get("task-1")?.status).toBe("backlog");
  });

  it("wakes with the research tools and finishes without git", async () => {
    const { sup, registry, worktree } = make();
    const row = answered(registry);

    await sup.resume(row.id);
    expect(started.at(-1)).toMatchObject({ cwd: repo, tools: RESEARCH_TOOLS });

    await expect(sup.finishSession(row.id)).resolves.toEqual({ finished: true, branch: "" });
    expect(worktree.commitAll).not.toHaveBeenCalled();
    expect(worktree.checkout).not.toHaveBeenCalled();
    expect(registry.listSessions().find((s) => s.id === row.id)?.status).toBe("merged");
  });
});

describe("the guide's versions and checks", () => {
  it("stores each version with the workspace's names it holds, and the review's verbatim notes", async () => {
    const { registry, guides, reviewed, changes } = make({
      review: async () => '{"notes":[{"quote":"«Ситна тарель»","why":"a client"},{"quote":"invented","why":"x"}]}',
    });
    const row = answered(registry);
    const text = "# Інструкція: асистент\n\n## Бекенд\nЯк у fs-back-end від FaynoSoft, домен api.granofarm.io; запит до api.openai.com.\n\n## Клієнт\n«Ситна тарель» просила це.";

    const answer = await callPortGuideTool(guides, row.id, { markdown: text });
    await settle();

    expect(answer.isError).toBeUndefined();
    expect(answer.content[0]!.text).toContain("Version 1 handed over («Інструкція: асистент»)");
    expect(answer.content[0]!.text).toContain("«fs-back-end» ×1");
    const [v1] = guides.list(row.id);
    expect(v1!.hits.map((h) => h.term).sort()).toEqual(["FaynoSoft", "api.granofarm.io", "fs-back-end"]);
    expect(v1!.hits.find((h) => h.term === "fs-back-end")).toMatchObject({ source: "remote", headings: ["Бекенд"] });
    expect(v1!.review).toEqual({ state: "done", notes: [{ quote: "«Ситна тарель»", why: "a client" }] });
    // The reviewer is told the names already checked, so it looks for the rest.
    expect(reviewed[0]).toContain("- FaynoSoft");
    expect(changes.map((g) => g.review.state)).toEqual(["running", "done"]);

    await callPortGuideTool(guides, row.id, { markdown: "# Інструкція: асистент\n\nЧисто." });
    await settle();
    expect(guides.list(row.id).map((g) => [g.version, g.hits.length])).toEqual([[1, 3], [2, 0]]);
  });

  it("keeps a failed review apart from the word check, and «Ще раз» runs it again", async () => {
    let fail = true;
    const { registry, guides } = make({ review: async () => (fail ? "no json here" : '{"notes":[]}') });
    const row = answered(registry);
    await callPortGuideTool(guides, row.id, { markdown: "# Гайд\nfs-back-end" });
    await settle();
    expect(guides.list(row.id)[0]).toMatchObject({ review: { state: "failed" }, hits: [{ term: "fs-back-end" }] });

    fail = false;
    await expect(guides.rereview(row.id, 1)).resolves.toMatchObject({ review: { state: "running" } });
    await settle();
    expect(guides.list(row.id)[0]!.review).toEqual({ state: "done", notes: [] });
  });

  it("refuses an empty, an oversized, and another kind of session's guide", async () => {
    const { registry, guides } = make();
    const row = answered(registry);
    const plain = registry.createSession({ projectId: PROJECT, name: "x", task: "x", worktreePath: "", branch: "b", worktree: false, kind: "agent", runtime: "omp", status: "done" });

    expect((await callPortGuideTool(guides, row.id, { markdown: "  " })).isError).toBe(true);
    expect((await callPortGuideTool(guides, row.id, { markdown: "x".repeat(PORT_GUIDE_MAX + 1) })).isError).toBe(true);
    expect(await callPortGuideTool(guides, plain.id, { markdown: "# x" })).toMatchObject({ isError: true });
    expect(guides.list(row.id)).toEqual([]);
  });

  it("«Попросити прибрати» sends the agent the hits and notes of that version", async () => {
    const { sup, registry, guides } = make({ review: async () => '{"notes":[{"quote":"Ситна","why":"a client"}]}' });
    const row = answered(registry);
    await callPortGuideTool(guides, row.id, { markdown: "# Гайд\nЯк у fs-back-end для Ситна." });
    await settle();

    await sup.askPortGuideFix(row.id, 1);

    const ask = prompts.at(-1)!;
    expect(ask).toContain("guide version 1");
    expect(ask).toContain("- «fs-back-end» ×1");
    expect(ask).toContain("- «Ситна» — a client");
    await expect(sup.askPortGuideFix(row.id, 7)).rejects.toThrow("no such guide version");
  });

  it("the versions go with their session", async () => {
    const { registry, guides } = make();
    const row = answered(registry);
    await callPortGuideTool(guides, row.id, { markdown: "# Гайд" });
    await settle();

    registry.removeSession(row.id);

    expect(guides.list(row.id)).toEqual([]);
  });
});
