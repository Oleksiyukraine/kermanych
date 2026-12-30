import { describe, expect, it } from "vitest";
import type { AgentFinding } from "@kermanych/core";
import {
  filedTwins,
  filterFindings,
  groupFindings,
  pickFindingIssueType,
  pickPlaneFindingIssueType,
  scopeOpenFindings,
  seedWithFindings,
  type FindingFilter,
} from "../src/lib/findings";

const types = [
  { id: "10", name: "Sub-task", subtask: true },
  { id: "1", name: "Story", subtask: false },
  { id: "2", name: "bug", subtask: false },
  { id: "3", name: "Task", subtask: false },
];

describe("pickFindingIssueType", () => {
  it("files a bug and a vulnerability as Bug, matching the name case-insensitively", () => {
    expect(pickFindingIssueType(types, "bug")).toBe("2");
    expect(pickFindingIssueType(types, "security")).toBe("2");
  });
  it("files tech debt and docs as Task", () => {
    expect(pickFindingIssueType(types, "tech-debt")).toBe("3");
    expect(pickFindingIssueType(types, "docs")).toBe("3");
  });
  it("falls back to the first non-subtask type when the site has no such name", () =>
    expect(pickFindingIssueType([types[0]!, types[1]!], "bug")).toBe("1"));
  it("files a plain new task (no kind) as Task", () => expect(pickFindingIssueType(types, undefined)).toBe("3"));
  it("never picks a subtask type", () => expect(pickFindingIssueType([types[0]!], "docs")).toBeUndefined());
});

describe("pickPlaneFindingIssueType", () => {
  it("picks Bug / Task by name, case-insensitively", () => {
    expect(pickPlaneFindingIssueType(types, "security")).toBe("2");
    expect(pickPlaneFindingIssueType(types, "docs")).toBe("3");
  });
  // Plane types are optional (Pro): an unmatched project files the item untyped, never as
  // whatever type happens to come first.
  it("picks nothing when the project has no such type", () =>
    expect(pickPlaneFindingIssueType([{ id: "1", name: "Story" }], "bug")).toBeUndefined());
  it("picks Task for a plain new task (no kind)", () => expect(pickPlaneFindingIssueType(types, undefined)).toBe("3"));
});

// A scheduled run's «Створити задачу» (spec 2026-12-02-board-window-and-slip-task-context,
// decision 8): the agent that takes the task must read each finding whole, not only the run's
// first line.
describe("seedWithFindings", () => {
  const finding = (id: string, title: string): AgentFinding => ({
    id,
    sessionId: "s1",
    status: "open",
    kind: "tech-debt",
    title,
    context: `context of ${id}`,
    evidence: [`src/${id}.ts:1`],
    acceptanceCriteria: [`criterion of ${id}`],
    suggestedFix: `fix ${id}`,
    createdAt: "2026-12-01T08:05:12.600Z",
    updatedAt: "2026-12-01T08:05:12.600Z",
  });
  const origin = { project: "Multiagent-app", branch: "chore/schedule-1", session: "Розклад · Аналіз" };

  it("puts every finding after the text, under its own heading, with its context, evidence, criteria and fix", () => {
    const text = seedWithFindings("Результат:\n\nПропоную фічу", [finding("f1", "Перша"), finding("f2", "Друга")], origin, (t) => `Знахідка «${t}»`);
    expect(text.startsWith("Результат:\n\nПропоную фічу\n\n# Знахідка «Перша»\n\n## Context\ncontext of f1")).toBe(true);
    for (const part of ["`src/f1.ts:1`", "- [ ] criterion of f1", "fix f1", "# Знахідка «Друга»", "context of f2", "fix f2", "project «Multiagent-app»"])
      expect(text).toContain(part);
    expect(text.indexOf("Перша")).toBeLessThan(text.indexOf("Друга"));
  });

  it("leaves the text as it is without findings", () =>
    expect(seedWithFindings("Результат", [], origin, (t) => t)).toBe("Результат"));
});

// The project-wide inbox (spec 2026-12-08-findings-inbox): kind, project and age filter the rows
// the api answered; age is by when the agent reported it.
describe("filterFindings", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-12-08T12:00:00.000Z");
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const rows = [
    { id: "fresh", kind: "bug", projectId: "a", createdAt: ago(0.5) },
    { id: "twoDays", kind: "docs", projectId: "b", createdAt: ago(2) },
    { id: "tenDays", kind: "bug", projectId: "b", createdAt: ago(10) },
    { id: "month", kind: "security", projectId: "a", createdAt: ago(30) },
    { id: "broken", kind: "bug", projectId: "a", createdAt: "not a date" },
  ] as const;
  const ids = (filter: Partial<FindingFilter>) =>
    filterFindings(rows, { kind: "all", projectId: "", age: "any", ...filter }, now).map((r) => r.id);

  it("keeps every row with no filter", () => expect(ids({})).toEqual(["fresh", "twoDays", "tenDays", "month", "broken"]));
  it("filters by kind and by project together", () => expect(ids({ kind: "bug", projectId: "b" })).toEqual(["tenDays"]));
  it("keeps only rows reported at least that long ago", () => {
    expect(ids({ age: "day" })).toEqual(["twoDays", "tenDays", "month"]);
    expect(ids({ age: "week" })).toEqual(["tenDays", "month"]);
    expect(ids({ age: "weeks3" })).toEqual(["month"]);
  });
  it("counts a row exactly that old as older", () =>
    expect(filterFindings([{ kind: "bug", projectId: "a", createdAt: ago(7) }], { kind: "all", projectId: "", age: "week" }, now)).toHaveLength(1));
});

describe("groupFindings", () => {
  const rows = [
    { id: "docsNew", kind: "docs", status: "open" },
    { id: "secNew", kind: "security", status: "open" },
    { id: "bug", kind: "bug", status: "open" },
    { id: "secFiled", kind: "security", status: "filed" },
    { id: "secOld", kind: "security", status: "open" },
  ] as const;
  const blocks = (list: readonly (typeof rows)[number][]) =>
    groupFindings(list).map((g) => [g.key, g.rows.map((r) => r.id)]);

  it("puts the open vulnerabilities first, each block in the list's own order", () =>
    expect(blocks(rows)).toEqual([
      ["security", ["secNew", "secOld"]],
      ["rest", ["docsNew", "bug", "secFiled"]],
    ]));
  it("keeps what a triage found solved apart, a vulnerability too, until the operator decides", () => {
    const triage = (verdict: "fixed" | "obsolete" | "present", rejected?: true) => ({ at: "", sessionId: "t", sha: "", evidence: [], verdict, ...(rejected ? { rejected } : {}) });
    const list = [
      { id: "secFixed", kind: "security", status: "open", triage: triage("fixed") },
      { id: "secThere", kind: "security", status: "open", triage: triage("present") },
      { id: "gone", kind: "bug", status: "open", triage: triage("obsolete") },
      { id: "disagreed", kind: "bug", status: "open", triage: triage("fixed", true) },
      { id: "confirmed", kind: "bug", status: "resolved", triage: triage("fixed") },
    ] as const;
    expect(groupFindings(list).map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      ["security", ["secThere"]],
      ["solved", ["secFixed", "gone"]],
      ["rest", ["disagreed", "confirmed"]],
    ]);
  });
  it("leaves out an empty block", () => {
    expect(blocks(rows.filter((r) => r.kind !== "security" || r.status !== "open"))).toEqual([["rest", ["docsNew", "bug", "secFiled"]]]);
    expect(blocks(rows.filter((r) => r.id.startsWith("secN")))).toEqual([["security", ["secNew"]]]);
  });
});

describe("filedTwins", () => {
  // Two reports of one socket.io hole, as this machine's findings hold them, and a stranger.
  const hole = "Default socket.io namespace is unauthenticated: any web page can stream all sessions' transcripts from 127.0.0.1";
  const holeFiled = "Default socket.io namespace streams every session transcript to any origin without a bearer check";
  type Row = { id: string; status: AgentFinding["status"]; title: string; projectId: string; evidence: string[] };
  const row = (id: string, status: Row["status"], title: string, projectId = "k"): Row => ({
    id,
    status,
    title,
    projectId,
    evidence: ["apps/api/src/ws/events.gateway.ts:40"],
  });
  const ids = (list: Row[]) => [...filedTwins(list)].map(([id, twins]) => [id, twins.map((t) => t.id)]);

  it("names the filed finding an open one repeats, in the same project only", () =>
    expect(
      ids([
        row("open", "open", hole),
        row("filed", "filed", holeFiled),
        row("elsewhere", "open", hole, "other"),
        row("stranger", "open", "README describes a deploy command that package.json lacks"),
      ]),
    ).toEqual([["open", ["filed"]]]));
  it("takes no dismissed finding for a twin and gives a filed one none", () =>
    expect(ids([row("open", "open", hole), row("gone", "dismissed", holeFiled), row("filed", "filed", hole)])).toEqual([
      ["open", ["filed"]],
    ]));
});

// The «Знахідки» tab's count and the inbox's reload signal, from the sessions alone.
describe("scopeOpenFindings", () => {
  const sessions = [
    { id: "s1", projectId: "a", openFindings: 2 },
    { id: "s2", projectId: "b", openFindings: 1 },
    { id: "s3", projectId: "a" },
    { id: "s4", projectId: "c", openFindings: 0 },
  ];

  it("sums the open findings of the scope's sessions; no scope is every project", () => {
    expect(scopeOpenFindings(sessions, ["a"]).total).toBe(2);
    expect(scopeOpenFindings(sessions, undefined).total).toBe(3);
    expect(scopeOpenFindings(sessions, []).total).toBe(0);
  });

  it("changes the signature when a decision and a new report leave the total as it was", () => {
    const before = scopeOpenFindings(sessions, undefined);
    const after = scopeOpenFindings(
      sessions.map((s) => (s.id === "s1" ? { ...s, openFindings: 1 } : s.id === "s2" ? { ...s, openFindings: 2 } : s)),
      undefined,
    );
    expect(after.total).toBe(before.total);
    expect(after.signature).not.toBe(before.signature);
  });

  it("ignores sessions outside the scope", () =>
    expect(scopeOpenFindings([...sessions, { id: "s5", projectId: "c", openFindings: 4 }], ["a", "b"]).signature).toBe(
      scopeOpenFindings(sessions, ["a", "b"]).signature,
    ));
});
