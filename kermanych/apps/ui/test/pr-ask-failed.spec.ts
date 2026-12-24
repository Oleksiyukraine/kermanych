// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ServerEvent, Session } from '@kermanych/core';
import { useOrchestrator } from '../src/stores/orchestrator';

let reduce: ((e: ServerEvent) => void) | undefined;
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]) } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => true } }));
const bounce = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/dock', async (original) => ({ ...(await original<object>()), bounceDock: bounce }));

const shown: string[] = [];
beforeEach(() => {
  setActivePinia(createPinia());
  shown.length = 0;
  bounce.mockClear();
  vi.stubGlobal('Notification', class { constructor(title: string) { shown.push(title); } });
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// docs/specs/2026-12-24-self-opened-pr-review.md, decision 11
it('announces a session whose agent asked for a PR only once Kermanych could not start it', () => {
  const store = useOrchestrator();
  store.connect();
  const update = (over: Partial<Session>) =>
    reduce!({ type: 'session_update', session: { id: 's1', projectId: 'p1', name: 'AAA', task: '', worktreePath: '', branch: 'b', worktree: true, kind: 'agent', status: 'done', ...over } as Session });
  update({ status: 'thinking' });
  update({ prPending: true });
  update({});
  expect(bounce).not.toHaveBeenCalled();
  expect(shown).toEqual([]);

  reduce!({ type: 'pr_ask_failed', sessionId: 's1', notice: { text: 'x', code: 'check_pr_ask_failed', params: { reason: 'r' } } });
  expect(bounce).toHaveBeenCalledTimes(1);
  expect(shown).toEqual(['AAA']);
  expect(store.toasts).toHaveLength(1);
  store.toasts[0]!.action!.run();
  expect(store.selectedSessionId).toBe('s1');
});
