<template>
  <span class="k-investigation-mark mono" :class="{ 'k-investigation-mark--icon': iconOnly }" v-tip="t('kit.investigationMark.tip')" :aria-label="t('kit.investigationMark.tip')">
    <KIcon name="investigation" />
    <span v-if="!iconOnly" class="k-investigation-mark__label" aria-hidden="true">{{ t('kit.investigationMark.label') }}</span>
  </span>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import KIcon from './KIcon.vue';

// «Розслідування» on a card or a header (docs/specs/2026-12-14-investigation-card.md, decision
// 14): this task's agent reads the data and the code without a branch. The sibling of
// KMarketerMark, in the same place and shape, with the mark the «Нова задача» menu shows for the
// option. `iconOnly` drops the word where the row is tight (KSessionCard); the tooltip names it.
defineProps<{ iconOnly?: boolean }>();
const { t } = useI18n();
</script>

<style scoped lang="scss">
.k-investigation-mark {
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

.k-investigation-mark--icon {
  padding: 2px;
}
</style>
