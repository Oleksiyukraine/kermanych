import Database from "better-sqlite3";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RegistryBackupService } from "../src/registry/registry-backup.service";
import { setAppVersion } from "../src/registry/registry-backups";
import { RegistryService } from "../src/registry/registry.service";

const HOUR = 60 * 60 * 1000;
let root: string;
let path: string;
let dir: string;

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
const files = (kind = "") => {
  try {
    return readdirSync(dir).filter((f) => f.startsWith(`kermanych-${kind}`)).sort();
  } catch {
    return [];
  }
};
const nameOf = (kind: string, ageMs: number, version = "") =>
  `kermanych-${kind}-${new Date(Date.now() - ageMs).toISOString().slice(0, 19).replaceAll(":", "-")}Z${version && `-${version}`}.sqlite`;
function put(kind: string, ageMs: number, version = ""): string {
  mkdirSync(dir, { recursive: true });
  const name = nameOf(kind, ageMs, version);
  writeFileSync(join(dir, name), "");
  return name;
}
function start(version?: string): RegistryService {
  setAppVersion(version);
  return new RegistryService(path);
}
function read<T>(file: string, sql: string): T[] {
  const db = new Database(join(dir, file), { readonly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}
// A database from before the team cloud, whose schema the first start renames.
function oldDatabase(): void {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT, project_dir TEXT, created_at TEXT)");
  db.exec("INSERT INTO groups VALUES ('g1', 'One', '/repo/one', '2026-01-01'), ('g2', 'Two', '/repo/two', '2026-01-02')");
  db.close();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kq-backups-"));
  path = join(root, "kermanych.sqlite");
  dir = join(root, "backups");
});
afterEach(() => {
  setAppVersion(undefined);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test("the first start of a new version keeps the database as it was before the schema changed", () => {
  oldDatabase();
  const registry = start("1.9.0");
  expect(registry.listProjects().map((p) => p.name)).toEqual(["One", "Two"]);

  const [copy, ...rest] = files();
  expect(rest).toEqual([]);
  expect(copy).toMatch(/^kermanych-before-update-.*Z-1\.9\.0\.sqlite$/);
  expect(read(copy!, "SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([{ name: "groups" }]);
  expect(read(copy!, "SELECT id, project_dir FROM groups ORDER BY id")).toEqual([
    { id: "g1", project_dir: "/repo/one" },
    { id: "g2", project_dir: "/repo/two" },
  ]);
  expect([mode(dir), mode(join(dir, copy!))]).toEqual(["700", "600"]);
});

test("the same version makes no second copy within a day; another version does", async () => {
  oldDatabase();
  await start("1.9.0").backups!.daily();
  await start("1.9.0").backups!.daily();
  expect(files()).toHaveLength(1);

  start("1.10.0");
  expect(files("before-update")).toHaveLength(2);
});

test("a new install keeps nothing before its first schema, and its second start is no update", async () => {
  await start("1.9.0").backups!.daily();
  expect(files()).toEqual([expect.stringMatching(/^kermanych-daily-.*Z-1\.9\.0\.sqlite$/)]);
  start("1.9.0");
  expect(files("before-update")).toEqual([]);
});

test("a run without a version makes only daily copies, and they do not pass for a version", async () => {
  oldDatabase();
  await start().backups!.daily();
  expect(files()).toEqual([expect.stringMatching(/^kermanych-daily-[^.]*Z\.sqlite$/)]);
  start("1.9.0");
  expect(files("before-update")).toHaveLength(1);
});

test("a daily copy is made once the newest copy of either kind is a day old", async () => {
  const registry = start();
  const fresh = put("before-update", 23 * HOUR, "1.9.0");
  await registry.backups!.daily();
  expect(files()).toEqual([fresh]);

  rmSync(join(dir, fresh));
  put("before-update", 25 * HOUR, "1.9.0");
  await registry.backups!.daily();
  expect(files("daily")).toHaveLength(1);
  expect(Date.now() - registry.backups!.lastAt()!.getTime()).toBeLessThan(60_000);
});

test("a copy dated in the future does not stop the daily ones", async () => {
  put("daily", -48 * HOUR);
  const { backups } = start();
  await backups!.daily();
  await backups!.daily();
  expect(files("daily")).toHaveLength(2);
});

test("seven daily copies and three before updates stay; foreign files are not touched", async () => {
  const daily = Array.from({ length: 9 }, (_, i) => put("daily", (i + 1) * 25 * HOUR, "1.8.0"));
  const updates = Array.from({ length: 5 }, (_, i) => put("before-update", (i + 1) * 30 * HOUR, `1.${i}.0`));
  writeFileSync(join(dir, "kermanych-mine.sqlite"), "");
  writeFileSync(join(dir, "other-daily-2020-01-01T00-00-00Z.sqlite"), "");
  oldDatabase();

  const { backups } = start("1.9.0");
  expect(files("before-update")).toHaveLength(3);
  expect(files("before-update")).toEqual(expect.arrayContaining(updates.slice(0, 2)));
  expect(files("daily")).toHaveLength(9);

  for (const f of files("before-update").filter((f) => f.endsWith("-1.9.0.sqlite"))) rmSync(join(dir, f));
  await backups!.daily();
  expect(files("daily")).toHaveLength(7);
  expect(files("daily")).toEqual(expect.arrayContaining(daily.slice(0, 6)));
  expect(readdirSync(dir)).toEqual(expect.arrayContaining(["kermanych-mine.sqlite", "other-daily-2020-01-01T00-00-00Z.sqlite"]));
});

test("both kinds hold the rows that are only in the -wal, while the database stays open", async () => {
  const registry = start();
  registry.setAuthSession({ userId: "u-1", accessToken: "only-in-wal" });
  const main = new Database(path, { readonly: true });
  expect(main.pragma("journal_mode", { simple: true })).toBe("wal");
  main.close();
  expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);

  await registry.backups!.daily();
  start("1.9.0");
  for (const kind of ["daily", "before-update"]) {
    const [copy] = files(kind);
    expect(read(copy!, "SELECT access_token FROM auth_session")).toEqual([{ access_token: "only-in-wal" }]);
    expect(mode(join(dir, copy!))).toBe("600");
  }
  expect(mode(dir)).toBe("700");
});

test("the daily copy ends while another connection keeps writing", async () => {
  const registry = start();
  const other = new Database(path);
  other.exec("CREATE TABLE filler (x TEXT)");
  const insert = other.prepare("INSERT INTO filler VALUES (?)");
  other.transaction(() => {
    for (let i = 0; i < 5000; i++) insert.run("x".repeat(900));
  })();
  let writing = true;
  const write = () => {
    if (!writing) return;
    insert.run("y");
    setImmediate(write);
  };
  write();
  await registry.backups!.daily();
  writing = false;
  other.close();
  expect(read(files("daily")[0]!, "PRAGMA quick_check")).toEqual([{ quick_check: "ok" }]);
});

test("two registries on one file make one daily copy", async () => {
  const [a, b] = [start(), start()];
  await Promise.all([a.backups!.daily(), b.backups!.daily()]);
  expect(files()).toHaveLength(1);
});

test("a folder that cannot be written is a warning, not a failed start", async () => {
  oldDatabase();
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  // A file in the folder's place refuses every account; a read-only folder does not refuse root,
  // and Kermanych's own chmod would open it again.
  writeFileSync(dir, "");
  const registry = start("1.9.0");
  await registry.backups!.daily();
  expect(registry.listProjects()).toHaveLength(2);
  expect(warnings.mock.calls.flat().filter((m) => String(m).startsWith("[backups]"))).toHaveLength(2);
});

test.skipIf(process.getuid?.() === 0)("a read-only data folder is a warning, not a failed start", async () => {
  oldDatabase();
  const keep = new Database(path); // its -wal and -shm are on disk before the folder closes
  keep.prepare("SELECT * FROM groups").all();
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  chmodSync(root, 0o500);
  try {
    const registry = start("1.9.0");
    await registry.backups!.daily();
    expect(registry.listProjects()).toHaveLength(2);
    expect(warnings.mock.calls.flat().some((m) => String(m).startsWith("[backups]"))).toBe(true);
  } finally {
    chmodSync(root, 0o700);
    keep.close();
  }
  expect(files()).toEqual([]);
});

test("a damaged database makes no copy and pushes out no sound one", async () => {
  const registry = start();
  const db = new Database(path);
  db.exec("CREATE TABLE filler (x TEXT)");
  const insert = db.prepare("INSERT INTO filler VALUES (?)");
  db.transaction(() => {
    for (let i = 0; i < 2000; i++) insert.run("x".repeat(900));
  })();
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  // Ten pages in the middle of the table, as after a failing disk.
  const fd = openSync(path, "r+");
  writeSync(fd, Buffer.alloc(40_960, 7), 0, 40_960, statSync(path).size - 400_000);
  closeSync(fd);
  const sound = Array.from({ length: 7 }, (_, i) => put("daily", (i + 2) * 24 * HOUR)).sort();

  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  await registry.backups!.daily();
  expect(files()).toEqual(sound);
  expect(warnings.mock.calls.flat().join()).toContain("[backups]");
});

test("what a dead process left unfinished is removed, a copy in progress is not", async () => {
  mkdirSync(dir);
  const [dead, live] = [join(dir, "kermanych-dead.tmp"), join(dir, "kermanych-live.tmp")];
  writeFileSync(dead, "");
  writeFileSync(live, "");
  const old = new Date(Date.now() - 2 * HOUR);
  utimesSync(dead, old, old);
  await start().backups!.daily();
  expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual(["kermanych-live.tmp"]);
});

test("a temporary database has no copies", () => {
  setAppVersion("1.9.0");
  const cwd = readdirSync(process.cwd());
  for (const temporary of [":memory:", ""]) expect(new RegistryService(temporary).backups).toBeUndefined();
  expect(readdirSync(process.cwd())).toEqual(cwd);
});

test("the service copies after the start, once a day while the app runs, and stops with it", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const service = new RegistryBackupService(start());
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(files("daily")).toHaveLength(1));

    await vi.advanceTimersByTimeAsync(23 * HOUR);
    await service["running"];
    expect(files("daily")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    await service.onModuleDestroy();
    expect(files("daily")).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
