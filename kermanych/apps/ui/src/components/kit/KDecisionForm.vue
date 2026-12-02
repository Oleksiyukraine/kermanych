<template>
  <!-- «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md, decisions 4–6): the agent's
       independent questions in one form, at the end of the log in place of the decision block and
       with its accent strip. Every question opens on the agent's recommendation; the field under
       the options is a comment on the chosen option, or the whole answer under «Свій варіант».
       One «Надіслати» (⌘Enter / Ctrl+Enter from anywhere in the form); no «Скасувати» — the way
       out is a message from the composer, which replaces the form. -->
  <div class="k-decision" :aria-busy="answering || undefined" @keydown="onKeydown">
    <div class="k-decision__head mono">{{ t('kit.decisionForm.head') }}</div>

    <fieldset
      v-for="(q, i) in request.questions"
      :key="q.id"
      class="k-decision__q"
      :disabled="answering"
    >
      <legend class="k-decision__header mono">{{ q.header }}</legend>
      <div class="k-decision__question">{{ q.question }}</div>

      <div class="k-decision__options">
        <label
          v-for="(opt, j) in q.options"
          :key="j"
          class="k-decision__option"
          :class="{ 'k-decision__option--on': answers[i]?.option === j }"
        >
          <input
            type="radio"
            class="k-decision__radio"
            :name="`${request.id}:${q.id}`"
            :checked="answers[i]?.option === j"
            @change="drafts.pick(request, i, j)"
          />
          <span class="k-decision__option-body">
            <span class="k-decision__label">
              {{ opt.label }}
              <span v-if="j === q.recommended" class="k-decision__rec mono">{{ t('kit.decisionForm.recommended') }}</span>
            </span>
            <span class="k-decision__desc">{{ opt.description }}</span>
          </span>
        </label>
        <label
          class="k-decision__option"
          :class="{ 'k-decision__option--on': answers[i]?.option === undefined }"
        >
          <input
            type="radio"
            class="k-decision__radio"
            :name="`${request.id}:${q.id}`"
            :checked="answers[i]?.option === undefined"
            @change="drafts.pick(request, i, undefined)"
          />
          <span class="k-decision__option-body">
            <span class="k-decision__label">{{ t('kit.decisionForm.own') }}</span>
          </span>
        </label>
      </div>

      <textarea
        class="k-decision__field mono"
        :class="{ 'k-decision__field--missing': ownMissing(i) }"
        rows="2"
        :value="answers[i]?.text ?? ''"
        :placeholder="t('kit.decisionForm.field')"
        :aria-label="t('kit.decisionForm.fieldAria', { header: q.header })"
        @input="drafts.write(request, i, ($event.target as HTMLTextAreaElement).value)"
      />
    </fieldset>

    <div class="k-decision__foot">
      <KBtn variant="primary" :loading="answering" :disabled="!valid" @click="send">{{ t('kit.decisionForm.send') }}</KBtn>
      <span class="k-decision__hint mono" :class="{ 'k-decision__hint--warn': !valid }">
        {{ valid ? t('kit.decisionForm.sendHint') : t('kit.decisionForm.ownEmpty') }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { decisionAnswersValid, decisionPayload, type DecisionQuestion, type RpcExtensionUIResponse } from '@kermanych/core';
import KBtn from './KBtn.vue';
import { isSendShortcut } from '../../lib/decision-form';
import { useDecisionDrafts } from '../../stores/decision-drafts';

const { t } = useI18n();

const props = defineProps<{
  request: { id: string; questions: DecisionQuestion[] };
  // The answer is being delivered, and stays so until the session drops the request
  // (AgentsPage's `answerKey` pending mark): the form is locked.
  answering?: boolean | undefined;
}>();

const emit = defineEmits<{ answer: [res: RpcExtensionUIResponse] }>();

const drafts = useDecisionDrafts();
const answers = computed(() => drafts.answers(props.request));
const valid = computed(() => decisionAnswersValid(props.request.questions, decisionPayload(answers.value)));

function ownMissing(i: number): boolean {
  const a = answers.value[i];
  return !!a && a.option === undefined && !a.text?.trim();
}

function send(): void {
  if (!valid.value || props.answering) return;
  emit('answer', drafts.response(props.request));
}

function onKeydown(e: KeyboardEvent): void {
  if (!isSendShortcut(e)) return;
  e.preventDefault();
  send();
}
</script>

<style scoped lang="scss">
// The decision block's look (KPanel `.k-panel__decision`): the one accent strip in the log.
.k-decision {
  margin-top: 14px;
  padding: 12px 14px 14px;
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-left: 2px solid var(--k-accent);
  white-space: normal;
}

.k-decision__head {
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-accent);
  margin-bottom: 10px;
}

.k-decision__q {
  margin: 0 0 14px;
  padding: 0;
  border: 0;
  min-width: 0;
}

.k-decision__header {
  padding: 0;
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
  margin-bottom: 4px;
}

.k-decision__question {
  font-family: var(--k-font-ui);
  font-size: 14px;
  line-height: 1.5;
  color: var(--k-text);
  white-space: pre-wrap;
  margin-bottom: 8px;
}

.k-decision__options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
}

.k-decision__option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 7px 11px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;

  &:hover {
    border-color: var(--k-text);
    background: var(--k-surface2);
  }

  &--on {
    border-color: var(--k-accent);
  }

  &:focus-within {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.k-decision__q:disabled .k-decision__option {
  cursor: default;
  opacity: 0.7;
}

.k-decision__radio {
  margin: 3px 0 0;
  accent-color: var(--k-accent);
  flex: none;
}

.k-decision__option-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.k-decision__label {
  font-family: var(--k-font-ui);
  font-size: 13px;
  color: var(--k-text);
}

.k-decision__rec {
  margin-left: 6px;
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--k-accent);
}

.k-decision__desc {
  font-family: var(--k-font-ui);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-muted);
  white-space: pre-wrap;
}

.k-decision__field {
  width: 100%;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-text);
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
  padding: 7px 11px;
  border-radius: var(--k-r);
  outline: none;
  resize: vertical;

  &::placeholder {
    color: var(--k-muted);
  }

  &:focus {
    border-color: var(--k-accent);
  }

  &--missing {
    border-color: var(--k-warning);
  }
}

.k-decision__foot {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.k-decision__hint {
  font-size: 11px;
  color: var(--k-muted);

  &--warn {
    color: var(--k-warning);
  }
}
</style>
