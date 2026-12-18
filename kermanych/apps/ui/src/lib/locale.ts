import { ref, watch, type Ref } from 'vue';
import { revealSwap } from './reveal';

// The UI language. Like the theme (see lib/theme.ts) it is a device-local
// preference, not an account setting: the operator picks the language of the
// screen in front of them, and it is remembered in localStorage — never in
// Supabase. `uk` is the source of truth and the fallback, so an unknown or
// missing stored value resolves to it.

export type Locale = 'uk' | 'en';
const KEY = 'kermanych.locale';
const LOCALES: readonly Locale[] = ['uk', 'en'];

export function readLocale(): Locale {
  // Guarded for non-browser contexts (SSR, vitest's node env): boot/i18n reads this at
  // module load, and `uk` is the fallback anyway, so a missing localStorage is not an error.
  if (typeof localStorage === 'undefined') return 'uk';
  const v = localStorage.getItem(KEY);
  return (LOCALES as readonly string[]).includes(v ?? '') ? (v as Locale) : 'uk';
}
export function writeLocale(l: Locale): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(KEY, l);
}

/** Current locale. Assigning to it persists and applies (see `initLocale`). */
export const locale: Ref<Locale> = ref(readLocale());

/**
 * Switch the UI language under the same growing-circle wipe the theme uses
 * (see lib/reveal.ts): both are one-click, device-local screen preferences that
 * repaint the whole shell, so the language change earns the reveal for the same
 * reason the theme does. `origin` is the control that was pressed, so the circle
 * grows from under it; a `null` origin (keyboard, no rect) centres the wipe.
 */
export function toggleLocale(next: Locale, origin?: DOMRect | null): void {
  if (locale.value === next) return;
  revealSwap(origin, () => {
    locale.value = next;
  });
}

// initLocale needs exactly one capability from the vue-i18n instance: a global,
// writable locale it can push the current `locale` ref into. Typing that lone
// capability structurally keeps this module free of vue-i18n's resource
// generics — the concrete `createI18n` instance parameterises `Composer` with
// its full message schema, which no hand-written `I18n<…>` annotation here
// could restate without drifting out of sync.
type LocaleAwareI18n = { global: { locale: { value: string } } };

export function initLocale(i18n: LocaleAwareI18n): void {
  watch(
    locale,
    (l) => {
      writeLocale(l);
      i18n.global.locale.value = l;
      // index.html sets `lang` once at load; screen readers, hyphenation and the spell checker
      // follow it, so keep it on the language actually shown.
      document.documentElement.lang = l;
      // Desktop: main words its own text (the tray, the OAuth return page) in it. Absent in the
      // web build and in a stale preload.
      window.kermanych?.setLocale?.(l);
    },
    { immediate: true },
  );
}
