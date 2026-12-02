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
