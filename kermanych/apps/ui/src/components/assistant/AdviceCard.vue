<template>
  <!-- A «Порада» on «Центр сповіщень»'s board (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md,
       decision 6): how fully a project is set up. Like a schedule slip (ScheduleSlipCard): the card
       opens its list over the console (SetupAdviceView); the answers under it are their own controls. -->
  <article class="adc" :class="{ 'adc--new': !advice.seen, 'adc--open': open }" :aria-label="heading">
    <button class="adc__main" type="button" :aria-current="open || undefined" @click="openList">
      <span class="adc__top">
        <span class="adc__name mono">{{ heading }}</span>
        <span class="adc__when mono">{{ renderTime(t, relativeTime(advice.at, now)) }}</span>
      </span>
      <span class="adc__text">{{ setupAdviceText(t, advice, project) }}</span>
    </button>
    <div class="adc__actions">
      <KBtn variant="ghost" :loading="later.busy.value" :disabled="dismiss.busy.value" :title="t('cuk.advice.laterTip')" @click="later.run()">
        {{ t('cuk.advice.later') }}
      </KBtn>
      <KBtn variant="ghost" :loading="dismiss.busy.value" :disabled="later.busy.value" :title="t('cuk.advice.dismissTip')" @click="dismiss.run()">
        {{ t('cuk.advice.dismiss') }}
      </KBtn>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { SetupAdvice } from '@kermanych/core';
import { useAdvice } from 'stores/advice';
import { useNotificationCenter } from 'stores/notification-center';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useNow } from '../../composables/useNow';
import { setupAdviceText } from '../../lib/advice';
import { relativeTime, renderTime } from '../../lib/time';
import KBtn from 'components/kit/KBtn.vue';

const props = defineProps<{ advice: SetupAdvice }>();

const { t } = useI18n();
const nc = useNotificationCenter();
const store = useAdvice();
const projects = useProjects();
const local = useOrchestrator();
const now = useNow(60_000);

const project = computed(
  () => projects.byId.get(props.advice.projectId)?.name ?? local.projects.find((p) => p.id === props.advice.projectId)?.name ?? '',
);
const heading = computed(() => t('cuk.advice.setupHead', { project: project.value }));
const open = computed(() => nc.openSetupProjectId === props.advice.projectId);

function openList(): void {
  store.act(props.advice, 'open');
  nc.openSetup(props.advice.projectId);
}

const later = useAsyncAction(() => store.later(props.advice));
const dismiss = useAsyncAction(() => store.dismiss(props.advice));
</script>

<style scoped lang="scss">
// The schedule slip's paper (ScheduleSlipCard .ssc).
.adc {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: var(--k-sp-2) var(--k-sp-3) var(--k-sp-2) calc(var(--k-sp-3) + 3px);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  background: var(--k-surface);
  box-shadow: var(--k-shadow-card);
  color: var(--k-text);
}

.adc--new::before {
  content: '';
  position: absolute;
  top: 6px;
  bottom: 6px;
  left: 0;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--k-accent);
}

.adc--open {
  border-color: var(--k-accent);
}

.adc__main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover .adc__name,
  &:focus-visible .adc__name {
    text-decoration: underline;
  }

  &:focus-visible {
    outline: none;
    box-shadow: var(--k-glow-focus);
  }
}

.adc__top {
  display: flex;
  align-items: baseline;
  gap: var(--k-sp-1);
  min-width: 0;
}

.adc__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-semibold);
}

.adc__when {
  flex: none;
  margin-left: auto;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.adc__text {
  font-size: var(--k-fs-sm);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.adc__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-1);
  margin-top: 2px;
}
</style>
