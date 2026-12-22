// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, reactive, ref } from 'vue';
import type { PreviewInfo, PreviewState, Session } from '@kermanych/core';
import { useSessionPreview } from '../src/composables/useSessionPreview';

// The preview row of a finished session (useSessionPreview): the api refuses to read the config of
// a session without a worktree, so the row must not ask — a merge used to end in a 400.
const store = reactive({
  previews: {} as Record<string, PreviewState | null>,
  projects: [],
  sessions: [],
  notify: vi.fn(),
  previewInfo: vi.fn(async (): Promise<PreviewInfo> => ({ state: null, config: { kind: 'missing' } })),
});
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => store }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k, te: () => false }) }));

function agent(over: Partial<Session> = {}): Session {
  return { id: 's1', kind: 'agent', status: 'thinking', worktree: true, worktreePath: '/w/s1', projectId: 'p1', ...over } as Session;
}

async function settle(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

beforeEach(() => {
  setActivePinia(createPinia());
  store.previews = {};
  store.previewInfo.mockClear();
});

describe('useSessionPreview: a finished session', () => {
  it('does not read the config when the session is merged', async () => {
    const session = ref(agent());
    const scope = effectScope();
    const preview = scope.run(() => useSessionPreview(() => session.value))!;
    await settle();
    expect(store.previewInfo).toHaveBeenCalledTimes(1);
    expect(preview.status.value?.key).toBe('missing');

    // The merge: the turn ends, the worktree is removed and the preview stops, in one update.
    session.value = agent({ status: 'merged', worktreePath: '' });
    store.previews = { s1: { phase: 'stopped' } as PreviewState };
    await settle();

    expect(store.previewInfo).toHaveBeenCalledTimes(1);
    expect(preview.status.value).toEqual({ key: 'finished', params: {}, tone: 'idle' });
    expect(preview.configError.value).toBeNull();
    expect(preview.configOk.value).toBe(false);
    expect(preview.configPhase.value).not.toBe('skeleton');
    scope.stop();
  });

  it('does not read the config of a session opened after it finished', async () => {
    const session = ref(agent({ status: 'merged', worktreePath: '' }));
    const scope = effectScope();
    const preview = scope.run(() => useSessionPreview(() => session.value))!;
    await settle();
    expect(store.previewInfo).not.toHaveBeenCalled();
    expect(preview.status.value?.key).toBe('finished');
    scope.stop();
  });

  it('still reads it for a session working in the project folder', async () => {
    const session = ref(agent({ worktree: false, worktreePath: '' }));
    const scope = effectScope();
    scope.run(() => useSessionPreview(() => session.value));
    await settle();
    expect(store.previewInfo).toHaveBeenCalledTimes(1);
    scope.stop();
  });
});
