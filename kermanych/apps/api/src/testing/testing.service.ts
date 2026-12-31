// apps/api/src/testing/testing.service.ts
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): the runs of saved scenarios this
// machine drives, and the testing copies they run in.
//
// A run is a cloud row (`test_runs`) plus, while it is active, a local row (`test_runs_local`) and
// an entry here. It waits on its target's chain — one run at a time per branch copy or session
// (decision 16) — then prepares (the copy reset to the branch, the preview up), then its agent runs
// as a `review` child of the tested session or the copy (SupervisorService.runTestScenario), and
// it ends when that child's turn does: the plan is closed (`finalizePlan`), the status set and the
// child retired. The agent's verdicts arrive meanwhile through TestRunRecorder. An agent still at it
// after TEST_RUN_CAP_MS is stopped, so a hung turn does not hold the chain
// (docs/specs/2026-12-31-post-verdict-time-caps.md).
//
// An exploratory run (docs/specs/2026-12-06-exploratory-testing.md) walks no scenario: it starts
// with an empty plan, its agent (SupervisorService.runTestExploration) records the steps of the
// flow it builds, and everything else — the chain, the preparation, the end — is the same.
//
// A testing copy (decision 7) is a detached worktree of `origin/<branch>`, one per project and
// branch, reset before each run and removed by «Очистити» or by housekeeping once idle for
// TESTING_COPY_IDLE_DAYS or once its branch is gone on origin.
//
// A finished run's «Обговорення» (docs/specs/2026-12-14-testing-verdict-dispute.md): a member
// disputes a verdict and the tester agent answers in one model turn, changing the verdict when it
// agrees (`discuss`).
import { BadRequestException, Injectable, NotFoundException, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { Subscription } from "rxjs";
import {
  PREVIEW_CONFIG_PATH,
  TESTER_DEFAULT_MODEL,
  TESTING_COPY_IDLE_DAYS,
  TEST_EXPLORATION_HINT_MAX,
  TEST_RUN_CAP_MS,
  TEST_RUN_MESSAGE_MAX,
  TEST_SCENARIO_DESCRIPTION_MAX,
  TestScenarioCycleError,
  TestScenarioMissingError,
  allPlanActions,
  disputableStep,
  disputeReplyPrompt,
  draftStepsPrompt,
  expandScenario,
  finalReply,
  finalizePlan,
  finishedRunStatus,
  isGitBranchName,
  isTestRunActive,
  parseDisputeReply,
  parseDraftedSteps,
  parseRefinedSteps,
  platformHasDevice,
  refineStepsPrompt,
  scenarioRunActions,
  testRunRefusal,
  turnFailed,
  worktreeDir,
  type DraftedSteps,
  type ImageInput,
  type Project,
  type RefinedSteps,
  type Session,
  type StepDraftContext,
  type TesterSettings,
  type TestRun,
  type TestRunMessage,
  type TestRunNote,
  type TestRunPlan,
  type TestRunRefusal,
  type TestRunTarget,
  type TestScenario,
  type TestStep,
  type ThinkingLevel,
} from "@kermanych/core";
import {
  deletedTestRuns,
  downloadTestRunImage,
  getTestRun,
  insertTestRun,
  insertTestRunMessage,
  listTestRunMessages,
  listTestRuns,
  listTestScenarios,
  recordTestRunReply,
  updateTestRun,
} from "@kermanych/cloud";
import { RegistryService, type TestingCopyRow } from "../registry/registry.service";
import { WorktreeService } from "../worktree/worktree.service";
import { AuthService } from "../auth/auth.service";
import { SupervisorService } from "../supervisor/supervisor.service";
import { PreviewService } from "../preview/preview.service";
import { ModelsService } from "../models/models.service";
import { MachineResourcesService } from "../machine/machine-resources.service";
import { RpcChatPool, readTurn } from "../assistant/rpc-chat-pool";
import { CHAT_TOOLS } from "../supervisor/chat-tools";
import { CodedError } from "../management/coded-error";
import { browserHost } from "../browser/browser-host";
import { isTesterSession } from "../tester/tester-tools";
import { copyCarryFiles } from "../env/carry-files";
import { TestRunRecorder } from "./test-run-recorder";

/**
 * What «Запустити» asks for: a scenario and what to test it on — a branch (its testing copy) or an
 * open agent session (decision 1). «Дослідити застосунок» names no scenario: `exploration` carries
 * the operator's hint, possibly empty.
 */
export type TestRunStart = { projectId: string; target: { kind: "branch"; branch: string } | { kind: "session"; sessionId: string } } & (
  | { scenarioId: string }
  | { exploration: { hint: string } }
);

/** A testing copy as the «Тестування» page lists it. `busy`: a run uses or waits for it. */
export type TestingCopyView = { id: string; branch: string; path: string; lastUsedAt: string; busy: boolean };

// Why «Запустити» cannot start (core testRunRefusal), in the words the api answers with.
const REFUSALS: Record<TestRunRefusal, string> = {
  platform: "this project's platform has neither a browser nor a device to test on",
  "no-browser": "the session browser is not available: Kermanych is running without its desktop app",
  "not-bound": "the project has no local checkout on this machine",
  "session-not-agent": "only an open agent session can be tested",
  "session-finished": "the session is finished — its worktree is gone",
  "session-busy": "wait for the agent to finish its turn before testing",
  "session-tested": "a «Тестувальник» run of this session is open: wait until it ends",
};

// The folder under the project's worktrees folder that holds the copies: `<repo>/.worktrees/kermanych-testing/<branch>`.
const COPY_FOLDER = "kermanych-testing";
// How often housekeeping looks for copies to remove (decision 7).
const HOUSEKEEPING_MS = 6 * 60 * 60_000;
// The preview log lines a failed preparation keeps in the run's error.
const PREVIEW_FAILURE_LINES = 20;
// A preview wait is cut into slices so a «Зупинити» does not wait out the whole start.
const PREVIEW_SLICE_MS = 5_000;
// Drafting and refining read the app's code a little and then answer once; past this the child is
// wedged.
const DRAFT_TIMEOUT_MS = 5 * 60_000;
// The effort the agent answers a dispute on when the testing settings choose none: it weighs its
// own evidence against a person's argument, which a draft of steps does not ask of it.
const DISPUTE_DEFAULT_EFFORT: ThinkingLevel = "medium";
// How an exploratory run is named in the Ukrainian wait note: its flow has no title yet. The
// structured note leaves the title out and the UI words it.
const EXPLORATION_TITLE = "дослідження застосунку";
// How many of the project's newest runs are searched for the flows earlier explorations built.
const EXPLORED_LOOKBACK = 100;
// The run's `error` for an exploration that built nothing — the fallback of its `no_flow` note.
const NO_FLOW = "Агент завершив дослідження, не записавши жодного кроку";
// …and for a run whose agent reached the cap — the fallback of its `time_cap` note.
const TIME_CAP = `Перевищено ліміт часу: ${TEST_RUN_CAP_MS / 60_000} хв`;

// What a run does: walks a saved scenario, or explores — then with the operator's hint and what
// the project's scenarios and earlier explorations already cover.
type RunJob = { scenario: TestScenario } | { hint: string; scenarios: TestScenario[]; explored: string[] };

// One run this machine drives, from its insert to its end.
type Driven = {
  id: string;
  projectId: string;
  // Its target's chain (decision 16).
  key: string;
  // What the chain's notes call it: the scenario's title, or "" for an exploration.
  title: string;
  job: RunJob;
  phase: "queued" | "preparing" | "running";
  stopAsked: boolean;
  // What was left of the cap when its clock last started, and that clock: it runs from the agent's
  // start and stands still while the plan's usage limit pauses it.
  capLeft: number;
  capFrom: number;
  capTimer?: NodeJS.Timeout;
  sessionId?: string;
  sub?: Subscription;
  ended?: Promise<void>;
};

function chainKey(projectId: string, target: TestRunTarget): string {
  return target.kind === "branch" ? `branch:${projectId}:${target.branch}` : `session:${target.sessionId}`;
}

// What a queued run waits for (decision 16), until it starts: the structured note the UI words
// (the run's own target names where), and the Ukrainian sentence older builds show.
function waitNote(target: TestRunTarget, title: string): { error: string; note: TestRunNote } {
  const named = title || EXPLORATION_TITLE;
  const error = target.kind === "branch" ? `Чекає: на гілці ${target.branch} іде "${named}"` : `Чекає: у сесії «${target.sessionName}» іде "${named}"`;
  return { error, note: { code: "waiting", ...(title ? { title } : {}) } };
}

function errText(err: unknown): string {
  return (err as Error)?.message ?? String(err);
}

// What the drafting and refining prompts know of the project: the tester's accounts by name and
// note (no login, no password), its sign-in page and notes, and whether the model reads the code.
function draftContext(project: Project, settings: TesterSettings, code: boolean): StepDraftContext {
  return { accounts: settings.accounts.map((a) => ({ name: a.name, note: a.note })), loginPath: settings.loginPath, notes: settings.notes, platform: project.platform, code };
}

@Injectable()
export class TestingService implements OnModuleInit, OnModuleDestroy {
  // Mutable so specs can shorten them; the api never changes them.
  readonly opts = { previewWaitMs: 20 * 60_000 };
  private runs = new Map<string, Driven>();
  // Target key → the run ids on its chain; the head is the one preparing or running.
  private queues = new Map<string, string[]>();
  // One copy operation (create, reset, removal) per project and branch at a time.
  private copyOps = new Map<string, Promise<unknown>>();
  private pool: RpcChatPool;
  private timer?: NodeJS.Timeout;
  private recovering?: Promise<void>;
  private sweeping?: Promise<void>;
  // The comparisons of the finished runs here with the cloud, one at a time, and whether one has
  // succeeded since the start.
  private comparing: Promise<void> = Promise.resolve();
  private compared = false;

  constructor(
    private registry: RegistryService,
    private worktree: WorktreeService,
    private auth: AuthService,
    private supervisor: SupervisorService,
    private preview: PreviewService,
    private recorder: TestRunRecorder,
    private models: ModelsService,
    @Optional() resources?: MachineResourcesService,
  ) {
    this.pool = new RpcChatPool({ label: "testing drafts", turnTimeoutMs: DRAFT_TIMEOUT_MS, registry, ...(resources ? { resources } : {}) });
    this.recorder.updates$.subscribe((run) => this.supervisor.publish({ type: "test_run_update", run }));
  }

  onModuleInit(): void {
    // The runs an earlier api left active end once the cloud can be written (decision: restart).
    if (this.auth.current()) void this.recoverRestart();
    else this.auth.onToken(() => void this.recoverRestart());
    // Housekeeping at the start may find nobody signed in, or yesterday's expired token.
    this.auth.onToken(() => {
      if (!this.compared) void this.forgetDeletedRuns();
    });
    void this.housekeeping();
    this.timer = setInterval(() => void this.housekeeping(), HOUSEKEEPING_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    for (const d of this.runs.values()) clearTimeout(d.capTimer);
    await this.pool.dropAll();
  }

  // ── runs ──────────────────────────────────────────────────────────────────────────────────

  /** «Запустити» and «Дослідити застосунок»: the run is written `queued` and waits on its target's chain. */
  async start(input: TestRunStart): Promise<TestRun> {
    const project = this.registry.listProjects().find((p) => p.id === input.projectId);
    if (!project) throw new NotFoundException("project not found");
    let session: Session | undefined;
    let branch = "";
    if (input.target.kind === "session") {
      session = this.supervisor.sessionView(input.target.sessionId);
      if (!session || session.projectId !== project.id) throw new NotFoundException("session not found");
    } else {
      branch = input.target.branch;
      if (!isGitBranchName(branch)) throw new BadRequestException(`not a branch name: ${branch}`);
    }
    const sessions = this.registry.listActiveSessions();
    const refusal = testRunRefusal({
      platform: project.platform,
      browserHost: !!browserHost(),
      bound: !!project.localRepoPath,
      ...(session
        ? {
            session: {
              kind: session.kind,
              status: session.status,
              worktree: session.worktree,
              worktreePath: session.worktreePath,
              // A QA run holds the session; a «Тестування» run of it only queues this one.
              testerOpen: sessions.some((s) => s.parentSessionId === session.id && isTesterSession(s) && !s.testRun && s.status !== "merged"),
            },
          }
        : {}),
    });
    if (refusal) throw new BadRequestException({ message: REFUSALS[refusal], refusal });

    const client = this.auth.cloudClient();
    const scenarios = await listTestScenarios(client, project.id);
    let job: RunJob;
    let plan: TestRunPlan = { main: [], cleanup: [] };
    if ("exploration" in input) {
      const hint = input.exploration.hint.trim();
      if (hint.length > TEST_EXPLORATION_HINT_MAX) throw new BadRequestException(`the hint is longer than ${TEST_EXPLORATION_HINT_MAX} characters`);
      const explored = (await listTestRuns(client, project.id, { limit: EXPLORED_LOOKBACK })).flatMap((r) => (r.exploration && r.scenarioTitle.trim() ? [r.scenarioTitle] : []));
      job = { hint, scenarios, explored };
    } else {
      const scenario = scenarios.find((s) => s.id === input.scenarioId);
      if (!scenario) throw new NotFoundException("scenario not found");
      try {
        plan = expandScenario(scenario, new Map(scenarios.map((s) => [s.id, s])));
      } catch (err) {
        if (err instanceof TestScenarioCycleError || err instanceof TestScenarioMissingError) throw new BadRequestException(err.message);
        throw err;
      }
      if (!allPlanActions(plan).length) throw new BadRequestException("the scenario has no steps to run");
      job = { scenario };
    }

    const target: TestRunTarget = session
      ? { kind: "session", sessionId: session.id, sessionName: session.name, branch: session.branch }
      : { kind: "branch", branch };
    const key = chainKey(project.id, target);
    const title = "scenario" in job ? job.scenario.title : "";
    const ahead = this.queues.get(key)?.[0];
    const aheadTitle = ahead ? this.runs.get(ahead)?.title : undefined;
    const wait = aheadTitle !== undefined ? waitNote(target, aheadTitle) : undefined;
    const run = await insertTestRun(client, {
      projectId: project.id,
      // An exploration's flow is titled by its agent, once built.
      ...("scenario" in job ? { scenarioId: job.scenario.id, scenarioTitle: title } : { scenarioTitle: "", exploration: { hint: job.hint, description: "" } }),
      target,
      status: "queued",
      plan,
      ...(wait ?? {}),
    });
    this.recorder.track(run);
    this.registry.putLocalTestRun({ runId: run.id, projectId: project.id, status: "queued" });
    this.runs.set(run.id, { id: run.id, projectId: project.id, key, title, job, phase: "queued", stopAsked: false, capLeft: TEST_RUN_CAP_MS, capFrom: 0 });
    this.supervisor.publish({ type: "test_run_update", run });
    this.enqueue(key, run.id);
    return run;
  }

  /**
   * «Зупинити»: a queued run leaves its chain, a preparing one ends once its preparation returns
   * (no agent is spawned), a running one's agent is stopped. Only a run this machine drives.
   */
  async stop(runId: string): Promise<{ ok: true }> {
    const d = this.runs.get(runId);
    if (!d) throw new NotFoundException("this run is not driven by this machine");
    d.stopAsked = true;
    if (d.phase === "queued") await this.end(d, "stopped");
    else if (d.phase === "running" && d.sessionId) {
      await this.supervisor.stopSession(d.sessionId);
      await this.end(d, "stopped");
    }
    return { ok: true };
  }

  private enqueue(key: string, id: string): void {
    const q = this.queues.get(key) ?? [];
    q.push(id);
    this.queues.set(key, q);
    if (q.length === 1) void this.turn(id);
  }

  // A run left its chain. When it was the head, the next one starts, and those behind it are told
  // whom they wait for now.
  private advance(key: string, id: string): void {
    const q = this.queues.get(key);
    if (!q) return;
    const head = q[0] === id;
    const at = q.indexOf(id);
    if (at >= 0) q.splice(at, 1);
    if (!q.length) {
      this.queues.delete(key);
      return;
    }
    if (!head) return;
    const next = this.runs.get(q[0]!);
    if (!next) return;
    void this.turn(next.id);
    for (const w of q.slice(1)) {
      const target = this.recorder.get(w)?.target;
      if (target) void this.recorder.update(w, waitNote(target, next.title)).catch((err: unknown) => console.warn(`[testing] run ${w}: ${errText(err)}`));
    }
  }

  // The run's turn on its chain: prepare, spawn its agent, and leave the rest to watch().
  private async turn(id: string): Promise<void> {
    const d = this.runs.get(id);
    if (!d) return;
    d.phase = "preparing";
    try {
      this.registry.putLocalTestRun({ runId: id, projectId: d.projectId, status: "preparing" });
      await this.recorder.update(id, { status: "preparing", error: "", note: undefined });
      const where = await this.prepare(d);
      if (d.stopAsked) return void (await this.end(d, "stopped"));
      const run = this.recorder.get(id)!;
      const launch = { projectId: d.projectId, ...where, runId: id, target: run.target };
      const child =
        "scenario" in d.job
          ? await this.supervisor.runTestScenario({ ...launch, scenario: d.job.scenario, plan: run.plan })
          : await this.supervisor.runTestExploration({ ...launch, hint: d.job.hint, scenarios: d.job.scenarios, explored: d.job.explored });
      d.sessionId = child.id;
      d.phase = "running";
      this.watch(d);
      this.registry.putLocalTestRun({ runId: id, projectId: d.projectId, sessionId: child.id, status: "running" });
      await this.recorder.update(id, { status: "running", sessionId: child.id });
      // A stop that came while the agent was being spawned.
      if (d.stopAsked) {
        await this.supervisor.stopSession(child.id);
        await this.end(d, "stopped");
      }
    } catch (err) {
      await this.end(d, "error", errText(err));
    }
  }

  // Step 2 of a run: its copy or session ready, the commit recorded, the web preview running.
  // A Mobile project's preview is left to the agent: its first preview_start is the clean start.
  private async prepare(d: Driven): Promise<{ parentId: string; cwd: string }> {
    const project = this.registry.listProjects().find((p) => p.id === d.projectId);
    if (!project?.localRepoPath) throw new Error(REFUSALS["not-bound"]);
    const target = this.recorder.get(d.id)!.target;
    const web = !platformHasDevice(project.platform);
    let parentId: string;
    let cwd: string;
    if (target.kind === "branch") {
      const copy = await this.copyOp(project.id, target.branch, () => this.ensureCopy(project, target.branch));
      parentId = copy.id;
      cwd = copy.worktreePath;
    } else {
      const s = this.registry.getSession(target.sessionId);
      if (!s || s.status === "merged" || (s.worktree && !s.worktreePath)) throw new Error("the session is finished or deleted: there is nothing to test");
      parentId = s.id;
      cwd = s.worktreePath || project.localRepoPath;
    }
    const commit = await this.worktree.revParse(cwd, "HEAD");
    if (commit) await this.recorder.update(d.id, { target: { ...target, commit } });
    const config = this.preview.info(parentId).config;
    if (config.kind === "missing") throw new Error(`set up the live preview first: ${PREVIEW_CONFIG_PATH} is missing in the ${target.kind === "branch" ? "branch" : "session directory"}`);
    if (config.kind === "invalid") throw new Error(`set up the live preview first: ${PREVIEW_CONFIG_PATH} is invalid: ${config.error}`);
    // A copy's preview restarts on the fresh code; a session's is started only when it is not running.
    if (web && (target.kind === "branch" || this.preview.state(parentId)?.phase !== "running")) await this.previewUp(d, parentId, target.kind === "branch");
    return { parentId, cwd };
  }

  // Start the preview and wait until it runs, up to opts.previewWaitMs; a failure throws with the
  // preview's reason and its last log lines. A stop ends the wait.
  private async previewUp(d: Driven, id: string, restart: boolean): Promise<void> {
    this.preview.start(id, { restart });
    const deadline = Date.now() + this.opts.previewWaitMs;
    let state = this.preview.state(id);
    while (state?.phase === "starting" && !d.stopAsked && Date.now() < deadline) state = await this.preview.settled(id, Math.min(PREVIEW_SLICE_MS, deadline - Date.now()));
    if (d.stopAsked || state?.phase === "running") return;
    if (state?.phase === "failed") {
      const lines = this.preview.tail(id, state.step, PREVIEW_FAILURE_LINES);
      throw new Error(`the live preview failed at ${state.step}: ${state.error.split("\n")[0]}\n\nLast ${lines.length} lines of ${state.step}:\n${lines.join("\n") || "(no output)"}`);
    }
    if (state?.phase === "starting") throw new Error(`the live preview did not start in ${Math.round(this.opts.previewWaitMs / 60_000)} min (still at ${state.step})`);
    throw new Error(`the live preview ${state ? `is ${state.phase}` : "did not start"}`);
  }

  // Step 4: the run's agent ended its turn, failed, or was stopped or removed. Its cap runs from here.
  private watch(d: Driven): void {
    const sid = d.sessionId!;
    this.startCap(d);
    d.sub = this.supervisor.events$.subscribe((e) => {
      if (e.type === "session_removed" && e.sessionId === sid) void this.end(d, "stopped");
      if (e.type !== "session_update" || e.session.id !== sid) return;
      const status = e.session.status;
      if (status === "done" || status === "in_review") void this.end(d, "done");
      else if (status === "error" || turnFailed(e.session)) void this.end(d, "error", e.session.error || "the agent stopped with an error");
      else if (status === "stopped" || status === "merged") void this.end(d, "stopped");
      else if (status === "paused_limit") this.holdCap(d);
      else this.startCap(d);
    });
  }

  private startCap(d: Driven): void {
    if (d.capTimer) return;
    d.capFrom = Date.now();
    d.capTimer = setTimeout(() => void this.timeUp(d), d.capLeft);
    d.capTimer.unref();
  }

  private holdCap(d: Driven): void {
    if (!d.capTimer) return;
    clearTimeout(d.capTimer);
    d.capTimer = undefined;
    d.capLeft = Math.max(0, d.capLeft - (Date.now() - d.capFrom));
  }

  // The cap is reached: the agent stops the way «Зупинити» stops it. Unwatched first — watch() would
  // read that stop as the operator's — and the run ends whatever becomes of the stop: its chain waits.
  private async timeUp(d: Driven): Promise<void> {
    d.sub?.unsubscribe();
    await this.supervisor.stopSession(d.sessionId!).catch((err: unknown) => console.warn(`[testing] stopping session ${d.sessionId} at the time cap failed: ${errText(err)}`));
    await this.end(d, "error", TIME_CAP, { code: "time_cap" });
  }

  // The run's end, once: the plan closed, the status, the agent's last paragraph, the child retired,
  // and the target's next run started.
  // `detail` and `note`: why it ended in an error.
  private end(d: Driven, how: "done" | "error" | "stopped", detail?: string, note?: TestRunNote): Promise<void> {
    d.ended ??= this.finish(d, how, detail, note);
    return d.ended;
  }

  private async finish(d: Driven, how: "done" | "error" | "stopped", detail?: string, note?: TestRunNote): Promise<void> {
    d.sub?.unsubscribe();
    clearTimeout(d.capTimer);
    const outcome = d.stopAsked ? "stopped" : how;
    const summary = d.sessionId ? (finalReply(this.supervisor.getTranscript(d.sessionId))?.text.trim() ?? "") : "";
    const at = new Date().toISOString();
    let written = false;
    try {
      await this.recorder.update(d.id, (cur) => {
        const plan = finalizePlan(cur.plan, at);
        // An exploration that recorded no step built no flow: the run's own failure, not a verdict on the app.
        const empty = outcome === "done" && !!cur.exploration && !allPlanActions(plan).length;
        return {
          status: empty ? "error" : outcome === "done" ? finishedRunStatus(plan) : outcome,
          plan,
          summary,
          finishedAt: at,
          error: empty ? NO_FLOW : outcome === "error" ? (detail ?? "") : "",
          note: empty ? { code: "no_flow" } : outcome === "error" ? note : undefined,
        };
      });
      written = true;
    } catch (err) {
      console.warn(`[testing] the end of run ${d.id} was not recorded: ${errText(err)}`);
    }
    if (d.sessionId) await this.supervisor.retireTestRun(d.sessionId).catch((err: unknown) => console.warn(`[testing] retiring session ${d.sessionId} failed: ${errText(err)}`));
    // An end the cloud did not take stays local: the next start writes it as an interrupted run.
    if (written) this.registry.removeLocalTestRun(d.id);
    this.recorder.forget(d.id);
    this.runs.delete(d.id);
    this.advance(d.key, d.id);
  }

  // An api restart (step 7): every run the previous process left active ends `error`, its session
  // retired. Once per process, from the first moment the cloud can be written; a row whose write
  // fails stays for the next start.
  private recoverRestart(): Promise<void> {
    this.recovering ??= (async () => {
      const client = this.auth.cloudClient();
      for (const r of this.registry.listLocalTestRuns()) {
        if (this.runs.has(r.runId)) continue;
        try {
          const cur = await getTestRun(client, r.runId);
          if (cur && isTestRunActive(cur.status)) {
            const at = new Date().toISOString();
            const run = await updateTestRun(client, r.runId, { status: "error", error: "Kermanych restarted during the run", note: undefined, plan: finalizePlan(cur.plan, at), finishedAt: at });
            this.supervisor.publish({ type: "test_run_update", run });
          }
        } catch (err) {
          console.warn(`[testing] run ${r.runId} left by an earlier start: ${errText(err)}`);
          continue;
        }
        if (r.sessionId) await this.supervisor.retireTestRun(r.sessionId).catch(() => {});
        this.registry.removeLocalTestRun(r.runId);
      }
    })().catch((err: unknown) => console.warn(`[testing] recovering interrupted runs failed: ${errText(err)}`));
    return this.recovering;
  }

  // ── testing copies (decision 7) ───────────────────────────────────────────────────────────

  private copyOp<T>(projectId: string, branch: string, run: () => Promise<T>): Promise<T> {
    const key = `${projectId}:${branch}`;
    const next = (this.copyOps.get(key) ?? Promise.resolve()).then(run, run);
    const tail = next.catch(() => undefined);
    this.copyOps.set(key, tail);
    void tail.then(() => {
      if (this.copyOps.get(key) === tail) this.copyOps.delete(key);
    });
    return next;
  }

  // The copy of `branch`, made or reset to the branch's latest commit: `origin/<branch>` fetched
  // first, the local branch when there is no origin. The agent never edits code there, so whatever
  // the last run left is thrown away; ignored files (installed dependencies) stay.
  private async ensureCopy(project: Project, branch: string): Promise<TestingCopyRow> {
    const repo = project.localRepoPath;
    const fetched = await this.worktree.fetchBranch(repo, branch);
    if (fetched === "absent") throw new Error(`origin has no branch ${branch}: it was deleted or never pushed`);
    const remote = `refs/remotes/origin/${branch}`;
    const ref = fetched !== "skipped" && (await this.worktree.refExists(repo, remote)) ? remote : `refs/heads/${branch}`;
    if (!(await this.worktree.refExists(repo, ref))) throw new Error(`there is no branch ${branch} to test`);
    let copy = this.registry.testingCopyFor(project.id, branch);
    if (copy && existsSync(copy.worktreePath)) await this.worktree.resetDetached(copy.worktreePath, ref);
    else {
      const dir = copy?.worktreePath ?? worktreeDir(repo, `${COPY_FOLDER}/${branch}`);
      // A copy removed by hand: git forgets its registration first, so the path takes a tree again.
      await this.worktree.pruneWorktrees(repo);
      await this.worktree.addDetachedWorktree(repo, dir, ref);
      copy ??= this.registry.createTestingCopy({ projectId: project.id, branch, worktreePath: dir });
    }
    await copyCarryFiles(repo, copy.worktreePath, project.carryFiles ?? [".env"]);
    this.registry.touchTestingCopy(copy.id);
    return this.registry.getTestingCopy(copy.id)!;
  }

  private copyBusy(c: TestingCopyRow): boolean {
    return this.queues.has(`branch:${c.projectId}:${c.branch}`);
  }

  /** GET /testing/projects/:id/copies. */
  listCopies(projectId: string): TestingCopyView[] {
    return this.registry.listTestingCopies(projectId).map((c) => ({ id: c.id, branch: c.branch, path: c.worktreePath, lastUsedAt: c.lastUsedAt, busy: this.copyBusy(c) }));
  }

  /** «Очистити»: refused while a run uses or waits for the copy. */
  async deleteCopy(id: string): Promise<{ ok: true }> {
    const copy = this.registry.getTestingCopy(id);
    if (!copy) throw new NotFoundException("testing copy not found");
    if (this.copyBusy(copy)) throw new BadRequestException("a «Тестування» run uses this testing copy: stop it or wait until it ends");
    await this.copyOp(copy.projectId, copy.branch, () => this.removeCopy(copy));
    return { ok: true };
  }

  /**
   * A run deleted from the history: its agent session on this machine goes too — the row, the
   * conversation file omp wrote and the screenshots. A run this machine never drove has none.
   */
  async forgetRun(runId: string): Promise<{ ok: true }> {
    for (const s of this.registry.listSessions().filter((x) => x.testRun === runId)) await this.supervisor.deleteSession(s.id);
    return { ok: true };
  }

  // The runs deleted from the history on another machine, or with their scenario: their sessions
  // here go as forgetRun's do. Only a finished run is asked about, and only the cloud's answer
  // counts: signed out or on a failed read every session stays until the next try.
  private forgetDeletedRuns(): Promise<void> {
    this.comparing = this.comparing.then(async () => {
      if (!this.auth.current()) return;
      const open = new Set([...this.runs.keys(), ...this.registry.listLocalTestRuns().map((r) => r.runId)]);
      const finished = this.registry.listSessions().flatMap((s) => (s.testRun && s.status === "merged" && !open.has(s.testRun) ? [{ id: s.testRun, projectId: s.projectId }] : []));
      try {
        const deleted = finished.length ? await deletedTestRuns(this.auth.cloudClient(), finished) : [];
        this.compared = true;
        for (const id of deleted) await this.forgetRun(id).catch((err: unknown) => console.warn(`[testing] removing the session of the deleted run ${id} failed: ${errText(err)}`));
      } catch (err) {
        console.warn(`[testing] looking for deleted runs failed: ${errText(err)}`);
      }
    });
    return this.comparing;
  }

  // The sessions of the runs made on it first (the run log has nothing to read once the tree is
  // gone, and nothing else ever removes them), then its preview and device (they run in the
  // tree), then the tree, then the row.
  private async removeCopy(copy: TestingCopyRow): Promise<void> {
    if (!this.registry.getTestingCopy(copy.id)) return;
    for (const s of this.registry.listSessions(copy.projectId).filter((x) => x.testRun && x.parentSessionId === copy.id)) await this.supervisor.deleteSession(s.id);
    await this.preview.forget(copy.id);
    const repo = this.registry.listProjects().find((p) => p.id === copy.projectId)?.localRepoPath;
    if (repo) await this.worktree.removeWorktree(repo, copy.worktreePath);
    this.registry.removeTestingCopy(copy.id);
  }

  /**
   * At api start and every 6 h: a copy no run used for TESTING_COPY_IDLE_DAYS, or whose branch is
   * gone on origin, is removed. A busy copy is left alone. Then the run sessions whose copy was
   * removed before removeCopy took them along go too, and those of the runs deleted elsewhere.
   */
  housekeeping(now = Date.now()): Promise<void> {
    this.sweeping ??= (async () => {
      for (const c of this.registry.listTestingCopies()) {
        if (this.copyBusy(c)) continue;
        const repo = this.registry.listProjects().find((p) => p.id === c.projectId)?.localRepoPath;
        try {
          const idle = now - Date.parse(c.lastUsedAt) > TESTING_COPY_IDLE_DAYS * 24 * 60 * 60_000;
          const gone = !idle && !!repo && (await this.worktree.fetchBranch(repo, c.branch)) === "absent";
          if (!idle && !gone) continue;
          await this.copyOp(c.projectId, c.branch, async () => {
            if (!this.copyBusy(c)) await this.removeCopy(c);
          });
        } catch (err) {
          console.warn(`[testing] removing the testing copy of ${c.branch} failed: ${errText(err)}`);
        }
      }
      for (const s of this.registry.listSessions()) {
        if (!s.testRun || !s.parentSessionId || this.registry.getSession(s.parentSessionId) || this.registry.getTestingCopy(s.parentSessionId)) continue;
        await this.supervisor.deleteSession(s.id).catch((err: unknown) => console.warn(`[testing] removing the session of run ${s.testRun} failed: ${errText(err)}`));
      }
      await this.forgetDeletedRuns();
    })().finally(() => (this.sweeping = undefined));
    return this.sweeping;
  }

  // ── drafting and refining steps (decision 3; docs/specs/2026-12-04-ground-step-drafts.md) ──

  /** «Розбити на кроки»: one turn on the project's tester model, grounded in the app; its answer parsed. */
  async draftSteps(projectId: string, text: string): Promise<DraftedSteps> {
    const project = this.projectOf(projectId);
    const description = text.trim();
    if (!description) throw new BadRequestException("describe the flow first");
    if (description.length > TEST_SCENARIO_DESCRIPTION_MAX) throw new BadRequestException(`the description is longer than ${TEST_SCENARIO_DESCRIPTION_MAX} characters`);
    const scenarios = await listTestScenarios(this.auth.cloudClient(), projectId);
    const cwd = this.draftCwd(project);
    const settings = this.registry.getTesterSettings(project.id);
    const raw = await this.askOnce(project, settings, cwd, draftStepsPrompt(description, scenarios, draftContext(project, settings, !!cwd)));
    const drafted = parseDraftedSteps(raw, new Set(scenarios.map((s) => s.id)), () => randomUUID());
    if (!drafted) throw new CodedError("testing_draft_unreadable", "модель не повернула кроки — спробуйте ще раз або запишіть їх вручну");
    return drafted;
  }

  /**
   * «Уточнити кроки за запуском»: the steps as the editor holds them, rewritten from what run
   * `runId` observed for scenario `scenarioId`'s own steps. Nothing is saved: the editor shows the
   * changes and the operator applies them.
   */
  async refineSteps(input: { projectId: string; runId: string; scenarioId: string; title: string; description: string; steps: TestStep[]; cleanup: TestStep[] }): Promise<RefinedSteps> {
    const project = this.projectOf(input.projectId);
    if (![...input.steps, ...input.cleanup].some((s) => s.kind === "action")) throw new BadRequestException("the scenario has no steps of its own to refine");
    const client = this.auth.cloudClient();
    const run = await getTestRun(client, input.runId);
    if (!run || run.projectId !== project.id) throw new NotFoundException("run not found");
    if (isTestRunActive(run.status)) throw new BadRequestException("the run has not ended yet");
    const observed = scenarioRunActions(run, input.scenarioId);
    if (!observed?.length) throw new BadRequestException("this run did not walk the scenario's steps");
    const scenarios = await listTestScenarios(client, project.id);
    const cwd = this.draftCwd(project);
    const settings = this.registry.getTesterSettings(project.id);
    const prompt = refineStepsPrompt({
      scenario: { title: input.title, description: input.description, steps: input.steps, cleanup: input.cleanup },
      titles: new Map(scenarios.map((s) => [s.id, s.title] as const)),
      run,
      observed,
      context: draftContext(project, settings, !!cwd),
    });
    const refined = parseRefinedSteps(await this.askOnce(project, settings, cwd, prompt), [...input.steps, ...input.cleanup]);
    if (!refined) throw new CodedError("testing_refine_unreadable", "модель не повернула змін до кроків — спробуйте ще раз");
    return refined;
  }

  // ── «Обговорення» of a finished run (docs/specs/2026-12-14-testing-verdict-dispute.md) ──────

  /**
   * A member's message in a finished run's «Обговорення», about step `stepId` or the run as a whole,
   * and the tester agent's reply: one turn on the tester's model that may change one verdict. The
   * member's message is saved before the turn, so an unreadable answer loses nothing they wrote.
   * The run, changed or not, is pushed as `test_run_update`.
   */
  async discuss(runId: string, input: { text: string; stepId?: string | undefined }): Promise<{ message: TestRunMessage; reply: TestRunMessage; run: TestRun }> {
    const text = input.text.trim();
    if (!text) throw new BadRequestException("write a message first");
    if (text.length > TEST_RUN_MESSAGE_MAX) throw new BadRequestException(`the message is longer than ${TEST_RUN_MESSAGE_MAX} characters`);
    const client = this.auth.cloudClient();
    const run = await getTestRun(client, runId);
    if (!run) throw new NotFoundException("run not found");
    const project = this.projectOf(run.projectId);
    if (isTestRunActive(run.status)) throw new BadRequestException("the run has not ended yet: write to its agent in «Лог»");
    const step = input.stepId ? disputableStep(run.plan, input.stepId) : undefined;
    if (input.stepId && !step) throw new BadRequestException(`step ${input.stepId} has no verdict of the agent's to dispute`);

    const message = await insertTestRunMessage(client, run.id, { text, stepId: step?.id });
    const messages = await listTestRunMessages(client, run.id);
    // The step's screenshot is the agent's own evidence; without it the reply still goes on the note.
    const shot = step?.result?.screenshot
      ? await downloadTestRunImage(client, step.result.screenshot).catch((err: unknown) => {
          console.warn(`[testing] the screenshot of step ${step.id} of run ${run.id} was not read: ${errText(err)}`);
          return undefined;
        })
      : undefined;
    const images: ImageInput[] = shot ? [{ data: Buffer.from(shot.bytes).toString("base64"), mimeType: shot.contentType }] : [];
    const cwd = this.draftCwd(project);
    const settings = this.registry.getTesterSettings(project.id);
    const prompt = disputeReplyPrompt({ run, messages, stepId: step?.id, screenshot: !!shot, context: draftContext(project, settings, !!cwd) });
    const answer = parseDisputeReply(await this.askOnce(project, settings, cwd, prompt, { images, thinking: settings.effort || DISPUTE_DEFAULT_EFFORT }), run.plan);
    if (!answer) throw new CodedError("testing_reply_unreadable", "тестувальник не відповів — повідомлення збережено, напишіть ще раз");
    const reply = await recordTestRunReply(client, { runId: run.id, text: answer.reply, stepId: step?.id, verdict: answer.verdict });
    const after = (await getTestRun(client, run.id)) ?? run;
    this.supervisor.publish({ type: "test_run_update", run: after });
    return { message, reply, run: after };
  }

  private projectOf(projectId: string): Project {
    const project = this.registry.listProjects().find((p) => p.id === projectId);
    if (!project) throw new NotFoundException("project not found");
    return project;
  }

  // Where the model reads the app: the project's checkout on this machine; none when it is not
  // bound here, and the turn then has no tools.
  private draftCwd(project: Project): string | undefined {
    return project.localRepoPath && existsSync(project.localRepoPath) ? project.localRepoPath : undefined;
  }

  // One turn on the tester's model: read-only tools in `cwd`, or none in the home folder.
  private async askOnce(
    project: Project,
    settings: TesterSettings,
    cwd: string | undefined,
    prompt: string,
    opts: { images?: ImageInput[]; thinking?: ThinkingLevel } = {},
  ): Promise<string> {
    const model = (await this.models.validModel(settings.model || TESTER_DEFAULT_MODEL)) ?? (await this.models.validModel(project.defaultModel));
    const key = `testing-draft:${randomUUID()}`;
    const startedAt = Date.now();
    try {
      return await this.pool.enqueue(key, async () => {
        const where = cwd ? { cwd, tools: [...CHAT_TOOLS] } : { cwd: homedir(), noTools: true };
        const live = await this.pool.child(key, () => ({ opts: { ...where, thinking: opts.thinking ?? "low", ...(model ? { model } : {}) } }));
        const { events, notices } = await this.pool.drive(key, live, prompt, opts.images ?? []);
        return readTurn(events, notices, startedAt).raw;
      });
    } finally {
      await this.pool.reset(key);
    }
  }
}
