// Opens a folder of this machine in a desktop app for the sidebar's row menu
// (docs/specs/2026-12-12-sidebar-item-menu.md, decision 4): the editor, or the system file
// manager. The api runs on the operator's own machine, so the app opens on their screen
// whether the UI is the desktop app or a browser tab.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";

export type OpenFolderTarget = "editor" | "reveal";

type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

// The command for each target. The editor follows the same rule as a session's
// «Відкрити в редакторі» (SupervisorService.openInEditor): `$KERMANYCH_EDITOR`, else `code`.
// The file manager is the platform's own opener: `open` (Finder) on macOS, `explorer` on
// Windows, `xdg-open` (the desktop's default for a directory) everywhere else.
export function openFolderCommand(
  target: OpenFolderTarget,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string {
  if (target === "editor") return env.KERMANYCH_EDITOR || "code";
  if (platform === "darwin") return "open";
  if (platform === "win32") return "explorer";
  return "xdg-open";
}

// Resolves once the process has started, rejects with a sentence the UI can show when it
// cannot (the binary is missing): the menu item has to say why nothing opened. Detached and
// unref'd, so the editor outlives neither the request nor holds the api open.
export function openFolder(
  dir: string,
  target: OpenFolderTarget,
  deps: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; spawn?: Spawn } = {},
): Promise<void> {
  const command = openFolderCommand(target, deps.platform ?? process.platform, deps.env ?? process.env);
  const run = deps.spawn ?? nodeSpawn;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const child = run(command, [dir], { detached: true, stdio: "ignore" });
  child.once("spawn", () => {
    child.unref();
    resolve();
  });
  child.once("error", (err: NodeJS.ErrnoException) => {
    reject(
      new Error(
        err.code === "ENOENT"
          ? target === "editor"
            ? `Редактор «${command}» не знайдено. Вкажіть свій у змінній KERMANYCH_EDITOR.`
            : `Програму «${command}» не знайдено.`
          : `«${command}» не запустився: ${err.message}`,
      ),
    );
  });
  return promise;
}
