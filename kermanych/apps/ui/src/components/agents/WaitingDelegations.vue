<template>
  <div v-if="waiting" class="waiting-delegations" role="status">
    <span class="waiting-delegations__title">{{ t('agents.delegation.waiting', { n: waiting }, waiting) }}</span>
    <span v-if="waiting >= OPEN_DELEGATIONS_LIMIT">{{ t('agents.delegation.atLimit') }}</span>
    <KBtn variant="secondary" @click="emit('open')">{{ t('agents.delegation.open') }}</KBtn>
  </div>
</template>

<script setup lang="ts">
// The strip over the composer while proposed tasks wait for a decision
// (docs/specs/2027-01-02-surface-pending-delegations.md): the author's pane says so on «Лог» too, and at
// the limit why its agent proposes no more. The look is KUndelivered's.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { OPEN_DELEGATIONS_LIMIT, type Session } from '@kermanych/core';
import { waitingDelegations } from '@kermanych/core/status';
import KBtn from 'components/kit/KBtn.vue';

const props = defineProps<{ session: Session }>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
const waiting = computed(() => waitingDelegations(props.session));
</script>

<style scoped lang="scss">
.waiting-delegations {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 12px;
  font-family: var(--k-font-ui);
  font-size: 13px;
}
.waiting-delegations__title { color: var(--k-accent); font-weight: 500; }
</style>
