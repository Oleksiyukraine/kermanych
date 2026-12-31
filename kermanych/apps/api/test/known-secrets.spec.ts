import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knownSecretValues, rememberProjectSecrets, rememberSecrets } from "../src/secrets/known-secrets";
import type { RegistryService } from "../src/registry/registry.service";

// What the desktop app masks in its log file (docs/specs/2026-12-31-app-log-diagnostics.md).
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-known-secrets-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("every bound project's secrets are known at the start, a session's own join later", () => {
  writeFileSync(join(dir, ".env"), "PORT=3000\nGIT_TOKEN=git-token-value\nLINEAR=linear-mcp-value\n");
  writeFileSync(join(dir, ".env.local"), "DB_URL=postgres://app:db-pass-value@localhost/app\n");
  writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { l: { command: "x", env: { K: "${LINEAR}" } } } }));
  const registry = {
    // The project does not carry `.env`, yet its GIT_TOKEN is used from there.
    listProjects: () => [{ id: "p1", localRepoPath: dir, carryFiles: [".env.local"] }, { id: "p2" }],
    getTesterSettings: (id: string) => ({ accounts: id === "p2" ? [{ name: "qa", password: "tester-password" }] : [] }),
  } as unknown as RegistryService;

  rememberProjectSecrets(registry);
  expect([...knownSecretValues()].sort()).toEqual(["db-pass-value", "git-token-value", "linear-mcp-value", "tester-password"]);

  rememberSecrets([{ label: "A", value: "session-secret" }, { label: "SHORT", value: "short" }]);
  expect(knownSecretValues().has("session-secret")).toBe(true);
  expect(knownSecretValues().has("short")).toBe(false);
});
