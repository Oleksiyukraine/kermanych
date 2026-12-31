# The app keeps copies of its registry

- **Date:** 2026-12-31
- **Branch:** `feature/registry-backups-before-update-daily`

## Goal

Findings, schedules, analytics, tokens and the message queue live only in
`~/.kermanych/kermanych.sqlite`. The app keeps several copies of that file by itself, so a failed schema
change or a damaged file does not lose everything. Delegated by the session «Зроби загальний аналіз
функціоналу.».

## Context

- `RegistryService`'s constructor opens the file, switches it to WAL and changes the schema at every
  start: `migrateToV1`, then `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE … ADD COLUMN`. Beyond V1
  there is no schema version. A database in memory or with an empty path is temporary.
- A second process may have the same file open.
- The api does not know the app's version: `apps/api/package.json` is `0.0.0`. The version is
  `apps/ui/package.json`'s, which Electron's `app.getVersion()` returns in the installed app.
- Folder and file modes: `docs/specs/2026-12-31-restrict-data-dir-permissions.md`.
- Tried on `better-sqlite3` 13.0.3 (SQLite 3.53.4), macOS, Node 24, with made-up databases:
  - 21 MB: `VACUUM INTO` 31 ms, `quick_check(1)` 6 ms, `db.backup()` 28 ms with the event loop never
    held longer than 1 ms. 212 MB: 298 ms, 82 ms, and 298 ms with at most 5 ms.
  - `db.backup()` starts again after a write of another connection: with a write every millisecond it
    was still running after 3 s. From a connection that holds a read transaction it took 32 ms under the
    same writes.
  - `db.backup()` copies a damaged database without an error. `quick_check` sees the damage.

## Decisions

Given with the task: the folder, the two occasions, 7 and 3 copies, no copy by file copying, a failed
copy never stops the start, restoring by hand, one row in «Загальне».

1. **The desktop app hands its version in** through `bootstrap({ version })`, only when it is packaged. A
   dev run and a standalone api have none: they make no copy before an update, only daily ones.
2. **All state is in the file names:** `kermanych-daily-<UTC time>[-<version>].sqlite` and
   `kermanych-before-update-<UTC time>-<version>.sqlite`. The version is the one that made the copy. The
   version that ran last is the one in the newest name that has any, so going back to an older version
   and forward again makes a copy each time. *Rejected:* a table or a file with the last version: the
   schema is out of scope, and a second place could disagree with the folder.
3. **A new install makes no copy before its first schema:** there are no tables yet.
4. **Before an update: `VACUUM INTO`,** in the constructor ahead of `migrateToV1`, synchronous because the
   schema change is. **Daily: `db.backup()`** from a read-only connection of its own that holds a read
   transaction, so other writers neither wait nor restart it.
5. **`quick_check` before every copy.** A damaged database makes no copy and deletes none; otherwise a
   week of daily copies of the damage would push out every sound one.
6. **An hourly look instead of a 24-hour timer:** timers stand still while the machine sleeps, and two
   processes that waited for the same moment would copy together. So a daily copy may come up to an hour
   late.
7. **Two processes:** the age of the newest copy is checked again right before the rename, with nothing
   in between; the later process drops its file. There is no lock across processes: two renames within
   the same moment would leave two copies, which costs disk space and nothing else.
8. **A copy is written as `<database>-<random>.tmp`** (0600 from its creation) and renamed when complete.
   One left by a process that died is deleted after an hour.
9. **Only files with these names and this database's name are counted or deleted.** The folder is 0700
   also when `KERMANYCH_DB` puts it elsewhere.
10. **The row is the desktop app's,** like the logs' button. The web build has no folder to open.

## Changes

- **api:** `registry/registry-backups.ts` (`RegistryBackups`, `setAppVersion`),
  `registry/registry-backup.service.ts` (after the start and hourly; the quit waits for a running copy),
  the call in `registry.service.ts`, `createPrivateFile` in `private-paths.ts`; `main.ts` takes `version`
  and exports `registryBackups`.
- **ui, main process:** `src-electron/registry-backups.ts`, the bridge's `backups.state()` and
  `backups.open()`, `version` in `electron-main.ts`.
- **ui, renderer:** the row «Копії даних» in «Налаштування → Загальне», texts in `uk` and `en`.

The schema and the order of its changes are the same. The `kermanych.sqlite*.bak` files in the data
folder are not touched.

## Verification

Run on 2026-12-31, macOS:

- `apps/api`: `test/registry.backups.spec.ts` (16 tests), then 13 spec files that open a registry on disk
  (214 tests). `apps/ui`: the settings and i18n specs (123 tests). All pass. Typecheck of `api` and `ui`:
  clean.
- The built api in a temporary home, over a database with the pre-V1 schema and version `1.9.0`: the copy
  holds only the old `groups` table, the registry reads the project from the migrated one. A second start
  made no copy. Two processes started together over a copy older than a day made one. The README's
  restore steps gave a registry that starts and reads the project.
- The desktop app in dev mode (`quasar dev -m electron`, a separate home folder, database and profile, the
  demo api): the daily copy appeared after the start while most of the data was still in the `-wal`; the
  row showed its time; the button opened the folder in Finder; without the folder the row said «Копій ще
  немає», with an unreadable one it showed the system's reason; the English text.
- **Not verified:** a packaged build, so `app.getVersion()` reaching the copy's name in it, and the copy
  before a real update; Linux.

## Documentation impact

`kermanych/README.md`: «Copies of the registry», and a pointer to it under «Processes and disk
housekeeping».
