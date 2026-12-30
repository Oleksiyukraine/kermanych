// «ШІ-команда → MCP-сервери» (docs/specs/2026-11-14-project-mcp-servers.md) over temp checkouts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServerDef } from "@kermanych/core";
import { McpError, McpService } from "../src/mcp/mcp.service";
import { commandFound, mcpLaunchEnv, replaceCodexTableText } from "../src/mcp/mcp-files";
import { checkMcpServer } from "../src/mcp/mcp-check";
import { EnvFileService } from "../src/env/env-file.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { RegistryService } from "../src/registry/registry.service";
import { RpcSession } from "../src/rpc/rpc-session";

let dir: string;
let repo: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-mcp-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(rel: string, text: string, base = repo): void {
  mkdirSync(join(base, rel, ".."), { recursive: true });
  writeFileSync(join(base, rel), text);
}
const read = (rel: string, base = repo) => readFileSync(join(base, rel), "utf8");

function service(localRepoPath = repo): McpService {
  const worktree = new WorktreeService();
  const registry = { listProjects: () => [{ id: "p1", localRepoPath }] } as unknown as RegistryService;
  return new McpService(registry, new EnvFileService(worktree), worktree);
}

const DEV_DB = { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "${DEV_DB_RO_URL_KMQ}"] };
const NEXT_DOCS = { command: "npx", args: ["-y", "@andygo.dev/nextjs-harness", "mcp", "start"] };

test("view merges one server across files, names its harnesses, and reports variables", async () => {
  write(".mcp.json", JSON.stringify({ mcpServers: { "nextjs-docs": NEXT_DOCS, "dev-db": DEV_DB } }));
  write(".codex/config.toml", `[mcp_servers.nextjs-docs]\ncommand = "npx"\nargs = ["-y", "@andygo.dev/nextjs-harness", "mcp", "start"]\n`);
  write(".cursor/mcp.json", JSON.stringify({ mcpServers: { cursor_only: { url: "https://x/mcp" } } }));
  const view = await service().view("p1");
  const by = Object.fromEntries(view.servers.map((s) => [s.name, s]));
  expect(by["nextjs-docs"]).toMatchObject({ files: [".mcp.json", ".codex/config.toml"], seenBy: ["omp", "claude", "codex"], editable: true, codex: { state: "mirrored" } });
  expect(by["dev-db"]).toMatchObject({ seenBy: ["omp", "claude"], codex: { state: "gap", gap: "args" }, vars: [{ name: "DEV_DB_RO_URL_KMQ", optional: false, state: "unset" }] });
  expect(by["cursor_only"]).toMatchObject({ seenBy: ["omp"], editable: false });
  expect(by["cursor_only"]!.codex).toBeUndefined();
  expect(view.uncommitted).toEqual([".mcp.json", ".codex/config.toml"]);

  write(".env", "DEV_DB_RO_URL_KMQ=postgres://ro@db/app\n");
  const again = await service().view("p1");
  expect(again.servers.find((s) => s.name === "dev-db")!.vars[0]!.state).toBe("env-file");
});

test("a stdio server whose command is not on PATH is marked missing until it is installed", async () => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  write(".mcp.json", JSON.stringify({ mcpServers: { tool: { command: "kmq-tool", args: ["serve"] }, sh: { command: "sh" }, web: { url: "https://x/mcp" } } }));
  const by = async () => Object.fromEntries((await service().view("p1")).servers.map((s) => [s.name, s]));
  const saved = process.env.PATH;
  try {
    process.env.PATH = `${bin}:${saved}`;
    const before = await by();
    expect(before.tool!.missingCommand).toEqual({ command: "kmq-tool" });
    expect(before.sh!.missingCommand).toBeUndefined();
    expect(before.web!.missingCommand).toBeUndefined();

    // Installed meanwhile: the next read («Оновити») drops the mark.
    write("kmq-tool", "#!/bin/sh\n", bin);
    chmodSync(join(bin, "kmq-tool"), 0o755);
    expect((await by()).tool!.missingCommand).toBeUndefined();
  } finally {
    process.env.PATH = saved;
  }
});

test("commandFound resolves paths from the folder, skips placeholders, and ignores folders and non-executables", () => {
  const bin = join(dir, "bin");
  mkdirSync(join(bin, "uv"), { recursive: true }); // a folder named like the command
  write("plain", "not executable", bin);
  write("scripts/mcp.sh", "#!/bin/sh\n");
  chmodSync(join(repo, "scripts/mcp.sh"), 0o755);
  expect(commandFound("uv", repo, bin, "darwin")).toBe(false);
  expect(commandFound("plain", repo, bin, "darwin")).toBe(false);
  expect(commandFound("./scripts/mcp.sh", repo, "", "darwin")).toBe(true);
  expect(commandFound(join(repo, "scripts/mcp.sh"), dir, "", "darwin")).toBe(true);
  expect(commandFound("./scripts/missing.sh", repo, bin, "darwin")).toBe(false);
  expect(commandFound("${TOOL_BIN}", repo, "", "darwin")).toBe(true);
  expect(commandFound("kmq-no-such-tool", repo, "", "win32")).toBe(true);
});

test("a secret header goes to .env, the placeholder to .mcp.json, the mapped table to codex", async () => {
  const def: McpServerDef = { kind: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer ${LINEAR_AUTHORIZATION}" } };
  await service().save("p1", "linear", { def, secrets: { LINEAR_AUTHORIZATION: "lin_api_123" } }, true);
  expect(JSON.parse(read(".mcp.json"))).toEqual({ mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer ${LINEAR_AUTHORIZATION}" } } } });
  expect(read(".env")).toContain("LINEAR_AUTHORIZATION=lin_api_123");
  expect(read(".codex/config.toml")).toBe(`[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\nbearer_token_env_var = "LINEAR_AUTHORIZATION"\n`);
  await expect(service().save("p1", "linear", { def }, true)).rejects.toThrow(/already in .mcp.json/);
});

test("an update keeps the server's unknown keys, the file's indentation and other servers", async () => {
  write(".mcp.json", `{\n    "$schema": "x",\n    "mcpServers": {\n        "a": { "command": "old", "timeout": 5000 },\n        "b": { "command": "b" }\n    }\n}\n`);
  await service().save("p1", "a", { def: { kind: "stdio", command: "new", args: ["x"], env: { MODE: "ro" } } }, false);
  const text = read(".mcp.json");
  expect(text).toMatch(/^\{\n {4}"\$schema"/);
  expect(JSON.parse(text)).toEqual({ $schema: "x", mcpServers: { a: { type: "stdio", command: "new", args: ["x"], env: { MODE: "ro" }, timeout: 5000 }, b: { command: "b" } } });
});

test("codex table replacement leaves the rest of the file byte for byte and keeps unmanaged keys", () => {
  const head = `# my codex config\nmodel = "gpt-5"\n\n[mcp_servers.other] # keep\ncommand = "o"\n\n`;
  const server = `[mcp_servers.x]\ncommand = "old"\nstartup_timeout_sec = 20\n\n[mcp_servers.x.env]\nA = "1"\n\n[mcp_servers.x.tools.open]\napproval = "auto"\n`;
  const tail = `\n[profiles.fast]\nmodel = "mini"\n`;
  const out = replaceCodexTableText(head + server + tail, "x", { command: "new", env_vars: ["K"] });
  expect(out.startsWith(head)).toBe(true);
  expect(out.endsWith(tail)).toBe(true);
  expect(out).toContain('command = "new"');
  expect(out).toContain("startup_timeout_sec = 20");
  expect(out).toContain('[mcp_servers.x.tools.open]\napproval = "auto"');
  expect(out).not.toContain('A = "1"');

  expect(replaceCodexTableText(head + server + tail, "x", null)).toBe(head + tail);
});

test("an inline codex table is refused rather than rewritten", () => {
  expect(() => replaceCodexTableText(`[mcp_servers]\nx = { command = "a" }\n`, "x", { command: "b" })).toThrow(/inline/);
});

test("a hand-written codex table that differs is replaced only after confirmation", async () => {
  write(".codex/config.toml", `[mcp_servers.s]\ncommand = "hand"\n`);
  const body = { def: { kind: "stdio", command: "npx", args: ["s"], env: {} } as McpServerDef };
  const err = await service().save("p1", "s", body, true).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(McpError);
  expect((err as McpError).conflict).toEqual({ current: { command: "hand" }, next: { command: "npx", args: ["s"] } });
  expect(existsSync(join(repo, ".mcp.json"))).toBe(false);

  await service().save("p1", "s", { ...body, replaceCodex: true }, true);
  expect(read(".codex/config.toml")).toBe(`[mcp_servers.s]\ncommand = "npx"\nargs = [ "s" ]\n`);
});

test("delete removes the server from .mcp.json and codex", async () => {
  await service().save("p1", "s", { def: { kind: "stdio", command: "npx", args: [], env: {} } }, true);
  await service().remove("p1", "s");
  expect(JSON.parse(read(".mcp.json"))).toEqual({ mcpServers: {} });
  expect(read(".codex/config.toml")).not.toContain("mcp_servers.s");
});

test("a server of a bound subfolder moves to the root", async () => {
  const sub = join(repo, "app");
  write(".mcp.json", JSON.stringify({ mcpServers: { "project-docs": NEXT_DOCS } }), sub);
  const view = await service(sub).view("p1");
  expect(view.subdir).toBe("app");
  expect(view.servers).toMatchObject([{ name: "project-docs", location: "subdir", seenBy: [], editable: false }]);
  await service(sub).moveToRoot("p1", "project-docs", false);
  expect(JSON.parse(read(".mcp.json")).mcpServers["project-docs"]).toMatchObject(NEXT_DOCS);
  expect(JSON.parse(read("app/.mcp.json"))).toEqual({ mcpServers: {} });
});

test("a subfolder copy is deleted from the subfolder only, the root server stays", async () => {
  const sub = join(repo, "app");
  write(".mcp.json", JSON.stringify({ mcpServers: { "project-docs": NEXT_DOCS } }));
  write(".mcp.json", JSON.stringify({ mcpServers: { "project-docs": NEXT_DOCS, figma: { url: "http://127.0.0.1:3845/mcp" } } }), sub);
  const view = await service(sub).remove("p1", "project-docs", "subdir");
  expect(view.servers.map((s) => `${s.location}:${s.name}`)).toEqual(["root:project-docs", "subdir:figma"]);
  expect(JSON.parse(read("app/.mcp.json")).mcpServers).toEqual({ figma: { url: "http://127.0.0.1:3845/mcp" } });
  expect(JSON.parse(read(".mcp.json")).mcpServers["project-docs"]).toMatchObject(NEXT_DOCS);
});

test("the sidebar summary counts what sessions see, names subfolder-only servers, and skips unbound projects", async () => {
  const sub = join(repo, "app");
  write(".mcp.json", JSON.stringify({ mcpServers: { "dev-db": DEV_DB } }));
  write(".cursor/mcp.json", "{ not json");
  write(".mcp.json", JSON.stringify({ mcpServers: { "dev-db": DEV_DB, figma: { url: "http://127.0.0.1:3845/mcp" } } }), sub);
  const worktree = new WorktreeService();
  const registry = { listProjects: () => [{ id: "p1", localRepoPath: sub }, { id: "p2", localRepoPath: "" }] } as unknown as RegistryService;
  const summary = await new McpService(registry, new EnvFileService(worktree), worktree).summary();
  expect(summary).toEqual({
    p1: { servers: [{ name: "dev-db", seenBy: ["omp", "claude"], unset: ["DEV_DB_RO_URL_KMQ"] }], hidden: ["figma"], errors: [".cursor/mcp.json"] },
  });
});

// docs/specs/2026-12-03-mcp-servers-from-base-branch.md: a server merged on origin/<base> after the
// checkout was last pulled reaches every new session, so the list shows it before the pull.
test("a server merged on origin/<base> shows before the checkout pulls it, and «Перевірити» runs it", async () => {
  const gitIn = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  write(".mcp.json", JSON.stringify({ mcpServers: { "dev-db": DEV_DB } }));
  gitIn("add", ".");
  gitIn("commit", "-qm", "dev-db");
  const branch = gitIn("symbolic-ref", "--short", "HEAD");
  write("server.cjs", SERVER, dir);
  const pidFile = join(dir, "child.pid");
  const probe = { command: process.execPath, args: [join(dir, "server.cjs")], env: { PID_FILE: pidFile } };
  write(".mcp.json", JSON.stringify({ mcpServers: { "dev-db": DEV_DB, cloudwatch: probe } }));
  write(".codex/config.toml", `[mcp_servers.cloudwatch]\ncommand = "x"\n`);
  gitIn("add", ".");
  gitIn("commit", "-qm", "cloudwatch");
  gitIn("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  gitIn("reset", "-q", "--hard", "HEAD~1");

  const project = (defaultBranch?: string) => {
    const worktree = new WorktreeService();
    const registry = { listProjects: () => [{ id: "p1", localRepoPath: repo, defaultBranch }] } as unknown as RegistryService;
    return new McpService(registry, new EnvFileService(worktree), worktree);
  };
  const view = await project().view("p1");
  expect(view.base).toEqual({ ref: `origin/${branch}`, branch, pullable: true });
  expect(view.servers.map((s) => [s.name, s.editable, s.onlyInBase])).toEqual([
    ["dev-db", true, undefined],
    ["cloudwatch", false, true],
  ]);
  expect(view.servers[1]).toMatchObject({ location: "root", files: [".mcp.json", ".codex/config.toml"], seenBy: ["omp", "claude", "codex"] });
  expect(view.servers[1]!.codex).toBeUndefined();
  expect((await project().summary()).p1!.servers.map((s) => s.name)).toEqual(["dev-db", "cloudwatch"]);
  expect(await project().check("p1", "cloudwatch", "root")).toMatchObject({ ok: true, tools: [{ name: "echo" }] });

  // On another branch the pull would not bring it; the base still names it.
  gitIn("checkout", "-qb", "feature");
  expect((await project(branch).view("p1")).base).toEqual({ ref: `origin/${branch}`, branch, pullable: false });
  // The pull: the checkout's files have it, and the editor owns it again.
  gitIn("checkout", "-q", branch);
  gitIn("merge", "-q", "--ff-only", `origin/${branch}`);
  const pulled = await project().view("p1");
  expect(pulled.servers.map((s) => [s.name, s.editable, s.onlyInBase])).toEqual([
    ["dev-db", true, undefined],
    ["cloudwatch", true, undefined],
  ]);
});

test("mcpLaunchEnv hands over only the referenced .env keys", async () => {
  expect(mcpLaunchEnv(repo)).toEqual({});
  write(".mcp.json", JSON.stringify({ mcpServers: { "dev-db": DEV_DB } }));
  write(".codex/config.toml", `[mcp_servers.c]\ncommand = "c"\nenv_vars = ["CODEX_KEY"]\n`);
  write(".env", "DEV_DB_RO_URL_KMQ=pg://x\nCODEX_KEY=k\nSECRET_UNUSED=nope\n");
  expect(mcpLaunchEnv(repo)).toEqual({ DEV_DB_RO_URL_KMQ: "pg://x", CODEX_KEY: "k" });
  expect(mcpLaunchEnv(join(dir, "missing"))).toEqual({});
});

test("a managed omp launch gets the referenced variable from the folder's .env", async () => {
  write(".mcp.json", JSON.stringify({ mcpServers: { p: { command: "x", args: ["${KMQ_PROBE}"] } } }));
  write(".env", "KMQ_PROBE=from-dotenv\n");
  const out = join(dir, "env.txt");
  const omp = join(dir, "omp.mjs");
  writeFileSync(
    omp,
    `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(out)}, process.env.KMQ_PROBE ?? "");\n` +
      `process.stdout.write(JSON.stringify({type:"ready",protocolVersion:2})+"\\n");\nsetInterval(()=>{},1000);\n`,
  );
  chmodSync(omp, 0o755);
  const rpc = new RpcSession({ cwd: repo, ompPath: omp });
  rpc.onExit(() => {});
  await rpc.start();
  await rpc.stop();
  expect(read("env.txt", dir)).toBe("from-dotenv");
});

const SERVER = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const child = spawn("sleep", ["30"], { stdio: "ignore" });
writeFileSync(process.env.PID_FILE, String(child.pid));
console.error("booting " + process.argv[2]);
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\\n")) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.id === undefined) continue;
    const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }
      : { tools: [{ name: "echo", description: "Echo it", inputSchema: { type: "object" } }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  }
});`;

test("«Перевірити» lists a stdio server's tools and stops its whole group", async () => {
  write("server.cjs", SERVER, dir);
  const pidFile = join(dir, "child.pid");
  const res = await checkMcpServer({ kind: "stdio", command: process.execPath, args: [join(dir, "server.cjs"), "arg"], env: { PID_FILE: pidFile } }, dir, { PATH: process.env.PATH ?? "" });
  expect(res).toMatchObject({ ok: true, tools: [{ name: "echo", description: "Echo it" }] });
  const pid = Number(readFileSync(pidFile, "utf8"));
  await sleep(100);
  expect(() => process.kill(pid, 0)).toThrow();
});

// The Supabase server lists its tools with any token; the check asks the Management API with the
// same token, project and API URL, here a local stand-in that knows one good token.
test("«Перевірити» turns down a Supabase server whose token the API rejects, and proves a good one", async () => {
  write("server.cjs", SERVER, dir);
  const seen: string[] = [];
  const api = createServer((req, res) => {
    seen.push(`${req.url} ${req.headers.authorization}`);
    const good = req.headers.authorization === "Bearer sbp_good";
    res.writeHead(good ? 200 : 401, { "Content-Type": "application/json" }).end(JSON.stringify(good ? { id: "ref1" } : { message: "Invalid access token" }));
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  try {
    const { port } = api.address() as AddressInfo;
    const def = (token: string): McpServerDef => ({
      kind: "stdio",
      command: process.execPath,
      args: [join(dir, "server.cjs"), "@supabase/mcp-server-supabase@latest", "--project-ref=ref1", `--api-url=http://127.0.0.1:${port}/`],
      env: { PID_FILE: join(dir, "child.pid"), SUPABASE_ACCESS_TOKEN: token },
    });
    expect(await checkMcpServer(def("sbp_revoked"), dir, { PATH: process.env.PATH ?? "" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Supabase rejected the access token (HTTP 401: Invalid access token)"),
    });
    expect(await checkMcpServer(def("sbp_good"), dir, { PATH: process.env.PATH ?? "" })).toMatchObject({ ok: true, keys: "verified", tools: [{ name: "echo" }] });
    expect(seen).toEqual(["/v1/projects/ref1 Bearer sbp_revoked", "/v1/projects/ref1 Bearer sbp_good"]);
  } finally {
    api.close();
  }
});

test("«Перевірити» says a stdio server's keys went unchecked, and has none to check without env", async () => {
  write("server.cjs", SERVER, dir);
  const pidFile = join(dir, "child.pid");
  const env = { PATH: process.env.PATH ?? "", PID_FILE: pidFile };
  expect(await checkMcpServer({ kind: "stdio", command: process.execPath, args: [join(dir, "server.cjs")], env: { API_KEY: "k" } }, dir, env)).toMatchObject({ ok: true, keys: "unchecked" });
  const bare = await checkMcpServer({ kind: "stdio", command: process.execPath, args: [join(dir, "server.cjs")], env: {} }, dir, env);
  expect(bare).toMatchObject({ ok: true });
  expect(bare).not.toHaveProperty("keys");
});

test("«Перевірити» reports a server that exits, with its stderr", async () => {
  const res = await checkMcpServer({ kind: "stdio", command: process.execPath, args: ["-e", "console.error('DATABASE_URL is required'); process.exit(1)"], env: {} }, dir, { PATH: process.env.PATH ?? "" });
  expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/exited/), stderr: ["DATABASE_URL is required"] });
});

// docs/specs/2026-12-30-mcp-rejected-token.md: an OAuth sign-in cannot fix a server that is sent an
// `Authorization` header, so its 401 names the token to replace; without the header it is a sign-in.
test("«Перевірити» tells a rejected token from a missing OAuth sign-in", async () => {
  const seen: (string | undefined)[] = [];
  let status = 401;
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ message: "Invalid access token" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const servers = {
      byVar: { url, headers: { authorization: "Bearer ${REJECTED_TOKEN_KMQ}" } },
      renamed: { url, headers: { Authorization: "Bearer ${REJECTED_TOKEN_KMQ}" } },
      literal: { url, headers: { Authorization: "Bearer lin_literal" } },
      oauth: { url, headers: { "X-Org": "${REJECTED_TOKEN_KMQ}" } },
    };
    write(".mcp.json", JSON.stringify({ mcpServers: servers }));
    write(".env", "REJECTED_TOKEN_KMQ=sbp_bad\nREJECTED_TOKEN_KMQ_2=sbp_bad\n");
    const mcp = service();

    const byVar = await mcp.check("p1", "byVar", "root");
    expect(byVar).toMatchObject({ ok: false, error: "HTTP 401: Invalid access token", token: { var: "REJECTED_TOKEN_KMQ" } });
    expect(byVar).not.toHaveProperty("auth");

    const literal = await mcp.check("p1", "literal", "root");
    expect(literal).toMatchObject({ ok: false, token: {} });
    expect(literal).not.toHaveProperty("token.var");
    expect(literal).not.toHaveProperty("auth");

    const oauth = await mcp.check("p1", "oauth", "root");
    expect(oauth).toMatchObject({ ok: false, error: "HTTP 401: Invalid access token", auth: true });
    expect(oauth).not.toHaveProperty("token");
    expect(seen).toEqual(["Bearer sbp_bad", "Bearer lin_literal", undefined]);

    // The gate does not reuse an answer that names the variable the header no longer uses, even
    // when the new one holds the same value.
    expect(await mcp.gate("p1", ["renamed"])).toMatchObject({ renamed: { token: { var: "REJECTED_TOKEN_KMQ" } } });
    write(".mcp.json", JSON.stringify({ mcpServers: { renamed: { url, headers: { Authorization: "Bearer ${REJECTED_TOKEN_KMQ_2}" } } } }));
    expect(await mcp.gate("p1", ["renamed"])).toMatchObject({ renamed: { token: { var: "REJECTED_TOKEN_KMQ_2" } } });

    status = 403;
    expect(await mcp.check("p1", "renamed", "root")).toMatchObject({ error: "HTTP 403: Invalid access token", token: { var: "REJECTED_TOKEN_KMQ_2" } });
  } finally {
    server.close();
  }
});

// docs/specs/2026-12-14-investigation-card.md, decision 13: the launch's gate reuses the form's
// check of a moment ago, asks again once the server's variables change, and names a server the
// repository does not define as a failed check.
test("the investigation gate reuses a fresh check and re-runs a changed server", async () => {
  write("server.cjs", SERVER, dir);
  const runs = join(dir, "runs.log");
  // Each start of the server appends a line, so the test counts the real spawns.
  write("counting.cjs", `require("fs").appendFileSync(${JSON.stringify(runs)}, "x\\n"); require(${JSON.stringify(join(dir, "server.cjs"))});`, dir);
  const def = { command: process.execPath, args: [join(dir, "counting.cjs")], env: { PID_FILE: join(dir, "child.pid"), DB: "${GATE_DB_KMQ}" } };
  write(".mcp.json", JSON.stringify({ mcpServers: { db: def } }));
  write(".env", "GATE_DB_KMQ=one\n");
  const mcp = service();
  const spawns = () => (existsSync(runs) ? readFileSync(runs, "utf8").split("\n").filter(Boolean).length : 0);

  expect(await mcp.check("p1", "db", "root")).toMatchObject({ ok: true });
  expect(spawns()).toBe(1);
  expect(await mcp.gate("p1", ["db"])).toMatchObject({ db: { ok: true, tools: [{ name: "echo" }] } });
  expect(spawns()).toBe(1);

  write(".env", "GATE_DB_KMQ=two\n");
  expect(await mcp.gate("p1", ["db", "gone"])).toMatchObject({ db: { ok: true }, gone: { ok: false, error: "no server «gone»" } });
  expect(spawns()).toBe(2);
  expect(await mcp.rootServerNames("p1")).toEqual(["db"]);
});
