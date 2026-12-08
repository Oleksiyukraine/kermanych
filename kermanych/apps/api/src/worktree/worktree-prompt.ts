// apps/api/src/worktree/worktree-prompt.ts
// What the model and the operator are told about the worktree's setup
// (docs/specs/2026-12-02-worktree-setup.md, decisions 6 and 12).
import { WORKTREE_CONFIG_PATH, parseWorktreeConfig, type WorktreeSetupRun } from "@kermanych/core";

// The default skill (packages/core/src/skills.ts) «Налаштувати» inlines.
export const WORKTREE_CONFIG_SKILL = "worktree-config";

// Log lines the model gets with a failure, and the ones the transcript notice shows.
export const SETUP_TAIL_FOR_MODEL = 30;
export const SETUP_TAIL_FOR_NOTICE = 10;

// The reason as one phrase: the command's own when it ran, the file's error when it did not;
// a cross-repo run's names the repository first (decision 16).
export function setupFailureReason(run: WorktreeSetupRun): string {
  const reason = run.error ?? (run.exitCode !== undefined && run.exitCode !== null ? `exited with code ${run.exitCode}` : "failed");
  return run.repo ? `${run.repo}: ${reason}` : reason;
}

// Decision 6: goes in front of the model's next prompt — the opening one, or the operator's next
// message after a failed rerun — once per failed run.
export function setupFailurePrompt(run: WorktreeSetupRun, tail: readonly string[]): string {
  const where = run.repo ? ` of the repository ${run.repo}` : "";
  const what = run.command ? `the setup command \`${run.command}\`${where} from \`${WORKTREE_CONFIG_PATH}\`` : `\`${WORKTREE_CONFIG_PATH}\`${where}`;
  return [
    `Kermanych prepared this worktree before handing it to you, and the preparation failed: ${what} — ${setupFailureReason(run)}. Dependencies or generated files may be missing.`,
    ...(tail.length ? [`The last lines of its output:\n\`\`\`\n${tail.join("\n")}\n\`\`\``] : []),
    `Fix the setup in \`${WORKTREE_CONFIG_PATH}\` or the environment before you take on the task, and commit a fix to the file with your work.`,
  ].join("\n\n");
}

// «Налаштувати» (decision 12): the Kermanych prompt asking the session's agent for the file. The
// supervisor appends the resolved `worktree-config` skill block, like «Доручити агенту».
// `error`: the file's current validation error; absent when there is no file or no `setup`.
export function worktreeConfigPrompt(error?: string): string {
  const state = error
    ? `This repository's \`${WORKTREE_CONFIG_PATH}\` is invalid: ${error}`
    : `This repository has no \`${WORKTREE_CONFIG_PATH}\` with a \`setup\` yet, so every new worktree starts without its dependencies installed.`;
  return [
    "The operator asks you to set up how Kermanych prepares this repository's worktrees, now, while the task is still in progress.",
    "",
    state,
    "",
    `${error ? "Fix" : "Write"} the file by the skill below: read how this repository installs its dependencies and generates its files (lockfiles, package scripts, README, CI config) rather than guessing. Run the setup command yourself in this worktree until it exits 0. Commit the file on this branch. The task continues after this.`,
  ].join("\n");
}

// The project's setup card (docs/specs/2026-12-03-project-worktree-setup.md, decisions 2 and 5):
// what its agent is told, from the files its worktree — forked from the base — holds. The launch
// appends the resolved `worktree-config` skill block. `text`: the file as it is, absent when there
// is none; `previewSetup`: the preview's `setup`, the starting point when there is one.
export function projectWorktreeConfigPrompt(input: { text?: string; previewSetup?: string }): string {
  const parsed = input.text === undefined ? undefined : parseWorktreeConfig(input.text);
  const state =
    parsed === undefined || (parsed.ok && !parsed.config.setup)
      ? `The base branch has no \`${WORKTREE_CONFIG_PATH}\` with a \`setup\` yet, so every new worktree of this project starts without its dependencies installed: agents install them themselves or borrow \`node_modules\` from the main checkout, which runs their tests on another branch's dependencies.`
      : !parsed.ok
        ? `The base branch's \`${WORKTREE_CONFIG_PATH}\` is invalid: ${parsed.error}. Every new worktree of this project starts with a failed setup.`
        : `The base branch's \`${WORKTREE_CONFIG_PATH}\` is:\n\`\`\`json\n${input.text!.trim()}\n\`\`\`\nThe operator wants to change it. Ask them what to change before you edit the file.`;
  return [
    `You are setting up how Kermanych prepares this repository's worktrees. This session has one job: \`${WORKTREE_CONFIG_PATH}\` on this branch, for a pull request that carries no other change than the documentation the project's documentation policy requires for it.`,
    state,
    ...(input.previewSetup
      ? [
          `The live preview's \`.kermanych/preview.json\` already prepares this repository with its \`setup\`: \`${input.previewSetup}\`. Start from it, but keep only what a fresh worktree needs before an agent works in it (installing dependencies, quick code generation); leave out what only the preview needs (building the app, dev servers, watchers).`,
        ]
      : []),
    `Write the file by the skill below: read how this repository installs its dependencies and generates its files (lockfiles, package scripts, README, CI config) rather than guessing. Run the setup command yourself in this worktree, with the variables the skill names, until it exits 0. Commit \`${WORKTREE_CONFIG_PATH}\` on this branch, together with the documents the project's documentation policy requires for this change, if it has one (the task document, for instance); no other file. Do not push and do not open the pull request: the operator reviews the command and opens it.`,
  ].join("\n\n");
}
