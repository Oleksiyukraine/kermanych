// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): saved scenarios an agent runs in the
// live app. This module is the shared contract between the cloud wrappers (the row shapes), the
// api (expansion at a run's start, the run's MCP tools, the end of a run), the UI (the editor, the
// results, the task text) and the model (the steps block and the appended contract).
//
// A scenario is a list of steps; a step is an action with its expected result, or a live
// reference to another scenario of the same project (decision 4). A run expands the references at
// its start into a plan — a tree whose groups are the referenced scenarios — and keeps that plan,
// so the history keeps its meaning after a scenario is edited.
//
// An exploratory run (docs/specs/2026-12-06-exploratory-testing.md) has no scenario: its agent
// explores the app as a new user, builds one flow and records the steps into the run's plan as it
// walks them; the operator saves the flow as a scenario afterwards.

import { platformHasDevice, type Platform } from "./platform";
import { CREDENTIAL_TOOL, DEVICE_CREDENTIAL_TOOL, type TesterAccount } from "./tester";
import type { FindingTarget } from "./findings";
import type { ThinkingLevel } from "./thinking";

// How a verdict reads in a prompt (model-facing, so English).
const RESULT_MARK: Record<TestStepStatus, string> = { passed: "passed", failed: "FAILED", blocked: "BLOCKED", skipped: "not reached" };

// ── names shared by the api, the UI and the model ───────────────────────────────────────────

/** The MCP tool that records one step's verdict. */
export const TEST_STEP_RESULT_TOOL = "report_step_result";
/** The MCP tool that records a problem the agent noticed that is not one step's outcome. */
export const TEST_PROBLEM_TOOL = "report_test_problem";
/** The MCP tool an exploratory run records one step of the flow it builds with. */
export const TEST_FLOW_STEP_TOOL = "record_flow_step";
/** The MCP tool an exploratory run names and describes the flow it built with. */
export const TEST_FLOW_TOOL = "describe_flow";
/** The private storage bucket of run screenshots: `{projectId}/{runId}/{uuid}.png`. */
export const TEST_RUN_IMAGE_BUCKET = "test-run-images";
/** What the agent puts into the name of everything it creates (decision 8). */
export const TEST_DATA_MARK = "[kermanych-test]";
/** A testing copy unused this long is removed by housekeeping (decision 7). */
export const TESTING_COPY_IDLE_DAYS = 7;

// The table's checks, mirrored so the editor refuses before the database does.
export const TEST_SCENARIO_TITLE_MAX = 120;
export const TEST_SCENARIO_DESCRIPTION_MAX = 4000;
export const TEST_STEP_TEXT_MAX = 1000;
export const TEST_STEPS_MAX = 100;
// The longest note a verdict or a problem keeps: a paragraph, not a log dump.
export const TEST_NOTE_MAX = 4000;
// A runaway agent stops here: report_test_problem refuses past it.
export const TEST_PROBLEMS_MAX = 30;
// The deepest chain of references a run expands.
export const TEST_NESTING_MAX = 8;
// The most steps one exploratory run records, both sections together: a flow a person repeats,
// not a tour of the product.
export const TEST_EXPLORATION_STEPS_MAX = 40;
// The longest «На що звернути увагу» an exploratory run takes.
export const TEST_EXPLORATION_HINT_MAX = 2000;
/**
 * The effort an exploratory run starts on when the project's tester settings choose none
 * (docs/specs/2026-12-06-exploratory-testing.md, decision 10): the agent decides where to go
 * itself, which a walk through known steps (TESTER_DEFAULT_EFFORT) does not ask of it.
 */
export const EXPLORATION_DEFAULT_EFFORT: ThinkingLevel = "medium";

// ── scenarios ───────────────────────────────────────────────────────────────────────────────

export type TestActionStep = { id: string; kind: "action"; text: string; expected: string };
/** A live reference: at a run's start it becomes the referenced scenario's current steps. */
export type TestRefStep = { id: string; kind: "scenario"; scenarioId: string };
export type TestStep = TestActionStep | TestRefStep;

export type TestScenario = {
  id: string;
  projectId: string;
  title: string;
  /** The operator's free text the steps were drafted from; kept for the next redraft. */
  description: string;
  steps: TestStep[];
  /** «Після запуску»: run always, also after a failure (decision 8). */
  cleanup: TestStep[];
  /** The exploratory run this scenario was saved from; absent for one written by hand, or once that run is deleted. */
  sourceRunId?: string;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TestScenarioInput = Pick<TestScenario, "title" | "description" | "steps" | "cleanup">;

function isStr(v: unknown): v is string {
  return typeof v === "string";
}

/** An untrusted value (a jsonb column, a request body) → its steps; malformed entries are dropped. */
export function readTestSteps(v: unknown): TestStep[] {
  if (!Array.isArray(v)) return [];
  const out: TestStep[] = [];
  for (const raw of v) {
    if (typeof raw !== "object" || raw === null) continue;
    const s = raw as Record<string, unknown>;
    if (!isStr(s.id) || !s.id) continue;
    if (s.kind === "action" && isStr(s.text)) out.push({ id: s.id, kind: "action", text: s.text, expected: isStr(s.expected) ? s.expected : "" });
    else if (s.kind === "scenario" && isStr(s.scenarioId) && s.scenarioId) out.push({ id: s.id, kind: "scenario", scenarioId: s.scenarioId });
  }
  return out;
}

/** The scenarios a scenario references directly, unique, in order. */
export function scenarioRefs(s: Pick<TestScenario, "steps" | "cleanup">): string[] {
  return [...new Set([...s.steps, ...s.cleanup].filter((x): x is TestRefStep => x.kind === "scenario").map((x) => x.scenarioId))];
}

export type TestScenarioError =
  | { kind: "title" }
  | { kind: "title-long" }
  | { kind: "description-long" }
  | { kind: "no-steps" }
  | { kind: "too-many-steps" }
  | { kind: "step-empty"; stepId: string }
  | { kind: "step-long"; stepId: string }
  | { kind: "self-ref" }
  | { kind: "cycle"; via: string };

/**
 * What is wrong with a scenario before it is saved, or null. `id` is the scenario's own id (absent
 * for a new one); `all` the project's scenarios, for the cycle check the database repeats.
 */
export function testScenarioError(id: string | undefined, input: TestScenarioInput, all: readonly Pick<TestScenario, "id" | "steps" | "cleanup">[]): TestScenarioError | null {
  if (!input.title.trim()) return { kind: "title" };
  if (input.title.trim().length > TEST_SCENARIO_TITLE_MAX) return { kind: "title-long" };
  if (input.description.length > TEST_SCENARIO_DESCRIPTION_MAX) return { kind: "description-long" };
  if (input.steps.length === 0) return { kind: "no-steps" };
  if (input.steps.length > TEST_STEPS_MAX || input.cleanup.length > TEST_STEPS_MAX) return { kind: "too-many-steps" };
  for (const s of [...input.steps, ...input.cleanup]) {
    if (s.kind !== "action") continue;
    if (!s.text.trim()) return { kind: "step-empty", stepId: s.id };
    if (s.text.length > TEST_STEP_TEXT_MAX || s.expected.length > TEST_STEP_TEXT_MAX) return { kind: "step-long", stepId: s.id };
  }
  if (!id) return null;
  const refs = scenarioRefs(input);
  if (refs.includes(id)) return { kind: "self-ref" };
  const byId = new Map(all.map((s) => [s.id, s] as const));
  for (const start of refs) {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === id) return { kind: "cycle", via: start };
      if (seen.has(cur)) continue;
      seen.add(cur);
      const s = byId.get(cur);
      if (s) stack.push(...scenarioRefs(s));
    }
  }
  return null;
}

/** The scenarios that reference `id` directly — what blocks its deletion. */
export function scenarioUsers<T extends Pick<TestScenario, "id" | "steps" | "cleanup">>(id: string, all: readonly T[]): T[] {
  return all.filter((s) => s.id !== id && scenarioRefs(s).includes(id));
}

// ── runs ────────────────────────────────────────────────────────────────────────────────────

/** What a run tests (decision 1): a testing copy of a branch, or an open agent session. */
export type TestRunTarget =
  | { kind: "branch"; branch: string; commit?: string }
  | { kind: "session"; sessionId: string; sessionName: string; branch: string; commit?: string };

export const TEST_RUN_STATUSES = ["queued", "preparing", "running", "passed", "failed", "stopped", "error"] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];
export const TEST_RUN_ACTIVE: readonly TestRunStatus[] = ["queued", "preparing", "running"];

export function isTestRunActive(status: TestRunStatus): boolean {
  return TEST_RUN_ACTIVE.includes(status);
}

export const TEST_STEP_STATUSES = ["passed", "failed", "blocked", "skipped"] as const;
export type TestStepStatus = (typeof TEST_STEP_STATUSES)[number];
/** The statuses the agent may report; `skipped` is Kermanych's own, for steps a run never reached. */
export const TEST_REPORTED_STATUSES = ["passed", "failed", "blocked"] as const;
export type TestReportedStatus = (typeof TEST_REPORTED_STATUSES)[number];

export function isTestReportedStatus(v: unknown): v is TestReportedStatus {
  return typeof v === "string" && (TEST_REPORTED_STATUSES as readonly string[]).includes(v);
}

export type TestStepResult = {
  status: TestStepStatus;
  /** What was done and seen; for failed/blocked — why. Empty for a step Kermanych closed. */
  note: string;
  /** A storage path in TEST_RUN_IMAGE_BUCKET. */
  screenshot?: string;
  /** Kermanych blocked it because this group (a referenced scenario) did not pass. */
  blockedBy?: string;
  at: string;
  /**
   * The agent changed this verdict in the run's «Обговорення»
   * (docs/specs/2026-12-14-testing-verdict-dispute.md): `from` and `note` are its verdict from the
   * run itself, kept through later changes; `by` the member whose dispute it answered last, `at` when.
   */
  revised?: TestStepRevision;
};

export type TestStepRevision = { from: TestStepStatus; note: string; by: string; at: string };

/** One node of a run's plan: an action, or a referenced scenario's steps as a group. */
export type TestRunNode =
  | { kind: "action"; id: string; text: string; expected: string; result?: TestStepResult }
  | { kind: "group"; id: string; scenarioId: string; title: string; children: TestRunNode[] };

export type TestRunAction = Extract<TestRunNode, { kind: "action" }>;
export type TestRunGroup = Extract<TestRunNode, { kind: "group" }>;

/** The expanded steps of a run: the main section and «Після запуску». */
export type TestRunPlan = { main: TestRunNode[]; cleanup: TestRunNode[] };

/** A problem the agent recorded that is not one step's outcome (decision 6). */
export type TestRunProblem = { id: string; title: string; details: string; screenshot?: string; at: string };

/**
 * What makes a run exploratory (docs/specs/2026-12-06-exploratory-testing.md): it walks no saved
 * scenario — its agent builds one flow in the app and records the steps into the run's plan.
 */
export type TestExploration = {
  /** «На що звернути увагу»: the operator's words; empty when the agent chooses the flow itself. */
  hint: string;
  /** The flow in the agent's words, set together with its title once the flow is built; empty until then. */
  description: string;
};

export type TestRun = {
  id: string;
  projectId: string;
  /** The scenario the run walks; absent for an exploratory run. */
  scenarioId?: string;
  /**
   * The scenario's title at the run's start. For an exploratory run: the title its agent gave the
   * flow it built, empty until then.
   */
  scenarioTitle: string;
  startedBy: string;
  target: TestRunTarget;
  status: TestRunStatus;
  plan: TestRunPlan;
  problems: TestRunProblem[];
  /** The agent's closing paragraph. */
  summary: string;
  /** Why the run ended in `error` (or what it waits for while `queued`). */
  error?: string;
  /** What `error` says, structured: the UI words it in its locale, `error` is the fallback. */
  note?: TestRunNote;
  /** The run's local agent session, on the machine that started it. */
  sessionId?: string;
  /** Present for an exploratory run. */
  exploration?: TestExploration;
  /** Where each problem went: keyed by a step id or a problem id (`runIssues`'s `ref`). */
  filings: Record<string, FindingTarget>;
  startedAt: string;
  finishedAt?: string;
};

/**
 * What a run's `error` says, structured for the UI to word: `waiting` — a queued run waits for the
 * run ahead on its target (`title`: that run's scenario; absent for an exploration); `no_flow` —
 * an exploration ended without recording a step; `time_cap` — its agent ran past TEST_RUN_CAP_MS.
 * A run without one shows its `error` as written.
 */
export type TestRunNote = { code: "waiting"; title?: string } | { code: "no_flow" } | { code: "time_cap" };

/**
 * How long a run's agent may work, from its start; a pause on the plan's usage limit does not count
 * (docs/specs/2026-12-31-post-verdict-time-caps.md).
 */
export const TEST_RUN_CAP_MS = 60 * 60_000;

/** An untrusted stored note → a TestRunNote, or undefined. */
export function readTestRunNote(v: unknown): TestRunNote | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { code, title } = v as Record<string, unknown>;
  if (code === "no_flow" || code === "time_cap") return { code };
  if (code === "waiting") return { code, ...(typeof title === "string" && title ? { title } : {}) };
  return undefined;
}

export class TestScenarioCycleError extends Error {
  constructor(readonly scenarioId: string) {
    super(`test scenario ${scenarioId} references itself through other scenarios`);
    this.name = "TestScenarioCycleError";
  }
}

export class TestScenarioMissingError extends Error {
  constructor(readonly scenarioId: string) {
    super(`test scenario ${scenarioId} is referenced but does not exist`);
    this.name = "TestScenarioMissingError";
  }
}

/**
 * A scenario → the plan a run walks: references expanded into groups, any depth, action ids
 * numbered `1`, `2`, … through the main section and then the cleanup, group ids `g1`, `g2`, ….
 * Throws on a cycle, a reference too deep or a missing scenario.
 */
export function expandScenario(root: Pick<TestScenario, "id" | "steps" | "cleanup">, byId: ReadonlyMap<string, Pick<TestScenario, "id" | "title" | "steps" | "cleanup">>): TestRunPlan {
  let actions = 0;
  let groups = 0;
  // A referenced scenario contributes its main steps and then its own cleanup, inside its group:
  // «Залогінитись» has nothing to clean, «Створити товар» may remove its product.
  const walk = (steps: readonly TestStep[], chain: readonly string[]): TestRunNode[] =>
    steps.map((s): TestRunNode => {
      if (s.kind === "action") return { kind: "action", id: String(++actions), text: s.text, expected: s.expected };
      if (chain.includes(s.scenarioId)) throw new TestScenarioCycleError(s.scenarioId);
      if (chain.length >= TEST_NESTING_MAX) throw new TestScenarioCycleError(s.scenarioId);
      const ref = byId.get(s.scenarioId);
      if (!ref) throw new TestScenarioMissingError(s.scenarioId);
      const id = `g${++groups}`;
      const next = [...chain, ref.id];
      return { kind: "group", id, scenarioId: ref.id, title: ref.title, children: [...walk(ref.steps, next), ...walk(ref.cleanup, next)] };
    });
  const main = walk(root.steps, [root.id]);
  const cleanup = walk(root.cleanup, [root.id]);
  return { main, cleanup };
}

/** Every action of a node list, depth first, in run order. */
export function planActions(nodes: readonly TestRunNode[]): TestRunAction[] {
  const out: TestRunAction[] = [];
  const visit = (list: readonly TestRunNode[]) => {
    for (const n of list) {
      if (n.kind === "action") out.push(n);
      else visit(n.children);
    }
  };
  visit(nodes);
  return out;
}

/** Every action of the plan, main section first. */
export function allPlanActions(plan: TestRunPlan): TestRunAction[] {
  return [...planActions(plan.main), ...planActions(plan.cleanup)];
}

/** Every group of the plan, outer before inner. */
export function planGroups(plan: TestRunPlan): TestRunGroup[] {
  const out: TestRunGroup[] = [];
  const visit = (list: readonly TestRunNode[]) => {
    for (const n of list)
      if (n.kind === "group") {
        out.push(n);
        visit(n.children);
      }
  };
  visit(plan.main);
  visit(plan.cleanup);
  return out;
}

function mapActions(nodes: readonly TestRunNode[], f: (a: TestRunAction) => TestRunAction): TestRunNode[] {
  return nodes.map((n) => (n.kind === "action" ? f(n) : { ...n, children: mapActions(n.children, f) }));
}

/** The plan with one action's result set; the same plan when the id names no action. */
export function withStepResult(plan: TestRunPlan, stepId: string, result: TestStepResult): TestRunPlan {
  const f = (a: TestRunAction): TestRunAction => (a.id === stepId ? { ...a, result } : a);
  return { main: mapActions(plan.main, f), cleanup: mapActions(plan.cleanup, f) };
}

/** One step an exploratory run recorded: what the user did, what the app answered and how it went. */
export type ExploredStep = { text: string; expected: string; result: TestStepResult; cleanup?: boolean };

/**
 * The plan of an exploratory run with one more step at the end of its section (`cleanup`: «Після
 * запуску»), and the id the step got: the next number through both sections.
 */
export function withExploredStep(plan: TestRunPlan, step: ExploredStep): { plan: TestRunPlan; id: string } {
  const id = String(allPlanActions(plan).length + 1);
  const node: TestRunAction = { kind: "action", id, text: step.text, expected: step.expected, result: step.result };
  return { id, plan: step.cleanup ? { main: plan.main, cleanup: [...plan.cleanup, node] } : { main: [...plan.main, node], cleanup: plan.cleanup } };
}

/**
 * The scenario «Зберегти як сценарій» offers from an exploratory run: the flow's title and
 * description and every recorded step as an action, the «Після запуску» ones apart. The verdicts
 * stay with the run. `newId` mints step ids.
 */
export function explorationScenarioInput(run: Pick<TestRun, "scenarioTitle" | "plan" | "exploration">, newId: () => string): TestScenarioInput {
  const steps = (nodes: readonly TestRunNode[]): TestStep[] => planActions(nodes).map((a) => ({ id: newId(), kind: "action", text: a.text, expected: a.expected }));
  return { title: run.scenarioTitle.trim(), description: run.exploration?.description ?? "", steps: steps(run.plan.main), cleanup: steps(run.plan.cleanup) };
}

/**
 * A group's status from its steps: failed when any failed, else blocked when any is blocked, else
 * passed when all passed, else skipped when all were skipped; undefined while some step has none.
 */
export function groupStatus(g: TestRunGroup): TestStepStatus | undefined {
  const results = planActions(g.children).map((a) => a.result?.status);
  if (results.includes("failed")) return "failed";
  if (results.includes("blocked")) return "blocked";
  if (results.some((r) => r === undefined)) return undefined;
  if (results.every((r) => r === "skipped")) return "skipped";
  return "passed";
}

/**
 * The plan as a run leaves it (decision 4): an action the agent never reported is `blocked` by the
 * first group of the main section that did not pass before it, or `skipped` when nothing blocked it.
 * The cleanup section is never blocked by the main one: it runs whatever happened.
 */
export function finalizePlan(plan: TestRunPlan, at: string): TestRunPlan {
  const close = (nodes: readonly TestRunNode[], blockable: boolean): TestRunNode[] => {
    let blocker: string | undefined;
    const visit = (list: readonly TestRunNode[]): TestRunNode[] =>
      list.map((n) => {
        if (n.kind === "action") {
          if (n.result) return n;
          return { ...n, result: blocker ? { status: "blocked", note: "", blockedBy: blocker, at } : { status: "skipped", note: "", at } };
        }
        const children = visit(n.children);
        const done: TestRunGroup = { ...n, children };
        const status = groupStatus(done);
        if (blockable && !blocker && (status === "failed" || status === "blocked")) blocker = n.id;
        return done;
      });
    return visit(nodes);
  };
  return { main: close(plan.main, true), cleanup: close(plan.cleanup, false) };
}

export type TestRunCounts = { total: number; passed: number; failed: number; blocked: number; skipped: number; pending: number };

export function runCounts(plan: TestRunPlan): TestRunCounts {
  const c: TestRunCounts = { total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, pending: 0 };
  for (const a of allPlanActions(plan)) {
    c.total++;
    if (a.result) c[a.result.status]++;
    else c.pending++;
  }
  return c;
}

/**
 * How a finished run ended: `failed` when any step failed or was blocked, `passed` otherwise. The
 * problems the agent noticed on the way are listed apart and do not fail the run.
 */
export function finishedRunStatus(plan: TestRunPlan): "passed" | "failed" {
  const c = runCounts(plan);
  return c.failed + c.blocked > 0 ? "failed" : "passed";
}

/** One thing a task can be filed from (decision 6): a failed or blocked step, or a recorded problem. */
export type TestRunIssue = {
  /** The step id or the problem id — the key of `TestRun.filings`. */
  ref: string;
  kind: "step" | "problem";
  status?: "failed" | "blocked";
  title: string;
  /** The step's expected result; empty for a problem. */
  expected: string;
  /** The agent's note, or the problem's details. */
  details: string;
  /** The titles of the groups the step sits in, outer first. */
  path: string[];
  blockedBy?: string;
  screenshot?: string;
  filed?: FindingTarget;
};

/** A run's issues in run order: its failed and blocked steps, then its problems. */
export function runIssues(run: Pick<TestRun, "plan" | "problems" | "filings">): TestRunIssue[] {
  const out: TestRunIssue[] = [];
  const visit = (list: readonly TestRunNode[], path: string[]) => {
    for (const n of list) {
      if (n.kind === "group") {
        visit(n.children, [...path, n.title]);
        continue;
      }
      const status = n.result?.status;
      if (status !== "failed" && status !== "blocked") continue;
      // A step Kermanych blocked after a failed group is not a problem of its own: the group's
      // failure is, and filing each blocked step would only repeat it.
      if (n.result?.blockedBy) continue;
      out.push({
        ref: n.id,
        kind: "step",
        status,
        title: n.text,
        expected: n.expected,
        details: n.result?.note ?? "",
        path,
        ...(n.result?.screenshot ? { screenshot: n.result.screenshot } : {}),
        ...(run.filings[n.id] ? { filed: run.filings[n.id] } : {}),
      });
    }
  };
  visit(run.plan.main, []);
  visit(run.plan.cleanup, []);
  for (const p of run.problems)
    out.push({
      ref: p.id,
      kind: "problem",
      title: p.title,
      expected: "",
      details: p.details,
      path: [],
      ...(p.screenshot ? { screenshot: p.screenshot } : {}),
      ...(run.filings[p.id] ? { filed: run.filings[p.id] } : {}),
    });
  return out;
}

/**
 * Where a run came from, named in a task's last line. `exploration`: an exploratory run, whose
 * `scenario` is the flow its agent built (empty when it named none).
 */
export type TestRunOrigin = { project: string; scenario: string; target: string; startedAt: string; exploration?: boolean };

/** The human name of a run's target: `гілка dev` / `сесія «…» (feature/x)`. English like the task body. */
export function testRunTargetLabel(t: TestRunTarget): string {
  return t.kind === "branch" ? `branch \`${t.branch}\`` : `session «${t.sessionName}» (branch \`${t.branch}\`)`;
}

/**
 * A card / issue from a run (decision 6): the title and the markdown body of the chosen issues.
 * English section heads like a finding's; the notes are the agent's own words. The operator edits
 * both in the filing dialog before anything is created. One issue → its own title; several →
 * `null`, and the UI names the card in the operator's language (a counted, pluralized phrase).
 */
export function renderTestRunTask(scenario: string, issues: readonly TestRunIssue[], origin: TestRunOrigin): { title: string | null; description: string } {
  const one = issues.length === 1 ? issues[0] : undefined;
  const title = one ? (scenario ? `${scenario}: ${one.title}` : one.title).slice(0, 120) : null;
  const out: string[] = [];
  for (const [i, issue] of issues.entries()) {
    if (!one) out.push(`## ${i + 1}. ${issue.title}`);
    if (issue.kind === "step") {
      if (issue.path.length) out.push(`**Scenario part:** ${issue.path.join(" → ")}`);
      out.push(`**Step:** ${issue.title}`);
      if (issue.expected.trim()) out.push(`**Expected:** ${issue.expected.trim()}`);
      out.push(`**Result:** ${issue.status === "failed" ? "failed" : "blocked"}${issue.details.trim() ? ` — ${issue.details.trim()}` : ""}`);
    } else out.push(issue.details.trim());
    out.push("");
  }
  const from = origin.exploration
    ? `Found by a Kermanych exploratory test run: project «${origin.project}»${origin.scenario ? `, flow «${origin.scenario}»` : ""}`
    : `Found by a Kermanych test run: project «${origin.project}», scenario «${origin.scenario}»`;
  out.push("---", `${from}, ${origin.target}, ${origin.startedAt}.`);
  return { title, description: out.join("\n").trim() };
}

// ── what may start a run ────────────────────────────────────────────────────────────────────

/**
 * Why «Запустити» cannot start now (decision 12), or null. One function for the api's guard and the
 * UI's disabled-with-hint button. A session target adds its own refusals (`session-*`).
 */
export type TestRunRefusal =
  | "platform" // a back-end project: neither a browser nor a device
  | "no-browser" // a project with a browser, and no desktop browser host (web build)
  | "not-bound" // the project has no local checkout on this machine
  | "session-not-agent" // the chosen session is not an open agent session
  | "session-finished" // it is finished: no worktree
  | "session-busy" // it is mid-turn
  | "session-tested"; // a «Тестувальник» QA run of it is open

export function testRunRefusal(input: {
  platform: Platform | null | undefined;
  browserHost: boolean;
  bound: boolean;
  session?: { kind: string; status: string; worktree: boolean; worktreePath: string; testerOpen: boolean };
}): TestRunRefusal | null {
  if (input.platform === "backend") return "platform";
  if (input.platform !== "mobile" && !input.browserHost) return "no-browser";
  if (!input.bound) return "not-bound";
  const s = input.session;
  if (!s) return null;
  if (s.kind !== "agent") return "session-not-agent";
  if (s.status === "merged" || (s.worktree && !s.worktreePath)) return "session-finished";
  if (s.testerOpen) return "session-tested";
  if (s.status === "thinking" || s.status === "tool") return "session-busy";
  return null;
}

// ── prompt pieces (model-facing, so English) ────────────────────────────────────────────────

function stepLine(a: TestRunAction, indent: string): string {
  const expected = a.expected.trim() ? ` — expected: ${a.expected.trim()}` : "";
  return `${indent}- \`${a.id}\`: ${a.text.trim()}${expected}`;
}

function nodeLines(nodes: readonly TestRunNode[], indent = ""): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind === "action") out.push(stepLine(n, indent));
    else {
      out.push(`${indent}- Scenario «${n.title}» (\`${n.id}\`):`);
      out.push(...nodeLines(n.children, `${indent}  `));
    }
  }
  return out;
}

/** The `{{steps}}` hole: the plan with every step's id, the groups named. */
export function testRunStepsBlock(plan: TestRunPlan): string {
  const main = nodeLines(plan.main).join("\n");
  if (!plan.cleanup.length) return main;
  return `${main}\n\nAfter the run — always, also when steps above failed:\n${nodeLines(plan.cleanup).join("\n")}`;
}

/** The `{{target}}` hole. */
export function testRunTargetLine(t: TestRunTarget): string {
  return t.kind === "branch"
    ? `a fresh copy of branch \`${t.branch}\`${t.commit ? ` at ${t.commit.slice(0, 10)}` : ""}`
    : `the work of session «${t.sessionName}» on branch \`${t.branch}\``;
}

/** The mark of one run: `[kermanych-test] 2026-12-02 14:03` in the machine's local time. */
export function testDataMark(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${TEST_DATA_MARK} ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

// Where a run's agent works: the live preview in its own browser, or a Mobile project's device
// after a clean start. `reading`: how the text above the contract is to be read on a device.
function runSurface(device: boolean, reading: string): string[] {
  return device
    ? [
        "- This is a Mobile project: you test the app on the device. Your first call is `preview_start`: it restarts ",
        "the live preview with the app's data cleared, so the app starts signed out. The device tools are refused until ",
        `it has run. Then drive the app with the \`device_*\` tools. ${reading}\n`,
      ]
    : [
        "- Work in the live preview: `preview_status`, `preview_start` when it is not running, then `browser_navigate` ",
        "with no URL to open it. Your browser starts empty and signed out. The page's console and network requests count ",
        "as what you observed.\n",
      ];
}

/**
 * Appended after the «Тестування за сценарієм» instruction — the default or any rewrite — so no
 * rewrite can drop how a run works and reports (the tester's precedent).
 */
export function scenarioTesterContract(platform: Platform | null | undefined, mark: string): string {
  const device = platformHasDevice(platform);
  const pre = device ? "device" : "browser";
  const credential = device ? DEVICE_CREDENTIAL_TOOL : CREDENTIAL_TOOL;
  const action = device ? "device_tap" : "browser_click";
  const where = device ? "on the device" : "in the browser";
  const surface = runSurface(device, "Where a step says page or click, read screen or tap.");
  return [
    "How this run works and reports — this part is Kermanych's own and applies whatever the instruction above says:\n",
    ...surface,
    `- Walk the steps in order. For every step: perform it ${where}, then call \`${TEST_STEP_RESULT_TOOL}\` exactly once `,
    "with its `stepId`, a `status` and a `note`. `passed` — the app did what the step expects. `failed` — it did not: the ",
    "note says what you did, what you expected and what you saw, and you pass `screenshot: true` so Kermanych attaches ",
    "the current screen. `blocked` — you could not perform the step (no account with the needed role, a sign-in you ",
    "cannot pass, missing data, the preview does not start): the note says what stopped you. A step that names an account ",
    "or a role is performed with that account: when the test accounts have none of that name or role, the step is ",
    "`blocked` — never `passed` with another account. When you could perform a step only in a way it does not describe ",
    "(the control is elsewhere, a direct URL instead of the navigation it names), say what differs in the note: the ",
    "operator corrects the step from it. Never report a result you did not observe.\n",
    "- A «Scenario» entry is another scenario whose steps are listed under it. When one of its steps fails or is ",
    "blocked, stop the steps before «After the run»: do not try the rest, Kermanych marks them blocked. Then go on with ",
    "«After the run».\n",
    "- The steps under «After the run» clean up: perform them always, also when earlier steps failed, and report each.\n",
    `- Put \`${mark}\` into the name or title of everything you create (a product, a user, an order), so test data is `,
    "easy to find and remove.\n",
    `- A problem you notice that is not the outcome of a step — an error in the console, a broken layout, a very slow `,
    `page, a wrong text — goes to \`${TEST_PROBLEM_TOOL}\`, once per problem. Do not repeat a failed step there.\n`,
    "- Nobody answers questions during the run: never ask and never wait for an answer. When something stops you, ",
    "mark the step blocked with the reason and go on. The operator may write to you during the run: follow their hints.\n",
    "- Be quick: the steps already say what to do, so this is a walk through a known flow, not an investigation. Open ",
    "code or docs only when a step does not tell you where to go, and do not repeat a check you have already observed.\n",
    "- Put calls that follow each other into one response — they run one after another, in order: an action together ",
    `with the check of its result (\`${action}\` then \`${pre}_wait_for\` or \`${pre}_snapshot\`), and a step's `,
    `\`${TEST_STEP_RESULT_TOOL}\` together with the first action of the next step.\n`,
    `- Read the ${device ? "screen" : "page"} with \`${pre}_snapshot\` and \`${pre}_wait_for\`; take a screenshot only to judge `,
    "something visual.\n",
    `- Type logins and passwords only with \`${credential}\`; you are never given a password and must not read one back.\n`,
    "- Write the notes in the language you were told to communicate in.\n",
    "- Do not edit, create or delete any file, and do not commit.\n",
    "- When every step has a verdict, end your turn with one short paragraph: how many steps passed, failed and were ",
    "blocked, and the most important failure.",
  ].join("");
}

// ── an exploratory run (docs/specs/2026-12-06-exploratory-testing.md) ────────────────────────

/** The `{{focus}}` hole of the exploratory tester: the operator's words, or the free choice. */
export function explorationFocusBlock(hint: string): string {
  const text = hint.trim();
  return text ? `The operator asks you to look at this; it decides which flow you build:\n${text}` : "Nothing in particular: choose the flow yourself.";
}

// The most saved scenarios and earlier flows the exploratory tester is shown, and the longest
// line of one: enough to steer away from what is covered, not the scenarios themselves.
const EXPLORATION_FLOWS_MAX = 60;
const EXPLORATION_FLOW_LINE_MAX = 300;

/**
 * The `{{flows}}` hole: what is covered already — the project's saved scenarios, each with its
 * flow in a line, and the titles of the flows earlier exploratory runs built (`explored`, newest
 * first) — so every exploration builds something new.
 */
export function explorationFlowsBlock(scenarios: readonly Pick<TestScenario, "title" | "description" | "steps">[], explored: readonly string[]): string {
  const flowOf = (s: Pick<TestScenario, "description" | "steps">): string => {
    const words = s.description.replace(/\s+/g, " ").trim();
    const flow = words || s.steps.flatMap((x) => (x.kind === "action" && x.text.trim() ? [x.text.trim()] : [])).join(" → ");
    return flow.length > EXPLORATION_FLOW_LINE_MAX ? `${flow.slice(0, EXPLORATION_FLOW_LINE_MAX)}…` : flow;
  };
  const saved = scenarios.slice(0, EXPLORATION_FLOWS_MAX).map((s) => {
    const flow = flowOf(s);
    return `- «${s.title}»${flow ? ` — ${flow}` : ""}`;
  });
  const titles = new Set(scenarios.map((s) => s.title.trim()));
  const earlier = [...new Set(explored.map((t) => t.trim()).filter((t) => t && !titles.has(t)))].slice(0, EXPLORATION_FLOWS_MAX);
  return [
    `Saved scenarios of the project:\n${saved.join("\n") || "(none yet)"}`,
    ...(earlier.length ? [`Flows earlier explorations built, not saved as scenarios:\n${earlier.map((t) => `- «${t}»`).join("\n")}`] : []),
  ].join("\n\n");
}

/**
 * Appended after the «Дослідницьке тестування» instruction — the default or any rewrite — so no
 * rewrite can drop how the flow is recorded, what the run must never touch and how it ends.
 */
export function exploratoryTesterContract(platform: Platform | null | undefined, mark: string): string {
  const device = platformHasDevice(platform);
  const pre = device ? "device" : "browser";
  const credential = device ? DEVICE_CREDENTIAL_TOOL : CREDENTIAL_TOOL;
  const action = device ? "device_tap" : "browser_click";
  const screen = device ? "screen" : "page";
  return [
    "How this run works and reports — this part is Kermanych's own and applies whatever the instruction above says:\n",
    ...runSurface(device, "Where the instruction above says page or click, read screen or tap."),
    `- Record the flow while you walk it. After each user action that moves the flow forward, call \`${TEST_FLOW_STEP_TOOL}\` `,
    `once: \`action\` is what the user does — one action, naming the control the way the ${screen} shows it; \`expected\` is `,
    "what the app showed or did in answer, worded as what a later run of this step must see. `status` is `passed` when the ",
    "app answered the way a user would expect; `failed` when it did not (an error, nothing happened, a wrong result): the ",
    "`note` says what you saw instead, and you pass `screenshot: true` so Kermanych attaches the current screen; `blocked` ",
    "when you could not go on (no account with the needed role, a sign-in you cannot pass, the preview does not start): the ",
    "`note` says what stopped you. Never record a step you did not perform or a result you did not observe.\n",
    "- Looking around is not a step: opening a menu to see what it holds, reading a page, going back. Record only the ",
    "actions of the flow, in the order a person repeats them. A later run walks exactly these steps from a fresh, ",
    "signed-out start, so the flow begins with the sign-in, and its sign-in step names the account in guillemets as the ",
    "test accounts list it (sign in as «admin»). Write a step so that it stays true next time: the kind of value to type ",
    "(a product name), never the value you typed and never the test mark.\n",
    `- Build one flow, in at most ${TEST_EXPLORATION_STEPS_MAX} steps. When it is complete — or a failed or blocked step `,
    `ends it — call \`${TEST_FLOW_TOOL}\` once with a short \`title\` that names the flow («Product: create and publish») `,
    "and a `description`: the flow in one or two sentences. Do not start a second flow.\n",
    `- Put \`${mark}\` into the name or title of everything you create (a product, a user, an order), so test data is `,
    "easy to find and remove.\n",
    "- Touch only what this run created: never delete, deactivate or overwrite anything else, never send a message, an ",
    "invitation or a payment to a real person, and never change the account you signed in with (its password, e-mail or ",
    "role). When the flow created something and the app lets a user remove it, remove it at the end and record those ",
    "steps with `cleanup: true`: they become the «After the run» block of the scenario.\n",
    `- Anything else a new user would trip over — an error in the console, a broken layout, a very slow ${screen}, a wrong `,
    `or untranslated text, a dead end, a control that is hard to find — goes to \`${TEST_PROBLEM_TOOL}\`, once per `,
    "problem. Do not repeat a failed step there.\n",
    "- Nobody answers questions during the run: never ask and never wait for an answer. When something stops you, record ",
    "the step as blocked with the reason, name the flow and end. The operator may write to you during the run: follow ",
    "their hints.\n",
    "- Keep it short: a few looks around, then the flow. You are not asked to cover the whole product.\n",
    "- Put calls that follow each other into one response — they run one after another, in order: an action together ",
    `with the check of its result (\`${action}\` then \`${pre}_wait_for\` or \`${pre}_snapshot\`), and a step's `,
    `\`${TEST_FLOW_STEP_TOOL}\` together with the next action.\n`,
    `- Read the ${screen} with \`${pre}_snapshot\` and \`${pre}_wait_for\`; take a screenshot only to judge `,
    "something visual.\n",
    `- Type logins and passwords only with \`${credential}\`; you are never given a password and must not read one back.\n`,
    "- Write the steps, the title, the description, the notes and the problems in the language you were told to ",
    "communicate in.\n",
    "- Do not edit, create or delete any file, and do not commit.\n",
    "- End your turn with one short paragraph: the flow you built, how many steps it has, and what a new user would ",
    "stumble over.",
  ].join("");
}

// ── drafting steps from free text (decision 3) ──────────────────────────────────────────────

/**
 * What the drafting and refining prompts know about where the steps run
 * (docs/specs/2026-12-04-ground-step-drafts.md): the test accounts by name and note — never a
 * login or a password —, the sign-in page, the testers' notes, and whether the model reads the
 * app's code in the project's checkout.
 */
export type StepDraftContext = {
  accounts: readonly Pick<TesterAccount, "name" | "note">[];
  loginPath: string;
  notes: string;
  platform: Platform | null | undefined;
  code: boolean;
};

// The most warnings one answer keeps (a few things to act on, not a review), and the longest one.
const TEST_DRAFT_WARNINGS_MAX = 5;
const TEST_DRAFT_WARNING_MAX = 500;

type ScenarioShape = Pick<TestScenario, "id" | "title" | "steps" | "cleanup">;

// The titles of every scenario `s` reaches through references, any depth, in walk order.
function includedTitles(s: Pick<TestScenario, "steps" | "cleanup">, byId: ReadonlyMap<string, ScenarioShape>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const stack = [...scenarioRefs(s)].reverse();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const ref = byId.get(id);
    if (!ref) continue;
    out.push(ref.title);
    stack.push(...[...scenarioRefs(ref)].reverse());
  }
  return out;
}

function contextBlock(c: StepDraftContext): string {
  const accounts = c.accounts.length
    ? c.accounts.map((a) => `- «${a.name}»${a.note.trim() ? ` — ${a.note.trim()}` : ""}`).join("\n")
    : "(none on this machine)";
  const where = platformHasDevice(c.platform) ? "screen" : "page";
  return [
    `Test accounts the tester signs in with — by name; Kermanych types their logins and passwords:\n${accounts}\n\n`,
    `Sign-in ${where}: ${c.loginPath.trim() || "not set"}\n\n`,
    `Notes for testers of this project:\n${c.notes.trim() || "None."}\n\n`,
  ].join("");
}

// The rules both prompts share: accounts by name, what the steps may claim about the app.
function groundingRules(c: StepDraftContext): string {
  return [
    "- A step that signs in names the account from the test accounts in guillemets, as it is written there (sign in as ",
    "«admin»). Never name an account or a role that list does not have. When the flow needs a role no account has (the ",
    "description says owner, the list has only «admin»), do not swap in another account and do not invent one: name the ",
    "role as the description does and add a warning that names the missing role, so the operator adds that account in ",
    "the testing settings or rewrites the description. When the list is empty and the flow needs a signed-in user, add a ",
    "warning that the test accounts are to be added in the testing settings.\n",
    c.code
      ? "- You are in the app's repository with read, grep and glob. Before you answer, look up the screens this flow " +
        "passes through — routes, components, button and menu labels, also in translation files — so each step names a " +
        "control the way the UI shows it and expects only what the app really shows. Keep it short: a few targeted " +
        "searches, no other tools, no reading of whole large files. Never describe a control, a menu item or a message " +
        "you did not find: when you cannot find where something is, describe the goal («open the product's page») " +
        "rather than a control, and add a warning that names what you could not confirm.\n"
      : "- You cannot see the app: describe goals («open the product's page») rather than controls whose names you do " +
        "not know, and never invent a label, a menu item or a message.\n",
    "- `warnings` are short sentences in the language of the description, only about what the operator has to act on; ",
    `at most ${TEST_DRAFT_WARNINGS_MAX}, an empty array when there is nothing.\n`,
  ].join("");
}

/**
 * The one-turn prompt that turns the operator's free text into steps; the answer is JSON only:
 * the steps and the warnings the editor shows above them.
 */
export function draftStepsPrompt(text: string, scenarios: readonly ScenarioShape[], context: StepDraftContext): string {
  const byId = new Map(scenarios.map((s) => [s.id, s] as const));
  const known = scenarios.length
    ? scenarios
        .map((s) => {
          const inner = includedTitles(s, byId);
          return `- \`${s.id}\`: ${s.title}${inner.length ? ` (already includes: ${inner.map((x) => `«${x}»`).join(", ")})` : ""}`;
        })
        .join("\n")
    : "(none)";
  return [
    "Turn this description of a user flow into test steps for a tester who will perform them in the running app.\n\n",
    'Answer with JSON only, no prose and no code fence: {"steps":[…],"warnings":["…"]}. Each item of `steps` is either ',
    '{"kind":"action","text":"<what to do>","expected":"<what the app must show or do>"} or ',
    '{"kind":"scenario","scenarioId":"<id>"} — the latter only when a part of the flow is exactly one of the existing ',
    "scenarios below (for example signing in), which is then reused instead of repeating its steps.\n\n",
    "Rules:\n",
    "- One user action per step; `expected` is observable in the app; keep the language of the description; at most ",
    `${TEST_STEPS_MAX} steps.\n`,
    "- The tester stays signed in for the whole run: sign in once. Do not reference a scenario that another referenced ",
    "scenario already includes, and do not repeat a sign-in, unless the flow itself signs out and must sign in again.\n",
    groundingRules(context),
    "\n",
    contextBlock(context),
    `Existing scenarios of the project:\n${known}\n\n`,
    `Description:\n${text.trim()}`,
  ].join("");
}

// The first JSON value of the answer that opens with `open` and closes with `close`, prose around it allowed.
function jsonIn(raw: string, open: string, close: string): unknown {
  const start = raw.indexOf(open);
  const end = raw.lastIndexOf(close);
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function answerObject(raw: string): Record<string, unknown> | undefined {
  const v = jsonIn(raw, "{", "}");
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function readWarnings(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(isStr)
    .map((w) => w.trim().slice(0, TEST_DRAFT_WARNING_MAX))
    .filter(Boolean)
    .slice(0, TEST_DRAFT_WARNINGS_MAX);
}

export type DraftedSteps = { steps: TestStep[]; warnings: string[] };

/**
 * The model's answer → steps with fresh ids and its warnings, or undefined when it is not the
 * asked-for JSON. A bare array of steps is read too (no warnings). References to scenarios outside
 * `known` are dropped. `newId` mints step ids.
 */
export function parseDraftedSteps(raw: string, known: ReadonlySet<string>, newId: () => string): DraftedSteps | undefined {
  const obj = answerObject(raw);
  const parsed = Array.isArray(obj?.steps) ? obj.steps : jsonIn(raw, "[", "]");
  if (!Array.isArray(parsed)) return undefined;
  const steps: TestStep[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const s = item as Record<string, unknown>;
    if (s.kind === "scenario" && isStr(s.scenarioId) && known.has(s.scenarioId)) steps.push({ id: newId(), kind: "scenario", scenarioId: s.scenarioId });
    else if (isStr(s.text) && s.text.trim())
      steps.push({ id: newId(), kind: "action", text: s.text.trim().slice(0, TEST_STEP_TEXT_MAX), expected: isStr(s.expected) ? s.expected.trim().slice(0, TEST_STEP_TEXT_MAX) : "" });
    if (steps.length >= TEST_STEPS_MAX) break;
  }
  return steps.length ? { steps, warnings: readWarnings(obj?.warnings) } : undefined;
}

// ── disputing a verdict (docs/specs/2026-12-14-testing-verdict-dispute.md) ───────────────────

/** The longest message of a run's «Обговорення», the member's or the agent's. */
export const TEST_RUN_MESSAGE_MAX = TEST_NOTE_MAX;

/**
 * One message of a finished run's «Обговорення»: a member disputing a verdict, or the tester
 * agent's reply. Only the agent changes a verdict (decision 1); `verdict` is the change its reply
 * made.
 */
export type TestRunMessage = {
  id: string;
  runId: string;
  author: "member" | "agent";
  /** Who wrote it; for the agent's reply, the member whose machine asked for it. */
  memberId: string;
  /** The step the message is about; absent for the run as a whole. */
  stepId?: string;
  text: string;
  verdict?: { stepId: string; from: TestStepStatus; to: TestStepStatus };
  at: string;
};

/**
 * Whether the step carries a verdict the agent gave and may change (decision 4): not one it never
 * reached (`skipped`) and not one Kermanych blocked after a failed group (nobody walked it).
 */
export function isDisputable(a: TestRunAction): boolean {
  return !!a.result && a.result.status !== "skipped" && !a.result.blockedBy;
}

/** A disputable step of the plan by id, or undefined. */
export function disputableStep(plan: TestRunPlan, stepId: string): TestRunAction | undefined {
  const a = allPlanActions(plan).find((x) => x.id === stepId);
  return a && isDisputable(a) ? a : undefined;
}

function disputeStepLine(a: TestRunAction, path: readonly string[]): string {
  const where = path.length ? ` (in ${path.map((p) => `«${p}»`).join(" → ")})` : "";
  const expected = a.expected.trim() ? ` — expected: ${a.expected.trim()}` : "";
  const r = a.result;
  const lines = [`- step \`${a.id}\`${where}: ${a.text.trim()}${expected}`];
  if (!r) lines.push("  verdict: none — cannot be changed");
  else if (r.blockedBy) lines.push("  verdict: blocked by an earlier failure, never walked — cannot be changed");
  else if (r.status === "skipped") lines.push("  verdict: not reached — cannot be changed");
  else {
    lines.push(`  verdict: ${RESULT_MARK[r.status]}${r.screenshot ? " (a screenshot was taken)" : ""}`);
    if (r.note.trim()) lines.push(`  your note: ${r.note.trim()}`);
    if (r.revised) lines.push(`  during the run you said ${RESULT_MARK[r.revised.from]}: ${r.revised.note.trim() || "(no note)"}`);
  }
  return lines.join("\n");
}

function disputePlanLines(plan: TestRunPlan): string {
  const out: string[] = [];
  const visit = (nodes: readonly TestRunNode[], path: string[]) => {
    for (const n of nodes) {
      if (n.kind === "group") visit(n.children, [...path, n.title]);
      else out.push(disputeStepLine(n, path));
    }
  };
  visit(plan.main, []);
  if (plan.cleanup.length) {
    out.push("After the run (clean-up):");
    visit(plan.cleanup, []);
  }
  return out.join("\n");
}

function discussionLine(m: TestRunMessage): string {
  const about = m.stepId ? ` [about step \`${m.stepId}\`]` : "";
  if (m.author === "member") return `Member${about}: ${m.text.trim()}`;
  const change = m.verdict ? ` (you changed step \`${m.verdict.stepId}\` from ${RESULT_MARK[m.verdict.from]} to ${RESULT_MARK[m.verdict.to]})` : "";
  return `You${about}: ${m.text.trim()}${change}`;
}

/**
 * The one-turn prompt of the tester agent's reply in a run's «Обговорення»: the run with every
 * step's id, verdict and note, the discussion (the last message is the member's to answer), and the
 * step it is about. `screenshot`: the step's screenshot is attached to the prompt. The answer is
 * JSON only: the reply and, when the agent changes its mind, the new verdict of one step.
 */
export function disputeReplyPrompt(input: {
  run: Pick<TestRun, "scenarioTitle" | "target" | "plan" | "summary" | "exploration">;
  messages: readonly TestRunMessage[];
  stepId?: string | undefined;
  screenshot: boolean;
  context: StepDraftContext;
}): string {
  const { run, messages, stepId, screenshot, context } = input;
  const what = run.exploration ? `an exploration of the app that built the flow «${run.scenarioTitle || "unnamed"}»` : `the test scenario «${run.scenarioTitle}»`;
  return [
    `You are the tester agent that walked ${what} in the running app (${testRunTargetLabel(run.target)}). The run has `,
    "ended. A member of the team disputes a verdict you gave. Reconsider it honestly and answer them.\n\n",
    'Answer with JSON only, no prose and no code fence: {"reply":"<your answer to the member>","verdict":null} or ',
    '{"reply":"…","verdict":{"stepId":"<id>","status":"passed|failed|blocked","note":"<your new note>"}}.\n\n',
    "Rules:\n",
    "- Judge by evidence: the step's action and expected result, your note, the screenshot when there is one, and what ",
    "the member explains. The member may know the product better than the step's wording: a control placed elsewhere, ",
    "an expected result the app meets in another form, a message worded differently. When their explanation together ",
    "with what you observed shows that the app did what the step requires, change the verdict.\n",
    "- Do not change a verdict only because the member insists, or on a claim about something you did not observe. When ",
    "your note shows the app failed (an error, a missing result, a wrong value), keep the verdict and say what you saw. ",
    "When only walking the step again would settle it, keep the verdict and say so: the member can run the test again.\n",
    "- You cannot open the app now: decide from what the run recorded and the code.\n",
    context.code
      ? "- You are in the app's repository with read, grep and glob. A few targeted searches may confirm what the app is " +
        "meant to show; the checkout may be on another branch than the one tested, so the code is a hint, not proof. " +
        "No other tools.\n"
      : "- You cannot read the app's code here.\n",
    "- `verdict` changes one step marked as changeable below, to a status different from its current one; `null` when ",
    "you keep every verdict. `note` replaces your note on that step: what was done and seen and why the verdict is what ",
    "it is now. `reply` is a few plain sentences to the member: whether you changed the verdict and why. Write `reply` ",
    "and `note` in the language of the member's last message.\n\n",
    contextBlock(context),
    `Steps of the run:\n${disputePlanLines(run.plan)}\n\n`,
    `Your summary of the run:\n${run.summary.trim() || "(none)"}\n\n`,
    stepId ? `The member's last message is about step \`${stepId}\`${screenshot ? "; its screenshot is attached" : ""}.\n\n` : "The member's last message is about the run as a whole.\n\n",
    `The discussion so far, oldest first:\n${messages.map(discussionLine).join("\n")}`,
  ].join("");
}

export type DisputeReply = { reply: string; verdict?: { stepId: string; status: TestReportedStatus; note: string } };

/**
 * The reply model's answer → its reply and the verdict it changed, or undefined when it is not the
 * asked-for JSON. A verdict for a step that cannot be changed, or to the status the step has, is
 * dropped: the reply stays.
 */
export function parseDisputeReply(raw: string, plan: TestRunPlan): DisputeReply | undefined {
  const obj = answerObject(raw);
  if (!obj || !isStr(obj.reply) || !obj.reply.trim()) return undefined;
  const reply = obj.reply.trim().slice(0, TEST_RUN_MESSAGE_MAX);
  const v = obj.verdict;
  if (typeof v !== "object" || v === null) return { reply };
  const c = v as Record<string, unknown>;
  const step = isStr(c.stepId) ? disputableStep(plan, c.stepId) : undefined;
  if (!step || !isTestReportedStatus(c.status) || c.status === step.result?.status) return { reply };
  const note = (isStr(c.note) && c.note.trim() ? c.note.trim() : reply).slice(0, TEST_NOTE_MAX);
  return { reply, verdict: { stepId: step.id, status: c.status, note } };
}

// ── a scenario run twice in one run ─────────────────────────────────────────────────────────

/**
 * The scenarios a run of `root` would walk more than once — «Логін» referenced directly and again
 * inside another referenced scenario — with how many times, in first-walk order. The editor warns
 * about them; a run still walks them as written (a flow may sign out and sign in again).
 */
export function repeatedScenarios(root: Pick<TestScenario, "steps" | "cleanup"> & { id?: string | undefined }, byId: ReadonlyMap<string, ScenarioShape>): { scenarioId: string; title: string; times: number }[] {
  const times = new Map<string, number>();
  const walk = (steps: readonly TestStep[], chain: readonly string[]) => {
    for (const s of steps) {
      if (s.kind !== "scenario" || chain.includes(s.scenarioId) || chain.length >= TEST_NESTING_MAX) continue;
      const ref = byId.get(s.scenarioId);
      if (!ref) continue;
      times.set(ref.id, (times.get(ref.id) ?? 0) + 1);
      walk([...ref.steps, ...ref.cleanup], [...chain, ref.id]);
    }
  };
  walk([...root.steps, ...root.cleanup], root.id ? [root.id] : []);
  return [...times].filter(([, n]) => n > 1).map(([id, n]) => ({ scenarioId: id, title: byId.get(id)!.title, times: n }));
}

// ── refining steps from a run (docs/specs/2026-12-04-ground-step-drafts.md) ──────────────────

/**
 * The run's actions that walked `scenarioId`'s own steps (main, then cleanup): the run's top level
 * when the run is of that scenario, else the direct actions of the first group of it. Undefined
 * when the run did not walk it.
 */
export function scenarioRunActions(run: Pick<TestRun, "scenarioId" | "plan">, scenarioId: string): TestRunAction[] | undefined {
  const own = (nodes: readonly TestRunNode[]) => nodes.filter((n): n is TestRunAction => n.kind === "action");
  if (run.scenarioId === scenarioId) return own([...run.plan.main, ...run.plan.cleanup]);
  const group = planGroups(run.plan).find((g) => g.scenarioId === scenarioId);
  return group ? own(group.children) : undefined;
}

/**
 * The run «Уточнити кроки за запуском» learns from: the newest finished one (`runs` newest first)
 * in which the agent reported at least one of the scenario's own steps.
 */
export function refineRunFor<T extends Pick<TestRun, "scenarioId" | "plan" | "status">>(runs: readonly T[], scenarioId: string): T | undefined {
  return runs.find((r) => !isTestRunActive(r.status) && !!scenarioRunActions(r, scenarioId)?.some((a) => a.result && a.result.status !== "skipped" && !a.result.blockedBy));
}

/** A rewrite of one action step the refining model proposes, with why. */
export type TestStepChange = { stepId: string; text: string; expected: string; reason: string };
export type RefinedSteps = { changes: TestStepChange[]; warnings: string[] };

function editableLine(s: TestStep, titles: ReadonlyMap<string, string>): string {
  if (s.kind === "scenario") return `- reference to the scenario «${titles.get(s.scenarioId) ?? "?"}» (not editable here)`;
  const expected = s.expected.trim() ? ` — expected: ${s.expected.trim()}` : "";
  return `- \`${s.id}\`: ${s.text.trim()}${expected}`;
}

function observedLine(a: TestRunAction): string {
  const expected = a.expected.trim() ? ` — expected: ${a.expected.trim()}` : "";
  const r = a.result;
  const verdict = !r ? "no verdict" : r.blockedBy ? "blocked by an earlier failure" : RESULT_MARK[r.status];
  const note = r?.note.trim() ? `\n  agent's note: ${r.note.trim()}` : "";
  return `- ${a.text.trim()}${expected}\n  verdict: ${verdict}${note}`;
}

/**
 * The one-turn prompt that rewrites a scenario's steps from what a run of it observed: the
 * operator's current steps (with ids), the run's verdicts and notes for them, and the agent's
 * summary. The answer is JSON only: the changed steps and the warnings.
 */
export function refineStepsPrompt(input: {
  scenario: Pick<TestScenario, "title" | "description" | "steps" | "cleanup">;
  titles: ReadonlyMap<string, string>;
  run: Pick<TestRun, "scenarioTitle" | "summary">;
  observed: readonly TestRunAction[];
  context: StepDraftContext;
}): string {
  const { scenario, titles, run, observed, context } = input;
  const steps = [...scenario.steps.map((s) => editableLine(s, titles)), ...(scenario.cleanup.length ? ["After the run:", ...scenario.cleanup.map((s) => editableLine(s, titles))] : [])].join("\n");
  return [
    `A tester agent walked the test scenario «${scenario.title}» in the running app${run.scenarioTitle !== scenario.title ? ` (inside the scenario «${run.scenarioTitle}»)` : ""}. `,
    "Some steps may describe the app wrongly: a control that is elsewhere, an account or a role that does not exist, an ",
    "expected result the app never shows. Correct those steps from what the run observed.\n\n",
    'Answer with JSON only, no prose and no code fence: {"changes":[{"stepId":"<id>","text":"<what to do>",',
    '"expected":"<what the app must show or do>","reason":"<why, one sentence>"}],"warnings":["…"]}.\n\n',
    "Rules:\n",
    "- Change a step only when the run shows that its wording, not the app, is wrong: the agent's note says the control ",
    "is elsewhere, the step names an account that does not exist, the agent could pass it only in a way it does not ",
    "describe. A step that failed because the app is broken stays as it is — that is a defect the run caught.\n",
    "- `stepId` is one of the ids of the current steps below; leave out every step you do not change. `reason` and the ",
    "texts keep the language of the steps.\n",
    "- The run's steps are the scenario's steps as they were at the run; the operator may have edited them since, so match ",
    "them by meaning, not by position.\n",
    groundingRules(context),
    "\n",
    contextBlock(context),
    `Description of the flow:\n${scenario.description.trim() || "(none)"}\n\n`,
    `Current steps:\n${steps}\n\n`,
    `What the run observed for these steps:\n${observed.map(observedLine).join("\n") || "(nothing)"}\n\n`,
    `The agent's summary of the run:\n${run.summary.trim() || "(none)"}`,
  ].join("");
}

/**
 * The refining model's answer → the changes to steps of `steps` that are actions and really
 * change, or undefined when it is not the asked-for JSON.
 */
export function parseRefinedSteps(raw: string, steps: readonly TestStep[]): RefinedSteps | undefined {
  const obj = answerObject(raw);
  if (!obj || !Array.isArray(obj.changes)) return undefined;
  const byId = new Map(steps.filter((s): s is TestActionStep => s.kind === "action").map((s) => [s.id, s] as const));
  const changes: TestStepChange[] = [];
  for (const item of obj.changes) {
    if (typeof item !== "object" || item === null) continue;
    const c = item as Record<string, unknown>;
    const cur = isStr(c.stepId) ? byId.get(c.stepId) : undefined;
    if (!cur || changes.some((x) => x.stepId === cur.id)) continue;
    const text = isStr(c.text) && c.text.trim() ? c.text.trim().slice(0, TEST_STEP_TEXT_MAX) : cur.text;
    const expected = isStr(c.expected) ? c.expected.trim().slice(0, TEST_STEP_TEXT_MAX) : cur.expected;
    if (text === cur.text && expected === cur.expected) continue;
    changes.push({ stepId: cur.id, text, expected, reason: isStr(c.reason) ? c.reason.trim().slice(0, TEST_DRAFT_WARNING_MAX) : "" });
  }
  return { changes, warnings: readWarnings(obj.warnings) };
}

/** The steps with the changes applied; a change for a step no longer there is ignored. */
export function applyStepChanges(steps: readonly TestStep[], changes: readonly TestStepChange[]): TestStep[] {
  const byId = new Map(changes.map((c) => [c.stepId, c] as const));
  return steps.map((s) => {
    const c = s.kind === "action" ? byId.get(s.id) : undefined;
    return c ? { ...s, text: c.text, expected: c.expected } : s;
  });
}
