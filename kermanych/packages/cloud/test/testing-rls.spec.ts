// packages/cloud/test/testing-rls.spec.ts
// Integration suite for «Тестування» (supabase/migrations/20261202090000_testing_scenarios.sql)
// against a LOCAL Supabase stack (`supabase start`). Skipped unless the three SUPABASE_TEST_*
// variables are set, exactly like rls.spec.ts, so `pnpm -r test` stays green without Docker.
//
// The service-role key mints test users and NOTHING else — every assertion runs through a
// public-key client carrying a real user JWT, so RLS and the triggers are under test.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { TEST_RUN_IMAGE_BUCKET, TestScenarioCycleError, TestScenarioMissingError, type TestRunPlan, type TestStep } from "@kermanych/core";
import {
  TestScenarioInUseError,
  createTestScenario,
  deleteTestRun,
  deleteTestScenario,
  deletedTestRuns,
  fileTestRunIssues,
  getTestRun,
  insertTestRun,
  insertTestRunMessage,
  listTestRunMessages,
  listTestRuns,
  recordTestRunReply,
  listTestScenarios,
  testRunImageUrls,
  updateTestRun,
  updateTestScenario,
  uploadTestRunImage,
} from "../src/testing";

const URL = process.env.SUPABASE_TEST_URL;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY;

type TestUser = { id: string; email: string; client: SupabaseClient };

const action = (id: string, text = "крок"): TestStep => ({ id, kind: "action", text, expected: "" });
const ref = (id: string, scenarioId: string): TestStep => ({ id, kind: "scenario", scenarioId });
const plan: TestRunPlan = { main: [{ kind: "action", id: "1", text: "крок", expected: "" }], cleanup: [] };
// A minimal valid PNG (1×1).
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"),
);

describe.skipIf(!URL || !ANON || !SERVICE)("«Тестування» — RLS and triggers", () => {
  let admin: SupabaseClient;
  let owner: TestUser; // owns the workspace, so the project's owner
  let member: TestUser;
  let colleague: TestUser; // a second member: neither the run's starter nor the owner
  let outsider: TestUser;
  let projectId: string;
  let otherProjectId: string; // same owner, another project: cross-project references

  async function makeUser(tag: string): Promise<TestUser> {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const handle = `${tag}-${stamp}`;
    const email = `${handle}@kermanych.test`;
    const password = "kermanych-test-password";
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { user_name: handle, full_name: `${tag} Tester`, avatar_url: `https://example.test/${tag}.png` },
    });
    if (created.error) throw created.error;
    const client = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id: created.data.user.id, email, client };
  }

  async function makeProject(workspaceId: string, name: string): Promise<string> {
    const p = await owner.client.from("projects").insert({ name, workspace_id: workspaceId }).select("id").single();
    if (p.error) throw p.error;
    return p.data.id as string;
  }

  beforeAll(async () => {
    admin = createClient(URL ?? "", SERVICE ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    owner = await makeUser("testowner");
    member = await makeUser("testmember");
    colleague = await makeUser("testcolleague");
    outsider = await makeUser("testoutsider");
    const ws = await owner.client.from("workspaces").insert({ name: "testing-ws", owner_id: owner.id }).select("id").single();
    if (ws.error) throw ws.error;
    for (const u of [member, colleague]) {
      const seated = await owner.client.rpc("invite_workspace_member", { p_workspace_id: ws.data.id, p_email: u.email });
      if (seated.error) throw seated.error;
    }
    projectId = await makeProject(ws.data.id as string, "testing-a");
    otherProjectId = await makeProject(ws.data.id as string, "testing-b");
  }, 30_000);

  it("a member creates, edits and deletes scenarios; the stamps are the server's", async () => {
    const s = await createTestScenario(member.client, projectId, { title: " Логін ", description: "", steps: [action("a")], cleanup: [] });
    expect(s.title).toBe("Логін");
    expect(s.createdBy).toBe(member.id);
    expect(s.updatedBy).toBeNull();

    const edited = await updateTestScenario(owner.client, s.id, { title: "Логін 2", description: "d", steps: [action("a"), action("b")], cleanup: [action("c")] });
    expect(edited.updatedBy).toBe(owner.id);
    expect(edited.createdBy).toBe(member.id);
    expect(edited.cleanup).toEqual([action("c")]);

    // The author and the project are not the client's to change.
    const moved = await member.client.from("test_scenarios").update({ project_id: otherProjectId }).eq("id", s.id);
    expect(moved.error?.code).toBe("42501");

    await deleteTestScenario(member.client, s.id);
    expect((await listTestScenarios(member.client, projectId)).map((x) => x.id)).not.toContain(s.id);
  });

  it("a member cannot create a scenario in someone else's name", async () => {
    const forged = await member.client.from("test_scenarios").insert({ project_id: projectId, title: "x", created_by: owner.id });
    expect(forged.error).not.toBeNull();
  });

  it("a non-member reads nothing and writes nothing", async () => {
    const s = await createTestScenario(member.client, projectId, { title: "Видимий", description: "", steps: [action("a")], cleanup: [] });
    const run = await insertTestRun(member.client, { projectId, scenarioId: s.id, scenarioTitle: s.title, target: { kind: "branch", branch: "main" }, status: "queued", plan });
    await fileTestRunIssues(member.client, run.id, ["1"], { kind: "board", taskId: "t1" });

    expect(await listTestScenarios(outsider.client, projectId)).toEqual([]);
    expect(await listTestRuns(outsider.client, projectId)).toEqual([]);
    expect(await getTestRun(outsider.client, run.id)).toBeUndefined();
    // Not readable is not deleted.
    expect(await deletedTestRuns(outsider.client, [run])).toEqual([]);
    const filings = await outsider.client.from("test_run_filings").select("ref").eq("run_id", run.id);
    expect(filings.data).toEqual([]);
    const refs = await outsider.client.from("test_scenario_refs").select("ref_id");
    expect(refs.data).toEqual([]);

    await expect(createTestScenario(outsider.client, projectId, { title: "x", description: "", steps: [action("a")], cleanup: [] })).rejects.toThrow();
    await expect(
      insertTestRun(outsider.client, { projectId, scenarioId: s.id, scenarioTitle: s.title, target: { kind: "branch", branch: "main" }, status: "queued", plan }),
    ).rejects.toThrow();
    const filing = await outsider.client.from("test_run_filings").insert({ run_id: run.id, ref: "2", target: { kind: "board", taskId: "t" } });
    expect(filing.error).not.toBeNull();
  });

  it("refuses a cycle, a self-reference, a missing and a cross-project reference", async () => {
    const a = await createTestScenario(member.client, projectId, { title: "A", description: "", steps: [action("a")], cleanup: [] });
    const b = await createTestScenario(member.client, projectId, { title: "B", description: "", steps: [ref("r", a.id)], cleanup: [] });

    const cycle = await updateTestScenario(member.client, a.id, { title: "A", description: "", steps: [action("a")], cleanup: [ref("r", b.id)] }).catch((e: unknown) => e);
    expect(cycle).toBeInstanceOf(TestScenarioCycleError);
    await expect(updateTestScenario(member.client, a.id, { title: "A", description: "", steps: [ref("r", a.id)], cleanup: [] })).rejects.toBeInstanceOf(TestScenarioCycleError);
    // The refused update left A as it was.
    expect((await listTestScenarios(member.client, projectId)).find((x) => x.id === a.id)?.cleanup).toEqual([]);

    const foreign = await createTestScenario(owner.client, otherProjectId, { title: "Чужий", description: "", steps: [action("a")], cleanup: [] });
    await expect(createTestScenario(member.client, projectId, { title: "C", description: "", steps: [ref("r", foreign.id)], cleanup: [] })).rejects.toBeInstanceOf(TestScenarioMissingError);
    await expect(
      createTestScenario(member.client, projectId, { title: "C", description: "", steps: [ref("r", "00000000-0000-0000-0000-000000000000")], cleanup: [] }),
    ).rejects.toBeInstanceOf(TestScenarioMissingError);

    const refs = await member.client.from("test_scenario_refs").select("scenario_id, ref_id").eq("ref_id", a.id);
    expect(refs.data).toEqual([{ scenario_id: b.id, ref_id: a.id }]);
  });

  it("refuses to delete a referenced scenario and names who uses it", async () => {
    const login = await createTestScenario(member.client, projectId, { title: "Залогінитись", description: "", steps: [action("a")], cleanup: [] });
    const user = await createTestScenario(member.client, projectId, { title: "Створити товар", description: "", steps: [ref("r", login.id), action("b")], cleanup: [] });
    const err = await deleteTestScenario(member.client, login.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TestScenarioInUseError);
    expect((err as TestScenarioInUseError).usedBy).toEqual([{ id: user.id, title: "Створити товар" }]);

    // Once the reference is gone, the delete goes through.
    await updateTestScenario(member.client, user.id, { title: "Створити товар", description: "", steps: [action("b")], cleanup: [] });
    await deleteTestScenario(member.client, login.id);
  });

  it("runs: only the starter writes; the starter or the owner deletes; filings by any member as themselves", async () => {
    const s = await createTestScenario(member.client, projectId, { title: "Прогін", description: "", steps: [action("a")], cleanup: [] });
    const run = await insertTestRun(member.client, {
      projectId,
      scenarioId: s.id,
      scenarioTitle: s.title,
      target: { kind: "branch", branch: "main" },
      status: "queued",
      plan,
      error: "Чекає",
    });
    expect(run.startedBy).toBe(member.id);
    expect(run.error).toBe("Чекає");

    const running = await updateTestRun(member.client, run.id, { status: "running", sessionId: "sess", error: undefined });
    expect(running.status).toBe("running");
    expect(running.sessionId).toBe("sess");
    expect(running).not.toHaveProperty("error");

    await expect(updateTestRun(owner.client, run.id, { status: "passed" })).rejects.toThrow();
    await expect(updateTestRun(colleague.client, run.id, { status: "passed" })).rejects.toThrow();
    expect((await getTestRun(member.client, run.id))?.status).toBe("running");

    await fileTestRunIssues(colleague.client, run.id, ["1"], { kind: "board", taskId: "t1" });
    // An already filed problem keeps its first filing.
    await fileTestRunIssues(owner.client, run.id, ["1", "p1"], { kind: "jira", key: "KER-1", url: "https://x.atlassian.net/browse/KER-1" });
    const forged = await colleague.client.from("test_run_filings").insert({ run_id: run.id, ref: "p2", target: { kind: "board", taskId: "t" }, filed_by: owner.id });
    expect(forged.error).not.toBeNull();
    const listed = await listTestRuns(colleague.client, projectId, { scenarioId: s.id });
    expect(listed.map((r) => r.id)).toEqual([run.id]);
    expect(listed[0]?.filings).toEqual({
      "1": { kind: "board", taskId: "t1" },
      p1: { kind: "jira", key: "KER-1", url: "https://x.atlassian.net/browse/KER-1" },
    });
    const filedBy = await colleague.client.from("test_run_filings").select("ref, filed_by").eq("run_id", run.id).order("ref");
    expect(filedBy.data).toEqual([
      { ref: "1", filed_by: colleague.id },
      { ref: "p1", filed_by: owner.id },
    ]);

    // A colleague (neither the starter nor the owner) cannot delete it; the owner can.
    await colleague.client.from("test_runs").delete().eq("id", run.id);
    expect(await getTestRun(member.client, run.id)).toBeDefined();
    await deleteTestRun(owner.client, run);
    expect(await getTestRun(member.client, run.id)).toBeUndefined();

    // The starter deletes their own.
    const own = await insertTestRun(colleague.client, { projectId, scenarioId: s.id, scenarioTitle: s.title, target: { kind: "branch", branch: "main" }, status: "queued", plan });
    await deleteTestRun(colleague.client, own);
    expect(await getTestRun(colleague.client, own.id)).toBeUndefined();
  });

  it("a run names a scenario of its own project, as its own starter", async () => {
    const foreign = await createTestScenario(owner.client, otherProjectId, { title: "Чужий прогін", description: "", steps: [action("a")], cleanup: [] });
    await expect(
      insertTestRun(member.client, { projectId, scenarioId: foreign.id, scenarioTitle: "x", target: { kind: "branch", branch: "main" }, status: "queued", plan }),
    ).rejects.toThrow();
    const s = await createTestScenario(member.client, projectId, { title: "Свій", description: "", steps: [action("a")], cleanup: [] });
    const forged = await member.client
      .from("test_runs")
      .insert({ project_id: projectId, scenario_id: s.id, scenario_title: "x", target: { kind: "branch", branch: "main" }, status: "queued", plan, started_by: owner.id });
    expect(forged.error).not.toBeNull();
  });

  // docs/specs/2026-12-06-exploratory-testing.md (20261206090000_testing_explorations.sql).
  const exploring = { scenarioTitle: "", target: { kind: "branch" as const, branch: "main" }, status: "queued" as const, plan: { main: [], cleanup: [] }, exploration: { hint: "розділ Товари", description: "" } };

  it("an exploratory run has no scenario; only its starter names the flow; a run walks a scenario or explores", async () => {
    const run = await insertTestRun(member.client, { projectId, ...exploring });
    expect(run).not.toHaveProperty("scenarioId");
    expect(run.exploration).toEqual({ hint: "розділ Товари", description: "" });

    const named = await updateTestRun(member.client, run.id, { scenarioTitle: "Товар: створити", exploration: { hint: "розділ Товари", description: "Створити товар." }, plan });
    expect(named.scenarioTitle).toBe("Товар: створити");
    expect(named.exploration?.description).toBe("Створити товар.");
    expect(named.plan).toEqual(plan);
    await expect(updateTestRun(colleague.client, run.id, { scenarioTitle: "x" })).rejects.toThrow();
    expect((await listTestRuns(colleague.client, projectId)).find((r) => r.id === run.id)?.scenarioTitle).toBe("Товар: створити");

    const bare = await member.client.from("test_runs").insert({ project_id: projectId, scenario_title: "", target: { kind: "branch", branch: "main" }, status: "queued", plan });
    expect(bare.error?.code).toBe("23514");
  });

  it("a scenario remembers the exploratory run it was saved from, until that run is deleted", async () => {
    const run = await insertTestRun(member.client, { projectId, ...exploring });
    const saved = await createTestScenario(colleague.client, projectId, { title: "З дослідження", description: "", steps: [action("a")], cleanup: [] }, run.id);
    expect(saved.sourceRunId).toBe(run.id);

    // A run of another project is no origin: the scenario is saved without one.
    const elsewhere = await insertTestRun(owner.client, { projectId: otherProjectId, ...exploring });
    const stray = await createTestScenario(member.client, projectId, { title: "Без джерела", description: "", steps: [action("a")], cleanup: [] }, elsewhere.id);
    expect(stray).not.toHaveProperty("sourceRunId");

    // The origin is not the client's to rewrite.
    const moved = await colleague.client.from("test_scenarios").update({ source_run_id: null }).eq("id", saved.id);
    expect(moved.error?.code).toBe("42501");

    // A second scenario of the same run goes without taking the run with it.
    const twin = await createTestScenario(member.client, projectId, { title: "Ще один", description: "", steps: [action("a")], cleanup: [] }, run.id);
    await deleteTestScenario(member.client, twin.id);
    expect(await getTestRun(member.client, run.id)).toBeDefined();

    // Deleting the run leaves the scenario: no origin, and not «changed» by whoever deleted the run.
    await deleteTestRun(member.client, run);
    const after = (await listTestScenarios(member.client, projectId)).find((s) => s.id === saved.id);
    expect(after).toBeDefined();
    expect(after).not.toHaveProperty("sourceRunId");
    expect(after?.updatedAt).toBe(saved.updatedAt);
    expect(after?.updatedBy).toBeNull();
  });

  it("deleting the project takes an exploratory run and the scenario saved from it", async () => {
    const ws = await owner.client.from("workspaces").insert({ name: "testing-ws-explored", owner_id: owner.id }).select("id").single();
    if (ws.error) throw ws.error;
    const doomed = await makeProject(ws.data.id as string, "testing-explored");
    const run = await insertTestRun(owner.client, { projectId: doomed, ...exploring });
    await createTestScenario(owner.client, doomed, { title: "З дослідження", description: "", steps: [action("a")], cleanup: [] }, run.id);
    const dropped = await owner.client.from("projects").delete().eq("id", doomed);
    expect(dropped.error).toBeNull();
    expect(await listTestRuns(owner.client, doomed)).toEqual([]);
  });

  // docs/specs/2026-12-14-testing-verdict-dispute.md (20261214090000_testing_verdict_disputes.sql).
  it("«Обговорення»: any member disputes a finished run; only the agent's reply changes a verdict, and the status follows", async () => {
    const s = await createTestScenario(member.client, projectId, { title: "Спір", description: "", steps: [action("a"), action("b")], cleanup: [] });
    const at = "2026-12-14T10:00:00.000Z";
    const disputed: TestRunPlan = {
      main: [
        { kind: "group", id: "g1", scenarioId: s.id, title: "Логін", children: [{ kind: "action", id: "1", text: "увійти", expected: "", result: { status: "failed", note: "немає кнопки", screenshot: "x.png", at } }] },
        { kind: "action", id: "2", text: "створити", expected: "", result: { status: "blocked", note: "", blockedBy: "g1", at } },
      ],
      cleanup: [{ kind: "action", id: "3", text: "прибрати", expected: "", result: { status: "passed", note: "ok", at } }],
    };
    const run = await insertTestRun(member.client, { projectId, scenarioId: s.id, scenarioTitle: s.title, target: { kind: "branch", branch: "main" }, status: "running", plan: disputed });

    // While it runs, nobody writes in the discussion.
    await expect(insertTestRunMessage(colleague.client, run.id, { text: "ще йде" })).rejects.toThrow();
    await expect(recordTestRunReply(colleague.client, { runId: run.id, text: "x" })).rejects.toThrow(/test_run_active/);
    await updateTestRun(member.client, run.id, { status: "failed", finishedAt: at });

    // A colleague who did not start it disputes; an outsider cannot, nor forge an author or a verdict.
    const mine = await insertTestRunMessage(colleague.client, run.id, { text: "Кнопка є, вона в меню", stepId: "1" });
    expect(mine).toMatchObject({ author: "member", memberId: colleague.id, stepId: "1" });
    await expect(insertTestRunMessage(outsider.client, run.id, { text: "x" })).rejects.toThrow();
    const forged = await colleague.client.from("test_run_messages").insert({ run_id: run.id, text: "x", author: "agent" });
    expect(forged.error).not.toBeNull();
    const forgedBy = await colleague.client.from("test_run_messages").insert({ run_id: run.id, text: "x", member_id: owner.id });
    expect(forgedBy.error).not.toBeNull();
    // Nor change the run directly: it is not theirs.
    await expect(updateTestRun(colleague.client, run.id, { status: "passed" })).rejects.toThrow();

    // The reply refuses what it cannot do: a step Kermanych blocked, a skipped status, an unknown step.
    await expect(recordTestRunReply(colleague.client, { runId: run.id, text: "x", verdict: { stepId: "2", status: "passed", note: "" } })).rejects.toThrow(/test_verdict_step/);
    await expect(recordTestRunReply(colleague.client, { runId: run.id, text: "x", verdict: { stepId: "1", status: "skipped", note: "" } })).rejects.toThrow(/test_verdict_status/);
    await expect(recordTestRunReply(colleague.client, { runId: run.id, text: "x", verdict: { stepId: "9", status: "passed", note: "" } })).rejects.toThrow(/test_verdict_step/);
    await expect(recordTestRunReply(outsider.client, { runId: run.id, text: "x" })).rejects.toThrow(/test_run_not_found/);

    // The agent agrees about the step inside the group: the verdict changes, the first one is kept.
    const reply = await recordTestRunReply(colleague.client, { runId: run.id, text: "Так, кнопка в меню", stepId: "1", verdict: { stepId: "1", status: "passed", note: "Кнопка в меню" } });
    expect(reply).toMatchObject({ author: "agent", memberId: colleague.id, stepId: "1", verdict: { stepId: "1", from: "failed", to: "passed" } });
    let after = (await getTestRun(member.client, run.id))!;
    const step1 = after.plan.main[0]!.kind === "group" ? after.plan.main[0]!.children[0]! : undefined;
    expect(step1).toMatchObject({ id: "1", result: { status: "passed", note: "Кнопка в меню", screenshot: "x.png", revised: { from: "failed", note: "немає кнопки", by: colleague.id } } });
    // Step 2 stays blocked — nobody walked it — so the run stays failed.
    expect(after.status).toBe("failed");

    // A second change keeps the run's own verdict in `revised`; the same verdict again changes nothing.
    await recordTestRunReply(owner.client, { runId: run.id, text: "Ні, таки ✗", verdict: { stepId: "1", status: "failed", note: "знову" } });
    const same = await recordTestRunReply(owner.client, { runId: run.id, text: "Лишаю", verdict: { stepId: "1", status: "failed", note: "ще раз" } });
    expect(same.verdict).toBeUndefined();
    after = (await getTestRun(member.client, run.id))!;
    const again = after.plan.main[0]!.kind === "group" ? after.plan.main[0]!.children[0]! : undefined;
    expect(again).toMatchObject({ result: { status: "failed", note: "знову", revised: { from: "failed", note: "немає кнопки", by: owner.id } } });

    // A run with only the clean-up step disputed: ✓ → ✗ fails a passed run, and back passes it.
    const clean = await insertTestRun(member.client, {
      projectId,
      scenarioId: s.id,
      scenarioTitle: s.title,
      target: { kind: "branch", branch: "main" },
      status: "passed",
      plan: { main: [], cleanup: [{ kind: "action", id: "1", text: "прибрати", expected: "", result: { status: "passed", note: "ok", at } }] },
    });
    await recordTestRunReply(colleague.client, { runId: clean.id, text: "так", verdict: { stepId: "1", status: "failed", note: "лишилось" } });
    expect((await getTestRun(member.client, clean.id))?.status).toBe("failed");
    await recordTestRunReply(colleague.client, { runId: clean.id, text: "ні", verdict: { stepId: "1", status: "passed", note: "прибрано" } });
    expect((await getTestRun(member.client, clean.id))?.status).toBe("passed");

    // Every member reads the thread, oldest first; an outsider reads nothing; the run's deletion takes it.
    expect((await listTestRunMessages(member.client, run.id)).map((m) => m.text)).toEqual(["Кнопка є, вона в меню", "Так, кнопка в меню", "Ні, таки ✗", "Лишаю"]);
    expect(await listTestRunMessages(outsider.client, run.id)).toEqual([]);
    await deleteTestRun(member.client, run);
    expect(await listTestRunMessages(colleague.client, run.id)).toEqual([]);
  });

  it("screenshots are readable by members only and go with their run", async () => {
    const s = await createTestScenario(member.client, projectId, { title: "Скріни", description: "", steps: [action("a")], cleanup: [] });
    const run = await insertTestRun(member.client, { projectId, scenarioId: s.id, scenarioTitle: s.title, target: { kind: "branch", branch: "main" }, status: "running", plan });
    const path = await uploadTestRunImage(member.client, projectId, run.id, PNG);
    expect(path).toMatch(new RegExp(`^${projectId}/${run.id}/[0-9a-f-]{36}\\.png$`));

    const urls = await testRunImageUrls(colleague.client, [path]);
    expect(urls[path]).toMatch(/^http/);
    const fetched = await fetch(urls[path] ?? "");
    expect(fetched.status).toBe(200);

    expect(await testRunImageUrls(outsider.client, [path]).catch(() => ({}))).toEqual({});
    const download = await outsider.client.storage.from(TEST_RUN_IMAGE_BUCKET).download(path);
    expect(download.error).not.toBeNull();
    await expect(uploadTestRunImage(outsider.client, projectId, run.id, PNG)).rejects.toThrow();

    // Deleting the scenario takes its runs and, best effort, their screenshots.
    await deleteTestScenario(member.client, s.id);
    const left = await member.client.storage.from(TEST_RUN_IMAGE_BUCKET).list(`${projectId}/${run.id}`);
    expect(left.data).toEqual([]);
  });

  it("deleting the project takes its scenarios with references between them", async () => {
    const ws = await owner.client.from("workspaces").insert({ name: "testing-ws-drop", owner_id: owner.id }).select("id").single();
    if (ws.error) throw ws.error;
    const doomed = await makeProject(ws.data.id as string, "testing-doomed");
    const a = await createTestScenario(owner.client, doomed, { title: "A", description: "", steps: [action("a")], cleanup: [] });
    const b = await createTestScenario(owner.client, doomed, { title: "B", description: "", steps: [ref("r", a.id)], cleanup: [] });
    await insertTestRun(owner.client, { projectId: doomed, scenarioId: b.id, scenarioTitle: "B", target: { kind: "branch", branch: "main" }, status: "queued", plan });
    const dropped = await owner.client.from("projects").delete().eq("id", doomed);
    expect(dropped.error).toBeNull();
    expect(await listTestScenarios(owner.client, doomed)).toEqual([]);
  });
});
