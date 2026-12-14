// apps/ui/src/composables/useWordPrediction.ts
import { nextTick, ref } from 'vue';
import { api } from '../lib/api';
import { acceptPrediction, typedInto, wantsPrediction } from '../lib/word-prediction';

// After the last keystroke, before asking: omp keeps only the newest request per session anyway,
// so this only spares the api a request per letter of a fast burst.
const DEBOUNCE_MS = 120;

// The composer's ghost text: the rest of the word being typed, from the session's running omp
// child (`POST /sessions/:id/predict-word`, omp RPC `predict_word`;
// docs/specs/2026-12-14-composer-history-and-word-completion.md, decisions 4-6). Asked only after
// the operator types — a recall, a dictated phrase or a restored draft asks nothing. Tab takes it
// with a space, → without, Esc hides it; whether it was taken goes back to omp as feedback.
//
// A failed request shows nothing, by omp's own contract: the prediction daemon may be starting or
// backing off, and a toast per keystroke would be noise. No spinner either: a hint that has not
// come is not an operation the operator started.
export function useWordPrediction(opts: {
  // The session whose omp answers; absent turns the ghost text off.
  session: () => string | null | undefined;
  el: () => HTMLTextAreaElement | null | undefined;
  set: (value: string) => void;
}) {
  // The suggestion on screen and the text it continues.
  const suffix = ref('');
  const anchor = ref('');
  // Where omp offered it, for the feedback — the anchor moves as the operator types into it.
  let offer: { session: string; text: string; suggestion: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Bumped by every keystroke and clear: a reply to an older request is dropped.
  let seq = 0;

  function feedback(accepted: boolean): void {
    if (!offer) return;
    const { session, text, suggestion } = offer;
    offer = null;
    // Background tuning of omp's engine: a lost one costs nothing the operator could act on.
    api.predictWordFeedback(session, text, text.length, suggestion, accepted).catch(() => {});
  }

  function hide(): void {
    suffix.value = '';
    anchor.value = '';
  }

  function cancel(): void {
    clearTimeout(timer);
    seq++;
  }

  /** Drops the suggestion and any request on its way; `rejected` tells omp it was refused. */
  function clear(rejected = false): void {
    if (rejected) feedback(false);
    else offer = null;
    hide();
    cancel();
  }

  function onInput(): void {
    const el = opts.el();
    if (!el) return;
    const text = el.value;
    const atEnd = el.selectionStart === el.selectionEnd && el.selectionEnd === text.length;
    if (suffix.value) {
      const typed = atEnd ? typedInto(anchor.value, suffix.value, text) : ({ kind: 'missed' } as const);
      if (typed.kind === 'kept') {
        suffix.value = typed.rest;
        anchor.value = text;
        return;
      }
      feedback(typed.kind === 'done');
      hide();
    }
    cancel();
    const session = opts.session();
    if (!session || !wantsPrediction(text, el.selectionStart, el.selectionEnd)) return;
    const mine = seq;
    timer = setTimeout(() => void ask(session, text, mine), DEBOUNCE_MS);
  }

  async function ask(session: string, text: string, mine: number): Promise<void> {
    let got: string | null;
    try {
      got = (await api.predictWord(session, text, text.length)).suffix;
    } catch {
      return; // «no ghost text» — see the header
    }
    const el = opts.el();
    // Still the field, the session, the text and the caret it was asked about.
    if (mine !== seq || !got || !el || opts.session() !== session) return;
    if (el.value !== text || el.selectionStart !== text.length || el.selectionEnd !== text.length) return;
    suffix.value = got;
    anchor.value = text;
    offer = { session, text, suggestion: got };
  }

  function accept(withSpace: boolean): void {
    const next = acceptPrediction(anchor.value, suffix.value, withSpace);
    feedback(true);
    hide();
    cancel();
    opts.set(next);
    // After the host re-renders the text, which would leave the caret wherever Vue put it.
    void nextTick(() => opts.el()?.setSelectionRange(next.length, next.length));
  }

  /** True when the key took or hid the suggestion (and is prevented). */
  function onKeydown(e: KeyboardEvent): boolean {
    if (!suffix.value || e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
    const el = opts.el();
    if (!el || el.value !== anchor.value || el.selectionStart !== el.selectionEnd || el.selectionEnd !== el.value.length)
      return false;
    if (e.key === 'Tab' || e.key === 'ArrowRight') {
      e.preventDefault();
      accept(e.key === 'Tab');
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      // Hides the hint and nothing else: a dialog around the composer stays open.
      e.stopPropagation();
      clear(true);
      return true;
    }
    return false;
  }

  return { suffix, anchor, onInput, onKeydown, clear };
}
