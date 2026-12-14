// @vitest-environment happy-dom
// lib/prompt-history.ts reads its list from localStorage at import, so every case imports a fresh
// module over the storage it sets up — the way the app reads it after a restart.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as History from '../src/lib/prompt-history';
import { acceptPrediction, typedInto, wantsPrediction } from '../src/lib/word-prediction';

async function fresh(): Promise<typeof History> {
  vi.resetModules();
  return import('../src/lib/prompt-history');
}

beforeEach(() => localStorage.clear());

describe('rememberPrompt', () => {
  it('keeps prompts newest first, moves a repeat to the top, and survives a restart', async () => {
    let lib = await fresh();
    lib.rememberPrompt('first');
    lib.rememberPrompt('  second  ');
    lib.rememberPrompt('first');
    expect(lib.promptHistory()).toEqual(['first', 'second']);
    lib = await fresh();
    expect(lib.promptHistory()).toEqual(['first', 'second']);
  });

  it('skips blank and oversized prompts and drops the oldest past the limit', async () => {
    const lib = await fresh();
    lib.rememberPrompt('   ');
    lib.rememberPrompt('x'.repeat(lib.HISTORY_ENTRY_MAX + 1));
    expect(lib.promptHistory()).toEqual([]);
    for (let i = 0; i <= lib.HISTORY_LIMIT; i++) lib.rememberPrompt(`p${i}`);
    expect(lib.promptHistory()).toHaveLength(lib.HISTORY_LIMIT);
    expect(lib.promptHistory()[0]).toBe(`p${lib.HISTORY_LIMIT}`);
    expect(lib.promptHistory()).not.toContain('p0');
  });

  it('ignores an unreadable stored value', async () => {
    localStorage.setItem('kermanych.promptHistory', '{"not":"a list"}');
    const lib = await fresh();
    expect(lib.promptHistory()).toEqual([]);
  });
});

describe('searchHistory', () => {
  it('needs every word, in any case and order', async () => {
    const { searchHistory } = await fresh();
    const list = ['Fix the failing test', 'run the build', 'Test the login flow'];
    expect(searchHistory(list, 'test')).toEqual(['Fix the failing test', 'Test the login flow']);
    expect(searchHistory(list, 'login TEST')).toEqual(['Test the login flow']);
    expect(searchHistory(list, '  ')).toEqual(list);
  });
});

describe('historyStep', () => {
  const list = ['newest', 'middle', 'oldest'];

  it('walks back from the draft and forward to it again', async () => {
    const { historyStep } = await fresh();
    expect(historyStep(list, -1, 'draft', 'older', 'draft')).toEqual({ index: 0, text: 'newest' });
    expect(historyStep(list, 0, 'newest', 'older', 'draft')).toEqual({ index: 1, text: 'middle' });
    expect(historyStep(list, 2, 'oldest', 'older', 'draft')).toBeNull();
    expect(historyStep(list, 1, 'middle', 'newer', 'draft')).toEqual({ index: 0, text: 'newest' });
    expect(historyStep(list, 0, 'newest', 'newer', 'draft')).toEqual({ index: -1, text: 'draft' });
    expect(historyStep(list, -1, 'draft', 'newer', 'draft')).toBeNull();
  });

  it('skips an entry equal to the text on screen, so a step always changes it', async () => {
    const { historyStep } = await fresh();
    // The draft is the message just sent (a failed send handed it back).
    expect(historyStep(list, -1, 'newest', 'older', 'newest')).toEqual({ index: 1, text: 'middle' });
  });
});

describe('word prediction rules', () => {
  it('asks only with the caret at the end of a word', () => {
    expect(wantsPrediction('please fix the fail', 19, 19)).toBe(true);
    expect(wantsPrediction('виправ тес', 10, 10)).toBe(true);
    expect(wantsPrediction('please fix ', 11, 11)).toBe(false);
    expect(wantsPrediction('please fix the fail', 5, 5)).toBe(false);
    expect(wantsPrediction('please fix the fail', 0, 19)).toBe(false);
    expect(wantsPrediction('', 0, 0)).toBe(false);
  });

  it('keeps the rest while the operator types the suggestion, and tells taking it from passing it', () => {
    expect(typedInto('the fail', 'ing', 'the faili')).toEqual({ kind: 'kept', rest: 'ng' });
    expect(typedInto('the fail', 'ing', 'the failing')).toEqual({ kind: 'done' });
    expect(typedInto('the fail', 'ing', 'the faile')).toEqual({ kind: 'missed' });
    expect(typedInto('the fail', 'ing', 'the fai')).toEqual({ kind: 'missed' });
  });

  it('accepts with a space on Tab and without on →', () => {
    expect(acceptPrediction('the fail', 'ing', true)).toBe('the failing ');
    expect(acceptPrediction('the fail', 'ing', false)).toBe('the failing');
  });
});
