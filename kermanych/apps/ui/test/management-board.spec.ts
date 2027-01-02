import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ManagementChatReply, ManagementContext } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { boardDigest, findCardByRef, MANAGEMENT_MAX_BOARD } from '../src/lib/board-digest';
import { useManagementChat } from '../src/stores/management-chat';

// The own board in the Менеджмент assistant
// (docs/specs/2027-01-02-management-assistant-native-board.md): which cards a turn carries, and
// what `ticket.assign` does. A card that moves to the wrong person, or a refusal told as «done»,
// is what these guard against.
const managementChat = vi.fn();
const assignTask = vi.fn();
const loadBoard = vi.fn();

const boardState = { loaded: true, total: 0 as number | undefined, hasMore: false, tasks: [] as Task[] };
const scope = { workspace: 'w1', owner: true };

const members = [
  { workspaceId: 'w1', userId: 'u-olya', role: 'developer', addedAt: '', profile: { id: 'u-olya', githubUsername: 'olya', displayName: 'Оля Петренко' } },
  { workspaceId: 'w1', userId: 'u-ira', role: 'developer', addedAt: '', profile: { id: 'u-ira', githubUsername: 'ira', displayName: 'Ірина Коваль' } },
  { workspaceId: 'w1', userId: 'u-ira2', role: 'developer', addedAt: '', profile: { id: 'u-ira2', githubUsername: 'iryna-m', displayName: 'Ірина Мельник' } },
];

vi.mock('../src/lib/api', () => ({
  api: { managementChat: (ask: unknown) => managementChat(ask), resetManagementChat: vi.fn() },
}));
vi.mock('../src/stores/orchestrator', () => ({
  useOrchestrator: () => ({
    get selectedWorkspaceId() {
      return scope.workspace;
    },
    notify: vi.fn(),
    projects: [],
  }),
}));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: [
      { id: 'p1', name: 'Kermanych UI', workspaceId: 'w1' },
      { id: 'p9', name: 'Чужий', workspaceId: 'w2' },
    ],
    members: { w1: members },
    workspaceById: new Map([['w1', { id: 'w1', name: 'Acme' }]]),
    loadMembers: vi.fn(),
    canManageWorkspace: () => true,
    isWorkspaceOwner: () => scope.owner,
  }),
}));
vi.mock('../src/stores/board', () => ({
  useBoard: () => ({
    get loaded() {
      return boardState.loaded;
    },
    get total() {
      return boardState.total;
    },
    get hasMore() {
      return boardState.hasMore;
    },
    get tasks() {
      return boardState.tasks;
    },
    load: () => loadBoard(),
    assignTask: (id: string, assigneeId: string | null) => assignTask(id, assigneeId),
  }),
}));
vi.mock('../src/stores/jira', () => ({
  useJira: () => ({ integration: null, integrations: [], activeId: null, tokenPresent: false, issues: [], probe: vi.fn() }),
}));
vi.mock('../src/stores/risks', () => ({
  useRisks: () => ({ byWorkspace: { w1: [] }, load: vi.fn(), create: vi.fn(), save: vi.fn() }),
}));
vi.mock('../src/stores/release-notes', () => ({
  useReleaseNotes: () => ({ generate: vi.fn(), byWorkspace: { w1: [] }, load: vi.fn() }),
}));

function card(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    projectId: 'p1',
    title: `Картка ${id.slice(0, 8)}`,
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
    ...over,
  };
}

const A = '3f9a0c1d-0000-4000-8000-000000000001';
const B = '77aa0c1d-0000-4000-8000-000000000002';

beforeEach(() => {
  setActivePinia(createPinia());
  for (const m of [managementChat, assignTask, loadBoard]) m.mockReset();
  assignTask.mockResolvedValue(true);
  Object.assign(boardState, { loaded: true, total: 2, hasMore: false, tasks: [card(A), card(B)] });
  Object.assign(scope, { workspace: 'w1', owner: true });
});

describe('boardDigest', () => {
  const read = { projectName: () => 'UI', assigneeName: (t: Task) => t.assigneeId ?? '', older: false };

  it('lists the cards «Дошка» shows, the latest change first', () => {
    const d = boardDigest(
      [
        card(A, { assigneeId: 'olya' }),
        card(B, { status: 'thinking', updatedAt: '2027-01-02T00:00:00Z' }),
        card('h', { hidden: true }),
        card('j', { jiraKey: 'KRM-1' }),
        card('l', { linearKey: 'LIN-1' }),
        card('p', { planeKey: 'WEB-1' }),
      ],
      read,
    );
    expect(d).toEqual({
      rows: [
        { ref: '77aa0c1d', title: 'Картка 77aa0c1d', project: 'UI', status: 'thinking', assignee: '' },
        { ref: '3f9a0c1d', title: 'Картка 3f9a0c1d', project: 'UI', status: 'backlog', assignee: 'olya' },
      ],
      omitted: 0,
    });
  });

  it('cuts at the cap by the change date and counts only board cards it left out', () => {
    const many = Array.from({ length: MANAGEMENT_MAX_BOARD + 5 }, (_, i) =>
      card(`${String(i).padStart(8, '0')}-x`, { updatedAt: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString() }),
    );
    const d = boardDigest([...many, card('h', { hidden: true })], { ...read, older: true });
    expect(d.rows).toHaveLength(MANAGEMENT_MAX_BOARD);
    expect(d.rows[0]!.ref).toBe('00000064');
    expect(d.rows.at(-1)!.ref).toBe('00000005');
    expect(d).toMatchObject({ omitted: 5, older: true });
  });
});

describe('findCardByRef', () => {
  it('finds the one card, and nobody for a fragment, a clash or a card that is off the board', () => {
    expect(findCardByRef([card(A), card(B)], ' 3F9A0C1D ')?.id).toBe(A);
    expect(findCardByRef([card(A)], A)?.id).toBe(A);
    expect(findCardByRef([card(A)], '3f9a')).toBeUndefined();
    expect(findCardByRef([card(A)], '')).toBeUndefined();
    expect(findCardByRef([card(A), card('3f9a0c1d-1111')], '3f9a0c1d')).toBeUndefined();
    expect(findCardByRef([card(A, { hidden: true })], '3f9a0c1d')).toBeUndefined();
  });
});

describe('the board on the ask', () => {
  async function contextOf(): Promise<ManagementContext> {
    managementChat.mockResolvedValue({ text: '', actions: [], rejected: [], notices: [], trackerChanges: [], ms: 1 });
    await useManagementChat().send('що в роботі?', 'management-home');
    const ask = managementChat.mock.calls[0]?.[0] as { context: ManagementContext };
    return ask.context;
  }

  it('carries this workspace’s cards only, with the names the roster prints', async () => {
    boardState.tasks = [card(A, { assigneeId: 'u-olya' }), card(B, { projectId: 'p9' })];
    boardState.hasMore = true;
    expect((await contextOf()).board).toEqual({
      rows: [{ ref: '3f9a0c1d', title: 'Картка 3f9a0c1d', project: 'Kermanych UI', status: 'backlog', assignee: 'olya' }],
      omitted: 0,
      older: true,
    });
  });

  it('reads a board nobody has read yet, and leaves out one it could not read', async () => {
    Object.assign(boardState, { loaded: false, total: undefined, tasks: [] });
    expect('board' in (await contextOf())).toBe(false);
    expect(loadBoard).toHaveBeenCalledTimes(1);
  });
});

describe('ticket.assign', () => {
  async function run(ticket: string, assignee: string) {
    managementChat.mockResolvedValue({
      text: 'Передаю.',
      actions: [{ kind: 'ticket.assign', ticket, assignee }],
      rejected: [],
      notices: [],
      trackerChanges: [],
      ms: 1,
    } satisfies ManagementChatReply);
    const store = useManagementChat();
    await store.send('передай картку', 'management-home');
    return store.entries.flatMap((e) => (e.kind === 'result' ? [{ level: e.level, text: e.text }] : []));
  }

  it('writes the uuid behind the name and reports the change', async () => {
    const lines = await run('3f9a0c1d', 'Оля');
    expect(assignTask.mock.calls).toEqual([[A, 'u-olya']]);
    expect(lines).toEqual([{ level: 'info', text: 'Виконавця картки «Картка 3f9a0c1d» змінено на olya.' }]);
  });

  it('takes the assignee off for an empty name', async () => {
    boardState.tasks = [card(A, { assigneeId: 'u-olya' })];
    const lines = await run('3f9a0c1d', '');
    expect(assignTask.mock.calls).toEqual([[A, null]]);
    expect(lines[0]).toEqual({ level: 'info', text: 'З картки «Картка 3f9a0c1d» знято виконавця.' });
  });

  it.each([
    ['an unknown name', 'Марія'],
    ['a name two people share', 'Ірина'],
  ])('changes nothing for %s and names the team', async (_case, name) => {
    const lines = await run('3f9a0c1d', name);
    expect(assignTask).not.toHaveBeenCalled();
    expect(lines[0]!.level).toBe('warn');
    expect(lines[0]!.text).toContain(`«${name}»`);
    expect(lines[0]!.text).toContain('olya, ira, iryna-m');
  });

  it.each([
    ['an unknown ref', 'deadbeef'],
    ['a tracker key', 'KRM-101'],
    ['another workspace’s card', '77aa0c1d'],
  ])('changes nothing for %s', async (_case, ref) => {
    boardState.tasks = [card(A), card(B, { projectId: 'p9' })];
    const lines = await run(ref, 'olya');
    expect(assignTask).not.toHaveBeenCalled();
    expect(lines).toEqual([{ level: 'warn', text: `На завантаженій дошці воркспейсу немає картки «${ref}» — виконавця не змінено.` }]);
  });

  it('writes nothing when the card already has that assignee', async () => {
    boardState.tasks = [card(A, { assigneeId: 'u-olya', status: 'thinking' })];
    expect((await run('3f9a0c1d', 'olya'))[0]!.text).toContain('нічого не змінено');
    expect(assignTask).not.toHaveBeenCalled();
  });

  it('says why a card at work, or somebody else’s card, cannot be handed over', async () => {
    boardState.tasks = [card(A, { status: 'waiting_input' })];
    expect((await run('3f9a0c1d', 'olya'))[0]!.text).toContain('Агент ще працює');
    setActivePinia(createPinia());
    scope.owner = false;
    boardState.tasks = [card(A, { assigneeId: 'u-ira' })];
    expect((await run('3f9a0c1d', 'olya'))[0]!.text).toContain('призначена на ira');
    expect(assignTask).not.toHaveBeenCalled();
  });

  it('never says «done» when the board refused the write', async () => {
    assignTask.mockResolvedValue(false);
    const lines = await run('3f9a0c1d', 'olya');
    expect(lines).toEqual([
      { level: 'error', text: 'Не вдалося змінити виконавця картки «Картка 3f9a0c1d» — подробиці в повідомленні.' },
    ]);
  });
});
