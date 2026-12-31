import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { secureDataDir } from "../src/registry/private-paths";
import { RegistryService } from "../src/registry/registry.service";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  return { ...real, chmodSync: vi.fn(real.chmodSync) };
});

const prevHome = process.env.KERMANYCH_SKILLS_HOME;
let root: string;
let home: string;
let umask: number;
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

beforeEach(() => {
  umask = process.umask(0o022);
  root = mkdtempSync(join(tmpdir(), "kq-perm-"));
  chmodSync(root, 0o755);
  home = join(root, "home");
  mkdirSync(home, { mode: 0o755 });
  process.env.KERMANYCH_SKILLS_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.umask(umask);
  if (prevHome === undefined) delete process.env.KERMANYCH_SKILLS_HOME;
  else process.env.KERMANYCH_SKILLS_HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

test("a new database in the data folder closes the folder and its files", () => {
  const db = join(home, "kermanych.sqlite");
  new RegistryService(db);
  expect([mode(home), mode(db), mode(`${db}-wal`), mode(`${db}-shm`)]).toEqual(["700", "600", "600", "600"]);
});

test("an existing install is corrected, its open -wal and -shm included", () => {
  const db = join(home, "kermanych.sqlite");
  // Left open, so the second registry finds the -wal and -shm on disk.
  const first = new RegistryService(db);
  first.setAuthSession({ userId: "u-1", accessToken: "jwt-1" });
  chmodSync(home, 0o755);
  for (const f of [db, `${db}-wal`, `${db}-shm`]) chmodSync(f, 0o644);

  const second = new RegistryService(db);
  expect([mode(home), mode(db), mode(`${db}-wal`), mode(`${db}-shm`)]).toEqual(["700", "600", "600", "600"]);
  expect(second.getAuthSession()?.accessToken).toBe("jwt-1");
});

test("a database outside the data folder is closed; the folder it shares keeps its mode", () => {
  const shared = join(root, "shared");
  mkdirSync(shared, { mode: 0o755 });
  const db = join(shared, "other.sqlite");
  writeFileSync(db, "", { mode: 0o644 });
  new RegistryService(db);
  expect([mode(shared), mode(db), mode(`${db}-wal`), mode(`${db}-shm`)]).toEqual(["755", "600", "600", "600"]);
});

test("a folder made for a database outside the data folder is private", () => {
  const db = join(root, "made", "deep", "other.sqlite");
  new RegistryService(db);
  expect([mode(join(root, "made")), mode(join(root, "made", "deep")), mode(db)]).toEqual(["700", "700", "600"]);
});

test("a symlinked database has the files beside its target closed", () => {
  const target = join(root, "real.sqlite");
  new RegistryService(target);
  for (const f of [target, `${target}-wal`, `${target}-shm`]) chmodSync(f, 0o644);
  const link = join(home, "kermanych.sqlite");
  symlinkSync(target, link);
  new RegistryService(link);
  expect([mode(target), mode(`${target}-wal`), mode(`${target}-shm`)]).toEqual(["600", "600", "600"]);
});

test(":memory: touches nothing on disk", () => {
  vi.mocked(fs.chmodSync).mockClear();
  new RegistryService(":memory:");
  expect(fs.chmodSync).not.toHaveBeenCalled();
  expect(mode(home)).toBe("755");
  expect(readdirSync(home)).toEqual([]);
  expect(existsSync(":memory:")).toBe(false);
});

test("a refused or ignored chmod is logged and the registry still opens", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const db = join(home, "kermanych.sqlite");
  vi.mocked(fs.chmodSync).mockImplementation(() => {
    throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  });
  const refused = new RegistryService(db);
  refused.setAuthSession({ userId: "u-1", accessToken: "jwt-1" });
  expect(refused.getAuthSession()?.accessToken).toBe("jwt-1");
  expect(warn.mock.calls.flat().join("\n")).toContain(`${home}: EPERM`);

  warn.mockClear();
  vi.mocked(fs.chmodSync).mockImplementation(() => {});
  new RegistryService(db);
  expect(warn.mock.calls.flat().join("\n")).toContain(`${home}: its mode stayed 755`);
});

test("the data folder is created private, and corrected when it exists", () => {
  secureDataDir();
  expect(mode(home)).toBe("700");
  rmSync(home, { recursive: true });
  secureDataDir();
  expect(mode(home)).toBe("700");
});
