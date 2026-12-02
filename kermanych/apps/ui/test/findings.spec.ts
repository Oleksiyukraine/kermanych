import { describe, expect, it } from "vitest";
import type { AgentFinding } from "@kermanych/core";
import { pickFindingIssueType, pickPlaneFindingIssueType, seedWithFindings } from "../src/lib/findings";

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
