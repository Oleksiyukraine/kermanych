<template>
  <!-- The checkout's drift from its base (docs/specs/2026-12-14-investigation-card.md, decision 3):
       a session that reads the bound folder as it is — an investigation, a feature port — reads
       this code, so the form says so whenever the folder is not level with the base. A warning,
       never a block; nothing while level or unread. -->
  <p v-if="driftText" class="checkout-drift mono">{{ driftText }}</p>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { CheckoutState } from '@kermanych/core';
import { api } from '../../lib/api';

const props = defineProps<{ projectId: string }>();
const { t } = useI18n();

const checkout = ref<CheckoutState>();
// A newer project's read wins; an older reply is dropped.
let run = 0;
watch(
  () => props.projectId,
  async (id) => {
    const mine = ++run;
    checkout.value = undefined;
    const state = await api.projectCheckout(id).catch(() => undefined);
    if (mine === run) checkout.value = state;
  },
  { immediate: true },
);

const driftText = computed(() => {
  const c = checkout.value;
  if (!c?.ref || (!c.behind && !c.ahead)) return '';
  const branch = c.branch ?? t('taskEditor.investigation.detached');
  if (c.behind && c.ahead) return t('taskEditor.investigation.diverged', { branch, ref: c.ref, behind: c.behind, ahead: c.ahead });
  if (c.behind) return t('taskEditor.investigation.behind', { branch, ref: c.ref, n: c.behind }, c.behind);
  return t('taskEditor.investigation.ahead', { branch, ref: c.ref, n: c.ahead }, c.ahead);
});
</script>

<style scoped lang="scss">
.checkout-drift { margin: 0; font-size: 11.5px; color: var(--k-warning); overflow-wrap: anywhere; }
</style>
