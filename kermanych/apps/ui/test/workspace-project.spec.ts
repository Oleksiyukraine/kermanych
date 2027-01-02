import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive, ref, type EffectScope } from 'vue';
import { useWorkspaceProject } from '../src/composables/useWorkspaceProject';

type Group = { workspace: { id: string }; projects: { id: string }[] };
const stores = vi.hoisted(() => ({ cloud: {} as Record<string, unknown>, local: {} as Record<string, unknown> }));
vi.mock('../src/stores/projects', () => ({ useProjects: () => stores.cloud }));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => stores.local }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

let cloud: { projectsByWorkspace: Group[]; listRead: boolean; offlineError: string | null };
let local: { selectedProjectId: string | undefined; snapshotReceived: boolean };
let scope: EffectScope;
const ws = ref('w1');
const onSelect = vi.fn();

const open = () => scope.run(() => useWorkspaceProject(() => ws.value, onSelect))!;
const arrive = async (lists: Record<string, string[]>) => {
  cloud.projectsByWorkspace = Object.entries(lists).map(([id, ids]) => ({
    workspace: { id },
    projects: ids.map((p) => ({ id: p })),
  }));
  cloud.listRead = true;
  await nextTick();
};

beforeEach(() => {
  vi.useFakeTimers();
  // A reload: the workspace and the sidebar's project are restored, the cached tree has no projects.
  cloud = reactive({ projectsByWorkspace: [{ workspace: { id: 'w1' }, projects: [] }], listRead: false, offlineError: null });
  local = reactive({ selectedProjectId: 'b', snapshotReceived: true });
  stores.cloud = cloud;
  stores.local = local;
  ws.value = 'w1';
  onSelect.mockReset();
  scope = effectScope();
});
afterEach(() => {
  scope.stop();
  vi.useRealTimers();
});

describe('the project shown', () => {
  it('is the restored sidebar project once the list arrives', async () => {
    const page = open();
    expect(page.selectedId.value).toBe('');
    await arrive({ w1: ['a', 'b'] });
    expect(page.selectedId.value).toBe('b');
    expect(onSelect.mock.calls).toEqual([['b']]);
  });

  it('is the only project when the sidebar holds just the workspace', async () => {
    local.selectedProjectId = undefined;
    const page = open();
    await arrive({ w1: ['a'] });
    expect(page.selectedId.value).toBe('a');
  });

  it('stays the one picked on the page while a refreshed list still has it', async () => {
    const page = open();
    await arrive({ w1: ['a', 'b'] });
    page.select('a');
    await arrive({ w1: ['c', 'b', 'a'] });
    expect(page.selectedId.value).toBe('a');
    await arrive({ w1: ['c', 'b'] });
    expect(page.selectedId.value).toBe('b');
  });

  it('follows a later pick in the sidebar and a change of workspace', async () => {
    const page = open();
    await arrive({ w1: ['a', 'b'], w2: ['x'], w3: [] });
    page.select('a');
    local.selectedProjectId = undefined;
    await nextTick();
    expect(page.selectedId.value).toBe('a');
    local.selectedProjectId = 'b';
    await nextTick();
    expect(page.selectedId.value).toBe('b');
    ws.value = 'w2';
    await nextTick();
    expect(page.selectedId.value).toBe('x');
    ws.value = 'w3';
    await nextTick();
    expect(page.selectedId.value).toBe('');
  });
});

describe('the phase', () => {
  it('is never ready before the list arrives', async () => {
    const page = open();
    expect(page.phase.value).toBe('blank');
    vi.advanceTimersByTime(10_000);
    expect(page.phase.value).toBe('skeleton');
    await arrive({ w1: [] });
    expect(page.phase.value).toBe('ready');
    expect(page.listError.value).toBe('');
  });

  it('waits for the local rows, which say whether the project is bound', async () => {
    local.snapshotReceived = false;
    const page = open();
    await arrive({ w1: ['b'] });
    expect(page.phase.value).toBe('blank');
    local.snapshotReceived = true;
    expect(page.phase.value).toBe('ready');
  });

  it('ends with the error of a failed read until a later read succeeds', async () => {
    const page = open();
    cloud.offlineError = 'TypeError: Failed to fetch';
    expect(page.phase.value).toBe('ready');
    expect(page.listError.value).toBe('errors.cloud_unreachable');
    await arrive({ w1: ['b'] });
    expect(page.listError.value).toBe('');
    expect(page.selectedId.value).toBe('b');
  });
});
