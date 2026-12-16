// apps/api/src/supervisor/kept-call.ts
// The «Анкета рішень» or «Крок для людини» a session waits on, as the registry's
// `pending_host_call` column holds it (docs/specs/2026-12-16-persist-decision-questionnaire.md):
// written when the form or step opens, cleared when it closes. A start that still finds one shows
// it again instead of continuing the cut turn, and the operator's answer reaches the agent as a
// message. A step is stored only while its command has not run: one cut mid-command is a cut turn.
import {
  HUMAN_STEP_METHOD,
  QUESTIONNAIRE_METHOD,
  readDecisionDraft,
  readDecisionQuestions,
  readHumanStep,
  type DecisionAnswer,
  type DecisionQuestion,
  type HumanStep,
  type RpcExtensionUIRequest,
} from "@kermanych/core";

export type KeptCall =
  | { kind: "questionnaire"; callId: string; toolCallId: string; questions: DecisionQuestion[]; draft?: DecisionAnswer[] }
  | { kind: "human_step"; callId: string; toolCallId: string; step: HumanStep };

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

// A stored value → a call, or undefined. Tolerant like every stored value: what a newer build (or
// a hand) wrote must degrade to «nothing kept», never to a form the UI cannot render.
export function readKeptCall(raw: string | undefined): KeptCall | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (!nonEmpty(o.callId) || !nonEmpty(o.toolCallId)) return undefined;
  const ids = { callId: o.callId, toolCallId: o.toolCallId };
  if (o.kind === "questionnaire") {
    const read = readDecisionQuestions({ questions: o.questions });
    if ("error" in read) return undefined;
    const draft = readDecisionDraft(read.questions, o.draft);
    return { kind: "questionnaire", ...ids, questions: read.questions, ...(draft ? { draft } : {}) };
  }
  if (o.kind !== "human_step" || typeof o.step !== "object" || o.step === null) return undefined;
  const read = readHumanStep(o.step);
  const place = (o.step as Record<string, unknown>).place;
  if ("error" in read || (place !== "worktree" && place !== "checkout")) return undefined;
  return { kind: "human_step", ...ids, step: { ...read.step, place } };
}

// The request the session shows for a kept call. `run`: the command the operator started after
// the restart, while it runs.
export function keptRequest(call: KeptCall, run?: { terminalId: string; ran: string }): RpcExtensionUIRequest {
  const base = { type: "extension_ui_request" as const, id: call.callId, restored: true };
  if (call.kind === "questionnaire") return { ...base, method: QUESTIONNAIRE_METHOD, questions: call.questions, ...(call.draft ? { draft: call.draft } : {}) };
  return { ...base, method: HUMAN_STEP_METHOD, step: { ...call.step, ...run } };
}
