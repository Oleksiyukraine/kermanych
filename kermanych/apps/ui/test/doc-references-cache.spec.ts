import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocReference } from '@kermanych/cloud';
import { forgetDocReferences, useDocReferences } from '../src/composables/useHandoverDocs';

// The task form and «Документація» read the workspace's cards that may name a document on every
// opening, and those cards' descriptions carry whole documents: each read cost hundreds of
// kilobytes of Supabase egress. One answer per workspace now serves the readers for a minute.
const listDocReferences = vi.fn<(client: unknown, ids: readonly string[]) => Promise<DocReference[]>>();

vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listDocReferences: (c: unknown, ids: readonly string[]) => listDocReferences(c, ids),
}));
vi.mock('stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, client: {} }) }));
vi.mock('stores/projects', () => ({
  useProjects: () => ({
    projects: [
      { id: 'p1', workspaceId: 'w1' },
      { id: 'p2', workspaceId: 'w1' },
      { id: 'p3', workspaceId: 'w2' },
    ],
  }),
}));
vi.mock('../src/lib/api', () => ({ api: { handoverDocs: vi.fn(async () => []) } }));

const card = (id: string): DocReference => ({ id, projectId: 'p1', title: id, status: 'backlog', description: 'docs/a.md' });

describe('useDocReferences cache', () => {
  beforeEach(() => {
    forgetDocReferences();
    listDocReferences.mockReset();
    listDocReferences.mockResolvedValue([card('t1')]);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('serves a second opening of the same workspace from the first answer', async () => {
    const form = useDocReferences();
    await form.load('w1');
    const docs = useDocReferences();
    await docs.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    expect(listDocReferences.mock.calls[0]![1]).toEqual(['p1', 'p2']);
    expect(docs.refs.value.map((r) => r.id)).toEqual(['t1']);
  });

  it('shares a read still on its way', async () => {
    const a = useDocReferences();
    const b = useDocReferences();
    await Promise.all([a.load('w1'), b.load('w1')]);
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    expect(b.refs.value.map((r) => r.id)).toEqual(['t1']);
  });

  it('reads another workspace on its own', async () => {
    const form = useDocReferences();
    await form.load('w1');
    await form.load('w2');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(listDocReferences.mock.calls[1]![1]).toEqual(['p3']);
  });

  it('reads again once the answer is a minute old', async () => {
    const form = useDocReferences();
    await form.load('w1');
    vi.advanceTimersByTime(59_000);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    listDocReferences.mockResolvedValue([card('t2')]);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(form.refs.value.map((r) => r.id)).toEqual(['t2']);
  });

  it('reads again after a card was saved', async () => {
    const form = useDocReferences();
    await form.load('w1');
    forgetDocReferences();
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    listDocReferences.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const form = useDocReferences();
    await form.load('w1');
    expect(form.refs.value).toEqual([]);
    await form.load('w1');
    expect(listDocReferences).toHaveBeenCalledTimes(2);
    expect(form.refs.value.map((r) => r.id)).toEqual(['t1']);
  });
});
