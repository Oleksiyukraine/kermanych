import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Task, TaskPatch, TaskSave } from '@kermanych/cloud';
import { useBoard } from '../src/stores/board';

// docs/specs/2026-12-31-concurrent-card-edits.md: the write loop behind the task form's save.
const patchTaskAt = vi.fn<(client: unknown, id: string, patch: TaskPatch, updatedAt: string) => Promise<TaskSave>>();

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  patchTaskAt: (client: unknown, id: string, patch: TaskPatch, updatedAt: string) => patchTaskAt(client, id, patch, updatedAt),
}));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, ready: Promise.resolve(), client: {} }) }));
vi.mock('../src/stores/projects', () => ({ useProjects: () => ({ projects: [], load: vi.fn() }) }));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: vi.fn(), onServerEvent: () => () => {} }) }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));

function version(minute: number, over: Partial<Task> = {}): Task {
  return {
    id: 't1',
    projectId: 'p1',
    title: 'Card',
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: '2026-10-12T09:00:00.000Z',
    updatedAt: `2026-10-12T09:0${minute}:00.000Z`,
    ...over,
  };
}

describe('board.saveTask', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    patchTaskAt.mockReset();
  });

  it('starts over on the row somebody else left, and shows what the server answered', async () => {
    const board = useBoard();
    board.tasks = [version(0)];
    const theirs = version(1, { title: 'Theirs' });
    const written = version(2, { title: 'Theirs', hidden: true });
    patchTaskAt.mockResolvedValueOnce({ saved: false, current: theirs }).mockResolvedValueOnce({ saved: true, task: written });

    const seen: string[] = [];
    const saved = await board.saveTask(version(0), (current) => {
      seen.push(current.title);
      return { hidden: true };
    });

    expect(seen).toEqual(['Card', 'Theirs']);
    expect(patchTaskAt.mock.calls.map((c) => c[3])).toEqual([version(0).updatedAt, theirs.updatedAt]);
    expect(saved).toEqual(written);
    expect(board.tasks).toEqual([written]);
  });

  it('writes nothing once the caller stops, and the board already shows their row', async () => {
    const board = useBoard();
    board.tasks = [version(0)];
    const theirs = version(1, { title: 'Theirs' });
    patchTaskAt.mockResolvedValueOnce({ saved: false, current: theirs });

    expect(await board.saveTask(version(0), (current) => (current.title === 'Theirs' ? undefined : { title: 'Mine' }))).toBeUndefined();
    expect(patchTaskAt).toHaveBeenCalledTimes(1);
    expect(board.tasks).toEqual([theirs]);
  });

  it('sends no request for an empty patch', async () => {
    expect(await useBoard().saveTask(version(0), () => ({}))).toEqual(version(0));
    expect(patchTaskAt).not.toHaveBeenCalled();
  });

  it('takes a card deleted meanwhile off the board and says so', async () => {
    const board = useBoard();
    board.tasks = [version(0)];
    patchTaskAt.mockResolvedValueOnce({ saved: false, current: undefined });
    await expect(board.saveTask(version(0), () => ({ title: 'Mine' }))).rejects.toThrow('board.notify.cardGone');
    expect(board.tasks).toEqual([]);
  });

  it('gives up on a card that keeps changing instead of looping', async () => {
    let n = 0;
    patchTaskAt.mockImplementation(async () => ({ saved: false, current: version(++n % 10) }));
    await expect(useBoard().saveTask(version(0), () => ({ title: 'Mine' }))).rejects.toThrow('board.notify.cardBusy');
    expect(patchTaskAt).toHaveBeenCalledTimes(5);
  });
});
