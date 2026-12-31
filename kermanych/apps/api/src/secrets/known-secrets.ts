// apps/api/src/secrets/known-secrets.ts
// The secret values this process has come across, for the desktop app's log file
// (docs/specs/2026-12-31-app-log-diagnostics.md, decision 3): the sources «Секрети під замком»
// hides from the model (session-secrets.ts), so a line that quotes one is masked before it is
// written. Kept for the life of the process: a rotated value may still turn up in an error.
import { mcpLaunchEnv } from "../mcp/mcp-files";
import type { RegistryService } from "../registry/registry.service";
import { carriedSecrets, distinctSecrets, type SessionSecret } from "./session-secrets";

const known = new Set<string>();

// Values the lock leaves out as «weak» or already in the code count here too: a word masked in a
// log line costs nothing, and the line may leave the machine with a feedback report.
export function rememberSecrets(secrets: readonly SessionSecret[]): void {
  for (const s of distinctSecrets(secrets)) known.add(s.value);
}

export function knownSecretValues(): ReadonlySet<string> {
  return known;
}

// Every bound project's secrets, at the api's start: sessions add theirs only when they spawn.
export function rememberProjectSecrets(registry: Pick<RegistryService, "listProjects" | "getTesterSettings">): void {
  for (const project of registry.listProjects()) {
    rememberSecrets(registry.getTesterSettings(project.id).accounts.map((a) => ({ label: `tester:${a.name}`, value: a.password })));
    const dir = project.localRepoPath;
    // `.env` even when the project does not carry it: its GIT_TOKEN is used from there.
    if (dir) rememberSecrets(carriedSecrets(dir, [".env", ...(project.carryFiles ?? [])], new Set(Object.keys(mcpLaunchEnv(dir)))));
  }
}
