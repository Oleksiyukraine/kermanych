import "reflect-metadata";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { io, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { TerminalAttachReply, TerminalInfo, TerminalOpenReply } from "@kermanych/core";
import { AuthService } from "../src/auth/auth.service";
import { RegistryService } from "../src/registry/registry.service";
import { TerminalService } from "../src/terminal/terminal.service";
import { TerminalGateway } from "../src/ws/terminal.gateway";

// esbuild (vitest's transformer) emits no design:paramtypes, so declare the gateway's
// constructor deps by hand for Nest to inject the instances below.
Reflect.defineMetadata("design:paramtypes", [TerminalService, AuthService], TerminalGateway);

const TOKEN = "local-session-token";

describe("the /terminal namespace", () => {
  let app: INestApplication;
  let base: string;
  let checkout: string;
  let service: TerminalService;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    // A plain POSIX login shell: the operator's own profile has no business in a test.
    vi.stubEnv("SHELL", "/bin/sh");
    // realpath: macOS tmpdir is a symlink (/var → /private/var) and the shell reports the
    // resolved directory.
    checkout = realpathSync(mkdtempSync(join(tmpdir(), "terminal-")));
    const registry = new RegistryService(":memory:");
    registry.upsertProject({ id: "bound", name: "Bound", localRepoPath: checkout });
    registry.upsertProject({ id: "unbound", name: "Unbound" });
    registry.upsertProject({ id: "gone", name: "Gone", localRepoPath: join(checkout, "missing") });
    registry.setAuthSession({ userId: "u-1", accessToken: TOKEN });
    service = new TerminalService(registry);

    @Module({
      providers: [
        TerminalGateway,
        { provide: TerminalService, useValue: service },
        { provide: AuthService, useValue: new AuthService(registry) },
      ],
    })
    class TerminalModule {}

    app = await NestFactory.create(TerminalModule, { logger: false });
    await app.listen(0, "127.0.0.1");
    const addr = app.getHttpServer().address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterEach(() => {
    for (const s of sockets.splice(0)) s.disconnect();
  });

  afterAll(async () => {
    await app?.close();
    rmSync(checkout, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function socket(token: string | undefined, origin?: string): Socket {
    const s = io(`${base}/terminal`, {
      auth: token === undefined ? {} : { token },
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      ...(origin ? { extraHeaders: { origin } } : {}),
    });
    sockets.push(s);
    return s;
  }

  function connected(s: Socket): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    s.once("connect", () => resolve());
    s.once("connect_error", reject);
    return promise;
  }

  function ask<T>(s: Socket, event: string, body?: unknown): Promise<T> {
    return s.timeout(5000).emitWithAck(event, body) as Promise<T>;
  }

  // Resolves with everything a terminal printed once `marker` has appeared in it.
  function output(s: Socket, id: string, marker: string): Promise<string> {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    let seen = "";
    const timer = setTimeout(() => reject(new Error(`no «${marker}» in: ${JSON.stringify(seen)}`)), 10_000);
    s.on("data", (m: { id: string; data: string }) => {
      if (m.id !== id) return;
      seen += m.data;
      if (seen.includes(marker)) {
        clearTimeout(timer);
        resolve(seen);
      }
    });
    return promise;
  }

  async function openTerminal(s: Socket, projectId = "bound"): Promise<TerminalInfo> {
    const reply = await ask<TerminalOpenReply>(s, "open", { projectId, cols: 100, rows: 30 });
    if ("error" in reply) throw new Error(reply.message);
    return reply.terminal;
  }

  it("refuses a handshake without the local session's bearer", async () => {
    await expect(connected(socket(undefined))).rejects.toThrow("unauthorized");
    await expect(connected(socket("someone-elses-token"))).rejects.toThrow("unauthorized");
  });

  it("in a preview api admits only the preview's own page", async () => {
    vi.stubEnv("KERMANYCH_PREVIEW", "1");
    vi.stubEnv("KERMANYCH_PREVIEW_WEB_PORT", "5999");
    try {
      await connected(socket(undefined, "http://localhost:5999"));
      await expect(connected(socket(undefined, "http://evil.example"))).rejects.toThrow("unauthorized");
      await expect(connected(socket(TOKEN))).rejects.toThrow("unauthorized");
    } finally {
      // Not unstubAllEnvs: SHELL stays stubbed for the whole file.
      delete process.env.KERMANYCH_PREVIEW;
      delete process.env.KERMANYCH_PREVIEW_WEB_PORT;
    }
  });

  it("starts the shell in the project's checkout and streams it to the attached socket", async () => {
    const s = socket(TOKEN);
    await connected(s);
    const t = await openTerminal(s);
    expect(t).toMatchObject({ projectId: "bound", cwd: checkout, shell: "sh" });

    const attached = await ask<TerminalAttachReply>(s, "attach", { id: t.id });
    expect("terminal" in attached && attached.terminal.id).toBe(t.id);
    const seen = output(s, t.id, `CWD=${checkout}`);
    s.emit("input", { id: t.id, data: 'printf "CWD=%s\\n" "$(pwd -P)"\r' });
    await seen;
    const exited = new Promise((resolve) => s.once("exit", resolve));
    s.emit("kill", { id: t.id });
    await exited;
  });

  it("says which terminal a window shows and when it last had input or output", async () => {
    const s = socket(TOKEN);
    await connected(s);
    const t = await openTerminal(s);
    expect(service.viewed(t.id)).toBe(false);
    await ask(s, "attach", { id: t.id });
    expect(service.viewed(t.id)).toBe(true);

    const before = service.lastActivity(t.id)!;
    const seen = output(s, t.id, "ACTIVE-42");
    s.emit("input", { id: t.id, data: "sleep 0.05; echo ACTIVE-$((40+2))\r" });
    await seen;
    expect(service.lastActivity(t.id)).toBeGreaterThan(before);

    // A window that is gone shows nothing, though it never said `detach`.
    s.disconnect();
    await vi.waitFor(() => expect(service.viewed(t.id)).toBe(false));
    service.kill(t.id);
    await vi.waitFor(() => expect(service.lastActivity(t.id)).toBeUndefined());
  });

  it("keeps the shell across sockets: a new socket gets the replay, a bystander no stream", async () => {
    const first = socket(TOKEN);
    await connected(first);
    const t = await openTerminal(first);
    await ask(first, "attach", { id: t.id });
    const printed = output(first, t.id, "SURVIVED-42");
    first.emit("input", { id: t.id, data: "echo SURVIVED-$((40+2))\r" });
    await printed;
    first.disconnect();

    const second = socket(TOKEN);
    const bystander = socket(TOKEN);
    await Promise.all([connected(second), connected(bystander)]);
    expect((await ask<TerminalInfo[]>(second, "list")).map((x) => x.id)).toContain(t.id);

    const reply = await ask<TerminalAttachReply>(second, "attach", { id: t.id });
    expect("replay" in reply && reply.replay).toContain("SURVIVED-42");

    const leaked: string[] = [];
    bystander.on("data", (m: { data: string }) => leaked.push(m.data));
    const live = output(second, t.id, "LIVE-7");
    second.emit("input", { id: t.id, data: "echo LIVE-$((3+4))\r" });
    await live;
    expect(leaked).toEqual([]);

    // Kill reaches every socket as `exit`, attached or not, and the terminal leaves the list.
    const exited = new Promise<{ id: string }>((resolve) => bystander.once("exit", resolve));
    second.emit("kill", { id: t.id });
    expect((await exited).id).toBe(t.id);
    expect((await ask<TerminalInfo[]>(second, "list")).map((x) => x.id)).not.toContain(t.id);
  });

  // A TUI (omp, claude) redraws in place far more than it scrolls: megabytes of output for
  // a screenful of text. What scrolled up before the redraws must come back on a re-attach.
  it("repaints a re-attaching view with the history from before a long in-place redraw", async () => {
    const first = socket(TOKEN);
    await connected(first);
    const t = await openTerminal(first);
    await ask(first, "attach", { id: t.id });
    const drawn = output(first, t.id, "DRAWN-5");
    first.emit("input", {
      id: t.id,
      // A frame narrower than the 100 columns, so it never wraps and the screen never scrolls.
      data: "echo HISTORY-$((40+1)); i=0; while [ $i -lt 6000 ]; do printf '\\r\\033[2Kframe %090d' $i; i=$((i+1)); done; echo; echo DRAWN-$((2+3))\r",
    });
    // Precondition: far past what a bounded raw tail of the output would hold.
    expect((await drawn).length).toBeGreaterThan(512 * 1024);

    const second = socket(TOKEN);
    await connected(second);
    const reply = await ask<TerminalAttachReply>(second, "attach", { id: t.id });
    expect("replay" in reply && reply.replay).toContain("HISTORY-41");
    expect("replay" in reply && reply.replay).toContain("DRAWN-5");

    const exited = new Promise((resolve) => second.once("exit", resolve));
    second.emit("kill", { id: t.id });
    await exited;
  });

  it("re-arms a TUI's SGR mouse reporting in the replay, not just its tracking", async () => {
    const first = socket(TOKEN);
    await connected(first);
    const t = await openTerminal(first);
    await ask(first, "attach", { id: t.id });
    const armed = output(first, t.id, "ARMED-9");
    // What claude's TUI asks for: button + drag tracking, reported in SGR encoding.
    first.emit("input", { id: t.id, data: "printf '\\033[?1002h\\033[?1006h'; echo ARMED-$((4+5))\r" });
    await armed;

    const second = socket(TOKEN);
    await connected(second);
    const reply = await ask<TerminalAttachReply>(second, "attach", { id: t.id });
    expect("replay" in reply && reply.replay).toContain("\x1b[?1002h");
    expect("replay" in reply && reply.replay).toContain("\x1b[?1006h");

    const exited = new Promise((resolve) => second.once("exit", resolve));
    second.emit("kill", { id: t.id });
    await exited;
  });

  it("the shell exiting on its own ends the terminal", async () => {
    const s = socket(TOKEN);
    await connected(s);
    const t = await openTerminal(s);
    await ask(s, "attach", { id: t.id });
    const exited = new Promise<{ id: string; exitCode: number }>((resolve) => s.once("exit", resolve));
    s.emit("input", { id: t.id, data: "exit 3\r" });
    expect(await exited).toEqual({ id: t.id, exitCode: 3 });
    expect(await ask(s, "attach", { id: t.id })).toMatchObject({ error: "terminal_not_found" });
  });

  it("refuses an unbound project, a checkout gone from disk and an unknown project", async () => {
    const s = socket(TOKEN);
    await connected(s);
    expect(await ask(s, "open", { projectId: "unbound", cols: 80, rows: 24 })).toMatchObject({ error: "project_not_bound" });
    expect(await ask(s, "open", { projectId: "gone", cols: 80, rows: 24 })).toMatchObject({ error: "cwd_missing" });
    expect(await ask(s, "open", { projectId: "nope", cols: 80, rows: 24 })).toMatchObject({ error: "project_not_found" });
    expect(service.list()).toEqual([]);
  });

  it("runs a native session's program through the login shell with its argv intact", async () => {
    const { promise, resolve } = Promise.withResolvers<{ out: string; exitCode: number }>();
    let out = "";
    let id = "";
    const sub = service.events$.subscribe((e) => {
      if (e.type === "data" && e.id === id) out += e.data;
      if (e.type === "exit" && e.id === id) resolve({ out, exitCode: e.exitCode });
    });
    const info = service.openSession({
      sessionId: "s-1",
      projectId: "bound",
      cwd: checkout,
      file: "/usr/bin/printf",
      args: ["<%s>|<%s>|<%s>\\n", "two words", `say "hi" it's $HOME`, "-- --flag"],
      env: { KERMANYCH_NATIVE_URL: "http://127.0.0.1:1/api/native/s-1" },
    });
    id = info.id;
    expect(info).toMatchObject({ sessionId: "s-1", projectId: "bound", cwd: checkout, shell: "printf" });
    const { out: printed, exitCode } = await promise;
    sub.unsubscribe();
    expect(exitCode).toBe(0);
    expect(printed).toContain(`<two words>|<say "hi" it's $HOME>|<-- --flag>`);
    expect(service.list().some((t) => t.id === info.id)).toBe(false);
  });
});
