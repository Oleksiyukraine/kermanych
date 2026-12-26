// apps/ui/src/lib/advice.ts
// How «Поради» words what the api found (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): one
// sentence for the card and its toast, one line per row of the setup list.
import type { SetupAdvice, SetupItem } from '@kermanych/core';

type T = (key: string, named?: Record<string, unknown>) => string;

export function setupAdviceText(t: T, advice: SetupAdvice, project: string): string {
  const { done, total, missing } = advice.params;
  return t('cuk.advice.setupText', { project, done, total, missing: missing.map((k) => t(`cuk.setup.items.${k}.lacks`)).join(', ') });
}

/** The row's second line: what was found, or what finishing it gives. */
export function setupItemLine(t: T, item: SetupItem): string {
  const words = `cuk.setup.items.${item.key}`;
  if (item.state === 'blocked') return t('cuk.setup.blocked');
  if (item.state === 'unknown') return t('cuk.setup.unknown');
  if (item.state === 'done') return item.note ?? t(`${words}.done`);
  if (item.reason === 'invalid') return t('cuk.setup.invalid', { error: item.note ?? '' });
  return t(item.reason === 'no_token' ? 'cuk.setup.noToken' : `${words}.why`);
}

export function setupItemAction(t: T, item: SetupItem): string {
  return t(item.reason === 'no_token' ? 'cuk.setup.addToken' : `cuk.setup.items.${item.key}.action`);
}
