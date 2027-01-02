// apps/api/test/project-worktree-setup.spec.ts
// Worktree setup per project (docs/specs/2026-12-03-project-worktree-setup.md): the base branch's
// file as Settings reads it, the setup card's launch and opening prompt, and the self-install the
// managed stream records.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcEvent } from "@kermanych/core";
import type { CloudProject, Task } from "@kermanych/cloud";
import type { AuthService } from "../src/auth/auth.service";
import type { SkillsService } from "../src/skills/skills.service";
import type { ModelsService } from "../src/models/models.service";

type FakeChild = { prompts: string[]; emit: (e: RpcEvent) => void };
const instances: FakeChild[] = [];

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor() {
      instances.push(this as unknown as FakeChild);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: (code: number | null, reason: string) => void) {
      this.exit = cb;
    }
    async start() {}
    async getState() {
      return { isStreaming: false };
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async setThinkingLevel() {}
    async stop() {
      this.alive = false;
      this.exit(0, "stopped");
    }
    isAlive() {
      return this.alive;
    }
    prompt(text: string) {
      this.prompts.push(text);
    }
    followUp(text: string) {
      this.prompts.push(text);
    }
    steer(text: string) {
      this.prompts.push(text);
    }
  }
  return { RpcSession: FakeRpc };
});

// The cloud, wholesale: the cards live in this map.
const cards = new Map<string, Task>();
let cloudDown = false;
let nextId = 1;
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_c: unknown, id: string) => cards.get(id),
  claimTaskForLaunch: async (_c: unknown, id: string, userId: string, from: Task["status"]) => {
    const t = cards.get(id);
    if (!t || t.status !== from) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cards.set(id, next);
    return next;
  },
  releaseLaunchClaim: async (_c: unknown, id: string, prev: { status: Task["status"] }) => {
    const t = cards.get(id);
    if (t) cards.set(id, { ...t, status: prev.status });
  },
  listProjects: async (): Promise<CloudProject[]> => [],
  createTask: async (_c: unknown, input: Partial<Task> & { projectId: string; title: string }) => {
    const t = { worktree: true, hidden: false, deepAnalysis: false, marketer: false, autoRun: false, ...input, id: `card-${nextId++}`, status: "backlog", createdAt: "", updatedAt: "" } as Task;
    cards.set(t.id, t);
    return t;
  },
  discardTask: async (_c: unknown, id: string) => {
    cards.delete(id);
  },
  findOpenTaskOfKind: async (_c: unknown, projectId: string, kind: string) => {
    if (cloudDown) throw new Error("fetch failed");
    return [...cards.values()].reverse().find((t) => t.projectId === projectId && t.kind === kind && t.status !== "merged" && t.status !== "stopped");
  },
}));

import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { projectWorktreeConfigPrompt } from "../src/worktree/worktree-prompt";
import { recordSelfInstall } from "../src/worktree/self-install";
import { stubSkills } from "./skills-stub";

const USER = "11111111-1111-1111-1111-111111111111";
const signedIn = { current: () => ({ userId: USER, accessToken: "t" }), cloudClient: () => ({}) } as unknown as AuthService;
const skills = { ...stubSkills(), assignedForNames: async (_scope: unknown, names: string[]) => ({ block: `\n\n[skill ${names.join(",")}]`, missing: [] }) } as unknown as SkillsService;
const PREVIEW = { setup: "npm ci --no-audit --no-fund && npm run build", services: [{ name: "web", command: "npm run dev", open: true }] };

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

function commitFiles(dir: string, files: Record<string, unknown>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "files");
}

let tmp: string;
let origin: string;
let seed: string;
let repo: string;
let registry: RegistryService;
let sup: SupervisorService;

beforeEach(() => {
  instances.length = 0;
  cards.clear();
  cloudDown = false;
  tmp = mkdtempSync(join(tmpdir(), "kermanych-pwt-"));
  origin = join(tmp, "origin.git");
  seed = join(tmp, "seed");
  repo = join(tmp, "repo");
  git(tmp, "init", "-q", "--bare", "-b", "dev", origin);
  git(tmp, "clone", "-q", origin, seed);
  commitFiles(seed, { "README.md": "x\n" });
  git(seed, "push", "-q", "origin", "HEAD:dev");
  git(tmp, "clone", "-q", "-b", "dev", origin, repo);
  registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "FE", localRepoPath: repo, defaultBranch: "dev" });
  sup = new SupervisorService(registry, new WorktreeService(), signedIn, skills, { validModel: async (m?: string) => m } as unknown as ModelsService);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("the project's worktree setup in Settings", () => {
  it("reads the file and the preview's `setup` from origin after a fetch, not from the checkout", async () => {
    // Local `dev` holds origin's: a worktree would fork from it, so that is what is read.
    expect(await sup.projectWorktreeSetup("p1")).toMatchObject({ base: "dev", ref: "dev", stale: false, config: { kind: "missing" }, cloud: true });

    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci", timeoutMinutes: 5 }, ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    const got = await sup.projectWorktreeSetup("p1");
    expect(got.ref).toBe("origin/dev");
    expect(got.config).toEqual({ kind: "ok", setup: "npm ci", timeoutMinutes: 5 });
    expect(got.previewSetup).toBe(PREVIEW.setup);
    expect(git(repo, "ls-files", ".kermanych")).toBe(""); // the checkout itself never moved
  });

  it("names an invalid file's field, and falls back to the last fetch when origin cannot be asked", async () => {
    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci", timeoutMinutes: 99 } });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    expect((await sup.projectWorktreeSetup("p1")).config).toMatchObject({ kind: "invalid", error: expect.stringContaining("timeoutMinutes") });

    git(repo, "remote", "set-url", "origin", join(tmp, "gone.git"));
    cloudDown = true;
    const got = await sup.projectWorktreeSetup("p1");
    expect(got).toMatchObject({ stale: true, ref: "origin/dev", config: { kind: "invalid" }, cloud: false });
    expect(got.card).toBeUndefined();
  });
});

describe("«Налаштувати» for the project", () => {
  it("files a visible chore card and starts its session with the setup instruction, the preview hint and the skill", async () => {
    commitFiles(seed, { ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");

    const s = await sup.configureProjectWorktreeSetup("p1", USER);
    const card = cards.get(s.taskId!)!;
    expect(card).toMatchObject({ kind: "worktree-setup", prefix: "chore", branchSlug: "worktree-setup", hidden: false, autoRun: false, assigneeId: USER });
    expect(s).toMatchObject({ worktreeConfig: true, worktree: true, branch: "chore/worktree-setup", baseBranch: "dev" });

    await vi.waitFor(() => expect(instances[0]?.prompts).toHaveLength(1));
    const prompt = instances[0]!.prompts[0]!;
    expect(prompt).toContain("no `.kermanych/worktree.json` with a `setup`");
    expect(prompt).toContain(`\`${PREVIEW.setup}\``);
    expect(prompt).toContain("[skill worktree-config]");
    // The card's summary is the board's, not the model's.
    expect(prompt).not.toContain(card.description!);
    // After a restart the log, rebuilt from omp's file, still opens with the live row.
    const file = join(tmp, "s.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "message", id: "a", parentId: null, message: { role: "user", content: [{ type: "text", text: prompt }], timestamp: 1 } })}\n`);
    registry.updateSession(s.id, { ompSessionFile: file, status: "done" });
    const restarted = new SupervisorService(registry, new WorktreeService(), signedIn, skills, { validModel: async (m?: string) => m } as unknown as ModelsService);
    expect((await restarted.sessionTranscript(s.id))[0]).toMatchObject({ kind: "user_text", text: card.description });

    const status = await sup.projectWorktreeSetup("p1");
    expect(status.card).toMatchObject({ taskId: card.id, sessionId: s.id, branch: "chore/worktree-setup" });
  });

  it("starts without a skill whose SKILL.md leads out of the repository, and says so in the log", async () => {
    const linked = { ...stubSkills(), assignedForNames: async (_scope: unknown, names: string[]) => ({ block: "", missing: names, outside: names }) } as unknown as SkillsService;
    sup = new SupervisorService(registry, new WorktreeService(), signedIn, linked, { validModel: async (m?: string) => m } as unknown as ModelsService);
    const s = await sup.configureProjectWorktreeSetup("p1", USER);
    await vi.waitFor(() => expect(instances[0]?.prompts).toHaveLength(1));
    expect(sup.getTranscript(s.id)).toContainEqual(expect.objectContaining({ kind: "notice", level: "warn", code: "skill_outside_repo", params: { skills: "worktree-config" } }));
  });

  it("is refused while the project's setup card is open, and a failed launch leaves no card behind", async () => {
    await sup.configureProjectWorktreeSetup("p1", USER);
    await expect(sup.configureProjectWorktreeSetup("p1", USER)).rejects.toMatchObject({ code: "worktree_setup_card_open" });

    cards.clear();
    registry.upsertProject({ id: "p1", name: "FE", localRepoPath: join(tmp, "not-a-repo"), defaultBranch: "dev" });
    await expect(sup.configureProjectWorktreeSetup("p1", USER)).rejects.toThrow();
    expect(cards.size).toBe(0);
  });
});

describe("a self-made install", () => {
  const bash = (child: FakeChild, id: string, command: string) => {
    child.emit({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command } } as RpcEvent);
    child.emit({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result: { content: [{ type: "text", text: "" }], details: { exitCode: 0 } } } as RpcEvent);
  };

  it("is recorded once, with its place among the shell commands, in a worktree that ran no setup", async () => {
    cards.set("c1", { id: "c1", projectId: "p1", title: "Фіча", description: "do it", status: "backlog", assigneeId: USER, createdBy: USER, worktree: true, hidden: false, deepAnalysis: false, marketer: false, autoRun: false, createdAt: "", updatedAt: "" } as Task);
    const s = await sup.createSessionFromTask("c1", USER);
    await vi.waitFor(() => expect(instances).toHaveLength(1));
    const child = instances[0]!;
    child.emit({ type: "agent_start" } as RpcEvent);
    bash(child, "t1", "ls");
    bash(child, "t2", "npm test");
    bash(child, "t3", "cd web && CI=1 npm ci --no-audit");
    bash(child, "t4", "pnpm install");

    const row = () => registry.listSessions().find((x) => x.id === s.id)!;
    expect(row().selfInstall).toMatchObject({ kind: "install", command: "cd web && CI=1 npm ci --no-audit", nth: 3 });
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)?.selfInstall?.nth).toBe(3);
  });

  it("is not recorded where a setup ran, and a borrowed node_modules is told apart", () => {
    const wt = join(repo, ".worktrees", "feature", "a");
    const make = (name: string) => registry.createSession({ projectId: "p1", name, task: "t", worktreePath: wt, branch: `feature/${name}` });
    const prepared = make("a");
    registry.setWorktreeSetup(prepared.id, { state: "done", command: "npm ci", startedAt: "" });
    const row = (id: string) => registry.listSessions().find((x) => x.id === id)!;
    expect(recordSelfInstall(registry, row(prepared.id), [{ command: "npm ci", at: 0, nth: 1 }])).toBe(false);
    expect(row(prepared.id).selfInstall).toBeUndefined();

    const bare = make("b");
    expect(recordSelfInstall(registry, row(bare.id), [{ command: "ls ../node_modules", at: 0, nth: 1 }, { command: "ln -s ../../../node_modules node_modules", at: 0, nth: 2 }])).toBe(true);
    expect(row(bare.id).selfInstall).toMatchObject({ kind: "borrow", nth: 2 });
    expect(recordSelfInstall(registry, row(bare.id), [{ command: "npm ci", at: 0, nth: 3 }])).toBe(false);
  });
});

describe("the setup card's instruction", () => {
  it("says what the base holds: nothing, an invalid file, or the file to change", () => {
    expect(projectWorktreeConfigPrompt({ text: '{ "teardown": "x" }' })).toContain("no `.kermanych/worktree.json` with a `setup`");
    expect(projectWorktreeConfigPrompt({ text: "{" })).toMatch(/is invalid: not valid JSON/);
    const change = projectWorktreeConfigPrompt({ text: '{ "setup": "pnpm install" }\n' });
    expect(change).toContain('{ "setup": "pnpm install" }');
    expect(change).toContain("Ask them what to change");
    expect(change).not.toContain("preview.json");
  });

  // The project's documentation policy requires a task document on every branch that changes the
  // repository; an instruction that forbids every other file costs the session an extra turn.
  it("lets the branch carry the documentation the project's policy requires", () => {
    const prompt = projectWorktreeConfigPrompt({});
    expect(prompt).toContain("together with the documents the project's documentation policy requires");
    expect(prompt).not.toContain("Commit only");
  });
});
