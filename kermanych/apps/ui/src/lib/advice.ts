// apps/ui/src/lib/advice.ts
// How «Поради» words what the api found (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): one
// text for the card, its toast and ЦУК, one line per row of the setup list.
import type { Advice, SetupItem } from '@kermanych/core';

type Words = (key: string, named?: Record<string, unknown>) => string;
type T = (key: string, named: Record<string, unknown>, plural: number) => string;

/** A tip with a reason says it first, with its number; an introduction has only the second part. */
export function adviceText(t: Words & T, advice: Advice, project: string): string {
  if (advice.kind === 'feature') {
    const words = `cuk.advice.tips.${advice.code}`;
    const { n } = advice.params;
    return n === undefined ? t(`${words}.text`) : `${t(`${words}.signal`, { n, project }, n)} ${t(`${words}.text`)}`;
  }
  const { done, total, missing } = advice.params;
  return t('cuk.advice.setupText', { project, done, total, missing: missing.map((k) => t(`cuk.setup.items.${k}.lacks`)).join(', ') });
}

/** The row's second line: what was found, or what finishing it gives. */
export function setupItemLine(t: Words, item: SetupItem): string {
  const words = `cuk.setup.items.${item.key}`;
  if (item.state === 'blocked') return t('cuk.setup.blocked');
  if (item.state === 'unknown') return t('cuk.setup.unknown');
  if (item.state === 'done') return item.note ?? t(`${words}.done`);
  if (item.reason === 'invalid') return t('cuk.setup.invalid', { error: item.note ?? '' });
  if (item.reason === 'no_access') return t('cuk.setup.noAccess', { login: item.note ?? '' });
  return t(item.reason === 'no_token' ? 'cuk.setup.noToken' : `${words}.why`);
}

export function setupItemAction(t: Words, item: SetupItem): string {
  return t(item.reason === 'no_token' ? 'cuk.setup.addToken' : `cuk.setup.items.${item.key}.action`);
}
