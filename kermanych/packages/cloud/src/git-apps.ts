// Kermanych's own registrations on the three git hosts, for «Git-акаунти»
// (docs/specs/2026-12-22-git-account-sign-in.md, «Registrations»). Every value here is PUBLIC —
// a client id is what the host's consent page is opened with — so it is committed, like
// DEFAULT_CLOUD. The only secret (Bitbucket's) lives in the `git-oauth` Edge Function.
import type { SupabaseClient } from "@supabase/supabase-js";

export const GIT_APPS = {
  /** GitHub App «Kermanych Git»: device flow on, user tokens expire (8 h, refresh 6 months). */
  github: { clientId: "Iv23ligCpF7hAx84JU3B", slug: "kermanych-git" },
  /** gitlab.com application «Kermanych»: non-confidential, PKCE, scope `api`. */
  gitlab: { clientId: "aad1c19dc5ce5828fe2dddabb5caaee825e6da243c769b5836644723cef677bc" },
  /** Bitbucket OAuth client «Kermanych Git»: authorization code + refresh, secret in `git-oauth`. */
  bitbucket: { clientId: "VLMQhumjsCvMfqckXQhWTSK8NvCa2PM9" },
} as const;

/** Where a GitHub account or organisation installs Kermanych's App (the person picks the target there). */
export const GITHUB_APP_INSTALL_URL = `https://github.com/apps/${GIT_APPS.github.slug}/installations/new`;

/** The redirect gitlab.com and Bitbucket list: the desktop app's loopback (oauth-loopback.ts). */
export const GIT_OAUTH_REDIRECT = "http://localhost:53170/callback";

const EDGE_FUNCTION = "git-oauth";

/** A token pair as the Edge Function answers it; `expiresIn` in seconds. */
export type GitOAuthGrant = { accessToken: string; refreshToken: string | null; expiresIn: number | null };

/**
 * Thrown when Bitbucket refused the grant (`invalid_grant`: a spent or revoked refresh token, a
 * stale code): the account has to sign in again. Anything else is a plain Error.
 */
export class GitOAuthRefused extends Error {}

// Bitbucket's code exchange or refresh through the Edge Function, under the caller's JWT.
export async function bitbucketGrant(
  client: SupabaseClient,
  body: { action: "exchange"; code: string } | { action: "refresh"; refreshToken: string },
): Promise<GitOAuthGrant> {
  const { data, error } = await client.functions.invoke(EDGE_FUNCTION, { body });
  if (error) {
    let detail = error.message;
    let status = 0;
    const ctx = "context" in error ? error.context : undefined;
    if (ctx instanceof Response) {
      status = ctx.status;
      try {
        const j: unknown = await ctx.clone().json();
        if (j && typeof j === "object" && "error" in j && typeof j.error === "string") detail = j.error;
      } catch {
        // non-JSON body — keep the generic message
      }
    }
    if (status === 400 && detail !== "unknown action" && detail !== "invalid JSON body") throw new GitOAuthRefused(detail);
    throw new Error(detail);
  }
  return data as GitOAuthGrant;
}
