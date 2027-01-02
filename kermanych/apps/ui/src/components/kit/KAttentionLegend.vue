<template>
  <ul class="k-legend">
    <li v-for="row in ROWS" :key="row.key" class="k-legend__row">
      <span class="k-legend__mark"><KAttentionBadge :attention="row.attention" still /></span>
      <span>{{ t(`kit.attentionLegend.${row.key}`) }}</span>
    </li>
  </ul>
</template>

<script setup lang="ts">
// What each mark beside a project means: the badge itself, drawn by KAttentionBadge, next to its
// meaning. Shown in «Налаштування → Сповіщення» and beside the status dots in the kit gallery.
import { useI18n } from 'vue-i18n';
import KAttentionBadge from './KAttentionBadge.vue';
import { NO_ATTENTION, type Attention } from '../../lib/attention';

const { t } = useI18n();

const ROWS: readonly { key: string; attention: Attention }[] = [
  { key: 'input', attention: { ...NO_ATTENTION, input: 1 } },
  { key: 'proposal', attention: { ...NO_ATTENTION, proposal: 1 } },
  { key: 'running', attention: { ...NO_ATTENTION, running: 2 } },
  { key: 'error', attention: { ...NO_ATTENTION, error: 1 } },
  { key: 'flag', attention: { ...NO_ATTENTION, running: 2, error: 1 } },
  { key: 'result', attention: { ...NO_ATTENTION, result: 1 } },
];
</script>

<style scoped lang="scss">
.k-legend {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
}

.k-legend__row {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
}

// One column for pills, dot and ring alike.
.k-legend__mark {
  display: inline-flex;
  flex: none;
  justify-content: center;
  width: 20px;
}
</style>
