import { describe, it, expect } from "vitest";
import { instructionHeadline, kermanychMessagePrompt, unwrapKermanychMessage } from "../src/kermanych-message";

describe("Kermanych's own message", () => {
  it("unwraps to the instruction it wrapped", () => {
    expect(unwrapKermanychMessage(kermanychMessagePrompt("Open a PR.\n\nThen stop."))).toBe("Open a PR.\n\nThen stop.");
  });

  it("is not found in a message that only mentions Kermanych", () => {
    expect(unwrapKermanychMessage("[Kermanych instruction] typed by hand")).toBeNull();
    expect(unwrapKermanychMessage(`quote: ${kermanychMessagePrompt("x")}`)).toBeNull();
  });

  it("folds to its first non-empty line", () => {
    expect(instructionHeadline("\n\n  Open a pull request for `b`.  \n\nMore.")).toBe("Open a pull request for `b`.");
    expect(instructionHeadline("   \n")).toBe("");
  });
});
