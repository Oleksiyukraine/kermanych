import { describe, expect, it } from 'vitest';
import type { Session } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import {
  agentsOrder,
  branchMarks,
  byAgentsGroup,
  byNewestLaunch,
  byNewestSession,
  byNewestTask,
  filterSessions,
  filterTaskCards,
  familiesByProject,
  historyOrder,
  newestActivityAt,
} from '../src/lib/agents-board';

function session(over: Partial<Session> & { id: string }): Session {
  return {
    projectId: 'p1',
    name: over.id,
    task: '',
    worktreePath: '',
    branch: '',
    worktree: true,
    kind: 'agent',
    status: 'thinking',
    createdAt: '2026-08-30T10:00:00.000Z',
    lastActivityAt: '2026-08-30T10:00:00.000Z',
    ...over,
  } as Session;
}

function card(over: Partial<Task> & { id: string }): Task {
  return {
    projectId: 'p1',
    title: over.id,
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: '2026-08-30T10:00:00.000Z',
    updatedAt: '2026-08-30T10:00:00.000Z',
    ...over,
  } as Task;
}

describe('filterSessions', () => {
  const rows = [
    session({ id: 's1', name: 'Login form', branch: 'feature/auth-login', model: 'claude-opus-5' }),
    session({ id: 's2', name: 'Invoices export', branch: 'fix/csv', task: 'export invoices to CSV' }),
  ];

  // The resting state is «nothing typed yet», and this runs on every keystroke: the input
  // array itself comes back, so an untouched box costs no copy and no re-render downstream.
  it('returns the very same array for an empty query', () => {
    expect(filterSessions(rows, '   ')).toBe(rows);
  });

  // Tokens are ANDed across the whole row, so two words may land in different fields — the
  // property that makes «auth opus» a usable query over a column of thirty cards.
  it('requires every token, in any field and any order', () => {
    expect(filterSessions(rows, 'auth opus').map((s) => s.id)).toEqual(['s1']);
    expect(filterSessions(rows, 'opus auth').map((s) => s.id)).toEqual(['s1']);
    expect(filterSessions(rows, 'auth csv')).toHaveLength(0);
  });

  // The brief is searched because it is the operator's own text: «what did I ask that agent
  // to do» is answerable from the card's title only when the title happens to say it.
  it('matches the launch brief and ignores case', () => {
    expect(filterSessions(rows, 'INVOICES').map((s) => s.id)).toEqual(['s2']);
    expect(filterSessions(rows, 'to csv').map((s) => s.id)).toEqual(['s2']);
  });
});

describe('filterTaskCards', () => {
  const cards = [
    card({ id: 'c1', title: 'Publish the changelog', description: 'release notes for 0.4' }),
    card({ id: 'c2', title: 'Fix the CSV export', branch: 'main' }),
  ];

  it('matches title and description', () => {
    expect(filterTaskCards(cards, 'changelog').map((c) => c.id)).toEqual(['c1']);
    expect(filterTaskCards(cards, 'release 0.4').map((c) => c.id)).toEqual(['c1']);
    expect(filterTaskCards(cards, 'csv').map((c) => c.id)).toEqual(['c2']);
  });

  // `branch` on a card is its BASE branch, seeded from the project default — every card in
  // a project carries the same one, so matching it would make «main» select the whole inbox.
  it('does not search the base branch', () => {
    expect(filterTaskCards(cards, 'main')).toHaveLength(0);
  });
});

describe('byNewestSession', () => {
  // The list's promise: freshest at the top. Activity, not creation — a long-running agent
  // that just reported a tool call is what the operator is looking at.
  it('orders by activity, newest first', () => {
    const rows = [
      session({ id: 'old', lastActivityAt: '2026-08-30T09:00:00.000Z' }),
      session({ id: 'new', lastActivityAt: '2026-08-30T12:00:00.000Z' }),
      session({ id: 'mid', lastActivityAt: '2026-08-30T11:00:00.000Z' }),
    ];
    expect([...rows].sort(byNewestSession).map((s) => s.id)).toEqual(['new', 'mid', 'old']);
  });

  // Same millisecond (a batch launch) — creation breaks the tie, so the order is stable
  // instead of depending on where the rows happened to sit in the store.
  it('breaks an activity tie by creation time', () => {
    const at = '2026-08-30T12:00:00.000Z';
    const rows = [
      session({ id: 'first', lastActivityAt: at, createdAt: '2026-08-30T08:00:00.000Z' }),
      session({ id: 'second', lastActivityAt: at, createdAt: '2026-08-30T09:00:00.000Z' }),
    ];
    expect([...rows].sort(byNewestSession).map((s) => s.id)).toEqual(['second', 'first']);
  });

  // A row whose stamp cannot be read sorts as the epoch — last — rather than returning NaN
  // from the comparator, which would leave the whole column in arbitrary order.
  it('sinks an unreadable timestamp instead of poisoning the sort', () => {
    const rows = [
      session({ id: 'broken', lastActivityAt: 'not a date', createdAt: 'not a date' }),
      session({ id: 'ok', lastActivityAt: '2026-08-30T09:00:00.000Z' }),
    ];
    expect([...rows].sort(byNewestSession).map((s) => s.id)).toEqual(['ok', 'broken']);
  });
});

describe('byNewestLaunch', () => {
  // The «Агенти» promise: a running agent keeps its slot. Two agents working at once both
  // stamp lastActivityAt on every event — the order must not follow those stamps, or the
  // cards trade places on every tool call.
  it('ignores activity, so concurrent agents do not swap places', () => {
    const older = session({ id: 'older', createdAt: '2026-08-30T09:00:00.000Z' });
    const newer = session({ id: 'newer', createdAt: '2026-08-30T10:00:00.000Z' });
    const olderBusy = { ...older, lastActivityAt: '2026-08-30T12:00:01.000Z' };
    const newerBusy = { ...newer, lastActivityAt: '2026-08-30T12:00:02.000Z' };
    expect([olderBusy, newer].sort(byNewestLaunch).map((s) => s.id)).toEqual(['newer', 'older']);
    expect([older, newerBusy].sort(byNewestLaunch).map((s) => s.id)).toEqual(['newer', 'older']);
  });

  // A batch launch stamps the same millisecond: the id decides, whatever order the store holds.
  it('breaks a launch tie by id, independent of input order', () => {
    const a = session({ id: 'a' });
    const b = session({ id: 'b' });
    expect([a, b].sort(byNewestLaunch).map((s) => s.id)).toEqual(['a', 'b']);
    expect([b, a].sort(byNewestLaunch).map((s) => s.id)).toEqual(['a', 'b']);
  });
});

describe('byNewestTask', () => {
  // Cards come from Postgres, sessions from the api's toISOString(): the two text forms
  // differ in the fraction and the zone suffix, and «+00:00» sorts before «.123Z» as text.
  // Parsing is what makes the order chronological rather than lexicographic.
  it('orders Postgres timestamps chronologically, not lexicographically', () => {
    const rows = [
      card({ id: 'older', updatedAt: '2026-08-30T12:00:00+00:00' }),
      card({ id: 'newer', updatedAt: '2026-08-30T12:00:00.500+00:00' }),
    ];
    expect([...rows].sort(byNewestTask).map((c) => c.id)).toEqual(['newer', 'older']);
  });
});

describe('newestActivityAt', () => {
  // Group ordering under a workspace scope: a project leads on its freshest row, so the
  // groups keep the same promise the rows inside them do.
  it('takes the freshest row of the group, and the epoch for an empty one', () => {
    expect(
      newestActivityAt([
        session({ id: 'a', lastActivityAt: '2026-08-30T09:00:00.000Z' }),
        session({ id: 'b', lastActivityAt: '2026-08-30T14:00:00.000Z' }),
      ]),
    ).toBe(Date.parse('2026-08-30T14:00:00.000Z'));
    expect(newestActivityAt([])).toBe(0);
  });
});

// launched N hours after 00:00 — the higher, the newer
const at = (h: number): string => `2026-08-30T${String(h).padStart(2, '0')}:00:00.000Z`;

describe('agentsOrder', () => {
  it('puts the agents that need a human first, each part in launch order', () => {
    const rows = [
      session({ id: 'old-done', status: 'done', createdAt: at(1) }),
      session({ id: 'old-crash', status: 'error', createdAt: at(2) }),
      session({ id: 'working', status: 'thinking', createdAt: at(5) }),
      session({ id: 'asking', status: 'waiting_input', createdAt: at(3) }),
      session({ id: 'merge', status: 'conflict', createdAt: at(4) }),
      session({ id: 'stopped', status: 'stopped', createdAt: at(6) }),
      // Asked in plain text and ended its turn (docs/specs/2026-12-29-awaiting-reply.md).
      session({ id: 'asked', status: 'done', createdAt: at(0), awaitingReply: { text: 'Так?', since: at(0) } }),
      // Stopped by an error of the model's provider, not by the operator.
      session({ id: 'failed-turn', status: 'stopped', restartHold: 'failed', createdAt: at(7) }),
      // Handed tasks over that wait for a decision (docs/specs/2027-01-02-surface-pending-delegations.md)…
      session({ id: 'proposed', status: 'done', createdAt: '2026-08-30T02:30:00.000Z', delegations: { total: 2, proposed: 2 } }),
      // …and one whose tasks are all decided.
      session({ id: 'decided', status: 'done', createdAt: at(8), delegations: { total: 2, proposed: 0 } }),
    ];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual([
      'failed-turn', 'merge', 'asking', 'proposed', 'old-crash', 'asked',
      'decided', 'stopped', 'working', 'old-done',
    ]);
  });

  // Activity stamps move on every tool call; the order must not follow them.
  it('keeps concurrent agents in place while they work', () => {
    const a = session({ id: 'a', createdAt: at(1), lastActivityAt: at(9) });
    const b = session({ id: 'b', createdAt: at(2), lastActivityAt: at(3) });
    expect(agentsOrder([a, b]).map((s) => s.id)).toEqual(['b', 'a']);
    expect(agentsOrder([{ ...b, lastActivityAt: at(10) }, a]).map((s) => s.id)).toEqual(['b', 'a']);
  });

  // A fork stays under its parent, and a fork that needs the operator lifts its family.
  it('ranks a family by any member that needs a human, forks under their parent', () => {
    const rows = [
      session({ id: 'fresh', status: 'thinking', createdAt: at(8) }),
      session({ id: 'parent', status: 'done', createdAt: at(1) }),
      session({ id: 'fork-late', status: 'done', kind: 'discussion', parentSessionId: 'parent', createdAt: at(5) }),
      session({ id: 'fork-asks', status: 'waiting_input', kind: 'discussion', parentSessionId: 'parent', createdAt: at(3) }),
    ];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual(['parent', 'fork-late', 'fork-asks', 'fresh']);
  });

  it('lets a fork whose parent is not listed head its own family', () => {
    const orphan = session({ id: 'orphan', status: 'error', parentSessionId: 'gone', createdAt: at(1) });
    const live = session({ id: 'live', createdAt: at(2) });
    expect(agentsOrder([live, orphan]).map((s) => s.id)).toEqual(['orphan', 'live']);
  });

  // Two authors at work at once: each executor under its own, whatever order they were launched in.
  it('keeps the executors of delegated tasks under their authors', () => {
    const rows = [
      session({ id: 'b2', delegatedBy: 'b', createdAt: at(9) }),
      session({ id: 'a2', delegatedBy: 'a', createdAt: at(8) }),
      session({ id: 'b1', delegatedBy: 'b', createdAt: at(7) }),
      session({ id: 'a1', delegatedBy: 'a', createdAt: at(6) }),
      session({ id: 'a1-review', kind: 'review', parentSessionId: 'a1', createdAt: at(10) }),
      session({ id: 'solo', createdAt: at(5) }),
      session({ id: 'b', createdAt: at(4) }),
      session({ id: 'b-talk', kind: 'discussion', parentSessionId: 'b', createdAt: at(5) }),
      session({ id: 'a', createdAt: at(3) }),
    ];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual(['solo', 'b', 'b-talk', 'b2', 'b1', 'a', 'a2', 'a1', 'a1-review']);
  });

  // The question of an executor, or of its own fork, lifts the family and leads the executors.
  it('lifts a family by an executor that needs a human and puts it first among the executors', () => {
    const rows = [
      session({ id: 'fresh', createdAt: at(9) }),
      session({ id: 'author', createdAt: at(1) }),
      session({ id: 'late', delegatedBy: 'author', createdAt: at(8) }),
      session({ id: 'asks', delegatedBy: 'author', createdAt: at(2) }),
      session({ id: 'asks-talk', kind: 'discussion', status: 'waiting_input', parentSessionId: 'asks', createdAt: at(3) }),
    ];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual(['author', 'asks', 'asks-talk', 'late', 'fresh']);
  });

  // A research, or an author in another project or tab, is not among the rows.
  it('keeps the executors of an unlisted author together', () => {
    const rows = [
      session({ id: 'x2', delegatedBy: 'research', createdAt: at(8) }),
      session({ id: 'solo', createdAt: at(6) }),
      session({ id: 'x1', delegatedBy: 'research', createdAt: at(2) }),
    ];
    expect(agentsOrder(rows).map((s) => s.id)).toEqual(['x2', 'x1', 'solo']);
  });
});

describe('historyOrder', () => {
  it('leads with the family that finished last, a crash in it or not', () => {
    const rows = [
      session({ id: 'crashed', status: 'error', lastActivityAt: at(1) }),
      session({ id: 'author', status: 'merged', lastActivityAt: at(3) }),
      session({ id: 'x1', status: 'merged', delegatedBy: 'author', lastActivityAt: at(4) }),
      session({ id: 'x2', status: 'merged', delegatedBy: 'author', lastActivityAt: at(9) }),
      session({ id: 'recent', status: 'merged', lastActivityAt: at(5) }),
    ];
    expect(historyOrder(rows).map((s) => s.id)).toEqual(['recent', 'author', 'x2', 'x1', 'crashed']);
  });
});

describe('byAgentsGroup', () => {
  // Under a workspace scope the project groups follow the tab's rule one level up.
  it('leads with a project that needs the operator, then by newest launch', () => {
    const calm = [session({ id: 'c', createdAt: at(9) })];
    const older = [session({ id: 'o', createdAt: at(2) })];
    const urgent = [session({ id: 'u', status: 'conflict', createdAt: at(1) })];
    const groups = [calm, older, urgent].sort(byAgentsGroup).map((g) => g[0]!.id);
    expect(groups).toEqual(['u', 'c', 'o']);
  });
});

describe('familiesByProject', () => {
  // An executor in another repository belongs to its author's heading; without the author it is
  // its own project's.
  it('never splits an author from its executors', () => {
    const rows = [
      session({ id: 'author', projectId: 'fe' }),
      session({ id: 'x', projectId: 'be', delegatedBy: 'author' }),
      session({ id: 'x-review', projectId: 'be', kind: 'review', parentSessionId: 'x' }),
      session({ id: 'y', projectId: 'be', delegatedBy: 'research' }),
      session({ id: 'z', projectId: 'fe', delegatedBy: 'research' }),
    ];
    const groups = [...familiesByProject(rows)].map(([id, list]) => [id, list.map((s) => s.id)]);
    expect(groups).toEqual([
      ['fe', ['author', 'x', 'x-review', 'z']],
      ['be', ['y']],
    ]);
  });
});

describe('branchMarks', () => {
  const fork = (id: string, parent: string) =>
    session({ id, kind: 'discussion', parentSessionId: parent });
  const executor = (id: string, author: string) => session({ id, delegatedBy: author });
  const known = () => true;
  const plain = { depth: 0, continues: false, rail: false };

  // Siblings read as one bracket: every fork but the last carries the spine on.
  it('ties the forks under their parent and ends the spine at the last one', () => {
    const rows = [session({ id: 'p' }), fork('f1', 'p'), fork('f2', 'p'), session({ id: 'next' })];
    expect(branchMarks(rows, known)).toEqual([
      plain,
      { depth: 1, continues: true, rail: false },
      { depth: 1, continues: false, rail: false },
      plain,
    ]);
  });

  // The author's spine has to pass an executor's own forks to reach the next executor, and must
  // not run on past the last one.
  it('hangs an executor’s forks one level deeper, with the author’s spine running past them', () => {
    const rows = [
      session({ id: 'p' }),
      executor('x1', 'p'), fork('x1-a', 'x1'), fork('x1-b', 'x1'),
      executor('x2', 'p'), fork('x2-a', 'x2'),
      session({ id: 'next' }),
    ];
    expect(branchMarks(rows, known)).toEqual([
      plain,
      { depth: 1, continues: true, rail: false },
      { depth: 2, continues: true, rail: true },
      { depth: 2, continues: false, rail: true },
      { depth: 1, continues: false, rail: false },
      { depth: 2, continues: false, rail: false },
      plain,
    ]);
  });

  // Two unlisted authors in a row: each family gets its own heading and its own spine.
  it('names an author that is not in the list once, above its executors', () => {
    const rows = [executor('x1', 'r1'), executor('x2', 'r1'), executor('y1', 'r2')];
    expect(branchMarks(rows, known)).toEqual([
      { depth: 1, continues: true, rail: false, author: 'r1' },
      { depth: 1, continues: false, rail: false },
      { depth: 1, continues: false, rail: false, author: 'r2' },
    ]);
  });

  it('leaves the executors of a deleted author plain rows', () => {
    expect(branchMarks([executor('x1', 'gone'), executor('x2', 'gone')], () => false)).toEqual([plain, plain]);
  });

  // An orphan may stand next to an unrelated agent or to a sibling orphan; an elbow there would
  // claim a parent that is not on screen.
  it('leaves a fork whose parent is not directly above it a plain row', () => {
    const rows = [session({ id: 'other' }), fork('o1', 'gone'), fork('o2', 'gone')];
    expect(branchMarks(rows, known)).toEqual([plain, plain, plain]);
  });
});
