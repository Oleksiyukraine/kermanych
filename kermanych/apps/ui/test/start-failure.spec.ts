import { describe, expect, it } from 'vitest';
import { failurePage, failureReason } from '../src-electron/start-failure/page';

// The window shown when the app could not start (docs/specs/2026-12-31-first-run-diagnostics.md).
describe('the reason of a failed start', () => {
  it('is the first line that says something, never the stack', () => {
    const err = new Error("\nThe module 'better_sqlite3.node'\nwas compiled against a different Node.js version");
    expect(failureReason(err)).toBe("The module 'better_sqlite3.node'");
  });

  it.each([
    ['an error without a message', new TypeError(), 'TypeError'],
    ['a thrown string', 'port is taken\nmore', 'port is taken'],
  ])('is there for %s', (_name, thrown, reason) => {
    expect(failureReason(thrown)).toBe(reason);
  });

  it('is cut when it is a wall of text', () => {
    expect(failureReason(new Error('x'.repeat(5_000))).length).toBeLessThan(400);
  });
});

describe('the start-failure page', () => {
  it('shows the reason as text, whatever it holds', () => {
    const html = failurePage({ locale: 'en', reason: '<img src=x onerror="alert(1)"> & more', canvas: '#050505' });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; more');
  });

  it.each([
    ['uk', ['Керманич не запустився', 'Скопіювати журнал', 'Відкрити теку журналів', 'Спробувати ще раз', 'Закрити']],
    ['en', ['Kermanych did not start', 'Copy the log', 'Open the log folder', 'Try again', 'Close']],
  ] as const)('speaks %s', (locale, words) => {
    const html = failurePage({ locale, reason: 'x', canvas: '#050505' });
    for (const word of words) expect(html).toContain(word);
    if (locale === 'en') expect(html).not.toMatch(/[\u0400-\u04FF]/);
  });

  it.each([
    ['#050505', 'dark'],
    ['#f6f6f7', 'light'],
    ['#fff', 'light'],
  ])('is readable on the canvas %s', (canvas, scheme) => {
    expect(failurePage({ locale: 'en', reason: 'x', canvas })).toContain(`color-scheme:${scheme}`);
  });
});
