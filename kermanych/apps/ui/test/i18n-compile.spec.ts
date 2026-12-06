// @vitest-environment happy-dom
// boot/i18n.ts reads the stored locale from `localStorage` when it creates the instance, so
// this spec runs under a DOM environment that provides Web Storage.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { i18n } from '../src/boot/i18n';

// vue-i18n compiles a message on its first `t()` and reports a syntax error only on the
// console («Message compilation error: …»). A bare `@` opens a linked message, so a literal
// one must be written `{'@'}`.
afterEach(() => vi.restoreAllMocks());

describe('i18n literal @', () => {
  it.each([
    ['uk', '@oleksii-motornyi · вийти'],
    ['en', '@oleksii-motornyi · sign out'],
  ] as const)('the kit gallery account tile hint compiles and reads literally in %s', (locale, text) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    i18n.global.locale.value = locale;
    expect(i18n.global.t('kit.gallery.userTitle')).toBe(text);
    expect(error.mock.calls.map((args) => String(args[0]))).toEqual([]);
  });
});
