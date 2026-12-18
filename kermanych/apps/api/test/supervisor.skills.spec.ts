import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { RpcEvent, TranscriptEntry } from "@kermanych/core";
import type { WorktreeService } from "../src/worktree/worktree.service";
import { HandedSkills, type AiScopeSet, type Materialized } from "../src/skills/skills.service";
import type { SkillsService } from "../src/skills/skills.service";

// The subset of RpcSession options this file asserts on, plus the supervisor's own event
// callback: the two halves of the skill wiring — what the child is launched with, and how the
// rows it reports are labelled. The other supervisor specs pass `stubSkills()`, whose empty
// view exercises neither half.
type SpawnOpts = { cwd: string; tools?: string[]; configPaths?: string[] };
const started: SpawnOpts[] = [];
let emit: (e: RpcEvent) => void = () => {};
// Cleared to make the live child read as exited, so the next wake resumes it.
let alive = true;
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    constructor(opts: SpawnOpts) {
      started.push(opts);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      emit = cb;
    }
    onExit() {}
    async start() {}
    isAlive() {
      return alive;
    }
    async getState() {
      return {};
    }
    async getAllMessages() {
      return [];
    }
    async switchSession() {}
    async stop() {}
    prompt() {}
    followUp() {}
    steer() {}
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import type { MachineResourcesService } from "../src/machine/machine-resources.service";
import { liveChat } from "./live-chat";

// Only `materialize` is on the path under test; the DI seam is cast once, as the other
// supervisor specs do for WorktreeService. The two trigger members answer "this project has
// none" so the launch's trigger wrapper does not take its catch and warn over these assertions.
function skillsStub(materialize: (scope: AiScopeSet, cwd: string) => Promise<Materialized>): SkillsService {
  return { materialize, materializeTriggers: async () => ({}), operatorTriggers: async () => [] } as unknown as SkillsService;
}

function make(skills: SkillsService, resources?: MachineResourcesService, handed?: HandedSkills) {
  const registry = new RegistryService(":memory:");
  const worktree = {
    isGitRepo: vi.fn().mockResolvedValue(true),
    currentBranch: vi.fn().mockResolvedValue("main"),
    hasUncommitted: vi.fn().mockResolvedValue(false),
  } as unknown as WorktreeService;
  const sup = new SupervisorService(registry, worktree, offlineAuth(), skills, undefined as never, undefined, undefined, resources,
    undefined, undefined, undefined, undefined, undefined, handed);
  const project = registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
  return { sup, registry, project };
}

beforeEach(() => {
  started.length = 0;
  emit = () => {};
  alive = true;
  // Fixes skillsRoot() so the materialised path a badge points at is an exact string.
  process.env.KERMANYCH_SKILLS_HOME = "/tmp/kmq-skills-home";
});
afterEach(() => {
  delete process.env.KERMANYCH_SKILLS_HOME;
});

// Every spawn also gets omp's secrets overlay (docs/specs/2026-12-16-session-secrets.md), last.
const SECRETS_ON = "/tmp/kmq-skills-home/secrets/secrets-on.config.yml";

describe("the overlay reaches the omp child", () => {
  it("is passed in configPaths, scanned in the session's own directory", async () => {
    const seen: { projectId: string; cwd: string }[] = [];
    const { sup, project } = make(
      skillsStub(async (scope, cwd) => {
        seen.push({ projectId: scope.projectId, cwd });
        return { configPath: "/tmp/p1.config.yml", view: [] };
      }),
    );

    await liveChat(sup, project.id);

    expect(started.at(-1)).toMatchObject({ cwd: "/tmp/proj", configPaths: ["/tmp/p1.config.yml", SECRETS_ON] });
    // A chat runs in the bound repository, so that is the directory scanned for the
    // repository skills that would shadow the library.
    expect(seen).toEqual([{ projectId: "p1", cwd: "/tmp/proj" }]);
  });

  it("is left out when the overlay was not written", async () => {
    // `materialize` leaves configPath absent when the write failed — passing omp a --config
    // that does not exist would break the session outright.
    const { sup, project } = make(skillsStub(async () => ({ view: [], stale: true })));

    await liveChat(sup, project.id);

    expect(started.at(-1)?.configPaths).toEqual([SECRETS_ON]);
  });

  it("does not block the launch when the library fails outright", async () => {
    const { sup, project } = make(
      skillsStub(async () => {
        throw new Error("cloud unreachable");
      }),
    );

    const chat = await liveChat(sup, project.id);

    expect(chat.status).toBe("done");
    expect(started.at(-1)?.configPaths).toEqual([SECRETS_ON]);
  });

  // omp's later --config wins, and the machine limits are written around the operator's own
  // values (decision 10), so the resource overlay goes last.
  it("is followed by the machine resource overlay, read in the same directory", async () => {
    const asked: string[] = [];
    const resources = {
      ompOverlay: async (cwd: string) => {
        asked.push(cwd);
        return "/tmp/resources.yml";
      },
      claudeEnv: () => undefined,
      promptParagraph: () => undefined,
      renice: () => {},
      active: () => null,
      onChange: () => {},
    } as unknown as MachineResourcesService;
    const { sup, project } = make(skillsStub(async () => ({ configPath: "/tmp/p1.config.yml", view: [] })), resources);

    await liveChat(sup, project.id);

    expect(started.at(-1)?.configPaths).toEqual(["/tmp/p1.config.yml", "/tmp/resources.yml", SECRETS_ON]);
    expect(asked).toEqual(["/tmp/proj"]);
  });
});

describe("the materialised view labels the session's skill rows", () => {
  it("badges a library skill and a repo-shadowed one differently", async () => {
    const { sup, project } = make(
      skillsStub(async () => ({
        configPath: "/tmp/p1.config.yml",
        view: [
          { name: "kermanych-session", description: "d", source: "default" },
          { name: "house-style", description: "d", source: "project" },
          {
            name: "probe-beta",
            description: "d",
            source: "default",
            shadowedByRepo: "/tmp/proj/.claude/skills/probe-beta/SKILL.md",
          },
          // A workspace row under a default's name replaces that default in every session.
          { name: "kermanych-pull-request", description: "d", source: "workspace" },
          { name: "my-notes", description: "d", source: "user" },
        ],
      })),
    );
    const chat = await liveChat(sup, project.id);

    const reads = [
      ["c1", "kermanych-session"],
      ["c2", "house-style"],
      ["c3", "probe-beta"],
      ["c4", "kermanych-pull-request"],
      ["c5", "my-notes"],
    ];
    for (const [id, name] of reads) {
      emit({ type: "tool_execution_start", toolName: "read", toolCallId: id, args: { path: `skill://${name}` } });
      emit({
        type: "tool_execution_end", toolName: "read", toolCallId: id, isError: false,
        result: { content: [{ type: "text", text: "body" }] },
      });
    }

    const rows = sup
      .getTranscript(chat.id)
      .filter((e): e is Extract<TranscriptEntry, { kind: "tool" }> => e.kind === "tool");
    expect(rows.map((r) => [r.id, r.tool, r.status, r.stat, r.intent])).toEqual([
      ["c1", "skill", "ok", { key: "chat.toolStat.skill.library" }, "/tmp/kmq-skills-home/skills/p1/kermanych-session/SKILL.md"],
      ["c2", "skill", "ok", { key: "chat.toolStat.skill.project" }, "/tmp/kmq-skills-home/skills/p1/house-style/SKILL.md"],
      // The agent read the REPOSITORY's file, so the badge says so and the expanded row
      // points at that file — never at a Kermanych path.
      ["c3", "skill", "ok", { key: "chat.toolStat.skill.repo" }, "/tmp/proj/.claude/skills/probe-beta/SKILL.md"],
      // The owner scope, not a flattened «проєкт»: that is the scope to edit to get the
      // default back.
      [
        "c4", "skill", "ok", { key: "chat.toolStat.skill.workspaceOverride" },
        "/tmp/kmq-skills-home/skills/p1/kermanych-pull-request/SKILL.md",
      ],
      ["c5", "skill", "ok", { key: "chat.toolStat.skill.user" }, "/tmp/kmq-skills-home/skills/p1/my-notes/SKILL.md"],
    ]);
  });

  it("leaves a skill the view does not carry unlabelled rather than guessing", async () => {
    const { sup, project } = make(skillsStub(async () => ({ configPath: "/tmp/p1.config.yml", view: [] })));
    const chat = await liveChat(sup, project.id);

    emit({ type: "tool_execution_start", toolName: "read", toolCallId: "c1", args: { path: "skill://unknown-skill" } });
    emit({
      type: "tool_execution_end", toolName: "read", toolCallId: "c1", isError: false,
      result: { content: [{ type: "text", text: "body" }] },
    });

    const row = sup.getTranscript(chat.id).find((e): e is Extract<TranscriptEntry, { kind: "tool" }> => e.kind === "tool");
    expect(row).toMatchObject({ tool: "skill", status: "ok", target: "unknown-skill" });
    expect(row!.stat).toBeUndefined();
    expect(row!.intent).toBeUndefined();
  });

  it("omits the materialised path on a stale launch, keeping the repository's real one", async () => {
    const { sup, project } = make(
      skillsStub(async () => ({
        configPath: "/tmp/p1.config.yml",
        stale: true,
        view: [
          { name: "kermanych-session", description: "d", source: "default" },
          {
            name: "probe-beta",
            description: "d",
            source: "default",
            shadowedByRepo: "/tmp/proj/.claude/skills/probe-beta/SKILL.md",
          },
        ],
      })),
    );
    const chat = await liveChat(sup, project.id);

    for (const [id, name] of [["c1", "kermanych-session"], ["c2", "probe-beta"]]) {
      emit({ type: "tool_execution_start", toolName: "read", toolCallId: id, args: { path: `skill://${name}` } });
      emit({
        type: "tool_execution_end", toolName: "read", toolCallId: id, isError: false,
        result: { content: [{ type: "text", text: "body" }] },
      });
    }

    const rows = sup
      .getTranscript(chat.id)
      .filter((e): e is Extract<TranscriptEntry, { kind: "tool" }> => e.kind === "tool");
    // A degraded materialise may not have written the file, and a link to a path that is not
    // there is worse than no link. A shadowed row's repository path came from a scan that
    // found the file, so it survives.
    expect(rows.map((r) => [r.id, r.stat, r.intent])).toEqual([
      ["c1", { key: "chat.toolStat.skill.library" }, undefined],
      ["c2", { key: "chat.toolStat.skill.repo" }, "/tmp/proj/.claude/skills/probe-beta/SKILL.md"],
    ]);
  });
});

// docs/specs/2026-11-07-skill-improvement-review.md, decision 3: a resume reloads the session's own
// transcript, which still shows the texts the agent read, so improve_skill must compare against
// those and not against the library the resume materialised.
describe("what a resume hands the agent", () => {
  it("keeps the texts the session already held and adds only skills it never held", async () => {
    let library = new Map([["deploy", "old deploy"]]);
    const handed = new HandedSkills();
    const { sup, registry, project } = make(
      skillsStub(async () => ({ configPath: "/tmp/p1.config.yml", view: [], handed: library })),
      undefined,
      handed,
    );
    const chat = registry.createSession({
      projectId: project.id, name: "дослідження 1", task: "q", worktreePath: "", branch: "",
      worktree: false, kind: "chat", runtime: "omp", status: "done", ompSessionFile: "/tmp/chat.jsonl",
    });

    // Nothing is known of the session (an api restart): the resume takes what it materialised.
    await sup.resume(chat.id);
    expect(handed.get(chat.id, "deploy")?.body).toBe("old deploy");

    // The skill changes elsewhere while the child sleeps; the next wake reloads the same transcript.
    library = new Map([["deploy", "new deploy"], ["review", "review text"]]);
    alive = false;
    await sup.resume(chat.id);

    expect(started).toHaveLength(2);
    expect(handed.get(chat.id, "deploy")?.body).toBe("old deploy");
    expect(handed.get(chat.id, "review")?.body).toBe("review text");
  });
});

// The same for a fork: a discussion branch reloads its parent's transcript, so it holds what the
// parent was handed, not what the branch materialised.
describe("what a fork hands the agent", () => {
  it("copies the texts the parent held and adds only skills the parent never held", async () => {
    let library = new Map([["deploy", "old deploy"]]);
    const handed = new HandedSkills();
    const { sup, registry, project } = make(
      skillsStub(async () => ({ configPath: "/tmp/p1.config.yml", view: [], handed: library })),
      undefined,
      handed,
    );
    const parent = registry.createSession({
      projectId: project.id, name: "AAA", task: "t", worktreePath: "/tmp/wt", branch: "feature/aaa",
      kind: "agent", runtime: "omp", status: "done", ompSessionFile: "/tmp/aaa.jsonl",
    });
    await sup.resume(parent.id);
    const at = handed.get(parent.id, "deploy")!.at;

    library = new Map([["deploy", "new deploy"], ["review", "review text"]]);
    const child = await sup.branchSession(parent.id);

    expect(handed.get(child.id, "deploy")).toEqual({ at, body: "old deploy" });
    expect(handed.get(child.id, "review")?.body).toBe("review text");
    // The child's own copy: what it adds or is shown later is not the parent's.
    expect(handed.get(parent.id, "review")).toBeUndefined();
  });
});
