<template>
  <span class="k-marketer-mark mono" :class="{ 'k-marketer-mark--icon': iconOnly }" v-tip="t('kit.marketerMark.tip')" :aria-label="t('kit.marketerMark.tip')">
    <KIcon name="marketer" />
    <span v-if="!iconOnly" class="k-marketer-mark__label" aria-hidden="true">{{ t('kit.marketerMark.label') }}</span>
  </span>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import KIcon from './KIcon.vue';

// «Маркетолог» on a card or a header (docs/specs/2026-12-02-marketer-agent.md, decision 13): this
// task's agent analyses how people use the product or sets its tracking up. The sibling of
// KAnalysisMark, in the same place and shape, with the chart the «Нова задача» menu shows for the
// option. `iconOnly` drops the word where the row is tight (KSessionCard); the tooltip names it.
defineProps<{ iconOnly?: boolean }>();
const { t } = useI18n();
</script>

<style scoped lang="scss">
.k-marketer-mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  padding: 2px 6px 2px 4px;
  border-radius: var(--k-r-pill);
  background: color-mix(in srgb, var(--k-accent) 14%, transparent);
  color: var(--k-accent);
  font-size: var(--k-fs-xs);
  line-height: 1;
  white-space: nowrap;
  --k-icon-size: var(--k-icon-xs);
}

.k-marketer-mark--icon {
  padding: 2px;
}
</style>
