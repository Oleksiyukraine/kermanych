// apps/api/test/native-session.spec.ts
// Native sessions (docs/specs/2026-10-05-native-sessions.md, 2026-10-16-native-codex.md): the
// harness argv, the hook → status mapping per harness, the per-launch bearer, helper delivery by
// bracketed paste, the session-file readers, and the api-start reset. The pty is a fake
// TerminalService.
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpException } from "@nestjs/common";
import type { HttpAdapterHost } from "@nestjs/core";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoRef, Session, TerminalInfo } from "@kermanych/core";
import type { GitHost, HostPull } from "../src/git-host/git-host";
import { RegistryService } from "../src/registry/registry.service";
import type { TerminalEvent, TerminalService } from "../src/terminal/terminal.service";
import { claudeFileUsage, codexFileMessages, codexFileUsage, NativeSessionService, ompFileUsage, READY_TIMEOUT_MS, type NativeEvent } from "../src/native/native-session.service";
import { codexHookHash } from "../src/native/native-hooks";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";
import { NativeController } from "../src/http/native.controller";
import { CodedError } from "../src/management/coded-error";
import type { BrowserMcpService } from "../src/browser/browser-mcp.service";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";

type OpenOpts = Parameters<TerminalService["openSession"]>[0];

function fakeTerminal() {
  const events$ = new Subject<TerminalEvent>();
  let n = 0;
  const opened: OpenOpts[] = [];
  const terminal = {
    events$,
    openSession: vi.fn((o: OpenOpts): TerminalInfo => {
      opened.push(o);
      return { id: `t${++n}`, projectId: o.projectId, cwd: o.cwd, shell: o.file, pid: 1, createdAt: "", sessionId: o.sessionId };
    }),
    write: vi.fn(),
    // The pty dies on the hangup, as a real harness does.
    kill: vi.fn((id: string) => queueMicrotask(() => events$.next({ type: "exit", id, exitCode: 0 }))),
  };
  return { terminal, opened };
}

const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "native-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function make(browser?: { name: string; url: string; token: string }, resources?: MachineResourcesService) {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "p", localRepoPath: dir });
  const { terminal, opened } = fakeTerminal();
  // Only bindingFor is read at launch; undefined = no session browser (a standalone api).
  const mcp = browser ? ({ bindingFor: () => browser } as unknown as BrowserMcpService) : undefined;
  const native = new NativeSessionService(registry, terminal as unknown as TerminalService, http, mcp, resources);
  native.readClaudeHistory = async () => [];
  const events: NativeEvent[] = [];
  native.events$.subscribe((e) => events.push(e));
  const create = (runtime: Session["runtime"], over: Partial<Session> = {}): Session =>
    registry.createSession({ projectId: "p1", name: "n", task: "t", worktreePath: dir, branch: "b", runtime, native: true, ...over });
  const row = (id: string) => registry.listSessions().find((s) => s.id === id)!;
  return { registry, terminal, opened, native, events, create, row };
}

describe("harness argv", () => {
  it("claude: a fresh start names the transcript, a resume continues it; settings ride both", async () => {
    const { native, opened, create, row, terminal } = make();
    const s = create("claude-code");
    await native.start(s, { prompt: "-fix the bug", resume: false });
    const uuid = row(s.id).ompSessionId!;
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
    const settings = join(tmpdir(), "kermanych-native", "claude-settings.json");
    expect(opened[0]).toMatchObject({ sessionId: s.id, projectId: "p1", cwd: dir, file: "claude" });
    expect(opened[0].args).toEqual(["--session-id", uuid, "--settings", settings, "--", "-fix the bug"]);
    expect(opened[0].env).toMatchObject({ KERMANYCH_NATIVE_URL: `http://127.0.0.1:4317/api/native/${s.id}` });
    expect(native.live(s.id)).toMatchObject({ status: "queued", terminalId: "t1" });

    await native.stop(s.id);
    expect(terminal.kill).toHaveBeenCalledWith("t1");
    expect(row(s.id).status).toBe("stopped");
    expect(native.live(s.id)).toBeUndefined();

    await native.start(row(s.id), { resume: true });
    expect(opened[1].args).toEqual(["--resume", uuid, "--settings", settings]);
    // Launched without a prompt: idle at its input box.
    expect(native.live(s.id)?.status).toBe("done");
  });

  it("omp: `launch` with the hook; resume by session file once the extension reported one", async () => {
    const { native, opened, create, row, terminal } = make();
    const s = create("omp");
    await native.start(s, { prompt: "review the code", resume: true });
    const hook = join(tmpdir(), "kermanych-native", "omp-native.js");
    // No file known yet → a fresh start even though a resume was asked for.
    expect(opened[0]).toMatchObject({ file: "omp", args: ["launch", "--hook", hook, "--", "review the code"] });

    const token = opened[0].env!.KERMANYCH_NATIVE_TOKEN;
    expect(native.authorize(s.id, token)).toBe(true);
    native.ompEvent(s.id, { event: "session", sessionId: "abc", sessionFile: "/x/s.jsonl" });
    expect(row(s.id).ompSessionFile).toBe("/x/s.jsonl");

    terminal.events$.next({ type: "exit", id: "t1", exitCode: 0 });
    await native.start(row(s.id), { resume: true });
    expect(opened[1].args).toEqual(["launch", "--resume", "/x/s.jsonl", "--hook", hook]);
  });

  it("with the session browser bound: claude gets a 0600 --mcp-config before the tail, omp the bridge hook and env", async () => {
    const binding = { name: "kermanych", url: "http://127.0.0.1:4317/api/browser/mcp", token: "tok" };
    const { native, opened, create, row } = make(binding);
    const c = create("claude-code");
    await native.start(c, { prompt: "go", resume: false });
    const settings = join(tmpdir(), "kermanych-native", "claude-settings.json");
    const config = join(tmpdir(), "kermanych-native", `mcp-${c.id}.json`);
    expect(opened[0].args).toEqual(["--session-id", row(c.id).ompSessionId, "--settings", settings, "--mcp-config", config, "--", "go"]);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      mcpServers: { kermanych: { type: "http", url: binding.url, headers: { Authorization: "Bearer tok" } } },
    });
    expect(statSync(config).mode & 0o777).toBe(0o600);
    expect(opened[0].env).not.toHaveProperty("KERMANYCH_MCP_TOKEN");

    const o = create("omp");
    await native.start(o, { resume: false });
    const hook = join(tmpdir(), "kermanych-native", "omp-native.js");
    const bridge = join(tmpdir(), "kermanych-omp-mcp", "bridge.js");
    expect(opened[1].args).toEqual(["launch", "--hook", hook, "--hook", bridge]);
    expect(opened[1].env).toMatchObject({ KERMANYCH_MCP_URL: binding.url, KERMANYCH_MCP_TOKEN: "tok", KERMANYCH_NATIVE_TOKEN: expect.any(String) });
  });

  it("codex: trusted folder and pre-trusted hooks on every launch; resume by the id its hooks report", async () => {
    const binding = { name: "kermanych", url: "http://127.0.0.1:4317/api/browser/mcp", token: "tok" };
    const { native, opened, create, row, terminal } = make(binding);
    const s = create("codex");
    await native.start(s, { prompt: "--fix it", resume: true });
    const hook = join(tmpdir(), "kermanych-native", "codex-hook.sh");
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    const args = opened[0].args;
    expect(opened[0].file).toBe("codex");
    // No id known yet → a fresh start; the prompt stays text after `--`.
    expect(args[0]).toBe("-c");
    expect(args.slice(-2)).toEqual(["--", "--fix it"]);
    expect(args).toContain(`projects={${JSON.stringify(realpathSync(dir))}={trust_level="trusted"}}`);
    const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop", "Interrupt"];
    for (const e of events) expect(args).toContain(`hooks.${e}=[{hooks=[{type="command",command=${JSON.stringify(`'${hook}'`)},timeout=3,async=false}]}]`);
    const state = args.find((a) => a.startsWith("hooks.state="))!;
    expect(state).toContain(`"/<session-flags>/config.toml:user_prompt_submit:0:0"={trusted_hash="${codexHookHash("user_prompt_submit", `'${hook}'`, 3)}"}`);
    expect(state.match(/trusted_hash=/g)).toHaveLength(events.length);
    // The session MCP server's bearer stays in the env, never in argv.
    expect(args).toContain(`mcp_servers.kermanych={url="${binding.url}",bearer_token_env_var="KERMANYCH_MCP_TOKEN"}`);
    expect(args.join(" ")).not.toContain("tok\"");
    expect(opened[0].env).toMatchObject({ KERMANYCH_MCP_TOKEN: "tok" });
    expect(args).not.toContain("read-only");

    native.codexHook(s.id, { hook_event_name: "SessionStart", session_id: "01a1-x", transcript_path: "/x/rollout.jsonl" });
    expect(row(s.id)).toMatchObject({ ompSessionId: "01a1-x", ompSessionFile: "/x/rollout.jsonl" });
    terminal.events$.next({ type: "exit", id: "t1", exitCode: 0 });
    await native.start(row(s.id), { prompt: "more", resume: true });
    const resumed = opened[1].args;
    expect(resumed[0]).toBe("resume");
    expect(resumed.slice(-3)).toEqual(["01a1-x", "--", "more"]);
  });

  it("codex trusted_hash reproduces the value codex itself wrote for a hook", () => {
    // From a real codex 0.147 config.toml after «Trust all» for `-c hooks.Stop=[{hooks=[{type="command",
    // command="/tmp/cxsmoke/hook.sh Stop",timeout=5,async=false}]}]`.
    expect(codexHookHash("stop", "/tmp/cxsmoke/hook.sh Stop", 5)).toBe("sha256:3540b6ed7771f9d056b4f997eb7b69a5d51c84aaf9f018339fd76747d721f8f9");
  });
});

describe("claude's screen", () => {
  it("claude starts off the alternate screen by default, so its history stays in scrollback", async () => {
    const { native, create, opened } = make();
    await native.start(create("claude-code"), { resume: false });
    expect(opened[0].env).toMatchObject({ CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1" });
  });

  it("full screen chosen: claude keeps its alternate screen; omp and codex never get the switch", async () => {
    const { native, create, opened, registry } = make();
    registry.setNativeSettings({ claudeFullScreen: true });
    expect(registry.getNativeSettings()).toEqual({ claudeFullScreen: true });
    await native.start(create("claude-code"), { resume: false });
    registry.setNativeSettings({ claudeFullScreen: false });
    await native.start(create("omp"), { resume: false });
    await native.start(create("codex"), { resume: false });
    for (const o of opened) expect(o.env).not.toHaveProperty("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN");
  });
});

describe("status mapping", () => {
  it("claude hooks", async () => {
    const { native, create, row } = make();
    const s = create("claude-code");
    await native.start(s, { prompt: "go", resume: false });
    const status = () => native.live(s.id);
    const hook = (body: Record<string, unknown>) => native.claudeHook(s.id, body);

    hook({ hook_event_name: "SessionStart", session_id: "11111111-2222-3333-4444-555555555555" });
    expect(row(s.id).ompSessionId).toBe("11111111-2222-3333-4444-555555555555");
    expect(status()?.status).toBe("queued");
    hook({ hook_event_name: "UserPromptSubmit" });
    expect(status()?.status).toBe("thinking");
    hook({ hook_event_name: "PreToolUse", tool_name: "Bash" });
    expect(status()).toMatchObject({ status: "tool", currentTool: "Bash" });
    hook({ hook_event_name: "PostToolUse", tool_name: "Bash" });
    expect(status()).toMatchObject({ status: "thinking", currentTool: undefined });
    hook({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" });
    expect(status()?.status).toBe("waiting_input");
    hook({ hook_event_name: "PostToolUse" });
    hook({ hook_event_name: "PermissionRequest", tool_name: "Bash" });
    expect(status()?.status).toBe("waiting_input");
    hook({ hook_event_name: "UserPromptSubmit" });
    hook({ hook_event_name: "Notification", notification_type: "idle_prompt" });
    expect(status()?.status).toBe("thinking");
    hook({ hook_event_name: "Notification", notification_type: "permission_prompt" });
    expect(status()?.status).toBe("waiting_input");
    hook({ hook_event_name: "Stop" });
    expect(status()?.status).toBe("done");
    expect(row(s.id).status).toBe("done");
  });

  it("codex hooks, including Interrupt and a handle switched inside the TUI", async () => {
    const { native, create, row } = make();
    const s = create("codex");
    await native.start(s, { prompt: "go", resume: false });
    const status = () => native.live(s.id);
    const hook = (body: Record<string, unknown>) => native.codexHook(s.id, { session_id: "a", transcript_path: "/x/a.jsonl", ...body });

    hook({ hook_event_name: "UserPromptSubmit" });
    expect(status()?.status).toBe("thinking");
    expect(row(s.id).ompSessionId).toBe("a");
    hook({ hook_event_name: "PreToolUse", tool_name: "Bash" });
    expect(status()).toMatchObject({ status: "tool", currentTool: "Bash" });
    hook({ hook_event_name: "PermissionRequest", tool_name: "Bash" });
    expect(status()?.status).toBe("waiting_input");
    hook({ hook_event_name: "PostToolUse", tool_name: "Bash" });
    expect(status()).toMatchObject({ status: "thinking", currentTool: undefined });
    hook({ hook_event_name: "PreToolUse", tool_name: "request_user_input" });
    expect(status()?.status).toBe("waiting_input");
    hook({ hook_event_name: "Stop" });
    expect(status()?.status).toBe("done");
    // Esc mid-turn: no Stop, an Interrupt.
    hook({ hook_event_name: "UserPromptSubmit" });
    hook({ hook_event_name: "Interrupt" });
    expect(status()?.status).toBe("done");
    // `/new` in the TUI: the next prompt reports the new conversation.
    native.codexHook(s.id, { hook_event_name: "SessionStart", source: "startup", session_id: "b", transcript_path: "/x/b.jsonl" });
    expect(row(s.id)).toMatchObject({ ompSessionId: "b", ompSessionFile: "/x/b.jsonl" });
  });

  it("omp events, and `in_review` once the branch has a PR", async () => {
    const { native, create, registry } = make();
    const s = create("omp");
    await native.start(s, { prompt: "go", resume: false });
    const status = () => native.live(s.id);
    const ev = (body: Record<string, unknown>) => native.ompEvent(s.id, body);

    ev({ event: "working" });
    expect(status()?.status).toBe("thinking");
    ev({ event: "tool", toolName: "bash" });
    expect(status()).toMatchObject({ status: "tool", currentTool: "bash" });
    ev({ event: "tool_end" });
    expect(status()?.status).toBe("thinking");
    ev({ event: "tool", toolName: "ask" });
    expect(status()?.status).toBe("waiting_input");
    ev({ event: "tool_end" });
    ev({ event: "blocked" });
    expect(status()?.status).toBe("waiting_input");
    ev({ event: "unblocked" });
    expect(status()?.status).toBe("thinking");
    ev({ event: "error", message: "rate limited" });
    expect(status()).toMatchObject({ status: "error", error: "rate limited" });
    ev({ event: "working" });
    expect(status()).toMatchObject({ status: "thinking", error: undefined });
    ev({ event: "idle" });
    expect(status()?.status).toBe("done");

    registry.updateSession(s.id, { prOpened: true });
    ev({ event: "working" });
    ev({ event: "idle" });
    expect(status()?.status).toBe("in_review");
  });

  it("a «Закоміти» turn settles on review", async () => {
    const { native, create } = make();
    const s = create("omp");
    await native.start(s, { resume: false });
    await native.arm(s.id, "review");
    native.ompEvent(s.id, { event: "working" });
    native.ompEvent(s.id, { event: "idle" });
    expect(native.live(s.id)?.status).toBe("in_review");
  });

  it("pty exit keeps a session at rest on review there; one cut mid-turn is `stopped`", async () => {
    const { native, create, row, terminal, registry } = make();
    const s = create("omp");
    registry.updateSession(s.id, { prOpened: true });
    await native.start(s, { resume: false });
    terminal.events$.next({ type: "exit", id: "t1", exitCode: 0 });
    expect(row(s.id).status).toBe("in_review");
    await native.start(row(s.id), { resume: true });
    native.ompEvent(s.id, { event: "working" });
    terminal.events$.next({ type: "exit", id: "t2", exitCode: 0 });
    expect(row(s.id).status).toBe("stopped");
  });

  it("pty exit persists `stopped`", async () => {
    const { native, create, row, terminal, events } = make();
    const s = create("omp");
    await native.start(s, { prompt: "go", resume: false });
    terminal.events$.next({ type: "exit", id: "t1", exitCode: 0 });
    expect(row(s.id).status).toBe("stopped");
    expect(native.isRunning(s.id)).toBe(false);
    expect(events.at(-1)).toEqual({ type: "changed", sessionId: s.id });
  });
});

describe("hook bearer", () => {
  it("only the current launch's token is accepted", async () => {
    const { native, create, opened, terminal } = make();
    const s = create("claude-code");
    const controller = new NativeController(native);
    await native.start(s, { prompt: "go", resume: false });
    const token = opened[0].env!.KERMANYCH_NATIVE_TOKEN;

    const refused = (auth: string | undefined) => {
      try {
        controller.claude(s.id, auth, { hook_event_name: "UserPromptSubmit" });
      } catch (err) {
        return err instanceof HttpException ? err.getStatus() : err;
      }
      return "accepted";
    };
    expect(refused(undefined)).toBe(401);
    expect(refused("Bearer nope")).toBe(401);
    expect(refused(`Bearer ${token}`)).toBe("accepted");
    expect(native.live(s.id)?.status).toBe("thinking");

    // A relaunch mints a new secret; the old one is dead.
    terminal.events$.next({ type: "exit", id: "t1", exitCode: 0 });
    expect(refused(`Bearer ${token}`)).toBe(401);
    await native.start(s, { resume: true });
    expect(refused(`Bearer ${token}`)).toBe(401);
    expect(refused(`Bearer ${opened[1].env!.KERMANYCH_NATIVE_TOKEN}`)).toBe("accepted");
  });
});

describe("send", () => {
  it("pastes into an idle harness and submits it a beat later", async () => {
    vi.useFakeTimers();
    const { native, create, terminal } = make();
    const s = create("claude-code");
    await native.start(s, { resume: false });
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    await native.send(s.id, "line1\nline2");
    expect(terminal.write).toHaveBeenCalledWith("t1", "\x1b[200~line1\nline2\x1b[201~");
    expect(terminal.write).not.toHaveBeenCalledWith("t1", "\r");
    vi.advanceTimersByTime(150);
    expect(terminal.write).toHaveBeenLastCalledWith("t1", "\r");
    // Busy until the harness settles again: a second helper is refused.
    expect(native.live(s.id)?.status).toBe("queued");
    await expect(native.send(s.id, "again")).rejects.toMatchObject({ code: "native_busy" });
  });

  it("refuses while the harness works or waits on the operator", async () => {
    const { native, create, terminal } = make();
    const s = create("claude-code");
    await native.start(s, { resume: false });
    for (const hook of ["UserPromptSubmit", "PermissionRequest"]) {
      native.claudeHook(s.id, { hook_event_name: hook });
      const err = await native.send(s.id, "x").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CodedError);
      expect(err).toMatchObject({ code: "native_busy" });
    }
    expect(terminal.write).not.toHaveBeenCalled();
    native.claudeHook(s.id, { hook_event_name: "Stop" });
    await native.send(s.id, "x");
    expect(terminal.write).toHaveBeenCalledTimes(1);
  });

  it("resumes a stopped session with the text as its prompt", async () => {
    const { native, create, opened, row } = make();
    const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555", status: "stopped" });
    await native.send(s.id, "continue please");
    expect(opened[0].args).toEqual(["--resume", "11111111-2222-3333-4444-555555555555", "--settings", expect.any(String), "--", "continue please"]);
    expect(row(s.id).status).toBe("queued");
  });

  // The memory watchdog's message has to reach an agent mid-turn — the very moment its command
  // was killed — where send() refuses.
  it("typeRaw pastes and submits even while the harness works", async () => {
    vi.useFakeTimers();
    const { native, create, terminal } = make();
    const s = create("claude-code");
    expect(native.typeRaw(s.id, "stopped")).toBe(false);
    await native.start(s, { resume: false });
    native.claudeHook(s.id, { hook_event_name: "UserPromptSubmit" });
    expect(native.typeRaw(s.id, "your command was stopped")).toBe(true);
    expect(terminal.write).toHaveBeenCalledWith("t1", "\x1b[200~your command was stopped\x1b[201~");
    vi.advanceTimersByTime(150);
    expect(terminal.write).toHaveBeenLastCalledWith("t1", "\r");
  });
});

// docs/specs/2027-01-02-native-startup-readiness.md: until the harness reports itself it may show a
// dialog of its own, where a paste would answer the dialog.
describe("a harness that is not ready yet", () => {
  const ready = (native: NativeSessionService, s: Session) =>
    s.runtime === "omp" ? native.ompEvent(s.id, { event: "session", sessionId: "x" }) : native.claudeHook(s.id, { hook_event_name: "SessionStart" });

  it.each(["claude-code", "omp"] as const)("%s: a message waits for the signal and is pasted once after it", async (runtime) => {
    vi.useFakeTimers();
    const { native, create, terminal } = make();
    const s = create(runtime);
    await native.start(s, { resume: false });
    const sent = native.send(s.id, "add the tests");
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1);
    expect(terminal.write).not.toHaveBeenCalled();
    expect(native.live(s.id)?.status).toBe("done");

    ready(native, s);
    await sent;
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    expect(terminal.write.mock.calls).toEqual([["t1", "\x1b[200~add the tests\x1b[201~"], ["t1", "\r"]]);
    expect(native.live(s.id)?.status).toBe("queued");
  });

  it("a message sent while the launch is still being prepared waits too", async () => {
    const { native, create, terminal, opened } = make();
    const s = create("claude-code");
    const starting = native.start(s, { resume: false });
    const sent = native.send(s.id, "go on");
    await starting;
    expect(terminal.write).not.toHaveBeenCalled();
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    await sent;
    expect(opened).toHaveLength(1);
    expect(terminal.write).toHaveBeenCalledWith("t1", expect.stringContaining("go on"));
  });

  it("past the limit the message is refused, later ones at once, and the session keeps its status", async () => {
    vi.useFakeTimers();
    const { native, create, terminal, row } = make();
    const s = create("claude-code");
    await native.start(s, { resume: false });
    const refused = expect(native.send(s.id, "add the tests")).rejects.toMatchObject({ code: "native_starting" });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    await refused;
    await expect(native.send(s.id, "again")).rejects.toMatchObject({ code: "native_starting" });
    expect(native.typeRaw(s.id, "stopped")).toBe(false);
    expect(terminal.write).not.toHaveBeenCalled();
    expect(native.inTurn(s.id)).toBe(false);
    expect(row(s.id).status).toBe("done");

    // The operator answered the dialog.
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    expect(native.live(s.id)?.status).toBe("done");
    await native.send(s.id, "again");
    expect(terminal.write).toHaveBeenCalledTimes(1);
  });

  it("one started with a prompt asks for the operator past the limit, and goes on with the hooks", async () => {
    vi.useFakeTimers();
    const { native, create, row, events } = make();
    const s = create("claude-code");
    await native.start(s, { prompt: "fix the bug", resume: false });
    await expect(native.send(s.id, "and the tests")).rejects.toMatchObject({ code: "native_starting" });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1);
    expect(native.live(s.id)?.status).toBe("queued");
    events.length = 0;
    await vi.advanceTimersByTimeAsync(1);
    expect(row(s.id).status).toBe("waiting_input");
    expect(events).toEqual([{ type: "changed", sessionId: s.id }]);

    // A dialog can notify too: that is no readiness.
    native.claudeHook(s.id, { hook_event_name: "Notification", notification_type: "idle_prompt" });
    expect(native.isReady(s.id)).toBe(false);
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    expect(row(s.id).status).toBe("queued");
    native.claudeHook(s.id, { hook_event_name: "UserPromptSubmit" });
    expect(row(s.id).status).toBe("thinking");
    native.claudeHook(s.id, { hook_event_name: "PermissionRequest" });
    // `/clear` starts a session again: no status of a turn is undone by it.
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    expect(row(s.id).status).toBe("waiting_input");
  });

  it("one that is ready in time never asks, whichever hook arrives first", async () => {
    vi.useFakeTimers();
    const { native, create, row } = make();
    const s = create("claude-code");
    await native.start(s, { prompt: "fix the bug", resume: false });
    native.claudeHook(s.id, { hook_event_name: "UserPromptSubmit" });
    native.claudeHook(s.id, { hook_event_name: "SessionStart" });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS * 2);
    expect(row(s.id).status).toBe("thinking");
  });

  it("of two waiting messages one goes in, and the other meets a busy harness", async () => {
    const { native, create, terminal } = make();
    const s = create("omp");
    await native.start(s, { resume: false });
    const first = native.send(s.id, "one");
    const second = expect(native.send(s.id, "two")).rejects.toMatchObject({ code: "native_busy" });
    ready(native, s);
    await first;
    await second;
    expect(terminal.write).toHaveBeenCalledTimes(1);
  });

  it("a harness that exits at its dialog refuses the message and is not started again with it", async () => {
    const { native, create, terminal, opened } = make();
    const s = create("claude-code");
    await native.start(s, { resume: false });
    const refused = expect(native.send(s.id, "go on")).rejects.toThrow("exited before it was ready");
    terminal.events$.next({ type: "exit", id: "t1", exitCode: 1 });
    await refused;
    expect(opened).toHaveLength(1);
    expect(terminal.write).not.toHaveBeenCalled();
  });

  // It reports itself only with the first prompt: there is nothing to wait for.
  it("codex counts as ready from its spawn", async () => {
    vi.useFakeTimers();
    const { native, create, terminal, row } = make();
    const idle = create("codex");
    await native.start(idle, { resume: false });
    await native.send(idle.id, "go on");
    expect(terminal.write).toHaveBeenCalledWith("t1", expect.stringContaining("go on"));
    const s = create("codex");
    await native.start(s, { prompt: "fix the bug", resume: false });
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    expect(row(s.id).status).toBe("queued");
  });
});

describe("a TUI stopped for resting", () => {
  it("keeps the status it rests at, a conflict included, which a resume opens again", async () => {
    const { native, create, row } = make();
    const s = create("omp");
    await native.start(s, { resume: false });
    native.markConflict(s.id, "done");
    await native.stop(s.id, { keepStatus: true });
    expect(row(s.id).status).toBe("conflict");

    await native.start(row(s.id), { resume: true });
    expect(native.live(s.id)?.status).toBe("conflict");
    // The operator's own stop reads `stopped`.
    await native.stop(s.id);
    expect(row(s.id).status).toBe("stopped");
  });

  it("a prompt sent while it exits starts it again instead of going into the dying TUI", async () => {
    const { native, create, opened, terminal } = make();
    const s = create("omp");
    await native.start(s, { resume: false });
    const stopped = native.stop(s.id, { keepStatus: true });
    await native.send(s.id, "go on");
    await stopped;
    expect(terminal.write).not.toHaveBeenCalled();
    expect(opened).toHaveLength(2);
    expect(opened[1].args.slice(-2)).toEqual(["--", "go on"]);
    expect(native.inTurn(s.id)).toBe(true);
  });

  it("a merge conflict found after the exit still lands on the row", async () => {
    const { native, create, row } = make();
    const s = create("omp");
    await native.start(s, { resume: false });
    await native.stop(s.id, { keepStatus: true });
    native.markConflict(s.id, "in_review");
    expect(row(s.id).status).toBe("done");
    native.markConflict(s.id, "done");
    expect(row(s.id).status).toBe("conflict");
  });

  it("a wait for the turn's end fails when the harness goes away with the turn", async () => {
    const { native, create } = make();
    const s = create("omp");
    await native.start(s, { prompt: "go", resume: false });
    const rest = native.atRest(s.id);
    void native.stop(s.id);
    await expect(rest).rejects.toThrow("exited during its turn");
  });
});

// docs/specs/2026-10-21-machine-resource-profile.md, decision 6: native claude gets the managed
// claude's limits in its pty environment, and every harness the lower priority right after spawn.
describe("machine resource profile", () => {
  function resources() {
    const reniced: number[] = [];
    const svc = {
      claudeEnv: () => ({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "2", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" }),
      renice: (pid: number) => reniced.push(pid),
    } as unknown as MachineResourcesService;
    return { svc, reniced };
  }

  it("claude gets the CLAUDE_CODE_* limits in its pty env, and the harness pid is reniced and kept", async () => {
    const r = resources();
    const { native, create, opened } = make(undefined, r.svc);
    const s = create("claude-code");
    await native.start(s, { resume: false });
    expect(opened[0].env).toMatchObject({ CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "2", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" });
    expect(r.reniced).toEqual([1]);
    expect(native.pid(s.id)).toBe(1);
  });

  it("omp and codex do not get claude's variables", async () => {
    const r = resources();
    const { native, create, opened } = make(undefined, r.svc);
    await native.start(create("omp"), { resume: false });
    await native.start(create("codex"), { resume: false });
    for (const o of opened) expect(o.env).not.toHaveProperty("CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS");
    expect(r.reniced).toEqual([1, 1]);
  });
});

describe("session-file readers", () => {
  it("claude: one response's repeated lines count once; the model is the last one used", () => {
    const line = (o: unknown) => JSON.stringify(o);
    const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 };
    const text = [
      line({ type: "user", message: { role: "user", content: "hi" } }),
      line({ type: "assistant", message: { id: "m1", model: "claude-a", usage } }),
      line({ type: "assistant", message: { id: "m1", model: "claude-a", usage } }),
      line({ type: "assistant", message: { id: "m2", model: "claude-b", usage: { ...usage, output_tokens: 20 } } }),
      line({ type: "assistant", message: { id: "m3", model: "<synthetic>" } }),
      "{half a line",
    ].join("\n");
    expect(claudeFileUsage(text)).toEqual({
      usage: { input: 20, output: 25, cacheRead: 200, cacheWrite: 14, cost: 0 },
      model: "claude-b",
    });
  });

  it("omp: every assistant message's usage and cost are summed", () => {
    const text = [
      JSON.stringify({ type: "session", id: "x" }),
      JSON.stringify({ type: "message", message: { role: "user", content: [] } }),
      JSON.stringify({ type: "message", message: { role: "assistant", model: "m-1", usage: { input: 3, output: 4, cacheRead: 5, cacheWrite: 6, cost: { total: 0.25 } } } }),
      JSON.stringify({ type: "message", message: { role: "assistant", model: "m-2", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } } } }),
    ].join("\n");
    expect(ompFileUsage(text)).toEqual({ usage: { input: 4, output: 5, cacheRead: 5, cacheWrite: 6, cost: 0.75 }, model: "m-2" });
  });

  it("codex: the last cumulative token count, cached input split out, no cost; the model per turn", () => {
    const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: "2026-10-16T12:00:00.000Z", type, payload });
    const tokens = (input: number, cached: number, output: number) =>
      line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 2, output_tokens: output, total_tokens: input + output } } });
    const text = [
      line("session_meta", { id: "a" }),
      line("turn_context", { model: "gpt-a" }),
      tokens(100, 40, 5),
      line("turn_context", { model: "gpt-b" }),
      tokens(300, 200, 9),
      line("event_msg", { type: "token_count", info: null }),
    ].join("\n");
    expect(codexFileUsage(text)).toEqual({ usage: { input: 100, output: 9, cacheRead: 200, cacheWrite: 2, cost: 0 }, model: "gpt-b" });
    expect(codexFileUsage(line("session_meta", { id: "a" }))).toEqual({ model: undefined });
  });

  it("codex history: 0.163's UserMessage items are prompts too, and a prompt written in both shapes counts once", () => {
    const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: "2026-10-16T12:00:00.000Z", type, payload });
    const item = (text: string) => line("event_msg", { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text, text_elements: [] }] } });
    const text = [
      item("first"),
      line("event_msg", { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: "not a prompt" }] } }),
      line("event_msg", { type: "user_message", message: "second" }),
      item("second"),
    ].join("\n");
    expect(codexFileMessages(text).map((m) => [m.role, m.content?.[0]?.text])).toEqual([
      ["user", "first"],
      ["user", "second"],
    ]);
  });

  it("codex history: clean prompts, assistant text, tool calls paired with their outputs", () => {
    const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: "2026-10-16T12:00:00.000Z", type, payload });
    const text = [
      line("response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: "system" }] }),
      line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>…</environment_context>" }] }),
      line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "list files" }] }),
      line("event_msg", { type: "user_message", message: "list files" }),
      line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Listing." }], phase: "commentary" }),
      line("response_item", { type: "custom_tool_call", name: "exec", input: "tools.exec_command({cmd:'ls'})", call_id: "c1" }),
      line("response_item", { type: "reasoning", encrypted_content: "…" }),
      line("response_item", { type: "function_call", name: "wait", arguments: "{\"cell_id\":\"2\"}", call_id: "c2" }),
      line("response_item", { type: "function_call_output", call_id: "c2", output: "waited" }),
      line("response_item", { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "a.txt\n" }, { type: "input_text", text: "b.txt" }] }),
      line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Two files." }], phase: "final_answer" }),
    ].join("\n");
    const messages = codexFileMessages(text);
    expect(messages.filter((m) => m.role === "user").map((m) => m.content?.[0]?.text)).toEqual(["list files"]);
    expect(messages.find((m) => m.role === "assistant" && m.content?.[0]?.type === "toolCall" && m.content[0].name === "wait")?.content?.[0]?.arguments).toEqual({ cell_id: "2" });
    const results = messages.filter((m) => m.role === "toolResult");
    expect(results.map((m) => [m.toolCallId, m.toolName, m.content?.[0]?.text])).toEqual([
      ["c2", "wait", "waited"],
      ["c1", "exec", "a.txt\nb.txt"],
    ]);
    const { entries } = messagesToTranscript(messages);
    expect(entries.map((e) => e.kind).filter((k) => k !== "turn")).toEqual(["user_text", "assistant_text", "tool", "tool", "assistant_text"]);
  });

  it("after an omp turn: absolute usage, model, the armed PR link, and the history", async () => {
    const { native, create, row, events } = make();
    const file = join(dir, "s.jsonl");
    const msg = (m: unknown) => JSON.stringify({ type: "message", message: m });
    const assistant = (text: string, cost: number) =>
      msg({ role: "assistant", model: "m-1", content: [{ type: "text", text }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: cost } } });
    writeFileSync(file, [msg({ role: "user", content: [{ type: "text", text: "see https://github.com/o/r/pull/1" }] }), assistant("ok", 0.5)].join("\n"));
    const s = create("omp", { ompSessionFile: file });
    await native.start(s, { resume: true });
    await native.arm(s.id, "pr");
    writeFileSync(file, [msg({ role: "user", content: [{ type: "text", text: "x" }] }), assistant("ok", 0.5), msg({ role: "user", content: [{ type: "text", text: "open a PR" }] }), assistant("Opened https://github.com/o/r/pull/42, then https://github.com/o/r/pull/43", 0.25)].join("\n"));
    native.ompEvent(s.id, { event: "working" });
    native.ompEvent(s.id, { event: "idle" });
    await vi.waitFor(() => expect(row(s.id).prOpened).toBe(true));
    // The FIRST URL since arming is stored for the merged-PR check.
    expect(row(s.id).prUrl).toBe("https://github.com/o/r/pull/42");
    expect(row(s.id).usage).toEqual({ input: 2, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.75 });
    expect(row(s.id).model).toBe("m-1");
    expect(native.live(s.id)?.status).toBe("in_review");
    const reset = events.find((e) => e.type === "transcript");
    expect(reset?.type === "transcript" && reset.transcript.entries.some((e) => e.kind === "assistant_text" && e.text.includes("pull/42"))).toBe(true);
  });

  // A PR the agent opened itself (`gh pr create` from a skill of the repository): the host is
  // asked for the branch's PRs, and only one on the session's branch marks the session.
  describe("a PR opened without «Створити ПР»", () => {
    const prCreate = (url: string) =>
      [
        { type: "assistant", uuid: "a1", session_id: "x", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "gh pr create --base dev" } }] } },
        { type: "user", uuid: "u1", session_id: "x", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: url }] } },
      ] as never;
    const pull = (over: Partial<HostPull>): HostPull => ({
      number: 413,
      url: "https://github.com/o/r/pull/413",
      state: "open",
      title: "PLAT-369",
      headSha: "abc",
      headBranch: "b",
      base: "dev",
      createdAt: new Date(Date.now() + 60_000).toISOString(),
      ...over,
    });
    function withHost(pulls: HostPull[]) {
      const m = make();
      const pullsByBranch = vi.fn(async (_repo: RepoRef, branch: string) => pulls.filter((p) => p.headBranch === branch));
      const host = { pullsByBranch } as unknown as GitHost;
      m.native.usePrLookup(async () => ({ host, remote: { provider: "github", host: "github.com", path: "o/r" } }));
      return { ...m, pullsByBranch };
    }

    it("a PR on the session's branch: `prOpened`, its URL, and `in_review`", async () => {
      const { native, create, row, pullsByBranch } = withHost([pull({ number: 412, url: "https://github.com/o/r/pull/412", createdAt: "2000-01-01T00:00:00Z" }), pull({})]);
      const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555" });
      native.readClaudeHistory = async () => prCreate("https://github.com/o/r/pull/413");
      await native.start(s, { resume: true });
      expect(native.live(s.id)?.status).toBe("done");
      await native.readTurn(s.id);
      expect(pullsByBranch).toHaveBeenCalledWith(expect.anything(), "b", "all");
      // #412 is a reused branch name's PR from before the session.
      expect(row(s.id)).toMatchObject({ prOpened: true, prUrl: "https://github.com/o/r/pull/413" });
      expect(row(s.id).prOpenedAt).toBeDefined();
      expect(native.live(s.id)?.status).toBe("in_review");
    });

    it("a URL of another branch's PR changes nothing", async () => {
      const { native, create, row } = withHost([pull({ number: 9, url: "https://github.com/o/r/pull/9", headBranch: "other" })]);
      const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555" });
      native.readClaudeHistory = async () => prCreate("please follow https://github.com/o/r/pull/9");
      await native.start(s, { resume: true });
      await native.readTurn(s.id);
      expect(row(s.id).prOpened).toBe(false);
      expect(native.live(s.id)?.status).toBe("done");
    });

    it("a PR of the branch closed unmerged is not the session's", async () => {
      const { native, create, row } = withHost([pull({ state: "closed" })]);
      const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555" });
      await native.start(s, { resume: true });
      await native.readTurn(s.id);
      expect(row(s.id).prOpened).toBe(false);
    });

    it("a host failure is no PR, and the turn's history still goes out", async () => {
      const { native, create, row, events } = make();
      native.usePrLookup(async () => ({ host: { pullsByBranch: async () => Promise.reject(new TypeError("offline")) } as unknown as GitHost, remote: { provider: "github", host: "github.com", path: "o/r" } }));
      const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555" });
      await native.start(s, { resume: true });
      await native.readTurn(s.id);
      expect(row(s.id).prOpened).toBe(false);
      expect(events.some((e) => e.type === "transcript")).toBe(true);
    });
  });

  it("a PR link already in the conversation before arming does not count", async () => {
    const { native, create, row } = make();
    const file = join(dir, "s.jsonl");
    writeFileSync(file, JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "see https://github.com/o/r/pull/1" }] } }));
    const s = create("omp", { ompSessionFile: file });
    await native.start(s, { resume: true });
    await native.arm(s.id, "pr");
    native.ompEvent(s.id, { event: "idle" });
    await native.readTurn(s.id);
    expect(row(s.id).prOpened).toBe(false);
  });
});

describe("api start", () => {
  it("native rows left active become `stopped`; settled and managed rows are untouched", () => {
    const { native, registry, create } = make();
    const thinking = create("omp", { status: "thinking" });
    const waiting = create("claude-code", { status: "waiting_input" });
    const done = create("omp", { status: "done" });
    const managed = registry.createSession({ projectId: "p1", name: "m", task: "t", worktreePath: dir, branch: "m", status: "thinking" });
    native.onModuleInit();
    const status = (id: string) => registry.listSessions().find((s) => s.id === id)?.status;
    expect(status(thinking.id)).toBe("stopped");
    expect(status(waiting.id)).toBe("stopped");
    expect(status(done.id)).toBe("done");
    expect(status(managed.id)).toBe("thinking");
  });

  // A session waiting for an agent slot is the supervisor's to re-enqueue: it keeps `queued`.
  it("a native row holding a pending prompt is left for the slot queue", () => {
    const { native, registry, create } = make();
    const parked = create("claude-code", { status: "queued" });
    registry.setPendingPrompt(parked.id, "build it", 1);
    native.onModuleInit();
    expect(registry.listSessions().find((s) => s.id === parked.id)?.status).toBe("queued");
  });

  // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md,
  // decision 3): the supervisor continues the turn of a row that is marked.
  it("a row a crash caught mid-turn is marked for the continue; one at rest is not", () => {
    const { native, create, row } = make();
    const thinking = create("omp", { status: "thinking" });
    const done = create("omp", { status: "done" });
    native.onModuleInit();
    expect(row(thinking.id).turnOpenAt).toBeDefined();
    expect(row(done.id).turnOpenAt).toBeUndefined();
  });

  it("a quit marks the harness it caught mid-turn, not one idle at its input box", async () => {
    const { native, create, row } = make();
    const busy = create("claude-code");
    const idle = create("claude-code");
    await native.start(busy, { prompt: "fix the bug", resume: false });
    await native.start(idle, { resume: false });
    native.onModuleDestroy();
    expect(row(busy.id).status).toBe("stopped");
    expect(row(busy.id).turnOpenAt).toBeDefined();
    expect(row(idle.id).status).toBe("stopped");
    expect(row(idle.id).turnOpenAt).toBeUndefined();
  });

  it("a quit leaves a session at rest on review on review", async () => {
    const { native, create, row, registry } = make();
    const s = create("claude-code");
    registry.updateSession(s.id, { prOpened: true });
    await native.start(s, { resume: false });
    expect(native.live(s.id)?.status).toBe("in_review");
    native.onModuleDestroy();
    expect(row(s.id).status).toBe("in_review");
  });
});

describe("claude history", () => {
  // A row whose worktree is gone has nothing under its cwd; without `dir` the SDK searches
  // every project, so its history still shows.
  it("reads again without the cwd when the cwd holds no history", async () => {
    const { native, create } = make();
    const s = create("claude-code", { ompSessionId: "11111111-2222-3333-4444-555555555555" });
    const asked: unknown[] = [];
    native.readClaudeHistory = async (_id, options) => {
      asked.push(options);
      if (options?.dir) return [];
      return [
        { type: "assistant", uuid: "u1", session_id: "x", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "found it" }] } },
      ] as never;
    };
    const { entries } = await native.transcript(s);
    expect(asked).toEqual([{ dir }, undefined]);
    expect(entries).toContainEqual(expect.objectContaining({ kind: "assistant_text", text: "found it" }));
  });
});
