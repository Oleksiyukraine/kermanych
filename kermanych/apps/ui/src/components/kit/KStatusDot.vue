<template>
  <span class="k-dot" :class="`k-dot--${kind}`" aria-hidden="true" />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { SessionStatus } from '@kermanych/core';

// A session's status as a 7px dot. Each state has ONE colour in the whole app (tokens.css,
// `--k-state-*`): KAttentionBadge and KStatusLine wear the same ones. Pass `shownStatus(session)`
// (core), so a turn that ended on a question reads as waiting.
//
// No tooltip on purpose: the dot is decoration that always sits beside the
// spelled-out status (board status cell, panel header, gallery row), so a bubble
// would only repeat the neighbouring word — in raw enum form at that.
const props = defineProps<{ status: SessionStatus }>();
type Kind = 'running' | 'waiting' | 'review' | 'paused' | 'done' | 'error' | 'cold';

const kind = computed<Kind>(() => {
  switch (props.status) {
    case 'thinking':
    case 'tool':
      return 'running';
    // The agent waits for an answer: filled, as the project's pill is.
    case 'waiting_input':
      return 'waiting';
    // Settled, but a human still owes it a review: framed, nothing is finished yet.
    case 'in_review':
      return 'review';
    // Stopped by the plan's usage limit: unfinished, but Kermanych continues it itself, so it
    // owes the operator nothing — warning, half-filled.
    case 'paused_limit':
      return 'paused';
    case 'done':
    case 'merged':
      return 'done';
    case 'conflict':
    case 'error':
      return 'error';
    case 'queued':
    case 'stopped':
    default:
      return 'cold';
  }
});
</script>

<style scoped lang="scss">
.k-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border: 1px solid var(--k-line-strong);
  background: var(--k-line-strong);
  border-radius: 50%;
  flex: none;
}

// running — filled, pulsing.
.k-dot--running {
  background: var(--k-state-running);
  border-color: var(--k-state-running);
  animation: k-dot-pulse 1.1s ease-in-out infinite;
}

// waiting — filled warning.
.k-dot--waiting {
  background: var(--k-state-waiting);
  border-color: var(--k-state-waiting);
}

// review — an empty ring in the same warning.
.k-dot--review {
  background: transparent;
  border-color: var(--k-state-waiting);
}

// paused — warning frame, lower half filled: part-way, picks up on its own.
.k-dot--paused {
  background: linear-gradient(to top, var(--k-state-waiting) 50%, transparent 50%);
  border-color: var(--k-state-waiting);
}

// done — success green filled.
.k-dot--done {
  background: var(--k-state-done);
  border-color: var(--k-state-done);
}

// error — danger red filled.
.k-dot--error {
  background: var(--k-state-error);
  border-color: var(--k-state-error);
}

// cold — grey outline, no fill.
.k-dot--cold {
  background: transparent;
  border-color: var(--k-line-strong);
}

@keyframes k-dot-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
</style>
