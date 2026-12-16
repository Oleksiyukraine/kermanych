// Multi-repo tasks (docs/specs/2026-12-05-multi-repo-tasks.md): one card, one session, one branch
// in several repositories of a workspace. The api makes a session folder that holds a worktree of
// each repository and starts the agent in it; this module owns what the agent is told about the
// repositories, and how a pull request URL is matched to the repository it belongs to. Pure: no
// git, no fs.

import { KERMANYCH_COAUTHOR, PR_TOOL_EDIT, PR_TOOL_OPEN, gitWithToken } from "./agents";
import type { GitProvider } from "./git-provider";
import type { DocsWriteKind } from "./doc-policy";
import { platformHasPreview, type Platform } from "./platform";
import type { PrCheckState, RepoPull, Session } from "./types";

/** One repository of a multi-repo session, as the prompts name it. */
export type CrossRepoEntry = {
  /** The project's name. */
  name: string;
  /** The worktree the agent works in for this repository. */
  path: string;
  /** The worktree's folder inside the session folder. */
  folder: string;
  /** The branch its pull request targets, when one is known. */
  base?: string;
  platform?: Platform;
  /** The PR and commit conventions its commits follow: its project's own, else Kermanych's fallback. */
  conventions?: string;
  /** Its git provider (docs/specs/2026-12-07-git-providers.md): the token username its push uses. */
  provider?: GitProvider;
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
  return `- **${r.name}**${role ? ` (${role})` : ""}: \`${r.folder}/\`${r.base ? ` — pull requests target \`${r.base}\`` : ""}\n`;
}

/**
 * The repositories of the session, their folders and roles (decision 6). Ends the opening prompt
 * and the system-prompt append of every spawn of the session and its children, so it survives
 * `/compact` and a resume. `folder` is the session folder, the agent's working directory.
 */
export function reposBlock(branch: string, folder: string, repos: readonly CrossRepoEntry[]): string {
  return [
    `This task spans ${repos.length} ${repos.length === 1 ? "repository" : "repositories"}. Your working directory \`${folder}\` is the session `,
    `folder, not a repository: it holds a git worktree of each repository, all on the same branch \`${branch}\`:\n`,
    ...repos.map(repoLine),
    "\nNo repository is the main one. Make each change in the repository it belongs to, and follow that repository's ",
    "own `AGENTS.md` / `CLAUDE.md`. Run git, package managers, tests and other checks inside the repository's folder ",
    "(`git -C <folder> …`), never from the session folder. Commit in each repository separately, and never switch, ",
    "rename or delete the branch in any of them. Each repository has its own `.env` (with its own `GIT_TOKEN`) and ",
    "its own checks: run the checks of every repository you changed. Create no files in the session folder itself.",
  ].join("");
}

/**
 * What the agent of a running session is told when a repository joins it (decision 8). `moved`: a
 * single-repository session became a multi-repo one, so its worktree and its working directory
 * changed their paths.
 */
export function repoAddedNotice(branch: string, folder: string, repos: readonly CrossRepoEntry[], added: string, moved: boolean): string {
  return [
    `The operator added the repository **${added}** to this task. `,
    moved
      ? `Your working directory is now the session folder \`${folder}\`, and the worktree you worked in moved into it: every path you used before now starts there. `
      : "",
    "The repositories of the task are now:\n\n",
    reposBlock(branch, folder, repos),
  ].join("");
}

/** A repository of the workspace the session does not work in, as its read-only copy (decision 11). */
export type ReadRepoEntry = {
  /** The project's name. */
  name: string;
  /** The copy: a detached worktree of the repository, shared by every session. */
  path: string;
  platform?: Platform;
  /** The repository's default branch; "" when the copy is of whatever its checkout was on. */
  branch: string;
  /** The commit the copy is at, abbreviated. */
  sha: string;
};

/**
 * The rest of the workspace, for reading (decision 12). Ends the system-prompt append of every
 * spawn that gets the copies. "" when there is nothing to read.
 */
export function readReposBlock(repos: readonly ReadRepoEntry[]): string {
  if (!repos.length) return "";
  return [
    `The workspace has ${repos.length === 1 ? "another repository" : "other repositories"} this task does not work in. `,
    "Kermanych keeps a read-only copy of each, at the latest commit of its default branch:\n",
    ...repos.map((r) => {
      const role = repoRole(r.platform);
      return `- **${r.name}**${role ? ` (${role})` : ""}: \`${r.path}\` — ${r.branch ? `\`${r.branch}\` at ` : ""}\`${r.sha}\`\n`;
    }),
    "\nWhen you need to know how the other side works (an endpoint, a type, a contract), read it in that copy, not in the ",
    "operator's own checkout of the repository. The copies are shared by every session and Kermanych refreshes them itself: ",
    "never edit, commit, or create a branch or a worktree there, and never run `checkout`, `pull`, `reset` or `stash` in them. ",
    "To look at a branch that is not merged yet, fetch it without checking it out — `git -C <copy> fetch origin <branch>` — and ",
    "read it with `git -C <copy> show origin/<branch>:<file>` or `git -C <copy> diff HEAD...origin/<branch>`. If the task needs ",
    "a change in one of these repositories, do not make it there: tell the operator, who can add the repository to this task.",
  ].join("");
}

/**
 * One document a card was filed from, as the launch found it. `state`: what origin said about
 * the source branch at launch — `base` when the document was taken from the repository's default
 * branch, which needs no asking (docs/specs/2026-12-15-task-from-doc-picker.md, decision 13).
 * `dir`: where to read it — a read-only copy, "" for a repository the task itself works in,
 * undefined when that repository is not on this machine.
 */
export type TaskSourceEntry = {
  project: string;
  branch: string;
  doc: string;
  sha?: string | undefined;
  dir: string | undefined;
  state: "fetched" | "absent" | "unknown" | "base";
};

// Where one document and the code it describes are now, after the sentence that names it.
function sourceWhere(src: TaskSourceEntry): string {
  if (src.dir === undefined) return "That repository is not on this machine, so the text above is all there is of it here.";
  const git = src.dir ? `git -C ${src.dir}` : "git";
  const where = src.dir ? `the read-only copy \`${src.dir}\`` : "this task's own worktree of that repository";
  if (src.state === "base") return `It is on the repository's default branch, and so is the code it describes: read them in ${where}.`;
  if (src.state === "absent")
    return `That branch is no longer on origin: it was merged or deleted. Look for the document and the code it describes on the repository's default branch, in ${where}.`;
  const read = `read them in ${where} with \`${git} show origin/${src.branch}:${src.doc}\` and \`${git} diff HEAD...origin/${src.branch} --stat\`, without checking the branch out`;
  if (src.state === "fetched")
    return `The branch is on origin and may not be merged yet, so the document may have changed since and the code it describes may not be on the default branch: ${read}.`;
  return `Kermanych could not ask origin about that branch now. \`${git} fetch origin ${src.branch}\` tells whether it still exists; if it does, ${read}.`;
}

/**
 * Ends the opening prompt of a card filed from documents (decision 14; several since
 * docs/specs/2026-12-15-task-from-doc-picker.md, decision 13): where each document came from,
 * and where it and the code it describes are now. "" for none.
 */
export function taskSourceBlock(sources: readonly TaskSourceEntry[]): string {
  const named = (s: TaskSourceEntry) =>
    `\`${s.doc}\` of the project **${s.project}**, written on the branch \`${s.branch}\`${s.sha ? ` (commit \`${s.sha}\`)` : ""}`;
  const [only] = sources;
  if (sources.length === 1 && only)
    return `This task was filed from the document ${named(only)}. The text above is that document as it was then. ${sourceWhere(only)}`;
  if (!sources.length) return "";
  return [
    `This task was filed from ${sources.length} documents. The text above holds each of them as it was then:`,
    ...sources.map((s) => `- ${named(s)}. ${sourceWhere(s)}`),
  ].join("\n");
}

// A task whose repositories live on different git providers pushes each with its own token
// username, so each one's push form is spelled out; one provider for all reads as before.
function repoTargets(repos: readonly CrossRepoEntry[]): string {
  const mixed = repos.some((r) => r.provider !== repos[0]?.provider);
  return repos
    .map((r) => `- **${r.name}**: \`${r.path}\`${r.base ? `, base \`${r.base}\`` : ""}${mixed ? ` — push with \`${gitWithToken(r.provider)} push -u origin HEAD\`` : ""}\n`)
    .join("");
}

// The instruction above these blocks carries one set of PR and commit conventions — the first
// repository's. When the repositories do not all share it, each one's is spelled out; "" when
// they do, so a task whose projects agree reads as before.
function repoConventions(repos: readonly CrossRepoEntry[]): string {
  if (repos.every((r) => r.conventions === repos[0]?.conventions)) return "";
  return [
    "The repositories do not share one set of conventions. In place of the conventions named above, the ",
    "commits and the pull request of each repository follow that repository's own:",
    ...repos.map((r) => `\n\n**${r.name}**:\n${r.conventions ?? "(none of its own: follow what its `AGENTS.md` / `CLAUDE.md` says)"}`),
  ].join("");
}

/**
 * Leads a Kermanych prompt that names repository-relative files (a document, a `.kermanych/*.json`)
 * in a multi-repo session, whose working directory is none of the repositories.
 */
export function repoScopeNote(repo: Pick<CrossRepoEntry, "name" | "folder">): string {
  return `This is about the repository **${repo.name}**: the paths below are relative to its folder \`${repo.folder}/\`, and what you commit for it is committed in that repository.`;
}

/**
 * The repository of a multi-repo session a mid-task document is written in (decision 7): a
 * frontend handoff describes what the back end built, an API request what a client needs — so
 * the first repository of that role, else the session's first.
 */
export function docsWriteRepo<T extends { platform?: Platform | undefined }>(kind: DocsWriteKind, repos: readonly T[]): T | undefined {
  const writes = (p: Platform | undefined) => (kind === "handoff" ? p === "backend" : p === "web" || p === "mobile");
  return repos.find((r) => writes(r.platform)) ?? repos[0];
}

/**
 * The project a session's live preview runs from — and with it what its browser, its device and
 * its tester follow (decision 7). A multi-repo session previews one repository at a time: the one
 * the operator picked in the tab (`preview` on its `extraRepos` row), else the first whose
 * project's platform has a preview. A single-repository session's own project, and a multi-repo
 * one's when none of its repositories has a preview.
 */
export function previewProjectId(s: Pick<Session, "projectId" | "extraRepos">, platformOf: (projectId: string) => Platform | null | undefined): string {
  const repos = s.extraRepos ?? [];
  const fits = (id: string) => platformHasPreview(platformOf(id));
  return repos.find((r) => r.preview && fits(r.projectId))?.projectId ?? [s.projectId, ...repos.map((r) => r.projectId)].find(fits) ?? s.projectId;
}

/**
 * Kermanych's own step for «Створити ПР» of a multi-repo session: one pull request per repository
 * with changes, each base-synced and pushed from its own worktree, then linked to the others.
 * Appended after the base-sync block, which it extends to every repository.
 */
export function crossRepoPrBlock(repos: readonly CrossRepoEntry[]): string {
  const conventions = repoConventions(repos);
  return [
    "This session works in several repositories and your working directory is none of them, so the steps above ",
    "apply to EACH repository below that has commits or uncommitted changes against its base, with ITS base in ",
    "place of any base named above:\n",
    repoTargets(repos),
    "\nFor each such repository: `cd` into its worktree, read `GIT_TOKEN` from THAT worktree's `.env`, commit, ",
    "bring its own base in exactly as described above (with its base, not another repository's), push the branch ",
    `and open one pull request into its base with \`${PR_TOOL_OPEN}\`, passing \`repository\` (the repository's name `,
    "as listed) and `base` (its base). Skip a repository with nothing to push and say so — never open an ",
    "empty pull request.\n",
    conventions && `\n${conventions}\n\n`,
    "Once every pull request is open, edit the description of each one so that it ends with a ",
    "`## Related pull requests` section linking every OTHER pull request of this task, with ",
    `\`${PR_TOOL_EDIT}\` (\`repository\` and the whole new \`body\`), so a reviewer of one sees the rest. `,
    "List every pull request URL in your final reply.",
  ].join("");
}

/**
 * The same for «Закоміти»: every repository with changes is committed, synced and pushed; one
 * that has changes but no pull request yet gets one, linked as above.
 */
export function crossRepoCommitBlock(repos: readonly CrossRepoEntry[]): string {
  const conventions = repoConventions(repos);
  return [
    "This session works in several repositories and your working directory is none of them, so the steps above ",
    "apply to EACH repository below that has commits or uncommitted changes, with ITS base in place of any base ",
    "named above:\n",
    repoTargets(repos),
    "\nFor each such repository: `cd` into its worktree, read `GIT_TOKEN` from THAT worktree's `.env`, commit ",
    `(ending every message with \`Co-Authored-By: ${KERMANYCH_COAUTHOR}\`), bring its own base in as described above `,
    `and push. A repository that has changes but no pull request yet gets one into its base with \`${PR_TOOL_OPEN}\` `,
    "(`repository` and `base` as listed); then add it to the `## Related pull requests` section of every other pull ",
    `request of this task with \`${PR_TOOL_EDIT}\`, and link them in its own. `,
    "List every pull request URL you opened or pushed to in your final reply.",
    conventions && `\n\n${conventions}`,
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