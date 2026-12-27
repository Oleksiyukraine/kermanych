import { describe, expect, test } from "vitest";
import {
  applyMinorAnswers,
  applyReviewRecheck,
  changedDiffSections,
  leftMinorReport,
  readReviewCheckSummary,
  readReviewFindings,
  reviewCheckSummary,
  reviewHandoffText,
  reviewPrBlock,
  reviewSection,
  reviewSkipsFiles,
  settledCheckState,
  unresolvedFindings,
  validateReviewRecheck,
  validateReviewReport,
  type ReviewCheck,
  type ReviewFinding,
} from "../src/review-check";
import { validateFindingReport } from "../src/findings";

const finding = (id: number, severity: ReviewFinding["severity"], over: Partial<ReviewFinding> = {}): ReviewFinding => ({
  id,
  severity,
  path: `src/f${id}.ts`,
  line: id * 10,
  title: `defect ${id}`,
  why: `why ${id}`,
  evidence: `evidence ${id}`,
  confidence: "high",
  ...over,
});

const raw = (severity: string, over: Record<string, unknown> = {}) => ({ severity, path: "src/a.ts", line: 3, title: "t", why: "w", evidence: "e", confidence: "high", ...over });

const check = (over: Partial<ReviewCheck> = {}): ReviewCheck => ({
  id: "c1",
  sessionId: "s1",
  trigger: "pr",
  state: "passed",
  startedAt: "2026-12-22T10:00:00.000Z",
  endedAt: "2026-12-22T10:12:00.000Z",
  findings: [],
  ...over,
});

describe("validateReviewReport", () => {
  test("numbers the findings in the order reported", () => {
    const v = validateReviewReport({ verdict: "needs_changes", findings: [raw("major"), raw("minor", { path: "src/b.ts" })] });
    expect(v.ok && v.report.findings.map((f) => [f.id, f.severity, f.path])).toEqual([
      [1, "major", "src/a.ts"],
      [2, "minor", "src/b.ts"],
    ]);
  });

  test("an approval cannot carry a serious finding, and a rejection needs one", () => {
    expect(validateReviewReport({ verdict: "approve", findings: [raw("blocker")] }).ok).toBe(false);
    expect(validateReviewReport({ verdict: "needs_changes", findings: [raw("minor")] }).ok).toBe(false);
    expect(validateReviewReport({ verdict: "approve", findings: [raw("minor")] }).ok).toBe(true);
    expect(validateReviewReport({ verdict: "approve", findings: [] }).ok).toBe(true);
  });

  test("refuses a finding without a place, a title, a consequence or evidence", () => {
    for (const hole of ["path", "title", "why", "evidence"])
      expect(validateReviewReport({ verdict: "needs_changes", findings: [raw("major", { [hole]: "  " })] })).toMatchObject({ ok: false });
  });

  test("refuses more findings than the cap", () => {
    const many = Array.from({ length: 11 }, () => raw("minor"));
    expect(validateReviewReport({ verdict: "approve", findings: many })).toMatchObject({ ok: false });
  });

  test("a line that is not a positive integer is dropped, not kept as a place", () => {
    const v = validateReviewReport({ verdict: "approve", findings: [raw("minor", { line: 0 }), raw("minor", { line: "12" })] });
    expect(v.ok && v.report.findings.map((f) => f.line)).toEqual([undefined, undefined]);
  });
});

describe("validateReviewRecheck", () => {
  test("wants exactly the handed-over findings, each with a note", () => {
    const ok = validateReviewRecheck({ results: [{ finding: 2, resolution: "fixed", note: "gone" }, { finding: 1, resolution: "dispute_accepted", note: "test shows it" }] }, [1, 2]);
    expect(ok.ok && ok.results.map((r) => r.finding)).toEqual([1, 2]);
    expect(validateReviewRecheck({ results: [{ finding: 1, resolution: "fixed", note: "gone" }] }, [1, 2])).toMatchObject({ ok: false });
    expect(validateReviewRecheck({ results: [{ finding: 3, resolution: "fixed", note: "x" }] }, [1])).toMatchObject({ ok: false });
    expect(validateReviewRecheck({ results: [{ finding: 1, resolution: "fixed", note: "" }] }, [1])).toMatchObject({ ok: false });
  });
});

describe("how a check ends", () => {
  test("fixed and accepted disputes close a finding; anything else leaves it open", () => {
    const findings = [finding(1, "blocker"), finding(2, "major"), finding(3, "major"), finding(4, "minor")];
    const after = applyReviewRecheck(findings, [
      { finding: 1, resolution: "fixed", note: "n" },
      { finding: 2, resolution: "dispute_accepted", note: "n" },
      { finding: 3, resolution: "dispute_rejected", note: "n" },
    ]);
    expect(unresolvedFindings(after).map((f) => f.id)).toEqual([3]);
    expect(settledCheckState(after)).toBe("unresolved");
    expect(settledCheckState(after.filter((f) => f.id !== 3))).toBe("passed");
  });

  test("a serious finding nobody rechecked is still open; minor ones never hold a check", () => {
    expect(settledCheckState([finding(1, "major")])).toBe("unresolved");
    expect(settledCheckState([finding(1, "minor")])).toBe("passed");
  });
});

describe("reviewSkipsFiles", () => {
  test("only a branch of documentation and images goes unchecked", () => {
    expect(reviewSkipsFiles(["docs/specs/a.md", "README.md", "docs/design/x/shot.png"])).toBe(true);
    expect(reviewSkipsFiles(["docs/specs/a.md", "src/a.ts"])).toBe(false);
    expect(reviewSkipsFiles(["package.json"])).toBe(false);
    expect(reviewSkipsFiles([])).toBe(false);
  });
});

describe("changedDiffSections", () => {
  const a = "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-x\n+y";
  const b = "diff --git a/src/b.ts b/src/b.ts\n@@ -1 +1 @@\n-p\n+q";
  const b2 = "diff --git a/src/b.ts b/src/b.ts\n@@ -1 +1 @@\n-p\n+r";
  const c = "diff --git a/src/c.ts b/src/c.ts\nnew file mode 100644\n@@ -0,0 +1 @@\n+z";

  test("names only the files the fixes touched", () => {
    expect(changedDiffSections(`${a}\n${b}`, `${a}\n${b2}\n${c}`)).toBe(`${b2}\n${c}`);
    expect(changedDiffSections(`${a}\n${b}`, `${a}\n${b}`)).toBe("");
  });

  test("says when a change was taken back", () => {
    expect(changedDiffSections(`${a}\n${b}`, a)).toContain("diff --git a/src/b.ts b/src/b.ts\n(the branch no longer changes this file)");
  });
});

describe("reviewHandoffText", () => {
  test("asks to fix or dispute a serious finding, to fix or leave a minor one, and holds the pull request for a PR check", () => {
    const both = reviewHandoffText("ревізія: X", [finding(1, "blocker"), finding(2, "minor")], { pr: true });
    expect(both).toContain("1. [blocker] src/f1.ts:10 — defect 1");
    expect(both).toContain("2. [minor] src/f2.ts:20 — defect 2");
    expect(both).toMatch(/disputed — [^]*left — /);
    expect(both).toContain("do not open the pull request: Kermanych does that once the reviewer has checked");

    const minor = reviewHandoffText("ревізія: X", [finding(1, "minor")], { pr: true });
    expect(minor).not.toContain("dispute");
    expect(minor).toContain("do not open the pull request: Kermanych does that after this turn");
    const serious = reviewHandoffText("ревізія: X", [finding(1, "major")], { pr: false });
    expect(serious).not.toContain("pull request");
    expect(serious).not.toContain("left —");
  });
});

describe("applyMinorAnswers", () => {
  const minors = (...ids: number[]) => ids.map((id) => finding(id, "minor"));
  const read = (said: string, ...ids: number[]) => applyMinorAnswers(minors(...ids), said).map((f) => [f.id, f.answer, f.answerNote]);

  test("reads each finding's line, however the list is marked up", () => {
    expect(read("Готово.\n1. fixed — src/f1.ts:10, `x` перейменовано\n- **2. left** — більше за задачу\n`3. fixed — see `src/a.ts``\n4) [minor] Left: хибне.", 1, 2, 3, 4)).toEqual([
      [1, "fixed", "src/f1.ts:10, `x` перейменовано"],
      [2, "left", "більше за задачу"],
      [3, "fixed", "see `src/a.ts`"],
      [4, "left", "хибне."],
    ]);
  });

  test("the last word counts, a dispute leaves the finding, and silence is no answer", () => {
    expect(read("1. fixed — first try\n2. disputed — the list is capped\n1. left — reverted, too large\n12. fixedish — no", 1, 2, 12)).toEqual([
      [1, "left", "reverted, too large"],
      [2, "left", "the list is capped"],
      [12, "unanswered", undefined],
    ]);
  });

  test("never answers for a serious finding, and keeps an answer already recorded", () => {
    const [serious, minor] = applyMinorAnswers([finding(1, "major"), finding(2, "minor", { answer: "left", answerNote: "why" })], "1. fixed — a\n2. fixed — b");
    expect(serious).toEqual(finding(1, "major"));
    expect(minor).toMatchObject({ answer: "left", answerNote: "why" });
  });

  test("an answer and its «Знахідка» survive the stored row", () => {
    const list = [finding(1, "minor", { answer: "left", answerNote: "why", findingId: "f-1" }), finding(2, "minor", { answer: "unanswered" })];
    expect(readReviewFindings(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });
});

describe("leftMinorReport", () => {
  test("makes a finding the store accepts, with the reason and the pull requests in it", () => {
    const title = `${"довгий опис дефекту ".repeat(9)}кінець`;
    const r = leftMinorReport(finding(3, "minor", { title, answer: "left", answerNote: "більше за задачу" }), ["https://github.com/o/r/pull/7"], "uk");
    expect(validateFindingReport(r)).toEqual({ ok: true, report: r });
    expect(r.context).toContain(title);
    expect(r.context).toContain("більше за задачу");
    expect(r.context).toContain("https://github.com/o/r/pull/7");
    expect(r.evidence[0]).toBe("src/f3.ts:30");
    expect(r.kind).toBe("bug");
    expect(leftMinorReport(finding(1, "minor", { path: "docs/specs/a.md" }), [], "en").kind).toBe("docs");
  });
});

describe("reviewSection", () => {
  test("puts what is still open first, then what was fixed, disputed and minor", () => {
    const section = reviewSection(
      check({
        state: "unresolved",
        verdict: "needs_changes",
        findings: [
          finding(1, "major", { resolution: "fixed", note: "gone" }),
          finding(2, "blocker", { resolution: "not_fixed", note: "still spawns per row" }),
          finding(3, "major", { resolution: "dispute_accepted", note: "the test covers it" }),
          finding(4, "minor", { answer: "fixed", answerNote: "src/f4.ts:41" }),
          finding(5, "minor", { answer: "left", answerNote: "bigger than the task" }),
          finding(6, "minor", { answer: "unanswered" }),
        ],
      }),
    );
    expect(section.startsWith("## Review\n\n")).toBe(true);
    expect(section).toContain("3 serious findings — 1 fixed, 1 disputed and accepted, 1 not closed.");
    const order = ["**Not closed**", "**Fixed**", "**Disputed by the agent, accepted by the reviewer**", "**Minor, left by the agent**", "**Minor, no answer from the agent**", "**Minor, fixed according to the agent (not checked again)**"].map((h) => section.indexOf(h));
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(section).toContain("- [blocker] `src/f2.ts:20` — defect 2 Reviewer: still spawns per row");
    expect(section).toContain("- [minor] `src/f5.ts:50` — defect 5 Agent: bigger than the task");
  });

  test("a clean review says so in one line", () => {
    expect(reviewSection(check())).toBe("## Review\n\nChecked by Kermanych's reviewer agent before this pull request: no blocker or major finding.");
  });

  test("a skipped or failed check says why, and a failed recheck keeps the findings", () => {
    expect(reviewSection(check({ state: "skipped", reason: "operator_skip" }))).toContain("skipped by the operator");
    const failed = reviewSection(check({ state: "failed", reason: "timeout", findings: [finding(1, "major"), finding(2, "minor", { answer: "left", answerNote: "wrong" })] }));
    expect(failed).toContain("defect 2 Agent: wrong");
    expect(failed).toContain("gave no verdict in time");
    expect(failed).toContain("- [major] `src/f1.ts:10` — defect 1");
  });

  test("a check that is still running, or was cancelled, puts nothing into the pull request", () => {
    expect(reviewSection(check({ state: "reviewing" }))).toBe("");
    expect(reviewPrBlock(check({ state: "cancelled", reason: "operator_message" }))).toBe("");
    expect(reviewPrBlock(undefined)).toBe("");
  });
});

describe("the card's summary", () => {
  test("counts the findings and how the serious ones ended, and survives a round trip", () => {
    const summary = reviewCheckSummary(
      check({
        state: "unresolved",
        verdict: "needs_changes",
        findings: [finding(1, "blocker", { resolution: "not_fixed" }), finding(2, "major", { resolution: "fixed" }), finding(3, "minor")],
      }),
    );
    expect(summary).toMatchObject({ state: "unresolved", findings: { blocker: 1, major: 1, minor: 1 }, fixed: 1, unresolved: 1, unresolvedBlockers: 1 });
    expect(readReviewCheckSummary(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });

  test("a running or cancelled check has no summary, and a malformed one reads as none", () => {
    expect(reviewCheckSummary(check({ state: "fixing" }))).toBeUndefined();
    expect(reviewCheckSummary(check({ state: "cancelled" }))).toBeUndefined();
    expect(readReviewCheckSummary({ state: "reviewing", at: "x" })).toBeUndefined();
    expect(readReviewCheckSummary({ state: "passed" })).toBeUndefined();
  });
});
