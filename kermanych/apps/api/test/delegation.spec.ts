// apps/api/test/delegation.spec.ts
// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md) from the proposal to the author's
// message: the real registry, MCP service and supervisor over a fake runtime and a fake cloud. Only
// the pull requests' state is stubbed (`prOutcome`; its host reading is supervisor.pr-merged.spec).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@kermanych/cloud";
import { DELEGATION_STOP_GRACE_MS, FEATURE_PORT_CARD_KIND, OPEN_DELEGATIONS_LIMIT, proposedDelegationId, unwrapKermanychMessage, type PrCheck, type RpcEvent, type Session } from "@kermanych/core";
import type { AuthService } from "../src/auth/auth.service";
import type { ModelsService } from "../src/models/models.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { DeviceApi } from "../src/device/device.contract";
import { WorktreeService } from "../src/worktree/worktree.service";

type FakeChild = { prompts: string[]; emit: (e: RpcEvent) => void };
const spawns: FakeChild[] = [];
vi.mock("../src/runtime/agent-runtime", () => {
  class FakeRuntime {
    prompts: string[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit() {}
    async start() {}
    isAlive() {
      return this.alive;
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
    async getState() {
      return { isStreaming: false, sessionFile: "/tmp/kmq-delegation-none.jsonl" };
    }
    async switchSession() {}
    async setThinkingLevel() {}
    async getAllMessages() {
      return [];
    }
    async getSubagents() {
      return [];
    }
    async stop() {
      this.alive = false;
    }
  }
  return {
    createRuntime: () => {
      const child = new FakeRuntime();
      spawns.push(child);
      return child;
    },
  };
});

const cards = new Map<string, Task>();
vi.mock("@kermanych/cloud", () => ({
  getTask: async (_c: unknown, id: string) => cards.get(id),
  claimTaskForLaunch: async (_c: unknown, id: string, userId: string) => {
    const t = cards.get(id);
    return t && { ...t, status: "queued", assigneeId: userId };
  },
  releaseLaunchClaim: async () => {},
  patchTask: async () => {},
  listProjects: async () => [],
  listTaskVersions: async (_c: unknown, ids: string[]) => ids.filter((id) => cards.has(id)).map((id) => ({ id, updatedAt: "" })),
}));

import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import { DelegationService, readFiledCard } from "../src/delegation/delegation.service";
import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { stubSkills } from "./skills-stub";

const USER = "u1";
const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
type CallResult = { content: { text: string }[]; isError?: boolean };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-delegation-"));
  spawns.length = 0;
  cards.clear();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// The document half of the git service is the real one, over real files.
const files = new WorktreeService();

function services(registry: RegistryService) {
  const worktree = {
    readFileContent: files.readFileContent.bind(files),
    fileCommit: files.fileCommit.bind(files),
    placeDoc: files.placeDoc.bind(files),
    commitPaths: files.commitPaths.bind(files),
    isGitRepo: async () => true,
    addWorktree: async () => undefined,
    removeWorktree: async () => undefined,
    removeBranch: async () => undefined,
    listBranches: async () => [],
    refExists: async () => false,
    currentBranch: async () => "dev",
    forkStart: async (_r: string, base: string) => ({ ref: base, stale: false }),
    createBranchHere: async () => undefined,
    forkPoint: async () => "abc",
    changedFiles: async () => [],
    originUrl: async () => "",
    hasUncommitted: async () => false,
  };
  const auth = { current: () => ({ userId: USER, accessToken: "t" }), cloudClient: () => ({}) } as unknown as AuthService;
  const browser = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi, http);
  const models = { validModel: async (m: string | undefined) => m, provider: async () => undefined } as unknown as ModelsService;
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, auth, stubSkills(), models, undefined, browser);
  const pulls = new Map<string, PrCheck>();
  vi.spyOn(sup, "prOutcome").mockImplementation(async (id) => pulls.get(id) ?? { state: "not_found" });
  const svc = new DelegationService(registry, sup, auth, browser);
  const call = async (sessionId: string, name: string, args: unknown): Promise<CallResult> =>
    ((await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: CallResult }).result;
  const tools = async (sessionId: string): Promise<string[]> =>
    ((await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  return { registry, sup, svc, pulls, call, tools };
}

function make() {
  const registry = new RegistryService(join(dir, "k.sqlite"));
  registry.upsertProject({ id: "be", name: "BE", localRepoPath: dir, workspaceId: "w", defaultBranch: "dev", defaultModel: "opus" });
  registry.upsertProject({ id: "fe", name: "FE", localRepoPath: dir, workspaceId: "w", defaultBranch: "dev" });
  registry.upsertProject({ id: "other", name: "Other", localRepoPath: dir, workspaceId: "w2" });
  registry.upsertProject({ id: "far", name: "Far", localRepoPath: "", workspaceId: "w" });
  const author = registry.createSession({ projectId: "be", name: "Audit", task: "Audit", worktreePath: dir, branch: "feature/audit", baseBranch: "dev", model: "opus", status: "done" });
  registry.updateSession(author.id, { ompSessionFile: join(dir, "author.jsonl") });
  return { ...services(registry), author: author.id };
}
type Harness = ReturnType<typeof make>;

const finding = (h: Harness, title: string) =>
  h.registry.addFinding(h.author, { title, kind: "bug", context: "c", evidence: [`src/${title}.ts:1`], acceptanceCriteria: ["fixed"] }).id;

async function propose(h: Harness, args: Record<string, unknown> = {}): Promise<string> {
  const r = await h.call(h.author, "delegate_task", { title: "Fix the filter", task: "Fix src/filter.ts:12.", ...args });
  expect(r.isError, r.content[0]!.text).toBeUndefined();
  return proposedDelegationId(r.content[0]!.text)!;
}

// The operator's «Запустити»: the card the UI creates, its record, and a session that runs it.
function launch(h: Harness, id: string, over: Partial<Session> = {}): string {
  const d = h.registry.getDelegation(id)!;
  const taskId = `card-${id}`;
  cards.set(taskId, { id: taskId } as Task);
  h.svc.filed(id, { taskId, title: d.title, description: d.text, projectIds: d.projectIds, model: "sonnet", effort: "low" });
  const s = h.registry.createSession({ projectId: d.projectIds[0]!, taskId, name: d.title, task: d.text, worktreePath: dir, branch: "fix/filter", model: "sonnet", status: "thinking" });
  h.registry.updateSession(s.id, over);
  return s.id;
}

const merged = (n: number): PrCheck => ({ state: "merged", number: n, url: `https://github.com/o/r/pull/${n}` });
const settle = async (h: Harness) => {
  await h.svc.tick();
  await turn();
};
// What Kermanych sent to agents, unmarked.
const sent = () => spawns.flatMap((c) => c.prompts).map((p) => unwrapKermanychMessage(p) ?? p);

describe("proposing", () => {
  it("lists the tool to a session that may delegate and the report to an executor, never both", async () => {
    const h = make();
    expect(await h.tools(h.author)).toContain("delegate_task");
    const chat = h.registry.createSession({ projectId: "be", name: "c", task: "", worktreePath: "", branch: "", worktree: false, kind: "chat" });
    expect(await h.tools(chat.id)).toContain("delegate_task");
    const minion = h.registry.createSession({ projectId: "be", name: "m", task: "", worktreePath: "", branch: "m", minion: true });
    expect(await h.tools(minion.id)).not.toContain("delegate_task");

    const executor = launch(h, await propose(h));
    const listed = await h.tools(executor);
    expect(listed).toContain("report_delegation");
    expect(listed).not.toContain("delegate_task");
    expect((await h.call(executor, "delegate_task", { title: "t", task: "x" })).content[0]!.text).toContain("not delegated further");
    expect((await h.call(h.author, "report_delegation", { summary: "x" })).isError).toBe(true);
  });

  it("starts nothing, shows the card and offers the project's model", async () => {
    const h = make();
    const id = await propose(h, { repositories: ["FE", "BE"] });
    expect(h.svc.list(h.author)).toMatchObject([{ id, status: "proposed", projectIds: ["fe", "be"], text: "Fix src/filter.ts:12." }]);
    expect(h.registry.getSession(h.author)!.delegations).toEqual({ total: 1, proposed: 1 });
    expect(h.registry.listSessions()).toHaveLength(1);
    // Its own repository when it names none, on that project's default model.
    await propose(h);
    expect(h.svc.list(h.author)[1]).toMatchObject({ projectIds: ["be"], model: "opus" });
    expect(spawns).toHaveLength(0);
  });

  it("refuses what cannot run: a foreign or unbound repository, a finding that is not open", async () => {
    const h = make();
    const text = async (args: Record<string, unknown>) => {
      const r = await h.call(h.author, "delegate_task", { title: "t", task: "x", ...args });
      expect(r.isError).toBe(true);
      return r.content[0]!.text;
    };
    expect(await text({ repositories: ["Other"] })).toContain("«BE», «FE»");
    expect(await text({ repositories: ["Far"] })).toContain("no repository «Far»");
    expect(await text({ findings: ["nope"] })).toContain("no finding nope");
    const f = finding(h, "gone");
    h.registry.resolveFinding(h.author, f, { status: "dismissed" });
    expect(await text({ findings: [f] })).toContain("already dismissed");
    expect(h.svc.list(h.author)).toEqual([]);
  });

  it("caps the proposals that wait, and a replaced one can no longer be launched", async () => {
    const h = make();
    const first = await propose(h);
    for (let i = 1; i < OPEN_DELEGATIONS_LIMIT; i++) await propose(h);
    expect((await h.call(h.author, "delegate_task", { title: "t", task: "x" })).isError).toBe(true);
    const second = await propose(h, { replaces: first });
    expect(h.registry.getDelegation(first)!.status).toBe("replaced");
    expect(() => h.svc.reject(first)).toThrow("not waiting");
    expect(() => launch(h, first)).toThrow("not waiting");
    h.svc.reject(second);
    expect((await h.call(h.author, "delegate_task", { title: "t", task: "x", replaces: second })).content[0]!.text).toContain("rejected");
  });
});

describe("launching", () => {
  it("links the card, remembers the model for the project and files the findings, freeing their slots", async () => {
    const h = make();
    const f = finding(h, "filter");
    const executor = launch(h, await propose(h, { findings: [f] }));
    expect(h.registry.getSession(executor)!.delegatedBy).toBe(h.author);
    expect(h.registry.getFinding(f)).toMatchObject({ status: "filed", target: { kind: "board" } });
    expect(h.registry.countOpenFindings(h.author)).toBe(0);
    await settle(h);
    expect(h.svc.list(h.author)).toMatchObject([{ status: "running", executorId: executor, model: "sonnet", effort: "low" }]);
    // The next proposal in the project offers the operator's last choice, not the project's default.
    await propose(h);
    expect(h.svc.list(h.author)[1]).toMatchObject({ status: "proposed", model: "sonnet", effort: "low" });
  });

  it("tells the executor whose task it runs and how to report", async () => {
    const h = make();
    const id = await propose(h);
    const task = { id: "t1", projectId: "be", title: "Fix the filter", description: "Fix src/filter.ts:12.", status: "backlog", createdBy: USER, worktree: true, model: "sonnet" } as Task;
    cards.set("t1", task);
    h.svc.filed(id, { taskId: "t1", title: task.title, description: task.description!, projectIds: ["be"], model: "sonnet" });
    const s = await h.sup.createSessionFromTask("t1", USER);
    expect(s.model).toBe("sonnet");
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatch(/^Fix src\/filter\.ts:12\.[\s\S]*session «Audit»[\s\S]*`report_delegation`/);
  });

  it("records a repeated filing once and refuses another card", async () => {
    const h = make();
    const id = await propose(h);
    cards.set("a", { id: "a" } as Task);
    const card = { taskId: "a", title: "T", description: "Shorter.", projectIds: ["fe"] };
    expect(h.svc.filed(id, card)).toMatchObject({ status: "filed", edited: true, text: "Shorter.", projectIds: ["fe"] });
    expect(h.svc.filed(id, card).taskId).toBe("a");
    expect(() => h.svc.filed(id, { ...card, taskId: "b" })).toThrow("not waiting");
    expect(readFiledCard({ taskId: "a", title: "T", description: "", projectIds: [] })).toContain("projectIds");
    await settle(h);
    expect(h.svc.list(h.author)[0]!.status).toBe("filed");
  });
});

// Decision 13: the documents reach the executor's branch as the operator approved them.
describe("the documents", () => {
  const DOC = "docs/specs/plan.md";
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  const write = (root: string, text: string) => {
    mkdirSync(join(root, "docs/specs"), { recursive: true });
    writeFileSync(join(root, DOC), text);
  };

  // The author in a worktree of its own; the executor's is a repository `prepare` fills.
  async function run(prepare: (tree: string) => void, over: { projectId?: string; repositories?: string[]; card?: Partial<Task> } = {}) {
    const h = make();
    const mine = join(dir, "author");
    write(mine, "# Plan\n\nApproved.\n");
    h.registry.updateSession(h.author, { worktreePath: mine });
    const id = await propose(h, { documents: [`./${DOC}`], ...(over.repositories ? { repositories: over.repositories } : {}) });
    // What the author writes afterwards is not what was approved.
    write(mine, "# Plan\n\nChanged later.\n");
    const projectId = over.projectId ?? "be";
    let tree = "";
    const seedTree = (at: string) => {
      tree = at;
      mkdirSync(at, { recursive: true });
      git(at, "init", "-q");
      git(at, "config", "user.email", "a@b.c");
      git(at, "config", "user.name", "A");
      git(at, "commit", "-q", "--allow-empty", "-m", "base");
      prepare(at);
    };
    const fake = (h.sup as unknown as { worktree: { addWorktree: (repo: string, at: string) => Promise<unknown> } }).worktree;
    fake.addWorktree = async (_repo, at) => seedTree(at);
    if (over.card?.worktree === false) {
      const checkout = join(dir, "checkout");
      seedTree(checkout);
      h.registry.upsertProject({ id: projectId, name: "BE", localRepoPath: checkout, workspaceId: "w", defaultBranch: "dev" });
    }
    const task = { id: "t1", projectId, title: "Step 1", description: "Do step 1.", status: "backlog", createdBy: USER, worktree: true, model: "sonnet", ...over.card } as Task;
    cards.set("t1", task);
    h.svc.filed(id, { taskId: "t1", title: task.title, description: task.description!, projectIds: [projectId] });
    await h.sup.createSessionFromTask("t1", USER);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    return { h, tree, prompt: sent()[0]! };
  }

  it("commits the approved text to the executor's branch, and nothing else that lies in the tree", async () => {
    const { tree, prompt } = await run((at) => writeFileSync(join(at, "setup.log"), "x"));
    expect(readFileSync(join(tree, DOC), "utf8")).toBe("# Plan\n\nApproved.\n");
    expect(git(tree, "show", "--name-only", "--format=%B", "HEAD")).toMatch(/^docs: add the task document\n\nCo-Authored-By: Kermanych <[^\n]*\n+docs\/specs\/plan\.md\n$/);
    expect(git(tree, "status", "--porcelain").trim()).toBe("?? setup.log");
    expect(prompt).toContain(`In your working tree already: \`${DOC}\``);
    expect(prompt).not.toContain("Approved.");
  });

  it("never overwrites the version an earlier task left on the base", async () => {
    const { tree, prompt } = await run((at) => {
      write(at, "# Plan\n\nStep 0 verified.\n");
      git(at, "add", "-A");
      git(at, "commit", "-q", "-m", "step 0");
    });
    expect(readFileSync(join(tree, DOC), "utf8")).toContain("Step 0 verified.");
    expect(git(tree, "log", "-1", "--format=%s").trim()).toBe("step 0");
    expect(prompt).toContain("Approved.");
    expect(prompt).toContain("another version");
  });

  it("goes into the prompt when the executor works in another repository", async () => {
    const { tree, prompt } = await run(() => {}, { projectId: "fe", repositories: ["FE"] });
    expect(git(tree, "ls-files").trim()).toBe("");
    expect(prompt).toMatch(/Not in your working tree[\s\S]*Approved\./);
  });

  it("is committed to the session's branch in the operator's own checkout too, but a reader's launch writes nothing", async () => {
    const own = await run(() => {}, { card: { worktree: false } });
    expect(own.tree).toBe(join(dir, "checkout"));
    expect(git(own.tree, "log", "-1", "--format=%s").trim()).toBe("docs: add the task document");
    spawns.length = 0;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    const reader = await run(() => {}, { card: { worktree: false, kind: FEATURE_PORT_CARD_KIND } });
    expect(git(reader.tree, "status", "--porcelain").trim()).toBe("");
    expect(git(reader.tree, "log", "--format=%s").trim()).toBe("base");
    expect(reader.prompt).toContain("Approved.");
  });

  it("refuses what is not a document of this session", async () => {
    const h = make();
    writeFileSync(join(dir, "empty.md"), " \n");
    writeFileSync(join(dir, "long.md"), "x".repeat(100_001));
    for (const [path, why] of [["docs/none.md", "no document docs/none.md"], ["../x.md", "no document"], ["/etc/x.md", "no document"], ["empty.md", "no text"], ["long.md", "longer than"], ["src/a.ts", "prose files only"]]) {
      const r = await h.call(h.author, "delegate_task", { title: "t", task: "x", documents: [path] });
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain(why);
    }
    expect(h.svc.list(h.author)).toEqual([]);
  });

  it("keeps the limit when proposals with documents come at once", async () => {
    const h = make();
    write(dir, "# Plan\n");
    const all = await Promise.all(Array.from({ length: OPEN_DELEGATIONS_LIMIT + 2 }, () => h.call(h.author, "delegate_task", { title: "t", task: "x", documents: [DOC] })));
    expect(all.filter((r) => r.isError)).toHaveLength(2);
  });
});

describe("the result", () => {
  it("reaches a free author after the merge, once, and resolves the findings", async () => {
    const h = make();
    const f = finding(h, "filter");
    const executor = launch(h, await propose(h, { findings: [f] }), { prOpened: true });
    await h.call(executor, "report_delegation", { summary: "Filter fixed.", deviations: "Kept the old flag." });
    h.pulls.set(executor, merged(359));
    // The PR is merged, but the executor still talks.
    await settle(h);
    expect(sent()).toEqual([]);

    h.registry.updateSession(executor, { status: "in_review" });
    await settle(h);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain("#359 https://github.com/o/r/pull/359 (merged)");
    expect(sent()[0]).toContain("Kept the old flag.");
    expect(h.registry.getFinding(f)).toMatchObject({ status: "resolved", prs: ["https://github.com/o/r/pull/359"] });

    await settle(h);
    expect(sent()).toHaveLength(1);
    expect(h.svc.list(h.author)[0]).toMatchObject({ status: "merged", deliveredAt: expect.any(String) });
  });

  it("holds results while the author works and gives them all in one message", async () => {
    const h = make();
    const [a, b, c] = [await propose(h, { title: "One" }), await propose(h, { title: "Two" }), await propose(h, { title: "Three" })];
    h.svc.reject(c);
    await settle(h);
    // A rejection alone wakes nobody.
    expect(sent()).toEqual([]);
    h.registry.updateSession(h.author, { status: "waiting_input" });
    for (const [i, id] of [a, b].entries()) h.pulls.set(launch(h, id, { prOpened: true, status: "in_review" }), merged(i + 1));
    await settle(h);
    expect(h.svc.list(h.author).map((d) => d.status)).toEqual(["merged", "merged", "rejected"]);
    expect(sent()).toEqual([]);

    h.registry.updateSession(h.author, { status: "done" });
    await settle(h);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatch(/The results of 2 tasks[\s\S]*One[\s\S]*Two[\s\S]*rejected[\s\S]*Three/);
  });

  it("survives a restart of Kermanych between the merge and the message", async () => {
    const h = make();
    h.registry.updateSession(h.author, { status: "stopped" });
    h.pulls.set(launch(h, await propose(h), { prOpened: true, status: "in_review" }), merged(5));
    await settle(h);
    // A stopped author is the operator's to continue.
    expect(sent()).toEqual([]);

    const again = { ...services(new RegistryService(join(dir, "k.sqlite"))), author: h.author };
    await settle(again);
    expect(sent()).toEqual([]);
    again.registry.updateSession(h.author, { status: "done" });
    await settle(again);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain("pull/5");
  });

  it("stays on the card of a finished author", async () => {
    const h = make();
    h.registry.updateSession(h.author, { status: "merged", worktreePath: "" });
    h.pulls.set(launch(h, await propose(h), { prOpened: true, status: "merged" }), merged(5));
    await settle(h);
    expect(sent()).toEqual([]);
    const [d] = h.svc.list(h.author);
    expect(d).toMatchObject({ status: "merged", pulls: [{ number: 5 }] });
    expect(d).not.toHaveProperty("deliveredAt");
  });

  it("is a closed pull request, which opens the findings again", async () => {
    const h = make();
    const f = finding(h, "filter");
    const executor = launch(h, await propose(h, { findings: [f] }), { prOpened: true, status: "in_review" });
    h.pulls.set(executor, { state: "closed", number: 8, url: "https://github.com/o/r/pull/8" });
    await settle(h);
    expect(sent()[0]).toContain("NOT merged");
    expect(h.registry.getFinding(f)).toMatchObject({ status: "open" });
    expect(h.registry.getFinding(f)).not.toHaveProperty("target");

    // The operator sends the executor back to work, and that ends in a merge: news again.
    h.registry.updateSession(h.author, { status: "done" });
    h.registry.updateSession(executor, { status: "thinking" });
    await settle(h);
    expect(h.registry.getFinding(f)!.status).toBe("filed");
    h.pulls.set(executor, merged(9));
    h.registry.updateSession(executor, { status: "in_review" });
    await settle(h);
    expect(h.svc.list(h.author)[0]!.status).toBe("merged");
    expect(h.registry.getFinding(f)!.status).toBe("resolved");
  });

  it("is a stop that lasts, a deleted session, and a deleted card", async () => {
    const h = make();
    let now = Date.now();
    h.svc.now = () => now;
    const ids = [await propose(h, { title: "Stopped" }), await propose(h, { title: "Session deleted" }), await propose(h, { title: "Card deleted" })];
    const [stopped, deleted] = ids.map((id) => launch(h, id));
    await settle(h);
    h.registry.updateSession(stopped!, { status: "stopped" });
    await settle(h);
    expect(h.svc.list(h.author).map((d) => d.status)).toEqual(["running", "running", "running"]);

    now += DELEGATION_STOP_GRACE_MS;
    h.registry.removeSession(deleted!);
    cards.delete(`card-${ids[2]}`);
    await settle(h);
    expect(h.svc.list(h.author).map((d) => d.status)).toEqual(["stopped", "removed", "removed"]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatch(/Stopped[\s\S]*Session deleted[\s\S]*Card deleted/);
    // The deleted card's session still runs: that is not a new start.
    await settle(h);
    expect(h.svc.list(h.author)[2]!.status).toBe("removed");
  });

  it("does not read another account's missing cards as deleted", async () => {
    const h = make();
    launch(h, await propose(h));
    await settle(h);
    cards.clear();
    const d = h.registry.listDelegations(h.author)[0]!;
    h.registry.saveDelegation({ ...d, filedBy: "someone-else" });
    await settle(h);
    expect(h.svc.list(h.author)[0]!.status).toBe("running");
  });
});

describe("the registry", () => {
  it("drops an author's delegations with it, but keeps an executor an executor", async () => {
    const h = make();
    await propose(h);
    const executor = launch(h, await propose(h));
    await settle(h);
    h.registry.removeSession(h.author);
    expect(h.registry.listDelegations(h.author)).toHaveLength(1);
    expect(await h.tools(executor)).not.toContain("delegate_task");
    h.registry.removeSession(executor);
    expect(h.registry.listDelegations(h.author)).toEqual([]);
  });
});
