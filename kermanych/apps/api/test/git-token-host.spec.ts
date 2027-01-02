import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { credentialEnv } from "../src/git/git-credentials";
import type { GitSetupService } from "../src/git/git-setup.service";
import type { GitAccountService } from "../src/git-account/git-account.service";
import { GitController } from "../src/http/git.controller";
import { WorktreeService } from "../src/worktree/worktree.service";

// docs/specs/2027-01-02-restrict-git-token-to-provider-host.md: a git token reaches the host it is
// for and no other, whatever host the remote URL, a redirect or a teammate's project names.

const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

describe("the token on the wire", () => {
  let dir: string;
  const servers: Server[] = [];

  // Real git without this machine's own helpers and askpass, which would answer a 401 by themselves.
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kmq-token-host-"));
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null");
    vi.stubEnv("GIT_ASKPASS", undefined);
    vi.stubEnv("SSH_ASKPASS", undefined);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(servers.splice(0).map((s) => once(s.close(), "close")));
    rmSync(dir, { recursive: true, force: true });
  });

  // A host that answers every request with 401, except the paths it redirects, and records what
  // came in `Authorization`.
  async function host(redirects: Record<string, string> = {}): Promise<{ url: string; seen: string[]; asked: () => number }> {
    const seen: string[] = [];
    let asked = 0;
    const server = createServer((req, res) => {
      asked++;
      if (req.headers.authorization) seen.push(req.headers.authorization);
      const from = Object.keys(redirects).find((p) => req.url!.startsWith(p));
      if (from) res.writeHead(301, { Location: redirects[from]! + req.url!.slice(from.length) }).end();
      else res.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' }).end();
    });
    servers.push(server);
    await once(server.listen(0, "127.0.0.1"), "listening");
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, asked: () => asked };
  }

  // Resolves however git ends: these hosts refuse every credential.
  const lsRemote = (url: string, env: NodeJS.ProcessEnv) =>
    promisify(execFile)("git", ["ls-remote", "--", url], { cwd: dir, env, timeout: 15_000 }).catch(() => undefined);

  it("does not reach a host other than the one it is for", async () => {
    const evil = await host();
    await lsRemote(`${evil.url}/x.git`, credentialEnv("tok", "https://github.com/o/r.git"));
    expect(evil.asked()).toBeGreaterThan(0);
    expect(evil.seen).toEqual([]);
  });

  it("reaches its own host", async () => {
    const own = await host();
    await lsRemote(`${own.url}/o/r.git`, credentialEnv("tok", `${own.url}/o/r.git`, "github"));
    expect(own.seen).toContain(basic("x-access-token", "tok"));
  });

  it("follows a renamed repository on the same host, and no redirect to another one", async () => {
    const other = await host();
    const own = await host({ "/o/old.git": "/o/new.git", "/o/away.git": `${other.url}/x.git` });
    await lsRemote(`${own.url}/o/old.git`, credentialEnv("tok", `${own.url}/o/old.git`, "github"));
    expect(own.seen).toContain(basic("x-access-token", "tok"));

    await lsRemote(`${own.url}/o/away.git`, credentialEnv("tok", `${own.url}/o/away.git`, "github"));
    expect(other.asked()).toBeGreaterThan(0);
    expect(other.seen).toEqual([]);
  });

  it("stays home for a URL git and `new URL` read differently", async () => {
    const evil = await host();
    const url = `http://github.com\\@${evil.url.slice("http://".length)}/x.git`;
    await lsRemote(url, credentialEnv("tok", url));
    expect(evil.asked()).toBeGreaterThan(0);
    // git itself presents the URL's own user info, `github.com\`; the token is not in it.
    expect(evil.seen.filter((a) => a !== basic("github.com\\", ""))).toEqual([]);
  });

  it("goes to origin's host when the project's provider is known", async () => {
    const own = await host();
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["remote", "add", "origin", `${own.url}/g/r.git`], { cwd: dir });
    expect(await new WorktreeService().fetchBranch(dir, "main", "tok", "gitlab")).toBe("failed");
    expect(own.seen).toContain(basic("oauth2", "tok"));
  });
});

describe("a wizard request on the connected account", () => {
  const req = { user: { id: "u1" } };
  const setup = () => {
    const accessToken = vi.fn(async () => "gho_account");
    const git = { remoteHead: vi.fn(async () => "main"), clone: vi.fn(async () => ({ jobId: "j" })) };
    return { accessToken, git, api: new GitController(git as unknown as GitSetupService, { accessToken } as unknown as GitAccountService) };
  };

  it.each([
    "https://evil.example/x.git",
    "https://github.com@evil.example/x.git",
    "https://github.com\\@evil.example/x.git",
    "https://github.com-x/o/r.git",
    "http://github.com/o/r.git",
    "git@github.com:o/r.git",
    "https://gitlab.com/g/r.git",
    undefined,
  ])("is refused for %s before the token is read or git runs", async (url) => {
    const { api, accessToken, git } = setup();
    const body = { url, provider: "github", account: true };
    const refused = { status: 400, message: "git_account_host_mismatch" };
    await expect(api.remoteHead(body, req)).rejects.toMatchObject(refused);
    await expect(api.clone({ ...body, parentDir: "/p", dirName: "r" }, req)).rejects.toMatchObject(refused);
    expect(accessToken).not.toHaveBeenCalled();
    expect(git.remoteHead).not.toHaveBeenCalled();
    expect(git.clone).not.toHaveBeenCalled();
  });

  it("works with the account's token on the provider's host", async () => {
    const { api, accessToken, git } = setup();
    const url = "https://github.com/o/r.git";
    expect(await api.remoteHead({ url, provider: "github", account: true }, req)).toEqual({ defaultBranch: "main" });
    await api.clone({ url, provider: "github", account: true, parentDir: "/p", dirName: "r" }, req);
    expect(accessToken).toHaveBeenCalledWith("github", "u1");
    expect(git.remoteHead).toHaveBeenCalledWith(url, "gho_account", "github");
    expect(git.clone).toHaveBeenCalledWith({ url, parentDir: "/p", dirName: "r", token: "gho_account", provider: "github" });
  });

  it("with a typed token, any host is the person's choice", async () => {
    const { api, git } = setup();
    await api.remoteHead({ url: "https://git.company.com/g/r.git", provider: "gitlab", token: "glpat" }, req);
    expect(git.remoteHead).toHaveBeenCalledWith("https://git.company.com/g/r.git", "glpat", "gitlab");
  });
});
