// apps/api/test/schedules.spec.ts
// «Задачі за розкладом» (docs/specs/2026-11-06-scheduled-tasks.md): the tick (one claim per
// occurrence, no refire after a restart, the overlap skip, catch-up inside and outside the
// window, the once switch-off, re-arming on an edit), the reminder slip and its snooze, a
// project run (the hidden card, the opening prompt, the no-ask overlay, the end that records,
// announces and retires the worktree, the failed launch that deletes its card, the time cap),
// a one-shot run (its folder, its tools, its stored answer), the preconditions that spend
// nothing, the controller's refusals, and a sleep (the wake gate, launches side by side, the
// launch's timeout and retries, one more session for a child a sleep killed). Real in-memory
// registry, a stubbed cloud, a fake runtime the test drives, and a clock faked to the minute.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { Task, TaskInsert } from "@kermanych/cloud";
import {
  ASSIGNED_BLOCK_HEADER,
  MINION_TIME_CAP_MS,
  LIMIT_RESUME_PROMPT,
  RESTART_RESUME_PROMPT,
  kermanychMessagePrompt,
  SCHEDULE_TICK_MS,
  type RpcEvent,
  type ScheduleDraft,
  type ScheduleSlip,
  type ServerEvent,
} from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";

type FakeChild = {
  opts: Record<string, unknown>;
  prompts: string[];
  alive: boolean;
  stopped: boolean;
  emit: (e: RpcEvent) => void;
  exit: (code: number | null, reason: string, cause?: string) => void;
};
const spawns: { opts: Record<string, unknown>; child: FakeChild }[] = [];
// The next child's start fails the way omp fails it: the exit callbacks fire, then start() rejects.
const startFailure = vi.hoisted(() => ({ next: undefined as string | undefined }));
// The cloud's next answers to createTask: a hold the call waits on first, then errors to throw.
const cloudCalls = vi.hoisted(() => ({ calls: 0, fail: [] as string[], hold: undefined as Promise<void> | undefined }));
vi.mock("../src/runtime/agent-runtime", () => {
  class FakeRuntime {
    prompts: string[] = [];
    alive = true;
    stopped = false;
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
    steer() {}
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
      this.stopped = true;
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

// The cloud: the cards the scheduler files, claims and deletes.
const USER = "11111111-1111-1111-1111-111111111111";
const cards = new Map<string, Task>();
const created: (TaskInsert & { createdBy: string })[] = [];
const deleted: string[] = [];
let cardSeq = 0;
// The cloud's project list: a multi-project run's launch checks its projects share a workspace.
let cloudProjects: { id: string; name: string; workspaceId: string }[] = [];
vi.mock("@kermanych/cloud", () => ({
  cloudEnv: () => ({ url: "https://cloud.test", apiKey: "key" }),
  getTask: async (_c: unknown, id: string) => cards.get(id),
  listProjects: async () => cloudProjects,
  patchTask: async () => undefined,
  createTask: async (_c: unknown, input: TaskInsert & { createdBy: string }) => {
    cloudCalls.calls++;
    const hold = cloudCalls.hold;
    cloudCalls.hold = undefined;
    if (hold) await hold;
    const failure = cloudCalls.fail.shift();
    if (failure) throw new Error(failure);
    created.push(input);
    const t: Task = {
      id: `card-${++cardSeq}`,
      projectId: input.projectId,
      title: input.title,
      description: input.description,
      status: "backlog",
      assigneeId: input.assigneeId,
      createdBy: input.createdBy,
      model: input.model,
      prefix: input.prefix,
      branchSlug: input.branchSlug,
      ...(input.linkedProjectIds ? { linkedProjectIds: input.linkedProjectIds } : {}),
      worktree: input.worktree ?? true,
      hidden: input.hidden ?? false,
      deepAnalysis: false,
      autoRun: input.autoRun ?? false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Task;
    cards.set(t.id, t);
    return t;
  },
  discardTask: async (_c: unknown, id: string) => {
    deleted.push(id);
    cards.delete(id);
  },
  claimTaskForLaunch: async (_c: unknown, id: string, userId: string, from: Task["status"]) => {
    const t = cards.get(id);
    if (!t || t.status !== from) return undefined;
    const next: Task = { ...t, status: "queued", assigneeId: userId };
    cards.set(id, next);
    return next;
  },
  releaseLaunchClaim: async () => undefined,
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { ScheduleService, LAUNCH_CALL_TIMEOUT_MS, SCHEDULE_START_DELAY_MS, scheduleDir } from "../src/schedules/schedule.service";
import { emitPowerEvent } from "../src/schedules/wake-gate";
import { SchedulesController } from "../src/http/schedules.controller";
import { scheduledRunRules } from "../src/schedules/schedule-prompt";
import { NO_ASK_OVERLAY } from "../src/minion/ask-overlay";
import { setKeepAwake } from "../src/minion/keep-awake";
import { setScheduleTray } from "../src/schedules/schedule-tray";
import { stubSkills } from "./skills-stub";
import { SkillsService } from "../src/skills/skills.service";

// `null`: no limit on agent slots, as on a machine that declined the resource profile.
let agentSlots: number | null = null;
const resources = {
  active: () => (agentSlots === null ? null : { agents: agentSlots, subagents: 2, background: false, testWorkers: 1, lowerPriority: false, watchdog: false, criticalAction: "kill" }),
  ompOverlay: async () => undefined,
  claudeEnv: () => undefined,
  promptParagraph: () => undefined,
  renice: () => {},
  onChange: () => {},
} as unknown as MachineResourcesService;

let signedIn = true;
// When the api's token expires; `undefined`: the session does not say.
let expiresAt: string | undefined;
// Skill names the library knows; anything else is `missing`.
let knownSkills = new Set<string>();
// Those of the unknown ones whose SKILL.md leads out of the repository.
let outsideSkills: string[] = [];
let home = "";

// One run of the app: its database and the two services a restart takes down and brings up.
type Process = { registry: RegistryService; svc: ScheduleService; sup: SupervisorService };
// The ones a test started with their timers: stopped when the test ends.
const restarted: Process[] = [];

function make(registry = new RegistryService(":memory:")) {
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
    changedFiles: vi.fn().mockResolvedValue([]),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    hasUncommitted: vi.fn().mockResolvedValue(false),
    fetchBranch: vi.fn().mockResolvedValue("skipped"),
    refExists: vi.fn().mockResolvedValue(false),
    behindCount: vi.fn().mockResolvedValue(0),
    listBranches: vi.fn().mockResolvedValue([]),
    readCopy: vi.fn(async (repo: string) => ({ path: `${repo}/.worktrees/kermanych-read`, sha: "abc1234567", stale: false })),
  };
  const auth = {
    current: () => (signedIn ? { userId: USER, accessToken: "token", expiresAt } : undefined),
    cloudClient: () => ({}),
  } as unknown as AuthService;
  const assignedForNames = vi.fn(async (_scope: unknown, names: readonly string[]) => {
    const found = names.filter((n) => knownSkills.has(n));
    return {
      block: found.length ? `\n\n${ASSIGNED_BLOCK_HEADER}\n\n${found.map((n) => `### ${n}\nBody of ${n}.`).join("\n\n")}` : "",
      view: [],
      missing: names.filter((n) => !knownSkills.has(n)),
      ...(outsideSkills.length ? { outside: outsideSkills } : {}),
    };
  });
  const skills = Object.assign(stubSkills(), { assignedForNames }) as unknown as SkillsService;
  const models = { validModel: async (w: string | undefined) => w } as unknown as ModelsService;
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, auth, skills, models, undefined, undefined, resources);
  const svc = new ScheduleService(registry, sup, auth, skills);
  const events: ServerEvent[] = [];
  sup.events$.subscribe((e) => events.push(e));
  const ctl = new SchedulesController(svc, registry);
  // Bound = a checkout on this machine; `false` unbinds an existing row.
  const bindProject = (id: string, bound = true) =>
    registry.listProjects().some((p) => p.id === id)
      ? registry.patchProject(id, { localRepoPath: bound ? `/tmp/kmq-schedule-${id}` : "" })
      : registry.upsertProject({ id, name: id, localRepoPath: bound ? `/tmp/kmq-schedule-${id}` : "" });
  const slips = () => events.filter((e): e is Extract<ServerEvent, { type: "schedule_slip" }> => e.type === "schedule_slip").map((e) => e.slip);
  return { registry, sup, svc, ctl, worktree, assignedForNames, events, slips, bindProject };
}

const at = (iso: string) => vi.setSystemTime(new Date(iso));

const draft = (over: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  name: "Вітаміни",
  kind: "reminder",
  prompt: "Випити вітаміни",
  schedule: { type: "daily", time: "19:00" },
  timeZone: "UTC",
  ...over,
});

// One whole answer of a child: the text, then the turn's end.
function answer(child: FakeChild, text: string) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } } as unknown as RpcEvent);
  child.emit({ type: "message_end", message: { role: "assistant" } } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

// A turn the plan's usage limit cut, as omp ends it (docs/specs/2026-12-03-usage-limit-pause.md):
// some text, then an assistant message with the 429 and the provider's wait.
function limitStop(child: FakeChild, retryAfterMs: number) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Половина відповіді" } } as unknown as RpcEvent);
  child.emit({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: `429 {"type":"error","error":{"type":"rate_limit_error"}} retry-after-ms=${retryAfterMs}`, timestamp: Date.now() },
  } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

// A turn whose final reply the provider's stream cut twice, as omp ends it (the runs of
// 2026-12-19): a remark and a tool call, then the reply in three messages, each going on from the
// character the one before stopped at.
const CUT_REPLY = ["Пропоную фічу «Пробудження».\n\nПодробиці нижче.", "- **17.12:** не вдалося.\n\n## Notes for the next run\n- спільні «Зн", "ахідки» (11-23)."];
function cutAnswer(child: FakeChild) {
  const said = (text: string, stopReason: string) => {
    child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } } as unknown as RpcEvent);
    const error = stopReason === "error" ? { errorMessage: "The socket connection was closed unexpectedly before the response completed" } : {};
    child.emit({ type: "message_end", message: { role: "assistant", stopReason, ...error } } as unknown as RpcEvent);
  };
  child.emit({ type: "agent_start" } as RpcEvent);
  said("Дивлюся журнали.", "toolUse");
  child.emit({ type: "tool_execution_start", toolName: "bash", toolCallId: "c1", args: { command: "ls" } } as RpcEvent);
  child.emit({ type: "tool_execution_end", toolName: "bash", toolCallId: "c1", isError: false, result: { content: [{ type: "text", text: "ok" }] } } as RpcEvent);
  said(CUT_REPLY[0]!, "error");
  said(CUT_REPLY[1]!, "error");
  said(CUT_REPLY[2]!, "stop");
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}
// What the cut turn above records: the whole final reply, mended where it broke.
const CUT_RUN = { status: "done", summary: "Пропоную фічу «Пробудження».", notes: "- спільні «Знахідки» (11-23)." };
const CUT_BODY = "Пропоную фічу «Пробудження».\n\nПодробиці нижче.\n- **17.12:** не вдалося.";

// A turn the model's provider ended with an error omp did not recover from.
function providerError(child: FakeChild, errorMessage: string) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Половина відповіді" } } as unknown as RpcEvent);
  child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage } } as unknown as RpcEvent);
  child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
}

const childIn = (cwd: string) => spawns.find((s) => s.opts.cwd === cwd)?.child;

// A 19:00 run's launch and its three retries.
const TRIES = ["19:00:20", "19:01:30", "19:03:40", "19:08:50"];

beforeEach(() => {
  spawns.length = 0;
  cards.clear();
  created.length = 0;
  deleted.length = 0;
  cardSeq = 0;
  cloudProjects = [];
  cloudCalls.calls = 0;
  cloudCalls.fail = [];
  cloudCalls.hold = undefined;
  signedIn = true;
  expiresAt = undefined;
  agentSlots = null;
  knownSkills = new Set(["weekly-report"]);
  outsideSkills = [];
  home = mkdtempSync(join(tmpdir(), "kmq-schedules-"));
  process.env.KERMANYCH_SKILLS_HOME = home;
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(async () => {
  for (const p of restarted.splice(0)) {
    await p.svc.onModuleDestroy();
    await p.sup.onModuleDestroy();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setKeepAwake(undefined);
  setScheduleTray(undefined);
  delete process.env.KERMANYCH_SKILLS_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("the tick", () => {
  it("fires a reminder once per occurrence, and a restart does not fire it again", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(draft());
    expect(task.nextAt).toBe("2026-11-06T19:00:00.000Z");

    at("2026-11-06T18:59:00Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)).toEqual([]);

    at("2026-11-06T19:00:30Z");
    await svc.tick();
    await svc.tick();
    const runs = registry.listScheduleRuns(task.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ scheduledFor: "2026-11-06T19:00:00.000Z", trigger: "schedule", status: "done" });
    expect(slips()).toHaveLength(1);
    expect(slips()[0]).toMatchObject({ kind: "reminder", scheduleId: task.id, scheduleName: "Вітаміни", text: "Випити вітаміни", late: false, seen: false });
    expect(svc.list()[0]!.nextAt).toBe("2026-11-07T19:00:00.000Z");

    // A new process on the same database: the claim is there, nothing fires.
    const again = make(registry);
    at("2026-11-06T19:03:00Z");
    await again.svc.tick();
    expect(registry.listScheduleRuns(task.id)).toHaveLength(1);
    expect(again.slips()).toEqual([]);
  });

  it("lands a missed reminder once, marked late, however many were slept through", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-03T12:00:00Z");
    const task = await svc.create(draft());
    at("2026-11-06T21:00:00Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)).toHaveLength(1);
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-11-06T19:00:00.000Z", trigger: "catch-up" });
    expect(slips()).toHaveLength(1);
    expect(slips()[0]!.late).toBe(true);
  });

  it("switches a «once» task off after it fires", async () => {
    const { svc, slips } = make();
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(draft({ schedule: { type: "once", at: "2026-11-06T18:30" } }));
    at("2026-11-06T18:30:10Z");
    await svc.tick();
    expect(slips()).toHaveLength(1);
    const after = svc.list().find((t) => t.id === task.id)!;
    expect(after.enabled).toBe(false);
    expect(after.nextAt).toBeUndefined();
  });

  it("re-arms on a changed schedule and on a resume, so an edit never fires the past", async () => {
    const { svc, registry } = make();
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(draft());
    // At 19:20 the 19:00 occurrence has not been ticked yet; moving it to 19:10 must not fire 19:10.
    at("2026-11-06T19:20:00Z");
    await svc.update(task.id, { schedule: { type: "daily", time: "19:10" } });
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)).toEqual([]);

    // Paused through 19:10 next day, resumed at 19:30: nothing fires for the paused time.
    await svc.update(task.id, { enabled: false });
    at("2026-11-07T19:30:00Z");
    const resumed = await svc.update(task.id, { enabled: true });
    expect(resumed.armedAt).toBe("2026-11-07T19:30:00.000Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)).toEqual([]);
    expect(resumed.nextAt).toBe("2026-11-08T19:10:00.000Z");

    // A rename does not re-arm.
    const renamed = await svc.update(task.id, { name: "Вітамін D" });
    expect(renamed.armedAt).toBe(resumed.armedAt);
  });

  it("catches an agent task up inside its window and records «Пропущено» outside it", async () => {
    const { svc, registry, slips } = make();
    // Every 4 hours: the window is half the period, 2 hours.
    at("2026-11-06T07:30:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [], schedule: { type: "hourly", every: 4, minute: 0 } }));

    // 08:00 missed by 2.5 h: past the window.
    at("2026-11-06T10:30:00Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-11-06T08:00:00.000Z", status: "skipped", reason: "missed" });
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "skipped", reason: "missed", late: true });
    expect(spawns).toHaveLength(0);

    // 12:00 missed by 1.5 h: inside the window, run late.
    at("2026-11-06T13:30:00Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-11-06T12:00:00.000Z", trigger: "catch-up", status: "running" });
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))).toBeDefined());
  });

  it("skips an occurrence that comes due while the previous run still goes", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T07:30:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [], schedule: { type: "hourly", every: 1, minute: 0 } }));
    at("2026-11-06T08:00:10Z");
    await svc.tick();
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))).toBeDefined());
    expect(svc.list()[0]!.running).toBe(true);
    expect(svc.list()[0]!.lastRun).toEqual({ status: "running", startedAt: "2026-11-06T08:00:10.000Z" });

    at("2026-11-06T09:00:10Z");
    await svc.tick();
    expect(svc.list()[0]!.lastRun).toMatchObject({ status: "skipped", reason: "overlap" });
    const [latest] = registry.listScheduleRuns(task.id);
    expect(latest).toMatchObject({ scheduledFor: "2026-11-06T09:00:00.000Z", status: "skipped", reason: "overlap" });
    expect(slips().at(-1)).toMatchObject({ status: "skipped", reason: "overlap" });
    expect(spawns).toHaveLength(1);
  });

  it("ticks on its own: once shortly after start, then every minute", async () => {
    // A second useFakeTimers on an installed clock keeps the first `toFake` list: reinstall.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const { svc, registry } = make();
    const tray = vi.fn();
    setScheduleTray(tray);
    at("2026-11-06T18:59:00Z");
    const task = await svc.create(draft());
    svc.onModuleInit();
    expect(tray).toHaveBeenLastCalledWith({ active: true, next: { name: "Вітаміни", at: "2026-11-06T19:00:00.000Z" } });
    await vi.advanceTimersByTimeAsync(SCHEDULE_START_DELAY_MS);
    expect(registry.listScheduleRuns(task.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    expect(registry.listScheduleRuns(task.id)).toHaveLength(1);
    expect(tray).toHaveBeenLastCalledWith({ active: true, next: { name: "Вітаміни", at: "2026-11-07T19:00:00.000Z" } });
    svc.onModuleDestroy();
  });

  it("launches every due task side by side, so one launch that hangs holds no other", async () => {
    const { svc, registry, bindProject } = make();
    bindProject("p1");
    // First in the list: a project run whose card the cloud is slow to file. The list is ordered
    // by `created_at`, then the random id: each task gets its own second so the order is fixed.
    at("2026-11-06T18:00:00Z");
    const slow = await svc.create(draft({ kind: "agent", name: "Звіт", prompt: "x", projectIds: ["p1"], skills: [] }));
    at("2026-11-06T18:00:01Z");
    const reminder = await svc.create(draft({ name: "Вітаміни" }));
    at("2026-11-06T18:00:02Z");
    const other = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [] }));
    const hold = Promise.withResolvers<void>();
    cloudCalls.hold = hold.promise;
    at("2026-11-06T19:00:20Z");
    const tick = svc.tick();
    expect(registry.listScheduleRuns(reminder.id)).toMatchObject([{ status: "done" }]);
    await vi.waitFor(() => expect(childIn(scheduleDir(other.id))).toBeDefined());
    expect(registry.listScheduleRuns(slow.id)).toMatchObject([{ status: "running" }]);
    expect(registry.listScheduleRuns(slow.id)[0]!.sessionId).toBeUndefined();
    hold.resolve();
    await tick;
    expect(registry.listScheduleRuns(slow.id)[0]!.sessionId).toBeDefined();
  });

  it("switches a fired «once» off without reverting an edit made meanwhile", async () => {
    const { svc, registry } = make();
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(draft({ schedule: { type: "once", at: "2026-11-06T18:30" } }));
    at("2026-11-06T18:30:10Z");
    // The tick read the row; the operator renames it before the switch-off is written.
    const listed = registry.listSchedules();
    vi.spyOn(registry, "listSchedules").mockReturnValueOnce(listed);
    registry.putSchedule({ ...registry.getSchedule(task.id)!, name: "Перейменовано" });
    await svc.tick();
    expect(registry.getSchedule(task.id)).toMatchObject({ name: "Перейменовано", enabled: false });
  });

  it("refuses a «once» in the past, on create and on resume, and re-enables one moved to the future", async () => {
    const { svc, ctl } = make();
    const tray = vi.fn();
    setScheduleTray(tray);
    at("2026-11-06T18:00:00Z");
    await expect(svc.create(draft({ schedule: { type: "once", at: "2026-11-06T17:59" } }))).rejects.toMatchObject({ rejection: { code: "schedule_at_past", params: { value: "2026-11-06T17:59" } } });
    await expect(ctl.create(draft({ schedule: { type: "once", at: "2026-11-06T18:00" } }))).rejects.toBeInstanceOf(BadRequestException);

    const task = await svc.create(draft({ schedule: { type: "once", at: "2026-11-06T18:30" } }));
    expect(tray).toHaveBeenLastCalledWith({ active: true, next: { name: "Вітаміни", at: "2026-11-06T18:30:00.000Z" } });
    at("2026-11-06T18:30:10Z");
    await svc.tick();
    // Fired and off: nothing left to wait for, background mode ends.
    expect(tray).toHaveBeenLastCalledWith({ active: false });
    await expect(svc.update(task.id, { enabled: true })).rejects.toMatchObject({ rejection: { code: "schedule_at_past" } });
    // A rename of the fired task is no resume and is not refused.
    expect((await svc.update(task.id, { name: "Ще раз" })).enabled).toBe(false);
    const moved = await svc.update(task.id, { schedule: { type: "once", at: "2026-11-07T09:00" } });
    expect(moved).toMatchObject({ enabled: true, nextAt: "2026-11-07T09:00:00.000Z" });
  });
});

describe("reminder slips", () => {
  it("hide while snoozed and come back unseen when the snooze is up", async () => {
    const { svc, slips } = make();
    at("2026-11-06T18:00:00Z");
    await svc.create(draft());
    at("2026-11-06T19:00:05Z");
    await svc.tick();
    const [slip] = slips() as [ScheduleSlip];
    svc.markSeen([slip.id]);
    svc.snooze(slip.id, 10);
    expect(svc.slips()).toEqual([]);

    at("2026-11-06T19:05:00Z");
    await svc.tick();
    expect(slips()).toHaveLength(1);

    at("2026-11-06T19:10:30Z");
    await svc.tick();
    expect(slips()).toHaveLength(2);
    expect(slips()[1]).toMatchObject({ id: slip.id, seen: false, at: "2026-11-06T19:10:30.000Z" });
    expect(slips()[1]!.snoozedUntil).toBeUndefined();
    expect(svc.slips().map((s) => s.id)).toEqual([slip.id]);
  });

  it("deleting a task mid-run releases keep-awake and announces nothing when the run ends", async () => {
    const { svc, registry, slips } = make();
    const hold = vi.fn();
    setKeepAwake(hold);
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [] }));
    await svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    expect(hold).toHaveBeenLastCalledWith(true);
    const before = slips().length;
    svc.remove(task.id);
    expect(hold).toHaveBeenLastCalledWith(false);
    expect(registry.listRunningScheduleRuns()).toEqual([]);
    const child = childIn(scheduleDir(task.id))!;
    answer(child, "Новини");
    await vi.waitFor(() => expect(child.stopped).toBe(true));
    expect(slips()).toHaveLength(before);
    expect(hold).toHaveBeenLastCalledWith(false);
  });
});

describe("a project run", () => {
  const agentDraft = (over: Partial<ScheduleDraft> = {}) =>
    draft({ kind: "agent", name: "Звіт", prompt: "Згенеруй звіт про стан проєкту", projectIds: ["p1"], skills: ["weekly-report"], ...over });

  it("files a hidden card, opens with the scheduled-run rules and skills, and retires its worktree when it ends", async () => {
    const { svc, registry, bindProject, worktree, slips } = make();
    const hold = vi.fn();
    setKeepAwake(hold);
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    at("2026-11-06T19:00:20Z");
    await svc.tick();

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      projectId: "p1",
      title: "Розклад · Звіт · 2026-11-06 19:00",
      description: "Згенеруй звіт про стан проєкту",
      assigneeId: USER,
      createdBy: USER,
      hidden: true,
      autoRun: false,
      worktree: true,
    });
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    expect(session).toMatchObject({ taskId: "card-1", schedule: { id: task.id, name: "Звіт" }, worktree: true });
    expect(session.deepAnalysis).toBeUndefined();
    const run = registry.listScheduleRuns(task.id)[0]!;
    expect(run).toMatchObject({ status: "running", sessionId: session.id });
    expect(hold).toHaveBeenLastCalledWith(true);

    const { child, opts } = spawns.find((s) => s.opts.cwd === session.worktreePath)!;
    const prompt = child.prompts[0]!;
    expect(prompt.startsWith(scheduledRunRules("Звіт", true))).toBe(true);
    expect(prompt).toContain("Never commit");
    expect(prompt).toContain(`${ASSIGNED_BLOCK_HEADER}\n\n### weekly-report`);
    expect(prompt).toContain("Згенеруй звіт про стан проєкту");
    expect(prompt).not.toMatch(/Co-Authored-By/);
    expect(readFileSync((opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);

    answer(child, "Усе зелене: 3 знахідки\n\nПодробиці нижче.");
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "done", summary: "Усе зелене: 3 знахідки", sessionId: session.id });
    // The whole answer rides the slip too: «Створити задачу» seeds the task from it, not from one line.
    expect(slips().at(-1)).toMatchObject({
      kind: "run",
      status: "done",
      text: "Усе зелене: 3 знахідки",
      body: "Усе зелене: 3 знахідки\n\nПодробиці нижче.",
      sessionId: session.id,
      projectId: "p1",
      late: false,
    });
    await vi.waitFor(() => expect(worktree.removeBranch).toHaveBeenCalledWith("/tmp/kmq-schedule-p1", session.branch));
    expect(worktree.removeWorktree).toHaveBeenCalledWith("/tmp/kmq-schedule-p1", session.worktreePath);
    await vi.waitFor(() => expect(registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));
    expect(child.stopped).toBe(true);
    expect(hold).toHaveBeenLastCalledWith(false);
  });

  // docs/specs/2026-12-22-schedule-projects-and-form.md, decision 2.
  it("of several projects is one session over all their repositories, retired in each", async () => {
    const { svc, registry, worktree, slips } = make();
    for (const id of ["fe", "be"]) registry.upsertProject({ id, name: id.toUpperCase(), localRepoPath: `/tmp/kmq-schedule-${id}`, workspaceId: "w1" });
    cloudProjects = [
      { id: "fe", name: "FE", workspaceId: "w1" },
      { id: "be", name: "BE", workspaceId: "w1" },
    ];
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft({ projectIds: ["fe", "be"], skills: [] }));
    expect(task.projectIds).toEqual(["fe", "be"]);
    at("2026-11-06T19:00:20Z");
    await svc.tick();

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ projectId: "fe", linkedProjectIds: ["be"], hidden: true });
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    expect(session.projectId).toBe("fe");
    expect(session.extraRepos?.map((r) => r.projectId)).toEqual(["be"]);
    const beTree = session.extraRepos![0]!.worktreePath;
    expect(beTree).toBeTruthy();
    expect(worktree.addWorktree).toHaveBeenCalledWith("/tmp/kmq-schedule-be", beTree, session.branch, expect.anything());

    const { child } = spawns.find((s) => s.child.prompts.length)!;
    answer(child, "FE і BE узгоджені");
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "done", text: "FE і BE узгоджені", sessionId: session.id, projectId: "fe" });
    await vi.waitFor(() => expect(worktree.removeBranch).toHaveBeenCalledWith("/tmp/kmq-schedule-be", session.branch));
    expect(worktree.removeBranch).toHaveBeenCalledWith("/tmp/kmq-schedule-fe", session.branch);
    expect(worktree.removeWorktree).toHaveBeenCalledWith("/tmp/kmq-schedule-be", beTree);
    await vi.waitFor(() => expect(registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));
    expect(registry.listSessions().find((s) => s.id === session.id)!.extraRepos![0]!.worktreePath).toBe("");
  });

  it("refuses projects of two workspaces, and fails a run whose project is not bound here, naming it", async () => {
    const { svc, registry, slips } = make();
    registry.upsertProject({ id: "fe", name: "FE", localRepoPath: "/tmp/kmq-schedule-fe", workspaceId: "w1" });
    registry.upsertProject({ id: "other", name: "Other", localRepoPath: "/tmp/kmq-schedule-other", workspaceId: "w2" });
    registry.upsertProject({ id: "be", name: "BE", localRepoPath: "", workspaceId: "w1" });
    at("2026-11-06T18:00:00Z");
    await expect(svc.create(agentDraft({ projectIds: ["fe", "other"], skills: [] }))).rejects.toMatchObject({ rejection: { code: "schedule_projects_workspace" } });
    const task = await svc.create(agentDraft({ projectIds: ["fe", "be"], skills: [] }));
    await expect(svc.update(task.id, { projectIds: ["fe", "other"] })).rejects.toMatchObject({ rejection: { code: "schedule_projects_workspace" } });
    await svc.runNow(task.id);
    await vi.waitFor(() => expect(slips().at(-1)).toMatchObject({ status: "failed", reason: "project_unbound", projectId: "fe" }));
    expect(created).toHaveLength(0);
    // The set changes as a whole: a project goes, the task is personal with none.
    expect((await svc.update(task.id, { projectIds: ["fe"] })).projectIds).toEqual(["fe"]);
    expect((await svc.update(task.id, { projectIds: [] })).projectIds).toEqual([]);
  });

  it("records the whole final reply of a turn the provider's stream cut, its notes included", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    at("2026-11-06T19:00:20Z");
    await svc.tick();
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    const run = registry.listScheduleRuns(task.id)[0]!;

    cutAnswer(childIn(session.worktreePath!)!);
    expect(registry.getScheduleRun(run.id)).toMatchObject(CUT_RUN);
    expect(slips().at(-1)).toMatchObject({ status: "done", text: CUT_RUN.summary, body: CUT_BODY });
  });

  it("deletes the card when the launch fails", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    at("2026-11-06T19:00:20Z");
    startFailure.next = "omp exploded";
    await svc.tick();
    expect(deleted).toEqual(["card-1"]);
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ status: "failed", reason: "launch_failed" });
    expect(registry.listSessions()).toEqual([]);
    expect(slips().at(-1)).toMatchObject({ status: "failed", reason: "launch_failed" });
  });

  it("tries a launch that failed on the network again after 1 and then 2 minutes, and launches it", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    cloudCalls.fail = ["TypeError: fetch failed", "TypeError: fetch failed"];
    at("2026-11-06T19:00:20Z");
    await svc.tick();
    const run = registry.listScheduleRuns(task.id)[0]!;
    expect(run).toMatchObject({ status: "running" });
    expect(slips()).toEqual([]);

    at("2026-11-06T19:01:10Z");
    await svc.tick();
    expect(cloudCalls.calls).toBe(1);
    at("2026-11-06T19:01:30Z");
    await svc.tick();
    expect(cloudCalls.calls).toBe(2);
    at("2026-11-06T19:03:20Z");
    await svc.tick();
    expect(cloudCalls.calls).toBe(2);
    at("2026-11-06T19:03:40Z");
    await svc.tick();
    expect(cloudCalls.calls).toBe(3);
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "running", sessionId: registry.listSessions()[0]!.id });
    expect(slips()).toEqual([]);
    // Another occurrence cannot fire while it waited: the run was running all along.
    expect(registry.listScheduleRuns(task.id)).toHaveLength(1);
  });

  it("fails as offline, not with the network error, once the tries run out", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    // The network is what failed, whatever became of the token meanwhile.
    expiresAt = "2026-11-06T12:00:00.000Z";
    cloudCalls.fail = Array<string>(4).fill("TypeError: fetch failed");
    for (const when of TRIES) {
      at(`2026-11-06T${when}Z`);
      await svc.tick();
    }
    expect(cloudCalls.calls).toBe(4);
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ status: "failed", reason: "offline", detail: "TypeError: fetch failed" });
    expect(slips()).toHaveLength(1);
    expect(slips()[0]).toMatchObject({ status: "failed", reason: "offline" });
    expect(slips()[0]!.text).toMatch(/^Не виконано: немає зв’язку з хмарою/);
  });

  // The last of the tries comes at 19:08:50; five minutes past the expiry is the border.
  it.each([
    ["an hour ago", "2026-11-06T18:08:50.000Z", "not_signed_in", /^Не виконано: ви не ввійшли в Керманич/],
    ["just before the run", "2026-11-06T19:00:10.000Z", "not_signed_in", /^Не виконано: ви не ввійшли в Керманич/],
    ["a minute ago, and the window may still refresh it", "2026-11-06T19:07:50.000Z", "offline", /^Не виконано: немає зв’язку з хмарою/],
    ["at a time the session does not say", undefined, "offline", /^Не виконано: немає зв’язку з хмарою/],
  ])("a token that expired %s ends the tries with its own reason", async (_when, expiry, reason, text) => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    expiresAt = expiry;
    cloudCalls.fail = Array<string>(4).fill("JWT expired");
    for (const when of TRIES) {
      expect(slips()).toEqual([]);
      at(`2026-11-06T${when}Z`);
      await svc.tick();
    }
    expect(cloudCalls.calls).toBe(4);
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ status: "failed", reason, detail: "JWT expired" });
    expect(slips()).toHaveLength(1);
    expect(slips()[0]!.text).toMatch(text);
  });

  it("launches on the next try when the window refreshed the token meanwhile", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    expiresAt = "2026-11-06T12:00:00.000Z";
    cloudCalls.fail = ["JWT expired"];
    at("2026-11-06T19:00:20Z");
    await svc.tick();
    expiresAt = "2026-11-06T20:00:00.000Z";
    at("2026-11-06T19:01:30Z");
    await svc.tick();
    expect(registry.listScheduleRuns(task.id)[0]).toMatchObject({ status: "running", sessionId: registry.listSessions()[0]!.id });
    expect(slips()).toEqual([]);
  });

  it("times out a cloud call that hangs, deletes the card it files late, and tries again", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());
    const hold = Promise.withResolvers<void>();
    cloudCalls.hold = hold.promise;
    at("2026-11-06T19:00:20Z");
    const tick = svc.tick();
    await vi.advanceTimersByTimeAsync(LAUNCH_CALL_TIMEOUT_MS);
    await tick;
    const run = registry.listScheduleRuns(task.id)[0]!;
    expect(run).toMatchObject({ status: "running" });
    expect(run.sessionId).toBeUndefined();
    expect(slips()).toEqual([]);

    hold.resolve();
    await vi.waitFor(() => expect(deleted).toEqual(["card-1"]));
    at("2026-11-06T19:02:00Z");
    await svc.tick();
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "running", sessionId: registry.listSessions()[0]!.id });
  });

  it("fails without spending anything when signed out, unbound, or a skill is gone", async () => {
    const { svc, registry, bindProject, slips } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft());

    signedIn = false;
    let run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "not_signed_in" }));

    signedIn = true;
    bindProject("p1", false);
    run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "project_unbound" }));

    bindProject("p1");
    knownSkills = new Set();
    run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "skill_missing", detail: "weekly-report" }));

    outsideSkills = ["weekly-report"];
    run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "skill_outside", detail: "weekly-report" }));

    expect(created).toEqual([]);
    expect(spawns).toEqual([]);
    expect(slips().map((s) => s.reason)).toEqual(["not_signed_in", "project_unbound", "skill_missing", "skill_outside"]);
  });

  it("fails at the time cap and is retired", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { svc, registry, bindProject, worktree } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    vi.advanceTimersByTime(MINION_TIME_CAP_MS);
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "timeout", trigger: "manual" });
    await vi.waitFor(() => expect(worktree.removeWorktree).toHaveBeenCalled());
  });

  it("pauses on the plan's usage limit with its time cap frozen, and continues to an answer after the reset", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { svc, sup, registry, bindProject, slips } = make();
    // The 30-second tick runs from onModuleInit, which the spec does not start: it is driven here.
    const ticking = sup as unknown as { limitTick(): void };
    bindProject("p1");
    at("2026-11-06T19:30:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    const { child } = spawns.find((s) => s.opts.cwd === session.worktreePath)!;

    // Resets at 21:30, before tomorrow's 19:00: the run waits for it.
    limitStop(child, 2 * 3_600_000);
    await vi.waitFor(() => expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("paused_limit"));
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });
    vi.advanceTimersByTime(MINION_TIME_CAP_MS);
    expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });

    at("2026-11-06T21:32:00Z");
    ticking.limitTick();
    await vi.waitFor(() => expect(child.prompts.at(-1)).toBe(kermanychMessagePrompt(LIMIT_RESUME_PROMPT)));
    answer(child, "Звіт готовий");
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "done", summary: "Звіт готовий" }));
    expect(slips().map((s) => s.status)).toEqual(["done"]);
  });

  it("is skipped as usage_limit and retired when the limit resets only after the next occurrence", async () => {
    const { svc, registry, bindProject, worktree, slips } = make();
    bindProject("p1");
    at("2026-11-06T19:30:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    const { child } = spawns.find((s) => s.opts.cwd === session.worktreePath)!;

    // Resets tomorrow at 19:30, after tomorrow's 19:00.
    limitStop(child, 24 * 3_600_000);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "skipped", reason: "usage_limit", sessionId: session.id }));
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "skipped", reason: "usage_limit", sessionId: session.id });
    await vi.waitFor(() => expect(registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));
    expect(registry.listSessions().find((s) => s.id === session.id)?.limitPause).toBeUndefined();
    expect(worktree.removeWorktree).toHaveBeenCalledWith("/tmp/kmq-schedule-p1", session.worktreePath);
  });

  it("fails with the provider's words, not done with half an answer, when the model's provider ends the turn", async () => {
    const { svc, registry, slips, bindProject } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const session = registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    providerError(childIn(session.worktreePath!)!, "400 The model is not valid");
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "run_failed", detail: "400 The model is not valid", sessionId: session.id }));
    expect(registry.getScheduleRun(run.id)?.summary).toBeUndefined();
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "failed", reason: "run_failed", sessionId: session.id });
    await vi.waitFor(() => expect(registry.listSessions().find((s) => s.id === session.id)?.status).toBe("merged"));
  });

  it("tells the next run what the earlier runs concluded, and not what failed", async () => {
    const { svc, registry, bindProject } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const childOf = async (runId: string): Promise<FakeChild> => {
      await vi.waitFor(() => expect(registry.getScheduleRun(runId)?.sessionId).toBeDefined());
      const session = registry.listSessions().find((s) => s.id === registry.getScheduleRun(runId)!.sessionId)!;
      // The latest spawn there: a retired run's worktree path may be reused by the next run.
      return spawns.findLast((s) => s.opts.cwd === session.worktreePath)!.child;
    };

    const first = await svc.runNow(task.id);
    const firstChild = await childOf(first.id);
    expect(firstChild.prompts[0]).not.toContain("## Earlier runs of this task");
    answer(firstChild, "Пропоную фічу «Петля після ПР»\n\nПодробиці нижче.");
    expect(registry.getScheduleRun(first.id)).toMatchObject({ status: "done" });

    signedIn = false;
    const failed = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(failed.id)).toMatchObject({ status: "failed" }));
    signedIn = true;

    at("2026-11-07T09:30:00Z");
    const second = await svc.runNow(task.id);
    const prompt = (await childOf(second.id)).prompts[0]!;
    const block = prompt.slice(prompt.indexOf("## Earlier runs of this task"), prompt.indexOf("## The task"));
    expect(block).toMatch(/^## Earlier runs of this task\n\n.+\n\n- 2026-11-06 18:00 — Пропоную фічу «Петля після ПР»\n\n$/);
  });

  it("tells the next run the findings earlier runs of the task reported, and not another task's", async () => {
    const { svc, registry, bindProject } = make();
    bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await svc.create(agentDraft({ skills: [] }));
    const other = await svc.create(agentDraft({ skills: [], name: "Інша" }));
    const sessionOf = async (runId: string) => {
      await vi.waitFor(() => expect(registry.getScheduleRun(runId)?.sessionId).toBeDefined());
      const session = registry.listSessions().find((s) => s.id === registry.getScheduleRun(runId)!.sessionId)!;
      return { session, child: spawns.findLast((s) => s.opts.cwd === session.worktreePath)!.child };
    };
    const report = (title: string) => ({ kind: "bug" as const, title, context: "c", evidence: ["a.ts:1"], acceptanceCriteria: ["fixed"] });

    const first = await sessionOf((await svc.runNow(task.id)).id);
    registry.addFinding(first.session.id, report("Падає парсер дат"));
    answer(first.child, "Знайшов одну проблему");
    const foreign = await sessionOf((await svc.runNow(other.id)).id);
    registry.addFinding(foreign.session.id, report("Чужа знахідка"));
    answer(foreign.child, "Готово");

    at("2026-11-07T09:30:00Z");
    const prompt = (await sessionOf((await svc.runNow(task.id)).id)).child.prompts[0]!;
    const block = prompt.slice(prompt.indexOf("## Findings earlier runs reported"), prompt.indexOf("## The task"));
    expect(block).toMatch(/^## Findings earlier runs reported\n\n.+\n\n- \[open\] \(bug\) Падає парсер дат\n\n$/);
  });
});

describe("memory between runs", () => {
  // A run without a project: one child per run, in the task's folder.
  async function nextRun(svc: ScheduleService, registry: RegistryService, taskId: string) {
    const before = spawns.length;
    const run = await svc.runNow(taskId);
    await vi.waitFor(() => expect(spawns[before]?.child.prompts).toHaveLength(1));
    const child = spawns[before]!.child;
    return {
      run,
      prompt: child.prompts[0]!,
      finish: async (text: string) => {
        answer(child, text);
        await vi.waitFor(() => expect(registry.getScheduleRun(run.id)?.status).toBe("done"));
      },
    };
  }
  const section = (prompt: string, heading: string) => {
    const from = prompt.indexOf(heading);
    return from < 0 ? "" : prompt.slice(from, prompt.indexOf("\n\n## ", from + heading.length));
  };

  it("cuts the notes out of the answer and hands them on past a failed run and a run that left none", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: ["weekly-report"] }));

    const first = await nextRun(svc, registry, task.id);
    expect(first.prompt).toContain("## Notes for the next run");
    expect(first.prompt).not.toContain("## Notes from the previous run");
    await first.finish("TypeScript 6.1 вийшов\n\n- новина 1\n\n### Notes for the next run:\n\nПереглянуто до 6 листопада.");
    expect(registry.getScheduleRun(first.run.id)).toMatchObject({ summary: "TypeScript 6.1 вийшов", notes: "Переглянуто до 6 листопада." });
    expect(slips().at(-1)).toMatchObject({ text: "TypeScript 6.1 вийшов", body: "TypeScript 6.1 вийшов\n\n- новина 1" });

    at("2026-11-07T08:00:00Z");
    knownSkills = new Set();
    const failed = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(failed.id)?.status).toBe("failed"));
    knownSkills = new Set(["weekly-report"]);

    at("2026-11-08T08:00:00Z");
    const second = await nextRun(svc, registry, task.id);
    expect(section(second.prompt, "## Notes from the previous run")).toBe(
      "## Notes from the previous run\n\nWhat the run of 2026-11-06 08:00 left for this run.\n\nПереглянуто до 6 листопада.",
    );
    await second.finish("Нічого нового");

    // A run that left no notes does not hide the last ones.
    at("2026-11-09T08:00:00Z");
    expect((await nextRun(svc, registry, task.id)).prompt).toContain("Переглянуто до 6 листопада.");
  });

  it("keeps the whole final reply of a turn the provider's stream cut, without the remarks before its tools", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини" }));
    const first = await nextRun(svc, registry, task.id);
    cutAnswer(spawns.at(-1)!.child);
    await vi.waitFor(() => expect(registry.getScheduleRun(first.run.id)).toMatchObject(CUT_RUN));
    expect(slips().at(-1)).toMatchObject({ status: "done", text: CUT_RUN.summary, body: CUT_BODY });

    at("2026-11-07T08:00:00Z");
    expect((await nextRun(svc, registry, task.id)).prompt).toContain(CUT_RUN.notes);
  });

  it("stops handing on notes the operator cleared, while the run keeps them", async () => {
    const { svc, registry } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини" }));
    const first = await nextRun(svc, registry, task.id);
    await first.finish("Зібрав\n\n## Notes for the next run\n\nкурсор: abc123");

    at("2026-11-06T09:00:00Z");
    expect(svc.clearNotes(task.id).notesClearedAt).toBe("2026-11-06T09:00:00.000Z");
    at("2026-11-07T08:00:00Z");
    const next = await nextRun(svc, registry, task.id);
    expect(next.prompt).not.toContain("## Notes from the previous run");
    expect(next.prompt).toContain("- 2026-11-06 08:00 — Зібрав");
    expect(registry.getScheduleRun(first.run.id)?.notes).toBe("курсор: abc123");
  });

  it("marks earlier results with the operator's reaction and with a later change of the prompt only", async () => {
    const { svc, registry, ctl } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Ідеї", prompt: "Запропонуй одну фічу" }));
    const a = await nextRun(svc, registry, task.id);
    await a.finish("Фіча «Петля після ПР»");
    at("2026-11-07T08:00:00Z");
    const b = await nextRun(svc, registry, task.id);
    await b.finish("Фіча «Бюджет токенів»");

    expect(ctl.react(task.id, a.run.id, { reaction: "taken" }).run.reaction).toBe("taken");
    ctl.react(task.id, b.run.id, { reaction: "rejected" });

    // A new schedule is not a new wording.
    await svc.update(task.id, { schedule: { type: "daily", time: "10:00" } });
    at("2026-11-08T08:00:00Z");
    let prompt = (await nextRun(svc, registry, task.id)).prompt;
    expect(section(prompt, "## Earlier runs of this task").split("\n\n").at(-1)).toBe(
      "- 2026-11-07 08:00 — Фіча «Бюджет токенів» [rejected]\n- 2026-11-06 08:00 — Фіча «Петля після ПР» [taken into work]",
    );
    answer(spawns.at(-1)!.child, "Фіча «Нотатки»");
    await vi.waitFor(() => expect(svc.list()[0]!.running).toBe(false));

    ctl.react(task.id, a.run.id, { reaction: null });
    at("2026-11-08T12:00:00Z");
    await svc.update(task.id, { prompt: "Запропонуй одну фічу для UI" });
    at("2026-11-09T08:00:00Z");
    prompt = (await nextRun(svc, registry, task.id)).prompt;
    expect(section(prompt, "## Earlier runs of this task").split("\n\n").at(-1)).toBe(
      [
        "- 2026-11-08 08:00 — Фіча «Нотатки» (before the task was last changed)",
        "- 2026-11-07 08:00 — Фіча «Бюджет токенів» [rejected] (before the task was last changed)",
        "- 2026-11-06 08:00 — Фіча «Петля після ПР» (before the task was last changed)",
      ].join("\n"),
    );
  });

  it("refuses a reaction on a run with no result, on another task's run, or of an unknown kind", async () => {
    const { svc, registry, ctl } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Ідеї", prompt: "x", skills: ["weekly-report"] }));
    const other = await svc.create(draft({ kind: "agent", name: "Інша", prompt: "y" }));
    knownSkills = new Set();
    const failed = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(failed.id)?.status).toBe("failed"));

    expect(() => ctl.react(task.id, failed.id, { reaction: "taken" })).toThrow(BadRequestException);
    try {
      ctl.react(task.id, failed.id, { reaction: "taken" });
    } catch (e) {
      expect((e as BadRequestException).getResponse()).toMatchObject({ code: "schedule_run_no_result" });
    }
    expect(() => ctl.react(other.id, failed.id, { reaction: "taken" })).toThrow(NotFoundException);
    expect(() => ctl.react(task.id, failed.id, { reaction: "liked" })).toThrow(BadRequestException);
    expect(() => ctl.clearNotes("nope")).toThrow(NotFoundException);
  });
});

describe("a run without a project", () => {
  it("runs in its own folder with read-only tools and web search, and keeps the whole answer", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини про TypeScript", skills: ["weekly-report"] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    const { child, opts } = spawns[0]!;
    expect(opts).toMatchObject({ cwd: scheduleDir(task.id), tools: ["read", "grep", "glob", "web_search"] });
    expect(opts.model).toBeUndefined();
    expect(readFileSync((opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);
    expect(child.prompts[0]!.startsWith(scheduledRunRules("Новини", false))).toBe(true);
    expect(child.prompts[0]).toContain("### weekly-report");
    expect(child.prompts[0]).toContain("Збери новини про TypeScript");

    answer(child, "TypeScript 6.1 вийшов\n\n- новина 1\n- новина 2");
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "done", summary: "TypeScript 6.1 вийшов" }));
    expect(slips().at(-1)).toMatchObject({ kind: "run", text: "TypeScript 6.1 вийшов", body: "TypeScript 6.1 вийшов\n\n- новина 1\n- новина 2" });
    expect(slips().at(-1)!.sessionId).toBeUndefined();
    // The child goes with its run, and no session row was made.
    await vi.waitFor(() => expect(child.stopped).toBe(true));
    expect(registry.listSessions()).toEqual([]);
  });

  it("leaves the slip's text empty for a run that answered nothing: the UI words «done»", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини про TypeScript", skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    answer(spawns[0]!.child, "");
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "done" }));
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "done", text: "" });
    expect(slips().at(-1)!.body).toBeUndefined();
  });

  it("is skipped as usage_limit, not done with half an answer, when the plan's limit cuts it", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини про TypeScript", skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    limitStop(spawns[0]!.child, 3_600_000);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "skipped", reason: "usage_limit" }));
    expect(registry.getScheduleRun(run.id)?.summary).toBeUndefined();
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "skipped", reason: "usage_limit" });
  });

  it("fails with the provider's words when the model's provider ends the turn", async () => {
    const { svc, registry, slips } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини про TypeScript", skills: [] }));
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    providerError(spawns[0]!.child, "400 The model is not valid");
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "run_failed", detail: "400 The model is not valid" }));
    expect(registry.getScheduleRun(run.id)?.summary).toBeUndefined();
    expect(slips().at(-1)).toMatchObject({ kind: "run", status: "failed", reason: "run_failed" });
  });

  it("refuses a skill that does not resolve before anything starts", async () => {
    const { svc, registry } = make();
    at("2026-11-06T08:00:00Z");
    const task = await svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: ["weekly-report"] }));
    knownSkills = new Set();
    const run = await svc.runNow(task.id);
    await vi.waitFor(() => expect(registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "skill_missing" }));
    expect(spawns).toEqual([]);
  });
});

// «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md, decision
// 10): what becomes of the runs a start of the app finds `running`.
describe("a restart during a run", () => {
  const agentDraft = (over: Partial<ScheduleDraft> = {}) =>
    draft({ kind: "agent", name: "Звіт", prompt: "Згенеруй звіт про стан проєкту", projectIds: ["p1"], skills: [], ...over });

  // The app goes down and comes up on the same database. The scheduler recovers its runs before
  // the supervisor collects the cut turns, as in the app, where that waits for the api to listen.
  async function restart(old: Process) {
    await old.svc.onModuleDestroy();
    await old.sup.onModuleDestroy();
    const next = make(old.registry);
    restarted.push(next);
    next.svc.onModuleInit();
    await next.sup.onModuleInit();
    return next;
  }

  // A project run in flight, mid-turn, with its conversation saved — a real child records its
  // session file within a poll of starting.
  async function midTurn(p: Process, taskId: string) {
    const run = await p.svc.runNow(taskId);
    await vi.waitFor(() => expect(p.registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const session = p.registry.listSessions().find((s) => s.schedule?.id === taskId)!;
    p.registry.updateSession(session.id, { ompSessionFile: `/tmp/${session.id}.jsonl` });
    spawns.find((s) => s.opts.cwd === session.worktreePath)!.child.emit({ type: "agent_start" } as RpcEvent);
    return { run, session };
  }

  it("continues a project run the restart cut mid-turn, still unattended, and records its answer", async () => {
    const first = make();
    first.bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await first.svc.create(agentDraft());
    const { run, session } = await midTurn(first, task.id);

    at("2026-11-06T18:10:00Z");
    const second = await restart(first);
    expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });
    await vi.waitFor(() => expect(spawns.at(-1)!.child.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    const { child, opts } = spawns.at(-1)!;
    expect(opts.cwd).toBe(session.worktreePath);
    expect(readFileSync((opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);

    answer(child, "Звіт готовий");
    await vi.waitFor(() => expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "done", summary: "Звіт готовий", sessionId: session.id }));
    expect(second.slips().map((s) => s.status)).toEqual(["done"]);
    await vi.waitFor(() => expect(second.registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));
  });

  it("skips a cut run as app_restart when its task's next occurrence is already due, and that one runs fresh", async () => {
    const first = make();
    first.bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const task = await first.svc.create(agentDraft());
    const { run, session } = await midTurn(first, task.id);

    // Closed over 19:00, the task's next occurrence.
    at("2026-11-06T19:00:30Z");
    const second = await restart(first);
    expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "skipped", reason: "app_restart", sessionId: session.id });
    expect(second.slips().at(-1)).toMatchObject({ kind: "run", status: "skipped", reason: "app_restart", sessionId: session.id, projectId: "p1" });
    await vi.waitFor(() => expect(second.registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));

    await second.svc.tick();
    expect(second.registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-11-06T19:00:00.000Z", status: "running" });
    expect(spawns.flatMap((s) => s.child.prompts)).not.toContain(kermanychMessagePrompt(RESTART_RESUME_PROMPT));
  });

  it("with one slot continues the cut run first and then starts the run whose launch still waited", async () => {
    agentSlots = 1;
    const first = make();
    first.bindProject("p1");
    at("2026-11-06T18:00:00Z");
    const report = await first.svc.create(agentDraft());
    const audit = await first.svc.create(agentDraft({ name: "Аудит", prompt: "Перевір залежності" }));
    const cut = await midTurn(first, report.id);
    const waiting = await first.svc.runNow(audit.id);
    await vi.waitFor(() => expect(first.registry.getScheduleRun(waiting.id)?.sessionId).toBeDefined());
    expect(spawns).toHaveLength(1);

    const second = await restart(first);
    await vi.waitFor(() => expect(spawns.at(-1)!.child.prompts).toEqual([kermanychMessagePrompt(RESTART_RESUME_PROMPT)]));
    expect(spawns).toHaveLength(2);
    answer(spawns[1]!.child, "Звіт готовий");
    await vi.waitFor(() => expect(second.registry.getScheduleRun(cut.run.id)).toMatchObject({ status: "done", summary: "Звіт готовий" }));

    await vi.waitFor(() => expect(spawns[2]?.child.prompts).toHaveLength(1));
    expect(spawns[2]!.child.prompts[0]).toContain("Перевір залежності");
    expect(readFileSync((spawns[2]!.opts.configPaths as string[]).at(-1)!, "utf8")).toBe(NO_ASK_OVERLAY);
    answer(spawns[2]!.child, "Залежності свіжі");
    await vi.waitFor(() => expect(second.registry.getScheduleRun(waiting.id)).toMatchObject({ status: "done", summary: "Залежності свіжі" }));
  });

  it("keeps a run the plan's usage limit paused, and continues it after the reset", async () => {
    const first = make();
    first.bindProject("p1");
    at("2026-11-06T19:30:00Z");
    const task = await first.svc.create(agentDraft());
    const run = await first.svc.runNow(task.id);
    await vi.waitFor(() => expect(first.registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const session = first.registry.listSessions().find((s) => s.schedule?.id === task.id)!;
    first.registry.updateSession(session.id, { ompSessionFile: "/tmp/paused.jsonl" });
    // Resets at 21:30, before tomorrow's 19:00.
    limitStop(spawns[0]!.child, 2 * 3_600_000);
    await vi.waitFor(() => expect(first.registry.listSessions().find((s) => s.id === session.id)?.status).toBe("paused_limit"));

    at("2026-11-06T20:00:00Z");
    const second = await restart(first);
    expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });
    expect(spawns).toHaveLength(1);

    // The 30-second tick, driven here like in «a project run».
    const ticking = second.sup as unknown as { limitTick(): void };
    at("2026-11-06T21:32:00Z");
    ticking.limitTick();
    await vi.waitFor(() => expect(spawns.at(-1)!.child.prompts).toEqual([kermanychMessagePrompt(LIMIT_RESUME_PROMPT)]));
    answer(spawns.at(-1)!.child, "Звіт готовий");
    await vi.waitFor(() => expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "done", summary: "Звіт готовий" }));
  });

  it("runs a run without a project again from the start, once", async () => {
    vi.useRealTimers();
    // The turn budget of a run nobody answers is a timer: faked, it goes with the test.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const first = make();
    at("2026-11-06T08:00:00Z");
    const task = await first.svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини про TypeScript", skills: [] }));
    const run = await first.svc.runNow(task.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));

    const second = await restart(first);
    expect(second.registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });
    await vi.waitFor(() => expect(spawns[1]?.child.prompts).toHaveLength(1));
    expect(spawns[1]!.opts.cwd).toBe(scheduleDir(task.id));
    expect(spawns[1]!.child.prompts[0]).toContain("Збери новини про TypeScript");
    expect(second.slips()).toEqual([]);

    // Cut a second time: it is not started a third time.
    const third = await restart(second);
    expect(third.registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "run_failed", detail: "Kermanych was restarted during the run" });
    expect(third.slips().at(-1)).toMatchObject({ kind: "run", status: "failed", reason: "run_failed" });
    expect(spawns).toHaveLength(2);
  });

  it("with the switch off fails both kinds of run and retires the project run's session", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const first = make();
    first.bindProject("p1");
    first.registry.setRestartResumeSettings({ autoResume: false });
    at("2026-11-06T08:00:00Z");
    const inProject = await first.svc.create(agentDraft());
    const alone = await first.svc.create(draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [] }));
    const { run, session } = await midTurn(first, inProject.id);
    const oneShot = await first.svc.runNow(alone.id);
    await vi.waitFor(() => expect(childIn(scheduleDir(alone.id))?.prompts).toHaveLength(1));

    const second = await restart(first);
    for (const id of [run.id, oneShot.id])
      expect(second.registry.getScheduleRun(id)).toMatchObject({ status: "failed", reason: "run_failed", detail: "Kermanych was restarted during the run" });
    await vi.waitFor(() => expect(second.registry.listSessions().find((s) => s.id === session.id)).toMatchObject({ status: "merged", worktreePath: "" }));
    expect(spawns).toHaveLength(2);
  });
});

describe("after a sleep", () => {
  const daily10 = (over: Partial<ScheduleDraft> = {}) => draft({ kind: "agent", name: "Новини", prompt: "Збери новини", skills: [], schedule: { type: "daily", time: "10:00" }, ...over });
  let reach: Mock;

  beforeEach(() => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    reach = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", reach);
  });

  // A process whose own timers run: the minute beat is what sees the sleep.
  function started() {
    const p = make();
    restarted.push(p);
    p.svc.onModuleInit();
    return p;
  }

  it("holds an agent run through a dark wake and starts it as a catch-up once awake and the cloud answers", async () => {
    at("2026-12-12T09:59:00Z");
    const p = started();
    const task = await p.svc.create(daily10());
    const reminder = await p.svc.create(draft({ schedule: { type: "daily", time: "10:00" } }));
    await vi.advanceTimersByTimeAsync(SCHEDULE_START_DELAY_MS);

    // Asleep from 09:59:05 to a dark wake at 10:10:03, where the first beat after it comes.
    at("2026-12-12T10:10:03Z");
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS - SCHEDULE_START_DELAY_MS);
    // A reminder needs no network: it lands. The agent run does not start.
    await vi.waitFor(() => expect(p.registry.listScheduleRuns(reminder.id)).toHaveLength(1));
    expect(p.registry.listScheduleRuns(task.id)).toEqual([]);
    expect(reach).not.toHaveBeenCalled();

    // Asleep again until 10:13; awake a minute after the next beat, but the cloud does not answer.
    at("2026-12-12T10:13:00Z");
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    reach.mockRejectedValueOnce(new TypeError("fetch failed"));
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    await vi.waitFor(() => expect(reach).toHaveBeenCalledTimes(1));
    expect(p.registry.listScheduleRuns(task.id)).toEqual([]);

    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    await vi.waitFor(() =>
      expect(p.registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-12-12T10:00:00.000Z", trigger: "catch-up", status: "running", reason: "asleep" }),
    );
    expect(reach).toHaveBeenCalledWith("https://cloud.test/auth/v1/health", expect.objectContaining({ headers: { apikey: "key" } }));
    await vi.waitFor(() => expect(childIn(scheduleDir(task.id))?.prompts).toHaveLength(1));
    answer(childIn(scheduleDir(task.id))!, "Новин немає");
    await vi.waitFor(() => expect(p.slips().at(-1)).toMatchObject({ kind: "run", status: "done", reason: "asleep", late: true, text: "Новин немає" }));
  });

  it("does not call a token nobody refreshes one the machine has only just woken up with", async () => {
    at("2026-12-12T09:59:00Z");
    const p = started();
    p.bindProject("p1");
    const task = await p.svc.create(daily10({ name: "Звіт", projectIds: ["p1"] }));
    await vi.advanceTimersByTimeAsync(SCHEDULE_START_DELAY_MS);
    expiresAt = "2026-12-12T10:30:00.000Z";
    cloudCalls.fail = ["JWT expired"];

    // Awake again near the end of the catch-up window: no room for a second try.
    at("2026-12-12T21:57:30Z");
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS - SCHEDULE_START_DELAY_MS);
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    await vi.waitFor(() => expect(p.registry.listScheduleRuns(task.id)[0]).toMatchObject({ status: "failed", reason: "offline", detail: "JWT expired" }));
    expect(cloudCalls.calls).toBe(1);
  });

  it("holds agent runs from a suspend until the machine has been awake a while after the resume", async () => {
    at("2026-12-12T09:59:30Z");
    const p = started();
    const task = await p.svc.create(daily10());
    // A sleep shorter than the beat's gap: only the power events tell of it.
    emitPowerEvent("suspend");
    at("2026-12-12T10:00:10Z");
    emitPowerEvent("resume");
    await vi.advanceTimersByTimeAsync(SCHEDULE_START_DELAY_MS);
    expect(p.registry.listScheduleRuns(task.id)).toEqual([]);

    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS - SCHEDULE_START_DELAY_MS);
    await vi.waitFor(() => expect(p.registry.listScheduleRuns(task.id)[0]).toMatchObject({ scheduledFor: "2026-12-12T10:00:00.000Z", status: "running" }));
  });

  it("gives a project run whose child died across a sleep one more session, and only one", async () => {
    at("2026-12-12T09:00:00Z");
    const p = started();
    p.bindProject("p1");
    const task = await p.svc.create(daily10({ name: "Звіт", projectIds: ["p1"] }));
    const run = await p.svc.runNow(task.id);
    await vi.waitFor(() => expect(p.registry.getScheduleRun(run.id)?.sessionId).toBeDefined());
    const childOf = (sessionId: string) => spawns.find((s) => s.opts.cwd === p.registry.listSessions().find((x) => x.id === sessionId)!.worktreePath)!.child;
    const first = p.registry.getScheduleRun(run.id)!.sessionId!;

    // Asleep a quarter of an hour; the child dies as the machine wakes.
    emitPowerEvent("suspend");
    at("2026-12-12T09:15:00Z");
    emitPowerEvent("resume");
    childOf(first).exit(0, "omp child exited (code 0)");
    expect(p.registry.getScheduleRun(run.id)).toMatchObject({ status: "running" });
    expect(p.slips()).toEqual([]);

    // The first beat after the sleep sees its gap; the next, a minute awake, opens the gate.
    await vi.advanceTimersByTimeAsync(2 * SCHEDULE_TICK_MS);
    await vi.waitFor(() => expect(p.registry.getScheduleRun(run.id)?.sessionId).not.toBe(first));
    expect(created).toHaveLength(2);
    const second = p.registry.getScheduleRun(run.id)!.sessionId!;

    emitPowerEvent("suspend");
    at("2026-12-12T09:40:00Z");
    emitPowerEvent("resume");
    childOf(second).exit(0, "omp child exited (code 0)");
    await vi.waitFor(() => expect(p.registry.getScheduleRun(run.id)).toMatchObject({ status: "failed", reason: "run_failed", sessionId: second }));
    expect(created).toHaveLength(2);
  });
});

describe("SchedulesController", () => {
  async function refusal(run: () => unknown): Promise<{ code: string; message: string; params?: Record<string, unknown> }> {
    try {
      await run();
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return (e as BadRequestException).getResponse() as { code: string; message: string };
    }
    throw new Error("expected the call to be refused");
  }

  it("refuses an invalid draft or patch with core's code", async () => {
    const { ctl } = make();
    at("2026-11-06T08:00:00Z");
    expect((await refusal(() => ctl.create({ ...draft(), schedule: { type: "daily", time: "25:00" } }))).code).toBe("schedule_time_invalid");
    expect((await refusal(() => ctl.create({ ...draft(), projectIds: "p1" }))).code).toBe("schedule_projects_invalid");
    expect((await refusal(() => ctl.create({ ...draft(), timeZone: "Mars/Olympus" }))).code).toBe("schedule_timezone_invalid");
    const task = await ctl.create(draft());
    const r = await refusal(() => ctl.update(task.id, { skills: ["weekly-report"] }));
    expect(r).toMatchObject({ code: "schedule_agent_only", params: { field: "skills" } });
  });

  it("refuses an unknown project or skill, and a snooze of any other length", async () => {
    const { ctl } = make();
    at("2026-11-06T08:00:00Z");
    const agent = { ...draft(), kind: "agent" as const, prompt: "x" };
    expect(await refusal(() => ctl.create({ ...agent, projectIds: ["nope"] }))).toMatchObject({ code: "schedule_project_unknown", params: { value: "nope" } });
    expect(await refusal(() => ctl.create({ ...agent, skills: ["no-such-skill"] }))).toMatchObject({ code: "schedule_skill_unknown", params: { value: "no-such-skill" } });
    outsideSkills = ["linked"];
    expect(await refusal(() => ctl.create({ ...agent, skills: ["linked"] }))).toMatchObject({ code: "schedule_skill_outside", params: { value: "linked" } });
    expect(() => ctl.snooze("x", { minutes: 5 })).toThrow(BadRequestException);
  });

  it("answers 404 for an unknown task or slip", async () => {
    const { ctl } = make();
    await expect(ctl.update("nope", {})).rejects.toBeInstanceOf(NotFoundException);
    expect(() => ctl.remove("nope")).toThrow(NotFoundException);
    expect(() => ctl.runs("nope")).toThrow(NotFoundException);
    expect(() => ctl.snooze("nope", { minutes: 10 })).toThrow(NotFoundException);
    expect(() => ctl.removeSlip("nope")).toThrow(NotFoundException);
  });

  it("deletes a task with its history", async () => {
    const { ctl, svc, registry } = make();
    at("2026-11-06T18:00:00Z");
    const task = await ctl.create(draft());
    at("2026-11-06T19:00:05Z");
    await svc.tick();
    expect(ctl.runs(task.id).runs).toHaveLength(1);
    expect(ctl.remove(task.id)).toEqual({ ok: true });
    expect(ctl.list().tasks).toEqual([]);
    expect(registry.listScheduleRuns(task.id)).toEqual([]);
  });

  it("deletes a slip and keeps its run in the task's history", async () => {
    const { ctl, svc } = make();
    at("2026-11-06T18:00:00Z");
    const task = await ctl.create(draft());
    at("2026-11-06T19:00:05Z");
    await svc.tick();
    const [slip] = ctl.slips().slips as [ScheduleSlip];
    expect(ctl.removeSlip(slip.id)).toEqual({ ok: true });
    expect(ctl.slips().slips).toEqual([]);
    expect(ctl.runs(task.id).runs).toHaveLength(1);
  });
});
