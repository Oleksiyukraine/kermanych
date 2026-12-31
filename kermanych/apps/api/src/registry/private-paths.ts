// apps/api/src/registry/private-paths.ts
// The registry holds the local api's bearer and every connected token in plain text, so only the
// OS account that runs Kermanych may read it: the data folder is 0700, which closes everything
// inside it, and the database files are 0600, as KERMANYCH_DB may put them in a folder that is not
// ours to close (docs/specs/2026-12-31-restrict-data-dir-permissions.md).
import { chmodSync, closeSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

// Never throws: a file system without POSIX modes, or a path another account owns, must not keep
// the api from starting. Some file systems accept a chmod and ignore it, hence the look afterwards.
function restrict(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
    const actual = statSync(path).mode & 0o777;
    if (actual & 0o077) console.warn(`[data-dir] other users of this computer may read ${path}: its mode stayed ${actual.toString(8)}`);
  } catch (err) {
    // A database without a -wal or -shm yet: SQLite creates them with the database file's mode.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    console.warn(`[data-dir] other users of this computer may read ${path}: ${(err as Error).message}`);
  }
}

// Called at every start before anything is written there, so an existing install is closed too.
export function secureDataDir(dir: string = process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych")): void {
  try {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  } catch (err) {
    console.warn(`[data-dir] ${dir} was not created: ${(err as Error).message}`);
    return;
  }
  restrict(dir, DIR_MODE);
}

// "wx" never opens a file that exists: closing a second descriptor of a database this process has
// open would drop SQLite's locks on it.
export function createPrivateFile(path: string): void {
  closeSync(openSync(path, "wx", FILE_MODE));
}

// Before the database is opened: its folder, closed when it is Kermanych's own (one KERMANYCH_DB
// names may be shared, so an existing one keeps its mode), and the file, so that it never exists
// with the umask's mode. KERMANYCH_SKILLS_HOME does not move the database, so `~/.kermanych` is
// Kermanych's own beside it.
export function prepareDatabase(path: string): void {
  const dir = resolve(dirname(path));
  const own = [join(homedir(), ".kermanych"), resolve(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"))];
  if (own.includes(dir)) secureDataDir(dir);
  else mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  try {
    createPrivateFile(path);
  } catch {
    /* it exists, or opening the database reports why it cannot */
  }
}

// After the database is opened and before its first statement. SQLite keeps -wal and -shm beside
// the file a symlink points to.
export function secureDatabase(path: string): void {
  const file = realpathSync(path);
  for (const suffix of ["", "-wal", "-shm"]) restrict(file + suffix, FILE_MODE);
}
