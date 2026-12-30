<template>
  <!-- One triage of a project works at a time (decision 9): while it does, the button leads to it. -->
  <KBtn v-if="running" :title="t('board.findings.triage.runningTip')" @click="openSession(running)">{{ t('board.findings.triage.running') }}</KBtn>
  <template v-else-if="findings.length">
    <span v-if="!projectId" class="triage-start__hint mono">{{ t('board.findings.triage.pickProject') }}</span>
    <KBtn :disabled="!projectId" @click="asking = true">{{ t('board.findings.triage.start', { n: findings.length }) }}</KBtn>
  </template>

  <KModal v-model="asking" :title="t('board.findings.triage.title')">
    <div class="triage-start__body">
      <p class="triage-start__lead">{{ t('board.findings.triage.lead', { n: findings.length, project: projectName }, findings.length) }}</p>
      <p class="triage-start__kinds mono">{{ kinds }}</p>
      <p v-if="triaged">{{ t('board.findings.triage.triaged', { n: triaged }, triaged) }}</p>
      <p>{{ t('board.findings.triage.cost', { model: modelName }) }}</p>
      <p>{{ t('board.findings.triage.nothingStarts') }}</p>
    </div>
    <template #controls>
      <KBtn variant="ghost" :disabled="launch.busy.value" @click="asking = false">{{ t('kit.confirm.cancel') }}</KBtn>
      <KBtn variant="primary" :loading="launch.busy.value" :disabled="!findings.length || !projectId" @click="launch.run()">{{ t('board.findings.triage.launch') }}</KBtn>
    </template>
  </KModal>
</template>

<script setup lang="ts">
// «Розібрати» (docs/specs/2026-12-30-findings-triage.md): starts a session that checks the open
// findings the filters left against the base branch. The dialog says what goes in and what it runs on
// before anything is spent; the launch opens the session.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { FINDING_KINDS, UNFINISHED_STATUSES, type ProjectFinding } from '@kermanych/core';
import KBtn from 'components/kit/KBtn.vue';
import KModal from 'components/kit/KModal.vue';
import { modelOptions } from '../../lib/models';
import { trackFeature } from '../../lib/telemetry';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useOpenSession } from '../../composables/useOpenSession';
import { useOrchestrator } from 'stores/orchestrator';

const props = defineProps<{
  /** The open findings on screen: what the triage takes. */
  findings: readonly ProjectFinding[];
  /** The one project they are of; '' while the list spans several. */
  projectId: string;
  projectName: string;
}>();

const { t } = useI18n();
const store = useOrchestrator();
const openSession = useOpenSession();

const asking = ref(false);

const running = computed(() =>
  props.projectId ? store.sessions.find((s) => s.findingsTriage && s.projectId === props.projectId && UNFINISHED_STATUSES.includes(s.status)) : undefined,
);
const kinds = computed(() =>
  FINDING_KINDS.flatMap((k) => {
    const n = props.findings.filter((f) => f.kind === k).length;
    return n ? [`${t(`agents.findings.kind.${k}`)}: ${n}`] : [];
  }).join(' · '),
);
// Their verdict carries over when the evidence's files stayed as they were (decision 5).
const triaged = computed(() => props.findings.filter((f) => f.triage && !f.triage.rejected).length);
// What the launch runs on: the project's default model, else omp's own.
const modelName = computed(() => {
  const model = store.projects.find((p) => p.id === props.projectId)?.defaultModel;
  if (!model) return t('board.findings.triage.defaultModel');
  return modelOptions(store.models).find((o) => o.value === model)?.label ?? model;
});

const launch = useAsyncAction(async () => {
  const n = props.findings.length;
  const session = await store.startFindingsTriage(props.projectId, props.findings.map((f) => f.id));
  trackFeature('findings_triage_started', { count: n });
  asking.value = false;
  openSession(session);
});
</script>

<style scoped lang="scss">
.triage-start__hint {
  font-size: 11px;
  color: var(--k-muted);
}

.triage-start__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  line-height: 1.5;

  p { margin: 0; }
}

.triage-start__lead {
  font-weight: 600;
}

.triage-start__kinds {
  font-size: 12px;
  color: var(--k-muted);
}
</style>
