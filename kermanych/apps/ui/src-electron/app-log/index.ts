// The desktop app's log file (docs/specs/2026-12-31-app-log-diagnostics.md). The api runs in this
// process, so one writer covers it and the shell. `pnpm dev:api` alone keeps writing to stdout only.
import { app, ipcMain, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { inspect } from 'node:util';
import { LogFile, tailText } from './log-file';
import { cleanRecord, createRedactor } from './redact';

// What «Додати діагностику» sends at most. The table's check on `app_feedback.diagnostics` holds
// the same number of bytes (supabase/migrations/20261231090000_app_feedback_diagnostics.sql).
const DIAGNOSTICS_MAX_LINES = 200;
const DIAGNOSTICS_MAX_BYTES = 32 * 1024;

// Nest names every module and route it registers, hundreds of lines at each start: they would push
// what happened before a restart out of the diagnostics.
const NEST_BOOT = /^\[Nest\] .* LOG \[(?:InstanceLoader|RoutesResolver|RouterExplorer|WebSocketsController)\]/;

export type AppLog = {
  /** The last lines, masked: at most 200 lines and 32 KB. */
  tail: () => string;
  /** Opens the folder in Finder or the file manager; rejects with the system's reason. */
  open: () => Promise<void>;
};

/** `secrets`: the values to mask, asked for every record (the api learns them as sessions start). */
export function startAppLog(secrets: () => ReadonlySet<string>): AppLog {
  const file = new LogFile(app.getPath('logs'));
  const redact = createRedactor(homedir(), secrets);

  const write = (source: string, raw: string): void => {
    try {
      const text = cleanRecord(raw, redact);
      // Continuation lines are indented, so a record's first line is always the one with the time.
      if (text && !NEST_BOOT.test(text)) file.append(`${new Date().toISOString()} ${source} ${text.replace(/\n/g, '\n  ')}\n`);
    } catch {
      /* a full disk or a read-only folder must not take the app down, and there is nowhere to say it */
    }
  };

  // The streams rather than `console.*`: Nest's Logger writes to them directly, and so does Node's
  // warning about an unhandled rejection. Electron only warns about one as long as nobody listens
  // for `unhandledRejection`, so a listener here would change what happens.
  for (const [source, stream] of [['out', process.stdout], ['err', process.stderr]] as const) {
    const original = stream.write as (...args: unknown[]) => boolean;
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      write(source, typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return original.call(stream, chunk, ...rest);
    }) as typeof stream.write;
  }
  // The monitor only observes. A plain `uncaughtException` listener would replace Electron's own
  // error dialog, which it shows only while it is the sole listener.
  process.on('uncaughtExceptionMonitor', (err, origin) => write('fatal', `${origin}: ${inspect(err)}`));

  write('out', `Kermanych ${app.getVersion()} starts: ${process.platform} ${process.arch}, Electron ${process.versions.electron}`);

  const log: AppLog = {
    open: async () => {
      mkdirSync(file.dir, { recursive: true });
      const error = await shell.openPath(file.dir);
      if (error) throw new Error(error);
    },
    // Masked once more: a value the api learned after a line was written is known by now.
    tail: () => {
      const tail = redact(file.tail(DIAGNOSTICS_MAX_LINES, DIAGNOSTICS_MAX_BYTES));
      return tailText(tail, DIAGNOSTICS_MAX_LINES, DIAGNOSTICS_MAX_BYTES);
    },
  };
  ipcMain.handle('kermanych:logs:open', () => log.open());
  ipcMain.handle('kermanych:logs:tail', () => log.tail());
  return log;
}
