// apps/api/src/runtime/static-overlay.ts
// An omp `--config` overlay whose text never varies (the «Посіпака» no-ask one, the secrets one):
// written once per process under `~/.kermanych/<folder>` and shared by every child, beside the
// skills and resources overlays, under the same test override (KERMANYCH_SKILLS_HOME).
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Path → the write in flight or done. Keyed by path because a spec may move the home between runs.
const written = new Map<string, Promise<string | undefined>>();

// The overlay's path, or undefined when it could not be written. Never throws: the child then
// starts without it, which every caller must be able to live with.
export function staticOverlay(folder: string, file: string, text: string): Promise<string | undefined> {
  const dir = join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), folder);
  const path = join(dir, file);
  let p = written.get(path);
  if (!p) {
    p = mkdir(dir, { recursive: true })
      .then(() => writeFile(path, text, "utf8"))
      .then(
        () => path,
        (err: unknown) => {
          console.warn(`[overlay] ${path} was not written: ${(err as Error).message}`);
          // Forgotten, so the next spawn tries again.
          written.delete(path);
          return undefined;
        },
      );
    written.set(path, p);
  }
  return p;
}
