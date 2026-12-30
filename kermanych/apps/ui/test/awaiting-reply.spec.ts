// @vitest-environment happy-dom
// docs/specs/2026-12-29-awaiting-reply.md: a finished turn that ended on a question, on the surfaces
// that are not a pure mark: the notification, the switch to a project, ЦУК's digest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ServerEvent, Session } from '@kermanych/core';
import { useOrchestrator } from '../src/stores/orchestrator';
import { useSeen } from '../src/stores/seen';
import { switchProject } from '../src/lib/switch-project';
import { cukSessionRows } from '../src/lib/cuk-digest';

let reduce: ((e: ServerEvent) => void) | undefined;
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]) } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

const LATER = new Date(Date.now() + 60_000).toISOString();
const awaitingReply = { text: 'Підтверджуєте документ?', since: LATER };
const session = (id: string, over: Partial<Session>): Session =>
  ({
    id, projectId: 'p1', name: id, task: '', worktreePath: '', branch: id, worktree: true, kind: 'agent',
    status: 'done', createdAt: '2026-12-01T10:00:00.000Z', lastActivityAt: LATER, ...over,
  }) as Session;
const update = (s: Session): void => reduce!({ type: 'session_update', session: s });

describe('a turn that ended on a question', () => {
  const shown: string[] = [];
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    useOrchestrator().connect();
    shown.length = 0;
    vi.stubGlobal('Notification', class {
      constructor(_title: string, o: { body: string }) {
        shown.push(o.body);
      }
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('notifies that the agent waits for an answer, a plain result that it is finished', () => {
    update(session('asks', { status: 'thinking' }));
    update(session('asks', { awaitingReply }));
    update(session('works', { status: 'thinking' }));
    update(session('works', {}));
    expect(shown).toEqual(['agents.sessionStatus.waiting_input: Підтверджуєте документ?', 'agents.sessionStatus.done']);
  });

  it('is what a switch to the project opens, also once it was read', () => {
    update(session('fresh', {}));
    update(session('asks', { awaitingReply }));
    useSeen().markSeen('asks', LATER);
    useOrchestrator().selectProject('p0');
    switchProject('p1');
    expect(useOrchestrator().selectedSessionId).toBe('asks');
  });

  it('waits in ЦУК\'s digest, first', () => {
    const rows = cukSessionRows([session('works', { status: 'tool' }), session('asks', { awaitingReply }), session('result', {})], () => 'Acme', () => false).rows;
    expect(rows.map((r) => [r.name, r.waiting])).toEqual([['asks', true], ['works', false], ['result', false]]);
  });
});
