// apps/api/test/minion.spec.ts
// «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md): which card the poll takes and when it
// takes none, the claim and its release, the run protocol at each turn's end (verdict → docs
// turn → PR → `in_review`, or `not_needed` → `done`), the branch check before either, the
// failure count and the pause, the provider preflight, the time cap, a finding card's rules, the
// `report_outcome` tool and the routes. Real in-memory registry, a stubbed cloud, and a fake
// runtime the test drives through each turn.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HttpAdapterHost } from "@nestjs/core";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@kermanych/cloud";
import {
  MINION_AGENT_ID,
  MINION_GRACE_MS,
  MINION_OUTCOME_CONTRACT,
  MINION_POLL_MS,
  MINION_TIME_CAP_MS,
  MINION_TIME_CAP_PROMPT,
  MINION_TURN_CAP_MS,
  kermanychMessagePrompt,
  agentById,
  minionFindingLine,
  minionTakeoverPrompt,
  minionTakebackPrompt,
  deepAnalysisPrompt,
  renderInstruction,
  type RpcEvent,
  type ServerEvent,
  type Session,
  type Project,
} from "@kermanych/core";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { DeviceApi } from "../src/device/device.contract";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";
import type { RuntimeCheck, RuntimeCheckService } from "../src/runtime/runtime-check.service";
import { runGit } from "../src/git/run-git";

// Every managed spawn: the launch options and the child.
type FakeChild = {
  opts: Record<string, unknown>;
  prompts: string[];
  steers: string[];
  alive: boolean;
  emit: (e: RpcEvent) => void;
  exit: (code: number | null, reason: string, cause?: string) => void;
};
const spawns: { opts: Record<string, unknown>; child: FakeChild }[] = [];
// The next child's start fails the way omp fails it: the exit callbacks fire first
// (omp's failAll), then start() rejects.
const startFailure = vi.hoisted(() => ({ next: undefined as string | undefined }));
vi.mock("../src/runtime/agent-runtime", () => {
  class FakeRuntime {
    prompts: string[] = [];
    steers: string[] = [];
    alive = true;
    droppedFrames = 0;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string, cause?: string) => void = () => {};
    constructor(public opts: Record<string, unknown>) {}
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: (code: number | null, reason: string, cause?: string) => void) {
      this.exit = cb;
    }
    async start() {
      const reason = startFailure.next;
      if (!reason) return;
      startFailure.next = undefined;
      this.alive = false;
      this.exit(1, reason);
      throw new Error(reason);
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
      this.steers.push(text);
    }
    answerUi() {}
    async getState() {
      return { isStreaming: false };
    }
    async switchSession() {}
    async setModel() {}
    async setThinkingLevel() {}
    async compact() {}
    async getAllMessages() {
      return [];
    }
    async getSubagents() {
      return [];
    }
    async getSubagentMessages() {
      return { messages: [], nextByte: 0 };
    }
    async stop() {
      this.alive = false;
      this.exit(0, "stopped");
    }
  }
  return {
    createRuntime: (opts: Record<string, unknown>) => {
      const child = new FakeRuntime(opts);
      spawns.push({ opts, child: child as unknown as FakeChild });
      return child;
    },
  };
});

// The cloud: an in-memory `tasks` map. `listMinionCandidates` and `claimMinionTask` reproduce
// the candidate predicate; `lose` names cards another machine of the same user claims first.
const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const cards = new Map<string, Task>();
const claims: string[] = [];
const releases: { id: string; previous: { status: Task["status"]; assigneeId?: string } }[] = [];
const lose = new Set<string>();
let listCalls = 0;
const eligible = (t: Task, projectIds: string[], userId: string) =>
  projectIds.includes(t.projectId) &&
  t.status === "backlog" &&
  t.autoRun &&
  t.createdBy === userId &&
  !t.deepAnalysis &&
  !t.synergyBranch &&
  !t.jiraKey &&
  !t.linearKey &&
  !t.planeKey &&
  (!t.assigneeId || t.assigneeId === userId);
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_c: unknown, id: string) => cards.get(id),
  listProjects: async () => [],
  patchTask: async () => undefined,
  listMinionCandidates: async (_c: unknown, projectIds: string[], userId: string) => {
    listCalls++;
    return [...cards.values()].filter((t) => eligible(t, projectIds, userId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  claimMinionTask: async (_c: unknown, id: string, userId: string) => {
    claims.push(id);
    const t = cards.get(id);
    if (!t) return undefined;
    if (lose.has(id)) {
      cards.set(id, { ...t, status: "queued", assigneeId: userId });
      return undefined;
    }
    if (t.status !== "backlog" || (t.assigneeId && t.assigneeId !== userId)) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cards.set(id, next);
    return next;
  },
  claimTaskForLaunch: async (_c: unknown, id: string, userId: string, from: Task["status"]) => {
    const t = cards.get(id);
    if (!t || t.status !== from || (t.assigneeId && t.assigneeId !== userId)) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cards.set(id, next);
    return next;
  },
  releaseLaunchClaim: async (_c: unknown, id: string, previous: { status: Task["status"]; assigneeId?: string }) => {
    releases.push({ id, previous });
    const t = cards.get(id);
    if (t) cards.set(id, { ...t, status: previous.status, ...(previous.assigneeId ? {} : { assigneeId: undefined }) });
  },
}));

import { SupervisorService, type MinionRunResult } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import { MinionService } from "../src/minion/minion.service";
import { MinionController } from "../src/http/minion.controller";
import { NO_ASK_OVERLAY } from "../src/minion/ask-overlay";
import { setKeepAwake } from "../src/minion/keep-awake";
import { stubSkills } from "./skills-stub";
import { SkillsService } from "../src/skills/skills.service";
import { liveChat } from "./live-chat";

const NOW = "2026-10-23T10:00:00.000Z";
const PR_URL = "https://github.com/o/r/pull/7";
const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

// The machine profile: `agents: null` is «declined» (no slots at all).
let agents: number | null = null;
const resources = {
  active: () => (agents === null ? null : { agents, subagents: 2, background: false, testWorkers: 1, lowerPriority: false, watchdog: false, criticalAction: "kill" }),
  ompOverlay: async () => undefined,
  claudeEnv: () => undefined,
  promptParagraph: () => undefined,
  renice: () => {},
  onChange: () => {},
} as unknown as MachineResourcesService;

let signedIn = true;
let preflight: RuntimeCheck = { ok: true };
let home = "";

function make() {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    addWorktree: vi.fn().mockResolvedValue(undefined),
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    removeBranch: vi.fn().mockResolvedValue(undefined),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    checkout: vi.fn().mockResolvedValue(undefined),
    currentBranch: vi.fn().mockResolvedValue("main"),
    forkStart: vi.fn(async (_repo: string, base: string) => ({ ref: base, stale: false })),
    forkPoint: vi.fn().mockResolvedValue(""),
    // A run's branch carries the agent's work unless a test says otherwise.
    changedFiles: vi.fn().mockResolvedValue([{ path: "src/login.ts", added: 12, removed: 3 }]),
    // …and no diff a reviewer could read, so no run is checked before its PR unless a test gives one.
    diff: vi.fn().mockResolvedValue(""),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    hasUncommitted: vi.fn().mockResolvedValue(false),
    fetchBranch: vi.fn().mockResolvedValue("skipped"),
    refExists: vi.fn().mockResolvedValue(false),
    behindCount: vi.fn().mockResolvedValue(0),
  };
  const auth = {
    current: () => (signedIn ? { userId: USER, accessToken: "token" } : undefined),
    cloudClient: () => ({}),
  } as unknown as AuthService;
  const skills = Object.assign(stubSkills(), { assignedForNames: async () => ({ block: "", view: [], missing: [] }) });
  const models = { validModel: async (w: string | undefined) => w } as unknown as ModelsService;
  const browser = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi, http);
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, auth, skills, models, undefined, browser, resources);
  const runtimeCheck = { check: vi.fn(async () => preflight) };
  const minion = new MinionService(registry, sup, auth, runtimeCheck as unknown as RuntimeCheckService);
  const events: ServerEvent[] = [];
  sup.events$.subscribe((e) => events.push(e));

  const bindProject = (id: string, active = true): Project => {
    const p = registry.upsertProject({ id, name: id, localRepoPath: `/tmp/kmq-minion-${id}` });
    if (active) registry.setMinionProject(id, true);
    return p;
  };
  const minionSessions = () => registry.listSessions().filter((s) => s.minion);
  const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
  const childOf = (id: string) => {
    const wt = registry.listSessions().find((s) => s.id === id)!.worktreePath;
    return spawns.filter((s) => s.opts.cwd === wt).at(-1)!.child;
  };
  const report = async (sessionId: string, args: unknown) =>
    ((await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_outcome", arguments: args } })) as { result: CallResult })
      .result;
  return { sup, registry, worktree, skills, browser, minion, runtimeCheck, events, bindProject, minionSessions, row, childOf, report };
}

function card(over: Partial<Task> & { id: string; projectId: string }): Task {
  const t: Task = {
    title: `Card ${over.id}`,
    description: `do ${over.id}`,
    status: "backlog",
    createdBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    autoRun: true,
    ...over,
  };
  cards.set(t.id, t);
  return t;
}

// One whole turn of a running child, ending at rest.
function turn(child: FakeChild, ...middle: RpcEvent[]) {
  child.emit({ type: "agent_start" } as RpcEvent);
  for (const e of middle) child.emit(e);
  child.emit({ type: "agent_end" } as RpcEvent);
}

// A PR URL in the agent's reply: what settles a PR turn at `in_review`.
const prReply: RpcEvent[] = [
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `PR: ${PR_URL}` } } as unknown as RpcEvent,
  { type: "message_end", message: { role: "assistant" } } as unknown as RpcEvent,
];

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  spawns.length = 0;
  cards.clear();
  claims.length = 0;
  releases.length = 0;
  lose.clear();
  listCalls = 0;
  agents = null;
  signedIn = true;
  preflight = { ok: true };
  home = mkdtempSync(join(tmpdir(), "kmq-minion-"));
  process.env.KERMANYCH_SKILLS_HOME = home;
});

afterEach(() => {
  vi.useRealTimers();
  setKeepAwake(undefined);
  delete process.env.KERMANYCH_SKILLS_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("which card the minion takes", () => {
  it("takes the oldest eligible card across the active projects, and starts it as a minion run", async () => {
    const { minion, bindProject, minionSessions, sup, browser } = make();
    bindProject("p1");
    bindProject("p2");
    bindProject("p3", false);
    card({ id: "newer", projectId: "p1", createdAt: "2026-10-23T10:02:00.000Z" });
    card({ id: "oldest", projectId: "p2", createdAt: "2026-10-23T10:01:00.000Z", worktree: false });
    card({ id: "colleague", projectId: "p1", createdAt: "2026-10-23T09:00:00.000Z", createdBy: OTHER });
    card({ id: "inactive", projectId: "p3", createdAt: "2026-10-23T08:00:00.000Z" });

    await minion.poll();

    expect(claims).toEqual(["oldest"]);
    expect(cards.get("oldest")).toMatchObject({ status: "queued", assigneeId: USER });
    const [s] = minionSessions();
    expect(s).toMatchObject({ taskId: "oldest", projectId: "p2", minion: true, kind: "agent", runtime: "omp" });
    // The card's in-place choice is ignored: the operator works in that checkout.
    expect(s!.worktree).toBe(true);
    expect(minion.state()).toMatchObject({ running: 1, waiting: 2, projects: ["p1", "p2"] });

    // The model gets the minion's instruction around the card, then the outcome contract and the
    // work directives; the transcript shows the raw card text.
    const { child, opts } = spawns[0]!;
    const prompt = child.prompts[0]!;
    expect(prompt.startsWith(renderInstruction(agentById(MINION_AGENT_ID)!, { task: "Card oldest\n\ndo oldest" }))).toBe(true);
    expect(prompt).toContain(MINION_OUTCOME_CONTRACT);
    expect(prompt).toMatch(/Co-Authored-By: Kermanych </);
    expect(sup.getTranscript(s!.id).find((e) => e.kind === "user_text")).toMatchObject({ text: "do oldest" });
    // So does a log rebuilt from what the model received, after a wake or a restart.
    expect(messagesToTranscript([{ role: "user", content: [{ type: "text", text: prompt }] }]).entries[0]).toMatchObject({ kind: "user_text", text: "do oldest" });
    // No ask tool (a third omp overlay), and the `kermanych` MCP server that serves report_outcome.
    const overlay = (opts.configPaths as string[]).at(-1)!;
    expect(readFileSync(overlay, "utf8")).toBe(NO_ASK_OVERLAY);
    expect(opts.mcp).toMatchObject({ name: "kermanych" });
    expect(browser.sessionFor((opts.mcp as { token: string }).token)).toBe(s!.id);

    // At the cap (1) the next poll takes nothing.
    await minion.poll();
    expect(claims).toEqual(["oldest"]);
  });

  it("takes nothing while paused", async () => {
    const { minion, bindProject } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    minion.update({ paused: true });
    // An operator pause takes nothing, but the poll still counts the waiting cards for the strip.
    await minion.poll();
    expect(minion.state().waiting).toBe(1);
    expect(claims).toEqual([]);
    expect(minion.state().pause).toMatchObject({ code: "operator" });
  });

  it("takes nothing without a free agent slot, or while an operator session waits for one", async () => {
    const { minion, bindProject, registry, sup } = make();
    const project = bindProject("p1");
    card({ id: "a", projectId: "p1" });
    agents = 1;
    const launch = (name: string) =>
      (sup as unknown as { launch(s: Session, p: Project): Promise<Session> }).launch(
        registry.createSession({ projectId: "p1", name, task: `task ${name}`, worktreePath: "", branch: `feature/${name}`, worktree: false }),
        project,
      );
    await launch("operator-a");
    await minion.poll();
    expect(claims).toEqual([]);

    // A second operator launch waits; a raised limit frees a slot, but someone still waits for it.
    await launch("operator-b");
    expect(sup.slotCounts()).toEqual({ running: 1, waiting: 1 });
    agents = 2;
    await minion.poll();
    expect(claims).toEqual([]);
  });

  it("asks the cloud again on its interval", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { minion, bindProject } = make();
    bindProject("p1");
    minion.onModuleInit();
    expect(listCalls).toBe(0);
    vi.advanceTimersByTime(MINION_POLL_MS);
    await vi.waitFor(() => expect(listCalls).toBe(1));
    minion.onModuleDestroy();
  });
});

describe("the claim", () => {
  it("a lost claim takes nothing; the next candidate is tried", async () => {
    const { minion, bindProject, minionSessions } = make();
    bindProject("p1");
    card({ id: "first", projectId: "p1", createdAt: "2026-10-23T10:01:00.000Z" });
    lose.add("first");

    await minion.poll();
    expect(claims).toEqual(["first"]);
    expect(minionSessions()).toHaveLength(0);
    expect(releases).toEqual([]);
    expect(minion.state().failures).toBe(0);

    card({ id: "second", projectId: "p1", createdAt: "2026-10-23T10:02:00.000Z" });
    card({ id: "third", projectId: "p1", createdAt: "2026-10-23T10:03:00.000Z" });
    lose.add("second");
    await minion.poll();
    expect(claims).toEqual(["first", "second", "third"]);
    expect(minionSessions().map((s) => s.taskId)).toEqual(["third"]);
  });

  it("a failed launch puts the card back in the backlog and counts; two in a row pause", async () => {
    const { minion, bindProject, minionSessions, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1", title: "Broken A", createdAt: "2026-10-23T10:01:00.000Z" });
    card({ id: "b", projectId: "p1", title: "Broken B", createdAt: "2026-10-23T10:02:00.000Z", assigneeId: USER });
    worktree.addWorktree.mockRejectedValue(new Error("fatal: invalid reference"));

    await minion.poll();
    expect(minionSessions()).toHaveLength(0);
    expect(cards.get("a")).toMatchObject({ status: "backlog", assigneeId: undefined });
    expect(releases).toEqual([{ id: "a", previous: { status: "backlog", assigneeId: undefined } }]);
    expect(minion.state()).toMatchObject({ failures: 1 });
    expect(minion.state().pause).toBeUndefined();

    // «a» is back in the backlog and oldest: it fails again, and the minion pauses.
    await minion.poll();
    expect(minion.state()).toMatchObject({
      failures: 2,
      pause: { code: "failures", title: "Broken A", result: { outcome: "failed", code: "launch_failed", reason: "fatal: invalid reference" } },
    });
    expect(minion.state().pause?.error).toBeUndefined();
    await minion.poll();
    expect(claims).toEqual(["a", "a"]);
    // Resumed with «a» gone: «b», already the user's, fails too and keeps that assignment.
    cards.delete("a");
    minion.update({ paused: false });
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    expect(releases[2]).toEqual({ id: "b", previous: { status: "backlog", assigneeId: USER } });
    expect(cards.get("b")).toMatchObject({ status: "backlog", assigneeId: USER });
    expect(minion.state()).toMatchObject({ failures: 1 });
  });

  // Both runtimes fire the exit callbacks before start() rejects. Counted in the supervisor and
  // again in the launch path, a single bad card (a model the provider refuses) would pause it.
  it("a child that dies while its launch is starting counts once, and puts nothing but backlog on the card", async () => {
    const { minion, bindProject, minionSessions, events } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1", title: "Bad model" });
    startFailure.next = "model not available";

    await minion.poll();
    expect(minionSessions()).toHaveLength(0);
    expect(minion.state()).toMatchObject({ failures: 1 });
    expect(minion.state().pause).toBeUndefined();
    expect(cards.get("a")).toMatchObject({ status: "backlog" });
    // No `error` reached the stream the status outbox mirrors: it would race the release.
    expect(events.some((e) => e.type === "session_update" && e.session.status === "error")).toBe(false);
  });

  it("a signed-out provider pauses the minion before any claim", async () => {
    const { minion, bindProject, runtimeCheck } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    preflight = { ok: false, code: "omp_not_authenticated" };

    await minion.poll();
    expect(runtimeCheck.check).toHaveBeenCalledWith();
    expect(claims).toEqual([]);
    expect(minion.state().pause).toMatchObject({ code: "signed_out" });

    // Resuming forgets the cached verdict and polls at once.
    preflight = { ok: true };
    minion.update({ paused: false });
    await minion.poll();
    expect(claims).toEqual(["a"]);
  });

  it("other preflight failures skip the poll with the reason, without pausing", async () => {
    const { minion, bindProject } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    preflight = { ok: false, code: "omp_binary_missing" };

    await minion.poll();
    expect(claims).toEqual([]);
    expect(minion.state()).toMatchObject({ pollError: "omp_binary_missing" });
    expect(minion.state().pause).toBeUndefined();
  });

  it("says why it could not ask the cloud while signed out", async () => {
    const { minion, bindProject } = make();
    bindProject("p1");
    signedIn = false;
    await minion.poll();
    expect(minion.state().pollError).toBe("not signed in");
    expect(listCalls).toBe(0);
  });

  it("a manual ▶ on an auto-run card is an ordinary session", async () => {
    const { sup, bindProject } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    const s = await sup.createSessionFromTask("a", USER);
    expect(s.minion).toBeUndefined();
    expect(spawns[0]!.child.prompts[0]).toMatch(/^do a\n\n/);
    expect(cards.get("a")).toMatchObject({ status: "queued", assigneeId: USER });
  });
});

describe("the run protocol", () => {
  it("ready → one docs turn → PR → in_review with the PR, resetting the failures", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry } = make();
    const hold = vi.fn();
    setKeepAwake(hold);
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    registry.setMinionSettings({ cap: 1, failures: 1 });
    let gate = ["task-spec"];
    vi.spyOn(sup, "docsGate").mockImplementation(async () => ({ enabled: true, failures: gate as never }));

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    expect(hold).toHaveBeenNthCalledWith(1, true);

    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await report(s!.id, { outcome: "ready", summary: "Added login. Decided to reuse the OAuth helper." })).content[0]!.text).toBe(
      "Recorded: ready. End your turn now.",
    );
    child.emit({ type: "agent_end" } as RpcEvent);
    // Between the verdict and the next turn the run stays active — never `done`, which would put
    // the card in the closed lane and let another machine's ▶ start it again.
    expect(row(s!.id).status).toBe("queued");
    // The gate fails: one «Доповнити документацію» turn.
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    expect(child.prompts[1]).toContain("the project requires documentation");
    expect(minion.state().running).toBe(1);

    gate = [];
    turn(child);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(3));
    expect(child.prompts[2]).toMatch(/open_pull_request/);
    await flush();

    turn(child, ...prReply);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "pr" }));
    expect(row(s!.id).status).toBe("in_review");
    expect(minion.state()).toMatchObject({ failures: 0, running: 0 });
    expect(hold).toHaveBeenLastCalledWith(false);
    // The result reaches the card with the session report.
    await vi.waitFor(() =>
      expect(registry.listReportOutbox().find((r) => r.taskId === "a")?.write.session).toMatchObject({ minion: { outcome: "pr" } }),
    );
  });

  // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decisions 2 and 9).
  it("ready → «Ревізор» checks the branch → the run answers its findings → PR; a blocker left open hands the opened PR to a person", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree, browser } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/old';\n");
    const reviewerSpawn = () => spawns.find((x) => Array.isArray(x.opts.tools));
    const reviewerCall = async (name: string, args: unknown): Promise<CallResult> => {
      const reviewerId = registry.listSessions().find((x) => x.kind === "review")!.id;
      const answer = (await browser.handle(reviewerId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: CallResult };
      return answer.result;
    };

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Added login." });
    child.emit({ type: "agent_end" } as RpcEvent);

    // The reviewer works; the run rests active and no PR turn has gone out.
    await vi.waitFor(() => expect(reviewerSpawn()).toBeDefined());
    const reviewer = reviewerSpawn()!.child;
    expect(row(s!.id).status).toBe("queued");
    expect(child.prompts).toHaveLength(1);
    expect(row(s!.id).check).toMatchObject({ trigger: "minion", state: "reviewing" });
    // Nobody skips a minion's check.
    await expect(sup.skipCheck(s!.id)).rejects.toThrow(/cannot be skipped/);

    reviewer.emit({ type: "agent_start" } as RpcEvent);
    const blocker = { severity: "blocker", path: "src/login.ts", line: 1, title: "The form posts to the wrong route", why: "Login never succeeds.", evidence: "src/login.ts:1", confidence: "high" };
    expect((await reviewerCall("report_review", { verdict: "needs_changes", findings: [blocker] })).isError).toBeFalsy();
    reviewer.emit({ type: "agent_end" } as RpcEvent);

    // The run's own turn on the finding, still held between turns when it ends.
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    expect(child.prompts[1]).toContain("The form posts to the wrong route");
    turn(child);
    expect(row(s!.id).status).toBe("queued");
    await vi.waitFor(() => expect(reviewer.prompts).toHaveLength(2));
    reviewer.emit({ type: "agent_start" } as RpcEvent);
    await reviewerCall("report_recheck", { results: [{ finding: 1, resolution: "not_fixed", note: "src/login.ts:1 still posts to /old" }] });
    reviewer.emit({ type: "agent_end" } as RpcEvent);

    // The PR opens all the same, with the open blocker first in its description…
    await vi.waitFor(() => expect(child.prompts).toHaveLength(3));
    expect(child.prompts[2]).toMatch(/open_pull_request/);
    expect(child.prompts[2]).toContain("**Not closed**");
    await flush();
    turn(child, ...prReply);
    // …and the card goes to a person, which is not a failed run.
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "review_blocker", reason: "The form posts to the wrong route" }));
    expect(row(s!.id).status).toBe("in_review");
    expect(minion.state().failures).toBe(0);
  });

  // docs/specs/2026-12-24-self-opened-pr-review.md
  it("a run that opens its PR itself, with no verdict, is checked like a `ready` one", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/new';\n");
    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    expect(await sup.prGate(s!.id)).toMatch(/^Not opened yet[^]*`report_outcome`/);
    child.emit({ type: "agent_end" } as RpcEvent);
    expect(row(s!.id).status).toBe("queued");
    await vi.waitFor(() => expect(row(s!.id).check).toMatchObject({ trigger: "minion", state: "reviewing" }));
    expect(await sup.prGate(s!.id)).toMatch(/under way/);

    const reviewer = () => spawns.find((x) => Array.isArray(x.opts.tools))!.child;
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(1));
    await flush();
    turn(reviewer());
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    expect(await sup.prGate(s!.id)).toBeUndefined();
    await flush();
    turn(child, ...prReply);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "pr" }));
    expect(minion.state().failures).toBe(0);
  });

  it("a run the operator answered goes on to its PR once «Ревізор» passes the branch", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree, browser } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/new';\n");

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "needs_decision", summary: "SAML or OAuth?" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await sup.sendMessage(s!.id, "OAuth.", "prompt");
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "OAuth it is." });
    child.emit({ type: "agent_end" } as RpcEvent);

    await vi.waitFor(() => expect(row(s!.id).check).toMatchObject({ trigger: "minion", state: "reviewing" }));
    await vi.waitFor(() => expect(spawns.find((x) => Array.isArray(x.opts.tools))?.child.prompts).toHaveLength(1));
    await flush();
    const reviewer = spawns.find((x) => Array.isArray(x.opts.tools))!.child;
    const reviewerId = registry.listSessions().find((x) => x.kind === "review")!.id;
    reviewer.emit({ type: "agent_start" } as RpcEvent);
    await browser.handle(reviewerId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_review", arguments: { verdict: "approve", findings: [{ severity: "minor", path: "src/login.ts", title: "A stale comment", why: "It misleads.", evidence: "src/login.ts:1", confidence: "high" }] } } });
    reviewer.emit({ type: "agent_end" } as RpcEvent);

    // A minor finding gets the run's one turn, held between turns when it ends, and no recheck.
    await vi.waitFor(() => expect(child.prompts.at(-1)).toContain("A stale comment"));
    turn(
      child,
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "1. fixed — src/login.ts:1" } } as unknown as RpcEvent,
      { type: "message_end", message: { role: "assistant" } } as unknown as RpcEvent,
    );
    expect(row(s!.id).status).toBe("queued");
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    expect(reviewer.prompts).toHaveLength(1);
    expect(row(s!.id).check).toMatchObject({ state: "passed", findings: [{ answer: "fixed" }] });
    await flush();
    turn(child, ...prReply);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "pr" }));
    expect(row(s!.id).status).toBe("in_review");
  });

  it.each([
    ["stops", (sup: SupervisorService, id: string) => sup.stopSession(id)],
    ["writes to", (sup: SupervisorService, id: string) => sup.sendMessage(id, "What did you find?", "prompt")],
  ])("an operator who %s the run's reviewer gets the run back on review, with no PR behind them", async (_what, act) => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    registry.setMinionSettings({ cap: 1, failures: 1 });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/new';\n");

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Added login." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(spawns.find((x) => Array.isArray(x.opts.tools))?.child.prompts).toHaveLength(1));
    await flush();

    await act(sup, registry.listSessions().find((x) => x.kind === "review")!.id);

    expect(row(s!.id)).toMatchObject({ status: "in_review", check: { state: "cancelled" }, minionResult: { outcome: "stopped" } });
    expect(child.prompts).toHaveLength(1);
    expect(minion.state().failures).toBe(1);
  });

  it.each([
    ["a refused `/minion`", "/minion", /вже веде/],
    ["`/compact`", "/compact", undefined],
  ])("%s sent to a run held for its check leaves the check going, and the PR follows it", async (_what, text, refused) => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree, browser } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/new';\n");

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Added login." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(spawns.find((x) => Array.isArray(x.opts.tools))?.child.prompts).toHaveLength(1));
    await flush();

    const sent = sup.sendMessage(s!.id, text, "prompt");
    if (refused) await expect(sent).rejects.toThrow(refused);
    else await sent;
    expect(row(s!.id)).toMatchObject({ status: "queued", check: { state: "reviewing" } });
    expect(child.prompts).toHaveLength(1);

    const reviewer = spawns.find((x) => Array.isArray(x.opts.tools))!.child;
    const reviewerId = registry.listSessions().find((x) => x.kind === "review")!.id;
    reviewer.emit({ type: "agent_start" } as RpcEvent);
    await browser.handle(reviewerId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_review", arguments: { verdict: "approve", findings: [] } } });
    reviewer.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
  });

  // CloudSyncService turns the card to `stopped` only when the last status it saw was an active one.
  it("a run deleted during its check never reads as waiting for review", async () => {
    const { minion, bindProject, minionSessions, sup, childOf, report, registry, worktree, events } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/new';\n");

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Added login." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(spawns.find((x) => Array.isArray(x.opts.tools))?.child.prompts).toHaveLength(1));
    await flush();

    await sup.deleteSession(s!.id);

    const updates = events.filter((e): e is Extract<ServerEvent, { type: "session_update" }> => e.type === "session_update" && e.session.id === s!.id);
    expect(updates.map((e) => e.session.status)).not.toContain("in_review");
    expect(updates.at(-1)!.session).toMatchObject({ status: "queued", minionResult: { outcome: "stopped" } });
    expect(registry.listSessions()).toHaveLength(0);
  });

  it("a gate still failing after the docs turn hands the run to a person", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    vi.spyOn(sup, "docsGate").mockImplementation(async () => ({ enabled: true, failures: ["task-spec", "plan"] }));

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "done" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    turn(child);

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "docs_gate", reason: "task-spec, plan" }));
    expect(row(s!.id).status).toBe("in_review");
    expect(child.prompts).toHaveLength(2);
    expect(minion.state().failures).toBe(1);
  });

  it("a PR the operator opens after «потрібне рішення» becomes the card's result, counted neither way", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "needs_decision", summary: "Which API version?" });
    child.emit({ type: "agent_end" } as RpcEvent);
    registry.setMinionSettings({ cap: 1, failures: 1 });

    // «Створити ПР» on the finish sheet, instead of an answer.
    await sup.createPullRequest(s!.id);
    turn(child, ...prReply);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "pr" }));
    expect(minion.state().failures).toBe(1);
  });

  it("the agent's own needs_decision settles at in_review with its summary and resets the failures; an answer resumes the flow", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, events } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    registry.setMinionSettings({ cap: 1, failures: 1 });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "needs_decision", summary: "The card asks for SAML, the code only has OAuth. Which one?" });
    child.emit({ type: "agent_end" } as RpcEvent);

    expect(row(s!.id).status).toBe("in_review");
    expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", reason: "The card asks for SAML, the code only has OAuth. Which one?" });
    // The settle itself already said `in_review` — the card's status follows that event.
    const update = events.filter((e): e is Extract<ServerEvent, { type: "session_update" }> => e.type === "session_update" && e.session.id === s!.id).at(-1)!;
    expect(update.session.status).toBe("in_review");
    expect(minion.state().failures).toBe(0);
    expect(events.some((e) => e.type === "minion_update")).toBe(true);

    // The operator answers; the run continues and its next `ready` leads to the PR.
    await sup.sendMessage(s!.id, "OAuth.", "prompt");
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "OAuth it is." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
  });

  // The PR turn's own report write (queued at `agent_end`, before the result) can finish its
  // diff after the result's write; the card must not keep «потрібне рішення» then.
  it("the card's report ends on the PR even when the turn's own report write finishes last", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "needs_decision", summary: "Which locale?" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await sup.sendMessage(s!.id, "uk-UA.", "prompt");
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Done." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));

    const slowDiff = Promise.withResolvers<[]>();
    worktree.changedFiles.mockImplementationOnce(() => slowDiff.promise);
    turn(child, ...prReply);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "pr" }));
    await flush();
    expect(registry.listReportOutbox().find((r) => r.taskId === "a")?.write.session.minion).toEqual({ outcome: "pr" });
    // The turn's own write lands last; it must carry the result too.
    slowDiff.resolve([]);
    await flush();
    expect(registry.listReportOutbox().find((r) => r.taskId === "a")?.write.session.minion).toEqual({ outcome: "pr" });
  });

  it("not_needed on an unchanged branch closes the card at done with the evidence, resetting the failures", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    registry.setMinionSettings({ cap: 1, failures: 1 });
    worktree.changedFiles.mockResolvedValue([]);
    const gate = vi.spyOn(sup, "docsGate");
    const evidence = "Already fixed on main: src/math.ts:14 clamps the value since a1b2c3d.";

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await report(s!.id, { outcome: "not_needed", summary: evidence })).content[0]!.text).toBe("Recorded: not_needed. End your turn now.");
    child.emit({ type: "agent_end" } as RpcEvent);
    // Never `done` before the branch is checked: the card would close on the agent's word alone.
    expect(row(s!.id).status).toBe("queued");

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "not_needed", reason: evidence }));
    expect(row(s!.id).status).toBe("done");
    await vi.waitFor(() => expect(minion.state()).toMatchObject({ failures: 0, running: 0 }));
    expect(child.prompts).toHaveLength(1);
    expect(gate).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(registry.listReportOutbox().find((r) => r.taskId === "a")?.write.session.minion).toEqual({ outcome: "not_needed", reason: evidence }),
    );
  });

  it("not_needed that left changes on the branch hands the run to a person, as a failure", async () => {
    const { minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "not_needed", summary: "The check already exists." });
    child.emit({ type: "agent_end" } as RpcEvent);

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "has_changes", reason: "The check already exists." }));
    expect(row(s!.id).status).toBe("in_review");
    expect(minion.state().failures).toBe(1);
    expect(child.prompts).toHaveLength(1);
  });

  it("ready on an unchanged branch goes to a person before any docs or PR turn, as a failure", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.changedFiles.mockResolvedValue([]);
    const gate = vi.spyOn(sup, "docsGate").mockImplementation(async () => ({ enabled: true, failures: ["task-spec"] }));

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Verified the fix." });
    child.emit({ type: "agent_end" } as RpcEvent);

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "no_changes", reason: "Verified the fix." }));
    expect(row(s!.id).status).toBe("in_review");
    expect(minion.state().failures).toBe(1);
    expect(child.prompts).toHaveLength(1);
    expect(gate).not.toHaveBeenCalled();
  });

  it("not_needed resolves the card's finding as no longer relevant, only once the branch proves empty", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, worktree } = make();
    bindProject("p1");
    registry.setMinionSettings({ cap: 1, failures: 0 });
    const reporter = registry.createSession({ projectId: "p1", name: "r", task: "t", worktreePath: "", branch: "r" });
    const changed = vi.fn();
    sup.events$.subscribe((e) => e.type === "findings_changed" && changed());
    // One run per card: with changes left on its branch, then without.
    const run = async (taskId: string, changes: { path: string; added: number; removed: number }[]) => {
      const f = registry.addFinding(reporter.id, { title: taskId, kind: "bug", context: "c", evidence: ["src/login.ts:4"], acceptanceCriteria: ["a"] });
      registry.resolveFinding(reporter.id, f.id, { status: "filed", target: { kind: "board", taskId } });
      worktree.changedFiles.mockResolvedValue(changes);
      card({ id: taskId, projectId: "p1" });
      await minion.poll();
      const s = minionSessions().find((x) => x.taskId === taskId)!;
      const child = childOf(s.id);
      child.emit({ type: "agent_start" } as RpcEvent);
      await report(s.id, { outcome: "not_needed", summary: "src/login.ts is gone since a1b2c3d." });
      child.emit({ type: "agent_end" } as RpcEvent);
      await vi.waitFor(() => expect(row(s.id).minionResult).toBeDefined());
      return f.id;
    };

    const left = await run("dirty", [{ path: "src/login.ts", added: 1, removed: 0 }]);
    const closed = await run("clean", []);
    await vi.waitFor(() => expect(registry.getFinding(closed)).toMatchObject({ status: "resolved", notNeeded: "src/login.ts is gone since a1b2c3d.", target: { kind: "board", taskId: "clean" } }));
    expect(registry.getFinding(closed)).not.toHaveProperty("prs");
    expect(registry.getFinding(left)!.status).toBe("filed");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  // Kermanych copies them into the worktree itself; one the repository does not ignore is listed.
  it("the project's carry files are not the agent's changes", async () => {
    const { minion, bindProject, minionSessions, row, childOf, report, registry, worktree } = make();
    bindProject("p1");
    registry.patchProject("p1", { carryFiles: ["./.env", "config/local.json"] });
    card({ id: "a", projectId: "p1" });
    worktree.changedFiles.mockResolvedValue([
      { path: ".env", added: 4, removed: 0 },
      { path: "config/local.json", added: 9, removed: 0 },
    ]);

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "not_needed", summary: "Duplicate of «Clamp the value»." });
    child.emit({ type: "agent_end" } as RpcEvent);

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "not_needed", reason: "Duplicate of «Clamp the value»." }));
    expect(row(s!.id).status).toBe("done");
  });

  it("a stop while Kermanych checks the branch sends nothing more", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, worktree } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    const slowDiff = Promise.withResolvers<{ path: string; added: number; removed: number }[]>();
    worktree.changedFiles.mockImplementation(() => slowDiff.promise);
    // What follows the verdict, only to wait for its end: what must not happen is a later send.
    const advance = vi.spyOn(sup as unknown as { advanceMinion: () => Promise<void> }, "advanceMinion");

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "Done." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(advance).toHaveBeenCalled());

    const stopping = sup.stopSession(s!.id);
    slowDiff.resolve([{ path: "src/login.ts", added: 1, removed: 0 }]);
    await stopping;
    await advance.mock.results[0]!.value;

    expect(row(s!.id)).toMatchObject({ status: "stopped", minionResult: { outcome: "stopped" } });
    expect(spawns.flatMap((x) => x.child.prompts).some((p) => /open_pull_request/.test(p))).toBe(false);
    expect(minion.state().running).toBe(0);
  });

  it("a turn without a verdict settles at in_review as a failure", async () => {
    const { minion, bindProject, minionSessions, row, childOf } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    turn(childOf(s!.id));

    expect(row(s!.id).status).toBe("in_review");
    expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "no_outcome" });
    expect(minion.state().failures).toBe(1);
  });

  it("a PR turn without a PR is a failure; two failures pause; a resume clears them", async () => {
    const { minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1", title: "First", createdAt: "2026-10-23T10:01:00.000Z" });
    card({ id: "b", projectId: "p1", title: "Second", createdAt: "2026-10-23T10:02:00.000Z" });

    await minion.poll();
    const first = minionSessions()[0]!;
    turn(childOf(first.id));
    expect(minion.state().failures).toBe(1);
    // The run ended: the minion polls again by itself and takes the next card.
    await vi.waitFor(() => expect(minionSessions()).toHaveLength(2));
    await minion.poll();

    const second = minionSessions()[1]!;
    const child = childOf(second.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(second.id, { outcome: "ready", summary: "done" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    await flush();
    turn(child);

    await vi.waitFor(() => expect(row(second.id).minionResult).toEqual({ outcome: "needs_decision", code: "no_pr" }));
    expect(row(second.id).status).toBe("in_review");
    expect(minion.state()).toMatchObject({ failures: 2, pause: { code: "failures", title: "Second", result: { outcome: "needs_decision", code: "no_pr" } } });

    minion.update({ paused: false });
    expect(minion.state().failures).toBe(0);
    expect(minion.state().pause).toBeUndefined();
  });

  it("the operator's stop ends the run as stopped and changes nothing in the count", async () => {
    const { minion, bindProject, minionSessions, sup, row, registry } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    registry.setMinionSettings({ cap: 1, failures: 1 });

    await minion.poll();
    const [s] = minionSessions();
    await sup.stopSession(s!.id);

    expect(row(s!.id)).toMatchObject({ status: "stopped", minionResult: { outcome: "stopped" } });
    expect(minion.state()).toMatchObject({ failures: 1, running: 0 });
  });

  it("a child that dies is a failed run; dying signed out also pauses the minion", async () => {
    const { minion, bindProject, minionSessions, row, childOf } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    child.alive = false;
    child.exit(1, "Not logged in", "omp_not_authenticated");

    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "failed", code: "session_error", reason: "Not logged in" }));
    expect(row(s!.id).status).toBe("error");
    expect(minion.state()).toMatchObject({ failures: 1, pause: { code: "signed_out" } });
  });

  it("a turn the model provider's error ended is a failed run; the verdict it had reported waits for the turn that goes on", async () => {
    const { sup, minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "done" });
    child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorStatus: 500, errorMessage: "500 The server had an error" } } as unknown as RpcEvent);
    child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);

    expect(row(s!.id)).toMatchObject({ status: "stopped", minionResult: { outcome: "failed", code: "session_error", reason: "500 The server had an error" } });
    expect(minion.state().failures).toBe(1);
    expect(minion.state().pause).toBeUndefined();
    await flush();
    // Nothing follows the verdict by itself.
    expect(child.prompts).toHaveLength(1);

    await sup.continueStopped(s!.id);
    expect(child.prompts).toHaveLength(2);
    turn(child);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
  });

  it("the operator's own message after the provider's error drops the verdict the run had reported", async () => {
    const { sup, minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "ready", summary: "done" });
    child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Overloaded" } } as unknown as RpcEvent);
    child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);

    await sup.sendMessage(s!.id, "Не відкривай ПР, спершу поясни", "steer");
    turn(child);
    await flush();
    // An ordinary end of the operator's turn: no check, no docs or PR turn.
    expect(row(s!.id).status).toBe("done");
    expect(child.steers).toEqual(["Не відкривай ПР, спершу поясни"]);
    expect(child.prompts).toHaveLength(1);
  });

  it("the time cap tells the run to stop, then stops the turn and counts a failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { minion, bindProject, minionSessions, row, childOf } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);

    await vi.advanceTimersByTimeAsync(MINION_TIME_CAP_MS);
    await vi.waitFor(() => expect(child.steers).toEqual([kermanychMessagePrompt(MINION_TIME_CAP_PROMPT)]));
    expect(child.alive).toBe(true);

    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await vi.waitFor(() => expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "time_cap" }));
    expect(child.alive).toBe(false);
    // The session stays for the operator, on review.
    expect(row(s!.id).status).toBe("in_review");
    expect(minion.state().failures).toBe(1);
  });

  it("a verdict within the grace is kept, and the cap still counts as a failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_TIME_CAP_MS);
    await vi.waitFor(() => expect(child.steers).toHaveLength(1));
    await report(s!.id, { outcome: "needs_decision", summary: "Half done: the API part is left." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);

    expect(child.alive).toBe(true);
    expect(row(s!.id).minionResult).toEqual({ outcome: "needs_decision", code: "time_cap", reason: "Half done: the API part is left." });
    expect(minion.state().failures).toBe(1);
  });

  it("an operator who answered the run takes the clock away", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { minion, bindProject, minionSessions, sup, childOf } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });

    await minion.poll();
    const [s] = minionSessions();
    const child = childOf(s!.id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await sup.sendMessage(s!.id, "focus on the API first", "steer");
    await vi.advanceTimersByTimeAsync(MINION_TIME_CAP_MS + MINION_GRACE_MS);

    expect(child.steers).toEqual(["focus on the API first"]);
    expect(child.alive).toBe(true);
  });
});

// docs/specs/2026-12-31-post-verdict-time-caps.md
describe("the time cap of a turn after the verdict", () => {
  const capPrompt = kermanychMessagePrompt(MINION_TIME_CAP_PROMPT);

  // A run whose `ready` led to its docs turn (`docs`) or straight to its PR turn, that turn running.
  async function afterReady(first: "docs" | "pr") {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const h = make();
    h.bindProject("p1");
    card({ id: "a", projectId: "p1" });
    const gate = { failures: first === "docs" ? ["task-spec"] : [] };
    vi.spyOn(h.sup, "docsGate").mockImplementation(async () => ({ enabled: true, failures: gate.failures as never }));
    await h.minion.poll();
    const { id } = h.minionSessions()[0]!;
    const child = h.childOf(id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await h.report(id, { outcome: "ready", summary: "done" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    await flush();
    child.emit({ type: "agent_start" } as RpcEvent);
    return { ...h, id, child, gate };
  }

  // A run whose agent reported and whose work turn goes on.
  async function reported(outcome: "ready" | "needs_decision" | "not_needed" = "ready", workedMs = 0) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const h = make();
    h.bindProject("p1");
    card({ id: "a", projectId: "p1" });
    vi.spyOn(h.sup, "docsGate").mockImplementation(async () => ({ enabled: true, failures: [] }));
    const results: MinionRunResult[] = [];
    h.sup.minionResult$.subscribe((r) => results.push(r));
    await h.minion.poll();
    const { id } = h.minionSessions()[0]!;
    const child = h.childOf(id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(workedMs);
    await h.report(id, { outcome, summary: "Added login." });
    return { ...h, id, child, results };
  }
  const verdictCap = { outcome: "needs_decision", code: "verdict_time_cap", reason: "Added login." };

  it("the work turn that ends by itself after its verdict goes on to the PR, and leaves no clock behind", async () => {
    const { id, child, row, results } = await reported();
    await vi.advanceTimersByTimeAsync(60_000);
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    await flush();
    child.emit({ type: "agent_start" } as RpcEvent);
    // The PR turn's 30 minutes are its own: the verdict's would be over by now.
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 30_000);
    expect(child.steers).toEqual([]);
    for (const e of prReply) child.emit(e);
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ outcome: "pr" }));
    expect(results.map((r) => r.effect)).toEqual(["success"]);
  });

  // Reported early or one minute before the work's own cap: the 30 minutes count from the verdict.
  it.each([
    ["ready", 0],
    ["not_needed", MINION_TIME_CAP_MS - 60_000],
  ] as const)("a work turn that never ends after its verdict (%s, %d ms in) is stopped with verdict_time_cap", async (outcome, workedMs) => {
    const { id, child, row, minion, sup, results } = await reported(outcome, workedMs);
    agents = 1;
    expect(sup.slotCounts().running).toBe(1);
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    expect(child.steers).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS - 60_000);
    expect(child.alive).toBe(true);

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual(verdictCap));
    expect(child.alive).toBe(false);
    expect(row(id).status).toBe("in_review");
    expect(minion.state()).toMatchObject({ failures: 1, running: 0 });
    expect(sup.slotCounts().running).toBe(0);
    await flush();
    // Neither the check, the docs nor the PR follows.
    expect(child.prompts).toHaveLength(1);
    expect(results).toHaveLength(1);
  });

  it("a work turn that ends within the grace after its verdict records one result and goes no further", async () => {
    const { id, child, row, minion, results } = await reported();
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + 60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await flush();
    expect(results.map((r) => r.result)).toEqual([verdictCap]);
    expect(row(id)).toMatchObject({ status: "in_review", minionResult: verdictCap });
    expect(child.alive).toBe(true);
    expect(child.prompts).toHaveLength(1);
    expect(minion.state().failures).toBe(1);
  });

  it("a second report in the work turn moves no clock, before the cap or within the grace", async () => {
    const { id, child, row, report, results } = await reported();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await report(id, { outcome: "ready", summary: "Added login and its test." });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await report(id, { outcome: "needs_decision", summary: "The test run hangs." });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ ...verdictCap, reason: "The test run hangs." }));
    expect(child.alive).toBe(false);
    expect(results).toHaveLength(1);
  });

  it("a verdict within the grace of the work's own cap gets the 30 minutes too", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { minion, bindProject, minionSessions, row, childOf, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const { id } = minionSessions()[0]!;
    const child = childOf(id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_TIME_CAP_MS);
    await vi.waitFor(() => expect(child.steers).toHaveLength(1));
    await report(id, { outcome: "needs_decision", summary: "Added login." });
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    expect(row(id).minionResult).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual(verdictCap));
    expect(minion.state().failures).toBe(1);
  });

  it("a pause on the plan's usage limit does not count after the verdict either", async () => {
    const { id, child, row, sup } = await reported();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: "429 rate_limit_error retry-after-ms=18000000", timestamp: Date.now() } } as unknown as RpcEvent);
    child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
    expect(row(id).status).toBe("paused_limit");
    await vi.advanceTimersByTimeAsync(3 * MINION_TURN_CAP_MS);
    expect(row(id).minionResult).toBeUndefined();

    await sup.continueAfterLimit(id, "operator");
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(child.steers).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
  });

  it("the operator's word after the verdict takes the clock away, and a later report starts none", async () => {
    const { id, child, sup, row, report } = await reported();
    await sup.sendMessage(id, "add a test too", "steer");
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + MINION_GRACE_MS);
    await report(id, { outcome: "ready", summary: "done" });
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + MINION_GRACE_MS);
    expect(child.steers).toEqual(["add a test too"]);
    expect(child.alive).toBe(true);
    expect(row(id).minionResult).toBeUndefined();
  });

  it.each([
    ["docs", "docs_time_cap"],
    ["pr", "pr_time_cap"],
  ] as const)("a %s turn past it is told to stop, then stopped: «потрібне рішення» with %s, a failed run", async (first, code) => {
    const { id, child, row, minion } = await afterReady(first);
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    expect(child.steers).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    expect(child.alive).toBe(true);

    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ outcome: "needs_decision", code }));
    expect(child.alive).toBe(false);
    expect(row(id).status).toBe("in_review");
    expect(minion.state()).toMatchObject({ failures: 1, running: 0 });
    expect(child.prompts).toHaveLength(2);
  });

  it("a report does not stop its clock, and a turn that ends within the grace goes no further", async () => {
    const { id, child, row, minion, report } = await afterReady("docs");
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    await report(id, { outcome: "needs_decision", summary: "The spec is half written." });
    child.emit({ type: "agent_end" } as RpcEvent);
    await flush();
    expect(row(id).minionResult).toEqual({ outcome: "needs_decision", code: "docs_time_cap", reason: "The spec is half written." });
    expect(row(id).status).toBe("in_review");
    expect(child.prompts).toHaveLength(2);
    expect(minion.state().failures).toBe(1);

    // One that reported and went on working is stopped all the same.
    const hung = await afterReady("pr");
    await hung.report(hung.id, { outcome: "needs_decision", summary: "No push access." });
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS);
    await vi.waitFor(() => expect(hung.child.steers).toEqual([capPrompt]));
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await vi.waitFor(() => expect(hung.row(hung.id).minionResult).toEqual({ outcome: "needs_decision", code: "pr_time_cap", reason: "No push access." }));
    expect(hung.child.alive).toBe(false);
  });

  it("a PR that opened past it is the run's result, and the run still counts as failed", async () => {
    const { id, child, row, minion } = await afterReady("pr");
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    for (const e of prReply) child.emit(e);
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ outcome: "pr" }));
    expect(minion.state().failures).toBe(1);
  });

  it("each turn has its own", async () => {
    const { id, child, row, gate, minion } = await afterReady("docs");
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    gate.failures = [];
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    await flush();
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    for (const e of prReply) child.emit(e);
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ outcome: "pr" }));
    // Nothing of the clock outlives the run.
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + MINION_GRACE_MS);
    expect(child.steers).toEqual([]);
    expect(child.alive).toBe(true);
    expect(minion.state().failures).toBe(0);
  });

  it("the answer to «Ревізор»'s findings has one too: the check ends with the run, and no PR follows", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { minion, bindProject, minionSessions, row, childOf, report, registry, worktree, browser } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    worktree.diff.mockResolvedValue("diff --git a/src/login.ts b/src/login.ts\n+const route = '/old';\n");
    await minion.poll();
    const { id } = minionSessions()[0]!;
    const child = childOf(id);
    child.emit({ type: "agent_start" } as RpcEvent);
    await report(id, { outcome: "ready", summary: "Added login." });
    child.emit({ type: "agent_end" } as RpcEvent);
    const reviewer = () => spawns.find((x) => Array.isArray(x.opts.tools))!.child;
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(1));
    await flush();
    // The reviewer's own turn does not count: the run only waits.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    reviewer().emit({ type: "agent_start" } as RpcEvent);
    const reviewerId = registry.listSessions().find((x) => x.kind === "review")!.id;
    const blocker = { severity: "blocker", path: "src/login.ts", line: 1, title: "The form posts to the wrong route", why: "Login never succeeds.", evidence: "src/login.ts:1", confidence: "high" };
    await browser.handle(reviewerId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_review", arguments: { verdict: "needs_changes", findings: [blocker] } } });
    reviewer().emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    child.emit({ type: "agent_start" } as RpcEvent);

    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS - 60_000);
    expect(child.steers).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
    await vi.advanceTimersByTimeAsync(MINION_GRACE_MS);
    await vi.waitFor(() => expect(row(id).minionResult).toEqual({ outcome: "needs_decision", code: "review_time_cap" }));
    await flush();
    expect(row(id)).toMatchObject({ status: "in_review", check: { state: "cancelled" } });
    expect(child.alive).toBe(false);
    expect(reviewer().alive).toBe(false);
    expect(child.prompts).toHaveLength(2);
    expect(minion.state().failures).toBe(1);
  });

  it("a pause on the plan's usage limit does not count", async () => {
    const { id, child, row, sup } = await afterReady("docs");
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: "429 rate_limit_error retry-after-ms=18000000", timestamp: Date.now() } } as unknown as RpcEvent);
    child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
    expect(row(id).status).toBe("paused_limit");
    await vi.advanceTimersByTimeAsync(3 * MINION_TURN_CAP_MS);
    expect(row(id).minionResult).toBeUndefined();

    await sup.continueAfterLimit(id, "operator");
    child.emit({ type: "agent_start" } as RpcEvent);
    // Ten minutes were left.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(child.steers).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(child.steers).toEqual([capPrompt]));
  });

  it("the operator's word takes it away, from this turn and from the later ones", async () => {
    const { id, child, sup, report, gate } = await afterReady("docs");
    await sup.sendMessage(id, "skip the plan", "steer");
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + MINION_GRACE_MS);
    expect(child.steers).toEqual(["skip the plan"]);

    gate.failures = [];
    await report(id, { outcome: "ready", summary: "done" });
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    await flush();
    child.emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(MINION_TURN_CAP_MS + MINION_GRACE_MS);
    expect(child.steers).toEqual(["skip the plan"]);
    expect(child.alive).toBe(true);
  });
});

describe("`/minion` hands a session over (docs/specs/2026-11-09-minion-takeover.md)", () => {
  it("respawns the session without the ask tool, runs it to the PR, and counts it neither way", async () => {
    const { sup, bindProject, row, report, registry, minion } = make();
    bindProject("p1", false);
    card({ id: "a", projectId: "p1", autoRun: false });
    registry.setMinionSettings({ cap: 1, failures: 1 });
    vi.spyOn(sup, "docsGate").mockImplementation(async () => ({ enabled: false, failures: [] }));
    const s = await sup.createSessionFromTask("a", USER);
    const first = spawns[0]!.child;
    first.emit({ type: "agent_start" } as RpcEvent);

    await sup.sendMessage(s.id, "/minion keep the old endpoint", "steer");

    // The operator's child is stopped mid-turn without failing the session; a fresh one gets the
    // no-ask overlay and the hand-over prompt with the operator's parting words.
    expect(first.alive).toBe(false);
    expect(spawns).toHaveLength(2);
    expect(row(s.id)).toMatchObject({ minion: true });
    expect(row(s.id).status).not.toBe("error");
    const { child, opts } = spawns[1]!;
    expect(readFileSync((opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);
    expect(child.prompts).toEqual([kermanychMessagePrompt(`${minionTakeoverPrompt("keep the old endpoint")}\n\n${MINION_OUTCOME_CONTRACT}`)]);
    expect(child.prompts[0]).toContain("keep the old endpoint");
    expect(sup.getTranscript(s.id)).toContainEqual(expect.objectContaining({ kind: "notice", code: "minion_takeover_started" }));

    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await report(s.id, { outcome: "ready", summary: "Done; kept the old endpoint." })).isError).toBeFalsy();
    child.emit({ type: "agent_end" } as RpcEvent);
    await vi.waitFor(() => expect(child.prompts.at(-1)).toMatch(/open_pull_request/));
    await flush();
    turn(child, ...prReply);

    await vi.waitFor(() => expect(row(s.id).minionResult).toEqual({ outcome: "pr" }));
    expect(row(s.id).status).toBe("in_review");
    // A person started this run: the poll's failure count is neither reset nor raised.
    expect(minion.state().failures).toBe(1);
  });

  it("a hand-over run that ends without a verdict does not count toward the pause", async () => {
    const { sup, bindProject, row, minion } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1", autoRun: false });
    const s = await sup.createSessionFromTask("a", USER);
    turn(spawns[0]!.child);

    await sup.sendMessage(s.id, "/minion", "prompt");
    turn(spawns[1]!.child);

    await vi.waitFor(() => expect(row(s.id).minionResult).toEqual({ outcome: "needs_decision", code: "no_outcome" }));
    expect(row(s.id).status).toBe("in_review");
    expect(minion.state()).toMatchObject({ failures: 0 });
    expect(minion.state().pause).toBeUndefined();
  });

  it("refuses a chat, and a run that already works on its own", async () => {
    const { sup, bindProject, minion, minionSessions, registry } = make();
    bindProject("p1");
    const chat = await liveChat(sup, "p1");
    await expect(sup.sendMessage(chat.id, "/minion", "prompt")).rejects.toMatchObject({ code: "minion_takeover_unsupported" });
    expect(registry.listSessions().find((x) => x.id === chat.id)?.minion).toBeUndefined();

    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const spawned = spawns.length;
    await expect(sup.sendMessage(s!.id, "/minion", "prompt")).rejects.toMatchObject({ code: "minion_takeover_running" });
    expect(spawns).toHaveLength(spawned);
  });
});

describe("`/take` and `/deep` take a session back (docs/specs/2026-12-14-minion-needs-decision-handoff.md)", () => {
  const tools = async (browser: BrowserMcpService, id: string) =>
    ((await browser.handle(id, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);

  it("needs_decision → «Продовжити як глибокий аналіз»: the same conversation, with the ask tools, as a deep analysis", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, report, registry, browser } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const first = childOf(s!.id);
    first.emit({ type: "agent_start" } as RpcEvent);
    await report(s!.id, { outcome: "needs_decision", summary: "Which stage first: S1 alone, or S1–S3?" });
    first.emit({ type: "agent_end" } as RpcEvent);
    expect(row(s!.id).status).toBe("in_review");
    // Another run failed since: the take-back must neither reset nor raise the count.
    registry.setMinionSettings({ cap: 1, failures: 1 });
    const spawned = spawns.length;

    await sup.sendMessage(s!.id, "/deep start with S1", "prompt");

    // The minion's child is stopped without failing the session; the fresh one is no minion run.
    expect(first.alive).toBe(false);
    expect(spawns).toHaveLength(spawned + 1);
    const { child, opts } = spawns.at(-1)!;
    expect(row(s!.id).status).not.toBe("error");
    expect(row(s!.id).minion).toBeUndefined();
    expect(row(s!.id).minionResult).toBeUndefined();
    expect(row(s!.id).deepAnalysis).toBe(true);
    expect(((opts.configPaths as string[] | undefined) ?? []).map((p) => readFileSync(p, "utf8"))).not.toContain(NO_ASK_OVERLAY);
    expect((opts.hostTools as { name: string }[]).map((t) => t.name)).toEqual(["ask_decisions", "hand_to_operator", "await_reply"]);
    expect(await tools(browser, s!.id)).not.toContain("report_outcome");
    expect(child.prompts).toEqual([kermanychMessagePrompt(deepAnalysisPrompt(minionTakebackPrompt("start with S1", { deep: true }), { questionnaire: true, delegate: true }))]);
    expect(child.prompts[0]).toContain("start with S1");
    expect(sup.getTranscript(s!.id)).toContainEqual(expect.objectContaining({ kind: "notice", code: "minion_takeback_deep_started" }));
    // The card's report drops the verdict, so «потрібне рішення» leaves the card.
    await vi.waitFor(() => expect(registry.listReportOutbox().find((r) => r.taskId === "a")?.write.session.minion).toBeUndefined());

    // A turn that ends without a verdict is an ordinary turn now: no «завершив без підсумку».
    turn(child);
    await flush();
    expect(row(s!.id).minionResult).toBeUndefined();
    expect(minion.state()).toMatchObject({ failures: 1, running: 0 });
  });

  it("takes a run that still works on its own, frees its place in the cap, and refuses a session that is no minion run", async () => {
    const { minion, bindProject, minionSessions, sup, row, childOf, registry } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const first = childOf(s!.id);
    first.emit({ type: "agent_start" } as RpcEvent);
    expect(minion.state().running).toBe(1);

    await sup.sendMessage(s!.id, "/take", "prompt");

    expect(first.alive).toBe(false);
    const { child, opts } = spawns.at(-1)!;
    expect(child.prompts).toEqual([kermanychMessagePrompt(minionTakebackPrompt("", { deep: false }))]);
    expect((opts.hostTools as { name: string }[]).map((t) => t.name)).toContain("ask_decisions");
    expect(row(s!.id).minion).toBeUndefined();
    expect(row(s!.id).deepAnalysis).toBeUndefined();
    expect(sup.getTranscript(s!.id)).toContainEqual(expect.objectContaining({ kind: "notice", code: "minion_takeback_started" }));
    expect(minion.state().running).toBe(0);

    const plain = registry.createSession({ projectId: "p1", name: "n", task: "t", worktreePath: "", branch: "b" });
    await expect(sup.sendMessage(plain.id, "/take", "prompt")).rejects.toMatchObject({ code: "minion_takeback_unsupported" });
    // Taken back, the session is no minion run: `/deep` is the helper «Думай глибше» again.
    await sup.sendMessage(s!.id, "/deep check S1", "prompt");
    expect(child.prompts.at(-1)).toBe("ultrathink check S1");
  });
});

describe("a card filed from a finding", () => {
  it("tells the run its kind and brings the minion-findings rules; an ordinary card gets neither", async () => {
    const { minion, bindProject, minionSessions, registry, skills, childOf } = make();
    // The real resolution over an empty library: the default skill, with nothing set up.
    const library = new SkillsService({ cloudClient: () => ({}) } as never);
    library.readAssignments = async () => [];
    library.readSkills = async () => [];
    Object.assign(skills, { assignedFor: library.assignedFor.bind(library) });
    bindProject("p1");
    registry.setMinionSettings({ cap: 2, failures: 0 });
    card({ id: "finding", projectId: "p1", findingKind: "security", createdAt: "2026-10-23T10:01:00.000Z" });
    card({ id: "plain", projectId: "p1", createdAt: "2026-10-23T10:02:00.000Z" });

    await minion.poll();
    await minion.poll();
    const byCard = (taskId: string) => minionSessions().find((s) => s.taskId === taskId)!;

    // Stamped on the session, so a relaunch of the run gets the same rules.
    expect(byCard("finding").findingKind).toBe("security");
    const prompt = childOf(byCard("finding").id).prompts[0]!;
    const at = (text: string) => prompt.indexOf(text);
    expect(at("do finding")).toBeGreaterThan(-1);
    expect(at(minionFindingLine("security"))).toBeGreaterThan(at("do finding"));
    expect(at("## security")).toBeGreaterThan(at(minionFindingLine("security")));
    expect(at(MINION_OUTCOME_CONTRACT)).toBeGreaterThan(at("## security"));

    expect(byCard("plain").findingKind).toBeUndefined();
    const plain = childOf(byCard("plain").id).prompts[0]!;
    expect(plain).not.toContain("«Знахідка»");
    expect(plain).not.toContain("## security");
  });

  it("checks the base for the finding's files first: the run is told the commits, the finding keeps them", async () => {
    const { minion, bindProject, minionSessions, registry, worktree, childOf } = make();
    bindProject("p1");
    const reporter = registry.createSession({ projectId: "p1", name: "r", task: "t", worktreePath: "", branch: "r" });
    const f = registry.addFinding(reporter.id, { title: "Login drops the typed email", kind: "bug", context: "c", evidence: ["src/login.ts:4"], acceptanceCriteria: ["a"] });
    registry.resolveFinding(reporter.id, f.id, { status: "filed", target: { kind: "board", taskId: "finding" } });
    // The run's worktree: a real repository whose base fixed the file after the report.
    const roots: string[] = [];
    worktree.addWorktree.mockImplementation(async (_repo: string, dir: string) => {
      roots.push(dir);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src/login.ts"), "fixed");
      const later = new Date(Date.now() + 3_600_000).toISOString();
      const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_AUTHOR_DATE: later, GIT_COMMITTER_DATE: later };
      await runGit(dir, ["init", "-q"]);
      await runGit(dir, ["add", "-A"], { env });
      await runGit(dir, ["commit", "-q", "-m", "fix: keep the typed email"], { env });
    });
    try {
      card({ id: "finding", projectId: "p1", findingKind: "bug" });
      await minion.poll();
      const prompt = childOf(minionSessions()[0]!.id).prompts[0]!;
      expect(prompt).toMatch(/Kermanych checked the base branch: since the finding was reported on \d{4}-\d\d-\d\d, 1 commit changed files its evidence names \(`src\/login.ts`\):\n- [0-9a-f]{10} \S+ fix: keep the typed email/);
      expect(prompt.indexOf("Kermanych checked the base branch")).toBeGreaterThan(prompt.indexOf(minionFindingLine("bug")));
      expect(registry.findingForTask("finding")?.baseCheck).toEqual({
        at: expect.any(String),
        paths: ["src/login.ts"],
        commits: [expect.objectContaining({ subject: "fix: keep the typed email" })],
      });
    } finally {
      // The fake repository root too: nothing else in this file writes under it.
      for (const dir of roots) rmSync(dir, { recursive: true, force: true });
      rmSync("/tmp/kmq-minion-p1", { recursive: true, force: true });
    }
  });
});

describe("report_outcome", () => {
  it("is listed only for minion sessions and refused for any other", async () => {
    const { minion, bindProject, minionSessions, browser, registry, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();
    const plain = registry.createSession({ projectId: "p1", name: "n", task: "t", worktreePath: "", branch: "b" });

    const names = async (id: string) =>
      ((await browser.handle(id, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(await names(s!.id)).toContain("report_outcome");
    expect(await names(plain.id)).not.toContain("report_outcome");

    const refused = await report(plain.id, { outcome: "ready", summary: "x" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/only for «Посіпака» runs/);
  });

  it("refuses bad arguments, naming the field", async () => {
    const { minion, bindProject, minionSessions, report } = make();
    bindProject("p1");
    card({ id: "a", projectId: "p1" });
    await minion.poll();
    const [s] = minionSessions();

    const badOutcome = await report(s!.id, { outcome: "done", summary: "x" });
    expect(badOutcome).toMatchObject({ isError: true });
    expect(badOutcome.content[0]!.text).toMatch(/outcome must be one of/);
    const badSummary = await report(s!.id, { outcome: "ready", summary: "  " });
    expect(badSummary.content[0]!.text).toMatch(/summary must be/);
  });
});

describe("routes", () => {
  it("validate the cap, pause and activation", async () => {
    const { minion, bindProject, registry } = make();
    const ctl = new MinionController(minion);
    bindProject("p1", false);
    registry.upsertProject({ id: "unbound", name: "u", localRepoPath: "" });

    expect(() => ctl.update({ cap: 0 })).toThrow(BadRequestException);
    expect(() => ctl.update({ cap: "2" })).toThrow(BadRequestException);
    expect(() => ctl.update({ paused: "yes" })).toThrow(BadRequestException);
    expect(ctl.update({ cap: 3 })).toMatchObject({ cap: 3 });
    expect(ctl.update({ cap: 99 })).toMatchObject({ cap: 8 });

    expect(() => ctl.setProject("nope", { active: true })).toThrow(NotFoundException);
    expect(() => ctl.setProject("unbound", { active: true })).toThrow("project not bound");
    expect(() => ctl.setProject("p1", { active: "on" })).toThrow(BadRequestException);
    expect(ctl.setProject("p1", { active: true })).toMatchObject({ projects: ["p1"] });
    expect(ctl.get()).toMatchObject({ cap: 8, failures: 0, running: 0, projects: ["p1"] });
    expect(ctl.setProject("p1", { active: false }).projects).toEqual([]);
    await minion.poll();
  });

  it("a removed project leaves the activated list", () => {
    const { minion, bindProject, registry } = make();
    bindProject("p1");
    registry.removeProject("p1");
    expect(minion.state().projects).toEqual([]);
  });
});
