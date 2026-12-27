import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { DocReference, Task, TaskPatch } from '@kermanych/cloud';
import { useDocReferences } from '../src/composables/useHandoverDocs';
import { forgetDocReferences } from '../src/lib/doc-references';
import { useBoard } from '../src/stores/board';

// The task form and «Документація» ask for the workspace's cards that name a document on every
// opening, and each read is Supabase egress. One answer per workspace serves them for a minute.
const deleteTask = vi.fn<(id: string) => Promise<void>>();
const listDocReferences = vi.fn<(client: unknown, ids: readonly string[]) => Promise<DocReference[]>>();

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listDocReferences: (c: unknown, ids: readonly string[]) => listDocReferences(c, ids),
  createTask: async () => boardCard('new'),
  patchTask: async (_c: unknown, id: string, patch: TaskPatch) => ({ ...boardCard(id), ...patch }),
  deleteTask: (_c: unknown, id: string) => deleteTask(id),
}));
vi.mock('stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, client: {} }) }));
vi.mock('stores/projects', () => ({
  useProjects: () => ({
    projects: [
      { id: 'p1', workspaceId: 'w1' },
      { id: 'p2', workspaceId: 'w1' },
      { id: 'p3', workspaceId: 'w2' },
    ],
  }),
}));
// The board store reaches the same stores by relative paths.
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, ready: Promise.resolve(), client: {} }) }));
vi.mock('../src/stores/projects', () => ({ useProjects: () => ({ projects: [], load: vi.fn() }) }));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: vi.fn(), onServerEvent: () => () => {} }) }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));
vi.mock('../src/lib/api', () => ({ api: { handoverDocs: vi.fn(async () => []) } }));

const card = (id: string): DocReference => ({ id, projectId: 'p1', title: id, status: 'backlog', mentions: ['docs/a.md'], sources: [] });

const boardCard = (id: string): Task => ({
  id,
  projectId: 'p1',
  title: id,
  status: 'backlog',
  worktree: true,
  hidden: false,
  deepAnalysis: false,
  marketer: false,
  autoRun: false,
  createdAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
});

describe('useDocReferences cache', () => {
  beforeEach(() => {
    forgetDocReferences();
    listDocReferences.mockReset();
    listDocReferences.mockResolvedValue([card('t1')]);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('serves a second opening of the same workspace from the first answer', async () => {
    const form = useDocReferences();
    await form.load('w1');
    const docs = useDocReferences();
    await docs.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    expect(listDocReferences.mock.calls[0]![1]).toEqual(['p1', 'p2']);
    expect(docs.refs.value.map((r) => r.id)).toEqual(['t1']);
  });

  it('shares a read still on its way', async () => {
    const a = useDocReferences();
    const b = useDocReferences();
    await Promise.all([a.load('w1'), b.load('w1')]);
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    expect(b.refs.value.map((r) => r.id)).toEqual(['t1']);
  });

  it('reads another workspace on its own', async () => {
    const form = useDocReferences();
    await form.load('w1');
    await form.load('w2');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(listDocReferences.mock.calls[1]![1]).toEqual(['p3']);
  });

  it('reads again once the answer is a minute old', async () => {
    const form = useDocReferences();
    await form.load('w1');
    vi.advanceTimersByTime(59_000);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    listDocReferences.mockResolvedValue([card('t2')]);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(form.refs.value.map((r) => r.id)).toEqual(['t2']);
  });

  it('reads again after a card was saved', async () => {
    const form = useDocReferences();
    await form.load('w1');
    forgetDocReferences();
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    listDocReferences.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const form = useDocReferences();
    await form.load('w1');
    expect(form.refs.value).toEqual([]);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(form.refs.value.map((r) => r.id)).toEqual(['t1']);
  });
});

// Every write of a card goes through the board store, whichever screen made it.
describe('useDocReferences after a card changed here', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    forgetDocReferences();
    listDocReferences.mockReset();
    deleteTask.mockReset().mockResolvedValue(undefined);
  });

  it('frees a deleted card’s document at once, on the open screen and for the next reader', async () => {
    const board = useBoard();
    board.tasks = [boardCard('gone')];
    listDocReferences.mockResolvedValue([card('gone'), card('kept')]);
    const open = useDocReferences();
    await open.load('w1');

    expect(await board.deleteTask('gone')).toBe(true);
    expect(open.refs.value.map((r) => r.id)).toEqual(['kept']);
    const next = useDocReferences();
    await next.load('w1');
    expect(next.refs.value.map((r) => r.id)).toEqual(['kept']);
  });

  it('keeps the document taken when the cloud refuses the delete', async () => {
    const board = useBoard();
    board.tasks = [boardCard('stays')];
    listDocReferences.mockResolvedValue([card('stays')]);
    deleteTask.mockRejectedValue(new Error('refused'));
    const open = useDocReferences();
    await open.load('w1');

    expect(await board.deleteTask('stays')).toBe(false);
    expect(open.refs.value.map((r) => r.id)).toEqual(['stays']);
  });

  it('reads again after a card was created or its text changed, not after an assignment', async () => {
    const board = useBoard();
    listDocReferences.mockResolvedValue([]);
    const reader = useDocReferences();
    await reader.load('w1');

    await board.createTask({ projectId: 'p1', title: 'new' }, [], 'research');
    await reader.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);

    await board.updateTaskFields('new', { description: 'docs/a.md' });
    await reader.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(3);

    await board.assignTask('new', 'u2');
    await reader.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(3);
  });
});
