// The texts Kermanych's own agents are given. Every case here pins the DEFAULT template —
// the one compiled into the registry, which is what a project that has not edited its agent
// still gets, byte for byte. The per-project override is the last case: it replaces the
// template and nothing else, so the assigned-skills block still trails the prompt.
import { expect, test } from "vitest";
import { agentById, assignedBlock, renderInstruction, PR_CONVENTIONS_FALLBACK, KERMANYCH_COAUTHOR } from "@kermanych/core";

test("the default review instruction is byte-identical to the text the supervisor used", () => {
  const out = renderInstruction(agentById("review")!, {
    task: "TASK", base: "dev", branch: "feature/x", diff: "DIFF",
  });
  expect(out).toBe(
    `You are an INDEPENDENT code reviewer. You did NOT do this work and have no prior ` +
      `context — audit ONLY the task and the diff below, with fresh eyes.\n\n` +
      `## Original task\nTASK\n\n` +
      `## Diff (base \`dev\` → branch \`feature/x\`)\n` +
      "```diff\nDIFF\n```\n\n" +
      `Perform a FULL audit: does the change satisfy the task; are any requirements missed ` +
      `or only partly done; are there bugs, edge cases, or security issues; are tests present ` +
      `and meaningful; is the code sound? The diff was most likely written by an AI agent, so ` +
      `check its typical failures explicitly:\n` +
      `- Hallucinated code: imports, packages, functions, methods, options, CLI flags or config keys ` +
      `that do not exist in this repository or in the version of the dependency it uses — open the ` +
      `source or the lockfile and confirm each new one.\n` +
      `- Weakened tests: assertions removed or loosened, expected values rewritten to match the new ` +
      `output, tests skipped or deleted, mocks that replace the very code under test. Read the test ` +
      `changes as closely as the code changes.\n` +
      `- Shallow tests: tests that only check that something was called or did not throw, or that ` +
      `would still pass if the change were reverted.\n` +
      `- Duplication: a new helper, type or constant that repeats one the repository already has.\n` +
      `- Untrusted input: data from users, files, the network, PR comments or model output reaching a ` +
      `shell, SQL, HTML, a file path or a prompt without validation or escaping.\n` +
      `- Secrets: tokens, keys or passwords in code, fixtures or logs.\n\n` +
      `Also trace what a user would actually hit: for each new or changed button, command or route, follow the ` +
      `call from the UI handler to the API method and confirm it does what its label promises; look at the cost on ` +
      `realistic data sizes (hundreds of sessions, a thousand cards); and check new instructions and prompts against ` +
      `the project's other rules for contradictions.\n\n` +
      `You may read any file in the worktree for context, ` +
      `but you are read-only — do NOT modify anything or run commands. Finish with a clear ` +
      `verdict (APPROVE or NEEDS CHANGES) and a prioritized list of findings.`,
  );
});

test("the default conflict instruction is byte-identical", () => {
  const out = renderInstruction(agentById("resolve-conflict")!, { files: "- a.ts\n- b.ts" });
  expect(out).toBe(
    `A git merge is in progress in this worktree with conflicts in:\n` +
      `- a.ts\n- b.ts` +
      `\n\nResolve every conflict: edit each file, remove the conflict markers ` +
      `(<<<<<<<, =======, >>>>>>>), and combine BOTH sides so nothing is lost — keep this ` +
      `branch's changes AND the changes merged in from the base branch. When all conflicts ` +
      `are resolved, run \`git add -A && git commit --no-edit --trailer "Co-Authored-By: ${KERMANYCH_COAUTHOR}"\` to complete the merge. Do only this.`,
  );
});

test("the default pull-request instruction keeps the conventions fallback and the base sentence", () => {
  const out = renderInstruction(agentById("pull-request")!, {
    branch: "feature/x",
    conventions: PR_CONVENTIONS_FALLBACK,
    baseLine: "Target the PR at `dev`, unless the repo's PR conventions dictate a different base.",
  });
  expect(out.startsWith("Open a pull request for this session's branch `feature/x`.")).toBe(true);
  expect(out).toContain(PR_CONVENTIONS_FALLBACK);
  expect(out).toContain("2. Push `feature/x` to `origin` (set the upstream).");
  expect(out.endsWith("Reply with the PR URL when done. Do only this.")).toBe(true);
});

test("the default promote instruction keeps its branch hole", () => {
  const out = renderInstruction(agentById("promote")!, { branch: "feature/x" });
  expect(out).toContain("dedicated git worktree on branch `feature/x`, with the full toolset.");
});

test("a project's own template replaces the default text, and the skills block still trails it", () => {
  const def = agentById("promote")!;
  const block = assignedBlock([{ name: "kermanych-session", description: "d", body: "How isolation works." }]);
  const out = renderInstruction(def, { branch: "feature/x" }, "Наш власний промпт для {{branch}}.") + block;

  expect(out.startsWith("Наш власний промпт для feature/x.")).toBe(true);
  expect(out).not.toContain(def.instruction!.slice(0, 40));
  // The block is appended by the caller, not by the template, so an override cannot lose it.
  expect(out.endsWith(block)).toBe(true);
  expect(out).toContain("How isolation works.");
});
