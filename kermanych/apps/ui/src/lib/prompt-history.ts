// apps/ui/src/lib/prompt-history.ts
// What the operator sent from a composer, newest first, for ↑ / ↓ and the Ctrl+R panel
// (docs/specs/2026-12-14-composer-history-and-word-completion.md, decisions 1-3). One list for
// every composer — agents, research, «Синергія», ЦУК, Менеджмент — the way omp keeps one prompt
// history for every terminal.
//
// Device-local, like the drafts (lib/drafts.ts): one localStorage entry, never Supabase. Every
// storage access is guarded; a refused storage only means the history lasts until the app restarts.
import { reactive } from 'vue';

const STORAGE_KEY = 'kermanych.promptHistory';
/** At most this many prompts are kept; the oldest goes first. */
export const HISTORY_LIMIT = 200;
/** A longer prompt (a pasted log) is not kept: a few of them would fill the storage. */
export const HISTORY_ENTRY_MAX = 8000;

function load(): string[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string' && s !== '').slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

const entries = reactive<string[]>(load());

function save(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // storage refused (quota, private mode): the history still holds in memory
  }
}

/** Reactive, newest first. */
export function promptHistory(): readonly string[] {
  return entries;
}

/** Records a sent prompt. Sent again, it moves to the top instead of repeating. */
export function rememberPrompt(text: string): void {
  const v = text.trim();
  if (!v || v.length > HISTORY_ENTRY_MAX) return;
  const at = entries.indexOf(v);
  if (at === 0) return;
  if (at > 0) entries.splice(at, 1);
  entries.unshift(v);
  if (entries.length > HISTORY_LIMIT) entries.splice(HISTORY_LIMIT);
  save();
}

/** The entries holding every word of `query`, case-insensitive, in history order. */
export function searchHistory(list: readonly string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...list];
  return list.filter((entry) => {
    const hay = entry.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * One ↑ (`older`) or ↓ (`newer`) step through `list`. `index` is the entry on screen, -1 for the
 * draft; `current` is the text on screen, skipped so a step always changes it; `stash` is the
 * draft that was there before browsing, which ↓ past the newest entry returns. Null: no step.
 */
export function historyStep(
  list: readonly string[],
  index: number,
  current: string,
  dir: 'older' | 'newer',
  stash: string,
): { index: number; text: string } | null {
  if (dir === 'older') {
    let i = index + 1;
    while (i < list.length && list[i] === current) i++;
    return i < list.length ? { index: i, text: list[i]! } : null;
  }
  if (index < 0) return null;
  let i = index - 1;
  while (i >= 0 && list[i] === current) i--;
  return i >= 0 ? { index: i, text: list[i]! } : { index: -1, text: stash };
}
