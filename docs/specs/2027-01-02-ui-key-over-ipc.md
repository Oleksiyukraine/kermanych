# The UI key reaches the window over IPC, and the window is sandboxed

- **Date:** 2027-01-02
- **Branch:** `feature/pass-ui-key-via-ipc-sandbox-window`

## Goal

The per-launch key that proves the app's own UI to the local api
([auth-session-handoff-proof](./2026-10-26-auth-session-handoff-proof.md)) stood in the command line of
the renderer process, which every user of the machine can read (`ps -axww`, `/proc/<pid>/cmdline`). With
the key and the port, another OS account could hand the api a Supabase token of its own and get the
operator's `/terminal`. Delegated by the session «Зроби загальний аналіз на наявність технічних проблем,
пробл».

## Context

- `electron-main.ts` passed `--api-base`, `--ui-key` and `--app-packaged` through
  `webPreferences.additionalArguments`; the preload read them from `process.argv`. That reading was the
  only reason the window had `sandbox: false`.
- The page reads `window.kermanych.apiBase` while its modules load (`lib/api.ts`, `lib/socket.ts`), so the
  values must be there before the first page script.

## Decisions

Given with the task:

1. **Synchronous IPC.** The preload asks once with `ipcRenderer.sendSync('kermanych:boot-data')`. The shape
   of `window.kermanych` stays, so nothing in `apps/ui/src` changes.
2. **Only the top frame of the current main window gets an answer.** Every other sender gets `null`, and the
   preload falls back to its defaults: `http://localhost:4317/api`, no key, not packaged.
3. **`sandbox: true`** for the main window: the preload imports only `contextBridge` and `ipcRenderer`.

Made here:

4. **A destroyed window counts as no window.** Reading `webContents` of one throws, and a throw in the
   handler would leave `sendSync` without a reply.

## Changes

- `apps/ui/src-electron/boot-data.ts` (new): `BootData` and `bootDataFor(sender, mainWindow, data)`, the
  rule of decision 2, without a runtime import from `electron`.
- `apps/ui/src-electron/electron-main.ts`: the `kermanych:boot-data` handler; `createWindow` sets what it
  answers; no `additionalArguments`; `sandbox: true`.
- `apps/ui/src-electron/electron-preload.ts`: one `sendSync` instead of `process.argv`.
- `apps/ui/test/boot-data.spec.ts` (new).
- `apps/api/src/auth/ui-proof.ts`: the comment only.

## Verification

- `pnpm --filter @kermanych/ui typecheck`: clean.
- `vitest run test/boot-data.spec.ts` (`apps/ui`): 6 pass. `vitest run test/auth.session-handoff.spec.ts`
  (`apps/api`, unchanged): 11 pass.
- `pnpm dev:app` on macOS with a throwaway `KERMANYCH_DB`, `KERMANYCH_SKILLS_HOME` and `--user-data-dir`,
  read over CDP:
  - the window reaches the sign-in screen, no preload error in the output or the console; Electron
    reports its process as sandboxed (`app.getAppMetrics()`), and none of the app's processes has
    `--ui-key=` or `--api-base=`;
  - `window.kermanych` has the api's real address and a 64-hex key, also after a reload;
  - `POST /api/auth/session` with a made-up token: `400 Missing exp claim` with the key (past the gate),
    `403` without it or with a wrong one;
  - a second window opened with the same preload gets the defaults and no key; an iframe in the main window
    has no bridge;
  - a PDF made by `printToPdf` opens in the built-in viewer of the sandboxed window.

Not verified: a real sign-in and the session after a sleep (no test account), a packaged build, Linux.

## Documentation impact

- `docs/specs/2026-10-26-auth-session-handoff-proof.md`: how the key reaches the window.
- `docs/specs/2026-10-12-desktop-releases-and-updates.md`: how `packaged` reaches the preload.
- `kermanych/README.md` («Setup & run») names the per-launch key but not how it travels: still true, not
  changed. The plans of 2026-08 that show `additionalArguments` are records of that work, not changed.
