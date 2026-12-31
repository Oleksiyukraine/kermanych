# The data folder and the registry are readable by their owner only

- **Date:** 2026-12-31
- **Branch:** `feature/restrict-data-dir-permissions`

## Goal

Only the OS account that runs Kermanych may read its local data. Delegated by the session «Зроби
загальний аналіз функціоналу.»: `~/.kermanych` was `0755` and `kermanych.sqlite` `0644`, so any user
of the computer could read the local api's bearer and every connected token.

## Context

- `RegistryService` made the folder and the database with the umask's mode.
- `KERMANYCH_DB` names the database file; without it the file is `~/.kermanych/kermanych.sqlite`,
  **also when `KERMANYCH_SKILLS_HOME` is set**. That variable moves the rest: `skills`, `triggers`,
  `shots`, `schedules`, `resources`, `children`, `models`, `multi-repo`, `trash`, `worktree-setup`
  and the omp overlays. So there can be two folders to close.
- `ChildLedger.open()` is the first to write into the data folder, before Nest builds the registry.
- The api makes no backup of the database. The `*.bak` files seen beside the operator's one are not
  its own; the folder's mode closes them.

## Decisions

1. **The folder is `0700`, set in `bootstrap()`** before anything writes there. Files inside keep the
   umask's mode: nobody else can reach them.
2. **The registry closes its own files** (`0600`), and also the folder when the database lies in the
   data folder or in `~/.kermanych`. This covers the database left in `~/.kermanych` by a set
   `KERMANYCH_SKILLS_HOME`.
3. **An existing folder that only `KERMANYCH_DB` names keeps its mode:** it may be shared, or be the
   home folder. One the api creates for it is `0700`.
4. **A new database file is created `0600` before SQLite opens it**, and the modes are set again
   before the first statement. SQLite gives `-wal` and `-shm` the database's mode; ones already on
   disk are corrected too. For a symlinked database these are the files beside its target.
   *Rejected:* `process.umask(0o077)`: agents, terminals and previews inherit it, so files in the
   operator's repositories would change mode.
5. **A failure is a `[data-dir]` warning, never an error.** The mode is read back after `chmod`, as a
   file system may accept the call and ignore it.

## Changes

- `apps/api/src/registry/private-paths.ts` (new): `secureDataDir`, `prepareDatabase`,
  `secureDatabase`.
- `apps/api/src/registry/registry.service.ts`, `apps/api/src/main.ts`: the calls.
- `apps/api/test/registry.permissions.spec.ts` (new).

## Verification

- `vitest run --maxWorkers=4` in `apps/api` on the registry specs and every spec that opens a registry
  on disk: 15 files, 232 tests passed. `pnpm --filter @kermanych/api typecheck`: clean.
- The built api, started on macOS with a temporary `HOME` holding a `0755` folder and a `0644` database:

  ```
  before  drwxr-xr-x .kermanych
          -rw-r--r-- .kermanych/kermanych.sqlite
  after   drwx------ .kermanych
          -rw------- .kermanych/kermanych.sqlite
          -rw------- .kermanych/kermanych.sqlite-wal
          -rw------- .kermanych/kermanych.sqlite-shm
  ```

  With `KERMANYCH_DB` in another `0755` folder: the data folder became `0700`, the database files
  `0600`, the other folder stayed `0755`.
- On an exFAT volume the api starts. macOS shows everything there as `0700`, so there is no warning.
- **Not verified live:** Linux, and a data folder another account owns; the refused and the ignored
  `chmod` are covered by the spec with a replaced `chmodSync`.

## Documentation impact

`kermanych/README.md`, «Processes and disk housekeeping»: a paragraph on the modes.
