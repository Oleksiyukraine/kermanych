// apps/api/test/session-image-symlink.spec.ts
// A design's screenshot leaves this machine with «Задача →», so a symlink to something else is
// refused (docs/specs/2027-01-02-design-screens-symlink-escape.md). Real git repository and
// worktree, real services, the routes over HTTP.
import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { EnvFileService } from "../src/env/env-file.service";
import { SessionsController } from "../src/http/sessions.controller";
import { PreviewService } from "../src/preview/preview.service";
import { RegistryService } from "../src/registry/registry.service";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

// esbuild emits no design:paramtypes, so the controller's deps are declared by hand.
Reflect.defineMetadata("design:paramtypes", [SupervisorService, RegistryService, PreviewService, EnvFileService], SessionsController);

const SECRET = "API_KEY=do-not-leak";
const PNG = Buffer.from("iVBORw0KGgo=", "base64");
const BRANCH = "feature/x";
const DESIGN = "docs/design/2026-10-29-orders";
const SCREENS = `${DESIGN}/screens`;
const FROM_SCREENS = "../../../..";

let root: string;
let tree: string;
let registry: RegistryService;
let app: INestApplication;
let base: string;
let id: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

function makeRepo(repo: string, worktree: string): void {
  mkdirSync(join(repo, SCREENS), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), ".env\n");
  writeFileSync(join(repo, DESIGN, "README.md"), "# Orders\n");
  writeFileSync(join(repo, SCREENS, "list@390.png"), PNG);
  git(repo, "-c", "init.defaultBranch=dev", "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--no-verify", "-m", "base");
  git(repo, "worktree", "add", "-q", "-b", BRANCH, worktree);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kermanych-session-image-"));
  tree = join(root, "tree");
  makeRepo(join(root, "repo"), tree);
  writeFileSync(join(root, "outside.png"), SECRET);
  writeFileSync(join(tree, ".env"), SECRET);

  registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "P", localRepoPath: join(root, "repo"), defaultBranch: "dev" });
  const sup = new SupervisorService(registry, new WorktreeService(), offlineAuth(), stubSkills());
  id = registry.createSession({ projectId: "p1", name: "s", task: "t", worktreePath: tree, branch: BRANCH, baseBranch: "dev" }).id;

  @Module({
    controllers: [SessionsController],
    providers: [
      // Only the two reads: Nest would start the supervisor's own background work on the temp tree.
      { provide: SupervisorService, useValue: { sessionImage: sup.sessionImage.bind(sup), sessionRaw: sup.sessionRaw.bind(sup) } },
      { provide: RegistryService, useValue: registry },
      { provide: PreviewService, useValue: {} },
      { provide: EnvFileService, useValue: {} },
    ],
  })
  class SessionsRoutesModule {}
  app = await NestFactory.create(SessionsRoutesModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/sessions/${id}`;
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const link = (target: string, path: string) => symlinkSync(target, join(tree, path));
const get = (route: "image" | "raw", path: string) => fetch(`${base}/${route}?path=${encodeURIComponent(path)}`);

async function expectRefused(path: string): Promise<void> {
  const res = await get("image", path);
  expect(res.status).toBe(400);
  const body = await res.text();
  expect(JSON.parse(body)).toMatchObject({ code: "session_image_refused" });
  expect(body).not.toContain(SECRET);
}

test("a link out of the repository is refused, even to a file called .png", async () => {
  link(`${FROM_SCREENS}/../outside.png`, `${SCREENS}/01.png`);
  link(`${FROM_SCREENS}/..`, `${SCREENS}/up`);
  await expectRefused(`${SCREENS}/01.png`);
  await expectRefused(`${SCREENS}/up/outside.png`);
});

test("a link to a file of the repository that is not an image is refused, through another link too", async () => {
  link(`${FROM_SCREENS}/.env`, `${SCREENS}/01.png`);
  link("01.png", `${SCREENS}/02.png`);
  await expectRefused(`${SCREENS}/01.png`);
  await expectRefused(`${SCREENS}/02.png`);
});

test("a PNG is read, and so is a link to one of the repository", async () => {
  link("list@390.png", `${SCREENS}/alias.png`);
  writeFileSync(join(tree, SCREENS, "issue#12: list.png"), PNG);
  for (const name of ["list@390.png", "alias.png", "issue#12: list.png"]) {
    const res = await get("image", `${SCREENS}/${name}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
  }
});

test("«Файли» opens the same links as before", async () => {
  link(`${FROM_SCREENS}/../outside.png`, `${SCREENS}/01.png`);
  link(`${FROM_SCREENS}/.env`, `${SCREENS}/02.png`);
  for (const name of ["01.png", "02.png"]) {
    const res = await get("raw", `${SCREENS}/${name}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SECRET);
  }
});

test("in a multi-repo session the path starts with the repository's folder, and that repository is the limit", async () => {
  // The session folder holds both worktrees side by side.
  const folder = join(root, "session");
  makeRepo(join(root, "be"), join(folder, "be"));
  registry.upsertProject({ id: "p2", name: "B", localRepoPath: join(root, "be"), defaultBranch: "dev" });
  git(join(root, "repo"), "worktree", "move", tree, join(folder, "fe"));
  registry.updateSession(id, { worktreePath: join(folder, "fe"), extraRepos: [{ projectId: "p2", worktreePath: join(folder, "be"), baseBranch: "dev" }] });
  symlinkSync(`${FROM_SCREENS}/../fe/${SCREENS}/list@390.png`, join(folder, "be", SCREENS, "other.png"));

  expect((await get("image", `be/${SCREENS}/list@390.png`)).status).toBe(200);
  expect((await get("image", `fe/${SCREENS}/list@390.png`)).status).toBe(200);
  expect((await get("raw", `be/${SCREENS}/other.png`)).status).toBe(200);
  await expectRefused(`be/${SCREENS}/other.png`);
});
