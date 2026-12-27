import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { useDocReindex } from '../src/composables/useDocReindex';

// A full reindex runs for tens of seconds, so the operator often looks at another project when it
// ends. Its result must show under its own project only, and still be there on the way back.
type Reply = { indexedFiles: number; chunkCount: number; failed: { folder: string; path: string; error: string }[] };
const replies = new Map<string, PromiseWithResolvers<Reply>>();
vi.mock('../src/lib/api', () => ({
  api: {
    reindexDocs: (id: string) => {
      const reply = Promise.withResolvers<Reply>();
      replies.set(id, reply);
      return reply.promise;
    },
  },
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: vi.fn() }) }));

const t = (key: string, named?: Record<string, unknown>) => `${key} ${JSON.stringify(named ?? {})}`;
const done = (files: number): Reply => ({ indexedFiles: files, chunkCount: files, failed: [] });

describe('useDocReindex', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    replies.clear();
  });

  it('shows the result to an operator who stayed on the project', async () => {
    const { run, busy, result } = useDocReindex(ref('a'), t, async () => {});
    const running = run();
    expect(busy.value).toBe(true);
    replies.get('a')!.resolve(done(3));
    await running;
    expect(busy.value).toBe(false);
    expect(result.value).toMatchObject({ level: 'ok', text: expect.stringContaining('"files":3') });
  });

  it('keeps a result that came after a switch for its own project', async () => {
    const selected = ref('a');
    const { run, busy, result } = useDocReindex(selected, t, async () => {});
    const running = run();
    selected.value = 'b';
    await nextTick();
    expect(busy.value).toBe(false);

    replies.get('a')!.reject(new Error('cloud is down'));
    await running;
    expect(result.value).toBeUndefined();

    selected.value = 'a';
    await nextTick();
    expect(result.value).toMatchObject({ level: 'error', text: expect.stringContaining('cloud is down') });
  });

  it('drops a result already seen once the operator leaves the project', async () => {
    const selected = ref('a');
    const { run, result } = useDocReindex(selected, t, async () => {});
    const running = run();
    replies.get('a')!.resolve(done(1));
    await running;
    selected.value = 'b';
    await nextTick();
    selected.value = 'a';
    await nextTick();
    expect(result.value).toBeUndefined();
  });
});
