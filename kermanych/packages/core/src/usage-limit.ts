// «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): a turn the plan's usage limit
// cut is a pause, not an end. The session rests at `paused_limit` and Kermanych sends it
// LIMIT_RESUME_PROMPT once the limit resets.

// Why a pause has no timer: the switch in Settings is off, LIMIT_AUTO_RESUME_MAX automatic
// continues ran in a row without a human, or the operator cancelled this one.
export type LimitHold = "setting" | "cap" | "cancelled";

// A session's pause, present only while its status is `paused_limit`. `resumeAt`: when the limit
// resets (ISO) — the continue goes out LIMIT_RESUME_GRACE_MS later unless `hold` is set.
// `pausedAt`: when the turn stopped, the order paused sessions continue in.
export type LimitPause = { resumeAt: string; pausedAt: string; hold?: LimitHold };

// The automatic continues one session gets in a row before a human has to step in.
export const LIMIT_AUTO_RESUME_MAX = 3;
// After the reset, so the provider's window has really turned over.
export const LIMIT_RESUME_GRACE_MS = 60_000;
// The pause when neither the error nor `omp usage` names a reset.
export const LIMIT_RESUME_FALLBACK_MS = 30 * 60_000;

export const LIMIT_RESUME_PROMPT = "The plan's usage limit has reset. Continue the work from where you stopped.";

// The fields of omp's assistant message this reads (a `message_end` frame or a history message).
export type LimitStopMessage = {
  role?: string;
  stopReason?: string;
  errorStatus?: number;
  errorMessage?: string;
  timestamp?: number;
  retryRecovery?: { status?: string };
};

// `at`: when the turn stopped (ms); `retryAfterMs`: the provider's own wait, when it named one.
export type LimitStop = { at: number; retryAfterMs?: number };

const LIMIT_ERROR = /rate_limit_error|usage_limit_reached|^\s*429\b/i;
const RETRY_AFTER = /retry-after-ms=(\d+)/;

// An assistant message that ended in an error. One omp superseded by its own retry is not: the
// turn went on.
export function unrecoveredError(m: LimitStopMessage | undefined): m is LimitStopMessage {
  if (!m || m.role !== "assistant" || m.stopReason !== "error") return false;
  const recovery = m.retryRecovery?.status;
  return recovery !== "superseded" && recovery !== "recovered";
}

// Whether this assistant message is a turn the plan's usage limit stopped.
export function limitStopOf(m: LimitStopMessage | undefined, now = Date.now()): LimitStop | undefined {
  if (!unrecoveredError(m)) return undefined;
  const text = m.errorMessage ?? "";
  if (m.errorStatus !== 429 && !LIMIT_ERROR.test(text)) return undefined;
  const at = typeof m.timestamp === "number" && Number.isFinite(m.timestamp) ? m.timestamp : now;
  const wait = RETRY_AFTER.exec(text);
  const retryAfterMs = wait ? Number(wait[1]) : undefined;
  return { at, ...(retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}) };
}

// The wall-clock time a notice names, in the machine's own zone: «14:05» today, «04.12 14:05»
// on another day. Digits only, so one string reads in every UI language.
export function limitClock(at: Date, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return sameDay ? time : `${pad(at.getDate())}.${pad(at.getMonth() + 1)} ${time}`;
}
