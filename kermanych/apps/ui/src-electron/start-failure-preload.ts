// The one thing the start-failure page may do (start-failure/page.ts): ask main for an action.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('startFailure', (action: string): Promise<void> => ipcRenderer.invoke('kermanych:start-failure', action));
