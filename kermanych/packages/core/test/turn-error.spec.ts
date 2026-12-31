import { describe, expect, it } from "vitest";
import { turnFailed } from "../src/status";
import { TURN_ERROR_MAX, turnErrorOf } from "../src/turn-error";

const failed = (errorMessage?: string, more: object = {}) => ({ role: "assistant", stopReason: "error", ...(errorMessage === undefined ? {} : { errorMessage }), ...more });

describe("turnErrorOf", () => {
  it("reads the provider's words, without omp's pointer to its own request dump", () => {
    // The frame omp 19.9.0 sends for a model the provider refuses.
    const text = "400 The model `nope` is not valid (type=invalid_request_error)\nraw-http-request=/Users/me/.omp/logs/http-400-requests/1.json";
    expect(turnErrorOf(failed(text, { errorStatus: 400 }))).toEqual({ reason: "400 The model `nope` is not valid (type=invalid_request_error)" });
  });

  it("is an error without a reason when omp gave no words", () => {
    expect(turnErrorOf(failed())).toEqual({});
    expect(turnErrorOf(failed("  \n"))).toEqual({});
  });

  it("cuts a long answer", () => {
    const { reason } = turnErrorOf(failed("x".repeat(TURN_ERROR_MAX * 3)))!;
    expect(reason).toHaveLength(TURN_ERROR_MAX);
    expect(reason!.endsWith("…")).toBe(true);
    expect(turnErrorOf(failed("x".repeat(TURN_ERROR_MAX)))!.reason).toBe("x".repeat(TURN_ERROR_MAX));
  });

  it("is not the plan's usage limit, a recovered attempt, an abort or a normal end", () => {
    expect(turnErrorOf(failed("429 rate_limit_error", { errorStatus: 429 }))).toBeUndefined();
    for (const status of ["superseded", "recovered"]) expect(turnErrorOf(failed("Overloaded", { retryRecovery: { status } }))).toBeUndefined();
    expect(turnErrorOf({ role: "assistant", stopReason: "aborted", errorMessage: "Request was aborted" })).toBeUndefined();
    expect(turnErrorOf({ role: "assistant", stopReason: "stop" })).toBeUndefined();
    expect(turnErrorOf({ role: "toolResult", stopReason: "error" })).toBeUndefined();
    expect(turnErrorOf(undefined)).toBeUndefined();
  });
});

describe("turnFailed", () => {
  it("tells the provider's error from every other stop, while the session rests on it", () => {
    expect(turnFailed({ status: "stopped", restartHold: "failed" })).toBe(true);
    expect(turnFailed({ status: "stopped" })).toBe(false);
    expect(turnFailed({ status: "stopped", restartHold: "died" })).toBe(false);
    expect(turnFailed({ status: "thinking", restartHold: "failed" })).toBe(false);
    expect(turnFailed({ status: "error", restartHold: "failed" })).toBe(false);
  });
});
