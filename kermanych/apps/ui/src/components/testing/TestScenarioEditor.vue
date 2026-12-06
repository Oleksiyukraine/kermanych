<template>
  <!-- EDIT / NEW — the title, the flow in words, «✦ Розбити на кроки», the warnings about the
       steps, «✦ Уточнити кроки за запуском» with its proposal, the steps with references, «Після
       запуску». A new scenario saved from an exploratory run opens filled with the flow its agent
       built. Nothing reaches the cloud before «Зберегти». -->
  <section class="tse-ed">
    <div class="tse-ed__bar">
      <span class="tse-ed__name">{{ scenario ? scenario.title : t('testing.editor.newTitle') }}</span>
      <div class="tse-ed__actions">
        <KBtn variant="ghost" :disabled="saving" @click="emit('cancel')">{{ t('testing.editor.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="saving" :disabled="drafting || refining" @click="save">{{ t('testing.editor.save') }}</KBtn>
      </div>
    </div>

    <div class="tse-ed__body">
      <p v-if="explored" class="tse-ed__from mono">✦ {{ t('testing.editor.fromExploration', { when: when(explored.startedAt) }) }}</p>
      <KField v-model="title" :label="t('testing.editor.title')" :placeholder="t('testing.editor.titlePlaceholder')" />
      <div>
        <KField
          v-model="description"
          :label="t('testing.editor.description')"
          :multiline="true"
          :rows="3"
          :placeholder="t('testing.editor.descriptionPlaceholder')"
        />
        <div class="tse-ed__row">
          <KBtn variant="secondary" :loading="drafting" :disabled="saving || refining || !description.trim()" @click="draft">{{ t('testing.editor.draft') }}</KBtn>
          <span class="tse-ed__hint mono">{{ t('testing.editor.draftHint') }}</span>
        </div>
      </div>

      <div v-if="refineRun" class="tse-ed__row">
        <KBtn variant="secondary" :loading="refining" :disabled="saving || drafting" @click="refine">{{ t('testing.editor.refine') }}</KBtn>
        <span class="tse-ed__hint mono">{{ t('testing.editor.refineHint', { when: when(refineRun.startedAt), counts: refineCounts }) }}</span>
      </div>

      <section v-if="proposal" class="tse-ed__box" aria-live="polite">
        <div class="tse-ed__box-head mono">{{ t('testing.editor.refineTitle', { when: when(proposal.at) }) }}</div>
        <p v-if="!proposal.changes.length" class="tse-ed__box-line">{{ t('testing.editor.refineNone') }}</p>
        <ul v-else class="tse-ed__changes">
          <li v-for="c in proposal.changes" :key="c.stepId" class="tse-ed__change">
            <span class="tse-ed__change-n mono">{{ t('testing.editor.refineStep', { n: stepNumber(c.stepId) }) }}</span>
            <span class="tse-ed__change-tag mono">{{ t('testing.editor.refineWas') }}</span>
            <span class="tse-ed__change-old">{{ stepLine(actionOf(c.stepId)) }}</span>
            <span class="tse-ed__change-tag mono">{{ t('testing.editor.refineBecomes') }}</span>
            <span>{{ stepLine(c) }}</span>
            <span v-if="c.reason" class="tse-ed__change-why">{{ c.reason }}</span>
          </li>
        </ul>
        <div class="tse-ed__row">
          <KBtn v-if="proposal.changes.length" variant="primary" @click="applyProposal">{{ t('testing.editor.refineApply') }}</KBtn>
          <KBtn variant="ghost" @click="proposal = null">{{ t('testing.editor.refineDismiss') }}</KBtn>
        </div>
      </section>

      <section v-if="warnings.length || repeated.length" class="tse-ed__box tse-ed__box--warn" role="status">
        <div class="tse-ed__box-head mono">
          <span>{{ t('testing.editor.warnings') }}</span>
          <button v-if="warnings.length" type="button" class="tse-ed__box-hide mono" @click="warnings = []">{{ t('testing.editor.hideWarnings') }}</button>
        </div>
        <ul class="tse-ed__box-list">
          <li v-for="(w, i) in warnings" :key="`w${i}`">{{ w }}</li>
          <li v-for="r in repeated" :key="r.scenarioId">
            {{ t('testing.editor.repeated', { title: r.title, times: t('testing.editor.times', { n: r.times }, r.times) }) }}
          </li>
        </ul>
      </section>

      <div class="tse-ed__label mono">{{ t('testing.editor.steps') }}</div>
      <TestStepEditor
        v-if="steps.length"
        ref="mainEl"
        v-model="steps"
        :start="1"
        :titles="titles"
        :error-step-id="errorStepId"
      />
      <p v-else class="tse-ed__empty mono">{{ t('testing.editor.noSteps') }}</p>
      <div class="tse-ed__row">
        <KBtn variant="ghost" @click="addStep('main')">{{ t('testing.editor.addStep') }}</KBtn>
        <KSelect
          v-if="refOptions.length"
          class="tse-ed__ref-pick"
          :model-value="''"
          :options="refOptions"
          :placeholder="t('testing.editor.addRef')"
          searchable
          @update:model-value="addRef('main', $event)"
        />
      </div>

      <div class="tse-ed__label mono">{{ t('testing.editor.cleanup') }}</div>
      <TestStepEditor
        v-if="cleanup.length"
        ref="cleanupEl"
        v-model="cleanup"
        :start="steps.length + 1"
        :titles="titles"
        :error-step-id="errorStepId"
      />
      <div class="tse-ed__row">
        <KBtn variant="ghost" @click="addStep('cleanup')">{{ t('testing.editor.addStep') }}</KBtn>
        <KSelect
          v-if="refOptions.length"
          class="tse-ed__ref-pick"
          :model-value="''"
          :options="refOptions"
          :placeholder="t('testing.editor.addRef')"
          searchable
          @update:model-value="addRef('cleanup', $event)"
        />
      </div>

      <p v-if="error" class="tse-ed__error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
// The scenario editor of «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decisions 3, 4,
// 8). The steps are drafted from the words by one model call or written by hand; the save is
// checked here first (core `testScenarioError`, the database's own checks and the cycle rule),
// and what the cloud refuses is shown under the form. Above the steps: the draft's warnings (a
// role no test account has, a control the model could not find), a scenario a run would walk
// twice, and the rewrite a finished run suggests (docs/specs/2026-12-04-ground-step-drafts.md),
// which changes the form only once applied. «Зберегти як сценарій» of an exploratory run
// (docs/specs/2026-12-06-exploratory-testing.md) opens it as a new scenario already filled with
// that run's flow: the operator edits and saves as usual, and the scenario remembers the run.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  applyStepChanges,
  explorationScenarioInput,
  isTestRunActive,
  refineRunFor,
  repeatedScenarios,
  scenarioRunActions,
  testScenarioError,
  type TestActionStep,
  type TestRun,
  type TestScenario,
  type TestScenarioError,
  type TestStep,
  type TestStepChange,
} from '@kermanych/core';
import { useTesting } from 'stores/testing';
import { referableScenarios, runCountsText } from '../../lib/testing-view';
import { confirmAction } from '../../lib/confirm';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import TestStepEditor from './TestStepEditor.vue';

const props = defineProps<{
  projectId: string;
  /** The scenario being edited; absent for a new one. */
  scenario?: TestScenario | undefined;
  /** The exploratory run a new scenario is saved from: its flow fills the form. */
  explored?: TestRun | undefined;
  /** The project's scenarios: reference titles, the picker, the cycle check. */
  scenarios: readonly TestScenario[];
  /** The project's runs, newest first: the one «Уточнити кроки за запуском» learns from. */
  runs: readonly TestRun[];
  /** A run to refine from at once (`?refine=`: «✦ Уточнити кроки» on a run). */
  refineRunId?: string | undefined;
  /** A date and time in the operator's locale. */
  when: (iso: string) => string;
}>();
const emit = defineEmits<{ saved: [scenario: TestScenario]; cancel: []; dirty: [dirty: boolean] }>();
const { t } = useI18n();
const testing = useTesting();

// What the form opens with: the scenario being edited, the flow of the exploratory run a new one
// is saved from, or nothing.
const flow = !props.scenario && props.explored ? explorationScenarioInput(props.explored, () => crypto.randomUUID()) : undefined;
const title = ref(props.scenario?.title ?? flow?.title ?? '');
const description = ref(props.scenario?.description ?? flow?.description ?? '');
const steps = ref<TestStep[]>(props.scenario ? [...props.scenario.steps] : (flow?.steps ?? []));
const cleanup = ref<TestStep[]>(props.scenario ? [...props.scenario.cleanup] : (flow?.cleanup ?? []));
const error = ref<string | null>(null);
const errorStepId = ref<string | undefined>(undefined);
// What the last draft or refinement warned about; hidden by the operator or replaced by the next.
const warnings = ref<string[]>([]);
// The rewrite a run suggests, shown until it is applied or dismissed.
const proposal = ref<{ at: string; changes: TestStepChange[] } | null>(null);
const mainEl = ref<InstanceType<typeof TestStepEditor> | null>(null);
const cleanupEl = ref<InstanceType<typeof TestStepEditor> | null>(null);

const input = computed(() => ({ title: title.value.trim(), description: description.value, steps: steps.value, cleanup: cleanup.value }));
const original = JSON.stringify({ title: props.scenario?.title ?? '', description: props.scenario?.description ?? '', steps: props.scenario?.steps ?? [], cleanup: props.scenario?.cleanup ?? [] });
const dirty = computed(() => JSON.stringify(input.value) !== original);
watch(dirty, (d) => emit('dirty', d), { immediate: true });
// An edit after a refused save: the old complaint no longer describes the form.
watch([title, description, steps, cleanup], () => {
  error.value = null;
  errorStepId.value = undefined;
});

const titles = computed(() => new Map(props.scenarios.map((s) => [s.id, s.title] as const)));
const refOptions = computed<KSelectOption[]>(() =>
  referableScenarios(props.scenario?.id, props.scenarios).map((s) => ({ value: s.id, label: s.title })),
);

// A new row gets the caret; the section's list may only now be mounted (it hides while empty).
async function addStep(section: 'main' | 'cleanup'): Promise<void> {
  const step: TestStep = { id: crypto.randomUUID(), kind: 'action', text: '', expected: '' };
  if (section === 'main') steps.value = [...steps.value, step];
  else cleanup.value = [...cleanup.value, step];
  await nextTick();
  await (section === 'main' ? mainEl : cleanupEl).value?.focus(step.id);
}

function addRef(section: 'main' | 'cleanup', scenarioId: string): void {
  if (!scenarioId) return;
  const step: TestStep = { id: crypto.randomUUID(), kind: 'scenario', scenarioId };
  if (section === 'main') steps.value = [...steps.value, step];
  else cleanup.value = [...cleanup.value, step];
}

// «✦ Розбити на кроки»: the drafted steps replace the main section (asked first when it has
// steps); «Після запуску» is the operator's own and stays.
const { run: draft, busy: drafting } = useAsyncAction(async () => {
  const text = description.value.trim();
  if (!text) return;
  if (steps.value.length) {
    const ok = await confirmAction({
      title: t('testing.editor.replaceTitle'),
      message: t('testing.editor.replaceMessage', { n: steps.value.length }),
      confirmLabel: t('testing.editor.replaceConfirm'),
    });
    if (!ok) return;
  }
  const drafted = await testing.draftSteps(props.projectId, text);
  steps.value = drafted.steps;
  warnings.value = drafted.warnings;
  proposal.value = null;
});

// A scenario the run would walk twice: «Логін» directly and again inside another reference.
const repeated = computed(() =>
  repeatedScenarios({ id: props.scenario?.id, steps: steps.value, cleanup: cleanup.value }, new Map(props.scenarios.map((s) => [s.id, s] as const))),
);

// The run to learn from: the one `?refine=` names, else the newest that walked this scenario's
// own steps. A new scenario has none.
const refineRun = computed(() => {
  const id = props.scenario?.id;
  if (!id) return undefined;
  const asked = props.refineRunId ? props.runs.find((r) => r.id === props.refineRunId) : undefined;
  if (asked && !isTestRunActive(asked.status) && scenarioRunActions(asked, id)?.length) return asked;
  return refineRunFor(props.runs, id);
});
const refineCounts = computed(() => {
  const run = refineRun.value;
  const id = props.scenario?.id;
  return run && id ? runCountsText(t, { main: scenarioRunActions(run, id) ?? [], cleanup: [] }) : '';
});

const { run: refine, busy: refining } = useAsyncAction(async () => {
  const run = refineRun.value;
  if (!run || !props.scenario) return;
  const refined = await testing.refineSteps(props.projectId, run.id, props.scenario.id, input.value);
  proposal.value = { at: run.startedAt, changes: refined.changes };
  warnings.value = refined.warnings;
});
onMounted(() => {
  if (props.refineRunId && refineRun.value?.id === props.refineRunId) void refine();
});

function actionOf(id: string): TestActionStep | undefined {
  return [...steps.value, ...cleanup.value].find((s): s is TestActionStep => s.kind === 'action' && s.id === id);
}
function stepNumber(id: string): number {
  return [...steps.value, ...cleanup.value].findIndex((s) => s.id === id) + 1;
}
function stepLine(s: Pick<TestActionStep, 'text' | 'expected'> | undefined): string {
  if (!s) return '—';
  return s.expected.trim() ? `${s.text} → ${s.expected}` : s.text;
}

// The rewrite lands in the form only; «Зберегти» still saves it.
function applyProposal(): void {
  if (!proposal.value) return;
  steps.value = applyStepChanges(steps.value, proposal.value.changes);
  cleanup.value = applyStepChanges(cleanup.value, proposal.value.changes);
  proposal.value = null;
}

function errorMessage(e: TestScenarioError): string {
  if (e.kind === 'cycle') return t('testing.editor.errors.cycle', { title: titles.value.get(e.via) ?? '—' });
  return t(`testing.editor.errors.${e.kind}`);
}

const { run: save, busy: saving } = useAsyncAction(
  async () => {
    const problem = testScenarioError(props.scenario?.id, input.value, props.scenarios);
    if (problem) {
      error.value = errorMessage(problem);
      if ('stepId' in problem) {
        errorStepId.value = problem.stepId;
        void (steps.value.some((s) => s.id === problem.stepId) ? mainEl : cleanupEl).value?.focus(problem.stepId);
      }
      return;
    }
    const saved = props.scenario
      ? await testing.updateScenario(props.scenario.id, input.value)
      : await testing.createScenario(props.projectId, input.value, props.explored?.id);
    emit('saved', saved);
  },
  { onError: (e) => (error.value = errorText(e)) },
);
</script>

<style scoped lang="scss">
.tse-ed {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.tse-ed__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 8px 4px 16px;
  border-bottom: 2px solid var(--k-line-strong);
  flex-wrap: wrap;
}

.tse-ed__name {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tse-ed__actions {
  display: flex;
  gap: 6px;
}

.tse-ed__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 900px;
}

.tse-ed__row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.tse-ed__ref-pick {
  width: 260px;
}

.tse-ed__hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--k-muted);
}

.tse-ed__from {
  margin: 0;
  font-size: var(--k-fs-xs);
  line-height: 1.5;
  color: var(--k-muted);
}

.tse-ed__label {
  margin-top: 8px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
  color: var(--k-faint);
}

.tse-ed__empty {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  border: 1px dashed var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 18px;
  text-align: center;
}

.tse-ed__error {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-danger);
}

.tse-ed__box {
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
}

.tse-ed__box--warn {
  border-color: color-mix(in srgb, var(--k-warning) 45%, transparent);
  background: color-mix(in srgb, var(--k-warning) 8%, transparent);
}

.tse-ed__box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
  color: var(--k-faint);
}

.tse-ed__box--warn .tse-ed__box-head {
  color: var(--k-warning);
}

.tse-ed__box-hide {
  border: 0;
  background: none;
  padding: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  cursor: pointer;
}

.tse-ed__box-hide:hover {
  color: var(--k-text);
}

.tse-ed__box-line {
  margin: 0;
}

.tse-ed__box-list,
.tse-ed__changes {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  line-height: 1.5;
}

.tse-ed__changes {
  list-style: none;
  padding-left: 0;
  gap: 10px;
}

.tse-ed__change {
  display: grid;
  grid-template-columns: max-content 1fr;
  column-gap: 10px;
  row-gap: 2px;
}

.tse-ed__change-n {
  grid-column: 1 / -1;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tse-ed__change-tag {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.tse-ed__change-old {
  color: var(--k-muted);
  text-decoration: line-through;
}

.tse-ed__change-why {
  grid-column: 2;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
</style>
