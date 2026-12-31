// The app's log on disk (docs/specs/2026-12-31-app-log-diagnostics.md, decision 2):
// `kermanych.log`, then `kermanych.1.log` (newer) … `kermanych.4.log` (older). No Electron.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export const LOG_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_FILES = 5;

/** The last lines of `text`: at most `maxLines` of them and `maxBytes` of UTF-8. */
export function tailText(text: string, maxLines: number, maxBytes: number): string {
  const lines = text.trimEnd().split('\n').slice(-maxLines);
  let from = lines.length;
  // Each line but the last also costs its newline.
  let bytes = -1;
  while (from > 0) {
    bytes += Buffer.byteLength(lines[from - 1]!) + 1;
    if (bytes > maxBytes) break;
    from -= 1;
  }
  return lines.slice(from).join('\n');
}

// Synchronous on purpose: the line that explains a crash must be on disk before the process ends,
// and the app logs a few lines a minute. The file is opened by path for every record, so a folder
// the operator emptied, or a second copy of the app that rotated the files, costs no lines.
export class LogFile {
  constructor(
    readonly dir: string,
    private readonly maxBytes = LOG_MAX_BYTES,
    private readonly files = LOG_FILES,
  ) {}

  append(record: string): void {
    mkdirSync(this.dir, { recursive: true });
    const size = statSync(this.path(0), { throwIfNoEntry: false })?.size ?? 0;
    if (size > 0 && size + Buffer.byteLength(record) > this.maxBytes) this.rotate();
    appendFileSync(this.path(0), record, { mode: 0o600 });
  }

  tail(maxLines: number, maxBytes: number): string {
    // Right after a rotation the newest file holds a few lines only: the one before it adds the rest.
    return tailText(this.read(1) + this.read(0), maxLines, maxBytes);
  }

  private path(n: number): string {
    return path.join(this.dir, n === 0 ? 'kermanych.log' : `kermanych.${n}.log`);
  }

  private read(n: number): string {
    try {
      return readFileSync(this.path(n), 'utf8');
    } catch {
      return ''; // no such file yet
    }
  }

  // Each file moves one place back, over the oldest one.
  private rotate(): void {
    for (let n = this.files - 1; n > 0; n -= 1) {
      if (statSync(this.path(n - 1), { throwIfNoEntry: false })) renameSync(this.path(n - 1), this.path(n));
    }
  }
}
