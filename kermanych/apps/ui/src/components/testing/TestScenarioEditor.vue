<template>
  <!-- EDIT / NEW — the title, the flow in words, «✦ Розбити на кроки», the steps with references,
       «Після запуску». Nothing reaches the cloud before «Зберегти». -->
  <section class="tse-ed">
    <div class="tse-ed__bar">
      <span class="tse-ed__name">{{ scenario ? scenario.title : t('testing.editor.newTitle') }}</span>
      <div class="tse-ed__actions">
        <KBtn variant="ghost" :disabled="saving" @click="emit('cancel')">{{ t('testing.editor.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="saving" :disabled="drafting" @click="save">{{ t('testing.editor.save') }}</KBtn>
      </div>
    </div>

    <div class="tse-ed__body">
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
          <KBtn variant="secondary" :loading="drafting" :disabled="saving || !description.trim()" @click="draft">{{ t('testing.editor.draft') }}</KBtn>
          <span class="tse-ed__hint mono">{{ t('testing.editor.draftHint') }}</span>
        </div>
      </div>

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
// and what the cloud refuses is shown under the form.
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { testScenarioError, type TestScenario, type TestScenarioError, type TestStep } from '@kermanych/core';
import { useTesting } from 'stores/testing';
import { referableScenarios } from '../../lib/testing-view';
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
  /** The project's scenarios: reference titles, the picker, the cycle check. */
  scenarios: readonly TestScenario[];
}>();
const emit = defineEmits<{ saved: [scenario: TestScenario]; cancel: []; dirty: [dirty: boolean] }>();
const { t } = useI18n();
const testing = useTesting();

const title = ref(props.scenario?.title ?? '');
const description = ref(props.scenario?.description ?? '');
const steps = ref<TestStep[]>(props.scenario ? [...props.scenario.steps] : []);
const cleanup = ref<TestStep[]>(props.scenario ? [...props.scenario.cleanup] : []);
const error = ref<string | null>(null);
const errorStepId = ref<string | undefined>(undefined);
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
  steps.value = await testing.draftSteps(props.projectId, text);
});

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
      : await testing.createScenario(props.projectId, input.value);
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
</style>
