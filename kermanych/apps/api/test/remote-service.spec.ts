// «Пульт»'s lifecycle, push rule and keep-awake holder (docs/specs/2026-11-24-mobile-remote-control.md,
// decisions 4, 6, 9): RemoteService over an in-memory registry, a fake supervisor and a fake
// Tailscale CLI. The remote server really listens (on 127.0.0.1, port 0); nothing reaches a
// tailnet or a push service.
import { Subject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrLoopState, RemotePushSubscription, RemoteState, ServerEvent, Session } from "@kermanych/core";
import type { RunResult } from "../src/device/device-proc";
import { ToolError } from "../src/device/device-proc";
import { setKeepAwake } from "../src/minion/keep-awake";
import { RegistryService } from "../src/registry/registry.service";
import { operatorAway, presence, setPresence } from "../src/remote/presence";
import { RemoteService } from "../src/remote/remote.service";
import { Tailscale, type TailscaleHost } from "../src/remote/tailscale";

const CLI = "/usr/local/bin/tailscale";
const STATUS = JSON.stringify({
  BackendState: "Running",
  Self: { DNSName: "mac.tail1234.ts.net.", UserID: 1 },
  CertDomains: ["mac.tail1234.ts.net"],
  User: { "1": { LoginName: "operator@example.com" } },
});

function session(over: Partial<Session> & { id: string }): Session {
  return {
    projectId: "p1",
    name: over.id,
    task: "",
    worktreePath: "/secret",
    branch: "b",
    worktree: true,
    kind: "agent",
    status: "thinking",
    createdAt: "2026-11-24T09:00:00.000Z",
    lastActivityAt: "2026-11-24T10:00:00.000Z",
    ...over,
  } as Session;
}

type Answer = string | Error | undefined;

function make(opts: { answer?: (line: string) => Answer; cli?: boolean; platform?: NodeJS.Platform } = {}) {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "Shop", localRepoPath: "/tmp/kmq-remote-p1" });
  const events$ = new Subject<ServerEvent>();
  const published: RemoteState[] = [];
  const rows = { current: [] as Session[] };
  const supervisor = {
    events$,
    mergedSessions: () => rows.current,
    activeSessions: () => rows.current,
    mergedSession: (id: string) => rows.current.find((s) => s.id === id),
    publish: (e: ServerEvent) => void (e.type === "remote_update" && published.push(e.state)),
    sessionTranscript: async () => [],
    sendMessage: async () => {},
    answerUi: () => {},
    stopSession: async () => {},
  };
  const auth = { current: () => ({ userId: "u-1", accessToken: "t" }), onClear: () => {} };
  const calls: string[] = [];
  const answer =
    opts.answer ??
    ((line: string): Answer => {
      if (line === `${CLI} status --json`) return STATUS;
      if (line === `${CLI} serve status --json`) return "{}";
      if (line.startsWith(`${CLI} serve `)) return "";
      return undefined;
    });
  const runner = async (cmd: string, args: string[]): Promise<RunResult> => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const a = answer(line);
    if (a instanceof Error) throw a;
    return { code: a === undefined ? 1 : 0, stdout: Buffer.from(a ?? ""), stderr: "" };
  };
  const host: TailscaleHost = {
    platform: opts.platform ?? "darwin",
    path: "/usr/local/bin",
    executable: (f) => opts.cli !== false && f === CLI,
    user: () => ({ username: "alice", uid: 1000 }),
  };
  const pushes: { endpoint: string; payload: unknown; ttl?: number; urgency?: string }[] = [];
  const sendPush = async (sub: RemotePushSubscription, payload: string, o: { TTL?: number; urgency?: string }) => {
    pushes.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), ttl: o.TTL, urgency: o.urgency });
    if (sub.endpoint.includes("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
  };
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return "Tailscale відповів вікном замість стану.";
  };
  const service = new RemoteService(registry, supervisor as never, auth as never, { tailscale: new Tailscale(runner, host), sendPush, ask, clientDir: null });
  services.push(service);
  return { registry, events$, published, rows, calls, pushes, prompts, service };
}

const services: RemoteService[] = [];

afterEach(async () => {
  for (const s of services.splice(0)) await s.onModuleDestroy();
  setPresence(undefined);
  setKeepAwake(undefined);
  delete process.env.KERMANYCH_PREVIEW;
});

const tick = () => new Promise((r) => setTimeout(r, 0));

async function turnOn(t: ReturnType<typeof make>): Promise<RemoteState> {
  t.registry.setRemoteSettings({ ...t.registry.getRemoteSettings(), enabled: true });
  t.service.onModuleInit();
  await t.service.settled();
  return t.service.state();
}

describe("the lifecycle (decision 6)", () => {
  it("is off by default and still shows the checks", async () => {
    const t = make();
    t.service.onModuleInit();
    await t.service.settled();
    const s = t.service.state();
    expect(s).toMatchObject({ enabled: false, phase: "off", tailscale: { installed: true, running: true, https: true, operator: true, dnsName: "mac.tail1234.ts.net" } });
    expect(t.calls.some((c) => c.includes(" serve --"))).toBe(false);
    // VAPID keys are made once.
    const keys = t.registry.getRemoteSettings().vapidPublic;
    expect(keys).toBeTruthy();
    t.service.onModuleInit();
    expect(t.registry.getRemoteSettings().vapidPublic).toBe(keys);
  });

  it("turns on: serve on our own port to the remote server, then off: the rule removed, the phones kept", async () => {
    const t = make();
    t.registry.addRemoteDevice("phone", "hash");
    const on = await turnOn(t);
    expect(on.phase).toBe("on");
    expect(on.url).toBe("https://mac.tail1234.ts.net:8443");
    const serveOn = t.calls.find((c) => c.startsWith(`${CLI} serve --bg`))!;
    expect(serveOn).toMatch(/^\/usr\/local\/bin\/tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:(\d+)$/);
    const localPort = Number(/:(\d+)$/.exec(serveOn)![1]);
    expect(t.registry.getRemoteSettings().httpsPort).toBe(8443);
    // The remote server answers (no client built here: the 503 that says how to build it).
    expect((await fetch(`http://127.0.0.1:${localPort}/`)).status).toBe(503);
    expect(t.published.some((s) => s.phase === "on")).toBe(true);

    const off = await t.service.setEnabled(false);
    expect(off).toMatchObject({ enabled: false, phase: "off" });
    expect(off.url).toBeUndefined();
    expect(t.calls.at(-1)).toBe(`${CLI} serve --https=8443 off`);
    expect(off.devices).toHaveLength(1);
    await expect(fetch(`http://127.0.0.1:${localPort}/`)).rejects.toThrow();
  });

  it("answers `starting` at once when turned on", async () => {
    const t = make();
    const s = await t.service.setEnabled(true);
    expect(s).toMatchObject({ enabled: true, phase: "starting" });
    await t.service.settled();
    expect(t.service.state().phase).toBe("on");
  });

  it("keeps the stored port, and skips the operator's own rules", async () => {
    const t = make({
      answer: (line) => {
        if (line === `${CLI} status --json`) return STATUS;
        if (line === `${CLI} serve status --json`)
          return JSON.stringify({ TCP: { "8443": { HTTPS: true } }, Web: { "mac.tail1234.ts.net:8443": { Handlers: { "/": { Proxy: "http://localhost:3000" } } } } });
        return line.startsWith(`${CLI} serve `) ? "" : undefined;
      },
    });
    expect((await turnOn(t)).url).toBe("https://mac.tail1234.ts.net:8444");
  });

  it("is blocked, serving nothing, while a prerequisite is missing", async () => {
    const missing = make({ cli: false });
    expect(await turnOn(missing)).toMatchObject({ phase: "blocked", tailscale: { installed: false } });
    const noHttps = make({ answer: (line) => (line.endsWith("status --json") ? JSON.stringify({ ...JSON.parse(STATUS), CertDomains: null }) : undefined) });
    expect(await turnOn(noHttps)).toMatchObject({ phase: "blocked", tailscale: { installed: true, running: true, https: false } });
    for (const t of [missing, noHttps]) expect(t.calls.some((c) => c.includes(" serve --"))).toBe(false);
  });

  it("is blocked on Linux until the user is the Tailscale operator", async () => {
    const t = make({ platform: "linux", answer: (line) => (line.endsWith("status --json") ? STATUS : line.endsWith("debug prefs") ? JSON.stringify({ OperatorUser: "bob" }) : undefined) });
    expect(await turnOn(t)).toMatchObject({ phase: "blocked", platform: "linux", tailscale: { operator: false } });
  });

  it("reports serve's failure as the error, with nothing left running", async () => {
    const consent = new ToolError("tailscale serve did not finish in 20 s", null, "", "To enable, visit:\n https://login.tailscale.com/f/serve?node=x\n");
    const t = make({
      answer: (line) => (line.endsWith("status --json") ? STATUS : line.endsWith("serve status --json") ? "{}" : line.includes("serve --bg") ? consent : undefined),
    });
    const s = await turnOn(t);
    expect(s.phase).toBe("error");
    expect(s.error).toContain("https://login.tailscale.com/f/serve?node=x");
    expect(s).toMatchObject({ errorCode: "remote_serve_consent", errorParams: { url: "https://login.tailscale.com/f/serve?node=x" } });
    await expect(t.service.createPairing()).rejects.toMatchObject({ code: "remote_not_running" });
  });

  it("removes a leftover rule of ours at start while off, never the operator's", async () => {
    const leftover = (target: string) =>
      make({
        answer: (line) => {
          if (line.endsWith("status --json") && !line.includes("serve")) return STATUS;
          if (line.endsWith("serve status --json")) return JSON.stringify({ TCP: { "8444": { HTTPS: true } }, Web: { "mac:8444": { Handlers: { "/": { Proxy: target } } } } });
          return line.includes(" serve ") ? "" : undefined;
        },
      });
    const ours = leftover("http://127.0.0.1:61000");
    ours.registry.setRemoteSettings({ enabled: false, httpsPort: 8444 });
    ours.service.onModuleInit();
    await ours.service.settled();
    expect(ours.calls).toContain(`${CLI} serve --https=8444 off`);

    const theirs = leftover("http://localhost:3000");
    theirs.registry.setRemoteSettings({ enabled: false, httpsPort: 8444 });
    theirs.service.onModuleInit();
    await theirs.service.settled();
    expect(theirs.calls.some((c) => c.endsWith(" off"))).toBe(false);
  });

  it("never touches the Tailscale config in a preview api", async () => {
    process.env.KERMANYCH_PREVIEW = "1";
    const t = make();
    const s = await turnOn(t);
    expect(s.phase).toBe("blocked");
    expect(s.error).toContain("попередній перегляд");
    expect(s.errorCode).toBe("remote_preview_blocked");
    expect(t.calls.some((c) => c.includes(" serve --") || c.includes(" set "))).toBe(false);
    await expect(t.service.setOperator()).rejects.toMatchObject({ code: "remote_preview_blocked" });
  });
});

describe("the AI hint (docs/specs/2026-12-14-remote-ai-hint.md)", () => {
  it("rechecks first, gives the model the CLI's own words, and no login or tailnet name", async () => {
    let status = STATUS;
    const t = make({
      answer: (line) => {
        if (line === `${CLI} status --json`) return status;
        if (line === `${CLI} serve status --json`) return "{}";
        return undefined;
      },
    });
    t.service.onModuleInit();
    await t.service.settled();
    const ready = await t.service.hint("en");
    expect(ready.state.tailscale).toMatchObject({ running: true, login: "operator@example.com", dnsName: "mac.tail1234.ts.net" });
    expect(t.prompts[0]).toContain("Write in English");
    expect(t.prompts[0]).not.toMatch(/operator@example\.com|tail1234/);

    // Since then the CLI started answering with the GUI's words: the hint sees it, not the old state.
    status = "The Tailscale GUI failed to start: Cannot run Tailscale GUI. Another instance is already running.";
    const hint = await t.service.hint("uk");
    expect(hint.text).toBe("Tailscale відповів вікном замість стану.");
    expect(hint.state.tailscale).toMatchObject({ installed: true, running: false });
    expect(t.prompts[1]).toContain("Cannot run Tailscale GUI");
    expect(t.prompts[1]).toContain("Write in Ukrainian");
  });
});

describe("pairing and devices", () => {
  it("makes a pairing only while on: the link, its QR and the six digits", async () => {
    const t = make();
    await expect(t.service.createPairing()).rejects.toThrow();
    await turnOn(t);
    const p = await t.service.createPairing();
    expect(p.link).toMatch(/^https:\/\/mac\.tail1234\.ts\.net:8443\/#pair=[A-Za-z0-9_-]{43}$/);
    expect(p.short).toMatch(/^\d{6}$/);
    expect(p.qrSvg).toContain("<svg");
    expect(Date.parse(p.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("disconnects a phone", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    expect(() => t.service.removeDevice("nope")).toThrow("device not found");
    expect(t.service.removeDevice(d.id).devices).toEqual([]);
    expect(t.published.at(-1)?.devices).toEqual([]);
  });
});

describe("presence", () => {
  it("counts unknown, a missing probe and a failing probe as away", () => {
    expect(presence()).toBe("unknown");
    expect(operatorAway()).toBe(true);
    setPresence(() => "unknown");
    expect(operatorAway()).toBe(true);
    setPresence(() => {
      throw new Error("no powerMonitor");
    });
    expect(presence()).toBe("unknown");
    setPresence(() => "present");
    expect(operatorAway()).toBe(false);
  });
});

describe("push (decision 4)", () => {
  const sub = (endpoint: string) => ({ endpoint, expirationTime: null, keys: { p256dh: "p", auth: "a" } });

  it("pushes a stalled turn once, a «Тестування» run's too, which the phone does not list", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    t.rows.current = [session({ id: "a" }), session({ id: "run", kind: "review", tester: true, testRun: "r1" }), session({ id: "chat", kind: "chat" })];
    await turnOn(t);
    setPresence(() => "away");
    const update = (id: string, over: Partial<Session> = {}) => {
      const s = { ...t.rows.current.find((x) => x.id === id)!, ...over };
      t.rows.current = t.rows.current.map((x) => (x.id === id ? s : x));
      t.events$.next({ type: "session_update", session: s });
    };
    update("a", { stalled: true });
    update("a", { stalled: true, contextPercent: 12 });
    expect(t.pushes.map((p) => p.payload)).toEqual([{ sessionId: "a", project: "Shop", title: "a", kind: "stalled" }]);
    // The turn moved, then hung again.
    update("a", { stalled: undefined });
    update("a", { stalled: true });
    expect(t.pushes).toHaveLength(2);
    update("run", { stalled: true });
    update("chat", { stalled: true });
    expect(t.pushes.map((p) => p.payload).slice(2)).toEqual([{ sessionId: "run", project: "Shop", title: "run", kind: "stalled", unlisted: true }]);
  });

  it("pushes a question or a failure of a listed session only while the operator is away", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    t.rows.current = [session({ id: "a" }), session({ id: "chat", kind: "chat" })];
    await turnOn(t);

    setPresence(() => "away");
    const asks = session({ id: "a", status: "waiting_input" });
    t.rows.current = [asks, t.rows.current[1]!];
    t.events$.next({ type: "session_update", session: asks });
    expect(t.pushes).toEqual([{ endpoint: "https://push.example/1", payload: { sessionId: "a", project: "Shop", title: "a", kind: "input" }, ttl: 3600, urgency: "high" }]);
    // The same status again is no transition.
    t.events$.next({ type: "session_update", session: asks });
    expect(t.pushes).toHaveLength(1);

    // At the computer: silence.
    setPresence(() => "present");
    const fails = session({ id: "a", status: "error" });
    t.rows.current = [fails, t.rows.current[1]!];
    t.events$.next({ type: "session_update", session: fails });
    expect(t.pushes).toHaveLength(1);

    // Unknown presence counts as away.
    setPresence(() => "unknown");
    const again = session({ id: "a", status: "conflict" });
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "thinking" }) });
    t.events$.next({ type: "session_update", session: again });
    expect(t.pushes.at(-1)?.payload).toMatchObject({ kind: "error" });

    // A chat is not listed: no push for it.
    const n = t.pushes.length;
    t.events$.next({ type: "session_update", session: session({ id: "chat", kind: "chat", status: "waiting_input" }) });
    expect(t.pushes).toHaveLength(n);
    // An error of the model's provider ended the turn: a failure, though the session rests at `stopped`.
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "thinking" }) });
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "stopped", restartHold: "failed" }) });
    expect(t.pushes).toHaveLength(n + 1);
    expect(t.pushes.at(-1)?.payload).toMatchObject({ sessionId: "a", kind: "error" });
    // The operator's own stop is none.
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "thinking" }) });
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "stopped" }) });
    expect(t.pushes).toHaveLength(n + 1);
    // Settling out of a failure is no turn the agent ended.
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "conflict" }) });
    const failures = t.pushes.length;
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "done" }) });
    expect(t.pushes).toHaveLength(failures);
  });

  it("pushes a turn the agent ended without ask in a session the operator drives, never for unattended runs", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    const unattended = [session({ id: "minion", minion: true }), session({ id: "schedule", schedule: { id: "s1", name: "Аналіз" } }), session({ id: "tester", kind: "review", tester: true })];
    t.rows.current = [session({ id: "a" }), session({ id: "pr", status: "tool", prOpened: true }), ...unattended];
    await turnOn(t);
    setPresence(() => "away");

    const settled = (s: Session) => {
      const next = { ...s, status: s.prOpened ? ("in_review" as const) : ("done" as const) };
      t.rows.current = t.rows.current.map((r) => (r.id === s.id ? next : r));
      t.events$.next({ type: "session_update", session: next });
    };
    settled(t.rows.current[0]!);
    expect(t.pushes.map((p) => p.payload)).toEqual([{ sessionId: "a", project: "Shop", title: "a", kind: "turn" }]);
    // A turn that settles on «На ревʼю» (the branch has a PR) is a turn as well.
    settled(t.rows.current[1]!);
    expect(t.pushes.at(-1)?.payload).toMatchObject({ sessionId: "pr", kind: "turn" });
    // One that ended on a question in plain text says that the agent waits for an answer.
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "thinking" }) });
    settled(session({ id: "a", awaitingReply: { text: "Підтверджуєте?", since: "2026-12-29T10:00:00.000Z" } }));
    expect(t.pushes.at(-1)?.payload).toEqual({ sessionId: "a", project: "Shop", title: "a", kind: "input" });

    const n = t.pushes.length;
    for (const s of unattended) settled(s);
    expect(t.pushes).toHaveLength(n);
  });

  it("pushes the turn once Kermanych could not start the PR its agent asked for", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    t.rows.current = [session({ id: "a" })];
    await turnOn(t);
    setPresence(() => "away");
    const settled = (over: Partial<Session>) => {
      t.rows.current = [session({ id: "a", status: "done", ...over })];
      t.events$.next({ type: "session_update", session: t.rows.current[0]! });
    };
    settled({ prPending: true });
    settled({});
    expect(t.pushes).toEqual([]);
    const notice = { text: "x", code: "check_pr_ask_failed" as const, params: { reason: "r" } };
    t.events$.next({ type: "pr_ask_failed", sessionId: "a", notice });
    t.events$.next({ type: "pr_ask_failed", sessionId: "not-listed", notice });
    expect(t.pushes.map((p) => p.payload)).toEqual([{ sessionId: "a", project: "Shop", title: "a", kind: "turn" }]);
  });

  // docs/specs/2026-12-31-auto-close-merged-sessions.md
  it("pushes a merged PR, also of a session the merge closed", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    t.rows.current = [session({ id: "a", status: "in_review", minion: true })];
    await turnOn(t);
    setPresence(() => "away");
    t.rows.current = [session({ id: "a", status: "merged", minion: true })];
    t.events$.next({ type: "session_update", session: t.rows.current[0]! });
    const state = { sessionId: "a", pr: { number: 7, url: "u", state: "merged" } } as PrLoopState;
    // A merge the loop only found is no news.
    t.events$.next({ type: "pr_loop_update", sessionId: "a", state });
    expect(t.pushes).toEqual([]);
    t.events$.next({ type: "pr_loop_update", sessionId: "a", state: { ...state, afterMerge: "closed" } });
    t.events$.next({ type: "pr_loop_update", sessionId: "a", state: null });
    expect(t.pushes.map((p) => p.payload)).toEqual([{ sessionId: "a", project: "Shop", title: "a", kind: "merged" }]);
  });

  it("sends nothing while «Пульт» is off", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/1"));
    t.service.onModuleInit();
    await t.service.settled();
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "waiting_input" }) });
    expect(t.pushes).toEqual([]);
  });

  it("clears a subscription the push service no longer knows", async () => {
    const t = make();
    const d = t.registry.addRemoteDevice("phone", "hash");
    t.registry.setRemoteDevicePush(d.id, sub("https://push.example/gone"));
    t.rows.current = [session({ id: "a" })];
    await turnOn(t);
    t.events$.next({ type: "session_update", session: session({ id: "a", status: "waiting_input" }) });
    await tick();
    expect(t.registry.listRemoteDevices()[0]?.push).toBeUndefined();
    expect(t.service.state().devices[0]?.push).toBe(false);
  });
});

describe("keep-awake (decision 9)", () => {
  it("holds `remote` while on and a listed agent works or waits, and lets go when it settles or «Пульт» goes off", async () => {
    const hold = vi.fn();
    setKeepAwake(hold);
    const t = make();
    t.rows.current = [session({ id: "a", status: "thinking" }), session({ id: "chat", kind: "chat", status: "thinking" })];
    await turnOn(t);
    expect(hold).toHaveBeenLastCalledWith(true);

    const done = session({ id: "a", status: "done" });
    t.rows.current = [done, t.rows.current[1]!];
    t.events$.next({ type: "session_update", session: done });
    // The chat works, but a chat is not listed: nothing holds.
    expect(hold).toHaveBeenLastCalledWith(false);

    const asks = session({ id: "a", status: "waiting_input" });
    t.rows.current = [asks, t.rows.current[1]!];
    t.events$.next({ type: "session_update", session: asks });
    expect(hold).toHaveBeenLastCalledWith(true);

    await t.service.setEnabled(false);
    expect(hold).toHaveBeenLastCalledWith(false);
  });

  it("does not hold while off, however busy the agents", async () => {
    const hold = vi.fn();
    setKeepAwake(hold);
    const t = make();
    t.rows.current = [session({ id: "a", status: "tool" })];
    t.service.onModuleInit();
    await t.service.settled();
    expect(hold).not.toHaveBeenCalled();
  });
});
