// apps/ui/src/lib/streamed-answer.ts
// The streamed answer both chat stores share — ЦУК (stores/cuk-chat.ts) and the Менеджмент
// assistant (stores/management-chat.ts), docs/specs/2026-11-15-faster-assistant-answers.md.
// The assistant entry appears with the first delta and grows with each one; its text is
// `visibleProse` of what arrived, so a half-written action block shows as «готую дію…»
// (`acting`) rather than raw JSON. The reply then replaces it with the parsed prose; a turn
// that broke or was stopped keeps what was written, marked (`cut`).
import { visibleProse, type Usage } from '@kermanych/core';

export type AssistantCut = 'broken' | 'stopped';

export type AssistantTurnEntry = {
  kind: 'assistant';
  id: string;
  at: number;
  text: string;
  model?: string;
  usage?: Usage;
  ms: number;
  // Deltas are still arriving.
  streaming?: boolean;
  // An action block is being written below the text.
  acting?: boolean;
  cut?: AssistantCut;
};

// The tool the Менеджмент assistant is running right now (the «Шукаю в коді: …» line).
export type AssistantStep = { tool: string; target?: string };

type ReplyMeta = { text: string; ms: number; model?: string; usage?: Usage; stopped?: true };

// One write of the streamed text per animation frame: deltas arrive far faster than the screen
// draws, and each write re-renders the answer's markdown (all of it, so far) and moves the log.
// No rAF (a test, a worker): the next macrotask.
type FrameHandle = { cancel: () => void };
function nextFrame(fn: () => void): FrameHandle {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(fn);
    return { cancel: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(fn, 0);
  return { cancel: () => clearTimeout(id) };
}

export class StreamedAnswer {
  private raw = '';
  private entry: AssistantTurnEntry | undefined;
  private frame: FrameHandle | undefined;

  // `append` adds the entry to the store's transcript and returns the stored (reactive) copy,
  // which is what later deltas write to.
  constructor(
    private readonly append: (entry: AssistantTurnEntry) => AssistantTurnEntry,
    private readonly newId: () => string,
  ) {}

  // The first delta shows at once; later ones are written to the entry once per frame.
  delta(text: string): void {
    this.raw += text;
    if (!this.entry) {
      this.entry = this.append({ kind: 'assistant', id: this.newId(), at: Date.now(), text: '', ms: 0, streaming: true });
      this.write();
      return;
    }
    this.frame ??= nextFrame(() => {
      this.frame = undefined;
      this.write();
    });
  }

  private write(): void {
    if (!this.entry) return;
    const { text: visible, acting } = visibleProse(this.raw);
    this.entry.text = visible;
    this.entry.acting = acting;
  }

  // A write still waiting for its frame is superseded by the turn's end.
  private cancelFrame(): void {
    this.frame?.cancel();
    this.frame = undefined;
  }

  // The turn's reply: the parsed prose and its accounting, on the streamed entry when there is
  // one, as a new entry otherwise (an answer that streamed nothing, e.g. an action alone).
  finish(reply: ReplyMeta): void {
    this.cancelFrame();
    const done: AssistantTurnEntry = {
      kind: 'assistant',
      id: this.entry?.id ?? this.newId(),
      at: this.entry?.at ?? Date.now(),
      text: reply.text,
      ms: reply.ms,
      ...(reply.model ? { model: reply.model } : {}),
      ...(reply.usage ? { usage: reply.usage } : {}),
      ...(reply.stopped ? { cut: 'stopped' as const } : {}),
    };
    if (!this.entry) {
      // A stopped turn that wrote nothing leaves nothing to show; the mark alone is noise.
      if (reply.text || !reply.stopped) this.append(done);
      return;
    }
    Object.assign(this.entry, done, { streaming: false, acting: false });
  }

  // The turn failed after it started writing: keep the prose, mark it cut off. Nothing to do
  // when nothing streamed — the error line alone says it.
  fail(): void {
    this.cancelFrame();
    if (!this.entry) return;
    // Keep everything that arrived, the deltas of the frame that never came included.
    this.write();
    Object.assign(this.entry, { streaming: false, acting: false, cut: 'broken' as const });
  }
}
