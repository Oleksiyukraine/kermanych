import { describe, expect, it } from "vitest";
import {
  ADVICE_SNOOZE_MS,
  dueAdvice,
  FEATURE_TIPS,
  featureTips,
  setupItems,
  setupMissing,
  setupScore,
  type AdviceState,
  type FeatureFacts,
  type FeatureProjectFacts,
  type FeatureTip,
  type FeatureTipCode,
  type SetupCandidate,
  type SetupFacts,
  type SetupItemKey,
} from "../src/advice";

// A web project with everything in place, the workspace's owner looking.
const full: SetupFacts = {
  folder: "/repo",
  platform: "web",
  git: { kind: "token" },
  worktree: { kind: "ok", setup: "npm ci" },
  preview: { kind: "ok" },
  mcp: ["playwright"],
  testAccounts: 1,
  docsRequired: true,
  minion: true,
  workspace: { owner: true, tracker: "ready", slack: true },
  projectSkills: true,
  remote: true,
};

const stateOf = (facts: Partial<SetupFacts>, key: SetupItemKey) => setupItems({ ...full, ...facts }).find((i) => i.key === key)!;

describe("the setup list", () => {
  it("counts the first two groups only, and is complete when every fact holds", () => {
    const items = setupItems(full);
    expect(items.every((i) => i.state === "done")).toBe(true);
    expect(setupScore(items)).toEqual({ done: 7, total: 7 });
    // «За потреби» off by choice never keeps a project from 100 %.
    const off = setupItems({ ...full, minion: false, remote: false, projectSkills: false, workspace: { owner: true, tracker: "none", slack: false } });
    expect(setupScore(off)).toEqual({ done: 7, total: 7 });
    expect(setupMissing(off)).toEqual([]);
  });

  it.each<[SetupItemKey, Partial<SetupFacts>]>([
    ["git", { git: { kind: "none", accountAvailable: true } }],
    ["git", { git: { kind: "account", provider: "github", login: "me", state: "relogin" } }],
    ["worktree", { worktree: { kind: "missing" } }],
    ["worktree", { worktree: { kind: "ok", teardown: "x" } }],
    ["preview", { preview: { kind: "missing" } }],
    ["mcp", { mcp: [] }],
    ["testAccounts", { testAccounts: 0 }],
    ["docsPolicy", { docsRequired: false }],
  ])("%s is missing with %j, and counts as missing", (key, facts) => {
    const items = setupItems({ ...full, ...facts });
    expect(setupMissing(items)).toEqual([key]);
    expect(setupScore(items)).toEqual({ done: 6, total: 7 });
  });

  it("a file that does not parse is missing with the reason", () => {
    expect(stateOf({ worktree: { kind: "invalid", error: "setup: must be a non-empty string" } }, "worktree")).toMatchObject({
      state: "missing",
      reason: "invalid",
      note: "setup: must be a non-empty string",
    });
    expect(stateOf({ preview: { kind: "invalid", error: "e" } }, "preview")).toMatchObject({ state: "missing", reason: "invalid" });
  });

  it("what could not be read is unknown: neither missing nor counted", () => {
    const items = setupItems({ ...full, git: undefined, worktree: undefined, preview: undefined, mcp: undefined, projectSkills: undefined, workspace: {} });
    expect(items.filter((i) => i.state === "unknown").map((i) => i.key)).toEqual(["git", "worktree", "preview", "mcp", "tracker", "slack", "projectSkills"]);
    expect(setupScore(items)).toEqual({ done: 3, total: 3 });
    expect(setupMissing(items)).toEqual([]);
    // Signed in, but the host did not say whether the account works here.
    const account = { kind: "account", provider: "github", login: "me", state: "ok" } as const;
    expect(stateOf({ git: account }, "git").state).toBe("unknown");
    expect(stateOf({ git: { ...account, reachable: true } }, "git").state).toBe("done");
  });

  it("a signed-in git account the repository is closed to is missing, and says whose it is", () => {
    const git = { kind: "account", provider: "github", login: "me", state: "ok", reachable: false } as const;
    expect(stateOf({ git }, "git")).toMatchObject({ state: "missing", reason: "no_access", note: "@me" });
    expect(setupMissing(setupItems({ ...full, git }))).toEqual(["git"]);
  });

  it("asks for a preview and test accounts on Web and Mobile only", () => {
    for (const platform of ["web", "mobile"] as const) {
      expect(stateOf({ platform, testAccounts: 0 }, "testAccounts").state).toBe("missing");
      expect(stateOf({ platform }, "preview").state).toBe("done");
    }
    for (const platform of ["backend", undefined] as const) {
      const items = setupItems({ ...full, platform, testAccounts: 0, preview: { kind: "missing" } });
      expect(items.filter((i) => i.state === "na").map((i) => i.key)).toEqual(["preview", "testAccounts"]);
      expect(setupScore(items)).toEqual({ done: 5, total: 5 });
    }
  });

  it("shows an unconnected tracker and Slack to the owner only, a missing token to anyone", () => {
    const none = { tracker: "none", slack: false } as const;
    const see = (workspace: SetupFacts["workspace"]) => [stateOf({ workspace }, "tracker").state, stateOf({ workspace }, "slack").state];
    expect(see({ owner: true, ...none })).toEqual(["missing", "missing"]);
    expect(see({ owner: false, ...none })).toEqual(["na", "na"]);
    expect(see(none)).toEqual(["unknown", "unknown"]);
    expect(see(null)).toEqual(["na", "na"]);
    expect(stateOf({ workspace: { owner: false, tracker: "no_token", slack: true } }, "tracker")).toMatchObject({ state: "missing", reason: "no_token" });
  });

  it("without the folder everything else waits for it", () => {
    const items = setupItems({ ...full, folder: undefined, platform: "backend", workspace: { owner: false, tracker: "none", slack: false } });
    expect(items.filter((i) => i.state !== "na").map((i) => [i.key, i.state])).toEqual([
      ["folder", "missing"],
      ["git", "blocked"],
      ["worktree", "blocked"],
      ["mcp", "blocked"],
      ["docsPolicy", "blocked"],
      ["minion", "blocked"],
      ["projectSkills", "blocked"],
      ["remote", "blocked"],
    ]);
    expect(setupScore(items)).toEqual({ done: 0, total: 1 });
  });

  it("«Не цікаво» takes an item out of the count and keeps it in the list", () => {
    const items = setupItems({ ...full, mcp: [], testAccounts: 0 }, ["mcp"]);
    expect(items.find((i) => i.key === "mcp")).toMatchObject({ state: "missing", muted: true });
    expect(setupScore(items)).toEqual({ done: 5, total: 6 });
    expect(setupMissing(items)).toEqual(["testAccounts"]);
  });
});

describe("the cadence", () => {
  const DAY = 24 * 60 * 60_000;
  const now = Date.parse("2026-12-26T10:00:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const p = (projectId: string, over: Partial<SetupCandidate> = {}): SetupCandidate => ({ projectId, missing: 2, activityAt: ago(DAY), ...over });
  const none: AdviceState["feature"] = { tips: [], states: {} };
  const due = (setup: SetupCandidate[], raisedAt?: string, on = true) => {
    const raise = dueAdvice({ settings: { setup: on, feature: true }, ...(raisedAt ? { raisedAt } : {}), setup, feature: none }, now);
    return raise?.kind === "setup" ? raise.projectId : undefined;
  };

  it("raises the project worked on last; one with no session yet comes after", () => {
    expect(due([p("old", { activityAt: ago(5 * DAY) }), p("none", { activityAt: undefined }), p("fresh")])).toBe("fresh");
    expect(due([p("none", { activityAt: undefined })])).toBe("none");
  });

  it("raises nothing for a finished, dismissed or long idle project, or with the switch off", () => {
    expect(due([p("a", { missing: 0 }), p("b", { dismissed: true }), p("c", { activityAt: ago(31 * DAY) })])).toBeUndefined();
    expect(due([p("a", { activityAt: ago(30 * DAY) })])).toBe("a");
    expect(due([p("a")], undefined, false)).toBeUndefined();
  });

  it("at most one card a day over all projects", () => {
    expect(due([p("a")], ago(DAY - 1))).toBeUndefined();
    expect(due([p("a")], ago(DAY))).toBe("a");
  });

  it("a project at most once in seven days", () => {
    expect(due([p("a", { raisedAt: ago(7 * DAY - 1) }), p("b", { activityAt: ago(3 * DAY) })], ago(2 * DAY))).toBe("b");
    expect(due([p("a", { raisedAt: ago(7 * DAY) })], ago(7 * DAY))).toBe("a");
  });

  it("«Пізніше» holds the card for fourteen days", () => {
    const answered = (msAgo: number) => p("a", { raisedAt: ago(20 * DAY), snoozedUntil: new Date(now - msAgo + ADVICE_SNOOZE_MS).toISOString() });
    expect(due([answered(14 * DAY - 1)])).toBeUndefined();
    expect(due([answered(14 * DAY)])).toBe("a");
  });

  describe("of the feature tips", () => {
    const tip = (code: FeatureTipCode, over: Partial<FeatureTip> = {}): FeatureTip => ({ code, state: "due", params: {}, ...over });
    const dueTip = (feature: Partial<AdviceState["feature"]>, over: Partial<AdviceState> = {}) => {
      const raise = dueAdvice({ settings: { setup: true, feature: true }, setup: [], feature: { ...none, ...feature }, ...over }, now);
      return raise?.kind === "feature" ? raise.tip.code : raise?.projectId;
    };

    it("one card a check: a tip when its three days have passed, otherwise the setup", () => {
      const tips = [tip("minion")];
      expect(dueTip({ tips }, { setup: [p("a")] })).toBe("minion");
      // The tip's three days have not passed, or no tip is wanted or due: the check is the setup's.
      expect(dueTip({ tips, raisedAt: ago(3 * DAY - 1) }, { setup: [p("a")] })).toBe("a");
      expect(dueTip({ tips }, { setup: [p("a")], settings: { setup: true, feature: false } })).toBe("a");
      expect(dueTip({ tips: [tip("minion", { state: "off" })] }, { setup: [p("a")] })).toBe("a");
      // The day's setup card was already raised, or none is wanted.
      expect(dueTip({ tips }, { setup: [p("a")], raisedAt: ago(DAY - 1) })).toBe("minion");
      expect(dueTip({ tips }, { setup: [p("a")], settings: { setup: false, feature: true } })).toBe("minion");
      expect(dueTip({ tips }, { settings: { setup: true, feature: false } })).toBeUndefined();
    });

    it("at most one tip in three days", () => {
      expect(dueTip({ tips: [tip("minion")], raisedAt: ago(3 * DAY - 1) })).toBeUndefined();
      expect(dueTip({ tips: [tip("minion")], raisedAt: ago(3 * DAY) })).toBe("minion");
    });

    it("one with a reason comes first, an introduction when none is due now", () => {
      const tips = [tip("synergy"), tip("remote", { state: "unknown" }), tip("findings"), tip("schedule", { state: "off" })];
      expect(dueTip({ tips })).toBe("findings");
      expect(dueTip({ tips, raisedAt: ago(4 * DAY), states: { findings: { raisedAt: ago(4 * DAY) } } })).toBe("synergy");
      expect(dueTip({ tips: [tip("remote", { state: "unknown" }), tip("terminal", { state: "off" })] })).toBeUndefined();
    });

    it("left alone, one with a reason comes back after thirty days and an introduction never", () => {
      const shown = (code: FeatureTipCode, ms: number) => dueTip({ tips: [tip(code)], states: { [code]: { raisedAt: ago(ms) } } });
      expect(shown("minion", 30 * DAY - 1)).toBeUndefined();
      expect(shown("minion", 30 * DAY)).toBe("minion");
      expect(shown("synergy", 390 * DAY)).toBeUndefined();
    });

    it("«Пізніше» holds either kind for fourteen days, once; «Не цікаво» ends it", () => {
      for (const code of ["minion", "synergy"] as const) {
        const answered = (msAgo: number, over = {}) =>
          dueTip({ tips: [tip(code)], states: { [code]: { raisedAt: ago(20 * DAY), snoozedUntil: new Date(now - msAgo + ADVICE_SNOOZE_MS).toISOString(), ...over } } });
        expect(answered(14 * DAY - 1)).toBeUndefined();
        expect(answered(14 * DAY)).toBe(code);
        // Shown again after the snooze ended, and left alone this time.
        expect(answered(18 * DAY, { raisedAt: ago(3 * DAY) })).toBeUndefined();
        expect(answered(14 * DAY, { dismissed: true })).toBeUndefined();
      }
    });
  });
});

describe("the feature tips", () => {
  const project = (over: Partial<FeatureProjectFacts> = {}): FeatureProjectFacts => ({
    projectId: "p1",
    platform: "backend",
    sessions: 0,
    taskSessions: 0,
    pullRequests: 0,
    selfInstalls: 0,
    worktree: { state: "missing", muted: false },
    preview: { state: "missing" },
    ...over,
  });
  // Nothing happened, and nothing was ever used.
  const quiet: FeatureFacts = { projects: [], backlog: 0, minion: false, longWaits: 0, remote: false, prompts: 0, openFindings: 0, scheduled: false, desktop: false, used: {} };
  const tipOf = (code: FeatureTipCode, facts: Partial<FeatureFacts>) => featureTips({ ...quiet, ...facts }).find((t) => t.code === code)!;
  const REASONS = FEATURE_TIPS.filter((t) => t.kind === "reason").map((t) => t.code);
  const done = { state: "done" } as const;

  it("raises no tip with a reason on a quiet machine", () => {
    expect(featureTips(quiet).filter((t) => REASONS.includes(t.code as (typeof REASONS)[number])).map((t) => t.state)).toEqual(REASONS.map(() => "off"));
  });

  it.each<[FeatureTipCode, number, (n: number) => Partial<FeatureFacts>, string?]>([
    ["worktree-setup", 3, (selfInstalls) => ({ projects: [project({ selfInstalls })] }), "p1"],
    ["minion", 5, (backlog) => ({ backlog })],
    ["tester", 5, (n) => ({ projects: [project({ platform: "web", pullRequests: n - 1 }), project({ projectId: "p2", platform: "mobile", pullRequests: 1 })] })],
    ["live-preview", 3, (sessions) => ({ projects: [project({ platform: "web", sessions, preview: done })] }), "p1"],
    ["deep-analysis", 10, (taskSessions) => ({ projects: [project({ taskSessions })] })],
    ["remote", 10, (longWaits) => ({ longWaits })],
    ["dictation", 50, (prompts) => ({ prompts })],
    ["findings", 10, (openFindings) => ({ openFindings })],
    ["schedule", 20, (sessions) => ({ projects: [project({ sessions })] })],
  ])("%s is due from %i on, with its number, and not while the feature is in use", (code, need, facts, projectId) => {
    expect(tipOf(code, facts(need - 1)).state).toBe("off");
    expect(tipOf(code, facts(need))).toEqual({ code, state: "due", params: { n: need }, ...(projectId ? { projectId } : {}) });
    expect(tipOf(code, { ...facts(need), used: { [code]: "lately" } }).state).toBe("off");
    expect(tipOf(code, { ...facts(need), used: { [code]: "before" } }).state).toBe("due");
  });

  it("is off where the need is already met", () => {
    const busy = { selfInstalls: 9, sessions: 30, pullRequests: 9 };
    expect(tipOf("worktree-setup", { projects: [project({ ...busy, worktree: { ...done, muted: false } })] }).state).toBe("off");
    expect(tipOf("worktree-setup", { projects: [project({ ...busy, worktree: { state: "missing", muted: true } })] }).state).toBe("off");
    expect(tipOf("live-preview", { projects: [project({ ...busy, platform: "web" }), project({ ...busy, preview: done })] }).state).toBe("off");
    expect(tipOf("tester", { projects: [project(busy)] }).state).toBe("off");
    expect(tipOf("minion", { backlog: 9, minion: true }).state).toBe("off");
    expect(tipOf("remote", { longWaits: 99, remote: true }).state).toBe("off");
    expect(tipOf("schedule", { projects: [project(busy)], scheduled: true }).state).toBe("off");
  });

  it("names the project with the highest count", () => {
    const projects = [project({ selfInstalls: 4 }), project({ projectId: "p2", selfInstalls: 7 }), project({ projectId: "p3", selfInstalls: 9, worktree: { ...done, muted: false } })];
    expect(tipOf("worktree-setup", { projects })).toMatchObject({ projectId: "p2", params: { n: 7 } });
  });

  it("a fact that could not be read is unknown, not a reason", () => {
    expect(tipOf("minion", { backlog: undefined }).state).toBe("unknown");
    for (const read of [undefined, { state: "unknown", muted: false }] as const) {
      expect(tipOf("worktree-setup", { projects: [project({ selfInstalls: 3, worktree: read })] }).state).toBe("unknown");
      expect(tipOf("live-preview", { projects: [project({ platform: "web", sessions: 3, preview: read })] }).state).toBe("unknown");
      // Too few to matter, whatever the file says.
      expect(tipOf("worktree-setup", { projects: [project({ selfInstalls: 2, worktree: read })] }).state).toBe("off");
    }
  });

  it("introduces what was never used: the capture to a desktop user, the browser in a Web project", () => {
    const state = (code: FeatureTipCode, facts: Partial<FeatureFacts> = {}) => tipOf(code, facts).state;
    expect(tipOf("synergy", {})).toEqual({ code: "synergy", state: "due", params: {} });
    expect(state("synergy", { used: { synergy: "before" } })).toBe("off");
    expect([state("screen-capture"), state("screen-capture", { desktop: true })]).toEqual(["off", "due"]);
    expect([state("session-browser", { projects: [project({ platform: "mobile" })] }), state("session-browser", { projects: [project({ platform: "web" })] })]).toEqual(["off", "due"]);
  });
});
