// @vitest-environment happy-dom
// docs/specs/2027-01-02-isolate-account-data-on-switch.md: what one account read from the cloud leaves
// the window with it, and work it left behind neither lands in the next account's stores nor acts for it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia';

// Every cloud and api call answers with a promise the case settles, in the order the calls were made.
const h = vi.hoisted(() => {
  type Call = { name: string; args: unknown[]; resolve: (v: unknown) => void; reject: (e: unknown) => void };
  const calls: Call[] = [];
  const unsubscribe = { count: 0 };
  const surface = (real: Record<string, unknown>) =>
    new Proxy(real, {
      get(target, name: string) {
        if (/^(list|get|create|patch|delete|open|request|decide|share|revoke|nailGame|submitNail)/.test(name)) {
          return (...args: unknown[]) =>
            new Promise((resolve, reject) => void calls.push({ name, args, resolve, reject }));
        }
        if (/^subscribe/.test(name)) return () => () => void unsubscribe.count++;
        return target[name];
      },
      has: () => true,
    });
  return { calls, unsubscribe, surface };
});
const api = vi.hoisted(() => ({
  syncProjects: vi.fn(async () => undefined),
  generateReleaseNotes: vi.fn(),
  jiraTokenStatus: vi.fn(async () => ({ present: true, email: 'a@x' })),
  planeTokenStatus: vi.fn(async () => ({ present: true, displayName: 'A' })),
  linearTokenStatus: vi.fn(async () => ({ present: true })),
  jiraSync: vi.fn(async () => ({})),
  planeSync: vi.fn(async () => ({})),
  linearSync: vi.fn(async () => ({})),
  slackAccount: vi.fn(async () => ({ connected: true, name: 'A' })),
  slackAccountAuthorize: vi.fn(async () => ({ url: 'https://slack' })),
  slackAccountComplete: vi.fn(async () => ({ connected: true })),
}));
const orch = vi.hoisted(() => ({
  selectedWorkspaceId: 'w1' as string | undefined,
  projectWorkspace: {},
  setProjectWorkspaces: vi.fn(),
  selectWorkspace: vi.fn(),
  notify: vi.fn(),
  models: [],
  loadModels: async () => undefined,
}));

vi.mock('@kermanych/cloud', async (importOriginal) => h.surface({ ...(await importOriginal<Record<string, unknown>>()) }));
vi.mock('../src/lib/api', () => ({ api, ApiError: class extends Error {} }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: false }));
vi.mock('../src/lib/telemetry', () => ({ trackFeature: () => undefined }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => orch }));
vi.mock('../src/stores/auth', async () => {
  const { reactive } = await import('vue');
  const auth = reactive({ user: null, client: {}, ready: Promise.resolve() });
  return { useAuth: () => auth };
});

import { useAuth } from '../src/stores/auth';
import { useJira } from '../src/stores/jira';
import { useLinear } from '../src/stores/linear';
import { useNailGame } from '../src/stores/nail-game';
import { usePasswords } from '../src/stores/passwords';
import { usePlane } from '../src/stores/plane';
import { useProjectDocs } from '../src/stores/project-docs';
import { useProjects } from '../src/stores/projects';
import { useReleaseNotes } from '../src/stores/release-notes';
import { useReleaseSlack } from '../src/stores/release-slack';
import { useRisks } from '../src/stores/risks';

const auth = useAuth() as unknown as { user: { id: string } | null };
const signIn = (id: string) => void (auth.user = { id });
const signOut = () => void (auth.user = null);

/** The unanswered call of that name, once it is made. */
async function call(name: string) {
  await vi.waitFor(() => expect(h.calls.some((c) => c.name === name)).toBe(true));
  return h.calls.splice(h.calls.findIndex((c) => c.name === name), 1)[0]!;
}
const answer = async (name: string, value: unknown) => (await call(name)).resolve(value);
const flush = () => new Promise((r) => setTimeout(r));

// The stores of a finished case would go on following `auth.user`.
afterEach(() => disposePinia(getActivePinia()!));
beforeEach(() => {
  signIn('a');
  localStorage.clear();
  setActivePinia(createPinia());
  h.calls.length = 0;
  h.unsubscribe.count = 0;
  orch.selectedWorkspaceId = 'w1';
  vi.clearAllMocks();
});

const wsA = { id: 'w1', name: 'Воркспейс A', ownerId: 'a' };
const wsB = { id: 'w9', name: 'Воркспейс B', ownerId: 'b' };

describe('projects', () => {
  async function loaded() {
    const projects = useProjects();
    const load = projects.load();
    await answer('listWorkspaces', [wsA]);
    await answer('listProjects', [{ id: 'p1', name: 'A', workspaceId: 'w1' }]);
    await load;
    const members = projects.loadMembers('w1');
    await answer('listMembers', [{ userId: 'a', role: 'owner' }]);
    await members;
    expect([projects.loadSettled, projects.listRead, projects.workspaces.length]).toEqual([true, true, 1]);
    return projects;
  }
  const state = (p: ReturnType<typeof useProjects>) => ({
    workspaces: p.workspaces, projects: p.projects, members: p.members, loading: p.loading, loadSettled: p.loadSettled, listRead: p.listRead, offlineError: p.offlineError,
  });
  const initial = { workspaces: [], projects: [], members: {}, loading: false, loadSettled: false, listRead: false, offlineError: null };

  it('starts over for another account, so the sidebar shows a skeleton', async () => {
    const projects = await loaded();
    signOut();
    expect(state(projects)).toEqual(initial);
    expect(orch.setProjectWorkspaces).toHaveBeenLastCalledWith({});
    signIn('b');
    expect(state(projects)).toEqual(initial);
    expect(projects.roleSettled('w1')).toBe(false);
  });

  it('shows the same user its cached tree again after a sign-out', async () => {
    const projects = await loaded();
    signOut();
    signIn('a');
    expect(projects.workspaces).toEqual([wsA]);
    expect(projects.loadSettled).toBe(false);
  });

  it('drops a read the previous account started, and prunes no local project by it', async () => {
    const projects = useProjects();
    const loadA = projects.load();
    const [wsRead, listRead] = [await call('listWorkspaces'), await call('listProjects')];
    signOut();
    signIn('b');
    const loadB = projects.load();
    wsRead.resolve([wsA]);
    listRead.resolve([{ id: 'p1', name: 'A', workspaceId: 'w1' }]);
    await loadA;
    expect(state(projects)).toEqual({ ...initial, loading: true });
    expect(api.syncProjects).not.toHaveBeenCalled();

    await answer('listWorkspaces', [wsB]);
    await answer('listProjects', []);
    await loadB;
    expect(projects.workspaces).toEqual([wsB]);
    // The machine still had A's workspace selected, which B cannot see.
    expect(orch.selectWorkspace).toHaveBeenCalledWith();
  });

  it('drops a failed read and a roster of the previous account too', async () => {
    const projects = useProjects();
    const load = projects.load();
    const members = projects.loadMembers('w1');
    const read = await call('listWorkspaces');
    signOut();
    signIn('b');
    read.reject(new Error('401'));
    await load;
    await answer('listMembers', [{ userId: 'a', role: 'owner' }]);
    await members;
    expect(state(projects)).toEqual(initial);
  });

  it('reads the list itself when the account changes with no sign-out between', async () => {
    const projects = await loaded();
    signIn('b');
    expect(projects.workspaces).toEqual([]);
    await answer('listWorkspaces', [wsB]);
    await answer('listProjects', []);
    await vi.waitFor(() => expect(projects.loadSettled).toBe(true));
    expect(projects.workspaces).toEqual([wsB]);
  });

  it('keeps everything, a read in flight included, when the same user gets a fresh token', async () => {
    const projects = await loaded();
    const load = projects.load();
    signIn('a');
    expect(projects.workspaces).toEqual([wsA]);
    await answer('listWorkspaces', [wsA, { ...wsA, id: 'w2' }]);
    await answer('listProjects', []);
    await load;
    expect(projects.workspaces).toHaveLength(2);
  });
});

describe('release notes', () => {
  const ask = {
    workspaceId: 'w1', workspaceName: 'Acme', sources: [{ projectId: 'p1', projectName: 'Web', branch: 'main' }],
    rangeFrom: '2026-08-01', rangeTo: '2026-08-31', groupBy: 'topic' as const,
  };
  const doc = { title: 'Реліз', markdown: '#', commitCount: 1 };

  it.each([
    ['answers', (r: PromiseWithResolvers<unknown>) => r.resolve(doc)],
    ['fails', (r: PromiseWithResolvers<unknown>) => r.reject(new Error('boom'))],
  ])('a generation the previous account started writes nothing and tells nobody when it %s', async (_how, settle) => {
    const store = useReleaseNotes();
    const gate = Promise.withResolvers<unknown>();
    api.generateReleaseNotes.mockReturnValue(gate.promise);
    const run = store.generate(ask);
    expect(store.jobs).toHaveLength(1);
    signOut();
    expect(store.jobs).toEqual([]);
    signIn('b');
    settle(gate);
    await run;
    expect(h.calls.map((c) => c.name)).not.toContain('createWorkspaceReleaseNote');
    expect(orch.notify).not.toHaveBeenCalled();
    expect([store.jobs, store.byWorkspace]).toEqual([[], {}]);
  });

  it('a note already on its way to the cloud stays out of the next account’s list', async () => {
    const store = useReleaseNotes();
    api.generateReleaseNotes.mockResolvedValue(doc);
    const run = store.generate(ask);
    const create = await call('createWorkspaceReleaseNote');
    signOut();
    signIn('b');
    create.resolve({ id: 'n1', createdAt: '2026-09-01' });
    await run;
    expect(store.byWorkspace).toEqual({});
    expect(orch.notify).not.toHaveBeenCalled();
  });

  it('a fresh token of the same user does not interrupt a generation', async () => {
    const store = useReleaseNotes();
    const gate = Promise.withResolvers<unknown>();
    api.generateReleaseNotes.mockReturnValue(gate.promise);
    const run = store.generate(ask);
    signIn('a');
    expect(store.jobs).toHaveLength(1);
    gate.resolve(doc);
    await answer('createWorkspaceReleaseNote', { id: 'n1', createdAt: '2026-09-01' });
    await run;
    expect(store.byWorkspace.w1).toHaveLength(1);
    expect(orch.notify).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  {
    name: 'jira', make: useJira, sync: api.jiraSync, children: 'listJiraIssueChildren', issues: 'listJiraIssues', columns: 'listJiraColumns',
    connect: () => answer('listJiraIntegrations', [{ id: 'i1', siteUrl: 's' }]),
  },
  {
    name: 'plane', make: usePlane, sync: api.planeSync, children: 'listPlaneIssueChildren', issues: 'listPlaneIssues', columns: 'listPlaneColumns',
    connect: () => answer('listPlaneIntegrations', [{ id: 'i1', siteUrl: 's', workspaceSlug: 'x' }]),
  },
  {
    name: 'linear', make: useLinear, sync: api.linearSync, children: 'listLinearIssueChildren', issues: 'listLinearIssues', columns: 'listLinearColumns',
    connect: () => answer('getLinearIntegration', { id: 'i1', orgUrlKey: 'o' }),
  },
])('the $name board', ({ make, sync, connect, issues, columns, children }) => {
  const empty = { integration: undefined, columns: [], issues: [], children: {}, tokenPresent: false, loading: false };
  const shown = (s: ReturnType<typeof make>) => ({
    integration: s.integration, columns: s.columns, issues: s.issues, children: s.children, tokenPresent: s.tokenPresent, loading: s.loading,
  });

  it('is forgotten with its account, feed and comments included', async () => {
    const store = make();
    const open = store.open('w1');
    await connect();
    await answer(columns, [{ name: 'To Do' }]);
    await answer(issues, [{ issueId: '1', integrationId: 'i1' }]);
    await open;
    expect(store.issues).toHaveLength(1);
    const comments = store.loadChildren('1');
    signOut();
    expect(shown(store)).toEqual(empty);
    expect(h.unsubscribe.count).toBe(1);
    signIn('b');
    await answer(children, { comments: ['A'] });
    await comments;
    expect(shown(store)).toEqual(empty);
  });

  it('starts no feed when the account left while the board was read', async () => {
    const store = make();
    const open = store.open('w1');
    await connect();
    const read = await call(issues);
    signOut();
    signIn('b');
    await answer(columns, [{ name: 'To Do' }]);
    read.resolve([{ issueId: '1', integrationId: 'i1' }]);
    await open;
    await flush();
    expect(shown(store)).toEqual(empty);
    expect(sync).not.toHaveBeenCalled();
  });

  it('is asked again for the same workspace, not answered by the previous account’s probe', async () => {
    const store = make();
    void store.probe('w1');
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    const before = h.calls.splice(0)[0]!;
    signOut();
    signIn('b');
    const probe = store.probe('w1');
    before.resolve([{ id: 'i1', siteUrl: 's' }]);
    await flush();
    expect(store.integration).toBeUndefined();
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    h.calls.splice(0)[0]!.resolve(before.name.startsWith('list') ? [] : undefined);
    await probe;
    expect(store.integration).toBeNull();
  });
});

describe('the other workspace screens', () => {
  it('the risk register', async () => {
    const risks = useRisks();
    const load = risks.load('w1');
    await answer('listWorkspaceRisks', [{ id: 'r1' }]);
    await load;
    expect(risks.byWorkspace.w1).toHaveLength(1);
    const again = risks.load('w1');
    const events = risks.loadEvents('r1');
    const [read, trail] = [await call('listWorkspaceRisks'), await call('listRiskEvents')];
    signOut();
    signIn('b');
    read.resolve([{ id: 'r1' }]);
    trail.resolve([{ id: 'e1' }]);
    await Promise.all([again, events]);
    expect([risks.byWorkspace, risks.eventsByRisk, risks.loading]).toEqual([{}, {}, false]);
  });

  it('the password vault', async () => {
    const vault = usePasswords();
    const load = vault.load('w1');
    await answer('listWorkspacePasswords', [{ id: 'x', title: 'Прод' }]);
    await answer('listPasswordAccess', []);
    await answer('listPasswordHolders', [{ passwordId: 'x' }]);
    await load;
    const again = vault.load('w1');
    const reads = [await call('listWorkspacePasswords'), await call('listPasswordAccess'), await call('listPasswordHolders')];
    signOut();
    expect([vault.byWorkspace, vault.accessByWorkspace, vault.holdersByWorkspace]).toEqual([{}, {}, {}]);
    signIn('b');
    for (const r of reads) r.resolve([{ id: 'x', title: 'Прод' }]);
    await again;
    expect([vault.byWorkspace, vault.holdersByWorkspace, vault.loading]).toEqual([{}, {}, false]);
  });

  it('the documentation links, which the next account reads for itself', async () => {
    const docs = useProjectDocs();
    docs.setWorkspace('w1');
    await answer('listWorkspaceDocLinks', [{ id: 'l1' }]);
    await vi.waitFor(() => expect(docs.links).toHaveLength(1));
    void docs.loadLinks('w1');
    const late = await call('listWorkspaceDocLinks');
    signOut();
    expect([docs.links, docs.linksLoadedFor]).toEqual([[], '']);
    signIn('b');
    docs.setWorkspace('w1');
    late.resolve([{ id: 'l1' }]);
    await flush();
    expect([docs.links, docs.linksLoadedFor]).toEqual([[], '']);
    await answer('listWorkspaceDocLinks', []);
    await vi.waitFor(() => expect(docs.linksLoadedFor).toBe('w1'));
  });

  it('the release-notes Slack channel, and a Slack sign-in the next account must not receive', async () => {
    const back = Promise.withResolvers<{ code: string }>();
    vi.stubGlobal('kermanych', { startOAuth: () => back.promise });
    try {
      const slack = useReleaseSlack();
      const load = slack.load('w1');
      await answer('getReleaseNotesSlack', { channelName: 'releases' });
      await load;
      expect(slack.accounts.w1?.connected).toBe(true);
      const connect = slack.connect('w1');
      await vi.waitFor(() => expect(api.slackAccountAuthorize).toHaveBeenCalled());
      signOut();
      signIn('b');
      expect([slack.settings, slack.accounts]).toEqual([{}, {}]);
      back.resolve({ code: 'c' });
      await expect(connect).rejects.toThrow('common.notify.signInFirst');
      expect(api.slackAccountComplete).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the break game’s leaderboard, and a round the next account did not play', async () => {
    const game = useNailGame();
    const submit = game.submit(50);
    const board = await call('nailGameLeaderboard');
    signOut();
    signIn('b');
    board.resolve([{ userId: 'a', bestScore: 10 }]);
    await expect(submit).resolves.toEqual({ score: 50, record: false, place: null, players: null });
    expect(h.calls.map((c) => c.name)).not.toContain('submitNailGameScore');
    expect(game.board).toBeUndefined();
  });
});
