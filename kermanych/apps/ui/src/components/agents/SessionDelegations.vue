<template>
  <!-- «Доручення» of a session: every task its agent handed over, the newest first. -->
  <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="3" :label="t('agents.delegation.loading')" />
  <div v-else-if="phase === 'ready'" class="delegations">
    <DelegationCard v-for="d in newestFirst" :key="d.id" :delegation="d" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useDelegations } from '../../composables/useDelegations';
import KSkeleton from 'components/kit/KSkeleton.vue';
import DelegationCard from './DelegationCard.vue';

const props = defineProps<{ sessionId: string }>();
const { t } = useI18n();
const { list, phase } = useDelegations(() => props.sessionId);
const newestFirst = computed(() => [...list.value].reverse());
</script>

<style scoped lang="scss">
.delegations {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
