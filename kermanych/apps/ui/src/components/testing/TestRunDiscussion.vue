<template>
  <!-- «Обговорення» of a finished run (docs/specs/2026-12-14-testing-verdict-dispute.md): members
       dispute verdicts, the tester agent answers and changes a verdict when it agrees. -->
  <div class="trd">
    <div ref="logEl" class="trd__log">
      <KSkeleton v-if="phase === 'skeleton'" variant="lines" :rows="4" />
      <template v-else-if="phase === 'ready'">
        <div v-if="loadFailed" class="trd__note">
          <p class="trd__muted">{{ t('testing.discuss.loadFailed', { error: loadFailed }) }}</p>
          <KBtn variant="ghost" :loading="reloading" @click="reload">{{ t('testing.discuss.retry') }}</KBtn>
        </div>
        <p v-else-if="!list.length && !pendingText" class="trd__muted trd__note">{{ t('testing.discuss.empty') }}</p>
        <KChatMessage v-for="m in list" :key="m.id" :role="m.author === 'member' ? 'user' : 'assistant'">
          <span class="trd__meta mono">{{ authorOf(m) }} · {{ when(m.at) }}<template v-if="m.stepId"> · {{ stepName(m.stepId) }}</template></span>
          <span class="trd__text">{{ m.text }}</span>
          <span v-if="m.verdict" class="trd__verdict mono" :class="`trd__verdict--${m.verdict.to}`">{{
            t('testing.discuss.changed', { step: stepName(m.verdict.stepId), from: MARK[m.verdict.from], to: MARK[m.verdict.to] })
          }}</span>
        </KChatMessage>
        <template v-if="pendingText">
          <KChatMessage role="user">
            <span class="trd__meta mono">{{ t('testing.discuss.you') }}<template v-if="pendingStep"> · {{ stepName(pendingStep) }}</template></span>
            <span class="trd__text">{{ pendingText }}</span>
          </KChatMessage>
          <p class="trd__think mono" aria-live="polite"><KSpinner :size="11" /> {{ t('testing.discuss.thinking') }}</p>
        </template>
      </template>
    </div>
    <div class="trd__foot">
      <KSelect v-model="stepModel" :options="stepOptions" :disabled="sending" :label="t('testing.discuss.about')" />
      <KComposer v-model="draft" :placeholder="t('testing.discuss.placeholder')" :disabled="sending" @send="onSend" />
    </div>
  </div>
</template>

<script setup lang="ts">
// The run's discussion: read from the cloud when the tab opens (teammates' messages are not pushed),
// written through this machine's api, which saves the message and asks the tester's model once
// (stores/testing.ts `discuss`). `step` is the step the next message is about; «Оскаржити» on a step
// sets it from outside.
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { allPlanActions, isDisputable, type TestRun, type TestRunMessage, type TestStepStatus } from '@kermanych/core';
import { useTesting } from 'stores/testing';
import { useAuth } from 'stores/auth';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KChatMessage from 'components/kit/KChatMessage.vue';
import KComposer from 'components/kit/KComposer.vue';
import KSelect from 'components/kit/KSelect.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';

const props = defineProps<{
  run: TestRun;
  /** A step's number as the steps column shows it («1.2»), by id. */
  numbers: ReadonlyMap<string, string>;
  who: (userId: string) => string;
  when: (iso: string) => string;
}>();
/** The step the next message is about; '' for the run as a whole. */
const step = defineModel<string>('step', { default: '' });

const MARK: Record<TestStepStatus, string> = { passed: '✓', failed: '✗', blocked: '⏸', skipped: '–' };
const { t } = useI18n();
const testing = useTesting();
const auth = useAuth();

const list = computed<readonly TestRunMessage[]>(() => testing.messages[props.run.id] ?? []);
const loadFailed = ref<string | null>(null);
const phase = useLoadPhase(() => testing.messages[props.run.id] === undefined && loadFailed.value === null);

const { run: reload, busy: reloading } = useAsyncAction(async () => {
  loadFailed.value = null;
  try {
    await testing.loadMessages(props.run.id);
  } catch (e) {
    loadFailed.value = errorText(e);
  }
});
watch(() => props.run.id, () => void reload(), { immediate: true });

// Only a verdict the agent gave can be disputed (core isDisputable); the step picker offers those.
const disputable = computed(() => allPlanActions(props.run.plan).filter(isDisputable));
const stepOptions = computed(() => [
  { value: '', label: t('testing.discuss.wholeRun') },
  ...disputable.value.map((a) => ({ value: a.id, label: `${MARK[a.result!.status]} ${t('testing.run.step', { n: props.numbers.get(a.id) ?? a.id, title: a.text })}` })),
]);
// A step that stopped being disputable (or another run's) falls back to the run as a whole.
const stepModel = computed({
  get: () => (disputable.value.some((a) => a.id === step.value) ? step.value : ''),
  set: (v: string) => (step.value = v),
});

function stepName(id: string): string {
  return t('testing.discuss.stepShort', { n: props.numbers.get(id) ?? id });
}
function authorOf(m: TestRunMessage): string {
  if (m.author === 'agent') return t('testing.discuss.agent');
  return m.memberId === auth.user?.id ? t('testing.discuss.you') : props.who(m.memberId);
}

const draft = ref('');
const pendingText = ref('');
const pendingStep = ref('');
const { run: send, busy: sending } = useAsyncAction(async (text: string, about: string) => {
  pendingText.value = text;
  pendingStep.value = about;
  draft.value = '';
  try {
    await testing.discuss(props.run, text, about || undefined);
  } catch (e) {
    // The api saves the message before the agent answers: give the draft back only when it is not there.
    if (!list.value.some((m) => m.author === 'member' && m.memberId === auth.user?.id && m.text === text)) draft.value = text;
    throw e;
  } finally {
    pendingText.value = '';
    pendingStep.value = '';
  }
});
function onSend(text: string): void {
  const body = text.trim();
  if (body) void send(body, stepModel.value);
}

// The newest message in view.
const logEl = ref<HTMLElement | null>(null);
watch(
  () => [list.value.length, pendingText.value],
  async () => {
    await nextTick();
    if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight;
  },
);
</script>

<style scoped lang="scss">
.trd {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.trd__log {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trd__note {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.trd__muted {
  margin: 0;
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  line-height: 1.5;
}

.trd__meta {
  display: block;
  margin-bottom: 3px;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.trd__text {
  display: block;
  font-size: var(--k-fs-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.trd__verdict {
  display: block;
  margin-top: 4px;
  font-size: var(--k-fs-xs);
  color: var(--k-text);
}
.trd__verdict--passed { color: var(--k-success); }
.trd__verdict--failed { color: var(--k-danger); }
.trd__verdict--blocked { color: var(--k-warning); }

.trd__think {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.trd__foot {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--k-line);
}
</style>
