// apps/api/src/git-account/git-account.service.ts
// «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md): a person signs in to GitHub,
// gitlab.com or Bitbucket Cloud once on this machine, through Kermanych's own registration there
// (cloud GIT_APPS), and every project of that provider without a `GIT_TOKEN` works with the
// account's short-lived token. Three sign-ins, one per host's rules:
//
//   • GitHub — the device flow (decision 6): the person enters a code on github.com; a token from
//     the device flow is issued and refreshed with the client id alone, so no secret exists.
//     8-hour token, 6-month refresh token.
//   • gitlab.com — authorization code with PKCE through the desktop loopback (decision 13), as the
//     Slack release notes do (slack-oauth.ts): a non-confidential application needs no secret.
//     2-hour token.
//   • Bitbucket — authorization code through the loopback; the code exchange and every refresh go
//     through the `git-oauth` Edge Function, the only holder of the client's secret (decision 14).
//     2-hour token, rotating refresh token.
//
// Tokens live in this machine's registry (`git_accounts`), never in the cloud (decision 5), and
// are never logged. Every use goes through accessToken(), which renews a token about to expire
// first. A renewal is SINGLE-FLIGHT per account (decision 15): GitHub, GitLab and Bitbucket all
// replace the refresh token on use, so two parallel refreshes would spend it twice and the
// loser would sign the person out.
import { Injectable, Optional } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { GIT_APPS, GIT_OAUTH_REDIRECT, GitOAuthRefused, bitbucketGrant, type GitOAuthGrant } from "@kermanych/cloud";
import type { GitAccount, GitDeviceCode, GitProvider } from "@kermanych/core";
import { AuthService } from "../auth/auth.service";
import { RegistryService, type GitAccountRow } from "../registry/registry.service";
import { rememberSecrets } from "../secrets/known-secrets";

/** Renew this long before the host's expiry: a token handed to git must not die mid-push. */
export const GIT_ACCOUNT_REFRESH_MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

const GITHUB_DEVICE_URL = "https://github.com/login/device/code";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITLAB = "https://gitlab.com";

/** What a device-flow poll came to. `pending` carries the interval to wait before the next one. */
export type DevicePoll =
  | { status: "pending"; interval: number }
  | { status: "done"; account: GitAccount }
  | { status: "expired" }
  | { status: "denied" };

/** A sign-in the host itself refused (a bad code, a refused grant): its message is the person's. */
export class GitAccountError extends Error {}

/** Test seams: the network, and Bitbucket's Edge Function. */
export type GitAccountDeps = {
  fetch: typeof fetch;
  bitbucketGrant: (body: { action: "exchange"; code: string } | { action: "refresh"; refreshToken: string }) => Promise<GitOAuthGrant>;
};

// A token endpoint's answer, GitHub's and GitLab's spelling alike.
type TokenAnswer = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
  interval?: number;
};

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

@Injectable()
export class GitAccountService {
  // The device code each user has in flight; starting again replaces it, finishing consumes it.
  private devices = new Map<string, { deviceCode: string; interval: number; expiresAt: number }>();
  // The PKCE verifier of each user's gitlab.com sign-in in flight; Bitbucket's flow keeps none.
  private verifiers = new Map<string, string>();
  private renewing = new Map<string, Promise<GitAccountRow | undefined>>();
  private deps: GitAccountDeps;

  constructor(
    private registry: RegistryService,
    private auth: AuthService,
    @Optional() deps?: GitAccountDeps,
  ) {
    this.deps = deps ?? {
      fetch: (...a) => fetch(...a),
      bitbucketGrant: (body) => bitbucketGrant(this.auth.cloudClient(), body),
    };
  }

  /** The accounts connected on this machine for `userId`, tokens left out. */
  list(userId: string): GitAccount[] {
    return this.registry.listGitAccounts(userId).map(view);
  }

  /** The signed-in user's account of `provider`, if connected (whatever its state). */
  account(provider: GitProvider, userId = this.auth.current()?.userId): GitAccount | undefined {
    const row = userId ? this.registry.getGitAccount(userId, provider) : undefined;
    return row ? view(row) : undefined;
  }

  disconnect(userId: string, provider: GitProvider): void {
    this.registry.deleteGitAccount(userId, provider);
  }

  // ── GitHub: the device flow ────────────────────────────────────────────────────

  async githubStart(userId: string): Promise<GitDeviceCode> {
    const body = await this.form<{ device_code?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number; error?: string; error_description?: string }>(
      GITHUB_DEVICE_URL,
      { client_id: GIT_APPS.github.clientId },
    );
    if (!body.device_code || !body.user_code) throw new GitAccountError(body.error_description || body.error || "GitHub did not start the sign-in");
    const interval = body.interval ?? 5;
    const expiresIn = body.expires_in ?? 900;
    this.devices.set(userId, { deviceCode: body.device_code, interval, expiresAt: Date.now() + expiresIn * 1000 });
    return { userCode: body.user_code, verificationUri: body.verification_uri ?? "https://github.com/login/device", expiresIn, interval };
  }

  // One poll of the token endpoint; the UI calls it every `interval` seconds until it is not
  // `pending`. `slow_down` widens the interval, as RFC 8628 asks.
  async githubPoll(userId: string): Promise<DevicePoll> {
    const flow = this.devices.get(userId);
    if (!flow) throw new GitAccountError("no GitHub sign-in is in progress — start again");
    if (Date.now() > flow.expiresAt) {
      this.devices.delete(userId);
      return { status: "expired" };
    }
    const t = await this.form<TokenAnswer>(GITHUB_TOKEN_URL, {
      client_id: GIT_APPS.github.clientId,
      device_code: flow.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (t.access_token) {
      this.devices.delete(userId);
      return { status: "done", account: await this.save(userId, "github", t) };
    }
    switch (t.error) {
      case "authorization_pending":
        return { status: "pending", interval: flow.interval };
      case "slow_down":
        flow.interval = t.interval ?? flow.interval + 5;
        return { status: "pending", interval: flow.interval };
      case "expired_token":
        this.devices.delete(userId);
        return { status: "expired" };
      case "access_denied":
        this.devices.delete(userId);
        return { status: "denied" };
      default:
        this.devices.delete(userId);
        throw new GitAccountError(t.error_description || t.error || "GitHub refused the sign-in");
    }
  }

  // ── gitlab.com and Bitbucket: the authorization code through the loopback ─────

  /** The consent page the desktop app opens; its loopback hands the code to complete(). */
  authorizeUrl(userId: string, provider: "gitlab" | "bitbucket"): { url: string } {
    if (provider === "bitbucket") {
      const q = new URLSearchParams({ client_id: GIT_APPS.bitbucket.clientId, response_type: "code" });
      return { url: `https://bitbucket.org/site/oauth2/authorize?${q}` };
    }
    const verifier = randomBytes(32).toString("base64url");
    this.verifiers.set(userId, verifier);
    const q = new URLSearchParams({
      client_id: GIT_APPS.gitlab.clientId,
      redirect_uri: GIT_OAUTH_REDIRECT,
      response_type: "code",
      scope: "api",
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
    });
    return { url: `${GITLAB}/oauth/authorize?${q}` };
  }

  async complete(userId: string, provider: "gitlab" | "bitbucket", code: string): Promise<GitAccount> {
    if (provider === "bitbucket") {
      const g = await this.bitbucket({ action: "exchange", code });
      return this.save(userId, "bitbucket", { access_token: g.accessToken, refresh_token: g.refreshToken ?? undefined, expires_in: g.expiresIn ?? undefined });
    }
    const verifier = this.verifiers.get(userId);
    if (!verifier) throw new GitAccountError("no GitLab sign-in is in progress — start again");
    this.verifiers.delete(userId);
    const t = await this.form<TokenAnswer>(`${GITLAB}/oauth/token`, {
      client_id: GIT_APPS.gitlab.clientId,
      code,
      grant_type: "authorization_code",
      redirect_uri: GIT_OAUTH_REDIRECT,
      code_verifier: verifier,
    });
    if (!t.access_token) throw new GitAccountError(t.error_description || t.error || "GitLab refused the sign-in");
    return this.save(userId, "gitlab", t);
  }

  // ── tokens ─────────────────────────────────────────────────────────────────────

  /**
   * The account's current token for the signed-in user (or `userId`), renewed first when it is
   * about to expire. "" when no account is connected, it needs a new sign-in, or the renewal
   * failed and the old token has expired. Never throws.
   */
  async accessToken(provider: GitProvider, userId = this.auth.current()?.userId): Promise<string> {
    if (!userId) return "";
    const row = this.registry.getGitAccount(userId, provider);
    if (!row || row.state !== "ok") return "";
    maskInLog(provider, row.accessToken, row.refreshToken);
    if (row.expiresAt === null || row.expiresAt - GIT_ACCOUNT_REFRESH_MARGIN_MS > Date.now()) return row.accessToken;
    const key = `${userId}:${provider}`;
    let renewal = this.renewing.get(key);
    if (!renewal) {
      renewal = this.renew(userId, row).finally(() => this.renewing.delete(key));
      this.renewing.set(key, renewal);
    }
    const next = await renewal;
    if (next) return next.accessToken;
    // The host could not be reached: the old token still serves until it actually expires.
    return row.expiresAt > Date.now() ? row.accessToken : "";
  }

  // undefined: the renewal did not happen (network); a refused one marks the row `relogin`.
  private async renew(userId: string, row: GitAccountRow): Promise<GitAccountRow | undefined> {
    const relogin = (): undefined => {
      this.registry.setGitAccount(userId, { ...row, state: "relogin" });
      return undefined;
    };
    if (!row.refreshToken || (row.refreshExpiresAt !== null && row.refreshExpiresAt <= Date.now())) return relogin();
    try {
      let t: TokenAnswer;
      if (row.provider === "bitbucket") {
        const g = await this.bitbucket({ action: "refresh", refreshToken: row.refreshToken });
        t = { access_token: g.accessToken, refresh_token: g.refreshToken ?? undefined, expires_in: g.expiresIn ?? undefined };
      } else if (row.provider === "github") {
        t = await this.form<TokenAnswer>(GITHUB_TOKEN_URL, { client_id: GIT_APPS.github.clientId, grant_type: "refresh_token", refresh_token: row.refreshToken });
      } else {
        t = await this.form<TokenAnswer>(`${GITLAB}/oauth/token`, {
          client_id: GIT_APPS.gitlab.clientId,
          grant_type: "refresh_token",
          refresh_token: row.refreshToken,
          redirect_uri: GIT_OAUTH_REDIRECT,
        });
      }
      // GitHub answers 200 with `error: bad_refresh_token`; GitLab 400 `invalid_grant`.
      if (!t.access_token) return relogin();
      maskInLog(row.provider, t.access_token, t.refresh_token);
      const next = rowOf(row.provider, row.login, t, row);
      this.registry.setGitAccount(userId, next);
      return next;
    } catch (err) {
      if (err instanceof GitOAuthRefused) return relogin();
      console.warn(`[git-account] ${row.provider} token not renewed: ${(err as Error).message}`);
      return undefined;
    }
  }

  // A fresh grant: ask the host whose it is, then keep it.
  private async save(userId: string, provider: GitProvider, t: TokenAnswer): Promise<GitAccount> {
    maskInLog(provider, t.access_token!, t.refresh_token);
    const login = await this.login(provider, t.access_token!);
    const row = rowOf(provider, login, t);
    this.registry.setGitAccount(userId, row);
    return view(row);
  }

  private async login(provider: GitProvider, token: string): Promise<string> {
    const url = provider === "github" ? "https://api.github.com/user" : provider === "gitlab" ? `${GITLAB}/api/v4/user` : "https://api.bitbucket.org/2.0/user";
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (provider === "github") headers["X-GitHub-Api-Version"] = "2022-11-28";
    const res = await this.deps.fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new GitAccountError(`the new token could not read its own account (${res.status})`);
    const u = (await res.json()) as { login?: string; username?: string; nickname?: string; display_name?: string };
    return u.login ?? u.username ?? u.nickname ?? u.display_name ?? "";
  }

  private async bitbucket(body: Parameters<GitAccountDeps["bitbucketGrant"]>[0]): Promise<GitOAuthGrant> {
    try {
      return await this.deps.bitbucketGrant(body);
    } catch (err) {
      if (err instanceof GitOAuthRefused && body.action === "exchange") throw new GitAccountError(`Bitbucket refused the sign-in: ${err.message}`);
      throw err;
    }
  }

  // A form POST to a token endpoint, answered in JSON — also on 4xx, where the OAuth error is. A
  // 5xx is the host's trouble, not a refusal: thrown, so a renewal keeps the account.
  private async form<T>(url: string, params: Record<string, string>): Promise<T> {
    const res = await this.deps.fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = res.status < 500 ? ((await res.json().catch(() => null)) as T | null) : null;
    if (body && typeof body === "object") return body;
    throw new Error(`${new URL(url).host} answered ${res.status}`);
  }
}

// Every token goes to the values the app's log masks (known-secrets.ts) before anything is done with
// it, so an error that quotes one is masked too. A stored token counts from its first use.
function maskInLog(provider: GitProvider, accessToken: string, refreshToken?: string | null): void {
  rememberSecrets([
    { label: `git-account:${provider}`, value: accessToken },
    ...(refreshToken ? [{ label: `git-account:${provider}:refresh`, value: refreshToken }] : []),
  ]);
}

function rowOf(provider: GitProvider, login: string, t: TokenAnswer, prior?: GitAccountRow): GitAccountRow {
  const now = Date.now();
  return {
    provider,
    login,
    accessToken: t.access_token!,
    refreshToken: t.refresh_token ?? prior?.refreshToken ?? null,
    expiresAt: typeof t.expires_in === "number" ? now + t.expires_in * 1000 : null,
    refreshExpiresAt: typeof t.refresh_token_expires_in === "number" ? now + t.refresh_token_expires_in * 1000 : t.refresh_token ? null : (prior?.refreshExpiresAt ?? null),
    state: "ok",
  };
}

function view(row: GitAccountRow): GitAccount {
  return { provider: row.provider, login: row.login, state: row.state };
}
