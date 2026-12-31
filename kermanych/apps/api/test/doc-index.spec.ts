// apps/api/test/doc-index.spec.ts
// The diff/chunk/batch logic of DocIndexService — the acceptance criterion "re-embeds only
// files whose hash changed", plus the full-reindex and deletion paths. The cloud write
// (@kermanych/cloud) is mocked so this asserts WHAT the service decides to send, not the
// Edge Function round trip (which the cloud integration suite covers against a real stack).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { DocIndexRequest, DocIndexResult, DocIndexState, DocSearchUsage } from "@kermanych/cloud";

// vi.hoisted so these exist when the hoisted vi.mock factory runs (a plain const would be
// referenced before initialization).
const { getDocIndexState, getDocSearchUsage, indexProjectDocs } = vi.hoisted(() => ({
  getDocIndexState:
    vi.fn<(client: unknown, projectId: string) => Promise<DocIndexState>>(),
  getDocSearchUsage:
    vi.fn<(client: unknown, projectId: string) => Promise<DocSearchUsage>>(),
  indexProjectDocs:
    vi.fn<(client: unknown, req: DocIndexRequest) => Promise<DocIndexResult>>(),
}));

vi.mock("@kermanych/cloud", () => ({ getDocIndexState, getDocSearchUsage, indexProjectDocs }));

import { DOC_CHUNKER_VERSION, DOC_SEARCH_REFRESH_INTERVAL_MS, type CheckoutState, type ServerEvent } from "@kermanych/core";
import { DocIndexService } from "../src/docs/doc-index.service";
import type { DocsRoot } from "../src/worktree/worktree.service";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
// What the index state holds for a file indexed by the current chunker.
const current = (s: string): string => `${DOC_CHUNKER_VERSION}:${sha(s)}`;

// A tiny virtual checkout: folder -> path -> file content.
type Vfs = Record<string, Record<string, string>>;

// Where the checkout stands, the Slack bots of this machine by workspace, and what was published.
type World = { checkout: Partial<CheckoutState>; slack: string[]; events: ServerEvent[] };

function makeService(vfs: Vfs, docFolders: string[], world: World = { checkout: {}, slack: [], events: [] }) {
  const registry = {
    listProjects: () => [{ id: "p1", docFolders, localRepoPath: "/repo", workspaceId: "w1", defaultBranch: "dev" }],
    getSlackToken: (workspaceId: string, userId: string) =>
      userId === "u1" && world.slack.includes(workspaceId) ? { workspaceId } : undefined,
  };
  const sup = {
    docsRoot: (_id: string, folder: string) => ({ repo: "/repo", dir: `/repo/${folder}` }),
    checkoutState: () => Promise.resolve({ branch: "dev", sha: "abc", base: "dev", behind: 0, ahead: 0, ...world.checkout }),
    publish: (e: ServerEvent) => world.events.push(e),
  };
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
  const auth = { cloudClient: () => ({}), current: () => ({ userId: "u1" }) };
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
  getDocSearchUsage.mockReset();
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

const DAY = 86_400_000;
const searched = (daysAgo: number): DocSearchUsage => ({
  count: 1,
  lastSearchedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
});
const NEVER: DocSearchUsage = { count: 0, lastSearchedAt: null };
const INDEXED = state([{ folder: "docs", path: "a.md", fileHash: "stale" }]);
const world = (over: Partial<World> = {}): World => ({ checkout: {}, slack: [], events: [], ...over });
// Long enough for a background run over these stubs to end; nothing in it waits on a timer.
const settled = () => new Promise((r) => setTimeout(r, 20));

describe("DocIndexService.afterPull", () => {
  const cases: [string, Partial<World>, () => Promise<DocSearchUsage>, DocIndexState, boolean][] = [
    ["never searched", {}, async () => NEVER, INDEXED, false],
    ["searched 10 days ago", {}, async () => searched(10), INDEXED, true],
    ["searched 40 days ago", {}, async () => searched(40), INDEXED, false],
    ["a Slack bot here and an index", { slack: ["w1"] }, async () => NEVER, INDEXED, true],
    ["a Slack bot here and no index", { slack: ["w1"] }, async () => NEVER, state([]), false],
    ["a Slack bot of another workspace", { slack: ["w2"] }, async () => NEVER, INDEXED, false],
    ["the searches cannot be read", {}, () => Promise.reject(new Error("no such table")), INDEXED, true],
    ["searched, but on another branch", { checkout: { branch: "feature/x" } }, async () => searched(1), INDEXED, false],
    ["searched, but on a detached HEAD", { checkout: { branch: undefined } }, async () => searched(1), INDEXED, false],
    ["unreadable searches on another branch", { checkout: { branch: "x" } }, () => Promise.reject(new Error("offline")), INDEXED, false],
  ];
  it.each(cases)("%s", async (_name, over, usage, index, runs) => {
    getDocIndexState.mockResolvedValue(index);
    getDocSearchUsage.mockImplementation(usage);
    const w = world(over);
    makeService({ docs: { "a.md": "# A\nbody" } }, ["docs"], w).afterPull("p1");
    await settled();
    expect(indexProjectDocs).toHaveBeenCalledTimes(runs ? 1 : 0);
    expect(w.events).toEqual(runs ? Array(2).fill({ type: "docs_index_changed", projectId: "p1" }) : []);
  });

  it("publishes the files left out, and a run that failed whole", async () => {
    getDocSearchUsage.mockResolvedValue(searched(1));
    getDocIndexState.mockResolvedValue(INDEXED);
    indexProjectDocs.mockRejectedValueOnce(new Error("timeout"));
    const w = world();
    const svc = makeService({ docs: { "a.md": "# A\nbody" } }, ["docs"], w);
    svc.afterPull("p1");
    await settled();
    expect(w.events).toContainEqual({ type: "docs_index_failed", projectId: "p1", failed: [{ folder: "docs", path: "a.md", error: "timeout" }] });

    getDocIndexState.mockRejectedValue(new Error("cloud is down"));
    svc.afterPull("p1");
    await settled();
    expect(w.events).toContainEqual({ type: "docs_index_failed", projectId: "p1", failed: [], error: "cloud is down" });
  });
});

describe("DocIndexService.refreshForSearch", () => {
  it("answers with the lag before the run ends, and starts one run in ten minutes", async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      getDocIndexState.mockResolvedValue(
        state([
          { folder: "docs", path: "a.md", fileHash: "stale" },
          { folder: "docs", path: "gone.md", fileHash: "x" },
        ]),
      );
      const written = Promise.withResolvers<DocIndexResult>();
      indexProjectDocs.mockReturnValue(written.promise);
      const svc = makeService({ docs: { "a.md": "# A\nnew", "b.md": "# B\nnew" } }, ["docs"]);

      // Changed, new and deleted.
      expect(await svc.refreshForSearch("p1")).toEqual({ indexed: true, behind: 3, updating: true });
      await settled();
      expect(indexProjectDocs).toHaveBeenCalledTimes(1);
      // Asked again while it runs, and once it is over: nothing new starts.
      expect(await svc.refreshForSearch("p1")).toMatchObject({ updating: true });
      written.resolve({ indexedFiles: 2, deletedFiles: 1, chunkCount: 2, embeddingModel: "m" });
      await settled();
      now.mockReturnValue(start + DOC_SEARCH_REFRESH_INTERVAL_MS - 1);
      expect(await svc.refreshForSearch("p1")).toEqual({ indexed: true, behind: 3, updating: false });
      await settled();
      expect(indexProjectDocs).toHaveBeenCalledTimes(1);

      now.mockReturnValue(start + DOC_SEARCH_REFRESH_INTERVAL_MS);
      expect(await svc.refreshForSearch("p1")).toMatchObject({ updating: true });
      await settled();
      expect(indexProjectDocs).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it("starts one run for two searches at once", async () => {
    getDocIndexState.mockResolvedValue(INDEXED);
    const svc = makeService({ docs: { "a.md": "# A\nnew" } }, ["docs"]);
    await Promise.all([svc.refreshForSearch("p1"), svc.refreshForSearch("p1")]);
    await settled();
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });

  it("does not spend the interval on an index that is current", async () => {
    const text = "# A\nbody";
    getDocIndexState.mockResolvedValueOnce(state([{ folder: "docs", path: "a.md", fileHash: current(text) }]));
    const svc = makeService({ docs: { "a.md": text } }, ["docs"]);
    expect(await svc.refreshForSearch("p1")).toEqual({ indexed: true, behind: 0, updating: false });
    getDocIndexState.mockResolvedValue(INDEXED);
    expect(await svc.refreshForSearch("p1")).toMatchObject({ behind: 1, updating: true });
  });

  it("builds the first index", async () => {
    getDocIndexState.mockResolvedValue(state([]));
    const svc = makeService({ docs: { "a.md": "# A" } }, ["docs"], world({ checkout: { behind: 4 } }));
    expect(await svc.refreshForSearch("p1")).toEqual({ indexed: false, behind: 1, updating: true });
    await settled();
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another branch", { branch: "feature/x" }, { kind: "branch", branch: "feature/x", base: "dev" }],
    ["a checkout older than its base", { behind: 4 }, { kind: "behind", base: "dev", commits: 4 }],
  ])("leaves the shared index alone from %s", async (_name, checkout, hold) => {
    getDocIndexState.mockResolvedValue(INDEXED);
    const svc = makeService({ docs: { "a.md": "# A" } }, ["docs"], world({ checkout }));
    expect(await svc.refreshForSearch("p1")).toEqual({ indexed: true, behind: 1, updating: false, hold });
    await settled();
    expect(indexProjectDocs).not.toHaveBeenCalled();
    // The manual «Переіндексувати» does not ask where the checkout is.
    await svc.reindex("p1", { full: true });
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });

  it("asks for the branch again when its turn comes", async () => {
    getDocIndexState.mockResolvedValue(INDEXED);
    const w = world();
    const svc = makeService({ docs: { "a.md": "# A" } }, ["docs"], w);
    const manual = Promise.withResolvers<DocIndexResult>();
    indexProjectDocs.mockReturnValueOnce(manual.promise);
    const reindexing = svc.reindex("p1", { full: true });
    await svc.refreshForSearch("p1");
    w.checkout = { branch: "feature/x" };
    manual.resolve({ indexedFiles: 1, deletedFiles: 0, chunkCount: 1, embeddingModel: "m" });
    await reindexing;
    await settled();
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });
});

describe("DocIndexService.status", () => {
  it("tells the size, the lag, the searches and what a Pull will do", async () => {
    getDocIndexState.mockResolvedValue(INDEXED);
    const usage = searched(3);
    getDocSearchUsage.mockResolvedValue(usage);
    const files = { docs: { "a.md": "# A", "b.md": "# B" } };
    expect(await makeService(files, ["docs"]).status("p1")).toEqual({
      fileCount: 1, lastIndexedAt: "2026-09-10T00:00:00Z", behind: 2, updating: false, usage, afterPull: "searched",
    });
    expect(indexProjectDocs).not.toHaveBeenCalled();

    getDocSearchUsage.mockRejectedValue(new Error("no such table"));
    expect(await makeService(files, ["docs"], world({ checkout: { branch: "x" } })).status("p1")).toMatchObject({
      usage: null, afterPull: "unknown", hold: { kind: "branch", branch: "x", base: "dev" },
    });
  });
});
