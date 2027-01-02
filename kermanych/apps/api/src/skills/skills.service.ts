// Resolves a project's skill library and lays it out on disk for one omp launch.
// The ONLY component that touches the filesystem or decides precedence:
//   repository skills  >  user  >  project  >  workspace ai_skills rows  >  Kermanych's DEFAULT_SKILLS
// The materialised directory doubles as the offline cache — there is no SQLite mirror.
import { Injectable } from "@nestjs/common";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  agentById,
  assignedBlock,
  DEFAULT_SKILLS,
  instructionErrors,
  isSkillName,
  renderSkillFile,
  type ProjectSkillsPayload,
  type SkillDef,
  type SkillView,
} from "@kermanych/core";
import {
  listAiAgentSkills,
  listAiAgents,
  listAiSkills,
  listAiTriggers,
  type AiAgent,
  type AiAgentSkill,
  type AiOwner,
  type AiScope,
  type AiSkill,
  type AiTrigger,
  type SupabaseClient,
} from "@kermanych/cloud";
import { AuthService } from "../auth/auth.service";
import { realPathInside } from "../worktree/real-path";
import { skillFileDescription } from "./skill-files";

// Every project-level skill directory omp itself discovers in the session cwd. One level
// deep, no ancestor walk: a Kermanych session's cwd is always a repository root (a worktree
// root or the bound repo). A library skill whose name appears here is NOT materialised.
export const REPO_SKILL_DIRS = [
  ".omp/skills",
  ".claude/skills",
  ".agent/skills",
  ".agents/skills",
  ".codex/skills",
  ".github/skills",
] as const;

// KERMANYCH_SKILLS_HOME exists for tests, mirroring KERMANYCH_DB in the registry.
export function skillsRoot(): string {
  return join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "skills");
}

// `source` is the owner scope of the winning library row, or "default" — never a flattened
// "project": a workspace row that replaces a default must say so, or the operator cannot tell
// which scope to edit to get the default back.
export type Resolved = { def: SkillDef; source: SkillView["source"] };

// The owners one session reads, most-specific first. A session always has a project; the
// workspace and the launching user are added when known (a local-only project has no
// workspace; an offline or older launch may lack the signed-in user). Precedence everywhere
// on this path is exactly this order: user > project > workspace, then the code defaults.
// A multi-repo session (docs/specs/2026-12-05-multi-repo-tasks.md, decision 6) works in several
// projects' repositories from a folder above them. `otherProjectIds`: the projects of its other
// repositories, in the card's order — their rows join the session's own project's, which wins a
// name both define. `repoDirs`: the worktree of every repository — where the repositories' own
// skills are, because omp discovers skill directories only in its working directory.
export type AiScopeSet = { projectId: string; workspaceId?: string; userId?: string; otherProjectIds?: readonly string[]; repoDirs?: readonly string[] };

const SCOPE_RANK: Record<AiScope, number> = { user: 0, project: 1, workspace: 2 };

export function scopeOwners(scope: AiScopeSet): AiOwner[] {
  const owners: AiOwner[] = [];
  if (scope.userId) owners.push({ scope: "user", id: scope.userId });
  owners.push({ scope: "project", id: scope.projectId });
  for (const id of scope.otherProjectIds ?? []) owners.push({ scope: "project", id });
  if (scope.workspaceId) owners.push({ scope: "workspace", id: scope.workspaceId });
  return owners;
}

// Where a scope's library is laid out: the project's own directory, or — a multi-repo session's
// merged library is no single project's — one named by a digest of its projects, in their order
// (two UUIDs do not fit a name-sized path segment). The overlay is its sibling `<dir>.config.yml`.
export function libraryDir(scope: AiScopeSet): string {
  const key = scope.otherProjectIds?.length
    ? `multi-${createHash("sha256").update([scope.projectId, ...scope.otherProjectIds].join("\n")).digest("hex").slice(0, 32)}`
    : scope.projectId;
  return join(skillsRoot(), key);
}

// One row per name across scopes: the most specific owner wins (user > project > workspace),
// so a project skill overrides a workspace one of the same name and a user skill overrides
// both — the same precedence the instruction override and the trigger union use.
function collapseByScope<T extends { owner: AiOwner }>(rows: readonly T[], key: (row: T) => string): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const cur = best.get(key(r));
    if (!cur || SCOPE_RANK[r.owner.scope] < SCOPE_RANK[cur.owner.scope]) best.set(key(r), r);
  }
  return [...best.values()];
}

export function resolveSkills(rows: readonly AiSkill[]): Resolved[] {
  const out = new Map<string, Resolved>();
  for (const d of DEFAULT_SKILLS) out.set(d.name, { def: d, source: "default" });
  // Collapsed to one row per name first, so a workspace default-disable that a project
  // re-enables, or vice versa, is decided by the more specific scope alone.
  for (const r of collapseByScope(rows, (s) => s.name)) {
    // A disabled row is how an owner turns a default off; on a name with no default it is
    // simply nothing to add.
    if (!r.enabled) {
      out.delete(r.name);
      continue;
    }
    out.set(r.name, { def: { name: r.name, description: r.description, body: r.body }, source: r.owner.scope });
  }
  // Last line of defence before mkdir/write: the DB has the same constraints, but a bad row
  // from an older client must never become a directory name or a description-less skill.
  return [...out.values()].filter((s) => isSkillName(s.def.name) && s.def.description.trim() !== "");
}

// "The path simply is not there" is the ordinary case — most repositories have none of the
// six skill directories. Every other errno (EACCES, EIO, ELOOP) is a real failure: treating
// it as "no repo skills" would fail the shadow guard OPEN and materialise a second skill
// under a name the repository already owns.
function isMissingPath(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function readEntries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isMissingPath(err)) return [];
    throw err;
  }
}

export async function repoSkillNames(cwd: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  // An unbound project has no repository to scan; joining "" would silently resolve
  // against the api process's own working directory.
  if (!cwd) return found;
  for (const rel of REPO_SKILL_DIRS) {
    const base = join(cwd, rel);
    for (const e of await readEntries(base)) {
      // A vendored or shared skills folder is often linked in, and readdir does not follow
      // symlinks — an isDirectory()-only test would miss it and let a duplicate through.
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      if (found.has(e.name)) continue;
      const file = join(base, e.name, "SKILL.md");
      // Only a directory omp can actually discover a skill in may shadow the library.
      // An asset-only or leftover directory would otherwise suppress the library copy
      // while omp found nothing there either, and the skill would vanish from the session.
      // stat follows symlinks, which is what resolves the linked-in case above.
      try {
        if (!(await stat(file)).isFile()) continue;
      } catch (err) {
        if (isMissingPath(err)) continue;
        throw err;
      }
      found.set(e.name, file);
    }
  }
  return found;
}

// The skills a session's repositories define themselves: its cwd's, or for a multi-repo session
// every repository's (`scope.repoDirs`) — the first repository to define a name keeps it. `root`:
// the checkout the file was found in, the limit for where it may really be (readRepoSkill).
type RepoSkillFile = { file: string; root: string };
async function scopeRepoSkills(scope: AiScopeSet, cwd: string): Promise<Map<string, RepoSkillFile>> {
  const found = new Map<string, RepoSkillFile>();
  for (const root of scope.repoDirs?.length ? scope.repoDirs : [cwd])
    for (const [name, file] of await repoSkillNames(root)) if (!found.has(name)) found.set(name, { file, root });
  return found;
}

// What the names resolved to. `missing`: the ones no text is delivered for. `outside`: those of them
// whose SKILL.md is a symlink out of its repository, absent when there is none.
export type AssignedSkills = { block: string; view: SkillView[]; missing: string[]; outside?: string[] };

// A projectId becomes a path segment under the skills root, which is then pruned with a
// recursive rm, and is interpolated into the config omp loads. Ids arrive from an HTTP body
// and are never generated locally, so `..` would escape the root and a newline would inject
// keys into the overlay. The skill-name pattern is the same boundary, and a lowercase UUID
// satisfies it. A caller error, so it throws: the launcher wraps the call and the session
// still starts, just without a library.
function assertProjectId(projectId: string): void {
  if (!isSkillName(projectId)) throw new Error(`invalid project id: ${projectId}`);
}

// `omp config get` answers in well under a second (it reads config files, no network), so
// this is a wedged process, not a slow one. It bounds a LAUNCH: nothing here may hang one.
const CONFIG_TIMEOUT_MS = 5_000;
// A list of directories is a few hundred bytes. Past this it is a broken omp streaming at
// us, and the truncated buffer simply fails to parse — which is handled.
const CONFIG_MAX_BYTES = 1 << 16;

// The EFFECTIVE `skills.customDirectories` for a session cwd, or `undefined` when it could
// not be read. Kermanych hands its overlay to omp as `--config`, the highest-precedence
// layer, and omp REPLACES array-typed settings wholesale instead of appending: an overlay
// naming only Kermanych's directory silently erases both the operator's own
// `~/.omp/agent/config.yml` entries and whatever the target repository declares in
// `<cwd>/.omp/config.yml` — the latter being exactly the "the repository always wins"
// constraint, one config layer up from the six directory conventions REPO_SKILL_DIRS guards.
// The read therefore runs IN the session cwd, so the project-level layer is part of the
// answer. Never rejects: an unreadable value means "do not write a replacing overlay".
function readOmpCustomDirectories(cwd: string): Promise<string[] | undefined> {
  const { promise, resolve } = Promise.withResolvers<string[] | undefined>();
  let settled = false;
  const finish = (value: string[] | undefined): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  };
  // An unbound project has no repo path; reading in the api's OWN cwd would pick up the
  // Kermanych checkout's project config, so fall back to the home layer instead.
  const child = spawn("omp", ["config", "get", "skills.customDirectories"], {
    cwd: cwd || homedir(),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    finish(undefined);
  }, CONFIG_TIMEOUT_MS);
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (b: Buffer) => {
    if (size >= CONFIG_MAX_BYTES) return;
    size += b.length;
    chunks.push(b);
  });
  // No omp on PATH, or a cwd that no longer exists.
  child.on("error", () => finish(undefined));
  child.on("close", (code) => {
    if (code !== 0) return finish(undefined);
    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      // A shape we do not understand is a value we cannot preserve, so it is a read failure
      // rather than something to overwrite.
      if (!Array.isArray(parsed) || parsed.some((d) => typeof d !== "string")) return finish(undefined);
      finish(parsed as string[]);
    } catch {
      finish(undefined);
    }
  });
  return promise;
}

// Kermanych's directory goes LAST: among custom directories the FIRST same-named skill wins,
// so appending preserves the precedence of every directory the operator and the repository
// already declared. Paths are quoted — `dir` derives from homedir(), which Kermanych does not
// control, and in a YAML plain scalar a ` #` opens a comment and a `: ` a mapping. A malformed
// overlay is a HARD omp startup error, the one outcome "never block a launch" forbids.
// JSON strings are valid YAML, the same technique renderSkillFile uses for descriptions.
//
// The overlay also forces `ttsr.enabled: true`: the same launch carries the session's trigger
// package via `-e`, and an operator who has TTSR switched off would otherwise get rules that
// load and silently never fire. It is a scalar, so it merges instead of replacing.
function renderOverlay(dirs: readonly string[]): string {
  const lines = dirs.map((d) => `    - ${JSON.stringify(d)}`);
  return `skills:\n  customDirectories:\n${lines.join("\n")}\nttsr:\n  enabled: true\n`;
}

// Whether a name already has a materialised SKILL.md. Only ENOENT/ENOTDIR mean "no";
// any other errno is a real failure and belongs to the caller's degradation path.
async function hasSkillFile(dir: string, name: string): Promise<boolean> {
  try {
    await stat(join(dir, name, "SKILL.md"));
    return true;
  } catch (err) {
    if (isMissingPath(err)) return false;
    throw err;
  }
}

// A repository's own SKILL.md as a def, so an assigned name the repository owns is delivered
// with the REPOSITORY's text. The body is what the agent is given, so the frontmatter is
// stripped rather than parsed: a one-line `description:` is picked up for the UI's label
// (renderSkillFile writes exactly that, as a JSON string), and any richer YAML scalar simply
// leaves the label empty rather than pulling a YAML parser into the launch path.
// `undefined` on any read failure — the caller turns that into a `missing` entry, because a
// repository file that cannot be read must not crash a launch. "outside": the file is really not in
// the repository — a commit can bring in a symlink to any file of this machine — so its text is not
// read for the model (docs/specs/2027-01-02-skill-and-config-symlink-escape.md).
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/;
async function readRepoSkill({ file, root }: RepoSkillFile, name: string): Promise<SkillDef | "outside" | undefined> {
  let text: string;
  try {
    const real = await realPathInside(root, file);
    if (!real) return "outside";
    text = await readFile(real, "utf8");
  } catch {
    return undefined;
  }
  const m = FRONTMATTER_RE.exec(text);
  const body = m ? text.slice(m[0].length) : text;
  let description = /^description:[ \t]*(.*)$/m.exec(m?.[1] ?? "")?.[1]?.trim() ?? "";
  if (description.startsWith('"')) {
    try {
      description = JSON.parse(description) as string;
    } catch {
      // Not a JSON string after all — the raw text is a better label than nothing.
    }
  }
  return { name, description, body };
}

// A TTSR rule fires content WITHOUT the model choosing to. TTSR monitors assistant text and
// tool arguments by default and thinking only when the scope says so — which is why a
// "the model is reasoning about X" trigger MUST name it. `operator` has no entry here at all:
// Kermanych matches that source itself, before the message ever reaches the child.
const TRIGGER_SCOPE: Record<Exclude<AiTrigger["source"], "operator">, string> = {
  assistant: "[text]",
  thinking: "[thinking]",
  tool: "[tool]",
};

export function triggersRoot(): string {
  return join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "triggers");
}

/**
 * A TTSR rule file. Every value is JSON-encoded, which is valid YAML and survives a pattern
 * containing `:` or `#` — a malformed rule is a hard omp startup error, not a degradation.
 */
export function renderRuleFile(t: AiTrigger, body: string): string {
  if (t.source === "operator") throw new Error(`trigger "${t.slug}" is operator-sourced: it has no rule file`);
  // `scope` is the one value that is not JSON-encoded, so it is the one that can be malformed:
  // a source outside the union (a row predating the DB constraint) would write
  // `scope: undefined`, which omp rejects at LOAD — after any write-time try/catch has already
  // succeeded. Rejected here so a bad row costs its own rule and never a launch.
  //
  // `Object.hasOwn`, not a bare `TRIGGER_SCOPE[t.source]`: the table is a plain object, so a
  // row whose source is `constructor` (or any other Object.prototype member) would read back
  // an inherited truthy value, walk straight past the guard below and interpolate a
  // stringified function into the YAML. The guard exists precisely for values outside the
  // union, so it must not be defeatable by one of them.
  const scope = Object.hasOwn(TRIGGER_SCOPE, t.source) ? TRIGGER_SCOPE[t.source] : undefined;
  if (!scope) throw new Error(`trigger "${t.slug}" has an unknown source: ${String(t.source)}`);
  const fm = [
    "---",
    `description: ${JSON.stringify(t.label)}`,
    `condition: ${JSON.stringify(t.pattern)}`,
    `scope: ${scope}`,
    `interruptMode: ${t.mode === "interrupt" ? "always" : "never"}`,
    `repeatMode: ${t.repeat === "after-gap" ? "after-gap" : "once"}`,
    ...(t.pathGlobs.length ? [`globs: ${JSON.stringify(t.pathGlobs)}`] : []),
    "---",
  ].join("\n");
  return `${fm}\n\n${body.trim()}\n`;
}

// `stale` means "the library on disk may not reflect the cloud": a failed cloud read, a failed
// repo scan, an unreadable `skills.customDirectories`, or a filesystem failure. It is never a
// reason to refuse a launch. `configPath` is set only once the overlay write succeeded.
// `handed` is each library skill's text as this launch wrote it; absent when stale, because the
// files on disk may then be an older launch's.
export type Materialized = { configPath?: string; view: SkillView[]; stale?: boolean; handed?: Map<string, string> };

/**
 * The library text each session holds, so `improve_skill` can tell an agent that the skill
 * changed under it (docs/specs/2026-11-07-skill-improvement-review.md, decision 3). In memory:
 * an api restart forgets it, and a resume then starts over from what it is handed.
 */
@Injectable()
export class HandedSkills {
  private bySession = new Map<string, Map<string, { at: number; body: string }>>();

  /** A launch: `bodies` replaces what the session held; none (a stale library) forgets it. */
  launched(sessionId: string, bodies: Map<string, string> | undefined): void {
    if (!bodies) return void this.bySession.delete(sessionId);
    const at = Date.now();
    this.bySession.set(sessionId, new Map([...bodies].map(([name, body]) => [name, { at, body }])));
  }

  /**
   * A child that reloads a transcript the session `from` already read: its own on a resume, or the
   * one a fork copies (a discussion branch takes its parent's, a promoted chat keeps its own). The
   * conversation still shows the texts `from` was handed, so those stay, and only a skill it never
   * held is added. A source nothing is known of (an api restart) takes `bodies` as a launch would.
   */
  resumed(sessionId: string, bodies: Map<string, string> | undefined, from = sessionId): void {
    const source = this.bySession.get(from);
    if (!source) return this.launched(sessionId, bodies);
    const held = from === sessionId ? source : new Map([...source].map(([name, e]) => [name, { ...e }]));
    const at = Date.now();
    for (const [name, body] of bodies ?? []) if (!held.has(name)) held.set(name, { at, body });
    this.bySession.set(sessionId, held);
  }

  /** The text the session holds for `name`, and when it was handed. */
  get(sessionId: string, name: string): { at: number; body: string } | undefined {
    return this.bySession.get(sessionId)?.get(name);
  }

  /** The session now holds `body` for `name`: its own change, or a refusal that showed it. */
  set(sessionId: string, name: string, body: string): void {
    const held = this.bySession.get(sessionId);
    if (!held) return;
    const prev = held.get(name);
    held.set(name, { at: prev?.at ?? Date.now(), body });
  }
}

// How long one library read serves the launch-time callers. Every row carries its full text,
// and one launch used to read it once in materialize, once per trigger in materializeTriggers
// and once more for the first prompt — egress a Free cloud project pays for
// (docs/specs/2026-11-03-board-egress-and-lag.md). Long enough to cover one launch and the
// trigger and PR turns right after it; short enough that an edit made in another window
// reaches the next launch well within a minute.
const LIBRARY_TTL_MS = 30_000;

@Injectable()
export class SkillsService {
  constructor(private auth: AuthService) {}

  // Seams for tests: the cloud reads and the `omp` child are the parts a unit test cannot
  // perform. Each reads EVERY owner the session sees (user, project, workspace) and returns
  // the rows tagged with their owner; the resolver methods below apply precedence.
  // The launch-time callers share one read per scope for LIBRARY_TTL_MS, the in-flight promise
  // included, so a launch's concurrent callers wait on one request. A failed read is dropped at
  // once, so offline → online is not held back. `fresh` is the editor's read: it always goes to
  // the cloud, and because the operator may just have saved, it also drops every cached entry
  // of that project so the next launch reads what they saved.
  readSkills = (scope: AiScopeSet, fresh = false): Promise<AiSkill[]> => {
    const now = Date.now();
    const key = scopeOwners(scope).map((o) => `${o.scope}:${o.id}`).join("|");
    if (fresh) {
      this.forgetLibrary({ scope: "project", id: scope.projectId });
    } else {
      const hit = this.library.get(key);
      if (hit && hit.expires > now) return hit.rows;
    }
    for (const [k, e] of this.library) if (e.expires <= now) this.library.delete(k);
    const rows = this.readAll(scope, listAiSkills);
    this.library.set(key, { expires: now + LIBRARY_TTL_MS, rows });
    rows.catch(() => {
      if (this.library.get(key)?.rows === rows) this.library.delete(key);
    });
    return rows;
  };
  readAssignments = (scope: AiScopeSet): Promise<AiAgentSkill[]> => this.readAll(scope, listAiAgentSkills);
  readTriggers = (scope: AiScopeSet): Promise<AiTrigger[]> => this.readAll(scope, listAiTriggers);
  readAgents = (scope: AiScopeSet): Promise<AiAgent[]> => this.readAll(scope, listAiAgents);
  readCustomDirs = (cwd: string): Promise<string[] | undefined> => readOmpCustomDirectories(cwd);
  private library = new Map<string, { expires: number; rows: Promise<AiSkill[]> }>();

  // Drop every cached read that holds `owner`'s rows, so the next caller reads the cloud: a write
  // at that owner reaches the next launch at once instead of after LIBRARY_TTL_MS. A user owner is
  // in every scope that user launches with — skill self-improvement writes there
  // (skills/skill-improvement.service.ts) and the tool promises the next launch the new text.
  forgetLibrary(owner: AiOwner): void {
    const tag = `${owner.scope}:${owner.id}`;
    for (const k of this.library.keys()) if (k.split("|").includes(tag)) this.library.delete(k);
  }

  // One cloud call per owner, under the signed-in user's JWT. A member of a project is a
  // member of its workspace and owns their own user rows, so all present owners read; an
  // offline or signed-out client fails them all, which every caller already degrades on.
  private async readAll<T>(
    scope: AiScopeSet,
    read: (client: SupabaseClient, owner: AiOwner) => Promise<T[]>,
  ): Promise<T[]> {
    const client = this.auth.cloudClient();
    const parts = await Promise.all(scopeOwners(scope).map((owner) => read(client, owner)));
    return parts.flat();
  }

  // The effective text for one of Kermanych's agents, or `undefined` when the compile-time
  // default is what must run. The override is taken from the MOST SPECIFIC scope that carries
  // one (user > project > workspace). The template is checked HERE as well as in the editor
  // because the row can OUTLIVE the template it was written against: an agent whose holes
  // change leaves every saved override behind, and neither way of being stale is visible to
  // the operator. One that lost a hole runs the agent starved of the very context it was
  // written around — no diff, no branch — and one that names a hole that no longer exists
  // makes renderInstruction throw mid-session. The default is always renderable, so a stale
  // override is dropped rather than delivered.
  async instructionFor(scope: AiScopeSet, agentId: string): Promise<string | undefined> {
    const def = agentById(agentId);
    if (!def) return undefined;
    let rows: AiAgent[];
    try {
      assertProjectId(scope.projectId);
      rows = await this.readAgents(scope);
    } catch {
      return undefined; // offline, signed out, or an id that is not a project
    }
    const mine = rows
      .filter((r) => r.agentId === agentId)
      .sort((a, b) => SCOPE_RANK[a.owner.scope] - SCOPE_RANK[b.owner.scope]);
    const template = mine[0]?.instruction.trim();
    if (!template) return undefined;
    const { missing, unknown } = instructionErrors(def, template);
    if (missing.length === 0 && unknown.length === 0) return template;
    // Unlike a failed cloud read, this is a scope that HAS an instruction and is silently not
    // getting it — the one degradation on this path worth a line in the log.
    console.warn(
      `[skills] instruction for ${agentId} ignored (${mine[0]!.owner.scope} ${mine[0]!.owner.id}):` +
        ` missing ${missing.join(", ") || "none"}, unknown ${unknown.join(", ") || "none"}`,
    );
    return undefined;
  }

  // What one agent's instruction carries for the skills assigned to it: the block to append,
  // the view the UI labels the rows with, and the names that resolved to nothing. The
  // sequence is taken WHOLE from the most specific scope that defines one (user, else project,
  // else workspace) — not concatenated across scopes, so a skill is never glued in twice.
  // `extra` are names Kermanych adds for this launch (a minion run of a finding card gets
  // `minion-findings`): they follow the sequence in the same block, once even when the sequence
  // already names them. Never throws for a library reason — an agent that cannot read its
  // assignments still runs with its own instruction, and with the extras, which a default
  // resolves without the cloud.
  async assignedFor(
    scope: AiScopeSet,
    agentId: string,
    cwd: string,
    extra: readonly string[] = [],
  ): Promise<AssignedSkills> {
    assertProjectId(scope.projectId);
    let rows: AiAgentSkill[];
    try {
      rows = (await this.readAssignments(scope)).filter((r) => r.agentId === agentId);
    } catch {
      // offline or signed out
      return extra.length ? this.assignedForNames(scope, extra, cwd) : { block: "", view: [], missing: [] };
    }
    // The winning scope is the most specific one with any row for this agent. Its rows, in
    // the operator's own order with the name as the tiebreak, are the sequence.
    const winner = rows.reduce<AiAgentSkill["owner"]["scope"] | undefined>((best, r) => {
      if (best === undefined || SCOPE_RANK[r.owner.scope] < SCOPE_RANK[best]) return r.owner.scope;
      return best;
    }, undefined);
    const chosen = rows
      .filter((r) => r.owner.scope === winner)
      .sort((a, b) => a.position - b.position || a.skillName.localeCompare(b.skillName));
    return this.assignedForNames(
      scope,
      [...chosen.map((r) => r.skillName), ...extra],
      cwd,
    );
  }

  // The resolution half, given names in the order they must appear. Shared with the trigger
  // path, which materialises the same bodies from a different source: precedence has exactly
  // one answer, and it lives here. Degrades rather than throws for the same reason as above.
  async assignedForNames(
    scope: AiScopeSet,
    names: readonly string[],
    cwd: string,
  ): Promise<AssignedSkills> {
    assertProjectId(scope.projectId);
    // A failed CLOUD read only narrows the library to DEFAULT_SKILLS, which need neither
    // network nor sign-in, so an assigned default is still delivered. A failed REPO SCAN is
    // different: with no trustworthy shadow map, delivering the library's text could hand the
    // agent a body the repository has overridden, and "the repository always wins" outranks
    // delivering anything at all. Same degradation as an unreachable cloud, one layer up.
    const [library, repo] = await Promise.all([
      this.readSkills(scope).catch(() => [] as AiSkill[]),
      scopeRepoSkills(scope, cwd).catch(() => undefined),
    ]);
    if (!repo) return { block: "", view: [], missing: [] };
    const resolved = new Map(resolveSkills(library).map((r) => [r.def.name, r]));
    const defs: SkillDef[] = [];
    const view: SkillView[] = [];
    const missing: string[] = [];
    const outside: string[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) continue; // a name delivered twice would just spend context twice
      seen.add(name);
      const hit = resolved.get(name);
      const repoSkill = repo.get(name);
      if (!hit && !repoSkill) {
        missing.push(name);
        continue;
      }
      // The repository's own file wins the name, so its text is what the agent must be given —
      // and no library text in its place when it leads out of the repository: the harness follows
      // the link itself, so the agent would have two skills of one name.
      const def = repoSkill ? await readRepoSkill(repoSkill, name) : hit!.def;
      if (!def || def === "outside") {
        missing.push(name);
        if (def) outside.push(name);
        continue;
      }
      defs.push(def);
      view.push({
        name: def.name,
        description: def.description,
        source: hit?.source ?? "project",
        ...(repoSkill ? { shadowedByRepo: repoSkill.file } : {}),
      });
    }
    if (outside.length) console.warn(`[skills] not added, SKILL.md leads out of the repository: ${outside.join(", ")}`);
    return { block: assignedBlock(defs), view, missing, ...(outside.length ? { outside } : {}) };
  }

  // Read-only: the session's EFFECTIVE library — every scope merged by precedence, with the
  // repository shadow marked. Never writes, so a settings screen cannot mutate a session's
  // library by being opened. Errors propagate on purpose: showing the defaults after a failed
  // read would tell the user their skills are gone when what failed was the read.
  //
  // The repository scan is returned ALONGSIDE the library, not folded in: a name it alone
  // defines has no row and no default, so it has no place in a list of the owned skills — but
  // it IS deliverable, because `assignedForNames` reads the repository's file for it. A caller
  // telling "assigned to something gone" from "assigned to something the repository provides"
  // cannot do it from `view` alone, and a caller wanting only the library ignores `repo`.
  async view(projectId: string, cwd: string): Promise<ProjectSkillsPayload> {
    assertProjectId(projectId);
    // The library EDITOR view is THIS project's own rows only — NOT the launch-time merge with
    // the workspace and the user. Inheritance is a runtime concept (materialize / assignedFor);
    // the editor shows and edits exactly what this scope owns, so a workspace or user skill
    // never leaks into the project's list. The repo shadow is the project's checkout.
    const rows = await this.readSkills({ projectId }, true);
    const repo = await repoSkillNames(cwd);
    const view = resolveSkills(rows).map(({ def, source }) => ({
      name: def.name,
      description: def.description,
      source,
      ...(repo.has(def.name) ? { shadowedByRepo: repo.get(def.name)! } : {}),
    }));
    // Each repository skill with its own description, for the pane's «З репозиторію» block and
    // the assignment pickers' labels. Off the launch path, so reading each file here is fine.
    // `outside` marks the ones assignedForNames gives no text for.
    const repoSkills = await Promise.all(
      [...repo].map(async ([name, path]) => {
        const [description, inside] = await Promise.all([skillFileDescription(path), realPathInside(cwd, path).catch(() => path)]);
        return [name, { path, description, ...(inside ? {} : { outside: true as const }) }] as const;
      }),
    );
    return { view, repo: Object.fromEntries(repoSkills) };
  }

  // The custom skill directories a launch must keep: the cwd's effective list and, for a
  // multi-repo session, each repository's too — its `.omp/config.yml` is not read from the folder
  // above it — with a repository's relative entry resolved against that repository. Undefined
  // when any read failed: an overlay must not be written blind.
  private async inheritedDirs(scope: AiScopeSet, cwd: string): Promise<string[] | undefined> {
    const lists = await Promise.all([
      this.readCustomDirs(cwd),
      ...(scope.repoDirs ?? []).map(async (repo) => (await this.readCustomDirs(repo))?.map((d) => (isAbsolute(d) || d.startsWith("~") ? d : join(repo, d)))),
    ]);
    return lists.every((l): l is string[] => l !== undefined) ? lists.flat() : undefined;
  }

  // Never blocks a launch: every filesystem, cloud or config failure degrades to
  // `stale: true` with whatever is already on disk. `configPath` is absent when the overlay
  // was not written — passing omp a --config that does not exist would break the session. The
  // on-disk directory stays keyed on the PROJECT (the session's checkout is a project's), even
  // though the resolved content now merges the workspace and the user in too; a multi-repo
  // session's has its own (libraryDir).
  async materialize(scope: AiScopeSet, cwd: string): Promise<Materialized> {
    assertProjectId(scope.projectId);
    const dir = libraryDir(scope);
    const overlay = `${dir}.config.yml`;

    // Both reads happen before any write, and the two degradations are tracked apart because
    // they forbid different things. A failed REPO SCAN leaves no trustworthy shadow map, so
    // writing could duplicate a name the repository already owns: nothing is written. A failed
    // CLOUD READ only narrows the resolved set to DEFAULT_SKILLS, which are compile-time
    // constants needing neither network nor sign-in — those must still land, or a fresh,
    // offline or signed-out machine launches against an empty directory. Neither may prune:
    // in both states the directory the last good launch wrote IS the cache.
    let repo = new Map<string, RepoSkillFile>();
    let repoFailed = false;
    let cloudFailed = false;
    try {
      repo = await scopeRepoSkills(scope, cwd);
    } catch {
      repoFailed = true;
    }
    let rows: AiSkill[] = [];
    try {
      rows = await this.readSkills(scope);
    } catch {
      cloudFailed = true; // offline or signed out
    }
    let stale = repoFailed || cloudFailed;

    const resolved = resolveSkills(rows);
    const view: SkillView[] = resolved.map(({ def, source }) => ({
      name: def.name,
      description: def.description,
      source,
      ...(repo.has(def.name) ? { shadowedByRepo: repo.get(def.name)!.file } : {}),
    }));

    let configPath: string | undefined;
    try {
      await mkdir(dir, { recursive: true });
      const inherited = await this.inheritedDirs(scope, cwd);
      if (inherited === undefined) {
        // An overlay written blind would REPLACE the operator's and the repository's own
        // directories. Losing the library for this launch is strictly better than erasing
        // them, and a missing config path is already a tolerated state.
        stale = true;
      } else {
        // The overlay is a SIBLING of the scanned directory, never inside it. A prior entry for
        // Kermanych's own directory is dropped rather than kept in place, so the appended copy
        // is the only one and our directory can never outrank a directory someone else declared.
        // A multi-repo session starts above its repositories, where omp discovers none of their
        // skill directories: each one that holds a skill is named here, ahead of Kermanych's.
        const repoDirs = scope.repoDirs?.length ? [...repo.values()].map(({ file }) => dirname(dirname(file))) : [];
        const dirs = [...new Set([...inherited, ...repoDirs].filter((d) => d !== dir)), dir];
        await writeFile(overlay, renderOverlay(dirs), "utf8");
        configPath = overlay;
      }
      if (!repoFailed) {
        const keep = new Set<string>();
        for (const { def, source } of resolved) {
          if (repo.has(def.name)) continue; // the repository's own skill wins the name
          keep.add(def.name);
          // With no cloud, `resolved` is just the defaults: rewriting a name already on disk
          // would demote an owner's own skill to the default that shares its name.
          if (cloudFailed && (await hasSkillFile(dir, def.name))) continue;
          await mkdir(join(dir, def.name), { recursive: true });
          await writeFile(
            join(dir, def.name, "SKILL.md"),
            renderSkillFile(def, source === "default" ? undefined : source),
            "utf8",
          );
        }
        // Runs only after every write succeeded, so a half-written library is never pruned
        // against. Removed AND newly repo-shadowed names both disappear here. Skipped when the
        // cloud failed: `resolved` is then not the real library, and pruning against it would
        // delete every cached skill.
        if (!cloudFailed) {
          for (const e of await readEntries(dir)) {
            if (e.isDirectory() && !keep.has(e.name)) await rm(join(dir, e.name), { recursive: true, force: true });
          }
        }
      }
    } catch {
      // EACCES, ENOSPC, EROFS, or a plain file where the library should be.
      stale = true;
    }
    if (stale) return { ...(configPath !== undefined ? { configPath } : {}), view, stale: true };
    const handed = new Map(resolved.filter(({ def }) => !repo.has(def.name)).map(({ def }) => [def.name, def.body] as const));
    return { ...(configPath !== undefined ? { configPath } : {}), view, handed };
  }

  // The triggers Kermanych itself matches, in the order it tries them. The UNION of every
  // scope, deduped by slug with the most specific scope winning, then sorted by slug so two
  // patterns that both match one message always pick the same winner — a message whose outcome
  // depended on the cloud's row order would be untestable and unexplainable. Degrades to none
  // rather than throwing: an offline or signed-out operator still gets to send messages.
  async operatorTriggers(scope: AiScopeSet): Promise<AiTrigger[]> {
    assertProjectId(scope.projectId);
    try {
      const operator = (await this.readTriggers(scope)).filter((t) => t.enabled && t.source === "operator");
      return collapseByScope(operator, (t) => t.slug).sort((a, b) => a.slug.localeCompare(b.slug));
    } catch {
      return []; // offline or signed out
    }
  }

  /**
   * Lay this session's TTSR rules out as a loadable extension package. Per SESSION, not per
   * project: a rule body may carry session-specific interpolation, and the per-project config
   * overlay already taught us that a shared filename with cwd-dependent content races. The
   * rules are the UNION of every scope, deduped by slug with the most specific winning.
   *
   * Never throws for a trigger reason: a session that cannot have triggers still launches
   * without them.
   */
  async materializeTriggers(scope: AiScopeSet, sessionId: string, cwd: string): Promise<{ packagePath?: string }> {
    assertProjectId(scope.projectId);
    // The session id becomes a directory name that is then pruned with a recursive rm, so it
    // gets the same boundary check the project id gets.
    if (!isSkillName(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
    const dir = join(triggersRoot(), sessionId);
    let triggers: AiTrigger[];
    try {
      // Only a source TTSR has a scope for gets a rule file: `operator` is matched by
      // Kermanych itself, and anything outside the union is a row predating the DB
      // constraint — dropped here so it costs its own rule rather than the whole package.
      const ttsr = (await this.readTriggers(scope)).filter((t) => t.enabled && Object.hasOwn(TRIGGER_SCOPE, t.source));
      triggers = collapseByScope(ttsr, (t) => t.slug);
    } catch {
      return {}; // offline or signed out
    }
    // A trigger's body is the text it fires: the operator's own instruction first, then the
    // bodies of the skills it names, in the order they were given — the instruction says what
    // to do about the match and the skills say how, so it reads in that order. `action:
    // "agent"` cannot occur here (a child has no callback into Kermanych) and is skipped.
    // An empty body is not written: a rule that fires and says nothing spends a turn and
    // makes the model investigate the rule instead of acting (design §2.6).
    const bodies = new Map<string, string>();
    for (const t of triggers) {
      if (t.action === "agent") continue;
      const { block } = await this.assignedForNames(scope, t.skills, cwd);
      const body = [t.instruction.trim(), block.trim()].filter(Boolean).join("\n\n");
      if (body) bodies.set(t.slug, body);
    }
    if (bodies.size === 0) {
      // A package left behind would keep firing rules whose triggers are gone, and an empty
      // one would hand omp a `-e` with nothing in it.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      return {};
    }
    try {
      await mkdir(join(dir, "rules"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          { name: `kermanych-triggers-${sessionId}`, version: "0.0.0", omp: { extensions: ["./index.js"] } },
          null,
          2,
        ),
        "utf8",
      );
      // A package is only loaded when its entry point resolves, and the sibling `rules/`
      // directory is only discovered for a loaded package. Hence a no-op extension.
      await writeFile(join(dir, "index.js"), "export default function () {}\n", "utf8");
      for (const t of triggers) {
        const body = bodies.get(t.slug);
        if (body) await writeFile(join(dir, "rules", `${t.slug}.md`), renderRuleFile(t, body), "utf8");
      }
      // Only after every write succeeded, so a half-written package is never pruned against.
      // A rule whose trigger was deleted, disabled or left dangling disappears here.
      for (const e of await readEntries(join(dir, "rules"))) {
        if (e.isFile() && !bodies.has(e.name.replace(/\.md$/, ""))) {
          await rm(join(dir, "rules", e.name), { force: true }).catch(() => {});
        }
      }
    } catch {
      // EACCES, ENOSPC, EROFS, or a plain file where the package should be. A partial package
      // is worse than none: omp fails to start on a malformed rule, so it is removed outright.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      return {};
    }
    return { packagePath: dir };
  }
}
