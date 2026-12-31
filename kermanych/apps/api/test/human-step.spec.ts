import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcEvent } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { SkillsService } from "../src/skills/skills.service";

// «Крок для людини» (docs/specs/2026-12-07-human-step.md) end to end through the supervisor: a fake
// omp child that records what it was launched with and answered, and a real pty for the command.
type Result = { callId: string; text: string; isError?: boolean };
const children: FakeChild[] = [];
interface FakeChild {
  opts: { hostTools?: { name: string }[] };
  emit(e: RpcEvent): void;
  exit(): void;
  results: Result[];
  sent: string[];
}
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    cbs: ((e: RpcEvent) => void)[] = [];
    exits: ((code: number | null, reason: string) => void)[] = [];
    results: Result[] = [];
    sent: string[] = [];
    constructor(public opts: { hostTools?: { name: string }[] }) {
      children.push(this);
    }
    emit(e: RpcEvent) {
      for (const cb of this.cbs) cb(e);
    }
    exit() {
      for (const cb of this.exits) cb(0, "stopped");
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.cbs.push(cb);
    }
    onExit(cb: (code: number | null, reason: string) => void) {
      this.exits.push(cb);
    }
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

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { TerminalService } from "../src/terminal/terminal.service";
import { offlineAuth } from "./offline-auth";
import { liveChat } from "./live-chat";

let checkout: string;
let terminals: TerminalService | undefined;

beforeEach(() => {
  checkout = realpathSync(mkdtempSync(join(tmpdir(), "human-step-")));
  // The same shell on every machine, with no profile of the machine's user (an empty HOME). Not
  // `/bin/sh`: on Debian and Ubuntu it is dash, which answers a Ctrl+C under `-i -c` with a
  // prompt of its own instead of exiting.
  vi.stubEnv("SHELL", "/bin/bash");
  vi.stubEnv("HOME", checkout);
});

afterEach(() => {
  terminals?.onModuleDestroy();
  terminals = undefined;
  vi.unstubAllEnvs();
  rmSync(checkout, { recursive: true, force: true });
});

async function chat(opts: { questionnaire?: boolean } = {}) {
  children.length = 0;
  const registry = new RegistryService(":memory:");
  if (opts.questionnaire === false) registry.setQuestionnaireSettings({ enabled: false });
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
  terminals = new TerminalService(registry);
  const u = undefined;
  // models … usage: the 13 optional services this spec does without, then the terminal.
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills, u, u, u, u, u, u, u, u, u, u, u, u, u, terminals);
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: checkout });
  const session = await liveChat(sup, project.id);
  const child = children.at(-1)!;
  const session_ = () => sup.mergedSessions().find((s) => s.id === session.id)!;
  // The agent's turn is running when it calls the tool; omp sends the host call first.
  const hand = (args: Record<string, unknown>, callId = "h1", toolCallId = "t1") => {
    child.emit({ type: "agent_start" });
    child.emit({ type: "host_tool_call", id: callId, toolCallId, toolName: "hand_to_operator", arguments: args });
    child.emit({ type: "tool_execution_start", toolName: "hand_to_operator", toolCallId, args });
  };
  const run = (command: string) => sup.answerUi(session.id, { type: "extension_ui_response", id: "h1", run: { command } });
  return { sup, id: session.id, registry, child, session: session_, hand, run };
}

describe("«Крок для людини» in a managed session", () => {
  it("registers hand_to_operator for a session with an operator, whatever the questionnaire switch, and not for an unattended run", async () => {
    const on = await chat();
    expect(on.child.opts.hostTools?.map((t) => t.name)).toEqual(["ask_decisions", "hand_to_operator"]);
    const off = await chat({ questionnaire: false });
    expect(off.child.opts.hostTools?.map((t) => t.name)).toEqual(["hand_to_operator"]);

    off.registry.updateSession(off.id, { minion: true });
    const opts = await (off.sup as unknown as { spawnOpts(id: string, cwd: string, skills: undefined): Promise<{ hostTools?: unknown }> }).spawnOpts(off.id, checkout, undefined);
    expect(opts.hostTools).toBeUndefined();
  });

  it("refuses a directory outside the session's roots, naming the ones it may use", async () => {
    const { child, session, hand } = await chat();
    hand({ command: "ls", cwd: "/etc", purpose: "Look." });
    expect(child.results).toEqual([{ callId: "h1", isError: true, text: expect.stringContaining(`${checkout} (main checkout)`) }]);
    expect(session().pendingUiRequest).toBeUndefined();
  });

  it("waits on the operator, runs the edited command in its own pty, and hands the agent its exit code and output", async () => {
    const { child, session, hand, run } = await chat();
    hand({ command: "echo agent", cwd: checkout, purpose: "Show the folder." });
    expect(session().status).toBe("waiting_input");
    expect(session().pendingUiRequest).toMatchObject({ id: "h1", method: "human_step", step: { command: "echo agent", cwd: checkout, place: "checkout" } });

    run('pwd -P; echo "hi-$((6*7))"; echo "pager=[$AWS_PAGER][$PAGER]"; exit 3');
    const step = session().pendingUiRequest?.step;
    expect(step?.terminalId).toBeTruthy();
    expect(terminals!.list().find((t) => t.id === step?.terminalId)).toMatchObject({ sessionId: session().id, stepOf: "h1" });
    // A second «Запустити» of the same step is refused.
    expect(() => run("echo again")).toThrow(expect.objectContaining({ code: "human_step_closed" }));

    await vi.waitFor(() => expect(child.results).toHaveLength(1), { timeout: 10_000 });
    const text = child.results[0]!.text;
    expect(child.results[0]).toMatchObject({ callId: "h1" });
    expect(text).toContain("edited by the operator");
    expect(text).toContain("You had handed over:\necho agent");
    expect(text).toContain("Exit code: 3.");
    expect(text).toContain(checkout);
    expect(text).toContain("hi-42");
    expect(text).toContain("pager=[][cat]");

    child.emit({ type: "tool_execution_end", toolName: "hand_to_operator", toolCallId: "t1", result: { content: [] } });
    expect(session().pendingUiRequest).toBeUndefined();
  });

  it("lets a message before the run replace the step", async () => {
    const { sup, id, child, hand } = await chat();
    hand({ command: "aws sso login", cwd: checkout, purpose: "Sign in." });

    await sup.sendMessage(id, "профіль не той", "steer");

    expect(child.sent).toEqual([]);
    expect(child.results).toEqual([{ callId: "h1", text: expect.stringContaining("did not run the command and wrote this message instead:\n\nпрофіль не той") }]);
  });

  it("holds a message sent during the run as a steer, and still delivers the result", async () => {
    const { sup, id, child, hand, run } = await chat();
    hand({ command: "sleep 1; echo done", cwd: checkout, purpose: "Wait." });
    run("sleep 1; echo done");

    await sup.sendMessage(id, "я тут", "steer");
    expect(child.sent).toEqual(["я тут"]);
    expect(child.results).toEqual([]);

    await vi.waitFor(() => expect(child.results).toHaveLength(1), { timeout: 10_000 });
    expect(child.results[0]!.text).toContain("Exit code: 0.");
  });

  it("hands the agent exit code 130 when the operator stops the command with Ctrl+C", async () => {
    const { child, session, hand, run } = await chat();
    hand({ command: "sleep 30", cwd: checkout, purpose: "Wait." });
    run("echo started; sleep 30");
    const terminalId = session().pendingUiRequest!.step!.terminalId!;

    // Ctrl+C until it lands: one typed between `echo` and `sleep` is the shell's own, not the command's.
    await vi.waitFor(
      () => {
        terminals!.write(terminalId, "\x03");
        expect(child.results).toHaveLength(1);
      },
      { timeout: 10_000, interval: 300 },
    );
    expect(child.results[0]!.text).toContain("Exit code: 130");
    expect(child.results[0]!.text).toContain("started");
  });

  it("hangs up the command when the agent's child goes, and answers nobody", async () => {
    const { child, session, hand, run } = await chat();
    hand({ command: "sleep 30", cwd: checkout, purpose: "Wait." });
    run("sleep 30");
    const terminalId = session().pendingUiRequest!.step!.terminalId!;
    const { promise: exited, resolve } = Promise.withResolvers<void>();
    terminals!.events$.subscribe((e) => e.type === "exit" && e.id === terminalId && resolve());

    child.exit();

    await exited;
    expect(child.results).toEqual([]);
  });
});
