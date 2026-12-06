import { basename, dirname, join } from "path";
import { stripHelpers } from "./helpers";

// Cyrillic → Latin transliteration so a task written in Ukrainian (or Russian)
// still yields a readable branch slug instead of collapsing to "session".
// Ukrainian-first (г→h, и→y, і→i); applied after lowercasing, before the
// latin-only strip below.
const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh",
  з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts",
  ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", ъ: "", ы: "y", э: "e", ё: "e",
};

// Capped at 40 characters. A cut that lands inside a word drops that partial word, so a long
// name ends on a whole word (`…-nazvy`, never `…-nazvy-`); a single over-long word is sliced.
const SLUG_MAX = 40;
export function slugify(name: string): string {
  const latin = name.toLowerCase().replace(/[\u0400-\u04ff]/g, (ch) => TRANSLIT[ch] ?? "");
  const full = latin.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (full.length <= SLUG_MAX) return full || "session";
  const cut = full.slice(0, SLUG_MAX);
  const wordEnd = full[SLUG_MAX] === "-" ? SLUG_MAX : cut.lastIndexOf("-");
  return (wordEnd > 0 ? cut.slice(0, wordEnd) : cut).replace(/-+$/, "");
}

// A short human label for a task, derived from the text that started it (a chat's
// first message, a transcript selection). First non-empty line, leading markdown
// decoration and inline emphasis stripped, capped so it reads as a label. A leading
// Хелпер run (`/el10 …`) is not part of the label. Empty text yields "" so the caller
// can fall back to a name of its own.
export function taskNameFromText(text: string): string {
  const firstLine = stripHelpers(text).split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const clean = firstLine.replace(/^[#>\-*\d.)\s]+/, "").replace(/[*_`]/g, "").trim();
  return (clean || firstLine).slice(0, 60);
}
// `synergy` is a «Синергія» session's branch (docs/specs/2026-11-06-synergy.md).
export const BRANCH_PREFIXES = ["feature", "fix", "refactoring", "chore", "synergy"] as const;
export type BranchPrefix = (typeof BRANCH_PREFIXES)[number];

export function branchName(slug: string, prefix: BranchPrefix = "feature"): string {
  return `${prefix}/${slug}`;
}
export function uniqueSlug(base: string, existing: Set<string>): string {
  if (!existing.has(base)) return base;
  let n = 2; while (existing.has(`${base}-${n}`)) n++; return `${base}-${n}`;
}

// `git check-ref-format --branch`'s rules. A base branch can come from a person — a project's
// default branch is typed in settings and shared through the cloud — and it is put on git
// command lines (`git fetch origin <base>`) and into an agent's instructions. A name that passes
// cannot become an option (`-…`), a refspec (`a:b`) or a revision expression (`@{…}`, `~`, `^`).
export function isGitBranchName(name: string): boolean {
  if (!name || name === "@" || name === "HEAD" || name.startsWith("-")) return false;
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(name) || name.includes("..") || name.includes("@{")) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//") || name.endsWith(".")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

// The folders inside a project's repository that hold its session worktrees, the current one
// first. Not `.gitworktree` any more: Next.js's webpack watcher ignores every path with a segment
// that starts with `.git` (vercel/next.js#75372), so a Next app run from such a tree never hot
// reloads. Sessions made before the move keep their stored paths there, so cleanup and the
// startup GC still recognise it.
export const WORKTREE_FOLDERS = [".worktrees", ".gitworktree"] as const;

// A session's worktree lives inside its project's repository at `.worktrees/<branch>`, so the
// folder reads as the work it holds. A slashed branch nests (`feature/x` → `.worktrees/feature/x`),
// which cannot collide: git refuses a branch `feature` beside `feature/x`, and refuses one branch
// in two worktrees. The branch is a git-made name, so it has no `..` or leading-dot segment
// (isGitBranchName) and cannot climb out of the folder.
export function worktreeDir(repoRoot: string, branch: string, folder: (typeof WORKTREE_FOLDERS)[number] = WORKTREE_FOLDERS[0]): string {
  if (!isGitBranchName(branch)) throw new Error(`not a branch name: ${branch}`);
  return join(repoRoot, folder, ...branch.split("/"));
}

// A multi-repo session's folder (docs/specs/2026-12-05-multi-repo-tasks.md, decision 5): the
// agent's working directory, holding a worktree of each repository on the session's branch.
// Repositories that sit side by side in one folder get it beside them, in that folder's own
// `.worktrees/<branch>` — the folder's `AGENTS.md` and skills then apply as they do when the
// operator starts an agent there. Repositories scattered over the disk get `<fallback>/<branch>`.
export function multiRepoFolder(repoRoots: readonly string[], branch: string, fallback: string): string {
  if (!isGitBranchName(branch)) throw new Error(`not a branch name: ${branch}`);
  const parents = new Set(repoRoots.map((r) => dirname(r)));
  const root = parents.size === 1 ? join([...parents][0]!, WORKTREE_FOLDERS[0]) : fallback;
  return join(root, ...branch.split("/"));
}

// Each repository's folder inside the session folder: the name of its own folder, so the paths a
// product folder's `AGENTS.md` uses stay true. Two repositories with one folder name (they sit in
// different folders) get `-2`, `-3` in the order given; names already `taken` are stepped over.
export function repoFolderNames(repoRoots: readonly string[], taken: readonly string[] = []): string[] {
  const used = new Set(taken);
  return repoRoots.map((r) => {
    const name = uniqueSlug(basename(r) || "repo", used);
    used.add(name);
    return name;
  });
}

// The session folder of a session row: the folder its worktrees sit in. Undefined for a
// single-repository session, and for a finished one (its worktrees are gone).
export function sessionFolderOf(s: { worktreePath: string; extraRepos?: readonly { worktreePath: string }[] | undefined }): string | undefined {
  if (!s.extraRepos?.length) return undefined;
  const any = s.worktreePath || s.extraRepos.find((r) => r.worktreePath)?.worktreePath;
  return any ? dirname(any) : undefined;
}
