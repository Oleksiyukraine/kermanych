// @vitest-environment happy-dom
// locale.ts reads/writes the global `localStorage` directly (unlike theme.ts,
// which injects the store), so this spec runs under a DOM environment that
// provides Web Storage.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { initLocale, locale, readLocale, writeLocale } from '../src/lib/locale';

beforeEach(() => localStorage.clear());

describe('locale store', () => {
  it('defaults to uk when nothing is stored', () => {
    expect(readLocale()).toBe('uk');
  });
  it('round-trips a written locale through localStorage', () => {
    writeLocale('en');
    expect(readLocale()).toBe('en');
    expect(localStorage.getItem('kermanych.locale')).toBe('en');
  });
  it('falls back to uk for an unknown stored value', () => {
    localStorage.setItem('kermanych.locale', 'fr');
    expect(readLocale()).toBe('uk');
  });
});

describe('initLocale', () => {
  it('keeps <html lang> and the desktop main process on the shown language, from boot on', async () => {
    const setLocale = vi.fn();
    window.kermanych = { setLocale } as unknown as NonNullable<typeof window.kermanych>;
    const i18n = { global: { locale: { value: '' } } };
    locale.value = 'uk';
    initLocale(i18n);
    expect(document.documentElement.lang).toBe('uk');
    expect(setLocale).toHaveBeenLastCalledWith('uk');
    locale.value = 'en';
    await nextTick();
    expect(document.documentElement.lang).toBe('en');
    expect(i18n.global.locale.value).toBe('en');
    expect(setLocale).toHaveBeenLastCalledWith('en');
    delete window.kermanych;
  });
});
