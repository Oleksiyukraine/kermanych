// apps/ui/src/lib/drafts.ts
// Unsent input, kept per target the way Slack keeps a draft per channel
// (docs/specs/2026-11-14-persist-input-drafts.md): an agent's composer, the «Нова задача» form of a
// project, a card being edited. What was typed survives switching to another agent, closing the
// form, leaving the screen and restarting the app, and comes back when the same target opens.
//
// Device-local, like the other screen state in lib/persisted.ts: one localStorage entry per account,
// never Supabase. Text only — an attached image is megabytes of base64, past what localStorage
// holds. Every storage access is guarded; a refused storage only means drafts last until the app
// restarts. The live copy and `useDraft` are in stores/drafts.ts.
import { accountKey } from './account-storage';

/** A form's text fields by name; a single composer is `{ text }`. */
export type DraftFields = Record<string, string>;

/**
 * `fields` is what was typed; `base` is what the form opened with (the card's own title and
 * description, or blanks) — a draft is only ever the difference between the two.
 */
export interface StoredDraft {
  fields: DraftFields;
  base: DraftFields;
  at: number;
}

const STORAGE_KEY = 'kermanych.drafts';
// An untouched draft is dropped after this long: the session or card it belonged to is most
// likely gone, and nothing else would ever clear it.
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function readDrafts(userId: string | undefined): Record<string, StoredDraft> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(accountKey(STORAGE_KEY, userId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const cutoff = Date.now() - MAX_AGE_MS;
    const out: Record<string, StoredDraft> = {};
    for (const [key, d] of Object.entries(parsed as Record<string, Partial<StoredDraft>>)) {
      if (!d || typeof d.at !== 'number' || d.at < cutoff) continue;
      if (!isFields(d.fields) || !isFields(d.base)) continue;
      out[key] = { fields: d.fields, base: d.base, at: d.at };
    }
    return out;
  } catch {
    return {};
  }
}

function isFields(v: unknown): v is DraftFields {
  return !!v && typeof v === 'object' && Object.values(v).every((s) => typeof s === 'string');
}

export function writeDrafts(userId: string | undefined, drafts: Record<string, StoredDraft>): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(accountKey(STORAGE_KEY, userId), JSON.stringify(drafts));
  } catch {
    // storage refused (quota, private mode): the draft still holds in memory
  }
}

export function sameFields(a: DraftFields, b: DraftFields): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  return true;
}

/** The draft key of an agent session's composer. */
export function sessionDraftKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/**
 * The draft key of a new card in a project — the task form's, whether it opened from «Агенти» or
 * «Дошка». A form opened under a workspace scope, with no repository picked yet, keys it by the workspace.
 */
export function newTaskDraftKey(projectId: string): string {
  return `task-new:${projectId}`;
}

/** The draft key of an existing card being edited. */
export function taskDraftKey(taskId: string): string {
  return `task:${taskId}`;
}
