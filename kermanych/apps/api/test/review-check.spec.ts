// apps/api/test/review-check.spec.ts
// «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): what «Створити ПР» does
// before the PR turn — the reviewer it starts and how, the verdict and the recheck that arrive as
// tool calls, the one round the doer gets, the `## Review` block the PR turn carries — and every
// way the check ends without holding the pull request back. Real in-memory registry, the real MCP
// service for the reviewer's tools, and a fake runtime the test drives through each turn.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REVIEW_TURN_CAP_MS, unwrapKermanychMessage, type ReviewCheck, type RpcEvent } from "@kermanych/core";
import { WorktreeService } from "../src/worktree/worktree.service";
import type { ModelsService } from "../src/models/models.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { DeviceApi } from "../src/device/device.contract";
import type { HostPull } from "../src/git-host";

type FakeChild = {
  opts: Record<string, unknown>;
  prompts: string[];
  alive: boolean;
  emit: (e: RpcEvent) => void;
  exit: (code: number | null, reason: string, cause?: string) => void;
};
const spawns: FakeChild[] = [];
// Set: a child's start waits for it, and a child stopped meanwhile fails its start, as omp's does.
let startGate: Promise<void> | undefined;
vi.mock("../src/runtime/agent-runtime", () => {
  class FakeRuntime {
    prompts: string[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string, cause?: string) => void = () => {};
    constructor(public opts: Record<string, unknown>) {}
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: (code: number | null, reason: string, cause?: string) => void) {
      this.exit = cb;
    }
    private failStart: (e: Error) => void = () => {};
    async start() {
      if (!startGate) return;
      const { promise, reject } = Promise.withResolvers<never>();
      this.failStart = reject;
      await Promise.race([startGate, promise]);
    }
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
    answerUi() {}
    async getState() {
      return { isStreaming: false, sessionFile: "/tmp/kmq-review-check.jsonl" };
    }
    async switchSession() {}
    async setModel() {}
    async setThinkingLevel() {}
    async getAllMessages() {
      return [];
    }
    async getSubagents() {
      return [];
    }
    async stop() {
      this.alive = false;
      this.failStart(new Error("omp child exited"));
      this.exit(0, "stopped");
    }
  }
  return {
    createRuntime: (opts: Record<string, unknown>) => {
      const child = new FakeRuntime(opts);
      spawns.push(child as unknown as FakeChild);
      return child;
    },
  };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

const DIFF = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const answer = 41;\n+const answer = 42;\n";
const FIXED_DIFF = DIFF.replace("42", "43");

const blocker = { severity: "blocker", path: "src/a.ts", line: 1, title: "The button calls the wrong route", why: "Saving does nothing.", evidence: "src/a.ts:1 posts to /old", confidence: "high" };
const major = { severity: "major", path: "src/b.ts", line: 7, title: "One process per row", why: "A long list takes seconds.", evidence: "src/b.ts:7 spawns in the loop", confidence: "medium" };
const minor = { severity: "minor", path: "src/c.ts", title: "A duplicated helper", why: "Two copies drift.", evidence: "src/c.ts:3 repeats src/d.ts:9", confidence: "high" };

function make(registry = new RegistryService(":memory:")) {
  const worktree = {
    currentBranch: vi.fn().mockResolvedValue("main"),
    forkPoint: vi.fn().mockResolvedValue("abc123"),
    changedFiles: vi.fn().mockResolvedValue([{ path: "src/a.ts", added: 1, removed: 1 }]),
    diff: vi.fn().mockResolvedValue(DIFF),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    hasUncommitted: vi.fn().mockResolvedValue(false),
    fetchBranch: vi.fn().mockResolvedValue("skipped"),
    refExists: vi.fn().mockResolvedValue(false),
    behindCount: vi.fn().mockResolvedValue(0),
    originUrl: vi.fn().mockResolvedValue("git@github.com:o/r.git"),
    revParse: vi.fn().mockResolvedValue("abc123"),
  };
  const browser = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi, http);
  const models = { validModel: async (w: string | undefined) => w, provider: async () => "anthropic" } as unknown as ModelsService;
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, offlineAuth(), stubSkills(), models, undefined, browser);
  // The MCP endpoint answers JSON-RPC envelopes; these two are the shapes of the calls made here.
  const call = async (sessionId: string, name: string, args: unknown): Promise<CallResult> => {
    const answer = (await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: CallResult };
    return answer.result;
  };
  const tools = async (sessionId: string): Promise<string[]> => {
    const answer = (await browser.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } };
    return answer.result.tools.map((t) => t.name);
  };
  return { sup, registry, worktree, browser, call, tools };
}

// A finished agent session with code on its branch, as «Створити ПР» finds it.
function seed(registry: RegistryService) {
  const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  const s = registry.createSession({ projectId: g.id, name: "AAA", task: "Add feature X", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev", model: "claude-test", effort: "high" });
  registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "done" });
  return s.id;
}

// The reviewer is the read-only child; the doer's child has the full toolset.
const reviewer = () => spawns.find((c) => Array.isArray(c.opts.tools))!;
const doer = () => spawns.find((c) => !Array.isArray(c.opts.tools));
const reviewerRow = (registry: RegistryService) => registry.listSessions().find((x) => x.kind === "review")!;
const checkOf = (sup: SupervisorService, id: string): ReviewCheck | undefined => sup.snapshot().sessions.find((x) => x.id === id)!.check;

function turn(child: FakeChild, say?: string) {
  child.emit({ type: "agent_start" } as RpcEvent);
  if (say) {
    child.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: say } } as unknown as RpcEvent);
    child.emit({ type: "message_end", message: { role: "assistant" } } as unknown as RpcEvent);
  }
  child.emit({ type: "agent_end" } as RpcEvent);
}

// One reviewer turn that reports through `tool` before it ends.
async function reviewerTurn(h: ReturnType<typeof make>, tool: string, args: unknown): Promise<CallResult> {
  const child = reviewer();
  child.emit({ type: "agent_start" } as RpcEvent);
  const result = await h.call(reviewerRow(h.registry).id, tool, args);
  child.emit({ type: "agent_end" } as RpcEvent);
  return result;
}

const PR = "https://github.com/o/r/pull/7";

// The session's git host: `open` is the request that opens a pull request.
function hostOf(h: ReturnType<typeof make>) {
  const pull = (url: string): HostPull => ({ number: 7, url, state: "open", title: "t", headSha: "h", headBranch: "feature/aaa", base: "dev", createdAt: new Date().toISOString() });
  const open = vi.fn(async (repo: { path: string }) => pull(PR.replace("o/r", repo.path)));
  const listed: HostPull[] = [];
  vi.spyOn(h.sup, "prSource").mockImplementation(async (r) => ({
    provider: "github",
    token: "t",
    stored: null,
    remote: { provider: "github", host: "github.com", path: r.projectId === "p1" ? "o/r" : `o/${r.projectId}` },
    host: { provider: "github", host: "github.com", pullsByBranch: async () => listed, openPull: open } as never,
  }));
  return { open, listed, pull };
}

// The session's agent at work in its first turn, on the operator's message.
async function working(h: ReturnType<typeof make>, id: string): Promise<FakeChild> {
  await h.sup.sendMessage(id, "Add feature X. PR into dev.", "prompt");
  doer()!.emit({ type: "agent_start" } as RpcEvent);
  return doer()!;
}
const askPr = (h: ReturnType<typeof make>, id: string, args: Record<string, unknown> = {}) => h.call(id, "open_pull_request", { title: "feat: x", body: "b", ...args });
const end = (child: FakeChild) => child.emit({ type: "agent_end" } as RpcEvent);
const viewOf = (h: ReturnType<typeof make>, id: string) => h.sup.snapshot().sessions.find((x) => x.id === id)!;

beforeEach(() => {
  spawns.length = 0;
  startGate = undefined;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("«Створити ПР» checks the branch first", () => {
  it("starts «Ревізор» on the doer's model, read-only and unattended, and sends the PR turn only after its verdict", async () => {
    const h = make();
    const id = seed(h.registry);

    await h.sup.createPullRequest(id);

    // Only the reviewer runs: the PR turn has not gone out.
    expect(spawns).toHaveLength(1);
    const child = reviewer();
    expect(child.opts).toMatchObject({ cwd: "/tmp/wt", tools: ["read", "grep", "glob"], model: "claude-test", thinking: "high" });
    expect(child.opts.fork).toBeUndefined();
    expect(child.opts.hostTools).toBeUndefined();
    expect(child.opts.mcp).toMatchObject({ name: "kermanych" });
    const row = reviewerRow(h.registry);
    expect(row).toMatchObject({ kind: "review", parentSessionId: id, model: "claude-test", effort: "high" });
    expect(child.prompts[0]).toContain("Add feature X");
    expect(child.prompts[0]).toContain("+const answer = 42;");
    expect(child.prompts[0]).toContain("`report_review`");
    expect(h.worktree.diff).toHaveBeenCalledWith("/tmp/wt", "abc123");
    expect(checkOf(h.sup, id)).toMatchObject({ trigger: "pr", state: "reviewing", reviewerSessionId: row.id });
    // Its tools: the two reports and the findings — no browser, no preview, no PR tools.
    expect((await h.tools(row.id)).sort()).toEqual(["list_findings", "read_findings", "report_finding", "report_recheck", "report_review"]);

    const reported = await reviewerTurn(h, "report_review", { verdict: "approve", findings: [] });
    expect(reported.isError).toBeFalsy();

    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const pr = doer()!.prompts[0]!;
    expect(pr).toMatch(/open_pull_request/);
    expect(pr).toContain("## Review\n\nChecked by Kermanych's reviewer agent before this pull request: no blocker or major finding.");
    expect(checkOf(h.sup, id)).toMatchObject({ state: "passed", verdict: "approve" });
    // The log says how the check ended, with the PR turn it rides — also in a session woken for it.
    const log = h.sup.getTranscript(id);
    const said = log.findIndex((e) => e.kind === "notice" && e.code === "check_passed");
    // The row is Kermanych's own message: the child got it under the mark, the log shows the text.
    expect(log[said - 1]).toMatchObject({ kind: "user_text", from: "kermanych", text: unwrapKermanychMessage(pr) });
    // The reviewer is history: stopped, its row kept for its conversation.
    expect(child.alive).toBe(false);
    expect(reviewerRow(h.registry).status).toBe("merged");
  });

  it("hands every finding to the doer for one round, has the same reviewer check the serious ones, and lists what stayed open first", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);

    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker, major, minor] });

    // The doer gets all the findings in one message, and no PR turn yet.
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const handoff = doer()!.prompts[0]!;
    expect(handoff).toContain("The button calls the wrong route");
    expect(handoff).toContain("One process per row");
    expect(handoff).toContain("A duplicated helper");
    expect(handoff).not.toMatch(/open_pull_request/);
    expect(checkOf(h.sup, id)?.state).toBe("fixing");
    expect(reviewer().alive).toBe(true);

    // The doer fixes one and disputes the other; the tree moved.
    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    turn(doer()!, "1. fixed — src/a.ts:1\n2. disputed — the list is capped at ten rows.\n3. left — src/d.ts is another team's.");

    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(2));
    const recheck = reviewer().prompts[1]!;
    expect(recheck).toContain("2. disputed — the list is capped at ten rows.");
    // The reviewer is not asked about the minor one.
    expect(recheck).not.toContain("3. [minor]");
    expect(recheck).toContain("src/a.ts");
    expect(recheck).toContain("`report_recheck`");
    expect(checkOf(h.sup, id)?.state).toBe("rechecking");

    // A recheck that leaves a finding out is refused; the full one settles the check.
    const partial = await h.call(reviewerRow(h.registry).id, "report_recheck", { results: [{ finding: 1, resolution: "fixed", note: "src/a.ts:1 posts to /new" }] });
    expect(partial.isError).toBe(true);
    await reviewerTurn(h, "report_recheck", {
      results: [
        { finding: 1, resolution: "fixed", note: "src/a.ts:1 posts to /new" },
        { finding: 2, resolution: "dispute_rejected", note: "src/b.ts:4 has no cap" },
      ],
    });

    await vi.waitFor(() => expect(doer()!.prompts).toHaveLength(2));
    const pr = doer()!.prompts[1]!;
    expect(pr).toMatch(/open_pull_request/);
    expect(pr).toContain("1 fixed, 0 disputed and accepted, 1 not closed");
    expect(pr.indexOf("**Not closed**")).toBeLessThan(pr.indexOf("**Fixed**"));
    const check = checkOf(h.sup, id)!;
    expect(check.state).toBe("unresolved");
    expect(check.findings.map((f) => f.resolution)).toEqual(["fixed", "dispute_rejected", undefined]);
    expect(check.findings[2]).toMatchObject({ answer: "left", answerNote: "src/d.ts is another team's." });
    expect(pr).toContain("A duplicated helper Agent: src/d.ts is another team's.");
    // The second reviewer turn ran in the same child: one reviewer for the whole check.
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
    // What the next start reads back, and what «Аналітика» counts.
    expect(h.registry.latestChecks().get(id)).toEqual(check);
    expect(h.registry.analyticsRows(["p1"], "2000-01-01T00:00:00.000Z", new Date().toISOString()).checks).toEqual([
      { sessionId: id, state: "unresolved", startedAt: check.startedAt, findings: { blocker: 1, major: 1, minor: 1 }, fixed: 1, disputeAccepted: 0, unresolved: 1, minor: { fixed: 0, left: 1, unanswered: 0 } },
    ]);
  });

  // docs/specs/2026-12-26-minor-review-findings.md
  it("gives the doer one turn on minor findings alone, then opens the PR with no recheck", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [minor, { ...minor, title: "A stale comment" }, { ...minor, title: "A missing test" }] });

    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(doer()!.prompts[0]).toContain("A stale comment");
    expect(doer()!.prompts[0]).not.toMatch(/open_pull_request/);
    expect(checkOf(h.sup, id)?.state).toBe("fixing");
    // Nothing is left for the reviewer: it does not wait through the turn.
    expect(reviewer().alive).toBe(false);

    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    turn(doer()!, "1. fixed — src/c.ts:3\n2. left — wrong, the comment is right");

    await vi.waitFor(() => expect(doer()!.prompts).toHaveLength(2));
    expect(reviewer().prompts).toHaveLength(1);
    expect(checkOf(h.sup, id)).toMatchObject({ state: "passed", verdict: "approve" });
    expect(checkOf(h.sup, id)!.findings.map((f) => [f.answer, f.resolution])).toEqual([["fixed", undefined], ["left", undefined], ["unanswered", undefined]]);
    const pr = doer()!.prompts[1]!;
    expect(pr).toMatch(/open_pull_request/);
    expect(pr).toContain("A stale comment Agent: wrong, the comment is right");
    expect(pr).toContain("fixed according to the agent (not checked again)");
  });

  it("after the operator's own ⚖ the turn on minor findings opens nothing, and «Створити ПР» does not review those fixes again", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.reviewSession(id);
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [minor] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    turn(doer()!, "1. fixed — src/c.ts:3");
    await vi.waitFor(() => expect(checkOf(h.sup, id)?.state).toBe("passed"));
    await tick();
    expect(doer()!.prompts).toHaveLength(1);

    await h.sup.createPullRequest(id);
    expect(doer()!.prompts).toHaveLength(2);
    expect(doer()!.prompts[1]).toMatch(/open_pull_request/);
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
  });

  it("«Пропустити» during the turn on minor findings ends the wait: the review stands, with no answers", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [minor] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    doer()!.emit({ type: "agent_start" } as RpcEvent);

    await h.sup.skipCheck(id);

    expect(checkOf(h.sup, id)).toMatchObject({ state: "passed", findings: [{ answer: "unanswered" }] });
    expect(doer()!.prompts).toHaveLength(2);
    expect(doer()!.prompts[1]).toContain("**Minor, no answer from the agent**");
    // The end of the turn it cut short starts nothing more.
    end(doer()!);
    await tick();
    expect(doer()!.prompts).toHaveLength(2);
  });

  it("goes straight to the PR turn for a branch that changes only documents, or with the project's switch off", async () => {
    const docs = make();
    const a = seed(docs.registry);
    docs.worktree.changedFiles.mockResolvedValue([{ path: "docs/specs/x.md", added: 5, removed: 0 }]);
    await docs.sup.createPullRequest(a);
    expect(reviewerRow(docs.registry)).toBeUndefined();
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
    expect(doer()!.prompts[0]).not.toContain("## Review");
    expect(checkOf(docs.sup, a)).toBeUndefined();

    spawns.length = 0;
    const off = make();
    const b = seed(off.registry);
    off.registry.setReviewCheckSettings("p1", { enabled: false });
    await off.sup.createPullRequest(b);
    expect(reviewerRow(off.registry)).toBeUndefined();
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
    expect(off.worktree.diff).not.toHaveBeenCalled();
  });

  it("does not run a second check on changes the operator's own review already read", async () => {
    const h = make();
    const id = seed(h.registry);
    // A file git does not know yet comes last in the diff, wherever its name sorts.
    const added = "diff --git a/src/0.ts b/src/0.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/0.ts\n@@ -0,0 +1 @@\n+export const zero = 0;\n";
    h.worktree.diff.mockResolvedValue(DIFF + added);

    const review = await h.sup.reviewSession(id);
    expect(review).toMatchObject({ kind: "review", parentSessionId: id });
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [] });
    await vi.waitFor(() => expect(checkOf(h.sup, id)).toMatchObject({ trigger: "manual", state: "passed" }));
    // The operator's own review opens no pull request.
    expect(doer()).toBeUndefined();

    // Committed since, the new file is listed in its alphabetical place: the same changes, so
    // the check stands.
    h.worktree.diff.mockResolvedValue(added + DIFF);
    await h.sup.createPullRequest(id);
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
    expect(doer()!.prompts[0]).toContain("## Review\n\nChecked by Kermanych's reviewer agent");

    // New work on the branch is checked again.
    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    turn(doer()!);
    await h.sup.createPullRequest(id);
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(2);
  });
});

describe("a check never holds the pull request back", () => {
  it("the finish sheet's «без перевірки» opens the PR with the skip written in it", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id, { skipCheck: true });
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(doer()!.prompts[0]).toContain("## Review\n\n");
    expect(doer()!.prompts[0]).toMatch(/## Review\n\n[^\n]*skipped/i);
    expect(checkOf(h.sup, id)).toMatchObject({ state: "skipped", reason: "operator_skip" });
  });

  it("«Пропустити» during the review stops the reviewer and sends the PR turn", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    await expect(h.sup.createPullRequest(id)).rejects.toMatchObject({ code: "check_running" });

    await h.sup.skipCheck(id);

    expect(reviewer().alive).toBe(false);
    expect(checkOf(h.sup, id)).toMatchObject({ state: "skipped", reason: "operator_skip" });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
    await expect(h.sup.skipCheck(id)).rejects.toMatchObject({ code: "check_not_running" });
  });

  it("a check skipped or cancelled while its reviewer starts leaves no reviewer at work", async () => {
    for (const [how, when] of [["skip", "before the process"], ["skip", "process starting"], ["message", "process starting"]] as const) {
      spawns.length = 0;
      const gate = Promise.withResolvers<void>();
      const h = make();
      const id = seed(h.registry);
      startGate = gate.promise;
      const reviewing = Promise.withResolvers<void>();
      const save = h.registry.saveCheck.bind(h.registry);
      vi.spyOn(h.registry, "saveCheck").mockImplementation((c) => {
        save(c);
        reviewing.resolve();
      });
      const outcome = h.sup.createPullRequest(id).then(() => "ok", (e: Error) => e.message);
      await reviewing.promise;
      if (when === "process starting") await vi.waitFor(() => expect(reviewer()).toBeDefined());
      else expect(reviewer()).toBeUndefined();
      const child = reviewer();
      startGate = undefined;

      if (how === "skip") await h.sup.skipCheck(id);
      else await h.sup.sendMessage(id, "wait, one more thing", "prompt");
      expect(await outcome).toBe("ok");
      gate.resolve();
      await tick();

      if (child) expect(child).toMatchObject({ alive: false, prompts: [] });
      else expect(reviewer()).toBeUndefined();
      expect(reviewerRow(h.registry)).toBeUndefined();
      const check = checkOf(h.sup, id)!;
      expect(check.state).toBe(how === "skip" ? "skipped" : "cancelled");
      expect(check.reviewerSessionId).toBeUndefined();
      // One turn for the agent: the PR turn after a skip, the operator's own message after a cancel.
      expect(doer()!.prompts).toHaveLength(1);
      expect(/open_pull_request/.test(doer()!.prompts[0]!)).toBe(how === "skip");
    }
  });

  it("a reviewer that ends its turn without a verdict, dies, or runs past the cap leaves the PR to open with a note", async () => {
    const silent = make();
    const a = seed(silent.registry);
    await silent.sup.createPullRequest(a);
    turn(reviewer(), "APPROVE, looks fine.");
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(checkOf(silent.sup, a)).toMatchObject({ state: "failed", reason: "no_verdict" });
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
    expect(doer()!.prompts[0]).toMatch(/## Review\n\n[^\n]*without a verdict/);

    spawns.length = 0;
    const dead = make();
    const b = seed(dead.registry);
    await dead.sup.createPullRequest(b);
    reviewer().emit({ type: "agent_start" } as RpcEvent);
    reviewer().alive = false;
    reviewer().exit(1, "omp exited with code 1");
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(checkOf(dead.sup, b)).toMatchObject({ state: "failed", reason: "reviewer_error", detail: "omp exited with code 1" });

    spawns.length = 0;
    vi.useFakeTimers();
    const slow = make();
    const c = seed(slow.registry);
    await slow.sup.createPullRequest(c);
    reviewer().emit({ type: "agent_start" } as RpcEvent);
    await vi.advanceTimersByTimeAsync(REVIEW_TURN_CAP_MS);
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(checkOf(slow.sup, c)).toMatchObject({ state: "failed", reason: "timeout" });
    expect(reviewer().alive).toBe(false);
  });

  it("a reviewer the model provider's error stopped ends the check like one that died, whatever it had reported", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    const child = reviewer();
    child.emit({ type: "agent_start" } as RpcEvent);
    await h.call(reviewerRow(h.registry).id, "report_review", { verdict: "approve", findings: [] });
    child.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Overloaded" } } as unknown as RpcEvent);
    child.emit({ type: "agent_end", isTerminal: true } as unknown as RpcEvent);
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(checkOf(h.sup, id)).toMatchObject({ state: "failed", reason: "reviewer_error", detail: "Overloaded" });
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
    expect(reviewerRow(h.registry).status).toBe("merged");
  });

  it("a reviewer that cannot start does not stop the PR turn", async () => {
    const h = make();
    const id = seed(h.registry);
    vi.spyOn(h.browser, "bindingFor").mockImplementationOnce(() => {
      throw new Error("no port");
    });
    await h.sup.createPullRequest(id);
    expect(checkOf(h.sup, id)).toMatchObject({ state: "failed", reason: "reviewer_error", detail: "no port" });
    expect(checkOf(h.sup, id)?.reviewerSessionId).toBeUndefined();
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(doer()!.prompts[0]).toMatch(/open_pull_request/);
  });
});

describe("the operator stepping in ends the check with nothing after it", () => {
  it("a message to the checked session cancels the check: no PR opens behind it", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);

    await h.sup.sendMessage(id, "wait, one more thing", "prompt");

    expect(checkOf(h.sup, id)).toMatchObject({ state: "cancelled", reason: "operator_message" });
    expect(reviewer().alive).toBe(false);
    expect(doer()!.prompts).toEqual(["wait, one more thing"]);
    // The late end of a turn changes nothing.
    turn(doer()!);
    await tick();
    expect(doer()!.prompts).toHaveLength(1);
  });

  it("■ on the reviewer cancels it too, and a verdict after that is refused", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    const row = reviewerRow(h.registry);

    await h.sup.stopSession(row.id);

    expect(checkOf(h.sup, id)).toMatchObject({ state: "cancelled", reason: "stopped" });
    expect(doer()).toBeUndefined();
    const late = await h.call(row.id, "report_review", { verdict: "approve", findings: [] });
    expect(late.isError).toBe(true);
  });

  it("a restart of the app ends a check in flight and never continues its reviewer", async () => {
    const first = make();
    const id = seed(first.registry);
    await first.sup.createPullRequest(id);
    const row = reviewerRow(first.registry);
    await first.sup.onModuleDestroy();

    const second = make(first.registry);
    await second.sup.onModuleInit();
    try {
      expect(checkOf(second.sup, id)).toMatchObject({ state: "failed", reason: "restart" });
      expect(first.registry.getSession(row.id)?.status).toBe("merged");
      // «Створити ПР» again checks the branch afresh.
      spawns.length = 0;
      await second.sup.createPullRequest(id);
      expect(reviewer()).toBeDefined();
      expect(checkOf(second.sup, id)?.state).toBe("reviewing");
    } finally {
      await second.sup.onModuleDestroy();
    }
  });
});

// docs/specs/2026-12-24-self-opened-pr-review.md
describe("a pull request the agent opens by itself", () => {
  it("waits for the review: the turn's end goes on as «Створити ПР», and the PR turn opens it", async () => {
    const h = make();
    const host = hostOf(h);
    const id = seed(h.registry);
    const child = await working(h, id);

    const early = await askPr(h, id);
    expect(early.isError).toBeFalsy();
    expect(early.content[0]!.text).toMatch(/^Not opened yet[^]*end your turn/);
    // Asking twice is one request.
    await askPr(h, id);
    expect(host.open).not.toHaveBeenCalled();
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(h.sup.getTranscript(id).filter((e) => e.kind === "notice" && e.code === "check_pr_asked")).toHaveLength(1);

    end(child);
    // The turn's end is not the operator's move.
    expect(viewOf(h, id)).toMatchObject({ status: "done", prPending: true });
    await vi.waitFor(() => expect(checkOf(h.sup, id)).toMatchObject({ trigger: "pr", state: "reviewing" }));
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(1));
    await vi.waitFor(() => expect(viewOf(h, id).prPending).toBeUndefined());

    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker] });
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    // The turn on the findings cannot open it either.
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await askPr(h, id)).content[0]!.text).toMatch(/^Not opened yet[^]*under way/);
    end(child);
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(2));
    await reviewerTurn(h, "report_recheck", { results: [{ finding: 1, resolution: "fixed", note: "src/a.ts:1" }] });

    await vi.waitFor(() => expect(child.prompts).toHaveLength(3));
    expect(child.prompts[2]).toContain("## Review\n\n");
    // The base merge of the PR turn moved the diff: it still opens, with no second check.
    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await askPr(h, id)).content[0]!.text).toBe(PR);
    end(child);
    await tick();
    expect(host.open).toHaveBeenCalledTimes(1);
    expect(viewOf(h, id)).toMatchObject({ status: "in_review", prUrl: PR, check: { state: "passed" } });
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
    expect(child.prompts).toHaveLength(3);
  });

  it("opens in the PR turn after a reviewer that failed and after a skip", async () => {
    for (const how of ["failed", "skipped"] as const) {
      spawns.length = 0;
      const h = make();
      const host = hostOf(h);
      const id = seed(h.registry);
      const child = await working(h, id);
      await askPr(h, id);
      end(child);
      await vi.waitFor(() => expect(reviewer()?.prompts).toHaveLength(1));
      await tick();
      if (how === "failed") turn(reviewer(), "Looks fine.");
      else await h.sup.skipCheck(id);
      await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
      child.emit({ type: "agent_start" } as RpcEvent);
      expect((await askPr(h, id)).content[0]!.text).toBe(PR);
      end(child);
      await tick();
      expect(host.open).toHaveBeenCalledTimes(1);
      expect(checkOf(h.sup, id)?.state).toBe(how);
    }
  });

  it.each([
    ["the project's switch off", (h: ReturnType<typeof make>) => h.registry.setReviewCheckSettings("p1", { enabled: false })],
    ["only documents changed", (h: ReturnType<typeof make>) => h.worktree.changedFiles.mockResolvedValue([{ path: "docs/specs/x.md", added: 5, removed: 0 }])],
    ["its pull request already open", (h: ReturnType<typeof make>, id: string) => h.registry.updateSession(id, { prOpened: true, prUrl: PR })],
  ])("opens at once with %s, and nothing calls it unchecked", async (_what, prepare) => {
    const h = make();
    const host = hostOf(h);
    const id = seed(h.registry);
    prepare(h, id);
    const child = await working(h, id);
    expect((await askPr(h, id)).content[0]!.text).toBe(PR);
    end(child);
    await tick();
    expect(host.open).toHaveBeenCalledTimes(1);
    expect(checkOf(h.sup, id)).toBeUndefined();
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(child.prompts).toHaveLength(1);
  });

  it("one check covers every repository of the session, and the PR turn opens all its pull requests", async () => {
    const h = make();
    const host = hostOf(h);
    const id = seed(h.registry);
    h.registry.upsertProject({ id: "p2", name: "web", localRepoPath: "/tmp/web" });
    h.registry.updateSession(id, { extraRepos: [{ projectId: "p2", role: "", access: "write", worktreePath: "/tmp/wt-web", baseBranch: "dev" } as never] });
    const child = await working(h, id);
    expect((await askPr(h, id)).content[0]!.text).toMatch(/^Not opened yet/);
    expect((await askPr(h, id, { repository: "web" })).content[0]!.text).toMatch(/^Not opened yet/);
    end(child);
    await vi.waitFor(() => expect(reviewer()?.prompts).toHaveLength(1));
    await tick();
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [] });
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await askPr(h, id)).content[0]!.text).toBe(PR);
    expect((await askPr(h, id, { repository: "web" })).content[0]!.text).toBe("https://github.com/o/p2/pull/7");
    end(child);
    await tick();
    expect(host.open).toHaveBeenCalledTimes(2);
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
  });

  it.each([
    ["■", (h: ReturnType<typeof make>, id: string) => h.sup.stopSession(id), 1],
    ["a message", (h: ReturnType<typeof make>, id: string) => h.sup.sendMessage(id, "wait", "steer"), 2],
  ])("the operator's %s drops the request: neither a check nor a PR follows", async (_what, act, prompts) => {
    const h = make();
    hostOf(h);
    const id = seed(h.registry);
    const child = await working(h, id);
    await askPr(h, id);
    await act(h, id);
    expect(viewOf(h, id).prPending).toBeUndefined();
    end(child);
    await tick();
    await tick();
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(child.prompts).toHaveLength(prompts);
  });

  it("asked during the operator's own ⚖, it follows that check instead of a second one", async () => {
    const h = make();
    hostOf(h);
    const id = seed(h.registry);
    await h.sup.reviewSession(id);
    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const child = doer()!;
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await askPr(h, id)).content[0]!.text).toMatch(/^Not opened yet/);
    end(child);
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(2));
    await reviewerTurn(h, "report_recheck", { results: [{ finding: 1, resolution: "fixed", note: "src/a.ts:1" }] });
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    expect(child.prompts[1]).toMatch(/## Review\n\n[^]*1 fixed/);
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
  });

  it("«Зупинити перевірку» on that ⚖ drops the request, and a later «Створити ПР» sends one PR turn", async () => {
    const h = make();
    hostOf(h);
    const id = seed(h.registry);
    await h.sup.reviewSession(id);
    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const child = doer()!;
    child.emit({ type: "agent_start" } as RpcEvent);
    await askPr(h, id);
    end(child);
    await vi.waitFor(() => expect(checkOf(h.sup, id)?.state).toBe("rechecking"));
    expect(viewOf(h, id).prPending).toBe(true);

    await h.sup.skipCheck(id);
    expect(checkOf(h.sup, id)?.state).toBe("cancelled");
    expect(viewOf(h, id).prPending).toBeUndefined();
    await tick();
    expect(child.prompts).toHaveLength(1);

    await h.sup.createPullRequest(id, { skipCheck: true });
    expect(child.prompts).toHaveLength(2);
    child.emit({ type: "agent_start" } as RpcEvent);
    expect((await askPr(h, id)).content[0]!.text).toBe(PR);
    end(child);
    await tick();
    await tick();
    expect(child.prompts).toHaveLength(2);
    expect(viewOf(h, id).status).toBe("in_review");
  });

  it("the operator's own «Створити ПР» serves a request still pending: no second PR turn follows", async () => {
    const h = make();
    hostOf(h);
    const id = seed(h.registry);
    const gate = vi.spyOn(h.sup, "docsGate").mockResolvedValue({ enabled: true, failures: ["task-spec"] as never });
    const child = await working(h, id);
    await askPr(h, id);
    end(child);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    await tick();
    child.emit({ type: "agent_start" } as RpcEvent);
    gate.mockResolvedValue({ enabled: true, failures: [] });
    await h.sup.createPullRequest(id, { skipCheck: true });
    expect(child.prompts).toHaveLength(3);
    end(child);
    await tick();
    turn(child);
    await tick();
    await tick();
    expect(child.prompts).toHaveLength(3);
    expect(reviewerRow(h.registry)).toBeUndefined();
  });

  it("missing documentation gets one turn first; still missing, the operator hears why no PR followed", async () => {
    const h = make();
    hostOf(h);
    const heard: unknown[] = [];
    h.sup.events$.subscribe((e) => {
      // What the operator is told comes once the session reads as theirs.
      if (e.type === "pr_ask_failed") heard.push([e.sessionId, e.notice.code, viewOf(h, e.sessionId).prPending]);
    });
    const id = seed(h.registry);
    vi.spyOn(h.sup, "docsGate").mockResolvedValue({ enabled: true, failures: ["task-spec"] as never });
    const child = await working(h, id);
    await askPr(h, id);
    end(child);
    await vi.waitFor(() => expect(child.prompts).toHaveLength(2));
    expect(child.prompts[1]).toContain("the project requires documentation");
    expect(viewOf(h, id).prPending).toBe(true);
    await tick();
    turn(child);
    await vi.waitFor(() => expect(h.sup.getTranscript(id)).toContainEqual(expect.objectContaining({ kind: "notice", code: "check_pr_ask_failed" })));
    expect(viewOf(h, id).prPending).toBeUndefined();
    expect(heard).toEqual([[id, "check_pr_ask_failed", undefined]]);
    expect(reviewerRow(h.registry)).toBeUndefined();
    expect(child.prompts).toHaveLength(2);
  });

  // Over a real repository: the PR turn's own base merge moves the branch, and stops on a conflict.
  it.each([
    ["answers its question about the merge conflict", false],
    ["writes before it merged the base", false],
    ["answers, then gives new work", true],
  ])("a PR turn opens its PR after the operator %s — a check first: %s", async (how, checked) => {
    const repo = mkdtempSync(join(tmpdir(), "kmq-pr-turn-"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, stdio: "ignore" });
    const commit = (text: string, name = "a.ts") => {
      writeFileSync(join(repo, name), text);
      git("add", "-A");
      git("commit", "-qm", name);
    };
    try {
      git("-c", "init.defaultBranch=dev", "init", "-q");
      commit("base\n");
      git("checkout", "-qb", "feature/aaa");
      commit("mine\n");
      git("checkout", "-q", "dev");
      commit("theirs\n");
      git("checkout", "-q", "feature/aaa");

      const h = make();
      const host = hostOf(h);
      const real = new WorktreeService();
      for (const m of ["forkPoint", "changedFiles", "diff", "workMark", "hasNewWork"] as const) (h.worktree as Record<string, unknown>)[m] = real[m].bind(real);
      const id = seed(h.registry);
      h.registry.updateSession(id, { worktreePath: repo });
      await h.sup.createPullRequest(id, { skipCheck: true });
      const child = doer()!;
      child.emit({ type: "agent_start" } as RpcEvent);
      if (how.startsWith("writes")) await h.sup.sendMessage(id, "The reviewer is Olia", "steer");
      expect(() => git("merge", "-q", "dev")).toThrow();
      if (how.startsWith("answers")) {
        end(child);
        await tick();
        await h.sup.sendMessage(id, "Take our side", "prompt");
        child.emit({ type: "agent_start" } as RpcEvent);
      }
      commit("mine\n");
      if (checked) {
        // A later message does not make the new work a part of the old PR turn.
        await h.sup.sendMessage(id, "Add an export button", "steer");
        commit("export\n", "button.ts");
        await h.sup.sendMessage(id, "and open the PR", "steer");
      }

      const answer = (await askPr(h, id)).content[0]!.text;
      if (!checked) {
        expect(answer).toBe(PR);
        await tick();
        expect(checkOf(h.sup, id)).toMatchObject({ state: "skipped" });
      } else {
        expect(answer).toMatch(/^Not opened yet/);
        expect(host.open).not.toHaveBeenCalled();
        end(child);
        // Its reviewer is up too, so it does not start inside the next test.
        await vi.waitFor(() => expect(reviewer()?.prompts).toHaveLength(1));
        expect(checkOf(h.sup, id)).toMatchObject({ state: "reviewing" });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("a pull request found open on an unchecked branch marks «Перевірка», and ⚖ then reviews it", async () => {
    const h = make();
    const host = hostOf(h);
    host.listed.push(host.pull(PR));
    const id = seed(h.registry);
    const child = await working(h, id);
    expect((await askPr(h, id)).content[0]!.text).toContain(PR);
    await vi.waitFor(() => expect(checkOf(h.sup, id)).toMatchObject({ state: "failed", reason: "pr_unchecked" }));
    expect(h.registry.latestChecks().get(id)).toMatchObject({ reason: "pr_unchecked" });
    end(child);
    await tick();
    expect(viewOf(h, id).status).toBe("in_review");

    await h.sup.reviewSession(id);
    await tick();
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [] });
    await vi.waitFor(() => expect(checkOf(h.sup, id)).toMatchObject({ trigger: "manual", state: "passed" }));
  });
});

describe("the reviewer's tools", () => {
  it("are the reviewer's alone, and the reviewer's only ones", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    const row = reviewerRow(h.registry);

    // The checked session cannot report a review of itself.
    expect(await h.tools(id)).not.toContain("report_review");
    expect((await h.call(id, "report_review", { verdict: "approve", findings: [] })).isError).toBe(true);
    // The reviewer cannot open the pull request, or drive a browser.
    expect((await h.call(row.id, "open_pull_request", { title: "x", body: "y" })).isError).toBe(true);
    expect((await h.call(row.id, "browser_navigate", { url: "http://localhost" })).isError).toBe(true);
    // A malformed verdict is refused with the reason, and the turn can still report.
    const bad = await h.call(row.id, "report_review", { verdict: "approve", findings: [{ ...blocker, severity: "critical" }] });
    expect(bad.isError).toBe(true);
    // A recheck before any finding went to the agent has nothing to answer.
    expect((await h.call(row.id, "report_recheck", { results: [{ finding: 1, resolution: "fixed", note: "x" }] })).isError).toBe(true);
    expect(checkOf(h.sup, id)?.state).toBe("reviewing");
  });

  it("⤴ on a review is refused: its findings reach the agent by themselves", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.reviewSession(id);
    await expect(h.sup.mergeDiscussion(reviewerRow(h.registry).id, "Verdict: needs changes")).rejects.toThrow(/not merged/);
  });

  it("«У Знахідки» keeps a minor finding the agent left, once, with a link to the PR", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);
    await reviewerTurn(h, "report_review", { verdict: "approve", findings: [minor, { ...minor, title: "A stale comment" }] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    expect(() => h.sup.fileCheckFinding(id, 1)).toThrow();
    turn(doer()!, "1. left — src/d.ts is another team's\n2. fixed — src/c.ts:1");
    await vi.waitFor(() => expect(doer()!.prompts).toHaveLength(2));
    h.registry.updateSession(id, { prOpened: true, prUrl: PR });

    const first = h.sup.fileCheckFinding(id, 1);
    expect(h.sup.fileCheckFinding(id, 1)).toEqual(first);
    const [filed, ...more] = h.registry.listFindings(id);
    expect(more).toEqual([]);
    expect(filed).toMatchObject({ id: first.findingId, status: "open", title: "A duplicated helper" });
    expect(filed!.context).toContain(PR);
    expect(filed!.context).toContain("src/d.ts is another team's");
    // The next start knows it too.
    expect(h.registry.latestChecks().get(id)!.findings[0]!.findingId).toBe(first.findingId);
    expect(viewOf(h, id).openFindings).toBe(1);
    // One the agent fixed, and one that does not exist, are not for «Знахідки».
    expect(() => h.sup.fileCheckFinding(id, 2)).toThrow();
    expect(() => h.sup.fileCheckFinding(id, 9)).toThrow();
  });

  it("«Передати незакрите виконавцю» sends what a settled check left open, as an ordinary turn", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.reviewSession(id);
    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker] });
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    turn(doer()!, "Not a bug.");
    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(2));
    await reviewerTurn(h, "report_recheck", { results: [{ finding: 1, resolution: "dispute_rejected", note: "src/a.ts:1 still posts to /old" }] });
    await vi.waitFor(() => expect(checkOf(h.sup, id)?.state).toBe("unresolved"));
    // The operator's own review ends there: no PR turn.
    expect(doer()!.prompts).toHaveLength(1);

    await h.sup.handCheckFindings(id);

    expect(doer()!.prompts).toHaveLength(2);
    expect(doer()!.prompts[1]).toContain("The button calls the wrong route");
    // …and no second check follows that turn.
    turn(doer()!);
    await tick();
    expect(checkOf(h.sup, id)?.state).toBe("unresolved");
  });
});
