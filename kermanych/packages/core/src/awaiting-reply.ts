// «Чекає відповіді» for a question asked in plain text (docs/specs/2026-12-29-awaiting-reply.md):
// the agent's turn is over, and the next move is the operator's answer. The agent says so itself
// with the `await_reply` host tool; a turn that ends on a question mark without the call counts too.
// Pure: what the api stores on the row (`Session.awaitingReply`). Which sessions wait is read
// through `awaitsReply` / `shownStatus` (status.ts).

export const AWAIT_REPLY_TOOL = "await_reply";

/** What the agent needs, as a tooltip and a notification show it: one line, at most this long. */
export const AWAIT_REPLY_MAX = 200;

/** What the agent reads back: the call ends nothing by itself. */
export const AWAIT_REPLY_RESULT =
  "Noted: the session will show that it waits for the operator. Now write your final message with the question or the request in full, unless you have already written it, and end your turn.";

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > AWAIT_REPLY_MAX ? `${line.slice(0, AWAIT_REPLY_MAX - 1).trimEnd()}…` : line;
};

/** The `ask` of an `await_reply` call, or the reason it cannot be taken. */
export function readAwaitReply(args: unknown): { text: string } | { error: string } {
  const ask = (args as { ask?: unknown } | null | undefined)?.ask;
  if (typeof ask !== "string" || !ask.trim()) return { error: "`ask` must say, in one sentence, what you need from the operator." };
  return { text: oneLine(ask) };
}

// What may stand after the closing question mark: markdown emphasis, quotes, brackets.
const TRAILING = /[\s*_~`"'»”’)\]]+$/u;
const LEADING = /^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/;

/**
 * The question a reply ends on, or undefined: its last line, code blocks aside, closes with a
 * question mark. The fallback for an agent that did not call `await_reply`; a request with no
 * question mark («write "done"») is only ever known from the call.
 */
export function closingQuestion(reply: string): string | undefined {
  const last = reply.replace(/```[\s\S]*?(?:```|$)/g, "").trim().split("\n").at(-1)!.replace(TRAILING, "");
  if (!/[?？]$/.test(last)) return undefined;
  // The question alone, without the sentences before it on the same line.
  const sentence = last.trim().replace(LEADING, "").split(/(?<=[.!?…])\s+/).at(-1)!;
  const text = oneLine(sentence.replace(/\*\*|__|`/g, ""));
  return /[\p{L}\p{N}]/u.test(text) ? text : undefined;
}
