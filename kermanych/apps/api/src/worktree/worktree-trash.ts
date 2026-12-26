// apps/api/src/worktree/worktree-trash.ts
// Where a removed worktree goes to be deleted. A tree with its `node_modules` is 50–90 thousand
// files, and unlinking them one by one takes seconds (more while other agents load the disk), which
// «Завершити» and every other removal used to wait for. A rename takes milliseconds however big the
// tree is: it moves here at once, its old path is free, and `rm` deletes it behind the operator's
// back (docs/specs/2026-12-25-slow-task-completion.md).
//
// `rm` is a process of its own, detached: the api's file threads and event loop stay free, and a
// quit in the middle does not stop it. What a crash or a reboot leaves is deleted by the next
// start's sweep (gc/startup-gc.service.ts).
//
// The api imports nothing global by default: bootstrap() installs the trash (setWorktreeTrash), so
// specs delete their trees in place and never touch the operator's home.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function worktreeTrashRoot(): string {
  return join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "trash");
}

export class WorktreeTrash {
  constructor(private readonly root: string = worktreeTrashRoot()) {}

  // Moves `dir` here and starts deleting it. False when it could not be moved — a repository on
  // another volume (EXDEV), a tree already gone — and the caller deletes it where it is.
  async take(dir: string): Promise<boolean> {
    const to = join(this.root, randomUUID());
    try {
      await mkdir(this.root, { recursive: true });
      await rename(dir, to);
    } catch {
      return false;
    }
    this.erase([to]);
    return true;
  }

  // Starts deleting what earlier runs left here; the caller does not wait for it.
  async sweep(): Promise<void> {
    const names = await readdir(this.root).catch(() => []);
    if (names.length) this.erase(names.map((n) => join(this.root, n)));
  }

  private erase(paths: string[]): void {
    const child = spawn("rm", ["-rf", ...paths], { stdio: "ignore", detached: true });
    child.on("error", (err) => console.warn(`[worktree] could not empty the trash: ${err.message}`));
    child.on("exit", (code) => {
      if (code) console.warn(`[worktree] ${paths.join(", ")} not fully deleted, the next start tries again`);
    });
    child.unref();
  }
}

let current: WorktreeTrash | undefined;

export function setWorktreeTrash(trash: WorktreeTrash | undefined): void {
  current = trash;
}

export function worktreeTrash(): WorktreeTrash | undefined {
  return current;
}
