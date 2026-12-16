// «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md): a turn
// Kermanych's own restart cut — a quit, an update, a crash — is not over. Once the app is up
// again it sends the session RESTART_RESUME_PROMPT.

// Why a cut turn was not continued: the switch in Settings is off, or RESTART_RESUME_MAX
// automatic continues ran in a row.
export type RestartHold = "setting" | "cap";

export function isRestartHold(v: unknown): v is RestartHold {
  return v === "setting" || v === "cap";
}

// The automatic continues one session gets in a row. A turn that ends by itself, or a message
// from the operator, starts the count over; a turn that takes the app down every time it is
// continued stops here.
export const RESTART_RESUME_MAX = 3;

// Model-facing, so English. It names Kermanych for what it is: a native harness has never heard
// of it.
export const RESTART_RESUME_PROMPT =
  "Kermanych, the app that runs this session, was restarted while you were working, and your turn was cut off. The last tool call may not have finished, and anything you had running (a command, a dev server, a question to the operator) is gone. Check the state you left the work in, then continue from where you stopped. If nothing was left to do, say so in one line.";

// «Анкета рішень» or «Крок для людини» the restart cut
// (docs/specs/2026-12-16-persist-decision-questionnaire.md): Kermanych kept the open form or step
// and showed it again, so the turn is not continued with RESTART_RESUME_PROMPT. omp has already
// ended the call with an error, so the operator's reply goes in as this message instead of the
// call's result. `reply`: what the call would have returned.
export function keptCallPrompt(tool: "ask_decisions" | "hand_to_operator", reply: string): string {
  const form = tool === "ask_decisions";
  return [
    `Kermanych, the app that runs this session, was restarted while your \`${tool}\` call waited for the operator, so that call ended with an error and your turn was cut off. ` +
      `Kermanych kept the ${form ? "form" : "step"} and showed it to the operator again after the restart. This is the operator's reply to it: treat it as that call's result, and do not ${form ? "ask the same questions" : "hand the same step over"} again. ` +
      "Anything else you had running when the app restarted (a command, a dev server) is gone: check it before you rely on it.",
    "",
    reply,
  ].join("\n");
}

// «Продовжити» on a `stopped` session the restart did not cut (the operator's ■, a stopped run):
// the operator asks the agent to go on. A cut one gets RESTART_RESUME_PROMPT from the same button.
export const STOPPED_RESUME_PROMPT =
  "Your turn was stopped earlier, and the operator now asks you to continue. The last tool call may not have finished. Check the state you left the work in, then continue from where you stopped. If nothing was left to do, say so in one line.";
