// apps/api/src/testing/test-run-recorder.ts
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decisions 3, 5, 6): the runs this
// machine drives, as last written to the cloud, and the two tools a run's agent reports through on
// the session's `kermanych` MCP server (browser/browser-mcp.service.ts). Every write of one run goes
// through one chain, so a verdict, a problem and the run's end never overwrite each other's plan.
// Kept apart from TestingService so the MCP server can record a verdict without depending on the
// supervisor.
import { Injectable, Optional } from "@nestjs/common";
import { Subject, type Observable } from "rxjs";
import {
  TEST_NOTE_MAX,
  TEST_PROBLEMS_MAX,
  TEST_PROBLEM_TOOL,
  TEST_REPORTED_STATUSES,
  TEST_STEP_RESULT_TOOL,
  allPlanActions,
  isTestReportedStatus,
  isTestRunActive,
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
    "Record a problem you noticed that is not the outcome of a step: an error in the console, a broken layout, a very slow page, a wrong text. Once per problem; a failed step is reported with report_step_result, not here.",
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

export const TEST_RUN_TOOL_NAMES = new Set([TEST_STEP_RESULT_TOOL, TEST_PROBLEM_TOOL]);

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

  /** `report_step_result` from the run's session. A refusal throws: the MCP server answers it as a tool error. */
  async reportStep(session: Session, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
    const run = this.activeRun(session);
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

  /** `report_test_problem` from the run's session. */
  async reportProblem(session: Session, args: Record<string, unknown>, capture: () => Promise<RunScreenshot>): Promise<ToolResult> {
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

  private text(v: unknown, field: string, max: number): string {
    if (typeof v !== "string") throw new Error(`\`${field}\` must be a string.`);
    const t = v.trim();
    if (t.length > max) throw new Error(`\`${field}\` is longer than ${max} characters: shorten it.`);
    return t;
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
