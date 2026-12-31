// What the updater's state becomes after each thing that can happen to it (docs/specs/2026-12-31-
// update-check-and-errors.md). Pure: updater.ts turns electron-updater's events and rejections into
// these, and publishes the result to the renderer.

export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'not-available'; at: string }
  | { type: 'available'; version: string }
  | { type: 'downloaded'; version: string }
  | { type: 'check-failed'; message: string }
  // `staged`: the system already holds the update downloaded before, so it still installs.
  | { type: 'download-failed'; message: string; staged: boolean };

export function nextUpdateState(state: KermanychUpdateState, event: UpdateEvent): KermanychUpdateState {
  // The hourly check goes on while an update downloads or waits for a restart. Neither its start
  // nor its failure says anything about that update.
  const held = state.phase === 'downloading' || state.phase === 'ready';
  switch (event.type) {
    case 'checking':
      return held ? state : { phase: 'checking' };
    case 'not-available':
      return held ? state : { phase: 'current', checkedAt: event.at };
    case 'available':
      // A running download is not replaced: electron-updater finishes it first and takes the newer
      // version at the next check. A finished one gives way only to another version.
      if (state.phase === 'downloading') return state;
      if (state.phase === 'ready' && state.version === event.version) return state;
      return { phase: 'downloading', version: event.version };
    case 'downloaded':
      return { phase: 'ready', version: event.version };
    case 'check-failed':
      return held ? state : { phase: 'error', step: 'check', message: event.message };
    case 'download-failed':
      if (event.staged && state.phase === 'ready') return state;
      return { phase: 'error', step: 'download', message: event.message };
  }
}

const MAX_MESSAGE_CHARS = 160;

// The line the user sees. electron-updater puts response headers, the feed's XML and whole stacks
// into `message`, always after the first line; the log keeps all of it. Squirrel names files by
// their full path or `file://` URL, which alone would fill the line: only the name stays.
export function shortUpdateError(err: unknown): string {
  const text = err instanceof Error ? err.message || err.name : String(err);
  const line = (text.trim().split('\n', 1)[0] ?? '')
    .trim()
    .replace(/(^|[\s"'(])(?:file:\/\/)?\/\S*\/([^/\s]+)\/?/g, '$1$2')
    .replace(/[:,]$/, '');
  return line.length > MAX_MESSAGE_CHARS ? `${line.slice(0, MAX_MESSAGE_CHARS - 1)}…` : line;
}
