import { app, BrowserWindow, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, shell, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rm, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrap, browserViewsLimit, knownProjectIds, knownSecretValues, registryBackups } from '@kermanych/api';
import type { Locale, ScheduleTrayState } from '@kermanych/core';
import type { INestApplication } from '@nestjs/common';
import { startAppLog } from './app-log';
import { bootDataFor, type BootData } from './boot-data';
import { handleRegistryBackups } from './registry-backups';
import { closeLoopback, startLoopbackOAuth } from './oauth-loopback';
import { routeLinksToDefaultBrowser } from './external-links';
import { htmlToPdf } from './print-pdf';
import { readWindowState, trackWindowState } from './window-state';
import { SessionBrowsers } from './session-browser';
import { adoptLoginShellPath } from './login-shell-path';
import { attachUpdaterWindow, startUpdater } from './updater';
import { ScreenCapture } from './screen-capture';
import { ScheduleTray } from './schedule-tray';
import { showStartFailure } from './start-failure';

const currentDir = fileURLToPath(new URL('.', import.meta.url));

// First, so that everything below is in the file, a failed start included.
const appLog = startAppLog(knownSecretValues);

let mainWindow: BrowserWindow | undefined;
// Set at the window's first `ready-to-show`. Until then the window stays hidden behind its splash,
// and nothing may show it early (bringBack).
let windowShown = false;
let nest: INestApplication | undefined;
// The session browser: its IPC is registered now, its views live in the window once attached,
// and the api reaches it as the BrowserHost behind the agents' browser_* MCP tools.
const browsers = new SessionBrowsers();
// The per-launch secret that lets this window's renderer — and nothing else — hand the local api
// a session (apps/api/src/auth/ui-proof.ts). The api learns it through bootstrap(), the
// renderer through the preload, which asks for it over IPC: never in a command line, which every
// user of the machine can read. A web page in the operator's browser never sees it.
const uiKey = randomBytes(32).toString('hex');
// Set by createWindow. The preload waits in `sendSync`, so every request gets an answer.
let bootData: BootData | undefined;
ipcMain.on('kermanych:boot-data', (event) => {
  event.returnValue = bootDataFor(event.senderFrame, mainWindow, bootData);
});

// Background mode (docs/specs/2026-11-06-scheduled-tasks.md, decision 4): while the api reports
// an enabled scheduled task, closing the window hides it (the renderer stays alive, so its auth
// refresh keeps the api's token current) and a menu-bar icon stays. `quitting` is set by
// `before-quit` — ⌘Q, the app menu's Quit, the tray's Quit — and lets the close through.
let quitting = false;
// How long quitting may wait for the api to stop its children. An omp child that ignores the EOF
// is SIGKILLed within 4 s and a preview group within 2 s; past this the quit goes ahead anyway.
const QUIT_TIMEOUT_MS = 15_000;
// The UI language for main's own text (the tray, the OAuth return page). The renderer reports it
// at boot and on every switch (lib/locale.ts); until then the system's language stands in:
// Ukrainian for `uk*`, English otherwise. Read lazily: app.getLocale() needs `ready` on Windows.
let reportedLocale: Locale | undefined;
function uiLocale(): Locale {
  return reportedLocale ?? (/^uk\b/i.test(app.getLocale()) ? 'uk' : 'en');
}
const scheduleTray = new ScheduleTray({
  locale: uiLocale,
  // Packaged: Quasar copies src-electron/icons next to the compiled main. Dev: the source tree.
  iconPaths: [
    path.resolve(currentDir, 'icons/trayTemplate.png'),
    path.resolve(currentDir, '../../src-electron/icons/trayTemplate.png'),
  ],
  open: () => bringBack(),
  quit: () => app.quit(),
  // The icon was the only way back to a hidden window off macOS (no Dock there): show it again.
  onInactive: () => {
    if (process.platform !== 'darwin' && mainWindow && windowShown && !mainWindow.isVisible()) bringBack();
  },
});

// Prefer 4317; fall back to an OS-assigned free port if it is taken.
function freePort(preferred: number): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  const srv = createServer();
  srv.once('error', () => {
    // Preferred port is taken: grab an OS-assigned free port instead.
    const any = createServer();
    any.listen(0, '127.0.0.1', () => {
      const addr = any.address();
      const p = typeof addr === 'object' && addr ? addr.port : preferred;
      any.close(() => resolve(p));
    });
  });
  srv.listen(preferred, '127.0.0.1', () => srv.close(() => resolve(preferred)));
  return promise;
}

// Start-up runs in parallel (docs/specs/2026-10-21-async-feedback.md, decision 10): the window
// is created as soon as the port is chosen, so its splash covers the seconds `bootstrap()` takes
// instead of the operator staring at nothing. The renderer's first boot file awaits
// `kermanych:backend-ready` before anything talks to the api.
const backend = Promise.withResolvers<void>();
// The renderer may not have asked yet when bootstrap fails; the failure is reported by the
// start-failure window below, so an unobserved rejection here is not a second error.
backend.promise.catch(() => {});
ipcMain.handle('kermanych:backend-ready', () => backend.promise);
handleRegistryBackups(async () => {
  await backend.promise;
  return nest && registryBackups(nest);
});

// What the splash says. Kept so a page that loads after a change (dev reload) still gets it:
// the status is re-sent on dom-ready, and the preload replays the latest one to late listeners.
let bootStatus: KermanychBootStatus = 'backend';
function setBootStatus(status: KermanychBootStatus): void {
  bootStatus = status;
  mainWindow?.webContents.send('kermanych:boot-status', status);
}

// While a «Посіпака» run is in progress the api holds the machine awake
// (docs/specs/2026-10-23-minion-auto-run.md, decision 13): `prevent-app-suspension` keeps the
// Mac out of idle sleep and the app from being suspended, while the screen may still turn off.
// The api reports every change of «any run in progress», so the hook is idempotent: one blocker
// at most, released when the last run ends.
let awakeBlocker: number | undefined;
function keepAwake(hold: boolean): void {
  if (hold) {
    if (awakeBlocker === undefined || !powerSaveBlocker.isStarted(awakeBlocker)) {
      awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
    }
  } else if (awakeBlocker !== undefined) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = undefined;
  }
}

// «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md, decision 4): a push reaches the phone
// only while the operator is away from this computer. The system's idle time and lock state say
// so; the api asks whenever it is about to push. Equals REMOTE_PRESENCE_IDLE_S in
// packages/core/src/remote.ts — main imports nothing but types from core, so the value is
// restated here rather than pulled into the main bundle.
const REMOTE_PRESENCE_IDLE_S = 120;
function presence(): 'present' | 'away' | 'unknown' {
  const s = powerMonitor.getSystemIdleState(REMOTE_PRESENCE_IDLE_S);
  if (s === 'active') return 'present';
  // 'unknown' (some Linux sessions, Wayland) is the api's to read as away (spec → Settled).
  return s === 'unknown' ? 'unknown' : 'away';
}

// A sleep holds back scheduled agent runs until the machine is fully awake
// (docs/specs/2026-12-14-defer-scheduled-runs-until-wake.md). The api cannot import electron,
// so it gets the system's suspend and resume through this subscription.
function power(listener: (e: 'suspend' | 'resume') => void): void {
  powerMonitor.on('suspend', () => listener('suspend'));
  powerMonitor.on('resume', () => listener('resume'));
}

async function startBackend(port: number): Promise<void> {
  try {
    // The login shell's PATH before the api boots: every spawn it makes (omp, claude, git, adb,
    // xcrun) resolves through PATH. The window does not wait for it; its splash covers the wait.
    // The api re-reads it when the operator looks for a tool they have just installed. A dev run
    // keeps the PATH of its terminal.
    const refreshPath = app.isPackaged ? adoptLoginShellPath : undefined;
    await refreshPath?.();
    // Reports that arrive while nest.close() runs after `before-quit` must not bring the icon back.
    const schedules = (s: ScheduleTrayState) => {
      if (!quitting) scheduleTray.update(s);
    };
    const res = await bootstrap({ port, browser: browsers, keepAwake, uiKey, schedules, presence, power, ...(refreshPath ? { refreshPath } : {}), ...(app.isPackaged ? { version: app.getVersion() } : {}) });
    nest = res.app;
    browsers.limitLiveViews(() => browserViewsLimit(res.app));
    backend.resolve();
    void sweepPartitions(knownProjectIds(res.app));
    setBootStatus('ready');
  } catch (err) {
    backend.reject(err as Error);
    throw err;
  }
}

// The session browser keeps one persistent partition per project (`persist:kermanych-browser-
// <projectId>`, session-browser/browsers.ts): its cookies, storage and HTTP cache, which grows to
// gigabytes. Nothing removed it with the project, so the partitions of deleted projects stayed on
// disk for good. Swept once per start; only a partition of a project the registry no longer has
// goes, and no view can open one of those. `known` is undefined for an api on a custom database,
// which knows none of the real projects: then nothing is swept.
async function sweepPartitions(known: Set<string> | undefined): Promise<void> {
  if (!known) return;
  const root = path.join(app.getPath('userData'), 'Partitions');
  const prefix = 'kermanych-browser-';
  const names = await readdir(root).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(prefix) || known.has(name.slice(prefix.length))) continue;
    await rm(path.join(root, name), { recursive: true, force: true }).catch((err: unknown) =>
      console.warn(`[partitions] could not remove ${name}: ${(err as Error).message}`),
    );
  }
}

// The window's own colour, painted before the page: the canvas of the theme the renderer last
// applied (it reports it over `kermanych:theme`), so a light-theme operator gets no dark frame.
// Stored in userData rather than read from the renderer's localStorage, which main cannot
// reach before the page loads.
const themeFile = path.join(app.getPath('userData'), 'window-theme.json');
// Size, place, maximized / full screen, restored on the next launch (window-state.ts).
const windowStateFile = path.join(app.getPath('userData'), 'window-state.json');
// `--k-canvas` of the dark set in @kermanych/tokens: dark is the app's default theme regardless
// of the OS preference (lib/theme.ts DEFAULT_THEME), so a first launch paints dark too.
const DEFAULT_BACKGROUND = '#050505';
const COLOR = /^#[0-9a-f]{3,8}$/i;
let windowBackground = readWindowBackground();

function readWindowBackground(): string {
  try {
    const bg = (JSON.parse(readFileSync(themeFile, 'utf8')) as { background?: unknown }).background;
    if (typeof bg === 'string' && COLOR.test(bg)) return bg;
  } catch {
    /* first launch or an unreadable file: the default theme's canvas */
  }
  return DEFAULT_BACKGROUND;
}

ipcMain.on('kermanych:locale', (_event, locale: unknown) => {
  if ((locale !== 'uk' && locale !== 'en') || locale === reportedLocale) return;
  reportedLocale = locale;
  scheduleTray.relabel();
});

ipcMain.on('kermanych:theme', (_event, background: unknown) => {
  if (typeof background !== 'string' || !COLOR.test(background) || background === windowBackground) return;
  windowBackground = background;
  mainWindow?.setBackgroundColor(background);
  void writeFile(themeFile, JSON.stringify({ background })).catch(() => {});
});

async function createWindow(apiBase: string) {
  bootData = { apiBase, uiKey, packaged: app.isPackaged };
  const saved = readWindowState(windowStateFile);
  mainWindow = new BrowserWindow({
    icon: path.resolve(currentDir, 'icons/icon.png'), // tray icon
    ...saved.bounds,
    // Shown on ready-to-show, i.e. once the splash in index.html has painted, over a
    // background of the operator's theme — never a white or wrong-theme frame.
    show: false,
    backgroundColor: windowBackground,
    webPreferences: {
      contextIsolation: true,
      sandbox: true, // the preload imports only contextBridge and ipcRenderer, which a sandbox allows
      plugins: true, // Chromium's built-in PDF viewer — the file viewers' PDF preview
      // More info: https://v2.quasar.dev/quasar-cli-vite/developing-electron-apps/electron-preload-script
      preload: path.resolve(
        currentDir,
        path.join(process.env.QUASAR_ELECTRON_PRELOAD_FOLDER, 'electron-preload' + process.env.QUASAR_ELECTRON_PRELOAD_EXTENSION)
      ),
    },
  });
  // Maximized / full screen are applied at the first show, so the window appears in its last
  // state instead of opening normal and then jumping — and not before ready-to-show:
  // maximize() shows a hidden window itself, ahead of the splash's first paint.
  trackWindowState(mainWindow, windowStateFile);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    if (saved.maximized) mainWindow.maximize();
    if (saved.fullScreen) mainWindow.setFullScreen(true);
    mainWindow.show();
    windowShown = true;
  });
  mainWindow.webContents.on('dom-ready', () => mainWindow?.webContents.send('kermanych:boot-status', bootStatus));
  routeLinksToDefaultBrowser(mainWindow, (url) => shell.openExternal(url));
  browsers.attach(mainWindow);
  attachUpdaterWindow(mainWindow);
  // Decision 4 of the scheduled-tasks spec: hide rather than close while a scheduled task is
  // enabled, unless the app is really quitting. A full-screen window leaves its own Space first,
  // or macOS would keep an empty black Space behind.
  mainWindow.on('close', (e) => {
    const win = mainWindow;
    if (!win || quitting || !scheduleTray.keepsRunning) return;
    e.preventDefault();
    if (win.isFullScreen()) {
      win.once('leave-full-screen', () => win.hide());
      win.setFullScreen(false);
    } else {
      win.hide();
    }
  });

  // The voice conversation's microphone (docs/specs/2026-11-02-voice-conversation.md): audio only,
  // and only for this window — not a hidden helper window of the same session. Every other
  // permission keeps Electron's default grant, which is what the window had before this handler.
  // The session browser's pages live in their own partitions with their own handler.
  const ownContents = mainWindow.webContents;
  ownContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') return callback(true);
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
    callback(contents === ownContents && types.length > 0 && types.every((t) => t === 'audio'));
  });

  if (process.env.DEV) {
    // Vite serves optimized deps as `immutable` under a `?v=<browserHash>` query that does NOT
    // change when a linked workspace dep (@kermanych/core) is rebuilt with new content. Electron's
    // persistent Chromium cache then serves a stale dep across restarts — a fresh core export (e.g.
    // buildChatBlocks) reads as `undefined` and the panel throws on open. Drop the HTTP cache each
    // dev launch so the renderer always fetches the freshly-optimized modules.
    await mainWindow.webContents.session.clearCache();
    await mainWindow.loadURL(process.env.APP_URL);
  } else {
    await mainWindow.loadFile('index.html');
  }

  if (process.env.DEBUGGING) {
    // if on DEV or Production with debug enabled
    mainWindow.webContents.openDevTools();
  } else {
    // we're on production; no access to devtools pls
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow?.webContents.closeDevTools();
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
}

// macOS's own microphone permission for the voice conversation. Asked on first use (the system
// prompt reads NSMicrophoneUsageDescription, quasar.config.ts); once refused, only System Settings
// can give it back, and the renderer says so. Elsewhere the browser's own prompt is the only one.
ipcMain.handle('kermanych:mic-access', async () => {
  if (process.platform !== 'darwin') return true;
  const status = systemPreferences.getMediaAccessStatus('microphone');
  if (status === 'granted') return true;
  if (status === 'not-determined') return systemPreferences.askForMediaAccess('microphone');
  return false;
});

// Back on screen from wherever the window was left: a click on the Dock icon (`activate`) and a
// click on a pop-up notification (`kermanych:focus`). A minimised window is restored first:
// Electron answers macOS's «reopen» with `hasVisibleWindows`, so while the only window was
// minimised a Dock click did nothing (docs/specs/2026-11-01-dock-attention.md, decision 6).
// `activate` also fires at launch, before the splash has painted, hence `windowShown`.
function bringBack(): void {
  if (!mainWindow || !windowShown) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
ipcMain.on('kermanych:focus', bringBack);
app.on('activate', bringBack);

// «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md): the trigger fires while
// another app is in front, so the window takes the focus from it before it comes back.
const screenCapture = new ScreenCapture({
  file: path.join(app.getPath('userData'), 'screen-capture.json'),
  window: () => mainWindow,
  show: () => {
    if (process.platform === 'darwin') app.focus({ steal: true });
    bringBack();
  },
});

// The Dock icon (docs/specs/2026-11-01-dock-attention.md): the renderer counts the agents whose
// turn it is and spots the moment another one's turn comes; main only draws. Unlike a pop-up, the
// badge and the bounce need no signed app (probed on Electron 43 / macOS 27). 0 hides the badge.
ipcMain.on('kermanych:dock:badge', (_event, count: unknown) => {
  app.setBadgeCount(typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 0);
});
// One `informational` bounce: about a second, and only while Kermanych is not the active app
// (`bounce` returns -1 then). The previous request is cancelled first, so a burst of events reads
// as one bounce and at most one request waits for the operator to come back.
let bounceRequest = -1;
ipcMain.on('kermanych:dock:bounce', () => {
  if (!app.dock) return;
  if (bounceRequest >= 0) app.dock.cancelBounce(bounceRequest);
  bounceRequest = app.dock.bounce('informational');
});

// Whether macOS refuses this app's pop-up notifications, for «Налаштування → Сповіщення». Since
// Electron 42 they go through UNNotification, which posts only for an app signed by an Apple team:
// the dev `Electron.app` (linker-signed), the `identity: null` dmg and an ad-hoc re-sign are all
// refused (probed on macOS 27). Read once per launch from the signature of the running executable;
// `codesign` prints it to stderr and exits non-zero for unsigned code.
function readNotificationsBlocked(): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  if (process.platform !== 'darwin') resolve(false);
  else {
    execFile('/usr/bin/codesign', ['--display', '--verbose=2', process.execPath], (err, _stdout, stderr) => {
      resolve(err !== null || !/^TeamIdentifier=(?!not set$)\S+$/m.test(stderr));
    });
  }
  return promise;
}
let notificationsBlocked: Promise<boolean> | undefined;
ipcMain.handle('kermanych:notifications-blocked', () => (notificationsBlocked ??= readNotificationsBlocked()));

// The renderer builds the authorize URL (the PKCE verifier must stay in its own
// storage) and we run the round trip: open the system browser, catch the
// loopback redirect, hand back the code. First invoke/handle pair in the app.
ipcMain.handle('kermanych:oauth', async (_event, authorizeUrl: string) => {
  return await startLoopbackOAuth(authorizeUrl, (url) => shell.openExternal(url), uiLocale);
});

// A register export's PDF. The bytes go back to the renderer, which saves them through the
// same download path as the Excel export, so both formats end in the same Save dialog.
ipcMain.handle('kermanych:print-pdf', async (_event, html: string) => await htmlToPdf(html));

void app.whenReady().then(async () => {
  try {
    if (process.platform === 'darwin' && process.env.DEV) {
      // Dev launches the stock Electron.app from node_modules, whose Dock icon is
      // Electron's default atom. Our bundle icon (src-electron/icons/icon.icns) only
      // applies to packaged builds, and BrowserWindow.icon is ignored on macOS — so
      // set the Dock icon explicitly in dev, resolving the PNG from the source tree
      // (Quasar does not copy icons/ next to the compiled main).
      const devIcon = nativeImage.createFromPath(
        path.resolve(currentDir, '../../src-electron/icons/icon.png'),
      );
      if (!devIcon.isEmpty()) app.dock?.setIcon(devIcon);
    }
    // bootstrap() listens on 127.0.0.1:<port> and serves under /api, so the api base is known
    // before it finishes and the window need not wait for it.
    const port = await freePort(4317);
    // Before the window: the settings page asks for its state as soon as it mounts.
    screenCapture.start();
    // A restart into an update must get past the background-mode close guard: Electron closes
    // the windows BEFORE it emits `before-quit` when quitAndInstall() starts the quit.
    startUpdater({ beforeInstall: () => { quitting = true; } });
    await Promise.all([startBackend(port), createWindow(`http://127.0.0.1:${port}/api`)]);
  } catch (err) {
    // The stack goes to the log only (app-log): the window names its first line.
    console.error('[kermanych] the app did not start:', err);
    // A capture has no window to land in, and nothing else here may hold the desktop.
    screenCapture.stop();
    // The new window first: with none left, `window-all-closed` would quit the app.
    await showStartFailure({
      error: err,
      locale: uiLocale(),
      background: windowBackground,
      preloadDir: path.resolve(currentDir, process.env.QUASAR_ELECTRON_PRELOAD_FOLDER),
      log: appLog,
    }).catch((e: unknown) => {
      console.error('[kermanych] the start-failure window did not open:', e);
      app.quit();
    });
    const splash = mainWindow;
    mainWindow = undefined;
    splash?.destroy();
  }
});

// With background mode on (decision 4 of the scheduled-tasks spec) the window is hidden, not
// closed, so this fires only when it is off or the app is quitting.
app.on('window-all-closed', () => {
  if (quitting || !scheduleTray.keepsRunning) app.quit();
});

// The global shortcut and the input hook are the app's hold on the whole desktop: let go of both.
app.on('will-quit', () => screenCapture.stop());

app.on('before-quit', (e) => {
  quitting = true;
  scheduleTray.destroy();
  // A half-finished OAuth round trip would otherwise keep an HTTP handle open
  // and stop the app from quitting.
  closeLoopback();
  if (nest) {
    e.preventDefault();
    const closing = nest;
    nest = undefined;
    // nest.close() runs each module's onModuleDestroy: SupervisorService and the chat pools wait
    // for their omp children to stop, PreviewService for its preview groups, DeviceService for the
    // devices. finally() guarantees quit even if a stop rejects, and the cap guarantees it even if
    // one hangs (an emulator's shutdown alone can take over a minute): the quit then goes ahead,
    // and whatever was still running is in the child ledger for the next start to stop.
    const cap = Promise.withResolvers<void>();
    setTimeout(cap.resolve, QUIT_TIMEOUT_MS);
    void Promise.race([closing.close(), cap.promise]).finally(() => app.quit());
  }
});
