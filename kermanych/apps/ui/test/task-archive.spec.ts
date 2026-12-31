import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, type EffectScope } from 'vue';
import type { ArchiveCursor, ArchivedTask, Task, TaskChange, TaskPage } from '@kermanych/cloud';
import { useTaskArchive } from '../src/composables/useTaskArchive';
import { deletedCards } from '../src/lib/doc-references';
import { useBoard } from '../src/stores/board';
import { useOrchestrator } from '../src/stores/orchestrator';
import { useProjects } from '../src/stores/projects';

// «Архів» (docs/specs/2026-12-31-task-archive.md): the board store's way back for a deleted card,
// and the list behind the tab. What an operator would notice going wrong: a restored card that is
// not on the board until a reload, another scope's rows, a row that stays after it was restored,
// «Архів порожній» while nothing was read, and a purge offered to somebody who may not do it.
const listArchivedTasks = vi.fn<(client: unknown, ids: readonly string[], opts?: { before?: ArchiveCursor }) => Promise<ArchivedTask[]>>();
const restoreTask = vi.fn<(client: unknown, id: string) => Promise<Task | undefined>>();
const deleteArchivedTask = vi.fn<(client: unknown, id: string) => Promise<boolean>>();
const listTaskPage = vi.fn<() => Promise<TaskPage>>();
let onChange: ((c: TaskChange) => void) | undefined;

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listArchivedTasks: (c: unknown, ids: readonly string[], o?: { before?: ArchiveCursor }) => listArchivedTasks(c, ids, o),
  restoreTask: (c: unknown, id: string) => restoreTask(c, id),
  deleteArchivedTask: (c: unknown, id: string) => deleteArchivedTask(c, id),
  deleteTask: async () => undefined,
  listTaskPage: () => listTaskPage(),
  subscribeTasks: (_c: unknown, _p: string[], cb: (c: TaskChange) => void) => {
    onChange = cb;
    return () => {};
  },
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'me' }, ready: Promise.resolve(), client: {} }) }));
// `vue` is imported inside the factories because vi.mock runs before the file's static imports.
vi.mock('../src/stores/projects', async () => {
  const { reactive } = await import('vue');
  const projects = [
    { id: 'p1', workspaceId: 'mine' },
    { id: 'p2', workspaceId: 'mine' },
    { id: 'p3', workspaceId: 'theirs' },
  ];
  const cloud = reactive({
    projects,
    byId: new Map(projects.map((p) => [p.id, p])),
    listRead: true,
    offlineError: null as string | null,
    load: vi.fn(),
    ensureList: vi.fn(async () => {
      cloud.listRead = true;
    }),
    isWorkspaceOwner: (id: string) => id === 'mine',
  });
  return { useProjects: () => cloud };
});
vi.mock('../src/stores/orchestrator', async () => {
  const { reactive } = await import('vue');
  const local = reactive({
    selectedWorkspaceId: 'mine' as string | undefined,
    selectedProjectId: undefined as string | undefined,
    notify: vi.fn(),
    onServerEvent: () => () => {},
  });
  return { useOrchestrator: () => local };
});
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));

const local = useOrchestrator() as unknown as { selectedWorkspaceId?: string; selectedProjectId?: string; notify: Mock };
const cloud = useProjects() as unknown as { listRead: boolean; offlineError: string | null };

function card(id: string, day: number, over: Partial<Task> = {}): Task {
  const at = `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`;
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
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}
const row = (id: string, over: Partial<ArchivedTask> = {}): ArchivedTask => ({
  id,
  projectId: 'p1',
  title: id,
  deletedAt: '2026-12-31T00:00:00.000Z',
  ...over,
});
const settle = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
};

let scope: EffectScope;
const open = () => scope.run(() => useTaskArchive())!;

beforeEach(() => {
  scope?.stop();
  scope = effectScope();
  setActivePinia(createPinia());
  for (const m of [listArchivedTasks, restoreTask, deleteArchivedTask, listTaskPage, local.notify]) m.mockReset();
  listArchivedTasks.mockResolvedValue([]);
  local.selectedWorkspaceId = 'mine';
  delete local.selectedProjectId;
  cloud.listRead = true;
  cloud.offlineError = null;
  deletedCards.clear();
});

describe('board.restoreTask', () => {
  it('puts the card deleted here back at once, counted once whether or not Realtime was first', async () => {
    const old = card('old', 1);
    listTaskPage.mockResolvedValue({ tasks: [card('new', 9), old], total: 150 });
    const board = useBoard();
    await board.subscribe({ intervalMs: 3_600_000 });
    const back = { ...old, updatedAt: '2026-12-31T00:00:00.000Z' };
    restoreTask.mockResolvedValue(back);

    for (const echoFirst of [false, true]) {
      expect(await board.deleteTask('old')).toBe(true);
      expect([board.tasks.map((t) => t.id), board.total, deletedCards.has('old')]).toEqual([['new'], 149, true]);

      if (echoFirst) onChange?.({ kind: 'upsert', task: back });
      expect(await board.restoreTask('old')).toEqual(back);
      if (!echoFirst) onChange?.({ kind: 'upsert', task: back });

      expect([board.tasks.map((t) => t.id), board.total, deletedCards.has('old')]).toEqual([['old', 'new'], 150, false]);
    }
    board.unsubscribe();
  });

  it('counts the newest card once too', async () => {
    const newest = card('new', 9);
    listTaskPage.mockResolvedValue({ tasks: [newest, card('old', 1)], total: 150 });
    const board = useBoard();
    await board.subscribe({ intervalMs: 3_600_000 });
    restoreTask.mockResolvedValue(newest);
    await board.deleteTask('new');
    onChange?.({ kind: 'upsert', task: newest });
    await board.restoreTask('new');
    expect(board.total).toBe(150);
    board.unsubscribe();
  });

  it('a colleague restoring a card deleted here frees it from the deleted ones', async () => {
    listTaskPage.mockResolvedValue({ tasks: [card('a', 1)], total: 1 });
    const board = useBoard();
    await board.subscribe({ intervalMs: 3_600_000 });
    await board.deleteTask('a');
    onChange?.({ kind: 'upsert', task: card('a', 1) });
    expect(deletedCards.has('a')).toBe(false);
    board.unsubscribe();
  });

  it('keeps a card of another workspace off this board', async () => {
    const board = useBoard();
    restoreTask.mockResolvedValue(card('x', 1, { projectId: 'p3' }));
    expect((await board.restoreTask('x'))?.id).toBe('x');
    expect(board.tasks).toEqual([]);
  });
});

describe('useTaskArchive', () => {
  it('reads the scope of the sidebar and drops a late answer for the previous one', async () => {
    const first = Promise.withResolvers<ArchivedTask[]>();
    listArchivedTasks.mockReturnValueOnce(first.promise);
    listArchivedTasks.mockResolvedValueOnce([row('b', { projectId: 'p2' })]);
    const archive = open();
    await settle();
    expect(listArchivedTasks.mock.calls[0]![1]).toEqual(['p1', 'p2']);
    expect(archive.loaded.value).toBe(false);

    local.selectedProjectId = 'p2';
    await settle();
    expect(listArchivedTasks.mock.calls[1]![1]).toEqual(['p2']);
    first.resolve([row('a')]);
    await settle();
    expect(archive.rows.value.map((r) => r.id)).toEqual(['b']);
    expect(archive.loaded.value).toBe(true);
  });

  it('a restored row leaves the list; one a colleague took first leaves it too, and says so', async () => {
    listArchivedTasks.mockResolvedValue([row('a'), row('b'), row('c')]);
    const archive = open();
    await settle();
    restoreTask.mockResolvedValueOnce(card('a', 1)).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));

    await archive.restore.run('a', 'a');
    expect(local.notify).toHaveBeenLastCalledWith('board.archive.restored', 'info');
    await archive.restore.run('b', 'b');
    expect(local.notify).toHaveBeenLastCalledWith('board.archive.gone', 'info');
    await archive.restore.run('c', 'c');
    expect(local.notify).toHaveBeenLastCalledWith('offline', 'error');
    expect(archive.rows.value.map((r) => r.id)).toEqual(['c']);
  });

  it('offers «Видалити назавжди» to the author and the workspace owner, and the row goes with it', async () => {
    delete local.selectedWorkspaceId;
    listArchivedTasks.mockResolvedValue([
      row('mine', { projectId: 'p3', createdBy: 'me' }),
      row('owned', { createdBy: 'other' }),
      row('foreign', { projectId: 'p3', createdBy: 'other' }),
      row('orphan', { projectId: 'p3' }),
    ]);
    const archive = open();
    await settle();
    expect(archive.rows.value.filter(archive.canPurge).map((r) => r.id)).toEqual(['mine', 'owned']);

    deleteArchivedTask.mockResolvedValue(true);
    await archive.purge.run('mine', 'mine');
    expect(archive.rows.value.map((r) => r.id)).toEqual(['owned', 'foreign', 'orphan']);
    expect(local.notify).not.toHaveBeenCalled();
  });

  it('pages on from the last row the cloud sent, restored meanwhile or not', async () => {
    const first = Array.from({ length: 100 }, (_, i) => row(`t${i}`));
    listArchivedTasks.mockResolvedValueOnce(first).mockResolvedValueOnce([row('t100')]);
    const archive = open();
    await settle();
    expect(archive.hasMore.value).toBe(true);
    restoreTask.mockResolvedValue(card('t99', 1));
    await archive.restore.run('t99', 't99');

    await archive.loadMore.run();
    expect(listArchivedTasks.mock.lastCall![2]).toEqual({ before: { id: 't99', deletedAt: first[99]!.deletedAt } });
    expect(archive.rows.value).toHaveLength(100);
    expect(archive.hasMore.value).toBe(false);
  });

  it('a failed read is an error with a retry, never an empty archive', async () => {
    listArchivedTasks.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([row('a')]);
    const archive = open();
    await settle();
    expect([archive.loaded.value, archive.failure.value]).toEqual([false, 'boom']);
    await archive.retry.run();
    expect([archive.loaded.value, archive.failure.value, archive.rows.value.length]).toEqual([true, '', 1]);
  });

  it('without the project list it waits, says why the list failed, and reads once it is there', async () => {
    cloud.listRead = false;
    const archive = open();
    await settle();
    expect([archive.loaded.value, archive.failure.value]).toEqual([false, '']);
    cloud.offlineError = 'no cloud';
    expect(archive.failure.value).toBe('no cloud');
    expect(listArchivedTasks).not.toHaveBeenCalled();

    await archive.retry.run();
    await settle();
    expect(listArchivedTasks).toHaveBeenCalledTimes(1);
    expect(archive.loaded.value).toBe(true);
  });
});
