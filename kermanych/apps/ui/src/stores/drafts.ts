// The live copy of the signed-in account's drafts (lib/drafts.ts) and the composable that binds a
// form to one of them.
import { defineStore } from 'pinia';
import { ref, watch, type Ref } from 'vue';
import { readDrafts, sameFields, writeDrafts, type DraftFields, type StoredDraft } from '../lib/drafts';
import { useAuth } from './auth';

// Writes are debounced: every keystroke would otherwise stringify every draft of the last month
// and write localStorage synchronously on the input's own task. The pending write is flushed
// when the page goes away (reload, quit), so a restart still finds the last keystroke.
const SAVE_DELAY_MS = 300;

const useDraftStore = defineStore('drafts', () => {
  const auth = useAuth();
  // Whose drafts these are: the pending write of an account that just left goes under its own key.
  let owner = auth.user?.id;
  const drafts = ref<Record<string, StoredDraft>>(readDrafts(owner));
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  }

  function flush(): void {
    if (saveTimer === undefined) return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    writeDrafts(owner, drafts.value);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
  }

  watch(
    () => auth.user?.id,
    (id) => {
      flush();
      owner = id;
      drafts.value = readDrafts(id);
    },
    // No gap in which a keystroke could still be filed under the next account.
    { flush: 'sync' },
  );

  return { drafts, save };
});

/** Reactive: the target has unsent text — the ✎ mark on an agent's row reads it. */
export function hasDraft(key: string): boolean {
  return key in useDraftStore().drafts;
}

/**
 * Binds a form's text refs to a draft slot. `bind(key, base)` is called when the form opens on a
 * target, with `base` the text it opens with (omitted: the refs as they are now). The refs are set
 * to the target's stored draft, or to `base` when there is none — so a composer switched to
 * another agent never carries the previous agent's text over. From then on every edit is stored
 * under the key, and an edit back to `base` (sent, saved, erased) removes the draft. `bind(null)`
 * unbinds; `discard()` drops the draft and unbinds — after a save, whose later resets must not be
 * written back.
 *
 * Pass the text a form opens with as `base` rather than assigning the refs before bind(): the
 * refs are still bound to the previous target then, and the assignment would be stored as that
 * target's draft. A form that must fill them in steps (an async prefill) calls bind(null) first.
 *
 * A draft for a card is only restored over the text it was typed against: when the card itself
 * changed since (a teammate's edit), restoring would silently overwrite their text on the next
 * save, so the stale draft is dropped and the form opens on the card as it is now.
 */
export function useDraft(fields: Record<string, Ref<string>>): {
  bind: (key: string | null, base?: DraftFields) => void;
  discard: () => void;
} {
  const store = useDraftStore();
  let key: string | null = null;
  let base: DraftFields = {};

  function current(): DraftFields {
    const out: DraftFields = {};
    for (const [name, r] of Object.entries(fields)) out[name] = r.value;
    return out;
  }

  function bind(next: string | null, opened?: DraftFields): void {
    // Unbound while the refs are rewritten, so the watcher below stores none of it.
    key = null;
    base = opened ?? current();
    let apply = base;
    const stored = next ? store.drafts[next] : undefined;
    if (next && stored) {
      if (sameFields(stored.base, base)) {
        apply = stored.fields;
      } else {
        delete store.drafts[next];
        store.save();
      }
    }
    for (const [name, r] of Object.entries(fields)) {
      const v = apply[name];
      if (v !== undefined) r.value = v;
    }
    key = next;
  }

  function discard(): void {
    if (key && key in store.drafts) {
      delete store.drafts[key];
      store.save();
    }
    key = null;
  }

  // `flush: 'sync'`: a write lands under the key that was bound when it was typed — a deferred
  // watcher would run after the next bind() and file one target's text under another's key.
  watch(
    () => current(),
    (now) => {
      if (!key) return;
      if (sameFields(now, base)) {
        if (!(key in store.drafts)) return;
        delete store.drafts[key];
      } else {
        store.drafts[key] = { fields: now, base, at: Date.now() };
      }
      store.save();
    },
    { flush: 'sync' },
  );

  // Another account's drafts are in place: the form shows that account's text for the same target,
  // or what it opened with — never the words of the one that left.
  watch(
    () => store.drafts,
    () => bind(key, base),
    { flush: 'sync' },
  );

  return { bind, discard };
}
