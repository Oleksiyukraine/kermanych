import { describe, expect, it } from "vitest";
import { finalReply } from "../src/final-reply";
import { splitRunNotes } from "../src/schedules";
import type { TranscriptEntry } from "../src/types";

let at = 0;
const user = (text: string): TranscriptEntry => ({ kind: "user_text", id: `u${++at}`, at, text });
const said = (text: string, cut = false): TranscriptEntry => ({ kind: "assistant_text", id: `a${++at}`, at, text, ...(cut ? { cut: true as const } : {}) });
const tool = (): TranscriptEntry => ({ kind: "tool", id: `t${++at}`, at, tool: "bash", status: "ok" });
const thought = (): TranscriptEntry => ({ kind: "assistant_thinking", id: `k${++at}`, at, text: "…" });

describe("finalReply", () => {
  it("is the text after the last tool call, the turn's earlier remarks left out", () => {
    const reply = finalReply([user("go"), said("Дивлюся код."), tool(), said("Готово."), { kind: "turn", id: "r", at: 99 }]);
    expect(reply?.text).toBe("Готово.");
  });

  it("reads on across `await_reply`, which is no work", () => {
    const asks: TranscriptEntry = { kind: "tool", id: "w", at: 1, tool: "await_reply", status: "ok" };
    expect(finalReply([user("go"), said("Читаю."), tool(), said("Підтверджуєте?"), asks])?.text).toBe("Підтверджуєте?");
    expect(finalReply([user("go"), said("Читаю."), tool(), asks, said("Підтверджуєте?")])?.text).toBe("Підтверджуєте?");
  });

  it("is nothing when the operator spoke last or the turn ended on a tool", () => {
    expect(finalReply([said("a1"), user("u1")])).toBeUndefined();
    expect(finalReply([user("u1"), said("a1"), tool()])).toBeUndefined();
  });

  // The run of «Аналіз фічі проєкту» on 2026-12-19: the stream broke twice inside the answer,
  // and omp went on each time from the character it stopped at.
  it("mends an answer the provider cut, so its first line and its notes survive", () => {
    const transcript = [
      user("run"),
      tool(),
      said("Пропоную доробити «Чекати пробудження».\n\nЛогу самих подій я не бачив.", true),
      thought(),
      said("- **17.12 теж не вдалося.**\n\n## Notes for the next run\n- **Уже запропоновано:**\n  - пам'ять (11-19); спільні «Зн", true),
      said("ахідки» (11-23, #396);\n  - картка (11-24)."),
    ];
    const reply = finalReply(transcript)!;
    expect(reply.at).toBe(at);
    expect(reply.text).toBe(
      "Пропоную доробити «Чекати пробудження».\n\nЛогу самих подій я не бачив.\n- **17.12 теж не вдалося.**\n\n## Notes for the next run\n- **Уже запропоновано:**\n  - пам'ять (11-19); спільні «Знахідки» (11-23, #396);\n  - картка (11-24).",
    );
    const { answer, notes } = splitRunNotes(reply.text);
    expect(answer.split("\n")[0]).toBe("Пропоную доробити «Чекати пробудження».");
    expect(notes).toBe("- **Уже запропоновано:**\n  - пам'ять (11-19); спільні «Знахідки» (11-23, #396);\n  - картка (11-24).");
  });

  it("gives the notes heading back its line when the cut fell right before it", () => {
    const reply = finalReply([said("Підсумок.", true), said("## Notes for the next run\nкурсор abc")])!;
    expect(splitRunNotes(reply.text)).toEqual({ answer: "Підсумок.", notes: "курсор abc" });
  });

  it("keeps the continuation's own whitespace and joins separate messages with a blank line", () => {
    expect(finalReply([said("одне,", true), said(" друге")])?.text).toBe("одне, друге");
    expect(finalReply([said("Перше."), said("Друге.")])?.text).toBe("Перше.\n\nДруге.");
  });
});
