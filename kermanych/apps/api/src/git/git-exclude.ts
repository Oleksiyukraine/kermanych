// apps/api/src/git/git-exclude.ts
// Keeping a file Kermanych writes into a checkout out of the agent's commits without touching the
// project's `.gitignore`: its repo-relative path goes into the repository's own `info/exclude` — a
// local rule, nothing committed, shared by every worktree of the repository
// (docs/specs/2026-11-18-first-run-and-project-wizard.md, decision 4;
// docs/specs/2026-12-16-session-secrets.md).
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { runGit } from "./run-git";

// `target` (absolute, inside `dir`) excluded unless git already ignores it. Outside a git
// repository there is nothing to commit it into, and nothing is done. Call it before the file
// gets its content, so the content is never on disk unprotected.
export async function excludeFromGit(dir: string, target: string): Promise<void> {
  const rel = relative(resolve(dir), target).split(sep).join("/");
  if ((await runGit(dir, ["check-ignore", "-q", "--", rel])).ok) return;
  const [prefix, excludePath] = await Promise.all([runGit(dir, ["rev-parse", "--show-prefix"]), runGit(dir, ["rev-parse", "--git-path", "info/exclude"])]);
  if (!prefix.ok || !excludePath.ok) return;
  // Anchored to the repository root, with git's glob characters and a trailing space escaped,
  // so the rule names this one file and nothing else.
  const rule = "/" + (prefix.stdout.trim() + rel).replace(/[\\*?[]/g, "\\$&").replace(/ $/, "\\ ");
  const exclude = resolve(dir, excludePath.stdout.trim());
  const current = existsSync(exclude) ? await readFile(exclude, "utf8") : "";
  if (current.split(/\r?\n/).some((line) => line.trim() === rule)) return;
  await mkdir(dirname(exclude), { recursive: true });
  await appendFile(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${rule}\n`);
}
