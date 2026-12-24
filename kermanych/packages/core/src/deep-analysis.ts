// «Глибокий аналіз» — the second way to start a task (docs/specs/2026-10-08-deep-analysis-task.md).
// The same agent as «Нова задача»; only its opening turn differs: the task arrives wrapped in
// this prompt, which holds the code back until the operator has been interviewed, the
// decisions are written down and the operator has approved them.

import { DELEGATE_TOOL } from "./delegation";
import { DOCS_LAYOUT } from "./doc-policy";

// The default skill that carries the method, resolved by name like the documentation skills,
// so a project, workspace or repository override wins (SkillsService.assignedForNames).
export const DEEP_ANALYSIS_SKILL = "deep-analysis";

// The opening prompt of a deep-analysis session. The caller appends the resolved skill block;
// the steps below are a complete ask on their own, because that block is empty whenever the
// skill cannot be resolved (offline cloud, unreadable repository). `questionnaire`: the machine's
// «Анкета рішень» switch (QuestionnaireSettings) — off, step 2 asks one question per message, as
// before the questionnaire, and says so over the skill block's waves. `delegate`: the session may
// hand tasks over (core mayDelegate) — then another agent implements by default, and the operator's
// launch of the proposal is the approval (docs/specs/2026-12-24-agent-task-delegation.md, decision 14).
export function deepAnalysisPrompt(task: string, opts: { questionnaire: boolean; delegate: boolean }): string {
  return [
    "This task was filed as «Глибокий аналіз» (deep analysis): discuss and document it first, and do not change any code until the operator approves the written decisions.",
    "",
    "1. Study the code and documentation the task touches. Never ask the operator what the repository can answer.",
    opts.questionnaire
      ? "2. Interview the operator until every decision is settled, in waves: put the independent questions of one step into one form, each with the options you see and your recommended answer, and ask the questions that depend on those answers in the next wave. Use `ask_decisions` if you have it, else your harness's tool for asking the user with several questions in one call; otherwise ask in plain text and end the turn. Ask one question at a time only when the operator asks for it. When the operator asks you a question, answer it in plain text first; a form never replaces the answer."
      : "2. Interview the operator until every decision is settled: one question per message, each with the options you see and your recommended answer. Use your harness's tool for asking the user if it has one, with one question per call; otherwise ask in plain text and end the turn. When the operator asks you a question, answer it in plain text first; a form never replaces the answer. The operator chose one question at a time: this overrides any instruction below to ask in waves or several questions at once.",
    `3. Write the task document (\`${DOCS_LAYOUT.specs}/YYYY-MM-DD-<topic>.md\` unless this project's documentation policy names another place), commit it on this branch${opts.delegate ? " and summarise the decisions" : ", summarise the decisions and ask for an explicit go-ahead"}.`,
    ...(opts.delegate
      ? [
          `4. By default another agent implements it, with a clean context and usually on a cheaper model: in the same turn propose the work with \`${DELEGATE_TOOL}\`, with the task document in \`documents\`, and end the turn. The operator's launch is the go-ahead, so do not ask for a second one. When the work does not fit one reviewable pull request, split it into tasks that each leave the product working, and propose the next one when the result of the previous one comes.`,
          "5. Offer to implement it here yourself instead, and wait for an explicit go-ahead, when the change is small (a few files), when its result is judged by eye and will take rounds with the operator (look, layout, wording), or when the operator wants it here. Say in one sentence which way you chose and why. When the operator tells you to do here what you have already proposed, that is the go-ahead: remind them to reject the proposal.",
        ]
      : ["4. Implement only after the operator approves, following the document."]),
    "",
    `The \`${DEEP_ANALYSIS_SKILL}\` skill describes each step.`,
    "",
    "## Task",
    "",
    task,
  ].join("\n");
}
