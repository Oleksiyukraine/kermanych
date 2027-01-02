// docs/specs/2027-01-02-cuk-work-state-digest.md: what ЦУК is told about the findings, the plan, the
// pull requests and the people, and whose card `task.create` / `agent.start` files.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { emptyPrLoopCi, type CukAction, type CukChatAsk, type PrLoopState, type ProjectFinding } from '@kermanych/core';
import type { TaskInsert, WorkspaceMember } from '@kermanych/cloud';
import { lastSubscriptionUsage } from '../src/composables/useSubscriptionUsage';
import { cukFindings, cukMemberNames, cukPlanRows, cukPrRows } from '../src/lib/cuk-digest';
import { useCukChat } from '../src/stores/cuk-chat';

const member = (userId: string, profile?: { githubUsername?: string; displayName?: string }, workspaceId = 'w'): WorkspaceMember => ({
  workspaceId,
  userId,
  role: 'developer',
  addedAt: '2026-01-01T00:00:00Z',
  ...(profile ? { profile: { id: userId, ...profile } } : {}),
});

const finding = (i: number, over: Partial<ProjectFinding> = {}): ProjectFinding => ({
  id: `f${i}`, sessionId: 's', status: 'open', kind: 'bug', title: `Баг ${i}`, context: 'КОНТЕКСТ', evidence: ['apps/api/src/x.ts:1'],
  acceptanceCriteria: ['a'], createdAt: '2027-01-01T22:30:00.000Z', updatedAt: '2027-01-01T22:30:00.000Z',
  projectId: 'a', sessionName: 's', sessionBranch: 'b', ...over,
});

const projectsOf = [
  { id: 'a', name: 'Alpha', workspaceId: 'w' },
  { id: 'z', name: 'Zeta', workspaceId: 'w2' },
];
const local = {
  projects: projectsOf.map((p) => ({ ...p, localRepoPath: `/repo/${p.id}` })),
  sessions: [], previews: {}, projectWorkspace: {}, snapshotReceived: true,
  selectedWorkspaceId: 'w' as string | undefined,
  selectedProjectId: 'a' as string | undefined,
};
const roster: Record<string, WorkspaceMember[] | undefined> = {};
const cloudRoster: Record<string, WorkspaceMember[]> = {};
let actions: CukAction[] = [];
let asked: CukChatAsk | undefined;
let findingsRead: (() => Promise<ProjectFinding[]>) | undefined;
const findingScopes: unknown[] = [];
const filed: TaskInsert[] = [];
const cards = ['u1', 'u4'].map((assigneeId) => ({ id: assigneeId, projectId: 'a', title: `Картка ${assigneeId === 'u1' ? 1 : 2}`, status: 'backlog', assigneeId, createdAt: '', updatedAt: '' }));
const launched: string[] = [];

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string, p?: object) => (k === 'cuk.me' ? 'я' : p ? `${k} ${JSON.stringify(p)}` : k) } }));
vi.mock('../src/lib/telemetry', () => ({ trackFeature: () => undefined, trackModalScreen: () => () => undefined }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: true }));
vi.mock('../src/lib/schedules', async (real) => ({ ...(await real<object>()), machineTimeZone: () => 'Europe/Kyiv' }));
vi.mock('../src/lib/api', () => ({
  api: {
    adviceSetups: () => Promise.resolve({ setups: [] }),
    adviceSetup: () => Promise.reject(new Error('offline')),
    projectSkills: () => Promise.resolve({ view: [], repo: {} }),
    findings: (p: { projectIds?: string[] }) => (findingScopes.push(p.projectIds), findingsRead!()),
    createSessionFromTask: (id: string) => (launched.push(id), Promise.resolve({ id: 'session' })),
    cukChat: (ask: CukChatAsk) => Promise.resolve(void (asked = ask)).then(() => ({ text: 'ok', actions, rejected: [], notices: [] })),
  },
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => local }));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: projectsOf, listRead: true,
    byId: new Map(projectsOf.map((p) => [p.id, p])),
    workspaces: [], workspaceById: new Map([['w', { id: 'w', name: 'Work' }]]),
    members: roster,
    loadMembers: (ws: string) => (cloudRoster[ws] ? Promise.resolve((roster[ws] = cloudRoster[ws])) : Promise.reject(new Error('offline'))),
    myRole: () => 'developer', canManageWorkspace: () => false,
  }),
}));
vi.mock('../src/stores/board', () => ({
  useBoard: () => ({ loaded: true, tasks: cards, createTask: (t: TaskInsert) => (filed.push(t), Promise.resolve({ id: 'card', ...t })) }),
}));
vi.mock('../src/stores/home-todo', () => ({ useHomeTodo: () => ({ listFor: () => [] }) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('../src/stores/assistant-overlay', () => ({ useAssistantOverlay: () => ({ close: () => undefined }) }));
vi.mock('../src/stores/advice', () => ({ useAdvice: () => ({ list: [] }) }));
vi.mock('../src/stores/schedules', () => ({ useSchedules: () => ({ tasks: [] }) }));
vi.mock('../src/stores/pr-loop', () => ({ usePrLoop: () => ({ states: {}, repos: {} }) }));

beforeEach(() => {
  setActivePinia(createPinia());
  Object.assign(local, { selectedWorkspaceId: 'w', selectedProjectId: 'a', snapshotReceived: true });
  for (const k of Object.keys(roster)) delete roster[k];
  for (const k of Object.keys(cloudRoster)) delete cloudRoster[k];
  cloudRoster.w = [member('me', { githubUsername: 'oleksii' }), member('u1', { githubUsername: 'olia-dev', displayName: 'Оля Петренко' }), member('u2', { displayName: 'Іван' }), member('u3', { displayName: 'Іван' }), member('u4')];
  actions = [];
  asked = undefined;
  findingsRead = () => Promise.resolve([]);
  lastSubscriptionUsage.value = undefined;
  for (const list of [filed, launched, findingScopes]) list.length = 0;
});

describe('the findings', () => {
  it('carries the newest 20 titles on the operator’s date, and counts them all', () => {
    const list = [finding(0, { kind: 'security' }), ...Array.from({ length: 24 }, (_, i) => finding(i + 1))];
    const got = cukFindings(list, () => 'Alpha', 'Europe/Kyiv');
    expect(got.rows).toHaveLength(20);
    expect(got.rows[0]).toEqual({ kind: 'security', title: 'Баг 0', project: 'Alpha', date: '2027-01-02' });
    expect(got.counts).toEqual({ bug: 24, security: 1, 'tech-debt': 0, docs: 0 });
  });
});

describe('the plan', () => {
  it('gives each window its reset on the operator’s clock, and drops one that has reset since', () => {
    const usage = {
      fetchedAt: '2027-01-02T10:00:00Z',
      providers: [
        { provider: 'anthropic', accounts: 1, windows: [{ id: '5h', label: '5 Hour', usedPercent: 62.9, resetsAt: '2027-01-02T12:00:00.000Z' }, { id: '7d', label: '7 Day', usedPercent: 10 }] },
        { provider: 'openai', accounts: 1, windows: [{ id: '5h', label: '5 Hour', usedPercent: 99, resetsAt: '2027-01-02T09:59:00.000Z' }] },
      ],
    };
    expect(cukPlanRows(usage, 'Europe/Kyiv', new Date('2027-01-02T10:00:00Z'))).toEqual([
      { provider: 'anthropic', windows: [{ label: '5 Hour', usedPercent: 62.9, resets: '2027-01-02T14:00' }, { label: '7 Day', usedPercent: 10 }] },
    ]);
    expect(cukPlanRows(undefined, 'Europe/Kyiv', new Date())).toEqual([]);
  });
});

describe('a session’s pull requests', () => {
  const state = (over: Partial<PrLoopState> = {}): PrLoopState => ({
    sessionId: 's', pr: { number: 512, url: 'u', state: 'open' }, ci: { ...emptyPrLoopCi(), state: 'success', total: 1, done: 1 },
    review: { decision: 'none', pending: 0, untrusted: [] }, mergeable: 'clean',
    loop: { mode: 'auto', round: 0, maxRounds: 3, phase: 'idle' }, checkedAt: '', ...over,
  });
  const one = (over: Partial<PrLoopState>) => cukPrRows({}, state(over), undefined, () => '')[0];

  it('marks what an open one is at', () => {
    expect(one({})).toEqual({ number: 512, state: 'open', ci: 'success', review: 'none' });
    expect(
      one({
        ci: { ...emptyPrLoopCi(), state: 'failure', stuckMin: 50 },
        review: { decision: 'changes_requested', pending: 2, untrusted: [{ key: 'k', author: 'x', url: 'u' }] },
        mergeable: 'conflict',
        loop: { mode: 'manual', round: 0, maxRounds: 3, phase: 'manual_ready' },
      }),
    ).toEqual({ number: 512, state: 'open', ci: 'failure', review: 'changes_requested', comments: 3, conflict: true, waits: true });
  });

  it('never calls a CI green that hangs or cannot be read whole', () => {
    expect(one({ ci: { ...emptyPrLoopCi(), state: 'success', stuckMin: 50 } })?.ci).toBe('stuck');
    expect(one({ ci: { ...emptyPrLoopCi(), state: 'success', checksDenied: true } })?.ci).toBe('unknown');
    expect(one({ ci: { ...emptyPrLoopCi(), checksDenied: true } })?.ci).toBe('unknown');
    expect(one({ ci: { ...emptyPrLoopCi(), state: 'failure', checksDenied: true } })?.ci).toBe('failure');
  });

  it('says of a merged one only that', () => {
    expect(one({ pr: { number: 9, url: 'u', state: 'merged' }, ci: { ...emptyPrLoopCi(), state: 'failure' }, mergeable: 'conflict' })).toEqual({ number: 9, state: 'merged' });
  });

  it('knows only the number while the host is not read, and nothing without a pull request', () => {
    const unread = { ...state(), unavailable: 'no_token' as const };
    delete unread.pr;
    expect(cukPrRows({ prUrl: 'https://github.com/a/b/pull/41' }, unread, undefined, () => '')).toEqual([{ number: 41 }]);
    expect(cukPrRows({}, unread, undefined, () => '')).toEqual([]);
    expect(cukPrRows({}, undefined, undefined, () => '')).toEqual([]);
  });

  it('lists one per repository, a linked one under its project', () => {
    const s = { extraRepos: [{ projectId: 'be', worktreePath: '', prUrl: 'https://github.com/a/be/pull/7' }, { projectId: 'docs', worktreePath: '' }] };
    expect(cukPrRows(s, state(), { be: state({ repo: 'be', pr: { number: 7, url: 'u', state: 'closed' } }) }, (id) => id.toUpperCase())).toEqual([
      { number: 512, state: 'open', ci: 'success', review: 'none' },
      { number: 7, repo: 'BE', state: 'closed' },
    ]);
  });
});

describe('the people', () => {
  it('are names the board shows, never an id or an address', () => {
    expect(cukMemberNames([...cloudRoster.w!, member('u5', { displayName: 'a@b.com' })])).toEqual(['oleksii', 'olia-dev', 'Іван', 'Іван']);
  });
});

async function say(...list: CukAction[]) {
  actions = list;
  const chat = useCukChat();
  await chat.send('x');
  const lines = () => chat.entries.flatMap((e) => (e.kind === 'result' ? [`${e.level} ${e.text}`] : []));
  const cards = () => chat.entries.flatMap((e) => (e.kind === 'card' ? [e] : []));
  return { chat, lines, cards };
}

describe('the digest of a turn', () => {
  it('reads the findings of the whole selected workspace, the last polled plan and the roster', async () => {
    findingsRead = () => Promise.resolve([finding(1)]);
    lastSubscriptionUsage.value = { fetchedAt: '', providers: [{ provider: 'anthropic', accounts: 1, windows: [{ id: '7d', label: '7 Day', usedPercent: 10 }] }] };
    await say();
    expect(findingScopes).toEqual([['a']]);
    expect(asked!.context.findings!.rows).toEqual([{ kind: 'bug', title: 'Баг 1', project: 'Alpha', date: '2027-01-02' }]);
    expect(asked!.context.plan).toEqual([{ provider: 'anthropic', windows: [{ label: '7 Day', usedPercent: 10 }] }]);
    expect(asked!.context.members).toEqual(['oleksii', 'olia-dev', 'Іван', 'Іван']);
    expect(asked!.context.board.map((b) => b.assignee)).toEqual(['olia-dev', '']);
    expect(JSON.stringify(asked!.context)).not.toMatch(/КОНТЕКСТ|x\.ts|u4/);
  });

  it('asks for every project here when no workspace is selected', async () => {
    Object.assign(local, { selectedWorkspaceId: undefined, selectedProjectId: undefined });
    await say();
    expect(findingScopes).toEqual([undefined]);
    expect(asked!.context).not.toHaveProperty('members');
  });

  it('answers all the same when nothing of it can be read', async () => {
    delete cloudRoster.w;
    findingsRead = () => Promise.reject(new Error('offline'));
    const { lines } = await say();
    for (const key of ['findings', 'plan', 'members']) expect(asked!.context).not.toHaveProperty(key);
    expect(lines()).toEqual([]);
  });
});

describe('an assignee', () => {
  const create = (assignee?: string, project = 'Alpha'): CukAction => ({ kind: 'task.create', project, task: 'Експорт', ...(assignee ? { assignee } : {}) });

  it('named by a first name is on the card in full, and the filed task is theirs', async () => {
    const { chat, lines, cards } = await say(create('Оля'));
    expect(cards()[0]!.action).toMatchObject({ assignee: 'olia-dev' });
    await chat.confirm(cards()[0]!.id);
    expect(filed.map((t) => t.assigneeId)).toEqual(['u1']);
    expect(lines()).toEqual(['info cuk.result.cardCreatedFor {"title":"Експорт","project":"Alpha","assignee":"olia-dev"}']);
  });

  it('not named, or «я», leaves the card the operator’s, as before', async () => {
    const { chat, lines, cards } = await say(create(), create('я'));
    for (const c of cards()) await chat.confirm(c.id);
    expect(filed.map((t) => t.assigneeId)).toEqual(['me', 'me']);
    expect(lines()).toEqual(Array(2).fill('info cuk.result.cardCreated {"title":"Експорт","project":"Alpha"}'));
  });

  it.each(['Марія', 'Іван'])('nobody or several people are called (%s) is refused with the names, and no card appears', async (name) => {
    const { lines, cards } = await say(create(name));
    expect(cards()).toEqual([]);
    expect(filed).toEqual([]);
    expect(lines()).toEqual([`warn cuk.result.assigneeMissing {"assignee":"${name}","project":"Alpha","known":"oleksii, olia-dev, Іван, Іван"}`]);
  });

  it('is looked up among the people of the project’s own workspace, not the selected one’s', async () => {
    cloudRoster.w2 = [member('me', { githubUsername: 'oleksii' }, 'w2'), member('u9', { githubUsername: 'olia-zeta', displayName: 'Оля' }, 'w2')];
    const { chat, cards, lines } = await say(create('Оля', 'Zeta'), create('olia-dev', 'Zeta'));
    expect(cards()).toHaveLength(1);
    expect(lines()[0]).toContain('cuk.result.assigneeMissing');
    await chat.confirm(cards()[0]!.id);
    expect(filed).toMatchObject([{ projectId: 'z', assigneeId: 'u9' }]);
  });

  it('cannot be checked without the roster: refused, and a card already shown waits again', async () => {
    const { chat, lines, cards } = await say(create('Оля'));
    delete roster.w;
    const people = cloudRoster.w!;
    delete cloudRoster.w;
    await chat.confirm(cards()[0]!.id);
    expect([cards()[0]!.state, filed]).toEqual(['pending', []]);
    expect(lines()).toEqual(['error cuk.result.assigneeUnread {"assignee":"olia-dev"}']);
    cloudRoster.w = people;
    await chat.confirm(cards()[0]!.id);
    expect(filed.map((t) => t.assigneeId)).toEqual(['u1']);
  });

  // The launch claims the card for the operator: on somebody else's it fails with the card filed.
  it('of a launch can only be the operator', async () => {
    const start = (assignee: string): CukAction => ({ kind: 'agent.start', project: 'Alpha', task: 'Експорт', assignee });
    const { chat, lines, cards } = await say(start('Оля'), start('oleksii'));
    expect(lines()).toEqual(['warn cuk.result.assigneeLaunch {"assignee":"olia-dev"}']);
    expect(cards()).toHaveLength(1);
    await chat.confirm(cards()[0]!.id);
    expect(filed.map((t) => t.assigneeId)).toEqual(['me']);
    expect(launched).toEqual(['card']);
  });
});
