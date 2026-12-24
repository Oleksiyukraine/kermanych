<template>
  <!-- «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md, decisions 3–5): a task the agent
       hands to another agent. Waiting, it shows its whole text, what it will run on and the three
       decisions; launched, where it runs; ended, its pull requests and what the executor said. -->
  <section class="delegation" :class="`delegation--${delegation.status}`" :aria-label="delegation.title">
    <header class="delegation__head">
      <span class="delegation__eyebrow mono">{{ t('agents.delegation.eyebrow') }}</span>
      <KTag class="delegation__status">{{ t(`agents.delegation.status.${delegation.status}`) }}</KTag>
      <span class="delegation__title">{{ delegation.title }}</span>
    </header>
    <p class="delegation__meta mono">
      <span>{{ repos }}</span>
      <span v-if="delegation.findingIds.length">{{ t('agents.delegation.findings', { n: delegation.findingIds.length }, delegation.findingIds.length) }}</span>
      <span v-if="!waiting && modelLabel">{{ modelLabel }}</span>
      <span v-if="cost">{{ cost }}</span>
    </p>

    <template v-if="!waiting">
      <p v-if="executor || pulls.length" class="delegation__links mono">
        <button v-if="executor" type="button" class="delegation__link" @click="openSession(executor)">{{ t('agents.delegation.openExecutor') }}</button>
        <a v-for="p in pulls" :key="p.url" class="delegation__link" :href="p.url" target="_blank" rel="noopener">{{ p.label }}</a>
      </p>
      <template v-if="delegation.report">
        <h4 class="delegation__label">{{ t(delegation.report.from === 'report' ? 'agents.delegation.summary' : 'agents.delegation.lastReply') }}</h4>
        <div class="k-log__markdown delegation__text" v-html="renderMarkdown(delegation.report.summary)" />
        <template v-if="delegation.report.deviations">
          <h4 class="delegation__label">{{ t('agents.delegation.deviations') }}</h4>
          <div class="k-log__markdown delegation__text" v-html="renderMarkdown(delegation.report.deviations)" />
        </template>
      </template>
      <p v-if="deliveryLine" class="delegation__note mono">{{ deliveryLine }}</p>
      <button type="button" class="delegation__link delegation__toggle mono" :aria-expanded="textOpen" @click="textOpen = !textOpen">
        {{ textOpen ? t('agents.delegation.hideText') : t('agents.delegation.showText') }}
      </button>
    </template>

    <div v-if="waiting || textOpen" class="k-log__markdown delegation__text delegation__text--task" v-html="renderMarkdown(delegation.text)" />

    <!-- What goes with the task (decision 13), as the agent handed it over: the launch approves it. -->
    <div v-if="delegation.documents?.length" class="delegation__docs">
      <h4 class="delegation__label">{{ t('agents.delegation.documents') }}</h4>
      <template v-for="d in delegation.documents" :key="`${d.projectId}/${d.path}`">
        <button type="button" class="delegation__link delegation__toggle mono" :aria-expanded="openDoc === d" @click="openDoc = openDoc === d ? undefined : d">
          {{ openDoc === d ? '▾' : '▸' }} {{ d.path }}
        </button>
        <div v-if="openDoc === d" class="k-log__markdown delegation__text delegation__text--doc" v-html="renderMarkdown(d.content)" />
      </template>
    </div>

    <footer v-if="waiting || delegation.status === 'filed'" class="delegation__foot">
      <template v-if="waiting">
        <div class="delegation__run">
          <KSelect v-model="model" :label="t('agents.delegation.model')" :options="modelPicks" :placeholder="t('taskEditor.defaultOption')" :loading="store.modelsLoading" :disabled="busy" searchable />
          <KSelect v-model="effort" :label="t('taskEditor.effort')" :options="effortPicks" :placeholder="t('taskEditor.defaultOption')" :disabled="busy" />
        </div>
        <ModelCatalogNote />
        <p v-if="!model" class="delegation__note mono">{{ t('agents.delegation.noModel') }}</p>
        <p v-else-if="model === author?.model" class="delegation__note mono">{{ t('agents.delegation.sameModel') }}</p>
      </template>
      <div class="delegation__actions">
        <template v-if="waiting">
          <KBtn variant="ghost" :loading="rejectAction.busy.value" :disabled="launchAction.busy.value" @click="rejectAction.run()">{{ t('agents.delegation.reject') }}</KBtn>
          <KBtn :disabled="busy" @click="edit">{{ t('agents.delegation.edit') }}</KBtn>
        </template>
        <KBtn variant="primary" :loading="launchAction.busy.value" :disabled="rejectAction.busy.value" @click="launchAction.run()">{{ t('agents.delegation.launch') }}</KBtn>
      </div>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { DELEGATION_RESULTS, type Delegation, type DelegationDocument, type ThinkingLevel } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { api } from '../../lib/api';
import { delegationSeed, filedCard, pullLabel } from '../../lib/delegation';
import { EFFORT_OPTIONS, effortLabelKey } from '../../lib/effort';
import { usd } from '../../lib/format';
import { launchErrorText } from '../../lib/launch-error';
import { renderMarkdown } from '../../lib/markdown';
import { effortOptions, modelOptions } from '../../lib/models';
import { quickTaskInsert } from '../../lib/task-editor';
import { repoNames } from '../../lib/task-repos';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useOpenSession } from '../../composables/useOpenSession';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useTaskEditor } from 'stores/task-editor';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import KBtn from 'components/kit/KBtn.vue';
import KSelect from 'components/kit/KSelect.vue';
import KTag from 'components/kit/KTag.vue';

const props = defineProps<{ delegation: Delegation }>();
const { t } = useI18n();
const store = useOrchestrator();
const projects = useProjects();
const board = useBoard();
const auth = useAuth();
const taskEditor = useTaskEditor();
const openSession = useOpenSession();

const waiting = computed(() => props.delegation.status === 'proposed');
const textOpen = ref(false);
const openDoc = shallowRef<DelegationDocument>();
const author = computed(() => store.sessionById(props.delegation.sessionId));

function projectName(id: string): string {
  return projects.byId.get(id)?.name ?? store.projects.find((p) => p.id === id)?.name ?? t('taskEditor.unknownProject');
}
const repos = computed(() => repoNames(props.delegation.projectIds, projectName));

// ── Where it runs, and how it ended ─────────────────────────────────────────
const executor = computed(() => store.sessionById(props.delegation.executorId));
const cost = computed(() => usd(executor.value?.usage?.cost ?? 0));
const modelLabel = computed(() => {
  const id = executor.value?.model ?? props.delegation.model;
  const name = modelPicks.value.find((o) => o.value === id)?.label ?? id;
  const level = executor.value?.effort ?? props.delegation.effort;
  return [name, level ? t(effortLabelKey(level)) : ''].filter(Boolean).join(' · ');
});
// Before the result the executor's own row knows the pull requests; the result keeps them.
const pulls = computed(() => {
  const s = executor.value;
  const urls = props.delegation.pulls?.map((p) => p.url) ?? [s?.prUrl, ...(s?.extraRepos ?? []).map((r) => r.prUrl)];
  return urls.flatMap((url) => (url ? [{ url, label: pullLabel(url) }] : []));
});
const deliveryLine = computed(() => {
  const d = props.delegation;
  if (!DELEGATION_RESULTS.includes(d.status)) return '';
  if (d.deliveredAt) return t('agents.delegation.delivered');
  if (author.value?.status === 'merged') return t('agents.delegation.authorFinished');
  return author.value?.status === 'stopped' || author.value?.status === 'error' ? t('agents.delegation.authorStopped') : t('agents.delegation.deliverySoon');
});

// ── What it runs on (decision 4) ────────────────────────────────────────────
const model = ref('');
const effort = ref<ThinkingLevel | ''>('');
watch(
  () => props.delegation.id,
  () => {
    model.value = props.delegation.model ?? '';
    effort.value = props.delegation.effort ?? '';
  },
  { immediate: true },
);
const modelPicks = computed(() => modelOptions(store.models));
const effortPicks = computed(() => {
  const allowed = effortOptions(store.models, model.value || undefined);
  return EFFORT_OPTIONS.filter((o) => allowed.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) }));
});

// ── The decisions ───────────────────────────────────────────────────────────
const seed = computed(() =>
  delegationSeed(
    props.delegation,
    { model: model.value, effort: effort.value },
    { project: author.value ? projectName(author.value.projectId) : '', branch: author.value?.branch ?? '', session: author.value?.name ?? '' },
  ),
);

async function record(card: Task): Promise<void> {
  store.putDelegation(await api.delegationFiled(props.delegation.id, filedCard(card)));
}

// The card, its record, the launch (decision 5). A press after a failure goes on from the step
// that failed: the card it made is kept, and a filed one is only launched.
let made: Task | undefined;
const launchAction = useAsyncAction(
  async () => {
    const d = props.delegation;
    if (!d.taskId) {
      if (made?.id === undefined) {
        const project = store.projects.find((p) => p.id === d.projectIds[0]);
        made = await board.createTask(quickTaskInsert('delegation', seed.value, project, auth.user?.id ?? ''), [], 'delegation');
      }
      if (!made) return; // the board store has said why
      await record(made);
    }
    const taskId = d.taskId ?? made?.id;
    if (!taskId) return;
    const session = await api.createSessionFromTask(taskId);
    store.notify(t('agents.delegation.launched', { title: d.title }), 'info', 6000, { label: t('taskEditor.open'), run: () => openSession(session) });
  },
  { onError: (e) => store.notify(launchErrorText(t, e), 'error') },
);
const rejectAction = useAsyncAction(async () => store.putDelegation(await api.rejectDelegation(props.delegation.id)));
const busy = computed(() => launchAction.busy.value || rejectAction.busy.value);

// The task form with the same values: «Запустити» there launches, «Створити» leaves the card to be
// started later, from here or the board.
function edit(): void {
  taskEditor.openTaskEditor({
    origin: 'delegation',
    heading: t('agents.delegation.editTitle'),
    seed: seed.value,
    draftKey: null,
    after: record,
  });
}
</script>

<style scoped lang="scss">
.delegation {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r-sm);
  background: var(--k-surface);
  font-family: var(--k-font-ui);
}
.delegation--proposed { border-left: 2px solid var(--k-accent); }
.delegation--rejected,
.delegation--replaced { opacity: 0.6; }

.delegation__head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.delegation__eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--k-muted); }
.delegation__title { flex: 1 0 100%; font-size: 14px; font-weight: 600; color: var(--k-text); overflow-wrap: anywhere; }
.delegation--merged .delegation__status { color: var(--k-success); }
.delegation--closed .delegation__status,
.delegation--stopped .delegation__status,
.delegation--removed .delegation__status { color: var(--k-accent); }

.delegation__meta,
.delegation__links { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; font-size: 11.5px; color: var(--k-muted); }
.delegation__link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-accent);
  font: inherit;
  text-decoration: none;
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}
.delegation__toggle { align-self: flex-start; font-size: 11.5px; }

.delegation__label { margin: 0; font-size: 11px; font-weight: 800; letter-spacing: 0.14em; text-transform: uppercase; color: var(--k-muted); }
.delegation__text { font-family: var(--k-font-ui); overflow-wrap: anywhere; }
.delegation__text--task { padding-top: 10px; border-top: 1px solid var(--k-line); }
.delegation__docs { display: flex; flex-direction: column; gap: 6px; }
.delegation__docs .delegation__toggle { text-align: left; overflow-wrap: anywhere; }
.delegation__text--doc { max-height: 480px; overflow-y: auto; padding: 10px 12px; border: 1px solid var(--k-line); border-radius: var(--k-r-sm); }
.delegation__note { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--k-muted); }

.delegation__foot { display: flex; flex-direction: column; gap: 10px; padding-top: 10px; border-top: 1px solid var(--k-line); }
.delegation__run { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.delegation__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>
