// apps/api/src/registry/registry-backups.ts
// The registry's own copies (docs/specs/2026-12-31-registry-backups.md): one before the first start
// of another version changes the schema, and one a day. They lie in `backups/` beside the database
// file and hold what it holds, the tokens in plain text included, so they are as private as it is.
// Everything the class needs to know is in the names of the copies; there is no other state.
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createPrivateFile, secureDataDir } from "./private-paths";

const DAY_MS = 24 * 60 * 60 * 1000;
// An unfinished copy older than this was left by a process that died while it wrote.
const ABANDONED_MS = 60 * 60 * 1000;
const KEEP = { daily: 7, "before-update": 3 } as const;

type Kind = keyof typeof KEEP;
type Copy = { file: string; kind: Kind; at: number; version?: string };

// `<database>-<kind>-<UTC time>[-<app version>].sqlite`
const NAME = /^(daily|before-update)-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z(?:-(.+))?\.sqlite$/;

// The installed app's version, which the desktop app hands in through `bootstrap({ version })`
// before the registry opens. A standalone api and a dev run have none: their code changes without a
// version, so they make no copy «before an update» and leave the version out of a daily one's name.
let appVersion: string | undefined;
export function setAppVersion(version: string | undefined): void {
  appVersion = version;
}

export class RegistryBackups {
  readonly dir: string;
  private readonly prefix: string;
  private readonly version = appVersion;

  constructor(private readonly path: string) {
    this.dir = join(dirname(resolve(path)), "backups");
    this.prefix = `${basename(path, ".sqlite")}-`;
  }

  // The time of the newest copy; undefined while there is none.
  lastAt(): Date | undefined {
    const newest = this.newest();
    return newest && new Date(newest.at);
  }

  // Runs in the registry's constructor before its first schema change, hence synchronous. The
  // version that ran last is the one in the newest copy's name, so a return to an older version is
  // a change too, and a new install (no tables yet) has nothing to keep.
  beforeUpdate(): void {
    if (!this.version) return;
    try {
      if (this.newest((c) => c.version !== undefined)?.version === this.version) return;
      const source = this.openSource();
      try {
        if (!source.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()) return;
        this.checkSound(source);
        const temp = this.createTemp();
        try {
          source.prepare("VACUUM INTO ?").run(temp);
          // SQLite does not flush a file it vacuums into, and the rename must not outlive its bytes.
          const written = openSync(temp, "r+");
          try {
            fsyncSync(written);
          } finally {
            closeSync(written);
          }
          this.publish("before-update", temp);
        } finally {
          remove(temp);
        }
      } finally {
        source.close();
      }
    } catch (err) {
      warn("before the update", err);
    }
  }

  // One copy when the newest of any kind is a day old. The pages are copied in small steps between
  // the api's other work.
  async daily(): Promise<void> {
    try {
      if (!this.due()) return;
      const temp = this.createTemp();
      try {
        const source = this.openSource();
        try {
          // The open read transaction holds one state of the database for the whole copy: without it
          // SQLite starts the copy again after every write of another process.
          source.exec("BEGIN");
          this.checkSound(source);
          // Flushed by SQLite itself.
          await source.backup(temp);
        } finally {
          source.close();
        }
        // Another process on the same file may have made today's copy meanwhile. Nothing runs
        // between this look and the rename.
        if (this.due()) this.publish("daily", temp);
      } finally {
        remove(temp);
      }
    } catch (err) {
      warn("daily", err);
    }
  }

  private due(): boolean {
    const newest = this.newest();
    return !newest || Date.now() - newest.at >= DAY_MS;
  }

  // A connection of its own, so that neither the check nor the held state touches the registry's.
  private openSource(): Database.Database {
    return new Database(this.path, { readonly: true, timeout: 5000 });
  }

  // SQLite copies damaged pages without a word, and a week of such copies would push out every
  // sound one.
  private checkSound(source: Database.Database): void {
    const verdict = source.pragma("quick_check(1)", { simple: true });
    if (verdict !== "ok") throw new Error(`the database is damaged, the copies made earlier stay: ${String(verdict)}`);
  }

  private createTemp(): string {
    secureDataDir(this.dir);
    for (const name of readdirSync(this.dir)) {
      if (!name.startsWith(this.prefix) || !name.endsWith(".tmp")) continue;
      const file = join(this.dir, name);
      if (Date.now() - statSync(file).mtimeMs > ABANDONED_MS) remove(file);
    }
    const temp = join(this.dir, `${this.prefix}${randomUUID()}.tmp`);
    createPrivateFile(temp);
    return temp;
  }

  private publish(kind: Kind, temp: string): void {
    const at = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    renameSync(temp, join(this.dir, `${this.prefix}${kind}-${at}Z${this.version ? `-${this.version}` : ""}.sqlite`));
    for (const old of this.list().filter((c) => c.kind === kind).slice(KEEP[kind])) remove(join(this.dir, old.file));
  }

  // A copy dated in the future (the clock was wrong when it was made) says nothing about today.
  private newest(match: (c: Copy) => boolean = () => true): Copy | undefined {
    const now = Date.now();
    return this.list().find((c) => c.at <= now && match(c));
  }

  // This database's copies, the newest first; other files in the folder are not Kermanych's.
  private list(): Copy[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const copies: Copy[] = [];
    for (const file of names) {
      const m = file.startsWith(this.prefix) ? NAME.exec(file.slice(this.prefix.length)) : null;
      if (!m) continue;
      const at = Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}Z`);
      if (!Number.isNaN(at)) copies.push({ file, kind: m[1] as Kind, at, ...(m[6] ? { version: m[6] } : {}) });
    }
    return copies.sort((a, b) => b.at - a.at);
  }
}

// With what SQLite keeps beside a database somebody opened or did not finish writing.
function remove(file: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
}

function warn(what: string, err: unknown): void {
  console.warn(`[backups] no copy of the registry was made (${what}): ${(err as Error).message}`);
}
