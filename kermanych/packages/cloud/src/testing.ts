// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): saved test scenarios, their runs, the
// filings of a run's problems and the run screenshots
// (supabase/migrations/20261202090000_testing_scenarios.sql); and the exploratory runs, which walk
// no scenario (docs/specs/2026-12-06-exploratory-testing.md, 20261206090000_testing_explorations.sql).
// This file owns the snake_case <-> camelCase boundary for those tables; the shapes are core's
// (packages/core/src/testing.ts). Every call runs under the caller's JWT, so RLS and the tables'
// triggers are the authorization surface.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  TEST_RUN_IMAGE_BUCKET,
  TestScenarioCycleError,
  TestScenarioMissingError,
  parseFindingTarget,
  readTestRunNote,
  readTestSteps,
  type FindingTarget,
  type TestExploration,
  type TestRun,
  type TestRunMessage,
  type TestRunNote,
  type TestRunPlan,
  type TestRunProblem,
  type TestRunStatus,
  type TestRunTarget,
  type TestScenario,
  type TestScenarioInput,
  type TestStepStatus,
} from "@kermanych/core";

const SCENARIO_COLUMNS = "id, project_id, title, description, steps, cleanup, source_run_id, created_by, updated_by, created_at, updated_at";
const RUN_COLUMNS =
  "id, project_id, scenario_id, scenario_title, started_by, target, status, plan, problems, summary, error, note, session_id, exploration, started_at, finished_at, test_run_filings(ref, target)";

type ScenarioRow = {
  id: string;
  project_id: string;
  title: string;
  description: string;
  steps: unknown;
  cleanup: unknown;
  // Absent in a row read before the column existed in the select.
  source_run_id?: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

type RunRow = {
  id: string;
  project_id: string;
  // Null for an exploratory run.
  scenario_id: string | null;
  scenario_title: string;
  started_by: string;
  target: unknown;
  status: TestRunStatus;
  plan: unknown;
  problems: unknown;
  summary: string;
  error: string | null;
  // core TestRunNote; absent in a row read before the column existed in the select.
  note?: unknown;
  session_id: string | null;
  exploration?: unknown;
  started_at: string;
  finished_at: string | null;
  // Embedded by RUN_COLUMNS; absent when a select left it out.
  test_run_filings?: { ref: string; target: unknown }[] | null;
};

/** Deleting the scenario was refused: these scenarios still reference it. */
export class TestScenarioInUseError extends Error {
  constructor(readonly usedBy: { id: string; title: string }[]) {
    super(`test scenario is used by ${usedBy.map((u) => `"${u.title}"`).join(", ") || "another scenario"}`);
    this.name = "TestScenarioInUseError";
  }
}

export function toTestScenario(row: ScenarioRow): TestScenario {
  const scenario: TestScenario = {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    steps: readTestSteps(row.steps),
    cleanup: readTestSteps(row.cleanup),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.source_run_id) scenario.sourceRunId = row.source_run_id;
  return scenario;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// The run's jsonb columns are written by this package from core's shapes; the readers only keep a
// hand-edited or truncated value from breaking the screen.
function readPlan(v: unknown): TestRunPlan {
  const p = isObject(v) ? v : {};
  return { main: Array.isArray(p.main) ? (p.main as TestRunPlan["main"]) : [], cleanup: Array.isArray(p.cleanup) ? (p.cleanup as TestRunPlan["cleanup"]) : [] };
}

function readProblems(v: unknown): TestRunProblem[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is TestRunProblem => isObject(p) && typeof p.id === "string" && typeof p.title === "string");
}

function readTarget(v: unknown): TestRunTarget {
  // The table's check keeps `kind` one of the two; the rest is the writer's own shape.
  return (isObject(v) ? v : { kind: "branch", branch: "" }) as TestRunTarget;
}

function readExploration(v: unknown): TestExploration | undefined {
  if (!isObject(v)) return undefined;
  return { hint: typeof v.hint === "string" ? v.hint : "", description: typeof v.description === "string" ? v.description : "" };
}

export function toTestRun(row: RunRow): TestRun {
  const filings: Record<string, FindingTarget> = {};
  for (const f of row.test_run_filings ?? []) {
    const target = parseFindingTarget(f.target);
    if (target) filings[f.ref] = target;
  }
  const run: TestRun = {
    id: row.id,
    projectId: row.project_id,
    scenarioTitle: row.scenario_title,
    startedBy: row.started_by,
    target: readTarget(row.target),
    status: row.status,
    plan: readPlan(row.plan),
    problems: readProblems(row.problems),
    summary: row.summary,
    filings,
    startedAt: row.started_at,
  };
  // Optional keys are omitted rather than set to undefined, like toTask.
  if (row.scenario_id !== null) run.scenarioId = row.scenario_id;
  const exploration = readExploration(row.exploration);
  if (exploration) run.exploration = exploration;
  if (row.error !== null) run.error = row.error;
  const note = readTestRunNote(row.note);
  if (note) run.note = note;
  if (row.session_id !== null) run.sessionId = row.session_id;
  if (row.finished_at !== null) run.finishedAt = row.finished_at;
  return run;
}

function scenarioRow(input: TestScenarioInput): Record<string, unknown> {
  return { title: input.title.trim(), description: input.description, steps: input.steps, cleanup: input.cleanup };
}

// The refs trigger's refusals carry the offending scenario id after the code: `test_scenario_cycle: <id>`.
function scenarioWriteError(error: { message: string }, fallbackId: string): Error {
  const m = /(test_scenario_cycle|test_scenario_ref_missing): ([^\s]+)/.exec(error.message);
  if (m?.[1] === "test_scenario_cycle") return new TestScenarioCycleError(m[2] ?? fallbackId);
  if (m?.[1] === "test_scenario_ref_missing") return new TestScenarioMissingError(m[2] ?? fallbackId);
  return new Error(error.message);
}

/** The project's scenarios, by title. */
export async function listTestScenarios(client: SupabaseClient, projectId: string): Promise<TestScenario[]> {
  const { data, error } = await client.from("test_scenarios").select(SCENARIO_COLUMNS).eq("project_id", projectId).order("title");
  if (error) throw new Error(error.message);
  return (data as ScenarioRow[]).map(toTestScenario);
}

/**
 * Throws core's TestScenarioCycleError / TestScenarioMissingError when the database refuses a
 * reference. `sourceRunId`: the exploratory run the scenario is saved from; when that run no
 * longer exists the scenario is saved without its origin rather than refused.
 */
export async function createTestScenario(client: SupabaseClient, projectId: string, input: TestScenarioInput, sourceRunId?: string): Promise<TestScenario> {
  // `created_by` defaults to auth.uid(), which is what the insert policy requires.
  const insert = (source: string | undefined) =>
    client
      .from("test_scenarios")
      .insert({ project_id: projectId, ...scenarioRow(input), ...(source ? { source_run_id: source } : {}) })
      .select(SCENARIO_COLUMNS)
      .single();
  let res = await insert(sourceRunId);
  // The FK of `source_run_id` refused (23503): the run was deleted since the editor opened.
  if (res.error && sourceRunId && res.error.code === "23503" && res.error.message.includes("test_scenarios_source_run_fkey")) res = await insert(undefined);
  if (res.error) throw scenarioWriteError(res.error, "");
  return toTestScenario(res.data as ScenarioRow);
}

/** Throws core's TestScenarioCycleError / TestScenarioMissingError when the database refuses a reference. */
export async function updateTestScenario(client: SupabaseClient, id: string, input: TestScenarioInput): Promise<TestScenario> {
  const { data, error } = await client.from("test_scenarios").update(scenarioRow(input)).eq("id", id).select(SCENARIO_COLUMNS).single();
  if (error) throw scenarioWriteError(error, id);
  return toTestScenario(data as ScenarioRow);
}

/**
 * Delete a scenario and, with it, its runs (the FK cascades). Refused while another scenario
 * references it: TestScenarioInUseError names those. The runs' screenshots are removed afterwards,
 * best effort — a leftover object is invisible and costs only storage.
 */
export async function deleteTestScenario(client: SupabaseClient, id: string): Promise<void> {
  const runs = await client.from("test_runs").select("id, project_id").eq("scenario_id", id);
  if (runs.error) throw new Error(runs.error.message);
  const { error } = await client.from("test_scenarios").delete().eq("id", id);
  if (error) {
    if (error.code === "23503") throw new TestScenarioInUseError(await scenarioUsersOf(client, id));
    throw new Error(error.message);
  }
  for (const r of runs.data as { id: string; project_id: string }[]) await removeRunImages(client, r.project_id, r.id).catch(() => {});
}

async function scenarioUsersOf(client: SupabaseClient, id: string): Promise<{ id: string; title: string }[]> {
  const refs = await client.from("test_scenario_refs").select("scenario_id").eq("ref_id", id);
  if (refs.error) throw new Error(refs.error.message);
  const ids = (refs.data as { scenario_id: string }[]).map((r) => r.scenario_id);
  if (!ids.length) return [];
  const { data, error } = await client.from("test_scenarios").select("id, title").in("id", ids).order("title");
  if (error) throw new Error(error.message);
  return data as { id: string; title: string }[];
}

/** The project's runs, newest first, each with its filings. */
export async function listTestRuns(client: SupabaseClient, projectId: string, opts: { scenarioId?: string; limit?: number } = {}): Promise<TestRun[]> {
  let q = client.from("test_runs").select(RUN_COLUMNS).eq("project_id", projectId);
  if (opts.scenarioId) q = q.eq("scenario_id", opts.scenarioId);
  q = q.order("started_at", { ascending: false });
  if (opts.limit !== undefined) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data as unknown as RunRow[]).map(toTestRun);
}

/** `undefined`: no such run, or not one this caller may see. */
export async function getTestRun(client: SupabaseClient, id: string): Promise<TestRun | undefined> {
  const { data, error } = await client.from("test_runs").select(RUN_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toTestRun(data as unknown as RunRow) : undefined;
}

// Ids ride the query string, as in tasks.ts: a request stays well under the gateway's URL limit.
const BY_ID_CHUNK = 100;

/**
 * The ids among `runs` whose cloud row is deleted. A run the caller may not read is just as absent
 * from the answer as a deleted one, so absence counts only for a run whose project the caller can
 * read: `test_runs_select_member` and `projects_select_member` both ask for the same workspace
 * membership. The projects are read last: a membership lost in between hides them too. Any failed
 * read throws.
 */
export async function deletedTestRuns(client: SupabaseClient, runs: readonly Pick<TestRun, "id" | "projectId">[]): Promise<string[]> {
  const found = await idsIn(client, "test_runs", runs.map((r) => r.id));
  const absent = runs.filter((r) => !found.has(r.id));
  const readable = await idsIn(client, "projects", [...new Set(absent.map((r) => r.projectId))]);
  return absent.filter((r) => readable.has(r.projectId)).map((r) => r.id);
}

async function idsIn(client: SupabaseClient, table: "test_runs" | "projects", ids: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += BY_ID_CHUNK) {
    const { data, error } = await client.from(table).select("id").in("id", ids.slice(i, i + BY_ID_CHUNK));
    if (error) throw new Error(error.message);
    for (const r of data as { id: string }[]) found.add(r.id);
  }
  return found;
}

export async function insertTestRun(
  client: SupabaseClient,
  run: {
    projectId: string;
    /** Absent for an exploratory run, which carries `exploration` instead. */
    scenarioId?: string;
    scenarioTitle: string;
    target: TestRunTarget;
    status: TestRunStatus;
    plan: TestRunPlan;
    exploration?: TestExploration;
    sessionId?: string;
    error?: string;
    note?: TestRunNote;
  },
): Promise<TestRun> {
  // `started_by` defaults to auth.uid(), which is what the insert policy requires.
  const { data, error } = await client
    .from("test_runs")
    .insert({
      project_id: run.projectId,
      scenario_id: run.scenarioId ?? null,
      scenario_title: run.scenarioTitle,
      target: run.target,
      status: run.status,
      plan: run.plan,
      exploration: run.exploration ?? null,
      session_id: run.sessionId ?? null,
      error: run.error ?? null,
      note: run.note ?? null,
    })
    .select(RUN_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toTestRun(data as unknown as RunRow);
}

export type TestRunPatch = Partial<Pick<TestRun, "status" | "plan" | "problems" | "summary" | "error" | "note" | "sessionId" | "finishedAt" | "target" | "scenarioTitle" | "exploration">>;

// Only the keys present are sent. For the nullable columns a present key with `undefined` or ""
// clears it: a queued run's «waiting for …» note goes away when it starts.
export function toTestRunRow(patch: TestRunPatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.plan !== undefined) row.plan = patch.plan;
  if (patch.problems !== undefined) row.problems = patch.problems;
  if (patch.summary !== undefined) row.summary = patch.summary;
  if (patch.target !== undefined) row.target = patch.target;
  // An exploratory run's flow, as its agent names it.
  if (patch.scenarioTitle !== undefined) row.scenario_title = patch.scenarioTitle;
  if (patch.exploration !== undefined) row.exploration = patch.exploration;
  if ("error" in patch) row.error = patch.error || null;
  if ("note" in patch) row.note = patch.note ?? null;
  if ("sessionId" in patch) row.session_id = patch.sessionId || null;
  if ("finishedAt" in patch) row.finished_at = patch.finishedAt || null;
  return row;
}

/** Only the member who started the run may write it (RLS); anyone else gets an error. */
export async function updateTestRun(client: SupabaseClient, id: string, patch: TestRunPatch): Promise<TestRun> {
  const { data, error } = await client.from("test_runs").update(toTestRunRow(patch)).eq("id", id).select(RUN_COLUMNS).single();
  if (error) throw new Error(error.message);
  return toTestRun(data as unknown as RunRow);
}

/** The run's screenshots, then its row (the starter or the project's owner, per RLS). */
export async function deleteTestRun(client: SupabaseClient, run: Pick<TestRun, "id" | "projectId">): Promise<void> {
  await removeRunImages(client, run.projectId, run.id);
  const { error } = await client.from("test_runs").delete().eq("id", run.id);
  if (error) throw new Error(error.message);
}

// A run keeps at most a screenshot per step and per problem, well under one page of the listing.
const RUN_IMAGE_LIST_LIMIT = 1000;

async function removeRunImages(client: SupabaseClient, projectId: string, runId: string): Promise<void> {
  const bucket = client.storage.from(TEST_RUN_IMAGE_BUCKET);
  const folder = `${projectId}/${runId}`;
  const { data, error } = await bucket.list(folder, { limit: RUN_IMAGE_LIST_LIMIT });
  if (error) throw new Error(error.message);
  const paths = (data ?? []).map((o) => `${folder}/${o.name}`);
  if (!paths.length) return;
  const removed = await bucket.remove(paths);
  if (removed.error) throw new Error(removed.error.message);
}

/**
 * Record where the run's problems (`refs`: step or problem ids) were filed. A problem already
 * filed keeps its first filing: the duplicate is skipped, not an error.
 */
export async function fileTestRunIssues(client: SupabaseClient, runId: string, refs: string[], target: FindingTarget): Promise<void> {
  if (!refs.length) return;
  // `filed_by` defaults to auth.uid(), which is what the insert policy requires.
  const { error } = await client
    .from("test_run_filings")
    .upsert(
      refs.map((ref) => ({ run_id: runId, ref, target })),
      { onConflict: "run_id,ref", ignoreDuplicates: true },
    );
  if (error) throw new Error(error.message);
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** Upload one screenshot under `{projectId}/{runId}/{uuid}.{ext}`; returns the storage path. */
export async function uploadTestRunImage(client: SupabaseClient, projectId: string, runId: string, bytes: Uint8Array, contentType = "image/png"): Promise<string> {
  const path = `${projectId}/${runId}/${crypto.randomUUID()}.${IMAGE_EXT[contentType] ?? "png"}`;
  const { error } = await client.storage.from(TEST_RUN_IMAGE_BUCKET).upload(path, bytes, { contentType, upsert: false });
  if (error) throw new Error(error.message);
  return path;
}

/** One screenshot's bytes, for the model that answers a dispute about its step. */
export async function downloadTestRunImage(client: SupabaseClient, path: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const { data, error } = await client.storage.from(TEST_RUN_IMAGE_BUCKET).download(path);
  if (error) throw new Error(error.message);
  return { bytes: new Uint8Array(await data.arrayBuffer()), contentType: data.type || "image/png" };
}

/** Short-lived signed URLs for run screenshots, by path; a path that could not be signed is absent. */
export async function testRunImageUrls(client: SupabaseClient, paths: string[], expiresIn = 3600): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const { data, error } = await client.storage.from(TEST_RUN_IMAGE_BUCKET).createSignedUrls(paths, expiresIn);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl;
  return out;
}

// ── «Обговорення» (docs/specs/2026-12-14-testing-verdict-dispute.md, 20261214090000_testing_verdict_disputes.sql) ──

const MESSAGE_COLUMNS = "id, run_id, author, member_id, step_id, text, verdict, created_at";

type MessageRow = {
  id: string;
  run_id: string;
  author: "member" | "agent";
  member_id: string;
  step_id: string | null;
  text: string;
  verdict: unknown;
  created_at: string;
};

export function toTestRunMessage(row: MessageRow): TestRunMessage {
  const m: TestRunMessage = { id: row.id, runId: row.run_id, author: row.author, memberId: row.member_id, text: row.text, at: row.created_at };
  if (row.step_id) m.stepId = row.step_id;
  const v = row.verdict;
  if (isObject(v) && typeof v.stepId === "string" && typeof v.from === "string" && typeof v.to === "string")
    m.verdict = { stepId: v.stepId, from: v.from as TestStepStatus, to: v.to as TestStepStatus };
  return m;
}

/** The run's discussion, oldest first. */
export async function listTestRunMessages(client: SupabaseClient, runId: string): Promise<TestRunMessage[]> {
  const { data, error } = await client.from("test_run_messages").select(MESSAGE_COLUMNS).eq("run_id", runId).order("created_at").order("id");
  if (error) throw new Error(error.message);
  return (data as MessageRow[]).map(toTestRunMessage);
}

/** A member's message, as themselves; refused (RLS) while the run is still active. */
export async function insertTestRunMessage(client: SupabaseClient, runId: string, input: { text: string; stepId?: string | undefined }): Promise<TestRunMessage> {
  // `author` defaults to 'member' and `member_id` to auth.uid(), which is what the insert policy requires.
  const { data, error } = await client
    .from("test_run_messages")
    .insert({ run_id: runId, step_id: input.stepId ?? null, text: input.text })
    .select(MESSAGE_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toTestRunMessage(data as MessageRow);
}

/**
 * The tester agent's reply (`record_test_run_reply`): its message and, with `verdict`, the step's new
 * verdict and the run's status recomputed — whoever started the run. The message carries the change
 * it made; none when the step already had that verdict.
 */
export async function recordTestRunReply(
  client: SupabaseClient,
  input: { runId: string; text: string; stepId?: string | undefined; verdict?: { stepId: string; status: string; note: string } | undefined },
): Promise<TestRunMessage> {
  const { data, error } = await client.rpc("record_test_run_reply", {
    p_run_id: input.runId,
    p_text: input.text,
    p_step_id: input.stepId ?? null,
    p_verdict: input.verdict ?? null,
  });
  if (error) throw new Error(error.message);
  return toTestRunMessage(data as MessageRow);
}
