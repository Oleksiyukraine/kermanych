// apps/api/src/http/git-account.controller.ts
// «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md). The account routes are guarded by
// the global SupabaseAuthGuard and always act for `req.user.id` — whose tokens a call reads is
// never the body's to say (the Jira/Slack rule). A host's refusal is a 400 with its sentence;
// never 401, which from the local api means «your Kermanych session is gone».
//
// GET /api/git/credential is the exception: @Public, called by a session's git credential helper
// (git/git-credentials.ts `ask`, decision 16) with the session's bearer — the same per-session
// secret its Kermanych MCP server takes — and answers in git's own credential lines. The api
// listens on 127.0.0.1 only.
import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpException, NotFoundException, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import { isGitProvider, tokenUsername, type GitAccount, type GitCredentialSource, type GitDeviceCode, type GitProvider } from "@kermanych/core";
import { Public } from "../auth/public.decorator";
import { BrowserMcpService } from "../browser/browser-mcp.service";
import { GitAccountError, GitAccountService, type DevicePoll } from "../git-account/git-account.service";
import { GitCredentialService } from "../git-account/git-credential.service";
import { RegistryService } from "../registry/registry.service";
import { SupervisorService } from "../supervisor/supervisor.service";

type Authed = { user: { id: string } };
// Structural, not `express` — @types/express is not a dependency.
type TextResponse = { type(t: string): unknown };

function providerOf(raw: string): GitProvider {
  if (!isGitProvider(raw)) throw new BadRequestException("unknown git provider");
  return raw;
}

function loopbackProvider(raw: string): "gitlab" | "bitbucket" {
  const p = providerOf(raw);
  if (p === "github") throw new BadRequestException("GitHub signs in with the device flow");
  return p;
}

async function hostCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof HttpException) throw err;
    if (err instanceof GitAccountError) throw new BadRequestException(err.message);
    throw new BadRequestException(`git host unreachable: ${(err as Error).message}`);
  }
}

@Controller()
export class GitAccountController {
  constructor(
    private accounts: GitAccountService,
    private credentials: GitCredentialService,
    private registry: RegistryService,
    private supervisor: SupervisorService,
    private mcp: BrowserMcpService,
  ) {}

  @Get("git-accounts")
  list(@Req() req: Authed): GitAccount[] {
    return this.accounts.list(req.user.id);
  }

  @Post("git-accounts/github/device")
  githubStart(@Req() req: Authed): Promise<GitDeviceCode> {
    return hostCall(() => this.accounts.githubStart(req.user.id));
  }

  @Post("git-accounts/github/device/poll")
  githubPoll(@Req() req: Authed): Promise<DevicePoll> {
    return hostCall(() => this.accounts.githubPoll(req.user.id));
  }

  // Step one of the loopback round trip (gitlab.com, Bitbucket): the consent page to open.
  @Post("git-accounts/:provider/authorize")
  authorize(@Param("provider") provider: string, @Req() req: Authed): { url: string } {
    return this.accounts.authorizeUrl(req.user.id, loopbackProvider(provider));
  }

  // Step two: the code the desktop app's loopback caught.
  @Put("git-accounts/:provider")
  complete(@Param("provider") provider: string, @Body() b: { code?: unknown }, @Req() req: Authed): Promise<GitAccount> {
    const p = loopbackProvider(provider);
    if (typeof b?.code !== "string" || !b.code) throw new BadRequestException("code is required");
    return hostCall(() => this.accounts.complete(req.user.id, p, b.code as string));
  }

  @Delete("git-accounts/:provider")
  disconnect(@Param("provider") provider: string, @Req() req: Authed): { ok: true } {
    this.accounts.disconnect(req.user.id, providerOf(provider));
    return { ok: true };
  }

  // What a project works with now (decision 11), for its settings → «Git».
  @Get("projects/:id/git-source")
  async source(@Param("id") id: string): Promise<GitCredentialSource> {
    const project = this.registry.listProjects().find((p) => p.id === id);
    if (!project) throw new NotFoundException("project not found");
    return this.credentials.source(project);
  }

  // A session's git asking for the account token of one of its repositories (decision 16).
  @Public()
  @Get("git/credential")
  async credential(
    @Headers("authorization") auth: string | undefined,
    @Query("project") projectId: string | undefined,
    @Res({ passthrough: true }) res: TextResponse,
  ): Promise<string> {
    const bearer = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : undefined;
    const sessionId = this.mcp.sessionFor(bearer);
    if (!sessionId) throw new HttpException("unknown or revoked session token", 401);
    const session = this.registry.getSession(sessionId);
    const repo = session && projectId ? this.supervisor.credentialRepo(session, projectId) : undefined;
    if (!repo) throw new NotFoundException("not a repository of this session");
    const provider = await this.credentials.accountProvider(repo.repoPath);
    const token = provider ? await this.credentials.token(repo.repoPath) : "";
    if (!provider || !token) throw new NotFoundException("no git account token for this repository");
    res.type("text/plain");
    return `username=${tokenUsername(provider)}\npassword=${token}\n`;
  }
}
