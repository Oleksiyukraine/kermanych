<template>
  <!-- One section of a scenario's steps in the editor: an action is two fields (what to do,
       what must happen), a reference is one row «↳ <сценарій>» — its steps are edited in its own
       scenario. Rows move up and down and are removed; the host adds them. -->
  <ol v-if="modelValue.length" class="tse">
    <li v-for="(step, i) in modelValue" :key="step.id" class="tse__row" :class="{ 'tse__row--error': step.id === errorStepId }">
      <span class="tse__n mono">{{ start + i }}</span>
      <div v-if="step.kind === 'action'" class="tse__body">
        <input
          :ref="(el) => setInput(step.id, el)"
          class="tse__input"
          :value="step.text"
          :placeholder="t('testing.editor.action')"
          :aria-label="t('testing.editor.action')"
          :maxlength="TEST_STEP_TEXT_MAX"
          @input="patch(i, { text: ($event.target as HTMLInputElement).value })"
        />
        <input
          class="tse__input tse__input--expected"
          :value="step.expected"
          :placeholder="t('testing.editor.expected')"
          :aria-label="t('testing.editor.expected')"
          :maxlength="TEST_STEP_TEXT_MAX"
          @input="patch(i, { expected: ($event.target as HTMLInputElement).value })"
        />
      </div>
      <div v-else class="tse__body tse__body--ref">
        <span class="tse__ref"><span class="tse__link" aria-hidden="true">↳</span> {{ titleOf(step.scenarioId) }}</span>
        <span class="tse__ref-tag mono">{{ t('testing.editor.refTag') }}</span>
      </div>
      <span class="tse__tools">
        <button type="button" class="tse__tool" :title="t('testing.editor.moveUp')" :aria-label="t('testing.editor.moveUp')" :disabled="i === 0" @click="move(i, -1)">↑</button>
        <button
          type="button"
          class="tse__tool"
          :title="t('testing.editor.moveDown')"
          :aria-label="t('testing.editor.moveDown')"
          :disabled="i === modelValue.length - 1"
          @click="move(i, 1)"
        >↓</button>
        <button type="button" class="tse__tool" :title="t('testing.editor.remove')" :aria-label="t('testing.editor.remove')" @click="remove(i)">✕</button>
      </span>
    </li>
  </ol>
</template>

<script setup lang="ts">
// The step rows of the «Тестування» editor (docs/specs/2026-12-02-testing-scenarios.md,
// decisions 3, 4, 8): `v-model` is the section's steps; every edit emits a new list.
import { nextTick } from 'vue';
import { useI18n } from 'vue-i18n';
import { TEST_STEP_TEXT_MAX, type TestActionStep, type TestStep } from '@kermanych/core';
import { moveStep } from '../../lib/testing-view';

const props = withDefaults(
  defineProps<{
    modelValue: readonly TestStep[];
    /** The number of the first row: the cleanup section continues the main one's. */
    start: number;
    /** A referenced scenario's title by id; absent → «сценарію більше немає». */
    titles: ReadonlyMap<string, string>;
    /** The row the last save refused, outlined. */
    errorStepId?: string | undefined;
  }>(),
  { errorStepId: undefined },
);
const emit = defineEmits<{ 'update:modelValue': [steps: TestStep[]] }>();
const { t } = useI18n();

const inputs = new Map<string, HTMLInputElement>();
function setInput(id: string, el: unknown): void {
  if (el instanceof HTMLInputElement) inputs.set(id, el);
  else inputs.delete(id);
}

function titleOf(id: string): string {
  return props.titles.get(id) ?? t('testing.scenario.missingRef');
}

function patch(i: number, change: Partial<Pick<TestActionStep, 'text' | 'expected'>>): void {
  emit(
    'update:modelValue',
    props.modelValue.map((s, j) => (j === i && s.kind === 'action' ? { ...s, ...change } : s)),
  );
}

function move(i: number, by: -1 | 1): void {
  emit('update:modelValue', moveStep(props.modelValue, i, by));
}

function remove(i: number): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((_, j) => j !== i),
  );
}

/** Puts the caret into a row's action field: «+ Крок» and a refused save land there. */
async function focus(id: string): Promise<void> {
  await nextTick();
  inputs.get(id)?.focus();
}

defineExpose({ focus });
</script>

<style scoped lang="scss">
.tse {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tse__row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--k-r);

  &:hover {
    background: var(--k-surface);
  }
}

.tse__row--error {
  border-color: var(--k-danger);
}

.tse__n {
  flex: none;
  min-width: 22px;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  padding-top: 7px;
}

.tse__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tse__body--ref {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  padding-top: 4px;
}

.tse__ref {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tse__link {
  color: var(--k-muted);
}

.tse__ref-tag {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  padding: 0 5px;
}

.tse__input {
  width: 100%;
  padding: 5px 8px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  background: var(--k-bg);
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);

  &:focus {
    outline: none;
    border-color: var(--k-accent);
  }
}

.tse__input--expected {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.tse__tools {
  flex: none;
  display: inline-flex;
  gap: 2px;
  margin-left: auto;
}

.tse__tool {
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--k-faint);
  border-radius: var(--k-r-sm);
  cursor: pointer;
  font-size: 12px;

  &:hover:not(:disabled) {
    color: var(--k-text);
    background: var(--k-surface2);
  }

  &:disabled {
    opacity: 0.35;
    cursor: default;
  }
}
</style>
