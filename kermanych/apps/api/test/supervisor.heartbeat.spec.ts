// The 2 s poll of a running turn (docs/specs/2026-12-17-performance-16gb.md, decision 8): a full
// `session_update` only when something besides the silence clock moved, else `session_heartbeat`.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { RpcEvent, ServerEvent } from "@kermanych/core";

let emit: (e: RpcEvent) => void = () => {};
// What omp's `get_state` answers: a turn streams, at this context fill.
let contextPercent = 10;
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    onEvent(cb: (e: RpcEvent) => void) {
      emit = cb;
    }
    onExit() {}
    async start() {}
    isAlive() {
      return true;
    }
    async getState() {
      return { sessionId: "omp-1", sessionFile: "/tmp/s.jsonl", isStreaming: true, contextUsage: { percent: contextPercent } };
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async stop() {}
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
import { liveChat } from "./live-chat";

afterEach(() => {
  vi.useRealTimers();
});

describe("the running turn's poll", () => {
  it("sends the silence clock alone when nothing else moved, and a full update when the context did", async () => {
    const registry = new RegistryService(":memory:");
    const worktree = { currentBranch: vi.fn().mockResolvedValue("main") };
    const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, offlineAuth(), stubSkills());
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const chat = await liveChat(sup, g.id);
    const seen: ServerEvent[] = [];
    sup.events$.subscribe((e) => seen.push(e));

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    emit({ type: "agent_start" });
    // A tool that runs moves the clock without an event.
    emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "sleep 400" } } as RpcEvent);
    const poll = async () => {
      seen.length = 0;
      await vi.advanceTimersByTimeAsync(2000);
      return seen.filter((e) => e.type === "session_update" || e.type === "session_heartbeat");
    };

    // The first poll of a woken child names its context fill (a full update); the poll after it
    // moved the clock alone.
    expect((await poll()).map((e) => e.type)).toEqual(["session_update"]);
    const beat = await poll();
    expect(beat).toEqual([{ type: "session_heartbeat", sessionId: chat.id, lastEventAt: Date.now() }]);
    expect(registry.getSession(chat.id)?.ompSessionId).toBe("omp-1");

    contextPercent = 25;
    const moved = await poll();
    expect(moved).toEqual([{ type: "session_update", session: expect.objectContaining({ id: chat.id, contextPercent: 25 }) }]);
    expect((await poll()).map((e) => e.type)).toEqual(["session_heartbeat"]);
  });
});
