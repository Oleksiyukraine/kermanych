// apps/ui/src/lib/chat-restart.ts
// The browser's half of a chat that goes on after its assistant restarted, shared by both chat
// stores — ЦУК (stores/cuk-chat.ts) and the Менеджмент assistant (stores/management-chat.ts),
// docs/specs/2026-12-31-chat-history-after-restart.md. The transcript outlives the api's child,
// so its last turns travel with every message, and the api says when a new child needed them.
import { chatHistory, type ChatHistoryTurn } from '@kermanych/core';
import { globalTr } from '../boot/i18n';

// The operator's and the assistant's words; every other line of a transcript is the app's own.
export function transcriptHistory(entries: readonly { kind: string; text?: string }[]): ChatHistoryTurn[] {
  return chatHistory(entries.map((e) => ({ role: e.kind, text: e.text })));
}

type RestartLine = { kind: 'result'; id: string; at: number; level: 'info'; text: string };

// One quiet line where the restart happened: above the message the new child answered first.
export function markRestart<E extends { id: string }>(entries: (E | RestartLine)[], messageId: string): void {
  const at = entries.findIndex((e) => e.id === messageId);
  if (at < 0) return;
  entries.splice(at, 0, {
    kind: 'result',
    id: `${messageId}-restart`,
    at: Date.now(),
    level: 'info',
    text: globalTr.t('management.assistant.restarted'),
  });
}
