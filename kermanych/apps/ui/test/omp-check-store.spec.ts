// @vitest-environment happy-dom
// The model catalog follows omp's state (docs/specs/2026-12-24-empty-model-picker.md): a window
// opened while omp was signed out gets its models once a check finds omp working.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ModelOption } from '@kermanych/core';
import { useOmpCheck } from '../src/stores/omp-check';
import { useOrchestrator } from '../src/stores/orchestrator';

const models = vi.fn<() => Promise<ModelOption[]>>();
const checkAccountRuntime = vi.fn<() => Promise<{ ok: boolean; code?: string; reason?: string }>>();
vi.mock('../src/lib/api', () => ({
  api: { models: () => models(), checkAccountRuntime: () => checkAccountRuntime() },
}));
vi.mock('../src/lib/socket', () => ({ connectSocket: () => ({}) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'me' }, ready: Promise.resolve() }) }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

const OPUS: ModelOption = { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'anthropic', efforts: ['high'] };

describe('omp check and the model catalog', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    models.mockReset();
    checkAccountRuntime.mockReset();
  });

  it('reads the models after `omp login`, without a restart', async () => {
    const store = useOrchestrator();
    const omp = useOmpCheck();
    models.mockResolvedValue([]);
    await store.loadModels();
    checkAccountRuntime.mockResolvedValue({ ok: false, code: 'omp_not_authenticated' });
    await omp.recheck();
    expect(omp.code).toBe('omp_not_authenticated');
    expect(store.models).toEqual([]);

    models.mockResolvedValue([OPUS]);
    checkAccountRuntime.mockResolvedValue({ ok: true });
    await omp.recheck();
    expect(omp.code).toBeUndefined();
    expect(store.models).toEqual([OPUS]);
  });

  it('stops advising a sign-in once omp answers in a format it cannot read', async () => {
    const omp = useOmpCheck();
    checkAccountRuntime.mockResolvedValue({ ok: false, code: 'omp_not_authenticated' });
    await omp.recheck();
    checkAccountRuntime.mockResolvedValue({ ok: false, code: 'omp_catalog_unreadable', reason: 'run `omp update`' });
    await omp.recheck();
    expect(omp.code).toBeUndefined();
    expect(omp.blocked).toBe(false);
  });

  it('recovers from a catalog read that failed at start', async () => {
    const store = useOrchestrator();
    models.mockRejectedValueOnce(new Error('api is starting'));
    await store.loadModels();
    expect(store.modelsLoading).toBe(false);

    models.mockResolvedValue([OPUS]);
    checkAccountRuntime.mockResolvedValue({ ok: true });
    await useOmpCheck().recheck();
    expect(store.models).toEqual([OPUS]);
  });

  it('asks once for callers that overlap, and never again once it has models', async () => {
    const store = useOrchestrator();
    models.mockResolvedValue([OPUS]);
    await Promise.all([store.loadModels(), store.loadModels()]);
    await store.loadModels();
    expect(models).toHaveBeenCalledTimes(1);
  });
});
