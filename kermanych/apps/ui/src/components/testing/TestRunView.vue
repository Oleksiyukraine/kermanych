<template>
  <!-- RUN — its bar; live: the run's browser (or the device), finished: the agent's summary and
       every issue with its screenshot; on the right the steps with verdicts and the log. An
       exploratory run (docs/specs/2026-12-06-exploratory-testing.md) has no scenario: its steps
       appear as the agent records them, and when it ends the flow it built is saved as one. -->
  <section class="trv__stage">
    <div class="trv__bar">
      <div class="trv__id">
        <button type="button" class="trv__back mono" @click="emit('back')">← {{ exploring ? t('testing.title') : scenarioTitle }}</button>
        <span class="trv__name">{{ t(exploring ? 'testing.explore.runTitle' : 'testing.run.title', { when: whenText }) }}</span>
        <KTag>⑂ {{ run.target.branch }}<template v-if="run.target.kind === 'session'"> · {{ run.target.sessionName }}</template><template v-if="run.target.commit"> · {{ run.target.commit.slice(0, 7) }}</template></KTag>
        <span class="trv__status mono" :class="`trv__status--${run.status}`">
          <KSpinner v-if="run.status === 'running' || run.status === 'preparing'" :size="10" />
          {{ statusLine }}
        </span>
      </div>
      <div class="trv__actions">
        <KBtn v-if="active && mine" variant="secondary" :loading="stopping || stopPending" @click="stop">{{ t('testing.run.stop') }}</KBtn>
        <template v-else-if="!active">
          <template v-if="exploring">
            <KBtn v-if="savedAs" variant="secondary" @click="emit('openScenario', savedAs.id)">{{ t('testing.explore.openSaved') }}</KBtn>
            <KBtn v-else-if="flowSteps" variant="primary" @click="emit('saveScenario', run)">{{ t('testing.explore.save') }}</KBtn>
          </template>
          <KBtn v-if="unfiled.length" :variant="canSave ? 'secondary' : 'primary'" @click="openFiling(unfiled.map((i) => i.ref))">{{ t('testing.run.fileAll') }}</KBtn>
          <KBtn variant="ghost" :loading="rerunning" :disabled="!!rerunRefusal" :title="rerunRefusal ?? ''" @click="rerun">{{ exploring ? t('testing.explore.again') : t('testing.run.rerun') }}</KBtn>
          <KBtn v-if="refinable" variant="ghost" :title="t('testing.run.refineTip')" @click="emit('refine', run)">{{ t('testing.run.refine') }}</KBtn>
          <KBtn v-if="mine" variant="ghost" :loading="deleting" @click="remove">{{ t('testing.run.delete') }}</KBtn>
        </template>
      </div>
    </div>

    <!-- Live on this machine: the run's own temporary browser, or the device the agent drives. -->
    <div v-if="active && liveSession && run.status === 'running' && showBrowser" class="trv__canvas">
      <KBrowserPane :key="liveSession.id" :session="liveSession" :sending="sendingPicks" :splittable="false" @send="sendPicks(liveSession)" />
    </div>
    <div v-else-if="active && liveSession && run.status === 'running' && deviceSession" class="trv__canvas">
      <KDevicePane :key="deviceSession.id" :session="deviceSession" :sending="sendingPicks" @send="sendPicks(deviceSession)" />
    </div>
    <div v-else-if="active" class="trv__wait">
      <KSpinner v-if="run.status !== 'queued'" :size="14" />
      <p class="trv__wait-text">{{ waitText }}</p>
      <p v-if="run.status === 'queued' && noteText" class="trv__wait-sub mono">{{ noteText }}</p>
    </div>
    <!-- Finished: the browser went with the run; what came out of it stays. -->
    <div v-else class="trv__result">
      <template v-if="run.status === 'error'">
        <div class="trv__label mono">{{ t('testing.run.error') }}</div>
        <pre class="trv__error">{{ noteText || '—' }}</pre>
      </template>
      <div class="trv__label mono">{{ t('testing.run.summary') }}</div>
      <p class="trv__summary">{{ run.summary.trim() || t('testing.run.noSummary') }}</p>
      <!-- The flow an exploratory run built: what «Зберегти як сценарій» turns into a scenario. -->
      <template v-if="run.exploration">
        <div class="trv__label mono">{{ t('testing.explore.flow') }}</div>
        <p v-if="run.exploration.hint" class="trv__muted">{{ t('testing.explore.hintWas') }} {{ run.exploration.hint }}</p>
        <div v-if="flowSteps" class="trv__flow">
          <span class="trv__issue-title">{{ run.scenarioTitle || t('testing.explore.unnamedFlow') }}</span>
          <p v-if="run.exploration.description" class="trv__summary">{{ run.exploration.description }}</p>
          <span class="trv__flow-meta mono">{{ flowMeta }}</span>
          <p v-if="savedAs" class="trv__filed mono">
            <button type="button" class="trv__link" @click="emit('openScenario', savedAs.id)">{{ t('testing.explore.savedAsLong', { title: savedAs.title }) }}</button>
          </p>
          <p v-else class="trv__muted">{{ t('testing.explore.saveHint') }}</p>
        </div>
        <p v-else class="trv__muted">{{ t('testing.explore.noFlow') }}</p>
      </template>
      <div class="trv__label mono">{{ t('testing.run.issues', { n: issues.length }) }}</div>
      <p v-if="!issues.length" class="trv__muted">{{ t('testing.run.noIssues') }}</p>
      <ul v-else class="trv__issues">
        <li v-for="issue in issues" :key="issue.ref" class="trv__issue">
          <div class="trv__issue-head">
            <span class="trv__v" :class="issue.kind === 'step' ? `trv__v--${issue.status}` : 'trv__v--problem'">{{
              issue.kind === 'step' ? (issue.status === 'failed' ? '✗' : '⏸') : '⚑'
            }}</span>
            <span class="trv__issue-title">{{
              issue.kind === 'step' ? t('testing.run.step', { n: numbers.get(issue.ref) ?? issue.ref, title: issue.title }) : issue.title
            }}</span>
          </div>
          <p v-if="issue.path.length" class="trv__issue-text trv__muted">{{ issue.path.join(' → ') }}</p>
          <p v-if="issue.expected" class="trv__issue-text"><span class="trv__muted">{{ t('testing.run.expected') }}</span> {{ issue.expected }}</p>
          <p v-if="issue.details" class="trv__issue-text">{{ issue.details }}</p>
          <a v-if="issue.screenshot && imageUrls[issue.screenshot]" class="trv__shot" :href="imageUrls[issue.screenshot]" target="_blank" rel="noopener">
            <img :src="imageUrls[issue.screenshot]" :alt="t('testing.run.screenshot')" />
          </a>
          <div class="trv__issue-actions">
            <span v-if="issue.filed" class="trv__filed mono">
              <template v-if="issue.filed.kind === 'board'">
                <RouterLink :to="{ name: 'board', query: { task: issue.filed.taskId } }">{{ t('testing.run.filedBoard') }}</RouterLink>
              </template>
              <a v-else :href="issue.filed.url" target="_blank" rel="noopener">{{ t('testing.run.filed', { key: issue.filed.key }) }}</a>
            </span>
            <KBtn v-else variant="ghost" class="trv__file" @click="openFiling([issue.ref])">{{ t('testing.run.fileOne') }}</KBtn>
            <KBtn v-if="issue.kind === 'step'" variant="ghost" class="trv__file" :title="t('testing.run.disputeTip')" @click="dispute(issue.ref)">{{ t('testing.run.dispute') }}</KBtn>
          </div>
        </li>
      </ul>
    </div>
  </section>

  <aside class="trv__side">
    <KTabs v-model="sideTab" :tabs="sideTabs" class="trv__side-tabs" />
    <div v-if="sideTab === 'steps'" class="trv__side-body">
      <p v-if="exploring && !flowSteps" class="trv__muted trv__side-note">{{ active ? t('testing.explore.looking') : t('testing.explore.noFlow') }}</p>
      <TestPlanList
        :nodes="run.plan.main"
        :verdicts="true"
        :current="current"
        :group-titles="groups"
        :image-urls="imageUrls"
        :disputes="!active"
        :who="who"
        :when="when"
        @open="emit('openScenario', $event)"
        @dispute="dispute"
      />
      <template v-if="run.plan.cleanup.length">
        <div class="trv__label mono">{{ t('testing.run.cleanup') }}</div>
        <TestPlanList
          :nodes="run.plan.cleanup"
          :start="run.plan.main.length + 1"
          :verdicts="true"
          :current="current"
          :group-titles="groups"
          :image-urls="imageUrls"
          :disputes="!active"
          :who="who"
          :when="when"
          @open="emit('openScenario', $event)"
          @dispute="dispute"
        />
      </template>
      <template v-if="run.problems.length">
        <div class="trv__label mono">{{ t('testing.run.problems') }}</div>
        <ul class="trv__problems">
          <li v-for="p in run.problems" :key="p.id" class="trv__problem">
            <span class="trv__problem-title">⚑ {{ p.title }}</span>
            <span class="trv__problem-details">{{ p.details }}</span>
          </li>
        </ul>
      </template>
    </div>
    <div v-else-if="sideTab === 'discussion'" class="trv__side-body trv__side-body--log">
      <TestRunDiscussion v-model:step="disputeStep" :run="run" :numbers="numbers" :who="who" :when="when" />
    </div>
    <div v-else class="trv__side-body trv__side-body--log">
      <KPanel
        v-if="logSession"
        ref="panelEl"
        class="trv__panel"
        :bare="true"
        :session="logSession"
        :outgoing="store.outgoing[logSession.id] ?? []"
        :composer-disabled="logPhase !== 'ready' || !active"
        :models="store.models"
        :placeholder="t('testing.run.placeholder')"
        :voiceable="true"
        :voice="voicePanel.bar.value"
        :dictation="voicePanel.dictation.value"
        @send="onSend"
        @voice-start="voicePanel.start"
        @dictate="voicePanel.toggleDictation"
        @voice-mute="voicePanel.mute"
        @voice-end="voicePanel.end"
      />
      <p v-else class="trv__muted trv__log-none">{{ t('testing.run.logElsewhere') }}</p>
    </div>
  </aside>

  <!-- «Створити задачу»: the chosen issues of the run in one card / issue (decision 6), in the task
       editor, with the run's own picker of which problems go above the form. -->
  <TaskEditor v-model="filingOpen" :request="filingRequest">
    <template #above="{ busy }">
      <div v-if="filingCandidates.length > 1" class="trv__pick">
        <KCheckbox
          v-for="issue in filingCandidates"
          :key="issue.ref"
          :model-value="!!issue.filed || picked.has(issue.ref)"
          :disabled="!!issue.filed || busy"
          :label="pickLabel(issue)"
          @update:model-value="togglePick(issue.ref, $event)"
        />
      </div>
      <p v-if="filingImages.length" class="trv__muted mono">{{ t('testing.filing.images', { n: filingImages.length }) }}</p>
    </template>
  </TaskEditor>
</template>

<script setup lang="ts">
// One run of «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decisions 6, 10, 11): its
// verdicts arrive live (`test_run_update` through stores/testing.ts); its agent session exists
// only on the machine that started it, so the browser, the device and the log are shown there.
// An exploratory run (docs/specs/2026-12-06-exploratory-testing.md) is shown the same way; its
// steps are the ones its agent recorded, and its bar offers «Зберегти як сценарій».
import { computed, ref, watch, type ComponentPublicInstance } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  allPlanActions,
  isTestRunActive,
  platformHasBrowser,
  platformHasDevice,
  renderTestRunTask,
  refineRunFor,
  runCounts,
  runIssues,
  testRunRefusal,
  testRunTargetLabel,
  type FindingTarget,
  type ImageInput,
  type Platform,
  type TestRun,
  type TestRunIssue,
  type TestScenario,
} from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useTesting } from 'stores/testing';
import { useAuth } from 'stores/auth';
import { usePending } from 'stores/pending';
import { useSessionBrowser } from 'stores/browser';
import { currentStepId, groupTitles, planNumbers, runCountsText } from '../../lib/testing-view';
import { confirmAction } from '../../lib/confirm';
import { nextMode as modeFor } from '../../lib/message-mode';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useHeldTranscript } from '../../composables/useHeldTranscript';
import { useSendPicks } from '../../composables/useSendPicks';
import { useVoicePanel } from '../../composables/useVoicePanel';
import type { ComposerDictationHost } from '../../composables/useComposerDictation';
import { dur, renderTime } from '../../lib/time';
import KBtn from 'components/kit/KBtn.vue';
import KTag from 'components/kit/KTag.vue';
import KTabs from 'components/kit/KTabs.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KPanel from 'components/kit/KPanel.vue';
import KBrowserPane from 'components/kit/KBrowserPane.vue';
import KDevicePane from 'components/kit/KDevicePane.vue';
import TaskEditor from 'components/tasks/TaskEditor.vue';
import { findingPrefix, type TaskEditorRequest } from '../../lib/task-editor';
import TestPlanList from './TestPlanList.vue';
import TestRunDiscussion from './TestRunDiscussion.vue';
import { runNoteText } from '../../lib/test-runs';

const props = defineProps<{
  run: TestRun;
  /** The scenario's current title (the run keeps the one it started with); unused for an exploratory run. */
  scenarioTitle: string;
  /** The scenario saved from this exploratory run, when there is one. */
  savedAs?: TestScenario | undefined;
  projectName: string;
  platform: Platform | null | undefined;
  bound: boolean;
  /** A teammate's name by user id. */
  who: (userId: string) => string;
  /** A date and time in the operator's locale. */
  when: (iso: string) => string;
}>();
const emit = defineEmits<{ back: []; openScenario: [id: string]; openRun: [run: TestRun]; refine: [run: TestRun]; saveScenario: [run: TestRun]; deleted: [] }>();

const TESTING_LABEL = 'kermanych-testing';
const { t } = useI18n();
const store = useOrchestrator();
const testing = useTesting();
const auth = useAuth();
const pending = usePending();
const sessionBrowser = useSessionBrowser();

const active = computed(() => isTestRunActive(props.run.status));
const mine = computed(() => props.run.startedBy === auth.user?.id);
const whenText = computed(() => props.when(props.run.startedAt));
const current = computed(() => currentStepId(props.run));
const groups = computed(() => groupTitles(props.run.plan));
const numbers = computed(() => planNumbers(props.run.plan));
const issues = computed(() => runIssues(props.run));
// «✦ Уточнити кроки»: the run ended and the agent reported some of the scenario's own steps.
const refinable = computed(() => !!props.run.scenarioId && !!refineRunFor([props.run], props.run.scenarioId));
// An exploratory run: how many steps of its flow are recorded, and whether «Зберегти як сценарій»
// is the bar's main action (a flow not saved yet).
const exploring = computed(() => !!props.run.exploration);
const flowSteps = computed(() => (exploring.value ? runCounts(props.run.plan).total : 0));
const canSave = computed(() => flowSteps.value > 0 && !props.savedAs);
const flowMeta = computed(() => {
  const steps = t('testing.card.steps', { n: flowSteps.value }, flowSteps.value);
  const after = props.run.plan.cleanup.length;
  return after ? `${steps} · ${t('testing.explore.flowCleanup', { n: after })}` : steps;
});
const unfiled = computed(() => issues.value.filter((i) => !i.filed));

// The run's agent session — on this machine only; a teammate's run has none here.
const runSession = computed(() => (props.run.sessionId ? store.sessions.find((s) => s.id === props.run.sessionId) : undefined));
const liveSession = computed(() => (runSession.value && runSession.value.status !== 'merged' ? runSession.value : undefined));
const showBrowser = computed(() => sessionBrowser.available && platformHasBrowser(props.platform));
// A Mobile project's run drives the device of its target: a session's own device; a branch
// copy's device is not a session of this list, so its screen is not mirrored here.
const deviceSession = computed(() => {
  if (!platformHasDevice(props.platform) || props.run.target.kind !== 'session') return undefined;
  const id = props.run.target.sessionId;
  return store.sessions.find((s) => s.id === id);
});

const statusLine = computed(() => {
  const status = t(`testing.status.${props.run.status}`);
  if (active.value) {
    if (props.run.status !== 'running') return status;
    if (exploring.value) return `${status} · ${t('testing.explore.recorded', { n: flowSteps.value }, flowSteps.value)}`;
    const c = runCounts(props.run.plan);
    return `${status} · ${t('testing.stepOf', { n: c.total - c.pending, total: c.total })}`;
  }
  const parts = [status, runCountsText(t, props.run.plan)];
  if (props.run.problems.length) parts.push(t('testing.run.problemCount', { n: props.run.problems.length }, props.run.problems.length));
  if (props.run.finishedAt) parts.push(renderTime(t, dur(new Date(props.run.finishedAt).getTime() - new Date(props.run.startedAt).getTime())));
  return parts.filter(Boolean).join(' · ');
});

// What the run waits for, or why it ended in error, in the operator's words.
const noteText = computed(() => runNoteText(t, props.run));
// Why the centre has no browser: the run waits, prepares, belongs to another machine, or its
// surface (the device, the web build) is not shown here.
const waitText = computed(() => {
  if (!mine.value) return t('testing.run.elsewhere', { who: props.who(props.run.startedBy) });
  if (props.run.status === 'queued') return t('testing.run.queued');
  if (props.run.status === 'preparing') return t('testing.run.preparing');
  if (!liveSession.value) return t('testing.run.starting');
  if (platformHasDevice(props.platform)) return t('testing.run.device');
  if (!sessionBrowser.available) return t('testing.run.noBrowser');
  return t('testing.run.starting');
});

// ── Screenshots ────────────────────────────────────────────────────────────
const imageUrls = computed(() => testing.imageUrls);
// Every step's screenshot: a step the agent passed after a dispute keeps the one of its failure.
watch(
  () => [...allPlanActions(props.run.plan).flatMap((a) => (a.result?.screenshot ? [a.result.screenshot] : []))],
  (paths) => {
    if (paths.length) void testing.loadImageUrls(paths).catch(() => undefined);
  },
  { immediate: true },
);

// ── Actions ────────────────────────────────────────────────────────────────
// «■ Зупинити»: the `stopped` status arrives as `test_run_update`; the button spins until then.
const stopPending = computed(() => pending.isPending('test-run:' + props.run.id));
const { run: stop, busy: stopping } = useAsyncAction(async () => {
  const id = props.run.id;
  await testing.stopRun(id);
  pending.mark('test-run:' + id, () => !isTestRunActive(testing.runs[props.run.projectId]?.find((r) => r.id === id)?.status ?? 'stopped'));
});

const rerunRefusal = computed(() => {
  const code = testRunRefusal({ platform: props.platform, browserHost: sessionBrowser.available, bound: props.bound });
  return code ? t(`testing.refusal.${code}`) : null;
});
// «↻»: the same target again; an exploratory run explores again with the same hint.
const { run: rerun, busy: rerunning } = useAsyncAction(async () => {
  const from = props.run.target;
  const target = from.kind === 'branch' ? ({ kind: 'branch', branch: from.branch } as const) : ({ kind: 'session', sessionId: from.sessionId } as const);
  const run = props.run.scenarioId
    ? await testing.startRun(props.run.projectId, props.run.scenarioId, target)
    : await testing.startExploration(props.run.projectId, target, props.run.exploration?.hint ?? '');
  emit('openRun', run);
});

const { run: remove, busy: deleting } = useAsyncAction(async () => {
  const ok = await confirmAction({
    title: t('testing.run.deleteTitle'),
    message: t('testing.run.deleteMessage', { when: whenText.value }),
    confirmLabel: t('testing.run.deleteConfirm'),
  });
  if (!ok) return;
  await testing.deleteRun(props.run, () => emit('deleted'));
});

// ── Right column ───────────────────────────────────────────────────────────
const sideTab = ref('steps');
// «Обговорення» (docs/specs/2026-12-14-testing-verdict-dispute.md): once the run has ended; while
// it runs «Лог» talks to the live agent.
const sideTabs = computed(() => [
  { value: 'steps', label: t('testing.run.tabSteps'), ...(props.run.status === 'running' ? { live: true } : {}) },
  { value: 'log', label: t('testing.run.tabLog') },
  ...(active.value ? [] : [{ value: 'discussion', label: t('testing.run.tabDiscussion') }]),
]);
watch(active, (on) => {
  if (on && sideTab.value === 'discussion') sideTab.value = 'steps';
});
// «Оскаржити» on a step: the discussion, about that step.
const disputeStep = ref('');
function dispute(stepId: string): void {
  disputeStep.value = stepId;
  sideTab.value = 'discussion';
}

// The log reads the run session's transcript; it is never resumed — that would start the agent again.
const logSession = runSession;
useHeldTranscript(() => logSession.value?.id);
const logFailed = ref<string | null>(null);
const logPhase = useLoadPhase(() => !!logSession.value && store.transcripts[logSession.value.id] === undefined && logFailed.value !== logSession.value.id);
watch(
  [() => logSession.value?.id, sideTab],
  ([id, tab]) => {
    if (!id || tab !== 'log' || store.transcripts[id] !== undefined) return;
    void store.loadTranscript(id).catch((e: unknown) => {
      store.notify(errorText(e), 'error');
      logFailed.value = id;
    });
  },
  { immediate: true },
);

const panelEl = ref<(ComponentPublicInstance & { restoreDraft: (text: string, images: readonly ImageInput[]) => void; dictationHost: ComposerDictationHost }) | null>(null);
// 🎤 is local dictation only: the operator's hint is read, not spoken back (decision 10).
const voicePanel = useVoicePanel(() => logSession.value, { live: false, composer: () => panelEl.value?.dictationHost });

async function onSend(text: string, images: ImageInput[]): Promise<void> {
  const s = logSession.value;
  if (!s) return;
  try {
    await store.sendMessage(s.id, text, modeFor(s, store.transcripts[s.id] ?? []), images);
  } catch (e) {
    store.notify(errorText(e), 'error');
    panelEl.value?.restoreDraft(text, images);
  }
}

// Браузер → «Надіслати агенту»: the tray goes to the run's agent.
const { send: sendPicks, sending: sendingPicks } = useSendPicks({ mode: (s) => modeFor(s, store.transcripts[s.id] ?? []) });

// ── «Створити задачу» ──────────────────────────────────────────────────────
const filingOpen = ref(false);
// The issues the dialog was opened for: all of the run's for the bar's button, one for «→».
const filingRefs = ref<string[]>([]);
const picked = ref(new Set<string>());
const filingCandidates = computed(() => issues.value.filter((i) => filingRefs.value.includes(i.ref)));
const chosen = computed(() => filingCandidates.value.filter((i) => !i.filed && picked.value.has(i.ref)));
const filingDraftKey = computed(() => `test-run:${props.run.id}:${filingRefs.value.join(',')}`);

function openFiling(refs: string[]): void {
  filingRefs.value = refs;
  picked.value = new Set(refs);
  filingOpen.value = true;
}
function togglePick(ref: string, on: boolean): void {
  const next = new Set(picked.value);
  if (on) next.add(ref);
  else next.delete(ref);
  picked.value = next;
}
function pickLabel(issue: TestRunIssue): string {
  const mark = issue.kind === 'step' ? (issue.status === 'failed' ? '✗' : '⏸') : '⚑';
  const title = issue.kind === 'step' ? t('testing.run.step', { n: numbers.value.get(issue.ref) ?? issue.ref, title: issue.title }) : issue.title;
  return issue.filed ? `${mark} ${title} · ${t('testing.filing.already', { key: filedKey(issue.filed) })}` : `${mark} ${title}`;
}
function filedKey(f: FindingTarget): string {
  return f.kind === 'board' ? t('testing.filing.card') : f.key;
}

const prefill = computed(() => {
  const scenario = props.run.scenarioTitle;
  const task = renderTestRunTask(scenario, chosen.value, {
    project: props.projectName,
    scenario,
    target: testRunTargetLabel(props.run.target),
    startedAt: props.run.startedAt,
    ...(exploring.value ? { exploration: true } : {}),
  });
  // Several issues: core leaves the title to the UI, which counts them in the operator's language.
  if (task.title !== null) return { title: task.title, description: task.description };
  const n = chosen.value.length;
  const key = !exploring.value ? 'manyTitle' : scenario ? 'manyTitleExploration' : 'manyTitleExplorationUnnamed';
  return { title: t(`testing.filing.${key}`, { scenario, n }, n).slice(0, 120), description: task.description };
});

// The chosen issues' screenshots go with a board card (Jira and Plane get none).
const filingImages = ref<File[]>([]);
let imagesGen = 0;
watch(
  [filingOpen, chosen],
  async ([isOpen, list]) => {
    const gen = ++imagesGen;
    if (!isOpen) return;
    const paths = list.flatMap((i) => (i.screenshot ? [i.screenshot] : []));
    if (!paths.length) {
      filingImages.value = [];
      return;
    }
    try {
      const urls = await testing.loadImageUrls(paths);
      const files = await Promise.all(
        paths.flatMap((p, i) =>
          urls[p]
            ? [
                fetch(urls[p]).then(async (res) => new File([await res.blob()], `screenshot-${i + 1}.png`, { type: 'image/png' })),
              ]
            : [],
        ),
      );
      if (gen === imagesGen) filingImages.value = files;
    } catch {
      // The card is still filed; it only goes without the screenshots.
      if (gen === imagesGen) filingImages.value = [];
    }
  },
);

async function record(target: FindingTarget): Promise<void> {
  await testing.fileIssues(props.run, chosen.value.map((i) => i.ref), target);
}

// The task editor's request: the chosen issues as one card / issue, a bug by default, with their
// screenshots on a board card. Rebuilt as the picks change, which refills the title and the text.
const filingRequest = computed<TaskEditorRequest>(() => ({
  origin: 'testRun',
  heading: t('testing.filing.heading'),
  seed: { repos: [props.run.projectId], title: prefill.value.title, text: prefill.value.description, prefix: findingPrefix('bug') },
  draftKey: filingDraftKey.value,
  images: filingImages.value,
  tracker: { kind: 'bug', labels: [TESTING_LABEL, 'bug'] },
  insert: { findingKind: 'bug' },
  record,
}));
</script>

<style scoped lang="scss">
.trv__stage {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.trv__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 8px 4px 16px;
  border-bottom: 2px solid var(--k-line-strong);
  flex-wrap: wrap;
}

.trv__id {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
  flex-wrap: wrap;
}

.trv__back {
  border: none;
  background: transparent;
  color: var(--k-muted);
  cursor: pointer;
  font-size: var(--k-fs-sm);
  padding: 0 4px 0 0;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover {
    color: var(--k-text);
  }
}

.trv__name {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.trv__status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
.trv__status--running,
.trv__status--preparing { color: var(--k-accent); }
.trv__status--queued { color: var(--k-warning); }
.trv__status--passed { color: var(--k-success); }
.trv__status--failed { color: var(--k-danger); }
.trv__status--error { color: var(--k-warning); }

.trv__actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.trv__canvas {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.trv__wait {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  text-align: center;
}

.trv__wait-text {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  max-width: 480px;
}

.trv__wait-sub {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-warning);
}

.trv__result {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trv__label {
  margin-top: 12px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
  color: var(--k-faint);
}

.trv__summary {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.55;
  white-space: pre-wrap;
}

.trv__flow {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

.trv__flow-meta {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.trv__link {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;

  &:hover {
    text-decoration: underline;
  }
}

.trv__error {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-warning);
  white-space: pre-wrap;
  max-height: 240px;
  overflow: auto;
}

.trv__muted {
  margin: 0;
  color: var(--k-muted);
  font-size: var(--k-fs-sm);
}

.trv__issues {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trv__issue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

.trv__issue-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.trv__v {
  font-weight: var(--k-fw-semibold);
}
.trv__v--failed { color: var(--k-danger); }
.trv__v--blocked { color: var(--k-warning); }
.trv__v--problem { color: var(--k-warning); }

.trv__issue-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.trv__issue-text {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.5;
  white-space: pre-wrap;
}

.trv__shot {
  align-self: flex-start;
  max-width: 520px;

  img {
    display: block;
    width: 100%;
    border: 1px solid var(--k-line-strong);
    border-radius: var(--k-r);
  }
}

.trv__filed {
  font-size: var(--k-fs-xs);
  color: var(--k-success);

  a {
    color: inherit;
  }
}

.trv__issue-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.trv__file {
  align-self: flex-start;
  padding-left: 0;
}

.trv__side {
  flex: none;
  width: 360px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--k-line);
}

.trv__side-tabs {
  flex: none;
  padding: 0 12px;
}

.trv__side-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.trv__side-body--log {
  padding: 0;
  overflow: hidden;
}

.trv__panel {
  flex: 1;
  min-height: 0;
}

.trv__log-none {
  padding: 16px;
  font-size: var(--k-fs-xs);
}

.trv__side-note {
  padding: 6px 8px;
  font-size: var(--k-fs-xs);
  line-height: 1.5;
}

.trv__problems {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trv__problem {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

.trv__problem-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
}

.trv__problem-details {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  line-height: 1.5;
}

.trv__pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
