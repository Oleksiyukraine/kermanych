// apps/api/src/worktree/session-folder.ts
// Where a multi-repo session's worktrees go (docs/specs/2026-12-05-multi-repo-tasks.md, decision 5).
// One rule for the launch, the reopen and the startup GC's adoption, so each finds the trees where
// the others left them.
import { homedir } from "node:os";
import { join } from "node:path";
import { multiRepoFolder, repoFolderNames, WORKTREE_FOLDERS, type Project } from "@kermanych/core";

// The session folder for `branch` over `projects` (the session's own first, then the others in
// the row's order) and each repository's worktree inside it, in the same order. Repositories
// that sit in one folder get the session folder beside them; scattered ones get it under
// Kermanych's home, by workspace.
export function sessionLayout(projects: readonly Project[], branch: string): { folder: string; dirs: string[] } {
  const roots = projects.map((p) => p.localRepoPath);
  const home = join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "multi-repo", projects[0]!.workspaceId ?? projects[0]!.id, WORKTREE_FOLDERS[0]);
  const folder = multiRepoFolder(roots, branch, home);
  return { folder, dirs: repoFolderNames(roots).map((name) => join(folder, name)) };
}
