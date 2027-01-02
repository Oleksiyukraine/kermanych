// apps/api/src/git/git-credentials.ts
// The environment every git call that talks to a remote on the api's own behalf runs with: the
// «Синергія» push (WorktreeService.pushBranch) and the project wizard's ls-remote and clone
// (docs/specs/2026-11-18-first-run-and-project-wizard.md, decision 6). The project's GIT_TOKEN
// reaches git as a credential helper through the environment — never the command line, the URL
// or the output — so an https remote authenticates as the project's account and the clone's
// `origin` stays token-free. Without a token, and over SSH, the machine's own credentials do.
// No call may ever wait on a prompt: the api has no terminal to answer it.
import { detectGitProvider, tokenUsername, type GitProvider } from "@kermanych/core";

// `ssh://…` or the scp form `user@host:path` (a `C:\` drive is not one).
export function isSshUrl(url: string): boolean {
  const s = url.trim();
  if (/^ssh:\/\//i.test(s) || /^git\+ssh:\/\//i.test(s) || /^ssh\+git:\/\//i.test(s)) return true;
  return !s.includes("://") && /^(?:[^@/\s]+@)?[^:/\s]{2,}:/.test(s);
}

// What ssh runs with when the operator has not chosen otherwise: never ask (a passphrase, a
// password), and take a first-seen host key instead of asking about it — a changed one is still
// refused.
const BATCH_SSH = "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new";

// `process.env` plus: no terminal prompt; with `token` and an http(s) `url`, a credential helper
// that answers with it for that URL's host alone (the machine's helpers are reset for the host
// first, so a stale keychain entry cannot win) — whatever other host git ends up talking to, by a
// redirect or a rewritten remote, never sees it. The host and not the path: a renamed repository
// redirects to another path of the same host. For an ssh `url`, no helper, and a batch-mode ssh
// unless the environment already names its own GIT_SSH_COMMAND. The username a
// token authenticates with differs per provider (core tokenUsername): the project's own provider
// when the caller knows it — a self-managed GitLab's host may say nothing — else the one the
// remote's host says (docs/specs/2026-12-07-git-providers.md, decision 10).
export function credentialEnv(token: string, url?: string, provider?: GitProvider): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const remote = token && url ? httpUrl(url) : undefined;
  if (remote)
    Object.assign(env, {
      KERMANYCH_GIT_TOKEN: token,
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: `credential.${remote.protocol}//${remote.host}.helper`,
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: `credential.${remote.protocol}//${remote.host}.helper`,
      GIT_CONFIG_VALUE_1: `!f() { test "$1" = get && echo username=${tokenUsername(provider ?? detectGitProvider(url))} && echo "password=$KERMANYCH_GIT_TOKEN"; }; f`,
    });
  if (url && isSshUrl(url) && !env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = BATCH_SSH;
  return env;
}

// One repository of an agent session git should authenticate to as the project's account: its
// `origin`, the project's provider (else the one the URL's host says), and either the project's
// own `GIT_TOKEN`, or — a project on a connected Git account (docs/specs/2026-12-22-git-account-
// sign-in.md, decision 16) — `ask`: the local api's URL that answers with the account's current
// token. An account token lives 2–8 hours, longer sessions outlive it, so it is never handed over
// at spawn: the helper asks at every git call, with the session's bearer (`askBearer` below).
export type OriginCredential = { url: string; provider?: GitProvider } & ({ token: string } | { ask: string });

// The variable carrying the session's bearer for every `ask` helper of one environment.
export const GIT_ASK_TOKEN_ENV = "KERMANYCH_GIT_ASK_TOKEN";

// What an agent's own git needs to push and fetch as the project's account without ever reading
// the token (docs/specs/2026-12-16-session-secrets.md): for each https `origin`, a credential
// helper scoped to that URL — git matches `credential.<url>.*` against the repository it talks
// to, so the machine's helpers are reset for that repository only and keep answering for every
// other one (another repository without a token, a read-only copy, an ssh remote). Both the URL
// with `.git` and without it, since git matches the path exactly. The token rides its own
// variable, `KERMANYCH_GIT_TOKEN_<n>`, never the command line: omp hides the values of such
// variables from the model. An `ask` repository's helper runs `curl` against its URL
// (`KERMANYCH_GIT_ASK_<n>`) with `askBearer` (GIT_ASK_TOKEN_ENV); the api answers in git's own
// `username=… / password=…` lines, and nothing (a failed request) when it has no token to give.
// Appended after any `GIT_CONFIG_*` entries `base` already has.
export function originCredentialEnv(repos: readonly OriginCredential[], base: NodeJS.ProcessEnv = process.env, askBearer?: string): Record<string, string> {
  const env: Record<string, string> = {};
  let n = Number(base.GIT_CONFIG_COUNT) || 0;
  const add = (key: string, value: string) => {
    env[`GIT_CONFIG_KEY_${n}`] = key;
    env[`GIT_CONFIG_VALUE_${n}`] = value;
    n++;
  };
  repos.forEach((r, i) => {
    const scope = httpsScope(r.url);
    if (!scope) return;
    let helper: string;
    if ("ask" in r) {
      if (!r.ask || !askBearer) return;
      const variable = `KERMANYCH_GIT_ASK_${i}`;
      env[variable] = r.ask;
      env[GIT_ASK_TOKEN_ENV] = askBearer;
      helper = `!f() { test "$1" = get && curl -fsS -m 20 -H "Authorization: Bearer $${GIT_ASK_TOKEN_ENV}" "$${variable}"; }; f`;
    } else {
      if (!r.token) return;
      const variable = `KERMANYCH_GIT_TOKEN_${i}`;
      env[variable] = r.token;
      helper = `!f() { test "$1" = get && echo username=${tokenUsername(r.provider ?? detectGitProvider(r.url))} && echo "password=$${variable}"; }; f`;
    }
    for (const url of [scope, `${scope}.git`]) {
      add(`credential.${url}.helper`, "");
      add(`credential.${url}.helper`, helper);
    }
  });
  if (n !== (Number(base.GIT_CONFIG_COUNT) || 0)) env.GIT_CONFIG_COUNT = String(n);
  return env;
}

// `scheme://host[:port]/path` of an http(s) remote, without credentials, a trailing slash or
// `.git`; undefined for ssh and anything unparsable.
function httpsScope(url: string): string | undefined {
  const u = httpUrl(url);
  const path = u?.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  return u && path ? `${u.protocol}//${u.host}${path}` : undefined;
}

// An http(s) remote parsed; undefined for ssh, a local path and anything unparsable.
function httpUrl(url: string): URL | undefined {
  if (!/^https?:\/\//i.test(url.trim())) return undefined;
  try {
    return new URL(url.trim());
  } catch {
    return undefined;
  }
}

// `text` with every occurrence of `token` masked: git echoes URLs and helper output in its
// errors, and none of it may carry the secret back to the UI or a log.
export function scrubToken(text: string, token?: string): string {
  return token ? text.split(token).join("***") : text;
}
