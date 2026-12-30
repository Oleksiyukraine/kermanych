// The host tools of a managed session: `ask_decisions` of «Анкета рішень»
// (docs/specs/2026-12-02-decision-questionnaire.md), `hand_to_operator` of «Крок для людини»
// (docs/specs/2026-12-07-human-step.md) and `await_reply` of a question asked in plain text
// (docs/specs/2026-12-29-awaiting-reply.md). Apart from decision-questionnaire.ts because they read the
// agent language (language.ts → ste.ts), which the phone bundle must not pull in with the form
// helpers.
import { agentLanguageEnglishName, type AgentLanguage } from "./language";
import {
  ASK_DECISIONS_TOOL,
  DECISION_HEADER_MAX,
  DECISION_OPTIONS_MAX,
  DECISION_OPTIONS_MIN,
  DECISION_QUESTIONS_MAX,
  DECISION_QUESTIONS_MIN,
} from "./decision-questionnaire";
import { HAND_TO_OPERATOR_TOOL, HUMAN_STEP_TAIL_LINES } from "./human-step";
import { AWAIT_REPLY_MAX, AWAIT_REPLY_TOOL } from "./awaiting-reply";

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
      "The form asks; it does not report. Write your findings, explanation or answer as text before the call (the operator reads only your text, never your thinking), and give each question only the context needed to choose. " +
      "A question or a request the operator writes you (what something means, an explanation, a short or plain answer) is not a decision to put in a form: answer it in plain text first, and open the form only for what is still open after your answer, never in place of the answer. " +
      "When the operator asks for plain answers or no forms, ask in plain text from then on. " +
      `Put every question whose answer does not depend on another open question into the same call (${DECISION_QUESTIONS_MIN}–${DECISION_QUESTIONS_MAX} questions); ask the questions that depend on these answers in the next call. ` +
      `Each question has a short header, the question itself, ${DECISION_OPTIONS_MIN}–${DECISION_OPTIONS_MAX} options with a one-line description of what choosing each means, and \`recommended\`: the index of the option you recommend. ` +
      "The operator sees a list of the decisions, each row a header beside the label of the chosen option, and opens one question at a time: the header names the decision, and the label reads as its answer. " +
      "The form numbers the options itself: put no number or letter into a label, even when a skill or a prompt tells you to number options (that rule is for questions asked in plain text). " +
      "`question` and `description` are shown as Markdown with their line breaks: use backticks for code, and give a long context as short paragraphs or a list, not as one block. " +
      "The form opens with your recommended option already selected, so the operator accepts it by leaving the question as it is: recommend the option you would choose yourself and say why in its description. " +
      "The operator may pick another option, add a comment to the chosen one, or answer in their own words. " +
      "The operator may also write you a message instead of filling in the form: the result then says so and carries the message — reply to it in plain text and end your turn; open a form again only after the operator's next message leaves a decision open, or at once when the message asks you for a new or changed form. " +
      "When the operator asks you to put questions one at a time, use one question per call. " +
      "If the call fails because the session was interrupted, ask again — unless a later message says Kermanych kept the form and carries the operator's reply to it. " +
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

/** The `await_reply` tool, its text asked for in `language` (English when none is chosen). */
export function awaitReplyTool(language: AgentLanguage | undefined): HostToolDefinition {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  return {
    name: AWAIT_REPLY_TOOL,
    label: "Чекає відповіді",
    loadMode: "essential",
    description:
      "Say that your turn ends waiting for the operator: your final message asks them a question, wants a confirmation, or asks them to do something and report back (write «done», send a screenshot, save a key). " +
      "The session then stays marked as waiting for an answer until the operator replies; without the call it looks like a finished result, and the operator can miss the question. " +
      "Call it right before your final message, then write that message and end your turn. The call returns at once and puts nothing in front of the operator, so the message itself must hold the question or the request in full. " +
      "It does not replace the tools that wait by themselves: to let the operator choose between options use `ask_decisions` when you have it, and to have a shell command run use `hand_to_operator`. " +
      "Do not call it when the work is finished and you need nothing: an offer («tell me if you want more») is not a request. " +
      `Write \`ask\` in ${lang}.`,
    parameters: {
      type: "object",
      properties: {
        ask: { type: "string", description: `What you need from the operator, in one short plain sentence of at most ${AWAIT_REPLY_MAX} characters, e.g. «Confirm the task document so I can start».` },
      },
      required: ["ask"],
      additionalProperties: false,
    },
  };
}

/** The `hand_to_operator` tool, its prose fields asked for in `language` (English when none is chosen). */
export function handToOperatorTool(language: AgentLanguage | undefined): HostToolDefinition {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  return {
    name: HAND_TO_OPERATOR_TOOL,
    label: "Крок для людини",
    loadMode: "essential",
    description:
      "Hand the operator a shell command you cannot or must not run yourself, and get its result back: the operator sees the command in the session («Крок для людини»), may edit it, and runs it in a terminal inside Kermanych; the call returns once the command has ended. " +
      "Use it for a command that needs what you do not have: a password or passphrase typed at a prompt, `sudo`, an SSO or browser sign-in (`aws sso login`), credentials or production access withheld from you, an interactive client (`psql`, `aws ssm start-session`, `ssh`), or an action the operator must run themselves (`terraform apply`, `supabase db push` to a shared project). " +
      "Never use it for a command you could run with your own shell tool, and never instead of asking a question: to let the operator choose, ask. " +
      "When the command can only run somewhere this machine's terminal cannot reach (another machine's console, a web page), say so in a message instead. " +
      "One step per call. `command` is run as given by the operator's login shell (`$SHELL -l -i -c`; zsh on macOS unless the operator changed it, so write commands that run in zsh as well as bash, e.g. `printf 'Password: '; read -s p` rather than bash's `read -p`), several lines allowed; pagers are off (`PAGER=cat`, `AWS_PAGER=`). " +
      "`cwd` is an absolute directory: the session's worktree (the default), the project's main checkout, or a folder inside either — the main checkout is where git-ignored state such as `supabase/.temp` or `.terraform/` lives. Any other directory is refused. To work on a remote server, the command itself connects (`aws ssm start-session …`, `ssh …`). " +
      "`purpose` says in a sentence why the operator should run it and what it will change; `expected` (optional) says what output means it worked. " +
      `The result gives the command as actually run (and says when the operator edited it), its exit code, and the last ${HUMAN_STEP_TAIL_LINES} lines of what it printed; a non-zero exit code is a normal result, read it. ` +
      "The operator may write you a message instead of running the command: the result then says so and carries the message — answer it. " +
      "If the call fails because the session was interrupted, hand the step over again — unless a later message says Kermanych kept the step and carries its result. " +
      `Write \`purpose\` and \`expected\` in ${lang}; the command stays as it is.`,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to run, exactly as the operator should run it." },
        cwd: { type: "string", description: "The absolute directory to run it in: the session's worktree, the project's main checkout, or a folder inside either." },
        purpose: { type: "string", description: "Why the operator should run it and what it changes, in a sentence or two. Shown as Markdown." },
        expected: { type: "string", description: "What output means it worked. Optional." },
      },
      required: ["command", "cwd", "purpose"],
      additionalProperties: false,
    },
  };
}

