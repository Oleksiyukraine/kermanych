import { describe, it, expect } from 'vitest';
import type { Session } from '@kermanych/core';
import { attentionViews, attentionOutside, flagsError, isUnseen, isYourTurnEvent, levelOf, sumAttention, yourTurnCount, NO_ATTENTION } from '../src/lib/attention';

function session(over: Partial<Session> & { id: string }): Session {
  return {
    projectId: 'p1',
    name: over.id,
    task: '',
    worktreePath: '',
    branch: '',
    worktree: false,
    kind: 'agent',
    status: 'thinking',
    createdAt: '2026-09-29T10:00:00.000Z',
    lastActivityAt: '2026-09-29T10:00:00.000Z',
    ...over,
  } as Session;
}

const allUnseen = (): boolean => true;
const noneUnseen = (): boolean => false;

describe('levelOf', () => {
  it('ranks a question first, live agents above an error, an error above an unread result', () => {
    expect(levelOf({ input: 1, error: 1, running: 3, result: 2 })).toBe('input');
    expect(levelOf({ input: 0, error: 1, running: 3, result: 2 })).toBe('running');
    expect(levelOf({ input: 0, error: 1, running: 0, result: 2 })).toBe('error');
    expect(levelOf({ input: 0, error: 0, running: 0, result: 2 })).toBe('result');
    expect(levelOf(NO_ATTENTION)).toBe('idle');
  });
});

describe('flagsError', () => {
  it('keeps an error visible on the pill that outranks it', () => {
    expect(flagsError({ ...NO_ATTENTION, error: 1, running: 1 })).toBe(true);
    expect(flagsError({ ...NO_ATTENTION, error: 1, input: 1 })).toBe(true);
  });

  it('does not flag when the error is the mark itself or there is none', () => {
    expect(flagsError({ ...NO_ATTENTION, error: 1, result: 2 })).toBe(false);
    expect(flagsError({ ...NO_ATTENTION, running: 3 })).toBe(false);
  });
});

describe('attentionViews', () => {
  it('tallies each state per project', () => {
    const map = attentionViews(
      [
        session({ id: 'a', status: 'waiting_input' }),
        session({ id: 'b', status: 'tool' }),
        session({ id: 'c', status: 'queued' }),
        session({ id: 'd', status: 'conflict' }),
        session({ id: 'e', status: 'in_review' }),
        session({ id: 'f', status: 'error', projectId: 'p2' }),
      ],
      allUnseen,
    ).all;
    expect(map.get('p1')).toEqual({ input: 1, error: 1, running: 2, result: 1 });
    expect(map.get('p2')).toEqual({ input: 0, error: 1, running: 0, result: 0 });
  });

  it('marks a finished session only while it is unread', () => {
    const done = session({ id: 'a', status: 'done' });
    expect(attentionViews([done], allUnseen).all.get('p1')?.result).toBe(1);
    expect(attentionViews([done], noneUnseen).all.has('p1')).toBe(false);
  });

  // docs/specs/2026-12-29-awaiting-reply.md: opening the session does not answer it.
  it('counts a finished session that asked in plain text as a question, read or not', () => {
    const awaitingReply = { text: 'Підтверджуєте документ?', since: '2026-12-29T10:00:00.000Z' };
    for (const status of ['done', 'in_review'] as const)
      for (const unseen of [allUnseen, noneUnseen])
        expect(attentionViews([session({ id: 'a', status, awaitingReply })], unseen).all.get('p1')).toEqual({ input: 1, error: 0, running: 0, result: 0 });
    // A turn that runs again, or one that failed, is what its status says.
    expect(attentionViews([session({ id: 'a', status: 'thinking', awaitingReply })], allUnseen).all.get('p1')).toMatchObject({ input: 0, running: 1 });
    expect(attentionViews([session({ id: 'a', status: 'conflict', awaitingReply })], allUnseen).all.get('p1')).toMatchObject({ input: 0, error: 1 });
  });

  // docs/specs/2026-12-05-multi-repo-tasks.md, decision 4 as amended on 2026-12-07: a multi-repo
  // session is listed under its workspace only, so a project's own row leaves it — and what hangs
  // off it — out, while the figures that get summed into the workspace count it once.
  it('leaves a multi-repo session and its fork out of the project rows, counting it once in the sums', () => {
    const both = session({ id: 'a', status: 'waiting_input', extraRepos: [{ projectId: 'p2', worktreePath: '/w/p2' }] });
    const fork = session({ id: 'b', status: 'error', parentSessionId: 'a' });
    const own = session({ id: 'c', status: 'done' });
    const summed = attentionViews([both, fork, own], allUnseen).all;
    expect(summed.get('p1')).toEqual({ input: 1, error: 1, running: 0, result: 1 });
    expect(summed.has('p2')).toBe(false);
    const rows = attentionViews([both, fork, own], allUnseen).rows;
    expect(rows.get('p1')).toEqual({ input: 0, error: 0, running: 0, result: 1 });
    expect(rows.has('p2')).toBe(false);
  });

  it('leaves stopped, chats, archived, merged and backlog rows unmarked', () => {
    const map = attentionViews(
      [
        session({ id: 'a', status: 'stopped' }),
        session({ id: 'b', status: 'waiting_input', kind: 'chat' }),
        session({ id: 'c', status: 'error', archived: true }),
        session({ id: 'd', status: 'merged' }),
        session({ id: 'e', status: 'backlog', kind: 'task' }),
      ],
      allUnseen,
    ).all;
    expect(map.has('p1')).toBe(false);
  });

  it('marks a stop by an error of the model’s provider as a failure', () => {
    expect(attentionViews([session({ id: 'a', status: 'stopped', restartHold: 'failed' })], () => false).all.get('p1')).toEqual({ input: 0, error: 1, running: 0, result: 0 });
  });

  // A fork follows its parent's bucket: once the parent is merged, the discussion hanging
  // off it is history, whatever its own status says.
  it('drops a fork of a completed parent but keeps a fork of a live one', () => {
    const merged = session({ id: 'p', status: 'merged' });
    const deadFork = session({ id: 'f', status: 'waiting_input', kind: 'discussion', parentSessionId: 'p' });
    expect(attentionViews([merged, deadFork], allUnseen).all.has('p1')).toBe(false);

    const live = session({ id: 'q', status: 'thinking' });
    const liveFork = session({ id: 'g', status: 'waiting_input', kind: 'discussion', parentSessionId: 'q' });
    expect(attentionViews([live, liveFork], allUnseen).all.get('p1')).toEqual({ input: 1, error: 0, running: 1, result: 0 });
  });
});

describe('attentionViews reuse', () => {
  it('keeps the previous result when a session event moved no mark', () => {
    const before = attentionViews([session({ id: 'a', status: 'thinking' }), session({ id: 'b', status: 'error', projectId: 'p2' })], allUnseen);
    const after = attentionViews([session({ id: 'a', status: 'tool' }), session({ id: 'b', status: 'error', projectId: 'p2' })], allUnseen, before);
    expect(after).toBe(before);
  });

  it('keeps the unchanged project objects when another project changed', () => {
    const before = attentionViews([session({ id: 'a', status: 'thinking' }), session({ id: 'b', status: 'error', projectId: 'p2' })], allUnseen);
    const after = attentionViews([session({ id: 'a', status: 'waiting_input' }), session({ id: 'b', status: 'error', projectId: 'p2' })], allUnseen, before);
    expect(after.all).not.toBe(before.all);
    expect(after.all.get('p1')).toEqual({ input: 1, error: 0, running: 0, result: 0 });
    expect(after.all.get('p2')).toBe(before.all.get('p2'));
    expect(after.rows.get('p2')).toBe(before.rows.get('p2'));
  });
});

describe('sumAttention', () => {
  it('adds project tallies into a workspace tally', () => {
    expect(
      sumAttention([
        { input: 1, error: 0, running: 2, result: 0 },
        { input: 0, error: 1, running: 1, result: 3 },
      ]),
    ).toEqual({ input: 1, error: 1, running: 3, result: 3 });
  });
});

// The Dock icon's number (docs/specs/2026-11-01-dock-attention.md).
describe('yourTurnCount', () => {
  it('counts what waits for the operator across projects, not what is running or already read', () => {
    const map = attentionViews(
      [
        session({ id: 'a', status: 'waiting_input' }),
        session({ id: 'b', status: 'conflict' }),
        session({ id: 'c', status: 'done' }),
        session({ id: 'd', status: 'thinking' }),
        session({ id: 'e', status: 'queued' }),
        session({ id: 'f', status: 'error', projectId: 'p2' }),
        session({ id: 'g', status: 'in_review', projectId: 'p2' }),
        session({ id: 'h', status: 'stopped', projectId: 'p2' }),
      ],
      (s) => s.id !== 'g',
    ).all;
    expect(yourTurnCount(sumAttention(map.values()))).toBe(4);
  });
});

// The Dock icon's bounce and the pop-up.
describe('isYourTurnEvent', () => {
  const noParent = (): Session | undefined => undefined;

  it('fires when a session moves into each status that hands the turn to the operator', () => {
    for (const status of ['waiting_input', 'error', 'conflict', 'done', 'in_review'] as const) {
      expect(isYourTurnEvent('thinking', session({ id: 'a', status }), noParent)).toBe(true);
    }
    // A session that first shows up already failed (a launch that broke) is the operator's turn.
    expect(isYourTurnEvent(undefined, session({ id: 'a', status: 'error' }), noParent)).toBe(true);
  });

  it('stays quiet on a repeat and on moves that leave nothing to the operator', () => {
    expect(isYourTurnEvent('done', session({ id: 'a', status: 'done' }), noParent)).toBe(false);
    expect(isYourTurnEvent('done', session({ id: 'a', status: 'thinking' }), noParent)).toBe(false);
    expect(isYourTurnEvent('thinking', session({ id: 'a', status: 'stopped' }), noParent)).toBe(false);
    // An error of the model's provider ended the turn: only as it happens, not on a wake of that session.
    const failed = session({ id: 'a', status: 'stopped', restartHold: 'failed' });
    expect(isYourTurnEvent('thinking', failed, noParent)).toBe(true);
    expect(isYourTurnEvent('thinking', { ...failed, loopTurn: true }, noParent)).toBe(true);
    expect(isYourTurnEvent('stopped', failed, noParent)).toBe(false);
    expect(isYourTurnEvent('error', failed, noParent)).toBe(false);
    expect(isYourTurnEvent('in_review', session({ id: 'a', status: 'merged' }), noParent)).toBe(false);
  });

  it('ignores chats, archived agents and forks of a completed parent', () => {
    expect(isYourTurnEvent('thinking', session({ id: 'a', status: 'done', kind: 'chat' }), noParent)).toBe(false);
    expect(isYourTurnEvent('thinking', session({ id: 'a', status: 'error', archived: true }), noParent)).toBe(false);
    const merged = session({ id: 'p', status: 'merged' });
    const fork = session({ id: 'f', status: 'done', kind: 'discussion', parentSessionId: 'p' });
    expect(isYourTurnEvent('thinking', fork, (id) => (id === 'p' ? merged : undefined))).toBe(false);
  });

  it('ignores a settle of a turn the PR loop started, but not a question, failure or conflict in it', () => {
    for (const status of ['in_review', 'done'] as const) {
      expect(isYourTurnEvent('tool', session({ id: 'a', status, loopTurn: true }), noParent)).toBe(false);
      // The operator's own turn notifies as before.
      expect(isYourTurnEvent('tool', session({ id: 'a', status }), noParent)).toBe(true);
    }
    for (const status of ['waiting_input', 'error', 'conflict'] as const) {
      expect(isYourTurnEvent('tool', session({ id: 'a', status, loopTurn: true }), noParent)).toBe(true);
    }
  });

  // docs/specs/2026-12-22-agent-team-workflow.md: between the agent's answer and the recheck the
  // ball is with «Ревізор».
  it('ignores a turn that ends while «Перевірка перед ПР» runs, but not a question or a failure in it', () => {
    const check = (state: 'fixing' | 'unresolved') => ({ id: 'c', sessionId: 'a', trigger: 'pr' as const, state, startedAt: '2026-12-22T10:00:00.000Z', findings: [] });
    expect(isYourTurnEvent('tool', session({ id: 'a', status: 'done', check: check('fixing') }), noParent)).toBe(false);
    expect(isYourTurnEvent('tool', session({ id: 'a', status: 'waiting_input', check: check('fixing') }), noParent)).toBe(true);
    expect(isYourTurnEvent('tool', session({ id: 'a', status: 'error', check: check('fixing') }), noParent)).toBe(true);
    // The agent asked for its PR: Kermanych goes on with the check it has not started yet.
    expect(isYourTurnEvent('tool', session({ id: 'a', status: 'done', prPending: true }), noParent)).toBe(false);
    // A check that is over hands nothing to anybody: the turn's end is the operator's again.
    expect(isYourTurnEvent('tool', session({ id: 'a', status: 'done', check: check('unresolved') }), noParent)).toBe(true);
  });
});

describe('attentionOutside', () => {
  // The switcher's mark: what waits in the projects off screen. The scope's own agents are
  // the list in front of the operator and must not light it.
  it('sums only the listed projects outside the scope', () => {
    const byProject = new Map([
      ['here', { input: 1, error: 0, running: 0, result: 0 }],
      ['fe', { input: 0, error: 1, running: 2, result: 0 }],
      ['be', { input: 1, error: 0, running: 0, result: 1 }],
      ['unlisted', { input: 5, error: 0, running: 0, result: 0 }],
    ]);
    expect(attentionOutside(byProject, ['here', 'fe', 'be', 'quiet'], new Set(['here']))).toEqual({
      input: 1,
      error: 1,
      running: 2,
      result: 1,
    });
    expect(attentionOutside(byProject, ['here'], new Set(['here']))).toEqual(NO_ATTENTION);
  });
});

describe('isUnseen', () => {
  const baseline = '2026-09-29T09:00:00.000Z';

  it('treats activity before the baseline as already read', () => {
    expect(isUnseen('2026-09-28T12:00:00.000Z', undefined, baseline)).toBe(false);
    expect(isUnseen('2026-09-29T09:30:00.000Z', undefined, baseline)).toBe(true);
  });

  it('is read until the session moves past the last view', () => {
    expect(isUnseen('2026-09-29T10:00:00.000Z', '2026-09-29T10:00:00.000Z', baseline)).toBe(false);
    expect(isUnseen('2026-09-29T10:05:00.000Z', '2026-09-29T10:00:00.000Z', baseline)).toBe(true);
  });

  it('compares instants, not strings', () => {
    expect(isUnseen('2026-09-29T12:00:00+02:00', '2026-09-29T10:30:00.000Z', baseline)).toBe(false);
  });
});
