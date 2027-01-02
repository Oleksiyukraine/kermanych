// What the main window's preload asks main for before the page runs: the local api's address and the
// per-launch key that proves the app's ui to it (apps/api/src/auth/ui-proof.ts). It travels over IPC
// because a process's command line is readable by every user of the machine.
// No runtime import from `electron`, so the rule below runs in a unit test.

export type BootData = { apiBase: string; uiKey: string; packaged: boolean };

// The part of BrowserWindow the rule reads.
type WindowOf<Frame> = { isDestroyed(): boolean; webContents: { mainFrame: Frame } };

/** `data` for the top frame of the current main window, `null` for every other sender. */
export function bootDataFor<Frame extends object>(
  sender: Frame | null,
  mainWindow: WindowOf<Frame> | undefined,
  data: BootData | undefined,
): BootData | null {
  // A destroyed window throws on `webContents`, and a throw would leave `sendSync` without a reply.
  if (!sender || !data || !mainWindow || mainWindow.isDestroyed()) return null;
  return sender === mainWindow.webContents.mainFrame ? data : null;
}
