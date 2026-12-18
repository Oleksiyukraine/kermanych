// @vitest-environment happy-dom
// The store's session rows (docs/specs/2026-12-17-performance-16gb.md, decisions 8 and 11): an
// update replaces its row where it stands, and the running turn's heartbeat moves only the
// silence clock of its row.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ServerEvent, Session, SessionStatus } from '@kermanych/core';
import { useOrchestrator } from '../src/stores/orchestrator';

let reduce: ((e: ServerEvent) => void) | undefined;
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]) } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

function session(id: string, status: SessionStatus = 'thinking', extra: Partial<Session> = {}): Session {
  return {
    id, projectId: 'p1', name: id, task: '', worktreePath: '', branch: `feat/${id}`,
    worktree: true, kind: 'agent', status, ...extra,
  } as Session;
}

function connected() {
  const store = useOrchestrator();
  store.connect();
  reduce!({ type: 'snapshot', projects: [], sessions: [session('a'), session('b'), session('c')], subagents: {}, previews: {} });
  return store;
}

const ids = (list: readonly Session[]): string[] => list.map((s) => s.id);

describe('orchestrator sessions', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('replaces an updated session where it stands and appends a new one', () => {
    const store = connected();
    reduce!({ type: 'session_update', session: session('a', 'waiting_input') });
    expect(ids(store.sessions)).toEqual(['a', 'b', 'c']);
    expect(store.sessionById('a')?.status).toBe('waiting_input');

    reduce!({ type: 'session_update', session: session('d') });
    expect(ids(store.sessions)).toEqual(['a', 'b', 'c', 'd']);
    expect(store.sessionById('d')?.name).toBe('d');
  });

  it('a heartbeat moves only lastEventAt of its session, without reordering', () => {
    const store = connected();
    const before = store.sessions;
    const b = store.sessionById('b')!;
    reduce!({ type: 'session_heartbeat', sessionId: 'b', lastEventAt: 1234 });

    expect(ids(store.sessions)).toEqual(['a', 'b', 'c']);
    expect(store.sessions).not.toBe(before);
    expect(store.sessionById('b')).toEqual({ ...b, lastEventAt: 1234 });
    expect(store.sessionById('a')).toBe(before[0]);
    expect(store.sessionById('c')).toBe(before[2]);
  });

  it('ignores a heartbeat that moved nothing or names an unknown session', () => {
    const store = connected();
    reduce!({ type: 'session_heartbeat', sessionId: 'b', lastEventAt: 1234 });
    const after = store.sessions;
    reduce!({ type: 'session_heartbeat', sessionId: 'b', lastEventAt: 1234 });
    reduce!({ type: 'session_heartbeat', sessionId: 'gone', lastEventAt: 99 });
    expect(store.sessions).toBe(after);
  });

  it('finds sessions by id after a removal reshuffles the rows', () => {
    const store = connected();
    reduce!({ type: 'session_removed', sessionId: 'a' });
    expect(store.sessionById('c')?.id).toBe('c');
    expect(store.sessionById('a')).toBeUndefined();
    reduce!({ type: 'session_update', session: session('c', 'done') });
    expect(ids(store.sessions)).toEqual(['b', 'c']);
    expect(store.sessionById('c')?.status).toBe('done');
  });
});
