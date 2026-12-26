import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { Advice, ServerEvent } from '@kermanych/core';
import { useAdvice } from '../src/stores/advice';

// «Поради» in the window (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): a toast for every old
// card at start, or two for one card, is what a consumer would notice going wrong.
const auth = reactive<{ user: { id: string } | null }>({ user: { id: 'u1' } });
vi.mock('../src/stores/auth', () => ({ useAuth: () => auth }));
let emit: (e: ServerEvent) => void = () => undefined;
vi.mock('../src/stores/orchestrator', () => ({
  useOrchestrator: () => ({ onServerEvent: (fn: (e: ServerEvent) => void) => ((emit = fn), () => undefined) }),
}));
const read = vi.fn<() => Promise<{ advice: Advice[] }>>();
const seen = vi.fn<(ids: readonly string[]) => Promise<{ ok: true }>>();
const dismissed = vi.fn<(id: string) => Promise<{ ok: true }>>();
vi.mock('../src/lib/api', () => ({
  api: { advice: () => read(), markAdviceSeen: (ids: readonly string[]) => seen(ids), dismissAdvice: (id: string) => dismissed(id) },
}));
const track = vi.fn();
vi.mock('../src/lib/telemetry', () => ({ track: (...a: unknown[]) => track(...a) }));

const card = (id: string, at: string, over: Partial<Advice> = {}): Advice =>
  ({ id, kind: 'setup', code: 'setup', projectId: 'p1', params: { done: 1, total: 2, missing: ['mcp'] }, at, seen: false, ...over }) as Advice;
const settle = () => new Promise((r) => setTimeout(r, 0));
const update = (...advice: Advice[]) => emit({ type: 'advice_update', advice });

describe('the advice store', () => {
  const heard: string[] = [];
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    heard.length = 0;
    read.mockResolvedValue({ advice: [card('a1', '2026-12-25T10:00:00Z')] });
  });

  async function started() {
    const store = useAdvice();
    store.onAdvice((a) => heard.push(a.id));
    store.start();
    await settle();
    return store;
  }

  it('announces what is raised while it runs, not what the first read brings', async () => {
    await started();
    expect(heard).toEqual([]);
    const a1 = card('a1', '2026-12-25T10:00:00Z');
    update(card('a2', '2026-12-26T10:00:00Z'), a1);
    expect(heard).toEqual(['a2']);
    // New numbers or a seen mark are no news; the same card raised again is.
    update(card('a2', '2026-12-26T10:00:00Z', { seen: true }), a1);
    expect(heard).toEqual(['a2']);
    update(card('a2', '2027-01-02T10:00:00Z'), a1);
    expect(heard).toEqual(['a2', 'a2']);
  });

  it('a list pushed during a read wins over the read', async () => {
    const { promise, resolve } = Promise.withResolvers<{ advice: Advice[] }>();
    const store = await started();
    read.mockReturnValue(promise);
    const loading = store.load();
    update();
    resolve({ advice: [card('a1', '2026-12-25T10:00:00Z')] });
    await loading;
    expect(store.list).toEqual([]);
  });

  it('a refused mark leaves the card new; a refused answer leaves it in the feed', async () => {
    const store = await started();
    seen.mockRejectedValue(new Error('offline'));
    await expect(store.markSeen(['a1'])).rejects.toThrow('offline');
    expect(store.list![0]!.seen).toBe(false);
    dismissed.mockRejectedValueOnce(new Error('offline'));
    await expect(store.dismiss(store.list![0]!)).rejects.toThrow('offline');
    expect(store.list).toHaveLength(1);
    expect(track).not.toHaveBeenCalled();
    dismissed.mockResolvedValue({ ok: true });
    await store.dismiss(store.list![0]!);
    expect(store.list).toEqual([]);
    expect(track).toHaveBeenCalledWith('advice_action', { kind: 'setup', code: 'setup', action: 'dismiss' });
  });
});
