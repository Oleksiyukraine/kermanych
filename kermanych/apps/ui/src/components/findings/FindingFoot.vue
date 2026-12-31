<template>
  <div class="finding-foot mono">
    <template v-if="finding.status === 'open'">
      <button type="button" class="finding-foot__action" @click="emit('file')">{{ t('agents.findings.file') }}</button>
      <button
        type="button"
        class="finding-foot__action finding-foot__action--quiet"
        :disabled="busy"
        :aria-busy="busy || undefined"
        @click="emit('dismiss')"
      ><KSpinner v-if="busy" :size="10" /> {{ t('agents.findings.dismiss') }}</button>
    </template>
    <FindingState v-else-if="showState" :finding="finding" :card-title="cardTitle" />
    <!-- However it was closed, that can be taken back; a filed one is still its card's. -->
    <button
      v-if="finding.status === 'resolved' || finding.status === 'dismissed'"
      type="button"
      class="finding-foot__action finding-foot__action--quiet"
      :disabled="busy"
      :aria-busy="busy || undefined"
      @click="emit('reopen')"
    ><KSpinner v-if="busy" :size="10" /> {{ t('agents.findings.reopen') }}</button>
    <slot />
  </div>
</template>

<script setup lang="ts">
// A finding's foot: «Створити задачу →» and «Відхилити» while it is open, «Повернути до відкритих»
// once it is closed, where it went once decided (FindingState.vue) — unless the host shows that
// elsewhere (`show-state` false: the inbox names it in the row's head). The default slot adds the
// host's own links after them.
import { useI18n } from 'vue-i18n';
import type { AgentFinding } from '@kermanych/core';
import KSpinner from 'components/kit/KSpinner.vue';
import FindingState from './FindingState.vue';

withDefaults(
  defineProps<{
    finding: AgentFinding;
    cardTitle?: string | undefined;
    /** A decision on this finding is being saved. */
    busy: boolean;
    showState?: boolean;
  }>(),
  { showState: true },
);
const emit = defineEmits<{ file: []; dismiss: []; reopen: [] }>();

const { t } = useI18n();
</script>

<style scoped lang="scss">
.finding-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  font-size: 12px;

  .finding-foot__action {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 0;
    border: none;
    background: transparent;
    color: var(--k-accent);
    font: inherit;
    cursor: pointer;

    &:hover { text-decoration: underline; }
    &:disabled { opacity: 0.5; cursor: default; text-decoration: none; }
    &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
  }

  .finding-foot__action--quiet {
    color: var(--k-muted);

    &:hover { color: var(--k-text); }
  }
}
</style>
