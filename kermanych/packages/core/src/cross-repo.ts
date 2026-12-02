// Cross-repo cards (docs/specs/2026-12-02-cross-repo-cards.md): one card, one session, one
// branch in several repositories — the card's own project and the linked projects the launcher
// picked. The api creates a worktree per repository and passes the linked ones to omp as
// `--add-dir`; this module owns what the agent is told about them, and how a pull request URL is
// matched to the repository it belongs to. Pure: no git, no fs.

import { KERMANYCH_COAUTHOR } from "./agents";
import type { Platform } from "./platform";
import type { PrCheckState, RepoPull } from "./types";

/** One repository of a cross-repo session, as the prompts name it. */
export type CrossRepoEntry = {
  /** The project's name. */
  name: string;
  /** The worktree the agent works in for this repository. */
  path: string;
  /** The branch its pull request targets, when one is known. */
  base?: string;
  platform?: Platform;
  /** The session's own repository: the working directory. */
  main: boolean;
};

/** What the repository is for, from its project's platform; "" when the project does not say. */
export function repoRole(platform: Platform | undefined): string {
  if (platform === "web") return "web front end";
  if (platform === "backend") return "back end";
  if (platform === "mobile") return "mobile app";
  return "";
}

function repoLine(r: CrossRepoEntry): string {
  const role = repoRole(r.platform);
  const what = [r.main ? "your working directory" : "linked repository", role].filter(Boolean).join(", ");
  return `- **${r.name}** (${what}): \`${r.path}\`${r.base ? ` — pull requests target \`${r.base}\`` : ""}\n`;
}

/**
 * The repositories of the session, their roles and paths (decision 6). Ends the opening prompt and
 * the system-prompt append of every spawn of the session and its children, so the roles survive
 * `/compact` and a resume.
 */
export function crossRepoBlock(branch: string, repos: readonly CrossRepoEntry[]): string {
  return [
    `This task spans ${repos.length} repositories. Each has its own git worktree on the same branch \`${branch}\`; `,
    "the linked ones are added to your workspace beside your working directory:\n",
    ...repos.map(repoLine),
    "\nMake each change in the repository it belongs to. Run git in the worktree of that repository ",
    "(`git -C <path> …`), commit in each repository separately, and never switch, rename or delete the branch ",
    "in any of them. Each worktree has its own `.env` (with its own `GIT_TOKEN`) and its own checks: run the ",
    "checks of every repository you changed.",
  ].join("");
}

function repoTargets(repos: readonly CrossRepoEntry[]): string {
  return repos.map((r) => `- **${r.name}**: \`${r.path}\`${r.base ? `, base \`${r.base}\`` : ""}\n`).join("");
}

/**
 * Kermanych's own step for «Створити ПР» of a cross-repo session (decision 8): one pull request
 * per repository with changes, each base-synced and pushed from its own worktree, then linked to
 * the others. Appended after the base-sync block, which it extends to every repository.
 */
export function crossRepoPrBlock(repos: readonly CrossRepoEntry[]): string {
  return [
    "This session works in several repositories, so the steps above apply to EACH repository below that has ",
    "commits or uncommitted changes against its base — not just to your working directory:\n",
    repoTargets(repos),
    "\nFor each such repository: `cd` into its worktree, read `GIT_TOKEN` from THAT worktree's `.env`, commit, ",
    "bring its own base in exactly as described above (with its base, not another repository's), push the branch ",
    "and open one pull request into its base. Skip a repository with nothing to push and say so — never open an ",
    "empty pull request.\n",
    "Once every pull request is open, edit the description of each one so that it ends with a ",
    "`## Related pull requests` section linking every OTHER pull request of this task (e.g. ",
    "`GH_TOKEN=\"$TOKEN\" gh pr edit <number> --body-file <file>`), so a reviewer of one sees the rest. ",
    "List every pull request URL in your final reply.",
  ].join("");
}

/**
 * The same for «Закоміти» (decision 8): every repository with changes is committed, synced and
 * pushed; one that has changes but no pull request yet gets one, linked as above.
 */
export function crossRepoCommitBlock(repos: readonly CrossRepoEntry[]): string {
  return [
    "This session works in several repositories, so the steps above apply to EACH repository below that has ",
    "commits or uncommitted changes — not just to your working directory:\n",
    repoTargets(repos),
    "\nFor each such repository: `cd` into its worktree, read `GIT_TOKEN` from THAT worktree's `.env`, commit ",
    `(ending every message with \`Co-Authored-By: ${KERMANYCH_COAUTHOR}\`), bring its own base in as described above `,
    "and push. A repository that has changes but no pull request yet gets one into its base; then add it to the ",
    "`## Related pull requests` section of every other pull request of this task, and link them in its own. ",
    "List every pull request URL you opened or pushed to in your final reply.",
  ].join("");
}

/**
 * `host/owner/repo` of a pull request URL (GitHub `/pull/N`, GitLab `/-/merge_requests/N`,
 * Bitbucket `/pull-requests/N`), lowercased; null when the URL is not one.
 */
export function prRepoKey(url: string): string | null {
  const m = /^https?:\/\/([^/\s]+)\/(.+?)(?:\/-)?\/(?:pull|pull-requests|merge_requests)\/\d+/i.exec(url.trim());
  if (!m) return null;
  return `${m[1]!.replace(/^www\./i, "")}/${m[2]!.replace(/\.git$/i, "")}`.toLowerCase();
}

/**
 * `host/owner/repo` of a git remote URL — `https://host/owner/repo(.git)`, `ssh://git@host/owner/repo`,
 * `git@host:owner/repo.git` — lowercased; null when it names no repository.
 */
export function remoteRepoKey(remote: string): string | null {
  const r = remote.trim();
  if (!r) return null;
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(r);
  let host: string;
  let path: string;
  if (scp) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    let u: URL;
    try {
      u = new URL(r);
    } catch {
      return null;
    }
    host = u.hostname;
    path = u.pathname;
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!host || !path.includes("/")) return null;
  return `${host.replace(/^www\./i, "")}/${path}`.toLowerCase();
}

/**
 * A cross-repo card's merged-PR answer over every repository that needs a PR (decision 10): `merged`
 * only when all of them are; else `open` while any is still open; else the first one's own state
 * (closed unmerged, not found, or why GitHub could not be asked). No repository needing one is
 * `not_found`.
 */
export function crossRepoPrState(pulls: readonly RepoPull[]): PrCheckState {
  if (!pulls.length) return "not_found";
  if (pulls.every((p) => p.state === "merged")) return "merged";
  if (pulls.some((p) => p.state === "open")) return "open";
  return pulls.find((p) => p.state !== "merged")!.state;
}