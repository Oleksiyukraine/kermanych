// apps/api/test/supervisor.native-slots.spec.ts
// A native session holds an agent slot for its turn, not for its TUI, and a resting TUI stops like
// a resting managed child (docs/specs/2026-12-31-native-slot-by-turn.md). The real
// NativeSessionService runs over a fake pty and is driven by its hooks; managed children are FakeRpc.
import { setImmediate as nextMacrotask } from "node:timers/promises";
import { Subject } from "rxjs";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, RpcEvent, Session, TerminalInfo } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";
import type { TerminalEvent, TerminalService } from "../src/terminal/terminal.service";

type FakeChild = { prompts: string[]; alive: boolean; emit: (e: RpcEvent) => void };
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

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { NativeSessionService, READY_TIMEOUT_MS } from "../src/native/native-session.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const MIN = 60_000;

type Inner = {
  launch(session: Session, project: Project): Promise<Session>;
  reapIdleNative(now?: number): void;
  capResident(now?: number): void;
  map: Map<string, { live: { lastEventAt?: number } }>;
};

function make() {
  let agents = 2;
  let residentChildren: number | null = null;
  const resources = {
    active: () => ({ agents, residentChildren }),
    ompOverlay: async () => undefined,
    claudeEnv: () => undefined,
    promptParagraph: () => undefined,
    renice: () => {},
    onChange: () => {},
  } as unknown as MachineResourcesService;
  const worktree = {
    isGitRepo: async () => true,
    currentBranch: async () => "main",
    workingBranch: async () => "",
    createBranchHere: async () => {},
    unmergedFiles: async () => [],
  } as unknown as WorktreeService;

  const registry = new RegistryService(":memory:");
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  // The ptys: when each last had input or output, and which one a window shows.
  const events$ = new Subject<TerminalEvent>();
  const lastAt = new Map<string, number>();
  const shown = new Set<string>();
  let n = 0;
  const terminal = {
    events$,
    openSession: vi.fn((o: { sessionId: string; projectId: string; cwd: string; file: string; args: string[] }): TerminalInfo => {
      const id = `t${++n}`;
      lastAt.set(id, Date.now());
      return { id, projectId: o.projectId, cwd: o.cwd, shell: o.file, pid: 100 + n, createdAt: "", sessionId: o.sessionId };
    }),
    write: vi.fn(),
    kill: vi.fn((id: string) =>
      queueMicrotask(() => {
        if (lastAt.delete(id)) events$.next({ type: "exit", id, exitCode: 0 });
      }),
    ),
    lastActivity: (id: string) => lastAt.get(id),
    viewed: (id: string) => shown.has(id),
  };
  const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
  const native = new NativeSessionService(registry, terminal as unknown as TerminalService, http);
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills(), undefined as never, native, undefined, resources);
  const inner = sup as unknown as Inner;

  const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
  // A native session whose TUI is up and rests at its input box, or still stands at a dialog of its
  // start (`ready: false`).
  const tui = async (name: string, idleMin = 0, ready = true) => {
    const s = registry.createSession({ projectId: "p1", name, task: "t", worktreePath: `/tmp/${name}`, branch: `feature/${name}`, runtime: "omp", native: true, status: "stopped" });
    await sup.resume(s.id);
    if (ready) native.ompEvent(s.id, { event: "session", sessionId: name });
    const terminalId = row(s.id).terminalId!;
    lastAt.set(terminalId, Date.now() - idleMin * MIN);
    return { id: s.id, terminalId };
  };
  const launch = (name: string) =>
    inner.launch(
      registry.createSession({ projectId: project.id, name, task: `task ${name}`, worktreePath: "", branch: `feature/${name}`, worktree: false }),
      project,
    );
  const begin = (id: string) => native.ompEvent(id, { event: "working" });
  const end = (id: string) => native.ompEvent(id, { event: "idle" });
  // Two ticks of the minute timer: the first only notes what is past the limit.
  const reapTwice = () => {
    inner.reapIdleNative();
    inner.reapIdleNative();
  };
  return {
    sup, inner, registry, native, terminal, shown, row, tui, launch, begin, end, reapTwice,
    setLimit: (v: number) => (agents = v),
    setCap: (v: number | null) => (residentChildren = v),
  };
}

beforeEach(() => {
  instances.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a native session's agent slot", () => {
  it("resting TUIs hold none: with a limit of 2 and two of them, a third launch starts at once", async () => {
    const { sup, tui, launch } = make();
    await tui("a");
    await tui("b");
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    const c = await launch("c");
    expect(c.slotWait).toBeUndefined();
    expect(instances[0]?.prompts[0]).toContain("task c");
  });

  it("a turn holds one, blocked on the operator included, and its end starts the next in the queue", async () => {
    const { sup, native, setLimit, tui, launch, begin, end, row } = make();
    setLimit(1);
    const a = await tui("a");
    begin(a.id);
    const c = await launch("c");
    expect(row(c.id).slotWait).toEqual({ position: 1, running: 1, limit: 1 });

    native.ompEvent(a.id, { event: "blocked" });
    expect(row(a.id).status).toBe("waiting_input");
    expect(sup.slotCounts()).toEqual({ running: 1, waiting: 1 });
    expect(instances).toHaveLength(0);

    end(a.id);
    await vi.waitFor(() => expect(instances[0]?.prompts[0]).toContain("task c"));
    expect(native.isRunning(a.id)).toBe(true);
  });

  it("a turn the operator starts by hand past the limit runs and counts; the next launch waits for both", async () => {
    const { sup, setLimit, tui, launch, begin, end, row } = make();
    setLimit(1);
    const a = await tui("a");
    const b = await tui("b");
    begin(a.id);
    begin(b.id);
    expect(sup.slotCounts()).toEqual({ running: 2, waiting: 0 });

    const c = await launch("c");
    end(a.id);
    expect(row(c.id).slotWait).toEqual({ position: 1, running: 1, limit: 1 });
    end(b.id);
    await vi.waitFor(() => expect(instances[0]?.prompts[0]).toContain("task c"));
  });

  it("opening a TUI that already runs asks for no slot", async () => {
    const { sup, setLimit, tui, begin, row } = make();
    setLimit(1);
    const a = await tui("a");
    const b = await tui("b");
    begin(a.id);
    await sup.resume(b.id);
    expect(row(b.id).slotWait).toBeUndefined();
  });

  // docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md: neither request has anybody
  // waiting for its answer any more when its turn comes.
  it("a message or a «Продовжити» that waited and cannot start the TUI rests the session at an error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sup, registry, setLimit, tui, terminal, begin, end, row } = make();
    setLimit(1);
    const a = await tui("a");
    const idle = (name: string) => registry.createSession({ projectId: "p1", name, task: "t", worktreePath: `/tmp/${name}`, branch: `feature/${name}`, runtime: "omp", native: true, status: "stopped" }).id;
    const [b, c] = [idle("b"), idle("c")];
    begin(a.id);
    await sup.sendMessage(b, "add the tests", "prompt");
    await sup.resume(c);
    terminal.openSession.mockImplementation(() => {
      throw new Error("no pty left");
    });
    end(a.id);
    await vi.waitFor(() => expect(row(b)).toMatchObject({ status: "error", error: "no pty left", undelivered: { text: "add the tests", reason: "no pty left" } }));
    await vi.waitFor(() => expect(row(c)).toMatchObject({ status: "error", error: "no pty left" }));
    expect(row(c).undelivered).toBeUndefined();
    expect(sup.slotCounts().waiting).toBe(0);
  });

  // A resting TUI holds no slot, so a message to it can wait for one, and the operator can start a
  // turn in the terminal meanwhile. The message is neither refused nor lost: it follows that turn.
  it("a message that waited goes in after the turn the operator started in the same TUI", async () => {
    const { sup, setLimit, tui, terminal, begin, end, row } = make();
    setLimit(1);
    const a = await tui("a");
    const b = await tui("b");
    begin(a.id);
    await sup.sendMessage(b.id, "add the tests", "prompt");
    expect(row(b.id)).toMatchObject({ pendingPrompt: "add the tests", slotWait: { running: 1, limit: 1 } });

    begin(b.id);
    expect(sup.slotCounts()).toEqual({ running: 2, waiting: 1 });
    end(a.id);
    await nextMacrotask();
    expect(terminal.write).not.toHaveBeenCalled();

    end(b.id);
    await vi.waitFor(() => expect(terminal.write).toHaveBeenCalledWith(b.terminalId, expect.stringContaining("add the tests")));
    expect(sup.slotCounts()).toEqual({ running: 1, waiting: 0 });
  });
});

// docs/specs/2027-01-02-native-startup-readiness.md
describe("a native session at a dialog of its start", () => {
  it("takes no slot and keeps its status; a message to it is refused and leaves the slot free", async () => {
    vi.useFakeTimers();
    const { sup, setLimit, tui, terminal, row } = make();
    setLimit(1);
    const a = await tui("a", 0, false);
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    const refused = expect(sup.sendMessage(a.id, "add the tests", "prompt")).rejects.toMatchObject({ code: "native_starting" });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    await refused;
    expect(row(a.id).status).toBe("done");
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it("a message that waited for a slot and meets the dialog stays as undelivered, and goes in once it is answered", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sup, native, setLimit, tui, terminal, begin, end, row } = make();
    setLimit(1);
    const a = await tui("a");
    const b = await tui("b", 0, false);
    begin(a.id);
    await sup.sendMessage(b.id, "add the tests", "prompt");
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    end(a.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(row(b.id)).toMatchObject({ status: "done", undelivered: { text: "add the tests" } });
    expect(row(b.id).pendingPrompt).toBeUndefined();
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });

    native.ompEvent(b.id, { event: "session", sessionId: "b" });
    await sup.resendUndelivered(b.id);
    expect(terminal.write).toHaveBeenCalledWith(b.terminalId, expect.stringContaining("add the tests"));
    expect(row(b.id).undelivered).toBeUndefined();
  });
});

describe("the resident cap over native TUIs", () => {
  it("never stops one a window shows, and does not count it", async () => {
    const { inner, native, terminal, shown, tui, setCap } = make();
    const open = await tui("open", 50);
    shown.add(open.terminalId);
    const old = await tui("old", 40);
    await tui("recent", 5);
    setCap(2);
    inner.capResident();
    expect(terminal.kill).not.toHaveBeenCalled();

    setCap(1);
    inner.capResident();
    await vi.waitFor(() => expect(native.isRunning(old.id)).toBe(false));
    expect(native.isRunning(open.id)).toBe(true);
  });

  it("stops the longest idle TUI at rest, never one in a turn or the most recently active", async () => {
    const { inner, native, row, tui, begin, setCap } = make();
    const busy = await tui("busy", 50);
    begin(busy.id);
    const old = await tui("old", 40);
    const recent = await tui("recent", 5);
    setCap(1);
    inner.capResident();
    await vi.waitFor(() => expect(native.isRunning(old.id)).toBe(false));
    expect(row(old.id)).toMatchObject({ status: "done" });
    expect(row(old.id).terminalId).toBeUndefined();
    expect(native.isRunning(busy.id)).toBe(true);
    expect(native.isRunning(recent.id)).toBe(true);
  });

  it("counts managed children and TUIs together, whichever has been idle longest goes first", async () => {
    const { inner, sup, native, launch, tui, setCap } = make();
    const m = await launch("m");
    instances[0]!.emit({ type: "agent_start" } as RpcEvent);
    instances[0]!.emit({ type: "agent_end" } as RpcEvent);
    inner.map.get(m.id)!.live.lastEventAt = Date.now() - 30 * MIN;
    const older = await tui("older", 40);
    const recent = await tui("recent", 5);

    setCap(2);
    inner.capResident();
    await vi.waitFor(() => expect(native.isRunning(older.id)).toBe(false));
    expect(instances[0]!.alive).toBe(true);

    setCap(1);
    inner.capResident();
    expect(instances[0]!.alive).toBe(false);
    expect(native.isRunning(recent.id)).toBe(true);
    expect(sup.snapshot().sessions.find((s) => s.id === m.id)?.status).toBe("done");
  });

  it("applies when a native turn ends", async () => {
    const { native, tui, begin, end, setCap } = make();
    const old = await tui("old", 40);
    const a = await tui("a");
    begin(a.id);
    setCap(1);
    end(a.id);
    await vi.waitFor(() => expect(native.isRunning(old.id)).toBe(false));
    expect(native.isRunning(a.id)).toBe(true);
  });
});

describe("a TUI idle for an hour", () => {
  it("stops and keeps the row's status; the next prompt resumes the conversation", async () => {
    const { sup, native, terminal, tui, reapTwice, row } = make();
    const a = await tui("a", 61);
    native.ompEvent(a.id, { event: "session", sessionId: "s", sessionFile: "/x/s.jsonl" });
    reapTwice();
    await vi.waitFor(() => expect(row(a.id).terminalId).toBeUndefined());
    expect(row(a.id).status).toBe("done");

    await sup.sendMessage(a.id, "go on", "prompt");
    expect(terminal.openSession.mock.lastCall?.[0].args).toEqual(expect.arrayContaining(["--resume", "/x/s.jsonl", "go on"]));
  });

  it("stays while it is under the hour, in a turn, or on screen", async () => {
    const { native, shown, tui, begin, reapTwice, terminal } = make();
    const fresh = await tui("fresh", 59);
    const busy = await tui("busy", 90);
    begin(busy.id);
    const open = await tui("open", 90);
    shown.add(open.terminalId);
    reapTwice();
    expect(terminal.kill).not.toHaveBeenCalled();
    for (const t of [fresh, busy, open]) expect(native.isRunning(t.id)).toBe(true);
  });

  it("stays when its window was only reconnecting on the first tick", async () => {
    const { inner, shown, tui, terminal } = make();
    const a = await tui("a", 90);
    inner.reapIdleNative();
    shown.add(a.terminalId);
    inner.reapIdleNative();
    expect(terminal.kill).not.toHaveBeenCalled();
  });
});

describe("archiving a native session", () => {
  it("stops its TUI and keeps the status; one mid-turn is refused", async () => {
    const { sup, native, tui, begin, end, row } = make();
    const a = await tui("a");
    begin(a.id);
    await expect(sup.setArchived(a.id, true)).rejects.toThrow("cannot archive an active agent");
    expect(native.isRunning(a.id)).toBe(true);

    end(a.id);
    await sup.setArchived(a.id, true);
    expect(native.isRunning(a.id)).toBe(false);
    expect(row(a.id)).toMatchObject({ status: "done", archived: true });
  });
});
