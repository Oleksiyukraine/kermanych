<template>
  <!-- How fully one project is set up, over the console (docs/specs/2026-12-25-cuk-setup-and-feature-
       advice.md, decisions 5 and 6): the list in three groups, each missing item with the button that
       opens its screen. Opened from the card in «Центр сповіщень» or from the project's sidebar
       menu, and read fresh every time. -->
  <section class="sav" :aria-labelledby="headingId">
    <header class="sav__head">
      <button
        ref="backEl"
        class="sav__back mono"
        type="button"
        :aria-label="t('cuk.notifications.entry.close')"
        v-tip="t('cuk.notifications.entry.close')"
        @click="emit('close')"
      >←</button>
      <h2 :id="headingId" class="sav__title mono">
        {{ setup ? t('cuk.setup.title', { project, done: setup.done, total: setup.total }) : t('cuk.setup.titleLoading', { project }) }}
      </h2>
    </header>
    <div v-if="setup" class="sav__bar" aria-hidden="true"><span :style="{ width: `${setup.total ? (100 * setup.done) / setup.total : 0}%` }"></span></div>

    <div class="sav__body">
      <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="8" />
      <div v-else-if="phase === 'ready' && error" class="sav__error" role="alert">
        <p>{{ t('cuk.setup.loadFailed', { error }) }}</p>
        <KBtn variant="ghost" :loading="read.busy.value" @click="read.run()">{{ t('cuk.notifications.retry') }}</KBtn>
      </div>
      <template v-else-if="phase === 'ready'">
        <section v-for="g in groups" :key="g.key" class="sav__group" :aria-labelledby="`${headingId}-${g.key}`">
          <h3 :id="`${headingId}-${g.key}`" class="sav__group-head mono">{{ t(`cuk.setup.groups.${g.key}`) }}</h3>
          <ul class="sav__list">
            <li v-for="item in g.items" :key="item.key" class="sav__row" :class="{ 'sav__row--muted': item.muted }">
              <span class="sav__mark" :class="`sav__mark--${item.state}`" role="img" :aria-label="t(`cuk.setup.state.${item.state}`)">
                {{ MARKS[item.state] }}
              </span>
              <span class="sav__words">
                <span class="sav__name">{{ t(`cuk.setup.items.${item.key}.label`) }}</span>
                <span class="sav__line">{{ item.muted ? t('cuk.setup.muted') : setupItemLine(t, item) }}</span>
              </span>
              <span class="sav__controls">
                <KBtn v-if="item.muted" variant="ghost" :loading="mute.busyFor(item.key)" @click="mute.run(item.key, false)">
                  {{ t('cuk.setup.unmute') }}
                </KBtn>
                <template v-else-if="item.state === 'missing'">
                  <KBtn class="sav__mute" variant="ghost" :loading="mute.busyFor(item.key)" :title="t('cuk.setup.muteTip')" @click="mute.run(item.key, true)">
                    {{ t('cuk.advice.dismiss') }}
                  </KBtn>
                  <KBtn :loading="open.busyFor(item.key)" @click="open.run(item.key)">{{ setupItemAction(t, item) }}</KBtn>
                </template>
              </span>
            </li>
          </ul>
        </section>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
// Rendered by AssistantLauncher while `notification-center.openSetupProjectId` is set.
import { computed, nextTick, onMounted, ref, useId } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { isSetupItemKey, type ProjectSetup, type SetupGroup, type SetupItemState } from '@kermanych/core';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useOnboarding } from 'stores/onboarding';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useSettingsDialog } from 'stores/settings-dialog';
import { errorText, useAsyncAction, useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { setupItemAction, setupItemLine } from '../../lib/advice';
import { api } from '../../lib/api';
import { cukPlaces, setupItemPlace } from '../../lib/cuk-places';
import { track } from '../../lib/telemetry';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ close: [] }>();

const MARKS: Record<SetupItemState, string> = { done: '✓', missing: '○', unknown: '?', blocked: '·', na: '' };
const GROUPS: readonly SetupGroup[] = ['required', 'recommended', 'optional'];

const { t } = useI18n();
const router = useRouter();
const local = useOrchestrator();
const projects = useProjects();
const overlay = useAssistantOverlay();
const onboarding = useOnboarding();
const settingsDialog = useSettingsDialog();
const headingId = useId();
const backEl = ref<HTMLButtonElement | null>(null);

const project = computed(() => projects.byId.get(props.projectId)?.name ?? local.projects.find((p) => p.id === props.projectId)?.name ?? '');

const setup = ref<ProjectSetup>();
const error = ref('');
const phase = useLoadPhase(() => !setup.value && !error.value);
const read = useAsyncAction(
  async () => {
    setup.value = await api.adviceSetup(props.projectId);
    error.value = '';
  },
  { onError: (e) => (error.value = errorText(e)) },
);
onMounted(() => {
  void read.run();
  void nextTick(() => backEl.value?.focus());
});

const groups = computed(() =>
  GROUPS.map((key) => ({ key, items: (setup.value?.items ?? []).filter((i) => i.group === key && i.state !== 'na') })).filter((g) => g.items.length),
);

const mute = useKeyedAction(async (key: string, muted: boolean) => {
  if (!isSetupItemKey(key)) return;
  setup.value = await api.muteSetupItem(props.projectId, key, muted);
  if (muted) track('advice_action', { kind: 'setup', code: key, action: 'mute_item' });
});

// The wizard and the settings modal take the project's id; every other screen reads the project from
// the header's selection, so it is selected first. ЦТ steps aside, as after ЦУК's own `navigate`.
const open = useKeyedAction(async (key: string) => {
  if (!isSetupItemKey(key)) return;
  track('advice_action', { kind: 'setup', code: key, action: 'open' });
  const place = cukPlaces(t, { manager: false, projectId: props.projectId }).find((p) => p.id === setupItemPlace(key));
  if (!place) onboarding.openWizard({ mode: 'connect', projectId: props.projectId });
  else if ('settings' in place) await settingsDialog.open({ ...place.settings, id: props.projectId });
  else {
    if (local.selectedProjectId !== props.projectId) {
      local.selectProject(props.projectId);
      // «Тестування» under the window clears its address for the new project; navigate after
      // that, or its `replace` cancels this one.
      await nextTick();
    }
    await router.push(place.to);
  }
  overlay.close();
});
</script>

<style scoped lang="scss">
// The slip view's frame (ScheduleSlipView .ssv): opaque, over the console.
.sav {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-lg);
  background: var(--k-surface);
  box-shadow: var(--k-shadow-pop);
  overflow: hidden;
}

.sav__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) var(--k-sp-3);
}

.sav__back {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-pill);
  background: transparent;
  color: var(--k-text);
  cursor: pointer;

  &:hover,
  &:focus-visible {
    border-color: var(--k-accent);
  }
}

.sav__title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  line-height: 1.4;
}

.sav__bar {
  flex: none;
  height: 4px;
  margin: 0 var(--k-sp-3);
  border-radius: var(--k-r-pill);
  background: var(--k-line);
  overflow: hidden;

  span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--k-accent);
    transition: width 0.25s ease;
  }
}

.sav__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
  padding: var(--k-sp-3);
  overflow: auto;
}

.sav__error p {
  margin: 0 0 var(--k-sp-2);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.sav__group-head {
  margin: 0;
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-semibold);
  // Quasar's own h3 line height is a display heading's.
  line-height: 1.4;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-accent);
}

.sav__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.sav__row {
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
  min-height: 46px;
  padding: var(--k-sp-1) 0;
  border-bottom: var(--k-rule-thin) solid var(--k-line);

  &:last-child {
    border-bottom: none;
  }
}

.sav__row--muted .sav__mark,
.sav__row--muted .sav__words {
  opacity: 0.5;
}

.sav__mark {
  flex: none;
  width: 14px;
  text-align: center;
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
}

.sav__mark--done {
  color: var(--k-success);
}

.sav__mark--missing {
  color: var(--k-warning);
}

.sav__words {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sav__name {
  font-size: var(--k-fs-sm);
}

.sav__line {
  overflow-wrap: anywhere;
  font-size: var(--k-fs-xs);
  line-height: 1.4;
  color: var(--k-muted);
}

.sav__controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-1);
}

// The answer few items get steps back from the button that finishes the row.
.sav__mute {
  font-weight: var(--k-fw-semibold);
  color: var(--k-muted);
}
</style>
