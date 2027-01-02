<template>
  <div v-if="undelivered" class="k-undelivered" role="alert">
    <!-- A native session's Лог is its terminal, with no row for the message: it is quoted here. -->
    <div v-if="quote" class="k-undelivered__quote">
      <div v-if="undelivered.text.trim()" class="k-undelivered__text">{{ undelivered.text.trim() }}</div>
      <div class="k-undelivered__reason mono">{{ undelivered.reason }}</div>
    </div>
    <span class="k-undelivered__title">{{ t('kit.undelivered.title') }}</span>
    <KBtn variant="secondary" :loading="resend.busy.value" :disabled="discard.busy.value" @click="resend.run()">{{ t('kit.undelivered.resend') }}</KBtn>
    <KBtn variant="ghost" :loading="discard.busy.value" :disabled="resend.busy.value" :title="t('kit.undelivered.discardTip')" @click="discard.run()">{{ t('kit.undelivered.discard') }}</KBtn>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session } from '@kermanych/core';
import KBtn from './KBtn.vue';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useOrchestrator } from '../../stores/orchestrator';

// The message that waited for a slot and was not delivered
// (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md): send it again or put it away.
// The log shows the message and the reason; `quote` repeats them where there is no log.
const props = withDefaults(defineProps<{ session: Session; quote?: boolean }>(), { quote: false });

const { t } = useI18n();
const store = useOrchestrator();
const undelivered = computed(() => (props.session.status === 'merged' || props.session.archived ? undefined : props.session.undelivered));

const resend = useAsyncAction(async () => {
  // The api answers once the attempt is over (or waits for a slot): still undelivered means it failed again.
  const s = await store.resendUndelivered(props.session.id);
  if (s.undelivered) store.notify(t('kit.undelivered.failed', { reason: s.undelivered.reason }), 'error');
});
const discard = useAsyncAction(() => store.discardUndelivered(props.session.id));
</script>

<style scoped lang="scss">
.k-undelivered {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 14px;
  font-family: var(--k-font-ui);
  font-size: 13px;
}
.k-undelivered__title { color: var(--k-accent); font-weight: 500; }
.k-undelivered__quote {
  flex: 1 0 100%;
  padding: 8px 12px;
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-left: 2px solid var(--k-accent);
}
.k-undelivered__text { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 9em; overflow-y: auto; }
.k-undelivered__reason { margin-top: 4px; font-size: 12px; color: var(--k-muted); overflow-wrap: anywhere; }
</style>
