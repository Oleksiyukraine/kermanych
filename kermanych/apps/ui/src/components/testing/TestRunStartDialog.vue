<template>
  <!-- «▶ Запустити»: what the run tests — a fresh testing copy of a branch, or an open agent
       session of the project (decision 1). With no scenario it is «✦ Дослідити застосунок»
       (docs/specs/2026-12-06-exploratory-testing.md): the same target, and what to look at. -->
  <KModal v-model="open" :title="scenario ? t('testing.start.title', { title: scenario.title }) : t('testing.explore.startTitle')" width="560px" :persistent="starting">
    <div class="trs">
      <p v-if="!scenario" class="trs__lead">{{ t('testing.explore.lead') }}</p>
      <KToggle v-model="modeLabel" :options="[branchLabel, sessionLabel]" :disabled="starting" />
      <template v-if="mode === 'branch'">
        <KSelect
          v-model="branch"
          :label="t('testing.start.branch')"
          :options="branchOptions"
          :loading="branchesPhase !== 'ready' && !branchesError"
          searchable
        />
        <p v-if="branchesError" class="trs__error mono">{{ t('testing.start.branchesFailed', { error: branchesError }) }}</p>
        <p class="trs__hint mono">{{ t('testing.start.branchHint', { branch: branch || '…' }) }}</p>
        <div v-if="copy" class="trs__copy mono">
          <span>{{ t('testing.start.copy', { when: renderTime(t, relativeTime(copy.lastUsedAt, now)) }) }}</span>
          <KBtn
            variant="ghost"
            class="trs__clean"
            :loading="cleaning"
            :disabled="copy.busy || starting"
            :title="copy.busy ? t('testing.start.copyBusy') : t('testing.start.cleanTip')"
            @click="clean(copy)"
          >{{ t('testing.start.clean') }}</KBtn>
        </div>
      </template>
      <template v-else>
        <KSelect
          v-if="sessionOptions.length"
          v-model="sessionId"
          :label="t('testing.start.session')"
          :options="sessionOptions"
        />
        <p v-else class="trs__hint mono">{{ t('testing.start.noSessions') }}</p>
        <p class="trs__hint mono">{{ t('testing.start.sessionHint') }}</p>
      </template>
      <template v-if="!scenario">
        <KField
          v-model="hint"
          :label="t('testing.explore.hint')"
          :multiline="true"
          :rows="3"
          :placeholder="t('testing.explore.hintPlaceholder')"
          :disabled="starting"
        />
        <p v-if="hintTooLong" class="trs__error mono" role="alert">{{ t('testing.explore.hintLong', { max: TEST_EXPLORATION_HINT_MAX }) }}</p>
        <p v-else class="trs__hint mono">{{ t('testing.explore.hintNote') }}</p>
      </template>
      <!-- The project's testing settings on this machine (docs/specs/2026-12-03-testing-settings-on-testing-page.md,
           decision 5): nothing while they are read, a warning when there is no account. -->
      <p v-if="settingsError" class="trs__error mono">{{ t('testing.start.settingsFailed', { error: settingsError }) }}</p>
      <p v-else-if="accountCount === 0" class="trs__warn mono">{{ t('testing.start.noAccounts') }}</p>
      <p class="trs__hint mono">
        <button type="button" class="trs__link" :disabled="starting" @click="openSettings">{{ t('testing.start.settingsLink') }}</button>
        · {{ t('testing.start.settingsHint') }}
      </p>
      <p v-if="refusalText" class="trs__error mono" role="alert">{{ refusalText }}</p>
      <p v-if="error" class="trs__error" role="alert">{{ error }}</p>
    </div>
    <template #controls>
      <KBtn variant="ghost" :disabled="starting" @click="open = false">{{ t('testing.start.cancel') }}</KBtn>
      <KBtn variant="primary" :loading="starting" :disabled="!canStart" @click="start">{{ scenario ? t('testing.start.submit') : t('testing.explore.submit') }}</KBtn>
    </template>
  </KModal>
</template>

<script setup lang="ts">
// The start form of a «Тестування» run (docs/specs/2026-12-02-testing-scenarios.md, decisions 1,
// 7, 12, 16). The branch list and the project's testing copies are read on every open; a session
// is picked from this machine's open agent sessions of the project. The api's refusal shows in
// the form, which stays open; a started run is handed to the page, which opens it. Without a
// scenario the form starts an exploratory run and adds «На що звернути увагу».
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { TEST_EXPLORATION_HINT_MAX, testRunRefusal, type Platform, type TestRun, type TestScenario } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useTesting } from 'stores/testing';
import { useSessionBrowser } from 'stores/browser';
import { api, TestRunRefusedError, type TestingCopy } from '../../lib/api';
import { relativeTime, renderTime } from '../../lib/time';
import { testingSettingsRoute } from '../../lib/tester';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useNow } from '../../composables/useNow';
import KModal from 'components/kit/KModal.vue';
import KToggle from 'components/kit/KToggle.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  /** The scenario to run; absent for an exploratory run. */
  scenario?: TestScenario | undefined;
  platform: Platform | null | undefined;
  bound: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [open: boolean]; started: [run: TestRun] }>();
const { t } = useI18n();
const store = useOrchestrator();
const testing = useTesting();
const sessionBrowser = useSessionBrowser();
const now = useNow();
const router = useRouter();

const open = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const branchLabel = computed(() => t('testing.start.branch'));
const sessionLabel = computed(() => t('testing.start.session'));
const mode = ref<'branch' | 'session'>('branch');
const modeLabel = computed({
  get: () => (mode.value === 'branch' ? branchLabel.value : sessionLabel.value),
  set: (v: string) => (mode.value = v === sessionLabel.value ? 'session' : 'branch'),
});

const branches = ref<string[] | null>(null);
const branchesError = ref<string | null>(null);
const branch = ref('');
const branchesPhase = useLoadPhase(() => open.value && branches.value === null && !branchesError.value);
const branchOptions = computed<string[]>(() => branches.value ?? []);
const copies = ref<TestingCopy[]>([]);
const copy = computed(() => copies.value.find((c) => c.branch === branch.value));
const sessionId = ref('');
const error = ref<string | null>(null);
// A reopened form's reads supersede the previous open's late answers.
let openGen = 0;

// This machine's open agent sessions of the project: a finished one has nothing to test.
const sessions = computed(() =>
  store.sessions.filter(
    (s) => s.kind === 'agent' && s.projectId === props.projectId && !s.archived && s.status !== 'merged' && !(s.worktree && !s.worktreePath),
  ),
);
const sessionOptions = computed<KSelectOption[]>(() => sessions.value.map((s) => ({ value: s.id, label: `${s.name} · ${s.branch}` })));
const session = computed(() => sessions.value.find((s) => s.id === sessionId.value));

async function readCopies(projectId: string, gen: number): Promise<void> {
  try {
    const list = await api.testingCopies(projectId);
    if (gen === openGen) copies.value = list;
  } catch {
    // No copy line: «Очистити» is offered only for a copy the api listed.
  }
}

// How many test accounts the project has on this machine: null until the read answers.
const accountCount = ref<number | null>(null);
const settingsError = ref<string | null>(null);
async function readSettings(projectId: string, gen: number): Promise<void> {
  try {
    const res = await store.getTesterSettings(projectId);
    if (gen === openGen) accountCount.value = res.accounts.length;
  } catch (e) {
    if (gen === openGen) settingsError.value = errorText(e);
  }
}

function openSettings(): void {
  open.value = false;
  void router.push(testingSettingsRoute(props.projectId));
}

watch(
  open,
  async (isOpen) => {
    if (!isOpen) return;
    const gen = ++openGen;
    const projectId = props.projectId;
    error.value = null;
    branches.value = null;
    branchesError.value = null;
    copies.value = [];
    accountCount.value = null;
    settingsError.value = null;
    if (!sessions.value.some((s) => s.id === sessionId.value)) sessionId.value = sessions.value[0]?.id ?? '';
    void readCopies(projectId, gen);
    void readSettings(projectId, gen);
    try {
      const res = await api.listBranches(projectId);
      if (gen !== openGen) return;
      branches.value = res.branches;
      if (!res.branches.includes(branch.value)) branch.value = res.default ?? res.current ?? res.branches[0] ?? '';
    } catch (e) {
      if (gen === openGen) branchesError.value = errorText(e);
    }
  },
  { immediate: true },
);

// A QA-checklist run of the session holds it (the api's own rule); a «Тестування» run of it only
// queues this one.
const testerOpen = computed(() =>
  store.sessions.some((s) => s.parentSessionId === sessionId.value && s.tester === true && !s.testRun && s.status !== 'merged'),
);
const refusal = computed(() =>
  testRunRefusal({
    platform: props.platform,
    browserHost: sessionBrowser.available,
    bound: props.bound,
    ...(mode.value === 'session' && session.value
      ? {
          session: {
            kind: session.value.kind,
            status: session.value.status,
            worktree: session.value.worktree,
            worktreePath: session.value.worktreePath,
            testerOpen: testerOpen.value,
          },
        }
      : {}),
  }),
);
const refusalText = computed(() => (refusal.value ? t(`testing.refusal.${refusal.value}`) : ''));
// «На що звернути увагу»: an exploratory run's optional hint.
const hint = ref('');
const hintTooLong = computed(() => hint.value.trim().length > TEST_EXPLORATION_HINT_MAX);
const canStart = computed(
  () => !refusal.value && !hintTooLong.value && (mode.value === 'branch' ? !!branch.value : !!session.value),
);

const { run: start, busy: starting } = useAsyncAction(
  async () => {
    error.value = null;
    const target = mode.value === 'branch' ? ({ kind: 'branch', branch: branch.value } as const) : ({ kind: 'session', sessionId: sessionId.value } as const);
    const run = props.scenario
      ? await testing.startRun(props.projectId, props.scenario.id, target)
      : await testing.startExploration(props.projectId, target, hint.value.trim());
    open.value = false;
    emit('started', run);
  },
  { onError: (e) => (error.value = e instanceof TestRunRefusedError ? t(`testing.refusal.${e.refusal}`) : errorText(e)) },
);

// «Очистити»: the copy's preview, worktree and row go; the next run on the branch makes a new one.
const { run: clean, busy: cleaning } = useAsyncAction(
  async (c: TestingCopy) => {
    await api.testingRemoveCopy(c.id);
    copies.value = copies.value.filter((x) => x.id !== c.id);
  },
  { onError: (e) => (error.value = errorText(e)) },
);
</script>

<style scoped lang="scss">
.trs {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.trs__lead {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-text);
}

.trs__hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--k-muted);
}

.trs__copy {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--k-muted);
}

.trs__clean {
  padding: 4px 8px;
}

.trs__warn {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--k-warning);
}

.trs__link {
  padding: 0;
  font: inherit;
  color: var(--k-accent);
  background: none;
  border: 0;
  cursor: pointer;
}

.trs__error {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-danger);
  line-height: 1.5;
}
</style>
