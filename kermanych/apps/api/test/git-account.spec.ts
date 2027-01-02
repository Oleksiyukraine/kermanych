// apps/api/test/git-account.spec.ts
// «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md): the three sign-ins, the token's
// renewal (single-flight, a refusal asks for a new sign-in), and which token a project gets —
// its GIT_TOKEN first, the account only without one and only on the registration's host.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GIT_APPS, GIT_OAUTH_REDIRECT, GitOAuthRefused, type GitOAuthGrant } from "@kermanych/cloud";
import type { GitProvider } from "@kermanych/core";
import { RegistryService } from "../src/registry/registry.service";
import type { AuthService } from "../src/auth/auth.service";
import { GitAccountService, pkceChallenge, type GitAccountDeps } from "../src/git-account/git-account.service";
import { GitCredentialService } from "../src/git-account/git-credential.service";
import type { EnvFileService } from "../src/env/env-file.service";
import type { WorktreeService } from "../src/worktree/worktree.service";
import { knownSecretValues } from "../src/secrets/known-secrets";

const USER = "u1";
const HOUR = 3600_000;

type Call = { url: string; params: URLSearchParams | null; auth: string | null };

// Answers each request from `routes` by the first matching URL fragment, in order of `replies`.
function net(replies: [string, unknown, number?][]) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: u, params: init?.body instanceof URLSearchParams ? init.body : null, auth: headers.Authorization ?? null });
    const i = replies.findIndex(([frag]) => u.includes(frag));
    if (i < 0) throw new TypeError(`fetch failed: ${u}`);
    const [, body, status] = replies.splice(i, 1)[0]!;
    return new Response(JSON.stringify(body), { status: status ?? 200 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

let registry: RegistryService;
const auth = { current: () => ({ userId: USER }) } as unknown as AuthService;

function service(fetch: typeof globalThis.fetch, bitbucket?: GitAccountDeps["bitbucketGrant"]) {
  return new GitAccountService(registry, auth, { fetch, bitbucketGrant: bitbucket ?? (async () => { throw new Error("no bitbucket"); }) });
}

function stored(provider: GitProvider, over: Partial<Parameters<RegistryService["setGitAccount"]>[1]> = {}) {
  registry.setGitAccount(USER, {
    provider,
    login: "octo",
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: Date.now() + 8 * HOUR,
    refreshExpiresAt: null,
    state: "ok",
    ...over,
  });
}

beforeEach(() => {
  registry = new RegistryService(":memory:");
});

describe("GitHub device flow", () => {
  it("shows the code, waits while pending, slows down when asked, and keeps the account it gets", async () => {
    const { fetch, calls } = net([
      ["login/device/code", { device_code: "dev-1", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 }],
      ["login/oauth/access_token", { error: "authorization_pending" }],
      ["login/oauth/access_token", { error: "slow_down", interval: 10 }],
      ["login/oauth/access_token", { access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new", refresh_token_expires_in: 15897600 }],
      ["api.github.com/user", { login: "octocat" }],
    ]);
    const svc = service(fetch);
    expect(await svc.githubStart(USER)).toEqual({ userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 });
    expect(calls[0]!.params?.get("client_id")).toBe(GIT_APPS.github.clientId);
    expect(await svc.githubPoll(USER)).toEqual({ status: "pending", interval: 5 });
    expect(await svc.githubPoll(USER)).toEqual({ status: "pending", interval: 10 });
    expect(await svc.githubPoll(USER)).toEqual({ status: "done", account: { provider: "github", login: "octocat", state: "ok" } });
    // No secret anywhere: the device grant carries the client id and the device code only.
    expect([...calls[3]!.params!.keys()].sort()).toEqual(["client_id", "device_code", "grant_type"]);
    expect(calls[4]!.auth).toBe("Bearer ghu_new");
    expect(svc.list(USER)).toEqual([{ provider: "github", login: "octocat", state: "ok" }]);
    expect(await svc.accessToken("github")).toBe("ghu_new");
  });

  it("a denied or expired code ends the flow", async () => {
    const { fetch } = net([
      ["login/device/code", { device_code: "d", user_code: "c", interval: 5, expires_in: 900 }],
      ["login/oauth/access_token", { error: "access_denied" }],
    ]);
    const svc = service(fetch);
    await svc.githubStart(USER);
    expect(await svc.githubPoll(USER)).toEqual({ status: "denied" });
    await expect(svc.githubPoll(USER)).rejects.toThrow(/start again/);
  });
});

describe("gitlab.com and Bitbucket through the loopback", () => {
  it("gitlab.com: the code is traded with the PKCE verifier whose challenge the consent page got, no secret", async () => {
    const { fetch, calls } = net([
      ["gitlab.com/oauth/token", { access_token: "gl-access", refresh_token: "gl-refresh", expires_in: 7200 }],
      ["gitlab.com/api/v4/user", { username: "tanuki" }],
    ]);
    const svc = service(fetch);
    const url = new URL(svc.authorizeUrl(USER, "gitlab").url);
    expect(url.searchParams.get("redirect_uri")).toBe(GIT_OAUTH_REDIRECT);
    expect(url.searchParams.get("scope")).toBe("api");
    expect(await svc.complete(USER, "gitlab", "code-1")).toEqual({ provider: "gitlab", login: "tanuki", state: "ok" });
    const p = calls[0]!.params!;
    expect(pkceChallenge(p.get("code_verifier")!)).toBe(url.searchParams.get("code_challenge"));
    expect(p.has("client_secret")).toBe(false);
  });

  it("Bitbucket: the code goes to the Edge Function, the login to Bitbucket's API", async () => {
    const { fetch, calls } = net([["api.bitbucket.org/2.0/user", { username: "bucky" }]]);
    const grants: unknown[] = [];
    const svc = service(fetch, async (body) => {
      grants.push(body);
      return { accessToken: "bb-access", refreshToken: "bb-refresh", expiresIn: 7200 };
    });
    expect(new URL(svc.authorizeUrl(USER, "bitbucket").url).searchParams.get("client_id")).toBe(GIT_APPS.bitbucket.clientId);
    expect(await svc.complete(USER, "bitbucket", "code-2")).toEqual({ provider: "bitbucket", login: "bucky", state: "ok" });
    expect(grants).toEqual([{ action: "exchange", code: "code-2" }]);
    expect(calls[0]!.auth).toBe("Bearer bb-access");
  });
});

describe("the token's renewal", () => {
  it("a token far from expiry is handed out as stored, with no request", async () => {
    const { fetch, calls } = net([]);
    stored("github");
    expect(await service(fetch).accessToken("github")).toBe("old-access");
    expect(calls).toEqual([]);
  });

  it("parallel callers of an expiring token share ONE refresh, and the rotated refresh token is kept", async () => {
    const { fetch, calls } = net([["login/oauth/access_token", { access_token: "ghu_2", expires_in: 28800, refresh_token: "ghr_2", refresh_token_expires_in: 15897600 }]]);
    stored("github", { expiresAt: Date.now() + 60_000 });
    const svc = service(fetch);
    expect(await Promise.all([svc.accessToken("github"), svc.accessToken("github"), svc.accessToken("github")])).toEqual(["ghu_2", "ghu_2", "ghu_2"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.params?.get("refresh_token")).toBe("old-refresh");
    expect(calls[0]!.params?.has("client_secret")).toBe(false);
    expect(registry.getGitAccount(USER, "github")).toMatchObject({ accessToken: "ghu_2", refreshToken: "ghr_2", state: "ok" });
  });

  it("a refused refresh asks for a new sign-in and hands out nothing", async () => {
    const { fetch } = net([["gitlab.com/oauth/token", { error: "invalid_grant" }, 400]]);
    stored("gitlab", { expiresAt: Date.now() - 1 });
    const svc = service(fetch);
    expect(await svc.accessToken("gitlab")).toBe("");
    expect(svc.list(USER)).toEqual([{ provider: "gitlab", login: "octo", state: "relogin" }]);
  });

  it("Bitbucket refreshes through the Edge Function; its refusal also asks for a new sign-in", async () => {
    stored("bitbucket", { expiresAt: Date.now() - 1 });
    const svc = service(net([]).fetch, async () => {
      throw new GitOAuthRefused("invalid_grant");
    });
    expect(await svc.accessToken("bitbucket")).toBe("");
    expect(registry.getGitAccount(USER, "bitbucket")?.state).toBe("relogin");
  });

  it("an unreachable host keeps the account, and the old token while it still lives", async () => {
    stored("github", { expiresAt: Date.now() + 60_000 });
    const svc = service(net([["login/oauth/access_token", { message: "down" }, 502]]).fetch);
    expect(await svc.accessToken("github")).toBe("old-access");
    expect(registry.getGitAccount(USER, "github")?.state).toBe("ok");
    stored("github", { expiresAt: Date.now() - 1 });
    const offline = service(net([]).fetch, async (): Promise<GitOAuthGrant> => { throw new Error("x"); });
    expect(await offline.accessToken("github")).toBe("");
    expect(registry.getGitAccount(USER, "github")?.state).toBe("ok");
  });
});

// The app's log masks these (docs/specs/2026-12-31-mask-git-account-token.md, decision 3).
describe("the values the app's log masks", () => {
  it("get a new account's tokens before the host is asked whose they are", async () => {
    const svc = service(net([]).fetch, async () => ({ accessToken: "bb-access-signin", refreshToken: "bb-refresh-signin", expiresIn: 7200 }));
    await expect(svc.complete(USER, "bitbucket", "code")).rejects.toThrow();
    expect([...knownSecretValues()]).toEqual(expect.arrayContaining(["bb-access-signin", "bb-refresh-signin"]));
  });

  it("get a stored token when it is handed out, and both tokens of a renewal", async () => {
    stored("gitlab", { accessToken: "gl-access-stored", refreshToken: "gl-refresh-stored" });
    await service(net([]).fetch).accessToken("gitlab");
    expect([...knownSecretValues()]).toEqual(expect.arrayContaining(["gl-access-stored", "gl-refresh-stored"]));

    stored("gitlab", { accessToken: "gl-access-stored", refreshToken: "gl-refresh-stored", expiresAt: Date.now() + 60_000 });
    const { fetch } = net([["gitlab.com/oauth/token", { access_token: "gl-access-renewed", refresh_token: "gl-refresh-renewed", expires_in: 7200 }]]);
    await service(fetch).accessToken("gitlab");
    expect([...knownSecretValues()]).toEqual(expect.arrayContaining(["gl-access-renewed", "gl-refresh-renewed"]));
  });
});

describe("which token a project gets", () => {
  const origins: Record<string, string> = {};
  const envs: Record<string, string> = {};
  let creds: GitCredentialService;

  beforeEach(() => {
    const worktree = { originUrl: async (dir: string) => origins[dir] ?? "" } as unknown as WorktreeService;
    const envFile = { read: async (dir: string) => ({ entries: envs[dir] ? [{ key: "GIT_TOKEN", value: envs[dir] }] : [] }) } as unknown as EnvFileService;
    creds = new GitCredentialService(registry, service(net([]).fetch), worktree, envFile);
    for (const k of Object.keys(origins)) delete origins[k];
    for (const k of Object.keys(envs)) delete envs[k];
  });
  const project = (id: string, origin: string, opts: { token?: string; provider?: GitProvider } = {}) => {
    registry.upsertProject({ id, name: id, localRepoPath: `/r/${id}`, ...(opts.provider ? { gitProvider: opts.provider } : {}) });
    origins[`/r/${id}`] = origin;
    if (opts.token) envs[`/r/${id}`] = opts.token;
    return `/r/${id}`;
  };

  it("GIT_TOKEN first, whatever account is connected (decision 3)", async () => {
    stored("github");
    expect(await creds.token(project("a", "https://github.com/acme/a.git", { token: "github_pat_own" }))).toBe("github_pat_own");
  });

  it("without GIT_TOKEN, the connected account of the project's provider", async () => {
    stored("github");
    const repo = project("b", "git@github.com:acme/b.git");
    expect(await creds.accountProvider(repo)).toBe("github");
    expect(await creds.token(repo)).toBe("old-access");
  });

  it("nothing without an account of that provider, or on a self-managed GitLab (decision 7)", async () => {
    stored("github");
    expect(await creds.token(project("c", "https://gitlab.com/acme/c.git"))).toBe("");
    stored("gitlab");
    expect(await creds.token(project("d", "https://git.acme.dev/acme/d.git", { provider: "gitlab" }))).toBe("");
    expect(await creds.token(project("e", "https://gitlab.com/acme/e.git"))).toBe("old-access");
  });

  // docs/specs/2027-01-02-restrict-git-token-to-provider-host.md
  it.each([
    ["an ssh alias written as an https host", "https://github.com-x/o/r.git"],
    ["another host", "https://evil.example/o/r.git"],
    ["another host behind the provider's name", "https://github.com@evil.example/o/r.git"],
    ["plain http", "http://github.com/o/r.git"],
    ["a path that is no repository", "https://evil.example/x.git"],
    ["a path that is no repository on the host itself", "https://github.com/o/r/extra"],
    ["no origin", ""],
  ])("no account for %s", async (_what, origin) => {
    stored("github");
    const repo = project("g", origin, { provider: "github" });
    expect(await creds.accountProvider(repo)).toBeUndefined();
    expect(await creds.token(repo)).toBe("");
    expect(await creds.source(registry.listProjects().find((p) => p.id === "g")!)).toEqual({ kind: "none", accountAvailable: false });
  });

  it("an ssh alias is still its host", async () => {
    stored("github");
    expect(await creds.accountProvider(project("h", "git@github.com-work:acme/h.git"))).toBe("github");
  });

  it("an account that needs a new sign-in serves nothing", async () => {
    stored("bitbucket", { state: "relogin" });
    const repo = project("f", "https://bitbucket.org/acme/f.git");
    expect(await creds.accountProvider(repo)).toBeUndefined();
    expect(await creds.token(repo)).toBe("");
  });

  it("the token a session hides is the account's, only for the repositories that work through it", async () => {
    stored("github", { accessToken: "gh-account-access" });
    stored("bitbucket", { accessToken: "bb-account-access", state: "relogin" });
    project("own", "https://github.com/acme/own.git", { token: "github_pat_own" });
    project("https", "https://github.com/acme/https.git");
    project("ssh", "git@github.com:acme/ssh.git");
    project("relogin", "https://bitbucket.org/acme/r.git");
    const secret = { label: "git-account:github", value: "gh-account-access" };
    expect(await creds.accountSecrets(registry.listProjects().map((p) => ({ project: p })))).toEqual([secret, secret]);
  });
});
