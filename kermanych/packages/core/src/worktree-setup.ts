// Worktree setup (docs/specs/2026-12-02-worktree-setup.md). The repository says how to prepare a
// fresh worktree (install dependencies, generate files) and how to clean one up before it is
// removed, in `.kermanych/worktree.json`, read from the worktree itself so the commands travel
// with the branch. Shared by the api, which runs them, and the ui, which shows the run.
import type { SessionStatus } from "./types";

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

// ── Per project (docs/specs/2026-12-03-project-worktree-setup.md) ─────────────────────────────

// The card «Налаштувати» in Settings → Проєкт files (decision 3): `tasks.kind` marks it, and its
// branch is `chore/worktree-setup`.
export const WORKTREE_SETUP_CARD_KIND = "worktree-setup";
export const WORKTREE_SETUP_BRANCH_SLUG = "worktree-setup";

// The file as the base branch holds it. `ok` without `setup` reads as «не налаштовано».
export type ProjectWorktreeConfig =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; setup?: string; teardown?: string; timeoutMinutes?: number };

// The project's open setup card. `sessionId`/`branch`/`prUrl` come from this machine's session of
// it; absent when the card runs elsewhere or has not been launched.
export type ProjectWorktreeSetupCard = { taskId: string; status: SessionStatus; sessionId?: string; branch?: string; prUrl?: string };

// GET /projects/:id/worktree-setup. `ref` is what was read (`origin/dev`, or `dev` without a
// remote-tracking branch); `stale`: origin could not be asked, so it is the last fetch's state.
// `previewSetup`: the base's `.kermanych/preview.json` `setup`, when the file parses (decision 5).
// `cloud`: the card lookup answered — false means no card is known and a launch would fail.
export type ProjectWorktreeSetup = {
  base: string;
  ref: string;
  stale: boolean;
  config: ProjectWorktreeConfig;
  previewSetup?: string;
  card?: ProjectWorktreeSetupCard;
  cloud: boolean;
};

// Decisions 7–8: what the agent did instead of a setup, the first time. `nth`: the command's
// ordinal among the session's shell commands.
export type SelfInstall = { kind: "install" | "borrow"; command: string; nth: number; at: string };

// The subcommand that installs a manifest's dependencies, per manager; `null`: the bare manager
// installs (`yarn`). Installing a named package (`npm install lodash`) is a change, not setup.
const INSTALLS: Record<string, readonly (string | null)[]> = {
  npm: ["ci", "install", "i", "in"],
  pnpm: ["install", "i"],
  yarn: [null, "install"],
  bun: ["install", "i"],
  uv: ["sync"],
  poetry: ["install"],
  bundle: ["install", null],
  composer: ["install"],
};
// Flags of those managers that take a value, so the value is not read as the subcommand.
const VALUE_FLAGS: Record<string, true> = { "--prefix": true, "-C": true, "--dir": true, "--cwd": true, "--filter": true, "-F": true, "--workspace": true, "-w": true, "--gemfile": true };
const WRAPPERS: Record<string, true> = { sudo: true, env: true, time: true, command: true, exec: true, nice: true };
const SHELLS: Record<string, true> = { sh: true, bash: true, zsh: true };

// One simple command: the manager and its arguments, wrappers, `VAR=value` and redirections
// (`2>&1`, `> log`) dropped.
function installIn(segment: string): boolean {
  const words = segment
    .trim()
    .replace(/\d*[<>]+&?\s*\S*/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  while (words.length && (Object.hasOwn(WRAPPERS, words[0]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!))) words.shift();
  const tool = words[0]?.replace(/^.*\//, "");
  if (!tool) return false;
  if (Object.hasOwn(SHELLS, tool) && words[1] === "-c") return installCommand(words.slice(2).join(" "));
  if (tool === "pip" || tool === "pip3") return words[1] === "install" && words.slice(2).some((w) => w === "-r" || w.startsWith("--requirement"));
  if (!Object.hasOwn(INSTALLS, tool)) return false;
  const subs = INSTALLS[tool]!;
  const rest = words.slice(1);
  let i = 0;
  while (i < rest.length && rest[i]!.startsWith("-")) i += Object.hasOwn(VALUE_FLAGS, rest[i]!) ? 2 : 1;
  const sub = rest[i];
  if (sub === undefined) return subs.includes(null);
  if (!subs.includes(sub)) return false;
  // `npm install lodash` adds a package; only flags may follow an install of the manifest.
  return rest.slice(i + 1).every((w, k, all) => w.startsWith("-") || Object.hasOwn(VALUE_FLAGS, all[k - 1] ?? ""));
}

// Quotes, parentheses and backticks become spaces first, so `sh -c "cd x && npm ci"` and
// `(cd x && pnpm install)` split into their simple commands while `echo "npm ci"` stays an echo.
function installCommand(command: string): boolean {
  return command.replace(/['"()`]/g, " ").split(/&&|\|\||[;|\n]/).some(installIn);
}

// Decision 8, borrowing: `node_modules` reached outside the worktree — through
// `$KERMANYCH_ROOT_PATH`, the main checkout's absolute path, or `../` climbing at least as many
// levels as the worktree lies below the checkout.
function borrowCommand(command: string, rootPath: string, worktreePath: string): boolean {
  if (!command.includes("node_modules")) return false;
  if (/\$\{?KERMANYCH_ROOT_PATH\}?\/+node_modules/.test(command)) return true;
  const root = rootPath.replace(/\/+$/, "");
  if (root && command.includes(`${root}/node_modules`)) return true;
  const inside = root && worktreePath.startsWith(`${root}/`) ? worktreePath.slice(root.length + 1).split("/").filter(Boolean).length : 1;
  for (const m of command.matchAll(/((?:\.\.\/)+)node_modules/g)) if (m[1]!.length / 3 >= inside) return true;
  return false;
}

// What one shell command of the agent was, for SelfInstall: an install of the manifest's
// dependencies, a borrowed `node_modules`, or neither.
export function detectSelfInstall(command: string, where: { rootPath: string; worktreePath: string }): SelfInstall["kind"] | undefined {
  if (installCommand(command)) return "install";
  if (borrowCommand(command, where.rootPath, where.worktreePath)) return "borrow";
  return undefined;
}
