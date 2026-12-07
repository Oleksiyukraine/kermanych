// apps/api/src/http/git.controller.ts
// The project wizard's routes (docs/specs/2026-11-18-first-run-and-project-wizard.md): a folder
// on this machine, a remote's default branch, the clone job, and the git host's token check and
// repository list for the provider the wizard's switch names (docs/specs/2026-12-07-git-
// providers.md, decision 5). Tokens arrive only in request bodies — never in a URL, where an
// access log would keep them — and go only to git's credential helper or the host's
// Authorization header. Refusals the wizard reacts to carry a stable message
// (`target_not_empty`, `invalid_clone_request`, `token_invalid`, `git_host_rate_limited`);
// anything else is git's or the host's own sentence.
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post } from "@nestjs/common";
import { GIT_PROVIDER_DEFAULT_HOST, GIT_PROVIDER_NAMES, isGitProvider, type GitCloneState, type GitInspect, type GitProvider, type GitRepo } from "@kermanych/core";
import { GitSetupService } from "../git/git-setup.service";
import { createGitHost, GitHostHttpError, type GitHost } from "../git-host";

@Controller()
export class GitController {
  constructor(private git: GitSetupService) {}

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
  async remoteHead(@Body() b: { url?: string; token?: string; provider?: unknown }): Promise<{ defaultBranch: string | null }> {
    try {
      return { defaultBranch: await this.git.remoteHead(String(b?.url ?? ""), String(b?.token ?? ""), isGitProvider(b?.provider) ? b.provider : undefined) };
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Post("git/clone")
  async clone(@Body() b: { url?: string; parentDir?: string; dirName?: string; token?: string; provider?: unknown }): Promise<GitCloneState> {
    try {
      return await this.git.clone({
        url: String(b?.url ?? ""),
        parentDir: String(b?.parentDir ?? ""),
        dirName: String(b?.dirName ?? ""),
        token: String(b?.token ?? ""),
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
  async tokenCheck(@Body() b: HostRequest): Promise<{ login: string }> {
    const { provider, host } = hostOf(b);
    try {
      const { login } = await host.user();
      return { login };
    } catch (err) {
      throw hostRefusal(provider, err);
    }
  }

  @Post("git-host/repos")
  async repos(@Body() b: HostRequest): Promise<GitRepo[]> {
    const { provider, host } = hostOf(b);
    try {
      return await host.repos();
    } catch (err) {
      throw hostRefusal(provider, err);
    }
  }
}

type HostRequest = { provider?: unknown; server?: unknown; token?: unknown };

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
