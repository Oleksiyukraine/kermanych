// What a line of the app's log loses before it is written (docs/specs/2026-12-31-app-log-
// diagnostics.md, decision 3). Pure: no Electron, no file system.
import { stripVTControlCharacters } from 'node:util';

/** One record's length in the file, in characters: a long stack trace fits, a dumped payload does not. */
export const MAX_RECORD_CHARS = 8000;
// What the patterns get to scan of one record. A secret cut in half by this limit is no longer
// recognisable, so the last SEAM characters of a cut text are dropped after the masking.
const MAX_SCAN_CHARS = 64 * 1024;
const SEAM = 4096;
// A line of a multi-line secret (a PEM key) masked on its own: an inspected object prints such a
// value line by line. Shorter lines would hide ordinary words.
const MIN_SECRET_LINE = 16;

// Repetitions are bounded or cannot overlap, so a megabyte of base64 costs linear time.
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  // The password of a URL (`https://user:password@host`): git prints the remote it failed on.
  [/(:\/\/[^\s/:@]{0,256}:)[^\s/@]{1,1024}@/g, '$1[secret]@'],
  [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [token]'],
  [/eyJ[\w-]+\.[\w-]+(?:\.[\w-]*)*/g, '[token]'],
  [/github_pat_\w+/g, '[token]'],
  [/gh[pousr]_\w{8,}/g, '[token]'],
  [/glpat-[\w.-]+/g, '[token]'],
  [/xox[a-z]-[\w.-]+/g, '[token]'],
  [/(?<![A-Za-z0-9])sk-[\w-]{8,}/g, '[token]'],
  [/[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}/gu, '[email]'],
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The forms one secret value takes in a log line: as is, inside a URL, inside JSON or an inspected
// string, and line by line.
function forms(value: string): string[] {
  const lines = /[\r\n]/.test(value) ? value.split(/\r?\n/).filter((l) => l.length >= MIN_SECRET_LINE) : [];
  let url = value;
  try {
    url = encodeURIComponent(value);
  } catch {
    /* a lone surrogate: no URL can carry it */
  }
  return [value, url, JSON.stringify(value).slice(1, -1), ...lines];
}

/**
 * Masks the secrets Kermanych knows (`secrets`, asked on every call: sessions add to it), token-like
 * strings and e-mail addresses, and writes the home folder as `~`.
 */
export function createRedactor(home: string, secrets: () => ReadonlySet<string>): (text: string) => string {
  // The set only grows, so its size says whether the pattern is current.
  let compiled = 0;
  let known: RegExp | undefined;
  // A stack frame's `file://` URL carries the folder percent-encoded.
  const homes = [...new Set([home, encodeURI(home)])].filter((h) => h.length > 1).map(escapeRe);
  const homeRe = homes.length ? new RegExp(`(?:${homes.join('|')})(?![\\p{L}\\p{N}_-])`, 'gu') : undefined;

  return (text) => {
    const values = secrets();
    if (values.size !== compiled) {
      compiled = values.size;
      // The longest first: a value may contain another one.
      const all = [...new Set([...values].flatMap(forms))].sort((a, b) => b.length - a.length);
      known = new RegExp(all.map(escapeRe).join('|'), 'g');
    }
    let out = known ? text.replace(known, '[secret]') : text;
    for (const [re, mask] of PATTERNS) out = out.replace(re, mask);
    return homeRe ? out.replace(homeRe, '~') : out;
  };
}

/** One written chunk as the log keeps it: no colours or control characters, masked, then cut. */
export function cleanRecord(raw: string, redact: (text: string) => string): string {
  const cut = raw.length > MAX_SCAN_CHARS;
  // Postgres refuses a NUL in text, and a report may carry these lines.
  const plain = stripVTControlCharacters(cut ? raw.slice(0, MAX_SCAN_CHARS) : raw).replace(/[\0-\x08\x0b-\x1f\x7f]/g, '');
  const masked = redact(plain);
  const text = (cut ? masked.slice(0, -SEAM) : masked).trimEnd();
  return cut || text.length > MAX_RECORD_CHARS ? `${text.slice(0, MAX_RECORD_CHARS)}… [cut]` : text;
}
