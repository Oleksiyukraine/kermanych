<template>
  <span class="k-feature-port-mark mono" :class="{ 'k-feature-port-mark--icon': iconOnly }" v-tip="t('kit.featurePortMark.tip')" :aria-label="t('kit.featurePortMark.tip')">
    <KIcon name="featurePort" />
    <span v-if="!iconOnly" class="k-feature-port-mark__label" aria-hidden="true">{{ t('kit.featurePortMark.label') }}</span>
  </span>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import KIcon from './KIcon.vue';

// «Перенесення фічі» on a card or a header (docs/specs/2026-12-15-feature-port-guide.md): this
// task's agent reads the code without a branch and writes an anonymised guide. The sibling of
// KInvestigationMark, in the same place and shape, with the mark the «Нова задача» menu shows for
// the option. `iconOnly` drops the word where the row is tight (KSessionCard); the tooltip names it.
defineProps<{ iconOnly?: boolean }>();
const { t } = useI18n();
</script>

<style scoped lang="scss">
.k-feature-port-mark {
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

.k-feature-port-mark--icon {
  padding: 2px;
}
</style>
