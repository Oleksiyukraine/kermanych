// kermanych/apps/api/test/rpc-session.host-tools.spec.ts
// «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md): the host tools reach omp
// before the first prompt and again after a session switch, and a host call is answered with
// omp's `host_tool_result` frame. A fake `omp` records every frame it reads and acknowledges
// the commands.
import { afterAll, beforeAll, expect, test } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RpcSession } from "../src/rpc/rpc-session";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-rpc-host-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function recordingOmp(out: string): string {
  const p = join(dir, "recording.mjs");
  writeFileSync(
    p,
    `#!/usr/bin/env node\n` +
      `import { appendFileSync } from "node:fs";\n` +
      `import { createInterface } from "node:readline";\n` +
      `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2})+"\\n");\n` +
      `createInterface({ input: process.stdin }).on("line", (line) => {\n` +
      `  appendFileSync(${JSON.stringify(out)}, line + "\\n");\n` +
      `  const f = JSON.parse(line);\n` +
      `  if (f.id && (f.type === "set_host_tools" || f.type === "switch_session"))\n` +
      `    process.stdout.write(JSON.stringify({ type: "response", id: f.id, command: f.type, success: true }) + "\\n");\n` +
      `});\n`,
  );
  chmodSync(p, 0o755);
  return p;
}

const frames = (out: string) =>
  readFileSync(out, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });

const tool = { name: "ask_decisions", description: "d", parameters: { type: "object" } };

test("registers the host tools before the first prompt and after a session switch, and answers a call", async () => {
  const out = join(dir, "frames.jsonl");
  const rpc = new RpcSession({ cwd: dir, ompPath: recordingOmp(out), hostTools: [tool] });
  rpc.onExit(() => {});
  await rpc.start();
  rpc.prompt("hi");
  await rpc.switchSession("/tmp/session.jsonl");
  rpc.hostToolResult("h1", [{ type: "text", text: "answers" }], { details: { answers: [] } });
  rpc.hostToolResult("h2", [{ type: "text", text: "bad call" }], { isError: true });
  await rpc.stop();

  const seen = frames(out).filter((f) => f.type !== "negotiate_protocol" && f.type !== "set_subagent_subscription");
  expect(seen.map((f) => f.type)).toEqual(["set_host_tools", "prompt", "switch_session", "set_host_tools", "host_tool_result", "host_tool_result"]);
  expect(seen[0]).toMatchObject({ tools: [tool] });
  expect(seen[4]).toEqual({ type: "host_tool_result", id: "h1", result: { content: [{ type: "text", text: "answers" }], details: { answers: [] } } });
  expect(seen[5]).toEqual({ type: "host_tool_result", id: "h2", result: { content: [{ type: "text", text: "bad call" }], isError: true }, isError: true });
});

test("a session without host tools sends no set_host_tools", async () => {
  const out = join(dir, "frames2.jsonl");
  const rpc = new RpcSession({ cwd: dir, ompPath: recordingOmp(out) });
  rpc.onExit(() => {});
  await rpc.start();
  rpc.prompt("hi");
  await rpc.stop();
  expect(frames(out).map((f) => f.type)).not.toContain("set_host_tools");
});
