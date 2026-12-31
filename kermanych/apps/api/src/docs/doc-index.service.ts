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
import { chunkMarkdown, DOC_CHUNKER_VERSION, isDocPath, type DocIndexFailure } from "@kermanych/core";
import {
  getDocIndexState,
  indexProjectDocs,
  type DocIndexDelete,
  type DocIndexUpsert,
} from "@kermanych/cloud";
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

// One Edge Function call carries at most this many chunks, so a large re-index is split into
// several bounded requests rather than one payload that could exceed the function's limits.
const CHUNK_BATCH = 100;

@Injectable()
export class DocIndexService {
  private readonly log = new Logger(DocIndexService.name);
  // The last queued run of each project, see reindex().
  private readonly tail = new Map<string, Promise<unknown>>();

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
    const go = () => this.run(projectId, opts);
    const next = this.tail.get(projectId)?.then(go, go) ?? go();
    this.tail.set(projectId, next);
    const done = () => {
      if (this.tail.get(projectId) === next) this.tail.delete(projectId);
    };
    next.then(done, done);
    return next;
  }

  private async run(projectId: string, opts: { full?: boolean }): Promise<DocReindexResult> {
    const client = this.auth.cloudClient();
    const local = await this.collectLocalFiles(projectId);
    const state = await getDocIndexState(client, projectId);

    const prevByKey = new Map(state.files.map((f) => [key(f.folder, f.path), f.fileHash]));
    const localKeys = new Set(local.map((f) => key(f.folder, f.path)));

    const upserts: DocIndexUpsert[] = [];
    let unchangedFiles = 0;
    for (const f of local) {
      if (!opts.full && prevByKey.get(key(f.folder, f.path)) === f.hash) {
        unchangedFiles++;
        continue;
      }
      upserts.push({ folder: f.folder, path: f.path, fileHash: f.hash, chunks: chunkMarkdown(f.content) });
    }

    const deletes: DocIndexDelete[] = state.files
      .filter((f) => !localKeys.has(key(f.folder, f.path)))
      .map((f) => ({ folder: f.folder, path: f.path }));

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
    const project = this.registry.listProjects().find((p) => p.id === projectId);
    if (!project) throw new Error("project not found");
    const out: LocalDocFile[] = [];
    for (const folder of project.docFolders ?? []) {
      // docsRoot re-validates the folder (published + no escape) and throws for an unbound
      // project — the same guard the preview uses.
      await this.walk(this.sup.docsRoot(projectId, folder), folder, "", out);
    }
    return out;
  }

  private async walk(root: DocsRoot, folder: string, rel: string, out: LocalDocFile[]): Promise<void> {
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
        await this.walk(root, folder, childRel, out);
        continue;
      }
      // isDocPath excludes images (SVG included, though it is text) and source: only
      // markup-family and conventional doc names pass — "index prose, skip images/code".
      if (!isDocPath(childRel)) continue;
      // The name of the file really read must pass too: a link `x.md -> .env` inside the folder
      // must not give the index a file it would not take on its own.
      const real = await this.worktree.realDocPath(root, childRel).catch(() => null);
      if (!real || !isDocPath(real)) continue;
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
