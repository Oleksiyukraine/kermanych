# Checking for updates by hand, and visible updater errors

## Goal

The user can check for an update and sees when a check or a download failed. Before this change an
updater error went only to the log, and the blocking «Потрібне оновлення» window kept saying «Шукаємо
оновлення…» without end. The task was delegated by the session «Зроби загальний аналіз функціоналу.».
It builds on `2026-10-12-desktop-releases-and-updates.md`.

## Context

- `apps/ui/src-electron/updater.ts` owned three phases: `idle`, `downloading`, `ready`. A failed check
  left `idle`, a failed download returned to it, and `AppUnsupported.vue` read `idle` as «looking».
- `kermanych:update:check` existed, but only the minimum-version gate called it.
- `electron-updater@6.8.9`, read in its source and then run (see Verification):
  - its `error` event carries failures of checks, downloads and installs, and does not say which;
  - with `autoDownload`, `checkForUpdates()` returns a separate `downloadPromise`. Nothing handled its
    rejection, so every failed download was also an unhandled rejection;
  - on macOS it emits `update-downloaded` **before** Squirrel unpacks the zip and checks its signature.
    When Squirrel then refuses, the old code stayed `ready`: the banner offered a restart that could not
    install anything;
  - it prints every error with its stack through `console`, hence into the app's log.
- On a packaged Linux build outside an AppImage the gate's `check()` did reach `electron-updater`, which
  could then download a file it cannot install.

## Decisions

Given with the task: the app never restarts by itself; the check interval stays; the error text is
short, the whole one is in the log.

1. **The state names every outcome**: `idle` (before the first check), `manual` (the updater cannot
   replace this build), `checking`, `current` with `checkedAt`, `downloading`, `ready`, `error` with
   `step: 'check' | 'download'` and `message`. The transitions are the pure `nextUpdateState`.
2. **The step comes from the source of the failure, not from the `error` event**: a rejected
   `checkForUpdates()` is a check, a rejected `downloadPromise` or an error of Electron's own
   `autoUpdater` (Squirrel) is a download. *Rejected:* matching the text of the event's second argument.
3. **On macOS `ready` waits for Squirrel's own `update-downloaded`.** Until then the state is
   `downloading`, so the banner appears a few seconds later than before, and only for an update that can
   be installed.
4. **A background check never hides an update.** While one downloads or is ready, the start, the empty
   result and the failure of a check change nothing. A newer version replaces a finished download, as
   before; a running one finishes first, which is what `electron-updater` does.
5. **The error line** is the first line of the message, with local paths cut to the file name, at most
   160 characters. `electron-updater` puts headers and stacks after the first line, and Squirrel's long
   paths would otherwise push the reason out.
6. **One button, by state.** In Settings: «Перевірити оновлення», «Спробувати ще раз» or
   «Перезапустити», which asks first when agents work, as in the banner (`AppUpdateRestart.vue` is now
   shared by both). In the blocking window «Спробувати ще раз» stands in place of «Встановити й
   перезапустити» while there is nothing to install. *Rejected:* both side by side: the labels do not
   fit the window on one line, and the second is disabled anyway.
7. **A build that cannot update** shows the button disabled, with the reason and the link at once, not
   after a press. The web build has neither.

## Changes

- **Main process:** `src-electron/update-state.ts` (new: `nextUpdateState`, `shortUpdateError`),
  `src-electron/updater.ts`; the type in `src/types/kermanych-bridge.d.ts`.
- **Renderer:** `stores/app-update.ts` (`desktop`, `check`); new `AppUpdateStatus.vue`,
  `AppUpdateAction.vue`, `AppUpdateRestart.vue`; `AppUnsupported.vue`, `AppUpdateBanner.vue`,
  `SettingsPage.vue`; every state in the `#/kit` gallery; texts in `uk` and `en`.

## Verification

Run on 2026-12-31:

- `pnpm --filter @kermanych/ui typecheck`: clean. The whole `apps/ui` suite: 145 files, 1517 tests, all
  pass. `test/update-state.spec.ts` covers every event and both kinds of failure.
- `updater.ts` in Electron 43.4.0 on macOS, with `isPackaged` forced and a local feed (throwaway
  harness): no update → `current`; a feed answering 503 and a stopped server → `error · check`; a missing
  zip → `error · download`; an ad-hoc-signed bundle Squirrel refused → `error · download` and never
  `ready`; one it accepted → `ready`, and it was installed after the app quit. No unhandled rejections.
- The screens in the preview with a stand-in `window.kermanych.updates`:
  - Settings: a failed automatic check shows in the line without a toast; retry → «Шукаємо оновлення…» →
    «У вас остання версія»; a second press during a check starts none; downloading; both errors; ready →
    «Перезапустити» asked about the working agents. `manual`: the button is disabled, with the link.
    Without the bridge (web) the row has no button.
  - The blocking window (minimum version 9.9.9): all states, retry after an error, install only on
    `ready`.

Not verified: a real update of a packaged, signed Kermanych from GitHub Releases, and any run on Linux
(AppImage or not).

## Documentation impact

`kermanych/README.md`, «Updates and «What's new»»: the button, what shows on an error, builds that
cannot update, the blocking window. Decision 7 of `2026-10-12-desktop-releases-and-updates.md` points here.
