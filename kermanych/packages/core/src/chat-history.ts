// packages/core/src/chat-history.ts
// The recent turns of a chat — ЦУК (`POST /cuk/chat`) and the Менеджмент assistant
// (`POST /management/chat`) — that the browser sends with every message, so a child started
// after an idle stop, a timeout or an app restart knows what the conversation was about
// (docs/specs/2026-12-31-chat-history-after-restart.md).

export type ChatHistoryTurn = { role: "user" | "assistant"; text: string };

// One restart costs at most 8 × 2000 characters, once.
export const CHAT_HISTORY_TURNS = 8;
export const CHAT_HISTORY_TEXT = 2000;

// The newest turns that carry words, oldest first, each cut to the limit. Takes anything: the
// browser hands it a transcript whose other lines (results, cards) are no turns, and the api a
// request body.
export function chatHistory(v: unknown): ChatHistoryTurn[] {
  if (!Array.isArray(v)) return [];
  const turns: ChatHistoryTurn[] = [];
  for (let i = v.length - 1; i >= 0 && turns.length < CHAT_HISTORY_TURNS; i--) {
    const { role, text } = (v[i] ?? {}) as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof text !== "string") continue;
    const words = text.trim();
    if (words) turns.push({ role, text: cut(words) });
  }
  return turns.reverse();
}

function cut(text: string): string {
  if (text.length <= CHAT_HISTORY_TEXT) return text;
  let end = CHAT_HISTORY_TEXT - 1;
  // Never half of a surrogate pair: a provider refuses a body that holds one.
  if (text.codePointAt(end - 1)! > 0xffff) end--;
  return `${text.slice(0, end)}…`;
}
