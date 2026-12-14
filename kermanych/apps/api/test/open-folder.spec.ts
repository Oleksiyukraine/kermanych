import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it } from "vitest";
import { openFolder, openFolderCommand } from "../src/supervisor/open-folder";

// A stand-in child: emits `spawn` or `error` on the next tick, as node's does.
function fakeSpawn(outcome: "spawn" | NodeJS.ErrnoException) {
  const calls: { command: string; args: readonly string[] }[] = [];
  let unrefs = 0;
  const spawn = (command: string, args: readonly string[]) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), { unref: () => void unrefs++ });
    queueMicrotask(() => (outcome === "spawn" ? child.emit("spawn") : child.emit("error", outcome)));
    return child as unknown as ChildProcess;
  };
  return { spawn, calls, unrefs: () => unrefs };
}

describe("openFolderCommand", () => {
  it("opens the editor from KERMANYCH_EDITOR, else code", () => {
    expect(openFolderCommand("editor", "darwin", { KERMANYCH_EDITOR: "cursor" })).toBe("cursor");
    expect(openFolderCommand("editor", "linux", {})).toBe("code");
  });

  it("reveals with the platform's own opener", () => {
    expect(openFolderCommand("reveal", "darwin", {})).toBe("open");
    expect(openFolderCommand("reveal", "linux", {})).toBe("xdg-open");
    expect(openFolderCommand("reveal", "win32", {})).toBe("explorer");
  });
});

describe("openFolder", () => {
  it("resolves once the app started, with the folder as its argument", async () => {
    const f = fakeSpawn("spawn");
    await openFolder("/repo", "reveal", { platform: "darwin", env: {}, spawn: f.spawn });
    expect(f.calls).toEqual([{ command: "open", args: ["/repo"] }]);
    expect(f.unrefs()).toBe(1);
  });

  it("rejects with a readable reason when the editor is missing", async () => {
    const f = fakeSpawn(Object.assign(new Error("spawn code ENOENT"), { code: "ENOENT" }));
    await expect(openFolder("/repo", "editor", { platform: "linux", env: {}, spawn: f.spawn })).rejects.toThrow(
      "Редактор «code» не знайдено. Вкажіть свій у змінній KERMANYCH_EDITOR.",
    );
  });
});
