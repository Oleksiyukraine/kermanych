// apps/api/src/mcp/mcp.service.ts
// «ШІ-команда → MCP-сервери» (docs/specs/2026-11-14-project-mcp-servers.md). The repository
// files are the only copy: this reads them at the checkout's git root (where every session's
// harness starts), merges them by server name, and writes `.mcp.json` with its codex mirror.
// Nothing is committed and nothing goes to the cloud.
import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { relative } from "node:path";
import {
  MCP_CODEX_FILE,
  MCP_FILES,
  MCP_JSON_FILE,
  MCP_NAME_RE,
  MCP_VAR_NAME_RE,
  codexKnown,
  codexTablesEqual,
  expandMcpDef,
  mcpInstallCommand,
  mcpRailEntry,
  mcpSeenBy,
  mcpToCodex,
  mcpTokenVar,
  mcpVarRefs,
  type McpCheckResult,
  type McpCodexConflict,
  type McpCodexState,
  type McpFile,
  type McpFileError,
  type McpProjectView,
  type McpSaveBody,
  type McpServerDef,
  type McpServerRow,
  type McpSummary,
} from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { EnvFileService } from "../env/env-file.service";
import { WorktreeService } from "../worktree/worktree.service";
import { checkMcpServer } from "./mcp-check";
import { commandFound, findGitRoot, parseMcpFile, readCodexTable, readDotenv, readMcpFile, removeServer, writeCodexTable, writeJsonServer, type McpFileServer } from "./mcp-files";

/** A refusal the controller turns into 400, or 409 with the codex tables to compare. */
export class McpError extends Error {
  constructor(message: string, readonly conflict?: McpCodexConflict) {
    super(message);
  }
}

type Place = { repo: string; root: string; subdir: string; defaultBranch?: string };
type Found = { dir: string; files: Map<McpFile, McpFileServer> };
/**
 * The commit a session launched now forks from (`ref`, `label` as the UI names it), the branch it
 * is of, the branch the checkout is on, and the servers that commit's MCP files hold.
 */
type Base = { ref: string; label: string; branch: string; current: string; found: Map<string, Found> };

@Injectable()
export class McpService {
  constructor(
    private registry: RegistryService,
    private env: EnvFileService,
    private worktree: WorktreeService,
  ) {}

  private place(projectId: string): Place {
    const p = this.registry.listProjects().find((x) => x.id === projectId);
    if (!p) throw new McpError("project not found");
    if (!p.localRepoPath) throw new McpError("project not bound");
    return placeOf(p.localRepoPath, p.defaultBranch);
  }

  private static add(byName: Map<string, Found>, dir: string, file: McpFile, servers: Map<string, McpFileServer>): void {
    for (const [name, server] of servers) {
      const found = byName.get(name) ?? { dir, files: new Map() };
      found.files.set(file, server);
      byName.set(name, found);
    }
  }

  // Every server of one folder, by name, with the file each definition came from.
  private async scan(dir: string, errors: McpFileError[], prefix: string): Promise<Map<string, Found>> {
    const byName = new Map<string, Found>();
    for (const file of MCP_FILES) {
      const read = readMcpFile(dir, file);
      if (!read) continue;
      if ("error" in read) {
        errors.push({ file: prefix + file, error: read.error });
        continue;
      }
      McpService.add(byName, dir, file, read.servers);
    }
    return byName;
  }

  /**
   * The servers new sessions get from git: worktrees fork from the base branch (the project's, or
   * the one the checkout is on), and from `origin/<base>` when the local branch is only behind it
   * (WorktreeService.forkRef, over the last fetch). A server merged there through a session's pull
   * request reaches every new session before the checkout is pulled, so the list must show it.
   * A file that does not parse at the base is skipped: the checkout's own read reports its files.
   */
  private async base({ root, defaultBranch }: Place): Promise<Base | undefined> {
    const current = await this.worktree.currentBranch(root);
    const branch = defaultBranch || current;
    if (!branch) return undefined;
    const ref = await this.worktree.forkRef(root, branch);
    if (!ref) return undefined;
    const texts = await this.worktree.filesAt(root, ref, MCP_FILES);
    const found = new Map<string, Found>();
    for (const file of MCP_FILES) {
      const text = texts.get(file);
      if (text === undefined) continue;
      const read = parseMcpFile(file, text);
      if ("servers" in read) McpService.add(found, root, file, read.servers);
    }
    return { ref, label: ref.replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, ""), branch, current, found };
  }

  private codexState(def: McpServerDef, files: Map<McpFile, McpFileServer>): McpCodexState {
    const mapped = mcpToCodex(def);
    if ("gap" in mapped) return { state: "gap", gap: mapped.gap };
    const current = files.get(MCP_CODEX_FILE);
    if (!current) return { state: "missing" };
    return { state: codexTablesEqual(codexKnown(current.raw), mapped.table) ? "mirrored" : "differs" };
  }

  // Every server of the checkout: the git root's, then the base branch's that the root lacks,
  // then the bound subfolder's.
  private async servers({ repo, root, subdir }: Place, errors: McpFileError[], base: Base | undefined): Promise<McpServerRow[]> {
    const dotenv = readDotenv(repo);
    const rows = (found: Map<string, Found>, location: McpServerRow["location"], onlyInBase = false): McpServerRow[] =>
      [...found].map(([name, { dir, files }]) => {
        const def = (files.get(MCP_JSON_FILE) ?? files.values().next().value!).def;
        // Sessions spawn with the api's own PATH (the login shell's, taken once at start), so a
        // command missing from it fails every launch on this machine, the check included.
        const missing = def.kind === "stdio" && !commandFound(def.command, dir);
        const install = missing ? mcpInstallCommand(def.command, process.platform) : undefined;
        const editable = !onlyInBase && location === "root" && files.has(MCP_JSON_FILE);
        return {
          name,
          def,
          files: [...files.keys()],
          location,
          editable,
          seenBy: location === "root" ? mcpSeenBy([...files.keys()]) : [],
          ...(editable ? { codex: this.codexState(def, files) } : {}),
          vars: mcpVarRefs(def).map((v) => ({
            ...v,
            state: dotenv[v.name] ? "env-file" : process.env[v.name] ? "process" : "unset",
          })),
          ...(missing ? { missingCommand: { command: def.command, ...(install ? { install } : {}) } } : {}),
          ...(onlyInBase ? { onlyInBase: true as const } : {}),
        };
      });
    const atRoot = await this.scan(root, errors, "");
    const servers = rows(atRoot, "root");
    if (base) servers.push(...rows(new Map([...base.found].filter(([name]) => !atRoot.has(name))), "root", true));
    if (subdir) servers.push(...rows(await this.scan(repo, errors, `${subdir}/`), "subdir"));
    return servers;
  }

  async view(projectId: string): Promise<McpProjectView> {
    const place = this.place(projectId);
    const { repo, root, subdir } = place;
    const errors: McpFileError[] = [];
    const base = await this.base(place);
    const servers = await this.servers(place, errors, base);
    // `git status` lists an untracked folder as `.codex/`, not the file inside it.
    const changed = await this.worktree.uncommittedFiles(root).catch(() => [] as string[]);
    const uncommitted = [MCP_JSON_FILE, MCP_CODEX_FILE].filter((f) => changed.some((c) => c === f || (c.endsWith("/") && f.startsWith(c))));
    const envIgnored = await this.worktree.isIgnored(repo, ".env");
    return {
      root,
      subdir,
      servers,
      uncommitted,
      envIgnored,
      errors,
      // A pull fast-forwards the branch the checkout is on: it brings the base's servers only
      // when that branch is the base, and only when they come from origin's copy of it.
      ...(base ? { base: { ref: base.label, branch: base.branch, pullable: base.current === base.branch && base.ref !== base.branch } } : {}),
    };
  }

  /**
   * The sidebar's MCP mark for every project bound on this machine
   * (docs/specs/2026-12-02-sidebar-mcp-mark.md). Reads the files and the base branch's commit
   * (a few local git reads, no fetch), so it is cheap to poll; a project whose files cannot be
   * read reports that instead of failing the others.
   */
  async summary(): Promise<McpSummary> {
    const bound = this.registry.listProjects().filter((p) => p.localRepoPath);
    const entries = await Promise.all(
      bound.map(async (p): Promise<[string, McpSummary[string]]> => {
        const errors: McpFileError[] = [];
        try {
          const place = placeOf(p.localRepoPath, p.defaultBranch);
          return [p.id, mcpRailEntry(await this.servers(place, errors, await this.base(place)), errors)];
        } catch (err) {
          return [p.id, { servers: [], hidden: [], errors: [(err as Error).message] }];
        }
      }),
    );
    return Object.fromEntries(entries);
  }

  private validate(name: string, body: McpSaveBody): void {
    if (!MCP_NAME_RE.test(name)) throw new McpError("the name may hold only letters, digits, «-» and «_», up to 64 characters");
    const def = body?.def;
    const ok =
      def?.kind === "stdio"
        ? typeof def.command === "string" && def.command.trim() !== "" && Array.isArray(def.args) && def.args.every((a) => typeof a === "string") && isStringMap(def.env)
        : def?.kind === "http" && typeof def.url === "string" && def.url.trim() !== "" && isStringMap(def.headers);
    if (!ok) throw new McpError("the server needs a command, or a URL");
    for (const key of Object.keys(body.secrets ?? {})) if (!MCP_VAR_NAME_RE.test(key)) throw new McpError(`not a variable name: ${key}`);
  }

  // `.mcp.json` first, then the codex mirror: a server with no codex form leaves codex's table,
  // if a hand-written one exists, alone. A different hand-written table is replaced only after
  // the operator saw both (`replaceCodex`).
  private async writeServer(root: string, name: string, def: McpServerDef, replaceCodex: boolean): Promise<void> {
    const mapped = mcpToCodex(def);
    if ("table" in mapped) {
      const current = await readCodexTable(root, name);
      if (current && !replaceCodex && !codexTablesEqual(codexKnown(current), mapped.table)) {
        throw new McpError(`${MCP_CODEX_FILE} already has a different «${name}»`, { current: codexKnown(current), next: mapped.table });
      }
    }
    await writeJsonServer(root, MCP_JSON_FILE, name, def);
    if ("table" in mapped) await writeCodexTable(root, name, mapped.table);
  }

  private async rootServers(root: string): Promise<Map<string, McpFileServer>> {
    const read = readMcpFile(root, MCP_JSON_FILE);
    if (read && "error" in read) throw new McpError(`${MCP_JSON_FILE} does not parse: ${read.error}`);
    return read?.servers ?? new Map();
  }

  /** «Додати» (`create`) and «Змінити». The secrets go to the project's `.env` before the files change. */
  async save(projectId: string, name: string, body: McpSaveBody, create: boolean): Promise<McpProjectView> {
    this.validate(name, body);
    const { repo, root } = this.place(projectId);
    const exists = (await this.rootServers(root)).has(name);
    if (create && exists) throw new McpError(`«${name}» is already in ${MCP_JSON_FILE}`);
    if (!create && !exists) throw new McpError(`«${name}» is not in ${MCP_JSON_FILE}`);
    if (body.secrets && Object.keys(body.secrets).length) await this.env.write(repo, ".env", { set: body.secrets });
    await this.writeServer(root, name, body.def, !!body.replaceCodex);
    return this.view(projectId);
  }

  /**
   * «Видалити»: from the root `.mcp.json` and its codex mirror; at `subdir`, from every MCP file
   * of the bound subfolder (a copy sessions never saw, often a stale duplicate of a root server).
   */
  async remove(projectId: string, name: string, location: McpServerRow["location"] = "root"): Promise<McpProjectView> {
    if (location === "subdir") {
      const { place, found } = await this.found(projectId, name, "subdir");
      for (const file of found.files.keys()) await removeServer(place.repo, file, name);
      return this.view(projectId);
    }
    const { root } = this.place(projectId);
    if (!(await this.rootServers(root)).has(name)) throw new McpError(`«${name}» is not in ${MCP_JSON_FILE}`);
    await writeJsonServer(root, MCP_JSON_FILE, name, null);
    await writeCodexTable(root, name, null);
    return this.view(projectId);
  }

  private async found(projectId: string, name: string, location: McpServerRow["location"]): Promise<{ place: Place; found: Found }> {
    const place = this.place(projectId);
    const dir = location === "root" ? place.root : place.repo;
    const found = (await this.scan(dir, [], "")).get(name);
    if (!found || (location === "subdir" && !place.subdir)) throw new McpError(`no server «${name}»`);
    return { place, found };
  }

  /** «Скопіювати в .mcp.json»: a server defined only in another root file. That file is left as it is. */
  async copyToMcpJson(projectId: string, name: string, replaceCodex: boolean): Promise<McpProjectView> {
    const { place, found } = await this.found(projectId, name, "root");
    if (found.files.has(MCP_JSON_FILE)) throw new McpError(`«${name}» is already in ${MCP_JSON_FILE}`);
    await this.writeServer(place.root, name, found.files.values().next().value!.def, replaceCodex);
    return this.view(projectId);
  }

  /** «Перенести в корінь»: from the bound subfolder's files into the root `.mcp.json`. */
  async moveToRoot(projectId: string, name: string, replaceCodex: boolean): Promise<McpProjectView> {
    const { place, found } = await this.found(projectId, name, "subdir");
    if ((await this.rootServers(place.root)).has(name)) throw new McpError(`«${name}» is already in ${MCP_JSON_FILE} at the repository root`);
    const def = (found.files.get(MCP_JSON_FILE) ?? found.files.values().next().value!).def;
    await this.writeServer(place.root, name, def, replaceCodex);
    for (const file of found.files.keys()) await removeServer(place.repo, file, name);
    return this.view(projectId);
  }

  /**
   * «Перевірити»: in the git root, with the api's environment plus the project's `.env`. A root
   * server the checkout's files lack is checked as the base branch defines it, as sessions get it.
   * Always runs the server; the answer is remembered for the investigation gate (below).
   */
  async check(projectId: string, name: string, location: McpServerRow["location"]): Promise<McpCheckResult> {
    const run = await this.prepare(projectId, name, location);
    const result = await run.check();
    this.checks.set(run.key, { at: Date.now(), result });
    return result;
  }

  // The last check of each server, by everything that decides its answer (the project, the name,
  // the folder, the definition with its variables expanded, and the variable a rejected token is
  // named by), so a changed `.env` or file is a new key. Memory only, nothing stored; a hash, so
  // expanded secrets are not kept as keys.
  private checks = new Map<string, { at: number; result: McpCheckResult }>();

  private async prepare(projectId: string, name: string, location: McpServerRow["location"]): Promise<PreparedCheck> {
    const place = this.place(projectId);
    const found =
      (await this.scan(location === "root" ? place.root : place.repo, [], "")).get(name) ??
      (location === "root" ? (await this.base(place))?.found.get(name) : undefined);
    if (!found || (location === "subdir" && !place.subdir)) throw new McpError(`no server «${name}»`);
    const def = (found.files.get(MCP_JSON_FILE) ?? found.files.values().next().value!).def;
    const env = { ...process.env, ...readDotenv(place.repo) } as Record<string, string>;
    const expanded = expandMcpDef(def, env);
    const tokenVar = mcpTokenVar(def);
    const key = createHash("sha256").update(JSON.stringify([projectId, name, found.dir, expanded, tokenVar])).digest("hex");
    return { key, check: () => checkMcpServer(expanded, found.dir, env, tokenVar) };
  }

  /**
   * The investigation gate (docs/specs/2026-12-14-investigation-card.md, decision 13): each named
   * root server's check, reusing an answer of the last few minutes for the same definition — the
   * form checked them a moment ago — and running the rest in parallel. A name the repository does
   * not define answers as a failed check, not a throw, so the gate names it with the others.
   */
  async gate(projectId: string, names: readonly string[]): Promise<Record<string, McpCheckResult>> {
    const now = Date.now();
    const entries = await Promise.all(
      names.map(async (name): Promise<[string, McpCheckResult]> => {
        let run: PreparedCheck;
        try {
          run = await this.prepare(projectId, name, "root");
        } catch (err) {
          return [name, { ok: false, error: (err as Error).message, stderr: [], ms: 0 }];
        }
        const hit = this.checks.get(run.key);
        if (hit && now - hit.at <= GATE_CHECK_REUSE_MS) return [name, hit.result];
        const result = await run.check();
        this.checks.set(run.key, { at: Date.now(), result });
        return [name, result];
      }),
    );
    return Object.fromEntries(entries);
  }

  /** The servers every session of the project gets: the git root's and the base branch's. */
  async rootServerNames(projectId: string): Promise<string[]> {
    const place = this.place(projectId);
    const rows = await this.servers({ ...place, subdir: "" }, [], await this.base(place));
    return rows.filter((r) => r.location === "root").map((r) => r.name);
  }
}

/** One server ready to check: the key its answer is remembered under, and the check itself. */
type PreparedCheck = { key: string; check: () => Promise<McpCheckResult> };

// How old a check the investigation gate takes as current: long enough to cover filling the form
// in, short enough that a key revoked meanwhile is asked again.
export const GATE_CHECK_REUSE_MS = 5 * 60_000;

function placeOf(repo: string, defaultBranch?: string): Place {
  const root = findGitRoot(repo) ?? repo;
  return { repo, root, subdir: relative(root, repo), ...(defaultBranch ? { defaultBranch } : {}) };
}

function isStringMap(v: unknown): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
}
