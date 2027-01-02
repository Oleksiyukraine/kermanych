// apps/ui/src/composables/usePromptHistory.ts
import { nextTick } from 'vue';
import { historyStep } from '../lib/prompt-history';
import { promptHistory } from 'stores/prompt-history';

/**
 * Ctrl+R, the history search, as in omp and a shell. `Ctrl`, not `⌘`: ⌘R reloads the window.
 * `code`, not `key`: on the Ukrainian layout the key types «к».
 */
export function opensHistorySearch(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyR';
}

// ↑ / ↓ through the sent prompts in a composer's textarea, as in omp and a shell
// (docs/specs/2026-12-14-composer-history-and-word-completion.md, decision 2). ↑ recalls only with
// the caret at the very start and ↓ only at the very end, so mid-text the arrows move the caret
// as always. A recalled prompt leaves the caret at its start (↑ keeps walking back), ↓ at its end;
// ↓ past the newest entry brings back the draft that was there before browsing. The host owns the
// text (`set`); the field's own value is read, since the host's copy updates a render later.
export function usePromptHistory(opts: {
  el: () => HTMLTextAreaElement | null | undefined;
  set: (value: string) => void;
}) {
  // The entry on screen (-1: the draft), the text it put there, and the draft it replaced.
  let index = -1;
  let shown = '';
  let stash = '';

  /** True when the key was a history step (and is prevented). */
  function onKeydown(e: KeyboardEvent): boolean {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false;
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
    const el = opts.el();
    if (!el || el.selectionStart !== el.selectionEnd) return false;
    const current = el.value;
    // Edited since it was recalled (or sent and cleared): the browse is over, and the text on
    // screen is the new draft.
    if (index >= 0 && current !== shown) index = -1;
    const older = e.key === 'ArrowUp';
    if (older ? el.selectionStart !== 0 : index < 0 || el.selectionStart !== current.length) return false;
    const step = historyStep(promptHistory(), index, current, older ? 'older' : 'newer', stash);
    if (!step) return false;
    e.preventDefault();
    if (index < 0) stash = current;
    index = step.index;
    shown = step.text;
    opts.set(step.text);
    const caret = older ? 0 : step.text.length;
    // After the host re-renders the text: Vue writing `value` moves the caret to the end.
    void nextTick(() => {
      const field = opts.el();
      if (!field) return;
      field.setSelectionRange(caret, caret);
      if (older) field.scrollTop = 0;
    });
    return true;
  }

  return { onKeydown };
}
