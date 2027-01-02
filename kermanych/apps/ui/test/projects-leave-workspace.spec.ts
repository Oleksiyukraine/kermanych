import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useProjects } from '../src/stores/projects';

// docs/specs/2027-01-02-workspace-leave-invite-limit.md: after the exit the list is the cloud's again.
const cloud = vi.hoisted(() => ({ listProjects: vi.fn(), listWorkspaces: vi.fn(), listMembers: vi.fn(), leaveWorkspace: vi.fn() }));
const orch = vi.hoisted(() => ({
  selectedWorkspaceId: 'w2' as string | undefined,
  projectWorkspace: {},
  setProjectWorkspaces: vi.fn(),
  selectWorkspace: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('@kermanych/cloud', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...cloud }));
vi.mock('../src/stores/auth', () => ({
  useAuth: () => ({ user: { id: 'me' }, ready: Promise.resolve(), client: {} }),
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => orch }));
vi.mock('../src/lib/api', () => ({ api: { syncProjects: vi.fn(async () => undefined) } }));
vi.mock('../src/boot/i18n', () => ({
  globalTr: { t: (k: string, p?: { error?: string }) => (p?.error ? `${k}: ${p.error}` : k), te: () => false },
}));

const mine = { id: 'w1', name: 'Mine', ownerId: 'me' };
const theirs = { id: 'w2', name: 'Theirs', ownerId: 'boss' };

describe('projects.leaveWorkspace', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
    cloud.listWorkspaces.mockResolvedValueOnce([mine, theirs]);
    cloud.listProjects.mockResolvedValueOnce([{ id: 'p1', workspaceId: 'w1' }, { id: 'p2', workspaceId: 'w2' }]);
    cloud.listMembers.mockResolvedValue([{ userId: 'me', role: 'developer' }]);
  });

  async function loaded() {
    const projects = useProjects();
    await projects.load();
    await projects.loadMembers('w2');
    return projects;
  }

  it('drops the workspace, its projects, its roster and the selection', async () => {
    const projects = await loaded();
    cloud.listWorkspaces.mockResolvedValueOnce([mine]);
    cloud.listProjects.mockResolvedValueOnce([{ id: 'p1', workspaceId: 'w1' }]);
    await projects.leaveWorkspace('w2');
    expect(projects.workspaces).toEqual([mine]);
    expect(projects.projects.map((p) => p.id)).toEqual(['p1']);
    expect(projects.members).toEqual({});
    expect(orch.selectWorkspace).toHaveBeenCalledWith();
  });

  it('says the exit landed when the list cannot be read after it', async () => {
    const projects = await loaded();
    cloud.listWorkspaces.mockRejectedValueOnce(new Error('Failed to fetch'));
    cloud.listProjects.mockResolvedValueOnce([]);
    await expect(projects.leaveWorkspace('w2')).rejects.toThrow('errors.workspace_left_not_reread: Failed to fetch');
  });

  it('changes nothing when the cloud refuses', async () => {
    const projects = await loaded();
    cloud.leaveWorkspace.mockRejectedValueOnce(new Error('the cloud refused to leave the workspace'));
    await expect(projects.leaveWorkspace('w2')).rejects.toThrow('refused to leave');
    expect(projects.workspaces).toHaveLength(2);
    expect(cloud.listWorkspaces).toHaveBeenCalledTimes(1);
  });
});
