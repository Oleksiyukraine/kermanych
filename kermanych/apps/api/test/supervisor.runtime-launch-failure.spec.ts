import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";

// A backend whose child cannot launch — the signed-out / missing-binary case. The contract
// under test: a launch that fails must FAIL the call, leave no half-built session behind, and
// carry the localizable cause so the UI can name the command that repairs the machine.
const DEAD_MSG = "omp is not signed in: run `omp login`";

let startBehaviour: "die" | "live" = "die";

vi.mock("../src/runtime/agent-runtime", () => ({
  createRuntime: () => ({
    start: async () => {
      if (startBehaviour === "die") {
        const err = new Error(DEAD_MSG) as Error & { code?: string };
        err.code = "omp_not_authenticated";
        throw err;
      }
    },
    isAlive: () => startBehaviour === "live",
    droppedFrames: 0,
    prompt: () => {},
    followUp: () => {},
    steer: () => {},
    answerUi: () => {},
    getState: async () => ({ isStreaming: false }),
    switchSession: async () => {},
    setModel: async () => {},
    setThinkingLevel: async () => {},
    getAllMessages: async () => [],
    stop: async () => {},
    onEvent: () => {},
    onExit: () => {},
  }),
}));

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

function make() {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    addWorktree: vi.fn().mockResolvedValue(undefined),
    removeWorktree: vi.fn().mockResolvedValue(undefined),
    removeBranch: vi.fn().mockResolvedValue(undefined),
    createBranchHere: vi.fn().mockResolvedValue(undefined),
    checkout: vi.fn().mockResolvedValue(undefined),
    currentBranch: vi.fn().mockResolvedValue("main"),
    hasUncommitted: vi.fn().mockResolvedValue(false),
    diff: vi.fn().mockResolvedValue(""),
  };
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, offlineAuth(), stubSkills());
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  return { sup, registry, project };
}

beforeEach(() => {
  startBehaviour = "die";
});

// A research starts its child with its first message (docs/specs/2026-12-17-performance-16gb.md,
// decision 2), so that message is the launch that fails.
describe("a research over a backend that cannot launch", () => {
  it("fails the first message instead of leaving it unanswered", async () => {
    const { sup, project } = make();
    const chat = await sup.createChat(project.id);
    await expect(sup.sendMessage(chat.id, "q", "prompt")).rejects.toThrow(/omp login/);
  });

  it("carries the localizable cause through to the caller", async () => {
    const { sup, project } = make();
    const chat = await sup.createChat(project.id);
    const err = await sup.sendMessage(chat.id, "q", "prompt").catch((e: unknown) => e as Error & { code?: string });
    expect(err.code).toBe("omp_not_authenticated");
  });

  it("answers once the machine is repaired", async () => {
    const { sup, registry, project } = make();
    const chat = await sup.createChat(project.id);
    await sup.sendMessage(chat.id, "q", "prompt").catch(() => {});
    expect(registry.getSession(chat.id)?.status).toBe("error");
    startBehaviour = "live";
    await sup.sendMessage(chat.id, "q", "prompt");
    expect(registry.getSession(chat.id)?.status).toBe("done");
  });
});
