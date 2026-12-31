import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { DocSearchRefresh, ManagementChatAsk } from '@kermanych/core';

// The documentation block of a question in «Проєктна документація»: what the search found, and what
// the api said about the index (docs/specs/2026-12-31-docs-index-on-demand-refresh.md, decision 4).
const h = vi.hoisted(() => ({
  managementChat: vi.fn(),
  refreshDocs: vi.fn(),
  getDocIndexState: vi.fn(),
  searchProjectDocs: vi.fn(),
  project: { id: 'p1', name: 'Alpha', localRepoPath: '/repo' },
}));

vi.mock('@kermanych/cloud', async (original) => ({
  ...(await original<object>()),
  getDocIndexState: h.getDocIndexState,
  searchProjectDocs: h.searchProjectDocs,
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/lib/telemetry', () => ({ trackFeature: () => undefined }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: true }));
vi.mock('../src/lib/api', () => ({ api: { managementChat: h.managementChat, refreshDocs: h.refreshDocs } }));
vi.mock('../src/stores/orchestrator', () => ({
  useOrchestrator: () => ({ selectedWorkspaceId: 'w1', projects: [h.project], notify: vi.fn() }),
}));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: [h.project],
    members: { w1: [] },
    workspaceById: new Map([['w1', { id: 'w1', name: 'Acme' }]]),
    canManageWorkspace: () => true,
  }),
}));
vi.mock('../src/stores/board', () => ({ useBoard: () => ({ loaded: true, tasks: [] }) }));
vi.mock('../src/stores/home-todo', () => ({ useHomeTodo: () => ({ listFor: () => [] }) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u' }, client: {} }) }));
const tracker = { integration: null, integrations: [], activeId: null, tokenPresent: false, issues: [] };
vi.mock('../src/stores/jira', () => ({ useJira: () => tracker }));
vi.mock('../src/stores/plane', () => ({ usePlane: () => tracker }));
vi.mock('../src/stores/risks', () => ({ useRisks: () => ({ byWorkspace: { w1: [] } }) }));
vi.mock('../src/stores/release-notes', () => ({ useReleaseNotes: () => ({ byWorkspace: { w1: [] }, load: vi.fn() }) }));
vi.mock('../src/stores/project-docs', () => ({ useProjectDocs: () => ({ activeProjectId: 'p1' }) }));

import { useManagementChat } from '../src/stores/management-chat';

const fragment = { folder: 'docs', path: 'a.md', headingPath: '# A', startLine: 1, endLine: 2, content: 'x' };

async function docsOf(files: number, refresh: DocSearchRefresh | Error) {
  h.getDocIndexState.mockResolvedValue({ fileCount: files });
  if (refresh instanceof Error) h.refreshDocs.mockRejectedValue(refresh);
  else h.refreshDocs.mockResolvedValue(refresh);
  await useManagementChat().send('як?', 'management-docs');
  return (h.managementChat.mock.calls[0]![0] as ManagementChatAsk).context.docs;
}

beforeEach(() => {
  setActivePinia(createPinia());
  for (const f of [h.managementChat, h.refreshDocs, h.getDocIndexState, h.searchProjectDocs]) f.mockReset();
  h.managementChat.mockResolvedValue({ text: 'A', actions: [], rejected: [], notices: [], trackerChanges: [], ms: 1 });
  h.searchProjectDocs.mockResolvedValue({ status: 'ok', fragments: [fragment] });
  h.project.localRepoPath = '/repo';
});

const found = { status: 'ok', projectName: 'Alpha', fragments: [fragment] };

describe('the documentation block of a question', () => {
  it('no index: says that the first one is being built', async () => {
    expect(await docsOf(0, { indexed: false, behind: 9, updating: true })).toEqual({ status: 'indexing', projectName: 'Alpha', fragments: [] });
    expect(h.searchProjectDocs).not.toHaveBeenCalled();
  });

  it('no index, and the first run has already written a part of it: still «being built»', async () => {
    expect(await docsOf(2, { indexed: false, behind: 9, updating: true })).toMatchObject({ status: 'indexing', fragments: [] });
  });

  it('no index and nothing started (another branch, no documents): not indexed', async () => {
    expect(await docsOf(0, { indexed: false, behind: 0, updating: false })).toMatchObject({ status: 'not-indexed' });
    h.managementChat.mockClear();
    const hold = { kind: 'branch', branch: 'x', base: 'dev' } as const;
    expect(await docsOf(0, { indexed: false, behind: 9, updating: false, hold })).toMatchObject({ status: 'not-indexed' });
  });

  it('behind: answers from the index and names the lag', async () => {
    expect(await docsOf(5, { indexed: true, behind: 3, updating: true })).toEqual({ ...found, behind: { files: 3, updating: true } });
  });

  it('current: no word about the index', async () => {
    expect(await docsOf(5, { indexed: true, behind: 0, updating: false })).toEqual(found);
  });

  it('a checkout that must not write the index: its difference is not called a lag', async () => {
    const hold = { kind: 'behind', base: 'dev', commits: 2 } as const;
    expect(await docsOf(5, { indexed: true, behind: 3, updating: false, hold })).toEqual(found);
  });

  it('answers as before when the api could not compare, or the project is not bound here', async () => {
    expect(await docsOf(5, new Error('api'))).toEqual(found);
    h.managementChat.mockClear();
    h.refreshDocs.mockClear();
    h.project.localRepoPath = '';
    expect(await docsOf(0, { indexed: false, behind: 9, updating: true })).toMatchObject({ status: 'not-indexed' });
    expect(h.refreshDocs).not.toHaveBeenCalled();
  });
});
