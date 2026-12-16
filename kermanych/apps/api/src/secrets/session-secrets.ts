// apps/api/src/secrets/session-secrets.ts
// «Секрети під замком» (docs/specs/2026-12-16-session-secrets.md): what Kermanych itself put
// within the agent's reach — the secret values of the carried `.env` files, the project's
// `GIT_TOKEN`, the variables its MCP servers take, the test accounts' passwords — reaches the
// model only as omp's reversible `$$…$$` placeholders, and commands still get the real values.
// omp does the replacing (its `secrets.enabled: "on"` mode); Kermanych hands it the list in the
// session folder's `.omp/secrets.yml`, the only per-session place omp reads one from.
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { parseEnv } from "../env/env-text";
import { excludeFromGit } from "../git/git-exclude";
import { staticOverlay } from "../runtime/static-overlay";

// One value to hide, and the label it goes by: the card names it, omp's placeholder carries it
// as `friendlyName` (`$$GITTOKEN_3P8W5JH1TK2Q:L$$`). Never the value itself.
export type SessionSecret = { label: string; value: string };

// What turns omp's replacing on. Static: written once and shared by every child.
export const SECRETS_OVERLAY = 'secrets:\n  enabled: "on"\n';

export function secretsOverlay(): Promise<string | undefined> {
  return staticOverlay("secrets", "secrets-on.config.yml", SECRETS_OVERLAY);
}

// omp ignores a reversible plain value shorter than this (it would hide ordinary words), so a
// shorter one is not counted as hidden either.
export const SECRET_MIN_LENGTH = 8;

// A variable whose NAME says it holds a secret: omp's own list for the environment, plus the
// `PWD`/`PASSWD` spellings `.env` files use. The word must end the name or a `_` part of it.
const SECRET_NAME_RE = /(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|AUTH|CREDENTIAL|PRIVATE|OAUTH)(?:_|$)/i;

// The password of a connection URL (`mongodb+srv://user:password@host/…`), whatever the
// variable is called — `DB_ATLAS_URI` says nothing, its value does.
const URL_PASSWORD_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/:@?#\s]*:([^/?#\s]+)@/i;

// The secrets of one dotenv text: every value of a secret-named variable or of one in `always`
// (the variables an MCP server takes), and every connection-URL password.
export function dotenvSecrets(text: string, always: ReadonlySet<string> = new Set()): SessionSecret[] {
  const out: SessionSecret[] = [];
  for (const { key, value } of parseEnv(text)) {
    if (SECRET_NAME_RE.test(key) || always.has(key)) out.push({ label: key, value });
    const pw = URL_PASSWORD_RE.exec(value)?.[1];
    if (!pw) continue;
    out.push({ label: `${key}:password`, value: pw });
    try {
      const decoded = decodeURIComponent(pw);
      if (decoded !== pw) out.push({ label: `${key}:password`, value: decoded });
    } catch {
      /* not percent-encoded */
    }
  }
  return out;
}

// The carried files of one checkout, read as dotenv text: a file that is not one yields no
// `KEY=value` line and so nothing. A path that escapes `dir`, a folder, a missing file: skipped.
export function carriedSecrets(dir: string, carryFiles: readonly string[], always: ReadonlySet<string> = new Set()): SessionSecret[] {
  const base = resolve(dir);
  const out: SessionSecret[] = [];
  for (const f of carryFiles) {
    const path = resolve(base, f);
    if (!path.startsWith(base + sep)) continue;
    try {
      if (!statSync(path).isFile()) continue;
      out.push(...dotenvSecrets(readFileSync(path, "utf8"), always));
    } catch {
      /* gone or unreadable */
    }
  }
  return out;
}

// One entry per value, the first label kept; values omp would not hide dropped.
export function distinctSecrets(all: readonly SessionSecret[]): SessionSecret[] {
  const seen = new Set<string>();
  return all.filter((s) => {
    if (s.value.length < SECRET_MIN_LENGTH || seen.has(s.value)) return false;
    seen.add(s.value);
    return true;
  });
}

// The first line of a file Kermanych writes: a file without it is the operator's own, and is
// never overwritten or removed.
export const SECRETS_FILE_MARK = "# kermanych:session-secrets";

export const SECRETS_FILE = join(".omp", "secrets.yml");

// The `secrets.yml` text: a JSON array, which YAML reads as is, so no value needs YAML quoting.
export function secretsFileText(secrets: readonly SessionSecret[]): string {
  const entries = secrets.map((s) => ({ type: "plain", content: s.value, friendlyName: s.label }));
  return [
    SECRETS_FILE_MARK,
    "# Written by Kermanych at every start of this session's agent: omp shows these values to the",
    "# model as placeholders only. Do not edit, commit or copy it.",
    JSON.stringify(entries, null, 2),
    "",
  ].join("\n");
}

// `<cwd>/.omp/secrets.yml` with `secrets`, kept out of git and readable by its owner only; with
// none, Kermanych's earlier file is removed. Returns the labels omp will hide, or undefined when
// the operator's own file is there (left alone: omp still reads it) or the write failed. Never
// throws: the agent must start either way.
export async function writeSessionSecrets(cwd: string, secrets: readonly SessionSecret[]): Promise<string[] | undefined> {
  const path = join(cwd, SECRETS_FILE);
  try {
    if (existsSync(path) && !(await readFile(path, "utf8")).startsWith(SECRETS_FILE_MARK)) {
      console.warn(`[secrets] ${path} is not Kermanych's: left as it is, no session secrets added`);
      return undefined;
    }
    if (!secrets.length) {
      await rm(path, { force: true });
      return [];
    }
    await mkdir(dirname(path), { recursive: true });
    await excludeFromGit(cwd, path);
    const tmp = `${path}.${process.pid}-${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, secretsFileText(secrets), { mode: 0o600 });
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    // An older file keeps its mode across the rename's target; this one is ours, so make sure.
    await chmod(path, 0o600);
    return secrets.map((s) => s.label);
  } catch (err) {
    console.warn(`[secrets] ${path} was not written: ${(err as Error).message}`);
    return undefined;
  }
}
