// apps/api/src/git-account/git-credential.service.ts
// The one place that decides what a project talks to its git host with
// (docs/specs/2026-12-22-git-account-sign-in.md, decisions 3 and 15): the project's own
// `GIT_TOKEN` from its bound checkout's `.env` — always first, so nothing that works today changes —
// else the signed-in person's connected account of the project's provider, when the project's
// remote is on the host Kermanych's registration lives on (github.com, gitlab.com, bitbucket.org;
// a self-managed GitLab keeps `GIT_TOKEN`, decision 7), else nothing. Every api-side reader (the
// merged-PR check, «Петля після ПР», the PR tools, «Синергія», «Виправити») gets its token here.
import { Injectable, Optional } from "@nestjs/common";
import { accountHostOf, accountServesUrl, GIT_PROVIDER_DEFAULT_HOST, gitProviderOf, parseRemote, type GitCredentialSource, type GitProvider, type Project } from "@kermanych/core";
import { GITHUB_APP_INSTALL_URL } from "@kermanych/cloud";
import { EnvFileService } from "../env/env-file.service";
import { RegistryService } from "../registry/registry.service";
import { WorktreeService } from "../worktree/worktree.service";
import { createGitHost, GitHostHttpError } from "../git-host";
import type { OriginCredential } from "../git/git-credentials";
import { limit } from "../runtime/limit";
import { carriedSecrets, type SessionSecret } from "../secrets/session-secrets";
import { GitAccountService } from "./git-account.service";

// How long a session's start waits for one account's renewal: Bitbucket's goes through an Edge
// Function call that has no timeout of its own.
const ACCOUNT_SECRET_WAIT_MS = 20_000;

@Injectable()
export class GitCredentialService {
  constructor(
    private registry: RegistryService,
    private accounts: GitAccountService,
    private worktree: WorktreeService,
    @Optional() private envFile?: EnvFileService,
  ) {}

  /** The bound checkout's `GIT_TOKEN`, "" without one. Never throws. */
  async projectToken(repoPath: string): Promise<string> {
    try {
      const env = await this.envFile?.read(repoPath);
      return env?.entries.find((e) => e.key === "GIT_TOKEN")?.value.trim() ?? "";
    } catch {
      return "";
    }
  }

  /** The token for the bound checkout `repoPath`: its `GIT_TOKEN`, else the account's current one, else "". */
  async token(repoPath: string): Promise<string> {
    const own = await this.projectToken(repoPath);
    if (own) return own;
    const provider = await this.accountProvider(repoPath);
    return provider ? this.accounts.accessToken(provider) : "";
  }

  /**
   * The provider whose connected account serves `repoPath` when it has no `GIT_TOKEN`: the project's
   * provider, its remote on that provider's registration host, and an account connected for it
   * in a usable state. undefined otherwise. Does not look at `GIT_TOKEN`.
   */
  async accountProvider(repoPath: string): Promise<GitProvider | undefined> {
    const target = await this.target(repoPath);
    if (!target) return undefined;
    return this.accounts.account(target.provider)?.state === "ok" ? target.provider : undefined;
  }

  /**
   * The repositories of a session whose git works through the person's connected account
   * (decision 16): no `GIT_TOKEN` (neither in the bound checkout nor carried into `dir`), an account
   * connected for the project's provider, an https `origin`. Each gets `ask`: the api's credential
   * route for its project, on the origin of `mcpUrl` (the session's Kermanych server, whose bearer
   * the route takes), so its git asks for the current token at every call. Never throws.
   */
  async askCredentials(repos: readonly { project: Project; dir: string }[], mcpUrl: string): Promise<OriginCredential[]> {
    const api = new URL(mcpUrl).origin;
    const out: OriginCredential[] = [];
    for (const { project, dir } of repos) {
      try {
        if (!project.localRepoPath || (await this.projectToken(project.localRepoPath))) continue;
        if (carriedSecrets(dir, project.carryFiles ?? [".env"], new Set()).some((s) => s.label === "GIT_TOKEN")) continue;
        const provider = await this.accountProvider(project.localRepoPath);
        if (!provider) continue;
        const url = await this.worktree.originUrl(dir).catch(() => "");
        if (url) out.push({ url, provider, ask: `${api}/api/git/credential?project=${encodeURIComponent(project.id)}` });
      } catch (err) {
        console.warn(`[git-credential] the git account is not offered for ${project.name}: ${(err as Error).message}`);
      }
    }
    return out;
  }

  /**
   * What «Секрети під замком» hides for the repositories above (docs/specs/2026-12-31-mask-git-
   * account-token.md): the account token the credential route answers a session with, renewed first
   * when it is about to expire, since the agent's first git call would renew it right after the list
   * was read. By the route's own rule — no `GIT_TOKEN` in the bound checkout, a usable account —
   * whatever `origin`'s scheme and whatever the worktree carries: the agent can call the route
   * without the helper. One label per provider. Never throws.
   */
  async accountSecrets(repos: readonly { project: Project }[]): Promise<SessionSecret[]> {
    const found = await Promise.all(
      repos.map(async ({ project }): Promise<SessionSecret | undefined> => {
        try {
          if (!project.localRepoPath || (await this.projectToken(project.localRepoPath))) return undefined;
          const provider = await this.accountProvider(project.localRepoPath);
          if (!provider) return undefined;
          const value = await limit(this.accounts.accessToken(provider), ACCOUNT_SECRET_WAIT_MS, new Error("the token's renewal takes too long"));
          return value ? { label: `git-account:${provider}`, value } : undefined;
        } catch (err) {
          console.warn(`[git-credential] the git account's token is not hidden for ${project.name}: ${(err as Error).message}`);
          return undefined;
        }
      }),
    );
    return found.filter((s) => s !== undefined);
  }

  /**
   * What the project works with now, for its settings → «Git» (decision 11). With an account, asks
   * the host whether it can see the repository; a GitHub repository it cannot see gets the App's
   * install page.
   */
  async source(project: Project): Promise<GitCredentialSource> {
    if (!project.localRepoPath) return { kind: "none", accountAvailable: false };
    if (await this.projectToken(project.localRepoPath)) return { kind: "token" };
    const target = await this.target(project.localRepoPath);
    if (!target) return { kind: "none", accountAvailable: false };
    const account = this.accounts.account(target.provider);
    if (!account) return { kind: "none", provider: target.provider, accountAvailable: true };
    const base = { kind: "account" as const, provider: target.provider, login: account.login, state: account.state };
    if (account.state !== "ok") return base;
    const token = await this.accounts.accessToken(target.provider);
    if (!token) return { ...base, state: this.accounts.account(target.provider)?.state ?? "relogin" };
    const reachable = await this.reachable(target.provider, target.path, token);
    if (reachable === undefined) return base;
    return { ...base, reachable, ...(!reachable && target.provider === "github" ? { installUrl: GITHUB_APP_INSTALL_URL } : {}) };
  }

  // The project's provider and its repository on the registration host; undefined for an unknown
  // provider, an origin that names no repository there (none, unreadable, a self-managed GitLab,
  // any other host), or a checkout without a project. An http(s) origin is what git sends the token
  // to, so its host is compared as written; over ssh no token goes, and an alias
  // (`github.com-work`) is its host.
  private async target(repoPath: string): Promise<{ provider: GitProvider; path: string } | undefined> {
    const project = this.registry.listProjects().find((p) => p.localRepoPath === repoPath);
    if (!project) return undefined;
    const origin = await this.worktree.originUrl(repoPath).catch(() => "");
    const provider = gitProviderOf(project.gitProvider, origin);
    if (!provider) return undefined;
    const remote = parseRemote(origin, provider);
    if (!remote) return undefined;
    const served = /^https?:/i.test(origin) ? accountServesUrl(provider, origin) : accountHostOf(provider, remote.host);
    return served ? { provider, path: remote.path } : undefined;
  }

  // Whether the account's token reads the repository's pull requests: 401/403/404 no, 2xx yes,
  // anything else (offline, a rate limit) unknown.
  private async reachable(provider: GitProvider, path: string, token: string): Promise<boolean | undefined> {
    const host = createGitHost(provider, GIT_PROVIDER_DEFAULT_HOST[provider], token);
    try {
      await host.pullsByBranch({ provider, host: GIT_PROVIDER_DEFAULT_HOST[provider], path }, "kermanych-access-check", "open");
      return true;
    } catch (err) {
      if (err instanceof GitHostHttpError && !err.rateLimited && [401, 403, 404].includes(err.status)) return false;
      return undefined;
    }
  }
}
