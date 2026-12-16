// «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md): the agent's independent
// questions in one form. A managed session's agent gets `ask_decisions` as an omp host tool
// (`set_host_tools`, decision 2); the api turns its call into a `pendingUiRequest` with
// `method: "questionnaire"`, and the operator's answers into the tool's result. Pure: the api,
// the ui, «Пульт» and the voice bridge read the same rules from here.
import type { DecisionAnswer, DecisionQuestion, RpcExtensionUIRequest } from "./types";

export const ASK_DECISIONS_TOOL = "ask_decisions";
// The method of the `pendingUiRequest` the api builds from an `ask_decisions` call. Never sent
// by omp: it names Kermanych's own form among omp's extension UI methods.
export const QUESTIONNAIRE_METHOD = "questionnaire";

// The system append of a managed session while the operator has «Анкета рішень» switched off
// (QuestionnaireSettings): the default `deep-analysis` skill, the operator's library copy of it and
// the `/ask` helper still say «ask in waves», so the operator's choice has to override them.
export const ONE_QUESTION_APPEND =
  "The operator turned off «Анкета рішень» (several questions in one form). When the operator has to decide, ask one question per message, with the options you see and your recommended one, and end your turn to wait for the answer. This overrides any skill, prompt or helper that tells you to put several questions into one form, one call or one message.";

// Decision 11: 1–6 questions, 2–4 options, a single choice.
export const DECISION_QUESTIONS_MIN = 1;
export const DECISION_QUESTIONS_MAX = 6;
export const DECISION_OPTIONS_MIN = 2;
export const DECISION_OPTIONS_MAX = 4;
export const DECISION_HEADER_MAX = 40;

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/**
 * The questions of an `ask_decisions` call, or the reason they cannot be shown. Checked again
 * here, not only by omp's schema validation: the form must never open on a question it cannot
 * render, and the error goes back to the agent as the tool's result.
 */
export function readDecisionQuestions(args: unknown): { questions: DecisionQuestion[] } | { error: string } {
  const raw = (args as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw) || raw.length < DECISION_QUESTIONS_MIN || raw.length > DECISION_QUESTIONS_MAX)
    return { error: `\`questions\` must hold ${DECISION_QUESTIONS_MIN}–${DECISION_QUESTIONS_MAX} questions.` };
  const questions: DecisionQuestion[] = [];
  const ids = new Set<string>();
  for (const [i, q] of raw.entries()) {
    const at = `questions[${i}]`;
    const r = q as Partial<Record<keyof DecisionQuestion, unknown>> | null;
    if (!r || !nonEmpty(r.id)) return { error: `${at}.id must be a non-empty string.` };
    if (ids.has(r.id)) return { error: `${at}.id «${r.id}» repeats another question's id.` };
    ids.add(r.id);
    if (!nonEmpty(r.header) || r.header.trim().length > DECISION_HEADER_MAX)
      return { error: `${at}.header must be a non-empty string of at most ${DECISION_HEADER_MAX} characters.` };
    if (!nonEmpty(r.question)) return { error: `${at}.question must be a non-empty string.` };
    if (!Array.isArray(r.options) || r.options.length < DECISION_OPTIONS_MIN || r.options.length > DECISION_OPTIONS_MAX)
      return { error: `${at}.options must hold ${DECISION_OPTIONS_MIN}–${DECISION_OPTIONS_MAX} options.` };
    const options = [];
    for (const [j, o] of r.options.entries()) {
      const opt = o as { label?: unknown; description?: unknown } | null;
      if (!opt || !nonEmpty(opt.label)) return { error: `${at}.options[${j}].label must be a non-empty string.` };
      if (!nonEmpty(opt.description)) return { error: `${at}.options[${j}].description must be a non-empty string.` };
      options.push({ label: opt.label.trim(), description: opt.description.trim() });
    }
    const rec = r.recommended;
    if (typeof rec !== "number" || !Number.isInteger(rec) || rec < 0 || rec >= options.length)
      return { error: `${at}.recommended must be the index of one of its ${options.length} options (0–${options.length - 1}).` };
    questions.push({ id: r.id.trim(), header: r.header.trim(), question: r.question.trim(), options, recommended: rec });
  }
  return { questions };
}

// The longest text one answer of a saved draft keeps (docs/specs/2026-12-16-persist-decision-questionnaire.md).
export const DECISION_DRAFT_TEXT_MAX = 8000;

/**
 * The form as the operator left it, read from the wire or from the api's store: one answer per
 * question, an option of that question or none («Свій варіант»), its text if any. A draft may be
 * unfinished (an own answer with no text yet); anything that does not fit the questions reads as
 * no draft at all, so the form opens on the recommendations instead of on garbage.
 */
export function readDecisionDraft(questions: readonly DecisionQuestion[], raw: unknown): DecisionAnswer[] | undefined {
  if (!Array.isArray(raw) || raw.length !== questions.length) return undefined;
  const draft: DecisionAnswer[] = [];
  for (const [i, a] of raw.entries()) {
    if (typeof a !== "object" || a === null) return undefined;
    const { option, text } = a as Record<string, unknown>;
    if (option !== undefined && !(Number.isInteger(option) && (option as number) >= 0 && (option as number) < questions[i]!.options.length)) return undefined;
    if (text !== undefined && (typeof text !== "string" || text.length > DECISION_DRAFT_TEXT_MAX)) return undefined;
    draft.push(option === undefined ? { text: (text as string | undefined) ?? "" } : { option: option as number, ...(text ? { text: text as string } : {}) });
  }
  return draft;
}

/** The form as it opens: every question on its recommended option, no comment. */
export function decisionDefaults(questions: readonly DecisionQuestion[]): DecisionAnswer[] {
  return questions.map((q) => ({ option: q.recommended }));
}

// The form's edits, shared by the desktop form and «Пульт» (decisions 5 and 10): an option with
// an optional comment, or an own answer (`option` undefined) whose text is all of it.

/** `answer` moved to `option` (undefined: «Свій варіант»); the typed text stays with it. */
export function decisionWithOption(answer: DecisionAnswer, option: number | undefined): DecisionAnswer {
  return option === undefined ? { text: answer.text ?? "" } : { option, ...(answer.text ? { text: answer.text } : {}) };
}

/** `answer` with the field's text: a comment on the chosen option, or the own answer itself. */
export function decisionWithText(answer: DecisionAnswer, text: string): DecisionAnswer {
  return answer.option === undefined ? { text } : { option: answer.option, ...(text ? { text } : {}) };
}

/** The answers as they go to the api: text trimmed, an empty comment dropped. */
export function decisionPayload(answers: readonly DecisionAnswer[]): DecisionAnswer[] {
  return answers.map((a) => {
    const text = a.text?.trim();
    if (a.option === undefined) return { text: text ?? "" };
    return text ? { option: a.option, text } : { option: a.option };
  });
}

/** Whether an answer can be read: a valid option (a comment optional), or an own answer with text. */
function answerReadable(q: DecisionQuestion, a: DecisionAnswer | undefined): boolean {
  if (!a) return false;
  if (a.text !== undefined && typeof a.text !== "string") return false;
  if (a.option === undefined) return nonEmpty(a.text);
  return Number.isInteger(a.option) && a.option >= 0 && a.option < q.options.length;
}

/**
 * The first question `answers` leaves without a readable answer («Свій варіант» with no text),
 * or -1: the form names it beside «Надіслати».
 */
export function decisionInvalidIndex(questions: readonly DecisionQuestion[], answers: readonly DecisionAnswer[]): number {
  return questions.findIndex((q, i) => !answerReadable(q, answers[i]));
}

/** Whether `answers` answers every question of `questions`, in order. */
export function decisionAnswersValid(questions: readonly DecisionQuestion[], answers: readonly DecisionAnswer[]): boolean {
  return answers.length === questions.length && decisionInvalidIndex(questions, answers) < 0;
}

// How a question reads in the form's list of decisions, on the desktop and on «Пульт»
// (docs/specs/2026-12-05-decision-form-layout.md, decision 4). `state`: still the agent's
// recommendation, another option, the operator's own answer, or an own answer with no text yet.
// `text`: the chosen option's label or the own answer. `tags`: the short marks after it.
export type DecisionRow = {
  state: "rec" | "changed" | "own" | "missing";
  text: string;
  tags: ("rec" | "changed" | "own" | "comment")[];
};

export function decisionRow(q: DecisionQuestion, answer: DecisionAnswer): DecisionRow {
  const text = answer.text?.trim() ?? "";
  if (answer.option === undefined) return { state: text ? "own" : "missing", text, tags: ["own"] };
  const state = answer.option === q.recommended ? "rec" : "changed";
  return { state, text: q.options[answer.option]!.label, tags: text ? [state, "comment"] : [state] };
}

/** The tool result the agent reads: one line per question, the operator's words verbatim. */
export function decisionResultText(questions: readonly DecisionQuestion[], answers: readonly DecisionAnswer[]): string {
  const lines = questions.map((q, i) => {
    const a = answers[i]!;
    const text = a.text?.trim();
    if (a.option === undefined) return `${i + 1}. ${q.header}: own answer — ${text}`;
    const picked = q.options[a.option]!.label;
    const verdict =
      a.option === q.recommended ? "your recommendation" : `not your recommendation (you recommended «${q.options[q.recommended]!.label}»)`;
    return `${i + 1}. ${q.header}: «${picked}» — ${verdict}.${text ? ` Comment: ${text}` : ""}`;
  });
  return ["The operator answered the form:", ...lines].join("\n");
}

/** The tool result when the operator wrote a message instead of filling in the form (decision 7). */
export function decisionMessageResultText(message: string): string {
  return [
    "The operator did not fill in the form and wrote this message instead:",
    "",
    message,
    "",
    "The form is closed. If the message settles the decisions, act on it. Otherwise reply to it in plain text " +
      "(the operator reads only your text, never your thinking) and end your turn: do not open a form again in " +
      "this turn unless the message asks you for a new or changed form. A decision still open after the " +
      "operator's next message goes into a form then.",
  ].join("\n");
}

/** Whether a pending request is Kermanych's questionnaire. */
export function isQuestionnaire(req: RpcExtensionUIRequest | undefined): req is RpcExtensionUIRequest & { questions: DecisionQuestion[] } {
  return req?.method === QUESTIONNAIRE_METHOD && Array.isArray(req.questions);
}
