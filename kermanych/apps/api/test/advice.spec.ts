// apps/api/test/advice.spec.ts
// «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md) on this machine: the daily check
// against a real repository with an origin, the card it raises, and the answers to it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureTipCode, GitCredentialSource, McpSummary, ServerEvent, Session, SetupItemKey } from "@kermanych/core";
import type { AuthService } from "../src/auth/auth.service";
import type { GitCredentialService } from "../src/git-account/git-credential.service";
import type { McpService } from "../src/mcp/mcp.service";
import type { SupervisorService } from "../src/supervisor/supervisor.service";

const USER = "u1";
// The cloud, wholesale.
const cloud = { down: false, role: "owner" as string | undefined, jira: [] as { siteUrl: string }[], slack: undefined as object | undefined, backlog: 0 };
vi.mock("@kermanych/cloud", () => {
  const answer = async <T>(v: T): Promise<T> => {
    if (cloud.down) throw new Error("fetch failed");
    return v;
  };
  return {
    listMembers: () => answer(cloud.role ? [{ userId: "u1", role: cloud.role }] : [{ userId: "someone", role: "owner" }]),
    listJiraIntegrations: () => answer(cloud.jira),
    getLinearIntegration: () => answer(undefined),
    listPlaneIntegrations: () => answer([]),
    getSlackIntegration: () => answer(cloud.slack),
    listAiSkills: () => answer([]),
    listAiTriggers: () => answer([]),
    countBacklogCards: () => answer(cloud.backlog),
  };
});

import { AdviceNotFound, AdviceService } from "../src/advice/advice.service";
import { AdviceController } from "../src/http/advice.controller";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

function commitFiles(dir: string, files: Record<string, unknown>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "files");
}

const PREVIEW = { services: [{ name: "web", command: "npm run dev", open: true }] };
const DAY = 24 * 60 * 60_000;

let tmp: string;
let seed: string;
let repo: string;
let registry: RegistryService;
let events: ServerEvent[];
let source: (() => Promise<GitCredentialSource>) | undefined;
let mcp: McpSummary;
let signedIn: string | undefined;

function service(): AdviceService {
  const auth = { current: () => (signedIn ? { userId: signedIn, accessToken: "t" } : undefined), cloudClient: () => ({}) } as unknown as AuthService;
  const supervisor = { publish: (e: ServerEvent) => events.push(e) } as unknown as SupervisorService;
  const credentials = { source: () => source!() } as unknown as GitCredentialService;
  return new AdviceService(registry, supervisor, auth, new WorktreeService(), credentials, { summary: async () => mcp } as unknown as McpService);
}

const item = async (svc: AdviceService, key: SetupItemKey, projectId = "p1") => (await svc.setup(USER, projectId)).items.find((i) => i.key === key)!;

function project(id: string, localRepoPath: string, over: object = {}): void {
  registry.upsertProject({ id, name: id, localRepoPath, defaultBranch: "dev", platform: "web", workspaceId: "w1", docsRequired: true, ...over });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T10:00:00.000Z") });
  Object.assign(cloud, { down: false, role: "owner", jira: [], slack: undefined, backlog: 0 });
  events = [];
  signedIn = USER;
  source = async () => ({ kind: "token" });
  mcp = { p1: { servers: [], hidden: [], errors: [] } };
  tmp = mkdtempSync(join(tmpdir(), "kermanych-advice-"));
  const origin = join(tmp, "origin.git");
  seed = join(tmp, "seed");
  repo = join(tmp, "repo");
  git(tmp, "init", "-q", "--bare", "-b", "dev", origin);
  git(tmp, "clone", "-q", origin, seed);
  commitFiles(seed, { "README.md": "x\n" });
  git(seed, "push", "-q", "origin", "HEAD:dev");
  git(tmp, "clone", "-q", "-b", "dev", origin, repo);
  registry = new RegistryService(join(tmp, "db.sqlite"));
  project("p1", repo);
  // The setup cards alone, unless a test turns the tips on.
  registry.setAdviceSettings(USER, { setup: true, feature: false });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(tmp, { recursive: true, force: true });
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("the facts", () => {
  it("reads worktree.json and preview.json from the fork ref, not from the checkout", async () => {
    const svc = service();
    // In the checkout only: a session would not get them.
    mkdirSync(join(repo, ".kermanych"));
    writeFileSync(join(repo, ".kermanych/worktree.json"), JSON.stringify({ setup: "npm ci" }));
    writeFileSync(join(repo, ".kermanych/preview.json"), JSON.stringify(PREVIEW));
    expect((await item(svc, "worktree")).state).toBe("missing");
    expect((await item(svc, "preview")).state).toBe("missing");

    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci" }, ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    expect(await item(svc, "worktree")).toMatchObject({ state: "done", note: "npm ci" });
    // A valid file without `setup` is a preview all the same.
    expect((await item(svc, "preview")).state).toBe("done");
  });

  it("an unreachable origin leaves the last fetch's answer, and unknown when there is no ref at all", async () => {
    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci" } });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    const svc = service();
    await svc.setup(USER, "p1");
    git(repo, "remote", "set-url", "origin", join(tmp, "gone.git"));
    expect((await item(svc, "worktree")).state).toBe("done");

    project("p1", repo, { defaultBranch: "release" });
    expect((await item(svc, "worktree")).state).toBe("unknown");
    expect((await item(svc, "preview")).state).toBe("unknown");
  });

  it("a host or a cloud that does not answer gives unknown, never missing", async () => {
    source = async () => Promise.reject(new Error("getaddrinfo ENOTFOUND github.com"));
    cloud.down = true;
    const setup = await service().setup(USER, "p1");
    const states = Object.fromEntries(setup.items.map((i) => [i.key, i.state]));
    expect(states).toMatchObject({ git: "unknown", tracker: "unknown", slack: "unknown", projectSkills: "unknown", folder: "done" });
  });

  it("reads the tracker by this machine's token and the person's role", async () => {
    const svc = service();
    expect((await item(svc, "tracker")).state).toBe("missing");
    cloud.role = "developer";
    expect((await item(svc, "tracker")).state).toBe("na");
    cloud.jira = [{ siteUrl: "https://acme.atlassian.net" }];
    expect(await item(svc, "tracker")).toMatchObject({ state: "missing", reason: "no_token" });
    registry.setJiraToken("https://acme.atlassian.net", USER, "a@b.c", "x");
    expect((await item(svc, "tracker")).state).toBe("done");
  });

  it("a folder that is gone from the disk is missing, and the rest waits for it", async () => {
    project("p1", join(tmp, "nowhere"));
    const setup = await service().setup(USER, "p1");
    expect(setup).toMatchObject({ done: 0, total: 1 });
    expect(setup.items.find((i) => i.key === "git")!.state).toBe("blocked");
  });
});

describe("the daily check", () => {
  it("raises one card and tells the window", async () => {
    await service().tick();
    expect(registry.listAdvice(USER)).toEqual([
      expect.objectContaining({
        kind: "setup",
        projectId: "p1",
        seen: false,
        at: "2026-12-26T10:00:00.000Z",
        params: { done: 3, total: 7, missing: ["worktree", "preview", "mcp", "testAccounts"] },
      }),
    ]);
    expect(events).toEqual([{ type: "advice_update", advice: registry.listAdvice(USER) }]);
  });

  it("is not repeated within 24 hours, a restart included", async () => {
    await service().tick();
    const read = vi.spyOn(WorktreeService.prototype, "forkStart");
    later(DAY - 1);
    await service().tick();
    expect(read).not.toHaveBeenCalled();
    later(1);
    await service().tick();
    expect(read).toHaveBeenCalledOnce();
    read.mockRestore();
  });

  it("does nothing while nobody is signed in", async () => {
    signedIn = undefined;
    await service().tick();
    expect(events).toEqual([]);
  });

  it("raises one project a day, and the same one again after a week as one new card", async () => {
    project("p2", repo);
    registry.createSession({ projectId: "p2", name: "s", task: "t", worktreePath: "", branch: "" });
    const svc = service();
    await svc.tick();
    expect(svc.list(USER).map((a) => a.projectId)).toEqual(["p2"]);
    svc.markSeen(USER, svc.list(USER).map((a) => a.id));
    later(DAY);
    await svc.tick();
    expect(svc.list(USER).map((a) => a.projectId)).toEqual(["p1", "p2"]);
    const first = svc.list(USER).find((a) => a.projectId === "p2")!;
    expect(first.seen).toBe(true);
    later(6 * DAY);
    await svc.tick();
    const again = svc.list(USER).find((a) => a.projectId === "p2")!;
    expect(again).toMatchObject({ id: first.id, seen: false });
    expect(svc.list(USER)).toHaveLength(2);
  });

  it("removes a card once what it named is there, at the next check", async () => {
    const svc = service();
    await svc.tick();
    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci" }, ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    mcp = { p1: { servers: [{ name: "db", seenBy: [], unset: [] }], hidden: [], errors: [] } };
    later(DAY);
    await svc.tick();
    expect(svc.list(USER)[0]!.params).toEqual({ done: 6, total: 7, missing: ["testAccounts"] });
    registry.setTesterSettings("p1", { ...registry.getTesterSettings("p1"), accounts: [{ id: "a", name: "A", login: "l", password: "p", note: "" }] });
    // Opening the list is enough.
    await svc.setup(USER, "p1");
    expect(svc.list(USER)).toEqual([]);
  });

  it("keeps a card whose item could not be read this time", async () => {
    registry.setTesterSettings("p1", { ...registry.getTesterSettings("p1"), accounts: [{ id: "a", name: "A", login: "l", password: "p", note: "" }] });
    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci" }, ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    const svc = service();
    await svc.tick();
    expect(svc.list(USER)[0]!.params).toMatchObject({ missing: ["mcp"] });
    mcp = { p1: { servers: [], hidden: [], errors: [".mcp.json"] } };
    await svc.setup(USER, "p1");
    expect(svc.list(USER)).toHaveLength(1);
  });

  it("raises nothing for a project of a workspace this user is not in, nor for an unbound one", async () => {
    project("p2", "", { workspaceId: undefined });
    cloud.role = undefined;
    const svc = service();
    await svc.tick();
    expect(svc.list(USER)).toEqual([]);
  });
});

describe("the answers", () => {
  it("«Пізніше» hides the card for fourteen days", async () => {
    const svc = service();
    await svc.tick();
    svc.later(USER, svc.list(USER)[0]!.id);
    expect(svc.list(USER)).toEqual([]);
    later(14 * DAY - 1);
    await svc.tick();
    expect(svc.list(USER)).toEqual([]);
    later(DAY);
    await svc.tick();
    expect(svc.list(USER)).toHaveLength(1);
  });

  it("«Не цікаво» ends the project's cards; the list still opens", async () => {
    const svc = service();
    await svc.tick();
    svc.dismiss(USER, svc.list(USER)[0]!.id);
    later(60 * DAY);
    await svc.tick();
    expect(svc.list(USER)).toEqual([]);
    expect((await svc.setup(USER, "p1")).total).toBe(7);
  });

  it("an item taken out leaves the count and the card, and «Повернути» brings it back", async () => {
    const svc = service();
    await svc.tick();
    const muted = await svc.mute(USER, "p1", "mcp", true);
    expect(muted).toMatchObject({ done: 3, total: 6 });
    expect(svc.list(USER)[0]!.params).toMatchObject({ total: 6, missing: ["worktree", "preview", "testAccounts"] });
    // A later read keeps the answer.
    expect((await svc.setup(USER, "p1")).total).toBe(6);
    expect(await svc.mute(USER, "p1", "mcp", false)).toMatchObject({ done: 3, total: 7 });
    for (const key of ["worktree", "preview", "mcp", "testAccounts"] as const) await svc.mute(USER, "p1", key, true);
    expect(svc.list(USER)).toEqual([]);
  });

  it("the switch removes the cards and stops new ones, and the check goes on for ЦУК", async () => {
    const svc = service();
    await svc.tick();
    svc.setSettings(USER, { setup: false });
    expect(svc.list(USER)).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "advice_update", advice: [] });
    later(8 * DAY);
    await service().tick();
    expect(svc.list(USER)).toEqual([]);
    expect(svc.setups(USER)[0]!.checkedAt).toBe(new Date().toISOString());
  });

  it("answers a card or a project that is not there with AdviceNotFound, another user's card included", async () => {
    const svc = service();
    await svc.tick();
    const { id } = svc.list(USER)[0]!;
    expect(() => svc.later("u2", id)).toThrow(AdviceNotFound);
    await expect(svc.setup(USER, "nope")).rejects.toThrow(AdviceNotFound);
    registry.removeProject("p1");
    expect(svc.list(USER)).toEqual([]);
    expect(svc.setups(USER)).toEqual([]);
  });
});

describe("the local counter", () => {
  it("sums by day and by user", () => {
    const svc = service();
    svc.used(USER, "terminal", "web");
    svc.used(USER, "terminal", "web");
    svc.used("u2", "terminal", "web");
    later(DAY);
    svc.used(USER, "terminal", "web");
    expect(registry.featureUse(USER, "2026-12-26").get("terminal")).toBe(3);
    expect(registry.featureUse(USER, "2026-12-27").get("terminal")).toBe(1);
    // Used, but not since then.
    expect(registry.featureUse(USER, "2026-12-28").get("terminal")).toBe(0);
    expect(registry.featureUse("u2", "2026-12-26")).toEqual(new Map([["terminal", 1]]));
  });

  it("is kept for 400 days", async () => {
    const svc = service();
    svc.used(USER, "terminal", "web");
    later(400 * DAY);
    await svc.tick();
    expect(registry.featureUse(USER, "2026-01-01").has("terminal")).toBe(true);
    later(DAY);
    await svc.tick();
    expect(registry.featureUse(USER, "2026-01-01").has("terminal")).toBe(false);
  });
});

describe("the feature tips", () => {
  beforeEach(() => registry.setAdviceSettings(USER, { setup: false, feature: true }));
  const session = (over: Partial<Session> = {}, projectId = "p1"): Session => registry.createSession({ projectId, name: "s", task: "t", worktreePath: "", branch: "", ...over });
  const times = (n: number, fn: () => unknown) => Array.from({ length: n }, fn);
  const codes = (svc: AdviceService) => svc.list(USER).map((a) => a.code);
  // What the next check raises when nothing raised before counts: the first tip of the catalogue that is due.
  async function firstTip(): Promise<string | undefined> {
    const svc = service();
    await svc.tick();
    return svc.list(USER)[0]?.code;
  }

  it("raises one tip a check and one in three days, a reason before an introduction", async () => {
    const svc = service();
    times(50, () => svc.used(USER, "prompt_sent", "web"));
    await svc.tick();
    expect(svc.list(USER)).toEqual([{ id: expect.any(String), kind: "feature", code: "dictation", params: { n: 50 }, at: "2026-12-26T10:00:00.000Z", seen: false }]);
    expect(events.at(-1)).toEqual({ type: "advice_update", advice: svc.list(USER) });
    for (const _ of [1, 2]) {
      later(DAY);
      await svc.tick();
      expect(codes(svc)).toEqual(["dictation"]);
    }
    later(DAY);
    await svc.tick();
    expect(codes(svc)).toEqual(["synergy", "dictation"]);
  });

  it("gives the check to a tip when its three days have passed, and to the setup card between", async () => {
    registry.setAdviceSettings(USER, { setup: true, feature: true });
    const svc = service();
    const kinds = async () => (await svc.tick(), svc.list(USER).map((a) => a.kind));
    expect(await kinds()).toEqual(["feature"]);
    later(DAY);
    expect(await kinds()).toEqual(["setup", "feature"]);
    // The same project is not due again for a week, so the second day between two tips is empty.
    later(DAY);
    expect(await kinds()).toEqual(["setup", "feature"]);
    later(DAY);
    expect(await kinds()).toEqual(["feature", "setup", "feature"]);
  });

  it.each<[FeatureTipCode, number, () => void]>([
    ["worktree-setup", 3, () => registry.setSelfInstall(session().id, { kind: "install", command: "npm ci", nth: 1, at: new Date().toISOString() })],
    ["minion", 5, () => void cloud.backlog++],
    ["tester", 5, () => registry.updateSession(session().id, { prOpened: true, prOpenedAt: new Date().toISOString() })],
    ["deep-analysis", 10, () => session({ taskId: "t1" })],
    ["schedule", 20, () => session()],
    [
      "remote",
      10,
      () => {
        const span = registry.openSpan("s1", "p1", "waiting", new Date(Date.now() - 2 * DAY).toISOString());
        registry.closeSpan(span, new Date(Date.now() - 2 * DAY + 30 * 60_000 + 1_000).toISOString());
      },
    ],
    ["findings", 10, () => registry.addFinding(session({ kind: "chat" }).id, { title: "T", kind: "bug", context: "c", evidence: ["a.ts:1"], acceptanceCriteria: ["a"] })],
  ])("%s rests on what this machine recorded, %i of it", async (code, need, record) => {
    times(need - 1, record);
    expect(await firstTip()).not.toBe(code);
    registry.deleteAdvice(USER, registry.listAdvice(USER)[0]!.id);
    record();
    later(3 * DAY);
    const svc = service();
    await svc.tick();
    expect(svc.list(USER)[0]).toMatchObject({ code, params: { n: need } });
  });

  it("does not count what is older than thirty days, or a wait of half an hour", async () => {
    times(10, () => {
      const at = Date.now();
      registry.closeSpan(registry.openSpan("s1", "p1", "waiting", new Date(at).toISOString()), new Date(at + 30 * 60_000).toISOString());
      session({ taskId: "t1" });
    });
    later(31 * DAY);
    expect(await firstTip()).toBe("synergy");
    times(10, () => {
      const at = Date.now();
      registry.closeSpan(registry.openSpan("s1", "p1", "waiting", new Date(at).toISOString()), new Date(at + 30 * 60_000).toISOString());
    });
    later(3 * DAY);
    expect(await firstTip()).toBe("testing");
  });

  it("the live preview tip names the project whose repository has one, until a preview is started", async () => {
    commitFiles(seed, { ".kermanych/preview.json": PREVIEW });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    times(3, () => session());
    const svc = service();
    await svc.tick();
    expect(svc.list(USER)).toEqual([expect.objectContaining({ code: "live-preview", projectId: "p1", params: { n: 3 } })]);
    events = [];
    svc.used(USER, "terminal", "web");
    expect(events).toEqual([]);
    svc.used(USER, "live_preview", "web");
    expect(svc.list(USER)).toEqual([]);
    expect(events).toEqual([{ type: "advice_update", advice: [] }]);
    later(3 * DAY);
    await svc.tick();
    expect(codes(svc)).not.toContain("live-preview");
  });

  it("a tip follows its number, and goes with its reason or once a session uses the feature", async () => {
    times(10, () => session({ taskId: "t1" }));
    const svc = service();
    await svc.tick();
    svc.markSeen(USER, [svc.list(USER)[0]!.id]);
    session({ taskId: "t1" });
    later(DAY);
    await svc.tick();
    expect(svc.list(USER)).toEqual([expect.objectContaining({ code: "deep-analysis", params: { n: 11 }, seen: true, at: "2026-12-26T10:00:00.000Z" })]);
    session({ taskId: "t1", deepAnalysis: true });
    later(DAY);
    await svc.tick();
    expect(svc.list(USER)).toEqual([]);
  });

  it("the worktree tip goes when the open list finds the setup done", async () => {
    times(3, () => registry.setSelfInstall(session().id, { kind: "install", command: "npm ci", nth: 1, at: new Date().toISOString() }));
    const svc = service();
    await svc.tick();
    expect(svc.list(USER)).toEqual([expect.objectContaining({ code: "worktree-setup", projectId: "p1" })]);
    commitFiles(seed, { ".kermanych/worktree.json": { setup: "npm ci" } });
    git(seed, "push", "-q", "origin", "HEAD:dev");
    await svc.setup(USER, "p1");
    expect(svc.list(USER)).toEqual([]);
  });

  it("a cloud that does not answer neither raises the minion tip nor takes it away", async () => {
    cloud.backlog = 9;
    cloud.down = true;
    expect(await firstTip()).toBe("synergy");
    cloud.down = false;
    later(3 * DAY);
    const svc = service();
    await svc.tick();
    expect(codes(svc)).toEqual(["minion", "synergy"]);
    cloud.down = true;
    later(DAY);
    await svc.tick();
    expect(codes(svc)).toContain("minion");
    cloud.down = false;
    registry.setMinionProject("p1", true);
    later(DAY);
    await svc.tick();
    expect(codes(svc)).not.toContain("minion");
  });

  it("leaves out a project of a workspace this user is not in", async () => {
    times(20, () => session({ taskId: "t1" }));
    cloud.role = undefined;
    expect(await firstTip()).toBe("synergy");
  });

  it("«Знімок у сесію» waits for a desktop client", async () => {
    // Everything offered before it is already used.
    for (const over of [{ synergy: {} }, { testRun: "r1" }, { kind: "chat" }, { investigation: true }, { marketer: true }] as Partial<Session>[]) session(over);
    const svc = service();
    svc.used(USER, "break_game", "web");
    await svc.tick();
    expect(codes(svc)).toEqual(["terminal"]);
    svc.used(USER, "break_game", "desktop");
    later(3 * DAY);
    await svc.tick();
    expect(codes(svc)).toEqual(["screen-capture", "terminal"]);
  });

  it("«Пізніше» hides an introduction for fourteen days, «Не цікаво» for good", async () => {
    const svc = service();
    await svc.tick();
    expect(codes(svc)).toEqual(["synergy"]);
    svc.later(USER, svc.list(USER)[0]!.id);
    expect(svc.list(USER)).toEqual([]);
    later(14 * DAY);
    await svc.tick();
    expect(codes(svc)).toEqual(["synergy"]);
    svc.dismiss(USER, svc.list(USER)[0]!.id);
    for (const _ of Array(12)) {
      later(15 * DAY);
      await svc.tick();
    }
    expect(codes(svc)).not.toContain("synergy");
  });

  it("each switch stops and removes its own cards", async () => {
    registry.setAdviceSettings(USER, { setup: true, feature: true });
    const svc = service();
    await svc.tick();
    later(DAY);
    await svc.tick();
    expect(svc.setSettings(USER, { feature: false })).toEqual({ setup: true, feature: false });
    expect(svc.list(USER).map((a) => a.kind)).toEqual(["setup"]);
    later(4 * DAY);
    await svc.tick();
    expect(svc.list(USER).map((a) => a.kind)).toEqual(["setup"]);
    expect(svc.setSettings(USER, { setup: false, feature: true })).toEqual({ setup: false, feature: true });
    expect(svc.list(USER)).toEqual([]);
    expect(service().settings("u2")).toEqual({ setup: true, feature: true });
  });

  it("a database of the first version keeps its switch and gets the second one on", () => {
    const file = join(tmp, "old.sqlite");
    const old = new Database(file);
    old.exec(`CREATE TABLE advice_settings (user_id TEXT PRIMARY KEY, setup INTEGER NOT NULL DEFAULT 1)`);
    old.exec(`INSERT INTO advice_settings VALUES ('u1', 0)`);
    old.close();
    expect(new RegistryService(file).getAdviceSettings("u1")).toEqual({ setup: false, feature: true });
  });
});

describe("the routes", () => {
  const req = { user: { id: USER } };
  it("count a named feature of a known client, and change only the switches named", () => {
    const http = new AdviceController(service());
    expect(http.used({ feature: "prompt_sent", client: "desktop" }, req)).toEqual({ ok: true });
    expect(registry.featureUse(USER, "2026-12-26").get("prompt_sent")).toBe(1);
    for (const body of [{ feature: "client:desktop", client: "web" }, { feature: "", client: "web" }, { feature: "terminal", client: "phone" }, { feature: 1, client: "web" }])
      expect(() => http.used(body, req)).toThrow(BadRequestException);
    expect(http.setSettings({ feature: true }, req)).toEqual({ setup: true, feature: true });
    for (const body of [{}, { feature: "yes" }, { setup: 1, feature: true }]) expect(() => http.setSettings(body, req)).toThrow(BadRequestException);
  });
});
