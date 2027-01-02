// apps/api/test/skill-config-symlink.spec.ts
// Kermanych itself puts a repository's SKILL.md and `.kermanych/*.json` into an agent's prompt, so a
// committed symlink out of the repository must not bring another file of the machine along
// (docs/specs/2027-01-02-skill-and-config-symlink-escape.md). Real git repository, real services.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AiSkill } from "@kermanych/cloud";
import { PreviewService } from "../src/preview/preview.service";
import type { RegistryService } from "../src/registry/registry.service";
import { SkillsService } from "../src/skills/skills.service";
import { readProjectSetupFiles, readWorktreeConfig } from "../src/worktree/worktree-config";

const SECRET = "OUTSIDE_SECRET=1";
const SCOPE = { projectId: "p1" };
const PREVIEW = { setup: "npm ci", services: [{ name: "web", command: "npm run dev", open: true }] };

let root: string;
let repo: string;
let svc: SkillsService;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const link = (target: string, path: string) => {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
};
const skill = (body: string) => `---\nname: task-spec\ndescription: d\n---\n${body}\n`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kermanych-skill-link-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  write(join(root, "outside.txt"), SECRET);
  write(join(root, "shared", "task-spec", "SKILL.md"), skill(SECRET));
  svc = new SkillsService({ cloudClient: () => ({}) } as never);
  // The library has a skill of the same name: its text must not take the place of the refused one.
  svc.readSkills = async () => [{ owner: { scope: "project", id: "p1" }, id: "x", name: "task-spec", description: "d", body: "LIBRARY BODY", enabled: true, updatedAt: "t" } as AiSkill];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a repository's skill", () => {
  const refused = { block: "", view: [], missing: ["task-spec"], outside: ["task-spec"] };

  test("a SKILL.md that is a link out of the repository is missing, with no library text instead", async () => {
    link("../../../../outside.txt", join(repo, ".claude/skills/task-spec/SKILL.md"));
    expect(await svc.assignedForNames(SCOPE, ["task-spec"], repo)).toEqual(refused);
  });

  test("so is one in a linked skill folder, and in a linked folder of skills", async () => {
    link("../../../shared/task-spec", join(repo, ".claude/skills/task-spec"));
    expect(await svc.assignedForNames(SCOPE, ["task-spec"], repo)).toEqual(refused);
    rmSync(join(repo, ".claude"), { recursive: true });
    link("../../shared", join(repo, ".claude/skills"));
    expect(await svc.assignedForNames(SCOPE, ["task-spec"], repo)).toEqual(refused);
  });

  test("a link that stays in the repository is read, also when the checkout is reached by a link", async () => {
    write(join(repo, "tools/skills/task-spec/SKILL.md"), skill("REPO BODY"));
    link("../../tools/skills/task-spec", join(repo, ".claude/skills/task-spec"));
    link("../../../tools/skills/task-spec/SKILL.md", join(repo, ".omp/skills/by-file/SKILL.md"));
    link("repo", join(root, "alias"));
    for (const cwd of [repo, join(root, "alias")]) {
      const got = await svc.assignedForNames(SCOPE, ["task-spec", "by-file"], cwd);
      expect(got.missing).toEqual([]);
      expect(got.outside).toBeUndefined();
      expect(got.block.match(/REPO BODY/g)).toHaveLength(2);
      expect(got.block).not.toContain("LIBRARY BODY");
    }
  });

  test("a link from one repository of a session into another is out of its own", async () => {
    const other = join(root, "other");
    write(join(other, "task-spec.md"), skill("OTHER BODY"));
    write(join(other, ".claude/skills/own/SKILL.md"), skill("OWN BODY"));
    link("../../../../other/task-spec.md", join(repo, ".claude/skills/task-spec/SKILL.md"));
    const got = await svc.assignedForNames({ ...SCOPE, otherProjectIds: ["p2"], repoDirs: [repo, other] }, ["task-spec", "own"], root);
    expect(got).toMatchObject({ missing: ["task-spec"], outside: ["task-spec"] });
    expect(got.block).toContain("OWN BODY");
    expect(got.block).not.toContain("OTHER BODY");
  });

  test("the settings mark it, and only it", async () => {
    link("../../../../outside.txt", join(repo, ".claude/skills/task-spec/SKILL.md"));
    write(join(repo, ".claude/skills/plain/SKILL.md"), skill("PLAIN"));
    const { repo: found } = await svc.view("p1", repo);
    expect(found["task-spec"]?.outside).toBe(true);
    expect(found.plain).toEqual({ path: join(repo, ".claude/skills/plain/SKILL.md"), description: "d" });
  });
});

describe("the repository's .kermanych files", () => {
  const worktreeJson = () => join(repo, ".kermanych/worktree.json");
  const previewJson = () => join(repo, ".kermanych/preview.json");

  test("links out of the repository are absent for the setup card's prompt", async () => {
    write(join(root, "worktree.json"), SECRET);
    write(join(root, "preview.json"), JSON.stringify(PREVIEW));
    link("../../worktree.json", worktreeJson());
    link("../../preview.json", previewJson());
    expect(await readProjectSetupFiles(repo)).toEqual({});
  });

  test("ordinary files and links inside the repository are read", async () => {
    const text = '{ "setup": "npm ci" }';
    write(worktreeJson(), text);
    write(previewJson(), JSON.stringify(PREVIEW));
    expect(await readProjectSetupFiles(repo)).toEqual({ text, previewSetup: "npm ci" });
    rmSync(worktreeJson());
    write(join(repo, "config/worktree.json"), text);
    link("../config/worktree.json", worktreeJson());
    expect((await readProjectSetupFiles(repo)).text).toBe(text);
  });

  // The error goes into the prompt of «Налаштувати» / «Доручити агенту» and of a failed setup, and
  // JSON.parse quotes the text it could not read.
  test("the error of an invalid one that leads outside does not quote the file", async () => {
    link("../../outside.txt", worktreeJson());
    link("../../outside.txt", previewJson());
    const row = { id: "s1", projectId: "p1", kind: "agent", worktree: true, worktreePath: repo };
    const registry = { listSessions: () => [row], getSession: () => row, listProjects: () => [{ id: "p1", localRepoPath: repo }], listTestingCopies: () => [], getTestingCopy: () => undefined };
    const preview = new PreviewService(registry as unknown as RegistryService, { exits$: new Subject() } as never);
    for (const status of [(await readWorktreeConfig(repo)).status, preview.info("s1").config]) {
      expect(status).toMatchObject({ kind: "invalid", error: expect.stringContaining("symlink out of the repository") });
      expect(JSON.stringify(status)).not.toContain("OUTSIDE");
    }
    // An ordinary file's error still says what is wrong.
    rmSync(worktreeJson());
    write(worktreeJson(), "{ nope");
    expect((await readWorktreeConfig(repo)).status).toMatchObject({ kind: "invalid", error: expect.stringContaining("not valid JSON") });
  });
});
