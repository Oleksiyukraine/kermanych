// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ServerEvent, Session } from '@kermanych/core';
import { useOrchestrator } from '../src/stores/orchestrator';
import { useSeen } from '../src/stores/seen';
import { switchProject } from '../src/lib/switch-project';

let reduce: ((e: ServerEvent) => void) | undefined;
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]) } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

// Later than the read baseline, which the seen store takes when it is created.
const LATER = new Date(Date.now() + 60_000).toISOString();

// `launch`: the higher, the later it was launched — the higher its card stands in its part of the list.
function add(id: string, launch: number, over: Partial<Session>): void {
  reduce!({
    type: 'session_update',
    session: {
      id, projectId: 'p1', name: id, task: '', worktreePath: '', branch: `feat/${id}`, worktree: true, kind: 'agent',
      status: 'stopped', createdAt: `2026-12-01T10:0${launch}:00.000Z`, lastActivityAt: LATER, ...over,
    } as Session,
  });
}

const opened = (): string | undefined => useOrchestrator().selectedSessionId;

describe('switchProject', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    const store = useOrchestrator();
    store.connect();
    add('elsewhere', 9, { projectId: 'p0', status: 'waiting_input' });
    store.selectProject('p0');
  });

  it('opens a question, then a failure, then proposed tasks, then an unread result, then a working agent', () => {
    add('asks', 1, { status: 'waiting_input' });
    add('failed', 2, { status: 'conflict' });
    add('finished', 3, { status: 'done' });
    add('works', 4, { status: 'tool' });
    add('stopped', 5, {});
    add('proposed', 0, { delegations: { total: 1, proposed: 1 } });
    const order: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) {
      useOrchestrator().selectProject('p0');
      switchProject('p1');
      order.push(opened());
      reduce!({ type: 'session_removed', sessionId: opened()! });
    }
    expect(order).toEqual(['asks', 'failed', 'proposed', 'finished', 'works', 'stopped']);
  });

  it('prefers a working agent to a result already read', () => {
    add('works', 1, { status: 'thinking' });
    add('read', 2, { status: 'done' });
    useSeen().markSeen('read', LATER);
    switchProject('p1');
    expect(opened()).toBe('works');
  });

  it('takes the topmost card of the list among equals', () => {
    add('older', 1, { status: 'waiting_input' });
    add('newer', 2, { status: 'waiting_input' });
    switchProject('p1');
    expect(opened()).toBe('newer');
  });

  it('opens the only session even when it needs nothing', () => {
    add('only', 1, {});
    switchProject('p1');
    expect(opened()).toBe('only');
  });

  it('opens nothing when the project’s «Агенти» tab lists nothing', () => {
    add('merged', 1, { status: 'merged' });
    add('archived', 2, { status: 'error', archived: true });
    add('research', 3, { status: 'waiting_input', kind: 'chat' });
    add('prototype', 4, { status: 'waiting_input', synergy: {} });
    add('two-repos', 5, { status: 'waiting_input', extraRepos: [{ projectId: 'p2' }] as unknown as NonNullable<Session['extraRepos']> });
    useOrchestrator().selectSession('elsewhere');
    switchProject('p1');
    expect([useOrchestrator().selectedProjectId, opened()]).toEqual(['p1', undefined]);
  });

  // A click on a «чекає рішення» mark (docs/specs/2027-01-02-surface-pending-delegations.md): the page takes
  // the tab once, and not for a session the operator has gone to since.
  it('hands the tab asked for to the session it was asked for', () => {
    const store = useOrchestrator();
    add('author', 1, { delegations: { total: 1, proposed: 1 } });
    add('other', 2, {});
    const author = store.sessionById('author')!;
    store.revealSession(author, 'delegations');
    expect(opened()).toBe('author');
    expect([store.takeTabRequest(), store.takeTabRequest()]).toEqual(['delegations', undefined]);
    store.revealSession(author, 'delegations');
    store.selectSession('other');
    expect(store.takeTabRequest()).toBeUndefined();
  });

  it('closes the open session on a click on the project already selected', () => {
    add('asks', 1, { status: 'waiting_input' });
    switchProject('p1');
    switchProject('p1');
    expect(opened()).toBeUndefined();
  });
});
