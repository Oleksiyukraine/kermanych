// Opening a settled session reads its log from omp's own session file and starts no omp
// (docs/specs/2026-12-17-performance-16gb.md, decision 2). The file is a tree: the log follows
// omp's current branch, not every line.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorktreeService } from "../src/worktree/worktree.service";

let spawned = 0;
vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    constructor() {
      spawned++;
    }
  }
  return { RpcSession: FakeRpc };
});

import { SupervisorService } from "../src/supervisor/supervisor.service";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

let dir: string;
beforeEach(() => {
  spawned = 0;
  dir = mkdtempSync(join(tmpdir(), "kermanych-dormant-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (o: Record<string, unknown>) => JSON.stringify(o);
const text = (role: string, t: string, at: number) => ({ role, content: [{ type: "text", text: t }], timestamp: at });

describe("the log of a settled managed session", () => {
  it("comes from its session file along omp's current branch, and spawns nothing", async () => {
    const file = join(dir, "s.jsonl");
    writeFileSync(
      file,
      [
        line({ type: "session", version: 3, id: "sess", cwd: "/tmp/wt" }),
        line({ type: "message", id: "a", parentId: null, message: text("user", "Додай експорт", 1) }),
        // A retry branched off the question: the first answer is no longer on the conversation.
        line({ type: "message", id: "b", parentId: "a", message: text("assistant", "покинута відповідь", 2) }),
        line({ type: "message", id: "c", parentId: "a", message: text("assistant", "Готово", 3) }),
        // A side entry hung off the leaf, which stays where it was.
        line({ type: "model_usage", id: "u", parentId: "c", activeLeafId: "c" }),
        "",
      ].join("\n"),
    );
    const registry = new RegistryService(":memory:");
    const sup = new SupervisorService(registry, { currentBranch: vi.fn() } as unknown as WorktreeService, offlineAuth(), stubSkills());
    registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const s = registry.createSession({ projectId: "p1", name: "A", task: "t", worktreePath: "/tmp/wt", branch: "feature/a" });
    registry.updateSession(s.id, { ompSessionFile: file, status: "done" });

    const log = await sup.sessionTranscript(s.id);

    expect(log.map((e) => (e.kind === "user_text" || e.kind === "assistant_text" ? `${e.kind}:${e.text}` : e.kind))).toEqual([
      "user_text:Додай експорт",
      "assistant_text:Готово",
    ]);
    expect(spawned).toBe(0);
  });

  // docs/specs/2026-12-22-agent-team-workflow.md, decision 26: «Відкрити сесію Ревізора».
  it("a finished review still shows its conversation, while a finished agent keeps the notice about its worktree", async () => {
    const file = join(dir, "r.jsonl");
    writeFileSync(
      file,
      [
        line({ type: "session", version: 3, id: "sess", cwd: "/tmp/wt" }),
        line({ type: "message", id: "a", parentId: null, message: text("user", "Перевір зміни", 1) }),
        line({ type: "message", id: "b", parentId: "a", message: text("assistant", "Знайшов блокер", 2) }),
        "",
      ].join("\n"),
    );
    const registry = new RegistryService(":memory:");
    const sup = new SupervisorService(registry, { currentBranch: vi.fn() } as unknown as WorktreeService, offlineAuth(), stubSkills());
    registry.upsertProject({ id: "p1", name: "g", localRepoPath: "/tmp/proj" });
    const agent = registry.createSession({ projectId: "p1", name: "A", task: "t", worktreePath: "/tmp/wt", branch: "feature/a" });
    registry.updateSession(agent.id, { ompSessionFile: file, status: "merged" });
    const review = registry.createSession({ projectId: "p1", name: "ревізія: A", task: "t", worktreePath: "", branch: "", worktree: false, kind: "review", parentSessionId: agent.id });
    registry.updateSession(review.id, { ompSessionFile: file, status: "merged" });

    expect((await sup.sessionTranscript(review.id)).map((e) => e.kind)).toEqual(["user_text", "assistant_text"]);
    expect(await sup.sessionTranscript(agent.id)).toMatchObject([{ kind: "notice", code: "session_dormant_merged" }]);
    expect(spawned).toBe(0);
  });
});
