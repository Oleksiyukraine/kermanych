// git-oauth — the one piece of Kermanych's Git accounts that needs a secret
// (docs/specs/2026-12-22-git-account-sign-in.md, decisions 8 and 14). Bitbucket Cloud trades an
// authorization code and renews a token only with its OAuth client's secret, and «No secret key
// ever belongs on a machine running Kermanych». GitHub (device flow) and gitlab.com (PKCE) need no
// secret and never come here. Two actions:
//
//   • exchange — the code the desktop app's loopback caught → access + refresh token.
//   • refresh  — a refresh token → a new pair (Bitbucket rotates it on every use).
//
// SECURITY MODEL (do not weaken):
//   - verify_jwt = true (config.toml): only a signed-in Kermanych user reaches this code, so the
//     function is not an open token-exchange proxy for anyone who learns the client id.
//   - It stores nothing and LOGS NO TOKEN or code: only the action, the status and, for a refusal,
//     Bitbucket's OAuth `error` and `error_description` with the code or token we sent cut out. The
//     tokens go back to the caller's machine, which keeps them in its local registry.
//   - The secret lives in this function's own secrets (BITBUCKET_GIT_CLIENT_ID /
//     BITBUCKET_GIT_SECRET, `supabase secrets set` on the hosted project, supabase/functions/.env
//     locally) and never leaves it.
import { CORS_HEADERS, jsonResponse } from "../_shared/cors.ts";

const TOKEN_URL = "https://bitbucket.org/site/oauth2/access_token";

type Grant = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };

async function bitbucket(params: Record<string, string>): Promise<Response> {
  const id = Deno.env.get("BITBUCKET_GIT_CLIENT_ID");
  const secret = Deno.env.get("BITBUCKET_GIT_SECRET");
  if (!id || !secret) return jsonResponse(500, { error: "function not configured" });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15_000),
  });
  const grant = (await res.json().catch(() => ({}))) as Grant;
  const refused = !res.ok || !grant.access_token;
  const sent = params.code ?? params.refresh_token;
  console.log(
    JSON.stringify({
      action: params.grant_type,
      status: res.status,
      ...(refused ? { error: grant.error, description: grant.error_description?.replaceAll(sent, "…") } : {}),
    }),
  );
  if (refused) {
    // 400 `invalid_grant`: a spent or revoked refresh token, a stale code — the caller signs in again.
    return jsonResponse(res.status >= 500 ? 502 : 400, { error: grant.error ?? `bitbucket_${res.status}`, description: grant.error_description ?? "" });
  }
  return jsonResponse(200, {
    accessToken: grant.access_token,
    refreshToken: grant.refresh_token ?? null,
    expiresIn: typeof grant.expires_in === "number" ? grant.expires_in : null,
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse(405, { error: "method not allowed" });
  let body: { action?: unknown; code?: unknown; refreshToken?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: "invalid JSON body" });
  }
  try {
    if (body.action === "exchange" && typeof body.code === "string" && body.code)
      // No `redirect_uri`: the consent page is opened without one (authorizeUrl in the api's
      // git-account.service.ts), and the two requests must agree (RFC 6749 §4.1.3).
      return await bitbucket({ grant_type: "authorization_code", code: body.code });
    if (body.action === "refresh" && typeof body.refreshToken === "string" && body.refreshToken)
      return await bitbucket({ grant_type: "refresh_token", refresh_token: body.refreshToken });
    return jsonResponse(400, { error: "unknown action" });
  } catch (err) {
    console.log(JSON.stringify({ action: body.action, failed: (err as Error).name }));
    return jsonResponse(502, { error: "bitbucket_unreachable" });
  }
});
