// apps/api/test/worktree-setup.spec.ts
// Worktree setup (docs/specs/2026-12-02-worktree-setup.md): the worktree's own
// `.kermanych/worktree.json` `setup` runs before the agent's first prompt, a failure starts the
// agent anyway with the reason, messages wait for a run, a rerun is refused during a turn, and
// `teardown` runs before every removal without ever stopping it. The omp child is a FakeRpc;
// setup and teardown are real `sh -c` commands in temp directories.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, RpcEvent, Session } from "@kermanych/core";
import { messagesToTranscript } from "../src/supervisor/messages-to-transcript";
import type { WorktreeService as WorktreeServiceType } from "../src/worktree/worktree.service";

type FakeChild = { prompts: string[]; emit: (e: RpcEvent) => void };
const instances: FakeChild[] = [];

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    prompts: string[] = [];
    alive = true;
    emit: (e: RpcEvent) => void = () => {};
    exit: (code: number | null, reason: string) => void = () => {};
    constructor() {
      instances.push(this as unknown as FakeChild);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.emit = cb;
    }
    onExit(cb: (code: number | null, reason: string) => void) {
      this.exit = cb;
    }
    async start() {}
    async getState() {
      return { isStreaming: false };
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async setThinkingLevel() {}
    async stop() {
      this.alive = false;
      this.exit(0, "stopped");
    }
    isAlive() {
      return this.alive;
    }
    prompt(text: string) {
      this.prompts.push(text);
    }
    followUp(text: string) {
      this.prompts.push(text);
    }
    steer(text: string) {
      this.prompts.push(text);
    }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { WorktreeSetupService } from "../src/worktree/worktree-setup.service";
import { runWorktreeTeardown } from "../src/worktree/worktree-config";
import { setupFailureReason } from "../src/worktree/worktree-prompt";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

type Launchable = { launch(session: Session, project: Project, opts?: object): Promise<Session> };

let tmp: string;
beforeEach(() => {
  instances.length = 0;
  tmp = mkdtempSync(join(tmpdir(), "kermanych-wt-setup-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function writeConfig(dir: string, config: unknown): void {
  mkdirSync(join(dir, ".kermanych"), { recursive: true });
  writeFileSync(join(dir, ".kermanych", "worktree.json"), typeof config === "string" ? config : JSON.stringify(config));
}

// A registry with one project at `<tmp>/repo` and the setup service writing its logs under tmp.
function makeSetup() {
  const registry = new RegistryService(":memory:");
  const repo = join(tmp, "repo");
  mkdirSync(repo, { recursive: true });
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  const setup = new WorktreeSetupService(registry);
  setup.opts.root = join(tmp, "logs");
  setup.opts.killGraceMs = 200;
  return { registry, repo, project, setup };
}

describe("WorktreeSetupService", () => {
  it("runs `setup` in the worktree with the paths, the branch and `.env`, and records the run and its log", async () => {
    const { registry, repo, setup } = makeSetup();
    const wt = join(tmp, "wt");
    mkdirSync(wt);
    writeFileSync(join(wt, ".env"), "TOKEN=abc\nNODE_ENV=production\n");
    writeConfig(wt, { setup: 'echo "$KERMANYCH_ROOT_PATH|$KERMANYCH_WORKTREE_PATH|$KERMANYCH_BRANCH|$TOKEN|${NODE_ENV:-none}|$(pwd)"' });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });

    expect(await setup.start(s.id)).toBe(true);
    expect(setup.running(s.id)).toBe(true);
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "running" });
    await vi.waitFor(() => expect(setup.running(s.id)).toBe(false));

    const run = registry.listSessions()[0]!.worktreeSetup!;
    expect(run).toMatchObject({ state: "done", exitCode: 0 });
    expect(run.finishedAt).toBeDefined();
    const logs = await setup.logLines(s.id, 0);
    // `pwd` may resolve a symlinked tmp dir (macOS /var → /private/var).
    // `.env`'s NODE_ENV is left out (the api's own environment may still carry one).
    expect(logs.lines.map((l) => l.text)[0]).toMatch(new RegExp(`^${repo}\\|${wt}\\|feature/a\\|abc\\|(?!production\\|)[^|]*\\|.*${wt.split("/").pop()}$`));
    expect(readFileSync(join(tmp, "logs", `${s.id}.log`), "utf8")).toContain("feature/a|abc");
    expect((await setup.logLines(s.id, logs.next)).lines).toEqual([]);
  });

  it("records a non-zero exit as a failed run with its code", async () => {
    const { registry, setup } = makeSetup();
    const wt = join(tmp, "wt");
    writeConfig(wt, { setup: "echo boom >&2; exit 3" });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    await setup.start(s.id);
    await vi.waitFor(() => expect(setup.running(s.id)).toBe(false));
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "failed", exitCode: 3, error: "exited with code 3" });
    expect(await setup.tail(s.id, 5)).toEqual(["boom"]);
  });

  it("stops a run past `timeoutMinutes` and records the timeout", async () => {
    const { registry, setup } = makeSetup();
    setup.opts.minuteMs = 300;
    const wt = join(tmp, "wt");
    writeConfig(wt, { setup: "sleep 30", timeoutMinutes: 1 });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    await setup.start(s.id);
    await vi.waitFor(() => expect(setup.running(s.id)).toBe(false), { timeout: 5_000 });
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "failed", timedOut: true, error: expect.stringMatching(/^did not finish within/) });
  });

  it("records an invalid file as a failed run naming the field, and runs nothing", async () => {
    const { registry, setup } = makeSetup();
    const wt = join(tmp, "wt");
    writeConfig(wt, { setup: "true", timeoutMinutes: 90 });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    expect(await setup.start(s.id)).toBe(false);
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "failed", command: "" });
    expect(registry.listSessions()[0]!.worktreeSetup!.error).toContain("timeoutMinutes");
    expect((await setup.info(s.id)).config).toMatchObject({ kind: "invalid" });
  });

  it("does nothing for a worktree without the file", async () => {
    const { registry, setup } = makeSetup();
    const wt = join(tmp, "wt");
    mkdirSync(wt);
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    expect(await setup.start(s.id)).toBe(false);
    expect(registry.listSessions()[0]!.worktreeSetup).toBeUndefined();
    expect(await setup.info(s.id)).toEqual({ config: { kind: "missing" }, run: null });
  });

  it("runs again a setup the previous api left running", async () => {
    const { registry, setup } = makeSetup();
    const wt = join(tmp, "wt");
    writeConfig(wt, { setup: "touch ran" });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    registry.setWorktreeSetup(s.id, { state: "running", command: "touch ran", startedAt: new Date().toISOString() });
    await setup.restartInterrupted();
    await vi.waitFor(() => expect(registry.listSessions()[0]!.worktreeSetup?.state).toBe("done"));
    expect(existsSync(join(wt, "ran"))).toBe(true);
  });
});

describe("a cross-repo session's setup", () => {
  // The main project «g» at <tmp>/repo and a linked one «api» at <tmp>/api, each with its worktree and file.
  function crossRepo(mainSetup: string, apiSetup: string) {
    const { registry, repo, setup } = makeSetup();
    const apiRepo = join(tmp, "api");
    mkdirSync(apiRepo);
    registry.upsertProject({ id: "p2", name: "api", localRepoPath: apiRepo });
    const wt = join(tmp, "wt-main");
    const apiWt = join(tmp, "wt-api");
    writeConfig(wt, { setup: mainSetup });
    writeConfig(apiWt, { setup: apiSetup });
    const s = registry.createSession({ projectId: "p1", name: "a", task: "t", worktreePath: wt, branch: "feature/a" });
    registry.updateSession(s.id, { extraRepos: [{ projectId: "p2", worktreePath: apiWt }] });
    return { registry, setup, repo, apiRepo, wt, apiWt, id: s.id };
  }
  const record = 'echo "$KERMANYCH_ROOT_PATH" > root.txt; pwd > pwd.txt';

  it("runs every worktree's own `setup` in turn, in its tree with its own checkout, under headed log parts", async () => {
    const { registry, setup, repo, apiRepo, wt, apiWt, id } = crossRepo(record, record);
    expect(await setup.start(id)).toBe(true);
    await vi.waitFor(() => expect(setup.running(id)).toBe(false), { timeout: 5_000 });

    expect(readFileSync(join(wt, "root.txt"), "utf8").trim()).toBe(repo);
    expect(readFileSync(join(apiWt, "root.txt"), "utf8").trim()).toBe(apiRepo);
    expect(readFileSync(join(apiWt, "pwd.txt"), "utf8").trim()).toMatch(/wt-api$/);
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "done", repo: "api", exitCode: 0 });
    expect((await setup.logLines(id, 0)).lines.map((l) => l.text)).toEqual(["── g ──", "── api ──"]);
  });

  it("stops at the first failure and names its repository", async () => {
    const { registry, setup, apiWt, id } = crossRepo("echo main broke; exit 4", record);
    await setup.start(id);
    await vi.waitFor(() => expect(setup.running(id)).toBe(false), { timeout: 5_000 });

    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "failed", repo: "g", exitCode: 4, command: "echo main broke; exit 4" });
    expect(existsSync(join(apiWt, "root.txt"))).toBe(false);
    expect(setupFailureReason(registry.listSessions()[0]!.worktreeSetup!)).toBe("g: exited with code 4");
  });

  it("skips a repository without the file", async () => {
    const { registry, setup, apiWt, id } = crossRepo(record, record);
    rmSync(join(apiWt, ".kermanych"), { recursive: true });
    await setup.start(id);
    await vi.waitFor(() => expect(setup.running(id)).toBe(false), { timeout: 5_000 });
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "done", repo: "g" });
  });

  it("fails on an invalid file in a linked repository before running anything", async () => {
    const { registry, setup, wt, apiWt, id } = crossRepo(record, "true");
    writeConfig(apiWt, "{ not json");
    expect(await setup.start(id)).toBe(false);
    expect(registry.listSessions()[0]!.worktreeSetup).toMatchObject({ state: "failed", repo: "api" });
    expect(existsSync(join(wt, "root.txt"))).toBe(false);
  });
});

describe("launch with a worktree setup", () => {
  function makeSupervisor() {
    const { registry, repo, project, setup } = makeSetup();
    let setupCommand = "true";
    const worktree = {
      forkStart: vi.fn().mockResolvedValue({ ref: "main", stale: false }),
      // The new tree holds the branch's file, as a checkout would.
      addWorktree: vi.fn(async (_repo: string, dir: string) => {
        mkdirSync(dir, { recursive: true });
        writeConfig(dir, { setup: setupCommand });
      }),
      currentBranch: vi.fn().mockResolvedValue("main"),
      unmergedFiles: vi.fn().mockResolvedValue([]),
    } as unknown as WorktreeServiceType;
    const sup = new SupervisorService(
      registry, worktree, offlineAuth(), stubSkills(), undefined as never,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, setup,
    );
    const launch = (name: string, command: string) => {
      setupCommand = command;
      const s = registry.createSession({ projectId: project.id, name, task: `task ${name}`, worktreePath: "", branch: `feature/${name}`, baseBranch: "main" });
      return (sup as unknown as Launchable).launch(s, project);
    };
    const row = (id: string) => sup.snapshot().sessions.find((s) => s.id === id)!;
    return { sup, registry, repo, setup, launch, row };
  }

  it("starts the agent only after setup, which the launch request does not wait for", async () => {
    const { launch, row, setup } = makeSupervisor();
    const a = await launch("a", "sleep 0.3; echo prepared > prepared.txt");
    expect(a.status).toBe("queued");
    expect(setup.running(a.id)).toBe(true);
    expect(instances).toHaveLength(0);

    await vi.waitFor(() => expect(instances).toHaveLength(1), { timeout: 5_000 });
    expect(existsSync(join(row(a.id).worktreePath, "prepared.txt"))).toBe(true);
    expect(instances[0]!.prompts[0]).toContain("task a");
    expect(instances[0]!.prompts[0]).not.toContain("preparation failed");
    expect(row(a.id).worktreeSetup).toMatchObject({ state: "done" });
  });

  it("starts the agent after a failed setup, with the reason in its log and in front of its prompt, once", async () => {
    const { launch, row, sup } = makeSupervisor();
    const a = await launch("a", "echo 'ERR_PNPM_NO_LOCKFILE'; exit 1");
    await vi.waitFor(() => expect(instances).toHaveLength(1), { timeout: 5_000 });

    const prompt = instances[0]!.prompts[0]!;
    expect(prompt).toMatch(/preparation failed: the setup command `echo 'ERR_PNPM_NO_LOCKFILE'; exit 1` from .* exited with code 1/);
    expect(prompt).toContain("ERR_PNPM_NO_LOCKFILE");
    expect(prompt.indexOf("preparation failed")).toBeLessThan(prompt.indexOf("task a"));
    // A log rebuilt from what the model received opens with the task, as the live row does.
    const rebuilt = messagesToTranscript([{ role: "user", content: [{ type: "text", text: prompt }] }]).entries[0];
    expect(rebuilt).toMatchObject({ kind: "user_text", text: "task a" });
    const notice = sup.getTranscript(a.id).find((e) => e.kind === "notice" && e.code === "worktree_setup_failed");
    expect(notice).toMatchObject({ params: { reason: "exited with code 1", tail: "ERR_PNPM_NO_LOCKFILE" } });
    expect(row(a.id).worktreeSetup).toMatchObject({ state: "failed", noticeShown: true, modelTold: true });

    // Told once: the next message goes as it is.
    instances[0]!.emit({ type: "agent_start" } as RpcEvent);
    instances[0]!.emit({ type: "agent_end" } as RpcEvent);
    await sup.sendMessage(a.id, "go on", "prompt");
    expect(instances[0]!.prompts.at(-1)).toBe("go on");
  });

  it("holds a message sent during a rerun until it ends, and refuses a rerun during a turn", async () => {
    const { launch, sup, registry } = makeSupervisor();
    const a = await launch("a", "true");
    await vi.waitFor(() => expect(instances).toHaveLength(1), { timeout: 5_000 });

    instances[0]!.emit({ type: "agent_start" } as RpcEvent);
    await expect(sup.rerunWorktreeSetup(a.id)).rejects.toMatchObject({ code: "worktree_setup_turn_running" });
    instances[0]!.emit({ type: "agent_end" } as RpcEvent);

    writeConfig(registry.listSessions()[0]!.worktreePath, { setup: "sleep 0.3" });
    await sup.rerunWorktreeSetup(a.id);
    await sup.sendMessage(a.id, "after setup", "prompt");
    expect(instances[0]!.prompts).not.toContain("after setup");
    expect(sup.getTranscript(a.id).some((e) => e.kind === "notice" && e.code === "worktree_setup_wait")).toBe(true);
    await vi.waitFor(() => expect(instances[0]!.prompts.at(-1)).toBe("after setup"), { timeout: 5_000 });
  });
});

describe("teardown", () => {
  function gitRepo(): string {
    const repo = join(tmp, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
    return repo;
  }

  it("runs the tree's `teardown` before removing it, with the same variables", async () => {
    const repo = gitRepo();
    const wt = new WorktreeService();
    const dir = join(repo, ".worktrees", "feature", "a");
    await wt.addWorktree(repo, dir, "feature/a");
    writeConfig(dir, { teardown: 'echo "$KERMANYCH_BRANCH $(ls .kermanych)" > "$KERMANYCH_ROOT_PATH/torn-down"' });

    await wt.removeWorktree(repo, dir);
    expect(readFileSync(join(repo, "torn-down"), "utf8").trim()).toBe("feature/a worktree.json");
    expect(existsSync(dir)).toBe(false);
  });

  it("removes the tree even when `teardown` fails, and answers the reason", async () => {
    const repo = gitRepo();
    const wt = new WorktreeService();
    const dir = join(repo, ".worktrees", "feature", "b");
    await wt.addWorktree(repo, dir, "feature/b");
    writeConfig(dir, { teardown: "echo cannot >&2; exit 2" });

    expect(await runWorktreeTeardown(repo, dir)).toBe("exited with code 2\ncannot");
    await wt.removeWorktree(repo, dir);
    expect(existsSync(dir)).toBe(false);
  });

  it("stops a `teardown` past its limit", async () => {
    const repo = join(tmp, "plain");
    writeConfig(repo, { teardown: "sleep 30" });
    expect(await runWorktreeTeardown(repo, repo, 300)).toMatch(/^did not finish within/);
  });
});
