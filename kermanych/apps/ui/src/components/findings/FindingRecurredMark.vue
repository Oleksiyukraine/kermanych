<template>
  <span v-tip="t('agents.findings.recurred.tip')" class="finding-recurred mono">{{ t('agents.findings.recurred.mark') }}</span>
</template>

<script setup lang="ts">
// «повторилось» in the head of a finding that another session saw again after it was resolved
// (docs/specs/2026-12-31-findings-resolve-on-merge.md); what had closed it is in FindingBody.
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<style scoped lang="scss">
.finding-recurred {
  flex: none;
  font-size: 11px;
  color: var(--k-warning);
}
</style>
