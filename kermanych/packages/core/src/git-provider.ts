// packages/core/src/git-provider.ts
// The git host a project's repository lives on (docs/specs/2026-12-07-git-providers.md): GitHub,
// GitLab (gitlab.com or a self-managed server) or Bitbucket Cloud. Like the AI provider
// (runtime.ts): a frozen tuple as the single source of truth, a derived union and a boundary guard.
// Unlike it, the provider belongs to the project, not the person: detected from the remote, or set
// on the project when the host's name says nothing (decision 2). Pure: no I/O.

export const GIT_PROVIDERS = ["github", "gitlab", "bitbucket"] as const;
export type GitProvider = (typeof GIT_PROVIDERS)[number];

export function isGitProvider(v: unknown): v is GitProvider {
  return typeof v === "string" && (GIT_PROVIDERS as readonly string[]).includes(v);
}

/** The provider's own name, the same in every language. */
export const GIT_PROVIDER_NAMES: Record<GitProvider, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket" };

/** The web host a provider has when nobody names another: GitLab's is only the default. */
export const GIT_PROVIDER_DEFAULT_HOST: Record<GitProvider, string> = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org" };

/**
 * A repository on its host. `host` is the web host the API is reached on (`github.com`,
 * `gitlab.example.com:8443`, `bitbucket.org`), lowercased; `path` is the repository's path there
 * with its case kept: `owner/repo` on GitHub, `group/subgroup/repo` on GitLab, `workspace/slug`
 * on Bitbucket.
 */
export type RepoRef = { provider: GitProvider; host: string; path: string };

/** A pull request (a GitLab merge request) of a repository. */
export type PullRef = RepoRef & { number: number };

type Parsed = { host: string; path: string; ssh: boolean };

// `host` (port kept for http(s), dropped for ssh: an ssh port is not the web one) and the path of
// a remote, without user info, `.git` or slashes around it. An `~/.ssh/config` alias host
// (`github.com-work`) is kept as written; `canonicalHost` folds the known ones back.
function splitRemote(url: string): Parsed | null {
  const s = url.trim();
  if (!s) return null;
  let host: string;
  let path: string;
  let ssh: boolean;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/?#]+)(\/[^?#]*)?/i.exec(s);
  if (scheme) {
    ssh = /ssh/i.test(scheme[1]!);
    host = scheme[2]!;
    if (ssh) host = host.replace(/:\d+$/, "");
    path = scheme[3] ?? "";
  } else {
    const scp = /^(?:[^@/\s]+@)?([^:/\s]{2,}):(.+)$/.exec(s);
    if (!scp) return null;
    ssh = true;
    host = scp[1]!;
    path = scp[2]!;
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!host || !path.includes("/")) return null;
  return { host: host.toLowerCase().replace(/^www\./, ""), path, ssh };
}

// A known host behind an ssh alias (`github.com-work`, `gitlab.com-me`) is that host.
function canonicalHost(host: string): string {
  const m = /^(github\.com|gitlab\.com|bitbucket\.org)-[\w-]+$/.exec(host);
  return m ? m[1]! : host;
}

/** The provider a host name says: undefined for one that says nothing (`git.company.com`). */
export function providerOfHost(host: string): GitProvider | undefined {
  const h = canonicalHost(host.toLowerCase().replace(/:\d+$/, ""));
  if (h === "github.com") return "github";
  if (h === "bitbucket.org") return "bitbucket";
  if (h === "gitlab.com" || h.startsWith("gitlab.")) return "gitlab";
  return undefined;
}

/** The provider a remote URL says, https or ssh; undefined when its host says nothing. */
export function detectGitProvider(url: string | undefined | null): GitProvider | undefined {
  const p = url ? splitRemote(url) : null;
  return p ? providerOfHost(p.host) : undefined;
}

/** A project's provider: the one set on it, else the one its remote says (decision 2). */
export function gitProviderOf(override: GitProvider | undefined | null, remoteUrl: string | undefined | null): GitProvider | undefined {
  return override ?? detectGitProvider(remoteUrl);
}

/**
 * The repository a remote URL names on `provider` (else the provider its host says). null when the
 * URL names no repository, or neither gives a provider. GitHub and Bitbucket take exactly
 * `owner/repo`; GitLab any depth of groups.
 */
export function parseRemote(url: string | undefined | null, provider?: GitProvider): RepoRef | null {
  const p = url ? splitRemote(url) : null;
  if (!p) return null;
  const host = canonicalHost(p.host);
  const prov = provider ?? providerOfHost(host);
  if (!prov) return null;
  if (prov !== "gitlab" && p.path.split("/").length !== 2) return null;
  return { provider: prov, host, path: p.path };
}

/**
 * The pull request a web URL names: GitHub `/<o>/<r>/pull/N`, GitLab `/<path>/-/merge_requests/N`,
 * Bitbucket `/<ws>/<slug>/pull-requests/N`. The URL's shape gives the provider (a self-managed
 * GitLab is recognised by `/-/merge_requests/`); `provider`, when given, must agree with it.
 */
export function parsePullUrl(url: string | undefined | null, provider?: GitProvider): PullRef | null {
  const m = /^https?:\/\/([^/\s?#]+)\/(.+?)\/(-\/merge_requests|pull-requests|pull)\/(\d+)(?:[/?#]\S*)?$/i.exec((url ?? "").trim());
  if (!m) return null;
  const host = m[1]!.toLowerCase().replace(/^www\./, "");
  const kind = m[3]!.toLowerCase();
  const prov: GitProvider | undefined =
    kind === "-/merge_requests" ? "gitlab" : kind === "pull-requests" ? "bitbucket" : providerOfHost(host) === "github" ? "github" : undefined;
  if (!prov || (provider && provider !== prov)) return null;
  const path = m[2]!.replace(/\.git$/i, "");
  if (prov !== "gitlab" && path.split("/").length !== 2) return null;
  return { provider: prov, host, path, number: Number(m[4]) };
}

/** The web URL of a repository. */
export function repoWebUrl(r: RepoRef): string {
  return `https://${r.host}/${r.path}`;
}

/** The web URL of a pull request. */
export function pullWebUrl(r: PullRef): string {
  const seg = r.provider === "gitlab" ? "-/merge_requests" : r.provider === "bitbucket" ? "pull-requests" : "pull";
  return `${repoWebUrl(r)}/${seg}/${r.number}`;
}

/**
 * The username a `GIT_TOKEN` authenticates git over https with: GitHub documents
 * `x-access-token` (any non-empty name works with a PAT), GitLab `oauth2`, Bitbucket's API and
 * access tokens `x-token-auth`. Unknown provider: GitHub's.
 */
export function tokenUsername(provider: GitProvider | undefined): string {
  return provider === "gitlab" ? "oauth2" : provider === "bitbucket" ? "x-token-auth" : "x-access-token";
}

/**
 * A git host account connected on this machine (docs/specs/2026-12-22-git-account-sign-in.md):
 * Kermanych's own registration on GitHub, gitlab.com or Bitbucket Cloud, signed in once.
 * `relogin`: the host no longer accepts its refresh token — the person signs in again.
 */
export type GitAccount = { provider: GitProvider; login: string; state: "ok" | "relogin" };

/** GitHub's device-flow step the person completes on github.com: the code to enter there. */
export type GitDeviceCode = { userCode: string; verificationUri: string; expiresIn: number; interval: number };

/**
 * What a project talks to its git host with (decisions 3 and 11): its own `GIT_TOKEN` (always
 * first), else the connected account of its provider, else nothing. `account` carries whether
 * the account can see the repository (`reachable`; unknown when it was not asked) and, for a
 * GitHub repository Kermanych's App is not installed on, the page that installs it.
 */
export type GitCredentialSource =
  | { kind: "token" }
  | { kind: "account"; provider: GitProvider; login: string; state: GitAccount["state"]; reachable?: boolean; installUrl?: string }
  | { kind: "none"; provider?: GitProvider; accountAvailable: boolean };

/** The hosts Kermanych's registrations live on: a self-managed GitLab keeps `GIT_TOKEN` (decision 7). */
export function accountHostOf(provider: GitProvider, host: string): boolean {
  return host === GIT_PROVIDER_DEFAULT_HOST[provider];
}

/**
 * Whether the connected account of `provider` may authenticate git to `url`: an https URL whose
 * literal host is the provider's own (docs/specs/2027-01-02-restrict-git-token-to-provider-host.md).
 * The account's token goes to whatever host this accepts, so unlike `parseRemote` it folds no ssh
 * alias and no `www.`. It also refuses what `new URL` and git read differently: for
 * `https://github.com\@evil.example/x.git` the former says github.com and git connects to evil.example.
 */
export function accountServesUrl(provider: GitProvider, url: string): boolean {
  const s = url.trim();
  if (!/^https:\/\/[^\s\\]+$/i.test(s)) return false;
  try {
    return accountHostOf(provider, new URL(s).hostname);
  } catch {
    return false;
  }
}
