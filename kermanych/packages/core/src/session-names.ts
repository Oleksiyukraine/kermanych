// The names the api gives the sessions and cards it creates on its own — a research, a fork, a
// review, a tester run, a «Синергія», a scheduled run's card. They are stored once, worded in the
// UI language active at creation (RegistryService.getUiLocale), and never re-translated: an old
// row keeps the words it was born with. So anything that reads a generated name back (a default
// research title) must accept every locale's words, which is why the table lives in one place.
import type { Locale } from "./i18n-codes";

// The word each generated name starts with, per locale.
const WORDS = {
  uk: {
    research: "дослідження",
    fork: "гілка",
    review: "ревізія",
    tester: "тестування",
    scenario: "тест",
    exploration: "дослідження",
    synergy: "Синергія",
    schedule: "Розклад",
    explorationTask: "Дослідницьке тестування",
  },
  en: {
    research: "research",
    fork: "branch",
    review: "review",
    tester: "testing",
    scenario: "test",
    exploration: "exploration",
    synergy: "Synergy",
    schedule: "Schedule",
    explorationTask: "Exploratory testing",
  },
} as const satisfies Record<Locale, Record<string, string>>;

/** The kinds of session named `<word>: <subject>`. */
export type PrefixedSessionKind = "fork" | "review" | "tester" | "scenario" | "exploration";

/** A new research: `дослідження 3` / `research 3`. */
export function researchSessionName(locale: Locale, n: number): string {
  return `${WORDS[locale].research} ${n}`;
}

/** A session named after what it continues or checks: `гілка: X` / `branch: X`, `ревізія: X` / `review: X`, … */
export function prefixedSessionName(locale: Locale, kind: PrefixedSessionKind, subject: string): string {
  return `${WORDS[locale][kind]}: ${subject}`;
}

/** The task line of an exploratory testing run. */
export function explorationTaskName(locale: Locale): string {
  return WORDS[locale].explorationTask;
}

/** A «Синергія» with no topic: `Синергія: /page`, else `Синергія 17.12 14:05` (`day` already formatted). */
export function synergySessionName(locale: Locale, at: { page: string } | { day: string }): string {
  const w = WORDS[locale].synergy;
  return "page" in at ? `${w}: ${at.page}` : `${w} ${at.day}`;
}

/** A scheduled run's card title: `Розклад · <task> · <time>` / `Schedule · <task> · <time>`. */
export function scheduleRunTitle(locale: Locale, name: string, time: string): string {
  return `${WORDS[locale].schedule} · ${name} · ${time}`;
}

// `чат N`: the name research sessions had before they were renamed «Дослідження».
const DEFAULT_RESEARCH = new RegExp(`^(${[...new Set([...Object.values(WORDS).map((w) => w.research), "чат"])].join("|")}) \\d+$`);

/** Whether a research's name is the generated `дослідження N` / `research N` (or a legacy `чат N`), which says nothing. */
export function isDefaultResearchName(name: string): boolean {
  return DEFAULT_RESEARCH.test(name);
}
