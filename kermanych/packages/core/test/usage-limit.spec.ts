import { describe, expect, test } from "vitest";
import { limitClock, limitStopOf } from "../src/usage-limit";

// The error text omp records for an Anthropic plan limit, verbatim from a session file.
const ANTHROPIC_429 =
  '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."},"request_id":"req_011CdhNX15aPdbeCdrmy3rGH"} retry-after-ms=6452000';

describe("limitStopOf", () => {
  test("a 429 turn with retry-after names the provider's wait from the message's own time", () => {
    expect(limitStopOf({ role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: ANTHROPIC_429, timestamp: 1_000 })).toEqual({
      at: 1_000,
      retryAfterMs: 6_452_000,
    });
  });

  test("the error text alone is enough when omp sent no status", () => {
    expect(limitStopOf({ role: "assistant", stopReason: "error", errorMessage: "usage_limit_reached: try again later" }, 5)).toEqual({ at: 5 });
  });

  test("other errors, ends and roles are not a limit stop", () => {
    expect(limitStopOf({ role: "assistant", stopReason: "error", errorMessage: "Anthropic stream error (overloaded_error): Overloaded" })).toBeUndefined();
    expect(limitStopOf({ role: "assistant", stopReason: "stop", errorStatus: 429, errorMessage: ANTHROPIC_429 })).toBeUndefined();
    expect(limitStopOf({ role: "toolResult", stopReason: "error", errorStatus: 429 })).toBeUndefined();
    expect(limitStopOf(undefined)).toBeUndefined();
  });

  test("an attempt omp retried itself is not a stop", () => {
    for (const status of ["superseded", "recovered"])
      expect(limitStopOf({ role: "assistant", stopReason: "error", errorStatus: 429, errorMessage: ANTHROPIC_429, retryRecovery: { status } })).toBeUndefined();
  });
});

describe("limitClock", () => {
  test("today's time alone, another day's with its date", () => {
    const now = new Date(2026, 11, 3, 10, 0);
    expect(limitClock(new Date(2026, 11, 3, 14, 5), now)).toBe("14:05");
    expect(limitClock(new Date(2026, 11, 4, 1, 7), now)).toBe("04.12 01:07");
  });
});
