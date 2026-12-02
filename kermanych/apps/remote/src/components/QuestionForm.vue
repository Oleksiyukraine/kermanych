<script setup lang="ts">
// Answering an agent's question from the phone (decision 3). The request is the session's
// `pendingUiRequest` (RpcExtensionUIRequest), answered with POST /answer:
//   select → one button per option ({ value })   confirm → Так / Ні ({ confirmed })
//   input / editor → a text field ({ value })    always «Скасувати» ({ cancelled: true }).
//   questionnaire («Анкета рішень», docs/specs/2026-12-02-decision-questionnaire.md, decision 10)
//     → every question opens on the agent's recommendation, a «Свій варіант / коментар» field
//     under each, one «Надіслати» ({ decisions }); no «Скасувати» — a message replaces the form.
// After the api accepts, the form stays locked until the session's update clears the question
// (the socket echo), at most PENDING_MAX_MS. SessionScreen keys this form by the request id.
import { computed, ref } from "vue";
import type { DecisionAnswer, RpcExtensionUIRequest, RpcExtensionUIResponse } from "@kermanych/core";
import { decisionAnswersValid, decisionDefaults, decisionPayload, decisionWithOption, decisionWithText, isQuestionnaire } from "@kermanych/core/decision-questionnaire";
import { useAction, usePending } from "../lib/async";
import { t } from "../lib/i18n";
import { actions } from "../lib/store";
import KButton from "./KButton.vue";

const props = defineProps<{ sessionId: string; request: RpcExtensionUIRequest }>();

const text = ref("");
/** Which button sent the answer that is running — that one spins, every one is locked. */
const pressed = ref("");
const answered = usePending();

const questionnaire = computed(() => (isQuestionnaire(props.request) ? props.request : null));
const decisions = ref<DecisionAnswer[]>(questionnaire.value ? decisionDefaults(questionnaire.value.questions) : []);
const decisionsValid = computed(
  () => !!questionnaire.value && decisionAnswersValid(questionnaire.value.questions, decisionPayload(decisions.value)),
);
const ownMissing = (i: number) => decisions.value[i]?.option === undefined && !decisions.value[i]?.text?.trim();

type Reply = { type: "value"; value: string } | { type: "confirmed"; confirmed: boolean } | { type: "cancelled" } | { type: "decisions" };

const { run, busy, error } = useAction(async (button: string, reply: Reply) => {
  pressed.value = button;
  const base = { type: "extension_ui_response" as const, id: props.request.id };
  const res: RpcExtensionUIResponse =
    reply.type === "value"
      ? { ...base, value: reply.value }
      : reply.type === "confirmed"
        ? { ...base, confirmed: reply.confirmed }
        : reply.type === "decisions"
          ? { ...base, decisions: decisionPayload(decisions.value) }
          : { ...base, cancelled: true };
  await actions.answer(props.sessionId, res);
  answered.mark(props.request.id);
});

const locked = computed(() => busy.value || answered.has(props.request.id));
const spins = (button: string) => busy.value && pressed.value === button;
</script>

<template>
  <section class="question" :aria-busy="locked || undefined">
    <h2 class="question__title">{{ questionnaire ? t("question.form") : request.title || t("question.title") }}</h2>
    <p v-if="request.message" class="question__message">{{ request.message }}</p>

    <form v-if="questionnaire" class="question__form" @submit.prevent="decisionsValid && run('decisions', { type: 'decisions' })">
      <fieldset v-for="(q, i) in questionnaire.questions" :key="q.id" class="question__q" :disabled="locked">
        <legend class="question__header">{{ q.header }}</legend>
        <p class="question__message">{{ q.question }}</p>
        <label
          v-for="(option, j) in q.options"
          :key="j"
          class="question__choice"
          :class="{ 'question__choice--on': decisions[i]?.option === j }"
        >
          <input
            type="radio"
            :name="`${request.id}:${q.id}`"
            :checked="decisions[i]?.option === j"
            @change="decisions[i] = decisionWithOption(decisions[i]!, j)"
          />
          <span class="question__choice-body">
            <span>
              {{ option.label }}
              <span v-if="j === q.recommended" class="question__rec">{{ t("question.recommended") }}</span>
            </span>
            <span class="question__desc">{{ option.description }}</span>
          </span>
        </label>
        <label class="question__choice" :class="{ 'question__choice--on': decisions[i]?.option === undefined }">
          <input
            type="radio"
            :name="`${request.id}:${q.id}`"
            :checked="decisions[i]?.option === undefined"
            @change="decisions[i] = decisionWithOption(decisions[i]!, undefined)"
          />
          <span class="question__choice-body">{{ t("question.own") }}</span>
        </label>
        <textarea
          class="question__field"
          :class="{ 'question__field--missing': ownMissing(i) }"
          rows="2"
          :value="decisions[i]?.text ?? ''"
          :placeholder="t('question.field')"
          :aria-label="`${q.header}: ${t('question.field')}`"
          @input="decisions[i] = decisionWithText(decisions[i]!, ($event.target as HTMLTextAreaElement).value)"
        />
      </fieldset>
      <p v-if="!decisionsValid" class="question__hint">{{ t("question.ownEmpty") }}</p>
      <KButton type="submit" variant="primary" block :loading="spins('decisions')" :disabled="locked || !decisionsValid">
        {{ t("question.send") }}
      </KButton>
    </form>

    <div v-else-if="request.method === 'select'" class="question__options">
      <KButton
        v-for="(option, i) in request.options ?? []"
        :key="i"
        block
        :loading="spins(`option-${i}`)"
        :disabled="locked"
        @click="run(`option-${i}`, { type: 'value', value: option })"
      >
        {{ option }}
      </KButton>
    </div>

    <div v-else-if="request.method === 'confirm'" class="question__row">
      <KButton variant="primary" block :loading="spins('yes')" :disabled="locked" @click="run('yes', { type: 'confirmed', confirmed: true })">
        {{ t("question.yes") }}
      </KButton>
      <KButton block :loading="spins('no')" :disabled="locked" @click="run('no', { type: 'confirmed', confirmed: false })">
        {{ t("question.no") }}
      </KButton>
    </div>

    <form v-else class="question__input" @submit.prevent="run('answer', { type: 'value', value: text })">
      <textarea
        v-model="text"
        class="question__field"
        :rows="request.method === 'editor' ? 5 : 2"
        :placeholder="request.placeholder || t('question.placeholder')"
        :disabled="locked"
      />
      <KButton type="submit" variant="primary" block :loading="spins('answer')" :disabled="locked">{{ t("question.answer") }}</KButton>
    </form>

    <KButton v-if="!questionnaire" variant="ghost" block :loading="spins('cancel')" :disabled="locked" @click="run('cancel', { type: 'cancelled' })">
      {{ t("question.cancel") }}
    </KButton>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.question {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  border-radius: var(--k-r-lg);
  border: var(--k-rule-thin) solid color-mix(in srgb, var(--k-accent) 45%, var(--k-line));
  background: var(--k-surface);
  max-height: 55dvh;
  overflow-y: auto;
}
.question__title {
  margin: 0;
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
}
.question__message {
  margin: 0;
  color: var(--k-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.question__options,
.question__input,
.question__form {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
}
.question__row {
  display: flex;
  gap: var(--k-sp-2);
}
.question__field {
  width: 100%;
  padding: var(--k-sp-2) var(--k-sp-3);
  border-radius: var(--k-r);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  background: var(--k-bg);
  resize: vertical;
}
.question__field--missing {
  border-color: var(--k-warning);
}
.question__q {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  margin: 0 0 var(--k-sp-2);
  padding: 0;
  border: 0;
  min-width: 0;
}
.question__header {
  padding: 0;
  font-size: var(--k-fs-sm);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--k-muted);
}
.question__choice {
  display: flex;
  align-items: flex-start;
  gap: var(--k-sp-2);
  min-height: 44px;
  padding: var(--k-sp-2) var(--k-sp-3);
  border-radius: var(--k-r);
  border: var(--k-rule-thin) solid var(--k-line-strong);
}
.question__choice input {
  margin-top: 3px;
  accent-color: var(--k-accent);
  flex: none;
}
.question__choice--on {
  border-color: var(--k-accent);
}
.question__choice-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.question__rec {
  margin-left: 4px;
  font-size: var(--k-fs-sm);
  color: var(--k-accent);
}
.question__desc {
  color: var(--k-muted);
  font-size: var(--k-fs-sm);
  white-space: pre-wrap;
}
.question__hint {
  margin: 0;
  color: var(--k-warning);
  font-size: var(--k-fs-sm);
}
.question p.error-text {
  margin: 0;
}
</style>
