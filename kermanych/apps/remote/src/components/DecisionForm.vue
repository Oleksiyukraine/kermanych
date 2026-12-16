<script setup lang="ts">
// «Анкета рішень» on the phone (docs/specs/2026-12-02-decision-questionnaire.md, decision 10), laid
// out as on the computer (docs/specs/2026-12-05-decision-form-layout.md, decision 10): the list
// of decisions — number, header, the chosen option — and ONE question open under it; «Свій
// варіант» and «+ коментар» share a line and their field shows when asked for; «Далі» and
// «Надіслати» stay stuck to the bottom of the box the form scrolls in. Every question stands on
// the agent's recommendation. Unlike the computer's form, several questions open on the list
// alone: the list fills the phone's box, so a question opened under it would count as read
// without ever being on screen. The agent's text is shown as written: nothing it writes becomes
// markup on the phone (lib/text.ts).
import { computed, nextTick, ref } from "vue";
import type { DecisionAnswer, DecisionQuestion } from "@kermanych/core";
import {
  decisionDefaults,
  decisionInvalidIndex,
  decisionPayload,
  decisionRow,
  decisionWithOption,
  decisionWithText,
  readDecisionDraft,
  type DecisionRow,
} from "@kermanych/core/decision-questionnaire";
import { t, type TextKey } from "../lib/i18n";
import KButton from "./KButton.vue";

const props = defineProps<{
  /** The request's id: it names the radio groups. */
  id: string;
  questions: DecisionQuestion[];
  /** The form as the operator left it on the computer (docs/specs/2026-12-16-persist-decision-questionnaire.md). */
  draft?: DecisionAnswer[] | undefined;
  /** The answer is on its way or accepted: nothing can be changed. */
  locked: boolean;
  /** «Надіслати» spins. */
  sending: boolean;
  /** The composer holds a message, which will replace the form once sent: the form steps back. */
  superseded: boolean;
}>();
// `reply`: «Жоден не підходить» — the screen puts the caret in its composer
// (docs/specs/2026-12-15-decision-form-free-reply-hint.md).
const emit = defineEmits<{ send: [decisions: DecisionAnswer[]]; reply: [] }>();

const TAGS: Record<DecisionRow["tags"][number], TextKey> = {
  rec: "question.tagRec",
  changed: "question.tagChanged",
  own: "question.tagOwn",
  comment: "question.tagComment",
};

const answers = ref<DecisionAnswer[]>(readDecisionDraft(props.questions, props.draft) ?? decisionDefaults(props.questions));
/** The open question; -1: the list alone, as a form of several questions arrives. */
const open = ref(props.questions.length > 1 ? -1 : 0);
/** The questions opened so far; the rest still stand on the recommendation, unread. */
const seen = ref(new Set<number>(open.value < 0 ? [] : [0]));
/** The questions whose «+ коментар» was pressed. */
const commenting = ref(new Set<number>());

const current = computed(() => props.questions[open.value]);
const answer = computed(() => answers.value[open.value]);
const own = computed(() => !!answer.value && answer.value.option === undefined);
const rows = computed(() => props.questions.map((q, i) => decisionRow(q, answers.value[i]!)));
/** The first question that cannot be sent — «Свій варіант» with no text — or -1. */
const invalid = computed(() => decisionInvalidIndex(props.questions, answers.value));
const fieldShown = computed(() => own.value || !!answer.value?.text || commenting.value.has(open.value));
const fieldLabel = computed(() => t(own.value ? "question.ownField" : "question.commentField"));
const hint = computed(() => {
  const total = props.questions.length;
  if (props.superseded) return t("question.superseded");
  if (invalid.value >= 0) return total > 1 ? t("question.ownEmptyAt", { n: invalid.value + 1 }) : t("question.ownEmpty");
  return seen.value.size < total ? t("question.seen", { seen: seen.value.size, total }) : "";
});

const root = ref<HTMLElement>();
const field = ref<HTMLTextAreaElement>();
const OPEN_GAP_PX = 8;

// An opened question starts at the top of the box the form scrolls in: on a phone the list is
// taller than the box's first screen, and the question is what is read next.
function show(index: number): void {
  open.value = index;
  seen.value.add(index);
  void nextTick(() => {
    const question = root.value?.querySelector<HTMLElement>(".dform__q");
    let box = root.value?.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    if (question && box) box.scrollTop += question.getBoundingClientRect().top - box.getBoundingClientRect().top - OPEN_GAP_PX;
  });
}

/** `option` undefined picks «Свій варіант», whose field takes the caret. */
function pick(option: number | undefined): void {
  answers.value[open.value] = decisionWithOption(answers.value[open.value]!, option);
  if (option === undefined) void nextTick(() => field.value?.focus());
}

function addComment(): void {
  commenting.value.add(open.value);
  void nextTick(() => field.value?.focus());
}
</script>

<template>
  <div ref="root" class="dform" :class="{ 'dform--superseded': superseded }">
    <ol v-if="questions.length > 1" class="dform__list" :aria-label="t('question.listAria')">
      <li v-for="(q, i) in questions" :key="q.id">
        <button
          type="button"
          class="dform__row"
          :class="{ 'dform__row--open': i === open, 'dform__row--seen': seen.has(i) }"
          :aria-current="i === open ? 'true' : undefined"
          :disabled="locked"
          @click="show(i)"
        >
          <span class="dform__num">{{ i + 1 }}</span>
          <span class="dform__row-title">{{ q.header }}</span>
          <span class="dform__row-answer" :class="`dform__row-answer--${rows[i]!.state}`">
            {{ rows[i]!.text || t("question.ownMissing") }}
            <span v-for="tag in rows[i]!.tags" :key="tag" class="dform__tag">{{ t(TAGS[tag]) }}</span>
          </span>
        </button>
      </li>
    </ol>

    <!-- Keyed by the question: its radios and field start clean, never patched from the last one. -->
    <fieldset v-if="current && answer" :key="current.id" class="dform__q" :disabled="locked">
      <legend class="dform__header">{{ current.header }}</legend>
      <p class="dform__text">{{ current.question }}</p>
      <label
        v-for="(option, j) in current.options"
        :key="j"
        class="dform__choice"
        :class="{ 'dform__choice--on': answer.option === j }"
      >
        <input type="radio" :name="`${id}:${current.id}`" :checked="answer.option === j" @change="pick(j)" />
        <span class="dform__choice-body">
          <span>
            {{ option.label }}
            <span v-if="j === current.recommended" class="dform__rec">{{ t("question.recommended") }}</span>
          </span>
          <span class="dform__desc">{{ option.description }}</span>
        </span>
      </label>
      <div class="dform__extra">
        <label class="dform__own" :class="{ 'dform__own--on': own }">
          <input type="radio" :name="`${id}:${current.id}`" :checked="own" @change="pick(undefined)" />
          {{ t("question.own") }}
        </label>
        <button v-if="!fieldShown" type="button" class="dform__add" @click="addComment">{{ t("question.addComment") }}</button>
      </div>
      <textarea
        v-if="fieldShown"
        ref="field"
        class="dform__field"
        :class="{ 'dform__field--missing': own && !answer.text?.trim() }"
        rows="2"
        :value="answer.text ?? ''"
        :placeholder="fieldLabel"
        :aria-label="`${current.header}: ${fieldLabel}`"
        @input="answers[open] = decisionWithText(answer, ($event.target as HTMLTextAreaElement).value)"
      />
    </fieldset>

    <div class="dform__bar">
      <p
        v-if="hint"
        class="dform__hint"
        :class="superseded ? 'dform__hint--superseded' : { 'dform__hint--warn': invalid >= 0 }"
        aria-live="polite"
      >
        {{ hint }}
      </p>
      <KButton v-if="!superseded" class="dform__none" variant="ghost" :disabled="locked" @click="emit('reply')">
        {{ t("question.none") }}
      </KButton>
      <KButton v-if="open < questions.length - 1" :disabled="locked" @click="show(open + 1)">{{ t("question.next") }}</KButton>
      <KButton variant="primary" :loading="sending" :disabled="locked || invalid >= 0" @click="emit('send', decisionPayload(answers))">
        {{ t("question.send") }}
      </KButton>
    </div>
  </div>
</template>

<style scoped>
.dform {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
}

/* ── the list of decisions ── */
.dform__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 calc(-1 * var(--k-sp-2));
  padding: 0;
  list-style: none;
}
.dform__row {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr);
  column-gap: var(--k-sp-2);
  row-gap: 1px;
  align-items: start;
  width: 100%;
  min-height: 44px;
  padding: var(--k-sp-2);
  border: 0;
  border-radius: var(--k-r);
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.dform__row--open {
  background: var(--k-surface2);
}
/* Hollow: not opened yet. Filled: opened. Accent: open now. */
.dform__num {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
.dform__row--seen .dform__num {
  border-color: transparent;
  background: color-mix(in srgb, var(--k-text) 12%, transparent);
  color: var(--k-text);
}
.dform__row--open .dform__num {
  border-color: var(--k-accent);
  background: var(--k-accent);
  color: var(--k-on-accent);
}
.dform__row-title,
.dform__row-answer {
  overflow-wrap: anywhere;
}
/* Muted while it is still the agent's recommendation, so the operator's own edits stand out. */
.dform__row-answer {
  grid-column: 2;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}
.dform__row-answer--changed,
.dform__row-answer--own {
  color: var(--k-text);
}
.dform__row-answer--missing {
  color: var(--k-warning);
}
.dform__tag {
  margin-left: 2px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
}

/* ── the open question ── */
.dform__q {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
/* A legend stands outside its fieldset's flex column, so the column's gap does not reach it. */
.dform__header {
  padding: 0;
  margin-bottom: var(--k-sp-2);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
}
.dform__text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dform__choice {
  display: flex;
  align-items: flex-start;
  gap: var(--k-sp-2);
  min-height: 44px;
  padding: var(--k-sp-2) var(--k-sp-3);
  border-radius: var(--k-r);
  border: var(--k-rule-thin) solid var(--k-line-strong);
}
.dform__choice input,
.dform__own input {
  flex: none;
  accent-color: var(--k-accent);
}
.dform__choice input {
  margin-top: 3px;
}
.dform__choice--on {
  border-color: var(--k-accent);
}
.dform__choice-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.dform__rec {
  margin-left: 4px;
  font-size: var(--k-fs-sm);
  color: var(--k-accent);
}
.dform__desc {
  color: var(--k-muted);
  font-size: var(--k-fs-sm);
  white-space: pre-wrap;
}
/* «Свій варіант» and «+ коментар» on one line, the radio under the options' radios. */
.dform__extra {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-2);
  padding-left: calc(var(--k-sp-3) + var(--k-rule-thin));
}
.dform__own {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-height: 44px;
  color: var(--k-muted);
}
.dform__own--on {
  color: var(--k-text);
}
.dform__add {
  min-height: 44px;
  padding: 0 var(--k-sp-2);
  border: 0;
  background: none;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  cursor: pointer;
}
.dform__field {
  width: 100%;
  padding: var(--k-sp-2) var(--k-sp-3);
  border-radius: var(--k-r);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  background: var(--k-bg);
  resize: vertical;
}
.dform__field--missing {
  border-color: var(--k-warning);
}

/* ── «Далі» and «Надіслати», stuck to the bottom of the box. A sticky box stops at the
   scroller's padding, so the offset takes the box's bottom padding back (`--k-sp-3`,
   QuestionForm's `.question`) and the bar reaches its sides. ── */
/* The hint takes a line of its own over the buttons: a phone's width holds three buttons, not
   a sentence beside them. «Жоден не підходить» stands apart on the left. */
.dform__bar {
  position: sticky;
  bottom: calc(-1 * var(--k-sp-3));
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: var(--k-sp-2);
  margin: 0 calc(-1 * var(--k-sp-3));
  padding: var(--k-sp-2) var(--k-sp-3);
  border-top: var(--k-rule-thin) solid var(--k-line);
  background: var(--k-surface);
}
.dform__hint {
  flex: 1 0 100%;
  min-width: 0;
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}
.dform__hint--warn {
  color: var(--k-warning);
}
.dform__hint--superseded {
  color: var(--k-text);
}
.dform__none {
  margin-right: auto;
}
/* A message in the composer will replace the form: the questions fade back, still usable. */
.dform--superseded > :not(.dform__bar) {
  opacity: 0.4;
  transition: opacity 0.16s;
}
.dform--superseded:focus-within > :not(.dform__bar) {
  opacity: 1;
}
</style>
