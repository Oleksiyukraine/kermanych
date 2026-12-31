import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Task, TaskPatch, TaskSave } from '@kermanych/cloud';
import { useBoard } from '../src/stores/board';
import { fieldsFromCard, mergeTaskEdit } from '../src/lib/task-editor';

// docs/specs/2026-12-31-concurrent-card-edits.md: the write loop behind the task form's save.
const patchTaskAt = vi.fn<(client: unknown, id: string, patch: TaskPatch, updatedAt: string) => Promise<TaskSave>>();
const getTask = vi.fn<(client: unknown, id: string) => Promise<Task | undefined>>();

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  patchTaskAt: (client: unknown, id: string, patch: TaskPatch, updatedAt: string) => patchTaskAt(client, id, patch, updatedAt),
  getTask: (client: unknown, id: string) => getTask(client, id),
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
    getTask.mockReset();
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
    expect(getTask).not.toHaveBeenCalled();
  });

  // docs/specs/2026-12-31-confirm-launch-on-concurrent-edits.md: «Запустити» on an untouched form.
  describe('for a launch with nothing to write', () => {
    const opened = version(0, { description: 'my text' });
    const base = { card: opened, fields: fieldsFromCard(opened) };
    const launch = (asked: string[][]) =>
      useBoard().saveTask(
        opened,
        (current) => {
          const edit = mergeTaskEdit(base.fields, base, current, true);
          if (!edit.conflicts.length) return edit.patch;
          asked.push(edit.conflicts);
          return undefined;
        },
        true,
      );

    it('finds the text a colleague changed before the agent starts on it', async () => {
      getTask.mockResolvedValueOnce(version(1, { description: 'their text' }));
      const asked: string[][] = [];
      expect(await launch(asked)).toBeUndefined();
      expect(asked).toEqual([['text']]);
      expect(patchTaskAt).not.toHaveBeenCalled();
    });

    it('goes on with the row as the server has it when only the estimate changed', async () => {
      const theirs = version(1, { description: 'my text', estimateMinutes: 60 });
      getTask.mockResolvedValueOnce(theirs);
      const asked: string[][] = [];
      expect(await launch(asked)).toEqual(theirs);
      expect(asked).toEqual([]);
      expect(getTask).toHaveBeenCalledTimes(1);
    });

    it('does not start an agent for a deleted card', async () => {
      getTask.mockResolvedValueOnce(undefined);
      await expect(launch([])).rejects.toThrow('board.notify.cardGone');
    });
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
