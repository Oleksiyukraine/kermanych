import { computed, watch, type ComputedRef } from 'vue';
import type { Delegation } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useLoadPhase, type LoadPhase } from './useLoadPhase';

/**
 * A session's delegations, read the first time something shows them and again after a reconnect
 * dropped them; `delegation_update` keeps them current between.
 */
export function useDelegations(sessionId: () => string): { list: ComputedRef<Delegation[]>; phase: ComputedRef<LoadPhase> } {
  const store = useOrchestrator();
  const read = computed(() => store.delegations[sessionId()]);
  watch(
    [sessionId, () => !read.value],
    ([id, missing]) => {
      if (missing) void store.loadDelegations(id);
    },
    { immediate: true },
  );
  return { list: computed(() => read.value ?? []), phase: useLoadPhase(() => !read.value) };
}
