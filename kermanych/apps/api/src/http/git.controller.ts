// apps/api/src/http/git.controller.ts
// The project wizard's routes (docs/specs/2026-11-18-first-run-and-project-wizard.md): a folder
// on this machine, a remote's default branch, the clone job, and the git host's token check and
// repository list for the provider the wizard's switch names (docs/specs/2026-12-07-git-
// providers.md, decision 5). Tokens arrive only in request bodies — never in a URL, where an
// access log would keep them — and go only to git's credential helper or the host's
// Authorization header. Refusals the wizard reacts to carry a stable message
// (`target_not_empty`, `invalid_clone_request`, `token_invalid`, `git_host_rate_limited`);
// anything else is git's or the host's own sentence. `git_account_host_mismatch`: the connected
// account was asked to authenticate a URL that is not on its provider's host.
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Req } from "@nestjs/common";
import { accountServesUrl, GIT_PROVIDER_DEFAULT_HOST, GIT_PROVIDER_NAMES, isGitProvider, type GitCloneState, type GitInspect, type GitProvider, type GitRepo } from "@kermanych/core";
import { GitSetupService } from "../git/git-setup.service";
import { GitAccountService } from "../git-account/git-account.service";
import { createGitHost, GitHostHttpError, type GitHost } from "../git-host";

type Authed = { user: { id: string } };

// «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md, decision 9): with `account: true`
// instead of a token, a wizard request works with the signed-in person's connected account of
// `provider`, whose token the api reads itself — it never travels to the UI. Only the host
// Kermanych's registration lives on (github.com, gitlab.com, bitbucket.org).
type CredentialBody = { token?: unknown; provider?: unknown; account?: unknown };

@Controller()
export class GitController {
  constructor(
    private git: GitSetupService,
    private accounts: GitAccountService,
  ) {}

  // The token a request authenticates with: its own, or its provider's connected account's. `url`:
  // the remote git will present it to, when the request names one; the account's token is not even
  // read for a URL off its provider's host.
  private async tokenOf(b: CredentialBody, userId: string, url?: string): Promise<string> {
    if (b?.account !== true) return String(b?.token ?? "");
    if (!isGitProvider(b.provider)) throw new BadRequestException("unknown git provider");
    if (url !== undefined && !accountServesUrl(b.provider, url)) throw new BadRequestException("git_account_host_mismatch");
    const token = await this.accounts.accessToken(b.provider, userId);
    if (!token) throw new BadRequestException("git_account_missing");
    return token;
  }

  @Post("git/inspect")
  async inspect(@Body() b: { path?: string }): Promise<GitInspect> {
    if (typeof b?.path !== "string" || !b.path.trim()) throw new BadRequestException("path cannot be empty");
    try {
      return await this.git.inspect(b.path);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Post("git/remote-head")
  async remoteHead(@Body() b: { url?: string } & CredentialBody, @Req() req: Authed): Promise<{ defaultBranch: string | null }> {
    const url = String(b?.url ?? "");
    const token = await this.tokenOf(b, req.user.id, url);
    try {
      return { defaultBranch: await this.git.remoteHead(url, token, isGitProvider(b?.provider) ? b.provider : undefined) };
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Post("git/clone")
  async clone(@Body() b: { url?: string; parentDir?: string; dirName?: string } & CredentialBody, @Req() req: Authed): Promise<GitCloneState> {
    const url = String(b?.url ?? "");
    const token = await this.tokenOf(b, req.user.id, url);
    try {
      return await this.git.clone({
        url,
        parentDir: String(b?.parentDir ?? ""),
        dirName: String(b?.dirName ?? ""),
        token,
        ...(isGitProvider(b?.provider) ? { provider: b.provider } : {}),
      });
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get("git/clone/:jobId")
  get(@Param("jobId") jobId: string): GitCloneState {
    const state = this.git.get(jobId);
    if (!state) throw new NotFoundException("clone job not found");
    return state;
  }

  @Post("git/clone/:jobId/cancel")
  async cancel(@Param("jobId") jobId: string): Promise<GitCloneState> {
    const state = await this.git.cancel(jobId);
    if (!state) throw new NotFoundException("clone job not found");
    return state;
  }

  @Post("git-host/token-check")
  async tokenCheck(@Body() b: HostRequest, @Req() req: Authed): Promise<{ login: string }> {
    const { provider, host } = hostOf({ ...b, token: await this.tokenOf(b, req.user.id), ...(b?.account === true ? { server: "" } : {}) });
    try {
      const { login } = await host.user();
      return { login };
    } catch (err) {
      throw hostRefusal(provider, err);
    }
  }

  @Post("git-host/repos")
  async repos(@Body() b: HostRequest, @Req() req: Authed): Promise<GitRepo[]> {
    const { provider, host } = hostOf({ ...b, token: await this.tokenOf(b, req.user.id), ...(b?.account === true ? { server: "" } : {}) });
    try {
      return await host.repos();
    } catch (err) {
      throw hostRefusal(provider, err);
    }
  }
}

type HostRequest = { provider?: unknown; server?: unknown; token?: unknown; account?: unknown };

// The host a wizard request names: GitLab's server is the operator's (gitlab.com by default),
// GitHub's and Bitbucket's are fixed. An unknown provider or an empty token is refused first.
function hostOf(b: HostRequest): { provider: GitProvider; host: GitHost } {
  if (!isGitProvider(b?.provider)) throw new BadRequestException("unknown git provider");
  const token = String(b.token ?? "").trim();
  if (!token) throw new BadRequestException("token_invalid");
  const server = String(b.server ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const host = b.provider === "gitlab" && server ? server : GIT_PROVIDER_DEFAULT_HOST[b.provider];
  return { provider: b.provider, host: createGitHost(b.provider, host, token) };
}

// A host failure as the wizard's 400: an unknown or expired token, a spent rate limit, any other
// status as the host's own, and an unreachable host (offline, timeout) as the network's.
function hostRefusal(provider: GitProvider, err: unknown): BadRequestException {
  if (err instanceof GitHostHttpError) {
    if (err.rateLimited) return new BadRequestException("git_host_rate_limited");
    if (err.status === 401) return new BadRequestException("token_invalid");
    return new BadRequestException(err.message);
  }
  const e = err as Error & { cause?: { message?: string } };
  return new BadRequestException(`${GIT_PROVIDER_NAMES[provider]} unreachable: ${e.cause?.message ?? e.message}`);
}
