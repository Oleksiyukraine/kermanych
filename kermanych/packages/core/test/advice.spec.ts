import { describe, expect, it } from "vitest";
import {
  ADVICE_SNOOZE_MS,
  dueAdvice,
  setupItems,
  setupMissing,
  setupScore,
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
  const due = (setup: SetupCandidate[], raisedAt?: string, on = true) => dueAdvice({ settings: { setup: on }, ...(raisedAt ? { raisedAt } : {}), setup }, now)?.projectId;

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
});
