// apps/api/test/supervisor.restart-resume.spec.ts
// «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md): a row is
// marked while its turn runs, and a start that still finds the mark continues that turn with
// Kermanych's own prompt — in the order the turns started, within the slots, at most
// RESTART_RESUME_MAX times in a row — or rests the session at `stopped` with the reason in its
// log. A restart is a second supervisor on the first one's registry; the omp child is a FakeRpc
// the test drives.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MINION_GRACE_MS,
  MINION_TIME_CAP_MS,
  MINION_TIME_CAP_PROMPT,
  MINION_TURN_CAP_MS,
  RESTART_RESUME_MAX,
  RESTART_RESUME_PROMPT,
  kermanychMessagePrompt,
  STOPPED_RESUME_PROMPT,
  type MinionVerdictReport,
  type RpcEvent,
  type Session,
  type TranscriptEntry,
} from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";
import type { NativeEvent, NativeSessionService } from "../src/native/native-session.service";

type FakeChild = {
  cwd: string;
  prompts: string[];
  alive: boolean;
  emit: (e: RpcEvent) => void;
  exit: (code: number | null, reason: string, cause?: string) => void;
};
const instances: FakeChild[] = [];
// The next child dies at its start, as an omp that cannot load the conversation does.
let startFailure: string | undefined;
// omp closes the turn it was running when it is told to stop, as it may while the app quits.
let endsTurnOnStop = false;

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    alive = true;
    cwd: string;
    emit: (e: RpcEvent) => void = () => {};
    exit: FakeChild["exit"] = () => {};
    constructor(opts: { cwd: string }) {
      this.cwd = opts.cwd;
      instances.push(this as unknown as FakeChild);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: FakeChild["exit"]) {
      this.exit = cb;
    }
    async start() {
      const reason = startFailure;
      if (!reason) return;
      startFailure = undefined;
      this.alive = false;
      this.exit(1, reason);
      throw new Error(reason);
    }
    async getState() {
      return { isStreaming: false };
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async setThinkingLevel() {}
    async stop() {
      if (!this.alive) return;
      if (endsTurnOnStop) this.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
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

import { SupervisorService, type MinionRunResult } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { clockLeft, readRunState } from "../src/supervisor/run-state";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

let agents: number | null = null;
const resources = {
  active: () => (agents === null ? null : { agents, subagents: 2, background: false, testWorkers: 1, lowerPriority: false, watchdog: false, criticalAction: "kill" }),
  ompOverlay: async () => undefined,
  claudeEnv: () => undefined,
  promptParagraph: () => undefined,
  renice: () => {},
  onChange: () => {},
} as unknown as MachineResourcesService;

// The supervisor's private parts a spec drives: a «Посіпака» run and its clock, the reaper.
type Internals = {
  minionRuns: Map<string, { phase: "work" | "docs" | "pr" | "idle"; attended?: boolean }>;
  startMinionClock(id: string): void;
  onMinionVerdict(id: string, report: MinionVerdictReport): void;
  reapIdleChildren(now?: number): void;
};

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-05T10:00:00Z");

// Every supervisor a test made: its timers go and its children stop when the test ends.
const supervisors: SupervisorService[] = [];
let home = "";

function make(registry = new RegistryService(":memory:"), native?: NativeSessionService) {
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn(async () => "main"),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    workingBranch: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills(), undefined as never, native, undefined, resources);
  supervisors.push(sup);
  const inner = sup as unknown as Internals;
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  // A session in its own worktree whose child is gone and whose conversation is saved.
  const agent = (name: string, patch: Partial<Session> = {}) => {
    const s = registry.createSession({ projectId: project.id, name, task: `task ${name}`, worktreePath: `/tmp/wt-${name}`, branch: `feature/${name}` });
    return registry.updateSession(s.id, { ompSessionFile: `/tmp/${name}.jsonl`, status: "done", ...patch });
  };
  // …and one whose turn the previous process never saw end.
  const cut = (name: string, startedAt: number, patch: Partial<Session> = {}) => {
    const s = agent(name, patch);
    registry.setTurnOpen(s.id, new Date(startedAt).toISOString());
    return s;
  };
  const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
  const notices = (id: string) => sup.getTranscript(id).filter((e): e is Extract<TranscriptEntry, { kind: "notice" }> => e.kind === "notice");
  // A «Посіпака» session whose child a Kermanych prompt woke, its run at `work` under its clock.
  const minionAtWork = async () => {
    const m = agent("m", { minion: true });
    await sup.sendLoopFeedback(m.id, "go on", { loopTurn: false });
    inner.minionRuns.set(m.id, { phase: "work" });
    inner.startMinionClock(m.id);
    return m;
  };
  return { sup, inner, registry, worktree: worktree as unknown as { unmergedFiles: ReturnType<typeof vi.fn> }, project, agent, cut, minionAtWork, row, notices };
}

// The child of the session whose worktree is named after it.
const childOf = (name: string) => instances.find((c) => c.cwd === `/tmp/wt-${name}` && c.alive);

function settle(child: FakeChild) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

beforeEach(() => {
  instances.length = 0;
  startFailure = undefined;
  endsTurnOnStop = false;
  agents = null;
  // A «Посіпака» child is spawned with the no-ask overlay, written under this home.
  home = mkdtempSync(join(tmpdir(), "kmq-restart-"));
  process.env.KERMANYCH_SKILLS_HOME = home;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(async () => {
  endsTurnOnStop = false;
  for (const sup of supervisors.splice(0)) await sup.onModuleDestroy();
  vi.useRealTimers();
  delete process.env.KERMANYCH_SKILLS_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("the mark of a running turn", () => {
  it("is on the row from the turn's first frame to its end", async () => {
    const { sup, agent, row } = make();
    const a = agent("a");
    await sup.sendMessage(a.id, "go on", "follow_up");
    // Sent, but omp has not said it took the turn yet.
    expect(row(a.id).turnOpenAt).toBeUndefined();
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    expect(row(a.id).turnOpenAt).toBe(new Date(T0).toISOString());
    instances[0].emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
    expect(row(a.id).turnOpenAt).toBeUndefined();
  });

  it("goes with the operator's stop and with a child that dies: no restart cut those turns", async () => {
    const { sup, agent, row } = make();
    const a = agent("a");
    await sup.sendMessage(a.id, "go on", "follow_up");
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await sup.stopSession(a.id);
    expect(row(a.id).status).toBe("stopped");
    expect(row(a.id).turnOpenAt).toBeUndefined();

    const b = agent("b");
    await sup.sendMessage(b.id, "go on", "follow_up");
    instances[1].emit({ type: "agent_start" } as RpcEvent);
    instances[1].alive = false;
    instances[1].exit(1, "boom");
    expect(row(b.id).status).toBe("error");
    expect(row(b.id).turnOpenAt).toBeUndefined();
  });

  it("stays through a quit, even when omp closes the turn on its way down, and the next start continues it", async () => {
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const a = first.agent("a");
    await first.sup.sendMessage(a.id, "go on", "follow_up");
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    endsTurnOnStop = true;
    await first.sup.onModuleDestroy();
    endsTurnOnStop = false;
    expect(registry.listSessions().find((s) => s.id === a.id)?.turnOpenAt).toBe(new Date(T0).toISOString());

    const second = make(registry);
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances[1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
  });
});

describe("a start that finds cut turns", () => {
  it("continues them in the order the turns started, within the slots and ahead of what waited for one", async () => {
    agents = 1;
    const { sup, registry, agent, cut, row, notices } = make();
    const b = cut("b", T0 - 60_000);
    const a = cut("a", T0 - 120_000);
    // A message that waited for a slot since before either turn started.
    const w = agent("w");
    registry.setPendingPrompt(w.id, "add the tests", T0 - HOUR);
    const idle = agent("idle");

    await sup.onModuleInit();
    await vi.waitFor(() => expect(childOf("a")?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    expect(instances).toHaveLength(1);
    expect(notices(a.id).at(-1)).toMatchObject({ code: "restart_resumed", params: { n: 1, max: RESTART_RESUME_MAX } });
    expect(row(a.id).restartResumes).toBe(1);
    expect(row(b.id)).toMatchObject({ status: "queued", slotWait: { position: 1 } });
    expect(row(w.id)).toMatchObject({ status: "queued", slotWait: { position: 2 } });
    expect(row(idle.id).status).toBe("done");

    // The continued turn ends by itself: the session is done, and its count starts over.
    settle(childOf("a")!);
    expect(row(a.id).status).toBe("done");
    expect(row(a.id).restartResumes).toBeUndefined();
    await vi.waitFor(() => expect(childOf("b")?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    expect(childOf("w")).toBeUndefined();
    settle(childOf("b")!);
    await vi.waitFor(() => expect(childOf("w")?.prompts).toEqual(["add the tests"]));
    expect(childOf("idle")).toBeUndefined();
  });

  it("counts the continues in a row and rests the session at the cap, until the operator writes", async () => {
    const registry = new RegistryService(":memory:");
    const a = make(registry).cut("a", T0);
    for (let n = 1; n <= RESTART_RESUME_MAX; n++) {
      const run = make(registry);
      await run.sup.onModuleInit();
      await vi.waitFor(() => expect(instances[n - 1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
      expect(run.notices(a.id).at(-1)).toMatchObject({ code: "restart_resumed", params: { n, max: RESTART_RESUME_MAX } });
      // The continued turn runs when the app goes down again.
      instances[n - 1].emit({ type: "agent_start" } as RpcEvent);
      await run.sup.onModuleDestroy();
    }

    const { sup, row, notices } = make(registry);
    await sup.onModuleInit();
    expect(instances).toHaveLength(RESTART_RESUME_MAX);
    expect(row(a.id)).toMatchObject({ status: "stopped", restartHold: "cap" });
    expect(row(a.id).turnOpenAt).toBeUndefined();

    // Opened: the log says why nothing went on, and the session is still not `done`.
    await sup.resume(a.id);
    expect(notices(a.id).at(-1)).toMatchObject({ code: "restart_cut_cap", level: "warn", params: { max: RESTART_RESUME_MAX } });
    expect(row(a.id).status).toBe("stopped");

    await sup.sendMessage(a.id, "carry on", "follow_up");
    expect(instances.at(-1)!.prompts).toEqual(["carry on"]);
    expect(row(a.id).restartResumes).toBeUndefined();
    expect(row(a.id).restartHold).toBeUndefined();
  });

  it("with the switch off rests a cut session `stopped` with the reason, and opening it does not write `done`", async () => {
    const { sup, registry, cut, row, notices } = make();
    registry.setRestartResumeSettings({ autoResume: false });
    // Cut in its first turn: the row never left `queued`.
    const a = cut("a", T0 - 1_000, { status: "queued" });

    await sup.onModuleInit();
    expect(instances).toHaveLength(0);
    expect(row(a.id)).toMatchObject({ status: "stopped", restartHold: "setting" });

    await sup.resume(a.id);
    expect(notices(a.id).at(-1)).toMatchObject({ code: "restart_cut_off", level: "warn" });
    expect(registry.listSessions().find((s) => s.id === a.id)?.status).toBe("stopped");
    expect(instances[0].prompts).toEqual([]);
  });

  it("lets a message the operator had waiting go in instead of the continue", async () => {
    const { sup, registry, cut, row } = make();
    const a = cut("a", T0 - 1_000);
    registry.setRestartResumes(a.id, 2);
    registry.setPendingPrompt(a.id, "skip the migration", T0 - 500);

    await sup.onModuleInit();
    await vi.waitFor(() => expect(instances[0]?.prompts).toEqual(["skip the migration"]));
    // A human's message: the continues in a row count from zero.
    expect(row(a.id).restartResumes).toBeUndefined();
    settle(instances[0]);
    expect(row(a.id).turnOpenAt).toBeUndefined();
    expect(instances).toHaveLength(1);
  });

  it("forgets a turn there is nothing to continue with: no saved conversation, a hidden session", async () => {
    const { sup, cut, row } = make();
    const unsaved = cut("unsaved", T0 - 2_000, { ompSessionFile: undefined });
    const hidden = cut("hidden", T0 - 1_000, { archived: true });

    await sup.onModuleInit();
    expect(instances).toHaveLength(0);
    for (const s of [unsaved, hidden]) {
      expect(row(s.id)).toMatchObject({ status: "done" });
      expect(row(s.id).turnOpenAt).toBeUndefined();
      expect(row(s.id).restartHold).toBeUndefined();
    }
  });

  it("does not try again when the session will not wake", async () => {
    const registry = new RegistryService(":memory:");
    const { sup, cut, row } = make(registry);
    const a = cut("a", T0 - 1_000);
    startFailure = "the session file is gone";

    await sup.onModuleInit();
    await vi.waitFor(() => expect(row(a.id).status).toBe("error"));
    expect(row(a.id).turnOpenAt).toBeUndefined();
    await sup.onModuleDestroy();

    await make(registry).sup.onModuleInit();
    expect(instances).toHaveLength(1);
  });

  it("takes a continue that still waits for a slot off the queue when the operator stops the session", async () => {
    agents = 1;
    const { sup, cut, row } = make();
    const a = cut("a", T0 - 2_000);
    const b = cut("b", T0 - 1_000);

    await sup.onModuleInit();
    await vi.waitFor(() => expect(childOf("a")?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    await sup.stopSession(b.id);
    expect(row(b.id).status).toBe("stopped");
    expect(row(b.id).turnOpenAt).toBeUndefined();

    settle(childOf("a")!);
    expect(row(a.id).status).toBe("done");
    expect(sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    expect(childOf("b")).toBeUndefined();
  });

  // Opened to read why it stopped, the session has a resident child and nothing to do with it.
  it("lets the reaper take the child of a session that rests `stopped` after a cut turn", async () => {
    const { sup, inner, registry, cut, row } = make();
    registry.setRestartResumeSettings({ autoResume: false });
    const a = cut("a", T0 - 1_000);
    await sup.onModuleInit();
    await sup.resume(a.id);
    expect(instances[0].alive).toBe(true);

    inner.reapIdleChildren(T0 + HOUR);
    expect(instances[0].alive).toBe(false);
    expect(row(a.id).status).toBe("stopped");
  });

  it("starts a native harness on its saved conversation with the continue", async () => {
    const send = vi.fn(async () => {});
    const native = { events$: new Subject<NativeEvent>(), isRunning: () => false, inTurn: () => false, atRest: async () => {}, runningIds: () => [], live: () => undefined, pid: () => undefined, send, usePrLookup: () => {} } as unknown as NativeSessionService;
    const { sup, registry, row } = make(undefined, native);
    // As NativeSessionService leaves a harness the app's quit caught mid-turn.
    const n = registry.createSession({ projectId: "p1", name: "n", task: "t", worktreePath: "/tmp/wt-n", branch: "feature/n", runtime: "claude-code", native: true, status: "stopped" });
    registry.updateSession(n.id, { ompSessionId: "11111111-2222-3333-4444-555555555555" });
    registry.setTurnOpen(n.id, new Date(T0 - 1_000).toISOString());

    await sup.onModuleInit();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(n.id, RESTART_RESUME_PROMPT));
    await vi.waitFor(() => expect(row(n.id).restartResumes).toBe(1));
    expect(row(n.id).turnOpenAt).toBeUndefined();
    expect(instances).toHaveLength(0);
  });
});

// «Продовжити» on the status line of a `stopped` session: the agent goes on, not only its log
// comes back (a wake alone left the session stopped and the click looked ignored).
describe("«Продовжити» of a stopped session", () => {
  it("sends a cut turn the restart's continue, opened or not, and clears the hold and the count", async () => {
    const { sup, registry, cut, row, notices } = make();
    registry.setRestartResumeSettings({ autoResume: false });
    const a = cut("a", T0 - 1_000);
    registry.setRestartResumes(a.id, 2);
    await sup.onModuleInit();
    expect(row(a.id)).toMatchObject({ status: "stopped", restartHold: "setting" });
    // Opened first: the wake shows the log and sends nothing.
    await sup.resume(a.id);
    expect(instances[0].prompts).toEqual([]);

    await sup.continueStopped(a.id);
    expect(instances[0].prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]);
    expect(row(a.id).restartHold).toBeUndefined();
    expect(row(a.id).restartResumes).toBeUndefined();
    expect(notices(a.id).at(-1)).toMatchObject({ code: "session_continued" });
  });

  it("sends a session the operator stopped the plain continue", async () => {
    const { sup, agent, row } = make();
    const a = agent("a");
    await sup.sendMessage(a.id, "go on", "follow_up");
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await sup.stopSession(a.id);
    expect(row(a.id).status).toBe("stopped");

    await sup.continueStopped(a.id);
    expect(instances.at(-1)!.prompts).toEqual([kermanychMessagePrompt(STOPPED_RESUME_PROMPT)]);
  });

  it("refuses a session that is not stopped", async () => {
    const { sup, agent } = make();
    const a = agent("a");
    await expect(sup.continueStopped(a.id)).rejects.toThrow("session is not stopped");
    expect(instances).toHaveLength(0);
  });
});

// docs/specs/2026-12-31-keep-interrupted-status-on-resume.md: a wake that sends nothing — ↻, «Перезапустити» of a
// stalled turn — brings the child and the log back; it does not finish the work.
describe("a wake without a message", () => {
  // A session whose turn runs in a live child.
  const working = async (w: ReturnType<typeof make>, name: string, patch: Partial<Session> = {}) => {
    const s = w.agent(name, patch);
    await w.sup.sendMessage(s.id, "go on", "follow_up");
    childOf(name)!.emit({ type: "agent_start" } as RpcEvent);
    return s;
  };
  const die = (name: string, reason: string, cause?: string) => {
    const child = childOf(name)!;
    child.alive = false;
    child.exit(1, reason, cause);
  };

  it("leaves a stopped session stopped, says nothing else to the board, and «Продовжити» goes on", async () => {
    const { sup, agent, row, notices } = make();
    const a = agent("a", { status: "stopped", taskId: "card-1" });
    const said: string[] = [];
    sup.events$.subscribe((e) => e.type === "session_update" && said.push(e.session.status));

    await sup.resume(a.id);
    expect(row(a.id).status).toBe("stopped");
    expect(new Set(said)).toEqual(new Set(["stopped"]));
    expect(notices(a.id)).toEqual([]);

    await sup.continueStopped(a.id);
    expect(instances[0].prompts).toEqual([kermanychMessagePrompt(STOPPED_RESUME_PROMPT)]);
    // The turn is on its way, then runs: a second press has nothing to continue.
    await expect(sup.continueStopped(a.id)).rejects.toThrow("session is not stopped");
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await expect(sup.continueStopped(a.id)).rejects.toThrow("session is not stopped");
    settle(instances[0]);
    expect(row(a.id).status).toBe("done");
  });

  it("keeps `conflict` while a tree of the session has unmerged files, a linked repository's too", async () => {
    const { sup, registry, worktree, agent, row } = make();
    registry.upsertProject({ id: "p2", name: "web", localRepoPath: "/tmp/web" });
    const own = agent("own", { status: "conflict" });
    const linked = agent("linked", { status: "conflict", extraRepos: [{ projectId: "p2", worktreePath: "/tmp/wt-web" }] });
    const resolved = agent("resolved", { status: "conflict" });
    worktree.unmergedFiles.mockImplementation(async (dir: string) => (dir === "/tmp/wt-own" || dir === "/tmp/wt-web" ? ["src/a.ts"] : []));

    for (const s of [own, linked, resolved]) await sup.resume(s.id);
    expect(row(own.id).status).toBe("conflict");
    expect(row(linked.id).status).toBe("conflict");
    expect(row(resolved.id).status).toBe("done");
  });

  it("rests a session whose child died mid-turn at `stopped`, and its log says why", async () => {
    const w = make();
    const a = await working(w, "a");
    die("a", "omp ran out of memory");
    expect(w.row(a.id)).toMatchObject({ status: "error", error: "omp ran out of memory" });

    await w.sup.resume(a.id);
    expect(w.row(a.id).status).toBe("stopped");
    expect(w.notices(a.id)).toEqual([expect.objectContaining({ level: "warn", code: "turn_died_reason", params: { reason: "omp ran out of memory" } })]);

    // Not Kermanych's restart: the agent is not told of one.
    await w.sup.continueStopped(a.id);
    expect(childOf("a")!.prompts).toEqual([kermanychMessagePrompt(STOPPED_RESUME_PROMPT)]);
    settle(childOf("a")!);
    expect(w.row(a.id).status).toBe("done");
    // The turn that went on ended: nothing of the old one is left for the next wake.
    die("a", "omp quit");
    await w.sup.resume(a.id);
    expect(w.row(a.id).status).toBe("done");
    expect(w.notices(a.id)).toEqual([]);
  });

  it("still knows of the turn that died after a restart of the app", async () => {
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const a = await working(first, "a");
    die("a", "boom");
    await first.sup.onModuleDestroy();

    const second = make(registry);
    await second.sup.onModuleInit();
    // A child that died on its own is not continued by itself.
    expect(childOf("a")).toBeUndefined();
    await second.sup.resume(a.id);
    expect(second.row(a.id).status).toBe("stopped");
    expect(second.notices(a.id).at(-1)).toMatchObject({ code: "turn_died" });
  });

  it("forgets the turn that died once the child runs a turn of its own", async () => {
    const w = make();
    const a = await working(w, "a");
    die("a", "boom");
    await w.sup.resume(a.id);
    settle(childOf("a")!);
    expect(w.row(a.id)).toMatchObject({ status: "done" });
    expect(w.row(a.id).restartHold).toBeUndefined();
  });

  it("rests a session whose wake or launch had failed at `done`: no turn was cut", async () => {
    const { sup, agent, row, notices } = make();
    const a = agent("a");
    startFailure = "omp is not installed";
    await expect(sup.resume(a.id)).rejects.toThrow("omp is not installed");
    expect(row(a.id).status).toBe("error");

    await sup.resume(a.id);
    expect(row(a.id).status).toBe("done");
    expect(notices(a.id)).toEqual([]);
  });

  it("does not lose an interrupted turn to a wake that failed in between", async () => {
    const w = make();
    const stopped = w.agent("stopped", { status: "stopped" });
    const died = await working(w, "died");
    die("died", "boom");

    // «Продовжити» on the one, a message to the other: neither goes in.
    startFailure = "omp is not installed";
    await expect(w.sup.continueStopped(stopped.id)).rejects.toThrow("omp is not installed");
    startFailure = "omp is not installed";
    await expect(w.sup.sendMessage(died.id, "go on", "steer")).rejects.toThrow("omp is not installed");
    expect(w.row(stopped.id).status).toBe("error");
    expect(w.row(died.id).status).toBe("error");

    await w.sup.resume(stopped.id);
    await w.sup.resume(died.id);
    expect(w.row(stopped.id).status).toBe("stopped");
    expect(w.notices(stopped.id).at(-1)).toMatchObject({ code: "turn_unfinished" });
    expect(w.row(died.id).status).toBe("stopped");
    expect(w.notices(died.id).at(-1)).toMatchObject({ code: "turn_died_reason", params: { reason: "boom" } });

    // The plan's usage limit cut this one's turn; the wake that was to continue it failed.
    const paused = w.agent("paused", { status: "paused_limit" });
    startFailure = "omp is not installed";
    await expect(w.sup.resume(paused.id)).rejects.toThrow("omp is not installed");
    await w.sup.resume(paused.id);
    expect(w.row(paused.id).status).toBe("stopped");
    expect(w.notices(paused.id).at(-1)).toMatchObject({ code: "turn_unfinished" });
  });

  // omp closes an aborted tool call on its way down, with no `agent_end` after it.
  it("reads the operator's ■ mid-turn as their stop, whatever omp still says as it exits", async () => {
    const w = make();
    const a = await working(w, "a");
    const child = childOf("a") as FakeChild & { stop: () => Promise<void> };
    child.stop = async () => {
      child.emit({ type: "tool_execution_end", toolCallId: "t1" } as unknown as RpcEvent);
      die("a", "omp child exited (code 0)");
    };
    const said: string[] = [];
    w.sup.events$.subscribe((e) => e.type === "session_update" && said.push(e.session.status));

    await w.sup.stopSession(a.id);
    expect(said).not.toContain("error");
    expect(w.row(a.id).status).toBe("stopped");
    expect(w.row(a.id).restartHold).toBeUndefined();
    await w.sup.resume(a.id);
    expect(w.row(a.id).status).toBe("stopped");
    expect(w.notices(a.id)).toEqual([]);
  });

  it("«Перезапустити» of a running turn rests the session at `stopped` with the note, on a fresh child", async () => {
    const w = make();
    const a = await working(w, "a");
    const old = childOf("a")!;

    await w.sup.restartSession(a.id);
    expect(old.alive).toBe(false);
    expect(childOf("a")).toBeDefined();
    expect(childOf("a")!.prompts).toEqual([]);
    expect(w.row(a.id).status).toBe("stopped");
    expect(w.row(a.id).turnOpenAt).toBeUndefined();
    expect(w.notices(a.id)).toEqual([expect.objectContaining({ level: "warn", code: "turn_restarted" })]);

    await w.sup.continueStopped(a.id);
    expect(childOf("a")!.prompts).toEqual([kermanychMessagePrompt(STOPPED_RESUME_PROMPT)]);
  });

  it("«Перезапустити» with no turn running keeps `done`, and a message omp never took counts as a turn", async () => {
    const w = make();
    const idle = w.agent("idle");
    await w.sup.resume(idle.id);
    await w.sup.restartSession(idle.id);
    expect(w.row(idle.id).status).toBe("done");

    const sent = w.agent("sent");
    await w.sup.sendMessage(sent.id, "go on", "follow_up");
    await w.sup.restartSession(sent.id);
    expect(w.row(sent.id).status).toBe("stopped");
  });

  it("keeps review and the usage-limit pause, and settles a launch's or a turn's status at `done`", async () => {
    const { sup, agent, row } = make();
    const kept = ["in_review", "paused_limit"] as const;
    const transient = ["queued", "thinking", "tool", "waiting_input"] as const;
    for (const status of [...kept, ...transient]) {
      const s = agent(status, { status });
      await sup.resume(s.id);
      expect(row(s.id).status).toBe(kept.includes(status as never) ? status : "done");
    }
  });

  it("shows a stopped session's message lost to a signed-out omp as an error, but not the operator's stop", async () => {
    const { sup, agent, row } = make();
    const a = agent("a", { status: "stopped" });
    await sup.sendMessage(a.id, "go on", "steer");
    die("a", "Not logged in", "omp_not_authenticated");
    expect(row(a.id)).toMatchObject({ status: "error", errorCode: "omp_not_authenticated" });
    // Signed in again: neither the old turn nor the message is done.
    await sup.resume(a.id);
    expect(row(a.id).status).toBe("stopped");

    const b = agent("b", { status: "stopped" });
    await sup.sendMessage(b.id, "go on", "steer");
    const child = childOf("b") as FakeChild & { stop: () => Promise<void> };
    child.stop = async () => die("b", "Not logged in", "omp_not_authenticated");
    await sup.stopSession(b.id);
    expect(row(b.id).status).toBe("stopped");
  });
});

// docs/specs/2026-12-31-stop-session-on-provider-error.md: omp ends a turn whose request the model's
// provider refused with an ordinary terminal `agent_end`; only its last assistant message says so.
describe("a turn an error of the model's provider ended", () => {
  const OVERLOADED = "Anthropic stream error (overloaded_error): Overloaded";
  const message = (child: FakeChild, m: Record<string, unknown>) => child.emit({ type: "message_end", message: { role: "assistant", ...m } } as unknown as RpcEvent);
  const end = (child: FakeChild, isTerminal = true) => child.emit({ type: "agent_end", isTerminal } as unknown as RpcEvent);
  const failing = async (w: ReturnType<typeof make>, name: string, patch: Partial<Session> = {}) => {
    const s = w.agent(name, patch);
    await w.sup.sendMessage(s.id, "go on", "follow_up");
    childOf(name)!.emit({ type: "agent_start" } as RpcEvent);
    message(childOf(name)!, { stopReason: "error", errorMessage: OVERLOADED });
    end(childOf(name)!);
    return s;
  };

  it("rests at `stopped` with the provider's words in the log, never `done`, and «Продовжити» goes on", async () => {
    const w = make();
    const said: string[] = [];
    w.sup.events$.subscribe((e) => e.type === "session_update" && said.push(e.session.status));
    const a = await failing(w, "a");

    expect(w.row(a.id)).toMatchObject({ status: "stopped", restartHold: "failed", error: OVERLOADED });
    expect(w.row(a.id).turnOpenAt).toBeUndefined();
    // The wake before the turn read `done`; nothing after its start does.
    expect(said.slice(said.indexOf("thinking"))).not.toContain("done");
    expect(w.notices(a.id)).toEqual([expect.objectContaining({ level: "warn", code: "turn_failed_reason", params: { reason: OVERLOADED } })]);

    await w.sup.continueStopped(a.id);
    // The same child, still alive: the plain continue, not the one about a restart.
    expect(instances).toHaveLength(1);
    expect(instances[0].prompts.at(-1)).toBe(kermanychMessagePrompt(STOPPED_RESUME_PROMPT));
    settle(instances[0]);
    expect(w.row(a.id).status).toBe("done");
    expect(w.row(a.id).restartHold).toBeUndefined();
    expect(w.row(a.id).error).toBeUndefined();
  });

  it("is told by the last message: one omp retried, or marked recovered, ends `done`", async () => {
    const w = make();
    const a = w.agent("a");
    await w.sup.sendMessage(a.id, "go on", "follow_up");
    const child = childOf("a")!;
    child.emit({ type: "agent_start" } as RpcEvent);
    message(child, { stopReason: "error", errorMessage: OVERLOADED });
    end(child, false);
    expect(w.row(a.id).status).toBe("thinking");
    settle(child);
    expect(w.row(a.id).status).toBe("done");

    for (const status of ["superseded", "recovered"]) {
      child.emit({ type: "agent_start" } as RpcEvent);
      message(child, { stopReason: "error", errorMessage: OVERLOADED, retryRecovery: { status } });
      end(child);
      expect(w.row(a.id).status).toBe("done");
    }
    expect(w.notices(a.id)).toEqual([]);
  });

  it("keeps the pull-request flags for the turn that goes on", async () => {
    const w = make();
    const a = w.agent("a");
    await w.sup.sendMessage(a.id, "go on", "follow_up");
    const live = (w.sup as unknown as { map: Map<string, { prRequested?: boolean; reviewPending?: boolean }> }).map.get(a.id)!;
    live.prRequested = true;
    live.reviewPending = true;
    const child = childOf("a")!;
    child.emit({ type: "agent_start" } as RpcEvent);
    message(child, { stopReason: "error", errorMessage: OVERLOADED });
    end(child);
    expect(w.row(a.id).status).toBe("stopped");
    expect(live).toMatchObject({ prRequested: true, reviewPending: true });

    await w.sup.continueStopped(a.id);
    settle(child);
    expect(w.row(a.id).status).toBe("in_review");
  });

  it("still says what the provider answered after a restart of the app, out of omp's own file", async () => {
    const file = join(home, "a.jsonl");
    writeFileSync(
      file,
      [
        { type: "message", id: "1", parentId: null, message: { role: "user", content: [{ type: "text", text: "go on" }] } },
        { type: "message", id: "2", parentId: "1", message: { role: "assistant", content: [], stopReason: "error", errorMessage: OVERLOADED } },
      ].map((l) => JSON.stringify(l)).join("\n"),
    );
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const a = await failing(first, "a", { ompSessionFile: file });
    await first.sup.onModuleDestroy();

    const second = make(registry);
    await second.sup.onModuleInit();
    // Not continued by itself, and read without a child.
    expect(childOf("a")).toBeUndefined();
    const pushed: (string | undefined)[] = [];
    second.sup.events$.subscribe((e) => e.type === "session_update" && pushed.push(e.session.error));
    expect((await second.sup.sessionTranscript(a.id)).at(-1)).toMatchObject({ code: "turn_failed_reason", params: { reason: OVERLOADED } });
    // The status line hears it with the log, once.
    await second.sup.sessionTranscript(a.id);
    expect(pushed).toEqual([OVERLOADED]);
    await second.sup.resume(a.id);
    expect(second.row(a.id)).toMatchObject({ status: "stopped", error: OVERLOADED });
    expect(second.notices(a.id).at(-1)).toMatchObject({ code: "turn_failed_reason", params: { reason: OVERLOADED } });
  });

  it("is the operator's stop, or the app's own quit, when either ended it", async () => {
    const registry = new RegistryService(":memory:");
    const w = make(registry);
    for (const name of ["stopped", "quit"]) {
      const s = w.agent(name);
      await w.sup.sendMessage(s.id, "go on", "follow_up");
      const child = childOf(name)! as FakeChild & { stop: () => Promise<void> };
      child.emit({ type: "agent_start" } as RpcEvent);
      child.stop = async () => {
        message(child, { stopReason: "error", errorMessage: "The request was aborted" });
        end(child);
        child.alive = false;
        child.exit(0, "stopped");
      };
    }
    const idOf = (name: string) => registry.listSessions().find((s) => s.name === name)!.id;
    await w.sup.stopSession(idOf("stopped"));
    expect(w.row(idOf("stopped")).status).toBe("stopped");
    expect(w.row(idOf("stopped")).restartHold).toBeUndefined();
    expect(w.notices(idOf("stopped"))).toEqual([]);

    await w.sup.onModuleDestroy();
    const cut = registry.getSession(idOf("quit"))!;
    expect(cut.turnOpenAt).toBeDefined();
    expect(cut.restartHold).toBeUndefined();
  });
});

describe("a «Посіпака» run the restart cut", () => {
  it("is back where it was: unattended, with the verdict its cut turn had reported", async () => {
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const m = await first.minionAtWork();
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    first.inner.onMinionVerdict(m.id, { outcome: "needs_decision", summary: "the API key is missing" });
    await first.sup.onModuleDestroy();

    const second = make(registry);
    const results: MinionRunResult[] = [];
    second.sup.minionResult$.subscribe((r) => results.push(r));
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances[1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    settle(instances[1]);
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toMatchObject({ sessionId: m.id, effect: "success", result: { outcome: "needs_decision", reason: "the API key is missing" } });
    expect(second.row(m.id).status).toBe("in_review");
  });

  it("gets what was left of its time cap when the app went down, however long the app stayed closed", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(T0);
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    await first.minionAtWork();
    // Half an hour in, mid-turn, the app quits…
    vi.setSystemTime(T0 + HOUR / 2);
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await first.sup.onModuleDestroy();

    // …and stays closed for five hours.
    vi.setSystemTime(T0 + 5 * HOUR);
    const second = make(registry);
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances[1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    instances[1].emit({ type: "agent_start" } as RpcEvent);
    vi.advanceTimersByTime(MINION_TIME_CAP_MS - HOUR / 2 - 60_000);
    expect(instances[1].prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]);
    vi.advanceTimersByTime(2 * 60_000);
    await vi.waitFor(() => expect(instances[1].prompts.at(-1)).toBe(kermanychMessagePrompt(MINION_TIME_CAP_PROMPT)));
  });

  // `saved`: the row as this build leaves it, or as an older one did — the verdict and no clock,
  // so the continued turn gets the whole cap.
  it.each([
    ["this build", MINION_TURN_CAP_MS - 10 * 60_000],
    ["an older build", MINION_TURN_CAP_MS],
  ] as const)("keeps the cap of a work turn that had reported its verdict (row of %s)", async (saved, left) => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(T0);
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const m = await first.minionAtWork();
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    first.inner.onMinionVerdict(m.id, { outcome: "ready", summary: "Added login." });
    vi.setSystemTime(T0 + 10 * 60_000);
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await first.sup.onModuleDestroy();
    if (saved === "an older build") registry.setRunState(m.id, JSON.stringify({ kind: "minion", phase: "work", verdict: { outcome: "ready", summary: "Added login." } }));

    vi.setSystemTime(T0 + 5 * HOUR);
    const second = make(registry);
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances[1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    instances[1].emit({ type: "agent_start" } as RpcEvent);
    vi.advanceTimersByTime(left - 60_000);
    expect(instances[1].prompts).toHaveLength(1);
    vi.advanceTimersByTime(2 * 60_000);
    await vi.waitFor(() => expect(instances[1].prompts.at(-1)).toBe(kermanychMessagePrompt(MINION_TIME_CAP_PROMPT)));
    vi.advanceTimersByTime(MINION_GRACE_MS);
    await vi.waitFor(() => expect(second.row(m.id).minionResult).toEqual({ outcome: "needs_decision", code: "verdict_time_cap", reason: "Added login." }));
    expect(second.row(m.id).status).toBe("in_review");
    expect(instances[1].alive).toBe(false);
  });

  it("keeps the cap of the turn after its verdict, with what was left of it", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(T0);
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const m = first.agent("m", { minion: true });
    first.inner.minionRuns.set(m.id, { phase: "docs" });
    // Kermanych's message starts the docs turn; ten minutes in, the app quits.
    await first.sup.sendLoopFeedback(m.id, "write the docs", { loopTurn: false });
    vi.setSystemTime(T0 + 10 * 60_000);
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await first.sup.onModuleDestroy();

    vi.setSystemTime(T0 + 5 * HOUR);
    const second = make(registry);
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances[1]?.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    instances[1].emit({ type: "agent_start" } as RpcEvent);
    vi.advanceTimersByTime(MINION_TURN_CAP_MS - 11 * 60_000);
    expect(instances[1].prompts).toHaveLength(1);
    vi.advanceTimersByTime(2 * 60_000);
    await vi.waitFor(() => expect(instances[1].prompts.at(-1)).toBe(kermanychMessagePrompt(MINION_TIME_CAP_PROMPT)));
    vi.advanceTimersByTime(MINION_GRACE_MS);
    await vi.waitFor(() => expect(second.row(m.id).minionResult).toEqual({ outcome: "needs_decision", code: "docs_time_cap" }));
    expect(second.row(m.id).status).toBe("in_review");
    expect(instances[1].alive).toBe(false);
  });

  it("ends like a stopped run when the switch is off", async () => {
    const registry = new RegistryService(":memory:");
    const first = make(registry);
    const m = await first.minionAtWork();
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    await first.sup.onModuleDestroy();
    registry.setRestartResumeSettings({ autoResume: false });

    const second = make(registry);
    const results: MinionRunResult[] = [];
    second.sup.minionResult$.subscribe((r) => results.push(r));
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toMatchObject({ sessionId: m.id, effect: "neutral", result: { outcome: "stopped" } });
    expect(second.row(m.id)).toMatchObject({ status: "stopped", restartHold: "setting" });
    expect(instances).toHaveLength(1);
  });
});

describe("a stored run state", () => {
  it("reads back what was saved, and nothing from a value it does not know", () => {
    const saved = { kind: "minion", phase: "docs", docsSent: true, verdict: { outcome: "ready", summary: "done" }, capDeadline: T0 + HOUR };
    expect(readRunState(JSON.stringify(saved))).toEqual(saved);
    expect(readRunState(JSON.stringify({ kind: "schedule", capLeft: 60_000 }))).toEqual({ kind: "schedule", capLeft: 60_000 });
    expect(readRunState(undefined)).toBeUndefined();
    expect(readRunState("{not json")).toBeUndefined();
    expect(readRunState(JSON.stringify({ kind: "minion", phase: "flying" }))).toBeUndefined();
    // A verdict or a clock of the wrong shape is dropped, the rest of the run kept.
    expect(readRunState(JSON.stringify({ kind: "minion", phase: "work", verdict: { outcome: "maybe" }, capDeadline: "soon" }))).toEqual({ kind: "minion", phase: "work" });
  });

  it("gives a clock what it had left at the cut, never less than nothing", () => {
    expect(clockLeft(T0 + HOUR, T0 + HOUR / 4)).toBe((3 * HOUR) / 4);
    expect(clockLeft(T0, T0 + HOUR)).toBe(0);
    expect(clockLeft(undefined, T0)).toBeUndefined();
  });
});
