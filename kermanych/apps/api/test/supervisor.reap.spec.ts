import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { RpcEvent } from "@kermanych/core";

// Every spawned child, its stop flag, its liveness, and the supervisor's event callback so a
// test can drive it to a running status. Mirrors the FakeRpc idiom of supervisor.restart /
// supervisor.effort — stop() also flips `alive`, which is what a real stopped child reports,
// and replays what a real omp does on stdin EOF: one non-interactive `setWidget` UI request,
// then a clean exit (code 0).
type FakeChild = { stopped: boolean; alive: boolean; emit: (e: RpcEvent) => void };
const instances: FakeChild[] = [];

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    stopped = false;
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor(_opts: unknown) {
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
      return { sessionId: "omp-1", sessionFile: "/tmp/s.jsonl" };
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async stop() {
      this.stopped = true;
      this.alive = false;
      this.emit({ type: "extension_ui_request", id: "w1", method: "setWidget", widgetKey: "autoresearch" } as unknown as RpcEvent);
      this.exit(0, "omp child exited (code 0) before completing request");
    }
    isAlive() {
      return this.alive;
    }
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
import { RpcChatPool } from "../src/assistant/rpc-chat-pool";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";

const TTL_MS = 15 * 60_000;

function make() {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills());
  return { sup, registry };
}

// A live child on a dormant "done" row — the resume-on-first-send path the restart/effort
// specs use, so no cloud round trip is needed. The FakeRpc emits nothing, so the session sits
// idle at "done" after the send, which is exactly the state the reaper is meant to collect.
async function liveDoneSession(sup: SupervisorService, registry: RegistryService): Promise<string> {
  const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
  registry.updateSession(s.id, { ompSessionFile: "/tmp/s.jsonl", status: "done" });
  await sup.sendMessage(s.id, "go", "follow_up");
  return s.id;
}

// reapIdleChildren is private and takes an injectable clock, so the test drives it directly
// with a `now` past/under the TTL rather than waiting on the real 60s interval.
type Reapable = { reapIdleChildren(now?: number): void };
function reap(sup: SupervisorService, now: number): void {
  // Privacy is compile-only and the reaper is a background janitor with no public trigger, so
  // this DI/test seam casts once, to a named local, rather than inline member access.
  const reapable = sup as unknown as Reapable;
  reapable.reapIdleChildren(now);
}

beforeEach(() => {
  instances.length = 0;
});

describe("reapIdleChildren", () => {
  it("stops the resident child of an idle finished session, keeps its transcript, and respawns on the next send", async () => {
    const { sup, registry } = make();
    const id = await liveDoneSession(sup, registry);
    expect(instances).toHaveLength(1);

    const before = sup.getTranscript(id);
    // Real history, not the "session inactive" dormant notice.
    expect(before.some((e) => e.id === "dormant")).toBe(false);
    expect(before.some((e) => e.kind === "user_text")).toBe(true);

    reap(sup, Date.now() + TTL_MS + 1_000);

    expect(instances[0].stopped).toBe(true);
    // The Live stayed: getTranscript still serves the rendered history with no rehydrate.
    expect(sup.getTranscript(id)).toEqual(before);

    // A follow-up transparently respawns a fresh child (liveOrResume drops the dead one).
    await sup.sendMessage(id, "again", "follow_up");
    expect(instances).toHaveLength(2);
    expect(instances[1].stopped).toBe(false);
  });

  it("never stops a session that is actively working", async () => {
    const { sup, registry } = make();
    await liveDoneSession(sup, registry);
    // Drive it into a running tool status via the supervisor's own event path.
    instances[0].emit({ type: "tool_execution_start", toolName: "bash" } as unknown as RpcEvent);

    reap(sup, Date.now() + TTL_MS + 1_000);

    expect(instances[0].stopped).toBe(false);
  });

  it("never stops a child touched within the TTL", async () => {
    const { sup, registry } = make();
    await liveDoneSession(sup, registry);

    // Cutoff (now - TTL) sits 15 min in the past; the child was created just now.
    reap(sup, Date.now());

    expect(instances[0].stopped).toBe(false);
  });

  it("is idempotent — an already-reaped (dead) child is skipped, not stopped twice", async () => {
    const { sup, registry } = make();
    await liveDoneSession(sup, registry);
    reap(sup, Date.now() + TTL_MS + 1_000);
    expect(instances[0].stopped).toBe(true);

    instances[0].stopped = false; // observe whether a second pass touches the dead child
    reap(sup, Date.now() + TTL_MS + 1_000);

    expect(instances[0].stopped).toBe(false);
  });

  it("leaves a reaped resumed session at done when omp sends a frame while shutting down", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/s.jsonl", status: "done" });
    // Opening a dormant session's history wakes it without a send.
    await sup.resume(s.id);

    reap(sup, Date.now() + TTL_MS + 1_000);

    expect(instances[0].stopped).toBe(true);
    expect(registry.listSessions().find((x) => x.id === s.id)?.status).toBe("done");
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)?.status).toBe("done");
  });
});

// Seams into what the timers drive: the live children's clocks, and the cap's own check.
type Seams = {
  map: Map<string, { turnPending?: boolean; live: { lastEventAt?: number } }>;
  capResident(now?: number): void;
};
const seams = (sup: SupervisorService) => sup as unknown as Seams;

describe("reapIdleChildren of a session waiting at a conflict or after an error", () => {
  it("stops the child and keeps the status", async () => {
    const { sup, registry } = make();
    const id = await liveDoneSession(sup, registry);
    const s = seams(sup).map.get(id)! as unknown as { live: { status: string }; state: { status: string } };
    s.live.status = "conflict";
    s.state.status = "conflict";

    reap(sup, Date.now() + TTL_MS + 1_000);

    expect(instances[0].stopped).toBe(true);
    expect(sup.snapshot().sessions.find((x) => x.id === id)?.status).toBe("conflict");
  });
});

// «Ресурси машини», decision 4 of docs/specs/2026-12-17-performance-16gb.md: past the cap the
// least recently active child outside a turn is stopped — never one in a running turn, one
// holding an open form, or the most recently active of all.
describe("the resident cap", () => {
  const questions = [{ id: "q", header: "Q", question: "Що?", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], recommended: 0 }];

  function capped() {
    const registry = new RegistryService(":memory:");
    const worktree = {
      isGitRepo: vi.fn().mockResolvedValue(true),
      currentBranch: vi.fn().mockResolvedValue("main"),
    } as unknown as WorktreeService;
    // Set once the children are up: a cap from the start would already stop them one by one.
    let cap: number | null = null;
    const resources = {
      active: () => ({ agents: 64, residentChildren: cap }),
      onChange() {},
      ompOverlay: async () => undefined,
      promptParagraph: () => undefined,
      renice() {},
    } as unknown as MachineResourcesService;
    const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills(), undefined as never, undefined, undefined, resources);
    registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    // An agent whose child is up and whose last activity was at `at`.
    const agent = async (name: string, at: number) => {
      const s = registry.createSession({ projectId: "p1", name, task: "t", worktreePath: `/tmp/${name}`, branch: `feature/${name}` });
      registry.updateSession(s.id, { ompSessionFile: `/tmp/${name}.jsonl`, status: "done" });
      await sup.sendMessage(s.id, "go", "follow_up");
      const l = seams(sup).map.get(s.id)!;
      l.turnPending = false;
      l.live.lastEventAt = at;
      return { id: s.id, child: instances.at(-1)! };
    };
    return { sup, registry, agent, setCap: (n: number) => (cap = n) };
  }

  it("never stops a running child, one holding a form, or the most recent; stops the least recently active", async () => {
    const now = Date.now();
    const { sup, agent, setCap } = capped();
    const running = await agent("run", now);
    running.child.emit({ type: "tool_execution_start", toolName: "bash", toolCallId: "b1" } as unknown as RpcEvent);
    const form = await agent("form", now - 60 * 60_000);
    form.child.emit({ type: "host_tool_call", id: "h1", toolCallId: "t1", toolName: "ask_decisions", arguments: { questions } } as unknown as RpcEvent);
    form.child.emit({ type: "tool_execution_start", toolName: "ask_decisions", toolCallId: "t1" } as unknown as RpcEvent);
    seams(sup).map.get(form.id)!.live.lastEventAt = now - 60 * 60_000;
    const oldest = await agent("old", now - 30 * 60_000);
    const older = await agent("older", now - 20 * 60_000);
    const recent = await agent("recent", now - 10 * 60_000);

    setCap(1);
    seams(sup).capResident(now);

    expect(oldest.child.stopped).toBe(true);
    expect(older.child.stopped).toBe(true);
    expect(running.child.stopped).toBe(false);
    expect(form.child.stopped).toBe(false);
    expect(recent.child.stopped).toBe(false);
    expect(sup.snapshot().sessions.find((x) => x.id === oldest.id)?.status).toBe("done");
  });

  it("keeps the most recently active child even when a chat must go to make room", async () => {
    const now = Date.now();
    const { sup, registry, agent, setCap } = capped();
    const pool = new RpcChatPool({ label: "test chat", turnTimeoutMs: 1_000, registry });
    const chat = await pool.child("k", () => ({ opts: { cwd: "/tmp" } }));
    chat.lastAt = now - 60 * 60_000;
    const chatChild = instances.at(-1)!;
    const old = await agent("old", now - 30 * 60_000);
    const newest = await agent("newest", now - 10 * 60_000);

    setCap(1);
    seams(sup).capResident(now);

    expect(old.child.stopped).toBe(true);
    expect(newest.child.stopped).toBe(false);
    expect(chatChild.stopped).toBe(true);
    await pool.dropAll();
  });
});

// decision 3: a chat used once and left is stopped by the pool's own timer, with no next ask.
describe("a chat pool child idle past 15 minutes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is stopped by the timer, and the next ask starts a fresh one", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const pool = new RpcChatPool({ label: "test chat", turnTimeoutMs: 1_000, registry: new RegistryService(":memory:") });
    await pool.child("k", () => ({ opts: { cwd: "/tmp" } }));
    const first = instances.at(-1)!;

    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(first.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(first.stopped).toBe(true);
    expect(pool.idleChildren()).toEqual([]);

    await pool.child("k", () => ({ opts: { cwd: "/tmp" } }));
    expect(instances).toHaveLength(2);
    expect(instances[1].stopped).toBe(false);
    await pool.dropAll();
  });
});
