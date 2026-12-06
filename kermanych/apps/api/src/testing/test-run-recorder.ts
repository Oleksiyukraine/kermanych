// apps/api/src/testing/test-run-recorder.ts
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decisions 3, 5, 6): the runs this
// machine drives, as last written to the cloud, and the tools a run's agent reports through on
// the session's `kermanych` MCP server (browser/browser-mcp.service.ts): a verdict per given step
// for a run of a saved scenario, and for an exploratory run
// (docs/specs/2026-12-06-exploratory-testing.md) each step of the flow it builds and the flow's
// name; a problem noticed on the way for both. Every write of one run goes through one chain, so
// a verdict, a problem and the run's end never overwrite each other's plan. Kept apart from
// TestingService so the MCP server can record a verdict without depending on the supervisor.
import { Injectable, Optional } from "@nestjs/common";
import { Subject, type Observable } from "rxjs";
import {
  TEST_EXPLORATION_STEPS_MAX,
  TEST_FLOW_STEP_TOOL,
  TEST_FLOW_TOOL,
  TEST_NOTE_MAX,
  TEST_PROBLEMS_MAX,
  TEST_PROBLEM_TOOL,
  TEST_REPORTED_STATUSES,
  TEST_SCENARIO_DESCRIPTION_MAX,
  TEST_SCENARIO_TITLE_MAX,
  TEST_STEP_RESULT_TOOL,
  TEST_STEP_TEXT_MAX,
  allPlanActions,
  isTestReportedStatus,
  isTestRunActive,
  withExploredStep,
  withStepResult,
  type Session,
  type TestRun,
} from "@kermanych/core";
import { updateTestRun, uploadTestRunImage, type TestRunPatch } from "@kermanych/cloud";
import { AuthService } from "../auth/auth.service";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

// A problem's title is one line, like a card's.
export const TEST_PROBLEM_TITLE_MAX = 200;

const SCREENSHOT_PROP = {
  type: "boolean",
  description: "true: Kermanych attaches what is on the screen now (the page or the device). Pass it for a failure.",
};

export const TEST_STEP_RESULT_TOOL_DEF = {
  name: TEST_STEP_RESULT_TOOL,
  description:
    "Record your verdict on ONE step of this run, right after you performed it. Call it exactly once per step, in order; it is saved at once in the run's results. " +
    "`passed`: the app did what the step expects. `failed`: it did not — the note says what you did, what you expected and what you saw, and you pass `screenshot: true`. " +
    "`blocked`: you could not perform the step (no account with the needed role, a sign-in you cannot pass, missing data, the preview does not start) — the note says what stopped you. Never report a result you did not observe.",
  inputSchema: {
    type: "object",
    properties: {
      stepId: { type: "string", description: "The step's id as given in your instructions, e.g. `3`." },
      status: { type: "string", enum: [...TEST_REPORTED_STATUSES] },
      note: { type: "string", maxLength: TEST_NOTE_MAX, description: "What you did and saw; for failed — expected vs actual; for blocked — the reason. In the language you were told to communicate in." },
      screenshot: SCREENSHOT_PROP,
    },
    required: ["stepId", "status", "note"],
    additionalProperties: false,
  },
};

export const TEST_PROBLEM_TOOL_DEF = {
  name: TEST_PROBLEM_TOOL,
  description:
    "Record a problem you noticed that is not the outcome of a step: an error in the console, a broken layout, a very slow page, a wrong text. Once per problem; a failed step is recorded as that step, not here.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: TEST_PROBLEM_TITLE_MAX, description: "One line naming the problem." },
      details: { type: "string", maxLength: TEST_NOTE_MAX, description: "Where it happened, what you saw and what you expected. In the language you were told to communicate in." },
      screenshot: SCREENSHOT_PROP,
    },
    required: ["title", "details"],
    additionalProperties: false,
  },
};

// An exploratory run has no steps given in advance: its agent adds them as it walks the flow.
export const TEST_FLOW_STEP_TOOL_DEF = {
  name: TEST_FLOW_STEP_TOOL,
  description:
    "Record ONE step of the flow you are building, right after you performed it in the app; it is added to the run's steps at once, in the order you call it. Record only an action of the flow itself — not a look around — and never a step you did not perform. " +
    "`passed`: the app answered the way a user would expect. `failed`: it did not — the note says what you saw instead, and you pass `screenshot: true`. " +
    "`blocked`: you could not go on (no account with the needed role, a sign-in you cannot pass, the preview does not start) — the note says what stopped you.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        maxLength: TEST_STEP_TEXT_MAX,
        description: "What the user does: one action, naming the control as the screen shows it. Say the kind of value to type (a product name), not the value you typed. In the language you were told to communicate in.",
      },
      expected: { type: "string", maxLength: TEST_STEP_TEXT_MAX, description: "What the app showed or did in answer: what a later run of this step must see." },
      status: { type: "string", enum: [...TEST_REPORTED_STATUSES], default: "passed" },
      note: { type: "string", maxLength: TEST_NOTE_MAX, description: "For failed — what you saw instead; for blocked — the reason. Optional for passed." },
      screenshot: SCREENSHOT_PROP,
      cleanup: { type: "boolean", default: false, description: "true: the step removes what the flow created; it goes to the scenario's «After the run» block." },
    },
    required: ["action", "expected"],
    additionalProperties: false,
  },
};

export const TEST_FLOW_TOOL_DEF = {
  name: TEST_FLOW_TOOL,
  description:
    "Name the flow you built, once it is complete or a failed or blocked step ended it: the operator saves it as a test scenario under this title. Call it once, after the last step; a second call replaces the first.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: TEST_SCENARIO_TITLE_MAX, description: "A short name of the flow, e.g. «Product: create and publish». In the language you were told to communicate in." },
      description: { type: "string", maxLength: TEST_SCENARIO_DESCRIPTION_MAX, description: "The flow in one or two sentences: what the user does and what comes of it." },
    },
    required: ["title", "description"],
    additionalProperties: false,
  },
};

export const TEST_RUN_TOOL_NAMES = new Set([TEST_STEP_RESULT_TOOL, TEST_PROBLEM_TOOL, TEST_FLOW_STEP_TOOL, TEST_FLOW_TOOL]);

const FLOW_FULL = `This exploration already holds ${TEST_EXPLORATION_STEPS_MAX} steps: no more are recorded. Name the flow with ${TEST_FLOW_TOOL} and end your turn.`;

/** The current screen of a run: the PNG the browser host or the device took. */
export type RunScreenshot = { bytes: Uint8Array; contentType: string };

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

@Injectable()
export class TestRunRecorder {
  // Run id → the run as last written; present while this machine drives it.
  private runs = new Map<string, TestRun>();
  private tails = new Map<string, Promise<unknown>>();
  private updates = new Subject<TestRun>();
  /** Every write of a run, as the cloud answered it — TestingService relays it as `test_run_update`. */
  readonly updates$: Observable<TestRun> = this.updates.asObservable();

  // Optional so specs construct it without a sign-in — then every write refuses.
  constructor(@Optional() private auth?: AuthService) {}

  track(run: TestRun): void {
    this.runs.set(run.id, run);
  }

  get(runId: string): TestRun | undefined {
    return this.runs.get(runId);
  }

  forget(runId: string): void {
    this.runs.delete(runId);
  }

  /** The reporting tools a run's session is listed: those of the run's kind. */
  toolDefs(runId: string) {
    return this.runs.get(runId)?.exploration ? [TEST_FLOW_STEP_TOOL_DEF, TEST_FLOW_TOOL_DEF, TEST_PROBLEM_TOOL_DEF] : [TEST_STEP_RESULT_TOOL_DEF, TEST_PROBLEM_TOOL_DEF];
  }

  /** One call of a reporting tool (TEST_RUN_TOOL_NAMES) from a run's session. A refusal throws: the MCP server answers it as a tool error. */
  call(session: Session, name: string, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
    if (name === TEST_STEP_RESULT_TOOL) return this.reportStep(session, args, capture);
    if (name === TEST_FLOW_STEP_TOOL) return this.recordFlowStep(session, args, capture);
    if (name === TEST_FLOW_TOOL) return this.describeFlow(session, args);
    return this.reportProblem(session, args, capture);
  }

  /**
   * One write of a tracked run, after every write of it already queued. `patch` may read the run
   * as the previous write left it; a throw refuses this write alone.
   */
  update(runId: string, patch: TestRunPatch | ((cur: TestRun) => TestRunPatch)): Promise<TestRun> {
    const go = async (): Promise<TestRun> => {
      const cur = this.runs.get(runId);
      if (!cur) throw new Error("This «Тестування» run has ended: nothing more is recorded.");
      const next = await updateTestRun(this.client(), runId, typeof patch === "function" ? patch(cur) : patch);
      if (this.runs.has(runId)) this.runs.set(runId, next);
      this.updates.next(next);
      return next;
    };
    const run = (this.tails.get(runId) ?? Promise.resolve()).then(go, go);
    const tail = run.catch(() => undefined);
    this.tails.set(runId, tail);
    void tail.then(() => {
      if (this.tails.get(runId) === tail) this.tails.delete(runId);
    });
    return run;
  }

  /** `report_step_result` from the session of a run of a saved scenario. */
  private async reportStep(session: Session, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
    const run = this.activeRun(session);
    if (run.exploration) throw new Error(`This run explores: it has no steps given in advance. Record each step of your flow with ${TEST_FLOW_STEP_TOOL}.`);
    const stepId = typeof args.stepId === "string" ? args.stepId.trim() : "";
    if (!stepId) throw new Error("`stepId` is required.");
    if (!allPlanActions(run.plan).some((a) => a.id === stepId))
      throw new Error(`Unknown step \`${stepId}\`: use a step id from your instructions (${allPlanActions(run.plan).map((a) => a.id).join(", ")}).`);
    const status = args.status;
    if (!isTestReportedStatus(status)) throw new Error(`\`status\` must be one of ${TEST_REPORTED_STATUSES.join(", ")}.`);
    const note = this.text(args.note, "note", TEST_NOTE_MAX);
    const shot = await this.screenshot(run, args.screenshot, capture);
    await this.update(run.id, (cur) => ({
      plan: withStepResult(cur.plan, stepId, { status, note, ...(shot.path ? { screenshot: shot.path } : {}), at: new Date().toISOString() }),
    }));
    return ok(`Recorded step ${stepId} as ${status}.${shot.path ? " The screenshot is attached." : ""}${shot.failed ? ` No screenshot: ${shot.failed}` : ""}`);
  }

  /** `record_flow_step` from an exploratory run's session: one more step of its flow, with how it went. */
  private async recordFlowStep(session: Session, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
    const run = this.exploratoryRun(session, TEST_FLOW_STEP_TOOL);
    const action = this.text(args.action, "action", TEST_STEP_TEXT_MAX);
    if (!action) throw new Error("`action` is required: what the user does.");
    const expected = this.optionalText(args.expected, "expected", TEST_STEP_TEXT_MAX);
    const status = args.status ?? "passed";
    if (!isTestReportedStatus(status)) throw new Error(`\`status\` must be one of ${TEST_REPORTED_STATUSES.join(", ")}.`);
    const note = this.optionalText(args.note, "note", TEST_NOTE_MAX);
    if (status !== "passed" && !note) throw new Error(`\`note\` is required for a ${status} step: say what ${status === "failed" ? "you saw instead" : "stopped you"}.`);
    if (args.cleanup !== undefined && args.cleanup !== null && typeof args.cleanup !== "boolean") throw new Error("`cleanup` must be true or false.");
    const cleanup = args.cleanup === true;
    if (allPlanActions(run.plan).length >= TEST_EXPLORATION_STEPS_MAX) throw new Error(FLOW_FULL);
    const shot = await this.screenshot(run, args.screenshot, capture);
    let id = "";
    let left = 0;
    await this.update(run.id, (cur) => {
      const count = allPlanActions(cur.plan).length;
      if (count >= TEST_EXPLORATION_STEPS_MAX) throw new Error(FLOW_FULL);
      const next = withExploredStep(cur.plan, { text: action, expected, result: { status, note, ...(shot.path ? { screenshot: shot.path } : {}), at: new Date().toISOString() }, ...(cleanup ? { cleanup } : {}) });
      id = next.id;
      left = TEST_EXPLORATION_STEPS_MAX - count - 1;
      return { plan: next.plan };
    });
    return ok(
      `Recorded step ${id} as ${status}${cleanup ? " (after the run)" : ""}.${shot.path ? " The screenshot is attached." : ""}${shot.failed ? ` No screenshot: ${shot.failed}` : ""}` +
        (left <= 5 ? ` Room for ${left} more: finish the flow.` : ""),
    );
  }

  /** `describe_flow` from an exploratory run's session: the title and the description of the flow it built. */
  private async describeFlow(session: Session, args: Record<string, unknown>): Promise<ToolResult> {
    const run = this.exploratoryRun(session, TEST_FLOW_TOOL);
    const title = this.text(args.title, "title", TEST_SCENARIO_TITLE_MAX);
    if (!title) throw new Error("`title` is required.");
    const description = this.optionalText(args.description, "description", TEST_SCENARIO_DESCRIPTION_MAX);
    const next = await this.update(run.id, (cur) => ({ scenarioTitle: title, exploration: { hint: cur.exploration?.hint ?? "", description } }));
    return ok(`The flow is named «${title}».${allPlanActions(next.plan).length ? "" : ` It has no steps yet: record them with ${TEST_FLOW_STEP_TOOL}.`}`);
  }

  /** `report_test_problem` from the run's session. */
  private async reportProblem(session: Session, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
    const run = this.activeRun(session);
    const title = this.text(args.title, "title", TEST_PROBLEM_TITLE_MAX);
    if (!title) throw new Error("`title` is required.");
    const details = this.text(args.details, "details", TEST_NOTE_MAX);
    if (run.problems.length >= TEST_PROBLEMS_MAX) throw new Error(`This run already holds ${TEST_PROBLEMS_MAX} problems: no more are recorded.`);
    const shot = await this.screenshot(run, args.screenshot, capture);
    let id = "";
    await this.update(run.id, (cur) => {
      if (cur.problems.length >= TEST_PROBLEMS_MAX) throw new Error(`This run already holds ${TEST_PROBLEMS_MAX} problems: no more are recorded.`);
      id = `p${cur.problems.length + 1}`;
      return { problems: [...cur.problems, { id, title, details, ...(shot.path ? { screenshot: shot.path } : {}), at: new Date().toISOString() }] };
    });
    return ok(`Recorded problem ${id}.${shot.path ? " The screenshot is attached." : ""}${shot.failed ? ` No screenshot: ${shot.failed}` : ""}`);
  }

  // The run the session reports for, while it is still going.
  private activeRun(session: Session): TestRun {
    if (!session.testRun) throw new Error("This tool is only for «Тестування» runs.");
    const run = this.runs.get(session.testRun);
    if (!run || !isTestRunActive(run.status)) throw new Error("This «Тестування» run has ended: nothing more is recorded.");
    return run;
  }

  // The exploratory run the session records a flow for; a run of a saved scenario has its steps already.
  private exploratoryRun(session: Session, tool: string): TestRun {
    const run = this.activeRun(session);
    if (!run.exploration) throw new Error(`${tool} is only for exploratory runs: this run walks a saved scenario — report each of its steps with ${TEST_STEP_RESULT_TOOL}.`);
    return run;
  }

  private text(v: unknown, field: string, max: number): string {
    if (typeof v !== "string") throw new Error(`\`${field}\` must be a string.`);
    const t = v.trim();
    if (t.length > max) throw new Error(`\`${field}\` is longer than ${max} characters: shorten it.`);
    return t;
  }

  // A field the agent may leave out.
  private optionalText(v: unknown, field: string, max: number): string {
    return v === undefined || v === null ? "" : this.text(v, field, max);
  }

  // A screenshot that cannot be taken or stored does not cost the verdict: it is recorded
  // without one, and the answer says why.
  private async screenshot(run: TestRun, wanted: unknown, capture: () => Promise<RunScreenshot>): Promise<{ path?: string; failed?: string }> {
    if (wanted !== undefined && wanted !== null && typeof wanted !== "boolean") throw new Error("`screenshot` must be true or false.");
    if (wanted !== true) return {};
    try {
      const shot = await capture();
      return { path: await uploadTestRunImage(this.client(), run.projectId, run.id, shot.bytes, shot.contentType) };
    } catch (err) {
      return { failed: (err as Error)?.message ?? String(err) };
    }
  }

  private client() {
    if (!this.auth) throw new Error("not signed in");
    return this.auth.cloudClient();
  }
}
