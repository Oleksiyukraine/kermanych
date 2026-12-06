import { decisionPayload, type DecisionAnswer, type RpcExtensionUIResponse } from '@kermanych/core';

// The «Анкета рішень» form's answer (docs/specs/2026-12-02-decision-questionnaire.md, decision 5);
// the per-question edits live in core (decisionWithOption / decisionWithText), shared with «Пульт».

export function decisionResponse(id: string, answers: readonly DecisionAnswer[]): Extract<RpcExtensionUIResponse, { decisions: unknown }> {
  return { type: 'extension_ui_response', id, decisions: decisionPayload(answers) };
}

/** ⌘Enter / Ctrl+Enter sends the form from any of its fields. */
export function isSendShortcut(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'isComposing'>): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing;
}

// What a key does once the focus is inside the form
// (docs/specs/2026-12-05-decision-form-layout.md, decision 8): a digit picks an option of the
// open question, the digit after the last option picks «Свій варіант», Enter goes on to the next
// question, ⌘Enter / Ctrl+Enter sends.
export type DecisionKeyAction = { pick: number } | 'own' | 'next' | 'send';

/**
 * @param on  where the key was pressed: the text field (digits are text there, Shift+Enter a new
 *            line), a control that takes Enter itself (a button, a link), or anything else
 * @param options  how many options the open question has
 */
export function decisionKey(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>,
  on: 'field' | 'control' | 'other',
  options: number,
): DecisionKeyAction | undefined {
  if (isSendShortcut(e)) return 'send';
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return undefined;
  if (e.key === 'Enter') return on === 'control' || e.shiftKey ? undefined : 'next';
  if (on === 'field' || !/^[1-9]$/.test(e.key)) return undefined;
  const n = Number(e.key);
  if (n <= options) return { pick: n - 1 };
  return n === options + 1 ? 'own' : undefined;
}
