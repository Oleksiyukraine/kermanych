// apps/api/src/docs/doc-index.service.ts
// The local half of documentation indexing. It walks the project's PUBLISHED doc folders in
// the bound checkout, hashes each file, diffs against the cloud index state, chunks the
// files whose hash differs (the content or the chunker changed), and hands the changes to the
// docs-rag Edge Function to be embedded and written.
//
// Division of labour (do not collapse it):
//   • Path access stays behind SupervisorService.docsRoot() and WorktreeService's docs readers,
//     so this inherits the bound-project, published-folder, `..`/absolute and symlink guards
//     and never opens a second path into the checkout.
//   • Chunking is @kermanych/core's chunkMarkdown, unit-tested without a repo.
//   • Embedding and the cloud WRITE happen in the Edge Function under the OPERATOR's JWT
//     (AuthService.cloudClient) — the api holds no service-role key and never writes chunks
//     directly, so RLS is the isolation surface.
import { Injectable, Logger } from "@nestjs/common";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chunkMarkdown,
  DOC_CHUNKER_VERSION,
  DOC_SEARCH_RECENT_DAYS,
  DOC_SEARCH_REFRESH_INTERVAL_MS,
  isDocPath,
  type DocIndexFailure,
  type DocIndexHold,
  type DocIndexStatus,
  type DocPullRule,
  type DocSearchRefresh,
  type Project,
} from "@kermanych/core";
import {
  getDocIndexState,
  getDocSearchUsage,
  indexProjectDocs,
  type DocIndexDelete,
  type DocIndexFile,
  type DocIndexState,
  type DocIndexUpsert,
} from "@kermanych/cloud";
import { within } from "../runtime/omp-services";
import { SupervisorService } from "../supervisor/supervisor.service";
import { WorktreeService, type DocsRoot } from "../worktree/worktree.service";
import { RegistryService } from "../registry/registry.service";
import { AuthService } from "../auth/auth.service";

// One file found in the checkout that is worth indexing.
type LocalDocFile = { folder: string; path: string; content: string; hash: string };

export type DocReindexResult = {
  indexedFiles: number;
  deletedFiles: number;
  unchangedFiles: number;
  chunkCount: number;
  embeddingModel: string;
  // Files left out of this run. The next one retries every file whose index is not current.
  failed: DocIndexFailure[];
};

// The checkout against the cloud index: what a run would write and delete.
type DocDiff = { state: DocIndexState; local: LocalDocFile[]; changed: LocalDocFile[]; gone: DocIndexFile[]; behind: number };

// One Edge Function call carries at most this many chunks, so a large re-index is split into
// several bounded requests rather than one payload that could exceed the function's limits.
const CHUNK_BATCH = 100;

@Injectable()
export class DocIndexService {
  private readonly log = new Logger(DocIndexService.name);
  // The last queued run of each project, see reindex().
  private readonly tail = new Map<string, Promise<unknown>>();
  // The projects whose run is going now.
  private readonly running = new Set<string>();
  // When a search last started a refresh of each project, epoch ms.
  private readonly searchRefreshAt = new Map<string, number>();

  constructor(
    private sup: SupervisorService,
    private worktree: WorktreeService,
    private registry: RegistryService,
    private auth: AuthService,
  ) {}

  // Re-index a project's documentation. `full` re-embeds every file regardless of hash (the
  // manual "reindex everything" action); the default is incremental — only files whose hash
  // differs from the cloud state (the content or the chunker changed), plus deletions for files
  // that vanished from the checkout.
  //
  // One run per project at a time: two at once write the same rows and wait on each other's
  // locks until both time out. A later call waits rather than joining the running one, which may
  // have read the checkout before the pull that asked for it.
  reindex(projectId: string, opts: { full?: boolean } = {}): Promise<DocReindexResult> {
    return this.enqueue(projectId, () => this.run(projectId, opts));
  }

  // After a successful Pull, in the background: refresh the index of a project somebody searches
  // (docs/specs/2026-12-31-docs-index-on-demand-refresh.md, decisions 2, 3 and 5).
  afterPull(projectId: string): void {
    this.background(projectId, async () => {
      const project = this.project(projectId);
      if (await this.hold(project, false)) return false;
      const client = this.auth.cloudClient();
      const { rule } = await this.pullRule(client, project, async () => (await getDocIndexState(client, projectId)).fileCount > 0);
      return rule !== "unused";
    });
  }

  // A search of the project is about to run: say how far the index is from the checkout, and start
  // a refresh in the background unless one was started recently or this checkout must not write.
  // `buildFirst: false` leaves a project without an index without one.
  async refreshForSearch(projectId: string, { buildFirst = true }: { buildFirst?: boolean } = {}): Promise<DocSearchRefresh> {
    const project = this.project(projectId);
    const { state, behind } = await this.compare(this.auth.cloudClient(), projectId);
    const indexed = state.fileCount > 0;
    const hold = await this.hold(project, indexed);
    const last = this.searchRefreshAt.get(projectId);
    const start = behind > 0 && !hold && (indexed || buildFirst) && (last === undefined || Date.now() - last >= DOC_SEARCH_REFRESH_INTERVAL_MS);
    if (start) {
      this.searchRefreshAt.set(projectId, Date.now());
      // Asked again when its turn comes: a run before it may take minutes, enough to switch the branch.
      this.background(projectId, async () => !(await this.hold(project, indexed)));
    }
    return { indexed, behind, updating: start || this.running.has(projectId), ...(hold ? { hold } : {}) };
  }

  // The index block of «Документація».
  async status(projectId: string): Promise<DocIndexStatus> {
    const project = this.project(projectId);
    const client = this.auth.cloudClient();
    const { state, behind } = await this.compare(client, projectId);
    const indexed = state.fileCount > 0;
    const [hold, { rule, usage }] = await Promise.all([
      this.hold(project, indexed),
      this.pullRule(client, project, () => indexed),
    ]);
    return {
      fileCount: state.fileCount,
      lastIndexedAt: state.lastIndexedAt,
      behind,
      updating: this.running.has(projectId),
      usage,
      afterPull: rule,
      ...(hold ? { hold } : {}),
    };
  }

  private project(projectId: string): Project {
    const project = this.registry.listProjects().find((p) => p.id === projectId);
    if (!project) throw new Error("project not found");
    return project;
  }

  // Whether this checkout may write the shared index without being asked. On another branch, or
  // behind the base, it would write older files over a teammate's and delete the ones it lacks.
  // Lagging commits hold back nothing while there is no index to spoil.
  private async hold(project: Project, indexed: boolean): Promise<DocIndexHold | undefined> {
    const at = await this.sup.checkoutState(project.id);
    if (project.defaultBranch && at.branch !== project.defaultBranch)
      return { kind: "branch", branch: at.branch ?? "", base: project.defaultBranch };
    if (indexed && at.base && at.behind > 0) return { kind: "behind", base: at.base, commits: at.behind };
    return undefined;
  }

  private async pullRule(
    client: SupabaseClient,
    project: Project,
    indexed: () => boolean | Promise<boolean>,
  ): Promise<{ rule: DocPullRule; usage: DocIndexStatus["usage"] }> {
    let usage: NonNullable<DocIndexStatus["usage"]>;
    try {
      usage = await getDocSearchUsage(client, project.id);
    } catch (err) {
      this.log.debug(`docs search usage of ${project.id} not read: ${err instanceof Error ? err.message : String(err)}`);
      return { rule: "unknown", usage: null };
    }
    const recent = Date.now() - DOC_SEARCH_RECENT_DAYS * 86_400_000;
    if (usage.lastSearchedAt && Date.parse(usage.lastSearchedAt) >= recent) return { rule: "searched", usage };
    const user = this.auth.current();
    const bot = user && project.workspaceId ? this.registry.getSlackToken(project.workspaceId, user.userId) : undefined;
    return { rule: bot && (await indexed()) ? "slack" : "unused", usage };
  }

  // An incremental run nobody waits for, when its turn comes and `wanted` still says so. What was
  // not indexed is toasted, and «Документація» is told when the run starts and when it ends.
  private background(projectId: string, wanted: () => Promise<boolean>): void {
    const changed = () => this.sup.publish({ type: "docs_index_changed", projectId });
    void this.enqueue(projectId, async () => {
      if (!(await wanted())) return;
      const run = this.run(projectId, {});
      changed();
      try {
        const { failed } = await run;
        if (failed.length) this.sup.publish({ type: "docs_index_failed", projectId, failed });
      } finally {
        changed();
      }
    }).catch((err: unknown) => {
      const error = err instanceof Error ? err.message : String(err);
      this.log.warn(`background docs reindex failed for ${projectId}: ${error}`);
      this.sup.publish({ type: "docs_index_failed", projectId, failed: [], error });
    });
  }

  private enqueue<T>(projectId: string, go: () => Promise<T>): Promise<T> {
    const next = this.tail.get(projectId)?.then(go, go) ?? go();
    this.tail.set(projectId, next);
    const done = () => {
      if (this.tail.get(projectId) === next) this.tail.delete(projectId);
    };
    next.then(done, done);
    return next;
  }

  private async run(projectId: string, opts: { full?: boolean }): Promise<DocReindexResult> {
    this.running.add(projectId);
    try {
      return await this.write(projectId, opts);
    } finally {
      this.running.delete(projectId);
    }
  }

  private async compare(client: SupabaseClient, projectId: string): Promise<DocDiff> {
    const [local, state] = await Promise.all([this.collectLocalFiles(projectId), getDocIndexState(client, projectId)]);
    const prevByKey = new Map(state.files.map((f) => [key(f.folder, f.path), f.fileHash]));
    const localKeys = new Set(local.map((f) => key(f.folder, f.path)));
    const changed = local.filter((f) => prevByKey.get(key(f.folder, f.path)) !== f.hash);
    const gone = state.files.filter((f) => !localKeys.has(key(f.folder, f.path)));
    return { state, local, changed, gone, behind: changed.length + gone.length };
  }

  private async write(projectId: string, opts: { full?: boolean }): Promise<DocReindexResult> {
    const client = this.auth.cloudClient();
    const { local, changed, gone } = await this.compare(client, projectId);
    const files = opts.full ? local : changed;
    const unchangedFiles = local.length - files.length;
    const upserts: DocIndexUpsert[] = files.map((f) => ({
      folder: f.folder,
      path: f.path,
      fileHash: f.hash,
      chunks: chunkMarkdown(f.content),
    }));
    const deletes: DocIndexDelete[] = gone.map((f) => ({ folder: f.folder, path: f.path }));

    let indexedFiles = 0;
    let deletedFiles = 0;
    let chunkCount = 0;
    let embeddingModel = "voyage-4-lite";
    const failed: DocIndexFailure[] = [];

    // Deletes ride the first request so a re-index that only removed files still round-trips
    // once; then upserts are flushed in chunk-bounded batches.
    let pendingDeletes = deletes;
    let batch: DocIndexUpsert[] = [];
    let batchChunks = 0;
    const flush = async () => {
      if (batch.length === 0 && pendingDeletes.length === 0) return;
      const req = { projectId, upserts: batch, deletes: pendingDeletes };
      pendingDeletes = [];
      batch = [];
      batchChunks = 0;
      try {
        const res = await indexProjectDocs(client, req);
        indexedFiles += res.indexedFiles;
        deletedFiles += res.deletedFiles;
        chunkCount += res.chunkCount;
        embeddingModel = res.embeddingModel;
        if (res.failed) failed.push(...res.failed);
      } catch (err) {
        // The request itself failed, so which of its files were written is unknown: all of them
        // count as failed, and the batches after it still go.
        const error = err instanceof Error ? err.message : String(err);
        for (const f of [...req.upserts, ...req.deletes]) failed.push({ folder: f.folder, path: f.path, error });
      }
    };

    for (const u of upserts) {
      // A single file larger than the batch still goes on its own request rather than being
      // split across two (its chunks are one file's rows).
      if (batch.length > 0 && batchChunks + u.chunks.length > CHUNK_BATCH) await flush();
      batch.push(u);
      batchChunks += u.chunks.length;
    }
    await flush();

    for (const f of failed) this.log.warn(`docs reindex ${projectId}: ${f.folder}/${f.path} not indexed: ${f.error}`);
    this.log.debug(`docs reindex ${projectId}: +${indexedFiles} ~${unchangedFiles} -${deletedFiles} (${chunkCount} chunks)`);
    return { indexedFiles, deletedFiles, unchangedFiles, chunkCount, embeddingModel, failed };
  }

  // Every indexable documentation file under the project's published folders, with content
  // and a hash of it, prefixed with the chunker's version. Non-doc files (images, source), binary blobs, oversized files and
  // empty files are skipped — the index holds prose only.
  private async collectLocalFiles(projectId: string): Promise<LocalDocFile[]> {
    const out: LocalDocFile[] = [];
    for (const folder of this.project(projectId).docFolders ?? []) {
      // docsRoot re-validates the folder (published + no escape) and throws for an unbound
      // project — the same guard the preview uses.
      await this.walk(this.sup.docsRoot(projectId, folder), folder, "", out);
    }
    return out;
  }

  // `real`: where `rel` really is in the folder; `linked`: the walk came to it through a symlink.
  // A linked folder is indexed under its own path, like a linked file. Two links are not followed,
  // so the walk ends: one to a folder it is already in (`docs/loop -> .`), and one met inside a
  // linked folder. What they lead to is in the published folder and indexed under its real path.
  // Nor is a link in `node_modules`: pnpm links every package once per package that depends on it.
  private async walk(root: DocsRoot, folder: string, rel: string, out: LocalDocFile[], real = "", linked = false): Promise<void> {
    let entries: { name: string; type: "dir" | "file" }[];
    try {
      entries = await this.worktree.listDocs(root, rel);
    } catch {
      // A configured folder absent from THIS checkout, or one that is a link out of the
      // repository, is nothing to index, not an error.
      return;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.type === "dir") {
        const dir = await this.worktree.realDocPath(root, childRel).catch(() => null);
        if (dir === null) continue;
        const link = dir !== join(real, e.name);
        if (link && (linked || dir === "" || within(real, dir) || childRel.split("/").includes("node_modules"))) continue;
        await this.walk(root, folder, childRel, out, dir, linked || link);
        continue;
      }
      // isDocPath excludes images (SVG included, though it is text) and source: only
      // markup-family and conventional doc names pass — "index prose, skip images/code".
      if (!isDocPath(childRel)) continue;
      // The name of the file really read must pass too: a link `x.md -> .env` inside the folder
      // must not give the index a file it would not take on its own.
      const file = await this.worktree.realDocPath(root, childRel).catch(() => null);
      if (!file || !isDocPath(file)) continue;
      const fc = await this.worktree.readDoc(root, childRel).catch(() => null);
      if (!fc || fc.binary || fc.truncated || fc.content.trim() === "") continue;
      out.push({
        folder,
        path: childRel,
        content: fc.content,
        hash: `${DOC_CHUNKER_VERSION}:${createHash("sha256").update(fc.content).digest("hex")}`,
      });
    }
  }
}

// The (folder, path) identity of a file. NUL-joined so no folder/path pair can collide with
// another by concatenation.
function key(folder: string, path: string): string {
  return `${folder}\u0000${path}`;
}
