import { describe, it, expect, vi } from "vitest";
import type { RpcEvent } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { SkillsService } from "../src/skills/skills.service";

// «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md) end to end through the
// supervisor: the fake child records what it was launched with and what it was answered.
type Result = { callId: string; text: string; isError?: boolean };
const children: FakeChild[] = [];
interface FakeChild {
  opts: { hostTools?: { name: string }[]; appendSystemPrompt?: string };
  emit(e: RpcEvent): void;
  results: Result[];
  sent: string[];
}
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    cbs: ((e: RpcEvent) => void)[] = [];
    results: Result[] = [];
    sent: string[] = [];
    constructor(public opts: { hostTools?: { name: string }[]; appendSystemPrompt?: string }) {
      children.push(this);
    }
    emit(e: RpcEvent) {
      for (const cb of this.cbs) cb(e);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.cbs.push(cb);
    }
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
      this.sent.push(text);
    }
    followUp(text: string) {
      this.sent.push(text);
    }
    steer(text: string) {
      this.sent.push(text);
    }
    hostToolResult(callId: string, content: { type: string; text?: string }[], opts: { isError?: boolean } = {}) {
      this.results.push({ callId, text: content.map((c) => c.text ?? "").join("\n"), ...(opts.isError ? { isError: true } : {}) });
    }
  }
  return { RpcSession: FakeRpc };
});

import { ONE_QUESTION_APPEND } from "@kermanych/core";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { liveChat } from "./live-chat";

const questions = [
  {
    id: "store",
    header: "Сховище",
    question: "Де зберігати анкету?",
    options: [
      { label: "SQLite", description: "переживе перезапуск" },
      { label: "Пам'ять", description: "як нинішній блок" },
    ],
    recommended: 1,
  },
  {
    id: "waves",
    header: "Хвилі",
    question: "Скільки питань в одній анкеті?",
    options: [
      { label: "До 4", description: "як у Claude" },
      { label: "До 6", description: "уся хвиля" },
    ],
    recommended: 1,
  },
];

async function chat(questionnaire = true) {
  children.length = 0;
  const registry = new RegistryService(":memory:");
  if (!questionnaire) registry.setQuestionnaireSettings({ enabled: false });
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
    hasUncommitted: vi.fn().mockResolvedValue(false),
  } as unknown as WorktreeService;
  const skills = {
    materialize: async () => ({ view: [] }),
    materializeTriggers: async () => ({}),
    operatorTriggers: async () => [],
    assignedForNames: async () => ({ block: "", view: [], missing: [] }),
  } as unknown as SkillsService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills);
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const session = await liveChat(sup, project.id);
  const child = children.at(-1)!;
  const session_ = () => sup.mergedSessions().find((s) => s.id === session.id)!;
  // The agent's turn is running when it calls the tool; omp sends the host call first.
  const ask = (args: unknown, callId = "h1", toolCallId = "t1") => {
    child.emit({ type: "agent_start" });
    child.emit({ type: "host_tool_call", id: callId, toolCallId, toolName: "ask_decisions", arguments: args as Record<string, unknown> });
    child.emit({ type: "tool_execution_start", toolName: "ask_decisions", toolCallId, args: args as Record<string, unknown> });
  };
  return { sup, id: session.id, registry, child, session: session_, ask };
}

describe("«Анкета рішень» in a managed session", () => {
  it("registers ask_decisions for a session with an operator, and not for an unattended run", async () => {
    const { sup, id, registry, child } = await chat();
    expect(child.opts.hostTools?.map((t) => t.name)).toEqual(["ask_decisions", "hand_to_operator"]);

    registry.updateSession(id, { minion: true });
    const opts = await (sup as unknown as { spawnOpts(id: string, cwd: string, skills: undefined): Promise<{ hostTools?: unknown }> }).spawnOpts(id, "/tmp/proj", undefined);
    expect(opts.hostTools).toBeUndefined();
  });

  // docs/specs/2026-12-02-decision-questionnaire-switch.md: the machine's switch off is the
  // previous behaviour — no form, and the agent told to ask one question per message. «Крок для
  // людини» stays (docs/specs/2026-12-07-human-step.md, decision 8).
  it("with the switch off, registers no ask_decisions and asks one question per message", async () => {
    const { sup, id, registry, child } = await chat(false);
    expect(child.opts.hostTools?.map((t) => t.name)).toEqual(["hand_to_operator"]);
    expect(child.opts.appendSystemPrompt).toContain(ONE_QUESTION_APPEND);

    // An unattended run asks nobody: it gets neither.
    registry.updateSession(id, { minion: true });
    const append = (sup as unknown as { systemAppendOpts(id: string, projectId: string, kind: string): { appendSystemPrompt?: string } }).systemAppendOpts(id, "p1", "chat");
    expect(append.appendSystemPrompt ?? "").not.toContain(ONE_QUESTION_APPEND);
  });

  it("with the switch on (the default), adds no one-question append", async () => {
    const { child } = await chat();
    expect(child.opts.appendSystemPrompt ?? "").not.toContain(ONE_QUESTION_APPEND);
  });

  it("waits on the operator with the questions, and answers the call with the form", async () => {
    const { sup, id, child, session, ask } = await chat();
    ask({ questions });

    expect(session().status).toBe("waiting_input");
    expect(session().pendingUiRequest).toMatchObject({ id: "h1", method: "questionnaire", questions });

    sup.answerUi(id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 1, text: "але з тестом" }, { option: 0 }] });
    expect(child.results).toEqual([
      {
        callId: "h1",
        text: [
          "The operator answered the form:",
          "1. Сховище: «Пам'ять» — your recommendation. Comment: але з тестом",
          "2. Хвилі: «До 4» — not your recommendation (you recommended «До 6»).",
        ].join("\n"),
      },
    ]);

    child.emit({ type: "tool_execution_end", toolName: "ask_decisions", toolCallId: "t1", result: { content: [] } });
    expect(session().status).toBe("thinking");
    expect(session().pendingUiRequest).toBeUndefined();
    // Answered once: the same form cannot be answered again.
    expect(() => sup.answerUi(id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 1 }, { option: 1 }] })).toThrow(
      expect.objectContaining({ code: "questionnaire_closed" }),
    );
  });

  // The agent sends `browser_press` and `ask_decisions` in one message: the press ends first.
  it("keeps the form open while a tool run in parallel with it ends", async () => {
    const { sup, id, child, session } = await chat();
    child.emit({ type: "agent_start" });
    child.emit({ type: "tool_execution_start", toolName: "browser_press", toolCallId: "t0", args: {} });
    child.emit({ type: "host_tool_call", id: "h1", toolCallId: "t1", toolName: "ask_decisions", arguments: { questions } });
    child.emit({ type: "tool_execution_start", toolName: "ask_decisions", toolCallId: "t1", args: { questions } });
    child.emit({ type: "tool_execution_end", toolName: "browser_press", toolCallId: "t0", result: { content: [] } });

    expect(session().status).toBe("waiting_input");
    expect(session().pendingUiRequest).toMatchObject({ id: "h1", method: "questionnaire" });

    sup.answerUi(id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 1 }, { option: 1 }] });
    child.emit({ type: "tool_execution_end", toolName: "ask_decisions", toolCallId: "t1", result: { content: [] } });
    expect(session().status).toBe("thinking");
    expect(session().pendingUiRequest).toBeUndefined();
  });

  it("refuses answers that leave a question open", async () => {
    const { sup, id, child, ask } = await chat();
    ask({ questions });

    expect(() => sup.answerUi(id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 1 }, { text: " " }] })).toThrow(
      expect.objectContaining({ code: "questionnaire_invalid" }),
    );
    expect(child.results).toEqual([]);
  });

  it("lets a message from the composer replace the form instead of queueing as a steer", async () => {
    const { sup, id, child, ask } = await chat();
    ask({ questions });

    await sup.sendMessage(id, "що ти маєш на увазі в питанні 2?", "steer");

    expect(child.sent).toEqual([]);
    expect(child.results).toHaveLength(1);
    expect(child.results[0]!.callId).toBe("h1");
    expect(child.results[0]!.text).toContain("did not fill in the form and wrote this message instead:\n\nщо ти маєш на увазі в питанні 2?");
    expect(sup.getTranscript(id).filter((e) => e.kind === "user_text").at(-1)).toMatchObject({ text: "що ти маєш на увазі в питанні 2?" });
  });

  it("answers a call it cannot show at once with the reason, and never waits on the operator", async () => {
    const { session, child, ask } = await chat();
    ask({ questions: [{ ...questions[0], recommended: 5 }] });

    expect(child.results).toEqual([{ callId: "h1", isError: true, text: expect.stringContaining("questions[0].recommended") }]);
    expect(session().status).not.toBe("waiting_input");
    expect(session().pendingUiRequest).toBeUndefined();
  });
});
