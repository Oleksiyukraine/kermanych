import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WorktreeService } from "../src/worktree/worktree.service";

// Capture the prompt payloads so the tests can assert WHAT the session's omp agent is
// asked to do when Kermanych delegates PR creation to it (agent-driven, like resolveConflict).
type RpcOpts = { cwd: string; fork?: string; noTools?: boolean; tools?: string[] };
const started: RpcOpts[] = [];
const prompts: string[] = [];
// The supervisor's own event sink, captured so a test can play a turn's `agent_end` back at
// it — that frame is where the PR request turns into a status.
const eventCbs: ((e: unknown) => void)[] = [];
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    constructor(opts: RpcOpts) { started.push(opts); }
    onEvent(cb: (e: unknown) => void) { eventCbs.push(cb); }
    onExit() {}
    async start() {}
    async switchSession() {}
    async getState() { return { sessionId: "c", sessionFile: "/tmp/c.jsonl" }; }
    async getAllMessages() { return []; }
    async stop() {}
    isAlive() { return true; }
    prompt(text: string) { prompts.push(text); }
    followUp(text: string) { prompts.push(text); }
    steer(text: string) { prompts.push(text); }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";
import type { SkillsService } from "../src/skills/skills.service";
import type { HttpAdapterHost } from "@nestjs/core";
import { skillReflectionBlock } from "@kermanych/core";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { SkillImprovementService } from "../src/skills/skill-improvement.service";
import type { ModelsService } from "../src/models/models.service";
import { fakeDevice } from "./fake-device";

function make(skills: SkillsService = stubSkills()) {
  const registry = new RegistryService(":memory:");
  // The turn-end check (docs/specs/2026-10-14-create-pr-base-sync.md, decision 6) reads the tree;
  // these sessions' worktrees do not exist, so it finds nothing and fetches nothing.
  const worktree = {
    currentBranch: vi.fn().mockResolvedValue("main"),
    unmergedFiles: vi.fn().mockResolvedValue([]),
    fetchBranch: vi.fn().mockResolvedValue("skipped"),
    refExists: vi.fn().mockResolvedValue(false),
    behindCount: vi.fn().mockResolvedValue(0),
    forkPoint: vi.fn().mockResolvedValue("abc123"),
    changedFiles: vi.fn().mockResolvedValue([{ path: "src/a.ts", added: 10, removed: 2 }]),
    // The project's Git provider is read off `origin` (docs/specs/2026-12-07-git-providers.md).
    originUrl: vi.fn().mockResolvedValue("git@github.com:o/r.git"),
  };
  // Partial mock: createPullRequest only resumes the agent — the DI seam is cast once.
  const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, offlineAuth(), skills);
  return { sup, registry, worktree };
}

// Replay a turn that reports a PR URL — the signal Kermanych settles `in_review` on. A
// `text_delta` then an assistant `message_end` is the minimum that makes reduceRpcEvents
// emit an `assistant_text` entry carrying the URL.
function emitPrUrl(url = "https://github.com/o/r/pull/7"): void {
  for (const cb of eventCbs) {
    cb({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `ПР відкрито: ${url}` } });
    cb({ type: "message_end", message: { role: "assistant" } });
  }
}
beforeEach(() => { started.length = 0; prompts.length = 0; eventCbs.length = 0; });

describe("createPullRequest", () => {
  it("refuses to open a PR for a non-agent session", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const parent = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
    registry.updateSession(parent.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "done" });
    const disc = await sup.branchSession(parent.id);

    await expect(sup.createPullRequest(disc.id)).rejects.toThrow(/agent/i);
  });

  it("tells the agent to commit, push and open a PR at the base branch, using the built-in fallback", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "done" });

    await sup.createPullRequest(s.id);

    const p = prompts.at(-1)!;
    expect(p).toContain("feature/aaa"); // the head branch to push
    expect(p).toContain("dev"); // base-branch hint from session.baseBranch
    // Opens the PR with Kermanych's tool, never a CLI (docs/specs/2026-12-07-git-providers.md).
    expect(p).toContain("`open_pull_request`");
    expect(p).not.toMatch(/\bgh (pr|api|run|auth)\b|GH_TOKEN/);
    expect(p).toContain("echo username=x-access-token"); // GitHub's token username for the push
    expect(p).toMatch(/push/i); // pushes the branch first
    expect(p).toMatch(/Conventional Commits/); // Kermanych's built-in fallback conventions
    expect(p).toContain("GIT_TOKEN"); // reads the project's configured token from .env first
    expect(p).toMatch(/prefer it over any/i); // GIT_TOKEN preferred over ambient creds
    expect(p).toMatch(/fall back/i); // ambient gh/git credentials only as the fallback
    expect(p).toMatch(/Co-Authored-By: Kermanych </); // credits Kermanych as a commit co-author
    // Only a «Посіпака» session's PR title carries the minion prefix.
    expect(p).not.toContain("[Minion]");
  });

  it("prefers the project's own convention fallback over the built-in default", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj", conventions: "HOUSE RULE: squash-merge only" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);

    const p = prompts.at(-1)!;
    expect(p).toContain("HOUSE RULE: squash-merge only");
    expect(p).not.toContain("Conventional Commits");
  });

  // docs/specs/2026-10-14-create-pr-base-sync.md, decision 2: the agent merges origin's base in
  // before the push, in the same turn — never a rebase.
  it("has the agent bring origin's base in before it pushes", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);

    const p = prompts.at(-1)!;
    expect(p).toContain("git fetch origin dev");
    expect(p).toContain("git merge --no-commit origin/dev");
    expect(p).toMatch(/never rebase/);
    // After the instruction, before the PR is opened.
    expect(p.indexOf("git merge --no-commit")).toBeGreaterThan(p.indexOf("Open the PR as described below"));
    expect(p.indexOf("`open_pull_request`")).toBeGreaterThan(p.indexOf("git merge --no-commit"));
  });

  // The name goes into shell commands the agent runs; a project's default branch is typed by a
  // person and shared through the cloud.
  it("adds no base sync for a base git would not take as a branch name", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj", defaultBranch: "--upload-pack=touch /tmp/x" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);

    expect(prompts.at(-1)!).not.toContain("git merge --no-commit");
  });

  // The whole point of an editable instruction: what reaches the child is the PROJECT's text,
  // holes filled from the same session state, with its assigned skills still trailing it.
  it("renders the project's own instruction when one exists, skills block and all", async () => {
    const skills = {
      ...stubSkills(),
      assignedFor: async () => ({ block: "\n\nSKILL BLOCK", view: [], missing: [] }),
      instructionFor: async () => "Відкрий ПР для {{branch}}. {{conventions}} {{baseLine}}",
    } as unknown as SkillsService;
    const { sup, registry } = make(skills);
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);

    const p = prompts.at(-1)!;
    expect(p.startsWith("Відкрий ПР для feature/aaa.")).toBe(true);
    expect(p).toContain("Target the PR at `dev`");
    expect(p).not.toContain("Open the PR as described below"); // the default text is gone, not appended to
    // How the PR is opened is Kermanych's own block, appended to an override too (decision 6).
    expect(p).toContain("`open_pull_request`");
    // Kermanych's base sync rides any instruction, an override included (decision 8).
    expect(p).toContain("git merge --no-commit origin/dev");
    expect(p.endsWith("SKILL BLOCK")).toBe(true);
  });

  // docs/specs/2026-11-26-agentic-maturity-quick-wins.md: past the limit the agent is told the measured
  // size and asked for a `## Size` section; lockfiles do not count toward it.
  it("asks for a size section only when the branch is past the review limit, lockfiles left out", async () => {
    const { sup, registry, worktree } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });

    worktree.changedFiles.mockResolvedValueOnce([
      { path: "src/a.ts", added: 150, removed: 50 },
      { path: "pnpm-lock.yaml", added: 3000, removed: 900 },
    ]);
    await sup.createPullRequest(s.id);
    expect(prompts.at(-1)!).not.toContain("## Size");
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });

    worktree.changedFiles.mockResolvedValueOnce([
      { path: "src/a.ts", added: 300, removed: 50 },
      { path: "src/b.ts", added: 60, removed: 0 },
    ]);
    await sup.createPullRequest(s.id);
    const p = prompts.at(-1)!;
    expect(p).toContain("## Size");
    expect(p).toContain("410 lines in 2 files");
    expect(worktree.changedFiles).toHaveBeenLastCalledWith("/tmp/wt", "abc123");
  });

  it("opens the pull request without the size rule when the branch cannot be listed", async () => {
    const { sup, registry, worktree } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });
    worktree.changedFiles.mockRejectedValueOnce(new Error("git failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await sup.createPullRequest(s.id);

    expect(prompts.at(-1)!).toContain("`open_pull_request`");
    expect(prompts.at(-1)!).not.toContain("## Size");
    warn.mockRestore();
  });

  // docs/specs/2026-12-07-git-providers.md, decision 10: the push and the base fetch take the
  // provider's token username, read off `origin` or the project's own setting.
  it("writes the PR and commit turns for the project's Git provider", async () => {
    const { sup, registry, worktree } = make();
    worktree.originUrl.mockResolvedValue("https://gitlab.example.com/g/sub/r.git");
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);
    const pr = prompts.at(-1)!;
    expect(pr).toContain("echo username=oauth2");
    expect(pr).toContain("on GitLab");
    expect(pr).not.toContain("x-access-token");

    registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj", gitProvider: "bitbucket" });
    registry.updateSession(s.id, { status: "in_review" });
    await sup.commitChanges(s.id);
    expect(prompts.at(-1)!).toContain("echo username=x-token-auth");
  });

  // docs/specs/2026-12-07-git-providers.md, decision 15: `open_pull_request` records its PR at once.
  it("records a PR the tool opened on the session, replacing an earlier URL", () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });

    sup.recordPullRequest(s.id, "p1", "https://gitlab.com/g/r/-/merge_requests/1");
    const row = registry.listSessions().find((x) => x.id === s.id)!;
    expect(row).toMatchObject({ prOpened: true, prUrl: "https://gitlab.com/g/r/-/merge_requests/1" });
    expect(row.prOpenedAt).toBeTruthy();

    sup.recordPullRequest(s.id, "p1", "https://gitlab.com/g/r/-/merge_requests/2");
    const next = registry.listSessions().find((x) => x.id === s.id)!;
    expect(next.prUrl).toBe("https://gitlab.com/g/r/-/merge_requests/2");
    expect(next.prOpenedAt).toBe(row.prOpenedAt);
  });

  it("settles the session on in_review only once the PR turn reports a PR URL", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "done" });

    await sup.createPullRequest(s.id);
    // Mid-push the card must still read as active work, not as a review request.
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)!.status).not.toBe("in_review");

    // A turn that ends WITHOUT a PR URL is not the PR landing — the agent stopped to ask for
    // a token. The card rests on done, but the request stays armed for the next turn.
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("done");

    // The operator answers, the agent opens the PR and reports its URL: now the card moves.
    emitPrUrl();
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });

    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("in_review");
    // …and the live entry agrees, or merge() would keep shadowing the row.
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)!.status).toBe("in_review");
    // The URL is stored with the flag, for the merged-PR check — and the live entry carries it.
    expect(registry.listSessions().find((x) => x.id === s.id)!.prUrl).toBe("https://github.com/o/r/pull/7");
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)!.prUrl).toBe("https://github.com/o/r/pull/7");
  });

  it("leaves an unrequested turn on done, but keeps every turn on review once the PR is open", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "done" });

    // An un-requested session that happens to print a PR URL must not drift onto review.
    await sup.sendMessage(s.id, "ще одну правку", "prompt");
    emitPrUrl();
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("done");

    await sup.createPullRequest(s.id);
    emitPrUrl();
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("in_review");

    // Once the PR exists the fact is durable: a later edit the operator asks for keeps the card
    // on review (its finish action stays «Закоміти»), never demoting it back to done.
    await sup.sendMessage(s.id, "і ще одну", "prompt");
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("in_review");
    // …and the durable flag is what carries it, independent of the transient status.
    expect(registry.listSessions().find((x) => x.id === s.id)!.prOpened).toBe(true);
  });

  it("keeps a resumed in_review session on review instead of demoting it to done", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "in_review" });

    await sup.resume(s.id);

    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("in_review");
  });
});

describe("commitChanges", () => {
  it("refuses to commit and push for a non-agent session", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const parent = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa" });
    registry.updateSession(parent.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "in_review" });
    const disc = await sup.branchSession(parent.id);

    await expect(sup.commitChanges(disc.id)).rejects.toThrow(/agent/i);
  });

  it("tells the agent to commit and push the branch WITHOUT opening a second PR", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "in_review" });

    await sup.commitChanges(s.id);

    const p = prompts.at(-1)!;
    expect(p).toContain("feature/aaa"); // the branch to push
    expect(p).toMatch(/push/i); // pushes the branch
    expect(p).not.toContain("open_pull_request"); // never opens a second PR
    expect(p).toMatch(/do NOT open a new one/i); // explicit about the existing PR
    expect(p).toMatch(/Conventional Commits/); // built-in commit conventions fallback
    expect(p).toContain("GIT_TOKEN"); // reads the project's configured token from .env
    expect(p).toMatch(/Co-Authored-By: Kermanych </); // credits Kermanych as a commit co-author
    expect(p).toContain("git merge --no-commit origin/dev"); // the one-click update for a PR whose base moved
  });

  it("settles the turn back on in_review with no PR URL to wait for", async () => {
    const { sup, registry } = make();
    const g = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { ompSessionFile: "/tmp/aaa.jsonl", status: "in_review" });

    await sup.commitChanges(s.id);
    // No PR URL is emitted — the PR already exists — yet the turn must land back on review,
    // not fall to done the way an ordinary follow-up would.
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("in_review");
    expect(sup.snapshot().sessions.find((x) => x.id === s.id)!.status).toBe("in_review");

    // The request is consumed: a later ordinary follow-up falls back to done.
    await sup.sendMessage(s.id, "ще одна правка", "prompt");
    for (const cb of eventCbs) cb({ type: "agent_end", isTerminal: true });
    expect(registry.listSessions().find((x) => x.id === s.id)!.status).toBe("done");
  });
});

// docs/specs/2026-11-06-skill-improvement-reflection.md, decisions 1–3: Kermanych's own turns end
// with the reflection step for a session that was handed improve_skill, whatever the instruction.
describe("the reflection step in Kermanych's turns", () => {
  const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;

  async function setup(skills: SkillsService = stubSkills()) {
    const registry = new RegistryService(":memory:");
    registry.setAuthSession({ userId: "u1", accessToken: "t" });
    const worktree = {
      currentBranch: vi.fn().mockResolvedValue("main"),
      unmergedFiles: vi.fn().mockResolvedValue([]),
      fetchBranch: vi.fn().mockResolvedValue("skipped"),
      refExists: vi.fn().mockResolvedValue(false),
      behindCount: vi.fn().mockResolvedValue(0),
    };
    const mcp = new BrowserMcpService(registry, {} as PreviewService, fakeDevice().device, http, undefined, {} as SkillImprovementService);
    const sup = new SupervisorService(registry, worktree as unknown as WorktreeService, offlineAuth(), skills, {} as ModelsService, undefined, mcp);
    registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: "p1", name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa", baseBranch: "dev" });
    registry.updateSession(s.id, { status: "done" });
    // The session's launch: its tools/list holds improve_skill.
    await mcp.handle(s.id, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    return { sup, registry, id: s.id };
  }

  it("ends «Створити ПР» and «Закоміти» with the step at the operator's level", async () => {
    const { sup, registry, id } = await setup();
    await sup.createPullRequest(id);
    expect(prompts.at(-1)!.endsWith(`\n\n${skillReflectionBlock("moderate")}`)).toBe(true);
    registry.setAuthSession({ userId: "u1", accessToken: "t", skillImprovementLevel: "active" });
    await sup.commitChanges(id);
    expect(prompts.at(-1)!.endsWith(`\n\n${skillReflectionBlock("active")}`)).toBe(true);
  });

  it("rides a project's own PR instruction, and is gone at level off", async () => {
    const skills = {
      ...stubSkills(),
      assignedFor: async () => ({ block: "\n\nSKILL BLOCK", view: [], missing: [] }),
      instructionFor: async () => "Відкрий ПР для {{branch}}. {{conventions}} {{baseLine}}",
    } as unknown as SkillsService;
    const { sup, registry, id } = await setup(skills);
    await sup.createPullRequest(id);
    expect(prompts.at(-1)!.endsWith(`SKILL BLOCK\n\n${skillReflectionBlock("moderate")}`)).toBe(true);
    registry.setAuthSession({ userId: "u1", accessToken: "t", skillImprovementLevel: "off" });
    await sup.createPullRequest(id);
    expect(prompts.at(-1)!).not.toContain("improve_skill");
  });
});

// docs/specs/2026-12-05-multi-repo-tasks.md: one pull request per repository of the session.
describe("a multi-repo session's pull requests", () => {
  it("asks for one PR per repository, and stores each PR URL on the repository it belongs to", async () => {
    const { sup, registry, worktree } = make();
    Object.assign(worktree, { originUrl: vi.fn(async (dir: string) => (dir === "/tmp/be" ? "https://github.com/o/be.git" : "git@github.com:o/r.git")) });
    const g = registry.upsertProject({ id: "p1", name: "FE", localRepoPath: "/tmp/proj" });
    registry.upsertProject({ id: "p2", name: "BE", localRepoPath: "/tmp/be", platform: "backend" });
    // Both worktrees in the session folder /tmp/s, as the launch lays them out.
    const s = registry.createSession({
      projectId: g.id, name: "AAA", task: "t", worktreePath: "/tmp/s/proj", branch: "feature/aaa", baseBranch: "dev",
      extraRepos: [{ projectId: "p2", worktreePath: "/tmp/s/be", baseBranch: "main" }],
    });
    registry.updateSession(s.id, { status: "done" });

    await sup.createPullRequest(s.id);

    const p = prompts.at(-1)!;
    expect(p).toContain("- **FE**: `/tmp/s/proj`, base `dev`");
    expect(p).toContain("- **BE**: `/tmp/s/be`, base `main`");
    expect(p).toContain("## Related pull requests");
    // The woken agent starts in the session folder, with every repository's own rules loaded.
    expect(started.at(-1)).toMatchObject({ cwd: "/tmp/s", addDirs: ["/tmp/s/proj", "/tmp/s/be"] });

    emitPrUrl("https://github.com/o/be/pull/12");
    emitPrUrl("https://github.com/someone/else/pull/1");
    emitPrUrl("https://github.com/o/r/pull/7");

    expect(registry.listSessions().find((x) => x.id === s.id)).toMatchObject({
      prOpened: true,
      prUrl: "https://github.com/o/r/pull/7",
      extraRepos: [{ projectId: "p2", worktreePath: "/tmp/s/be", baseBranch: "main", prUrl: "https://github.com/o/be/pull/12" }],
    });
  });
});
