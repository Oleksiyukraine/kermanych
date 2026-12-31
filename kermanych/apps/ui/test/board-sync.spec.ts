import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Task, TaskChange, TaskCursor, TaskPage, TaskVersion } from '@kermanych/cloud';
import type { QaChecklist, ServerEvent } from '@kermanych/core';
import { useBoard } from '../src/stores/board';
import { useOrchestrator } from '../src/stores/orchestrator';

// The board holds a window of the selected workspace (spec 2026-12-02-board-window-and-slip-
// task-context): the newest page, «Завантажити ще» for the next, nothing without a workspace.
// Its reconcile reads `id, updated_at` of the held cards and of the ones created since, and only
// the rows that moved; the report blobs reach a card only while a screen holds it (spec
// 2026-11-03-board-egress-and-lag). What a consumer would notice going wrong: the newest cards
// missing, a card someone deleted that never leaves, a card that vanishes right after it was
// created or loaded, two workspaces' cards mixed, a checklist that blinks out on a status push
// or never catches up, and a stale read that rolls a card back.
const listTaskPage = vi.fn<(client: unknown, projectIds: string[], opts?: { limit?: number; before?: TaskCursor }) => Promise<TaskPage>>();
const listTaskVersions = vi.fn<(client: unknown, ids: readonly string[]) => Promise<TaskVersion[]>>();
const listTaskVersionsSince = vi.fn<(client: unknown, projectIds: string[], after: string) => Promise<TaskVersion[]>>();
const listTasksByIds = vi.fn<(client: unknown, ids: readonly string[]) => Promise<Task[]>>();
const getTask = vi.fn<(client: unknown, id: string) => Promise<Task | undefined>>();
const patchQaItems = vi.fn<
  (client: unknown, taskId: string, itemIds: readonly string[], patch: Record<string, unknown>, drop: readonly string[]) => Promise<QaChecklist>
>();
let onChange: ((c: TaskChange) => void) | undefined;
let onServer: ((e: ServerEvent) => void) | undefined;
let channelProjects: string[] | undefined;

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listTaskPage: (c: unknown, p: string[], o?: { limit?: number; before?: TaskCursor }) => listTaskPage(c, p, o),
  listTaskVersions: (c: unknown, ids: readonly string[]) => listTaskVersions(c, ids),
  listTaskVersionsSince: (c: unknown, p: string[], after: string) => listTaskVersionsSince(c, p, after),
  listTasksByIds: (c: unknown, ids: readonly string[]) => listTasksByIds(c, ids),
  getTask: (c: unknown, id: string) => getTask(c, id),
  patchQaItems: (c: unknown, t: string, ids: readonly string[], p: Record<string, unknown>, d: readonly string[]) =>
    patchQaItems(c, t, ids, p, d),
  subscribeTasks: (_c: unknown, p: string[], cb: (c: TaskChange) => void) => {
    onChange = cb;
    channelProjects = p;
    return () => {};
  },
}));
vi.mock('../src/stores/auth', () => ({
  useAuth: () => ({ user: { id: 'u1' }, ready: Promise.resolve(), client: {} }),
}));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: [
      { id: 'p1', workspaceId: 'w1' },
      { id: 'p2', workspaceId: 'w2' },
    ],
    load: vi.fn(),
  }),
}));
// The sidebar's selection is reactive in the real store; the board's scope follows it. `vue`
// is imported inside the factory because vi.mock runs before the file's static imports.
vi.mock('../src/stores/orchestrator', async () => {
  const { reactive } = await import('vue');
  const local = reactive({
    selectedWorkspaceId: 'w1' as string | undefined,
    notify: vi.fn(),
    onServerEvent: (fn: (e: ServerEvent) => void) => {
      onServer = fn;
      return () => {};
    },
  });
  return { useOrchestrator: () => local };
});
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));

const selection = useOrchestrator() as unknown as { selectedWorkspaceId: string | undefined };

function card(id: string, at: string, over: Partial<Task> = {}): Task {
  return {
    id,
    projectId: 'p1',
    title: id,
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: `2026-11-01T00:00:${id.slice(1).padStart(2, '0')}.000Z`,
    updatedAt: at,
    ...over,
  };
}
const T0 = '2026-11-03T10:00:00.000000+00:00';
const T1 = '2026-11-03T10:01:00.000000+00:00';
const T2 = '2026-11-03T10:02:00.000000+00:00';
const versions = (...rows: Task[]): TaskVersion[] => rows.map((t) => ({ id: t.id, updatedAt: t.updatedAt }));
// A page as the cloud answers it: newest first, `total` every card of the scope.
const page = (rows: Task[], total = rows.length): TaskPage => ({
  tasks: [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  total,
});
const checklist = (text: string) => ({ generatedAt: T0, items: [{ id: 'q1', text, checked: false }] });
const settle = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
};

function resetAll(): void {
  setActivePinia(createPinia());
  for (const m of [listTaskPage, listTaskVersions, listTaskVersionsSince, listTasksByIds, getTask, patchQaItems]) m.mockReset();
  listTaskVersionsSince.mockResolvedValue([]);
  selection.selectedWorkspaceId = 'w1';
  onChange = undefined;
  onServer = undefined;
  channelProjects = undefined;
}

// Realtime leaves a large value out of an update that did not touch it: a status push on a card
// with a long description must not blank that description on the board.
describe('a realtime row with fields left out', () => {
  beforeEach(resetAll);

  async function subscribed(rows: Task[]) {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page(rows));
    await board.subscribe({ intervalMs: 3_600_000 });
    return board;
  }

  const partial = (task: Task): TaskChange => ({ kind: 'upsert', task, partial: true });

  // The text was changed while the channel was down, and that event is gone: the held one under the
  // new version would let a save overwrite it unasked.
  it('reads the card instead of putting the held text under the new version', async () => {
    const board = await subscribed([card('t1', T0, { description: 'before' })]);
    const now = card('t1', T2, { status: 'thinking', description: 'changed while offline' });
    listTasksByIds.mockResolvedValue([now]);
    onChange!(partial(card('t1', T2, { status: 'thinking' })));
    expect(board.tasks[0]).toEqual(card('t1', T0, { description: 'before' }));
    await settle();
    expect(listTasksByIds).toHaveBeenCalledWith({}, ['t1']);
    expect(board.tasks[0]).toEqual(now);
    board.unsubscribe();
  });

  it('keeps the held version when the read fails, so the reconcile still sees the change', async () => {
    const board = await subscribed([card('t1', T0, { description: 'before' })]);
    listTasksByIds.mockRejectedValue(new Error('offline'));
    onChange!(partial(card('t1', T1)));
    await settle();
    expect(board.tasks[0]).toEqual(card('t1', T0, { description: 'before' }));
    board.unsubscribe();
  });

  it('reads once more for the events that arrive during a read', async () => {
    const board = await subscribed([card('t1', T0)]);
    const last = card('t1', T2, { description: 'last' });
    listTasksByIds.mockResolvedValueOnce([card('t1', T1, { description: 'first' })]).mockResolvedValueOnce([last]);
    onChange!(partial(card('t1', T1)));
    onChange!(partial(card('t1', T2)));
    onChange!(partial(card('t1', T2)));
    await settle();
    expect(listTasksByIds).toHaveBeenCalledTimes(2);
    expect(board.tasks[0]).toEqual(last);
    board.unsubscribe();
  });
});

describe('board reconcile', () => {
  beforeEach(resetAll);

  it('reads the first page once; a quiet reconcile reads only versions and writes nothing', async () => {
    const board = useBoard();
    const rows = [card('t1', T0), card('t2', T0)];
    listTaskPage.mockResolvedValue(page(rows));
    await board.load();
    const before = board.tasks;

    listTaskVersions.mockResolvedValue(versions(...rows));
    await board.load();

    expect(listTaskPage).toHaveBeenCalledTimes(1);
    expect(listTaskVersions).toHaveBeenCalledWith({}, ['t1', 't2']);
    expect(listTaskVersionsSince).toHaveBeenCalledWith({}, ['p1'], rows[1]!.createdAt);
    expect(listTasksByIds).not.toHaveBeenCalled();
    expect(board.tasks).toBe(before);
  });

  it('refetches moved and new cards and drops the ones the cloud no longer returns', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([card('t1', T0), card('t2', T0), card('t3', T0)], 3));
    await board.load();

    const moved = card('t1', T1, { status: 'thinking' });
    const fresh = card('t4', T1);
    listTaskVersions.mockResolvedValue(versions(moved, card('t3', T0)));
    listTaskVersionsSince.mockResolvedValue(versions(fresh));
    listTasksByIds.mockResolvedValue([moved, fresh]);
    await board.load();

    expect(listTasksByIds).toHaveBeenCalledWith({}, ['t1', 't4']);
    expect(board.tasks.map((t) => [t.id, t.status])).toEqual([
      ['t1', 'thinking'],
      ['t3', 'backlog'],
      ['t4', 'backlog'],
    ]);
    // One gone, one new.
    expect(board.total).toBe(3);
  });

  it('keeps a card Realtime delivered while the versions were being read', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([card('t1', T0)]));
    await board.subscribe({ intervalMs: 3_600_000 });
    listTaskVersions.mockImplementation(async () => {
      onChange?.({ kind: 'upsert', task: card('t9', T1) });
      return versions(card('t1', T0));
    });

    await board.load();

    expect(board.tasks.map((t) => t.id)).toEqual(['t1', 't9']);
    board.unsubscribe();
  });

  it('never lets an older read replace a newer row', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([card('t1', T0)]));
    await board.subscribe({ intervalMs: 3_600_000 });
    onChange?.({ kind: 'upsert', task: card('t1', T2, { status: 'done' }) });
    listTaskVersions.mockResolvedValue(versions(card('t1', T1)));
    listTasksByIds.mockResolvedValue([card('t1', T1, { status: 'thinking' })]);

    await board.load();

    expect(board.tasks[0]!.status).toBe('done');
    board.unsubscribe();
  });
});

describe('board window', () => {
  beforeEach(resetAll);

  // 150 cards: t10…t59 older, t60…t159 the newest page. createdAt follows the number.
  const at = (n: number) => `2026-11-01T00:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`;
  const numbered = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => card(`t${from + i}`, T0, { createdAt: at(from + i) }));

  it('reads the newest page of the workspace, and «Завантажити ще» the cards older than its oldest', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValueOnce(page(numbered(60, 159), 150));
    await board.subscribe({ intervalMs: 3_600_000 });

    expect(listTaskPage).toHaveBeenCalledWith({}, ['p1'], { limit: 100 });
    expect(channelProjects).toEqual(['p1']);
    expect(board.tasks).toHaveLength(100);
    expect([board.total, board.hasMore]).toEqual([150, true]);

    // A card created meanwhile lands on top and counts; it does not move the page boundary.
    onChange?.({ kind: 'upsert', task: card('t160', T1, { createdAt: at(160) }) });
    expect(board.total).toBe(151);

    listTaskPage.mockResolvedValueOnce(page(numbered(10, 59), 151));
    await board.loadMore();

    expect(listTaskPage).toHaveBeenLastCalledWith({}, ['p1'], { limit: 100, before: { createdAt: at(60), id: 't60' } });
    expect(board.tasks).toHaveLength(151);
    expect([board.total, board.hasMore]).toEqual([151, false]);
    board.unsubscribe();
  });

  it('an update of a card older than the window joins it without counting it twice', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValueOnce(page(numbered(60, 159), 150));
    await board.subscribe({ intervalMs: 3_600_000 });

    onChange?.({ kind: 'upsert', task: card('t11', T1, { createdAt: at(11), status: 'thinking' }) });

    expect(board.tasks.some((t) => t.id === 't11')).toBe(true);
    expect(board.total).toBe(150);
    board.unsubscribe();
  });

  it('the reconcile keeps a loaded-later card and a card opened by id, outside the first page', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValueOnce(page(numbered(60, 159), 150));
    await board.load();
    listTaskPage.mockResolvedValueOnce(page(numbered(10, 59), 150));
    await board.loadMore();
    board.adopt(card('t3', T0, { createdAt: at(3) }));

    listTaskVersions.mockImplementation(async (_c, ids) => ids.map((id) => ({ id, updatedAt: T0 })));
    await board.load();

    expect(listTaskVersions.mock.calls[0]![1]).toContain('t3');
    expect(board.tasks).toHaveLength(151);
  });

  it('reads nothing while no workspace is selected', async () => {
    selection.selectedWorkspaceId = undefined;
    const board = useBoard();
    await board.subscribe({ intervalMs: 3_600_000 });

    expect(listTaskPage).not.toHaveBeenCalled();
    expect(channelProjects).toBeUndefined();
    expect([board.loaded, board.tasks.length, board.hasMore]).toEqual([true, 0, false]);
    board.unsubscribe();
  });

  it('a workspace switch drops the previous window, and a late answer for it is not mixed in', async () => {
    const board = useBoard();
    const late = Promise.withResolvers<TaskPage>();
    listTaskPage.mockReturnValueOnce(late.promise);
    const first = board.subscribe({ intervalMs: 3_600_000 });
    await settle();

    listTaskPage.mockResolvedValueOnce(page([card('t7', T0, { projectId: 'p2' })]));
    selection.selectedWorkspaceId = 'w2';
    await board.settled();
    late.resolve(page([card('t1', T0)]));
    await first;

    expect(listTaskPage).toHaveBeenLastCalledWith({}, ['p2'], { limit: 100 });
    expect(channelProjects).toEqual(['p2']);
    expect(board.tasks.map((t) => t.id)).toEqual(['t7']);
    board.unsubscribe();
  });
});

describe('board card details', () => {
  beforeEach(resetAll);

  it('a held card reads its checklist, keeps it across a status push and re-reads it when the row moved', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([card('t1', T0)]));
    await board.subscribe({ intervalMs: 3_600_000 });
    expect(board.detailsLoaded('t1')).toBe(false);

    getTask.mockResolvedValueOnce(card('t1', T0, { qaChecklist: checklist('first') }));
    const release = board.holdDetails('t1');
    await settle();
    expect(board.detailsLoaded('t1')).toBe(true);
    expect(board.tasks[0]!.qaChecklist?.items[0]!.text).toBe('first');

    // A teammate's write arrives as a light row: the checklist stays on screen meanwhile…
    const pending = Promise.withResolvers<Task>();
    getTask.mockImplementationOnce(() => pending.promise);
    onChange?.({ kind: 'upsert', task: card('t1', T1, { status: 'in_review' }) });
    expect(board.tasks[0]!.status).toBe('in_review');
    expect(board.tasks[0]!.qaChecklist?.items[0]!.text).toBe('first');

    // …and the full row that moved it replaces it.
    pending.resolve(card('t1', T1, { status: 'in_review', qaChecklist: checklist('second') }));
    await settle();
    expect(board.tasks[0]!.qaChecklist?.items[0]!.text).toBe('second');
    expect(getTask).toHaveBeenCalledTimes(2);

    // Released: the next change of the row costs no full read.
    release();
    onChange?.({ kind: 'upsert', task: card('t1', T2, { status: 'done' }) });
    await settle();
    expect(getTask).toHaveBeenCalledTimes(2);
    board.unsubscribe();
  });

  it('holding a card the board has not read yet reads it once the card arrives', async () => {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([]));
    await board.subscribe({ intervalMs: 3_600_000 });
    board.holdDetails('t1');
    expect(getTask).not.toHaveBeenCalled();

    getTask.mockResolvedValueOnce(card('t1', T0, { qaChecklist: checklist('late') }));
    onChange?.({ kind: 'upsert', task: card('t1', T0) });
    await settle();

    expect(getTask).toHaveBeenCalledTimes(1);
    expect(board.tasks[0]!.qaChecklist?.items[0]!.text).toBe('late');
    board.unsubscribe();
  });
});

// A human tick and a tester's verdict write the same column concurrently (spec
// 2026-11-04-qa-tester-agent, decision 3): the tick patches one item, never the whole list.
describe('board QA checklist', () => {
  const verdict = { status: 'failed' as const, note: 'button does nothing', sessionId: 's9', at: T1 };

  beforeEach(resetAll);

  async function boardWithChecklist() {
    const board = useBoard();
    listTaskPage.mockResolvedValue(page([
      card('t1', T0, {
        qaChecklist: {
          generatedAt: T0,
          items: [
            { id: 'q1', text: 'one', checked: false },
            { id: 'q2', text: 'two', checked: false },
          ],
        },
      }),
    ]));
    await board.load();
    return board;
  }

  it('a tick patches only its item and keeps a verdict the tester wrote meanwhile', async () => {
    const board = await boardWithChecklist();
    const answer = Promise.withResolvers<QaChecklist>();
    patchQaItems.mockReturnValueOnce(answer.promise);

    const done = board.setQaItemChecked('t1', 'q1', true);
    // Optimistic: the box is ticked before the cloud answers.
    expect(board.tasks[0]!.qaChecklist?.items[0]).toMatchObject({ checked: true, checkedBy: 'u1' });
    const [, taskId, ids, patch, drop] = patchQaItems.mock.calls[0]!;
    expect([taskId, ids, drop]).toEqual(['t1', ['q1'], []]);
    expect(patch).toMatchObject({ checked: true, checkedBy: 'u1' });
    expect(patch).not.toHaveProperty('qaChecklist');

    answer.resolve({
      generatedAt: T0,
      items: [
        { id: 'q1', text: 'one', checked: true, checkedBy: 'u1', checkedAt: T1 },
        { id: 'q2', text: 'two', checked: false, agent: verdict },
      ],
    });
    expect(await done).toBe(true);
    expect(board.tasks[0]!.qaChecklist?.items[1]!.agent).toEqual(verdict);
  });

  it('an untick drops the stamps; a refused write puts the item back', async () => {
    const board = await boardWithChecklist();
    patchQaItems.mockRejectedValueOnce(new Error('denied'));

    expect(await board.setQaItemChecked('t1', 'q2', false)).toBe(false);
    expect(patchQaItems.mock.calls[0]!.slice(3)).toEqual([{ checked: false }, ['checkedBy', 'checkedAt']]);
    expect(board.tasks[0]!.qaChecklist?.items[1]).toEqual({ id: 'q2', text: 'two', checked: false });

    patchQaItems.mockRejectedValueOnce(new Error('denied'));
    expect(await board.setQaItemChecked('t1', 'q1', true)).toBe(false);
    expect(board.tasks[0]!.qaChecklist?.items[0]).toEqual({ id: 'q1', text: 'one', checked: false });
  });

  it('a qa_checklist_update from the api shows on the card at once', async () => {
    const board = await boardWithChecklist();
    onServer?.({
      type: 'qa_checklist_update',
      taskId: 't1',
      checklist: { generatedAt: T0, items: [{ id: 'q1', text: 'one', checked: false, agent: verdict }] },
    });
    expect(board.tasks[0]!.qaChecklist?.items).toEqual([{ id: 'q1', text: 'one', checked: false, agent: verdict }]);
  });
});
