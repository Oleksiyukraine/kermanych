// apps/ui/src/lib/word-prediction.ts
// The rules of the composer's ghost text (docs/specs/2026-12-14-composer-history-and-word-completion.md,
// decisions 5-6), kept apart from the requests so they can be tested on their own.

/**
 * Worth asking omp about: the caret is collapsed at the very end of the text and the text ends
 * in a letter or digit — the end of a word being typed. omp has finer gates of its own (no code,
 * paths or slash commands); this one only spares a request per space and punctuation mark.
 */
export function wantsPrediction(text: string, start: number, end: number): boolean {
  return start === end && end === text.length && /[\p{L}\p{N}]$/u.test(text);
}

export type TypedInto =
  | { kind: 'kept'; rest: string }
  | { kind: 'done' }
  | { kind: 'missed' };

/**
 * What typing did to `suggestion`, shown after `anchor`, now that the text is `text`: typing its
 * next letters keeps the rest (`kept`), typing all of it is taking it (`done`), anything else —
 * another letter, a deletion, an edit before it — is passing it by (`missed`).
 */
export function typedInto(anchor: string, suggestion: string, text: string): TypedInto {
  if (!text.startsWith(anchor)) return { kind: 'missed' };
  const typed = text.slice(anchor.length);
  if (!typed || !suggestion.startsWith(typed)) return { kind: 'missed' };
  return typed === suggestion ? { kind: 'done' } : { kind: 'kept', rest: suggestion.slice(typed.length) };
}

/** The text after taking the suggestion: Tab adds a space, → does not. */
export function acceptPrediction(text: string, suffix: string, withSpace: boolean): string {
  return `${text}${suffix}${withSpace ? ' ' : ''}`;
}
