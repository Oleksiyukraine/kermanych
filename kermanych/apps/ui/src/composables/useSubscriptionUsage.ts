import { onMounted, onUnmounted, ref, shallowRef, type Ref } from 'vue';
import type { SubscriptionUsage } from '@kermanych/core';
import { api } from '../lib/api';
import { useAuth } from '../stores/auth';

export interface SubscriptionUsagePoll {
  usage: Ref<SubscriptionUsage | undefined>;
  /**
   * The latest poll failed. With `usage` still `undefined` this is «asked, no answer» — a
   * caller showing a skeleton until the first answer stops it here instead of spinning while
   * the api is down.
   */
  failed: Ref<boolean>;
}

/**
 * The newest answer any caller's poll got, for a reader that must not ask on its own: ЦУК's context
 * (docs/specs/2027-01-02-cuk-work-state-digest.md, decision 3). The shell's chip (MainLayout) polls
 * for as long as the app is open. `undefined` until the first answer.
 */
export const lastSubscriptionUsage = shallowRef<SubscriptionUsage | undefined>(undefined);

// The provider plan behind this machine's agents, polled while the caller is mounted. The
// api answers from a one-minute cache (apps/api/src/usage/usage.service.ts), so polling at
// the same cadence costs one `omp usage` per minute and no more.
//
// Two deliberate silences:
//   * the first read waits for `auth.ready` — the local api is guarded, and an unauthorised
//     read there signs the user out (stores/auth.ts installs that handler);
//   * a failed poll keeps the previous value instead of blanking the chip. A dropped api
//     connection is not news about the plan.
export function useSubscriptionUsage(intervalMs = 60_000): SubscriptionUsagePoll {
  const usage = ref<SubscriptionUsage | undefined>(undefined);
  const failed = ref(false);
  const auth = useAuth();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  async function poll(): Promise<void> {
    try {
      const next = await api.subscriptionUsage();
      lastSubscriptionUsage.value = next;
      if (stopped) return;
      usage.value = next;
      failed.value = false;
    } catch {
      /* api down or restarting — keep the last known figures */
      if (!stopped) failed.value = true;
    }
  }

  onMounted(async () => {
    await auth.ready;
    if (stopped) return;
    void poll();
    timer = setInterval(() => void poll(), intervalMs);
  });

  onUnmounted(() => {
    stopped = true;
    clearInterval(timer);
  });

  return { usage, failed };
}
