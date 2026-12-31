// apps/api/test/doc-index.spec.ts
// The diff/chunk/batch logic of DocIndexService — the acceptance criterion "re-embeds only
// files whose hash changed", plus the full-reindex and deletion paths. The cloud write
// (@kermanych/cloud) is mocked so this asserts WHAT the service decides to send, not the
// Edge Function round trip (which the cloud integration suite covers against a real stack).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { DocIndexRequest, DocIndexResult, DocIndexState } from "@kermanych/cloud";

// vi.hoisted so these exist when the hoisted vi.mock factory runs (a plain const would be
// referenced before initialization).
const { getDocIndexState, indexProjectDocs } = vi.hoisted(() => ({
  getDocIndexState:
    vi.fn<(client: unknown, projectId: string) => Promise<DocIndexState>>(),
  indexProjectDocs:
    vi.fn<(client: unknown, req: DocIndexRequest) => Promise<DocIndexResult>>(),
}));

vi.mock("@kermanych/cloud", () => ({ getDocIndexState, indexProjectDocs }));

import { DOC_CHUNKER_VERSION } from "@kermanych/core";
import { DocIndexService } from "../src/docs/doc-index.service";
import type { DocsRoot } from "../src/worktree/worktree.service";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
// What the index state holds for a file indexed by the current chunker.
const current = (s: string): string => `${DOC_CHUNKER_VERSION}:${sha(s)}`;

// A tiny virtual checkout: folder -> path -> file content.
type Vfs = Record<string, Record<string, string>>;

function makeService(vfs: Vfs, docFolders: string[]) {
  const registry = { listProjects: () => [{ id: "p1", docFolders, localRepoPath: "/repo" }] };
  const sup = { docsRoot: (_id: string, folder: string) => ({ repo: "/repo", dir: `/repo/${folder}` }) };
  const worktree = {
    realDocPath: (_root: DocsRoot, rel: string) => Promise.resolve(rel),
    listDocs: ({ dir }: DocsRoot, rel: string) => {
      const folder = dir.slice("/repo/".length);
      if (rel !== "") return Promise.resolve([]); // flat fixture: no subdirectories
      const files = Object.keys(vfs[folder] ?? {});
      return Promise.resolve(files.map((name) => ({ name, type: "file" as const })));
    },
    readDoc: ({ dir }: DocsRoot, rel: string) => {
      const folder = dir.slice("/repo/".length);
      const content = vfs[folder]?.[rel];
      if (content === undefined) return Promise.reject(new Error("not a file"));
      return Promise.resolve({ path: rel, content, binary: false, truncated: false });
    },
  };
  const auth = { cloudClient: () => ({}) };
  // Test seam: the four collaborators are exercised only through the narrow surface above.
  return new DocIndexService(
    sup as unknown as ConstructorParameters<typeof DocIndexService>[0],
    worktree as unknown as ConstructorParameters<typeof DocIndexService>[1],
    registry as unknown as ConstructorParameters<typeof DocIndexService>[2],
    auth as unknown as ConstructorParameters<typeof DocIndexService>[3],
  );
}

function state(files: { folder: string; path: string; fileHash: string }[]): DocIndexState {
  return {
    files: files.map((f) => ({ ...f, chunkCount: 1, indexedAt: "2026-09-10T00:00:00Z" })),
    fileCount: files.length,
    chunkCount: files.length,
    lastIndexedAt: files.length ? "2026-09-10T00:00:00Z" : null,
  };
}

beforeEach(() => {
  getDocIndexState.mockReset();
  indexProjectDocs.mockReset();
  indexProjectDocs.mockImplementation((_c, req) =>
    Promise.resolve({
      indexedFiles: req.upserts.length,
      deletedFiles: req.deletes.length,
      chunkCount: req.upserts.reduce((n, u) => n + u.chunks.length, 0),
      embeddingModel: "voyage-4-lite",
    }),
  );
});

describe("DocIndexService.reindex — incremental", () => {
  it("re-embeds only files whose hash changed, deletes files gone from the checkout, and skips the rest", async () => {
    const vfs: Vfs = { docs: { "a.md": "# A\nunchanged body", "b.md": "# B\nnew body" } };
    // a.md matches its stored hash (unchanged); b.md's stored hash is stale (changed); c.md is
    // in the index but no longer on disk (deleted).
    getDocIndexState.mockResolvedValue(
      state([
        { folder: "docs", path: "a.md", fileHash: current("# A\nunchanged body") },
        { folder: "docs", path: "b.md", fileHash: "stale" },
        { folder: "docs", path: "c.md", fileHash: "whatever" },
      ]),
    );

    const svc = makeService(vfs, ["docs"]);
    const res = await svc.reindex("p1");

    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
    const req = indexProjectDocs.mock.calls[0]![1];
    expect(req.upserts.map((u) => u.path)).toEqual(["b.md"]); // only the changed file
    expect(req.deletes).toEqual([{ folder: "docs", path: "c.md" }]); // the vanished file
    expect(res.unchangedFiles).toBe(1); // a.md
    expect(res.indexedFiles).toBe(1);
    expect(res.deletedFiles).toBe(1);
  });

  it("does not call the Edge Function at all when nothing changed", async () => {
    const vfs: Vfs = { docs: { "a.md": "# A\nbody" } };
    getDocIndexState.mockResolvedValue(state([{ folder: "docs", path: "a.md", fileHash: current("# A\nbody") }]));

    const res = await makeService(vfs, ["docs"]).reindex("p1");
    expect(indexProjectDocs).not.toHaveBeenCalled();
    expect(res).toMatchObject({ indexedFiles: 0, deletedFiles: 0, unchangedFiles: 1 });
  });

  it("re-indexes an unchanged file chunked by another version, once", async () => {
    const text = "# A\nbody";
    const vfs: Vfs = { docs: { "first.md": text, "older.md": text, "current.md": text } };
    getDocIndexState.mockResolvedValue(
      state([
        { folder: "docs", path: "first.md", fileHash: sha(text) }, // before the version was recorded
        { folder: "docs", path: "older.md", fileHash: `${DOC_CHUNKER_VERSION - 1}:${sha(text)}` },
        { folder: "docs", path: "current.md", fileHash: current(text) },
      ]),
    );
    const svc = makeService(vfs, ["docs"]);
    expect(await svc.reindex("p1")).toMatchObject({ indexedFiles: 2, unchangedFiles: 1 });
    const { upserts } = indexProjectDocs.mock.calls[0]![1];
    expect(upserts.map((u) => u.path)).toEqual(["first.md", "older.md"]);

    // The next run diffs against what this one wrote, and finds nothing to do.
    getDocIndexState.mockResolvedValue(
      state([{ folder: "docs", path: "current.md", fileHash: current(text) }, ...upserts]),
    );
    expect(await svc.reindex("p1")).toMatchObject({ indexedFiles: 0, unchangedFiles: 3 });
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });
});

describe("DocIndexService.reindex — full", () => {
  it("re-embeds every file regardless of hash", async () => {
    const vfs: Vfs = { docs: { "a.md": "# A\nbody", "b.md": "# B\nbody" } };
    getDocIndexState.mockResolvedValue(
      state([
        { folder: "docs", path: "a.md", fileHash: current("# A\nbody") }, // hash matches, but full ignores that
        { folder: "docs", path: "b.md", fileHash: current("# B\nbody") },
      ]),
    );

    const res = await makeService(vfs, ["docs"]).reindex("p1", { full: true });
    const req = indexProjectDocs.mock.calls[0]![1];
    expect(req.upserts.map((u) => u.path).sort()).toEqual(["a.md", "b.md"]);
    expect(res.unchangedFiles).toBe(0);
  });
});

describe("DocIndexService — file selection", () => {
  it("skips non-documentation files (images, source) and never sends them", async () => {
    const vfs: Vfs = { docs: { "guide.md": "# Guide\nprose", "logo.png": "PNGDATA", "app.ts": "export const x = 1" } };
    getDocIndexState.mockResolvedValue(state([]));

    await makeService(vfs, ["docs"]).reindex("p1", { full: true });
    const req = indexProjectDocs.mock.calls[0]![1];
    expect(req.upserts.map((u) => u.path)).toEqual(["guide.md"]);
  });
});

// Three files too large to share a request (CHUNK_BATCH chunks each): one request per file.
const LARGE = Array.from({ length: 100 }, (_, i) => `# Section ${i}\nbody`).join("\n\n");

describe("DocIndexService.reindex — failures", () => {
  it("indexes the files after a request that failed, and names the ones that were not", async () => {
    getDocIndexState.mockResolvedValue(state([]));
    const ok = indexProjectDocs.getMockImplementation()!;
    indexProjectDocs.mockImplementation((c, req) =>
      req.upserts.some((u) => u.path === "a.md")
        ? Promise.reject(new Error("canceling statement due to statement timeout"))
        : ok(c, req),
    );

    const res = await makeService({ docs: { "a.md": LARGE, "b.md": LARGE, "c.md": LARGE } }, ["docs"]).reindex("p1");

    expect(res.indexedFiles).toBe(2);
    expect(res.failed).toEqual([
      { folder: "docs", path: "a.md", error: "canceling statement due to statement timeout" },
    ]);
  });

  it("passes on the files the function could not write", async () => {
    getDocIndexState.mockResolvedValue(state([]));
    const failed = [{ folder: "docs", path: "a.md", error: "timeout" }];
    indexProjectDocs.mockResolvedValue({ indexedFiles: 1, deletedFiles: 0, chunkCount: 1, embeddingModel: "m", failed });

    const res = await makeService({ docs: { "a.md": "# A", "b.md": "# B" } }, ["docs"]).reindex("p1");
    expect(res).toMatchObject({ indexedFiles: 1, failed });
  });
});

describe("DocIndexService.reindex — concurrent calls", () => {
  it("runs one index of a project at a time, and a failed one does not block the next", async () => {
    getDocIndexState.mockResolvedValue(state([]));
    const svc = makeService({ docs: { "a.md": "# A\nbody" } }, ["docs"]);
    const gate = Promise.withResolvers<DocIndexState>();
    getDocIndexState.mockReturnValueOnce(gate.promise);

    const first = svc.reindex("p1");
    const second = svc.reindex("p1");
    await new Promise((r) => setTimeout(r, 10));
    expect(getDocIndexState).toHaveBeenCalledTimes(1);

    gate.reject(new Error("cloud is down"));
    await expect(first).rejects.toThrow("cloud is down");
    await expect(second).resolves.toMatchObject({ indexedFiles: 1 });
  });
});
