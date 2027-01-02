// apps/api/test/doc-search.spec.ts
// `search_documentation` (docs/specs/2027-01-02-agent-docs-search-tool.md) as an agent sees it: the
// real MCP service, registry, index service and git over a temporary repository. Only the cloud
// (@kermanych/cloud) is mocked.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocIndexRequest, DocIndexState, DocSearchResult } from "@kermanych/cloud";
import { DOC_CHUNKER_VERSION, type CheckoutState, type ManagementDocFragment, type Session } from "@kermanych/core";

const { getDocIndexState, indexProjectDocs, searchProjectDocs } = vi.hoisted(() => ({
  getDocIndexState: vi.fn<(client: unknown, projectId: string) => Promise<DocIndexState>>(),
  indexProjectDocs: vi.fn<(client: unknown, req: DocIndexRequest) => Promise<unknown>>(),
  searchProjectDocs: vi.fn<(client: unknown, input: { projectId: string; query: string; matchCount?: number }) => Promise<DocSearchResult>>(),
}));
vi.mock("@kermanych/cloud", () => ({ getDocIndexState, indexProjectDocs, searchProjectDocs }));

import type { AuthService } from "../src/auth/auth.service";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import type { DeviceApi } from "../src/device/device.contract";
import { DocIndexService } from "../src/docs/doc-index.service";
import { DocSearchService } from "../src/docs/doc-search.service";
import type { PreviewService } from "../src/preview/preview.service";
import { RegistryService } from "../src/registry/registry.service";
import type { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";

const TOOL = "search_documentation";
const TOKEN = "eyJ-access-token";
type CallResult = { content: { text: string }[]; isError?: boolean };
type ToolDef = { name: string; inputSchema: { properties: { repository: { enum: string[]; description: string } } } };

const fragment = (over: Partial<ManagementDocFragment> = {}): ManagementDocFragment => ({
  folder: "docs", path: "specs/login.md", headingPath: "# Login > ## Errors", startLine: 10, endLine: 24, content: "A wrong password shows one message.", ...over,
});
const BODY = "# A\nbody";
const CURRENT = `${DOC_CHUNKER_VERSION}:${createHash("sha256").update(BODY).digest("hex")}`;
const indexed = (hashes: Record<string, string>): DocIndexState => {
  const files = Object.entries(hashes).map(([path, fileHash]) => ({ folder: "docs", path, fileHash, chunkCount: 1, indexedAt: "2026-12-31T00:00:00Z" }));
  return { files, fileCount: files.length, chunkCount: files.length, lastIndexedAt: files.length ? "2026-12-31T00:00:00Z" : null };
};
const LAGGING = indexed({ "a.md": "stale", "gone.md": "x" });

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kmq-doc-search-"));
  execFileSync("git", ["init", "-q", repo]);
  for (const project of ["my app", "бекенд"]) {
    mkdirSync(join(repo, project, "docs"), { recursive: true });
    writeFileSync(join(repo, project, "docs", "a.md"), BODY);
  }
  getDocIndexState.mockReset().mockResolvedValue(indexed({ "a.md": CURRENT }));
  indexProjectDocs.mockReset().mockResolvedValue({ indexedFiles: 1, deletedFiles: 0, chunkCount: 1, embeddingModel: "m" });
  searchProjectDocs.mockReset().mockResolvedValue({ status: "ok", fragments: [fragment()] });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function make() {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "app", name: "App", localRepoPath: join(repo, "my app"), workspaceId: "w", docFolders: ["docs"], defaultBranch: "dev" });
  registry.upsertProject({ id: "be", name: "Backend", localRepoPath: join(repo, "бекенд"), workspaceId: "w", docFolders: ["docs", "handbook"], defaultBranch: "dev" });
  registry.upsertProject({ id: "bare", name: "No docs", localRepoPath: repo, workspaceId: "w" });
  registry.upsertProject({ id: "far", name: "Not bound", localRepoPath: "", workspaceId: "w", docFolders: ["docs"] });
  registry.upsertProject({ id: "other", name: "Other workspace", localRepoPath: repo, workspaceId: "w2", docFolders: ["docs"] });
  registry.upsertProject({ id: "local", name: "Local", localRepoPath: repo, docFolders: ["docs"] });
  const signed = { in: true };
  const auth = {
    current: () => (signed.in ? { userId: "u1", accessToken: TOKEN } : undefined),
    cloudClient: () => {
      if (!signed.in) throw new Error("not signed in");
      return {};
    },
  } as unknown as AuthService;
  const checkout: Partial<CheckoutState> = {};
  const sup = {
    docsRoot: (id: string, folder: string) => {
      const root = registry.listProjects().find((p) => p.id === id)!.localRepoPath;
      return { repo: root, dir: join(root, folder) };
    },
    checkoutState: async () => ({ branch: "dev", sha: "abc", base: "dev", behind: 0, ahead: 0, ...checkout }),
    publish: () => {},
  } as unknown as SupervisorService;
  const worktree = new WorktreeService();
  const browser = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi);
  const index = new DocIndexService(sup, worktree, registry, auth);
  new DocSearchService(registry, worktree, index, auth, browser);

  const session = (projectId: string, over: Partial<Session> = {}) =>
    registry.createSession({ projectId, name: "s", task: "t", worktreePath: "", branch: "b", ...over }).id;
  const rpc = async <T>(id: string, method: string, params: unknown = {}) => ((await browser.handle(id, { jsonrpc: "2.0", id: 1, method, params })) as { result: T }).result;
  const tool = async (id: string) => (await rpc<{ tools: ToolDef[] }>(id, "tools/list")).tools.find((t) => t.name === TOOL);
  const call = async (id: string, args: Record<string, unknown> = { query: "how does login fail?" }) => {
    const r = await rpc<CallResult>(id, "tools/call", { name: TOOL, arguments: args });
    return { text: r.content[0]!.text, isError: r.isError === true };
  };
  return { session, tool, call, signed, checkout };
}

describe("who is listed the tool", () => {
  it("offers the workspace's bound projects that publish folders, the session's own first", async () => {
    const h = make();
    expect((await h.tool(h.session("be")))!.inputSchema.properties.repository.enum).toEqual(["Backend", "App"]);
    expect((await h.tool(h.session("app", { kind: "chat" })))!.inputSchema.properties.repository.enum).toEqual(["App", "Backend"]);
    // Its own project publishes nothing: the others can still be searched.
    const bare = (await h.tool(h.session("bare")))!.inputSchema.properties.repository;
    expect(bare.enum).toEqual(["App", "Backend"]);
    expect(bare.description).toContain("Name one");
    expect(getDocIndexState).not.toHaveBeenCalled();
  });

  it.each<[string, string, Partial<Session>]>([
    ["a «Ревізор»", "app", { kind: "review" }],
    ["a «Тестування» run", "app", { kind: "review", tester: true, testRun: "r1" }],
    ["a «Синергія» prototype", "app", { synergy: {} }],
    ["a project without a workspace", "local", {}],
  ])("withholds it from %s and refuses a call by name", async (_who, projectId, over) => {
    const h = make();
    const id = h.session(projectId, over);
    expect(await h.tool(id)).toBeUndefined();
    const r = await h.call(id);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not available");
    expect(searchProjectDocs).not.toHaveBeenCalled();
  });

  it("is not listed when no project of the workspace publishes a folder", async () => {
    const registry = new RegistryService(":memory:");
    registry.upsertProject({ id: "p", name: "P", localRepoPath: repo, workspaceId: "w" });
    const s = registry.createSession({ projectId: "p", name: "s", task: "t", worktreePath: "", branch: "b" });
    const search = new DocSearchService(registry, {} as WorktreeService, {} as DocIndexService, {} as AuthService);
    expect(search.tools(s)).toEqual([]);
  });
});

describe("a search", () => {
  it("answers with paths from the root of the git repository, not of the project's folder", async () => {
    const h = make();
    const { text, isError } = await h.call(h.session("app"));
    expect(isError).toBe(false);
    expect(text.split("\n")[0]).toContain("«App»");
    expect(text).toContain("\nmy app/docs/specs/login.md:10-24\n# Login > ## Errors\nA wrong password shows one message.");
    expect(searchProjectDocs).toHaveBeenCalledWith({}, { projectId: "app", query: "how does login fail?", matchCount: 6 });
  });

  it("searches another project of the workspace by name, with that project's paths", async () => {
    const h = make();
    const { text } = await h.call(h.session("app"), { query: "login", repository: "Backend", limit: 12 });
    expect(text.split("\n")[0]).toContain("«Backend»");
    expect(text).toContain("\nбекенд/docs/specs/login.md:10-24\n");
    expect(searchProjectDocs).toHaveBeenCalledWith({}, { projectId: "be", query: "login", matchCount: 12 });
  });

  it("names the projects to pass when its own publishes nothing or the name is not one of them", async () => {
    const h = make();
    const id = h.session("bare");
    for (const args of [{ query: "x" }, { query: "x", repository: "Not bound" }, { query: "x", repository: "Other workspace" }, { query: "x", repository: "No docs" }]) {
      const r = await h.call(id, args);
      expect(r.isError).toBe(true);
      expect(r.text).toContain("«App», «Backend»");
    }
    expect(searchProjectDocs).not.toHaveBeenCalled();
  });

  it("refuses arguments out of bounds", async () => {
    const h = make();
    const id = h.session("app");
    for (const args of [{}, { query: "  " }, { query: "x".repeat(1001) }, { query: "x", limit: 0 }, { query: "x", limit: 13 }, { query: "x", limit: 1.5 }, { query: "x", limit: "6" }])
      expect((await h.call(id, args)).isError).toBe(true);
    expect(searchProjectDocs).not.toHaveBeenCalled();
    expect((await h.call(id, { query: "x".repeat(1000), limit: 1 })).isError).toBe(false);
  });

  it("cuts a long excerpt at 1500 characters, says so, and breaks no character", async () => {
    const h = make();
    searchProjectDocs.mockResolvedValue({ status: "ok", fragments: [fragment({ content: "x".repeat(1500) }), fragment({ content: `${"y".repeat(1499)}😀${"z".repeat(99)}` })] });
    const { text } = await h.call(h.session("app"));
    expect(text).toContain("x".repeat(1500));
    expect(text.match(/cut:/g)).toHaveLength(1);
    expect(text).toContain(`${"y".repeat(1499)}\n[… cut: 101 more characters in the file]`);
    expect(text.isWellFormed()).toBe(true);
  });

  it("says that only words were searched, and that nothing matched, without an error", async () => {
    const h = make();
    searchProjectDocs.mockResolvedValue({ status: "fulltext", fragments: [] });
    const { text, isError } = await h.call(h.session("app"));
    expect(isError).toBe(false);
    expect(text).toContain("only the words");
    expect(text).toContain("Nothing matches");
  });
});

describe("the index", () => {
  it("is neither built nor searched while the project has none", async () => {
    const h = make();
    getDocIndexState.mockResolvedValue(indexed({}));
    const { text, isError } = await h.call(h.session("app"), { query: "x", repository: "Backend" });
    await sleep(50);
    expect(isError).toBe(false);
    expect(text).toContain("not indexed");
    expect(text).toContain("`бекенд/docs`, `бекенд/handbook`");
    expect(indexProjectDocs).not.toHaveBeenCalled();
    expect(searchProjectDocs).not.toHaveBeenCalled();
  });

  it("is refreshed by a search, which tells how far behind it is and whether an update runs", async () => {
    const h = make();
    getDocIndexState.mockResolvedValue(LAGGING);
    const id = h.session("app");
    expect((await h.call(id)).text).toContain("2 files behind the repository; an update is already running");
    // Once it is over, nothing starts again within the ten minutes, so no update is promised.
    await vi.waitFor(async () => expect((await h.call(id)).text).toContain("2 files behind the repository; the newest changes may be missing"));
    expect(indexProjectDocs).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<CheckoutState>]>([
    ["on another branch", { branch: "feature/x" }],
    ["behind its base", { behind: 4 }],
  ])("is not called behind by a checkout %s, nor written from it", async (_where, at) => {
    const h = make();
    Object.assign(h.checkout, at);
    getDocIndexState.mockResolvedValue(LAGGING);
    const { text } = await h.call(h.session("app"));
    await sleep(50);
    expect(text).toContain("login.md:10-24");
    expect(text).not.toContain("behind");
    expect(indexProjectDocs).not.toHaveBeenCalled();
  });

  it("is searched even when it could not be compared with the checkout", async () => {
    const h = make();
    getDocIndexState.mockRejectedValue(new Error("timeout"));
    const { text, isError } = await h.call(h.session("app"));
    expect(isError).toBe(false);
    expect(text).toContain("could not be checked");
    expect(text).toContain("login.md:10-24");
  });
});

describe("a failure", () => {
  it("without a cloud sign-in tells the agent to read the files", async () => {
    const h = make();
    h.signed.in = false;
    const r = await h.call(h.session("app"));
    expect(r).toEqual({ isError: true, text: "The documentation of «App» was not searched: Kermanych is not signed in to the cloud. Read its files directly." });
  });

  it("of the cloud function gives its reason in one line, without the access token", async () => {
    const h = make();
    searchProjectDocs.mockRejectedValue(new Error(`bad header Bearer ${TOKEN}.\n    at fetch`));
    const r = await h.call(h.session("app"));
    expect(r).toEqual({ isError: true, text: "The documentation of «App» was not searched: bad header Bearer •••. Read its files directly." });
  });
});
