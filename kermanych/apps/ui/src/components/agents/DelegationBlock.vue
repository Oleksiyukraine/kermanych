<template>
  <!-- A `delegate_task` call in «Лог» (docs/specs/2026-12-24-agent-task-delegation.md, decision 3):
       one quiet row while it runs, the ordinary tool row when it was refused, else the card. -->
  <div v-if="entry.status === 'pending'" class="delegation-coming mono"><KSpinner :size="10" />{{ t('agents.delegation.coming') }}</div>
  <KToolRow v-else-if="entry.status === 'error'" :entry="entry" :session-id="sessionId" :expand-all="expandAll" />
  <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="4" :label="t('agents.delegation.loading')" />
  <template v-else-if="phase === 'blank'"></template>
  <DelegationCard v-else-if="delegation" :delegation="delegation" />
  <KToolRow v-else :entry="entry" :session-id="sessionId" :expand-all="expandAll" />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { TranscriptEntry } from '@kermanych/core';
import type { ExpandAllCommand } from '../../lib/expand-all';
import { delegationOfCall } from '../../lib/delegation';
import { useDelegations } from '../../composables/useDelegations';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KToolRow from 'components/kit/KToolRow.vue';
import DelegationCard from './DelegationCard.vue';

const props = defineProps<{ entry: Extract<TranscriptEntry, { kind: 'tool' }>; sessionId: string; expandAll: ExpandAllCommand }>();
const { t } = useI18n();
const { list, phase } = useDelegations(() => props.sessionId);
const delegation = computed(() => delegationOfCall(props.entry, list.value));
</script>

<style scoped lang="scss">
.delegation-coming {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--k-muted);
}
</style>
