// «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): what a verdict must carry, when an
// earlier one still holds, and the overview the agent builds its delegations from.
import { describe, expect, it } from "vitest";
import { evidenceRef, pathIndex, triageOrder, triageOverview, triageUnchanged, validateTriageResult, type AgentFinding, type FindingTriage } from "../src";

const finding = (over: Partial<AgentFinding> = {}): AgentFinding => ({
  id: "f1",
  sessionId: "s1",
  status: "open",
  kind: "bug",
  title: "Login loses the email",
  context: "c",
  evidence: ["src/login.ts:4 — cleared"],
  acceptanceCriteria: ["kept"],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const triage = (over: Partial<FindingTriage> = {}): FindingTriage => ({ at: "2026-12-10T00:00:00.000Z", sessionId: "t1", sha: "a".repeat(40), verdict: "present", harm: "high", evidence: [], ...over });

describe("validateTriageResult", () => {
  const error = (v: Record<string, unknown>) => {
    const r = validateTriageResult({ id: "f1", ...v });
    return r.ok ? undefined : r.error;
  };

  it("asks for the proof and the second look of a solved finding", () => {
    expect(error({ verdict: "fixed", recheck: "agrees" })).toMatch(/path:line/);
    expect(error({ verdict: "obsolete", recheck: "agrees", evidence: ["src/a.ts:3", "the file is gone"] })).toMatch(/this one does not: the file is gone/);
    expect(error({ verdict: "fixed", evidence: ["src/a.ts:3"] })).toMatch(/recheck/);
    expect(error({ verdict: "fixed", evidence: ["src/a.ts:3 — kept"], recheck: "src/a.ts:3 keeps it" })).toBeUndefined();
  });

  it("asks what is left of a partial one, why the code cannot tell, and for the harm", () => {
    expect(error({ verdict: "partial", harm: "low" })).toMatch(/note/);
    expect(error({ verdict: "unverifiable" })).toMatch(/note/);
    expect(error({ verdict: "present" })).toMatch(/harm/);
    expect(error({ verdict: "gone" })).toMatch(/verdict/);
    expect(error({ verdict: "partial", harm: "low", note: "the search half" })).toBeUndefined();
  });
});

describe("evidenceRef", () => {
  it("reads the path:line a line opens with, inside the repository only", () => {
    expect(evidenceRef("`app/(shop)/[id]/page.tsx:12` — here")).toEqual({ path: "app/(shop)/[id]/page.tsx", line: 12 });
    expect(evidenceRef("./Dockerfile:3")).toEqual({ path: "Dockerfile", line: 3 });
    for (const bad of ["see src/a.ts:3", "src/a.ts", "/etc/passwd:1", "../x.ts:1", "src/a.ts:0"]) expect(evidenceRef(bad)).toBeUndefined();
  });
});

describe("triageUnchanged", () => {
  const files = pathIndex(["kermanych/src/login.ts", "kermanych/src/form.ts", "app/[id]/page.tsx", "other/login.ts"]);
  const none = pathIndex([]);

  it("keeps a verdict while no file of the evidence changed, whatever root it is cited from", () => {
    expect(triageUnchanged(finding({ triage: triage() }), files, none)).toBe(true);
    expect(triageUnchanged(finding({ triage: triage() }), files, pathIndex(["other/login.ts", "kermanych/src/other.ts"]))).toBe(true);
    expect(triageUnchanged(finding({ triage: triage() }), files, pathIndex(["kermanych/src/login.ts"]))).toBe(false);
  });

  it("counts the triage's own proof and a sighting's evidence, bracketed paths too", () => {
    const f = finding({ triage: triage({ evidence: ["app/[id]/page.tsx:9 — fixed here"] }), sightings: [{ sessionId: "x", evidence: ["src/form.ts:1"], createdAt: "2026-12-05T00:00:00.000Z" }] });
    expect(triageUnchanged(f, files, none)).toBe(true);
    expect(triageUnchanged(f, files, pathIndex(["app/[id]/page.tsx"]))).toBe(false);
    expect(triageUnchanged(f, files, pathIndex(["kermanych/src/form.ts"]))).toBe(false);
  });

  it("checks again a refused verdict, one seen since, one whose evidence names no file of the base", () => {
    expect(triageUnchanged(finding({ triage: triage({ verdict: "fixed", rejected: true }) }), files, none)).toBe(false);
    expect(triageUnchanged(finding({ triage: triage(), sightings: [{ sessionId: "x", evidence: ["src/login.ts:4"], createdAt: "2026-12-11T00:00:00.000Z" }] }), files, none)).toBe(false);
    expect(triageUnchanged(finding({ triage: triage(), evidence: ["pnpm test", "curl localhost:3000"] }), files, none)).toBe(false);
    expect(triageUnchanged(finding(), files, none)).toBe(false);
  });
});

describe("the order of work", () => {
  it("takes vulnerabilities, then bugs, each kind as given", () => {
    const list = [finding({ id: "docs", kind: "docs" }), finding({ id: "bug1" }), finding({ id: "sec", kind: "security" }), finding({ id: "bug2" })];
    expect(triageOrder(list).map((f) => f.id)).toEqual(["sec", "bug1", "bug2", "docs"]);
  });

  it("lists what is left to propose by harm, apart from questions, waiting and rejected proposals", () => {
    const item = (id: string, over: Partial<FindingTriage>) => finding({ id, title: id, triage: triage(over) });
    const out = triageOverview(
      [
        { finding: item("minor", { harm: "low" }) },
        { finding: item("leak", { harm: "critical" }) },
        { finding: item("ask", { question: "Which one?" }) },
        { finding: item("handed", {}), proposal: "waiting" },
        { finding: item("refused", {}), proposal: "rejected" },
        { finding: item("solved", { verdict: "fixed" }) },
        { finding: { ...item("filed", {}), status: "filed" } },
      ],
      7,
    );
    const sections = out.split("\n\n");
    expect(sections[0]).toContain("6 of the 7 chosen are still open");
    expect(sections[1]).toMatch(/^Still to propose .*\(2\):\n- \[critical\] \(bug\) leak .*\n- \[low\] \(bug\) minor /);
    expect(sections[2]).toMatch(/^For the operator to decide \(1\):\n.*ask.*\n {2}Question: Which one\?/);
    expect(sections[3]).toMatch(/handed/);
    expect(sections[4]).toMatch(/refused/);
    expect(sections[5]).toMatch(/^Solved already.*\n.*solved/);
    expect(out).not.toContain("id=filed");
  });
});
