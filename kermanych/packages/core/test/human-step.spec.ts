import { describe, expect, it } from "vitest";
import {
  HUMAN_STEP_TAIL_BYTES,
  HUMAN_STEP_TAIL_LINES,
  humanStepMessageResultText,
  humanStepPlace,
  humanStepResultText,
  humanStepTail,
  readHumanStep,
  type HumanStep,
} from "../src/index";

// «Крок для людини» (docs/specs/2026-12-07-human-step.md): the call's checks, where it runs, and
// what the agent reads back.
describe("readHumanStep", () => {
  const ok = { command: " supabase db push ", cwd: "/repo/app/", purpose: "Apply the migration.", expected: " Finished " };

  it("keeps a valid step, trimmed", () => {
    expect(readHumanStep(ok)).toEqual({ step: { command: "supabase db push", cwd: "/repo/app", purpose: "Apply the migration.", expected: "Finished" } });
  });

  it.each([
    [{ ...ok, command: "  " }, "`command`"],
    [{ ...ok, cwd: "repo/app" }, "absolute"],
    [{ ...ok, cwd: "/repo/../etc" }, "`..`"],
    [{ ...ok, purpose: "" }, "`purpose`"],
    [{ ...ok, expected: 3 }, "`expected`"],
  ])("refuses %j", (args, reason) => {
    const read = readHumanStep(args);
    expect("error" in read && read.error).toContain(reason);
  });
});

describe("humanStepPlace", () => {
  const roots = [
    { path: "/p/app", place: "checkout" as const },
    { path: "/p/app/.worktrees/feature/x", place: "worktree" as const },
  ];

  it("names the deepest root the directory lies in", () => {
    expect(humanStepPlace("/p/app/.worktrees/feature/x/infra", roots)).toBe("worktree");
    expect(humanStepPlace("/p/app/supabase", roots)).toBe("checkout");
    expect(humanStepPlace("/p/app", roots)).toBe("checkout");
  });

  it("refuses a directory outside every root, a sibling with a shared prefix included", () => {
    expect(humanStepPlace("/p/application", roots)).toBeUndefined();
    expect(humanStepPlace("/etc", roots)).toBeUndefined();
  });
});

describe("humanStepTail", () => {
  it("strips ANSI and blank edges", () => {
    expect(humanStepTail(["", "\x1b[32mok\x1b[0m   ", "done", "", ""])).toEqual({ text: "ok\ndone", cut: false });
  });

  it("keeps the last lines and says it cut", () => {
    const lines = Array.from({ length: HUMAN_STEP_TAIL_LINES + 5 }, (_, i) => `line ${i}`);
    const tail = humanStepTail(lines);
    expect(tail.cut).toBe(true);
    expect(tail.text.split("\n")).toHaveLength(HUMAN_STEP_TAIL_LINES);
    expect(tail.text.startsWith("line 5\n")).toBe(true);
  });

  it("caps the bytes from the front, starting on a whole line", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `${i} ${"я".repeat(200)}`);
    const tail = humanStepTail(lines);
    expect(new TextEncoder().encode(tail.text).length).toBeLessThanOrEqual(HUMAN_STEP_TAIL_BYTES);
    expect(tail.text).toMatch(/^\d+ я/);
    expect(tail.text.endsWith(`99 ${"я".repeat(200)}`)).toBe(true);
  });
});

describe("humanStepResultText", () => {
  const step: HumanStep = { command: "aws sso login", cwd: "/p/app", place: "checkout", purpose: "Sign in." };

  it("gives the command, the directory, the exit code and the output", () => {
    const text = humanStepResultText(step, "aws sso login", { exitCode: 0, tail: { text: "Successfully logged in", cut: false } });
    expect(text).toContain("in /p/app (the project's main checkout)");
    expect(text).toContain("Command:\naws sso login");
    expect(text).toContain("Exit code: 0.");
    expect(text).toContain("Its output:\nSuccessfully logged in");
    expect(text).not.toContain("edited");
  });

  it("says when the operator edited the command, and a signal and no output", () => {
    const text = humanStepResultText(step, "aws sso login --profile prod", { exitCode: 0, signal: 2, tail: { text: "", cut: false } });
    expect(text).toContain("edited by the operator before running it:\naws sso login --profile prod");
    expect(text).toContain("You had handed over:\naws sso login");
    expect(text).toContain("Exit code: 130 — ended by signal 2 (SIGINT: the operator pressed Ctrl+C).");
    expect(text).toContain("It printed nothing.");
  });

  it("carries the operator's message verbatim", () => {
    expect(humanStepMessageResultText("не той профіль")).toContain("did not run the command and wrote this message instead:\n\nне той профіль");
  });
});
