// apps/api/test/finish.spec.ts
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RegistryService } from "../src/registry/registry.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";
import { WorktreeService } from "../src/worktree/worktree.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import type { ModelsService } from "../src/models/models.service";
import { PreviewService } from "../src/preview/preview.service";
import { fakeDevice } from "./fake-device";
import { Subject } from "rxjs";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

// A merge that is EXPECTED to conflict: git exits non-zero and leaves the markers in place,
// which is exactly the mid-merge tree finish must refuse to retire.
const conflictingMerge = (cwd: string, ref: string): void => {
  try {
    git(cwd, "merge", ref);
  } catch {
    /* conflict is the point */
  }
};

const wt = new WorktreeService();
let repo: string;
let reg: RegistryService;
let sup: SupervisorService;
let trash: string[];

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kmq-finish-"));
  trash = [repo];
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: repo });
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  reg = new RegistryService(":memory:");
  sup = new SupervisorService(reg, wt, offlineAuth(), stubSkills());
});
afterEach(() => {
  for (const d of trash) rmSync(d, { recursive: true, force: true });
});

// Seed a project + session with a real worktree branched off `dev`; `mutate` runs work
// inside the worktree before the session row is created.
async function seed(mutate: (wtDir: string) => void): Promise<{ id: string; wtDir: string }> {
  const g = reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  const parent = mkdtempSync(join(tmpdir(), "kmq-finish-wt-"));
  trash.push(parent);
  const wtDir = join(parent, "wt"); // non-existing path — `git worktree add` creates it
  await wt.addWorktree(repo, wtDir, "kermanych/s1");
  mutate(wtDir);
  const s = reg.createSession({ projectId: g.id, name: "task one", task: "t", worktreePath: wtDir, branch: "kermanych/s1" });
  return { id: s.id, wtDir };
}

// Finish retires the session; it never merges. Code reaches the base branch through a pull
// request, so the branch must survive the worktree it was worked in.
test("retires the worktree, keeps the branch, and leaves the base untouched", async () => {
  const { id, wtDir } = await seed((d) => {
    writeFileSync(join(d, "feature.txt"), "hi\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "feature");
  });

  const res = await sup.finishSession(id);

  expect(res).toEqual({ finished: true, branch: "kermanych/s1" });
  expect(existsSync(wtDir)).toBe(false); // worktree retired
  expect(existsSync(join(repo, "feature.txt"))).toBe(false); // nothing landed on dev
  expect(git(repo, "log", "--oneline", "dev").trim()).not.toMatch(/feature/); // no merge commit either
  expect(git(repo, "branch", "--list", "kermanych/s1").trim()).not.toBe(""); // branch kept for its PR
  expect(git(repo, "show", "kermanych/s1:feature.txt").trim()).toBe("hi"); // with the work on it
  const s = reg.listSessions().find((x) => x.id === id)!;
  expect(s.status).toBe("merged");
  expect(s.worktreePath).toBe("");
});

// docs/specs/2026-11-03-session-browser-preview.md, decision 7: finishing stops the live preview
// and deletes its PREVIEW_DIR, while the worktree it runs in still exists.
test("stops the session's preview before the worktree is retired", async () => {
  const { id, wtDir } = await seed(() => {});
  let worktreeAtRetire: boolean | undefined;
  const preview = {
    changes$: new Subject(),
    retire: vi.fn(async () => {
      worktreeAtRetire = existsSync(wtDir);
    }),
  };
  const withPreview = new SupervisorService(reg, wt, offlineAuth(), stubSkills(), undefined as unknown as ModelsService, undefined, undefined, undefined, undefined, undefined, undefined, undefined, preview as unknown as PreviewService);
  await withPreview.finishSession(id);
  expect(preview.retire).toHaveBeenCalledWith(id);
  expect(worktreeAtRetire).toBe(true);
  expect(existsSync(wtDir)).toBe(false);
});

// docs/specs/2026-11-03-mobile-device-preview.md, decisions 4 and 11: finishing deletes the
// session's device clone, made by an earlier api run (nothing runs in this one), before the
// worktree goes.
test("deletes the session's device clone through the preview, with no preview running", async () => {
  const { id, wtDir } = await seed(() => {});
  reg.patchProject("p1", { platform: "mobile" });
  const fake = fakeDevice();
  let worktreeAtRemove: boolean | undefined;
  fake.device.remove.mockImplementation(async () => {
    worktreeAtRemove = existsSync(wtDir);
  });
  const preview = new PreviewService(reg, fake.device);
  preview.opts.root = mkdtempSync(join(tmpdir(), "kmq-finish-preview-"));
  trash.push(preview.opts.root);
  const withPreview = new SupervisorService(reg, wt, offlineAuth(), stubSkills(), undefined as unknown as ModelsService, undefined, undefined, undefined, undefined, undefined, undefined, undefined, preview);
  await withPreview.finishSession(id);
  expect(fake.device.remove).toHaveBeenCalledWith(id);
  expect(fake.device.shutdown).not.toHaveBeenCalled();
  expect(worktreeAtRemove).toBe(true);
});

// Removing a tree with its dependencies takes long, and the row says `merged` only once it is
// gone. A wake or a message in that window used to start a fresh child in the tree being deleted,
// and the wake's settle put the row back on `in_review` with no worktree — a session «Завершити»
// could no longer finish. While finishing, both are refused.
test("refuses a wake or a message while the session is being finished", async () => {
  const { id, wtDir } = await seed(() => {});
  reg.updateSession(id, { status: "in_review" });
  const inWindow: Promise<string>[] = [];
  const preview = {
    changes$: new Subject(),
    retire: vi.fn(async () => {
      const calls: Promise<unknown>[] = [withPreview.resume(id), withPreview.sendMessage(id, "ще одне", "prompt")];
      inWindow.push(...calls.map((p) => p.then(() => "ran", (e: Error) => e.message)));
    }),
  };
  const withPreview = new SupervisorService(reg, wt, offlineAuth(), stubSkills(), undefined as unknown as ModelsService, undefined, undefined, undefined, undefined, undefined, undefined, undefined, preview as unknown as PreviewService);
  await withPreview.finishSession(id);
  const results = await Promise.all(inWindow);
  expect(results).toHaveLength(2);
  for (const r of results) expect(r).toMatch(/being finished/);
  const s = reg.listSessions().find((x) => x.id === id)!;
  expect(s.status).toBe("merged");
  expect(s.worktreePath).toBe("");
  expect(existsSync(wtDir)).toBe(false);
});

// A row an earlier build left stranded that way finishes: nothing to commit or remove, the rest
// of the retirement runs. A second finish is refused, the row is history.
test("finishes a worktree session whose tree is already gone", async () => {
  const g = reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  git(repo, "branch", "kermanych/s1");
  const s = reg.createSession({ projectId: g.id, name: "task one", task: "t", worktreePath: "", branch: "kermanych/s1" });
  reg.updateSession(s.id, { status: "in_review" });

  await expect(sup.finishSession(s.id)).resolves.toEqual({ finished: true, branch: "kermanych/s1" });
  const row = reg.listSessions().find((x) => x.id === s.id)!;
  expect(row.status).toBe("merged");
  expect(git(repo, "branch", "--list", "kermanych/s1").trim()).not.toBe("");
  await expect(sup.finishSession(s.id)).rejects.toThrow(/already finished/);
});

test("auto-commits uncommitted worktree work onto the branch before retiring it", async () => {
  const { id } = await seed((d) => {
    writeFileSync(join(d, "dirty.txt"), "uncommitted\n"); // never committed
  });

  expect(await sup.finishSession(id)).toEqual({ finished: true, branch: "kermanych/s1" });

  expect(git(repo, "show", "kermanych/s1:dirty.txt").trim()).toBe("uncommitted");
  // The full message: a subject, a blank line, and the trailer every Kermanych commit carries.
  expect(git(repo, "log", "-1", "--format=%B", "kermanych/s1").trim()).toBe(
    "session work: task one\n\nCo-Authored-By: Kermanych <327010303+kermanychsupport-ai@users.noreply.github.com>",
  );
  expect(existsSync(join(repo, "dirty.txt"))).toBe(false); // dev never saw it
});

test("refuses a worktree left mid-merge: retiring it would strand the resolution", async () => {
  const { id, wtDir } = await seed((d) => {
    writeFileSync(join(d, "file.txt"), "session\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "session edit");
  });
  // `dev` diverges on the same file and the agent folds it in → markers in the worktree.
  writeFileSync(join(repo, "file.txt"), "main\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main edit");
  conflictingMerge(wtDir, "dev");

  await expect(sup.finishSession(id)).rejects.toThrow(/unresolved merge conflicts/i);

  expect(existsSync(wtDir)).toBe(true); // worktree left alone
  expect(reg.listSessions().find((x) => x.id === id)!.worktreePath).toBe(wtDir);
  expect((await sup.finishInfo(id)).conflicts).toEqual(["file.txt"]); // the modal lists them
});

test("once the conflict is resolved, finish retires the worktree", async () => {
  const { id, wtDir } = await seed((d) => {
    writeFileSync(join(d, "file.txt"), "session\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "session edit");
  });
  writeFileSync(join(repo, "file.txt"), "main\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main edit");
  conflictingMerge(wtDir, "dev");

  // Resolve in the worktree (as the agent or the operator would) and complete the merge.
  writeFileSync(join(wtDir, "file.txt"), "resolved\n");
  git(wtDir, "add", "-A");
  git(wtDir, "commit", "--no-edit");

  expect(await sup.finishSession(id)).toEqual({ finished: true, branch: "kermanych/s1" });
  expect(existsSync(wtDir)).toBe(false);
  expect(git(repo, "show", "kermanych/s1:file.txt").trim()).toBe("resolved"); // resolution kept on the branch
  expect(git(repo, "show", "dev:file.txt").trim()).toBe("main"); // dev untouched
});

test("finishInfo reports target branch, ahead count, and dirty flag", async () => {
  const { id } = await seed((d) => {
    writeFileSync(join(d, "a.txt"), "1\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "c1");
    writeFileSync(join(d, "b.txt"), "2\n"); // uncommitted
  });

  expect(await sup.finishInfo(id)).toMatchObject({
    branch: "kermanych/s1",
    target: "dev",
    ahead: 1,
    dirty: true,
  });
});

// The modal names the base the PR will target, which is the branch the session forked from —
// not whatever the developer's own checkout happens to sit on while the agent works.
test("finishInfo targets the session's base branch, not the project repo's current branch", async () => {
  const g = reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  const parent = mkdtempSync(join(tmpdir(), "kmq-finish-base-"));
  trash.push(parent);
  const wtDir = join(parent, "wt");
  await wt.addWorktree(repo, wtDir, "kermanych/s2", "dev");
  writeFileSync(join(wtDir, "a.txt"), "1\n");
  git(wtDir, "add", "-A");
  git(wtDir, "commit", "-q", "-m", "c1");
  const s = reg.createSession({
    projectId: g.id, name: "task two", task: "t", worktreePath: wtDir, branch: "kermanych/s2", baseBranch: "dev",
  });
  git(repo, "checkout", "-q", "-b", "somewhere-else"); // the operator wandered off

  expect(await sup.finishInfo(s.id)).toMatchObject({ target: "dev", ahead: 1 });
});

// The Зміни tab renders `files`, and an agent is normally mid-flight: it has committed
// nothing yet, or only part of its work. All three shapes of work must be listed.
test("finishInfo lists committed, uncommitted and untracked work as changed files", async () => {
  const { id } = await seed((d) => {
    writeFileSync(join(d, "a.txt"), "1\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "c1"); // committed
    writeFileSync(join(d, "file.txt"), "base\nextra\n"); // tracked, edited, not committed
    writeFileSync(join(d, "b.txt"), "2\n3\n"); // brand new, never added
  });

  const { files } = await sup.finishInfo(id);

  expect([...files].sort((x, y) => x.path.localeCompare(y.path))).toEqual([
    { path: "a.txt", added: 1, removed: 0 },
    { path: "b.txt", added: 2, removed: 0 },
    { path: "file.txt", added: 1, removed: 0 },
  ]);
});

// In-place: the session branch lives in the project repo itself (no worktree).
async function seedInPlace(mutate: () => void): Promise<{ id: string }> {
  const g = reg.upsertProject({ id: "p1", name: "g", localRepoPath: repo });
  await wt.createBranchHere(repo, "feature/s1"); // repo now checked out on the session branch
  mutate();
  const s = reg.createSession({
    projectId: g.id, name: "task one", task: "t",
    worktreePath: "", branch: "feature/s1", worktree: false, baseBranch: "dev",
  });
  return { id: s.id };
}

test("in-place: finishSession restores the base branch and keeps the session branch", async () => {
  const { id } = await seedInPlace(() => {
    writeFileSync(join(repo, "feature.txt"), "hi\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "feature");
  });

  const res = await sup.finishSession(id);

  expect(res).toEqual({ finished: true, branch: "feature/s1" });
  expect(git(repo, "branch", "--show-current").trim()).toBe("dev"); // repo handed back
  expect(existsSync(join(repo, "feature.txt"))).toBe(false); // nothing merged into dev
  expect(git(repo, "branch", "--list", "feature/s1").trim()).not.toBe(""); // branch kept for its PR
  expect(git(repo, "show", "feature/s1:feature.txt").trim()).toBe("hi");
  expect(reg.listSessions().find((x) => x.id === id)!.status).toBe("merged");
});

test("in-place: refuses while the branch is mid-merge with conflicts", async () => {
  const { id } = await seedInPlace(() => {
    writeFileSync(join(repo, "file.txt"), "session\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "session edit");
  });
  // Diverge base on the same file, then fold it into the session branch.
  git(repo, "checkout", "-q", "dev");
  writeFileSync(join(repo, "file.txt"), "main\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main edit");
  git(repo, "checkout", "-q", "feature/s1");
  conflictingMerge(repo, "dev");

  await expect(sup.finishSession(id)).rejects.toThrow(/unresolved merge conflicts/i);
  expect(git(repo, "branch", "--show-current").trim()).toBe("feature/s1"); // still on the branch

  // Resolve on the branch + complete the merge, then finish goes through.
  writeFileSync(join(repo, "file.txt"), "resolved\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--no-edit");

  expect(await sup.finishSession(id)).toEqual({ finished: true, branch: "feature/s1" });
  expect(git(repo, "branch", "--show-current").trim()).toBe("dev");
  expect(git(repo, "show", "feature/s1:file.txt").trim()).toBe("resolved");
  expect(git(repo, "show", "dev:file.txt").trim()).toBe("main");
});

test("in-place: finishInfo reports base as target, ahead, dirty", async () => {
  const { id } = await seedInPlace(() => {
    writeFileSync(join(repo, "a.txt"), "1\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "c1");
    writeFileSync(join(repo, "b.txt"), "2\n"); // uncommitted
  });

  expect(await sup.finishInfo(id)).toMatchObject({
    branch: "feature/s1", target: "dev", ahead: 1, dirty: true,
  });
});

test("in-place: deleteSession restores base and removes the branch", async () => {
  const { id } = await seedInPlace(() => {
    writeFileSync(join(repo, "x.txt"), "1\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "x");
  });

  await sup.deleteSession(id);

  expect(git(repo, "branch", "--show-current").trim()).toBe("dev");
  expect(git(repo, "branch", "--list", "feature/s1").trim()).toBe("");
  expect(reg.listSessions().find((x) => x.id === id)).toBeUndefined();
});
