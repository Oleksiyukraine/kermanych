// apps/api/src/shots/shot-store.ts
// «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md): every image a tool result carried —
// the session browser's and the device's screenshots, a `read` of a PNG — is a file in the session's
// own folder, `~/.kermanych/shots/<sessionId>/`, named by its content (decision 1). Beside them,
// `evidence.json` holds the screenshots the agent marked for the pull request and what was
// published of them. Not git, not Supabase; the folder goes with the session (decision 8).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { SHOT_EXTENSIONS, SHOT_NAME_RE, type EvidenceItem } from "@kermanych/core";

/** An image a tool result carried: its shot name and its base64 bytes. */
export type ShotBytes = { name: string; data: string; mimeType: string };

// Every session's shot folder sits here. Read per call, like the other per-machine folders, so a
// spec can point `KERMANYCH_SKILLS_HOME` at a temporary home.
export function shotsRoot(): string {
  return join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "shots");
}

// A session id names a folder: only the characters ids are minted with, never a separator.
const SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

export function shotsDir(sessionId: string): string {
  if (!SESSION_ID_RE.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  return join(shotsRoot(), sessionId);
}

/** The shot an image block makes, or undefined for an empty block or a type the UI cannot show. */
export function shotOf(data: string | undefined, mimeType: string | undefined): ShotBytes | undefined {
  const ext = SHOT_EXTENSIONS[mimeType ?? "image/png"];
  if (!data || !ext) return undefined;
  const hash = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex").slice(0, 16);
  return { name: `${hash}.${ext}`, data, mimeType: mimeType ?? "image/png" };
}

/** The shots among a tool result's content blocks, in order, each once. */
export function resultShots(content: readonly { type?: string; data?: string; mimeType?: string }[] | undefined): ShotBytes[] {
  const out: ShotBytes[] = [];
  for (const c of content ?? []) {
    if (c.type !== "image") continue;
    const shot = shotOf(c.data, c.mimeType);
    if (shot && !out.some((s) => s.name === shot.name)) out.push(shot);
  }
  return out;
}

/**
 * Write the shots the session's folder does not hold yet. Synchronous on purpose: the row that
 * names them reaches the UI right after, and its first request must find the file. A name is its
 * content, so a file that exists is already right; the write goes through a temporary name so a
 * reader never sees half a file.
 */
export function putShots(sessionId: string, shots: readonly ShotBytes[]): void {
  if (!shots.length) return;
  const dir = shotsDir(sessionId);
  mkdirSync(dir, { recursive: true });
  for (const s of shots) {
    const file = join(dir, s.name);
    if (existsSync(file)) continue;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, Buffer.from(s.data, "base64"));
    renameSync(tmp, file);
  }
}

export function hasShot(sessionId: string, name: string): boolean {
  return SHOT_NAME_RE.test(name) && existsSync(join(shotsDir(sessionId), name));
}

/** A shot's bytes, or null when the name is not a shot's or the file is gone. */
export async function readShot(sessionId: string, name: string): Promise<Buffer | null> {
  if (!SHOT_NAME_RE.test(name)) return null;
  return readFile(join(shotsDir(sessionId), name)).catch(() => null);
}

export async function removeShots(sessionId: string): Promise<void> {
  await rm(shotsDir(sessionId), { recursive: true, force: true });
}

/** The session ids that have a shot folder, for the startup sweep. */
export async function shotFolders(): Promise<string[]> {
  return readdir(shotsRoot()).catch(() => []);
}

// ── Evidence ────────────────────────────────────────────────────────────────────────────────

/**
 * What was published of the marks, for one pull request: the uploaded URL of each shot (so a
 * re-publish uploads only new ones) and the comment that carries them on GitLab and Bitbucket
 * (edited in place). A new pull request starts over.
 */
export type EvidencePublished = { pr: string; urls: Record<string, string>; comment?: number };

export type EvidenceFile = { items: EvidenceItem[]; published?: EvidencePublished };

const EVIDENCE_FILE = "evidence.json";

export function readEvidence(sessionId: string): EvidenceFile {
  try {
    const raw = JSON.parse(readFileSync(join(shotsDir(sessionId), EVIDENCE_FILE), "utf8")) as Partial<EvidenceFile>;
    return { items: Array.isArray(raw.items) ? raw.items : [], ...(raw.published ? { published: raw.published } : {}) };
  } catch {
    return { items: [] };
  }
}

export function writeEvidence(sessionId: string, file: EvidenceFile): void {
  const dir = shotsDir(sessionId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, EVIDENCE_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 2));
  renameSync(tmp, path);
}

// One change of a session's marks at a time: two parallel calls (an agent fires tools side by
// side) would otherwise each write over the other's read.
const evidenceLocks = new Map<string, Promise<unknown>>();

export function withEvidence<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
  const next = (evidenceLocks.get(sessionId) ?? Promise.resolve()).then(run, run);
  const tail = next.catch(() => undefined);
  evidenceLocks.set(sessionId, tail);
  void tail.then(() => {
    if (evidenceLocks.get(sessionId) === tail) evidenceLocks.delete(sessionId);
  });
  return next;
}
