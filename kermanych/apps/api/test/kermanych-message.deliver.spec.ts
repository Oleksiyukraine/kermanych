import { describe, it, expect, vi } from "vitest";
import { kermanychMessagePrompt, voiceMessagePrompt } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { SkillsService } from "../src/skills/skills.service";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";

// Kermanych's own messages (docs/specs/2026-12-22-collapse-kermanych-instructions.md): the child
// gets the instruction under its mark, the log keeps the instruction alone, marked as Kermanych's —
// and so does a log rebuilt from the child's history.
const sent: string[] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    onEvent() {}
    onExit() {}
    async start() {}
    isAlive() {
      return true;
    }
    async getState() {
      return {};
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async stop() {}
    prompt(text: string) {
      sent.push(text);
    }
    followUp(text: string) {
      sent.push(text);
    }
    steer(text: string) {
      sent.push(text);
    }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";

async function chat() {
  sent.length = 0;
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
    hasUncommitted: vi.fn().mockResolvedValue(false),
  } as unknown as WorktreeService;
  const skills = {
    materialize: async () => ({ view: [] }),
    materializeTriggers: async () => ({}),
    operatorTriggers: async () => [],
  } as unknown as SkillsService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills);
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const session = await sup.createChat(project.id);
  return { sup, id: session.id };
}

const users = (sup: SupervisorService, id: string) => sup.getTranscript(id).filter((e) => e.kind === "user_text");

describe("a message of Kermanych's own", () => {
  it("reaches the child under the mark and shows as Kermanych's instruction without it", async () => {
    const { sup, id } = await chat();

    await sup.sendLoopFeedback(id, "Fix the review comments.\n\nThe reviewer asked for tests.", { loopTurn: true });

    expect(sent).toEqual([kermanychMessagePrompt("Fix the review comments.\n\nThe reviewer asked for tests.")]);
    expect(users(sup, id)).toEqual([expect.objectContaining({ text: "Fix the review comments.\n\nThe reviewer asked for tests.", from: "kermanych" })]);
  });

  it("leaves the operator's typed message unmarked", async () => {
    const { sup, id } = await chat();

    await sup.sendMessage(id, "типово", "prompt");

    expect(sent).toEqual(["типово"]);
    expect(users(sup, id)[0]).not.toHaveProperty("from");
  });

  it("reads back from history as Kermanych's instruction, apart from the operator's and voice messages", () => {
    const { entries } = messagesToTranscript([
      { role: "user", content: [{ type: "text", text: kermanychMessagePrompt("Open a pull request.\n\nFollow the conventions.") }] },
      { role: "user", content: [{ type: "text", text: "набрав руками" }] },
      { role: "user", content: [{ type: "text", text: voiceMessagePrompt("сказав") }] },
    ]);
    expect(entries).toEqual([
      { kind: "user_text", id: "h1", at: 1, text: "Open a pull request.\n\nFollow the conventions.", from: "kermanych" },
      { kind: "user_text", id: "h2", at: 2, text: "набрав руками" },
      { kind: "user_text", id: "h3", at: 3, text: "сказав", via: "voice" },
    ]);
  });
});
