import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TEST_RUN_IMAGE_BUCKET, TestScenarioCycleError, TestScenarioMissingError } from "@kermanych/core";
import {
  TestScenarioInUseError,
  createTestScenario,
  deleteTestRun,
  deleteTestScenario,
  deletedTestRuns,
  fileTestRunIssues,
  testRunImageUrls,
  toTestRun,
  toTestRunRow,
  toTestScenario,
  updateTestScenario,
} from "../src/testing";

type Op = [string, ...unknown[]];
type Query = { table: string; ops: Op[] };
type Result = { data: unknown; error: { message: string; code?: string } | null };

// The same thenable query fake as tasks.spec.ts, plus a storage fake recording each bucket call.
function fakeClient(results: Result[], storage: { list?: string[]; signed?: { path: string; signedUrl: string | null }[] } = {}) {
  const queries: Query[] = [];
  const storageCalls: [string, string, ...unknown[]][] = [];
  const client = {
    from(table: string) {
      const q: Query = { table, ops: [] };
      queries.push(q);
      const result = results[queries.length - 1] ?? { data: null, error: null };
      const builder: Record<string, unknown> = {
        then: (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve),
      };
      for (const op of ["select", "insert", "upsert", "update", "delete", "eq", "in", "order", "limit", "single", "maybeSingle"]) {
        builder[op] = (...args: unknown[]) => {
          q.ops.push([op, ...args]);
          return builder;
        };
      }
      return builder;
    },
    storage: {
      from(bucket: string) {
        return {
          async list(folder: string) {
            storageCalls.push([bucket, "list", folder]);
            return { data: (storage.list ?? []).map((name) => ({ name })), error: null };
          },
          async remove(paths: string[]) {
            storageCalls.push([bucket, "remove", paths]);
            return { data: [], error: null };
          },
          async createSignedUrls(paths: string[], expiresIn: number) {
            storageCalls.push([bucket, "sign", paths, expiresIn]);
            return { data: storage.signed ?? [], error: null };
          },
        };
      },
    },
  } as unknown as SupabaseClient;
  return { client, queries, storageCalls };
}

const scenarioRow = {
  id: "s1",
  project_id: "p1",
  title: "Створити товар",
  description: "увійти і створити товар",
  steps: [
    { id: "a", kind: "scenario", scenarioId: "s0" },
    { id: "b", kind: "action", text: "Створити товар", expected: "товар у списку" },
    { id: "", kind: "action", text: "no id" },
    { id: "c", kind: "action", text: "no expected" },
  ],
  cleanup: null,
  created_by: "u1",
  updated_by: null,
  created_at: "2026-12-02T10:00:00.000Z",
  updated_at: "2026-12-02T10:00:00.000Z",
};

const runRow = {
  id: "r1",
  project_id: "p1",
  scenario_id: "s1",
  scenario_title: "Створити товар",
  started_by: "u1",
  target: { kind: "branch", branch: "main", commit: "abc" },
  status: "failed" as const,
  plan: { main: [{ kind: "action", id: "1", text: "x", expected: "y" }] },
  problems: [{ id: "p1", title: "Console error", details: "TypeError", at: "2026-12-02T10:05:00.000Z" }, "junk"],
  summary: "One step failed.",
  error: null,
  session_id: "sess-1",
  started_at: "2026-12-02T10:00:00.000Z",
  finished_at: "2026-12-02T10:06:00.000Z",
  test_run_filings: [
    { ref: "1", target: { kind: "board", taskId: "t9" } },
    { ref: "p1", target: { kind: "jira", key: "KER-1", url: "https://x.atlassian.net/browse/KER-1" } },
    { ref: "p2", target: { kind: "jira", key: "KER-2", url: "not a url" } },
  ],
};

describe("toTestScenario", () => {
  it("maps the row and keeps only well-formed steps; a non-array cleanup reads as none", () => {
    expect(toTestScenario(scenarioRow)).toEqual({
      id: "s1",
      projectId: "p1",
      title: "Створити товар",
      description: "увійти і створити товар",
      steps: [
        { id: "a", kind: "scenario", scenarioId: "s0" },
        { id: "b", kind: "action", text: "Створити товар", expected: "товар у списку" },
        { id: "c", kind: "action", text: "no expected", expected: "" },
      ],
      cleanup: [],
      createdBy: "u1",
      updatedBy: null,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
  });

  it("names the exploratory run it was saved from, when there is one", () => {
    expect(toTestScenario({ ...scenarioRow, source_run_id: "r7" }).sourceRunId).toBe("r7");
    expect(toTestScenario({ ...scenarioRow, source_run_id: null })).not.toHaveProperty("sourceRunId");
  });
});

describe("toTestRun", () => {
  it("maps the row, fills a missing plan section, drops malformed problems and unusable filings", () => {
    expect(toTestRun(runRow)).toEqual({
      id: "r1",
      projectId: "p1",
      scenarioId: "s1",
      scenarioTitle: "Створити товар",
      startedBy: "u1",
      target: { kind: "branch", branch: "main", commit: "abc" },
      status: "failed",
      plan: { main: [{ kind: "action", id: "1", text: "x", expected: "y" }], cleanup: [] },
      problems: [{ id: "p1", title: "Console error", details: "TypeError", at: "2026-12-02T10:05:00.000Z" }],
      summary: "One step failed.",
      sessionId: "sess-1",
      filings: {
        "1": { kind: "board", taskId: "t9" },
        p1: { kind: "jira", key: "KER-1", url: "https://x.atlassian.net/browse/KER-1" },
      },
      startedAt: "2026-12-02T10:00:00.000Z",
      finishedAt: "2026-12-02T10:06:00.000Z",
    });
  });

  it("omits the nullable keys when they are null", () => {
    const run = toTestRun({ ...runRow, error: null, session_id: null, finished_at: null, test_run_filings: null });
    expect(run).not.toHaveProperty("error");
    expect(run).not.toHaveProperty("sessionId");
    expect(run).not.toHaveProperty("finishedAt");
    expect(run.filings).toEqual({});
  });

  // docs/specs/2026-12-06-exploratory-testing.md: a run with no scenario carries `exploration`.
  it("reads an exploratory run: no scenario, the operator's hint and the flow's description", () => {
    const run = toTestRun({ ...runRow, scenario_id: null, scenario_title: "Товар: створити", exploration: { hint: "розділ Товари", description: 7 } });
    expect(run).not.toHaveProperty("scenarioId");
    expect(run.scenarioTitle).toBe("Товар: створити");
    expect(run.exploration).toEqual({ hint: "розділ Товари", description: "" });
    expect(toTestRun({ ...runRow, exploration: null })).not.toHaveProperty("exploration");
  });
});

describe("toTestRunRow", () => {
  it("sends only the keys present; a present empty nullable key clears the column", () => {
    expect(toTestRunRow({ status: "running", sessionId: "s", error: undefined })).toEqual({ status: "running", session_id: "s", error: null });
    expect(toTestRunRow({ finishedAt: "2026-12-02T10:06:00.000Z", summary: "" })).toEqual({ finished_at: "2026-12-02T10:06:00.000Z", summary: "" });
    expect(toTestRunRow({})).toEqual({});
    // The structured note goes with the column; a present undefined clears it as the run starts.
    expect(toTestRunRow({ error: "Чекає", note: { code: "waiting", title: "Товар" } })).toEqual({ error: "Чекає", note: { code: "waiting", title: "Товар" } });
    expect(toTestRunRow({ status: "preparing", note: undefined })).toEqual({ status: "preparing", note: null });
    expect(toTestRunRow({ scenarioTitle: "Товар: створити", exploration: { hint: "", description: "Створити товар." } })).toEqual({
      scenario_title: "Товар: створити",
      exploration: { hint: "", description: "Створити товар." },
    });
  });
});

describe("scenario writes", () => {
  const input = { title: "  Логін  ", description: "", steps: [{ id: "a", kind: "action" as const, text: "увійти", expected: "" }], cleanup: [] };

  it("creates with a trimmed title and no author key (the column defaults to auth.uid())", async () => {
    const { client, queries } = fakeClient([{ data: scenarioRow, error: null }]);
    await createTestScenario(client, "p1", input);
    expect(queries[0]?.ops[0]).toEqual(["insert", { project_id: "p1", title: "Логін", description: "", steps: input.steps, cleanup: [] }]);
  });

  it("names the exploratory run a scenario is saved from, and saves without it when that run is gone", async () => {
    const saved = fakeClient([{ data: scenarioRow, error: null }]);
    await createTestScenario(saved.client, "p1", input, "r7");
    expect(saved.queries[0]?.ops[0]).toEqual(["insert", { project_id: "p1", title: "Логін", description: "", steps: input.steps, cleanup: [], source_run_id: "r7" }]);

    const gone = fakeClient([
      { data: null, error: { message: 'insert or update on table "test_scenarios" violates foreign key constraint "test_scenarios_source_run_fkey"', code: "23503" } },
      { data: scenarioRow, error: null },
    ]);
    await createTestScenario(gone.client, "p1", input, "r7");
    expect(gone.queries).toHaveLength(2);
    expect(gone.queries[1]?.ops[0]).toEqual(["insert", { project_id: "p1", title: "Логін", description: "", steps: input.steps, cleanup: [] }]);
  });

  it("turns the refs trigger's refusals into core's errors", async () => {
    const cycle = fakeClient([{ data: null, error: { message: "test_scenario_cycle: s1" } }]);
    await expect(updateTestScenario(cycle.client, "s1", input)).rejects.toEqual(new TestScenarioCycleError("s1"));
    const missing = fakeClient([{ data: null, error: { message: "test_scenario_ref_missing: s9" } }]);
    const err = await updateTestScenario(missing.client, "s1", input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TestScenarioMissingError);
    expect((err as TestScenarioMissingError).scenarioId).toBe("s9");
  });
});

describe("deleteTestScenario", () => {
  it("names the scenarios that still reference it when the FK refuses", async () => {
    const { client, queries } = fakeClient([
      { data: [], error: null },
      { data: null, error: { message: "violates foreign key constraint", code: "23503" } },
      { data: [{ scenario_id: "s2" }], error: null },
      { data: [{ id: "s2", title: "Створити товар" }], error: null },
    ]);
    const err = await deleteTestScenario(client, "s1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TestScenarioInUseError);
    expect((err as TestScenarioInUseError).usedBy).toEqual([{ id: "s2", title: "Створити товар" }]);
    expect(queries.map((q) => q.table)).toEqual(["test_runs", "test_scenarios", "test_scenario_refs", "test_scenarios"]);
  });

  it("removes its runs' screenshots after the row is gone", async () => {
    const { client, storageCalls } = fakeClient([{ data: [{ id: "r1", project_id: "p1" }], error: null }, { data: null, error: null }], { list: ["a.png"] });
    await deleteTestScenario(client, "s1");
    expect(storageCalls).toEqual([
      [TEST_RUN_IMAGE_BUCKET, "list", "p1/r1"],
      [TEST_RUN_IMAGE_BUCKET, "remove", ["p1/r1/a.png"]],
    ]);
  });
});

describe("runs", () => {
  it("deleteTestRun removes the run folder's objects, then the row", async () => {
    const { client, queries, storageCalls } = fakeClient([{ data: null, error: null }], { list: ["a.png", "b.jpg"] });
    await deleteTestRun(client, { id: "r1", projectId: "p1" });
    expect(storageCalls[1]).toEqual([TEST_RUN_IMAGE_BUCKET, "remove", ["p1/r1/a.png", "p1/r1/b.jpg"]]);
    expect(queries[0]?.ops).toEqual([["delete"], ["eq", "id", "r1"]]);
  });

  it("deletedTestRuns names an absent run only while its project can be read", async () => {
    const { client, queries } = fakeClient([
      { data: [{ id: "kept" }], error: null },
      { data: [{ id: "p1" }], error: null },
    ]);
    const runs = [
      { id: "kept", projectId: "p1" },
      { id: "gone", projectId: "p1" },
      { id: "hidden", projectId: "left-workspace" },
    ];
    expect(await deletedTestRuns(client, runs)).toEqual(["gone"]);
    expect(queries.map((q) => q.table)).toEqual(["test_runs", "projects"]);
  });

  it("deletedTestRuns never answers from a failed read", async () => {
    const run = { id: "r1", projectId: "p1" };
    await expect(deletedTestRuns(fakeClient([{ data: null, error: { message: "JWT expired" } }]).client, [run])).rejects.toThrow("JWT expired");
    await expect(deletedTestRuns(fakeClient([{ data: [], error: null }, { data: null, error: { message: "offline" } }]).client, [run])).rejects.toThrow("offline");
  });

  it("fileTestRunIssues records one filing per ref, keeping an earlier filing", async () => {
    const { client, queries } = fakeClient([{ data: null, error: null }]);
    const target = { kind: "board" as const, taskId: "t1" };
    await fileTestRunIssues(client, "r1", ["1", "p1"], target);
    expect(queries[0]?.ops).toEqual([
      ["upsert", [{ run_id: "r1", ref: "1", target }, { run_id: "r1", ref: "p1", target }], { onConflict: "run_id,ref", ignoreDuplicates: true }],
    ]);
    const none = fakeClient([]);
    await fileTestRunIssues(none.client, "r1", [], target);
    expect(none.queries).toEqual([]);
  });

  it("testRunImageUrls keys the signed URLs by path and skips the unsigned", async () => {
    const { client } = fakeClient([], { signed: [{ path: "p1/r1/a.png", signedUrl: "https://s/a" }, { path: "p1/r1/b.png", signedUrl: null }] });
    expect(await testRunImageUrls(client, ["p1/r1/a.png", "p1/r1/b.png"])).toEqual({ "p1/r1/a.png": "https://s/a" });
    expect(await testRunImageUrls(client, [])).toEqual({});
  });
});
