// apps/api/test/rpc-session.spec.ts
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RpcSession } from "../src/rpc/rpc-session";

// A fake `omp --mode rpc` is a small node script pointed at via `ompPath`; it ignores
// the injected CLI flags and drives the exact lifecycle edge under test.
let dir: string;
function fakeOmp(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-rpc-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("onExit surfaces the exit code and stderr tail when the child dies after ready", async () => {
  const omp = fakeOmp(
    "ready-crash.mjs",
    `process.stderr.write("boom: simulated omp crash\\n");` +
      `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2})+"\\n");` +
      `setTimeout(()=>process.exit(1),150);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  const exited = new Promise<{ code: number | null; reason: string }>((res) => {
    rpc.onExit((code, reason) => res({ code, reason }));
  });
  await rpc.start(); // resolves on the `ready` frame, before the scheduled crash
  const { code, reason } = await exited;
  expect(code).toBe(1);
  expect(reason).toContain("code 1");
  expect(reason).toContain("boom: simulated omp crash");
});

test("start() rejects with the exit reason when the child exits before ready", async () => {
  const omp = fakeOmp("early-exit.mjs", `process.stderr.write("startup failure\\n");setTimeout(()=>process.exit(2),40);`);
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  rpc.onExit(() => {});
  await expect(rpc.start()).rejects.toThrow(/startup failure|code 2/);
});

// What a signed-out omp (18.2.11) does: prints this to stderr and exits 1 before `ready`. The
// launch rejection must carry the cause, or the operator sees a raw sentence instead of
// «omp is not signed in — run omp login».
test("start() names a signed-out omp in the rejection's code", async () => {
  const omp = fakeOmp(
    "signed-out.mjs",
    `process.stderr.write("No models available. Use /login or set an API key environment variable. Then use /model to select a model.\\n");process.exit(1);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  rpc.onExit(() => {});
  const err = await rpc.start().catch((e: unknown) => e as Error & { code?: string });
  expect(err.code).toBe("omp_not_authenticated");
  expect(err.message).toMatch(/No models available/);
});

test("command() rejects when a ready child never answers (wedged RPC)", async () => {
  // Emits `ready` (so start() resolves) then goes deaf — ignores every command. getState()
  // must reject via the timeout instead of hanging forever.
  const omp = fakeOmp(
    "deaf.mjs",
    `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2})+"\\n");setInterval(()=>{},1000);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp, commandTimeoutMs: 200 });
  rpc.onExit(() => {});
  await rpc.start();
  await expect(rpc.getState()).rejects.toThrow(/did not respond|200ms/);
  await rpc.stop();
});

test("one undecodable frame yields exactly one warning notice and the stream keeps flowing", async () => {
  // Opens a chunk sequence, then interleaves a different one so the reassembler throws.
  // Without a reset it would stay mid-sequence and reject the three deltas that follow,
  // turning one loss into a notice per frame for the rest of the session.
  const omp = fakeOmp(
    "poisoned-chunk.mjs",
    `const w=(o)=>process.stdout.write(JSON.stringify(o)+"\\n");` +
      `w({type:"ready",protocolVersion:2});` +
      `setTimeout(()=>{` +
      `w({type:"rpc_chunk",chunkId:"c1",index:0,count:2,byteLength:10,data:"AA"});` +
      `w({type:"rpc_chunk",chunkId:"c2",index:0,count:2,byteLength:10,data:"BB"});` +
      `w({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"a"}});` +
      `w({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"b"}});` +
      `w({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"c"}});` +
      `},40);` +
      `setInterval(()=>{},1000);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  rpc.onExit(() => {});
  const notices: { message?: string; level?: string }[] = [];
  let deltas = 0;
  // Subscribe before start() so no frame is missed, but bound the wait only after the child is
  // up: a window opened before spawn would also cover spawn time and could expire early on a
  // loaded machine. The bound exists so a poisoned reassembler reports counts instead of
  // timing the suite out.
  let settle = () => {};
  const settled = new Promise<void>((res) => {
    settle = res;
  });
  rpc.onEvent((e) => {
    if (e.type === "notice") notices.push(e as { message?: string; level?: string });
    if (e.type === "message_update" && ++deltas === 3) settle();
  });
  await rpc.start();
  const bail = setTimeout(settle, 600);
  await settled;
  clearTimeout(bail);
  await rpc.stop();

  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ level: "warn", message: "втрачено 1 кадр від omp", code: "frames_lost", params: { count: 1 } });
  expect(rpc.droppedFrames).toBe(1);
  expect(deltas).toBe(3);
});

test("isAlive() reports dead the instant stop() is called, before the child has exited", async () => {
  // A child that ignores stdin EOF and lingers, so the process is provably still up when we
  // check. Without the synchronous `stopping` flag isAlive() would keep reporting true across
  // the whole SIGTERM/SIGKILL window — the gap where a send coinciding with a reap would be
  // written to the dying child's ended stdin and silently lost.
  const omp = fakeOmp(
    "lingers.mjs",
    `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2})+"\\n");` +
      `process.stdin.resume();setInterval(()=>{},1000);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  rpc.onExit(() => {});
  await rpc.start();
  expect(rpc.isAlive()).toBe(true);

  const stopped = rpc.stop(); // NOT awaited: the child lingers, so isAlive() must flip now
  expect(rpc.isAlive()).toBe(false);

  await stopped; // let the SIGTERM escalation reap the lingering child
  expect(rpc.isAlive()).toBe(false);
});

test("a stop that has to signal reaches what the child started, not just omp", async () => {
  // omp's MCP servers and test workers are its children. A child that ignores the EOF gets
  // SIGTERM; sent to omp alone, the grandchild was left to launchd and ran on.
  const omp = fakeOmp(
    "spawns-and-lingers.mjs",
    `import { spawn } from "node:child_process";` +
      `const g = spawn("sleep", ["30"], { stdio: "ignore" });` +
      `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2,grandchild:g.pid})+"\\n");` +
      `process.stdin.resume();setInterval(()=>{},1000);`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  let grandchild = 0;
  rpc.onEvent((e) => {
    if (e.type === "ready" && typeof e.grandchild === "number") grandchild = e.grandchild;
  });
  rpc.onExit(() => {});
  await rpc.start();
  expect(grandchild).toBeGreaterThan(0);

  await rpc.stop();

  const alive = (): boolean => {
    try {
      process.kill(grandchild, 0);
      return true;
    } catch {
      return false;
    }
  };
  await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 3_000 });
});

// omp's `predict_word` (omp://rpc.md «Word prediction»): the suffix when the engine has one, and
// null both for «no guess» and for a refused request (the prediction daemon down), which hosts
// must read as no ghost text rather than as an error.
test("predictWord resolves omp's suffix, and null for no guess or a refused request", async () => {
  const omp = fakeOmp(
    "predict.mjs",
    `import { createInterface } from "node:readline";` +
      `const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");` +
      `out({ type: "ready", protocolVersion: 2 });` +
      `createInterface({ input: process.stdin }).on("line", (l) => {` +
      `  const c = JSON.parse(l);` +
      `  if (c.type !== "predict_word") return;` +
      `  if (c.text === "down") return out({ type: "response", id: c.id, command: c.type, success: false, error: "daemon backing off" });` +
      `  out({ type: "response", id: c.id, command: c.type, success: true, data: { suffix: c.text === "the fail" && c.cursor === 8 ? "ing" : null } });` +
      `});`,
  );
  const rpc = new RpcSession({ cwd: dir, ompPath: omp });
  rpc.onExit(() => {});
  await rpc.start();
  await expect(rpc.predictWord("the fail", 8)).resolves.toBe("ing");
  await expect(rpc.predictWord("the ", 4)).resolves.toBeNull();
  await expect(rpc.predictWord("down", 4)).resolves.toBeNull();
  await rpc.stop();
});
