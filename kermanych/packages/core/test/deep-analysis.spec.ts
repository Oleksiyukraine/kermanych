// packages/core/test/deep-analysis.spec.ts
import { expect, test } from "vitest";
import { DEEP_ANALYSIS_SKILL, DEFAULT_SKILLS, deepAnalysisPrompt } from "../src";

// The task closes the prompt verbatim, so the operator's own words are the last thing read;
// the skill it names must be one Kermanych ships, or the name-resolved block is always empty.
test("deepAnalysisPrompt ends with the task and names the shipped skill", () => {
  const p = deepAnalysisPrompt("X", { questionnaire: true, delegate: false });
  expect(p.endsWith("## Task\n\nX")).toBe(true);
  expect(p).toContain(DEEP_ANALYSIS_SKILL);
  expect(DEFAULT_SKILLS.map((s) => s.name)).toContain(DEEP_ANALYSIS_SKILL);
});

// docs/specs/2026-12-02-decision-questionnaire-switch.md: with «Анкета рішень» off the interview
// goes back to one question per message and says so over the skill block's waves.
test("deepAnalysisPrompt asks one question per message with the questionnaire off", () => {
  const off = deepAnalysisPrompt("X", { questionnaire: false, delegate: false });
  expect(off).toContain("one question per message");
  expect(off).not.toContain("ask_decisions");
  expect(off).toContain("overrides any instruction below to ask in waves");
  expect(deepAnalysisPrompt("X", { questionnaire: true, delegate: false })).toContain("ask_decisions");
});

// docs/specs/2026-12-24-agent-task-delegation.md, decision 14: a session that may delegate hands the
// implementation over, and the operator's launch replaces the go-ahead; one that may not (a native
// harness) is never told of a tool it does not have.
test("deepAnalysisPrompt hands the implementation over only where the session can", () => {
  const on = deepAnalysisPrompt("X", { questionnaire: true, delegate: true });
  expect(on).toContain("`delegate_task`");
  expect(on).toContain("The operator's launch is the go-ahead");
  const off = deepAnalysisPrompt("X", { questionnaire: true, delegate: false });
  expect(off).not.toContain("delegate_task");
  expect(off).toContain("ask for an explicit go-ahead");
});
