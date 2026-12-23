// apps/api/test/review-check.spec.ts
// «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): what «Створити ПР» does
// before the PR turn — the reviewer it starts and how, the verdict and the recheck that arrive as
// tool calls, the one round the doer gets, the `## Review` block the PR turn carries — and every
// way the check ends without holding the pull request back. Real in-memory registry, the real MCP
// service for the reviewer's tools, and a fake runtime the test drives through each turn.
import { setImmediate as tick } from "node:timers/promises";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REVIEW_TURN_CAP_MS, unwrapKermanychMessage, type ReviewCheck, type RpcEvent } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import type { ModelsService } from "../src/models/models.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { DeviceApi } from "../src/device/device.contract";

type FakeChild = {
  opts: Record<string, unknown>;
  prompts: string[];
  alive: boolean;
  emit: (e: RpcEvent) => void;
  exit: (code: number | null, reason: string, cause?: string) => void;
};
const spawns: FakeChild[] = [];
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

beforeEach(() => {
  spawns.length = 0;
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
    expect((await h.tools(row.id)).sort()).toEqual(["list_findings", "report_finding", "report_recheck", "report_review"]);

    const reported = await reviewerTurn(h, "report_review", { verdict: "approve", findings: [minor] });
    expect(reported.isError).toBeFalsy();

    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const pr = doer()!.prompts[0]!;
    expect(pr).toMatch(/open_pull_request/);
    expect(pr).toContain("## Review\n\nChecked by Kermanych's reviewer agent before this pull request: no blocker or major finding.");
    expect(pr).toContain("A duplicated helper");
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

  it("hands blockers and majors to the doer for one round, has the same reviewer check them, and lists what stayed open first", async () => {
    const h = make();
    const id = seed(h.registry);
    await h.sup.createPullRequest(id);

    await reviewerTurn(h, "report_review", { verdict: "needs_changes", findings: [blocker, major, minor] });

    // The doer gets the serious findings — not the minor one — and no PR turn yet.
    await vi.waitFor(() => expect(doer()?.prompts).toHaveLength(1));
    const handoff = doer()!.prompts[0]!;
    expect(handoff).toContain("The button calls the wrong route");
    expect(handoff).toContain("One process per row");
    expect(handoff).not.toContain("A duplicated helper");
    expect(handoff).not.toMatch(/open_pull_request/);
    expect(checkOf(h.sup, id)?.state).toBe("fixing");
    expect(reviewer().alive).toBe(true);

    // The doer fixes one and disputes the other; the tree moved.
    h.worktree.diff.mockResolvedValue(FIXED_DIFF);
    turn(doer()!, "1 fixed in src/a.ts. 2 disputed: the list is capped at ten rows.");

    await vi.waitFor(() => expect(reviewer().prompts).toHaveLength(2));
    const recheck = reviewer().prompts[1]!;
    expect(recheck).toContain("2 disputed: the list is capped at ten rows.");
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
    // The second reviewer turn ran in the same child: one reviewer for the whole check.
    expect(spawns.filter((c) => Array.isArray(c.opts.tools))).toHaveLength(1);
    // What the next start reads back, and what «Аналітика» counts.
    expect(h.registry.latestChecks().get(id)).toEqual(check);
    expect(h.registry.analyticsRows(["p1"], "2000-01-01T00:00:00.000Z", new Date().toISOString()).checks).toEqual([
      { sessionId: id, state: "unresolved", startedAt: check.startedAt, findings: { blocker: 1, major: 1, minor: 1 }, fixed: 1, disputeAccepted: 0, unresolved: 1 },
    ]);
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
