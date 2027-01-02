// apps/api/test/docs-symlink.spec.ts
// A committed symlink must not carry a file from outside a published doc folder into the cloud
// index or the docs viewer (docs/specs/2026-12-31-docs-symlink-escape.md). Real git checkout,
// real readers, the viewer over HTTP; only the cloud calls are mocked.
import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as Cloud from "@kermanych/cloud";
import type { DocIndexRequest, DocIndexResult, DocIndexState } from "@kermanych/cloud";

const { getDocIndexState, indexProjectDocs } = vi.hoisted(() => ({
  getDocIndexState: vi.fn<(client: unknown, projectId: string) => Promise<DocIndexState>>(),
  indexProjectDocs: vi.fn<(client: unknown, req: DocIndexRequest) => Promise<DocIndexResult>>(),
}));
vi.mock("@kermanych/cloud", async (original) => ({
  ...(await original<typeof Cloud>()),
  getDocIndexState,
  indexProjectDocs,
}));

import type { AuthService } from "../src/auth/auth.service";
import { DocIndexService } from "../src/docs/doc-index.service";
import { EnvFileService } from "../src/env/env-file.service";
import { ProjectsController } from "../src/http/projects.controller";
import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

// esbuild emits no design:paramtypes, so the controller's deps are declared by hand.
Reflect.defineMetadata("design:paramtypes", [SupervisorService, RegistryService, EnvFileService, DocIndexService], ProjectsController);

const SECRET = "API_KEY=do-not-leak";

let root: string;
let repo: string;
let registry: RegistryService;
let sup: SupervisorService;
let index: DocIndexService;
let app: INestApplication;
let base: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kermanych-docs-link-"));
  repo = join(root, "repo");
  mkdirSync(join(repo, "docs", "sub"), { recursive: true });
  mkdirSync(join(root, "outside"));
  writeFileSync(join(root, "outside", "notes.md"), SECRET);
  writeFileSync(join(repo, ".gitignore"), ".env\n");
  writeFileSync(join(repo, ".env"), SECRET);
  writeFileSync(join(repo, "docs", "guide.md"), "# Guide\nprose");
  writeFileSync(join(repo, "docs", "sub", "deep.md"), "# Deep\nprose");

  registry = new RegistryService(":memory:");
  const worktree = new WorktreeService();
  sup = new SupervisorService(registry, worktree, offlineAuth(), stubSkills());
  index = new DocIndexService(sup, worktree, registry, { cloudClient: () => ({}) } as unknown as AuthService);
  publish("docs");

  getDocIndexState.mockReset().mockResolvedValue(state([]));
  indexProjectDocs.mockReset().mockImplementation((_c, req) =>
    Promise.resolve({ indexedFiles: req.upserts.length, deletedFiles: req.deletes.length, chunkCount: 0, embeddingModel: "m" }),
  );

  @Module({
    controllers: [ProjectsController],
    providers: [
      { provide: SupervisorService, useValue: sup },
      { provide: RegistryService, useValue: registry },
      { provide: EnvFileService, useValue: {} },
      { provide: DocIndexService, useValue: index },
    ],
  })
  class DocsRoutesModule {}
  app = await NestFactory.create(DocsRoutesModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/projects/p1/docs`;
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

function publish(...docFolders: string[]): void {
  registry.upsertProject({ id: "p1", name: "P", localRepoPath: repo, docFolders });
}

// The links reach a checkout through a commit, so they are committed and checked out here too.
function commitAndCheckOut(...links: string[]): void {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "docs");
  for (const l of links) rmSync(join(repo, l));
  git("checkout", "-q", "--", ".");
}

function state(files: { folder: string; path: string }[]): DocIndexState {
  return {
    files: files.map((f) => ({ ...f, fileHash: "old", chunkCount: 1, indexedAt: "2026-12-30T00:00:00Z" })),
    fileCount: files.length,
    chunkCount: files.length,
    lastIndexedAt: null,
  };
}

const sent = () => indexProjectDocs.mock.calls.flatMap(([, req]) => req.upserts.map((u) => `${u.folder}/${u.path}`)).sort();
const deleted = () => indexProjectDocs.mock.calls.flatMap(([, req]) => req.deletes.map((d) => `${d.folder}/${d.path}`)).sort();

async function get(route: "tree" | "file" | "raw", folder: string, path: string): Promise<{ status: number; body: string }> {
  const r = await fetch(`${base}/${route}?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent(path)}`);
  return { status: r.status, body: await r.text() };
}
const names = async (folder: string, path = "") =>
  (JSON.parse((await get("tree", folder, path)).body) as { name: string }[]).map((e) => e.name);

async function expectRefused(folder: string, path: string): Promise<void> {
  for (const route of ["file", "raw"] as const) {
    const r = await get(route, folder, path);
    expect(r.status, `${route} ${path}`).toBeGreaterThanOrEqual(400);
    expect(r.body).not.toContain(SECRET);
  }
}

test("a link to a file outside the folder is not indexed, listed or served", async () => {
  symlinkSync("../.env", join(repo, "docs", "x.md"));
  symlinkSync(join(root, "outside", "notes.md"), join(repo, "docs", "sub", "y.md"));
  symlinkSync("../.env", join(repo, "docs", "logo.png"));
  symlinkSync("../missing.md", join(repo, "docs", "broken.md"));
  commitAndCheckOut("docs/x.md", "docs/sub/y.md", "docs/logo.png", "docs/broken.md");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/sub/deep.md"]);
  expect(JSON.stringify(indexProjectDocs.mock.calls)).not.toContain(SECRET);

  expect(await names("docs")).toEqual(["sub", "guide.md"]);
  expect(await names("docs", "sub")).toEqual(["deep.md"]);
  for (const p of ["x.md", "sub/y.md", "logo.png"]) await expectRefused("docs", p);
});

test("a path through a directory link that leaves the folder is refused", async () => {
  symlinkSync("../../outside", join(repo, "docs", "ext"));
  commitAndCheckOut("docs/ext");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/sub/deep.md"]);
  expect(await names("docs")).toEqual(["sub", "guide.md"]);
  expect(await names("docs", "ext")).toEqual([]);
  await expectRefused("docs", "ext/notes.md");
});

test("a folder whose name continues the published one is outside it", async () => {
  mkdirSync(join(repo, "docs-private"));
  writeFileSync(join(repo, "docs-private", "a.md"), SECRET);
  symlinkSync("../docs-private/a.md", join(repo, "docs", "x.md"));
  commitAndCheckOut("docs/x.md");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/sub/deep.md"]);
  await expectRefused("docs", "x.md");
});

test("a published folder that is itself a link out of the repository is not read", async () => {
  symlinkSync("../outside", join(repo, "handbook"));
  publish("docs", "handbook");
  commitAndCheckOut("handbook");
  getDocIndexState.mockResolvedValue(state([{ folder: "handbook", path: "notes.md" }]));

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/sub/deep.md"]);
  expect(deleted()).toEqual(["handbook/notes.md"]);
  expect(await names("handbook")).toEqual([]);
  await expectRefused("handbook", "notes.md");
});

test("a published folder that links inside the repository is read", async () => {
  symlinkSync("docs/sub", join(repo, "handbook"));
  publish("handbook");
  commitAndCheckOut("handbook");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["handbook/deep.md"]);
  expect((await get("file", "handbook", "deep.md")).body).toContain("# Deep");
});

test("a link that stays inside the folder is indexed and served under its own path", async () => {
  symlinkSync("sub/deep.md", join(repo, "docs", "alias.md"));
  commitAndCheckOut("docs/alias.md");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/alias.md", "docs/guide.md", "docs/sub/deep.md"]);
  expect(await names("docs")).toEqual(["sub", "alias.md", "guide.md"]);
  expect(JSON.parse((await get("file", "docs", "alias.md")).body)).toMatchObject({ path: "alias.md", content: "# Deep\nprose" });
  expect(await get("raw", "docs", "alias.md")).toEqual({ status: 200, body: "# Deep\nprose" });
});

test("a linked folder inside the published one is listed as a folder, indexed and served under its own path", async () => {
  mkdirSync(join(repo, "docs", "sub", "інше", "й"), { recursive: true });
  writeFileSync(join(repo, "docs", "sub", "інше", "й", "far.md"), "# Far\nprose");
  symlinkSync("sub", join(repo, "docs", "alias"));
  commitAndCheckOut("docs/alias");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/alias/deep.md", "docs/alias/інше/й/far.md", "docs/guide.md", "docs/sub/deep.md", "docs/sub/інше/й/far.md"]);
  expect(JSON.parse((await get("tree", "docs", "")).body)).toEqual([
    { name: "alias", type: "dir" },
    { name: "sub", type: "dir" },
    { name: "guide.md", type: "file" },
  ]);
  expect(await names("docs", "alias")).toEqual(["інше", "deep.md"]);
  expect((await get("file", "docs", "alias/deep.md")).body).toContain("# Deep");
});

test("links that lead back or into each other do not make the index run in circles", async () => {
  mkdirSync(join(repo, "docs", "other"));
  writeFileSync(join(repo, "docs", "other", "o.md"), "# Other\nprose");
  symlinkSync(".", join(repo, "docs", "loop"));
  symlinkSync("..", join(repo, "docs", "sub", "up"));
  symlinkSync("../other", join(repo, "docs", "sub", "to-other"));
  symlinkSync("../sub", join(repo, "docs", "other", "to-sub"));
  commitAndCheckOut("docs/loop", "docs/sub/up", "docs/sub/to-other", "docs/other/to-sub");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/other/o.md", "docs/other/to-sub/deep.md", "docs/sub/deep.md", "docs/sub/to-other/o.md"]);
});

// pnpm's layout: the package in `.pnpm`, a link to it from the top and from each dependent.
test("a package of node_modules is indexed once, not once per link to it", async () => {
  const pnpm = join(repo, "docs", "node_modules", ".pnpm");
  mkdirSync(join(pnpm, "b@1", "node_modules", "b"), { recursive: true });
  writeFileSync(join(pnpm, "b@1", "node_modules", "b", "README.md"), "# B\nprose");
  mkdirSync(join(pnpm, "a@1", "node_modules"), { recursive: true });
  symlinkSync("../../b@1/node_modules/b", join(pnpm, "a@1", "node_modules", "b"));
  symlinkSync(".pnpm/b@1/node_modules/b", join(repo, "docs", "node_modules", "b"));

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/guide.md", "docs/node_modules/.pnpm/b@1/node_modules/b/README.md", "docs/sub/deep.md"]);
  expect(await names("docs", "node_modules/b")).toEqual(["README.md"]);
});

test("a link out of the folder is refused inside a linked folder too", async () => {
  symlinkSync("sub", join(repo, "docs", "alias"));
  symlinkSync("../../.env", join(repo, "docs", "sub", "x.md"));
  symlinkSync("../../../outside", join(repo, "docs", "sub", "ext"));
  commitAndCheckOut("docs/alias", "docs/sub/x.md", "docs/sub/ext");

  await index.reindex("p1", { full: true });
  expect(sent()).toEqual(["docs/alias/deep.md", "docs/guide.md", "docs/sub/deep.md"]);
  expect(await names("docs", "alias")).toEqual(["deep.md"]);
  for (const p of ["alias/x.md", "alias/ext/notes.md"]) await expectRefused("docs", p);
});

// `docs -> service` puts service/.env inside the published folder, so the folder check alone
// lets service/x.md -> .env through.
test("a doc-named link to a file that is not documentation is not indexed", async () => {
  mkdirSync(join(repo, "service"));
  writeFileSync(join(repo, "service", ".env"), SECRET);
  symlinkSync(".env", join(repo, "service", "x.md"));
  symlinkSync("service", join(repo, "handbook"));
  publish("handbook");
  commitAndCheckOut("service/x.md", "handbook");

  await index.reindex("p1", { full: true });
  expect(indexProjectDocs).not.toHaveBeenCalled();
});

test("a link indexed before the check is deleted by the next incremental run", async () => {
  symlinkSync("../.env", join(repo, "docs", "x.md"));
  commitAndCheckOut("docs/x.md");
  getDocIndexState.mockResolvedValue(state([{ folder: "docs", path: "x.md" }, { folder: "docs", path: "guide.md" }]));

  await index.reindex("p1");
  expect(deleted()).toEqual(["docs/x.md"]);
  expect(sent()).toEqual(["docs/guide.md", "docs/sub/deep.md"]);
});

test("a missing file and a bad path answer as before", async () => {
  expect((await get("raw", "docs", "nope.png")).status).toBe(404);
  expect((await get("file", "docs", "nope.md")).status).toBe(400);
  for (const route of ["tree", "file", "raw"] as const) {
    const r = await get(route, "docs", "../.env");
    expect(r.status).toBe(400);
    expect(r.body).toContain("invalid path");
  }
});

test("«Файли» still lists and opens links out of the tree", async () => {
  symlinkSync("../.env", join(repo, "docs", "x.md"));
  commitAndCheckOut("docs/x.md");

  expect(await sup.projectTree("p1", "docs")).toContainEqual({ name: "x.md", type: "file" });
  expect((await sup.projectFile("p1", "docs/x.md")).content).toBe(SECRET);
  expect((await sup.projectRaw("p1", "docs/x.md"))?.bytes.toString()).toBe(SECRET);
});
