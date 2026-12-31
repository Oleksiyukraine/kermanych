// apps/api/src/runtime/machine-tools.service.ts
// Which of the tools Kermanych runs are on this machine (docs/specs/2026-12-31-first-run-diagnostics.md).
// A PATH lookup, not a spawn: the UI asks every few minutes. Whether omp also WORKS — answers and
// is signed in — is RuntimeCheckService's question.
import { Injectable } from "@nestjs/common";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { MACHINE_TOOLS, toolInstall, type MachineTool, type ToolStatus } from "@kermanych/core";
import { findInPath } from "./find-executable";
import { refreshPath } from "./path-refresh";

const RUN_TIMEOUT_MS = 5_000;
// macOS ships `/usr/bin/git` as a stub that runs the Command Line Tools' git. Without them it
// fails, and it opens the system's install dialog, so it must not even be asked for its version.
const APPLE_GIT = "/usr/bin/git";

@Injectable()
export class MachineToolsService {
  // Seams for the tests.
  platform: NodeJS.Platform = process.platform;
  /** The command's stdout, or undefined when it failed. */
  run: (file: string, args: string[]) => Promise<string | undefined> = run;

  // A version is asked for once per installed file: an update replaces the file.
  private versions = new Map<string, { mtimeMs: number; version: string }>();

  /** `fresh`: the operator has just installed something, so a missing tool is looked for on a re-read PATH. */
  async list(fresh = false): Promise<ToolStatus[]> {
    let files = await this.locate();
    if (fresh && files.some(([, file]) => !file)) {
      await refreshPath();
      files = await this.locate();
    }
    return Promise.all(
      files.map(async ([tool, file]): Promise<ToolStatus> => {
        if (!file) return { tool, found: false, install: toolInstall(tool, this.platform) };
        const version = await this.version(file);
        return { tool, found: true, ...(version ? { version } : {}) };
      }),
    );
  }

  private locate(): Promise<[MachineTool, string | undefined][]> {
    return Promise.all(
      MACHINE_TOOLS.map(async (tool): Promise<[MachineTool, string | undefined]> => {
        const file = findInPath(tool);
        const stub = file === APPLE_GIT && this.platform === "darwin";
        if (stub && (await this.run("/usr/bin/xcode-select", ["-p"])) === undefined) return [tool, undefined];
        return [tool, file];
      }),
    );
  }

  // `omp/19.9.0`, `2.1.285 (Claude Code)`, `git version 2.54.0`, `codex-cli 0.177.4`.
  private async version(file: string): Promise<string | undefined> {
    const mtimeMs = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const known = this.versions.get(file);
    if (known?.mtimeMs === mtimeMs) return known.version;
    const version = /\d+(?:\.\d+)+/.exec((await this.run(file, ["--version"])) ?? "")?.[0];
    if (version) this.versions.set(file, { mtimeMs, version });
    return version;
  }
}

function run(file: string, args: string[]): Promise<string | undefined> {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  const child = execFile(file, args, { timeout: RUN_TIMEOUT_MS, killSignal: "SIGKILL", encoding: "utf8" }, (err, stdout) => resolve(err ? undefined : stdout));
  child.stdin?.end();
  return promise;
}
