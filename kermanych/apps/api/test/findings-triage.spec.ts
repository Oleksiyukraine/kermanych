// apps/api/test/findings-triage.spec.ts
// «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) from the click to the operator's decision:
// the real registry, supervisor, MCP server, delegations and git; the cloud and the runtime are fakes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@kermanych/cloud";
import { triageClosable, type FindingKind, type RpcEvent, type ServerEvent, type Session } from "@kermanych/core";
import type { AuthService } from "../src/auth/auth.service";
import type { DeviceApi } from "../src/device/device.contract";
import type { ModelsService } from "../src/models/models.service";
import type { NativeSessionService } from "../src/native/native-session.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { SkillsService } from "../src/skills/skills.service";

type FakeChild = { prompts: string[]; opts: { tools?: string[]; appendSystemPrompt?: string }; emit: (e: RpcEvent) => void };
const children: FakeChild[] = [];
vi.mock("../src/runtime/agent-runtime", () => ({
  createRuntime: (opts: FakeChild["opts"]) => {
    const child = {
      prompts: [] as string[],
      opts,
      emit: (_e: RpcEvent) => {},
      alive: true,
      onEvent(cb: (e: RpcEvent) => void) {
        this.emit = cb;
      },
      onExit() {},
      async start() {},
      isAlive() {
        return this.alive;
      },
      prompt(text: string) {
        this.prompts.push(text);
      },
      followUp() {},
      steer() {},
      async getState() {
        return { isStreaming: false };
      },
      async switchSession() {},
      async setThinkingLevel() {},
      async getAllMessages() {
        return [];
      },
      async getSubagents() {
        return [];
      },
      async stop() {
        this.alive = false;
      },
    };
    children.push(child);
    return child;
  },
}));

const cards = new Map<string, Task>();
let nextId = 1;
let claimFails = false;
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_c: unknown, id: string) => cards.get(id),
  claimTaskForLaunch: async (_c: unknown, id: string, userId: string) => {
    if (claimFails) throw new Error("fetch failed");
    const t = cards.get(id);
    return t && { ...t, status: "queued", assigneeId: userId };
  },
  releaseLaunchClaim: async () => {},
  patchTask: async () => {},
  listProjects: async () => [],
  createTask: async (_c: unknown, input: Partial<Task>) => {
    const t = { hidden: false, deepAnalysis: false, marketer: false, ...input, id: `card-${nextId++}`, status: "backlog", createdAt: "", updatedAt: "" } as Task;
    cards.set(t.id, t);
    return t;
  },
  discardTask: async (_c: unknown, id: string) => {
    cards.delete(id);
  },
}));

import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import { DelegationService } from "../src/delegation/delegation.service";
import { FindingsController } from "../src/findings/findings.controller";
import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { stubSkills } from "./skills-stub";

const USER = "11111111-1111-1111-1111-111111111111";
const auth = { current: () => ({ userId: USER, accessToken: "t" }), cloudClient: () => ({}) } as unknown as AuthService;
const native = { events$: { subscribe: () => {} }, usePrLookup: () => {}, runningIds: () => [] } as unknown as NativeSessionService;
const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
const skills = { ...stubSkills(), assignedForNames: async (_s: unknown, names: string[]) => ({ block: `\n\n[skill ${names.join(",")}]`, missing: [] }) } as unknown as SkillsService;
type CallResult = { content: { text: string }[]; isError?: boolean };

let tmp: string;
let repo: string;
let registry: RegistryService;
let mcp: BrowserMcpService;
let sup: SupervisorService;
let delegations: DelegationService;
let ctl: FindingsController;
let reporter: Session;
let events: ServerEvent[];

const git = (...args: string[]): string => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, encoding: "utf8" });
function commit(files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "files");
}
const add = (title: string, file = "src/a.ts", kind: FindingKind = "bug") =>
  registry.addFinding(reporter.id, { title, kind, context: `context of ${title}`, evidence: [`${file}:1`], acceptanceCriteria: ["ok"] }).id;
async function call(s: Session, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; error: boolean }> {
  const reply = (await mcp.handle(s.id, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: CallResult };
  return { text: reply.result.content[0]!.text, error: reply.result.isError === true };
}
const record = (s: Session, ...results: Record<string, unknown>[]) => call(s, "record_triage", { results });
const handed = (text: string) => [...text.matchAll(/^id=(\S+)/gm)].map((m) => m[1]);
const start = (ids: string[]) => sup.startFindingsTriage("p1", USER, ids);
const fixed = (id: string, evidence = ["src/a.ts:2 — kept now"]) => ({ id, verdict: "fixed", evidence, recheck: "agrees: src/a.ts:2" });
// The triage's turn is over, so another one of the project may start.
const rest = (s: Session) => sup.finishSession(s.id);

beforeEach(() => {
  children.length = 0;
  cards.clear();
  claimFails = false;
  tmp = mkdtempSync(join(tmpdir(), "kermanych-triage-"));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "dev");
  commit({ "src/a.ts": "one\ntwo\n", "src/b.ts": "one\n" });
  registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "FE", localRepoPath: repo, defaultBranch: "dev", docsRequired: true });
  registry.upsertProject({ id: "p2", name: "BE", localRepoPath: join(tmp, "be") });
  reporter = registry.createSession({ projectId: "p1", name: "reporter", task: "t", worktreePath: "", branch: "r", status: "merged" });
  mcp = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi, http);
  sup = new SupervisorService(registry, new WorktreeService(), auth, skills, { validModel: async (m?: string) => m } as unknown as ModelsService, native, mcp);
  delegations = new DelegationService(registry, sup, auth, mcp);
  ctl = new FindingsController(registry, sup);
  events = [];
  sup.events$.subscribe((e) => events.push(e));
});
afterEach(() => {
  delegations.onModuleDestroy();
  rmSync(tmp, { recursive: true, force: true });
});

describe("«Розібрати»", () => {
  it("launches a read-only session over the chosen open findings, with the method and without commit rules", async () => {
    const [bug, leak, gone] = [add("Bug"), add("Leak", "src/b.ts", "security"), add("Dismissed")];
    registry.resolveFinding(reporter.id, gone, { status: "dismissed" });
    const s = await start([bug, gone, leak, bug]);

    expect(cards.get(s.taskId!)).toMatchObject({ kind: "findings-triage", title: "Розбір знахідок · 2", autoRun: false });
    expect(s).toMatchObject({ findingsTriage: true, worktree: true, baseBranch: "dev" });
    expect(registry.triageRun(s.taskId!)).toEqual([leak, bug]);
    expect(children[0]!.opts.tools).toEqual(["read", "grep", "glob", "task"]);
    expect(children[0]!.opts.appendSystemPrompt ?? "").not.toContain("docs/specs");
    const [prompt] = children[0]!.prompts;
    expect(prompt).toContain("chose 2 open findings");
    expect(prompt).toContain("[skill findings-triage]");
    expect(prompt).not.toContain("Co-Authored-By");
  });

  it("is refused while another one works, for foreign or decided findings, and leaves nothing after a failed launch", async () => {
    const id = add("Bug");
    await expect(sup.startFindingsTriage("p2", USER, [id])).rejects.toThrow();
    claimFails = true;
    await expect(start([id])).rejects.toThrow("fetch failed");
    expect(cards.size).toBe(0);
    expect(registry.triageRun("card-1")).toBeUndefined();
    claimFails = false;
    const s = await start([id]);
    await expect(start([id])).rejects.toMatchObject({ code: "findings_triage_running" });
    await rest(s);
    await expect(start([id])).resolves.toMatchObject({ findingsTriage: true });
  });

  it("does not start natively, nor where the choice of findings is not", async () => {
    cards.set("x", { id: "x", projectId: "p1", title: "t", kind: "findings-triage", status: "backlog", createdBy: USER } as Task);
    await expect(sup.createSessionFromTask("x", USER, undefined, "claude")).rejects.toMatchObject({ code: "findings_triage_native" });
    await expect(sup.createSessionFromTask("x", USER)).rejects.toMatchObject({ code: "findings_triage_elsewhere" });
  });
});

describe("the triage tools", () => {
  it("walk every chosen finding, past the 50 list_findings names, each whole", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => add(`Finding ${i}`));
    const s = await start(ids);
    const seen: string[] = [];
    for (;;) {
      const { text } = await call(s, "triage_next");
      const batch = handed(text);
      if (!batch.length) {
        expect(text).toContain("60 of the 60 chosen are still open");
        break;
      }
      expect(text).toContain(`context of Finding ${seen.length}`);
      seen.push(...(batch as string[]));
      await record(s, ...batch.map((id) => ({ id, verdict: "present", harm: "low" })));
    }
    expect(seen).toEqual(ids);
    expect(events.some((e) => e.type === "findings_changed")).toBe(true);
  });

  it("take a «fixed» only with lines that exist on the base", async () => {
    const id = add("Bug");
    const s = await start([id]);
    for (const [evidence, why] of [
      ["src/gone.ts:1", "no file src/gone.ts"],
      ["src/a.ts:3", "has 2 lines"],
      ["src:1", "no file src"],
    ] as const) {
      const r = await record(s, fixed(id, [evidence]));
      expect(r.error).toBe(true);
      expect(r.text).toContain(why);
    }
    expect(registry.getFinding(id)!.triage).toBeUndefined();
    expect((await record(s, fixed(id), { id: "nope", verdict: "present", harm: "low" })).text).toMatch(/^Recorded 1 of 2\.[^]*nope: this triage has no such finding/);
    expect(registry.getFinding(id)!.triage).toMatchObject({ verdict: "fixed", sessionId: s.id, sha: git("rev-parse", "dev").trim() });
  });

  it("are listed to and answer a triage session only; read_findings answers every session of the project", async () => {
    const id = add("Bug");
    const s = await start([id]);
    const tools = async (x: Session) => ((await mcp.handle(x.id, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(await tools(s)).toEqual(expect.arrayContaining(["triage_next", "record_triage", "read_findings", "delegate_task"]));
    expect(await tools(reporter)).not.toContain("triage_next");
    expect((await call(reporter, "triage_next")).error).toBe(true);
    expect((await call(reporter, "read_findings", { ids: [id, "nope"] })).text).toMatch(/context of Bug[^]*no finding nope/);
    const stranger = registry.createSession({ projectId: "p2", name: "x", task: "t", worktreePath: "", branch: "x" });
    expect(await call(stranger, "read_findings", { ids: [id] })).toEqual({ text: `This project has no finding ${id}.`, error: true });
  });
});

describe("the next triage", () => {
  it("carries a verdict over with its date while the evidence's files stay, and checks the rest again", async () => {
    const [same, moved, refused] = [add("Same", "src/a.ts"), add("Moved", "src/b.ts"), add("Refused", "src/a.ts")];
    const first = await start([same, moved, refused]);
    await record(first, { id: same, verdict: "partial", harm: "low", note: "half" }, { id: moved, verdict: "present", harm: "low" }, fixed(refused));
    ctl.decide("reject", { ids: [refused] });
    const at = registry.getFinding(same)!.triage!.at;
    await rest(first);
    commit({ "src/b.ts": "changed\n", "src/c.ts": "new\n" });

    const second = await start([same, moved, refused]);
    expect(handed((await call(second, "triage_next")).text)).toEqual([moved, refused]);
    expect(registry.getFinding(same)!.triage).toMatchObject({ at, note: "half", sessionId: second.id, sha: git("rev-parse", "dev").trim() });
  });
});

describe("the proposals of a triage", () => {
  it("close 1 to 5 findings it saw in the code, each in one proposal, and start nothing", async () => {
    const ids = Array.from({ length: 7 }, (_, i) => add(`Finding ${i}`));
    const s = await start(ids);
    const propose = (findings: string[], more: Record<string, unknown> = {}) => call(s, "delegate_task", { title: "Fix", task: "text", findings, ...more });
    expect((await propose([ids[0]!])).text).toContain("no verdict");
    await record(s, ...ids.slice(0, 6).map((id) => ({ id, verdict: "present", harm: "high" })), fixed(ids[6]!));

    expect((await propose([])).text).toContain("1 to 5");
    expect((await propose(ids.slice(0, 6))).text).toContain("1 to 5");
    expect((await propose([ids[0]!, ids[6]!])).text).toContain(`finding ${ids[6]} has no verdict`);
    expect((await propose(ids.slice(0, 2))).error).toBe(false);
    const [first] = registry.listDelegations(s.id);
    expect((await propose([ids[1]!, ids[2]!])).text).toContain("already waits");
    expect((await propose([ids[1]!, ids[2]!], { replaces: first!.id })).error).toBe(false);

    expect(registry.listDelegations(s.id).map((d) => d.status)).toEqual(["replaced", "proposed"]);
    expect(registry.listFindings(reporter.id).every((f) => f.status === "open")).toBe(true);
    const overview = (await call(s, "triage_next")).text;
    expect(overview).toMatch(/Still to propose [^\n]*\(4\)/);
    expect(overview).toMatch(/waits for the operator \(2\)/);
  });
});

describe("the operator's decision", () => {
  it("confirms the solved ones together, takes it back, and touches nothing else", async () => {
    const [a, b, there] = [add("A"), add("B"), add("There")];
    const s = await start([a, b, there]);
    await record(s, fixed(a), { ...fixed(b), verdict: "obsolete" }, { id: there, verdict: "partial", harm: "low", note: "the rest" });

    expect(ctl.decide("confirm", { ids: [a, b, there] }).ids.sort()).toEqual([a, b].sort());
    expect(registry.getFinding(a)).toMatchObject({ status: "resolved", triage: { verdict: "fixed" } });
    expect(registry.getFinding(there)).toMatchObject({ status: "open", triage: { note: "the rest" } });
    expect(registry.getSession(reporter.id)!.openFindings).toBe(1);

    expect(ctl.decide("undo", { ids: [a, there] })).toEqual({ ids: [a] });
    expect(registry.getSession(reporter.id)!.openFindings).toBe(2);
    expect(ctl.decide("reject", { ids: [a] })).toEqual({ ids: [a] });
    expect(ctl.decide("confirm", { ids: [a] })).toEqual({ ids: [] });
    expect(registry.getFinding(a)).toMatchObject({ status: "open", triage: { rejected: true } });
  });

  it("does not offer to confirm again a finding that came back after the confirmation", async () => {
    const id = add("A");
    const s = await start([id]);
    await record(s, fixed(id));
    ctl.decide("confirm", { ids: [id] });
    const seer = registry.createSession({ projectId: reporter.projectId, name: "seer", task: "t", worktreePath: "", branch: "seer" });
    registry.addFindingSighting(id, seer.id, ["src/a.ts:1"]);

    const back = registry.getFinding(id)!;
    expect(back).toMatchObject({ status: "open", recurrence: { prs: [] } });
    expect(triageClosable(back)).toBe(false);
    expect(ctl.decide("confirm", { ids: [id] })).toEqual({ ids: [] });
  });

  it("does not reopen a finding that merged work resolved, and refuses a malformed request", () => {
    const id = add("Merged");
    registry.fileFindingsTo([id], "t1");
    registry.resolveFindingsOf([id], "t1", ["https://github.com/a/b/pull/1"]);
    expect(ctl.decide("undo", { ids: [id] })).toEqual({ ids: [] });
    expect(() => ctl.decide("confirm", { ids: [] })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => ctl.decide("close", { ids: [id] })).toThrow(expect.objectContaining({ status: 404 }));
  });
});
