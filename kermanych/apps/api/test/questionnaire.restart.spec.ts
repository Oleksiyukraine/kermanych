// apps/api/test/questionnaire.restart.spec.ts
// A form or step kept through a restart (docs/specs/2026-12-16-persist-decision-questionnaire.md):
// the open `ask_decisions` / `hand_to_operator` call is on the row while it waits, a start shows it
// again with no child and no continue prompt, and the operator's answer, the step's result or the
// message written instead reaches the agent as one message. A restart is a second supervisor on
// the first one's registry; the omp child is a FakeRpc the test drives.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESTART_RESUME_PROMPT,
  kermanychMessagePrompt,
  decisionMessageResultText,
  decisionResultText,
  humanStepResultText,
  keptCallPrompt,
  type DecisionAnswer,
  type RpcEvent,
  type TranscriptEntry,
} from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { SkillsService } from "../src/skills/skills.service";
import type { StepEnd, TerminalService } from "../src/terminal/terminal.service";

type Result = { callId: string; text: string };
type FakeChild = { prompts: string[]; results: Result[]; alive: boolean; emit(e: RpcEvent): void; exit(code: number | null, reason: string): void };
const children: FakeChild[] = [];
// omp ends the call and the turn it was running when the app stops it, as it may while quitting.
let endsCallOnStop = false;

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    results: Result[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor() {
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
      if (!this.alive) return;
      if (endsCallOnStop) {
        this.emit({ type: "tool_execution_end", toolName: "ask_decisions", toolCallId: "t1", result: { content: [] }, isError: true } as RpcEvent);
        this.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
      }
      this.alive = false;
      this.exit(0, "stopped");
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
    hostToolResult(callId: string, content: { type: string; text?: string }[]) {
      this.results.push({ callId, text: content.map((c) => c.text ?? "").join("\n") });
    }
  }
  return { RpcSession: FakeRpc };
});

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
    recommended: 0,
  },
  {
    id: "draft",
    header: "Чернетка",
    question: "Де тримати чернетку?",
    options: [
      { label: "На api", description: "бачить і «Пульт»" },
      { label: "У вікні", description: "лише цей комп'ютер" },
    ],
    recommended: 0,
  },
];
const step = { command: "aws sso login", cwd: "/tmp/proj", purpose: "Увійти в AWS." };

// The pty a kept step's command runs in: the test ends it.
const ptys: { cwd: string; command: string; onEnd: (end: StepEnd) => void; killed?: boolean }[] = [];
const terminals = {
  openStep(o: { cwd: string; command: string; onEnd: (end: StepEnd) => void }) {
    ptys.push({ cwd: o.cwd, command: o.command, onEnd: o.onEnd });
    return { id: `pty-${ptys.length}` };
  },
  kill(id: string) {
    const pty = ptys[Number(id.slice(4)) - 1];
    if (pty) pty.killed = true;
  },
} as unknown as TerminalService;

const supervisors: SupervisorService[] = [];

function make(registry: RegistryService) {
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
  const u = undefined;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills, u, u, u, u, u, u, u, u, u, u, u, u, u, terminals);
  supervisors.push(sup);
  return sup;
}

// A chat whose agent waits on a form (or a step), its conversation saved; then the app restarts.
async function waiting(call: "form" | "step" = "form") {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const first = make(registry);
  const { id } = await liveChat(first, "p1");
  registry.updateSession(id, { ompSessionFile: "/tmp/chat.jsonl" });
  const child = children.at(-1)!;
  child.emit({ type: "agent_start" });
  const tool = call === "form" ? "ask_decisions" : "hand_to_operator";
  const args = call === "form" ? { questions } : step;
  child.emit({ type: "host_tool_call", id: "h1", toolCallId: "t1", toolName: tool, arguments: args });
  child.emit({ type: "tool_execution_start", toolName: tool, toolCallId: "t1", args });
  const session = (sup: SupervisorService) => sup.mergedSessions().find((s) => s.id === id)!;
  const restart = async () => {
    await first.onModuleDestroy();
    const second = make(registry);
    await second.onModuleInit();
    return second;
  };
  return { registry, first, id, child, session, restart };
}

const notices = (sup: SupervisorService, id: string) => sup.getTranscript(id).filter((e): e is Extract<TranscriptEntry, { kind: "notice" }> => e.kind === "notice");
const stored = (registry: RegistryService, id: string) => registry.pendingHostCalls().get(id);

beforeEach(() => {
  children.length = 0;
  ptys.length = 0;
  endsCallOnStop = false;
});
afterEach(async () => {
  endsCallOnStop = false;
  for (const sup of supervisors.splice(0)) await sup.onModuleDestroy();
});

describe("«Анкета рішень» kept through a restart", () => {
  it("shows the same form with its draft after the start, with no child and no continue prompt, and the answer goes in as one message", async () => {
    const w = await waiting();
    const draft: DecisionAnswer[] = [{ option: 1, text: "але з міграцією" }, { text: "вирішу пізні" }];
    expect(w.first.saveDecisionDraft(w.id, "h1", draft)).toBe(true);
    // omp ends the call and the turn as the app stops it: the form is kept all the same.
    endsCallOnStop = true;
    const sup = await w.restart();
    endsCallOnStop = false;

    expect(w.session(sup)).toMatchObject({
      status: "waiting_input",
      pendingUiRequest: { id: "h1", method: "questionnaire", questions, draft, restored: true },
    });
    expect(w.registry.listSessions().find((s) => s.id === w.id)?.turnOpenAt).toBeUndefined();
    expect(notices(sup, w.id).map((n) => n.code)).toEqual(["restart_questionnaire_kept"]);
    // Nothing woke the session, nothing was sent to it.
    await Promise.resolve();
    expect(children).toHaveLength(1);

    const decisions = [{ option: 1, text: "але з міграцією" }, { option: 0 }];
    await sup.answerUi(w.id, { type: "extension_ui_response", id: "h1", decisions });

    expect(children).toHaveLength(2);
    expect(children[1]!.prompts).toEqual([kermanychMessagePrompt(keptCallPrompt("ask_decisions", decisionResultText(questions, decisions)))]);
    expect(children[1]!.prompts[0]).not.toContain(RESTART_RESUME_PROMPT);
    expect(w.session(sup).pendingUiRequest).toBeUndefined();
    expect(stored(w.registry, w.id)).toBeUndefined();
    // Answered once: the form cannot be answered again.
    expect(() => sup.answerUi(w.id, { type: "extension_ui_response", id: "h1", decisions })).toThrow(expect.objectContaining({ code: "questionnaire_closed" }));
  });

  it("refuses an incomplete answer and keeps the form", async () => {
    const w = await waiting();
    const sup = await w.restart();

    await expect(sup.answerUi(w.id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 0 }, { text: " " }] })).rejects.toMatchObject({
      code: "questionnaire_invalid",
    });
    expect(w.session(sup).pendingUiRequest).toMatchObject({ id: "h1", restored: true });
    expect(children).toHaveLength(1);
  });

  it("lets the operator's message replace the kept form: it starts a turn saying so", async () => {
    const w = await waiting();
    const sup = await w.restart();

    // The composer steers into a session that waits on the operator; no turn runs here, though.
    await sup.sendMessage(w.id, "а що з міграцією?", "steer");

    expect(children[1]!.prompts).toEqual([keptCallPrompt("ask_decisions", decisionMessageResultText("а що з міграцією?"))]);
    expect(sup.getTranscript(w.id).filter((e) => e.kind === "user_text").at(-1)).toMatchObject({ text: "а що з міграцією?" });
    expect(w.session(sup).pendingUiRequest).toBeUndefined();
    expect(stored(w.registry, w.id)).toBeUndefined();
  });

  it("is withdrawn by ■: the session stops, nothing goes to the agent", async () => {
    const w = await waiting();
    const sup = await w.restart();

    await sup.stopSession(w.id);

    expect(w.session(sup)).toMatchObject({ status: "stopped" });
    expect(w.session(sup).pendingUiRequest).toBeUndefined();
    expect(stored(w.registry, w.id)).toBeUndefined();
    expect(children).toHaveLength(1);
  });

  it("is not kept once it closed: an answered form, or a child that died while the app ran", async () => {
    const answered = await waiting();
    answered.first.answerUi(answered.id, { type: "extension_ui_response", id: "h1", decisions: [{ option: 0 }, { option: 0 }] });
    expect(stored(answered.registry, answered.id)).toBeUndefined();

    const died = await waiting();
    died.child.alive = false;
    died.child.exit(1, "boom");
    expect(stored(died.registry, died.id)).toBeUndefined();
    const sup = await died.restart();
    expect(died.session(sup).pendingUiRequest).toBeUndefined();
  });
});

describe("«Крок для людини» kept through a restart", () => {
  it("runs the kept step and sends its result as one message once the command ends", async () => {
    const w = await waiting("step");
    const sup = await w.restart();

    expect(w.session(sup)).toMatchObject({ status: "waiting_input", pendingUiRequest: { id: "h1", method: "human_step", restored: true, step: { command: step.command } } });
    expect(notices(sup, w.id).map((n) => n.code)).toEqual(["restart_human_step_kept"]);

    await sup.answerUi(w.id, { type: "extension_ui_response", id: "h1", run: { command: "aws sso login --profile dev" } });
    expect(ptys).toMatchObject([{ cwd: "/tmp/proj", command: "aws sso login --profile dev" }]);
    expect(w.session(sup).pendingUiRequest).toMatchObject({ step: { terminalId: "pty-1", ran: "aws sso login --profile dev" } });
    // The command runs: a restart now cuts it like a turn, and the step is no longer kept on the row.
    expect(stored(w.registry, w.id)).toBeUndefined();
    expect(w.registry.listSessions().find((s) => s.id === w.id)?.turnOpenAt).toBeDefined();
    // A message meanwhile goes on as usual and leaves the running step alone.
    await sup.sendMessage(w.id, "поки чекаю", "steer");
    expect(children[1]!.prompts).toEqual(["поки чекаю"]);

    ptys[0]!.onEnd({ exitCode: 0, lines: ["Successfully logged in"] });
    const kept = { ...step, place: "checkout" as const };
    const text = keptCallPrompt("hand_to_operator", humanStepResultText(kept, "aws sso login --profile dev", { exitCode: 0, tail: { text: "Successfully logged in", cut: false } }));
    await vi.waitFor(() => expect(children[1]!.prompts).toEqual(["поки чекаю", kermanychMessagePrompt(text)]));
    expect(w.session(sup).pendingUiRequest).toBeUndefined();
  });
});

// docs/specs/2026-12-17-performance-16gb.md, decision 3: an agent silent at `waiting_input` for 15
// minutes is stopped, and the form it waited on takes the restart's path — still on screen, the
// session still waiting, the answer going to the agent as a message on the next child.
describe("«Анкета рішень» kept through the idle stop", () => {
  type Reaper = { reapIdleChildren(now?: number): void };

  it("keeps the form and the status when the child is stopped, and delivers the answer as a message", async () => {
    const w = await waiting();
    const draft: DecisionAnswer[] = [{ option: 1 }, { text: "пізніше" }];
    expect(w.first.saveDecisionDraft(w.id, "h1", draft)).toBe(true);

    (w.first as unknown as Reaper).reapIdleChildren(Date.now() + 16 * 60_000);

    expect(w.child.alive).toBe(false);
    expect(w.session(w.first)).toMatchObject({
      status: "waiting_input",
      pendingUiRequest: { id: "h1", method: "questionnaire", questions, draft, restored: true },
    });
    expect(w.registry.getSession(w.id)?.status).not.toBe("error");
    expect(stored(w.registry, w.id)).toBeDefined();
    expect(notices(w.first, w.id).map((n) => n.code)).toEqual(["idle_questionnaire_kept"]);

    const decisions = [{ option: 1 }, { option: 0 }];
    await w.first.answerUi(w.id, { type: "extension_ui_response", id: "h1", decisions });

    expect(children).toHaveLength(2);
    expect(children[1]!.prompts).toEqual([kermanychMessagePrompt(keptCallPrompt("ask_decisions", decisionResultText(questions, decisions)))]);
    expect(w.session(w.first).pendingUiRequest).toBeUndefined();
    expect(stored(w.registry, w.id)).toBeUndefined();
  });
});
