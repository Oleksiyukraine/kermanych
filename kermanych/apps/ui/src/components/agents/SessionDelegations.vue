<template>
  <!-- «Доручення» of a session: every task its agent handed over, the ones that wait for a decision first. -->
  <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="3" :label="t('agents.delegation.loading')" />
  <!-- The tab exists only where there are delegations, so an empty list is a read that failed. -->
  <div v-else-if="phase === 'ready' && !list.length" class="delegations delegations--failed" role="alert">
    <span>{{ t('agents.delegation.loadFailed') }}</span>
    <KBtn :loading="retry.busy.value" @click="retry.run()">{{ t('agents.delegation.retry') }}</KBtn>
  </div>
  <div v-else-if="phase === 'ready'" class="delegations">
    <DelegationCard v-for="d in ordered" :key="d.id" :delegation="d" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useDelegations } from '../../composables/useDelegations';
import { delegationsOrder } from '../../lib/delegation';
import { useOrchestrator } from 'stores/orchestrator';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import DelegationCard from './DelegationCard.vue';

const props = defineProps<{ sessionId: string }>();
const { t } = useI18n();
const { list, phase } = useDelegations(() => props.sessionId);
const store = useOrchestrator();
const retry = useAsyncAction(() => store.loadDelegations(props.sessionId));
const ordered = computed(() => delegationsOrder(list.value));
</script>

<style scoped lang="scss">
.delegations {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.delegations--failed { align-items: flex-start; font-size: 12.5px; color: var(--k-muted); }
</style>
