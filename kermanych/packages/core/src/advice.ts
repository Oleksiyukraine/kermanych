// packages/core/src/advice.ts
// «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): how fully a project is set up,
// and when Kermanych says so. Rules over facts the api gathered — no I/O and no model (decision 3)
// — so one set of answers serves the card, the list over the console and ЦУК's context.
import type { GitCredentialSource } from "./git-provider";
import type { Platform } from "./platform";
import type { ProjectWorktreeConfig } from "./worktree-setup";

// ── The setup list (decision 5) ─────────────────────────────────────────────

export type SetupGroup = "required" | "recommended" | "optional";

// The items in the order the list shows them, each with its group. Only the first two groups
// count in «налаштовано на N з M».
export const SETUP_ITEMS = [
  { key: "folder", group: "required" },
  { key: "git", group: "required" },
  { key: "worktree", group: "recommended" },
  { key: "preview", group: "recommended" },
  { key: "mcp", group: "recommended" },
  { key: "testAccounts", group: "recommended" },
  { key: "docsPolicy", group: "recommended" },
  { key: "minion", group: "optional" },
  { key: "tracker", group: "optional" },
  { key: "slack", group: "optional" },
  { key: "projectSkills", group: "optional" },
  { key: "remote", group: "optional" },
] as const satisfies readonly { key: string; group: SetupGroup }[];

export type SetupItemKey = (typeof SETUP_ITEMS)[number]["key"];

export function isSetupItemKey(v: unknown): v is SetupItemKey {
  return SETUP_ITEMS.some((i) => i.key === v);
}

// `unknown`: the state could not be read, so it is never shown as missing. `na`: the item does not
// apply, or this person cannot act on it (decision 7); it is not listed. `blocked`: it waits for
// the project's folder («після підключення»).
export type SetupItemState = "done" | "missing" | "unknown" | "na" | "blocked";

export type SetupItem = {
  key: SetupItemKey;
  group: SetupGroup;
  state: SetupItemState;
  // «Не цікаво» on the item: out of the count for this project.
  muted: boolean;
  // Why it is missing, where that changes what the row says and its button does: the repository's
  // file does not parse, or the tracker is connected and only this machine's token is absent.
  reason?: "invalid" | "no_token";
  // What was found, in no language: a path, a command, a login, a parse error.
  note?: string;
};

export type ProjectSetup = {
  projectId: string;
  items: SetupItem[];
  done: number;
  total: number;
  checkedAt: string;
};

// What the api read about one project. An absent field could not be read.
export type SetupFacts = {
  // The bound folder; absent when the project has none here or the folder is gone.
  folder?: string;
  platform?: Platform;
  git?: GitCredentialSource;
  // Both files as the commit a new worktree starts from holds them.
  worktree?: ProjectWorktreeConfig;
  preview?: { kind: "missing" } | { kind: "ok" } | { kind: "invalid"; error: string };
  // The names of the MCP servers sessions get.
  mcp?: string[];
  testAccounts: number;
  docsRequired: boolean;
  minion: boolean;
  // `null`: the project belongs to no workspace, so the workspace's items do not apply.
  workspace: { owner?: boolean; tracker?: "none" | "no_token" | "ready"; slack?: boolean } | null;
  projectSkills?: boolean;
  // «Пульт» is on and a phone is paired.
  remote: boolean;
};

type Found = Pick<SetupItem, "state" | "reason" | "note">;

const has = (on: boolean | undefined): Found => ({ state: on === undefined ? "unknown" : on ? "done" : "missing" });

function gitItem(git: GitCredentialSource | undefined): Found {
  if (!git) return { state: "unknown" };
  if (git.kind === "token") return { state: "done", note: "GIT_TOKEN" };
  if (git.kind === "none" || git.state !== "ok") return { state: "missing" };
  // Signed in, but the host did not answer whether the account works for the repository.
  return git.reachable === undefined ? { state: "unknown" } : { state: "done", note: `@${git.login}` };
}

function worktreeItem(config: ProjectWorktreeConfig | undefined): Found {
  if (!config) return { state: "unknown" };
  if (config.kind === "invalid") return { state: "missing", reason: "invalid", note: config.error };
  return config.kind === "ok" && config.setup ? { state: "done", note: config.setup } : { state: "missing" };
}

function previewItem(preview: SetupFacts["preview"]): Found {
  if (!preview) return { state: "unknown" };
  if (preview.kind === "invalid") return { state: "missing", reason: "invalid", note: preview.error };
  return { state: preview.kind === "ok" ? "done" : "missing" };
}

// Decision 7: an unconnected integration is the owner's to connect; nobody else sees it.
function ownersToConnect(owner: boolean | undefined): Found {
  return { state: owner === undefined ? "unknown" : owner ? "missing" : "na" };
}

function trackerItem(ws: SetupFacts["workspace"]): Found {
  if (!ws) return { state: "na" };
  if (ws.tracker === undefined) return { state: "unknown" };
  if (ws.tracker === "ready") return { state: "done" };
  return ws.tracker === "no_token" ? { state: "missing", reason: "no_token" } : ownersToConnect(ws.owner);
}

function slackItem(ws: SetupFacts["workspace"]): Found {
  if (!ws) return { state: "na" };
  return ws.slack === false ? ownersToConnect(ws.owner) : has(ws.slack);
}

export function setupItems(facts: SetupFacts, muted: readonly SetupItemKey[] = []): SetupItem[] {
  const ui = facts.platform === "web" || facts.platform === "mobile";
  const na: Found = { state: "na" };
  const found: Record<SetupItemKey, Found> = {
    folder: facts.folder ? { state: "done", note: facts.folder } : { state: "missing" },
    git: gitItem(facts.git),
    worktree: worktreeItem(facts.worktree),
    preview: ui ? previewItem(facts.preview) : na,
    mcp: { ...has(facts.mcp && facts.mcp.length > 0), ...(facts.mcp?.length ? { note: facts.mcp.join(", ") } : {}) },
    testAccounts: ui ? has(facts.testAccounts > 0) : na,
    docsPolicy: has(facts.docsRequired),
    minion: has(facts.minion),
    tracker: trackerItem(facts.workspace),
    slack: slackItem(facts.workspace),
    projectSkills: has(facts.projectSkills),
    remote: has(facts.remote),
  };
  return SETUP_ITEMS.map(({ key, group }) => {
    const item: Found = facts.folder || key === "folder" || found[key].state === "na" ? found[key] : { state: "blocked" };
    return { key, group, ...item, muted: muted.includes(key) };
  });
}

/** Whether the item is part of «N з M»: the first two groups, not muted, its state known. */
export function setupCounts(i: SetupItem): boolean {
  return i.group !== "optional" && !i.muted && (i.state === "done" || i.state === "missing");
}

/** The counted items that are not done: what the card names. */
export function setupMissing(items: readonly SetupItem[]): SetupItemKey[] {
  return items.filter((i) => setupCounts(i) && i.state === "missing").map((i) => i.key);
}

export function setupScore(items: readonly SetupItem[]): { done: number; total: number } {
  const counted = items.filter(setupCounts);
  return { done: counted.filter((i) => i.state === "done").length, total: counted.length };
}

// ── The tips ────────────────────────────────────────────────────────────────

export type AdviceKind = "setup" | "feature";

type AdviceRecord = {
  id: string;
  // When it was raised, or raised again.
  at: string;
  seen: boolean;
};

export type SetupAdvice = AdviceRecord & {
  kind: "setup";
  code: "setup";
  projectId: string;
  // The last check's numbers, and what it found missing.
  params: { done: number; total: number; missing: SetupItemKey[] };
};

// Decisions 8–10, the next task: nothing raises one yet.
export type FeatureAdvice = AdviceRecord & {
  kind: "feature";
  code: string;
  projectId?: string;
  params: Record<string, string | number>;
};

/** One card of «Центр сповіщень»: one live record per project and per tip. */
export type Advice = SetupAdvice | FeatureAdvice;

/** The switches in Settings → «Сповіщення» (decision 13). */
export type AdviceSettings = { setup: boolean };

// ── The cadence (decision 4) ────────────────────────────────────────────────

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** The first check waits this long after the api starts. */
export const ADVICE_START_DELAY_MS = 2 * 60_000;
export const ADVICE_TICK_MS = HOUR_MS;
/** A check runs when the last one is at least this old. */
export const ADVICE_CHECK_EVERY_MS = DAY_MS;
/** At most one setup card is raised in this long, over all projects… */
export const ADVICE_SETUP_RAISE_MS = DAY_MS;
/** …and for one project in this long. */
export const ADVICE_SETUP_PROJECT_MS = 7 * DAY_MS;
/** «Пізніше» hides the card for this long. */
export const ADVICE_SNOOZE_MS = 14 * DAY_MS;
/** A project whose latest session is older gets no card. */
export const ADVICE_ACTIVE_MS = 30 * DAY_MS;
/** The newest records kept per user. */
export const ADVICE_KEEP = 50;

export type SetupCandidate = {
  projectId: string;
  // Counted items that are missing, by the check that just ran.
  missing: number;
  // The latest session's activity; absent when the project has no session at all.
  activityAt?: string;
  raisedAt?: string;
  snoozedUntil?: string;
  // «Не цікаво» on the card.
  dismissed?: boolean;
};

// `raisedAt`: the latest setup card of any project, including one that is no candidate now.
export type AdviceState = { settings: AdviceSettings; raisedAt?: string; setup: SetupCandidate[] };

const elapsed = (at: string | undefined, now: number, ms: number): boolean => !at || now - Date.parse(at) >= ms;

/** Whether the project is in use: a session in the last 30 days, or none at all yet. */
export function adviceActive(activityAt: string | undefined, now: number): boolean {
  return !activityAt || now - Date.parse(activityAt) <= ADVICE_ACTIVE_MS;
}

/** The card to raise now, if any: the project worked on last among those that are due. */
export function dueAdvice(state: AdviceState, now: number): { kind: "setup"; projectId: string } | undefined {
  if (!state.settings.setup || !elapsed(state.raisedAt, now, ADVICE_SETUP_RAISE_MS)) return undefined;
  const due = state.setup.filter(
    (c) =>
      c.missing > 0 &&
      !c.dismissed &&
      adviceActive(c.activityAt, now) &&
      elapsed(c.raisedAt, now, ADVICE_SETUP_PROJECT_MS) &&
      (!c.snoozedUntil || Date.parse(c.snoozedUntil) <= now),
  );
  if (!due.length) return undefined;
  const latest = due.reduce((a, b) => ((b.activityAt ?? "") > (a.activityAt ?? "") ? b : a));
  return { kind: "setup", projectId: latest.projectId };
}
