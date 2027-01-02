// apps/api/src/worktree/worktree-config.ts
// The worktree's own `.kermanych/worktree.json` (docs/specs/2026-12-02-worktree-setup.md): read
// it, build the environment its commands get, and run its `teardown` before the tree goes.
// The setup's run lives in WorktreeSetupService; the teardown is here because WorktreeService
// runs it from removeWorktree, the one door every removal goes through (decision 9).
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PREVIEW_CONFIG_PATH,
  WORKTREE_BRANCH_VAR,
  WORKTREE_CONFIG_PATH,
  WORKTREE_PATH_VAR,
  WORKTREE_ROOT_VAR,
  WORKTREE_TEARDOWN_MS,
  parsePreviewConfig,
  parseWorktreeConfig,
  type ProjectWorktreeConfig,
  type WorktreeConfig,
  type WorktreeConfigStatus,
} from "@kermanych/core";
import { previewDotenv } from "../preview/preview-dotenv";
import { minutes, spawnShellStep, stopShellStep, stripAnsi } from "../runtime/shell-step";
import { OUTSIDE_CONFIG_ERROR, realPathInside } from "./real-path";

export type WorktreeConfigFile = { status: WorktreeConfigStatus; config?: WorktreeConfig };

export async function readWorktreeConfig(dir: string): Promise<WorktreeConfigFile> {
  const file = join(dir, WORKTREE_CONFIG_PATH);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return { status: { kind: "missing" } };
    return { status: { kind: "invalid", error: `cannot read the file: ${(err as Error).message}` } };
  }
  const parsed = parseWorktreeConfig(text);
  if (!parsed.ok) {
    const inside = await realPathInside(dir, file).catch(() => undefined);
    return { status: { kind: "invalid", error: inside ? parsed.error : OUTSIDE_CONFIG_ERROR } };
  }
  return { status: { kind: "ok", setup: !!parsed.config.setup, teardown: !!parsed.config.teardown }, config: parsed.config };
}

// The file's text as the project's state (docs/specs/2026-12-03-project-worktree-setup.md,
// decision 4): `undefined` text is a missing file.
export function projectWorktreeConfig(text: string | undefined): ProjectWorktreeConfig {
  if (text === undefined) return { kind: "missing" };
  const parsed = parseWorktreeConfig(text);
  return parsed.ok ? { kind: "ok", ...parsed.config } : { kind: "invalid", error: parsed.error };
}

// Decision 5: the preview's `setup`, the agent's starting point, when its file parses.
export function previewSetupOf(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const parsed = parsePreviewConfig(text);
  return parsed.ok ? parsed.config.setup?.trim() || undefined : undefined;
}

// Both files as a worktree holds them, for the setup card's opening prompt. One that is really
// outside the worktree reads as absent: its text would go to the model.
export async function readProjectSetupFiles(dir: string): Promise<{ text?: string; previewSetup?: string }> {
  const [text, preview] = await Promise.all([WORKTREE_CONFIG_PATH, PREVIEW_CONFIG_PATH].map((path) => readInside(dir, path)));
  const previewSetup = previewSetupOf(preview);
  return { ...(text !== undefined ? { text } : {}), ...(previewSetup ? { previewSetup } : {}) };
}

async function readInside(dir: string, path: string): Promise<string | undefined> {
  try {
    const real = await realPathInside(dir, join(dir, path));
    return real && (await readFile(real, "utf8"));
  } catch {
    return undefined;
  }
}

// Decision 10: the worktree's `.env` by the preview's rules, under Kermanych's three names.
export async function worktreeEnv(repo: string, wtDir: string, branch: string): Promise<Record<string, string>> {
  return { ...(await previewDotenv(wtDir)), [WORKTREE_ROOT_VAR]: repo, [WORKTREE_PATH_VAR]: wtDir, [WORKTREE_BRANCH_VAR]: branch };
}

// The branch checked out in a tree ("" on a detached HEAD or a broken tree).
function currentBranch(dir: string): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  execFile("git", ["branch", "--show-current"], { cwd: dir, timeout: 5_000 }, (err, out) => resolve(err ? "" : out.trim()));
  return promise;
}

// Lines of a teardown's output kept for the failure's reason.
const TEARDOWN_TAIL_LINES = 10;

// Run the tree's `teardown`, if its file has one, within WORKTREE_TEARDOWN_MS. Never throws:
// answers the failure's reason (with the output's last lines), or undefined when it exited 0 or
// there was nothing to run. An invalid file is not a teardown failure — there is no command.
export async function runWorktreeTeardown(repo: string, wtDir: string, limitMs = WORKTREE_TEARDOWN_MS): Promise<string | undefined> {
  const { config } = await readWorktreeConfig(wtDir);
  if (!config?.teardown) return undefined;
  const env = await worktreeEnv(repo, wtDir, await currentBranch(wtDir));
  const tail: string[] = [];
  const step = spawnShellStep(config.teardown, wtDir, env, "worktree teardown", (line) => {
    tail.push(stripAnsi(line));
    if (tail.length > TEARDOWN_TAIL_LINES) tail.shift();
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void stopShellStep(step, 2_000);
  }, limitMs);
  await step.exited;
  clearTimeout(timer);
  if (step.code === 0) return undefined;
  const reason = timedOut ? `did not finish within ${minutes(limitMs)}` : step.reason;
  return tail.length ? `${reason}\n${tail.join("\n")}` : reason;
}
