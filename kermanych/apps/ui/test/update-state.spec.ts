import { describe, expect, it } from 'vitest';
import { nextUpdateState, shortUpdateError, type UpdateEvent } from '../src-electron/update-state';

// docs/specs/2026-12-31-update-check-and-errors.md. What the user would notice going wrong: an error
// that never shows, an endless «шукаю оновлення», or a downloaded update that disappears because
// the next hourly check had no network.
const AT = '2026-12-31T10:00:00.000Z';
const idle: KermanychUpdateState = { phase: 'idle' };
const checking: KermanychUpdateState = { phase: 'checking' };
const current: KermanychUpdateState = { phase: 'current', checkedAt: '2026-12-31T09:00:00.000Z' };
const downloading: KermanychUpdateState = { phase: 'downloading', version: '1.9.0' };
const ready: KermanychUpdateState = { phase: 'ready', version: '1.9.0' };
const checkError: KermanychUpdateState = { phase: 'error', step: 'check', message: 'offline' };
const downloadError: KermanychUpdateState = { phase: 'error', step: 'download', message: 'reset' };

const start: UpdateEvent = { type: 'checking' };
const none: UpdateEvent = { type: 'not-available', at: AT };
const found = (version: string): UpdateEvent => ({ type: 'available', version });
const checkFailed: UpdateEvent = { type: 'check-failed', message: 'offline' };
const downloadFailed = (staged: boolean): UpdateEvent => ({ type: 'download-failed', message: 'reset', staged });

describe('the updater state', () => {
  it.each([
    ['idle', idle],
    ['current', current],
    ['a failed check', checkError],
    ['a failed download', downloadError],
  ])('a check from %s shows as running, then as its result', (_name, from) => {
    expect(nextUpdateState(from, start)).toEqual(checking);
    expect(nextUpdateState(checking, none)).toEqual({ phase: 'current', checkedAt: AT });
    expect(nextUpdateState(checking, checkFailed)).toEqual(checkError);
    expect(nextUpdateState(checking, found('1.9.0'))).toEqual(downloading);
  });

  it('a download ends ready or as a download error', () => {
    expect(nextUpdateState(downloading, { type: 'downloaded', version: '1.9.0' })).toEqual(ready);
    expect(nextUpdateState(downloading, downloadFailed(true))).toEqual(downloadError);
    expect(nextUpdateState(downloading, downloadFailed(false))).toEqual(downloadError);
  });

  it.each([
    ['running', downloading],
    ['finished', ready],
  ])('a background check never hides a %s download', (_name, held) => {
    for (const event of [start, none, checkFailed, found('1.9.0')]) expect(nextUpdateState(held, event)).toBe(held);
  });

  it('a newer version replaces a finished download, not a running one', () => {
    expect(nextUpdateState(ready, found('1.10.0'))).toEqual({ phase: 'downloading', version: '1.10.0' });
    expect(nextUpdateState(downloading, found('1.10.0'))).toBe(downloading);
  });

  it('a finished download survives a later failure only where the system has already staged it', () => {
    expect(nextUpdateState(ready, downloadFailed(true))).toBe(ready);
    expect(nextUpdateState(ready, downloadFailed(false))).toEqual(downloadError);
  });
});

describe('the error text', () => {
  it('drops headers, feed bodies and stacks after the first line', () => {
    expect(shortUpdateError(new Error('404 Not Found\n"method: GET url: https://x.test"\nHeaders: {\n  "server": "x"\n}'))).toBe('404 Not Found');
    expect(shortUpdateError(new Error('Cannot parse releases feed: Error: bad feed\n    at parse (/app/main.js:1:2),\nXML:\n<feed>'))).toBe(
      'Cannot parse releases feed: Error: bad feed',
    );
    expect(shortUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe('net::ERR_INTERNET_DISCONNECTED');
  });

  it("keeps the reason of Squirrel's refusal, not the path before it", () => {
    const refusal =
      'Code signature at URL file:///Users/ann/Library/Caches/com.kermanych.app.ShipIt/update.hHQtmU4/Kermanych.app/ did not pass validation: a sealed resource is missing or invalid';
    expect(shortUpdateError(new Error(refusal))).toBe(
      'Code signature at URL Kermanych.app did not pass validation: a sealed resource is missing or invalid',
    );
    expect(shortUpdateError(new Error("ENOSPC: no space left on device, open '/Users/ann/Library/Caches/kermanych/pending/temp-a.zip'"))).toBe(
      "ENOSPC: no space left on device, open 'temp-a.zip'",
    );
    // An address on the network is part of the reason.
    const offline = 'Cannot download "https://github.com/x/y/a.zip", status 404: Not Found';
    expect(shortUpdateError(new Error(offline))).toBe(offline);
  });

  it('is never empty for an error without a message, and never long', () => {
    expect(shortUpdateError(new TypeError(''))).toBe('TypeError');
    expect(shortUpdateError('plain text')).toBe('plain text');
    const long = shortUpdateError(new Error('x'.repeat(1000)));
    expect(long).toHaveLength(160);
    expect(long.endsWith('…')).toBe(true);
  });
});
