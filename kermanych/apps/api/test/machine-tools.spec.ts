// Which of the tools Kermanych runs are on PATH (docs/specs/2026-12-31-first-run-diagnostics.md).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolInstall, type MachineTool, type ToolStatus } from "@kermanych/core";
import { MachineToolsService } from "../src/runtime/machine-tools.service";
import { setPathRefresh } from "../src/runtime/path-refresh";

let dir: string;
const PATH = process.env.PATH;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-tools-"));
  process.env.PATH = dir;
});
afterEach(() => {
  process.env.PATH = PATH;
  setPathRefresh(undefined);
  rmSync(dir, { recursive: true, force: true });
});

function install(tool: string, version: string, into = dir): string {
  const file = join(into, tool);
  writeFileSync(file, `#!/bin/sh\necho "${version}"\n`);
  chmodSync(file, 0o755);
  return file;
}
const of = (list: ToolStatus[], tool: MachineTool) => list.find((t) => t.tool === tool);

describe("MachineToolsService", () => {
  it("tells the tools on PATH, with their versions, from the missing ones, with the command", async () => {
    install("git", "git version 2.54.0 (Apple Git-157)");
    install("omp", "omp/19.9.0");
    install("claude", "2.1.285 (Claude Code)");
    expect(await new MachineToolsService().list()).toEqual([
      { tool: "git", found: true, version: "2.54.0" },
      { tool: "omp", found: true, version: "19.9.0" },
      { tool: "claude", found: true, version: "2.1.285" },
      { tool: "codex", found: false, install: toolInstall("codex") },
    ]);
  });

  it("does not take a folder or a file without the execute bit for a tool", async () => {
    mkdirSync(join(dir, "omp"));
    writeFileSync(join(dir, "claude"), "");
    const list = await new MachineToolsService().list();
    expect(of(list, "omp")?.found).toBe(false);
    expect(of(list, "claude")?.found).toBe(false);
  });

  it("keeps a tool whose version command fails", async () => {
    writeFileSync(join(dir, "omp"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(dir, "omp"), 0o755);
    expect(of(await new MachineToolsService().list(), "omp")).toEqual({ tool: "omp", found: true });
  });

  it("asks for a version again only once the file changed", async () => {
    const file = install("omp", "omp/19.9.0");
    const svc = new MachineToolsService();
    const run = vi.spyOn(svc, "run");
    await svc.list();
    await svc.list();
    expect(run).toHaveBeenCalledTimes(1);
    install("omp", "omp/20.0.0");
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    expect(of(await svc.list(), "omp")).toEqual({ tool: "omp", found: true, version: "20.0.0" });
  });

  // `/usr/bin/git` exists on every Mac; without the Command Line Tools it only opens a dialog.
  it.each([
    ["counts Apple's git as missing without the Command Line Tools, and never runs it", undefined, false],
    ["counts Apple's git as found with them", "/Library/Developer/CommandLineTools\n", true],
  ])("%s", async (_name, developerDir, found) => {
    process.env.PATH = "/usr/bin";
    const svc = new MachineToolsService();
    svc.platform = "darwin";
    const ran: string[] = [];
    svc.run = async (file) => {
      ran.push(file);
      return file.endsWith("xcode-select") ? developerDir : "git version 2.54.0";
    };
    expect(of(await svc.list(), "git")?.found).toBe(found);
    expect(ran.includes("/usr/bin/git")).toBe(found);
  });

  it("finds a tool installed into a folder the shell has just added to PATH, on a fresh check only", async () => {
    const added = join(dir, "bin");
    mkdirSync(added);
    install("omp", "omp/19.9.0", added);
    const refresh = vi.fn(async () => {
      process.env.PATH = `${dir}:${added}`;
    });
    setPathRefresh(refresh);
    const svc = new MachineToolsService();
    expect(of(await svc.list(), "omp")?.found).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(of(await svc.list(true), "omp")).toEqual({ tool: "omp", found: true, version: "19.9.0" });
  });

  it("names the package manager's git on Linux", async () => {
    const svc = new MachineToolsService();
    svc.platform = "linux";
    expect(of(await svc.list(), "git")).toMatchObject({ found: false, install: { command: "sudo apt-get install git" } });
  });
});
