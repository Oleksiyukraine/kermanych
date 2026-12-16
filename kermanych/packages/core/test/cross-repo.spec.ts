// packages/core/test/cross-repo.spec.ts
// docs/specs/2026-12-05-multi-repo-tasks.md: which repository a pull request URL belongs to, the
// merged-PR answer over several PRs, and what the agent is told about the repositories.
import { describe, expect, it } from "vitest";
import { crossRepoCommitBlock, crossRepoPrBlock, crossRepoPrState, docsWriteRepo, previewProjectId, prRepoKey, readReposBlock, remoteRepoKey, repoAddedNotice, repoScopeNote, reposBlock, taskSourceBlock, type RepoPull } from "../src";

describe("matching a PR URL to its repository", () => {
  it("names the same repository for every remote form and every forge's PR URL", () => {
    const key = "github.com/acme/plat-back-end";
    for (const remote of [
      "https://github.com/acme/plat-back-end.git",
      "https://github.com/Acme/Plat-Back-End",
      "git@github.com:acme/plat-back-end.git",
      "ssh://git@github.com/acme/plat-back-end.git",
      "https://x-access-token:secret@github.com/acme/plat-back-end.git",
    ])
      expect(remoteRepoKey(remote)).toBe(key);
    expect(prRepoKey("https://github.com/acme/plat-back-end/pull/42")).toBe(key);
    expect(prRepoKey("https://gitlab.example.com/team/sub/api/-/merge_requests/7")).toBe("gitlab.example.com/team/sub/api");
    expect(remoteRepoKey("git@gitlab.example.com:team/sub/api.git")).toBe("gitlab.example.com/team/sub/api");
    expect(prRepoKey("https://bitbucket.org/acme/api/pull-requests/3")).toBe("bitbucket.org/acme/api");
  });

  it("tells a front end's PR from its back end's", () => {
    expect(prRepoKey("https://github.com/acme/plat-front-end/pull/1")).not.toBe(remoteRepoKey("git@github.com:acme/plat-back-end.git"));
  });

  it("names nothing for what is not a PR URL or not a repository remote", () => {
    expect(prRepoKey("https://github.com/acme/api/issues/4")).toBeNull();
    expect(remoteRepoKey("")).toBeNull();
    expect(remoteRepoKey("/Users/me/repos/api")).toBeNull();
  });
});

describe("crossRepoPrState", () => {
  const pull = (projectId: string, state: RepoPull["state"]): RepoPull => ({ projectId, state });

  it("is merged only when every PR is", () => {
    expect(crossRepoPrState([pull("fe", "merged"), pull("be", "merged")])).toBe("merged");
    expect(crossRepoPrState([pull("fe", "merged"), pull("be", "open")])).toBe("open");
  });

  it("a PR closed without merging, or one GitHub could not be asked about, keeps the card open", () => {
    expect(crossRepoPrState([pull("fe", "merged"), pull("be", "closed")])).toBe("closed");
    expect(crossRepoPrState([pull("fe", "merged"), pull("be", "rate_limited")])).toBe("rate_limited");
    expect(crossRepoPrState([pull("fe", "closed"), pull("be", "open")])).toBe("open");
  });

  it("no repository needing a PR is not_found", () => {
    expect(crossRepoPrState([])).toBe("not_found");
  });
});

describe("the prompts", () => {
  const folder = "/w/.worktrees/feature/x";
  const repos = [
    { name: "Platinum OS - FE", path: `${folder}/plat-front-end`, folder: "plat-front-end", base: "dev", platform: "web" as const },
    { name: "Platinum OS - BE", path: `${folder}/plat-back-end`, folder: "plat-back-end", base: "main", platform: "backend" as const },
  ];

  it("the opening names the session folder, the branch, and each repository's folder, role and base as equals", () => {
    const text = reposBlock("feature/x", folder, repos);
    expect(text).toContain(`Your working directory \`${folder}\` is the session folder`);
    expect(text).toContain("same branch `feature/x`");
    expect(text).toContain("**Platinum OS - FE** (web front end): `plat-front-end/` — pull requests target `dev`");
    expect(text).toContain("**Platinum OS - BE** (back end): `plat-back-end/` — pull requests target `main`");
    expect(text).toContain("No repository is the main one");
  });

  it("a repository added later is announced with the whole set, and with the move of a single-repository session", () => {
    const joined = repoAddedNotice("feature/x", folder, repos, "Platinum OS - BE", false);
    expect(joined).toContain("added the repository **Platinum OS - BE**");
    expect(joined).not.toContain("moved into it");
    expect(joined).toContain("`plat-back-end/`");
    expect(repoAddedNotice("feature/x", folder, repos, "Platinum OS - BE", true)).toContain("the worktree you worked in moved into it");
  });

  it("the rest of the workspace is named as read-only copies, each with its role, branch and commit", () => {
    const text = readReposBlock([
      { name: "Platinum OS - BE", path: "/code/plat-back-end/.worktrees/kermanych-read", platform: "backend", branch: "dev", sha: "abc1234" },
      { name: "Docs", path: "/code/docs/.worktrees/kermanych-read", branch: "", sha: "def5678" },
    ]);
    expect(text).toContain("- **Platinum OS - BE** (back end): `/code/plat-back-end/.worktrees/kermanych-read` — `dev` at `abc1234`\n");
    expect(text).toContain("- **Docs**: `/code/docs/.worktrees/kermanych-read` — `def5678`\n");
    expect(text).toContain("not in the operator's own checkout");
    expect(text).toContain("git -C <copy> show origin/<branch>:<file>");
    expect(text).toContain("add the repository to this task");
    expect(readReposBlock([])).toBe("");
  });

  it("a card filed from a document is told where the document and its code are now", () => {
    const src = { project: "Platinum OS - BE", branch: "feature/orders", doc: "docs/handoffs/orders.md", sha: "abc1234" };
    const copy = "/code/plat-back-end/.worktrees/kermanych-read";
    const onOrigin = taskSourceBlock([{ ...src, dir: copy, state: "fetched" }]);
    expect(onOrigin).toContain("`docs/handoffs/orders.md` of the project **Platinum OS - BE**, written on the branch `feature/orders` (commit `abc1234`)");
    expect(onOrigin).toContain(`\`git -C ${copy} show origin/feature/orders:docs/handoffs/orders.md\``);
    expect(onOrigin).toContain("without checking the branch out");

    const gone = taskSourceBlock([{ ...src, dir: copy, state: "absent" }]);
    expect(gone).toContain("no longer on origin: it was merged or deleted");
    expect(gone).not.toContain("show origin/");

    // A design implemented where it was drawn: the branch is in the task's own repository.
    expect(taskSourceBlock([{ ...src, sha: undefined, dir: "", state: "fetched" }])).toContain("`git show origin/feature/orders:docs/handoffs/orders.md`");
    expect(taskSourceBlock([{ ...src, dir: copy, state: "unknown" }])).toContain(`\`git -C ${copy} fetch origin feature/orders\``);
    expect(taskSourceBlock([{ ...src, dir: undefined, state: "unknown" }])).toContain("not on this machine");
  });

  // docs/specs/2026-12-15-task-from-doc-picker.md, decision 13: several documents, one from the
  // default branch, each told where it is now.
  it("a card filed from several documents names each, and one from the default branch needs no branch to fetch", () => {
    const copy = "/code/plat-back-end/.worktrees/kermanych-read";
    const text = taskSourceBlock([
      { project: "BE", branch: "dev", doc: "docs/handoffs/a.md", sha: "abc1234", dir: copy, state: "base" },
      { project: "BE", branch: "feature/b", doc: "docs/handoffs/b.md", dir: copy, state: "fetched" },
    ]);
    expect(text).toContain("filed from 2 documents");
    expect(text).toContain("- `docs/handoffs/a.md` of the project **BE**, written on the branch `dev` (commit `abc1234`). It is on the repository's default branch");
    expect(text).not.toContain("show origin/dev:");
    expect(text).toContain(`\`git -C ${copy} show origin/feature/b:docs/handoffs/b.md\``);
    expect(taskSourceBlock([])).toBe("");
  });

  it("the PR step opens one PR per repository with changes and links them to each other", () => {
    const text = crossRepoPrBlock(repos);
    expect(text).toContain(`\`${folder}/plat-back-end\`, base \`main\``);
    expect(text).toContain("## Related pull requests");
    expect(text).toContain("never open an empty pull request");
    // Opened and linked through the session's tools, by repository name, on any host.
    expect(text).toContain("`open_pull_request`, passing `repository`");
    expect(text).toContain("`edit_pull_request` (`repository` and the whole new `body`)");
    for (const t of [text, crossRepoCommitBlock(repos)]) expect(t).not.toMatch(/\bgh (pr|api|run|auth)\b|GH_TOKEN/);
  });

  // The instruction above the block carries one set of conventions: the first repository's.
  it("the PR and commit steps spell out each repository's conventions only when they differ", () => {
    const same = repos.map((r) => ({ ...r, conventions: "Conventional commits." }));
    expect(crossRepoPrBlock(same)).not.toContain("do not share one set of conventions");
    const own = [{ ...repos[0]!, conventions: "Conventional commits." }, { ...repos[1]!, conventions: "Jira key first." }];
    for (const text of [crossRepoPrBlock(own), crossRepoCommitBlock(own)]) {
      expect(text).toContain("**Platinum OS - FE**:\nConventional commits.");
      expect(text).toContain("**Platinum OS - BE**:\nJira key first.");
    }
  });

  // docs/specs/2026-12-07-git-providers.md: one task across GitHub and GitLab repositories.
  it("each repository on another git provider gets its own push username", () => {
    const one = repos.map((r) => ({ ...r, provider: "github" as const }));
    expect(crossRepoPrBlock(one)).not.toContain("push with");
    const mixed = [{ ...repos[0]!, provider: "github" as const }, { ...repos[1]!, provider: "gitlab" as const }];
    for (const text of [crossRepoPrBlock(mixed), crossRepoCommitBlock(mixed)]) {
      expect(text).toMatch(/plat-front-end`.*username=x-access-token/);
      expect(text).toMatch(/plat-back-end`.*username=oauth2/);
    }
  });

  it("a prompt about one repository's files says which repository and where its paths start", () => {
    expect(repoScopeNote(repos[1]!)).toContain("**Platinum OS - BE**: the paths below are relative to its folder `plat-back-end/`");
  });
});

describe("which repository", () => {
  const repos = [{ id: "admin" }, { id: "api", platform: "backend" as const }, { id: "web", platform: "web" as const }];

  it("a handoff is written in the back end and an API request in a client, else in the first repository", () => {
    expect(docsWriteRepo("handoff", repos)?.id).toBe("api");
    expect(docsWriteRepo("apiRequest", repos)?.id).toBe("web");
    expect(docsWriteRepo("handoff", [repos[0]!, repos[2]!])?.id).toBe("admin");
    expect(docsWriteRepo("apiRequest", [])).toBeUndefined();
  });

  it("the preview runs from the first repository that has one, or from the one picked", () => {
    const platformOf = (id: string) => repos.find((r) => r.id === id)?.platform;
    const web = { projectId: "web", worktreePath: "/w/web" };
    // A back end has no preview; a project that names no platform previews like a web one.
    expect(previewProjectId({ projectId: "api", extraRepos: [{ projectId: "admin", worktreePath: "/w/admin" }, web] }, platformOf)).toBe("admin");
    expect(previewProjectId({ projectId: "api", extraRepos: [{ projectId: "admin", worktreePath: "/w/admin" }, { ...web, preview: true }] }, platformOf)).toBe("web");
    // A pick that lost its preview (the project became a back end) is not followed.
    expect(previewProjectId({ projectId: "web", extraRepos: [{ projectId: "api", worktreePath: "/w/api", preview: true }] }, platformOf)).toBe("web");
    expect(previewProjectId({ projectId: "api" }, platformOf)).toBe("api");
  });
});
