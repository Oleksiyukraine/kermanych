<script setup lang="ts">
// A session's status as a dot, in the desktop's state colours (tokens.css, `--k-state-*`): a
// question, a failure, work (pulsing), finished; the rest faint.
import { computed } from "vue";
import type { SessionStatus } from "@kermanych/core";
import { tierOf } from "../lib/list";

const props = defineProps<{ status: SessionStatus; stalled?: boolean }>();

const tone = computed(() => {
  const tier = tierOf({ status: props.status, ...(props.stalled ? { stalled: true as const } : {}) });
  if (tier === 0) return "ask";
  if (tier === 1) return "fail";
  if (tier === 3) return "work";
  return props.status === "done" || props.status === "in_review" || props.status === "merged" ? "ok" : "idle";
});
</script>

<template>
  <span class="dot" :class="`dot--${tone}`" aria-hidden="true" />
</template>

<style scoped>
.dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
  background: var(--k-faint);
}
.dot--ask {
  background: var(--k-state-waiting);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--k-state-waiting) 25%, transparent);
}
.dot--fail {
  background: var(--k-state-error);
}
.dot--work {
  background: var(--k-state-running);
  animation: pulse 1.4s ease-in-out infinite;
}
.dot--ok {
  background: var(--k-state-done);
}
</style>
