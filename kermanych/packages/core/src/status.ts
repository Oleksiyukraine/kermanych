import type { RestartHold } from "./restart-resume";
import type { RpcEvent, SessionStatus } from "./types";

export type StatusState = { status: SessionStatus; currentTool?: string; prior?: SessionStatus };
export const INITIAL_STATUS: StatusState = { status: "queued" };
// `questionnaire` / `human_step`: Kermanych's «Анкета рішень» and «Крок для людини», fed to the
// reducer by the api when an `ask_decisions` / `hand_to_operator` host call starts
// (docs/specs/2026-12-02-decision-questionnaire.md, docs/specs/2026-12-07-human-step.md).
export const INTERACTIVE_UI_METHODS: Record<string, true> = { select: true, confirm: true, input: true, editor: true, questionnaire: true, human_step: true };

// Active = the omp process is mid-work or blocked on the user; archiving these is refused.
// Broader than a "running" bucket: waiting_input counts as active here. Check with
// ACTIVE_STATUSES.includes(status).
export const ACTIVE_STATUSES: readonly SessionStatus[] = ["queued", "thinking", "tool", "waiting_input"];

// The work is not over: a turn runs or waits on the operator (ACTIVE_STATUSES), or the plan's
// usage limit paused it and Kermanych continues it once the limit resets
// (docs/specs/2026-12-03-usage-limit-pause.md). A card in one of these is still being worked on:
// it is not launched a second time, and nothing else sends it a turn of its own.
export const UNFINISHED_STATUSES: readonly SessionStatus[] = [...ACTIVE_STATUSES, "paused_limit"];

// Statuses worth a native notification: the agent needs the operator, or it finished.
// `in_review` is the PR half of "it finished" — the branch is pushed and a human now owes
// it a review, which is exactly the moment the operator has to hear about.
export const NOTIFY_STATUSES: readonly SessionStatus[] = ["waiting_input", "error", "conflict", "done", "in_review"];

// True only on a transition INTO a notify status (never on same-status repeats),
// so callers fire one notification per meaningful change.
export function shouldNotify(prev: SessionStatus | undefined, next: SessionStatus): boolean {
  return prev !== next && NOTIFY_STATUSES.includes(next);
}

/**
 * The agent's turn is over and it waits for the operator's reply to a question or a request asked
 * in plain text (docs/specs/2026-12-29-awaiting-reply.md). THE rule every surface reads: the
 * project marks, the Dock, the order of «Агенти», the notifications, the phone and ЦУК.
 */
export function awaitsReply(s: { status: SessionStatus; awaitingReply?: unknown }): boolean {
  return !!s.awaitingReply && (s.status === "done" || s.status === "in_review");
}

/**
 * The status as the operator reads it: a turn that ended on a question waits for an answer exactly
 * like an open «Анкета рішень», so it is worded, coloured and ordered as `waiting_input`. For
 * showing only — the session itself is settled: it can be messaged, finished, archived.
 */
export function shownStatus(s: { status: SessionStatus; awaitingReply?: unknown }): SessionStatus {
  return awaitsReply(s) ? "waiting_input" : s.status;
}

/**
 * An error of the model's provider ended the agent's turn
 * (docs/specs/2026-12-31-stop-session-on-provider-error.md). The session rests at `stopped` like
 * any interrupted one, but the operator did not stop it: every surface that marks, orders or
 * announces a failure counts it as one.
 */
export function turnFailed(s: { status: SessionStatus; restartHold?: RestartHold }): boolean {
  return s.status === "stopped" && s.restartHold === "failed";
}

export function reduceStatus(s: StatusState, e: RpcEvent): StatusState {
  switch (e.type) {
    case "agent_start":
    case "turn_start":
    case "message_start":
    case "message_update":
    case "message_end":
      return { status: "thinking" };
    case "tool_execution_start": {
      const toolName = "toolName" in e && typeof e.toolName === "string" ? e.toolName : undefined;
      return { status: "tool", currentTool: toolName };
    }
    case "tool_execution_end":
      return { status: "thinking" };
    case "extension_ui_request": {
      const method = "method" in e && typeof e.method === "string" ? e.method : undefined;
      return method !== undefined && INTERACTIVE_UI_METHODS[method] === true
        ? { status: "waiting_input", prior: s.status === "waiting_input" ? s.prior : s.status }
        : s;
    }
    case "agent_end": {
      const isTerminal = "isTerminal" in e ? e.isTerminal : undefined;
      return isTerminal === false ? s : { status: "done" };
    }
    default:
      return s;
  }
}
