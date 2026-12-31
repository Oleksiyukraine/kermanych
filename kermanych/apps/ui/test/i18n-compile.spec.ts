// @vitest-environment happy-dom
// boot/i18n.ts reads the stored locale from `localStorage` when it creates the instance, so
// this spec runs under a DOM environment that provides Web Storage.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { toolInstall } from '@kermanych/core';
import { i18n } from '../src/boot/i18n';

// vue-i18n compiles a message on its first `t()` and reports a syntax error only on the
// console («Message compilation error: …»). A bare `@` opens a linked message, so a literal
// one must be written `{'@'}`.
afterEach(() => vi.restoreAllMocks());

// The command that installs omp has a `|`, which separates the plural forms of a message.
describe('i18n install command', () => {
  const { command, url } = toolInstall('omp');
  it.each(
    (['uk', 'en'] as const).flatMap((locale) =>
      ['errors.runtime_omp_binary_missing', 'notices.omp_binary_missing', 'common.omp.missing'].map((key) => [locale, key] as const),
    ),
  )('%s %s names the whole command and the page', (locale, key) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    i18n.global.locale.value = locale;
    const text = i18n.global.t(key);
    expect(text).toContain(command);
    expect(text).toContain(url);
    expect(text).not.toMatch(/[{}]/);
    expect(error).not.toHaveBeenCalled();
  });
});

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
