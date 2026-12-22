// Kermanych's own messages into a session (docs/specs/2026-12-22-collapse-kermanych-instructions.md):
// «Створити ПР», an added repository, a resume after a restart, a «Ревізор» or «Тестувальник»
// opening. They reach the child as user messages, so without a mark the log would show each one
// as if the operator had typed a screen of instructions. The mark rides on the text the child
// receives — omp's RPC `prompt` takes no attribution — so a log rebuilt from omp's (or a native
// harness's) history after a wake or a restart still tells them apart, the way the voice note does.

export const KERMANYCH_NOTE =
  "[Kermanych instruction] Sent by Kermanych, the app that runs this session, not typed by the operator.";

const HEAD = `${KERMANYCH_NOTE}\n\n`;

/** The text the child receives for one of Kermanych's own messages. */
export function kermanychMessagePrompt(text: string): string {
  return `${HEAD}${text}`;
}

/** The instruction itself when `text` is one of Kermanych's messages as the child received it, else null. */
export function unwrapKermanychMessage(text: string): string | null {
  return text.startsWith(HEAD) ? text.slice(HEAD.length) : null;
}

/** The one line a folded instruction shows: its first non-empty line. */
export function instructionHeadline(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return "";
}
