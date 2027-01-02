// The live list of what the signed-in account sent from the composers (lib/prompt-history.ts).
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { HISTORY_ENTRY_MAX, HISTORY_LIMIT, readHistory, writeHistory } from '../lib/prompt-history';
import { useAuth } from './auth';

const useHistoryStore = defineStore('prompt-history', () => {
  const auth = useAuth();
  const entries = ref<string[]>(readHistory(auth.user?.id));

  watch(
    () => auth.user?.id,
    (id) => {
      entries.value = readHistory(id);
    },
    { flush: 'sync' },
  );

  function remember(text: string): void {
    const v = text.trim();
    if (!v || v.length > HISTORY_ENTRY_MAX || entries.value[0] === v) return;
    entries.value = [v, ...entries.value.filter((e) => e !== v)].slice(0, HISTORY_LIMIT);
    writeHistory(auth.user?.id, entries.value);
  }

  return { entries, remember };
});

/** Reactive, newest first. */
export function promptHistory(): readonly string[] {
  return useHistoryStore().entries;
}

/** Records a sent prompt. Sent again, it moves to the top instead of repeating. */
export function rememberPrompt(text: string): void {
  useHistoryStore().remember(text);
}
