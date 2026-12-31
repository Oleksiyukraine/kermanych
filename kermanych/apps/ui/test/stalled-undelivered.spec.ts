// @vitest-environment happy-dom
// docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md: a turn the api marked as stalled, on
// every surface that tells of it without the session open, and a message that was not delivered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ServerEvent, Session, TranscriptEntry } from '@kermanych/core';
import { STALL_BANNER_MS } from '@kermanych/core/status';
import { useOrchestrator } from '../src/stores/orchestrator';
import { attentionViews } from '../src/lib/attention';
import { agentsOrder } from '../src/lib/agents-board';
import { pipelineOf } from '../src/lib/status-line';
import { nextMode } from '../src/lib/message-mode';

let reduce: ((e: ServerEvent) => void) | undefined;
const resend = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]), resendUndelivered: resend } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => true } }));

const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const session = (id: string, over: Partial<Session> = {}): Session =>
  ({
    id, projectId: 'p1', name: id, task: '', worktreePath: '', branch: id, worktree: true, kind: 'agent',
    status: 'thinking', createdAt: '2026-12-31T10:00:00.000Z', lastActivityAt: '2026-12-31T11:00:00.000Z', ...over,
  }) as Session;

describe('a stalled turn', () => {
  const shown: string[] = [];
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    useOrchestrator().connect();
    shown.length = 0;
    vi.stubGlobal('Notification', class {
      constructor(title: string, o: { body: string }) {
        shown.push(`${title}: ${o.body}`);
      }
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const update = (s: Session): void => reduce!({ type: 'session_update', session: s });

  it('is announced once per stall, with a toast that opens the session', () => {
    const store = useOrchestrator();
    update(session('a'));
    update(session('a', { stalled: true }));
    update(session('a', { stalled: true, contextPercent: 12 }));
    expect(shown).toEqual(['a: agents.notify.stalled']);
    expect(store.toasts).toHaveLength(1);
    store.toasts[0]!.action!.run();
    expect(store.selectedSessionId).toBe('a');

    update(session('a'));
    update(session('a', { stalled: true }));
    expect(shown).toHaveLength(2);
  });

  it('is announced for a «Тестування» run, not for a chat, nor for one a new window finds already marked', () => {
    update(session('run', { kind: 'review', tester: true, testRun: 'r1' }));
    update(session('run', { kind: 'review', tester: true, testRun: 'r1', stalled: true }));
    update(session('chat', { kind: 'chat', stalled: true }));
    reduce!({ type: 'snapshot', projects: [], sessions: [session('old', { stalled: true })], subagents: {}, previews: {} });
    update(session('old', { stalled: true, contextPercent: 12 }));
    expect(shown).toEqual(['run: agents.notify.stalled']);
  });

  it('stands out in the list and beside the project without opening the session', () => {
    const rows = [session('fresh', { createdAt: '2026-12-31T11:30:00.000Z' }), session('hangs', { stalled: true })];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual(['hangs', 'fresh']);
    expect(attentionViews(rows, () => false).all.get('p1')).toMatchObject({ running: 1, error: 1 });
    // The card's dot and tooltip, though this window has heard no clock of it.
    const agent = pipelineOf(session('hangs', { stalled: true }), null, NOW).stages.find((s) => s.key === 'agent')!;
    expect(agent).toMatchObject({ state: 'failed', note: expect.arrayContaining([{ key: 'statusLine.note.stalled' }]) });
  });

  it('turns the open pane red on the banner\'s own threshold, earlier than the mark', () => {
    const state = (silence: number) => pipelineOf(session('a', { lastEventAt: NOW - silence }), null, NOW).stages.find((s) => s.key === 'agent')!.state;
    expect(state(STALL_BANNER_MS - 1)).toBe('running');
    expect(state(STALL_BANNER_MS)).toBe('failed');
  });
});

describe('an undelivered message', () => {
  const undelivered = { text: 'add the tests', at: '2026-12-31T11:00:00.000Z', reason: 'omp did not start' };

  it('is no turn of the conversation: the next message to an agent that never started opens it', () => {
    const said: TranscriptEntry = { kind: 'user_text', id: 'u1', at: 1, text: 'task' };
    expect(nextMode(session('a', { status: 'error' }), [{ ...said, undelivered: true }])).toBe('prompt');
    expect(nextMode(session('a', { status: 'error' }), [said])).toBe('steer');
  });

  it('answers the resend with the row as it is after the attempt', async () => {
    setActivePinia(createPinia());
    const store = useOrchestrator();
    store.connect();
    reduce!({ type: 'session_update', session: session('a', { status: 'error', undelivered }) });
    resend.mockResolvedValueOnce(session('a', { status: 'error', undelivered: { ...undelivered, reason: 'still not' } }));
    expect((await store.resendUndelivered('a')).undelivered?.reason).toBe('still not');
    resend.mockResolvedValueOnce(session('a', { status: 'thinking' }));
    await store.resendUndelivered('a');
    expect(store.sessionById('a')?.undelivered).toBeUndefined();
  });
});
