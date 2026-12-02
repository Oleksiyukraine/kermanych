// Worktree setup (docs/specs/2026-12-02-worktree-setup.md). The repository says how to prepare a
// fresh worktree (install dependencies, generate files) and how to clean one up before it is
// removed, in `.kermanych/worktree.json`, read from the worktree itself so the commands travel
// with the branch. Shared by the api, which runs them, and the ui, which shows the run.

export const WORKTREE_CONFIG_PATH = ".kermanych/worktree.json";

// The variables every setup and teardown gets (decision 10); `.env` cannot override them.
export const WORKTREE_ROOT_VAR = "KERMANYCH_ROOT_PATH";
export const WORKTREE_PATH_VAR = "KERMANYCH_WORKTREE_PATH";
export const WORKTREE_BRANCH_VAR = "KERMANYCH_BRANCH";

// Decision 8: the setup's limit, and the range `timeoutMinutes` may set it to.
export const WORKTREE_SETUP_DEFAULT_MINUTES = 10;
export const WORKTREE_SETUP_MIN_MINUTES = 1;
export const WORKTREE_SETUP_MAX_MINUTES = 60;
// Decision 9: teardown has a fixed limit; the removal never waits longer.
export const WORKTREE_TEARDOWN_MS = 2 * 60_000;

export type WorktreeConfig = { setup?: string; teardown?: string; timeoutMinutes?: number };
export type WorktreeConfigRead = { ok: true; config: WorktreeConfig } | { ok: false; error: string };

// What the worktree's file says, for the «Сесія» tab's `WORKTREE` row (decision 13).
export type WorktreeConfigStatus = { kind: "missing" } | { kind: "invalid"; error: string } | { kind: "ok"; setup: boolean; teardown: boolean };

// The session's latest setup run, persisted on the row (decision 4: it outlives restarts).
// `exitCode` is null when the process was killed or never started; `error` is the reason of a
// failure as the operator reads it. `noticeShown` / `modelTold`: the failure's transcript notice
// and the paragraph for the model went out (decision 6), each once per failed run.
// A cross-repo session runs each repository's `setup` in turn (decision 16): `command` is the one
// running or the last one run, and `repo` names its project — set only on a cross-repo run.
export type WorktreeSetupRun = {
  state: "running" | "done" | "failed";
  command: string;
  repo?: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  error?: string;
  noticeShown?: boolean;
  modelTold?: boolean;
};

// GET /sessions/:id/worktree-setup.
export type WorktreeSetupInfo = { config: WorktreeConfigStatus; run: WorktreeSetupRun | null };

// GET /sessions/:id/worktree-setup/logs?since=. `seq` grows within one api; `run` changes with
// every new run, so a client whose `run` changed clears what it shows.
export type WorktreeSetupLogs = { run: number; lines: { seq: number; text: string }[]; next: number };

const TOP_KEYS = { setup: true, teardown: true, timeoutMinutes: true };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Validate the file's text. The error names the exact field: it is shown in the stage's panel and
// handed to the agent with the failure paragraph to fix the file.
export function parseWorktreeConfig(text: string): WorktreeConfigRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `not valid JSON: ${(e as Error).message}` };
  }
  if (!isObject(raw)) return { ok: false, error: "the file must hold a JSON object" };
  for (const k of Object.keys(raw)) if (!Object.hasOwn(TOP_KEYS, k)) return { ok: false, error: `${k}: unknown field` };
  const config: WorktreeConfig = {};
  for (const k of ["setup", "teardown"] as const) {
    const v = raw[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || !v.trim()) return { ok: false, error: `${k}: must be a non-empty string` };
    config[k] = v;
  }
  const t = raw.timeoutMinutes;
  if (t !== undefined) {
    if (typeof t !== "number" || !Number.isInteger(t) || t < WORKTREE_SETUP_MIN_MINUTES || t > WORKTREE_SETUP_MAX_MINUTES)
      return { ok: false, error: `timeoutMinutes: must be a whole number from ${WORKTREE_SETUP_MIN_MINUTES} to ${WORKTREE_SETUP_MAX_MINUTES}` };
    config.timeoutMinutes = t;
  }
  return { ok: true, config };
}
