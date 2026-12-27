<template>
  <!-- A card of «Поради» on «Центр сповіщень»'s board (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md).
       How fully a project is set up (decision 6): like a schedule slip (ScheduleSlipCard), the card
       opens its list over the console (SetupAdviceView). An unused feature (decision 9): the text
       says it all, and one button named after the place opens it. The answers are their own controls. -->
  <article class="adc" :class="{ 'adc--new': !advice.seen, 'adc--open': open }" :aria-label="heading">
    <component :is="setupOf ? 'button' : 'div'" class="adc__main" v-bind="setupOf ? { type: 'button', 'aria-current': open || undefined, onClick: openList } : {}">
      <span class="adc__top">
        <span class="adc__name mono">{{ heading }}</span>
        <span class="adc__when mono">{{ renderTime(t, relativeTime(advice.at, now)) }}</span>
      </span>
      <span class="adc__text">{{ adviceText(t, advice, project) }}</span>
    </component>
    <!-- A row of its own: beside the answers it leaves the 300 px column no room for them. -->
    <div v-if="place" class="adc__actions">
      <KBtn :loading="openTip.busy.value" :title="place.label" @click="openTip.run()">{{ placeName(place) }}</KBtn>
    </div>
    <div class="adc__actions">
      <KBtn variant="ghost" :loading="later.busy.value" :disabled="dismiss.busy.value" :title="t('cuk.advice.laterTip')" @click="later.run()">
        {{ t('cuk.advice.later') }}
      </KBtn>
      <KBtn
        variant="ghost"
        :loading="dismiss.busy.value"
        :disabled="later.busy.value"
        :title="t(setupOf ? 'cuk.advice.dismissTip' : 'cuk.advice.dismissTipTip')"
        @click="dismiss.run()"
      >
        {{ t('cuk.advice.dismiss') }}
      </KBtn>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import type { Advice } from '@kermanych/core';
import { useAdvice } from 'stores/advice';
import { useNotificationCenter } from 'stores/notification-center';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useNow } from '../../composables/useNow';
import { adviceText } from '../../lib/advice';
import { cukPlaces, featureTipPlace, placeName } from '../../lib/cuk-places';
import { openPlace } from '../../lib/open-place';
import { relativeTime, renderTime } from '../../lib/time';
import KBtn from 'components/kit/KBtn.vue';

const props = defineProps<{ advice: Advice }>();

const { t } = useI18n();
const router = useRouter();
const nc = useNotificationCenter();
const store = useAdvice();
const projects = useProjects();
const local = useOrchestrator();
const now = useNow(60_000);

// The project whose setup the card is about; undefined for a feature tip.
const setupOf = computed(() => (props.advice.kind === 'setup' ? props.advice.projectId : undefined));
const project = computed(() => {
  const id = props.advice.projectId;
  return id ? (projects.byId.get(id)?.name ?? local.projects.find((p) => p.id === id)?.name ?? '') : '';
});
const heading = computed(() => (setupOf.value ? t('cuk.advice.setupHead', { project: project.value }) : t('cuk.advice.tipHead')));
const open = computed(() => !!setupOf.value && nc.openSetupProjectId === setupOf.value);

function openList(): void {
  if (!setupOf.value) return;
  store.act(props.advice, 'open');
  nc.openSetup(setupOf.value);
}

const place = computed(() => {
  const { advice } = props;
  if (advice.kind !== 'feature') return undefined;
  const id = featureTipPlace(advice.code);
  return cukPlaces(t, { manager: false, projectId: advice.projectId ?? local.selectedProjectId }).find((p) => p.id === id);
});
const openTip = useAsyncAction(async () => {
  if (!place.value) return;
  store.act(props.advice, 'open');
  // Seen is a mark, not an action the operator waits for: a failed write leaves it new.
  void store.markSeen([props.advice.id]).catch(() => undefined);
  await openPlace(place.value, router, props.advice.projectId);
});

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

  &:hover .adc__name,
  &:focus-visible .adc__name {
    text-decoration: underline;
  }

  &:focus-visible {
    outline: none;
    box-shadow: var(--k-glow-focus);
  }
}

button.adc__main {
  cursor: pointer;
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
