import type { TranscriptEntry } from "./types";
import { AWAIT_REPLY_TOOL } from "./awaiting-reply";

// The reply a turn ends with, as the transcript holds it. Shared by everything that reads a
// turn's answer — a scheduled run's result, «Тестування»'s run summary, the voice «Пульт» — so
// a provider cut is mended in one place.

/** The reply's text and when its last piece closed. */
export type FinalReply = { at: number; text: string };

// The opening of a markdown block: a heading, a list item, a quote, a table row, a fence.
const BLOCK_START = /^(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\||```)/;

// omp continues a message the provider cut (`assistant_text.cut`) from the character it stopped
// at, so the two pieces join with nothing between them — «Зн» + «ахідки». A model never opens its
// continuation with whitespace, though: a cut at a line's end loses the line break, and a
// continuation that opens a markdown block gets it back, or a heading such as the notes one
// (splitRunNotes) would no longer start a line.
function joinCut(head: string, tail: string): string {
  if (/\s$/.test(head) || /^\s/.test(tail) || !BLOCK_START.test(tail)) return head + tail;
  return `${head}\n${tail}`;
}

/**
 * The agent's reply at the end of a turn: its messages after the last tool call or operator
 * message, the earlier remarks of the turn left out. `await_reply` is no work, only a word about the
 * message beside it, so the reply reads on across it. A message the provider cut joins its
 * continuation; separate messages join with a blank line. Nothing when the agent said nothing
 * since.
 */
export function finalReply(transcript: readonly TranscriptEntry[]): FinalReply | undefined {
  let from = transcript.length;
  while (from > 0) {
    const e = transcript[from - 1]!;
    if (e.kind === "user_text" || (e.kind === "tool" && e.tool !== AWAIT_REPLY_TOOL)) break;
    from--;
  }
  let reply: FinalReply | undefined;
  let cut = false;
  for (let i = from; i < transcript.length; i++) {
    const e = transcript[i]!;
    if (e.kind !== "assistant_text") continue;
    const text = !reply ? e.text : cut ? joinCut(reply.text, e.text) : `${reply.text}\n\n${e.text}`;
    reply = { at: e.at, text };
    cut = e.cut === true;
  }
  return reply;
}
