// The «Копії даних» row of «Налаштування → Загальне» (docs/specs/2026-12-31-registry-backups.md):
// the api makes the copies, main tells the renderer when the newest one was made and opens their
// folder.
import { ipcMain, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import type { RegistryBackups } from '@kermanych/api';

/** `backups` resolves once the api runs; undefined for a temporary database, which has no copies. */
export function handleRegistryBackups(backups: () => Promise<RegistryBackups | undefined>): void {
  ipcMain.handle('kermanych:backups:state', async (): Promise<KermanychBackupsState | null> => {
    const own = await backups();
    return own ? { lastAt: own.lastAt()?.toISOString() ?? null } : null;
  });
  ipcMain.handle('kermanych:backups:open', async () => {
    const own = await backups();
    if (!own) return;
    // Not there yet when no copy could be made.
    mkdirSync(own.dir, { recursive: true, mode: 0o700 });
    const error = await shell.openPath(own.dir);
    if (error) throw new Error(error);
  });
}
