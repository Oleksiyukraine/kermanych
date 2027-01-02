import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";
import { STALL_NOTIFY_MS, type RpcEvent, type ServerEvent, type Session } from "@kermanych/core";

// The stall heartbeat (`lastEventAt`) must reflect GENUINE agent progress, never the
// supervisor's own 2s get_state poll. If a poll reply refreshed it, a wedged turn (the omp
// child answers get_state but the agent run died with no terminal agent_end) would look alive
// forever and the UI stall banner + restart would never appear. These tests pin that contract.
type FakeChild = { emit?: (e: RpcEvent) => void };
const instances: FakeChild[] = [];
// Controls what the faked omp reports for get_state().isStreaming: true = a run is active — for as
// long as a provider that went silent is awaited, too — false = no active run. `background`: a
// background job can still wake the agent.
let streaming: boolean | undefined;
let background = false;
let alive = true;

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    emit?: (e: RpcEvent) => void;
    constructor(_opts: unknown) { instances.push(this as unknown as FakeChild); }
    onEvent(cb: (e: RpcEvent) => void) { this.emit = cb; }
    onExit() {}
    async start() {}
    async getState() {
      if (!alive) throw new Error("omp did not respond");
      return { isStreaming: streaming, hasPendingAsyncWork: background, sessionId: "omp-1", sessionFile: "/tmp/s.jsonl" };
    }
    async getAllMessages() { return []; }
    async switchSession() {}
    async stop() {}
    isAlive() { return true; }
    prompt() {}
    followUp() {}
    steer() {}
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

function make() {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills());
  return { sup, registry };
}

// Bring a session's omp child live (via the resume-on-send path) so its onEvent callback is
// wired and we can drive omp events by hand.
async function liveSession(sup: SupervisorService, registry: RegistryService): Promise<string> {
  const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
  registry.updateSession(s.id, { ompSessionFile: "/tmp/s.jsonl", status: "done" });
  await sup.sendMessage(s.id, "go", "follow_up");
  return s.id;
}

const heartbeat = (sup: SupervisorService, id: string): number | undefined =>
  sup.snapshot().sessions.find((s) => s.id === id)?.lastEventAt;

beforeEach(() => {
  instances.length = 0;
  streaming = undefined;
  background = false;
  alive = true;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("stall heartbeat", () => {
  it("ignores get_state response frames but records genuine agent events", async () => {
    const { sup, registry } = make();
    const id = await liveSession(sup, registry);
    const emit = instances[0].emit!;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    emit({ type: "turn_start" }); // status -> thinking; heartbeat stamped now
    const t0 = Date.now();
    expect(heartbeat(sup, id)).toBe(t0);

    // 30s elapse while only the supervisor's own poll answers (no agent events).
    vi.setSystemTime(new Date(t0 + 30_000));
    emit({ type: "response", command: "get_state", success: true });
    expect(heartbeat(sup, id)).toBe(t0); // the poll reply must NOT count as progress

    // A real agent event still advances the heartbeat.
    emit({ type: "message_start" });
    expect(heartbeat(sup, id)).toBe(t0 + 30_000);
  });

  it("moves the clock without an event only while a tool runs or a background job is awaited", async () => {
    const { sup, registry } = make();
    const id = await liveSession(sup, registry);
    const emit = instances[0].emit!;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(2_000_000));
    emit({ type: "turn_start" }); // status thinking -> 2s get_state poll begins
    const start = Date.now();
    // omp awaits a provider that went silent: it reports an active run, and the clock ages.
    streaming = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeat(sup, id)).toBe(start);

    // Two tools at once: the first one's end leaves the status at «thinking» while the second runs on.
    emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "sleep 400" } });
    emit({ type: "tool_execution_start", toolCallId: "t2", toolName: "read", args: { path: "a" } });
    emit({ type: "tool_execution_end", toolCallId: "t2", toolName: "read", result: { content: [] } });
    await vi.advanceTimersByTimeAsync(400_000);
    expect(heartbeat(sup, id)).toBe(Date.now());

    // omp moved the command to the background and ended its run to wait for it.
    emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [] } });
    emit({ type: "agent_end", isTerminal: false });
    streaming = false;
    background = true;
    await vi.advanceTimersByTimeAsync(400_000);
    expect(heartbeat(sup, id)).toBe(Date.now());

    // The job is gone and no terminal agent_end came: nothing is left to wait for.
    background = false;
    const last = Date.now();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeat(sup, id)).toBe(last);
  });

  it("counts omp's wait before a retry as no silence, and a message steered into a silent turn as no sign of life", async () => {
    const { sup, registry } = make();
    const id = await liveSession(sup, registry);
    const emit = instances[0].emit!;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(3_000_000));
    streaming = true;
    emit({ type: "turn_start" });
    emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 240_000, errorMessage: "429" });
    await vi.advanceTimersByTimeAsync(240_000);
    const resumed = heartbeat(sup, id)!;
    expect(Date.now() - resumed).toBeLessThanOrEqual(2_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await sup.sendMessage(id, "are you there?", "steer");
    expect(heartbeat(sup, id)).toBe(resumed);
  });
});

// docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md
describe("the watchdog of silent turns", () => {
  async function watched() {
    const { sup, registry } = make();
    const id = await liveSession(sup, registry);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(5_000_000));
    await sup.onModuleInit();
    // How often the mark was put on: what a window or the phone notifies on.
    let marked = 0;
    let last: Session | undefined;
    sup.events$.subscribe((e: ServerEvent) => {
      if (e.type !== "session_update" || e.session.id !== id) return;
      if (e.session.stalled && !last?.stalled) marked++;
      last = e.session;
    });
    streaming = true;
    const emit = instances[0].emit!;
    emit({ type: "agent_start" });
    return { sup, id, emit, marks: () => marked, row: () => sup.snapshot().sessions.find((s) => s.id === id)! };
  }

  it("marks a turn silent past the threshold once, until its next event", async () => {
    const w = await watched();
    await vi.advanceTimersByTimeAsync(STALL_NOTIFY_MS - 20_000);
    expect(w.row().stalled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(w.row()).toMatchObject({ status: "thinking", stalled: true });
    // The same stall, looked at for an hour more.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(w.marks()).toBe(1);

    w.emit({ type: "message_update", message: { role: "assistant" } });
    expect(w.row().stalled).toBeUndefined();
    // A new silence is a new stall.
    await vi.advanceTimersByTimeAsync(STALL_NOTIFY_MS + 20_000);
    expect(w.marks()).toBe(2);
    w.emit({ type: "agent_end" });
    expect(w.row()).toMatchObject({ status: "done" });
    expect(w.row().stalled).toBeUndefined();
    await w.sup.onModuleDestroy();
  });

  it("marks a turn whose omp stopped answering in the middle of a tool", async () => {
    const w = await watched();
    w.emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "x" } });
    alive = false;
    await vi.advanceTimersByTimeAsync(STALL_NOTIFY_MS + 20_000);
    expect(w.row()).toMatchObject({ status: "tool", stalled: true });
    await w.sup.onModuleDestroy();
  });

  it("leaves alone a running tool, a question to the operator, a pause on the plan's limit and the machine's sleep", async () => {
    const w = await watched();
    w.emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "sleep 400" } });
    await vi.advanceTimersByTimeAsync(2 * STALL_NOTIFY_MS);
    w.emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [] } });

    // Hours pass with no tick at all: the machine slept, the turn did not hang.
    vi.setSystemTime(new Date(Date.now() + 8 * 60 * 60_000));
    await vi.advanceTimersByTimeAsync(STALL_NOTIFY_MS - 30_000);
    expect(w.row().stalled).toBeUndefined();

    w.emit({ type: "extension_ui_request", id: "u1", method: "confirm" });
    await vi.advanceTimersByTimeAsync(2 * STALL_NOTIFY_MS);
    expect(w.row()).toMatchObject({ status: "waiting_input" });

    w.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"limit"}} retry-after-ms=3600000' } });
    w.emit({ type: "agent_end", isTerminal: true });
    expect(w.row().status).toBe("paused_limit");
    await vi.advanceTimersByTimeAsync(2 * STALL_NOTIFY_MS);
    expect(w.marks()).toBe(0);
    await w.sup.onModuleDestroy();
  });
});
