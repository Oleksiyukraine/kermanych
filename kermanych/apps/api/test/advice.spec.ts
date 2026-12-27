// apps/api/test/advice.spec.ts
// «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md) on this machine: the daily check
// against a real repository with an origin, the card it raises, and the answers to it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitCredentialSource, McpSummary, ServerEvent, SetupItemKey } from "@kermanych/core";
import type { AuthService } from "../src/auth/auth.service";
import type { GitCredentialService } from "../src/git-account/git-credential.service";
import type { McpService } from "../src/mcp/mcp.service";
import type { SupervisorService } from "../src/supervisor/supervisor.service";

const USER = "u1";
// The cloud, wholesale.
const cloud = { down: false, role: "owner" as string | undefined, jira: [] as { siteUrl: string }[], slack: undefined as object | undefined };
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
  };
});

import { AdviceNotFound, AdviceService } from "../src/advice/advice.service";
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
  Object.assign(cloud, { down: false, role: "owner", jira: [], slack: undefined });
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
    expect(svc.settings(USER)).toEqual({ setup: true });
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
