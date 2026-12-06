// packages/core/test/cross-repo.spec.ts
// docs/specs/2026-12-05-multi-repo-tasks.md: which repository a pull request URL belongs to, the
// merged-PR answer over several PRs, and what the agent is told about the repositories.
import { describe, expect, it } from "vitest";
import { crossRepoPrBlock, crossRepoPrState, prRepoKey, remoteRepoKey, repoAddedNotice, reposBlock, type RepoPull } from "../src";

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

  it("the PR step opens one PR per repository with changes and links them to each other", () => {
    const text = crossRepoPrBlock(repos);
    expect(text).toContain(`\`${folder}/plat-back-end\`, base \`main\``);
    expect(text).toContain("## Related pull requests");
    expect(text).toContain("never open an empty pull request");
  });
});
