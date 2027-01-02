import { describe, expect, it } from 'vitest';
import type { Advice, ScheduleSlip, ScheduledTask, SkillImprovementEntry } from '@kermanych/core';
import { scheduleFormDraft, scheduleFormOf, scheduleFormPatch, scheduleFormReady, scheduleUndo, tasksInWorkspace } from '../src/lib/schedules';
import { feedInScope, isUnseen, itemKey, mergeFeed } from '../src/lib/notification-feed';
import type { AppUpdateEntry } from '../src/stores/app-update';
import { cukScheduleRows } from '../src/lib/cuk-digest';

// docs/specs/2026-11-06-scheduled-tasks.md. What the operator would notice going wrong: «Скасувати»
// on an at-once line restoring something other than what was there (decision 7), the feed out of
// time order or miscounting what is new (decision 6), and ЦУК naming a task by a ref the executor
// cannot find again.

function task(over: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: '0f3a9c21-7d4e-4b8a-9c1d-2e5f6a7b8c9d',
    name: 'Вітаміни',
    kind: 'reminder',
    prompt: 'Випити вітаміни',
    projectIds: [],
    skills: [],
    schedule: { type: 'daily', time: '19:00' },
    timeZone: 'Europe/Kyiv',
    enabled: true,
    armedAt: '2026-11-06T10:00:00.000Z',
    createdAt: '2026-11-06T10:00:00.000Z',
    updatedAt: '2026-11-06T10:00:00.000Z',
    promptChangedAt: '2026-11-06T10:00:00.000Z',
    running: false,
    ...over,
  };
}

describe('scheduleUndo', () => {
  it('undoes a create by deleting the task it made', () => {
    expect(scheduleUndo(undefined, task())).toEqual({ op: 'delete', id: task().id });
  });

  it('undoes an edit by patching back exactly the fields it sent', () => {
    const before = task();
    const after = task({ name: 'Вітаміни D', schedule: { type: 'daily', time: '20:00' } });
    expect(scheduleUndo(before, after, { name: 'Вітаміни D', schedule: { type: 'daily', time: '20:00' } })).toEqual({
      op: 'patch',
      id: before.id,
      patch: { name: 'Вітаміни', schedule: { type: 'daily', time: '19:00' } },
    });
  });

  it('clears an optional field the task did not have', () => {
    const before = task({ kind: 'agent', skills: ['qa-tester'] });
    const after = task({ kind: 'agent', model: 'opus', projectIds: ['p1'], skills: [] });
    expect(scheduleUndo(before, after, { model: 'opus', projectIds: ['p1'], skills: [] })).toEqual({
      op: 'patch',
      id: before.id,
      patch: { model: null, projectIds: [], skills: ['qa-tester'] },
    });
  });

  it('undoes a change of the projects back to the whole set before it', () => {
    const before = task({ kind: 'agent', projectIds: ['fe', 'be'] });
    expect(scheduleUndo(before, task({ kind: 'agent', projectIds: ['fe'] }), { projectIds: ['fe'] })).toEqual({
      op: 'patch',
      id: before.id,
      patch: { projectIds: ['fe', 'be'] },
    });
  });

  it('undoes a pause to the state before it, not blindly to «on»', () => {
    expect(scheduleUndo(task({ enabled: true }), task({ enabled: false }), { enabled: false })).toEqual({
      op: 'patch',
      id: task().id,
      patch: { enabled: true },
    });
    expect(scheduleUndo(task({ enabled: false }), task({ enabled: false }), { enabled: false })).toEqual({
      op: 'patch',
      id: task().id,
      patch: { enabled: false },
    });
  });
});

describe('tasksInWorkspace', () => {
  const reminder = task({ id: 'r' });
  const here = task({ id: 'here', kind: 'agent', projectIds: ['p1'] });
  const elsewhere = task({ id: 'elsewhere', kind: 'agent', projectIds: ['p2'] });
  // docs/specs/2026-12-22-schedule-projects-and-form.md: several projects, a reminder of a project.
  const both = task({ id: 'both', kind: 'agent', projectIds: ['p3', 'p1'] });
  const placed = task({ id: 'placed', projectIds: ['p2'] });
  const all = [reminder, here, elsewhere, both, placed];

  it('keeps the workspace’s project tasks and the personal ones, drops other workspaces’', () => {
    expect(tasksInWorkspace(all, ['p1', 'p3']).map((t) => t.id)).toEqual(['r', 'here', 'both']);
    expect(tasksInWorkspace(all, ['p2']).map((t) => t.id)).toEqual(['r', 'elsewhere', 'placed']);
    expect(tasksInWorkspace(all, []).map((t) => t.id)).toEqual(['r']);
  });

  it('keeps every task when no workspace is selected', () => {
    expect(tasksInWorkspace(all, undefined)).toEqual(all);
  });
});

describe('notification feed', () => {
  const improvement = (id: string, createdAt: string, seenAt?: string): SkillImprovementEntry => ({
    id,
    skillName: 'qa-tester',
    summary: 's',
    sessionName: 'n',
    state: 'applied',
    createdAt,
    ...(seenAt ? { seenAt } : {}),
  });
  const slip = (id: string, at: string, seen = false): ScheduleSlip => ({
    id,
    kind: 'reminder',
    scheduleId: 'x',
    scheduleName: 'Вітаміни',
    at,
    text: 'Випити вітаміни',
    late: false,
    seen,
  });

  const update = (id: string, createdAt: string, seenAt?: string): AppUpdateEntry => ({
    id,
    version: '1.3.0',
    from: '1.2.0',
    createdAt,
    ...(seenAt ? { seenAt } : {}),
  });
  const card = (id: string, at: string, seen = false): Advice => ({
    id,
    kind: 'setup',
    code: 'setup',
    projectId: 'p1',
    params: { done: 5, total: 7, missing: ['mcp', 'testAccounts'] },
    at,
    seen,
  });

  it('merges every source newest first, whatever the timestamp form', () => {
    const feed = mergeFeed(
      [improvement('i2', '2026-11-06T12:00:00Z'), improvement('i1', '2026-11-06T08:00:00Z')],
      [slip('s2', '2026-11-06T14:30:00.000+02:00'), slip('s1', '2026-11-06T09:00:00.000Z')],
      [update('u1', '2026-11-06T10:00:00.000Z')],
      [card('a1', '2026-11-06T11:00:00.000Z')],
    );
    expect(feed.map(itemKey)).toEqual(['slip:s2', 'i2', 'advice:a1', 'u1', 'slip:s1', 'i1']);
  });

  it('counts an improvement or an update without seenAt and a slip or a card not seen as new', () => {
    const feed = mergeFeed(
      [improvement('i1', '2026-11-06T08:00:00Z'), improvement('i2', '2026-11-06T09:00:00Z', '2026-11-06T10:00:00Z')],
      [slip('s1', '2026-11-06T09:00:00Z'), slip('s2', '2026-11-06T10:00:00Z', true)],
      [update('u1', '2026-11-06T11:00:00Z'), update('u2', '2026-11-06T07:00:00Z', '2026-11-06T07:30:00Z')],
      [card('a1', '2026-11-06T06:00:00Z'), card('a2', '2026-11-06T12:00:00Z', true)],
    );
    expect(feed.filter(isUnseen).map(itemKey)).toEqual(['u1', 'slip:s1', 'i1', 'advice:a1']);
  });

  it('a feature tip joins the feed and the new count like any card; one about no project shows in every scope', () => {
    const tip = (id: string, at: string, projectId?: string): Advice => ({ id, kind: 'feature', code: 'live-preview', ...(projectId ? { projectId } : {}), params: { n: 3 }, at, seen: false });
    const feed = mergeFeed([], [slip('s1', '2026-11-06T09:00:00Z', true)], [], [tip('t1', '2026-11-06T08:00:00Z'), tip('t2', '2026-11-06T10:00:00Z', 'p1')]);
    expect(feed.map(itemKey)).toEqual(['advice:t2', 'slip:s1', 'advice:t1']);
    expect(feed.filter(isUnseen)).toHaveLength(2);
    expect(feedInScope(feed, ['p9']).map(itemKey)).toContain('advice:t1');
    expect(feedInScope(feed, ['p9']).map(itemKey)).not.toContain('advice:t2');
  });

  it('a card belongs to its project\'s scope', () => {
    const feed = mergeFeed([], [], [], [card('a1', '2026-11-06T06:00:00Z')]);
    expect(feedInScope(feed, ['p1'])).toHaveLength(1);
    expect(feedInScope(feed, ['p2'])).toEqual([]);
  });
});

describe('cukScheduleRows', () => {
  it('names each task by the head of its id and its next firing on its own wall clock', () => {
    const rows = cukScheduleRows(
      [
        task({ nextAt: '2026-11-06T17:00:00.000Z' }),
        task({ id: 'aa11bb22-0000-0000-0000-000000000000', name: 'Звіт', kind: 'agent', projectIds: ['p1', 'p2'], enabled: false }),
      ],
      (id) => (({ p1: 'Керманич', p2: 'Лендинг' }) as Record<string, string>)[id] ?? '',
      (reason) => reason,
    );
    expect(rows[0]).toMatchObject({ ref: '0f3a9c21', name: 'Вітаміни', type: 'reminder', projects: [], next: '2026-11-06T19:00', enabled: true });
    expect(rows[1]).toMatchObject({ ref: 'aa11bb22', type: 'agent', projects: ['Керманич', 'Лендинг'], enabled: false });
    expect(rows[1]).not.toHaveProperty('next');
    expect(rows[0]!.when).toContain('19:00');
  });

  // docs/specs/2027-01-02-cuk-work-state-digest.md, decision 5.
  it('tells how the last run ended, in the screens’ words and the task’s own clock', () => {
    const rows = cukScheduleRows(
      [
        task({ kind: 'agent', lastRun: { status: 'failed', reason: 'run_failed', startedAt: '2026-11-06T01:00:00.000Z', endedAt: '2026-11-06T01:05:00.000Z' } }),
        task({ kind: 'agent', lastRun: { status: 'done', startedAt: '2026-11-06T22:30:00.000Z', summary: 'Три нові баги' } }),
        task(),
      ],
      () => '',
      (reason) => `слова ${reason}`,
    );
    expect(rows.map((r) => r.last)).toEqual([
      { at: '2026-11-06T03:00', status: 'failed', reason: 'слова run_failed' },
      { at: '2026-11-07T00:30', status: 'done', summary: 'Три нові баги' },
      undefined,
    ]);
  });
});

// docs/specs/2026-12-22-schedule-projects-and-form.md, decision 4: what «+» creates and what
// «Змінити» sends.
describe('the schedule form', () => {
  const now = new Date('2026-12-22T10:00:00Z');

  it('starts a new task as a daily reminder at 09:00 for the project picked at the top', () => {
    const f = scheduleFormOf(undefined, now, 'Europe/Kyiv', ['p1']);
    expect(f).toMatchObject({ kind: 'reminder', type: 'daily', time: '09:00', date: '2026-12-22', projectIds: ['p1'] });
    expect(scheduleFormReady(f)).toBe(false);
  });

  it('creates what the form holds: a reminder without skills or model, an agent task with them', () => {
    const f = { ...scheduleFormOf(undefined, now, 'Europe/Kyiv'), name: ' Вода ', prompt: 'випити', skills: ['x'], model: 'opus' };
    expect(scheduleFormDraft(f, 'Europe/Kyiv')).toEqual({
      name: 'Вода',
      kind: 'reminder',
      prompt: 'випити',
      schedule: { type: 'daily', time: '09:00' },
      timeZone: 'Europe/Kyiv',
    });
    const agent = { ...f, kind: 'agent' as const, projectIds: ['fe', 'be'], type: 'weekly' as const, days: [5, 1] as (1 | 5)[], time: '08:30' };
    expect(scheduleFormDraft(agent, 'Europe/Kyiv')).toMatchObject({
      kind: 'agent',
      projectIds: ['fe', 'be'],
      skills: ['x'],
      model: 'opus',
      schedule: { type: 'weekly', days: [1, 5], time: '08:30' },
    });
    expect(scheduleFormReady({ ...agent, days: [] })).toBe(false);
    expect(scheduleFormDraft({ ...f, type: 'once', date: '2026-12-31', time: '23:00' }, 'Europe/Kyiv').schedule).toEqual({ type: 'once', at: '2026-12-31T23:00' });
  });

  it('edits only what changed: projects added or removed, a schedule kept as it was', () => {
    const t = task({ kind: 'agent', projectIds: ['fe'], skills: ['a', 'b'], model: 'opus', schedule: { type: 'monthly', day: 31, time: '07:00' } });
    const f = scheduleFormOf(t, now, 'UTC');
    expect(f).toMatchObject({ type: 'monthly', day: 31, time: '07:00', projectIds: ['fe'], model: 'opus' });
    expect(scheduleFormPatch(t, f)).toEqual({});
    expect(scheduleFormPatch(t, { ...f, projectIds: ['fe', 'be'], skills: ['b', 'a'] })).toEqual({ projectIds: ['fe', 'be'] });
    expect(scheduleFormPatch(t, { ...f, projectIds: [], model: '' })).toEqual({ projectIds: [], model: null });
    expect(scheduleFormPatch(t, { ...f, day: 1 })).toEqual({ schedule: { type: 'monthly', day: 1, time: '07:00' } });
  });

  it('never sends skills or a model for a reminder', () => {
    const r = task({ projectIds: [] });
    expect(scheduleFormPatch(r, { ...scheduleFormOf(r, now, 'UTC'), skills: ['x'], model: 'opus', projectIds: ['p1'] })).toEqual({ projectIds: ['p1'] });
  });
});
