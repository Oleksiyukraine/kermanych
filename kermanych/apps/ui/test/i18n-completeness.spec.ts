import { describe, it, expect } from 'vitest';
import { NOTICE_CODES, API_ERROR_CODES, FEATURE_TIPS, MANAGEMENT_REJECTION_CODES, SETUP_ITEMS, STE_RULES } from '@kermanych/core';
import { SCHEDULE_RUN_REASONS } from '../src/lib/schedules';
import { SIGN_IN_QUOTES } from '../src/lib/sign-in-loader';
import { uk } from '../src/i18n/uk';
import { en } from '../src/i18n/en';

function keys(o: unknown, prefix = ''): string[] {
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
      keys(v, prefix ? `${prefix}.${k}` : k));
  }
  return [prefix];
}

describe('i18n completeness', () => {
  it('en has exactly the uk key set', () => {
    expect(keys(en).sort()).toEqual(keys(uk).sort());
  });

  // With English active no Ukrainian may reach the screen, so no en message may hold Cyrillic.
  // `en` embeds agent-about.ts (agents.about), so this walk covers it too.
  const EN_CYRILLIC_ALLOWED: ReadonlySet<string> = new Set([
    // Endonyms on purpose go here, by key path. None today: the language toggle's own names are
    // literals in KLangToggle.vue, and common.nav.langUk is the English word "Ukrainian".
  ]);
  function messages(o: unknown, prefix = ''): [string, string][] {
    if (typeof o === 'string') return [[prefix, o]];
    if (Array.isArray(o)) return o.flatMap((v, i) => messages(v, `${prefix}[${i}]`));
    if (o && typeof o === 'object') {
      return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
        messages(v, prefix ? `${prefix}.${k}` : k));
    }
    return [];
  }

  it('no en message contains Cyrillic', () => {
    const cyrillic = /[\u0400-\u04FF]/;
    const leaks = messages(en)
      .filter(([path, text]) => cyrillic.test(text) && !EN_CYRILLIC_ALLOWED.has(path))
      .map(([path]) => path);
    expect(leaks).toEqual([]);
  });

  // The guarantee core's i18n-codes.ts documents ("extend by adding a member here AND its
  // uk/en message — the completeness test in the message catalogs fails otherwise") was not
  // actually enforced anywhere: the check above only compares the two locales to EACH OTHER,
  // so a code added to the union with no message in either locale passed silently and rendered
  // as its own raw fallback prose forever. These pin the promise to the catalogs.
  const catalogue = (locale: typeof uk, group: 'notices' | 'errors' | 'rejections'): Set<string> =>
    new Set(Object.keys((locale as unknown as Record<string, Record<string, unknown>>)[group] ?? {}));

  it.each([
    ['notices', NOTICE_CODES, 'notices'] as const,
    ['errors', API_ERROR_CODES, 'errors'] as const,
    ['rejections', MANAGEMENT_REJECTION_CODES, 'rejections'] as const,
  ])('every %s code has a message in both locales', (_label, codes, group) => {
    const missingUk = codes.filter((c) => !catalogue(uk, group).has(c));
    const missingEn = codes.filter((c) => !catalogue(en, group).has(c));
    expect({ missingUk, missingEn }).toEqual({ missingUk: [], missingEn: [] });
  });

  // A skipped or failed scheduled run is worded by its reason (lib/schedules.ts reasonText); a
  // reason without a message would put its raw key in «Центр сповіщень».
  it.each([
    ['uk', uk],
    ['en', en],
  ] as const)('every scheduled-run reason has a sentence in %s', (_name, locale) => {
    expect(SCHEDULE_RUN_REASONS.filter((r) => !(r in locale.cuk.schedule.reason))).toEqual([]);
  });

  // The ASD-STE100 table on the settings page (components/settings/SteGuide.vue) renders core's
  // STE_RULES. A rule, or a level softened in the matrix, with no label here would put its raw
  // i18n key on screen.
  it.each([
    ['uk', uk],
    ['en', en],
  ] as const)('every STE rule and softened cell has a label in %s', (_name, locale) => {
    const { rules, soft } = locale.settings.language.ste;
    const missing = STE_RULES.flatMap((rule) => [
      ...(rule.id in rules ? [] : [`rules.${rule.id}`]),
      ...(Object.values(rule.at).some((cell) => typeof cell === 'object') && !(rule.id in soft) ? [`soft.${rule.id}`] : []),
    ]);
    expect(missing).toEqual([]);
  });

  // The sign-in loader (components/auth/AuthLoader.vue) picks an id from SIGN_IN_QUOTES at
  // random: an id without its quote would put a raw key under the word for some sign-ins only,
  // and a quote whose id is not listed would never show.
  it.each([
    ['uk', uk],
    ['en', en],
  ] as const)('the sign-in quotes in %s are exactly SIGN_IN_QUOTES', (_name, locale) => {
    expect(Object.keys(locale.common.login.quotes).sort()).toEqual([...SIGN_IN_QUOTES].sort());
  });

  // «Поради»: every item of core's setup list is worded in full, so a new one cannot reach the card,
  // the list or ЦУК's context as a raw key.
  it.each([['uk', uk], ['en', en]] as const)('%s words every setup item', (_l, locale) => {
    const items: Record<string, Record<string, string>> = locale.cuk.setup.items;
    expect(Object.keys(items).sort()).toEqual(SETUP_ITEMS.map((i) => i.key).sort());
    for (const words of Object.values(items)) expect(Object.keys(words).sort()).toEqual(['action', 'done', 'label', 'lacks', 'why']);
  });

  // …and every feature tip: one with a reason says its number in each plural form, an introduction has none.
  it.each([['uk', uk, 3], ['en', en, 2]] as const)('%s words every feature tip', (_l, locale, forms) => {
    const tips: Record<string, { signal?: string; text: string }> = locale.cuk.advice.tips;
    expect(Object.keys(tips).sort()).toEqual(FEATURE_TIPS.map((x) => x.code).sort());
    for (const { code, kind } of FEATURE_TIPS) {
      const { signal, text } = tips[code]!;
      expect(text).toBeTruthy();
      expect(signal?.split(' | ').filter((form) => form.includes('{n}')).length).toBe(kind === 'reason' ? forms : undefined);
    }
  });
});
