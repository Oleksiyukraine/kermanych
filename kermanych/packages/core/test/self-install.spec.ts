// packages/core/test/self-install.spec.ts
// detectSelfInstall (docs/specs/2026-12-03-project-worktree-setup.md, decision 8).
import { describe, expect, it } from "vitest";
import { detectSelfInstall } from "../src/worktree-setup";

const where = { rootPath: "/Users/o/fs-back-end", worktreePath: "/Users/o/fs-back-end/.worktrees/feature/x" };
const kind = (command: string) => detectSelfInstall(command, where);

describe("detectSelfInstall", () => {
  it("knows each manager's install of the manifest", () => {
    for (const c of [
      "npm ci",
      "npm install",
      "npm i --no-audit",
      "pnpm install --frozen-lockfile",
      "pnpm i",
      "yarn",
      "yarn install --frozen-lockfile",
      "bun install",
      "pip install -r requirements.txt",
      "uv sync",
      "poetry install",
      "bundle install",
      "composer install",
      "npm --prefix web ci",
      "pnpm --filter @k/api install",
    ])
      expect(kind(c), c).toBe("install");
  });

  it("finds it inside chains, subshells, `sh -c` and behind env assignments", () => {
    expect(kind("cd kermanych && pnpm install")).toBe("install");
    expect(kind("(cd web && npm ci)")).toBe("install");
    expect(kind('bash -c "cd web && npm ci"')).toBe("install");
    expect(kind("CI=1 npm ci 2>&1 | tail -5")).toBe("install");
  });

  it("leaves look-alikes alone", () => {
    for (const c of ["npm run install-deps", "npm install lodash", "pnpm add -D vitest", "yarn test", 'echo "npm ci"', 'git commit -m "npm ci fix"', "npm test", "pip install requests", "bundle exec rspec", "constructor"])
      expect(kind(c), c).toBeUndefined();
  });

  it("knows a node_modules borrowed from the main checkout, not one inside the worktree", () => {
    expect(kind("ln -s /Users/o/fs-back-end/node_modules node_modules")).toBe("borrow");
    expect(kind('ln -s "$KERMANYCH_ROOT_PATH/node_modules" .')).toBe("borrow");
    expect(kind("node -e \"require('../../../node_modules/mongodb')\"")).toBe("borrow");
    expect(kind("ls ../node_modules")).toBeUndefined();
    expect(kind("rm -rf /Users/o/fs-back-end/.worktrees/feature/x/node_modules")).toBeUndefined();
  });
});
