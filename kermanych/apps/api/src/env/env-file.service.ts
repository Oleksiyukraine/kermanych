// apps/api/src/env/env-file.service.ts
import { Injectable } from "@nestjs/common";
import { existsSync } from "node:fs";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import type { EnvFileView } from "@kermanych/core";
import { WorktreeService } from "../worktree/worktree.service";
import { excludeFromGit } from "../git/git-exclude";
import { parseEnv, applyEnvEdits } from "./env-text";

@Injectable()
export class EnvFileService {
  constructor(private worktree: WorktreeService) {}

  // Resolve `<repoPath>/<file>` and refuse anything that escapes repoPath.
  private target(repoPath: string, file: string): string {
    const base = resolve(repoPath);
    const target = resolve(repoPath, file);
    if (!target.startsWith(base + sep)) throw new Error(`path escapes project directory: ${file}`);
    return target;
  }

  async read(repoPath: string, file = ".env"): Promise<EnvFileView> {
    const target = this.target(repoPath, file);
    const text = existsSync(target) ? await readFile(target, "utf8") : "";
    const ignored = await this.worktree.isIgnored(repoPath, file);
    return { entries: parseEnv(text), ignored };
  }

  async write(
    repoPath: string,
    file = ".env",
    edits: { set?: Record<string, string>; remove?: string[] },
  ): Promise<EnvFileView> {
    const target = this.target(repoPath, file);
    // A file that is about to hold GIT_TOKEN must not reach the agent's first commit
    // (docs/specs/2026-11-18-first-run-and-project-wizard.md, decision 4).
    if (edits.set && Object.hasOwn(edits.set, "GIT_TOKEN")) await excludeFromGit(repoPath, target);
    const current = existsSync(target) ? await readFile(target, "utf8") : "";
    const next = applyEnvEdits(current, edits);
    const tmp = `${target}.kmq-${process.pid}-${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, next, { mode: 0o600 });
      await rename(tmp, target); // atomic on the same filesystem
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return this.read(repoPath, file);
  }
}
