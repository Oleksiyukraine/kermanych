// apps/api/src/schedules/schedule.service.ts
// «Задачі за розкладом» on this machine (docs/specs/2026-11-06-scheduled-tasks.md): the tasks in
// the local registry (decision 1), the minute tick that fires them exactly once, and the two
// runners. A reminder writes a slip (decision 3). An agent task in a project files a hidden card
// and launches it through the supervisor as an analysis-only session, retired when its run ends
// (decisions 2, 5, 10); one without a project is a one-shot child on the chat pool (decision 9).
//
// The tick (decision 8, «Exactly once»): for every enabled task, the latest occurrence not yet
// claimed (core dueOccurrence) is claimed by inserting its run under UNIQUE (schedule_id,
// scheduled_for) — a second tick or a restart finds the row and does nothing. An agent task's
// occurrence past the catch-up window is recorded «Пропущено»; one that comes due while the
// task's previous run still goes is recorded skipped («Overlap»). A «once» task switches itself
// off after it fires; a changed schedule or a resumed task is re-armed from the moment of the
// change («Editing never fires the past»).
//
// After a sleep (docs/specs/2026-12-14-defer-scheduled-runs-until-wake.md) agent tasks wait for the
// wake gate (wake-gate.ts): nothing is claimed for them until the machine is fully awake and the
// cloud answers, and the occurrence then fires as a catch-up. Launches run side by side, so one
// that hangs holds no other task; the launch's cloud calls time out, a launch that failed on the
// network or an expired token is tried again within the catch-up window, and a run whose child
// died across a sleep gets one more session.
//
// Dependency direction: ScheduleService → { RegistryService, SupervisorService, AuthService,
// SkillsService }. The supervisor never knows this service: a project run's end comes back on
// its scheduleRunEnd$, and this service's events reach the socket through supervisor.publish,
// like MinionService's.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { claimTaskForLaunch, cloudEnv, createTask, discardTask } from "@kermanych/cloud";
import {
  catchUpWindowMs,
  dueOccurrence,
  formatZonedWall,
  limitStopOf,
  MINION_TIME_CAP_MS,
  nextOccurrences,
  SCHEDULE_TICK_MS,
  splitRunNotes,
  turnErrorOf,
  TURN_ERROR_UNKNOWN,
  type ManagementRejection,
  type ScheduleDraft,
  type ScheduleDue,
  type ScheduledTask,
  type ScheduleLastRun,
  type SchedulePatch,
  type ScheduleRun,
  type ScheduleRunReaction,
  type ScheduleRunReason,
  type ScheduleRunStatus,
  type RpcEvent,
  type ScheduleSlip,
  type ScheduleSpec,
  type ScheduleTrayState,
  scheduleRunTitle,
} from "@kermanych/core";
import { RegistryService, type ScheduleRow } from "../registry/registry.service";
import { SupervisorService, type ScheduleRunEnd, type ScheduleRunPause } from "../supervisor/supervisor.service";
import { AuthService } from "../auth/auth.service";
import { SkillsService, type AiScopeSet, type AssignedSkills } from "../skills/skills.service";
import { MachineResourcesService } from "../machine/machine-resources.service";
import { RpcChatPool, readTurn } from "../assistant/rpc-chat-pool";
import { CodedError } from "../management/coded-error";
import { noAskOverlay } from "../minion/ask-overlay";
import { secretsOverlay } from "../secrets/session-secrets";
import { holdAwake } from "../minion/keep-awake";
import { scheduleTray } from "./schedule-tray";
import { onPowerEvent, WakeGate } from "./wake-gate";
import { firstLine, ONE_SHOT_TOOLS, runMemoryBlock, scheduledRunPrompt } from "./schedule-prompt";

// The first tick waits for the api to listen: a project run launched before that gets no
// `kermanych` MCP server, and so no `report_finding` (MinionService waits a whole poll for the
// same reason). A few seconds cover the boot; the occurrence is still on time.
export const SCHEDULE_START_DELAY_MS = 5_000;

// A cloud call of a launch that has not answered in this long has failed: a request a sleep cut
// can hang for good (on 12.12 one waited 23 min).
export const LAUNCH_CALL_TIMEOUT_MS = 30_000;

// After a launch failed on the network or an expired token, the next tries wait this long each,
// while the occurrence's catch-up window lasts.
export const LAUNCH_RETRY_MS = [60_000, 120_000, 300_000] as const;

// How long past its expiry a token may still be one the window is about to refresh. The ui
// refreshes 90 s before the expiry, looks every 30 s, and waits 60 s after a refresh that failed
// (auth-js): a token older than this, on a machine awake all that time, has nobody to refresh it.
export const TOKEN_REFRESH_GRACE_MS = 5 * 60_000;

// How long the wake gate waits for the cloud to answer.
const REACH_TIMEOUT_MS = 10_000;

// The launch errors another try can cure: the network not up yet after a wake, a request a sleep
// cut, a token the window has not refreshed yet.
const TRANSIENT = /fetch failed|timed out|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|JWT expired/i;
const TOKEN_EXPIRED = /JWT expired/i;

// `call`, or a rejection once LAUNCH_CALL_TIMEOUT_MS passes; `late` gets what a call that timed
// out returns after all (a card filed late is deleted).
function bounded<T>(call: Promise<T>, what: string, late?: (value: T) => void): Promise<T> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    reject(new Error(`${what} timed out after ${LAUNCH_CALL_TIMEOUT_MS / 1000} s`));
    if (late) call.then(late, () => {});
  }, LAUNCH_CALL_TIMEOUT_MS);
  timer.unref();
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

// A run without a project has no project to scope the skill library by. The skills resolver
// needs a project id that is a valid path segment; the nil UUID owns no rows, so only the user's
// own library and the Kermanych defaults resolve (decision 9: «user scope»).
const NO_PROJECT = "00000000-0000-0000-0000-000000000000";

// Every one-shot run of the machine queues on this key, so they run one at a time («Slots»).
const ONE_SHOT_QUEUE = "schedule:one-shot";

// The detail of a run a restart of the app ended.
const RESTARTED = "Kermanych was restarted during the run";

// The folder a one-shot run of task `id` works in (decision 9), under the same home the minion's
// overlay uses so a spec's override covers both.
export function scheduleDir(id: string): string {
  return join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "schedules", id);
}

// A refusal of a request, carrying core's rejection: the controller answers it with a 400 whose
// body is `{ message, code, params }`.
export class ScheduleRefusal extends Error {
  constructor(readonly rejection: ManagementRejection) {
    super(rejection.text);
    this.name = "ScheduleRefusal";
  }
}

export class ScheduleNotFound extends Error {
  constructor(what: "schedule" | "slip" | "run") {
    super(`${what} not found`);
    this.name = "ScheduleNotFound";
  }
}

// A «once» whose time is at or before `now` would never fire, yet keep the app in background mode
// as an enabled task: refused on create, reschedule and resume.
function pastOnce(spec: ScheduleSpec, timeZone: string, now: string): ScheduleRefusal | undefined {
  if (spec.type !== "once" || nextOccurrences(spec, timeZone, new Date(now), 1).length) return undefined;
  return new ScheduleRefusal({ text: `час ${spec.at.replace("T", " ")} уже минув`, code: "schedule_at_past", params: { value: spec.at } });
}

// Why a task cannot have all its skills: the names that resolve nowhere, else the ones whose
// SKILL.md leads out of the repository. Undefined when every skill is delivered.
function undelivered({ missing, outside = [] }: AssignedSkills): { reason: "skill_missing" | "skill_outside"; names: string } | undefined {
  if (!missing.length) return undefined;
  const unknown = missing.filter((n) => !outside.includes(n));
  return unknown.length ? { reason: "skill_missing", names: unknown.join(", ") } : { reason: "skill_outside", names: outside.join(", ") };
}

// The slip's sentence for a run that was skipped or failed; the UI localizes by `reason` and
// falls back to this text.
function reasonText(reason: ScheduleRunReason, detail?: string): string {
  switch (reason) {
    case "overlap":
      return "Пропущено: попередній запуск ще триває";
    case "missed":
      return "Пропущено: Керманич не працював у цей час";
    case "not_signed_in":
      return "Не виконано: ви не ввійшли в Керманич";
    case "project_unbound":
      return `Не виконано: проєкт не привʼязано на цій машині${detail ? `: ${detail}` : ""}`;
    case "project_missing":
      return `Не виконано: проєкту більше немає${detail ? `: ${detail}` : ""}`;
    case "skill_missing":
      return `Не виконано: не знайдено навичок${detail ? `: ${detail}` : ""}`;
    case "skill_outside":
      return `Не виконано: SKILL.md навички є посиланням за межі репозиторію${detail ? `: ${detail}` : ""}`;
    case "launch_failed":
      return `Не вдалося запустити агента${detail ? `: ${detail}` : ""}`;
    case "run_failed":
      return `Запуск завершився з помилкою${detail ? `: ${detail}` : ""}`;
    case "timeout":
      return "Не виконано: вичерпано час на запуск";
    case "usage_limit":
      return "Пропущено: вичерпано ліміт плану";
    case "app_restart":
      return "Пропущено: Керманич перезапускався під час запуску, а вже настав час наступного";
    case "asleep":
      return "Комп’ютер спав у час запуску — запущено після пробудження";
    case "offline":
      return `Не виконано: немає зв’язку з хмарою — комп’ютер спав або мережа не працювала${detail ? `: ${detail}` : ""}`;
  }
}

// What the task list says of a run; the notes and the error's detail stay in the task's history.
function lastRunOf({ status, reason, startedAt, endedAt, summary }: ScheduleRun): ScheduleLastRun {
  return { status, startedAt, ...(reason ? { reason } : {}), ...(endedAt ? { endedAt } : {}), ...(summary ? { summary } : {}) };
}

@Injectable()
export class ScheduleService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private startTimer?: NodeJS.Timeout;
  private destroyed = false;
  // The tray state last told to the desktop app; it hears changes only.
  private lastTray?: string;
  private pool: RpcChatPool;
  private wake = new WakeGate(() => this.reachable());
  private offPower?: () => void;
  // Claimed runs waiting for another launch: after a launch failed on the network, or after a
  // sleep killed the child. The tick starts each once its time has come and the gate is open.
  private pending = new Map<string, { at: number; late: boolean }>();
  // How many launches of a run failed on the network so far.
  private launchFailures = new Map<string, number>();

  constructor(
    private registry: RegistryService,
    private supervisor: SupervisorService,
    private auth: AuthService,
    private skills: SkillsService,
    // Optional for specs, like the chats': the renice of a one-shot child.
    @Optional() resources?: MachineResourcesService,
  ) {
    this.pool = new RpcChatPool({
      label: "schedule run",
      // A one-shot run gets «Посіпака»'s time cap as its turn budget («Unattended»).
      turnTimeoutMs: MINION_TIME_CAP_MS,
      registry,
      ...(resources ? { resources } : {}),
    });
    this.supervisor.scheduleRunEnd$.subscribe((e) => void this.onProjectRunEnd(e));
    this.supervisor.scheduleRunPause$.subscribe((e) => void this.onProjectRunPaused(e));
  }

  onModuleInit(): void {
    this.recoverInterrupted();
    this.wake = new WakeGate(() => this.reachable());
    this.offPower = onPowerEvent((e) => (e === "suspend" ? this.wake.suspend() : this.wake.resume()));
    this.timer = setInterval(() => void this.beat(), SCHEDULE_TICK_MS);
    this.timer.unref();
    this.startTimer = setTimeout(() => this.kick(), SCHEDULE_START_DELAY_MS);
    this.startTimer.unref();
    this.tray();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    clearInterval(this.timer);
    clearTimeout(this.startTimer);
    this.offPower?.();
    await this.pool.dropAll();
  }

  // ── Reads ──────────────────────────────────────────────────────────────────────────────────

  list(): ScheduledTask[] {
    const now = new Date();
    const running = new Set(this.registry.listRunningScheduleRuns().map((r) => r.scheduleId));
    const last = new Map(this.registry.lastScheduleRuns().map((r) => [r.scheduleId, r]));
    return this.registry.listSchedules().map((t) => this.view(t, now, running, last.get(t.id)));
  }

  // `nextAt` on every read: the next occurrence after now that may still fire — so never one at
  // or before the arming.
  private view(t: ScheduleRow, now: Date, running: Set<string>, last: ScheduleRun | undefined): ScheduledTask {
    const after = new Date(Math.max(now.getTime(), Date.parse(t.armedAt)));
    const next = t.enabled ? nextOccurrences(t.schedule, t.timeZone, after, 1)[0] : undefined;
    return { ...t, ...(next ? { nextAt: next.toISOString() } : {}), running: running.has(t.id), ...(last ? { lastRun: lastRunOf(last) } : {}) };
  }

  private viewOf(id: string): ScheduledTask {
    const t = this.list().find((x) => x.id === id);
    if (!t) throw new ScheduleNotFound("schedule");
    return t;
  }

  runs(id: string): ScheduleRun[] {
    if (!this.registry.getSchedule(id)) throw new ScheduleNotFound("schedule");
    return this.registry.listScheduleRuns(id);
  }

  // Newest first; a slip snoozed into the future is hidden until the tick fires it again.
  slips(): ScheduleSlip[] {
    const now = new Date().toISOString();
    return this.registry.listScheduleSlips().filter((s) => !s.snoozedUntil || s.snoozedUntil <= now);
  }

  // ── Writes ─────────────────────────────────────────────────────────────────────────────────

  async create(draft: ScheduleDraft): Promise<ScheduledTask> {
    const skills = draft.kind === "agent" ? (draft.skills ?? []) : [];
    const now = new Date().toISOString();
    const past = pastOnce(draft.schedule, draft.timeZone, now);
    if (past) throw past;
    const projectIds = draft.projectIds ?? [];
    await this.checkRefs(projectIds, skills);
    const row: ScheduleRow = {
      id: randomUUID(),
      name: draft.name,
      kind: draft.kind,
      prompt: draft.prompt,
      projectIds,
      skills,
      ...(draft.model ? { model: draft.model } : {}),
      schedule: draft.schedule,
      timeZone: draft.timeZone,
      enabled: true,
      armedAt: now,
      createdAt: now,
      updatedAt: now,
      promptChangedAt: now,
    };
    this.registry.putSchedule(row);
    this.changed();
    return this.viewOf(row.id);
  }

  async update(id: string, patch: SchedulePatch): Promise<ScheduledTask> {
    const cur = this.registry.getSchedule(id);
    if (!cur) throw new ScheduleNotFound("schedule");
    const projectIds = patch.projectIds ?? cur.projectIds;
    const skills = patch.skills ?? cur.skills;
    if (patch.projectIds !== undefined || patch.skills !== undefined) await this.checkRefs(projectIds, skills);
    const now = new Date().toISOString();
    const model = patch.model === undefined ? cur.model : (patch.model ?? undefined);
    const schedule = patch.schedule ?? cur.schedule;
    const rescheduled = patch.schedule !== undefined && JSON.stringify(patch.schedule) !== JSON.stringify(cur.schedule);
    // A «once» that fired (and so switched itself off), moved to a new time, is armed again.
    const enabled = patch.enabled ?? (rescheduled && schedule.type === "once" ? true : cur.enabled);
    // «Editing never fires the past»: a new schedule, or a task switched back on, counts from now —
    // and a «once» whose time has gone would then never fire, so it is refused, not stored on.
    const armed = rescheduled || (enabled && !cur.enabled);
    if (armed && enabled) {
      const past = pastOnce(schedule, cur.timeZone, now);
      if (past) throw past;
    }
    const next: ScheduleRow = {
      ...cur,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
      projectIds,
      skills,
      model,
      schedule,
      enabled,
      updatedAt: now,
    };
    if (armed) next.armedAt = now;
    // Only a new wording dates the earlier results (run memory, decision 4).
    if (patch.prompt !== undefined && patch.prompt !== cur.prompt) next.promptChangedAt = now;
    this.registry.putSchedule(next);
    this.changed();
    return this.viewOf(id);
  }

  // The task and its run history (decision 7), a run in flight included: its row goes, so nothing
  // stays `running` — and keep-awake held — for a task that is gone. Its child goes on; its end
  // finds no row to record and writes nothing.
  remove(id: string): void {
    if (!this.registry.getSchedule(id)) throw new ScheduleNotFound("schedule");
    this.registry.deleteSchedule(id);
    this.awake();
    this.changed();
  }

  // «Запустити зараз»: a run with no `scheduled_for`, whatever the schedule and the switch say. A
  // run already in flight makes this one a skipped overlap, recorded but not announced: the
  // operator who pressed the button sees the answer.
  async runNow(id: string): Promise<ScheduleRun> {
    const t = this.registry.getSchedule(id);
    if (!t) throw new ScheduleNotFound("schedule");
    const at = new Date().toISOString();
    if (t.kind === "agent" && this.isRunning(t.id)) {
      const skipped: ScheduleRun = { id: randomUUID(), scheduleId: t.id, trigger: "manual", status: "skipped", reason: "overlap", startedAt: at, endedAt: at };
      this.registry.claimScheduleRun(skipped);
      this.runChanged(skipped);
      return skipped;
    }
    const run: ScheduleRun = { id: randomUUID(), scheduleId: t.id, trigger: "manual", status: "running", startedAt: at };
    this.registry.claimScheduleRun(run);
    this.runChanged(run);
    void this.execute(t, run, false).catch((err: unknown) => console.warn(`[schedules] run of «${t.name}» failed: ${(err as Error).message}`));
    return run;
  }

  markSeen(ids?: readonly string[]): void {
    this.registry.markScheduleSlipsSeen(ids);
  }

  // «Взято в роботу» / «Не цікаво» on a run's result, `null` takes it back (run memory, decision
  // 2). Only a `done` run has a result to judge.
  react(scheduleId: string, runId: string, reaction: ScheduleRunReaction | null): ScheduleRun {
    const run = this.registry.getScheduleRun(runId);
    if (!run || run.scheduleId !== scheduleId) throw new ScheduleNotFound("run");
    if (run.status !== "done") throw new ScheduleRefusal({ text: "у цього запуску немає результату", code: "schedule_run_no_result" });
    const next = this.registry.updateScheduleRun(runId, { reaction: reaction ?? undefined })!;
    this.supervisor.publish({ type: "schedule_run_update", run: next });
    return next;
  }

  // «Очистити нотатки» (run memory, decision 6): the notes of every run so far stop reaching the
  // next run; the runs keep them in their history.
  clearNotes(id: string): ScheduledTask {
    const cur = this.registry.getSchedule(id);
    if (!cur) throw new ScheduleNotFound("schedule");
    this.registry.putSchedule({ ...cur, notesClearedAt: new Date().toISOString() });
    this.changed();
    return this.viewOf(id);
  }

  // «Відкласти»: the slip hides until then and the tick fires it again; the schedule stays.
  snooze(id: string, minutes: number): void {
    if (!this.registry.getScheduleSlip(id)) throw new ScheduleNotFound("slip");
    this.registry.snoozeScheduleSlip(id, new Date(Date.now() + minutes * 60_000).toISOString());
  }

  // «Видалити сповіщення»: the slip is gone for good; the schedule and the run stay.
  deleteSlip(id: string): void {
    if (!this.registry.deleteScheduleSlip(id)) throw new ScheduleNotFound("slip");
  }

  // Every project must be known here, and all of them of one workspace
  // (docs/specs/2026-12-22-schedule-projects-and-form.md, decision 1) — a project with no workspace
  // (local-only) only alone. Every skill must resolve — in the first project's checkout, so a
  // repository skill counts, or in the user's library for a task without a project.
  private async checkRefs(projectIds: readonly string[], skills: readonly string[]): Promise<void> {
    const known = this.registry.listProjects();
    const projects = projectIds.map((id) => {
      const p = known.find((x) => x.id === id);
      if (!p) throw new ScheduleRefusal({ text: `проєкту ${id} немає на цій машині`, code: "schedule_project_unknown", params: { value: id } });
      return p;
    });
    const project = projects[0];
    if (projects.length > 1 && projects.some((p) => !p.workspaceId || p.workspaceId !== project!.workspaceId))
      throw new ScheduleRefusal({ text: "усі проєкти задачі мають бути з одного воркспейсу", code: "schedule_projects_workspace" });
    if (!skills.length) return;
    const gap = undelivered(await this.skills.assignedForNames(this.scope(project?.id, project?.workspaceId), skills, project?.localRepoPath ?? ""));
    if (gap?.reason === "skill_outside")
      throw new ScheduleRefusal({ text: `SKILL.md цих навичок є посиланням за межі репозиторію: ${gap.names}`, code: "schedule_skill_outside", params: { value: gap.names } });
    if (gap) throw new ScheduleRefusal({ text: `невідомі навички: ${gap.names}`, code: "schedule_skill_unknown", params: { value: gap.names } });
  }

  private scope(projectId: string | undefined, workspaceId: string | undefined): AiScopeSet {
    const userId = this.auth.current()?.userId;
    return { projectId: projectId ?? NO_PROJECT, ...(workspaceId ? { workspaceId } : {}), ...(userId ? { userId } : {}) };
  }

  // ── The tick ───────────────────────────────────────────────────────────────────────────────

  kick(): void {
    void this.tick();
  }

  // The minute timer: the wake gate hears the beat first (a long gap is a sleep), then the tick.
  private async beat(): Promise<void> {
    await this.wake.beat();
    this.kick();
  }

  // Whether the cloud answers at all, for the wake gate: any HTTP answer counts. A cloud setting
  // that cannot be read says nothing about the network, and holds nothing back.
  private async reachable(): Promise<boolean> {
    let env: { url: string; apiKey: string };
    try {
      env = cloudEnv("api");
    } catch {
      return true;
    }
    try {
      await fetch(`${env.url}/auth/v1/health`, { headers: { apikey: env.apiKey }, signal: AbortSignal.timeout(REACH_TIMEOUT_MS) });
      return true;
    } catch {
      return false;
    }
  }

  // Every claim is written before the tick returns, so two ticks never weigh the same occurrence
  // twice. The launches it starts run side by side, and one that hangs holds no other; the
  // promise settles once they are launched (the timer does not wait for it).
  tick(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    const launches: Promise<void>[] = [];
    try {
      this.tickOnce(launches);
    } catch (err) {
      console.warn(`[schedules] tick failed: ${(err as Error).message}`);
    }
    return Promise.all(launches).then(() => undefined);
  }

  private tickOnce(launches: Promise<void>[]): void {
    const now = new Date();
    // Snoozed slips whose time came: the same slip again, new and unseen.
    for (const due of this.registry.dueSnoozedScheduleSlips(now.toISOString())) {
      const slip = this.registry.refireScheduleSlip(due.id, now.toISOString());
      if (slip) this.supervisor.publish({ type: "schedule_slip", slip });
    }
    // An agent run waits while the wake gate is closed; a reminder needs no network and lands.
    const awake = this.wake.open;
    for (const { id } of this.registry.listSchedules()) {
      const t = this.registry.getSchedule(id);
      if (!t?.enabled || (t.kind === "agent" && !awake)) continue;
      const at = new Date();
      const last = this.registry.lastScheduledFor(t.id);
      const due = dueOccurrence(t, last ? new Date(last) : undefined, at);
      if (due) launches.push(this.fire(t, due, at).catch((err: unknown) => console.warn(`[schedules] firing «${t.name}» failed: ${(err as Error).message}`)));
    }
    if (awake) {
      for (const [runId, p] of this.pending) {
        if (p.at > now.getTime()) continue;
        this.pending.delete(runId);
        launches.push(this.relaunch(runId, p.late).catch((err: unknown) => console.warn(`[schedules] relaunch of ${runId} failed: ${(err as Error).message}`)));
      }
    }
    // The next firing moves with the clock even when nothing fired.
    this.tray();
  }

  // A pending run's next launch. Its task was deleted meanwhile, its runs with it: nothing to do.
  private async relaunch(runId: string, late: boolean): Promise<void> {
    const run = this.registry.getScheduleRun(runId);
    const t = run ? this.registry.getSchedule(run.scheduleId) : undefined;
    if (!run || !t || run.status !== "running") return;
    await this.execute(t, run, late);
  }

  private async fire(t: ScheduleRow, due: ScheduleDue, now: Date): Promise<void> {
    const at = now.toISOString();
    const base = { scheduleId: t.id, scheduledFor: due.at.toISOString(), trigger: due.late ? "catch-up" : "schedule", startedAt: at } as const;
    // Past the catch-up window (agent tasks only): recorded, announced, offered «Запустити зараз».
    if (due.fire === "missed") return this.skip(t, { id: randomUUID(), ...base, status: "skipped", reason: "missed", endedAt: at });
    if (t.kind === "agent" && this.isRunning(t.id)) return this.skip(t, { id: randomUUID(), ...base, status: "skipped", reason: "overlap", endedAt: at });
    // Held back by a sleep through its time: the run says so, until a failure gives its own reason.
    const asleep = t.kind === "agent" && due.late && this.wake.sleptThrough(due.at.getTime());
    const run: ScheduleRun = { id: randomUUID(), ...base, status: "running", ...(asleep ? { reason: "asleep" as const } : {}) };
    if (!this.registry.claimScheduleRun(run)) return;
    this.switchOffOnce(t);
    this.runChanged(run);
    await this.execute(t, run, due.late);
  }

  private skip(t: ScheduleRow, run: ScheduleRun): void {
    if (!this.registry.claimScheduleRun(run)) return;
    this.switchOffOnce(t);
    this.runChanged(run);
    this.slip(t, run, { text: reasonText(run.reason!), late: true });
  }

  // A «once» task has fired (or been skipped) for good. Only the switch is written: the row may
  // have been edited or deleted since the tick read it.
  private switchOffOnce(t: ScheduleRow): void {
    if (t.schedule.type !== "once") return;
    this.registry.disableSchedule(t.id, new Date().toISOString());
    this.changed();
  }

  private isRunning(scheduleId: string): boolean {
    return this.registry.listRunningScheduleRuns().some((r) => r.scheduleId === scheduleId);
  }

  // The run claimed as `running`: a reminder lands at once; an agent run starts (a project run
  // is awaited up to its launch, a one-shot run only up to its place in the queue).
  private async execute(t: ScheduleRow, run: ScheduleRun, late: boolean): Promise<void> {
    if (t.kind === "reminder") {
      if (this.finish(run, { status: "done" })) this.slip(t, run, { text: t.prompt, late });
      return;
    }
    if (t.projectIds.length) await this.runProject(t, run, late);
    else void this.pool.enqueue(ONE_SHOT_QUEUE, () => this.oneShot(t, run, late));
  }

  // ── A run in its projects (decisions 2, 5, 10) ─────────────────────────────────────────────

  // Preconditions first, nothing spent on a failing one: signed in, every project known and bound
  // here, every skill resolving in the first one's checkout. Then the hidden card, claimed like a
  // ▶ and launched: filed under the first project and naming the others as its repositories, so
  // several projects are one session over all of them, as a multi-repo card's
  // (docs/specs/2026-12-22-schedule-projects-and-form.md, decision 2; the supervisor checks they
  // share a workspace). A launch that throws deletes the card, so a failing daily task fills no
  // backlog.
  // A cloud call that does not answer times out; a launch that failed on the network or an
  // expired token waits in `pending` for another try (retryLater). Once the tries or the catch-up
  // window run out it fails as `not_signed_in` when nobody refreshes the token (signInLost), else
  // as `offline`.
  private async runProject(t: ScheduleRow, run: ScheduleRun, late: boolean): Promise<void> {
    const user = this.auth.current();
    if (!user) return this.fail(t, run, late, "not_signed_in");
    const known = this.registry.listProjects();
    const projects = t.projectIds.map((id) => known.find((p) => p.id === id));
    const missing = t.projectIds.filter((_, i) => !projects[i]);
    if (missing.length) return this.fail(t, run, late, "project_missing", missing.join(", "));
    const unbound = projects.filter((p) => !p!.localRepoPath).map((p) => p!.name);
    if (unbound.length) return this.fail(t, run, late, "project_unbound", unbound.join(", "));
    const project = projects[0]!;
    if (t.skills.length) {
      const gap = undelivered(await this.skills.assignedForNames({ projectId: project.id, ...(project.workspaceId ? { workspaceId: project.workspaceId } : {}), userId: user.userId }, t.skills, project.localRepoPath));
      if (gap) return this.fail(t, run, late, gap.reason, gap.names);
    }
    const client = this.auth.cloudClient();
    let cardId: string | undefined;
    try {
      const model = t.model ?? project.defaultModel;
      const card = await bounded(
        createTask(client, {
          projectId: project.id,
          title: scheduleRunTitle(this.registry.getUiLocale(), t.name, formatZonedWall(new Date(run.scheduledFor ?? run.startedAt), t.timeZone).replace("T", " ")),
          description: t.prompt,
          ...(t.projectIds.length > 1 ? { linkedProjectIds: t.projectIds.slice(1) } : {}),
          assigneeId: user.userId,
          createdBy: user.userId,
          hidden: true,
          autoRun: false,
          worktree: true,
          prefix: "chore",
          // A typed slug: the branch is named without a model call, and the supervisor still
          // de-duplicates it.
          branchSlug: `schedule-${t.id.slice(0, 8)}`,
          ...(model ? { model } : {}),
          ...(project.defaultEffort ? { effort: project.defaultEffort } : {}),
        }),
        "filing the card",
        (filed) => void discardTask(client, filed.id).catch(() => {}),
      );
      cardId = card.id;
      const won = await bounded(claimTaskForLaunch(client, card.id, user.userId, card.status), "claiming the card");
      if (!won) throw new Error("the card could not be claimed");
      const session = await this.supervisor.launchScheduled(won, user.userId, { id: t.id, name: t.name });
      // The run may have ended already (its end finds the run by task); the patch keeps its status.
      const updated = this.registry.updateScheduleRun(run.id, { sessionId: session.id });
      if (updated) this.supervisor.publish({ type: "schedule_run_update", run: updated });
    } catch (err) {
      const message = (err as Error).message;
      console.warn(`[schedules] launch of «${t.name}» failed: ${message}`);
      if (cardId) await discardTask(client, cardId).catch((e: unknown) => console.warn(`[schedules] could not delete card ${cardId}: ${(e as Error).message}`));
      const transient = TRANSIENT.test(message);
      if (transient && this.retryLater(t, run, late)) return;
      if (TOKEN_EXPIRED.test(message) && this.signInLost()) return this.fail(t, run, late, "not_signed_in", message);
      this.fail(t, run, late, transient ? "offline" : "launch_failed", message);
    }
  }

  // Whether the token the cloud called expired is one nobody refreshes: expired longer than
  // TOKEN_REFRESH_GRACE_MS ago, with the machine awake ever since. A session without a known
  // expiry is not judged.
  private signInLost(): boolean {
    const since = Date.now() - TOKEN_REFRESH_GRACE_MS;
    const expiresAt = this.auth.current()?.expiresAt;
    return expiresAt !== undefined && Date.parse(expiresAt) < since && !this.wake.sleptSince(since);
  }

  // The next try of a launch that failed on the network, after LAUNCH_RETRY_MS. `false` when the
  // tries are spent or the next one would come after the occurrence's catch-up window.
  private retryLater(t: ScheduleRow, run: ScheduleRun, late: boolean): boolean {
    const failed = this.launchFailures.get(run.id) ?? 0;
    const wait = LAUNCH_RETRY_MS[failed];
    if (wait === undefined) return false;
    const at = Date.now() + wait;
    if (at > Date.parse(run.scheduledFor ?? run.startedAt) + catchUpWindowMs(t.schedule)) return false;
    this.launchFailures.set(run.id, failed + 1);
    this.pending.set(run.id, { at, late });
    return true;
  }

  // The supervisor saw the run end. Recorded, announced, and — unless the operator stopped,
  // finished or deleted the session himself — retired (decision 10).
  private async onProjectRunEnd(e: ScheduleRunEnd): Promise<void> {
    if (this.destroyed) return;
    const running = this.registry.listRunningScheduleRuns();
    const run = running.find((r) => r.sessionId === e.sessionId) ?? running.find((r) => r.scheduleId === e.scheduleId && !r.sessionId);
    const t = this.registry.getSchedule(e.scheduleId);
    if (run && t) {
      const late = run.trigger === "catch-up";
      const projectId = this.registry.getSession(e.sessionId)?.projectId;
      const extra = { sessionId: e.sessionId, ...(projectId ? { projectId } : {}) };
      if (e.outcome === "done") {
        // The whole answer but its notes is the slip's body, as a run without a project keeps
        // (docs/specs/2026-12-02-board-window-and-slip-task-context.md, decision 8): «Створити
        // задачу» seeds the task from it; the first line stays the summary.
        const { answer, notes } = splitRunNotes(e.answer ?? "");
        const body = answer.trim();
        const summary = firstLine(body);
        if (this.finish(run, { status: "done", summary, sessionId: e.sessionId, ...(notes ? { notes } : {}) }))
          // No summary leaves the text empty: the UI words «done» in the operator's language.
          this.slip(t, { ...run, status: "done" }, { text: summary, late, ...(body ? { body } : {}), ...extra });
      } else if (e.outcome === "failed" && !e.byOperator && this.wake.sleptSince(Date.parse(run.startedAt)) && this.registry.bumpScheduleRunRestarts(run.id) === 1) {
        // The child died across a sleep: one more session, through the wake gate.
        this.pending.set(run.id, { at: Date.now(), late });
      } else {
        const reason: ScheduleRunReason = e.outcome === "timeout" ? "timeout" : "run_failed";
        if (this.finish(run, { status: "failed", reason, sessionId: e.sessionId, ...(e.detail ? { detail: e.detail } : {}) }))
          this.slip(t, { ...run, status: "failed", reason }, { text: reasonText(reason, e.detail), late, ...extra });
      }
    }
    if (!e.byOperator) await this.supervisor.retireScheduledRun(e.sessionId).catch((err: unknown) => console.warn(`[schedules] retiring ${e.sessionId}: ${(err as Error).message}`));
  }

  // The plan's usage limit paused a project run (docs/specs/2026-12-03-usage-limit-pause.md,
  // decision 9). It goes on when Kermanych continues it before the task's next occurrence;
  // otherwise — or when nothing will continue it — it is skipped as `usage_limit` and retired, so
  // the next occurrence runs fresh instead of being skipped as an overlap.
  private async onProjectRunPaused(e: ScheduleRunPause): Promise<void> {
    if (this.destroyed) return;
    const t = this.registry.getSchedule(e.scheduleId);
    const run = this.registry.listRunningScheduleRuns().find((r) => r.sessionId === e.sessionId);
    if (!t || !run) return;
    const next = nextOccurrences(t.schedule, t.timeZone, new Date(), 1)[0];
    if (e.auto && (!next || next.getTime() > Date.parse(e.resumeAt))) return;
    const projectId = this.registry.getSession(e.sessionId)?.projectId;
    if (this.finish(run, { status: "skipped", reason: "usage_limit", sessionId: e.sessionId }))
      this.slip(t, { ...run, status: "skipped", reason: "usage_limit" }, { text: reasonText("usage_limit"), late: run.trigger === "catch-up", sessionId: e.sessionId, ...(projectId ? { projectId } : {}) });
    await this.supervisor.retireScheduledRun(e.sessionId).catch((err: unknown) => console.warn(`[schedules] retiring ${e.sessionId}: ${(err as Error).message}`));
  }

  // ── A run without a project (decision 9) ───────────────────────────────────────────────────

  // One child in the task's own folder with read-only file tools, web search and page reading,
  // no ask tool, the user's backend default or the pinned model. The whole answer but its notes
  // is the slip's body; its first line is the summary. The child goes with the run: the next one
  // starts clean.
  private async oneShot(t: ScheduleRow, run: ScheduleRun, late: boolean): Promise<void> {
    if (this.destroyed) return;
    const startedAt = Date.now();
    const cwd = scheduleDir(t.id);
    const key = `schedule:${t.id}`;
    try {
      await mkdir(cwd, { recursive: true });
      let block = "";
      if (t.skills.length) {
        const resolved = await this.skills.assignedForNames(this.scope(undefined, undefined), t.skills, cwd);
        const gap = undelivered(resolved);
        if (gap) return this.fail(t, run, late, gap.reason, gap.names);
        block = resolved.block;
      }
      // A project-less run reads whatever it is pointed at, `.env` files included: omp hides the
      // values of secret-named variables and credential-shaped tokens from the model
      // (docs/specs/2026-12-16-session-secrets.md, decision 7).
      const configPaths = [await secretsOverlay(), await noAskOverlay()].filter((p): p is string => !!p);
      const live = await this.pool.child(key, () => ({
        opts: { cwd, tools: [...ONE_SHOT_TOOLS], ...(t.model ? { model: t.model } : {}), ...(configPaths.length ? { configPaths } : {}) },
      }));
      const memoryBlock = runMemoryBlock(t, this.registry.listScheduleRuns(t.id), []);
      const { events, notices } = await this.pool.drive(key, live, scheduledRunPrompt({ name: t.name, prompt: t.prompt, skillsBlock: block, memoryBlock, project: false }), []);
      // A turn the plan's usage limit cut has no answer, and the one-shot queue cannot hold it for
      // hours until the reset (docs/specs/2026-12-03-usage-limit-pause.md, decision 9).
      const last = events.findLast((e): e is Extract<RpcEvent, { type: "message_end" }> => e.type === "message_end" && (e as Extract<RpcEvent, { type: "message_end" }>).message?.role === "assistant");
      if (limitStopOf(last?.message)) {
        if (this.finish(run, { status: "skipped", reason: "usage_limit" })) this.slip(t, { ...run, status: "skipped", reason: "usage_limit" }, { text: reasonText("usage_limit"), late });
        return;
      }
      // Nor has one an error of the provider ended: the run fails like one whose child died.
      const failed = turnErrorOf(last?.message);
      if (failed) throw new Error(failed.reason ?? TURN_ERROR_UNKNOWN);
      const { answer, notes } = splitRunNotes(readTurn(events, notices, startedAt).reply);
      const body = answer.trim();
      const summary = firstLine(body);
      if (this.finish(run, { status: "done", summary, ...(notes ? { notes } : {}) }))
        this.slip(t, { ...run, status: "done" }, { text: summary, late, ...(body ? { body } : {}) });
    } catch (err) {
      const timeout = err instanceof CodedError && err.code === "assistant_no_reply_timeout";
      // The child died, or lost its provider, across a sleep: run once more from the start, through
      // the wake gate.
      if (!timeout && this.wake.sleptSince(startedAt) && this.registry.bumpScheduleRunRestarts(run.id) === 1) {
        this.pending.set(run.id, { at: Date.now(), late });
        return;
      }
      this.fail(t, run, late, timeout ? "timeout" : "run_failed", (err as Error).message);
    } finally {
      await this.pool.reset(key).catch(() => {});
    }
  }

  // ── Records ────────────────────────────────────────────────────────────────────────────────

  private fail(t: ScheduleRow, run: ScheduleRun, late: boolean, reason: ScheduleRunReason, detail?: string): void {
    if (this.finish(run, { status: "failed", reason, ...(detail ? { detail } : {}) }))
      this.slip(t, { ...run, status: "failed", reason }, { text: reasonText(reason, detail), late });
  }

  // `false` when the run's row is gone — its task was deleted meanwhile — and nothing is announced.
  private finish(run: ScheduleRun, patch: { status: ScheduleRunStatus; reason?: ScheduleRunReason; detail?: string; summary?: string; notes?: string; sessionId?: string }): boolean {
    this.pending.delete(run.id);
    this.launchFailures.delete(run.id);
    const done = this.registry.updateScheduleRun(run.id, { ...patch, endedAt: new Date().toISOString() });
    if (done) this.runChanged(done);
    return done !== undefined;
  }

  // The slip's project: the run's session's, else the task's first — the one a run files its card
  // under, and what places a reminder of a project's in the feed's scope.
  private slip(t: ScheduleRow, run: ScheduleRun, s: { text: string; late: boolean; body?: string; sessionId?: string; projectId?: string }): void {
    const projectId = s.projectId ?? t.projectIds[0];
    const slip: ScheduleSlip = {
      id: randomUUID(),
      kind: t.kind === "reminder" ? "reminder" : "run",
      scheduleId: t.id,
      scheduleName: t.name,
      at: new Date().toISOString(),
      ...(run.scheduledFor ? { scheduledFor: run.scheduledFor } : {}),
      text: s.text,
      ...(s.body ? { body: s.body } : {}),
      ...(t.kind === "agent" ? { runId: run.id, status: run.status, ...(run.reason ? { reason: run.reason } : {}) } : {}),
      ...(s.sessionId ? { sessionId: s.sessionId } : {}),
      ...(projectId ? { projectId } : {}),
      late: s.late,
      seen: false,
    };
    this.registry.putScheduleSlip(slip);
    this.supervisor.publish({ type: "schedule_slip", slip });
  }

  // A run row moved: the history hears it, the list's `running` flags follow, and keep-awake.
  private runChanged(run: ScheduleRun): void {
    this.supervisor.publish({ type: "schedule_run_update", run });
    this.awake();
    this.changed();
  }

  // Keep-awake holds while any agent run is in flight (a reminder's row is never running for
  // longer than its own write).
  private awake(): void {
    holdAwake("schedule", this.registry.listRunningScheduleRuns().length > 0);
  }

  private changed(): void {
    this.supervisor.publish({ type: "schedules_update", tasks: this.list() });
    this.tray();
  }

  // The desktop app hears whether any task is enabled and the next firing, on change only.
  private tray(): void {
    const enabled = this.list().filter((t) => t.enabled);
    const next = enabled.filter((t) => t.nextAt).sort((a, b) => a.nextAt!.localeCompare(b.nextAt!))[0];
    // Background mode lasts while something can still happen: an enabled task with a firing
    // ahead, or one whose run is going.
    const active = enabled.some((t) => t.nextAt !== undefined || t.running);
    const state: ScheduleTrayState = { active, ...(next ? { next: { name: next.name, at: next.nextAt! } } : {}) };
    const key = JSON.stringify(state);
    if (key === this.lastTray) return;
    this.lastTray = key;
    scheduleTray()?.(state);
  }

  // Runs left `running` by a previous process (docs/specs/2026-12-05-resume-agents-after-restart.md,
  // decision 10). A project run whose session goes on by itself — its launch still waits for a
  // slot, the plan's limit paused it, or Kermanych continues the turn the restart cut — stays
  // `running` and ends like any run. A run without a project lost its child and whatever it had
  // found: it runs again from the start, once per run, unless «Продовжити після перезапуску» is
  // off. Either one is skipped as `app_restart` instead when a newer occurrence of its task is
  // already due to fire: that one runs fresh, not as an overlap. Every other run is failed and
  // announced, and a project run's session is retired like any ended run.
  private recoverInterrupted(): void {
    const now = new Date();
    const rerun = this.registry.getRestartResumeSettings().autoResume;
    for (const run of this.registry.listRunningScheduleRuns()) {
      const t = this.registry.getSchedule(run.scheduleId);
      const late = run.trigger === "catch-up";
      const oneShot = !!t && t.kind === "agent" && !t.projectIds.length && !run.sessionId;
      if (t && (run.sessionId ? this.supervisor.scheduledRunGoesOn(run.sessionId) : oneShot && rerun)) {
        const last = this.registry.lastScheduledFor(t.id);
        if (dueOccurrence(t, last ? new Date(last) : undefined, now)?.fire === "run") {
          const projectId = run.sessionId ? this.registry.getSession(run.sessionId)?.projectId : undefined;
          if (this.finish(run, { status: "skipped", reason: "app_restart" }))
            this.slip(t, { ...run, status: "skipped", reason: "app_restart" }, { text: reasonText("app_restart"), late, ...(run.sessionId ? { sessionId: run.sessionId } : {}), ...(projectId ? { projectId } : {}) });
        } else if (run.sessionId) continue;
        else if (this.registry.bumpScheduleRunRestarts(run.id) === 1) {
          void this.pool.enqueue(ONE_SHOT_QUEUE, () => this.oneShot(t, run, late));
          continue;
        } else this.fail(t, run, late, "run_failed", RESTARTED);
      } else if (t) this.fail(t, run, late, "run_failed", RESTARTED);
      else this.registry.updateScheduleRun(run.id, { status: "failed", reason: "run_failed", detail: RESTARTED, endedAt: now.toISOString() });
      if (run.sessionId) void this.supervisor.retireScheduledRun(run.sessionId).catch(() => {});
    }
    this.awake();
  }
}
