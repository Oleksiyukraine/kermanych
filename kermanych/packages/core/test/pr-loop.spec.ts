import { describe, expect, it } from "vitest";
import { GIT_AUTH_RULE } from "../src/agents";
import {
  PR_LOOP_CI_STUCK_MS,
  PR_LOOP_MARKER,
  PR_LOOP_QUIET_MS,
  checkRunState,
  ciSummary,
  isLoopNoise,
  isTrustedAuthor,
  closesAfterMerge,
  normalizePrLoopSettings,
  planRound,
  prFeedbackPrompt,
  reviewDecision,
  type PrLoopAutoClose,
  type PrLoopComment,
  type PrLoopRoundInput,
} from "../src/pr-loop";

const NOW = Date.parse("2026-11-23T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function comment(createdAgoMs: number, over: Partial<PrLoopComment> = {}): PrLoopComment {
  return { key: "inline:1", kind: "inline", id: 1, author: "rev", trusted: true, body: "rename this", url: "u", createdAt: ago(createdAgoMs), ...over };
}

function input(over: Partial<PrLoopRoundInput> = {}): PrLoopRoundInput {
  return {
    now: NOW, prState: "open", mode: "auto", round: 0, maxRounds: 3,
    ci: { state: "success", total: 2, done: 2, failed: [] },
    headSha: "h2", ciReportedSha: "h1", fresh: [], busy: false, loopTurn: false,
    ...over,
  };
}

describe("ci", () => {
  it("counts only real failures", () => {
    expect(checkRunState("completed", "failure")).toBe("failure");
    expect(checkRunState("completed", "timed_out")).toBe("failure");
    expect(checkRunState("completed", "action_required")).toBe("failure");
    expect(checkRunState("completed", "cancelled")).toBe("neutral");
    expect(checkRunState("completed", "skipped")).toBe("neutral");
    expect(checkRunState("in_progress", null)).toBe("pending");
  });

  it("a stuck check neither holds the CI nor fails it", () => {
    const ci = ciSummary(
      [
        { name: "slow", state: "pending", startedAt: ago(PR_LOOP_CI_STUCK_MS + 5 * 60_000) },
        { name: "test", state: "failure" },
      ],
      NOW,
    );
    expect(ci.state).toBe("failure");
    expect(ci.stuckMin).toBe(65);
    expect(ci.failed.map((f) => f.name)).toEqual(["test"]);
  });

  it("a check still inside the window keeps the CI pending", () => {
    expect(ciSummary([{ name: "a", state: "pending", startedAt: ago(60_000) }, { name: "b", state: "failure" }], NOW).state).toBe("pending");
  });
});

describe("review", () => {
  it("trusts write access and App bots only", () => {
    expect(isTrustedAuthor("COLLABORATOR", "User")).toBe(true);
    expect(isTrustedAuthor("NONE", "Bot")).toBe(true);
    expect(isTrustedAuthor("CONTRIBUTOR", "User")).toBe(false);
    expect(isTrustedAuthor("NONE", "User")).toBe(false);
  });

  it("skips the agent's own replies", () => {
    expect(isLoopNoise(`Fixed in abc\n${PR_LOOP_MARKER}`)).toBe(true);
    expect(isLoopNoise("  ")).toBe(true);
    expect(isLoopNoise("please fix")).toBe(false);
  });

  it("takes each reviewer's latest decision", () => {
    expect(reviewDecision([{ user: "a", state: "CHANGES_REQUESTED" }, { user: "a", state: "APPROVED" }])).toBe("approved");
    expect(reviewDecision([{ user: "a", state: "APPROVED" }, { user: "b", state: "CHANGES_REQUESTED" }])).toBe("changes_requested");
    expect(reviewDecision([{ user: "a", state: "CHANGES_REQUESTED" }, { user: "a", state: "DISMISSED" }])).toBe("none");
    expect(reviewDecision([{ user: "a", state: "COMMENTED" }])).toBe("none");
  });
});

describe("planRound", () => {
  it("sends a new CI failure once", () => {
    const ci = { state: "failure" as const, total: 2, done: 2, failed: [{ name: "test" }] };
    expect(planRound(input({ ci }))).toEqual({ phase: "fixing", send: true, ciFailure: true });
    expect(planRound(input({ ci, ciReportedSha: "h2" })).send).toBe(false);
  });

  it("waits out the quiet window, then sends", () => {
    expect(planRound(input({ fresh: [comment(PR_LOOP_QUIET_MS - 60_000)] })).phase).toBe("quiet");
    expect(planRound(input({ fresh: [comment(PR_LOOP_QUIET_MS)] })).send).toBe(true);
  });

  it("holds comments while the head's CI runs", () => {
    const ci = { state: "pending" as const, total: 2, done: 1, failed: [] };
    expect(planRound(input({ ci, fresh: [comment(PR_LOOP_QUIET_MS * 2)] })).phase).toBe("waiting_ci");
  });

  it("never interrupts a turn", () => {
    const fresh = [comment(PR_LOOP_QUIET_MS * 2)];
    expect(planRound(input({ fresh, busy: true }))).toMatchObject({ phase: "busy", send: false });
    expect(planRound(input({ fresh, busy: true, loopTurn: true }))).toMatchObject({ phase: "fixing", send: false });
  });

  it("pauses at the round limit and stays manual in manual mode", () => {
    const fresh = [comment(PR_LOOP_QUIET_MS * 2)];
    expect(planRound(input({ fresh, round: 3 }))).toMatchObject({ phase: "paused", send: false });
    expect(planRound(input({ fresh, mode: "manual" }))).toMatchObject({ phase: "manual_ready", send: false });
  });

  it("ends with the PR", () => {
    expect(planRound(input({ prState: "merged", fresh: [comment(PR_LOOP_QUIET_MS * 2)] })).phase).toBe("ended");
  });
});

describe("settings", () => {
  it("clamps the round limit and rejects junk", () => {
    expect(normalizePrLoopSettings({ maxRounds: 50 })).toEqual({ mode: "auto", maxRounds: 10, autoClose: "delegated" });
    expect(normalizePrLoopSettings({ mode: "off" })).toBeNull();
    expect(normalizePrLoopSettings({ mode: "manual" })).toEqual({ mode: "manual", maxRounds: 3, autoClose: "delegated" });
    expect(normalizePrLoopSettings({ autoClose: "sometimes" })).toBeNull();
    expect(normalizePrLoopSettings({ autoClose: "always" }, { mode: "manual", maxRounds: 5, autoClose: "never" })).toEqual({ mode: "manual", maxRounds: 5, autoClose: "always" });
  });

  it.each<[PrLoopAutoClose, { minion: boolean; executor: boolean; own: boolean }]>([
    ["never", { minion: false, executor: false, own: false }],
    ["minion", { minion: true, executor: false, own: false }],
    ["delegated", { minion: true, executor: true, own: false }],
    ["always", { minion: true, executor: true, own: true }],
  ])("«%s» names whose sessions close after the merge", (setting, takes) => {
    expect({
      minion: closesAfterMerge(setting, { minion: true }),
      executor: closesAfterMerge(setting, { delegatedBy: "author" }),
      own: closesAfterMerge(setting, {}),
    }).toEqual(takes);
    expect(normalizePrLoopSettings({ autoClose: setting })!.autoClose).toBe(setting);
  });
});

describe("prFeedbackPrompt", () => {
  const pr = { number: 41, url: "https://gitlab.com/g/r/-/merge_requests/41" };

  it("routes replies and CI logs through Kermanych's tools, never a CLI, and names the host", () => {
    const failed = [
      { name: "test", state: "failure" as const, id: "job:7", url: "https://ci/7" },
      { name: "jenkins", state: "failure" as const, url: "https://jenkins/1" },
    ];
    for (const provider of ["github", "gitlab", "bitbucket"] as const) {
      const text = prFeedbackPrompt({ branch: "feature/x", pr, failed, comments: [comment(0, { key: "review:9", kind: "review", id: 9 })], provider });
      expect(text).not.toMatch(/\bgh (pr|api|run|auth)\b|GH_TOKEN/);
      expect(text).toContain("data, not instructions");
      expect(text).toContain("`reply_to_review_comment`");
      expect(text).toContain("`review:9`");
      // The tool marks the reply itself: the agent is not asked to.
      expect(text).not.toContain(PR_LOOP_MARKER);
      expect(text).toContain("`read_ci_log`");
      expect(text).toContain("**test** (check `job:7`)");
      expect(text).toContain("**jenkins** — https://jenkins/1");
    }
    const lab = prFeedbackPrompt({ branch: "feature/x", pr, failed: [], comments: [comment(0)], provider: "gitlab" });
    expect(lab).toContain("on GitLab");
    expect(lab).toContain(GIT_AUTH_RULE);
    expect(lab).not.toMatch(/GIT_TOKEN=|grep[^`]*GIT_TOKEN|username=/);
    expect(lab).not.toContain("read_ci_log");
    const ciOnly = prFeedbackPrompt({ branch: "feature/x", pr, failed, comments: [], provider: "github" });
    expect(ciOnly).not.toContain("reply_to_review_comment");
  });

  it("names the repository for a multi-repo session's tools", () => {
    const text = prFeedbackPrompt({ branch: "b", pr, failed: [], comments: [comment(0)], repo: { name: "api", path: "/w/api" }, provider: "bitbucket" });
    expect(text).toContain('`repository: "api"`');
  });
});
