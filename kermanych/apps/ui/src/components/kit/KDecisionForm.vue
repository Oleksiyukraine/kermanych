<template>
  <!-- «Анкета рішень»: the agent's independent questions in one form, at the end of the log in
       place of the decision block and with its accent strip
       (docs/specs/2026-12-02-decision-questionnaire.md). Its layout is
       docs/specs/2026-12-05-decision-form-layout.md: a list of the decisions (number, header, the
       chosen option) and ONE question open — beside the list when the form is wide, under it
       when narrow; a single question has no list. Every question opens on the agent's
       recommendation. «Свій варіант» and «+ коментар» share one line, and their text field shows
       only when asked for. The last line («Далі», «Надіслати») sticks to the bottom of the log.
       No «Скасувати»: the way out is a message from the composer, which replaces the form. The
       form leads there itself (docs/specs/2026-12-15-decision-form-free-reply-hint.md): «Жоден
       не підходить» in the action bar puts the caret in the composer, and while the composer
       holds text the form steps back and its bar says the message will take its place. -->
  <div
    ref="rootEl"
    class="k-decision"
    :class="{ 'k-decision--superseded': superseded }"
    :aria-busy="answering || undefined"
    @keydown="onKeydown"
  >
    <div class="k-decision__head mono">
      <span>{{ t('kit.decisionForm.head') }}</span>
      <span v-if="many" class="k-decision__count">{{ t('kit.decisionForm.count', { n: questions.length }, questions.length) }}</span>
    </div>

    <div class="k-decision__body" :class="{ 'k-decision__body--many': many }">
      <ol v-if="many" class="k-decision__list" :aria-label="t('kit.decisionForm.listAria')">
        <li v-for="(q, i) in questions" :key="q.id">
          <button
            type="button"
            class="k-decision__row"
            :class="{ 'k-decision__row--open': i === place.open, 'k-decision__row--seen': place.seen.includes(i) }"
            :aria-current="i === place.open ? 'true' : undefined"
            :disabled="answering"
            @click="openQuestion(i)"
          >
            <span class="k-decision__num mono">{{ i + 1 }}</span>
            <span v-tip.overflow="q.header" class="k-decision__row-title">{{ q.header }}</span>
            <span class="k-decision__row-answer" :class="`k-decision__row-answer--${rows[i]!.state}`">
              <span v-tip.overflow="rows[i]!.text" class="k-decision__row-text">{{ rows[i]!.text || t('kit.decisionForm.ownMissing') }}</span>
              <span v-for="tag in rows[i]!.tags" :key="tag" class="k-decision__tag mono">{{ t(`kit.decisionForm.tag.${tag}`) }}</span>
            </span>
          </button>
        </li>
      </ol>

      <!-- The open question and, under it in the same grid cell, an invisible copy of every
           question: the cell is as tall as the tallest of them, so opening another question
           never moves the list, the bar or the log around the form. Opening another question
           scrolls the cell: the old one leaves the way the list goes, the new one comes in from
           the other side; both share the cell while they pass. -->
      <div class="k-decision__stage">
        <!-- Keyed by the question: its radios and field start clean, never patched from the last one. -->
        <Transition :name="`k-decision-${direction}`">
          <fieldset :key="current.id" ref="detailEl" class="k-decision__detail" :disabled="answering">
            <legend class="k-decision__title">{{ current.header }}</legend>
            <!-- The agent's prose through markdown-it with raw HTML off, as the log renders it. -->
            <div class="k-decision__question k-log__markdown" v-html="html[place.open]!.question" />

            <div class="k-decision__options">
              <label
                v-for="(opt, j) in current.options"
                :key="j"
                class="k-decision__option"
                :class="{ 'k-decision__option--on': answer.option === j }"
              >
                <input
                  type="radio"
                  class="k-decision__radio"
                  :name="group"
                  :checked="answer.option === j"
                  @change="drafts.pick(request, place.open, j)"
                />
                <span class="k-decision__key mono" aria-hidden="true">{{ j + 1 }}</span>
                <span class="k-decision__option-body">
                  <span class="k-decision__label">
                    {{ opt.label }}
                    <span v-if="j === current.recommended" class="k-decision__rec mono">{{ t('kit.decisionForm.recommended') }}</span>
                  </span>
                  <span class="k-decision__desc k-log__markdown" v-html="html[place.open]!.options[j]" />
                </span>
              </label>
            </div>

            <div class="k-decision__extra">
              <label class="k-decision__own" :class="{ 'k-decision__own--on': own }" @click="onOwnClick">
                <input
                  type="radio"
                  class="k-decision__radio"
                  :name="group"
                  :checked="own"
                  @change="drafts.pick(request, place.open, undefined)"
                />
                <span class="k-decision__key mono" aria-hidden="true">{{ current.options.length + 1 }}</span>
                <span>{{ t('kit.decisionForm.own') }}</span>
              </label>
              <button v-if="!fieldShown" type="button" class="k-decision__add mono" @click="addComment">
                {{ t('kit.decisionForm.addComment') }}
              </button>
            </div>

            <textarea
              v-if="fieldShown"
              class="k-decision__field mono"
              :class="{ 'k-decision__field--missing': own && !answer.text?.trim() }"
              rows="2"
              :value="answer.text ?? ''"
              :placeholder="t(own ? 'kit.decisionForm.ownField' : 'kit.decisionForm.commentField')"
              :aria-label="t('kit.decisionForm.fieldAria', { header: current.header })"
              @input="drafts.write(request, place.open, ($event.target as HTMLTextAreaElement).value)"
            />
          </fieldset>
        </Transition>

        <fieldset
          v-for="(q, i) in questions"
          :key="`ghost:${q.id}`"
          class="k-decision__detail k-decision__ghost"
          aria-hidden="true"
          inert
        >
          <legend class="k-decision__title">{{ q.header }}</legend>
          <div class="k-decision__question k-log__markdown" v-html="html[i]!.question" />
          <div class="k-decision__options">
            <div v-for="(opt, j) in q.options" :key="j" class="k-decision__option">
              <span class="k-decision__key mono">{{ j + 1 }}</span>
              <span class="k-decision__option-body">
                <span class="k-decision__label">
                  {{ opt.label }}
                  <span v-if="j === q.recommended" class="k-decision__rec mono">{{ t('kit.decisionForm.recommended') }}</span>
                </span>
                <span class="k-decision__desc k-log__markdown" v-html="html[i]!.options[j]" />
              </span>
            </div>
          </div>
          <div class="k-decision__extra">
            <span class="k-decision__own">
              <span class="k-decision__key mono">{{ q.options.length + 1 }}</span>
              <span>{{ t('kit.decisionForm.own') }}</span>
            </span>
          </div>
          <textarea v-if="fieldOpen(i)" class="k-decision__field mono" rows="2" tabindex="-1" />
        </fieldset>
      </div>
    </div>

    <div class="k-decision__foot">
      <span class="k-decision__hint mono" :class="hintClass" aria-live="polite">{{ hint }}</span>
      <KBtn v-if="reply && !superseded" variant="ghost" :disabled="answering" @click="emit('reply')">
        {{ t('kit.decisionForm.none') }}
      </KBtn>
      <KBtn v-if="place.open < questions.length - 1" variant="secondary" :disabled="answering" @click="next">
        {{ t('kit.decisionForm.next') }}<KKbd tone="muted" class="k-decision__kbd">⏎</KKbd>
      </KBtn>
      <KBtn variant="primary" class="k-decision__send" :loading="answering" :disabled="invalid >= 0" @click="send">
        {{ t('kit.decisionForm.send') }}<KKbd class="k-decision__kbd">⌘⏎</KKbd>
      </KBtn>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { decisionInvalidIndex, decisionRow, type DecisionQuestion, type RpcExtensionUIResponse } from '@kermanych/core';
import KBtn from './KBtn.vue';
import KKbd from './KKbd.vue';
import { decisionKey } from '../../lib/decision-form';
import { trackFeature } from '../../lib/telemetry';
import { renderDecisionInline, renderDecisionText } from '../../lib/markdown';
import { useDecisionDrafts } from '../../stores/decision-drafts';

const { t } = useI18n();

const props = defineProps<{
  request: { id: string; questions: DecisionQuestion[] };
  // The answer is being delivered, and stays so until the session drops the request
  // (AgentsPage's `answerKey` pending mark): the form is locked.
  answering?: boolean | undefined;
  // A composer is there to write in instead: «Жоден не підходить» shows and emits `reply`.
  reply?: boolean | undefined;
  // The composer holds a message, which will replace the form once sent: the form steps back.
  superseded?: boolean | undefined;
}>();

// `open`: the operator opened a question — the log brings its first line into view (KPanel).
// `reply`: no option fits — the host puts the caret in its composer.
const emit = defineEmits<{ answer: [res: RpcExtensionUIResponse]; open: []; reply: [] }>();

const drafts = useDecisionDrafts();
const questions = computed(() => props.request.questions);
const many = computed(() => questions.value.length > 1);
const answers = computed(() => drafts.answers(props.request));
const place = computed(() => drafts.place(props.request));
const current = computed(() => questions.value[place.value.open]!);
const answer = computed(() => answers.value[place.value.open]!);
const own = computed(() => answer.value.option === undefined);
const group = computed(() => `${props.request.id}:${current.value.id}`);
// The first question that cannot be sent — «Свій варіант» with no text — or -1.
const invalid = computed(() => decisionInvalidIndex(questions.value, answers.value));

// Every question's prose rendered once: the open question and its invisible copy share it.
const html = computed(() =>
  questions.value.map((q) => ({
    question: renderDecisionText(q.question),
    options: q.options.map((o) => renderDecisionInline(o.description)),
  })),
);

// The rows of the list: each answer as it stands, muted while it is still the agent's
// recommendation, so the operator's own edits stand out.
const rows = computed(() => questions.value.map((q, i) => decisionRow(q, answers.value[i]!)));

const hint = computed(() => {
  if (props.superseded) return t('kit.decisionForm.superseded');
  if (invalid.value >= 0) return many.value ? t('kit.decisionForm.ownEmptyAt', { n: invalid.value + 1 }) : t('kit.decisionForm.ownEmpty');
  const seen = place.value.seen.length;
  return seen < questions.value.length ? t('kit.decisionForm.seen', { seen, total: questions.value.length }) : '';
});

const hintClass = computed(() =>
  props.superseded ? 'k-decision__hint--superseded' : invalid.value >= 0 ? 'k-decision__hint--warn' : undefined,
);

// The text field shows once it is asked for: «Свій варіант», «+ коментар», or text already in it.
const commenting = ref(new Set<string>());
const fieldShown = computed(() => fieldOpen(place.value.open));
function fieldOpen(i: number): boolean {
  const a = answers.value[i]!;
  return a.option === undefined || !!a.text || commenting.value.has(questions.value[i]!.id);
}

const rootEl = ref<HTMLElement | null>(null);
// The open question's fieldset. While another question scrolls out, the old fieldset is still
// in the DOM ahead of this one, so its controls are looked up here, never in the whole form.
const detailEl = ref<HTMLElement | null>(null);
function focus(selector: string, scope = detailEl): void {
  void nextTick(() => scope.value?.querySelector<HTMLElement>(selector)?.focus());
}

// Which way the question pane scrolls: down the list, the new question comes from below.
const direction = ref<'next' | 'prev'>('next');
watch(
  () => place.value.open,
  (now, before) => {
    direction.value = now < before ? 'prev' : 'next';
  },
);

// Opening a question puts the focus on its chosen option, so the keys go on from there.
function openQuestion(index: number): void {
  drafts.open(props.request, index);
  focus('.k-decision__radio:checked');
  emit('open');
}

function next(): void {
  if (place.value.open < questions.value.length - 1) openQuestion(place.value.open + 1);
  else focus('.k-decision__send', rootEl);
}

function pickOwn(): void {
  drafts.pick(props.request, place.value.open, undefined);
  focus('.k-decision__field');
}

// A pointer click on «Свій варіант» goes on to its field: picked here, ahead of the radio's own
// `change`, so the field is rendered by the time the focus looks for it. Walking the radios
// with the arrow keys also clicks the one it lands on (`detail` 0), and must not leave the group.
// A locked form's label still hears the click, though its radio does not.
function onOwnClick(e: MouseEvent): void {
  if (e.detail > 0 && !props.answering) pickOwn();
}

function addComment(): void {
  commenting.value.add(current.value.id);
  focus('.k-decision__field');
}

function send(): void {
  if (invalid.value >= 0 || props.answering) return;
  trackFeature('decision_form_answered');
  emit('answer', drafts.response(props.request));
}

function onKeydown(e: KeyboardEvent): void {
  if (props.answering) return;
  const tag = (e.target as HTMLElement).tagName;
  const action = decisionKey(e, tag === 'TEXTAREA' ? 'field' : tag === 'BUTTON' || tag === 'A' ? 'control' : 'other', current.value.options.length);
  if (!action) return;
  e.preventDefault();
  if (action === 'send') send();
  else if (action === 'next') next();
  else if (action === 'own') pickOwn();
  else {
    drafts.pick(props.request, place.value.open, action.pick);
    focus('.k-decision__radio:checked');
  }
}
</script>

<style scoped lang="scss">
// The decision block's look (KPanel `.k-panel__decision`): the one accent strip in the log.
// The form is its own size container: the list stands beside the question from 840px.
.k-decision {
  container: k-decision / inline-size;
  margin-top: 14px;
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-left: 2px solid var(--k-accent);
  white-space: normal;
}

.k-decision__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 0;
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-accent);
}

.k-decision__count {
  letter-spacing: 0.06em;
  text-transform: none;
  color: var(--k-muted);
}

.k-decision__body {
  display: grid;
  gap: 14px;
  padding: 10px 14px 14px;
}

// ── the list of decisions ──
.k-decision__list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  // The rows' own padding hangs into the form's: their text lines up with the question's.
  margin: 0 -8px;
  padding: 0;
  list-style: none;
}

.k-decision__row {
  display: grid;
  grid-template-columns: 18px minmax(0, 2fr) minmax(0, 3fr);
  column-gap: 10px;
  align-items: center;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: 13px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s;

  &:hover:not(:disabled),
  &--open {
    background: var(--k-surface2);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: -1px;
  }

  &:disabled {
    cursor: default;
    opacity: 0.7;
  }
}

// Hollow: not opened yet. Filled: opened. Accent: open now.
.k-decision__num {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1px solid var(--k-line-strong);
  border-radius: 50%;
  font-size: 10.5px;
  color: var(--k-muted);
}

.k-decision__row--seen .k-decision__num {
  border-color: transparent;
  background: color-mix(in srgb, var(--k-text) 12%, transparent);
  color: var(--k-text);
}

.k-decision__row--open .k-decision__num {
  border-color: var(--k-accent);
  background: var(--k-accent);
  color: var(--k-on-accent);
}

.k-decision__row-title,
.k-decision__row-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.k-decision__row-answer {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  color: var(--k-muted);

  &--changed,
  &--own {
    color: var(--k-text);
  }

  &--missing {
    color: var(--k-warning);
  }
}

.k-decision__tag {
  flex: none;
  font-size: 10px;
  letter-spacing: 0.06em;
}

// ── the open question ──
// One grid cell for the open question and the invisible copies of all of them (the template).
// The cell clips top and bottom, so a question scrolling in or out shows only inside it; the
// 4px of padding taken back by the margin keep the focus outlines of the edge rows uncut.
.k-decision__stage {
  display: grid;
  min-width: 0;
  max-width: 720px;
  overflow-x: visible;
  overflow-y: clip;
  padding-block: 4px;
  margin-block: -4px;

  > * {
    grid-area: 1 / 1;
  }
}

// Opening another question scrolls the pane: forward, the open question goes up and the next
// one comes from below; back, the other way. The two pass in the same grid cell.
.k-decision-next-enter-active,
.k-decision-prev-enter-active {
  transition:
    transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1),
    opacity 0.24s ease-out;
}

.k-decision-next-leave-active,
.k-decision-prev-leave-active {
  transition:
    transform 0.16s ease-in,
    opacity 0.16s ease-in;
  pointer-events: none;
}

.k-decision-next-enter-from,
.k-decision-prev-leave-to {
  opacity: 0;
  transform: translateY(32px);
}

.k-decision-next-leave-to,
.k-decision-prev-enter-from {
  opacity: 0;
  transform: translateY(-32px);
}

// Reduced motion: the questions cross-fade in place.
@media (prefers-reduced-motion: reduce) {
  .k-decision-next-enter-from,
  .k-decision-next-leave-to,
  .k-decision-prev-enter-from,
  .k-decision-prev-leave-to {
    transform: none;
  }
}

.k-decision__detail {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.k-decision__ghost {
  visibility: hidden;
  pointer-events: none;
}

.k-decision__title {
  padding: 0;
  margin-bottom: 6px;
  font-family: var(--k-font-ui);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--k-text);
}

// The agent's prose, as the log renders it (global `.k-log__markdown`), a step denser.
.k-decision__question {
  margin-bottom: 12px;
  font-size: 13px;
  line-height: 1.55;
}

// The options read as a list, like the decisions beside them: no box per option, the chosen
// one on the same tint as the open row of the list, and its number key the only accent. The
// rows hang into the form's padding, so their text lines up with the question's.
.k-decision__options {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 -10px;
}

.k-decision__option {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--k-r-sm);
  cursor: pointer;
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-surface2) 50%, transparent);
  }

  &--on,
  &--on:hover {
    background: var(--k-surface2);
  }
}

// The native radio keeps the arrow keys and the accessibility tree; the numbered key beside
// it is what is seen.
.k-decision__radio {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}

.k-decision__option:has(.k-decision__radio:focus-visible),
.k-decision__own:has(.k-decision__radio:focus-visible) {
  outline: 1px solid var(--k-accent);
  outline-offset: 1px;
}

.k-decision__key {
  display: grid;
  place-items: center;
  flex: none;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border: 1px solid var(--k-line-strong);
  border-radius: 4px;
  font-size: 10.5px;
  color: var(--k-muted);
}

.k-decision__option--on .k-decision__key,
.k-decision__own--on .k-decision__key {
  border-color: var(--k-accent);
  background: var(--k-accent);
  color: var(--k-on-accent);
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
  font-weight: 600;
  line-height: 1.4;
  color: var(--k-text);
}

// Muted, as «рек.» in the list: the agent's pick is a note, not a second accent.
.k-decision__rec {
  margin-left: 6px;
  font-size: 10.5px;
  font-weight: 400;
  letter-spacing: 0.06em;
  color: var(--k-muted);
}

.k-decision__desc {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-muted);

  :deep(code) {
    font-size: 11.5px;
  }
}

// «Свій варіант» and «+ коментар» on one line, the key under the options' keys.
.k-decision__extra {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
}

.k-decision__own {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
  font-family: var(--k-font-ui);
  font-size: 13px;
  color: var(--k-muted);
  cursor: pointer;

  &:hover,
  &--on {
    color: var(--k-text);
  }

  .k-decision__key {
    margin-top: 0;
  }
}

.k-decision__add {
  padding: 5px 0;
  border: 0;
  background: none;
  font-size: 11px;
  color: var(--k-muted);
  cursor: pointer;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 2px;
  }
}

.k-decision__field {
  display: block;
  width: 100%;
  margin-top: 4px;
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

.k-decision__detail:disabled {
  .k-decision__option,
  .k-decision__own {
    cursor: default;
    opacity: 0.7;
  }
}

// ── the action bar: stuck to the bottom of the log while the form is in view ──
// A sticky box stops at the scroller's padding, so the offset takes the log's own bottom padding
// back (`--k-panel-log-end`, KPanel): the bar sits on the log's edge, nothing shows under it.
.k-decision__foot {
  position: sticky;
  bottom: calc(-1 * var(--k-panel-log-end, 0px));
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--k-line);
  background: var(--k-surface);
}

.k-decision__hint {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--k-muted);

  &--warn {
    color: var(--k-warning);
  }
}

.k-decision__kbd {
  margin-left: 8px;
}

// A message in the composer will replace the form: the questions fade back, still usable, and the
// bar's line is what is read.
.k-decision__head,
.k-decision__body {
  transition: opacity 0.16s;
}

// Back in the form (the focus in it), the questions read in full again. Not on hover: the
// pointer is still over the form right after «Жоден не підходить».
.k-decision--superseded {
  .k-decision__head,
  .k-decision__body {
    opacity: 0.4;
  }

  &:focus-within {
    .k-decision__head,
    .k-decision__body {
      opacity: 1;
    }
  }
}

.k-decision__hint--superseded {
  color: var(--k-text);
}

// A row on two lines: the answer under the header, which may wrap.
@mixin row-stacked {
  .k-decision__row {
    grid-template-columns: 18px minmax(0, 1fr);
    row-gap: 1px;
    align-items: start;
  }

  .k-decision__row-title {
    white-space: normal;
  }

  .k-decision__row-answer {
    grid-column: 2;
    font-size: 12px;
  }
}

// Wide: the list beside the question. 840px leaves the question about 540px beside a 260px list.
@container k-decision (min-width: 840px) {
  .k-decision__body--many {
    grid-template-columns: 260px minmax(0, 1fr);
    column-gap: 24px;
    align-items: start;
  }

  .k-decision__row {
    padding: 7px 8px;
  }

  @include row-stacked;
}

@container k-decision (max-width: 460px) {
  @include row-stacked;
}
</style>
