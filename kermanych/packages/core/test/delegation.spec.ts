import { describe, expect, it } from "vitest";
import {
  delegationDocumentsBlock,
  delegationNext,
  delegationResultsPrompt,
  delegationTextOf,
  proposedDelegationId,
  proposedDelegationText,
  renderDelegationDescription,
  validateDelegation,
  validateDelegationReport,
  type Delegation,
  type DelegationFacts,
  type DelegationStatus,
} from "../src";

// docs/specs/2026-12-24-agent-task-delegation.md

const facts = (over: Partial<DelegationFacts>): DelegationFacts => ({ cardGone: false, rested: false, ...over });
const next = (status: DelegationStatus, over: Partial<DelegationFacts>, executorId?: string) =>
  delegationNext({ status, ...(executorId ? { executorId } : {}) }, facts(over));

describe("delegationNext", () => {
  it("waits as a card until a session runs it, and is lost with the card", () => {
    expect(next("filed", {})).toBe("filed");
    expect(next("filed", { session: { status: "queued" } })).toBe("running");
    expect(next("filed", { cardGone: true })).toBe("removed");
    expect(next("running", {}, "s")).toBe("removed");
  });

  it("is merged only once the executor's turn is over", () => {
    expect(next("running", { session: { status: "thinking" }, pull: "merged" })).toBe("running");
    expect(next("running", { session: { status: "in_review" }, pull: "merged" })).toBe("merged");
    // The session was finished, or its card deleted, before the merge was seen.
    expect(next("running", { session: { status: "merged" }, pull: "merged" })).toBe("merged");
    expect(next("running", { session: { status: "in_review" }, pull: "merged", cardGone: true })).toBe("merged");
  });

  it("keeps waiting for a finished session's pull request while the merge can still come", () => {
    for (const pull of ["open", "offline", "rate_limited", "error"] as const) expect(next("running", { session: { status: "merged" }, pull })).toBe("running");
    for (const pull of [undefined, "not_found", "unsupported", "no_access"] as const) expect(next("running", { session: { status: "merged" }, pull })).toBe("finished");
    expect(next("running", { session: { status: "in_review" }, pull: "closed" })).toBe("closed");
  });

  it("calls a stop a result only after a rest, and never a stop the restart made", () => {
    expect(next("running", { session: { status: "stopped" } })).toBe("running");
    expect(next("running", { session: { status: "stopped" }, rested: true })).toBe("stopped");
    expect(next("running", { session: { status: "error" }, rested: true })).toBe("stopped");
    expect(next("running", { session: { status: "stopped", restartHold: "setting" }, rested: true })).toBe("running");
    // A child that died, a turn the operator restarted or the provider's error ended is a stop, woken since or not.
    for (const restartHold of ["died", "restarted", "unfinished", "failed"] as const) expect(next("running", { session: { status: "stopped", restartHold }, rested: true })).toBe("stopped");
    // Known as stopped, it stays so after a restart of the app forgot how long it rested…
    expect(next("stopped", { session: { status: "stopped" } })).toBe("stopped");
    // …until the operator writes to it, or merges the pull request it had left.
    expect(next("stopped", { session: { status: "thinking" } })).toBe("running");
    expect(next("stopped", { session: { status: "stopped" }, pull: "merged" })).toBe("merged");
  });
});

describe("the tools' arguments", () => {
  it("names the first problem of a proposal", () => {
    const ok = { title: "Fix the filter", task: "Do it." };
    expect(validateDelegation(ok)).toEqual({ ok: true, value: { title: "Fix the filter", text: "Do it.", repositories: [], findings: [], documents: [] } });
    for (const [args, what] of [
      [{ ...ok, title: " " }, "title"],
      [{ ...ok, title: "x".repeat(121) }, "title"],
      [{ ...ok, task: undefined }, "task"],
      [{ ...ok, task: "x".repeat(30_001) }, "task"],
      [{ ...ok, repositories: "BE" }, "repositories"],
      [{ ...ok, findings: [1] }, "findings"],
      [{ ...ok, documents: ["docs/a.md", "src/a.ts"] }, "documents"],
      [{ ...ok, documents: Array.from({ length: 6 }, (_, i) => `d${i}.md`) }, "documents"],
      [{ ...ok, replaces: "" }, "replaces"],
    ] as const) {
      const v = validateDelegation(args);
      expect(v.ok ? "" : v.error).toContain(`\`${what}\``);
    }
  });

  it("takes a report without deviations and refuses one without a summary", () => {
    expect(validateDelegationReport({ summary: " Done. ", deviations: " " })).toEqual({ ok: true, value: { summary: "Done.", from: "report" } });
    expect(validateDelegationReport({ deviations: "x" }).ok).toBe(false);
  });
});

describe("texts", () => {
  it("gives the task text back from the card, whatever the text itself holds", () => {
    const text = "# Task\n\n---\nDelegated by hand, step two.";
    const card = renderDelegationDescription(text, { project: "BE", branch: "feature/a", session: "Audit" });
    expect(card).toContain("project «BE», branch `feature/a`, session «Audit»");
    expect(delegationTextOf(card)).toBe(text);
    expect(delegationTextOf("Typed over.")).toBe("Typed over.");
  });

  it("gives the executor the text of a document only when its branch does not hold it", () => {
    const doc = (path: string, state: "placed" | "differs" | "elsewhere") => ({ projectId: "p", path, content: `TEXT OF ${path}`, state });
    expect(delegationDocumentsBlock([])).toBe("");
    const placed = delegationDocumentsBlock([doc("docs/a.md", "placed")]);
    expect(placed).toContain("In your working tree already: `docs/a.md`");
    expect(placed).not.toContain("TEXT OF");
    const mixed = delegationDocumentsBlock([doc("docs/a.md", "placed"), doc("docs/b.md", "differs"), doc("docs/c.md", "elsewhere")]);
    expect(mixed).toContain("another version of `docs/b.md`");
    expect(mixed).toContain('<document path="docs/b.md">\nTEXT OF docs/b.md\n</document>');
    expect(mixed).toContain("TEXT OF docs/c.md");
    expect(mixed).not.toContain("TEXT OF docs/a.md");
  });

  it("finds the delegation in the tool's own answer only", () => {
    const id = "28cc3006-e620-419f-9066-84748049a252";
    expect(proposedDelegationId(proposedDelegationText(id))).toBe(id);
    expect(proposedDelegationId(`Not proposed: finding ${id} is already filed.`)).toBeUndefined();
  });

  it("puts every waiting result into one message, with what the author must know of each", () => {
    const d = (over: Partial<Delegation>): Delegation => ({
      id: "d1", sessionId: "a", status: "merged", title: "One", text: "T", projectIds: ["p"], findingIds: [], createdAt: "", updatedAt: "", ...over,
    });
    const text = delegationResultsPrompt([
      d({ findingIds: ["f1"], pulls: [{ projectId: "p", state: "merged", number: 359, url: "https://github.com/o/r/pull/359" }], report: { summary: "Did it.", deviations: "Kept the old name.", from: "report" } }),
      d({ id: "d5", title: "Five", projectIds: ["p"], documents: [{ projectId: "p", path: "docs/plan.md", content: "x" }, { projectId: "q", path: "docs/other.md", content: "x" }] }),
      d({ id: "d2", title: "Two", status: "closed", findingIds: ["f2"], report: { summary: "PR is open.", from: "reply" } }),
      d({ id: "d3", title: "Three", status: "stopped", edited: true, text: "Shorter task." }),
      d({ id: "d4", title: "Four", status: "rejected" }),
    ]);
    expect(text).toContain("The results of 4 tasks");
    expect(text).toContain("#359 https://github.com/o/r/pull/359 (merged)");
    expect(text).toContain("Findings marked resolved: f1");
    expect(text).toContain("Kept the old name.");
    // Only what the executor could merge is on `origin`.
    expect(text).toMatch(/amended by the executor: `docs\/plan\.md`\. Take/);
    expect(text).not.toContain("docs/other.md");
    expect(text).toContain("Findings open again: f2");
    expect(text).toContain("did not call `report_delegation`");
    expect(text).toMatch(/Three\nDelegation d3: NOT finished[\s\S]*left no report[\s\S]*Shorter task\./);
    expect(text).toContain("rejected these proposals; do not propose them again unchanged: «Four» (d4)");
  });
});
