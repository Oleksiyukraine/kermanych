// apps/api/test/supervisor.limit-pause.spec.ts
// «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): a turn the plan's usage limit
// cut rests at `paused_limit` instead of `done`, frees its slot, and is continued by Kermanych after
// the reset — in the order the sessions paused, within the slots, at most LIMIT_AUTO_RESUME_MAX
// times in a row without a human. The omp child is a FakeRpc the test drives; the 30-second tick is
// called directly.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIMIT_AUTO_RESUME_MAX,
  LIMIT_RESUME_PROMPT,
  kermanychMessagePrompt,
  MINION_TIME_CAP_MS,
  MINION_TIME_CAP_PROMPT,
  type Project,
  type RpcEvent,
  type Session,
  type TranscriptEntry,
} from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";

type FakeChild = { prompts: string[]; alive: boolean; emit: (e: RpcEvent) => void; stop(): Promise<void> };
const instances: FakeChild[] = [];
// What a woken child's getAllMessages() answers.
let history: unknown[] = [];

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
      return history;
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

import { SupervisorService, type MinionRunResult } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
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

// The supervisor's private parts a spec drives: its launch, the tick, and the minion's clock.
type Internals = {
  launch(session: Session, project: Project, opts?: object): Promise<Session>;
  limitTick(now?: number): void;
  minionRuns: Map<string, { phase: "work" | "docs" | "pr" | "idle"; attended?: boolean }>;
  startMinionClock(id: string): void;
};

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-03T10:00:00Z");

function make(registry = new RegistryService(":memory:")) {
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn(async () => "main"),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    workingBranch: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills(), undefined as never, undefined, undefined, resources);
  // Specs reach the private launch and tick the same way supervisor.slots.spec does.
  const inner = sup as unknown as Internals;
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  // An in-place agent on the branch the mocked checkout reports, so a wake finds it there.
  const launch = (name: string, extra: Partial<Session> = {}) => {
    vi.mocked(worktree.currentBranch).mockResolvedValue(`feature/${name}`);
    return inner.launch(
      registry.createSession({ projectId: project.id, name, task: `task ${name}`, worktreePath: "", branch: `feature/${name}`, worktree: false, ...extra }),
      project,
    );
  };
  const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
  const notices = (id: string) => sup.getTranscript(id).filter((e): e is Extract<TranscriptEntry, { kind: "notice" }> => e.kind === "notice");
  return { sup, inner, registry, launch, row, notices };
}

const ANTHROPIC_429 = (retryAfterMs: number) =>
  `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit."}} retry-after-ms=${retryAfterMs}`;

// A turn the plan's limit cut: some text, then omp's error message and the terminal end.
function limitStop(child: FakeChild, retryAfterMs = 2 * HOUR) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Половина роботи" } } as unknown as RpcEvent);
  child.emit({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: ANTHROPIC_429(retryAfterMs), timestamp: Date.now() },
  } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

function settle(child: FakeChild) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

beforeEach(() => {
  instances.length = 0;
  history = [];
  agents = null;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a turn the plan's usage limit cut", () => {
  it("pauses with the provider's reset instead of settling done, and says so in the log", async () => {
    const { launch, row, notices } = make();
    const a = await launch("a");
    limitStop(instances[0]);
    expect(row(a.id)).toMatchObject({ status: "paused_limit", limitPause: { resumeAt: new Date(T0 + 2 * HOUR).toISOString(), pausedAt: new Date(T0).toISOString() } });
    expect(row(a.id).limitPause?.hold).toBeUndefined();
    expect(notices(a.id).at(-1)).toMatchObject({ code: "usage_limit_paused", level: "warn", params: { time: expect.stringMatching(/^\d\d:\d\d$/) } });
  });

  it("is no pause on any other error of the provider: that one stops the session", async () => {
    const { launch, row } = make();
    const a = await launch("a");
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    instances[0].emit({
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorMessage: "Anthropic stream error (overloaded_error): Overloaded" },
    } as unknown as RpcEvent);
    instances[0].emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
    expect(row(a.id)).toMatchObject({ status: "stopped", restartHold: "failed" });
    expect(row(a.id).limitPause).toBeUndefined();
  });

  it("frees its slot: a launch waiting for it starts", async () => {
    agents = 1;
    const { launch, row } = make();
    const a = await launch("a");
    const b = await launch("b");
    expect(row(b.id).status).toBe("queued");
    limitStop(instances[0]);
    await vi.waitFor(() => expect(instances).toHaveLength(2));
    expect(row(a.id).status).toBe("paused_limit");
  });

  it("is continued after the reset, in the order the sessions paused, within the slots", async () => {
    agents = 1;
    const { sup, inner, launch, row, notices } = make();
    const a = await launch("a");
    limitStop(instances[0]);
    const b = await launch("b");
    vi.setSystemTime(T0 + 60_000);
    limitStop(instances[1]);
    expect(sup.slotCounts().running).toBe(0);

    // Not before the reset and its grace minute.
    vi.setSystemTime(T0 + 2 * HOUR + 30_000);
    inner.limitTick();
    expect(instances[0].prompts).toHaveLength(1);

    vi.setSystemTime(T0 + 2 * HOUR + 2 * 60_000);
    inner.limitTick();
    await vi.waitFor(() => expect(instances[0].prompts.at(-1)).toBe(kermanychMessagePrompt(LIMIT_RESUME_PROMPT)));
    // One slot: the second paused session waits for it, behind the first.
    expect(row(b.id)).toMatchObject({ status: "queued", slotWait: { position: 1 } });
    expect(instances[1].prompts).toHaveLength(1);
    expect(notices(a.id).at(-1)).toMatchObject({ code: "usage_limit_resumed", params: { n: 1, max: LIMIT_AUTO_RESUME_MAX } });
    expect(row(a.id).limitResumes).toBe(1);
    // The tick does not send it twice.
    inner.limitTick();
    expect(instances[0].prompts.filter((p) => p === kermanychMessagePrompt(LIMIT_RESUME_PROMPT))).toHaveLength(1);

    // The continued turn runs: the pause is over.
    instances[0].emit({ type: "agent_start" } as RpcEvent);
    expect(row(a.id).status).toBe("thinking");
    expect(row(a.id).limitPause).toBeUndefined();
    settle(instances[0]);
    await vi.waitFor(() => expect(instances[1].prompts.at(-1)).toBe(kermanychMessagePrompt(LIMIT_RESUME_PROMPT)));
    expect(row(a.id).status).toBe("done");
  });

  it("waits for a human after LIMIT_AUTO_RESUME_MAX automatic continues in a row, and a message starts the count over", async () => {
    const { sup, inner, launch, row, notices } = make();
    const a = await launch("a");
    for (let i = 1; i <= LIMIT_AUTO_RESUME_MAX; i++) {
      limitStop(instances[0], 60_000);
      vi.setSystemTime(Date.now() + 3 * 60_000);
      inner.limitTick();
      await vi.waitFor(() => expect(row(a.id).limitResumes).toBe(i));
      await vi.waitFor(() => expect(instances[0].prompts.filter((p) => p === kermanychMessagePrompt(LIMIT_RESUME_PROMPT))).toHaveLength(i));
    }
    limitStop(instances[0], 60_000);
    expect(row(a.id)).toMatchObject({ status: "paused_limit", limitPause: { hold: "cap" } });
    expect(notices(a.id).at(-1)).toMatchObject({ code: "usage_limit_paused_cap", params: { max: LIMIT_AUTO_RESUME_MAX } });
    const sent = instances[0].prompts.length;
    vi.setSystemTime(Date.now() + HOUR);
    inner.limitTick();
    await Promise.resolve();
    expect(instances[0].prompts).toHaveLength(sent);

    await sup.sendMessage(a.id, "Продовжуй", "follow_up");
    expect(instances[0].prompts.at(-1)).toBe("Продовжуй");
    expect(row(a.id).limitResumes).toBeUndefined();
    expect(row(a.id).limitPause).toBeUndefined();
  });

  it("waits for a human when the switch is off", async () => {
    const { inner, registry, launch, row, notices } = make();
    registry.setLimitPauseSettings({ autoResume: false });
    const a = await launch("a");
    limitStop(instances[0]);
    expect(row(a.id)).toMatchObject({ status: "paused_limit", limitPause: { hold: "setting" } });
    expect(notices(a.id).at(-1)?.code).toBe("usage_limit_paused_off");
    vi.setSystemTime(T0 + 3 * HOUR);
    inner.limitTick();
    await Promise.resolve();
    expect(instances[0].prompts).toHaveLength(1);
  });

  it("«Скасувати автопродовження» keeps the pause without a timer; «Продовжити зараз» continues it at once and counts as a human", async () => {
    const { sup, inner, registry, launch, row, notices } = make();
    const a = await launch("a");
    registry.setLimitResumes(a.id, 2);
    limitStop(instances[0]);
    expect(sup.cancelLimitResume(a.id)).toMatchObject({ status: "paused_limit", limitPause: { hold: "cancelled" } });
    expect(notices(a.id).at(-1)?.code).toBe("usage_limit_cancelled");
    vi.setSystemTime(T0 + 3 * HOUR);
    inner.limitTick();
    await Promise.resolve();
    expect(instances[0].prompts).toHaveLength(1);

    await sup.continueAfterLimit(a.id, "operator");
    expect(instances[0].prompts.at(-1)).toBe(kermanychMessagePrompt(LIMIT_RESUME_PROMPT));
    expect(notices(a.id).at(-1)?.code).toBe("usage_limit_resumed_now");
    expect(row(a.id).limitResumes).toBeUndefined();
    await expect(sup.continueAfterLimit(a.id, "operator")).rejects.toThrow("not paused");
  });

  it("stopping a paused session settles it stopped and drops the pause", async () => {
    const { sup, inner, launch, row } = make();
    const a = await launch("a");
    limitStop(instances[0]);
    await sup.stopSession(a.id);
    expect(row(a.id).status).toBe("stopped");
    expect(row(a.id).limitPause).toBeUndefined();
    vi.setSystemTime(T0 + 3 * HOUR);
    inner.limitTick();
    await Promise.resolve();
    expect(instances).toHaveLength(1);
  });

  it("survives the reaper and a wake: the child stops clean and the woken session is still paused", async () => {
    const { sup, registry, launch, row } = make();
    const a = await launch("a");
    registry.updateSession(a.id, { ompSessionFile: "/tmp/a.jsonl" });
    limitStop(instances[0]);
    await instances[0].stop();
    expect(row(a.id).status).toBe("paused_limit");
    // A wake rebuilds the log from omp's history, which carries the limit stop.
    history = [
      { role: "user", content: [{ type: "text", text: "task a" }], timestamp: T0 - 1000 },
      { role: "assistant", content: [{ type: "text", text: "Половина роботи" }], stopReason: "error", errorStatus: 429, errorMessage: ANTHROPIC_429(2 * HOUR), timestamp: T0 },
    ];
    await sup.resume(a.id);
    expect(row(a.id).status).toBe("paused_limit");
    expect(sup.getTranscript(a.id).at(-1)).toMatchObject({ kind: "notice", code: "usage_limit_reached", params: { time: expect.stringMatching(/\d\d:\d\d$/) } });
  });

  it("does not end a «Посіпака» run: no verdict consumed, no failure counted, its time cap frozen", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(T0);
    const { sup, inner, registry, launch, row } = make();
    const results: MinionRunResult[] = [];
    sup.minionResult$.subscribe((r) => results.push(r));
    const a = await launch("a");
    registry.updateSession(a.id, { minion: true });
    inner.minionRuns.set(a.id, { phase: "work" });
    inner.startMinionClock(a.id);

    limitStop(instances[0]);
    expect(row(a.id).status).toBe("paused_limit");
    expect(row(a.id).minionResult).toBeUndefined();
    // A paused run still counts toward the minion's cap.
    expect(sup.minionRunning()).toBe(1);
    vi.advanceTimersByTime(MINION_TIME_CAP_MS);
    expect(instances[0].prompts).not.toContain(MINION_TIME_CAP_PROMPT);

    vi.setSystemTime(Date.now() + HOUR);
    inner.limitTick();
    await vi.waitFor(() => expect(instances[0].prompts.at(-1)).toBe(kermanychMessagePrompt(LIMIT_RESUME_PROMPT)));
    // The cap runs again with what was left of it.
    vi.advanceTimersByTime(MINION_TIME_CAP_MS);
    await vi.waitFor(() => expect(instances[0].prompts).toContain(kermanychMessagePrompt(MINION_TIME_CAP_PROMPT)));
    expect(results).toEqual([]);
  });
});
