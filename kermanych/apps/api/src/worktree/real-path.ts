// apps/api/src/worktree/real-path.ts
// A repository's file Kermanych itself puts into a prompt is judged by where it really is: a commit
// can bring in a symlink to any file of this machine
// (docs/specs/2027-01-02-skill-and-config-symlink-escape.md). The documentation readers have their
// own check, against the published folder (WorktreeService.realDocPath).
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { within } from "../runtime/omp-services";

// The real path of `file`, or undefined when it is outside the checkout `root`. Rejects when
// nothing is there.
export async function realPathInside(root: string, file: string): Promise<string | undefined> {
  const [dir, real] = await Promise.all([realpath(root), realpath(file)]);
  return within(real, dir) ? real : undefined;
}

// The same question for the preview's config, which is read synchronously.
export function isInsideSync(root: string, file: string): boolean {
  return within(realpathSync(file), realpathSync(root));
}

// What is said of an invalid `.kermanych/*.json` that leads out of the repository, instead of the
// parser's own words: those quote the file, and the error goes into the agent's prompt.
export const OUTSIDE_CONFIG_ERROR = "it is a symlink out of the repository, and the file it leads to is not a valid config";
