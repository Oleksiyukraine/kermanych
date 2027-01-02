import { describe, expect, it } from "vitest";
import { accountServesUrl, detectGitProvider, gitProviderOf, isGitProvider, parsePullUrl, parseRemote, pullWebUrl, tokenUsername } from "../src/git-provider";

// docs/specs/2026-12-07-git-providers.md, decision 2: the provider a remote's host says.
describe("detectGitProvider", () => {
  it.each([
    ["https://github.com/o/r.git", "github"],
    ["git@github.com:o/r.git", "github"],
    ["git@github.com-work:o/r.git", "github"],
    ["ssh://git@github.com-work/o/r.git", "github"],
    ["https://gitlab.com/g/sub/r.git", "gitlab"],
    ["git@gitlab.com:g/r.git", "gitlab"],
    ["https://gitlab.example.org/g/r.git", "gitlab"],
    ["ssh://git@gitlab.example.org:2222/g/r.git", "gitlab"],
    ["https://bitbucket.org/ws/r.git", "bitbucket"],
    ["git@bitbucket.org:ws/r.git", "bitbucket"],
    ["https://user@bitbucket.org/ws/r.git", "bitbucket"],
  ])("%s is %s", (url, want) => {
    expect(detectGitProvider(url)).toBe(want);
  });

  it.each(["https://git.company.com/o/r.git", "https://github.com.evil.example/o/r.git", "https://mygitlab.com/o/r.git", "", null, undefined])(
    "%s says nothing",
    (url) => {
      expect(detectGitProvider(url)).toBeUndefined();
    },
  );

  it("an explicit choice wins over the remote", () => {
    expect(gitProviderOf("gitlab", "https://git.company.com/o/r.git")).toBe("gitlab");
    expect(gitProviderOf(undefined, "https://github.com/o/r.git")).toBe("github");
    expect(gitProviderOf(null, "https://git.company.com/o/r.git")).toBeUndefined();
  });

  it("guards the id", () => {
    expect(isGitProvider("bitbucket")).toBe(true);
    expect(isGitProvider("gitea")).toBe(false);
    expect(isGitProvider(undefined)).toBe(false);
  });
});

describe("parseRemote", () => {
  it.each([
    ["https://github.com/o/r.git", "o/r"],
    ["https://github.com/o/r", "o/r"],
    ["https://github.com/o/r/", "o/r"],
    ["https://x-access-token@github.com/o/r.git", "o/r"],
    ["git@github.com:o/r.git", "o/r"],
    ["git@github.com:o/r", "o/r"],
    ["ssh://git@github.com/o/r.git", "o/r"],
    ["ssh://git@github.com/o/my.repo.git", "o/my.repo"],
    ["ssh://git@github.com-work/o/r.git", "o/r"],
  ])("reads the GitHub remote %s", (url, path) => {
    expect(parseRemote(url)).toEqual({ provider: "github", host: "github.com", path });
  });

  it("keeps the case of an ssh-alias remote's path", () => {
    expect(parseRemote("git@github.com-kermanych:Oleksiyukraine/kermanych.git")).toEqual({ provider: "github", host: "github.com", path: "Oleksiyukraine/kermanych" });
  });

  it("reads GitLab subgroups and a self-managed server's https port", () => {
    expect(parseRemote("https://gitlab.com/g/sub/deep/r.git")).toEqual({ provider: "gitlab", host: "gitlab.com", path: "g/sub/deep/r" });
    expect(parseRemote("git@gitlab.com:g/sub/r.git")).toEqual({ provider: "gitlab", host: "gitlab.com", path: "g/sub/r" });
    expect(parseRemote("https://gitlab.example.org:8443/g/r.git")).toEqual({ provider: "gitlab", host: "gitlab.example.org:8443", path: "g/r" });
    // An ssh port is not the web one.
    expect(parseRemote("ssh://git@gitlab.example.org:2222/g/r.git")).toEqual({ provider: "gitlab", host: "gitlab.example.org", path: "g/r" });
  });

  it("reads Bitbucket and an unknown host with an explicit provider", () => {
    expect(parseRemote("https://me@bitbucket.org/ws/slug.git")).toEqual({ provider: "bitbucket", host: "bitbucket.org", path: "ws/slug" });
    expect(parseRemote("https://git.company.com/g/sub/r.git", "gitlab")).toEqual({ provider: "gitlab", host: "git.company.com", path: "g/sub/r" });
  });

  it.each([
    "https://git.company.com/o/r.git",
    "https://github.com.evil.example/o/r.git",
    "git@github.com.evil.example:o/r.git",
    "https://github.com/o",
    "https://github.com/o/r/extra",
    "https://bitbucket.org/ws/a/b.git",
    "",
  ])("refuses %s", (url) => {
    expect(parseRemote(url)).toBeNull();
  });
});

describe("parsePullUrl", () => {
  it("reads each provider's pull-request URL", () => {
    expect(parsePullUrl("https://github.com/o/r/pull/42")).toEqual({ provider: "github", host: "github.com", path: "o/r", number: 42 });
    expect(parsePullUrl("https://github.com/o/r/pull/42/files")).toEqual({ provider: "github", host: "github.com", path: "o/r", number: 42 });
    expect(parsePullUrl("https://gitlab.com/g/sub/r/-/merge_requests/3")).toEqual({ provider: "gitlab", host: "gitlab.com", path: "g/sub/r", number: 3 });
    expect(parsePullUrl("https://bitbucket.org/ws/slug/pull-requests/7/overview")).toEqual({ provider: "bitbucket", host: "bitbucket.org", path: "ws/slug", number: 7 });
  });

  it("recognises a self-managed GitLab by its path", () => {
    expect(parsePullUrl("https://git.company.com/g/r/-/merge_requests/9")).toEqual({ provider: "gitlab", host: "git.company.com", path: "g/r", number: 9 });
  });

  it("refuses a provider that disagrees, other pages and unknown hosts", () => {
    expect(parsePullUrl("https://gitlab.com/g/r/-/merge_requests/3", "github")).toBeNull();
    expect(parsePullUrl("https://github.com/o/r/pull/3", "bitbucket")).toBeNull();
    expect(parsePullUrl("https://github.com/o/r/pull/3", "github")).not.toBeNull();
    expect(parsePullUrl("https://github.com/o/r/issues/3")).toBeNull();
    expect(parsePullUrl("https://ghe.example.com/o/r/pull/3")).toBeNull();
    expect(parsePullUrl("")).toBeNull();
  });

  it("round-trips through pullWebUrl", () => {
    for (const url of ["https://github.com/o/r/pull/1", "https://gitlab.com/g/s/r/-/merge_requests/2", "https://bitbucket.org/w/s/pull-requests/3"])
      expect(pullWebUrl(parsePullUrl(url)!)).toBe(url);
  });
});

// docs/specs/2027-01-02-restrict-git-token-to-provider-host.md: where an account's token may go.
describe("accountServesUrl", () => {
  it.each([
    ["github", "https://github.com/o/r.git"],
    ["github", " HTTPS://GitHub.com/o/r.git "],
    ["github", "https://github.com:443/o/r.git"],
    ["github", "https://me@github.com/o/r.git"],
    ["gitlab", "https://gitlab.com/g/sub/r.git"],
    ["bitbucket", "https://me@bitbucket.org/ws/slug.git"],
  ] as const)("%s serves %s", (provider, url) => {
    expect(accountServesUrl(provider, url)).toBe(true);
  });

  it.each([
    ["github", "http://github.com/o/r.git"],
    ["github", "git@github.com:o/r.git"],
    ["github", "ssh://git@github.com/o/r.git"],
    ["github", "https://evil.example/x.git"],
    ["github", "https://github.com@evil.example/x.git"],
    ["github", "https://github.com:443@evil.example/x.git"],
    // git reads the host after the `@`; `new URL` takes the backslash for a slash.
    ["github", "https://github.com\\@evil.example/x.git"],
    ["github", "https://git\thub.com/o/r.git"],
    // To git this is ssh to a host named `https`.
    ["github", "https:github.com/o/r.git"],
    ["github", "https://github.com-x/o/r.git"],
    ["github", "https://github.com.evil.example/o/r.git"],
    ["github", "https://gitlab.com/g/r.git"],
    ["gitlab", "https://gitlab.company.com/g/r.git"],
    ["github", "/srv/git/r.git"],
    ["github", "https://"],
    ["github", ""],
  ] as const)("%s does not serve %j", (provider, url) => {
    expect(accountServesUrl(provider, url)).toBe(false);
  });
});

describe("tokenUsername", () => {
  it("names the username git authenticates a token with, per provider", () => {
    expect(tokenUsername("github")).toBe("x-access-token");
    expect(tokenUsername("gitlab")).toBe("oauth2");
    expect(tokenUsername("bitbucket")).toBe("x-token-auth");
    expect(tokenUsername(undefined)).toBe("x-access-token");
  });
});
