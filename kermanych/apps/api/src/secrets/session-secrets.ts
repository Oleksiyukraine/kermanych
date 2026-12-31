// apps/api/src/secrets/session-secrets.ts
// «Секрети під замком» (docs/specs/2026-12-16-session-secrets.md): what Kermanych itself put
// within the agent's reach — the secret values of the carried `.env` files, the project's
// `GIT_TOKEN`, the variables its MCP servers take, the test accounts' passwords, the token of the
// connected Git account its git asks for (docs/specs/2026-12-31-mask-git-account-token.md) — reaches the
// model only as omp's reversible `$$…$$` placeholders, and commands still get the real values.
// omp does the replacing (its `secrets.enabled: "on"` mode); Kermanych hands it the list in the
// session folder's `.omp/secrets.yml`, the only per-session place omp reads one from.
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseEnv } from "../env/env-text";
import { excludeFromGit } from "../git/git-exclude";
import { mapLimit } from "../git/map-limit";
import { runGit } from "../git/run-git";
import { staticOverlay } from "../runtime/static-overlay";

// One value to hide, and the label it goes by: the card names it, and omp gets it as
// `friendlyName` (omp 19.9.0 shows the model a plain `$$SEC1$$`). Never the value itself.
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

// A value left out of the list, and why: `in-code` — the repositories' tracked files already
// have it, so hiding it protects nothing; `weak` — a short run of letters only or digits only,
// an ordinary word or number. omp replaces a listed value wherever the model would see it, so
// either would turn every occurrence in code, paths and URLs into a placeholder (and break a
// tool enum such as `browser_type_credential`'s `field: password`). The card names them.
export type SkippedSecret = { label: string; reason: "in-code" | "weak" };

// At most this long and made of letters only or digits only (`password`, `platinum`,
// `12345678`): a word or a number, not a secret worth a placeholder.
export const WEAK_SECRET_MAX_LENGTH = 11;
const WEAK_SECRET_RE = /^(?:\p{L}+|\p{N}+)$/u;

// One repository of the session: its checkout, and the carried files (repo-relative) whose own
// values do not count as being in its code.
export type SecretRepo = { dir: string; carryFiles: readonly string[] };

// `value` in a tracked file of `repo`, its carried files aside: `git grep -F -q`, case-sensitive
// as omp's replacing is. The value goes through stdin, never the process list or any output. A
// multi-line value (a PEM key) is never a line of code; a failed or slow grep counts as not found,
// so the value stays hidden.
async function inRepoCode(repo: SecretRepo, value: string): Promise<boolean> {
  if (/[\r\n]/.test(value)) return false;
  // Only files inside the checkout: git refuses a pathspec outside it, and the grep with it.
  const base = resolve(repo.dir);
  const exclude = repo.carryFiles
    .map((f) => resolve(base, f))
    .filter((p) => p.startsWith(base + sep))
    .map((p) => `:(top,exclude,literal)${p.slice(base.length + 1).split(sep).join("/")}`);
  return (await runGit(repo.dir, ["grep", "-q", "-I", "-F", "-f", "-", "--", ".", ...exclude], { input: value, timeoutMs: 10_000 })).ok;
}

// Values looked for at once, one `git grep` each: a research chat reads every checkout of the
// workspace, so values × repositories is hundreds of greps over whole trees.
const GREPS_AT_ONCE = 8;

// The distinct values omp should hide, and those left out with the reason. Never throws.
export async function screenSecrets(all: readonly SessionSecret[], repos: readonly SecretRepo[]): Promise<{ hidden: SessionSecret[]; skipped: SkippedSecret[] }> {
  const distinct = distinctSecrets(all);
  const reasons = await mapLimit(distinct, GREPS_AT_ONCE, async (s): Promise<SkippedSecret["reason"] | undefined> => {
    if (s.value.length <= WEAK_SECRET_MAX_LENGTH && WEAK_SECRET_RE.test(s.value)) return "weak";
    for (const r of repos) if (await inRepoCode(r, s.value)) return "in-code";
    return undefined;
  });
  const hidden: SessionSecret[] = [];
  const skipped: SkippedSecret[] = [];
  distinct.forEach((s, i) => {
    const reason = reasons[i];
    if (reason) skipped.push({ label: s.label, reason });
    else hidden.push(s);
  });
  return { hidden, skipped };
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

// A multi-repo session's agent starts in its session folder, so Kermanych's `.omp/secrets.yml`
// is written there, outside every worktree, and no worktree removal deletes it. Once the folder
// holds no worktree (no entry with a `.git`), the session's trees are all gone and nothing reads
// the file: it goes whatever else the folder holds, with the temporary copies an interrupted write
// left beside it, then `.omp/` once empty — so an emptied folder can go too and the branch's next
// launch finds it free. A folder that still holds a worktree belongs to a session at work, and the
// operator's own file (no SECRETS_FILE_MARK) and every other entry stay. Never throws.
export async function dropLoneSessionSecrets(folder: string): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  if (!entries.some((e) => e.name === dirname(SECRETS_FILE))) return;
  if (entries.some((e) => e.isDirectory() && existsSync(join(folder, e.name, ".git")))) return;
  const omp = join(folder, dirname(SECRETS_FILE));
  const path = join(folder, SECRETS_FILE);
  try {
    const temps = (await readdir(omp)).filter((name) => name.startsWith(`${basename(SECRETS_FILE)}.`) && name.endsWith(".tmp"));
    for (const name of temps) await rm(join(omp, name), { force: true });
    if (existsSync(path) && (await readFile(path, "utf8")).startsWith(SECRETS_FILE_MARK)) await rm(path);
  } catch (err) {
    console.warn(`[secrets] ${path} was not removed: ${(err as Error).message}`);
  }
  await rmdir(omp).catch(() => {});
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
