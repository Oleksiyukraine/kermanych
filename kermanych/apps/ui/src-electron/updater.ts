import { app, autoUpdater as squirrel, ipcMain, net, type BrowserWindow } from 'electron';
// electron-updater is CommonJS; its named exports are getters Node's ESM loader cannot see.
import updaterPkg from 'electron-updater';
import { nextUpdateState, shortUpdateError, type UpdateEvent } from './update-state';

// Automatic updates from GitHub Releases (spec: docs/specs/2026-10-12-desktop-releases-and-
// updates.md, decisions 1, 2 and 7; the check on request and the errors:
// docs/specs/2026-12-31-update-check-and-errors.md). The feed itself (`app-update.yml`, written
// into the bundle from quasar.config.ts `publish`) names the repository; REPO below is only for
// the raw CHANGELOG.md the banner's «What's new» reads.
//
// Behaviour: check at launch, every hour and when the user asks, download in the background,
// install on the next normal quit or when the renderer asks for a restart. Never restart on our
// own. An error (offline, an unsigned local build Squirrel refuses) goes to the log and into the
// state, and the next cycle retries.

const { autoUpdater } = updaterPkg;
const REPO = 'Oleksiyukraine/kermanych';
// Hourly: with every 4 hours, the 1.3.0 release reached open apps hours after it was published.
// A check is one small request to GitHub, so the shorter wait costs nothing worth counting.
const CHECK_EVERY_MS = 60 * 60 * 1000;
const MAC = process.platform === 'darwin';

let state: KermanychUpdateState = { phase: 'idle' };
let target: BrowserWindow | undefined;

function publish(next: KermanychUpdateState): void {
  if (next === state) return;
  state = next;
  if (target && !target.isDestroyed()) target.webContents.send('kermanych:update:state-changed', state);
}

function apply(event: UpdateEvent): void {
  publish(nextUpdateState(state, event));
}

// electron-updater prints the whole error, stack included, to the console, hence to the app's log;
// these lines only say which step it stopped.
function downloadFailed(err: unknown): void {
  const message = shortUpdateError(err);
  console.warn('[kermanych] update download failed:', message);
  // Squirrel.Mac keeps an update it has already staged; elsewhere the file itself is what is missing.
  apply({ type: 'download-failed', message, staged: MAC });
}

// Failures are read from the two promises, not from electron-updater's `error` event: that event
// carries both kinds and does not say which one it is.
async function check(): Promise<void> {
  if (state.phase === 'manual') return;
  try {
    const result = await autoUpdater.checkForUpdates();
    result?.downloadPromise?.catch(downloadFailed);
  } catch (err) {
    const message = shortUpdateError(err);
    console.warn('[kermanych] update check failed:', message);
    apply({ type: 'check-failed', message });
  }
}

// Wires the IPC the preload's `updates` bridge talks to. Registered in every run so a dev
// renderer gets an answer (`manual`) rather than a rejected invoke; only a packaged app that the
// updater can actually replace ever checks.
// `beforeInstall` runs right before a restart into a downloaded update, so main can let the
// windows close (its background mode otherwise hides them instead).
export function startUpdater({ beforeInstall }: { beforeInstall: () => void }): void {
  ipcMain.handle('kermanych:update:state', () => state);
  ipcMain.handle('kermanych:update:check', () => check());
  ipcMain.on('kermanych:update:install', () => {
    // isForceRunAfter: an AppImage relaunches only when asked (Squirrel.Mac always does).
    // The quit still runs before-quit, which stops the api and its children first.
    if (state.phase !== 'ready') return;
    beforeInstall();
    autoUpdater.quitAndInstall(true, true);
  });
  // The banner's «What's new» before installing: the CHANGELOG.md as of the downloaded tag.
  // The renderer cuts out the versions between its own and that one (changelogBetween).
  ipcMain.handle('kermanych:update:changelog', async (_e, version: string) => {
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
    try {
      const res = await net.fetch(`https://raw.githubusercontent.com/${REPO}/v${version}/kermanych/CHANGELOG.md`);
      return res.ok ? await res.text() : null;
    } catch {
      return null;
    }
  });

  // electron-updater replaces only an AppImage on Linux; any other launch (a dev tree, an
  // unpacked build) has nothing it could swap.
  const updatable = app.isPackaged && (process.platform !== 'linux' || !!process.env.APPIMAGE);
  if (!updatable) {
    publish({ phase: 'manual' });
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => apply({ type: 'checking' }));
  autoUpdater.on('update-not-available', () => apply({ type: 'not-available', at: new Date().toISOString() }));
  autoUpdater.on('update-available', (info) => apply({ type: 'available', version: info.version }));
  if (MAC) {
    // On macOS electron-updater reports `update-downloaded` before Squirrel has unpacked the zip and
    // checked its signature. Squirrel can still refuse it, and a restart would then do nothing, so
    // the update is ready only when Squirrel says so.
    let handedOver: string | undefined;
    autoUpdater.on('update-downloaded', (info) => {
      handedOver = info.version;
    });
    squirrel.on('update-downloaded', () => {
      if (handedOver) apply({ type: 'downloaded', version: handedOver });
    });
    squirrel.on('error', downloadFailed);
  } else {
    autoUpdater.on('update-downloaded', (info) => apply({ type: 'downloaded', version: info.version }));
  }
  void check();
  setInterval(() => void check(), CHECK_EVERY_MS).unref();
}

// The window that receives state changes; the renderer also asks for the current state on
// mount, so a window created after a download still shows the banner.
export function attachUpdaterWindow(win: BrowserWindow): void {
  target = win;
}
