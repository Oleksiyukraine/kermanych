// The `ask_decisions` host tool of «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md).
// Apart from decision-questionnaire.ts because it reads the agent language (language.ts → ste.ts),
// which the phone bundle must not pull in with the form helpers.
import { agentLanguageEnglishName, type AgentLanguage } from "./language";
import {
  ASK_DECISIONS_TOOL,
  DECISION_HEADER_MAX,
  DECISION_OPTIONS_MAX,
  DECISION_OPTIONS_MIN,
  DECISION_QUESTIONS_MAX,
  DECISION_QUESTIONS_MIN,
} from "./decision-questionnaire";

/** One omp host tool as `set_host_tools` takes it. */
export type HostToolDefinition = {
  name: string;
  label?: string;
  description: string;
  parameters: Record<string, unknown>;
  loadMode?: "essential" | "discoverable";
};

/** The `ask_decisions` tool, its fields asked for in `language` (English when none is chosen). */
export function askDecisionsTool(language: AgentLanguage | undefined): HostToolDefinition {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  return {
    name: ASK_DECISIONS_TOOL,
    label: "Анкета рішень",
    loadMode: "essential",
    description:
      "Ask the operator to decide several things at once: the questions open as one form («Анкета рішень») in the operator's session, and the call returns every answer together. " +
      "Use it whenever the operator has to choose, instead of asking in plain text and ending your turn. " +
      "A question the operator asks you is not a decision to put in a form: answer it in plain text first, and open the form only for what is still open after your answer, never in place of the answer. " +
      `Put every question whose answer does not depend on another open question into the same call (${DECISION_QUESTIONS_MIN}–${DECISION_QUESTIONS_MAX} questions); ask the questions that depend on these answers in the next call. ` +
      `Each question has a short header, the question itself, ${DECISION_OPTIONS_MIN}–${DECISION_OPTIONS_MAX} options with a one-line description of what choosing each means, and \`recommended\`: the index of the option you recommend. ` +
      "The operator sees a list of the decisions, each row a header beside the label of the chosen option, and opens one question at a time: the header names the decision, and the label reads as its answer. " +
      "The form numbers the options itself: put no number or letter into a label, even when a skill or a prompt tells you to number options (that rule is for questions asked in plain text). " +
      "`question` and `description` are shown as Markdown with their line breaks: use backticks for code, and give a long context as short paragraphs or a list, not as one block. " +
      "The form opens with your recommended option already selected, so the operator accepts it by leaving the question as it is: recommend the option you would choose yourself and say why in its description. " +
      "The operator may pick another option, add a comment to the chosen one, or answer in their own words. " +
      "The operator may also write you a message instead of filling in the form: the result then says so and carries the message — answer it, and ask again if a decision is still open. " +
      "When the operator asks you to put questions one at a time, use one question per call. " +
      "If the call fails because the session was interrupted, ask again. " +
      `Write every field in ${lang}; code, identifiers, file paths and commands stay as they are.`,
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: DECISION_QUESTIONS_MIN,
          maxItems: DECISION_QUESTIONS_MAX,
          description: "Independent questions: none of them depends on the answer to another.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "A short stable key of the question, e.g. `transport`." },
              header: { type: "string", maxLength: DECISION_HEADER_MAX, description: `The decision in a few words, at most ${DECISION_HEADER_MAX} characters: the question's title and its row in the form's list of decisions.` },
              question: { type: "string", description: "The question, with the context the operator needs to answer it. Shown as Markdown." },
              options: {
                type: "array",
                minItems: DECISION_OPTIONS_MIN,
                maxItems: DECISION_OPTIONS_MAX,
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "The option in a few words, with no number or letter of its own." },
                    description: { type: "string", description: "What choosing it means: its effect, cost or risk. Shown as Markdown." },
                  },
                  required: ["label", "description"],
                  additionalProperties: false,
                },
              },
              recommended: { type: "integer", minimum: 0, description: "The index in `options` of the option you recommend." },
            },
            required: ["id", "header", "question", "options", "recommended"],
            additionalProperties: false,
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
  };
}

