import { describe, expect, it } from 'vitest';
import { emptyPrLoopCi, type PrLoopState } from '@kermanych/core';
import { prLoopEvents } from '../src/stores/pr-loop';

function state(over: Partial<PrLoopState> = {}): PrLoopState {
  return {
    sessionId: 's',
    pr: { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' },
    ci: emptyPrLoopCi(),
    review: { decision: 'none', pending: 0, untrusted: [] },
    mergeable: 'unknown',
    loop: { mode: 'auto', round: 0, maxRounds: 3, phase: 'idle' },
    checkedAt: '2026-12-31T12:00:00Z',
    ...over,
  };
}

// docs/specs/2026-12-31-auto-close-merged-sessions.md
describe('prLoopEvents: the merge', () => {
  const merged = (over: Partial<PrLoopState> = {}): PrLoopState =>
    state({ pr: { number: 7, url: 'https://github.com/o/r/pull/7', state: 'merged' }, loop: { mode: 'auto', round: 0, maxRounds: 3, phase: 'ended' }, ...over });
  const { pr: _pr, ...offline } = state({ unavailable: 'offline' });

  it('is told once, whatever became of the session', () => {
    for (const afterMerge of ['closed', 'off', 'uncommitted'] as const) {
      expect(prLoopEvents(state(), merged({ afterMerge }))).toEqual(['merged']);
      expect(prLoopEvents(merged({ afterMerge }), merged({ afterMerge }))).toEqual([]);
    }
  });

  it('is told after a read the host did not answer', () => {
    expect(prLoopEvents(offline, merged({ afterMerge: 'closed' }))).toEqual(['merged']);
  });

  it('is not told of a merge the api only found, nor of a PR closed without one', () => {
    expect(prLoopEvents(offline, merged())).toEqual([]);
    expect(prLoopEvents(state(), state({ pr: { number: 7, url: 'u', state: 'closed' } }))).toEqual([]);
  });
});
