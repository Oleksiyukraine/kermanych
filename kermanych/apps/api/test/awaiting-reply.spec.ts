// apps/api/test/awaiting-reply.spec.ts
// «Чекає відповіді» for a question asked in plain text (docs/specs/2026-12-29-awaiting-reply.md),
// through the supervisor: which ends of a turn set it, what clears it, and that a restart keeps it.
// The omp child is a FakeRpc the test drives.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcEvent, ServerEvent, Session } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { SkillsService } from "../src/skills/skills.service";

type FakeChild = { opts: { hostTools?: { name: string }[] }; sent: string[]; results: { text: string; isError: boolean }[]; emit(e: RpcEvent): void };
const children: FakeChild[] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    sent: string[] = [];
    results: { text: string; isError: boolean }[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor(public opts: { hostTools?: { name: string }[] }) {
      children.push(this as unknown as FakeChild);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: (code: number | null, reason: string) => void) {
      this.exit = cb;
    }
    async start() {}
    isAlive() {
      return this.alive;
    }
    async getState() {
      return {};
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async stop() {
      this.alive = false;
      this.exit(0, "stopped");
    }
    async compact() {}
    prompt(text: string) {
      this.sent.push(text);
    }
    followUp(text: string) {
      this.sent.push(text);
    }
    steer(text: string) {
      this.sent.push(text);
    }
    hostToolResult(_callId: string, content: { text?: string }[], opts: { isError?: boolean } = {}) {
      this.results.push({ text: content.map((c) => c.text ?? "").join(""), isError: opts.isError === true });
    }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";

const QUESTION = "Документ готовий. Підтверджуєте, щоб я починав реалізацію?";
const supervisors: SupervisorService[] = [];

function supervisor(registry: RegistryService): SupervisorService {
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
    workingBranch: vi.fn().mockResolvedValue(undefined),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    hasUncommitted: vi.fn().mockResolvedValue(false),
  } as unknown as WorktreeService;
  const skills = {
    materialize: async () => ({ view: [] }),
    materializeTriggers: async () => ({}),
    operatorTriggers: async () => [],
    assignedForNames: async () => ({ block: "", view: [], missing: [] }),
  } as unknown as SkillsService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills);
  supervisors.push(sup);
  return sup;
}

// An agent at rest whose child is up: the operator has just written to it.
async function agent(over: Partial<Session> = {}) {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const row = registry.createSession({ projectId: "p1", name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", ...over } as Parameters<RegistryService["createSession"]>[0]);
  registry.updateSession(row.id, { ompSessionFile: "/tmp/s.jsonl", status: "done", ...(over.minion ? { minion: true } : {}) });
  const sup = supervisor(registry);
  const id = row.id;
  await sup.sendMessage(id, "go", "prompt");
  const updates: Session[] = [];
  sup.events$.subscribe((e: ServerEvent) => {
    if (e.type === "session_update" && e.session.id === id) updates.push(e.session);
  });
  const now = (s = sup) => s.mergedSessions().find((x) => x.id === id)!;
  return { registry, sup, id, updates, now };
}
const child = () => children.at(-1)!;
const begin = () => child().emit({ type: "agent_start" });
// omp streams the text as deltas and closes the message: the log's entry comes from both.
const say = (text: string) => {
  child().emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } } as RpcEvent);
  child().emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } } as unknown as RpcEvent);
};
const end = () => child().emit({ type: "agent_end" } as RpcEvent);
const turn = (text: string) => {
  begin();
  say(text);
  end();
};
const call = (args: unknown, n = "w1") => {
  child().emit({ type: "host_tool_call", id: n, toolCallId: n, toolName: "await_reply", arguments: args as Record<string, unknown> });
  child().emit({ type: "tool_execution_start", toolName: "await_reply", toolCallId: n, args: args as Record<string, unknown> });
  child().emit({ type: "tool_execution_end", toolName: "await_reply", toolCallId: n, result: { content: [] } } as unknown as RpcEvent);
};

beforeEach(() => {
  children.length = 0;
});
afterEach(async () => {
  for (const sup of supervisors.splice(0)) await sup.onModuleDestroy();
});

describe("a turn that ends waiting for the operator", () => {
  it("keeps what the agent said with await_reply, a request with no question mark included", async () => {
    const a = await agent();
    expect(child().opts.hostTools?.map((t) => t.name)).toContain("await_reply");
    begin();
    call({ ask: "Напишіть «готово», коли збережете ключ" });
    say("Коли збережете ключ, напишіть «готово».");
    end();
    expect(child().results.at(-1)).toMatchObject({ isError: false });
    expect(a.now()).toMatchObject({ status: "done", awaitingReply: { text: "Напишіть «готово», коли збережете ключ" } });
    // The very update that says «done» says what for: the notification reads that one.
    expect(a.updates.find((s) => s.status === "done")?.awaitingReply).toBeDefined();
  });

  it("falls back to the closing question, and leaves a plain result alone", async () => {
    const a = await agent();
    turn("Готово: тести зелені.");
    expect(a.now().awaitingReply).toBeUndefined();
    await a.sup.sendMessage(a.id, "далі", "prompt");
    turn(QUESTION);
    expect(a.now().awaitingReply?.text).toBe("Підтверджуєте, щоб я починав реалізацію?");
  });

  it("refuses an await_reply that names nothing", async () => {
    const a = await agent();
    begin();
    call({});
    say("Готово.");
    end();
    expect(child().results.at(-1)).toMatchObject({ isError: true });
    expect(a.now().awaitingReply).toBeUndefined();
  });

  it("is cleared by the operator's message, not by a /compact", async () => {
    const a = await agent();
    turn(QUESTION);
    await a.sup.sendMessage(a.id, "/compact", "prompt");
    expect(a.now().awaitingReply).toBeDefined();
    await a.sup.sendMessage(a.id, "так", "prompt");
    expect(a.now().awaitingReply).toBeUndefined();
    expect(a.updates.at(-1)!.awaitingReply).toBeUndefined();
  });

  it("is cleared by a new turn, and by the operator's stop for good", async () => {
    const a = await agent();
    turn(QUESTION);
    begin();
    expect(a.now().awaitingReply).toBeUndefined();
    say(QUESTION);
    end();
    expect(a.now().awaitingReply).toBeDefined();
    await a.sup.stopSession(a.id);
    // A wake rests a stopped session at `done`: the question must not come back with it.
    await a.sup.resume(a.id);
    expect(a.now().awaitingReply).toBeUndefined();
  });

  it("goes with «Відповідь не потрібна», the session staying as it is", async () => {
    const a = await agent();
    turn(QUESTION);
    const row = a.sup.dismissReply(a.id);
    expect(row).toMatchObject({ id: a.id, status: "done" });
    expect(row.awaitingReply).toBeUndefined();
    expect(a.updates.at(-1)!.awaitingReply).toBeUndefined();
    expect(child().sent).toHaveLength(1);
    expect(() => a.sup.dismissReply("nope")).toThrow("session not found");
  });

  it("forgets an await_reply the operator wrote over mid-turn", async () => {
    const a = await agent();
    begin();
    call({ ask: "Підтвердіть документ" });
    await a.sup.sendMessage(a.id, "підтверджую", "steer");
    say("Прийнято, зроблено.");
    end();
    expect(a.now().awaitingReply).toBeUndefined();
  });

  it("survives a restart, and a wake of the session", async () => {
    const a = await agent();
    turn(QUESTION);
    await a.sup.onModuleDestroy();
    const next = supervisor(a.registry);
    await next.onModuleInit();
    expect(a.now(next)).toMatchObject({ status: "done", awaitingReply: { text: "Підтверджуєте, щоб я починав реалізацію?" } });
    await next.resume(a.id);
    expect(a.now(next).awaitingReply).toBeDefined();
  });
});

describe("turns that wait for nobody", () => {
  it("marks no «Посіпака», «Тестувальник», chat or prototype, and gives them no tool", async () => {
    for (const over of [{ minion: true }, { kind: "review", tester: true }, { kind: "chat" }, { synergy: {} }] as Partial<Session>[]) {
      const a = await agent(over);
      expect(child().opts.hostTools?.map((t) => t.name) ?? [], JSON.stringify(over)).not.toContain("await_reply");
      turn(QUESTION);
      expect(a.now().awaitingReply, JSON.stringify(over)).toBeUndefined();
    }
  });

  it("marks no scheduled run in flight, but the same session once the operator goes on with it", async () => {
    const a = await agent({ schedule: { id: "s1", name: "Аналіз" } });
    const runs = (a.sup as unknown as { scheduleRuns: Map<string, unknown> }).scheduleRuns;
    runs.set(a.id, {});
    turn(QUESTION);
    expect(a.now().awaitingReply).toBeUndefined();
    runs.delete(a.id);
    await a.sup.sendMessage(a.id, "а це що?", "prompt");
    turn(QUESTION);
    expect(a.now().awaitingReply).toBeDefined();
  });

  it("marks no turn Kermanych started itself, but the operator's next one", async () => {
    const a = await agent();
    turn("Готово.");
    await a.sup.sendLoopFeedback(a.id, "CI впав", { loopTurn: true });
    turn(QUESTION);
    expect(a.now().awaitingReply).toBeUndefined();
    await a.sup.sendDelegationResults(a.id, "Доручення злито", () => {});
    turn(QUESTION);
    expect(a.now().awaitingReply).toBeUndefined();
    await a.sup.sendMessage(a.id, "і що далі?", "prompt");
    turn(QUESTION);
    expect(a.now().awaitingReply).toBeDefined();
  });
});
