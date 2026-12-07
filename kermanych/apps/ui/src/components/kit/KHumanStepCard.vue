<template>
  <!-- «Крок для людини»: a command the agent handed to the operator, at the end of the log in the
       decision block's place and with its accent strip (docs/specs/2026-12-07-human-step.md).
       Before the run: why, where, the command (editable), what output means it worked, and
       «Запустити в терміналі». After it: the command as run and its terminal, right here in the
       card (decision 3); the output goes to the agent by itself once the command ends
       (decision 4). No «Скасувати»: the way out is a message from the composer, or ■. -->
  <div ref="rootEl" class="k-step" :aria-busy="answering || undefined">
    <div class="k-step__head mono">
      <span>{{ t('kit.humanStep.head') }}</span>
      <span class="k-step__state">{{ running ? t('kit.humanStep.running') : t('kit.humanStep.waiting') }}</span>
    </div>

    <div class="k-step__body">
      <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with html off (lib/markdown) -->
      <div class="k-step__purpose" v-html="purposeHtml" />
      <div class="k-step__where mono">
        <span class="k-step__place">{{ step.place === 'checkout' ? t('kit.humanStep.checkout') : t('kit.humanStep.worktree') }}</span>
        <span class="k-step__path" :title="step.cwd">{{ step.cwd }}</span>
      </div>

      <template v-if="!running">
        <label class="k-step__label mono" :for="fieldId">{{ t('kit.humanStep.command') }}</label>
        <textarea
          :id="fieldId"
          v-model="command"
          class="k-step__command mono"
          :rows="commandRows"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          :disabled="answering"
          @keydown="onKeydown"
        />
        <div v-if="edited" class="k-step__edited mono">
          {{ t('kit.humanStep.edited') }}
          <button type="button" class="k-step__restore" :disabled="answering" @click="command = step.command">{{ t('kit.humanStep.restore') }}</button>
        </div>
        <div v-if="step.expected" class="k-step__expected">
          <span class="k-step__label mono">{{ t('kit.humanStep.expected') }}</span>
          <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with html off (lib/markdown) -->
          <span v-html="expectedHtml" />
        </div>
      </template>

      <template v-else>
        <pre class="k-step__ran mono"><span class="k-step__prompt">$</span> {{ step.ran ?? step.command }}</pre>
        <div class="k-step__term" :class="{ 'k-step__term--tall': tall }">
          <KTerminalView :terminal-id="step.terminalId!" :active="true" />
        </div>
      </template>
    </div>

    <div class="k-step__foot">
      <span class="k-step__hint mono">{{ running ? t('kit.humanStep.runningHint') : t('kit.humanStep.note') }}</span>
      <KBtn v-if="running" variant="ghost" @click="tall = !tall">{{ tall ? t('kit.humanStep.collapse') : t('kit.humanStep.expand') }}</KBtn>
      <KBtn v-else variant="primary" :loading="answering" :disabled="!command.trim()" @click="run">
        {{ t('kit.humanStep.run') }}<KKbd class="k-step__kbd">⌘⏎</KKbd>
      </KBtn>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { HumanStep, RpcExtensionUIResponse } from '@kermanych/core';
import KBtn from './KBtn.vue';
import KKbd from './KKbd.vue';
import KTerminalView from './KTerminalView.vue';
import { renderDecisionInline, renderDecisionText } from '../../lib/markdown';

const { t } = useI18n();

const props = defineProps<{
  request: { id: string; step: HumanStep };
  // «Запустити» is being delivered, and stays so until the step reports its terminal
  // (AgentsPage's `answerKey` pending mark): the card is locked.
  answering?: boolean | undefined;
}>();

const emit = defineEmits<{ answer: [res: RpcExtensionUIResponse] }>();

const rootEl = ref<HTMLElement | null>(null);
const step = computed(() => props.request.step);
const running = computed(() => !!step.value.terminalId);
const purposeHtml = computed(() => renderDecisionText(step.value.purpose));
const expectedHtml = computed(() => renderDecisionInline(step.value.expected ?? ''));
const fieldId = computed(() => `k-step-${props.request.id}`);
// The card is keyed by the request (KPanel): the command starts as the agent wrote it.
const command = ref(props.request.step.command);
const edited = computed(() => command.value.trim() !== step.value.command.trim());
const commandRows = computed(() => Math.min(8, Math.max(1, command.value.split('\n').length)));
// «Розгорнути»: a long interactive session (`aws ssm start-session`) wants more than 16 rows.
const tall = ref(false);

// The pty starts at about the card's width; the view refits it once it attaches.
const CELL_PX = 7.8;
function run(): void {
  const text = command.value.trim();
  if (!text || props.answering) return;
  const width = rootEl.value?.clientWidth ?? 640;
  emit('answer', {
    type: 'extension_ui_response',
    id: props.request.id,
    run: { command: text, cols: Math.max(40, Math.floor((width - 32) / CELL_PX)), rows: 16 },
  });
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    run();
  }
}
</script>

<style scoped lang="scss">
// The decision block's look (KPanel `.k-panel__decision`, KDecisionForm): the one accent strip in the log.
.k-step {
  margin-top: 14px;
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-left: 2px solid var(--k-accent);
  white-space: normal;
}

.k-step__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 0;
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-accent);
}

.k-step__state {
  letter-spacing: 0.06em;
  text-transform: none;
  color: var(--k-muted);
}

.k-step__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px 14px;
}

.k-step__purpose {
  font-size: 14px;
  line-height: 1.5;
  color: var(--k-text);

  :deep(p) {
    margin: 0 0 6px;
  }

  :deep(p:last-child) {
    margin-bottom: 0;
  }

  :deep(code) {
    font-family: var(--k-font-mono);
    font-size: 12px;
  }
}

.k-step__where {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}

.k-step__place {
  flex: none;
  color: var(--k-muted);
}

.k-step__path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--k-text);
}

.k-step__label {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--k-muted);
}

.k-step__command {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r-sm);
  background: var(--k-bg);
  color: var(--k-text);
  font-size: 13px;
  line-height: 1.45;

  &:focus {
    outline: none;
    border-color: var(--k-accent);
  }
}

.k-step__edited {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-top: -4px;
  font-size: 11px;
  color: var(--k-warning);
}

.k-step__restore {
  padding: 0;
  border: 0;
  background: none;
  color: var(--k-muted);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;

  &:hover:not(:disabled) {
    color: var(--k-text);
  }
}

.k-step__expected {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
  line-height: 1.45;
  color: var(--k-text);

  :deep(code) {
    font-family: var(--k-font-mono);
    font-size: 12px;
  }
}

.k-step__ran {
  margin: 0;
  padding: 6px 10px;
  border-radius: var(--k-r-sm);
  background: var(--k-surface2);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--k-text);
}

.k-step__prompt {
  color: var(--k-muted);
}

// About 16 rows of the terminal; «Розгорнути» gives it most of the window.
.k-step__term {
  height: 280px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  overflow: hidden;

  &--tall {
    height: 60vh;
  }
}

.k-step__foot {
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

.k-step__hint {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--k-muted);
}

.k-step__kbd {
  margin-left: 8px;
}
</style>
