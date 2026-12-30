<template>
  <!-- The details of «Підготовка» (docs/specs/2026-12-02-worktree-setup.md, decision 4): inside the
       status line's popover, like CI's and Ревʼю's. -->
  <div class="k-wsp">
    <!-- A cross-repo run: the repository whose command runs or stopped (decision 16). -->
    <p class="k-wsp__label mono">{{ t('statusLine.setup.command') }}<template v-if="run.repo"> · {{ run.repo }}</template></p>
    <pre class="k-wsp__command mono">{{ run.command }}</pre>

    <p class="k-wsp__state" :class="`k-wsp--${stage.state}`">
      <KSpinner v-if="stage.state === 'running'" :size="11" />
      <span>{{ stateText }}</span>
    </p>
    <p v-if="run.error" class="k-wsp__error">{{ run.error }}</p>

    <p class="k-wsp__label mono">{{ t('statusLine.setup.log') }}</p>
    <div ref="bodyEl" class="k-wsp__log" role="log" :aria-label="t('statusLine.setup.log')" @scroll="onScroll">
      <p v-if="error && !buffer" class="k-wsp__note k-wsp__error" role="alert">{{ t('statusLine.setup.logFailed', { error }) }}</p>
      <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="4" />
      <template v-else-if="phase === 'ready'">
        <pre v-if="buffer?.lines.length" class="k-wsp__text mono">{{ text }}</pre>
        <p v-else class="k-wsp__note">{{ t('statusLine.setup.logEmpty') }}</p>
      </template>
    </div>

    <div v-if="run.state !== 'running'" class="k-wsp__actions">
      <KBtn
        variant="secondary"
        :loading="loading"
        :disabled="turnRunning"
        v-tip="turnRunning ? t('statusLine.setup.turnRunning') : ''"
        @click="emit('rerun')"
      >{{ t('statusLine.action.setupRerun') }}</KBtn>
    </div>
  </div>
</template>

<script setup lang="ts">
// The worktree setup's run: its command, state, duration, exit code or error, and its live log —
// polled every second with the cursor while the run is `running` and the panel is open, once
// otherwise (and again when the run changes, to pick up its last lines). A new run (`run` of the
// answer changed) starts the log over. «Запустити ще раз» emits: the page runs the rerun.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session, WorktreeSetupLogs, WorktreeSetupRun } from '@kermanych/core';
import KBtn from './KBtn.vue';
import KSkeleton from './KSkeleton.vue';
import KSpinner from './KSpinner.vue';
import { useOrchestrator } from 'stores/orchestrator';
import { errorText } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useNow } from '../../composables/useNow';
import { renderNote, setupRerunBlocked, setupStage } from '../../lib/status-line';
import { dur, renderTime } from '../../lib/time';

const POLL_MS = 1_000;
// The api keeps the last 2 000 lines of a run (decision 4); so does the panel.
const LOG_LIMIT = 2_000;

const props = withDefaults(defineProps<{ session: Session; run: WorktreeSetupRun; loading?: boolean | undefined }>(), { loading: false });
const emit = defineEmits<{ rerun: [] }>();

const { t } = useI18n();
const store = useOrchestrator();
const now = useNow(1000);

const stage = computed(() => setupStage(props.run, now.value));
const stateText = computed(() => {
  const run = props.run;
  const time = renderTime(t, dur(Math.max(0, (run.finishedAt ? Date.parse(run.finishedAt) : now.value) - Date.parse(run.startedAt))));
  if (run.state === 'running') return t('statusLine.setup.running', { time });
  if (run.state === 'done') return t('statusLine.setup.done', { time });
  return t('statusLine.setup.failed', { note: renderNote(t, stage.value.note), time });
});
const turnRunning = computed(() => setupRerunBlocked(props.session));

const buffer = ref<WorktreeSetupLogs | undefined>(undefined);
const error = ref<string | null>(null);
const text = computed(() => buffer.value?.lines.map((l) => l.text).join('\n') ?? '');
const phase = useLoadPhase(() => !buffer.value && !error.value);

let inFlight = false;
async function poll(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  const id = props.session.id;
  const prev = buffer.value;
  try {
    const res = await store.worktreeSetupLogs(id, prev?.next ?? 0);
    // Another session's answer, or the buffer was reset under the request: drop it.
    if (id !== props.session.id || buffer.value !== prev) return;
    const follow = pinned;
    if (!prev || prev.run !== res.run) buffer.value = { run: res.run, lines: res.lines.slice(-LOG_LIMIT), next: res.next };
    else if (res.lines.length) buffer.value = { run: res.run, lines: prev.lines.concat(res.lines).slice(-LOG_LIMIT), next: res.next };
    else if (prev.next !== res.next) buffer.value = { ...prev, next: res.next };
    error.value = null;
    if (follow) void nextTick(scrollToEnd);
  } catch (e) {
    error.value = errorText(e);
  } finally {
    inFlight = false;
  }
}

// Follows the tail while the operator is at the bottom; scrolling up holds the view.
const bodyEl = ref<HTMLElement | null>(null);
let pinned = true;
function onScroll(): void {
  const el = bodyEl.value;
  if (el) pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
function scrollToEnd(): void {
  const el = bodyEl.value;
  if (el) el.scrollTop = el.scrollHeight;
}

// Another session: start over. A new run or a finished one: read again (the cursor carries on;
// a changed `run` in the answer clears the log).
watch(
  () => props.session.id,
  () => {
    buffer.value = undefined;
    error.value = null;
    pinned = true;
    void poll();
  },
);
watch(
  () => [props.run.startedAt, props.run.state],
  () => void poll(),
);

let timer: number | undefined;
onMounted(() => {
  void poll();
  timer = window.setInterval(() => {
    if (props.run.state === 'running') void poll();
  }, POLL_MS);
});
onBeforeUnmount(() => window.clearInterval(timer));
</script>

<style scoped lang="scss">
.k-wsp {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  min-width: 0;
}

.k-wsp__label {
  margin: 0;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.k-wsp__command {
  margin: 0;
  padding: var(--k-sp-1) var(--k-sp-2);
  border-radius: var(--k-r-sm);
  background: var(--k-surface2);
  font-size: var(--k-fs-xs);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.k-wsp__state {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  margin: 0;
}

.k-wsp--done { color: var(--k-success); }
.k-wsp--failed { color: var(--k-danger); }
.k-wsp--running { color: var(--k-state-running); }

.k-wsp__error {
  margin: 0;
  color: var(--k-danger);
  overflow-wrap: anywhere;
}

.k-wsp__log {
  min-height: 64px;
  max-height: 280px;
  overflow: auto;
  padding: var(--k-sp-1) var(--k-sp-2);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-sm);
}

.k-wsp__text {
  margin: 0;
  font-size: var(--k-fs-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.k-wsp__note {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.k-wsp__actions {
  display: flex;
  justify-content: flex-end;
}
</style>
