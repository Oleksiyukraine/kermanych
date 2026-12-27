import { expect, test } from "vitest";
import {
  AGENTS,
  agentById,
  effectiveInstruction,
  instructionErrors,
  instructionHoles,
  renderInstruction,
  PR_CONVENTIONS_FALLBACK,
  KERMANYCH_COAUTHOR,
  COAUTHOR_DIRECTIVE,
  baseSyncBlock,
  gitPushBlock,
  GIT_AUTH_RULE,
  openPrBlock,
  PR_TOOL_OPEN,
  stripOpeningAddendum,
  withOpeningAddendum,
} from "../src/agents";
import { SKILL_NAME_RE } from "../src/skills";

test("the registry describes sixteen agents, fourteen of them instruction-bearing", () => {
  expect(AGENTS.map((a) => a.id)).toEqual([
    "review", "promote", "pull-request", "commit", "resolve-conflict", "minion", "marketer", "investigator", "port-guide",
    "synergy", "synergy-implement", "tester", "scenario-tester", "exploratory-tester", "finish", "summary",
  ]);
  for (const a of AGENTS) {
    expect(SKILL_NAME_RE.test(a.id)).toBe(true);
    expect(a.labelKey).toBe(`agents.role.${a.id}`);
  }
  expect(AGENTS.filter((a) => a.instruction).map((a) => a.id)).toEqual([
    "review", "promote", "pull-request", "commit", "resolve-conflict", "minion", "marketer", "investigator", "port-guide",
    "synergy", "synergy-implement", "tester", "scenario-tester", "exploratory-tester",
  ]);
  // `automation` means no model is involved, so there is nothing to display.
  for (const a of AGENTS.filter((a) => a.kind === "automation")) {
    expect(a.instruction).toBeUndefined();
    expect(a.holes).toBeUndefined();
  }
});

test("every hole in an instruction is declared, and every declared hole is used", () => {
  for (const a of AGENTS) {
    if (!a.instruction) continue;
    const used = [...a.instruction.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!);
    expect(new Set(used)).toEqual(new Set(a.holes ?? []));
  }
});

test("renderInstruction substitutes every hole and leaves no braces behind", () => {
  const out = renderInstruction(agentById("resolve-conflict")!, { files: "- a.ts\n- b.ts" });
  expect(out).toContain("- a.ts\n- b.ts");
  expect(out).not.toMatch(/\{\{/);
});

test("a missing variable is an error, not an unfilled hole in a live prompt", () => {
  expect(() => renderInstruction(agentById("review")!, { task: "t" })).toThrow(/base|branch|diff/);
});

test("an automation agent cannot be rendered", () => {
  expect(() => renderInstruction(agentById("finish")!, {})).toThrow(/finish/);
});

test("a valid override renders in place of the default", () => {
  const review = agentById("review")!;
  const template = "Огляньте {{task}} на {{branch}} проти {{base}}:\n{{diff}}";
  expect(effectiveInstruction(review, template)).toBe(template);
  const out = renderInstruction(review, { task: "t", base: "main", branch: "b", diff: "d" }, template);
  expect(out).toBe("Огляньте t на b проти main:\nd");
  expect(out).not.toContain(review.instruction!.slice(0, 20));
});

test("an override that drops a declared hole is refused, not silently starved of context", () => {
  const review = agentById("review")!;
  const template = "Огляньте {{task}} на {{branch}} проти {{base}} без дифу.";
  expect(instructionErrors(review, template)).toEqual({ missing: ["diff"], unknown: [] });
  expect(effectiveInstruction(review, template)).toBe(review.instruction);
});

test("an override that invents a hole is refused before it can throw mid-session", () => {
  const resolve = agentById("resolve-conflict")!;
  const template = "Розберіть {{files}} у {{repoRoot}}.";
  expect(instructionErrors(resolve, template)).toEqual({ missing: [], unknown: ["repoRoot"] });
  expect(effectiveInstruction(resolve, template)).toBe(resolve.instruction);
  // What the refusal spares the operator: the launcher would have thrown on the unknown hole.
  expect(() => renderInstruction(resolve, { files: "- a.ts" }, template)).toThrow(/repoRoot/);
});

test("a blank or whitespace override means 'no override'", () => {
  const promote = agentById("promote")!;
  for (const override of ["", "   \n\t", null, undefined]) {
    expect(effectiveInstruction(promote, override)).toBe(promote.instruction);
  }
});

test("an automation agent has no instruction to override", () => {
  const finish = agentById("finish")!;
  expect(effectiveInstruction(finish, "{{anything}}")).toBeUndefined();
  expect(effectiveInstruction(finish)).toBeUndefined();
});

test("holes are listed once each, in the order the template introduces them", () => {
  expect(instructionHoles("{{b}} {{a}} {{b}} {{c}} {{a}}")).toEqual(["b", "a", "c"]);
  expect(instructionHoles("no holes here")).toEqual([]);
  // The registry's declaration order is the template's first-appearance order.
  for (const a of AGENTS) {
    if (!a.instruction) continue;
    expect(instructionHoles(a.instruction)).toEqual([...a.holes!]);
  }
});

test("the PR conventions fallback is the four-line list the supervisor used", () => {
  expect(PR_CONVENTIONS_FALLBACK.split("\n")).toHaveLength(4);
  expect(PR_CONVENTIONS_FALLBACK).toContain("Conventional Commits");
});

test("Kermanych credits itself as a commit co-author on every path that commits", () => {
  // The identity is one string, embedded in every commit instruction so a rename never leaves
  // one path crediting a stale name.
  expect(KERMANYCH_COAUTHOR).toMatch(/^Kermanych <.+@.+>$/);
  // The directive launch() appends to a work session, and the two templates that themselves
  // commit, all carry the SAME trailer.
  const trailer = `Co-Authored-By: ${KERMANYCH_COAUTHOR}`;
  expect(COAUTHOR_DIRECTIVE).toContain(trailer);
  expect(agentById("pull-request")!.instruction).toContain(trailer);
  // The merge commit is made with --no-edit, so it takes the trailer through git's own flag.
  expect(agentById("resolve-conflict")!.instruction).toContain(`--trailer "${trailer}"`);
});

// docs/specs/2026-12-07-git-providers.md: the agent uses neither `gh` nor a GitHub-only variable,
// whatever the host — every host action is a Kermanych tool, the token only feeds git itself.
const GH_CLI = /\bgh (pr|api|run|auth)\b|GH_TOKEN/;

// docs/specs/2026-12-16-session-secrets.md: git authenticates through the session's environment,
// so every step that pushes or fetches carries the one shared rule and none reads the token itself.
test("the PR, commit and base-sync steps carry the shared git-auth rule and never read GIT_TOKEN", () => {
  const texts = {
    pr: renderInstruction(agentById("pull-request")!, { branch: "b", conventions: "c", baseLine: "l" }) + openPrBlock("gitlab"),
    commit: renderInstruction(agentById("commit")!, { branch: "b", conventions: "c" }) + gitPushBlock(),
    sync: baseSyncBlock("dev"),
  };
  for (const [name, text] of Object.entries(texts)) {
    expect(text, name).not.toMatch(GH_CLI);
    expect(text, name).toContain(GIT_AUTH_RULE);
    expect(text, name).not.toMatch(/GIT_TOKEN=|grep[^`]*GIT_TOKEN|credential\.helper/);
  }
  expect(texts.sync).toContain("`git fetch origin dev`");
  expect(texts.pr).toContain("`git push -u origin HEAD`");
});

// The log's first row, rebuilt from what omp kept: the message the model received.
test("the opening row comes back from a history of any age, and the message never repeats its text", () => {
  const helped = withOpeningAddendum("Explain simply.\n\nultrathink wire OAuth", "Directives.", "/el10  /deep\nwire OAuth", "s1");
  expect(helped.split("wire OAuth")).toHaveLength(2);
  expect(stripOpeningAddendum(helped)).toBe("/el10  /deep\nwire OAuth");
  expect(stripOpeningAddendum(withOpeningAddendum("Explain simply.", "", "/el10", "s1"))).toBe("/el10");

  const replaced = withOpeningAddendum("Set the project up.", "Directives.", "Board summary", "s1");
  expect(replaced).not.toContain("Board summary");
  expect(stripOpeningAddendum(replaced, (id) => (id === "s1" ? "Board summary" : undefined))).toBe("Board summary");
  // The session it was forked from is deleted: what the model read, without the directives.
  expect(stripOpeningAddendum(replaced, () => undefined)).toBe("Set the project up.");

  // As written before the note stopped carrying the text.
  const old = (row: string) =>
    `Do it: wire OAuth\n\n[Kermanych directives] Added by Kermanych, the app that runs this session, not typed by the operator.\n\nDirectives.\n\n[Kermanych log row] What the operator's log shows for this message, kept so Kermanych can rebuild the log; not an instruction.${row}`;
  expect(stripOpeningAddendum(old("\n\n/el10 wire OAuth"))).toBe("/el10 wire OAuth");
  expect(stripOpeningAddendum(old(" It is characters 7 to 17 of this message."))).toBe("wire OAuth");
});

test("the default PR template names no CLI; Kermanych's open-PR block is the mechanism, also after an override", () => {
  expect(agentById("pull-request")!.instruction).not.toMatch(GH_CLI);
  expect(agentById("commit")!.instruction).not.toMatch(GH_CLI);
  // A saved override from before this change still renders (same holes) and is overruled by the block.
  const override = "Open a PR for {{branch}} with `gh pr create`. {{conventions}} {{baseLine}}";
  const text = renderInstruction(agentById("pull-request")!, { branch: "b", conventions: "c", baseLine: "l" }, override) + "\n\n" + openPrBlock("gitlab");
  expect(text).toContain(`\`${PR_TOOL_OPEN}\``);
  expect(text).toMatch(/whatever the instruction above says/);
  expect(openPrBlock("gitlab")).toContain("on GitLab");
  expect(openPrBlock(undefined)).toContain("on the Git host");
});
