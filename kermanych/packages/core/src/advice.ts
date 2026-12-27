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
  // file does not parse, the tracker is connected and only this machine's token is absent, or the
  // signed-in git account does not see the repository.
  reason?: "invalid" | "no_token" | "no_access";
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
  if (git.reachable === undefined) return { state: "unknown" };
  const note = `@${git.login}`;
  return git.reachable ? { state: "done", note } : { state: "missing", reason: "no_access", note };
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

export type FeatureAdvice = AdviceRecord & {
  kind: "feature";
  code: FeatureTipCode;
  // The project the tip is about; absent when it is about the machine.
  projectId?: string;
  params: FeatureTipParams;
};

/** One card of «Центр сповіщень»: one live record per project and per tip. */
export type Advice = SetupAdvice | FeatureAdvice;

/** The switches in Settings → «Сповіщення» (decision 13). */
export type AdviceSettings = { setup: boolean; feature: boolean };

// ── The feature tips (decisions 8–10) ───────────────────────────────────────

// Every tip, in the order they are offered. `reason`: a signal says the feature is needed now;
// `intro`: the feature was never used on this machine, and it is introduced once. `uses`: the names
// in the local counter (`feature_use`) that mean the feature was used; a feature without one leaves
// its trace in the sessions only.
export const FEATURE_TIPS = [
  { code: "worktree-setup", kind: "reason", uses: [] },
  { code: "minion", kind: "reason", uses: [] },
  { code: "tester", kind: "reason", uses: ["qa_run"] },
  { code: "live-preview", kind: "reason", uses: ["live_preview", "device_preview"] },
  { code: "deep-analysis", kind: "reason", uses: [] },
  { code: "remote", kind: "reason", uses: ["remote_control"] },
  { code: "dictation", kind: "reason", uses: ["voice_dictation"] },
  { code: "findings", kind: "reason", uses: ["finding_filed", "finding_dismissed"] },
  { code: "schedule", kind: "reason", uses: ["schedule_run_now"] },
  { code: "synergy", kind: "intro", uses: [] },
  { code: "testing", kind: "intro", uses: ["testing_run", "testing_exploration"] },
  { code: "research", kind: "intro", uses: [] },
  { code: "investigation", kind: "intro", uses: [] },
  { code: "marketer", kind: "intro", uses: [] },
  { code: "screen-capture", kind: "intro", uses: ["screen_capture"] },
  { code: "terminal", kind: "intro", uses: ["terminal"] },
  { code: "session-browser", kind: "intro", uses: ["session_browser"] },
  { code: "native", kind: "intro", uses: [] },
  { code: "skill-import", kind: "intro", uses: ["skill_imported"] },
] as const satisfies readonly { code: string; kind: "reason" | "intro"; uses: readonly string[] }[];

export type FeatureTipCode = (typeof FEATURE_TIPS)[number]["code"];

const KIND_OF = Object.fromEntries(FEATURE_TIPS.map((t) => [t.code, t.kind])) as Record<FeatureTipCode, "reason" | "intro">;

/** The number a tip with a reason carries in its text; an introduction has none. */
export type FeatureTipParams = { n?: number };

/** The window of the counts, and of «not used lately». */
export const FEATURE_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** The operator waited on longer than this counts for «Пульт». */
export const FEATURE_LONG_WAIT_MS = 30 * 60_000;
/** How long the local counter is kept. */
export const FEATURE_USE_KEEP_MS = 400 * 24 * 60 * 60_000;

/** What a tip with a reason needs at least. */
const NEEDS = {
  selfInstalls: 3,
  backlog: 5,
  uiPullRequests: 5,
  previewSessions: 3,
  taskSessions: 10,
  longWaits: 10,
  prompts: 50,
  openFindings: 10,
  sessions: 20,
} as const;

// One project bound on this machine. The counts are over FEATURE_WINDOW_MS; a session here is an
// agent's own, not a fork, a review or a chat.
export type FeatureProjectFacts = {
  projectId: string;
  platform?: Platform;
  sessions: number;
  // Sessions launched from a card.
  taskSessions: number;
  // Sessions that opened a pull request.
  pullRequests: number;
  // Sessions whose agent installed the dependencies itself.
  selfInstalls: number;
  // The setup items the last check found; absent when it did not read the project.
  worktree?: Pick<SetupItem, "state" | "muted">;
  preview?: Pick<SetupItem, "state">;
};

// What the api counted. An absent field could not be read, and raises no tip.
export type FeatureFacts = {
  projects: readonly FeatureProjectFacts[];
  // Cards waiting in the backlog of those projects, now.
  backlog?: number;
  // «Посіпака» is active in one of them.
  minion: boolean;
  // Agents that waited for the operator longer than FEATURE_LONG_WAIT_MS.
  longWaits: number;
  // «Пульт» is on.
  remote: boolean;
  // Messages sent to agents.
  prompts: number;
  // Findings waiting for a decision, now.
  openFindings: number;
  // A scheduled task exists.
  scheduled: boolean;
  // A desktop client reported within the window.
  desktop: boolean;
  // When each tip's feature was used last: within the window, or before it. Absent: never.
  used: Partial<Record<FeatureTipCode, "lately" | "before">>;
};

// `due`: the tip is true now. `off`: it is not, or its feature is in use. `unknown`: a fact it needs
// could not be read, so nothing is raised and a live card is left alone.
export type FeatureTip = { code: FeatureTipCode; state: "due" | "off" | "unknown"; projectId?: string; params: FeatureTipParams };

type Verdict = Omit<FeatureTip, "code" | "params"> & { n?: number };

const atLeast = (n: number, need: number, also = true): Verdict => (also && n >= need ? { state: "due", n } : { state: "off" });

const sum = (facts: FeatureFacts, count: (p: FeatureProjectFacts) => number): number => facts.projects.reduce((n, p) => n + count(p), 0);

const isUi = (p: FeatureProjectFacts): boolean => p.platform === "web" || p.platform === "mobile";

// The project with the highest count among those the tip is true for.
function perProject(projects: readonly FeatureProjectFacts[], count: (p: FeatureProjectFacts) => number, need: number, holds: (p: FeatureProjectFacts) => boolean | undefined): Verdict {
  const enough = projects.filter((p) => count(p) >= need).sort((a, b) => count(b) - count(a));
  const top = enough.find((p) => holds(p));
  if (top) return { state: "due", projectId: top.projectId, n: count(top) };
  return { state: enough.some((p) => holds(p) === undefined) ? "unknown" : "off" };
}

// Only a `missing` setup is a gap: one the operator took out of the count stays their answer.
function lacksWorktreeSetup({ worktree }: FeatureProjectFacts): boolean | undefined {
  if (!worktree || (worktree.state === "unknown" && !worktree.muted)) return undefined;
  return worktree.state === "missing" && !worktree.muted;
}

function hasPreview({ preview }: FeatureProjectFacts): boolean | undefined {
  return !preview || preview.state === "unknown" ? undefined : preview.state === "done";
}

function tipVerdict(code: FeatureTipCode, facts: FeatureFacts): Verdict {
  switch (code) {
    case "worktree-setup":
      return perProject(facts.projects, (p) => p.selfInstalls, NEEDS.selfInstalls, lacksWorktreeSetup);
    case "minion":
      if (facts.minion) return { state: "off" };
      return facts.backlog === undefined ? { state: "unknown" } : atLeast(facts.backlog, NEEDS.backlog);
    case "tester":
      return atLeast(sum(facts, (p) => (isUi(p) ? p.pullRequests : 0)), NEEDS.uiPullRequests);
    case "live-preview":
      return perProject(facts.projects.filter(isUi), (p) => p.sessions, NEEDS.previewSessions, hasPreview);
    case "deep-analysis":
      return atLeast(sum(facts, (p) => p.taskSessions), NEEDS.taskSessions);
    case "remote":
      return atLeast(facts.longWaits, NEEDS.longWaits, !facts.remote);
    case "dictation":
      return atLeast(facts.prompts, NEEDS.prompts);
    case "findings":
      return atLeast(facts.openFindings, NEEDS.openFindings);
    case "schedule":
      return atLeast(sum(facts, (p) => p.sessions), NEEDS.sessions, !facts.scheduled);
    case "screen-capture":
      return { state: facts.desktop ? "due" : "off" };
    case "session-browser":
      return { state: facts.projects.some((p) => p.platform === "web") ? "due" : "off" };
    default:
      return { state: "due" };
  }
}

/** Every tip of the catalogue, in its order, with whether it is true now (decision 9). */
export function featureTips(facts: FeatureFacts): FeatureTip[] {
  return FEATURE_TIPS.map(({ code, kind }): FeatureTip => {
    const used = facts.used[code];
    if (used === "lately" || (used && kind === "intro")) return { code, state: "off", params: {} };
    const { n, ...verdict } = tipVerdict(code, facts);
    return { code, ...verdict, params: n === undefined ? {} : { n } };
  });
}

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
/** At most one feature tip is raised in this long, over all tips… */
export const ADVICE_TIP_RAISE_MS = 3 * DAY_MS;
/** …and one with a reason that was left alone comes back after this long. */
export const ADVICE_TIP_RETURN_MS = 30 * DAY_MS;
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

// What was said about one tip and answered to it.
export type FeatureTipState = { raisedAt?: string; snoozedUntil?: string; dismissed?: boolean };

// `raisedAt`: the latest card of the kind, including a setup card of a project that is no candidate now.
export type AdviceState = {
  settings: AdviceSettings;
  raisedAt?: string;
  setup: readonly SetupCandidate[];
  feature: { raisedAt?: string; tips: readonly FeatureTip[]; states: Partial<Record<FeatureTipCode, FeatureTipState>> };
};

const elapsed = (at: string | undefined, now: number, ms: number): boolean => !at || now - Date.parse(at) >= ms;

/** Whether the project is in use: a session in the last 30 days, or none at all yet. */
export function adviceActive(activityAt: string | undefined, now: number): boolean {
  return !activityAt || now - Date.parse(activityAt) <= ADVICE_ACTIVE_MS;
}

function dueSetup(state: AdviceState, now: number): string | undefined {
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
  return due.reduce((a, b) => ((b.activityAt ?? "") > (a.activityAt ?? "") ? b : a)).projectId;
}

// Whether what was already said about a tip lets it be said now. «Пізніше» answers the showing
// before it: the tip, an introduction too, comes back when it ends. Left alone, one with a reason
// comes back after ADVICE_TIP_RETURN_MS and an introduction never does.
function tipMayShow(kind: "reason" | "intro", { raisedAt, snoozedUntil, dismissed }: FeatureTipState, now: number): boolean {
  if (dismissed) return false;
  if (!raisedAt) return true;
  if (snoozedUntil && snoozedUntil > raisedAt) return Date.parse(snoozedUntil) <= now;
  return kind === "reason" && elapsed(raisedAt, now, ADVICE_TIP_RETURN_MS);
}

function dueTip({ settings, feature }: AdviceState, now: number): FeatureTip | undefined {
  if (!settings.feature || !elapsed(feature.raisedAt, now, ADVICE_TIP_RAISE_MS)) return undefined;
  const first = (kind: "reason" | "intro"): FeatureTip | undefined =>
    feature.tips.find((tip) => tip.state === "due" && KIND_OF[tip.code] === kind && tipMayShow(kind, feature.states[tip.code] ?? {}, now));
  return first("reason") ?? first("intro");
}

/**
 * The one card to raise now, if any: a feature tip when its three days have passed — one with a
 * reason, or else an introduction — otherwise the setup of the project worked on last among those
 * that are due. The tip goes first because the setup can be due every day (seven projects that lack
 * something are enough), and would then never leave a check to a tip.
 */
export function dueAdvice(state: AdviceState, now: number): { kind: "setup"; projectId: string } | { kind: "feature"; tip: FeatureTip } | undefined {
  const tip = dueTip(state, now);
  if (tip) return { kind: "feature", tip };
  const projectId = dueSetup(state, now);
  return projectId ? { kind: "setup", projectId } : undefined;
}
