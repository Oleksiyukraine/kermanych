import { describe, expect, it } from "vitest";
import type { DecisionQuestion, RpcExtensionUIRequest } from "../src/types";
import {
  decisionAnswersValid,
  decisionDefaults,
  decisionInvalidIndex,
  decisionPayload,
  decisionResultText,
  decisionRow,
  decisionWithOption,
  decisionWithText,
  readDecisionQuestions,
} from "../src/decision-questionnaire";
import { delegationAction } from "../src/voice-bridge";

const option = (label: string) => ({ label, description: `${label}: why` });
const question = (over: Partial<DecisionQuestion> = {}) => ({
  id: "store",
  header: "Сховище",
  question: "Де зберігати анкету?",
  options: [option("SQLite"), option("Пам'ять")],
  recommended: 1,
  ...over,
});

describe("readDecisionQuestions", () => {
  it("reads a valid call, trimming the text", () => {
    const read = readDecisionQuestions({ questions: [question({ header: "  Сховище " })] });
    expect(read).toEqual({ questions: [question()] });
  });

  it.each([
    ["no questions", { questions: [] }, "`questions` must hold 1–6"],
    ["seven questions", { questions: Array.from({ length: 7 }, (_, i) => question({ id: `q${i}` })) }, "`questions` must hold 1–6"],
    ["one option", { questions: [question({ options: [option("A")], recommended: 0 })] }, "questions[0].options must hold 2–4"],
    ["five options", { questions: [question({ options: ["A", "B", "C", "D", "E"].map(option) })] }, "questions[0].options must hold 2–4"],
    ["recommended past the options", { questions: [question({ recommended: 2 })] }, "questions[0].recommended must be the index of one of its 2 options (0–1)"],
    ["a fractional recommendation", { questions: [question({ recommended: 0.5 })] }, "questions[0].recommended"],
    ["a long header", { questions: [question({ header: "x".repeat(41) })] }, "questions[0].header"],
    ["an option without a description", { questions: [question({ options: [option("A"), { label: "B", description: " " }] })] }, "questions[0].options[1].description"],
    ["repeated ids", { questions: [question(), question()] }, "questions[1].id «store» repeats"],
  ])("refuses %s", (_name, args, error) => {
    const read = readDecisionQuestions(args);
    expect("error" in read && read.error).toContain(error);
  });
});

describe("decision answers", () => {
  const qs = [question(), question({ id: "wave", header: "Хвилі", options: [option("Одна"), option("Дві"), option("Три")], recommended: 0 })];

  it("opens on the recommendations", () => {
    expect(decisionDefaults(qs)).toEqual([{ option: 1 }, { option: 0 }]);
  });

  it("accepts an option with a comment and an own answer; refuses an empty own answer or a missing question", () => {
    expect(decisionAnswersValid(qs, [{ option: 0, text: "але без міграції" }, { text: "по одному" }])).toBe(true);
    expect(decisionAnswersValid(qs, [{ option: 0 }, { text: "  " }])).toBe(false);
    expect(decisionAnswersValid(qs, [{ option: 0 }])).toBe(false);
    expect(decisionAnswersValid(qs, [{ option: 2 }, { option: 0 }])).toBe(false);
  });

  it("tells the agent which picks were its recommendation, with the operator's words verbatim", () => {
    expect(decisionResultText(qs, [{ option: 1, text: "але без міграції" }, { option: 2 }])).toBe(
      [
        "The operator answered the form:",
        "1. Сховище: «Пам'ять» — your recommendation. Comment: але без міграції",
        "2. Хвилі: «Три» — not your recommendation (you recommended «Одна»).",
      ].join("\n"),
    );
    expect(decisionResultText(qs, [{ option: 1 }, { text: "по одному" }])).toContain("2. Хвилі: own answer — по одному");
  });

  it("keeps a comment with the chosen option when the pick changes, and sends it trimmed", () => {
    const commented = decisionWithText({ option: 1 }, " але без міграції ");
    expect(decisionPayload([decisionWithOption(commented, 0), { option: 0, text: "  " }])).toEqual([{ option: 0, text: "але без міграції" }, { option: 0 }]);
  });

  it("sends «Свій варіант» as its text alone, and only once it has text", () => {
    const own = decisionWithOption({ option: 0, text: "" }, undefined);
    expect(decisionAnswersValid(qs, decisionPayload([{ option: 1 }, own]))).toBe(false);
    const written = decisionWithText(own, "обидва");
    expect(decisionPayload([written])).toEqual([{ text: "обидва" }]);
    expect(decisionAnswersValid(qs, decisionPayload([{ option: 1 }, written]))).toBe(true);
  });

  // docs/specs/2026-12-05-decision-form-layout.md: the form's list of decisions and its hint.
  it("names the first question that cannot be sent yet", () => {
    expect(decisionInvalidIndex(qs, [{ option: 1 }, { option: 0, text: "але без міграції" }])).toBe(-1);
    expect(decisionInvalidIndex(qs, [{ option: 1 }, { text: " " }])).toBe(1);
    expect(decisionInvalidIndex(qs, [{ text: "" }, { text: "" }])).toBe(0);
  });

  it("reads a row as the recommendation until the operator changes it", () => {
    const [store, wave] = qs as [DecisionQuestion, DecisionQuestion];
    expect(decisionRow(store, { option: 1 })).toEqual({ state: "rec", text: "Пам'ять", tags: ["rec"] });
    expect(decisionRow(store, { option: 1, text: " але без міграції " })).toEqual({ state: "rec", text: "Пам'ять", tags: ["rec", "comment"] });
    expect(decisionRow(wave, { option: 2 })).toEqual({ state: "changed", text: "Три", tags: ["changed"] });
    expect(decisionRow(wave, { text: " по одному " })).toEqual({ state: "own", text: "по одному", tags: ["own"] });
    // «Свій варіант» with no text yet: nothing to show, and the form cannot be sent.
    expect(decisionRow(wave, { text: "  " })).toEqual({ state: "missing", text: "", tags: ["own"] });
  });
});

describe("delegationAction — questionnaire", () => {
  const req: RpcExtensionUIRequest = { type: "extension_ui_request", id: "c1", method: "questionnaire", questions: [question()] };

  it("sends the form as it stands on «надсилай»", () => {
    expect(delegationAction("Надсилай, будь ласка", req, [{ option: 0, text: "коментар" }])).toEqual({
      kind: "answer",
      response: { type: "extension_ui_response", id: "c1", decisions: [{ option: 0, text: "коментар" }] },
    });
  });

  it("falls back to the recommendations without a draft", () => {
    expect(delegationAction("приймаю", req)).toEqual({ kind: "answer", response: { type: "extension_ui_response", id: "c1", decisions: [{ option: 1 }] } });
  });

  it("turns any other phrase into a message", () => {
    expect(delegationAction("надішли агентові, що міграція не потрібна", req)).toEqual({ kind: "send", text: "надішли агентові, що міграція не потрібна" });
    expect(delegationAction("друге", req)).toEqual({ kind: "send", text: "друге" });
  });
});
