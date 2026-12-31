import { limitStopOf, unrecoveredError, type LimitStopMessage } from "./usage-limit";

// A turn an error of the model's provider ended (docs/specs/2026-12-31-stop-session-on-provider-error.md):
// an invalid model, a provider that is down, a stream that broke once omp's own retries ran out. omp
// ends it with an ordinary terminal `agent_end`; only its last assistant message says that it failed.

// The longest text of the provider's error Kermanych keeps: an answer may be a whole HTML page.
export const TURN_ERROR_MAX = 600;

// The reason a record names when omp gave no words of the provider's.
export const TURN_ERROR_UNKNOWN = "the model's provider returned an error";

/** `reason`: the provider's own words; absent when omp gave none. */
export type TurnError = { reason?: string };

// omp's pointer to its dump of the request, a path on this machine: no words of the provider's.
const LOCAL_LINE = /^raw-http-request=.*$/gm;

/**
 * Whether this assistant message ends its turn in an error of the provider. Not the plan's usage
 * limit (`limitStopOf`), which pauses the session, nor an attempt omp's own retry went on from.
 */
export function turnErrorOf(m: LimitStopMessage | undefined): TurnError | undefined {
  if (!unrecoveredError(m) || limitStopOf(m)) return undefined;
  const text = (m.errorMessage ?? "").replace(LOCAL_LINE, "").trim();
  if (!text) return {};
  return { reason: text.length > TURN_ERROR_MAX ? `${text.slice(0, TURN_ERROR_MAX - 1).trimEnd()}…` : text };
}
