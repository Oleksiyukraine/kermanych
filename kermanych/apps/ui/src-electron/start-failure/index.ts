// The window that replaces the app when it could not start
// (docs/specs/2026-12-31-first-run-diagnostics.md): why, in one line, and what to do next. Its own
// small window with its own page and preload, because the main window's page may be what failed.
import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import path from 'node:path';
import type { Locale } from '@kermanych/core';
import type { AppLog } from '../app-log';
import { failurePage, failureReason, failureTitle, type StartFailureAction } from './page';

export type StartFailureOptions = {
  error: unknown;
  locale: Locale;
  /** The canvas of the last theme used, `#rgb` or `#rrggbb`. */
  background: string;
  /** The folder Quasar compiles the preload scripts to. */
  preloadDir: string;
  log: AppLog;
};

/** Resolves once the window is on screen. Closing it quits the app. */
export async function showStartFailure({ error, locale, background, preloadDir, log }: StartFailureOptions): Promise<void> {
  const actions: Record<StartFailureAction, () => void | Promise<void>> = {
    copy: () => clipboard.writeText(log.tail()),
    open: () => log.open(),
    retry: () => {
      // An AppImage runs from a mount that goes away with this process: start the file itself.
      app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {});
      app.quit();
    },
    close: () => app.quit(),
  };
  ipcMain.handle('kermanych:start-failure', (_event, action: StartFailureAction) => actions[action]());

  const win = new BrowserWindow({
    title: failureTitle(locale),
    width: 720,
    height: 340,
    useContentSize: true,
    resizable: false,
    // The app's way back from the Dock (`bringBack`) knows the main window only.
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: background,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: path.join(preloadDir, 'start-failure-preload' + process.env.QUASAR_ELECTRON_PRELOAD_EXTENSION),
    },
  });
  win.setMenuBarVisibility(false);
  win.on('closed', () => app.quit());
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(failurePage({ locale, reason: failureReason(error), canvas: background }))}`);
  win.show();
}
