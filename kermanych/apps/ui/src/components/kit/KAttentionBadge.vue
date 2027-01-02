<template>
  <span v-if="level !== 'idle'" class="k-att" :class="[`k-att--${level}`, { 'k-att--still': still }]" aria-hidden="true"
    >{{ digits }}<span v-if="flagged" class="k-att__flag"></span
  ></span>
</template>

<script setup lang="ts">
// The sidebar's «does this need me» mark, shared by the project rows (KRailItem) and the
// workspace rows (KWorkspaceRow) so the two speak one language. It shows the TOP state of
// the tally (lib/attention.ts orders them); the row's tooltip lists the rest.
//
// Colours are the states' own (tokens.css, `--k-state-*`), the same ones KStatusDot and KStatusLine
// wear; KAttentionLegend explains them.
//
//   input    warning pill with the count, pulsing — an agent waits for an answer
//   proposal the same colour, a pill with an outline — proposed tasks wait for a decision
//   running  blue pill with the count — agents at work
//   error    danger dot — crashed or conflicted; on a pill's corner when a pill is the mark
//   result   warning ring, no fill — a finished result nobody has opened yet
//   idle     nothing at all, so colour only appears where something is happening
//
// aria-hidden: a bare digit reads as noise; the row's label carries the full breakdown.
import { computed } from 'vue';
import { flagsError, levelOf, type Attention } from '../../lib/attention';

// `still` stops the `input` pulse: the header switcher's summary mark sits beside work the
// operator chose to focus on, and a blinking pill there is a pull away from it. The colour
// still says «somebody asks».
const props = defineProps<{ attention: Attention; still?: boolean }>();

const level = computed(() => levelOf(props.attention));
const flagged = computed(() => flagsError(props.attention));
// Only the pills carry a number. The dot and the ring are presence marks: «something is
// broken» and «something to read» are what the operator acts on, not how many.
const digits = computed(() =>
  level.value === 'input' || level.value === 'proposal' || level.value === 'running' ? String(props.attention[level.value]) : '',
);
</script>

<style scoped lang="scss">
// One 16px pill box for the counted states: one digit lands on the min-width (a circle),
// two or more grow it sideways. `--k-on-accent` is the token for text on a saturated fill
// and flips with the theme, so the digits read on the bright dark-theme fills and the dark
// light-theme ones alike.
.k-att {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 var(--k-sp-1);
  border-radius: var(--k-r-pill);
  color: var(--k-on-accent);
  font-family: var(--k-font-mono);
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-semibold);
  line-height: 1;
}

.k-att--running {
  background: var(--k-state-running);
}

// Needs the operator like `--input`, but no agent sits idle for it: outlined and still.
.k-att--proposal {
  box-sizing: border-box;
  padding: 0 calc(var(--k-sp-1) - 1.5px);
  border: 1.5px solid var(--k-state-waiting);
  color: var(--k-state-waiting);
}

// The one mark that moves: it is the only state where an agent sits idle until the operator
// answers, and the house pulse (KStatusDot, KToolRow) is what «look here» reads as.
.k-att--input {
  background: var(--k-state-waiting);
  animation: k-att-pulse 1.1s ease-in-out infinite;
}

.k-att--still {
  animation: none;
}

// The two presence marks share the 7px footprint the old idle dot had.
.k-att--error,
.k-att--result {
  min-width: 0;
  width: 7px;
  height: 7px;
  padding: 0;
}

.k-att--error {
  background: var(--k-state-error);
}

// The error dot riding a pill: the same danger fill as `--error`, pinned to the top-right
// corner so the pill keeps its width and the row's 28px slot. The ring in the sidebar's
// background cuts it out of the pill's fill so red never bleeds into blue or orange.
.k-att__flag {
  position: absolute;
  top: -3px;
  right: -3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--k-state-error);
  box-shadow: 0 0 0 1.5px var(--k-bg);
}

// Framed, not filled — the «settled, look at it when you can» shape KStatusDot gives a review.
.k-att--result {
  background: transparent;
  border: 1.5px solid var(--k-state-waiting);
}

@keyframes k-att-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .k-att--input {
    animation: none;
  }
}
</style>
