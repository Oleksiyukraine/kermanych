// apps/api/test/supervisor.undelivered.spec.ts
// A call that waited for an agent slot and then failed (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md):
// the operator's text stays with the session, marked, and only the operator sends it again; the
// session never stays «queued» or «working» with nothing behind it. A restart is a second supervisor
// on the first one's registry; the omp child is a FakeRpc the test drives.
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageInput, Project, RpcEvent, ServerEvent, Session, TranscriptEntry } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";

type FakeChild = { prompts: string[]; images: (ImageInput[] | undefined)[]; alive: boolean; emit: (e: RpcEvent) => void };
const instances: FakeChild[] = [];
// Every child dies at its start while set, as an omp that cannot run does.
let startFailure: string | undefined;
// Set to hold the next start() open, so a test can act while a child is mid-respawn.
let startGate: Promise<void> | undefined;

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    images: (ImageInput[] | undefined)[] = [];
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
    async start() {
      await startGate;
      const reason = startFailure ?? (this.alive ? undefined : "stopped at start");
      if (!reason) return;
      if (this.alive) {
        this.alive = false;
        this.exit(1, reason);
      }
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
      this.alive = false;
      this.exit(0, "stopped");
    }
    isAlive() {
      return this.alive;
    }
    prompt(text: string, images?: ImageInput[]) {
      this.prompts.push(text);
      this.images.push(images);
    }
    followUp(text: string, images?: ImageInput[]) {
      this.prompt(text, images);
    }
    steer(text: string, images?: ImageInput[]) {
      this.prompt(text, images);
    }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

let agents = 1;
const resources = {
  active: () => ({ agents, subagents: 2, background: false, testWorkers: 1, lowerPriority: false, watchdog: false, criticalAction: "kill" }),
  ompOverlay: async () => undefined,
  claudeEnv: () => undefined,
  promptParagraph: () => undefined,
  renice: () => {},
  onChange: () => {},
} as unknown as MachineResourcesService;

const supervisors: SupervisorService[] = [];

function make(registry = new RegistryService(":memory:")) {
  let head = "main";
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn(async () => head),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    workingBranch: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills(), undefined as never, undefined, undefined, resources);
  supervisors.push(sup);
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const launch = (name: string) =>
    (sup as unknown as { launch(s: Session, p: Project): Promise<Session> }).launch(
      registry.createSession({ projectId: project.id, name, task: `task ${name}`, worktreePath: "", branch: `feature/${name}`, worktree: false }),
      project,
    );
  const agent = (name: string, patch: Partial<Session> = {}, own = true) => {
    const s = registry.createSession({ projectId: project.id, name, task: "t", worktreePath: own ? `/tmp/wt-${name}` : "", branch: `feature/${name}`, worktree: own });
    return registry.updateSession(s.id, { ompSessionFile: `/tmp/${name}.jsonl`, status: "done", ...patch });
  };
  const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
  return { sup, registry, launch, agent, row, checkout: (branch: string) => (head = branch) };
}

type World = ReturnType<typeof make>;

// An agent whose message waited behind a running one and met `failure` when its turn came.
async function lost(w: World, text: string, images?: ImageInput[]): Promise<Session> {
  await w.launch("busy");
  const d = w.agent("d");
  await w.sup.sendMessage(d.id, text, "prompt", images);
  expect(w.row(d.id)).toMatchObject({ status: "queued", pendingPrompt: text });
  startFailure = "omp did not start";
  settle(instances[0]!);
  await vi.waitFor(() => expect(w.row(d.id).undelivered).toBeDefined());
  startFailure = undefined;
  return d;
}

function settle(child: FakeChild) {
  child.emit({ type: "agent_start" } as RpcEvent);
  child.emit({ type: "agent_end" } as RpcEvent);
}

const image: ImageInput = { data: "aGk=", mimeType: "image/png" };
const marked = (log: TranscriptEntry[]) => log.filter((e) => e.id.startsWith("undelivered"));

beforeEach(() => {
  instances.length = 0;
  agents = 1;
  startFailure = undefined;
  startGate = undefined;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  startGate = undefined;
  for (const sup of supervisors.splice(0)) await sup.onModuleDestroy();
  vi.restoreAllMocks();
});

describe("a waiting message whose delivery fails", () => {
  it("stays in the log with its reason, and the session rests at an error instead of the queue", async () => {
    const w = make();
    const resets: TranscriptEntry[][] = [];
    w.sup.events$.subscribe((e: ServerEvent) => e.type === "transcript_reset" && resets.push(e.entries));
    const d = await lost(w, "add the tests");

    expect(w.row(d.id)).toMatchObject({ status: "error", error: "omp did not start", undelivered: { text: "add the tests", reason: "omp did not start" } });
    expect(w.row(d.id).pendingPrompt).toBeUndefined();
    expect(w.row(d.id).slotWait).toBeUndefined();
    expect(w.sup.slotCounts()).toEqual({ running: 0, waiting: 0 });
    const log = w.sup.getTranscript(d.id);
    expect(log).toMatchObject([
      { kind: "user_text", text: "add the tests", undelivered: true },
      { kind: "notice", level: "error", code: "message_undelivered", params: { reason: "omp did not start" } },
    ]);
    // An open window hears it too, not only the next read of the log.
    await vi.waitFor(() => expect(marked(resets.at(-1) ?? [])).toHaveLength(2));
  });

  it("survives a restart of the app, and is not sent by itself", async () => {
    const w = make();
    const d = await lost(w, "add the tests");
    instances.length = 0;

    const second = make(w.registry);
    await second.sup.onModuleInit();
    await sleep(20);
    expect(instances).toHaveLength(0);
    expect(second.sup.slotCounts().waiting).toBe(0);
    expect(second.row(d.id)).toMatchObject({ status: "error", undelivered: { text: "add the tests" } });
    expect(second.sup.getTranscript(d.id)[0]).toMatchObject({ text: "add the tests", undelivered: true });
    expect(await second.sup.sessionTranscript(d.id)).toHaveLength(2);

    await second.sup.resendUndelivered(d.id);
    expect(instances.at(-1)?.prompts).toEqual(["add the tests"]);
    expect(second.row(d.id).undelivered).toBeUndefined();
  });

  it("goes again whole, images included, and the mark is gone", async () => {
    const w = make();
    const d = await lost(w, "look at this", [image]);
    expect(w.sup.getTranscript(d.id)[0]).toMatchObject({ images: ["data:image/png;base64,aGk="] });

    const s = await w.sup.resendUndelivered(d.id);
    expect(instances.at(-1)).toMatchObject({ prompts: ["look at this"], images: [[image]] });
    expect(s.undelivered).toBeUndefined();
    expect(s.pendingPrompt).toBeUndefined();
    const log = w.sup.getTranscript(d.id);
    expect(marked(log)).toEqual([]);
    expect(log.filter((e) => e.kind === "user_text")).toHaveLength(1);
    // The click that raced this one has nothing to send.
    await expect(w.sup.resendUndelivered(d.id)).rejects.toThrow("no undelivered message");
  });

  it("says after a restart that its images are gone, and drops a message that was nothing else", async () => {
    const w = make();
    const d = await lost(w, "look at this", [image]);
    const only = w.agent("only");
    w.registry.setUndelivered(only.id, { text: "", at: new Date().toISOString(), reason: "x", images: 1 });

    const second = make(w.registry);
    await second.sup.onModuleInit();
    expect(second.sup.getTranscript(d.id)).toMatchObject([
      { kind: "user_text", text: "look at this" },
      { code: "message_undelivered_images", params: { reason: "omp did not start", count: 1 } },
    ]);
    expect(second.row(only.id).undelivered).toBeUndefined();
    await second.sup.resendUndelivered(d.id);
    expect(instances.at(-1)).toMatchObject({ prompts: ["look at this"], images: [undefined] });
  });

  it("stays undelivered when it fails again, with nothing lost of it", async () => {
    const w = make();
    const d = await lost(w, "look at this", [image]);
    startFailure = "still no omp";
    const s = await w.sup.resendUndelivered(d.id);
    expect(s).toMatchObject({ status: "error", undelivered: { text: "look at this", reason: "still no omp", images: 1 } });
    startFailure = undefined;
    await w.sup.resendUndelivered(d.id);
    expect(instances.at(-1)).toMatchObject({ prompts: ["look at this"], images: [[image]] });
  });

  it("stays on the row until it is through: a quit on its way leaves it to the operator, once", async () => {
    const w = make();
    const d = await lost(w, "add the tests");
    const gate = Promise.withResolvers<void>();
    startGate = gate.promise;
    const sending = w.sup.resendUndelivered(d.id);
    expect(w.sup.getTranscript(d.id)[0]).toMatchObject({ text: "add the tests", undelivered: true });
    await expect(w.sup.resendUndelivered(d.id)).rejects.toThrow("no undelivered message");
    await vi.waitFor(() => expect(instances).toHaveLength(3));
    const quit = w.sup.onModuleDestroy();
    gate.resolve();
    await Promise.all([quit, sending]);
    startGate = undefined;
    instances.length = 0;

    const second = make(w.registry);
    await second.sup.onModuleInit();
    await sleep(20);
    expect(instances).toHaveLength(0);
    expect(second.row(d.id)).toMatchObject({ undelivered: { text: "add the tests" } });
    expect(second.row(d.id).pendingPrompt).toBeUndefined();
  });

  it("waits for a slot again when none is free, and can be put away", async () => {
    const w = make();
    const d = await lost(w, "add the tests");
    await w.launch("busy2");
    const s = await w.sup.resendUndelivered(d.id);
    expect(s).toMatchObject({ status: "queued", pendingPrompt: "add the tests", slotWait: { position: 1 } });
    expect(s.undelivered).toBeUndefined();
    settle(instances.at(-1)!);
    await vi.waitFor(() => expect(instances.at(-1)?.prompts).toEqual(["add the tests"]));

    const w2 = make();
    instances.length = 0;
    const e = await lost(w2, "never mind");
    expect(w2.sup.discardUndelivered(e.id).undelivered).toBeUndefined();
    expect(marked(w2.sup.getTranscript(e.id))).toEqual([]);
  });

  it("holds back what the operator wrote after it, and sends both in order", async () => {
    const w = make();
    await w.launch("busy");
    const b = await w.launch("b");
    await w.sup.sendMessage(b.id, "and update the docs", "prompt");
    startFailure = "omp did not start";
    settle(instances[0]!);
    await vi.waitFor(() => expect(w.row(b.id).undelivered).toBeDefined());
    startFailure = undefined;
    // One attempt: an agent woken for the second message alone would work without its task.
    expect(instances).toHaveLength(2);
    expect(w.row(b.id)).toMatchObject({ status: "error", undelivered: { text: "task b\n\nand update the docs", launch: true } });

    await w.sup.resendUndelivered(b.id);
    expect(instances).toHaveLength(3);
    expect(instances[2]!.prompts).toHaveLength(2);
    expect(instances[2]!.prompts[0]).toContain("task b");
    expect(instances[2]!.prompts[1]).toBe("and update the docs");
  });

  it("is sent by the next start when the app quits on its way: it has not failed", async () => {
    const w = make();
    await w.launch("busy");
    const d = w.agent("d");
    await w.sup.sendMessage(d.id, "add the tests", "prompt");
    const gate = Promise.withResolvers<void>();
    startGate = gate.promise;
    settle(instances[0]!);
    await vi.waitFor(() => expect(instances).toHaveLength(2));
    const quit = w.sup.onModuleDestroy();
    gate.resolve();
    await quit;
    await sleep(10);
    startGate = undefined;
    expect(w.registry.getSession(d.id)).toMatchObject({ pendingPrompt: "add the tests" });
    expect(w.registry.getSession(d.id)?.undelivered).toBeUndefined();

    instances.length = 0;
    const second = make(w.registry);
    await second.sup.onModuleInit();
    await vi.waitFor(() => expect(instances.some((c) => c.prompts.includes("add the tests"))).toBe(true));
  });
});

// What fails before a child is even started leaves no error of its own behind (doResume throws
// first), so each kind of parked call is failed that way here.
describe("every parked call that fails leaves a session that says so", () => {
  it("a message to an in-place agent whose branch is not checked out", async () => {
    const w = make();
    await w.launch("busy");
    const d = w.agent("d", {}, false);
    await w.sup.sendMessage(d.id, "go on", "prompt");
    settle(instances[0]!);
    await vi.waitFor(() => expect(w.row(d.id)).toMatchObject({ status: "error", undelivered: { text: "go on" } }));
    expect(w.row(d.id).error).toContain("project is not on feature/d");

    w.checkout("feature/d");
    await w.sup.resendUndelivered(d.id);
    expect(instances.at(-1)?.prompts).toEqual(["go on"]);
  });

  it("a launch, whose prompt launches the agent again — after a restart too", async () => {
    const w = make();
    await w.launch("busy");
    const b = await w.launch("b");
    startFailure = "omp did not start";
    settle(instances[0]!);
    await vi.waitFor(() => expect(w.row(b.id)).toMatchObject({ status: "error", error: "omp did not start", undelivered: { text: "task b", launch: true } }));
    startFailure = undefined;

    const second = make(w.registry);
    await second.sup.onModuleInit();
    await sleep(10);
    instances.length = 0;
    await second.sup.resendUndelivered(b.id);
    // A launch's prompt, with what Kermanych adds to it — not a bare message.
    expect(instances[0]!.prompts[0]).toContain("task b");
    expect(instances[0]!.prompts[0]).toContain("Co-Authored-By");
  });

  it("a launch and a tester run restored after a restart", async () => {
    const w = make();
    const l = w.registry.createSession({ projectId: "p1", name: "l", task: "task l", worktreePath: "", branch: "feature/l", worktree: false });
    w.registry.updateSession(l.id, { status: "queued" });
    w.registry.setPendingPrompt(l.id, "task l");
    const parent = w.agent("parent");
    const tester = w.registry.createSession({ projectId: "p1", name: "qa", task: "t", worktreePath: "", branch: "", worktree: false, kind: "review", parentSessionId: parent.id, tester: true });
    w.registry.updateSession(tester.id, { status: "queued" });
    w.registry.setPendingPrompt(tester.id, "test it");
    agents = 2;
    startFailure = "omp did not start";
    await w.sup.onModuleInit();
    // The tester's row stays: nobody awaits its start any more, so it is what says that it failed.
    for (const id of [l.id, tester.id])
      await vi.waitFor(() => expect(w.row(id)).toMatchObject({ status: "error", error: "omp did not start", undelivered: { launch: true } }));
    startFailure = undefined;
    instances.length = 0;
    await w.sup.resendUndelivered(tester.id);
    expect(instances[0]!.prompts[0]).toContain("test it");
  });

  it("the continue of a turn the restart cut, which stays unfinished", async () => {
    const w = make();
    const c = w.agent("c", { status: "thinking" }, false);
    w.registry.setTurnOpen(c.id, new Date().toISOString());
    await w.sup.onModuleInit();
    await vi.waitFor(() => expect(w.row(c.id)).toMatchObject({ status: "error", restartHold: "unfinished" }));
    expect(w.row(c.id).error).toContain("project is not on feature/c");
    expect(w.row(c.id).turnOpenAt).toBeUndefined();
    // Kermanych's own prompt is not the operator's to send again.
    expect(w.row(c.id).undelivered).toBeUndefined();
  });
});
