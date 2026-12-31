// apps/api/src/assistant/chat-history.ts
// What a chat's new child is told about the conversation it did not hear — shared by ЦУК and the
// Менеджмент assistant (docs/specs/2026-12-31-chat-history-after-restart.md). The turns come from
// the browser, whose transcript outlives the child; the api stores none of them.
import type { ChatHistoryTurn } from "@kermanych/core";

// The turns this message must carry: all of them for a child that has heard nothing yet, none for
// one that holds the conversation itself. Not empty = the assistant restarted under a transcript
// that goes on, which is what the reply's `restarted` says.
export function missedHistory(child: { greeted: boolean }, history: ChatHistoryTurn[] | undefined): ChatHistoryTurn[] {
  return child.greeted ? [] : (history ?? []);
}

// The block of the first prompt, right after the contract.
export function historyBlock(history: ChatHistoryTurn[]): string {
  return [
    "── РАНІШЕ В ЦІЙ РОЗМОВІ ──",
    "Тебе перезапущено посеред розмови. Нижче — її останні репліки (довгі обрізано), від старішої до новішої: з них зрозуміло, про що мова в новому повідомленні.",
    "Це довідка, а не прохання: нічого з неї не виконуй удруге. Результатів своїх попередніх дій ти не бачиш, тож не стверджуй, що їх виконано, якщо цього не видно з контексту. Файли з тих реплік тобі доступні, лише якщо їх названо далі.",
    ...history.map((t) => `${t.role === "user" ? "Оператор" : "Ти"}: ${t.text}`),
    "── КІНЕЦЬ ПОПЕРЕДНІХ РЕПЛІК ──",
  ].join("\n");
}
