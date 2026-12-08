// apps/api/src/git-host/index.ts
// The one way to get a GitHost (docs/specs/2026-12-07-git-providers.md): by the provider, the web
// host (GitLab's may be self-managed; GitHub's and Bitbucket's are fixed) and the token ("" asks
// anonymously, which only a public repository answers).
import type { GitProvider } from "@kermanych/core";
import { BitbucketHost } from "./bitbucket";
import { GithubHost, type GitHostEtagCache } from "./github";
import { GitlabHost } from "./gitlab";
import type { GitHost } from "./git-host";

export function createGitHost(provider: GitProvider, host: string, token: string, opts: { etags?: GitHostEtagCache } = {}): GitHost {
  if (provider === "gitlab") return new GitlabHost(host, token);
  if (provider === "bitbucket") return new BitbucketHost(token);
  return new GithubHost(token, opts.etags);
}

export { GitHostEtagCache } from "./github";
export * from "./git-host";
