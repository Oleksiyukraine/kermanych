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

/**
 * How many of the tasks the session's agent proposed («Доручення») still wait for the operator to
 * launch or reject them (docs/specs/2027-01-02-surface-pending-delegations.md). THE rule every surface
 * reads. A finished or archived author is done with: its proposals call nobody.
 */
export function waitingDelegations(s: { status: SessionStatus; archived?: boolean; delegations?: { proposed: number } }): number {
  return s.status === "merged" || s.archived ? 0 : (s.delegations?.proposed ?? 0);
}

/**
 * How long a working turn may give no sign of life (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md).
 * `STALL_BANNER_MS`: the open pane says so and offers «Перезапустити». `STALL_NOTIFY_MS`: the api
 * marks the session (`Session.stalled`) and the operator is notified, wherever they are.
 */
export const STALL_BANNER_MS = 60_000;
export const STALL_NOTIFY_MS = 5 * 60_000;

/**
 * THE definition of silence, for the api's watchdog and every surface: milliseconds since a working
 * (`thinking` / `tool`) turn last gave a sign of life, 0 for any other session. The api keeps the
 * clock (`lastEventAt`): the agent's own events move it, and so does the time omp is busy with what
 * gives no events — a tool, a background job, a compaction, a wait before a retry.
 */
export function silentMs(s: { status?: SessionStatus; lastEventAt?: number }, now: number): number {
  const works = s.status === "thinking" || s.status === "tool";
  return works && s.lastEventAt ? Math.max(0, now - s.lastEventAt) : 0;
}

/** The turn looks stuck to whoever has it on screen: silent past the banner's threshold, or already marked by the api. */
export function looksStalled(s: { status: SessionStatus; lastEventAt?: number; stalled?: true }, now: number): boolean {
  return s.stalled === true || silentMs(s, now) >= STALL_BANNER_MS;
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
