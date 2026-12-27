// apps/ui/src/stores/advice.ts
// «Поради» on this machine (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the cards
// «Центр сповіщень» shows and the answers to them. All of it is the local api's, mirrored like the
// schedule slips: read on every socket (re)connect and on sign-in, then kept current by
// `advice_update`, which carries the whole list.
//
// A card that is new against the list already held is news: the listeners registered with
// `onAdvice` announce it (stores/notification-center.ts). What the first read brings is not.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { Advice } from '@kermanych/core';
import { api } from '../lib/api';
import { track } from '../lib/telemetry';
import { useAuth } from './auth';
import { useOrchestrator } from './orchestrator';

/** What the operator did with a card or an item of its list (docs/analytics/tracking-plan.md). */
export type AdviceAction = 'view' | 'open' | 'later' | 'dismiss' | 'mute_item';

export const useAdvice = defineStore('advice', () => {
  const local = useOrchestrator();
  const auth = useAuth();

  // `undefined` until the first read answers (README «Async states»).
  const list = ref<Advice[] | undefined>(undefined);
  const loadError = ref('');
  const listeners = new Set<(advice: Advice) => void>();

  /** Called for every card raised while the app runs, a card raised again included. */
  function onAdvice(fn: (advice: Advice) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function apply(next: Advice[]): void {
    const before = list.value;
    list.value = next;
    if (!before) return;
    const known = new Map(before.map((a) => [a.id, a.at]));
    for (const a of next) if (!a.seen && known.get(a.id) !== a.at) for (const fn of listeners) fn(a);
  }

  // Only the newest answer paints: `advice_update` is the whole list, so it outdates a read in flight.
  let reads = 0;
  async function load(): Promise<void> {
    if (!auth.user) return;
    const mine = ++reads;
    try {
      const { advice } = await api.advice();
      if (mine !== reads) return;
      loadError.value = '';
      apply(advice);
    } catch (e) {
      if (mine === reads) loadError.value = e instanceof Error ? e.message : String(e);
    }
  }

  local.onServerEvent((e) => {
    if (e.type === 'snapshot') void load();
    else if (e.type === 'advice_update') {
      reads++;
      loadError.value = '';
      apply(e.advice);
    }
  });

  let started = false;
  /** Follow the signed-in user for the life of the app. Idempotent. */
  function start(): void {
    if (started) return;
    started = true;
    watch(
      () => auth.user?.id,
      (uid) => {
        reads++;
        list.value = undefined;
        loadError.value = '';
        if (uid) void load();
      },
      { immediate: true },
    );
  }

  // Seen is a mark, flipped here at once; a refused write puts the cards back to new.
  async function markSeen(ids: readonly string[]): Promise<void> {
    const unseen = new Set(ids.filter((id) => list.value?.some((a) => a.id === id && !a.seen)));
    if (!unseen.size) return;
    const flip = (seen: boolean) => (list.value = list.value?.map((a) => (unseen.has(a.id) ? { ...a, seen } : a)));
    flip(true);
    try {
      await api.markAdviceSeen([...unseen]);
    } catch (e) {
      flip(false);
      throw e;
    }
  }

  function act(advice: Advice, action: AdviceAction): void {
    track('advice_action', { kind: advice.kind, code: advice.code, action });
  }

  function drop(id: string): void {
    list.value = list.value?.filter((a) => a.id !== id);
  }

  /** «Пізніше»: the card hides for two weeks. */
  async function later(advice: Advice): Promise<void> {
    await api.adviceLater(advice.id);
    act(advice, 'later');
    drop(advice.id);
  }

  /** «Не цікаво» on the card: no more of it for this project, or no more of this tip. */
  async function dismiss(advice: Advice): Promise<void> {
    await api.dismissAdvice(advice.id);
    act(advice, 'dismiss');
    drop(advice.id);
  }

  return { list, loadError, onAdvice, start, load, markSeen, act, later, dismiss };
});
