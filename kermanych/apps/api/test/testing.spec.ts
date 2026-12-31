// apps/api/test/testing.spec.ts
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): a run's MCP tools, its place outside the
// agent slots, the reports it writes, the testing copy of a branch (a real temporary repository
// with an origin behind the real WorktreeService), the chain of runs on one target, the end of a
// run, «Зупинити» of a queued run, the copies' housekeeping, the restart rule and step drafting;
// and an exploratory run (docs/specs/2026-12-06-exploratory-testing.md), whose agent records the
// flow it builds. The omp child is a FakeRpc the test drives; the cloud is an in-memory store.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HttpAdapterHost } from "@nestjs/core";
import {
  TEST_EXPLORATION_STEPS_MAX,
  TEST_RUN_CAP_MS,
  allPlanActions,
  finishedRunStatus,
  withStepResult,
  type PreviewState,
  type RpcEvent,
  type ServerEvent,
  type TestRun,
  type TestRunMessage,
  type TestScenario,
  type TestStepStatus,
} from "@kermanych/core";
import type { AuthService } from "../src/auth/auth.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { ModelsService } from "../src/models/models.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";
import { fakeDevice } from "./fake-device";

type FakeChild = { opts: Record<string, unknown>; prompts: string[]; images: unknown[][]; alive: boolean; stopped: boolean; emit: (e: RpcEvent) => void };
const instances: FakeChild[] = [];
// What a drafting or refining child (no MCP, read-only tools or none) answers to its one prompt.
let draftAnswer = "";

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    images: unknown[][] = [];
    alive = true;
    stopped = false;
    droppedFrames = 0;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor(public opts: Record<string, unknown>) {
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
      this.stopped = true;
      this.exit(0, "stopped");
    }
    isAlive() {
      return this.alive;
    }
    abort() {}
    prompt(text: string, images: unknown[] = []) {
      this.prompts.push(text);
      this.images.push(images);
      if (!this.opts.mcp && (this.opts.noTools || this.opts.tools))
        setImmediate(() => {
          this.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: draftAnswer } } as RpcEvent);
          this.emit({ type: "message_end", message: { role: "assistant" } } as RpcEvent);
          this.emit({ type: "agent_end" } as RpcEvent);
        });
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

// The cloud: scenarios and runs in memory, written the way the wrappers write them.
const store = { scenarios: [] as TestScenario[], runs: new Map<string, TestRun>(), uploads: [] as string[], messages: [] as TestRunMessage[], replies: [] as unknown[], seq: 0, compared: [] as string[][], offline: false };
vi.mock("@kermanych/cloud", () => ({
  listTestScenarios: async (_c: unknown, projectId: string) => store.scenarios.filter((s) => s.projectId === projectId),
  // Newest first, as the cloud lists them.
  listTestRuns: async (_c: unknown, projectId: string, opts: { limit?: number } = {}) =>
    [...store.runs.values()]
      .filter((r) => r.projectId === projectId)
      .reverse()
      .slice(0, opts.limit),
  insertTestRun: async (_c: unknown, r: Pick<TestRun, "projectId" | "scenarioId" | "scenarioTitle" | "target" | "status" | "plan" | "error" | "note" | "exploration">) => {
    const run: TestRun = {
      id: `run-${++store.seq}`,
      projectId: r.projectId,
      ...(r.scenarioId ? { scenarioId: r.scenarioId } : {}),
      ...(r.exploration ? { exploration: r.exploration } : {}),
      scenarioTitle: r.scenarioTitle,
      startedBy: "u1",
      target: r.target,
      status: r.status,
      plan: r.plan,
      problems: [],
      summary: "",
      filings: {},
      startedAt: new Date().toISOString(),
      ...(r.error ? { error: r.error } : {}),
      ...(r.note ? { note: r.note } : {}),
    };
    store.runs.set(run.id, run);
    return structuredClone(run);
  },
  updateTestRun: async (_c: unknown, id: string, patch: Partial<TestRun>) => {
    const cur = store.runs.get(id);
    if (!cur) throw new Error("test run not found");
    const next: Record<string, unknown> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      // The nullable columns: "" or undefined clears them (toTestRunRow).
      if ((k === "error" || k === "note" || k === "sessionId" || k === "finishedAt") && !v) delete next[k];
      else next[k] = v;
    }
    store.runs.set(id, next as TestRun);
    return structuredClone(next as TestRun);
  },
  getTestRun: async (_c: unknown, id: string) => store.runs.get(id),
  // Every project is readable here; what RLS hides is packages/cloud's own test.
  deletedTestRuns: async (_c: unknown, runs: { id: string }[]) => {
    store.compared.push(runs.map((r) => r.id));
    if (store.offline) throw new Error("fetch failed");
    return runs.map((r) => r.id).filter((id) => !store.runs.has(id));
  },
  uploadTestRunImage: async (_c: unknown, projectId: string, runId: string) => {
    const path = `${projectId}/${runId}/shot-${store.uploads.length + 1}.png`;
    store.uploads.push(path);
    return path;
  },
  // «Обговорення»: the member's message as RLS takes it; the reply as record_test_run_reply would
  // record it (its verdict applied to the plan by the migration, which testing-rls.spec.ts covers).
  insertTestRunMessage: async (_c: unknown, runId: string, input: { text: string; stepId?: string }) => {
    const m: TestRunMessage = { id: `m-${++store.seq}`, runId, author: "member", memberId: "u1", text: input.text, at: new Date().toISOString(), ...(input.stepId ? { stepId: input.stepId } : {}) };
    store.messages.push(m);
    return m;
  },
  listTestRunMessages: async (_c: unknown, runId: string) => store.messages.filter((m) => m.runId === runId),
  recordTestRunReply: async (_c: unknown, input: { runId: string; text: string; stepId?: string; verdict?: { stepId: string; status: TestStepStatus; note: string } }) => {
    store.replies.push(input);
    const run = store.runs.get(input.runId)!;
    let verdict: TestRunMessage["verdict"];
    if (input.verdict) {
      const from = allPlanActions(run.plan).find((a) => a.id === input.verdict!.stepId)!.result!;
      verdict = { stepId: input.verdict.stepId, from: from.status, to: input.verdict.status };
      const plan = withStepResult(run.plan, input.verdict.stepId, { ...from, status: input.verdict.status, note: input.verdict.note });
      store.runs.set(run.id, { ...run, plan, status: finishedRunStatus(plan) });
    }
    const m: TestRunMessage = { id: `m-${++store.seq}`, runId: input.runId, author: "agent", memberId: "u1", text: input.text, at: new Date().toISOString(), ...(input.stepId ? { stepId: input.stepId } : {}), ...(verdict ? { verdict } : {}) };
    store.messages.push(m);
    return m;
  },
  downloadTestRunImage: async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), contentType: "image/png" }),
  getTask: async () => undefined,
  patchTask: async () => undefined,
  listProjects: async () => [],
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import { TestRunRecorder } from "../src/testing/test-run-recorder";
import { TestingService } from "../src/testing/testing.service";
import { setBrowserHost, type BrowserHost } from "../src/browser/browser-host";
import { NO_ASK_OVERLAY } from "../src/minion/ask-overlay";
import { stubSkills } from "./skills-stub";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
const tokenListeners: (() => void)[] = [];
const auth = {
  current: () => ({ userId: "u1", accessToken: "t" }),
  cloudClient: () => ({}),
  onToken: (cb: () => void) => tokenListeners.push(cb),
} as unknown as AuthService;
const models = { validModel: async (m: string | undefined) => (m && ["claude-sonnet-5-5", "claude-opus-5-5"].includes(m) ? m : undefined) } as unknown as ModelsService;
// An agent-slot limit of 1: a run must start and run beside a full machine.
const resources = {
  active: () => ({ agents: 1, subagents: 2, background: false, testWorkers: 1, lowerPriority: false, watchdog: false, criticalAction: "kill" }),
  ompOverlay: async () => undefined,
  claudeEnv: () => undefined,
  promptParagraph: () => undefined,
  renice: () => {},
  onChange: () => {},
} as unknown as MachineResourcesService;

let root: string;
let origin: string;
let repo: string;

// The previews of copies and sessions: a start runs at once.
function fakePreview() {
  const byId = new Map<string, PreviewState>();
  return {
    byId,
    changes$: new Subject(),
    states: () => Object.fromEntries(byId),
    start: vi.fn((id: string) => {
      const s = { phase: "running", url: `http://localhost:5199/${id}`, services: [] } as PreviewState;
      byId.set(id, s);
      return s;
    }),
    state: (id: string) => byId.get(id) ?? null,
    settled: async (id: string) => byId.get(id) ?? null,
    info: vi.fn((id: string) => ({ state: byId.get(id) ?? null, config: { kind: "ok", services: ["web"], platforms: [] } })),
    tail: () => [],
    urlOf: (id: string) => (byId.get(id)?.phase === "running" ? `http://localhost:5199/${id}` : undefined),
    forget: vi.fn(async (id: string) => void byId.delete(id)),
    stop: async () => {},
    retire: async () => {},
    stopUnfit: async () => {},
  };
}

function fakeHost() {
  return {
    navigate: vi.fn(async (_t: unknown, url: string) => ({ url, title: "App", status: 200 })),
    screenshot: vi.fn(async () => ({ data: Buffer.from("png").toString("base64"), mimeType: "image/png" })),
    isPaused: vi.fn(() => false),
    has: vi.fn(() => true),
    close: vi.fn(),
  };
}

function make() {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "shop", localRepoPath: repo, platform: "web", defaultModel: "claude-opus-5-5" });
  const worktree = new WorktreeService();
  const preview = fakePreview();
  const host = fakeHost();
  setBrowserHost(host as unknown as BrowserHost);
  const recorder = new TestRunRecorder(auth);
  const browser = new BrowserMcpService(registry, preview as unknown as PreviewService, fakeDevice().device, http, auth, undefined, recorder);
  const sup = new SupervisorService(registry, worktree, auth, stubSkills(), models, undefined, browser, resources, undefined, http, undefined, undefined, preview as unknown as PreviewService);
  const testing = new TestingService(registry, worktree, auth, sup, preview as unknown as PreviewService, recorder, models);
  const events: ServerEvent[] = [];
  sup.events$.subscribe((e) => events.push(e));
  return { registry, preview, host, recorder, browser, sup, testing, events };
}

// «Залогінитись» is referenced by «Товар»; «Товар» cleans up after itself.
function seedScenarios() {
  const at = "2026-12-02T10:00:00Z";
  const base = { projectId: "p1", description: "", cleanup: [], createdBy: "u1", updatedBy: null, createdAt: at, updatedAt: at };
  store.scenarios = [
    { ...base, id: "s-login", title: "Залогінитись", steps: [{ id: "a", kind: "action", text: "Open /login", expected: "The form" }, { id: "b", kind: "action", text: "Sign in as адмін", expected: "The dashboard" }] },
    {
      ...base,
      id: "s-product",
      title: "Товар",
      description: "Create a product and remove it.",
      steps: [{ id: "c", kind: "scenario", scenarioId: "s-login" }, { id: "d", kind: "action", text: "Create a product", expected: "It is listed" }],
      cleanup: [{ id: "e", kind: "action", text: "Delete the product", expected: "It is gone" }],
    },
  ];
}

async function until<T>(read: () => T, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`timed out; last value: ${JSON.stringify(v)}`);
    await sleep(10);
  }
}

const runOf = (id: string) => store.runs.get(id)!;
const running = (id: string) => until(() => runOf(id), (r) => r.status === "running");
const finished = (id: string) => until(() => runOf(id), (r) => !["queued", "preparing", "running"].includes(r.status));
// The FakeRpc of a run's agent: the child launched with the run's session's MCP bearer.
const childOf = (browser: BrowserMcpService, registry: RegistryService, runId: string) => {
  const session = registry.listSessions().find((x) => x.testRun === runId)!;
  const rpc = instances.find((c) => browser.sessionFor((c.opts.mcp as { token: string } | undefined)?.token) === session.id)!;
  return { session, rpc };
};

// The agent's turn ends with its closing paragraph.
function endTurn(child: FakeChild, text: string) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } } as RpcEvent);
  child.emit({ type: "message_end", message: { role: "assistant" } } as RpcEvent);
  child.emit({ type: "agent_end" } as RpcEvent);
}

async function mcp(browser: BrowserMcpService, sessionId: string, method: string, params: Record<string, unknown> = {}) {
  return ((await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method, params })) as { result: unknown }).result;
}
const list = async (browser: BrowserMcpService, id: string) => ((await mcp(browser, id, "tools/list")) as { tools: { name: string }[] }).tools.map((t) => t.name);
const call = async (browser: BrowserMcpService, id: string, name: string, args: Record<string, unknown>) =>
  (await mcp(browser, id, "tools/call", { name, arguments: args })) as { content: { text: string }[]; isError?: boolean };

const copyDir = () => join(repo, ".worktrees", "kermanych-testing", "main");
const branchRun = (t: TestingService) => t.start({ projectId: "p1", scenarioId: "s-product", target: { kind: "branch", branch: "main" } });

beforeEach(() => {
  instances.length = 0;
  store.runs.clear();
  store.uploads.length = 0;
  store.messages.length = 0;
  store.replies.length = 0;
  store.compared.length = 0;
  store.offline = false;
  draftAnswer = "";
  seedScenarios();
  root = mkdtempSync(join(tmpdir(), "kmq-testing-"));
  origin = join(root, "origin.git");
  repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.env\n.worktrees/\n");
  writeFileSync(join(repo, "app.txt"), "v1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "v1");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "push", "-q", "origin", "main:feature/x");
  writeFileSync(join(repo, ".env"), "API=http://localhost:9000\n");
});
afterEach(() => {
  setBrowserHost(undefined);
  rmSync(root, { recursive: true, force: true });
});

describe("a run's agent", () => {
  it("is listed the run tools, the browser, credential and preview tools — no QA and no findings tools, unlike a QA tester", async () => {
    const { registry, browser, testing } = make();
    const run = await branchRun(testing);
    await running(run.id);
    const child = registry.listSessions().find((s) => s.testRun === run.id)!;
    expect(child).toMatchObject({ kind: "review", tester: true, testRun: run.id, name: "тест: Товар" });

    const t = await list(browser, child.id);
    expect(t).toEqual(expect.arrayContaining(["browser_navigate", "browser_snapshot", "browser_type_credential", "preview_start", "report_step_result", "report_test_problem"]));
    expect(t.some((n) => n === "report_qa_result" || n === "set_qa_checklist" || n === "report_finding")).toBe(false);
    expect((await call(browser, child.id, "report_finding", { title: "x" })).isError).toBe(true);

    const doer = registry.createSession({ projectId: "p1", taskId: "t1", name: "Login", task: "x", worktreePath: repo, branch: "feature/x" });
    const qa = registry.createSession({ projectId: "p1", name: "q", task: "x", worktreePath: "", branch: "", worktree: false, kind: "review", parentSessionId: doer.id, tester: true });
    const q = await list(browser, qa.id);
    expect(q).toEqual(expect.arrayContaining(["report_qa_result", "set_qa_checklist", "report_finding", "browser_type_credential"]));
    expect(q.some((n) => n === "report_step_result" || n === "report_test_problem")).toBe(false);
  });

  it("takes no agent slot and never asks", async () => {
    const { sup, registry, browser, testing } = make();
    const run = await branchRun(testing);
    await running(run.id);
    const { rpc } = childOf(browser, registry, run.id);
    rpc.emit({ type: "agent_start" } as RpcEvent);
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    expect(sup.minionSlotFree()).toBe(true);
    expect(rpc.prompts[0]).toContain("report_step_result");
    expect(rpc.prompts[0]).toContain("[kermanych-test]");
    expect(rpc.opts).toMatchObject({ cwd: copyDir(), model: "claude-sonnet-5-5", thinking: "low", tools: ["read", "grep", "glob"] });
    expect(readFileSync((rpc.opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);
  });

  it("report_step_result refuses an unknown step and records a valid one with its screenshot", async () => {
    const { registry, browser, testing, host, events } = make();
    const run = await branchRun(testing);
    await running(run.id);
    const child = registry.listSessions().find((s) => s.testRun === run.id)!;

    const unknown = await call(browser, child.id, "report_step_result", { stepId: "9", status: "passed", note: "x" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("Unknown step");
    expect((await call(browser, child.id, "report_step_result", { stepId: "1", status: "skipped", note: "x" })).isError).toBe(true);

    const out = await call(browser, child.id, "report_step_result", { stepId: "2", status: "failed", note: "The dashboard did not open.", screenshot: true });
    expect(out.isError).toBeFalsy();
    expect(host.screenshot).toHaveBeenCalledWith({ sessionId: child.id, projectId: "p1", ephemeral: true }, { fullPage: false });
    const group = runOf(run.id).plan.main[0]!;
    expect(group.kind === "group" && group.children[1]).toMatchObject({ id: "2", result: { status: "failed", note: "The dashboard did not open.", screenshot: store.uploads[0] } });
    expect(events.some((e) => e.type === "test_run_update" && e.run.id === run.id)).toBe(true);

    const problem = await call(browser, child.id, "report_test_problem", { title: "Console error", details: "TypeError on /login" });
    expect(problem.content[0]!.text).toContain("p1");
    expect(runOf(run.id).problems).toMatchObject([{ id: "p1", title: "Console error", details: "TypeError on /login" }]);
    expect((await call(browser, child.id, "browser_screenshot", { path: "docs/x.png" })).isError).toBe(true);
    // A run of a saved scenario has its steps: it does not record a flow of its own.
    const flow = await call(browser, child.id, "record_flow_step", { action: "Open the shop", expected: "The shop" });
    expect(flow.isError).toBe(true);
    expect(flow.content[0]!.text).toContain("only for exploratory runs");
  });
});

// docs/specs/2026-12-06-exploratory-testing.md: a run with no scenario — its agent explores the
// app, builds one flow and records the steps itself.
describe("an exploratory run", () => {
  const explore = (t: TestingService, hint = "") => t.start({ projectId: "p1", target: { kind: "branch", branch: "main" }, exploration: { hint } });

  it("starts with no steps; its agent is told the hint and what is covered already, and is listed the flow tools", async () => {
    const { registry, browser, testing } = make();
    // An earlier exploration built a flow nobody saved as a scenario.
    store.runs.set("run-old", {
      id: "run-old",
      projectId: "p1",
      scenarioTitle: "Замовлення: оформити",
      startedBy: "u1",
      target: { kind: "branch", branch: "main" },
      status: "passed",
      plan: { main: [], cleanup: [] },
      problems: [],
      summary: "",
      filings: {},
      startedAt: "2026-12-05T10:00:00Z",
      exploration: { hint: "", description: "" },
    });
    const run = await explore(testing, "  розділ Товари  ");
    expect(run).toMatchObject({ status: "queued", scenarioTitle: "", exploration: { hint: "розділ Товари", description: "" }, plan: { main: [], cleanup: [] } });
    expect(run).not.toHaveProperty("scenarioId");
    await running(run.id);

    const { session, rpc } = childOf(browser, registry, run.id);
    expect(session).toMatchObject({ kind: "review", tester: true, testRun: run.id, name: "дослідження: main" });
    // The tester's model; a notch more effort than a walk through known steps.
    expect(rpc.opts).toMatchObject({ cwd: copyDir(), model: "claude-sonnet-5-5", thinking: "medium" });
    const prompt = rpc.prompts[0]!;
    expect(prompt).toContain("розділ Товари");
    expect(prompt).toContain("- «Залогінитись» — Open /login → Sign in as адмін");
    expect(prompt).toContain("- «Товар» — Create a product and remove it.");
    expect(prompt).toContain("- «Замовлення: оформити»");
    expect(prompt).toContain("record_flow_step");
    expect(prompt).toContain("[kermanych-test]");

    const t = await list(browser, session.id);
    expect(t).toEqual(expect.arrayContaining(["browser_navigate", "browser_type_credential", "preview_start", "record_flow_step", "describe_flow", "report_test_problem"]));
    expect(t.some((n) => n === "report_step_result" || n === "report_finding" || n === "report_qa_result")).toBe(false);
    const given = await call(browser, session.id, "report_step_result", { stepId: "1", status: "passed", note: "x" });
    expect(given.isError).toBe(true);
    expect(given.content[0]!.text).toContain("record_flow_step");
  });

  it("records the flow step by step, names it, and ends by the verdicts of its steps", async () => {
    const { registry, browser, testing, host, events } = make();
    const run = await explore(testing);
    await running(run.id);
    const { session, rpc } = childOf(browser, registry, run.id);

    expect((await call(browser, session.id, "record_flow_step", { action: " ", expected: "x" })).isError).toBe(true);
    const noNote = await call(browser, session.id, "record_flow_step", { action: "Зберегти товар", expected: "Товар у списку", status: "failed" });
    expect(noNote.isError).toBe(true);
    expect(noNote.content[0]!.text).toContain("`note` is required");
    expect(runOf(run.id).plan.main).toEqual([]);

    await call(browser, session.id, "record_flow_step", { action: "Увійти як «admin»", expected: "Видно дашборд" });
    const failed = await call(browser, session.id, "record_flow_step", { action: "Зберегти товар", expected: "Товар у списку", status: "failed", note: "Помилка 500", screenshot: true });
    expect(failed.content[0]!.text).toContain("Recorded step 2 as failed");
    expect(host.screenshot).toHaveBeenCalledWith({ sessionId: session.id, projectId: "p1", ephemeral: true }, { fullPage: false });
    await call(browser, session.id, "record_flow_step", { action: "Видалити товар", expected: "Товару немає", cleanup: true });
    await call(browser, session.id, "report_test_problem", { title: "Кнопку «Зберегти» не видно", details: "Вона під складкою" });
    await call(browser, session.id, "describe_flow", { title: "Товар: створити", description: "Увійти й створити товар." });
    expect(events.some((e) => e.type === "test_run_update" && e.run.id === run.id && e.run.scenarioTitle === "Товар: створити")).toBe(true);

    endTurn(rpc, "Збудовано сценарій із 3 кроків; збереження падає.");
    const done = await finished(run.id);
    expect(done).toMatchObject({
      status: "failed",
      scenarioTitle: "Товар: створити",
      exploration: { hint: "", description: "Увійти й створити товар." },
      summary: "Збудовано сценарій із 3 кроків; збереження падає.",
      problems: [{ id: "p1", title: "Кнопку «Зберегти» не видно" }],
    });
    expect(done.plan.main).toMatchObject([
      { id: "1", text: "Увійти як «admin»", expected: "Видно дашборд", result: { status: "passed" } },
      { id: "2", text: "Зберегти товар", result: { status: "failed", note: "Помилка 500", screenshot: store.uploads[0] } },
    ]);
    expect(done.plan.cleanup).toMatchObject([{ id: "3", text: "Видалити товар", result: { status: "passed" } }]);
    expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged");
  });

  it("stops recording at the step limit, and «Зупинити» keeps what is recorded", async () => {
    const { registry, browser, testing } = make();
    const run = await explore(testing);
    await running(run.id);
    const { session } = childOf(browser, registry, run.id);
    for (let i = 1; i <= TEST_EXPLORATION_STEPS_MAX; i++) await call(browser, session.id, "record_flow_step", { action: `Крок ${i}`, expected: "ok" });
    const over = await call(browser, session.id, "record_flow_step", { action: "Ще один", expected: "ok" });
    expect(over.isError).toBe(true);
    expect(over.content[0]!.text).toContain("describe_flow");

    await testing.stop(run.id);
    expect(runOf(run.id).status).toBe("stopped");
    expect(runOf(run.id).plan.main).toHaveLength(TEST_EXPLORATION_STEPS_MAX);
  });

  it("ends as an error when its agent recorded no step", async () => {
    const { registry, browser, testing } = make();
    const run = await explore(testing);
    await running(run.id);
    endTurn(childOf(browser, registry, run.id).rpc, "Не вдалося відкрити застосунок.");
    expect(await finished(run.id)).toMatchObject({
      status: "error",
      error: "Агент завершив дослідження, не записавши жодного кроку",
      note: { code: "no_flow" },
      summary: "Не вдалося відкрити застосунок.",
    });
  });

  it("ends as an error with the provider's words when the model's provider ends its agent's turn", async () => {
    const { registry, browser, testing } = make();
    const run = await explore(testing);
    await running(run.id);
    const { rpc } = childOf(browser, registry, run.id);
    rpc.emit({ type: "agent_start" } as RpcEvent);
    rpc.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "400 no such model" } } as RpcEvent);
    rpc.emit({ type: "agent_end", isTerminal: true } as RpcEvent);
    expect(await finished(run.id)).toMatchObject({ status: "error", error: "400 no such model" });
  });

  it("holds its target's chain like any run", async () => {
    const { testing } = make();
    const first = await explore(testing);
    const second = await branchRun(testing);
    // The note names no title for an exploration: the UI words it in its locale.
    expect(second).toMatchObject({ status: "queued", error: 'Чекає: на гілці main іде "дослідження застосунку"', note: { code: "waiting" } });
    expect(second.note).toEqual({ code: "waiting" });
    await running(first.id);
    await testing.stop(first.id);
    await running(second.id);
    await testing.stop(second.id);
  });
});

describe("the testing copy of a branch", () => {
  it("is made from origin, reset to its latest commit before the next run, and refused «Очистити» while busy", async () => {
    const { registry, browser, testing, preview } = make();
    const first = await branchRun(testing);
    await running(first.id);
    const [copy] = testing.listCopies("p1");
    expect(copy).toMatchObject({ branch: "main", path: copyDir(), busy: true });
    expect(git(copyDir(), "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "origin/main"));
    expect(runOf(first.id).target).toMatchObject({ kind: "branch", branch: "main", commit: git(repo, "rev-parse", "origin/main") });
    expect(readFileSync(join(copyDir(), ".env"), "utf8")).toContain("API=");
    expect(preview.start).toHaveBeenCalledWith(copy!.id, { restart: true });
    await expect(testing.deleteCopy(copy!.id)).rejects.toThrow(/uses this testing copy/);

    // What the run left behind, and a new commit on origin.
    writeFileSync(join(copyDir(), "app.txt"), "edited\n");
    writeFileSync(join(copyDir(), "stray.txt"), "x\n");
    execFileSync("mkdir", ["-p", join(copyDir(), "node_modules")]);
    writeFileSync(join(copyDir(), "node_modules", "dep.js"), "x\n");
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", origin, other]);
    git(other, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "v2");
    git(other, "push", "-q", "origin", "main");

    endTurn(childOf(browser, registry, first.id).rpc, "Done.");
    await finished(first.id);
    const second = await branchRun(testing);
    await running(second.id);
    expect(testing.listCopies("p1")).toHaveLength(1);
    expect(git(copyDir(), "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
    expect(readFileSync(join(copyDir(), "app.txt"), "utf8")).toBe("v1\n");
    expect(existsSync(join(copyDir(), "stray.txt"))).toBe(false);
    expect(existsSync(join(copyDir(), "node_modules", "dep.js"))).toBe(true);
    // The run's agent works in the copy and its preview is the copy's.
    expect(registry.listSessions().find((s) => s.testRun === second.id)?.parentSessionId).toBe(copy!.id);

    endTurn(childOf(browser, registry, second.id).rpc, "Done.");
    await finished(second.id);
    await testing.deleteCopy(copy!.id);
    expect(existsSync(copyDir())).toBe(false);
    expect(testing.listCopies("p1")).toEqual([]);
    expect(preview.forget).toHaveBeenCalledWith(copy!.id);
  });

  it("housekeeping removes a copy idle for a week and one whose branch is gone on origin, and keeps a fresh one", async () => {
    const { registry, browser, testing } = make();
    for (const branch of ["main", "feature/x"]) {
      const run = await testing.start({ projectId: "p1", scenarioId: "s-product", target: { kind: "branch", branch } });
      await running(run.id);
      endTurn(childOf(browser, registry, run.id).rpc, "Done.");
      await finished(run.id);
    }
    expect(testing.listCopies("p1").map((c) => c.branch).sort()).toEqual(["feature/x", "main"]);

    git(repo, "push", "-q", "origin", "--delete", "feature/x");
    await testing.housekeeping();
    expect(testing.listCopies("p1").map((c) => c.branch)).toEqual(["main"]);
    expect(existsSync(join(repo, ".worktrees", "kermanych-testing", "feature", "x"))).toBe(false);

    await testing.housekeeping(Date.now() + 8 * 24 * 60 * 60_000);
    expect(testing.listCopies("p1")).toEqual([]);
    expect(existsSync(copyDir())).toBe(false);
  });

  it("takes the sessions of its runs and their omp conversations along when it is removed", async () => {
    const { registry, browser, testing } = make();
    const run = await branchRun(testing);
    await running(run.id);
    const { session, rpc } = childOf(browser, registry, run.id);
    const file = join(root, "omp", "1_run.jsonl");
    execFileSync("mkdir", ["-p", join(root, "omp", "1_run")]);
    writeFileSync(file, "{}\n");
    registry.updateSession(session.id, { ompSessionFile: file });
    endTurn(rpc, "Done.");
    await finished(run.id);
    expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged");

    await testing.deleteCopy(testing.listCopies("p1")[0]!.id);
    expect(registry.listSessions().find((s) => s.id === session.id)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(root, "omp", "1_run"))).toBe(false);
  });

  it("housekeeping removes the run sessions a copy removed earlier left behind", async () => {
    const { registry, browser, testing } = make();
    const run = await branchRun(testing);
    await running(run.id);
    const { session, rpc } = childOf(browser, registry, run.id);
    endTurn(rpc, "Done.");
    await finished(run.id);
    // A copy removed by an older build: the row only.
    registry.removeTestingCopy(testing.listCopies("p1")[0]!.id);

    await testing.housekeeping();
    expect(registry.listSessions().find((s) => s.id === session.id)).toBeUndefined();
  });
});

describe("a deleted run", () => {
  it("takes its agent session and omp conversation along on the machine that ran it, and leaves the other runs' alone", async () => {
    const { registry, browser, testing } = make();
    const first = await branchRun(testing);
    await running(first.id);
    const a = childOf(browser, registry, first.id);
    const file = join(root, "a.jsonl");
    writeFileSync(file, "{}\n");
    registry.updateSession(a.session.id, { ompSessionFile: file });
    endTurn(a.rpc, "Done.");
    await finished(first.id);
    const second = await branchRun(testing);
    await running(second.id);
    const b = childOf(browser, registry, second.id);
    endTurn(b.rpc, "Done.");
    await finished(second.id);

    await testing.forgetRun(first.id);
    expect(registry.listSessions().find((s) => s.id === a.session.id)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    expect(registry.listSessions().find((s) => s.id === b.session.id)?.status).toBe("merged");
    // A run another machine drove has no session here.
    await expect(testing.forgetRun("elsewhere")).resolves.toEqual({ ok: true });
  });

  // One finished run of this machine; `file` is its agent's omp conversation.
  async function finishedRun(m: ReturnType<typeof make>, name: string) {
    const run = await branchRun(m.testing);
    await running(run.id);
    const { session, rpc } = childOf(m.browser, m.registry, run.id);
    const file = join(root, `${name}.jsonl`);
    writeFileSync(file, "{}\n");
    m.registry.updateSession(session.id, { ompSessionFile: file });
    endTurn(rpc, "Done.");
    await finished(run.id);
    await until(() => m.registry.getSession(session.id)?.status, (s) => s === "merged");
    await until(() => m.registry.listLocalTestRuns().length, (n) => n === 0);
    return { id: run.id, sessionId: session.id, file };
  }

  it("on another machine is noticed by housekeeping here, in one query, and a run in progress is left alone", async () => {
    const m = make();
    const gone = await finishedRun(m, "gone");
    const kept = await finishedRun(m, "kept");
    const active = await branchRun(m.testing);
    await running(active.id);
    store.runs.delete(gone.id);
    // Deleted under its own agent: the run's end takes care of it, not housekeeping.
    const row = store.runs.get(active.id)!;
    store.runs.delete(active.id);

    await m.testing.housekeeping();
    expect(m.registry.getSession(gone.sessionId)).toBeUndefined();
    expect(existsSync(gone.file)).toBe(false);
    expect(m.registry.getSession(kept.sessionId)?.status).toBe("merged");
    expect(existsSync(kept.file)).toBe(true);
    expect(m.registry.listSessions().some((s) => s.testRun === active.id)).toBe(true);
    expect(store.compared).toEqual([[gone.id, kept.id]]);

    store.runs.set(active.id, row);
    await m.testing.stop(active.id);
  });

  it("is not assumed while the cloud cannot answer, and is looked for again once a token arrives", async () => {
    const m = make();
    const gone = await finishedRun(m, "gone");
    store.runs.delete(gone.id);

    const signedOut = vi.spyOn(auth, "current").mockReturnValue(undefined);
    const before = tokenListeners.length;
    m.testing.onModuleInit();
    await m.testing.housekeeping();
    expect(m.registry.getSession(gone.sessionId)?.status).toBe("merged");
    expect(store.compared).toEqual([]);
    signedOut.mockRestore();

    store.offline = true;
    await m.testing.housekeeping();
    expect(m.registry.getSession(gone.sessionId)?.status).toBe("merged");

    store.offline = false;
    for (const cb of tokenListeners.slice(before)) cb();
    await until(() => m.registry.getSession(gone.sessionId), (s) => !s);
    expect(existsSync(gone.file)).toBe(false);
    await m.testing.onModuleDestroy();
  });
});

describe("the runs of one target", () => {
  it("run one after another; the end of a turn closes the plan and retires the agent", async () => {
    const { registry, browser, testing, host } = make();
    const first = await branchRun(testing);
    const second = await branchRun(testing);
    expect(second).toMatchObject({ status: "queued", error: 'Чекає: на гілці main іде "Товар"', note: { code: "waiting", title: "Товар" } });
    await running(first.id);
    await sleep(50);
    expect(runOf(second.id).status).toBe("queued");
    expect(registry.listSessions().filter((s) => s.testRun)).toHaveLength(1);

    // Step 2 of «Залогінитись» failed: its group fails, step 3 is blocked by it, the cleanup is skipped.
    const { session, rpc } = childOf(browser, registry, first.id);
    await call(browser, session.id, "report_step_result", { stepId: "1", status: "passed", note: "Opened." });
    await call(browser, session.id, "report_step_result", { stepId: "2", status: "failed", note: "Wrong password." });
    endTurn(rpc, "1 passed, 1 failed: the sign-in.");
    const done = await finished(first.id);
    expect(done).toMatchObject({ status: "failed", summary: "1 passed, 1 failed: the sign-in.", sessionId: session.id });
    expect(done.finishedAt).toBeTruthy();
    expect(done.plan.main[1]).toMatchObject({ id: "3", result: { status: "blocked", blockedBy: "g1" } });
    expect(done.plan.cleanup[0]).toMatchObject({ id: "4", result: { status: "skipped" } });
    expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged");
    expect(rpc.stopped).toBe(true);
    expect(host.close).toHaveBeenCalledWith(session.id);
    expect(registry.listLocalTestRuns().map((r) => r.runId)).toEqual([second.id]);

    // The next run starts now; nothing failed in it, so what it never reached is skipped.
    await running(second.id);
    expect(runOf(second.id).error).toBeUndefined();
    const next = childOf(browser, registry, second.id);
    for (const stepId of ["1", "2", "3"]) await call(browser, next.session.id, "report_step_result", { stepId, status: "passed", note: "ok" });
    endTurn(next.rpc, "All passed.");
    const passed = await finished(second.id);
    expect(passed.status).toBe("passed");
    expect(passed.plan.cleanup[0]).toMatchObject({ result: { status: "skipped" } });
  });

  // docs/specs/2026-12-31-post-verdict-time-caps.md. `sleep` and git stay on real time.
  describe("the time cap", () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => void vi.useRealTimers());

    it("stops an agent that ran past it: the run ends as an error that says why, and the next one starts", async () => {
      const { registry, browser, testing } = make();
      const first = await branchRun(testing);
      const second = await branchRun(testing);
      await running(first.id);
      const { session, rpc } = childOf(browser, registry, first.id);
      rpc.emit({ type: "agent_start" } as RpcEvent);
      await call(browser, session.id, "report_step_result", { stepId: "1", status: "passed", note: "Opened." });

      vi.advanceTimersByTime(TEST_RUN_CAP_MS - 60_000);
      await sleep(20);
      expect(runOf(first.id).status).toBe("running");
      vi.advanceTimersByTime(60_000);
      const done = await finished(first.id);
      expect(done).toMatchObject({ status: "error", error: "Перевищено ліміт часу: 60 хв", note: { code: "time_cap" } });
      // What it had reported stays.
      expect(allPlanActions(done.plan)[0]).toMatchObject({ id: "1", result: { status: "passed" } });
      expect(rpc.stopped).toBe(true);
      await running(second.id);
      expect(registry.getSession(session.id)?.status).toBe("merged");
      await testing.stop(second.id);
    });

    it("does not count a pause on the plan's usage limit", async () => {
      const { registry, browser, sup, testing } = make();
      const run = await branchRun(testing);
      await running(run.id);
      const { session, rpc } = childOf(browser, registry, run.id);
      rpc.emit({ type: "agent_start" } as RpcEvent);
      vi.advanceTimersByTime(TEST_RUN_CAP_MS / 2);
      rpc.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: "429 rate_limit_error retry-after-ms=18000000", timestamp: Date.now() } } as unknown as RpcEvent);
      rpc.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
      expect(sup.sessionView(session.id)?.status).toBe("paused_limit");
      vi.advanceTimersByTime(2 * TEST_RUN_CAP_MS);
      await sleep(20);
      expect(runOf(run.id).status).toBe("running");

      await sup.continueAfterLimit(session.id, "operator");
      rpc.emit({ type: "agent_start" } as RpcEvent);
      vi.advanceTimersByTime(TEST_RUN_CAP_MS / 2 - 60_000);
      await sleep(20);
      expect(runOf(run.id).status).toBe("running");
      vi.advanceTimersByTime(60_000);
      expect(await finished(run.id)).toMatchObject({ status: "error", note: { code: "time_cap" } });
    });

    it("changes nothing for a run that ends in time", async () => {
      const { registry, browser, testing } = make();
      const run = await branchRun(testing);
      await running(run.id);
      const { session, rpc } = childOf(browser, registry, run.id);
      rpc.emit({ type: "agent_start" } as RpcEvent);
      vi.advanceTimersByTime(TEST_RUN_CAP_MS - 60_000);
      for (const stepId of ["1", "2", "3", "4"]) await call(browser, session.id, "report_step_result", { stepId, status: "passed", note: "ok" });
      endTurn(rpc, "All passed.");
      const done = await finished(run.id);
      expect(done).toMatchObject({ status: "passed", summary: "All passed." });
      vi.advanceTimersByTime(TEST_RUN_CAP_MS);
      await sleep(20);
      expect(runOf(run.id)).toEqual(done);
      expect(done).not.toHaveProperty("note");
    });
  });

  it("«Зупинити» of a queued run drops it from the chain without an agent", async () => {
    const { registry, browser, testing } = make();
    const first = await branchRun(testing);
    const second = await branchRun(testing);
    await running(first.id);

    await testing.stop(second.id);
    const stopped = runOf(second.id);
    expect(stopped.status).toBe("stopped");
    expect(stopped.finishedAt).toBeTruthy();
    expect(stopped.plan.cleanup[0]).toMatchObject({ result: { status: "skipped" } });
    expect(registry.listSessions().filter((s) => s.testRun)).toHaveLength(1);
    await expect(testing.stop(second.id)).rejects.toThrow(/not driven by this machine/);

    endTurn(childOf(browser, registry, first.id).rpc, "Done.");
    await finished(first.id);
    expect(registry.listSessions().filter((s) => s.testRun)).toHaveLength(1);
    expect(registry.listLocalTestRuns()).toEqual([]);
  });

  it("an api restart ends what the previous process left running and retires its agent", async () => {
    const { registry, browser: before, testing, events } = make();
    const left = await branchRun(testing);
    await running(left.id);
    const { session } = childOf(before, registry, left.id);

    // A fresh process over the same registry and cloud.
    const recorder = new TestRunRecorder(auth);
    const browser = new BrowserMcpService(registry, fakePreview() as unknown as PreviewService, fakeDevice().device, http, auth, undefined, recorder);
    const sup = new SupervisorService(registry, new WorktreeService(), auth, stubSkills(), models, undefined, browser, resources);
    const after = new TestingService(registry, new WorktreeService(), auth, sup, fakePreview() as unknown as PreviewService, recorder, models);
    sup.events$.subscribe((e) => events.push(e));
    after.onModuleInit();
    await until(() => runOf(left.id).status, (s) => s === "error");
    await after.onModuleDestroy();

    expect(runOf(left.id)).toMatchObject({ status: "error", error: "Kermanych restarted during the run" });
    expect(runOf(left.id).plan.cleanup[0]).toMatchObject({ result: { status: "skipped" } });
    expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged");
    expect(registry.listLocalTestRuns()).toEqual([]);
  });
});

describe("a run on an open session", () => {
  it("drives the session's worktree and preview, queues behind its own runs and is refused beside a QA run", async () => {
    const { registry, browser, testing, preview } = make();
    const doer = registry.createSession({ projectId: "p1", name: "Кошик", task: "x", worktreePath: repo, branch: "feature/cart" });
    registry.updateSession(doer.id, { status: "done" });
    const target = { kind: "session" as const, sessionId: doer.id };

    const run = await testing.start({ projectId: "p1", scenarioId: "s-product", target });
    expect(run.target).toEqual({ kind: "session", sessionId: doer.id, sessionName: "Кошик", branch: "feature/cart" });
    const queued = await testing.start({ projectId: "p1", scenarioId: "s-product", target });
    expect(queued).toMatchObject({ status: "queued", error: 'Чекає: у сесії «Кошик» іде "Товар"', note: { code: "waiting", title: "Товар" } });
    await running(run.id);
    expect(preview.start).toHaveBeenCalledWith(doer.id, { restart: false });
    const { session, rpc } = childOf(browser, registry, run.id);
    expect(session.parentSessionId).toBe(doer.id);
    expect(rpc.opts.cwd).toBe(repo);
    await testing.stop(queued.id);

    const qa = registry.createSession({ projectId: "p1", name: "q", task: "x", worktreePath: "", branch: "", worktree: false, kind: "review", parentSessionId: doer.id, tester: true });
    await expect(testing.start({ projectId: "p1", scenarioId: "s-product", target })).rejects.toThrow(/«Тестувальник» run of this session is open/);
    registry.updateSession(qa.id, { status: "merged" });
    await testing.stop(run.id);
    expect(runOf(run.id).status).toBe("stopped");
    expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged");
  });
});

describe("step drafting", () => {
  it("drafts in the project's checkout with read-only tools, on the tester's fast model, knowing the accounts by name only", async () => {
    const { testing, registry } = make();
    registry.setTesterSettings("p1", {
      loginPath: "/sign-in",
      notes: "Не чіпати чужі товари",
      accounts: [{ id: "acc1", name: "admin", login: "admin@shop.test", password: "s3cret-pass", note: "повні права" }],
      model: "",
      effort: "",
    });
    draftAnswer =
      'Here are the steps:\n{"steps":[{"kind":"scenario","scenarioId":"s-login"},{"kind":"action","text":"Створити товар","expected":"Товар у списку"},{"kind":"scenario","scenarioId":"nope"}],"warnings":["Акаунта з роллю owner немає"]}';
    const drafted = await testing.draftSteps("p1", "залогінитись як owner → створити товар");
    expect(drafted.steps).toMatchObject([
      { kind: "scenario", scenarioId: "s-login" },
      { kind: "action", text: "Створити товар", expected: "Товар у списку" },
    ]);
    expect(drafted.warnings).toEqual(["Акаунта з роллю owner немає"]);
    const child = instances.find((c) => !c.opts.mcp)!;
    expect(child.opts).toMatchObject({ cwd: repo, tools: ["read", "grep", "glob"], thinking: "low", model: "claude-sonnet-5-5" });
    expect(child.opts.noTools).toBeUndefined();
    const prompt = child.prompts[0]!;
    expect(prompt).toContain("`s-login`: Залогінитись");
    expect(prompt).toContain("- «admin» — повні права");
    expect(prompt).toContain("Sign-in page: /sign-in");
    expect(prompt).toContain("Не чіпати чужі товари");
    expect(prompt).not.toContain("admin@shop.test");
    expect(prompt).not.toContain("s3cret-pass");
    expect(child.stopped).toBe(true);

    draftAnswer = "I cannot help with that.";
    await expect(testing.draftSteps("p1", "щось")).rejects.toMatchObject({ code: "testing_draft_unreadable" });
  });

  it("drafts without tools in the home folder when the project has no checkout on this machine", async () => {
    const { testing, registry } = make();
    registry.upsertProject({ id: "p1", name: "shop", localRepoPath: join(root, "gone"), platform: "web", defaultModel: "claude-opus-5-5" });
    draftAnswer = '{"steps":[{"kind":"action","text":"Відкрити магазин","expected":"Головна"}],"warnings":[]}';
    await testing.draftSteps("p1", "відкрити магазин");
    const child = instances.find((c) => !c.opts.mcp)!;
    expect(child.opts).toMatchObject({ noTools: true });
    expect(child.prompts[0]).toContain("You cannot see the app");
  });
});

describe("refining steps from a run", () => {
  it("asks with the run's verdicts and notes for the scenario's own steps and returns only real changes", async () => {
    const { testing } = make();
    const at = "2026-12-03T12:00:00Z";
    store.runs.set("run-done", {
      id: "run-done",
      projectId: "p1",
      scenarioId: "s-product",
      scenarioTitle: "Товар",
      startedBy: "u1",
      target: { kind: "branch", branch: "main" },
      status: "failed",
      plan: {
        main: [
          { kind: "group", id: "g1", scenarioId: "s-login", title: "Залогінитись", children: [{ kind: "action", id: "1", text: "Open /login", expected: "The form", result: { status: "passed", note: "ok", at } }] },
          { kind: "action", id: "2", text: "Create a product", expected: "It is listed", result: { status: "failed", note: "There is no Create button in the list: it is under «+ Новий товар»", at } },
        ],
        cleanup: [],
      },
      problems: [],
      summary: "1 passed, 1 failed",
      filings: {},
      startedAt: at,
      finishedAt: at,
    });
    const scenario = store.scenarios.find((s) => s.id === "s-product")!;
    draftAnswer =
      '{"changes":[{"stepId":"d","text":"Press «+ Новий товар» and save a product","expected":"It is listed","reason":"The button is named «+ Новий товар»"},{"stepId":"e","text":"Delete the product","expected":"It is gone"}],"warnings":[]}';
    const refined = await testing.refineSteps({ projectId: "p1", runId: "run-done", scenarioId: "s-product", title: scenario.title, description: scenario.description, steps: scenario.steps, cleanup: scenario.cleanup });
    expect(refined).toEqual({
      changes: [{ stepId: "d", text: "Press «+ Новий товар» and save a product", expected: "It is listed", reason: "The button is named «+ Новий товар»" }],
      warnings: [],
    });
    const prompt = instances.find((c) => !c.opts.mcp)!.prompts[0]!;
    expect(prompt).toContain("- `d`: Create a product — expected: It is listed");
    expect(prompt).toContain("verdict: FAILED\n  agent's note: There is no Create button in the list");
    expect(prompt).not.toContain("Open /login — expected");
    expect(prompt).toContain("1 passed, 1 failed");

    await expect(testing.refineSteps({ projectId: "p1", runId: "run-done", scenarioId: "s-other", title: "", description: "", steps: scenario.steps, cleanup: [] })).rejects.toThrow(
      "this run did not walk the scenario's steps",
    );
  });
});

// docs/specs/2026-12-14-testing-verdict-dispute.md
describe("disputing a verdict in a finished run's «Обговорення»", () => {
  const at = "2026-12-14T10:00:00Z";
  function seedFinished(status: TestRun["status"] = "failed"): TestRun {
    const run: TestRun = {
      id: "run-done",
      projectId: "p1",
      scenarioId: "s-product",
      scenarioTitle: "Товар",
      startedBy: "u-teammate",
      target: { kind: "branch", branch: "main" },
      status,
      plan: {
        main: [
          { kind: "action", id: "1", text: "Open /login", expected: "The form", result: { status: "passed", note: "ok", at } },
          { kind: "action", id: "2", text: "Create a product", expected: "It is listed", result: { status: "failed", note: "The list is empty", screenshot: "p1/run-done/s.png", at } },
          { kind: "action", id: "3", text: "Deactivate it", expected: "", result: { status: "skipped", note: "", at } },
        ],
        cleanup: [],
      },
      problems: [],
      summary: "1 passed, 1 failed",
      filings: {},
      startedAt: at,
      finishedAt: at,
    };
    store.runs.set(run.id, run);
    return run;
  }

  it("saves the member's message, asks the tester's model with the run, the discussion and the screenshot, and records the changed verdict", async () => {
    const { testing, registry, events } = make();
    registry.setTesterSettings("p1", { loginPath: "", notes: "", accounts: [], model: "", effort: "" });
    seedFinished();
    draftAnswer = '{"reply":"Так, товар на другій сторінці списку.","verdict":{"stepId":"2","status":"passed","note":"Товар є на другій сторінці"}}';
    const out = await testing.discuss("run-done", { text: "  Товар на другій сторінці  ", stepId: "2" });

    expect(out.message).toMatchObject({ author: "member", text: "Товар на другій сторінці", stepId: "2" });
    expect(out.reply).toMatchObject({ author: "agent", text: "Так, товар на другій сторінці списку.", verdict: { stepId: "2", from: "failed", to: "passed" } });
    expect(store.replies).toEqual([{ runId: "run-done", text: "Так, товар на другій сторінці списку.", stepId: "2", verdict: { stepId: "2", status: "passed", note: "Товар є на другій сторінці" } }]);
    expect(out.run.status).toBe("passed");
    expect(events).toContainEqual({ type: "test_run_update", run: out.run });

    const child = instances.find((c) => !c.opts.mcp)!;
    // The tester's model, read-only tools in the checkout, and more effort than a draft when none is set.
    expect(child.opts).toMatchObject({ cwd: repo, tools: ["read", "grep", "glob"], model: "claude-sonnet-5-5", thinking: "medium" });
    expect(child.prompts[0]).toContain("- step `2`: Create a product — expected: It is listed\n  verdict: FAILED (a screenshot was taken)\n  your note: The list is empty");
    expect(child.prompts[0]).toContain("Member [about step `2`]: Товар на другій сторінці");
    expect(child.images[0]).toEqual([{ data: Buffer.from([137, 80, 78, 71]).toString("base64"), mimeType: "image/png" }]);
    expect(child.stopped).toBe(true);
  });

  it("keeps the verdict when the agent holds it, on the testing settings' effort", async () => {
    const { testing, registry } = make();
    registry.setTesterSettings("p1", { loginPath: "", notes: "", accounts: [], model: "", effort: "high" });
    seedFinished();
    draftAnswer = '{"reply":"Ні: на скріншоті список порожній.","verdict":null}';
    const out = await testing.discuss("run-done", { text: "Це не помилка" });
    expect(out.reply.verdict).toBeUndefined();
    expect(out.run.status).toBe("failed");
    expect(instances.find((c) => !c.opts.mcp)!.opts.thinking).toBe("high");
    // About the run as a whole: no screenshot.
    expect(instances.find((c) => !c.opts.mcp)!.images[0]).toEqual([]);
  });

  it("refuses an active run and a step with no verdict of the agent's; an unreadable answer keeps the member's message", async () => {
    const { testing } = make();
    seedFinished("running");
    await expect(testing.discuss("run-done", { text: "x" })).rejects.toThrow("the run has not ended yet");
    seedFinished();
    await expect(testing.discuss("run-done", { text: "x", stepId: "3" })).rejects.toThrow("step 3 has no verdict of the agent's to dispute");
    await expect(testing.discuss("run-done", { text: "   " })).rejects.toThrow("write a message first");
    expect(store.messages).toEqual([]);

    draftAnswer = "I am not sure.";
    await expect(testing.discuss("run-done", { text: "Перевір ще раз", stepId: "2" })).rejects.toMatchObject({ code: "testing_reply_unreadable" });
    expect(store.messages.map((m) => m.author)).toEqual(["member"]);
    expect(store.replies).toEqual([]);
  });
});
