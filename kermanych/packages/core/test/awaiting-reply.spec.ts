import { describe, expect, it } from "vitest";
import { AWAIT_REPLY_MAX, closingQuestion, readAwaitReply } from "../src/awaiting-reply";

// docs/specs/2026-12-29-awaiting-reply.md: the fallback for an agent that did not call `await_reply`.
describe("closingQuestion", () => {
  it("is the question the reply ends on, without what stands before it", () => {
    expect(closingQuestion("Документ готовий.\n\nПідтверджуєте документ, щоб я починав реалізацію?")).toBe("Підтверджуєте документ, щоб я починав реалізацію?");
    expect(closingQuestion("Є два шляхи. Який обрати?\n")).toBe("Який обрати?");
    expect(closingQuestion("- **Зливаємо задачу 8а?**")).toBe("Зливаємо задачу 8а?");
    expect(closingQuestion("Чи назвати це «збір»?»")).toBe("Чи назвати це «збір»?");
    // A block after the question is no reply text.
    expect(closingQuestion("Відкрити ПР?\n\n```kermanych-action\n{}\n```")).toBe("Відкрити ПР?");
  });

  it("is nothing for a result, a question in the middle or inside code", () => {
    for (const text of ["", "Готово.", "Чому так? Бо тест падав.", "Команда:\n```\nwho?\n```", "???"]) expect(closingQuestion(text), text).toBeUndefined();
  });

  it("is cut to one tooltip line", () => {
    expect(closingQuestion(`${"дуже ".repeat(80)}довго?`)!.length).toBeLessThanOrEqual(AWAIT_REPLY_MAX);
  });
});

describe("readAwaitReply", () => {
  it("takes one line of text and refuses a call that names nothing", () => {
    expect(readAwaitReply({ ask: "  Напишіть «готово»,\n коли збережете ключ " })).toEqual({ text: "Напишіть «готово», коли збережете ключ" });
    for (const args of [undefined, {}, { ask: "  " }, { ask: 1 }]) expect(readAwaitReply(args)).toHaveProperty("error");
  });
});
