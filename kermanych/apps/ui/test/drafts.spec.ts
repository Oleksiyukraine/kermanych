// @vitest-environment happy-dom
// stores/drafts.ts reads the account's drafts from one localStorage entry when it is created, so
// every case starts a fresh store over the storage it sets up — the way the app reads it on a restart.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';
import * as drafts from '../src/stores/drafts';

vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
const KEY = 'kermanych.drafts.u1';

// Writes are debounced and flushed when the page goes away, as on a reload or quit.
function leavePage(): void {
  window.dispatchEvent(new Event('pagehide'));
}

function freshDrafts(): typeof drafts {
  leavePage();
  setActivePinia(createPinia());
  return drafts;
}

// A write a case left pending lands before the next case clears the storage.
afterEach(leavePage);
beforeEach(() => localStorage.clear());

describe('useDraft', () => {
  it('writes storage once typing pauses, not per keystroke', () => {
    vi.useFakeTimers();
    try {
      const { useDraft } = freshDrafts();
      const text = ref('');
      useDraft({ text }).bind('session:a', { text: '' });
      text.value = 'h';
      text.value = 'hi';
      expect(localStorage.getItem(KEY)).toBeNull();
      vi.advanceTimersByTime(300);
      expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')['session:a'].fields).toEqual({ text: 'hi' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps each target its own text when the form switches between them', () => {
    const { useDraft } = freshDrafts();
    const text = ref('');
    const d = useDraft({ text });
    d.bind('session:a', { text: '' });
    text.value = 'for a';
    d.bind('session:b', { text: '' });
    expect(text.value).toBe('');
    text.value = 'for b';
    d.bind('session:a', { text: '' });
    expect(text.value).toBe('for a');
    d.bind('session:b', { text: '' });
    expect(text.value).toBe('for b');
  });

  it('survives a restart and is gone once the text is back to what the form opened with', () => {
    let lib = freshDrafts();
    const text = ref('');
    lib.useDraft({ text }).bind('session:a', { text: '' });
    text.value = 'half a thought';

    lib = freshDrafts();
    expect(lib.hasDraft('session:a')).toBe(true);
    const again = ref('');
    lib.useDraft({ text: again }).bind('session:a', { text: '' });
    expect(again.value).toBe('half a thought');

    again.value = ''; // sent: the composer empties
    expect(lib.hasDraft('session:a')).toBe(false);
    expect(freshDrafts().hasDraft('session:a')).toBe(false);
  });

  it('drops a card draft typed against text the card no longer has', () => {
    const { useDraft, hasDraft } = freshDrafts();
    const title = ref('');
    const description = ref('');
    const d = useDraft({ title, description });
    d.bind('task:1', { title: 'Fix login', description: 'old' });
    description.value = 'old, and more';
    d.bind(null, { title: '', description: '' });

    // A teammate rewrote the description meanwhile.
    d.bind('task:1', { title: 'Fix login', description: 'new' });
    expect(description.value).toBe('new');
    expect(hasDraft('task:1')).toBe(false);
  });

  it('stores nothing while unbound and nothing after discard', () => {
    const { useDraft, hasDraft } = freshDrafts();
    const text = ref('');
    const d = useDraft({ text });
    d.bind(null, { text: 'selection' });
    text.value = 'selection, edited';
    d.bind('task-new:p', { text: '' });
    text.value = 'new card';
    d.discard();
    text.value = 'after save';
    expect(hasDraft('task-new:p')).toBe(false);
    leavePage();
    expect(localStorage.getItem(KEY)).toBe('{}');
  });

  it('forgets a draft untouched for over thirty days', () => {
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    localStorage.setItem(
      KEY,
      JSON.stringify({
        'session:old': { fields: { text: 'stale' }, base: { text: '' }, at: old },
        'session:new': { fields: { text: 'fresh' }, base: { text: '' }, at: Date.now() },
      }),
    );
    const { hasDraft } = freshDrafts();
    expect(hasDraft('session:old')).toBe(false);
    expect(hasDraft('session:new')).toBe(true);
  });
});
