// apps/ui/src/lib/schedules.ts
// «Задачі за розкладом» in the browser (docs/specs/2026-11-06-scheduled-tasks.md), pure: the
// machine's zone, a firing as the screens print it, the run reasons the UI words, and what
// «Скасувати» on an at-once ЦУК result undoes (decision 7). The occurrence math and the wall
// clocks ЦУК reads are core's (`nextOccurrences`, `describeSchedule`, `formatZonedWall`).
import {
  formatZonedWall,
  type ScheduleDraft,
  type ScheduleKind,
  type SchedulePatch,
  type ScheduleRunReason,
  type ScheduleSpec,
  type ScheduleType,
  type ScheduledTask,
  type Weekday,
} from '@kermanych/core';

/** The machine's IANA zone: a task created here keeps it (spec «Defaults»: wall-clock time). */
export function machineTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** «чт, 6 лист., 19:00» — one firing as the operator reads it, in the task's own zone. */
export function formatFiring(at: Date | string, timeZone: string, locale: 'uk' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(typeof at === 'string' ? new Date(at) : at);
}

// Every reason a run carries — why it was skipped or failed, or `asleep` on one the computer's
// sleep held back — each worded in `cuk.schedule.reason.<reason>`. A
// Record over the union, so a reason core adds is a compile error here until it is worded.
const RUN_REASONS: Record<ScheduleRunReason, true> = {
  overlap: true,
  missed: true,
  not_signed_in: true,
  project_unbound: true,
  project_missing: true,
  skill_missing: true,
  skill_outside: true,
  launch_failed: true,
  run_failed: true,
  timeout: true,
  usage_limit: true,
  app_restart: true,
  asleep: true,
  offline: true,
};
export const SCHEDULE_RUN_REASONS = Object.keys(RUN_REASONS) as ScheduleRunReason[];

/** What «Скасувати» on an at-once ЦУК result does: drop what was created, or write back what changed. */
export type ScheduleUndo = { op: 'delete'; id: string } | { op: 'patch'; id: string; patch: SchedulePatch };

/**
 * The inverse of one at-once schedule action (decision 7). A create is undone by deleting the
 * task it made. Every other at-once action (an edit, a pause, a resume) was a patch, and is undone
 * by patching back exactly the fields it sent, at their values in `before` — so a pause of a task
 * that was already paused undoes to «paused», not to «running». Optional fields the task did not
 * have go back as `null`, the patch's «clear».
 */
export function scheduleUndo(before: ScheduledTask | undefined, after: ScheduledTask, sent?: SchedulePatch): ScheduleUndo {
  if (!before || !sent) return { op: 'delete', id: after.id };
  const back: SchedulePatch = {};
  if (sent.name !== undefined) back.name = before.name;
  if (sent.prompt !== undefined) back.prompt = before.prompt;
  if (sent.projectIds !== undefined) back.projectIds = [...before.projectIds];
  if (sent.skills !== undefined) back.skills = [...before.skills];
  if (sent.model !== undefined) back.model = before.model ?? null;
  if (sent.schedule !== undefined) back.schedule = before.schedule;
  if (sent.enabled !== undefined) back.enabled = before.enabled;
  return { op: 'patch', id: before.id, patch: back };
}

/**
 * «Розклад»'s rows for the workspace the switcher holds, as the notepad beside it shows that
 * workspace's «Список дій». `projectIds` are the workspace's projects (lib/scope.ts
 * `sessionScopedProjectIds`); `undefined` is no workspace selected, which keeps every task. A
 * task's projects are one workspace's (docs/specs/2026-12-22-schedule-projects-and-form.md), so
 * one of them in scope places it. A personal task — no project — belongs to no workspace, so it
 * stays in every one: hiding it would leave it on no list at all.
 */
export function tasksInWorkspace(tasks: ScheduledTask[], projectIds: readonly string[] | undefined): ScheduledTask[] {
  if (!projectIds) return tasks;
  const inScope = new Set(projectIds);
  return tasks.filter((t) => !t.projectIds.length || t.projectIds.some((id) => inScope.has(id)));
}

// ── The form (docs/specs/2026-12-22-schedule-projects-and-form.md, decision 4) ─────────────────

/**
 * What «Нова задача» / «Змінити» edits: every field of a task flat, so switching the schedule
 * type keeps what the other types held. `model` '' is the default; `date` is the «once» day.
 */
export type ScheduleForm = {
  kind: ScheduleKind;
  name: string;
  prompt: string;
  projectIds: string[];
  skills: string[];
  model: string;
  type: ScheduleType;
  time: string;
  date: string;
  days: Weekday[];
  day: number;
  every: number;
  minute: number;
};

/**
 * The form for task `task`, or a new one: a daily reminder at 09:00, for `projectIds` (the
 * project picked at the top, if any). The «once» day defaults to today in `timeZone`.
 */
export function scheduleFormOf(task: ScheduledTask | undefined, now: Date, timeZone: string, projectIds: readonly string[] = []): ScheduleForm {
  const today = formatZonedWall(now, task?.timeZone ?? timeZone).slice(0, 10);
  const form: ScheduleForm = {
    kind: task?.kind ?? 'reminder',
    name: task?.name ?? '',
    prompt: task?.prompt ?? '',
    projectIds: [...(task?.projectIds ?? projectIds)],
    skills: [...(task?.skills ?? [])],
    model: task?.model ?? '',
    type: 'daily',
    time: '09:00',
    date: today,
    days: [1],
    day: 1,
    every: 1,
    minute: 0,
  };
  const s = task?.schedule;
  if (!s) return form;
  form.type = s.type;
  if (s.type === 'once') {
    form.date = s.at.slice(0, 10);
    form.time = s.at.slice(11, 16);
  } else if (s.type === 'hourly') {
    form.every = s.every;
    form.minute = s.minute;
  } else {
    form.time = s.time;
    if (s.type === 'weekly') form.days = [...s.days];
    if (s.type === 'monthly') form.day = s.day;
  }
  return form;
}

/** The schedule the form describes; the api validates it (a bad time, a day out of range). */
export function scheduleSpecOf(f: ScheduleForm): ScheduleSpec {
  switch (f.type) {
    case 'once':
      return { type: 'once', at: `${f.date}T${f.time}` };
    case 'daily':
    case 'weekdays':
      return { type: f.type, time: f.time };
    case 'weekly':
      return { type: 'weekly', days: [...f.days].sort((a, b) => a - b), time: f.time };
    case 'monthly':
      return { type: 'monthly', day: f.day, time: f.time };
    case 'hourly':
      return { type: 'hourly', every: f.every, minute: f.minute };
  }
}

/** A new task from the form, in the machine's zone. A reminder carries no skills or model. */
export function scheduleFormDraft(f: ScheduleForm, timeZone: string): ScheduleDraft {
  const agent = f.kind === 'agent';
  return {
    name: f.name.trim(),
    kind: f.kind,
    prompt: f.prompt.trim(),
    ...(f.projectIds.length ? { projectIds: [...f.projectIds] } : {}),
    ...(agent ? { skills: [...f.skills] } : {}),
    ...(agent && f.model ? { model: f.model } : {}),
    schedule: scheduleSpecOf(f),
    timeZone,
  };
}

/**
 * The edit the form makes to `task`: only what changed, so an unchanged schedule is not
 * re-armed and an unchanged prompt keeps the earlier runs' results current (run memory,
 * decision 4). The kind never changes.
 */
export function scheduleFormPatch(task: ScheduledTask, f: ScheduleForm): SchedulePatch {
  const patch: SchedulePatch = {};
  const name = f.name.trim();
  const prompt = f.prompt.trim();
  if (name !== task.name) patch.name = name;
  if (prompt !== task.prompt.trim()) patch.prompt = prompt;
  if (f.projectIds.join('\n') !== task.projectIds.join('\n')) patch.projectIds = [...f.projectIds];
  if (task.kind === 'agent') {
    if ([...f.skills].sort().join('\n') !== [...task.skills].sort().join('\n')) patch.skills = [...f.skills];
    if (f.model !== (task.model ?? '')) patch.model = f.model || null;
  }
  const schedule = scheduleSpecOf(f);
  if (JSON.stringify(schedule) !== JSON.stringify(task.schedule)) patch.schedule = schedule;
  return patch;
}

/** Whether the form can be sent: a name, a text, and a weekly schedule with a day. */
export function scheduleFormReady(f: ScheduleForm): boolean {
  return !!f.name.trim() && !!f.prompt.trim() && (f.type !== 'weekly' || f.days.length > 0);
}

/**
 * The sentence for a skipped or failed run: the UI's own wording of `reason`, so the column and
 * the history speak the active locale; the api's text when there is no reason to word.
 */
export function reasonText(t: (key: string) => string, reason: ScheduleRunReason | undefined, fallback: string): string {
  return reason ? t(`cuk.schedule.reason.${reason}`) : fallback;
}
