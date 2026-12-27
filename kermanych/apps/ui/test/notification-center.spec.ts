// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { SkillImprovementChange } from '@kermanych/cloud';
import type { Advice, ScheduleSlip, SkillImprovement, SkillImprovementEntry } from '@kermanych/core';
import { itemKey, type NotificationItem } from '../src/lib/notification-feed';
import { useNotificationCenter } from '../src/stores/notification-center';

// ЦУК's «Центр сповіщень» (docs/specs/2026-11-04-skill-self-improvement.md). What a consumer would
// notice going wrong: a toast for every old record at sign-in, a change that arrives twice and
// toasts twice, a toast whose «Переглянути» opens nothing, a mark that claims «seen» after the
// cloud refused it, and a rollback that touches the wrong copy or leaves the records «applied».
const listSkillImprovementEntries = vi.fn<(client: unknown) => Promise<SkillImprovementEntry[]>>();
const markSkillImprovementsSeen = vi.fn<(client: unknown, ids: readonly string[]) => Promise<void>>();
const listAppliedSkillImprovements = vi.fn<(client: unknown, name: string) => Promise<SkillImprovement[]>>();
const getSkillImprovement = vi.fn<(client: unknown, id: string) => Promise<SkillImprovement | undefined>>();
const getAiSkill = vi.fn();
const upsertAiSkill = vi.fn();
const deleteAiSkill = vi.fn();
const setSkillImprovementState = vi.fn();
const unbind = vi.fn();
let onChange: ((c: SkillImprovementChange) => void) | undefined;
let onState: ((s: string) => void) | undefined;
const order: string[] = [];

vi.mock('@kermanych/cloud', () => ({
  listSkillImprovementEntries: (c: unknown) => {
    order.push('read');
    return listSkillImprovementEntries(c);
  },
  markSkillImprovementsSeen: (c: unknown, ids: readonly string[]) => markSkillImprovementsSeen(c, ids),
  listAppliedSkillImprovements: (c: unknown, n: string) => listAppliedSkillImprovements(c, n),
  getSkillImprovement: (c: unknown, id: string) => getSkillImprovement(c, id),
  getAiSkill: (...a: unknown[]) => getAiSkill(...a),
  upsertAiSkill: (...a: unknown[]) => upsertAiSkill(...a),
  deleteAiSkill: (...a: unknown[]) => deleteAiSkill(...a),
  setSkillImprovementState: (...a: unknown[]) => setSkillImprovementState(...a),
  subscribeSkillImprovements: (_c: unknown, _uid: string, cb: (c: SkillImprovementChange) => void, state?: (s: string) => void) => {
    order.push('bind');
    onChange = cb;
    onState = state;
    return unbind;
  },
}));
const auth = reactive<{ user: { id: string } | null; client: object }>({ user: { id: 'u1' }, client: {} });
vi.mock('../src/stores/auth', () => ({ useAuth: () => auth }));
const notify = vi.fn();
// The header's selection, the feed's default scope: nothing selected (no scope) unless a test picks one.
const selection = reactive<{ selectedWorkspaceId?: string | undefined; selectedProjectId?: string | undefined; projectWorkspace: Record<string, string> }>({
  projectWorkspace: {},
});
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => Object.assign(selection, { notify, projects: [] }) }));
const projectList = reactive<{ projects: { id: string; workspaceId: string }[]; listRead: boolean }>({ projects: [], listRead: true });
vi.mock('../src/stores/projects', () => ({ useProjects: () => projectList }));
const show = vi.fn();
vi.mock('../src/stores/assistant-overlay', () => ({ useAssistantOverlay: () => ({ show }) }));
// This machine's app updates, the column's other kind: none here, so these tests see skills only.
vi.mock('../src/stores/app-update', () => ({
  useAppUpdate: () => ({ updates: [], unseenUpdates: 0, markUpdatesSeen: vi.fn() }),
}));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: false, PREVIEW_USER_ID: 'preview' }));
vi.mock('../src/boot/i18n', () => ({
  globalTr: { t: (k: string, p?: Record<string, unknown>) => (p ? `${k} ${JSON.stringify(p)}` : k) },
}));
const bounceDock = vi.fn();
vi.mock('../src/lib/dock', () => ({ bounceDock: () => bounceDock() }));
// This machine's schedule slips (stores/schedules.ts), the feed's second source.
let slipListener: ((slip: ScheduleSlip) => void) | undefined;
const markSlipsSeen = vi.fn<(ids: readonly string[]) => Promise<void>>();
const schedules = reactive<{ slips: ScheduleSlip[] | undefined }>({ slips: [] });
vi.mock('../src/stores/schedules', () => ({
  useSchedules: () =>
    Object.assign(schedules, {
      start: () => undefined,
      onSlip: (fn: (slip: ScheduleSlip) => void) => {
        slipListener = fn;
        return () => undefined;
      },
      markSlipsSeen: (ids: readonly string[]) => markSlipsSeen(ids),
    }),
}));

// This machine's «Поради» (stores/advice.ts).
let adviceListener: ((a: Advice) => void) | undefined;
const markAdviceSeen = vi.fn<(ids: readonly string[]) => Promise<void>>();
const act = vi.fn();
const advice = reactive<{ list: Advice[] | undefined }>({ list: [] });
vi.mock('../src/stores/advice', () => ({
  useAdvice: () =>
    Object.assign(advice, {
      start: () => undefined,
      onAdvice: (fn: (a: Advice) => void) => {
        adviceListener = fn;
        return () => undefined;
      },
      markSeen: (ids: readonly string[]) => markAdviceSeen(ids),
      act,
    }),
}));

const ITEM_ID = (i: NotificationItem): string => itemKey(i).replace(/^slip:/, '');

function setupCard(id: string, over: Partial<Extract<Advice, { kind: 'setup' }>> = {}): Advice {
  return { id, kind: 'setup', code: 'setup', projectId: 'p1', params: { done: 5, total: 7, missing: ['mcp'] }, at: '2026-12-26T10:00:00Z', seen: false, ...over };
}

function slip(id: string, at: string, over: Partial<ScheduleSlip> = {}): ScheduleSlip {
  return { id, kind: 'reminder', scheduleId: 'sch1', scheduleName: 'Вітаміни', at, text: 'Випити вітаміни', late: false, seen: false, ...over };
}

function entry(id: string, over: Partial<SkillImprovementEntry> = {}): SkillImprovementEntry {
  return {
    id,
    skillName: 'qa-tester',
    summary: `summary ${id}`,
    sessionName: 'Додати онбординг',
    state: 'applied',
    createdAt: `2026-11-04T10:00:0${id.slice(1)}Z`,
    ...over,
  };
}

function record(id: string, over: Partial<SkillImprovement> = {}): SkillImprovement {
  return {
    ...entry(id),
    userId: 'u1',
    sessionId: 's1',
    reason: 'r',
    beforeBody: 'v0',
    edits: [{ find: 'v0', replace: 'v1' }],
    createdCopy: false,
    teamScope: 'default',
    stateAt: '2026-11-04T10:00:00Z',
    ...over,
  };
}

const settle = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
};

async function started(rows: SkillImprovementEntry[]) {
  listSkillImprovementEntries.mockResolvedValue(rows);
  const store = useNotificationCenter();
  store.start();
  await settle();
  return store;
}

describe('notification center', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    order.length = 0;
    onChange = undefined;
    auth.user = { id: 'u1' };
    schedules.slips = [];
    slipListener = undefined;
    advice.list = [];
    adviceListener = undefined;
    markAdviceSeen.mockResolvedValue();
    selection.selectedWorkspaceId = undefined;
    selection.selectedProjectId = undefined;
    projectList.projects = [];
  });

  it('binds Realtime before the first read, lists newest first and raises no toast for old records', async () => {
    const store = await started([entry('i2'), entry('i1', { seenAt: '2026-11-04T11:00:00Z' })]);
    expect(order).toEqual(['bind', 'read']);
    expect(store.phase).toBe('ready');
    expect(store.items.map((i) => i.entry.id)).toEqual(['i2', 'i1']);
    expect(store.unread).toBe(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a new change joins the top and toasts once; its «Переглянути» opens the entry and marks it seen', async () => {
    const store = await started([entry('i1')]);
    markSkillImprovementsSeen.mockResolvedValue();
    onChange!({ kind: 'insert', entry: entry('i3') });
    onChange!({ kind: 'insert', entry: entry('i3') });
    expect(store.items.map((i) => i.entry.id)).toEqual(['i3', 'i1']);
    expect(notify).toHaveBeenCalledTimes(1);
    const [text, kind, , action] = notify.mock.calls[0]!;
    expect(text).toContain('qa-tester');
    expect(kind).toBe('info');

    action.run();
    expect(store.openId).toBe('i3');
    expect(show).toHaveBeenCalled();
    await settle();
    expect(markSkillImprovementsSeen).toHaveBeenCalledWith(auth.client, ['i3']);
    expect(store.items[0]!.entry.seenAt).toBeTruthy();
  });

  it('a change made on another machine updates the entry in place without a toast', async () => {
    const store = await started([entry('i1')]);
    onChange!({ kind: 'update', entry: entry('i1', { state: 'rolled_back' }) });
    expect(store.items[0]!.entry.state).toBe('rolled_back');
    expect(notify).not.toHaveBeenCalled();
  });

  it('a mark the cloud refused leaves the entries new', async () => {
    const store = await started([entry('i2'), entry('i1')]);
    markSkillImprovementsSeen.mockRejectedValue(new Error('offline'));
    await expect(store.markAllSeen()).rejects.toThrow('offline');
    expect(store.unread).toBe(2);
  });

  it('signing out empties the column and drops the binding', async () => {
    const store = await started([entry('i1')]);
    auth.user = null;
    await nextTick();
    await settle();
    expect(store.items).toEqual([]);
    expect(unbind).toHaveBeenCalled();
    // Signed back in here, while the read answers: the store outlives this test, and the next
    // beforeEach's sign-in would otherwise bind it again under the next test's mocks.
    auth.user = { id: 'u1' };
    await nextTick();
    await settle();
  });

  // The cloud unreachable at launch (or after a sleep) left the column on «Failed to fetch» until
  // the operator pressed «Спробувати ще».
  describe('a failed read', () => {
    afterEach(() => vi.useRealTimers());

    it('says the cloud is unreachable and reads again on its own until it answers', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      listSkillImprovementEntries.mockRejectedValue(new Error('TypeError: Failed to fetch'));
      const store = useNotificationCenter();
      store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.phase).toBe('error');
      expect(store.error).toBe('errors.cloud_unreachable');

      await vi.advanceTimersByTimeAsync(5_000);
      expect(listSkillImprovementEntries).toHaveBeenCalledTimes(2);
      expect(store.phase).toBe('error');

      listSkillImprovementEntries.mockResolvedValue([entry('i1')]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listSkillImprovementEntries).toHaveBeenCalledTimes(3);
      expect(store.phase).toBe('ready');
      expect(store.error).toBe('');
      expect(store.items.map((i) => i.entry.id)).toEqual(['i1']);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(listSkillImprovementEntries).toHaveBeenCalledTimes(3);
    });

    it('reads again at once when Realtime rejoins, and keeps a server refusal in its own words', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      listSkillImprovementEntries.mockRejectedValue(new Error('JWT expired'));
      const store = useNotificationCenter();
      store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.error).toBe('JWT expired');

      listSkillImprovementEntries.mockResolvedValue([entry('i1')]);
      onState!('SUBSCRIBED');
      await vi.advanceTimersByTimeAsync(0);
      expect(store.phase).toBe('ready');
      expect(listSkillImprovementEntries).toHaveBeenCalledTimes(2);

      onState!('SUBSCRIBED');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(listSkillImprovementEntries).toHaveBeenCalledTimes(2);
    });
  });

  describe('rollback', () => {
    it('rolling back the change that made the copy deletes the copy and settles every later change', async () => {
      const store = await started([entry('i2'), entry('i1')]);
      const a = record('i1', { createdCopy: true });
      const b = record('i2', { beforeBody: 'v1', edits: [{ find: 'v1', replace: 'v2' }] });
      getSkillImprovement.mockResolvedValue(a);
      listAppliedSkillImprovements.mockResolvedValue([a, b]);
      getAiSkill.mockResolvedValue({ body: 'v2', description: 'd' });

      const planned = await store.planRollback('i1');
      expect(planned.plan.later).toBe(1);
      await store.applyRollback(planned);

      expect(deleteAiSkill).toHaveBeenCalledWith(auth.client, { scope: 'user', id: 'u1' }, 'qa-tester');
      expect(upsertAiSkill).not.toHaveBeenCalled();
      expect(setSkillImprovementState).toHaveBeenCalledWith(auth.client, ['i1', 'i2'], 'rolled_back');
      expect(store.items.map((i) => i.entry.state)).toEqual(['rolled_back', 'rolled_back']);
    });

    it('rolling back a later change restores the text before it into the personal copy', async () => {
      const store = await started([entry('i2'), entry('i1')]);
      const a = record('i1', { createdCopy: true });
      const b = record('i2', { beforeBody: 'v1', edits: [{ find: 'v1', replace: 'v2' }] });
      getSkillImprovement.mockResolvedValue(b);
      listAppliedSkillImprovements.mockResolvedValue([a, b]);
      getAiSkill.mockResolvedValue({ body: 'v2', description: 'how we test' });

      await store.applyRollback(await store.planRollback('i2'));

      expect(upsertAiSkill).toHaveBeenCalledWith(auth.client, {
        owner: { scope: 'user', id: 'u1' },
        name: 'qa-tester',
        description: 'how we test',
        body: 'v1',
        enabled: true,
      });
      expect(setSkillImprovementState).toHaveBeenCalledWith(auth.client, ['i2'], 'rolled_back');
      expect(store.items.map((i) => i.entry.state)).toEqual(['rolled_back', 'applied']);
    });
  });

  // docs/specs/2026-11-06-scheduled-tasks.md, decision 6: one feed by time, one «new» count, one
  // «Позначити все прочитаним» for both sources.
  describe('schedule slips', () => {
    it('merge into the feed by time and count as new until seen', async () => {
      schedules.slips = [slip('s2', '2026-11-04T10:00:05Z'), slip('s1', '2026-11-04T09:00:00Z', { seen: true })];
      const store = await started([entry('i3'), entry('i1', { seenAt: '2026-11-04T11:00:00Z' })]);
      expect(store.feed.map((i) => ITEM_ID(i))).toEqual(['s2', 'i3', 'i1', 's1']);
      expect(store.unread).toBe(2);
    });

    it('«Позначити все прочитаним» marks the unseen improvements and the unseen slips', async () => {
      schedules.slips = [slip('s2', '2026-11-04T10:00:05Z'), slip('s1', '2026-11-04T09:00:00Z', { seen: true })];
      const store = await started([entry('i3')]);
      markSkillImprovementsSeen.mockResolvedValue();
      markSlipsSeen.mockResolvedValue();
      await store.markAllSeen();
      expect(markSkillImprovementsSeen).toHaveBeenCalledWith(auth.client, ['i3']);
      expect(markSlipsSeen).toHaveBeenCalledWith(['s2']);
    });

    it('an arriving slip toasts and bounces; «Переглянути» opens a run answer over the console', async () => {
      const store = await started([]);
      slipListener!(slip('r1', '2026-11-04T12:00:00Z', { kind: 'run', status: 'done', text: 'Звіт готовий', body: 'Звіт готовий\n…' }));
      expect(notify).toHaveBeenCalledTimes(1);
      expect(bounceDock).toHaveBeenCalledTimes(1);
      const [text, kind, , action] = notify.mock.calls[0]!;
      expect(text).toContain('Звіт готовий');
      expect(kind).toBe('info');
      markSlipsSeen.mockResolvedValue();
      action.run();
      expect(store.openSlipId).toBe('r1');
      expect(store.openId).toBeUndefined();
      expect(show).toHaveBeenCalled();
    });

    it('a skipped run toasts as an error with its reason', async () => {
      await started([]);
      slipListener!(slip('r2', '2026-11-04T12:00:00Z', { kind: 'run', status: 'skipped', reason: 'overlap', text: 'raw' }));
      const [text, kind] = notify.mock.calls[0]!;
      expect(text).toContain('cuk.schedule.reason.overlap');
      expect(kind).toBe('error');
    });

    it('the feed shows the selected project by default, keeps projectless slips, and «Усі» shows the rest', async () => {
      projectList.projects = [
        { id: 'p1', workspaceId: 'w1' },
        { id: 'p2', workspaceId: 'w1' },
        { id: 'p3', workspaceId: 'w2' },
      ];
      selection.selectedWorkspaceId = 'w1';
      selection.selectedProjectId = 'p1';
      schedules.slips = [
        slip('s1', '2026-11-04T10:00:04Z', { projectId: 'p1' }),
        slip('s2', '2026-11-04T10:00:03Z', { projectId: 'p2' }),
        slip('s3', '2026-11-04T10:00:02Z'),
      ];
      const store = await started([entry('i1', { projectId: 'p3' })]);
      const ids = () => store.visibleFeed.map((i) => ITEM_ID(i));
      expect(ids()).toEqual(['s1', 's3']);
      expect(store.outOfScope).toBe(2);
      // The dot and the count still hear every project.
      expect(store.unread).toBe(4);
      // A workspace without a project: every project of it.
      selection.selectedProjectId = undefined;
      expect(ids()).toEqual(['s1', 's2', 's3']);
      store.showAll = true;
      expect(ids()).toEqual(['s1', 's2', 's3', 'i1']);
    });

    it('«Переглянути» on a slip the scope hides opens the feed on «Усі»', async () => {
      projectList.projects = [{ id: 'p1', workspaceId: 'w1' }];
      selection.selectedWorkspaceId = 'w1';
      selection.selectedProjectId = 'p1';
      const store = await started([]);
      store.viewSlip(slip('r1', '2026-11-04T12:00:00Z', { projectId: 'p1' }));
      expect(store.showAll).toBe(false);
      store.viewSlip(slip('r2', '2026-11-04T12:00:00Z', { projectId: 'p9' }));
      expect(store.showAll).toBe(true);
      expect(store.tab).toBe('feed');
    });
  });

  // docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decisions 1, 2 and 6.
  describe('advice', () => {
    const focus = vi.spyOn(document, 'hasFocus');
    beforeEach(() => focus.mockReturnValue(true));

    it('a raised card toasts without the Dock; «Переглянути» leads to it in the feed, on «Усі» when the scope hides it', async () => {
      const store = await started([]);
      advice.list = [setupCard('a1', { projectId: 'p9' })];
      projectList.projects = [{ id: 'p1', workspaceId: 'w1' }];
      selection.selectedWorkspaceId = 'w1';
      selection.selectedProjectId = 'p1';
      store.tab = 'schedule';
      adviceListener!(advice.list[0]!);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(bounceDock).not.toHaveBeenCalled();
      expect(notify.mock.calls[0]![0]).toContain('cuk.setup.items.mcp.lacks');
      notify.mock.calls[0]![3].run();
      expect(show).toHaveBeenCalled();
      expect(store.tab).toBe('feed');
      expect(store.showAll).toBe(true);
      expect(store.viewOpen).toBe(false);
      expect(store.unread).toBe(1);
    });

    it('a feature tip toasts its reason with its number, and «Переглянути» leads to it', async () => {
      const store = await started([]);
      advice.list = [{ id: 't1', kind: 'feature', code: 'dictation', params: { n: 64 }, at: '2026-12-26T10:00:00Z', seen: false }];
      adviceListener!(advice.list[0]!);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0]![0]).toMatch(/cuk\.advice\.tips\.dictation\.signal.*"n":64.*cuk\.advice\.tips\.dictation\.text/);
      expect(bounceDock).not.toHaveBeenCalled();
      notify.mock.calls[0]![3].run();
      expect(show).toHaveBeenCalled();
      expect(store.tab).toBe('feed');
    });

    it('a card raised while the window has no focus toasts once, when it gets it — unless it was answered', async () => {
      await started([]);
      focus.mockReturnValue(false);
      advice.list = [setupCard('a1'), setupCard('a2', { projectId: 'p2' })];
      for (const a of advice.list) adviceListener!(a);
      expect(notify).not.toHaveBeenCalled();
      advice.list = [setupCard('a1')];
      focus.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      expect(notify).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('focus'));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('the setup list opens alone over the console and marks its card seen', async () => {
      const store = await started([]);
      advice.list = [setupCard('a1'), setupCard('a2', { projectId: 'p2' })];
      store.openChangelog('1.0.0');
      store.openSetup('p1');
      expect(store.openVersion).toBeUndefined();
      expect(store.openSetupProjectId).toBe('p1');
      expect(store.viewOpen).toBe(true);
      expect(markAdviceSeen).toHaveBeenCalledWith(['a1']);
      store.openForm();
      expect(store.openSetupProjectId).toBeUndefined();
    });
  });
});
