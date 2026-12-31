import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { cleanRecord, createRedactor, MAX_RECORD_CHARS } from '../src-electron/app-log/redact';
import { LogFile, tailText } from '../src-electron/app-log/log-file';

// The desktop app's log (docs/specs/2026-12-31-app-log-diagnostics.md). Its tail may leave the
// machine with a feedback report, so what the masking misses is a leak.
const HOME = '/Users/ann-lee';
const redactor = (...secrets: string[]) => createRedactor(HOME, () => new Set(secrets));

describe('masking a log line', () => {
  // Built from parts, so that no secret scanner takes the test for a leak.
  const body = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl-_x'].join('.');
  it.each([
    ['ghp_', `ghp_${body}`],
    ['gho_', `gho_${body}`],
    ['github_pat_', `github_pat_${body}_${body}`],
    ['glpat-', `glpat-${body}`],
    ['xoxb-', ['xoxb', body].join('-')],
    ['xoxp-', ['xoxp', body].join('-')],
    ['sk-', `sk-${body}`],
    ['sk-ant-', `sk-ant-api03-${body}-${body}`],
    ['JWT', jwt],
  ])('replaces a %s token, also inside a URL or JSON', (_kind, token) => {
    const redact = redactor();
    expect(redact(`fatal: ${token}`)).toBe('fatal: [token]');
    expect(redact(`GET https://x.test/?t=${token}&a=1 {"k":"${token}"}`)).toBe('GET https://x.test/?t=[token]&a=1 {"k":"[token]"}');
  });

  it('replaces Bearer credentials, URL passwords and e-mail addresses', () => {
    const redact = redactor();
    expect(redact('authorization: bearer abc.DEF/123+x== end')).toBe('authorization: Bearer [token] end');
    expect(redact("unable to access 'https://bot:p4ss%21word@git.example.com/a.git/'")).toBe("unable to access 'https://bot:[secret]@git.example.com/a.git/'");
    expect(redact('invited ann.lee+x@mail.example.com, олена@приклад.укр')).toBe('invited [email], [email]');
  });

  it('replaces the values Kermanych knows in every form a line can carry them', () => {
    const url = 'p@ss/w0rd+1';
    const pem = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0\nqwertyuiopasdfghjklzxcvb\n-----END KEY-----';
    const redact = redactor('hunter2-long', 'hunter2-long-er', url, pem, '$(a.b)*[c]');
    expect(redact('a hunter2-long b hunter2-long-er c')).toBe('a [secret] b [secret] c');
    expect(redact(`${url} ${encodeURIComponent(url)}`)).toBe('[secret] [secret]');
    expect(redact('x $(a.b)*[c] y')).toBe('x [secret] y');
    expect(redact(`key ${pem}!`)).toBe('key [secret]!');
    for (const printed of [JSON.stringify({ pem }), inspect({ pem })]) {
      expect(redact(printed)).not.toMatch(/MIIEvQ|qwertyuiop/);
    }
  });

  it('sees a value learned after the redactor was made', () => {
    const known = new Set<string>();
    const redact = createRedactor(HOME, () => known);
    expect(redact('late-secret')).toBe('late-secret');
    known.add('late-secret');
    expect(redact('late-secret')).toBe('[secret]');
  });

  it('writes the home folder as ~, and only that folder', () => {
    expect(redactor()(`${HOME}/a file://${HOME}/b ${HOME} ${HOME}-old/c /Users/ann`)).toBe('~/a file://~/b ~ /Users/ann-lee-old/c /Users/ann');
    expect(createRedactor('/Users/Їжак', () => new Set())(`at file://${encodeURI('/Users/Їжак')}/x.js`)).toBe('at file://~/x.js');
  });

  it('leaves ordinary log text alone', () => {
    const line = '[supervisor] task-status-bar: core@1.2.3 http://127.0.0.1:4317/api at node_modules/.pnpm/@nestjs+core@10.4.22_rxjs@7.8.2/x.js:1:2';
    expect(redactor()(line)).toBe(line);
  });
});

describe('one record', () => {
  it('drops colours and control characters and cuts a long text', () => {
    expect(cleanRecord('\u001b[32m[Nest]\u001b[39m a\u0000b\r\n  at x\n', redactor())).toBe('[Nest] ab\n  at x');
    const long = cleanRecord('x'.repeat(5_000_000), redactor());
    expect(long.length).toBeLessThan(MAX_RECORD_CHARS + 20);
    expect(long.endsWith('… [cut]')).toBe(true);
  });

  it('never shows a part of a secret that a cut runs through', () => {
    const secret = 'S3cr3t-'.repeat(40);
    // Masking shrinks the text before the cut, which pulls the half at the limit into view.
    for (const total of [MAX_RECORD_CHARS, 64 * 1024]) {
      const raw = `${`${secret} `.repeat(Math.ceil(total / (secret.length + 1)))}${secret.slice(0, 100)}`;
      expect(cleanRecord(raw, redactor(secret)).slice(0, MAX_RECORD_CHARS)).not.toContain('S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-S3cr3t-');
    }
  });
});

describe('the log files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmq-app-log-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const contents = () => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(path.join(dir, f), 'utf8')]));

  it('moves a full file back and keeps the newest five', () => {
    const log = new LogFile(dir, 10);
    for (let i = 1; i <= 7; i += 1) log.append(`rec ${i}...\n`);
    expect(contents()).toEqual({
      'kermanych.log': 'rec 7...\n',
      'kermanych.1.log': 'rec 6...\n',
      'kermanych.2.log': 'rec 5...\n',
      'kermanych.3.log': 'rec 4...\n',
      'kermanych.4.log': 'rec 3...\n',
    });
  });

  it('fills a file up to its limit in bytes and goes on after a restart', () => {
    new LogFile(dir, 10).append('її\n'); // 5 bytes
    new LogFile(dir, 10).append('abcd\n'); // exactly 10
    new LogFile(dir, 10).append('x\n');
    expect(contents()).toEqual({ 'kermanych.1.log': 'її\nabcd\n', 'kermanych.log': 'x\n' });
  });

  it('survives its folder being deleted while the app runs', () => {
    const log = new LogFile(path.join(dir, 'logs'));
    log.append('a\n');
    rmSync(path.join(dir, 'logs'), { recursive: true });
    log.append('b\n');
    expect(log.tail(10, 100)).toBe('b');
  });

  it('reads the tail across a rotation', () => {
    const log = new LogFile(dir, 10);
    expect(log.tail(3, 100)).toBe('');
    for (const r of ['one\n', 'two\n', 'three\n', '4\n']) log.append(r);
    expect(log.tail(3, 100)).toBe('two\nthree\n4');
  });

  it('bounds the tail by lines and by bytes, never splitting a line', () => {
    expect(tailText('a\nb\nc\n', 2, 100)).toBe('b\nc');
    expect(tailText('їїї\nab\ncd\n', 10, 5)).toBe('ab\ncd');
    expect(tailText('їїї\nab\ncd\n', 10, 12)).toBe('їїї\nab\ncd');
    expect(tailText('їїї\nab\ncd\n', 10, 11)).toBe('ab\ncd');
    const big = tailText(`${'x'.repeat(199)}\n`.repeat(1000), 200, 32 * 1024);
    expect(Buffer.byteLength(big)).toBeLessThanOrEqual(32 * 1024);
    expect(big.split('\n')).toHaveLength(163);
  });
});
