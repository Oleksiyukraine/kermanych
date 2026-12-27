import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carriedSecrets, distinctSecrets, dotenvSecrets, dropLoneSessionSecrets, screenSecrets, SECRETS_FILE_MARK, writeSessionSecrets } from "../src/secrets/session-secrets";
import { originCredentialEnv } from "../src/git/git-credentials";

// The real git, counted: how many run now, the most that ran at once, and all of them.
const gits = vi.hoisted(() => ({ now: 0, peak: 0, total: 0 }));
vi.mock("../src/git/run-git", async (original) => {
  const real = await original<typeof import("../src/git/run-git")>();
  const runGit: typeof real.runGit = async (...args) => {
    gits.total++;
    gits.peak = Math.max(gits.peak, ++gits.now);
    try {
      return await real.runGit(...args);
    } finally {
      gits.now--;
    }
  };
  return { ...real, runGit };
});

// «Секрети під замком» (docs/specs/2026-12-16-session-secrets.md): what Kermanych put within the
// agent's reach goes to omp's `.omp/secrets.yml`, and git authenticates per `origin` from the
// child's environment.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-secrets-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => execFileSync("git", args, { cwd, encoding: "utf8", ...(env ? { env } : {}) });

describe("which values are secrets", () => {
  test("secret-named variables and connection-URL passwords, not ordinary settings", () => {
    const text = [
      "PORT=3000",
      "NODE_ENV=development",
      "API_URL=http://localhost:3000/api",
      "JWT_SECRET=jwt-secret-value-1",
      'GIT_TOKEN="ghp_abcdefghijklmnop"',
      "DB_PASS=dbpass-value",
      "DB_ATLAS_URI=mongodb+srv://fayno:Pa%24sw0rd-long@cluster0.example.net/app",
      "STRIPE_PUBLISHABLE=pk_live_notasecretname",
    ].join("\n");
    expect(dotenvSecrets(text)).toEqual([
      { label: "JWT_SECRET", value: "jwt-secret-value-1" },
      { label: "GIT_TOKEN", value: "ghp_abcdefghijklmnop" },
      { label: "DB_PASS", value: "dbpass-value" },
      { label: "DB_ATLAS_URI:password", value: "Pa%24sw0rd-long" },
      { label: "DB_ATLAS_URI:password", value: "Pa$sw0rd-long" },
    ]);
  });

  test("a variable an MCP server takes is a secret whatever its name", () => {
    expect(dotenvSecrets("LINEAR=lin_api_value_123\nOTHER=plain-value-123", new Set(["LINEAR"]))).toEqual([{ label: "LINEAR", value: "lin_api_value_123" }]);
  });

  test("every carried file is read; one outside the folder or missing is skipped", () => {
    writeFileSync(join(dir, ".env"), "API_KEY=key-value-from-root\n");
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    writeFileSync(join(dir, "apps", "api", ".env"), "SESSION_SECRET=nested-secret-value\n");
    writeFileSync(join(dir, "..", "kmq-outside.env"), "API_KEY=outside-value-123\n");
    try {
      const found = carriedSecrets(dir, [".env", "apps/api/.env", "../kmq-outside.env", "missing.env", "apps"]);
      expect(found.map((s) => s.value)).toEqual(["key-value-from-root", "nested-secret-value"]);
    } finally {
      rmSync(join(dir, "..", "kmq-outside.env"), { force: true });
    }
  });

  test("one entry per value, and none omp would not hide", () => {
    const list = distinctSecrets([
      { label: "GIT_TOKEN", value: "ghp_same_value" },
      { label: "GH_TOKEN", value: "ghp_same_value" },
      { label: "tester:Admin", value: "short" },
    ]);
    expect(list).toEqual([{ label: "GIT_TOKEN", value: "ghp_same_value" }]);
  });
});

describe("what is left unhidden", () => {
  const commit = (cwd: string) => {
    git(cwd, ["add", "-A"]);
    git(cwd, ["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "init"]);
  };
  beforeEach(() => git(dir, ["-c", "init.defaultBranch=dev", "init", "-q"]));

  test("a value the tracked code has and a short word or number are skipped; a long token stays hidden", async () => {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "login.ts"), 'export const field = "password";\nconst db = "postgres://app:shop-db-pass-1@localhost/app";\n');
    // Only in a carried file, even a tracked one: that is the file the lock is for.
    writeFileSync(join(dir, ".env"), "API_KEY=key-only-in-env-1\n");
    commit(dir);
    // In a file git does not track: not the code.
    writeFileSync(join(dir, "notes.txt"), "sk_live_untracked_value\n");
    const other = mkdtempSync(join(tmpdir(), "kmq-secrets-other-"));
    try {
      git(other, ["-c", "init.defaultBranch=dev", "init", "-q"]);
      writeFileSync(join(other, "app.ts"), "const host = 'api.dev.platinumcommerce.com';\n");
      commit(other);

      const { hidden, skipped } = await screenSecrets(
        [
          { label: "GIT_TOKEN", value: "ghp_abcdefghijklmnop" },
          { label: "DATABASE_URL:password", value: "shop-db-pass-1" },
          { label: "API_KEY", value: "key-only-in-env-1" },
          { label: "STRIPE_KEY", value: "sk_live_untracked_value" },
          { label: "tester:admin", value: "password" },
          { label: "tester:pin", value: "12345678" },
          { label: "SHOP_PASSWORD", value: "platinumcommerce" },
          { label: "PEM_KEY", value: "line-one-of-key\nexport const field" },
        ],
        [
          { dir, carryFiles: [".env", "../outside.env"] },
          { dir: other, carryFiles: [".env"] },
        ],
      );
      expect(hidden.map((s) => s.label)).toEqual(["GIT_TOKEN", "API_KEY", "STRIPE_KEY", "PEM_KEY"]);
      expect(skipped).toEqual([
        { label: "DATABASE_URL:password", reason: "in-code" },
        { label: "tester:admin", reason: "weak" },
        { label: "tester:pin", reason: "weak" },
        { label: "SHOP_PASSWORD", reason: "in-code" },
      ]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  // PR 457: a research chat on a workspace of several projects started hundreds of greps at once.
  test("many values over many repositories run a few greps at a time, none past the first match", async () => {
    const secrets = Array.from({ length: 10 }, (_, i) => ({ label: `KEY_${i}`, value: `secret-value-number-${i}` }));
    writeFileSync(join(dir, "app.ts"), `const leaked = "${secrets[3]!.value}";\n`);
    commit(dir);
    Object.assign(gits, { now: 0, peak: 0, total: 0 });
    const { hidden, skipped } = await screenSecrets(secrets, [dir, dir, dir, dir].map((d) => ({ dir: d, carryFiles: [".env"] })));
    expect(gits.peak).toBeLessThanOrEqual(8);
    expect(gits.total).toBe(9 * 4 + 1);
    expect(hidden.map((s) => s.label)).toEqual(secrets.filter((_, i) => i !== 3).map((s) => s.label));
    expect(skipped).toEqual([{ label: "KEY_3", reason: "in-code" }]);
  });

  test("a folder git cannot grep hides everything that is not weak", async () => {
    const { hidden, skipped } = await screenSecrets([{ label: "GIT_TOKEN", value: "ghp_abcdefghijklmnop" }], [{ dir: join(dir, "gone"), carryFiles: [".env"] }]);
    expect(hidden.map((s) => s.label)).toEqual(["GIT_TOKEN"]);
    expect(skipped).toEqual([]);
  });
});

describe(".omp/secrets.yml", () => {
  const path = () => join(dir, ".omp", "secrets.yml");
  beforeEach(() => git(dir, ["-c", "init.defaultBranch=dev", "init", "-q"]));

  test("is written for the owner only, kept out of git, and read by omp as a list", async () => {
    const labels = await writeSessionSecrets(dir, [{ label: "GIT_TOKEN", value: 'ghp_"quoted": value' }]);
    expect(labels).toEqual(["GIT_TOKEN"]);
    const text = readFileSync(path(), "utf8");
    expect(text.startsWith(SECRETS_FILE_MARK)).toBe(true);
    expect(JSON.parse(text.split("\n").filter((l) => !l.startsWith("#")).join("\n"))).toEqual([
      { type: "plain", content: 'ghp_"quoted": value', friendlyName: "GIT_TOKEN" },
    ]);
    expect(statSync(path()).mode & 0o777).toBe(0o600);
    expect(git(dir, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
    // A second start adds no second rule.
    await writeSessionSecrets(dir, [{ label: "JWT_SECRET", value: "jwt-secret-value-1" }]);
    expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8").split("\n").filter((l) => l === "/.omp/secrets.yml")).toHaveLength(1);
  });

  test("the operator's own file is left as it is", async () => {
    mkdirSync(join(dir, ".omp"));
    writeFileSync(path(), "- type: plain\n  content: mine-own-secret\n");
    expect(await writeSessionSecrets(dir, [{ label: "GIT_TOKEN", value: "ghp_abcdefghijklmnop" }])).toBeUndefined();
    expect(readFileSync(path(), "utf8")).toBe("- type: plain\n  content: mine-own-secret\n");
  });

  test("Kermanych's file goes when nothing is left to hide", async () => {
    await writeSessionSecrets(dir, [{ label: "GIT_TOKEN", value: "ghp_abcdefghijklmnop" }]);
    expect(await writeSessionSecrets(dir, [])).toEqual([]);
    expect(() => statSync(path())).toThrow();
  });
});

// A multi-repo session folder whose worktrees are gone: only Kermanych's own file is cleared away.
describe("a session folder's leftover secrets", () => {
  const folder = () => join(dir, "session");
  const path = () => join(folder(), ".omp", "secrets.yml");

  test("Kermanych's file and `.omp/` go once nothing else is left", async () => {
    await writeSessionSecrets(folder(), [{ label: "JWT_SECRET", value: "jwt-secret-value-1" }]);
    await dropLoneSessionSecrets(folder());
    expect(readdirSync(folder())).toEqual([]);
  });

  test("Kermanych's file and an interrupted write's copy go whatever else is left; the other entries stay", async () => {
    await writeSessionSecrets(folder(), [{ label: "JWT_SECRET", value: "jwt-secret-value-1" }]);
    writeFileSync(join(folder(), ".DS_Store"), "");
    writeFileSync(join(folder(), "notes.md"), "the agent's\n");
    writeFileSync(join(folder(), ".omp", "secrets.yml.123-abc.tmp"), "JWT_SECRET=jwt-secret-value-1");
    writeFileSync(join(folder(), ".omp", "config.yml"), "mine\n");
    await dropLoneSessionSecrets(folder());
    expect(readdirSync(folder()).sort()).toEqual([".DS_Store", ".omp", "notes.md"]);
    expect(readdirSync(join(folder(), ".omp"))).toEqual(["config.yml"]);
  });

  test("a folder that still holds a worktree, or the operator's own file, is left as it is", async () => {
    await writeSessionSecrets(folder(), [{ label: "JWT_SECRET", value: "jwt-secret-value-1" }]);
    mkdirSync(join(folder(), "be"));
    writeFileSync(join(folder(), "be", ".git"), "gitdir: /elsewhere\n");
    await dropLoneSessionSecrets(folder());
    expect(readFileSync(path(), "utf8")).toContain("jwt-secret-value-1");

    rmSync(join(folder(), "be"), { recursive: true });
    writeFileSync(path(), "- type: plain\n  content: mine-own-secret\n");
    await dropLoneSessionSecrets(folder());
    expect(readFileSync(path(), "utf8")).toBe("- type: plain\n  content: mine-own-secret\n");
  });
});

describe("git credentials per origin", () => {
  // The machine's own helper, as a system config would have it (osxkeychain on a Mac).
  let env: NodeJS.ProcessEnv;
  beforeEach(() => {
    git(dir, ["-c", "init.defaultBranch=dev", "init", "-q"]);
    writeFileSync(join(dir, "system.cfg"), '[credential]\n\thelper = "!f() { test \\"$1\\" = get && echo username=ambient && echo password=ambient-pw; }; f"\n');
    env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_SYSTEM: join(dir, "system.cfg"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  });
  const fill = (url: string, extra: Record<string, string>) => {
    const out = execFileSync("git", ["credential", "fill"], { cwd: dir, encoding: "utf8", input: `url=${url}\n\n`, env: { ...env, ...extra } });
    return Object.fromEntries(out.trim().split("\n").map((l) => l.split("=", 2) as [string, string]));
  };

  test("a repository's origin gets its project's token, with or without `.git`; other URLs keep the machine's helper", () => {
    const extra = originCredentialEnv([{ url: "https://x-access-token:old@github.com/acme/app.git", token: "ghp_project_token" }], env);
    expect(fill("https://github.com/acme/app.git", extra)).toMatchObject({ username: "x-access-token", password: "ghp_project_token" });
    expect(fill("https://github.com/acme/app", extra)).toMatchObject({ username: "x-access-token", password: "ghp_project_token" });
    expect(fill("https://github.com/acme/other.git", extra)).toMatchObject({ username: "ambient", password: "ambient-pw" });
  });

  test("each repository its own token and its provider's username; an ssh origin gets nothing", () => {
    const extra = originCredentialEnv(
      [
        { url: "https://github.com/acme/web.git", token: "ghp_web_token" },
        { url: "https://git.acme.dev/group/api.git", token: "glpat_api_token", provider: "gitlab" },
        { url: "git@github.com:acme/mobile.git", token: "ghp_mobile_token" },
      ],
      { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Kept" },
    );
    expect(extra.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(Object.values(extra).join("\n")).not.toContain("ghp_mobile_token");
    const all = { ...extra, GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Kept" };
    expect(fill("https://github.com/acme/web.git", all)).toMatchObject({ username: "x-access-token", password: "ghp_web_token" });
    expect(fill("https://git.acme.dev/group/api.git", all)).toMatchObject({ username: "oauth2", password: "glpat_api_token" });
    expect(git(dir, ["config", "user.name"], { ...env, ...all }).trim()).toBe("Kept");
  });

  test("no token, no entries", () => {
    expect(originCredentialEnv([{ url: "https://github.com/acme/app.git", token: "" }], env)).toEqual({});
  });

  // «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md, decision 16): an account's token
  // expires within hours, so the helper asks the api at every call, with the session's bearer.
  test("an account repository's helper asks the api for the current token with the session's bearer", async () => {
    const tokens = ["ghu_first", "ghu_renewed"];
    const server = createServer((req, res) => {
      if (req.headers.authorization !== "Bearer session-bearer" || !req.url?.includes("project=p1")) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" }).end(`username=x-access-token\npassword=${tokens.shift()}\n`);
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;
    const port = (server.address() as AddressInfo).port;
    const fillAsync = (url: string, extra: Record<string, string>): Promise<Record<string, string>> => {
      const { promise, resolve, reject } = Promise.withResolvers<Record<string, string>>();
      const p = execFile("git", ["credential", "fill"], { cwd: dir, env: { ...env, ...extra } }, (err, out) =>
        err ? reject(err) : resolve(Object.fromEntries(out.trim().split("\n").map((l) => l.split("=", 2) as [string, string]))),
      );
      p.stdin!.end(`url=${url}\n\n`);
      return promise;
    };
    try {
      const ask = `http://127.0.0.1:${port}/api/git/credential?project=p1`;
      const extra = originCredentialEnv([{ url: "https://github.com/acme/app.git", provider: "github", ask }], env, "session-bearer");
      expect(Object.values(extra).join("\n")).not.toContain("ghu_");
      expect(await fillAsync("https://github.com/acme/app.git", extra)).toMatchObject({ username: "x-access-token", password: "ghu_first" });
      expect(await fillAsync("https://github.com/acme/app.git", extra)).toMatchObject({ password: "ghu_renewed" });
      expect(await fillAsync("https://github.com/acme/other.git", extra)).toMatchObject({ username: "ambient" });
      const stranger = originCredentialEnv([{ url: "https://github.com/acme/app.git", ask }], env, "wrong-bearer");
      await expect(fillAsync("https://github.com/acme/app.git", stranger)).rejects.toThrow();
    } finally {
      server.close();
    }
  });
});
