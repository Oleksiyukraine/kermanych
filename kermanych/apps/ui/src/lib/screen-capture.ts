// apps/ui/src/lib/screen-capture.ts
// «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md) on the renderer's side: the
// shortcut as Settings records and shows it, and the screenshot's path as a native session's
// terminal receives it. Pure, so both are pinned by a spec.

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

// KeyboardEvent.code → Electron's key name. By code, not key: ⌥ and a Ukrainian layout change
// `key` («∂», «ф»), and the accelerator names the physical key.
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  const named: Record<string, string> = {
    Space: 'Space',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backquote: '`',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
  };
  return named[code] ?? null;
}

// The accelerator a key press records, or null while it is not one yet: a bare modifier (the
// operator is still holding them down), an unnamed key, or a plain key without a modifier —
// a global shortcut on «A» would take the letter from every app. F-keys may stand alone.
export function acceleratorFromKey(e: KeyLike, mac: boolean): string | null {
  const key = keyName(e.code);
  if (!key) return null;
  // ⌘ on a Mac is the same key as Ctrl elsewhere: stored as CommandOrControl, the shortcut reads
  // the same on both (the default, decision 4). Electron's own order, so a recorded ⌘⇧2 equals
  // the default.
  const mods = [
    (mac ? e.metaKey : e.ctrlKey) ? 'CommandOrControl' : null,
    mac && e.ctrlKey ? 'Control' : null,
    e.altKey ? 'Alt' : null,
    e.shiftKey ? 'Shift' : null,
    !mac && e.metaKey ? 'Super' : null,
  ].filter((m): m is string => m !== null);
  if (!mods.length && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join('+');
}

const MAC_SYMBOLS: Record<string, string> = {
  CommandOrControl: '⌘',
  CmdOrCtrl: '⌘',
  Command: '⌘',
  Cmd: '⌘',
  Control: '⌃',
  Ctrl: '⌃',
  Alt: '⌥',
  Option: '⌥',
  Shift: '⇧',
};
// The order macOS menus print modifiers in.
const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘'];

// How Settings and the keymap table show an accelerator: `⌘⇧2` on a Mac, `Ctrl+Shift+2` elsewhere.
export function acceleratorLabel(accel: string, mac: boolean): string {
  const parts = accel.split('+');
  const key = parts.pop() ?? '';
  if (mac) {
    const mods = parts.map((p) => MAC_SYMBOLS[p] ?? p).sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return [...mods, key].join('');
  }
  const words: Record<string, string> = { CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Control: 'Ctrl', Super: 'Super', Alt: 'Alt', Shift: 'Shift' };
  return [...parts.map((p) => words[p] ?? p), key].join('+');
}

// A native session gets the screenshot as its path typed at the prompt (decision 5), the way a
// file dropped on a terminal arrives: shell-special characters backslash-escaped, one space after
// so what the operator types next does not stick to it. A harness that reads image paths from the
// prompt (claude does) attaches the file.
export function terminalPath(path: string): string {
  return `${path.replace(/([^\w/.,:@%+=-])/g, '\\$1')} `;
}
