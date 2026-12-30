// «Розслідування» (docs/specs/2026-12-14-investigation-card.md): the texts its launch builds and
// the gate's verdict.
import { describe, expect, it } from "vitest";
import { checkoutLine, gateRefusals, investigationHoles, isInvestigationCard } from "../src/investigation";

describe("checkoutLine", () => {
  it("says how far the checkout is from the base, both ways", () => {
    expect(checkoutLine({ branch: "feature/x", sha: "abc1234", ref: "origin/dev", behind: 16, ahead: 0 })).toBe(
      "The project's checkout is on branch `feature/x` at `abc1234`, 16 commit(s) behind `origin/dev` as of the last fetch: the code you read may differ from what the environment runs.",
    );
    expect(checkoutLine({ branch: "feature/x", sha: "abc1234", ref: "dev", behind: 0, ahead: 2 })).toContain("2 commit(s) ahead of `dev`");
    expect(checkoutLine({ branch: "feature/x", sha: "abc1234", ref: "origin/dev", behind: 3, ahead: 2 })).toContain("3 commit(s) behind and 2 commit(s) ahead of `origin/dev`");
  });

  it("says level, a detached HEAD, and an unknown base plainly", () => {
    expect(checkoutLine({ branch: "dev", sha: "abc1234", ref: "origin/dev", behind: 0, ahead: 0 })).toContain("level with `origin/dev`");
    expect(checkoutLine({ sha: "abc1234", behind: 0, ahead: 0 })).toBe(
      "The project's checkout is on a detached HEAD at `abc1234`; the base branch the environment runs is unknown.",
    );
  });
});

describe("gateRefusals", () => {
  it("refuses every ticked server whose check failed or is missing, and nothing else", () => {
    const refused = gateRefusals(["db", "logs", "auth", "token", "lost"], {
      db: { ok: true, tools: [], ms: 1 },
      logs: { ok: false, error: "HTTP 500", stderr: [], ms: 1 },
      auth: { ok: false, error: "HTTP 401", auth: true, stderr: [], ms: 1 },
      token: { ok: false, error: "HTTP 401: Invalid access token", token: { var: "DB_TOKEN" }, stderr: [], ms: 1 },
      docs: { ok: false, error: "unticked", stderr: [], ms: 1 },
    });
    expect(refused).toEqual([
      { name: "logs", error: "HTTP 500" },
      { name: "auth", error: "HTTP 401", auth: true },
      { name: "token", error: "HTTP 401: Invalid access token", token: { var: "DB_TOKEN" } },
      { name: "lost", error: "not checked" },
    ]);
  });
});

describe("investigationHoles", () => {
  it("lists the servers with their tools and the card", () => {
    const holes = investigationHoles("Ордер 51234", [{ name: "dev-db", tools: ["query"] }, { name: "logs", tools: [] }], undefined);
    expect(holes).toEqual({
      task: "Ордер 51234",
      servers: "- `dev-db`: query\n- `logs`",
      checkout: "The project's checkout state could not be read.",
    });
  });
});

it("knows the card by its kind", () => {
  expect(isInvestigationCard({ kind: "investigation" })).toBe(true);
  expect(isInvestigationCard({ kind: "worktree-setup" })).toBe(false);
  expect(isInvestigationCard({})).toBe(false);
});
