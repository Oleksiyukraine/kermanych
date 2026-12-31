// Where a bare command name resolves: the first folder of `PATH` that holds it as an executable
// file, the way `spawn` looks it up. Not for Windows, where `PATHEXT` takes part.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findInPath(name: string, path = process.env.PATH ?? ""): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (dir !== "" && executable(join(dir, name))) return join(dir, name);
  }
  return undefined;
}
