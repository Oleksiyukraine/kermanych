<template>
  <main class="tst">
    <div class="tst__content">
      <!-- RAIL — the operator's active runs, then the project's scenarios with their last result. -->
      <section class="tst__rail" :class="{ 'tst__rail--run': !!run }">
        <header class="tst__rail-head">
          <div class="tst__rail-title">
            <span class="tst__rail-label">{{ t('testing.title') }}</span>
            <span v-if="scenarios" class="tst__rail-count mono">{{ scenarios.length }}</span>
          </div>
          <KBtn variant="primary" :disabled="!projectId" @click="openNew">{{ t('testing.newScenario') }}</KBtn>
          <!-- «✦ Дослідити застосунок» (docs/specs/2026-12-06-exploratory-testing.md): a run with no
               scenario — the agent walks the app as a new user and builds one. -->
          <KBtn
            variant="secondary"
            :disabled="!projectId || !!runRefusal"
            :title="runRefusal ?? t('testing.explore.tip')"
            @click="exploreOpen = true"
          >{{ t('testing.explore.button') }}</KBtn>
          <input
            v-if="scenarios?.length || explored.length"
            v-model="search"
            class="tst__search"
            :placeholder="t('testing.search')"
            :aria-label="t('testing.search')"
          />
        </header>

        <!-- Not read yet ≠ no scenarios (README «Async states»). -->
        <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="4" />
        <div v-else-if="loadError" class="tst__rail-empty">
          <p class="tst__error" role="alert">{{ t('testing.loadFailed', { error: loadError }) }}</p>
          <KBtn variant="ghost" :loading="reloading" @click="reload">{{ t('testing.retry') }}</KBtn>
        </div>
        <template v-else-if="scenarios">
          <div v-if="activeRuns.length" class="tst__active">
            <span class="tst__rail-sub mono">{{ t('testing.now') }}</span>
            <button
              v-for="r in activeRuns"
              :key="r.id"
              type="button"
              class="tst__run-card"
              :class="{ 'tst__run-card--on': r.id === run?.id }"
              @click="openRun(r)"
            >
              <span class="tst__run-card-top">
                <span v-if="r.status === 'queued'" class="tst__wait mono">◷</span>
                <KSpinner v-else :size="11" />
                <span class="tst__run-card-title">{{ runTitle(t, r) }}</span>
              </span>
              <span class="tst__run-card-meta mono">{{ activeMeta(r) }}</span>
            </button>
          </div>

          <span v-if="scenarios.length" class="tst__rail-sub mono">{{ t('testing.scenarios') }}</span>
          <ul v-if="filtered.length" class="tst__list">
            <li v-for="s in filtered" :key="s.id">
              <button
                type="button"
                class="tst__card"
                :class="{ 'tst__card--on': s.id === scenario?.id && mode !== 'new' && mode !== 'settings' }"
                @click="openScenario(s.id)"
              >
                <span class="tst__card-title">{{ s.title }}</span>
                <span class="tst__card-meta mono">
                  <template v-if="lastRuns.get(s.id)">
                    <span :class="`tst__v tst__v--${lastRuns.get(s.id)!.status}`">{{ RUN_MARK[lastRuns.get(s.id)!.status] }}</span>
                    {{ ago(lastRuns.get(s.id)!.startedAt) }} · {{ targetText(lastRuns.get(s.id)!.target) }}
                  </template>
                  <template v-else>{{ t('testing.card.never') }}</template>
                </span>
                <span class="tst__card-meta mono">
                  {{ t('testing.card.steps', { n: s.steps.length + s.cleanup.length }, s.steps.length + s.cleanup.length) }}<template v-if="scenarioRefs(s).length"> · ↳ {{ scenarioRefs(s).length }}</template>
                </span>
              </button>
            </li>
          </ul>
          <p v-else-if="scenarios.length" class="tst__rail-note mono">{{ t('testing.noMatch') }}</p>
          <div v-else class="tst__rail-empty">
            <p>{{ t('testing.emptyTitle') }}</p>
            <p class="mono">{{ t('testing.emptyHint') }}</p>
          </div>

          <!-- «Дослідження» — the team's finished exploratory runs, newest first; a flow saved as
               a scenario names it. -->
          <template v-if="explored.length">
            <span class="tst__rail-sub mono">{{ t('testing.explore.rail') }}</span>
            <ul class="tst__list">
              <li v-for="r in shownExplored" :key="r.id">
                <button type="button" class="tst__card" :class="{ 'tst__card--on': r.id === run?.id }" @click="openRun(r)">
                  <span class="tst__card-title">{{ runTitle(t, r) }}</span>
                  <span class="tst__card-meta mono">
                    <span :class="`tst__v tst__v--${r.status}`">{{ RUN_MARK[r.status] }}</span>
                    {{ ago(r.startedAt) }} · {{ targetText(r.target) }}
                  </span>
                  <span class="tst__card-meta mono">{{ exploredMeta(r) }}</span>
                </button>
              </li>
            </ul>
            <p v-if="!foundExplored.length" class="tst__rail-note mono">{{ t('testing.noMatch') }}</p>
            <button v-else-if="foundExplored.length > EXPLORED_SHOWN" type="button" class="tst__more mono" @click="allExplored = !allExplored">
              {{ allExplored ? t('testing.explore.fewer') : t('testing.explore.all', { n: foundExplored.length }) }}
            </button>
          </template>
        </template>

        <!-- The project's testing settings on this machine, pinned under the list
             (docs/specs/2026-12-03-testing-settings-on-testing-page.md, decision 2). -->
        <button
          type="button"
          class="tst__settings"
          :class="{ 'tst__settings--on': mode === 'settings' }"
          :disabled="!projectId"
          @click="openSettings"
        >{{ t('testing.settings.rail') }}</button>
      </section>

      <!-- CENTRE -->
      <div v-if="!projectId" class="tst__blank mono">{{ t('testing.noProject') }}</div>
      <TestingSettings
        v-else-if="mode === 'settings'"
        :project-id="projectId"
        @close="closeSettings"
        @dirty="editorDirty = $event"
      />
      <section v-else-if="phase !== 'ready' && !loadError" class="tst__detail tst__body">
        <template v-if="phase === 'skeleton'">
          <KSkeleton variant="line" width="45%" />
          <KSkeleton variant="lines" :rows="8" />
        </template>
      </section>
      <TestScenarioEditor
        v-else-if="mode === 'new' || (mode === 'edit' && scenario)"
        :key="mode === 'new' ? `new:${fromRun?.id ?? ''}` : `edit:${scenario?.id}`"
        :project-id="projectId"
        :scenario="mode === 'edit' ? scenario : undefined"
        :explored="fromRun"
        :scenarios="scenarios ?? []"
        :runs="runs ?? []"
        :refine-run-id="refineRunId"
        :when="dateTime"
        @saved="onSaved"
        @cancel="cancelEdit"
        @dirty="editorDirty = $event"
      />
      <TestRunView
        v-else-if="run"
        :key="run.id"
        :run="run"
        :scenario-title="scenario?.title ?? run.scenarioTitle"
        :saved-as="savedFrom.get(run.id)"
        :project-name="projectName"
        :platform="platform"
        :bound="bound"
        :who="who"
        :when="dateTime"
        @back="closeRun(run)"
        @open-scenario="openScenario"
        @open-run="openRun"
        @refine="openRefine"
        @save-scenario="openSaveScenario"
        @deleted="closeRun(run)"
      />
      <div v-else-if="runId" class="tst__blank mono">{{ t('testing.runMissing') }}</div>
      <section v-else-if="scenario" class="tst__detail">
        <div class="tst__bar">
          <div class="tst__id">
            <span class="tst__name">{{ scenario.title }}</span>
            <span class="tst__byline mono">{{
              t('testing.scenario.byline', { who: who(scenario.updatedBy ?? scenario.createdBy), when: ago(scenario.updatedAt) })
            }}</span>
          </div>
          <div class="tst__actions">
            <KBtn variant="primary" :disabled="!!runRefusal" :title="runRefusal ?? ''" @click="startOpen = true">{{ t('testing.scenario.run') }}</KBtn>
            <KBtn variant="secondary" @click="openEdit">{{ t('testing.scenario.edit') }}</KBtn>
            <KBtn variant="ghost" :loading="deleting" @click="removeScenario(scenario)">{{ t('testing.scenario.delete') }}</KBtn>
          </div>
        </div>
        <p v-if="runRefusal" class="tst__note mono">{{ runRefusal }} {{ t('testing.scenario.stillEditable') }}</p>

        <KTabs v-model="detailTab" :tabs="detailTabs" class="tst__tabs" />

        <div v-if="detailTab === 'steps'" class="tst__body">
          <p v-if="scenario.description.trim()" class="tst__desc">{{ scenario.description }}</p>
          <p v-if="sourceRun" class="tst__origin mono">
            ✦ {{ t('testing.scenario.exploredFrom') }}
            <button type="button" class="tst__ref" @click="openRun(sourceRun)">{{ dateTime(sourceRun.startedAt) }}</button>
          </p>
          <TestPlanList :nodes="plan.main" @open="openScenario" />
          <template v-if="plan.cleanup.length">
            <div class="tst__section-label mono">{{ t('testing.scenario.cleanup') }}</div>
            <TestPlanList :nodes="plan.cleanup" :start="plan.main.length + 1" @open="openScenario" />
          </template>
          <p class="tst__used mono">
            {{ t('testing.scenario.usedIn') }}
            <template v-if="usedIn.length">
              <template v-for="(u, i) in usedIn" :key="u.id"><template v-if="i">, </template><button type="button" class="tst__ref" @click="openScenario(u.id)">«{{ u.title }}»</button></template>
            </template>
            <template v-else>—</template>
            · {{ t('testing.scenario.refersTo') }}
            <template v-if="refersTo.length">
              <template v-for="(r, i) in refersTo" :key="r.id"><template v-if="i">, </template><button type="button" class="tst__ref" @click="openScenario(r.id)">«{{ r.title }}»</button></template>
            </template>
            <template v-else>—</template>
          </p>
        </div>

        <!-- «Запуски» — every run of the scenario, newest first, from every teammate. -->
        <div v-else class="tst__body">
          <p v-if="!scenarioRuns.length" class="tst__muted">{{ t('testing.scenario.noRuns') }}</p>
          <table v-else class="tst__runs">
            <thead>
              <tr>
                <th></th>
                <th>{{ t('testing.scenario.runs.when') }}</th>
                <th>{{ t('testing.scenario.runs.target') }}</th>
                <th>{{ t('testing.scenario.runs.who') }}</th>
                <th>{{ t('testing.scenario.runs.steps') }}</th>
                <th>{{ t('testing.scenario.runs.problems') }}</th>
                <th>{{ t('testing.scenario.runs.duration') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in scenarioRuns" :key="r.id" tabindex="0" @click="openRun(r)" @keydown.enter="openRun(r)">
                <td><span :class="`tst__v tst__v--${r.status}`" :title="t(`testing.status.${r.status}`)">{{ RUN_MARK[r.status] }}</span></td>
                <td>{{ dateTime(r.startedAt) }}</td>
                <td class="mono">{{ targetText(r.target) }}<span v-if="r.target.commit" class="tst__faint"> · {{ r.target.commit.slice(0, 7) }}</span></td>
                <td>{{ who(r.startedBy) }}</td>
                <td class="mono">{{ r.status === 'error' ? t('testing.status.error') : runCountsText(t, r.plan) || t(`testing.status.${r.status}`) }}</td>
                <td class="mono">{{ r.problems.length || '—' }}</td>
                <td class="mono">{{ r.finishedAt ? renderTime(t, dur(new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime())) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <div v-else-if="scenarios?.length" class="tst__blank mono">{{ t('testing.pick') }}</div>
      <div v-else class="tst__blank mono">{{ t('testing.blank') }}</div>
    </div>

    <TestRunStartDialog
      v-if="scenario && startOpen"
      v-model="startOpen"
      :project-id="scenario.projectId"
      :scenario="scenario"
      :platform="platform"
      :bound="bound"
      @started="openRun"
    />
    <TestRunStartDialog
      v-if="projectId && exploreOpen"
      v-model="exploreOpen"
      :project-id="projectId"
      :platform="platform"
      :bound="bound"
      @started="openRun"
    />
  </main>
</template>

<script setup lang="ts">
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decision 11; design
// docs/design/2026-12-02-testing): the selected project's saved test scenarios and their runs.
// The rail lists them with the last result, and under them the exploratory runs
// (docs/specs/2026-12-06-exploratory-testing.md): runs with no scenario, whose agent built a flow
// that «Зберегти як сценарій» turns into one. The centre is the open scenario (its steps and its
// runs), the editor, or one run. What is open lives in the URL — `?scenario=`, `?run=` (the QA
// button and the agent map link there, lib/tester.ts `testRunRoute`), `?edit=1`, `?new=1`
// (with `?from=<runId>`: a new scenario filled from that exploratory run) — and the last scenario
// per project on this machine.
import { computed, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { runCounts, scenarioRefs, scenarioUsers, testRunRefusal, type TestRun, type TestRunStatus, type TestRunTarget, type TestScenario } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useAuth } from 'stores/auth';
import { useTesting } from 'stores/testing';
import { useSessionBrowser } from 'stores/browser';
import { handleOf } from '../lib/members';
import { confirmAction } from '../lib/confirm';
import { dur, relativeTime, renderTime } from '../lib/time';
import { activeRunsOf, explorationsOf, lastRunByScenario, runCountsText, runTitle, scenarioPlanView } from '../lib/testing-view';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useLoadPhase } from '../composables/useLoadPhase';
import { useNow } from '../composables/useNow';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KTabs from 'components/kit/KTabs.vue';
import TestPlanList from 'components/testing/TestPlanList.vue';
import TestScenarioEditor from 'components/testing/TestScenarioEditor.vue';
import TestingSettings from 'components/testing/TestingSettings.vue';
import TestRunView from 'components/testing/TestRunView.vue';
import TestRunStartDialog from 'components/testing/TestRunStartDialog.vue';
import { runNoteText } from '../lib/test-runs';

const { t, locale } = useI18n();
const store = useOrchestrator();
const projects = useProjects();
const auth = useAuth();
const testing = useTesting();
const sessionBrowser = useSessionBrowser();
const route = useRoute();
const router = useRouter();
const now = useNow();

const RUN_MARK: Record<TestRunStatus, string> = { queued: '◷', preparing: '…', running: '…', passed: '✓', failed: '✗', stopped: '■', error: '!' };

// ── The project ──────────────────────────────────────────────────────────────
// Scenarios are the project's (decision 2): the rail follows the project picked in the sidebar.
const projectId = computed(() => store.selectedProjectId);
const localProject = computed(() => store.projects.find((p) => p.id === projectId.value));
const projectName = computed(() => (projectId.value ? (projects.byId.get(projectId.value)?.name ?? localProject.value?.name ?? projectId.value) : ''));
const platform = computed(() => localProject.value?.platform);
const bound = computed(() => !!localProject.value?.localRepoPath);

watch(
  [projectId, () => auth.user?.id],
  ([id]) => {
    if (id) void testing.ensure(id);
  },
  { immediate: true },
);

const scenarios = computed(() => (projectId.value ? testing.scenarios[projectId.value] : undefined));
const runs = computed(() => (projectId.value ? testing.runs[projectId.value] : undefined));
const loadError = computed(() => (projectId.value ? testing.loadError[projectId.value] : undefined));
const phase = useLoadPhase(() => !!projectId.value && !testing.loaded(projectId.value) && !loadError.value);
const { run: reload, busy: reloading } = useAsyncAction(async () => {
  if (projectId.value) await testing.load(projectId.value);
});

// ── People and time ──────────────────────────────────────────────────────────
const workspaceId = computed(() => (projectId.value ? projects.byId.get(projectId.value)?.workspaceId : undefined));
watch(
  workspaceId,
  (wid) => {
    if (wid && !projects.members[wid]) void projects.loadMembers(wid).catch(() => undefined);
  },
  { immediate: true },
);
function who(userId: string): string {
  const m = (projects.members[workspaceId.value ?? ''] ?? []).find((x) => x.userId === userId);
  return m ? handleOf(m) : userId.slice(0, 8);
}
function ago(iso: string): string {
  return renderTime(t, relativeTime(iso, now.value));
}
function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(locale.value === 'uk' ? 'uk-UA' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function targetText(target: TestRunTarget): string {
  return target.kind === 'branch' ? t('testing.target.branch', { branch: target.branch }) : t('testing.target.session', { name: target.sessionName });
}

// ── What is open ─────────────────────────────────────────────────────────────
function queryParam(key: string): string | undefined {
  const v = route.query[key];
  return typeof v === 'string' && v ? v : undefined;
}
const runId = computed(() => queryParam('run'));
// `?refine=<runId>` beside `?edit=1`: the editor rewrites the steps from that run at once.
const refineRunId = computed(() => queryParam('refine'));
// `?settings=<projectId>`: the testing settings (docs/specs/2026-12-03-testing-settings-on-testing-page.md).
const settingsFor = computed(() => queryParam('settings'));
const mode = computed<'new' | 'edit' | 'settings' | undefined>(() =>
  queryParam('new') ? 'new' : queryParam('edit') ? 'edit' : settingsFor.value ? 'settings' : undefined,
);
const run = computed(() => (runId.value ? runs.value?.find((r) => r.id === runId.value) : undefined));
// `?new=1&from=<runId>`: «Зберегти як сценарій» — the exploratory run whose flow fills the editor.
const fromRun = computed(() => {
  const id = mode.value === 'new' ? queryParam('from') : undefined;
  return id ? runs.value?.find((r) => r.id === id && r.exploration) : undefined;
});
const scenario = computed(() => {
  const id = run.value?.scenarioId ?? queryParam('scenario');
  return id ? scenarios.value?.find((s) => s.id === id) : undefined;
});

// The last scenario opened, per project, on this machine.
const SELECTED_KEY = 'kermanych.testing.selected';
function remembered(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SELECTED_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}
watch(scenario, (s) => {
  if (!s) return;
  try {
    localStorage.setItem(SELECTED_KEY, JSON.stringify({ ...remembered(), [s.projectId]: s.id }));
  } catch {
    /* storage unavailable: the selection just is not restored */
  }
});

// The editor's and the settings' unsaved changes are asked about before anything else opens.
const editorDirty = ref(false);
async function leaveEditor(): Promise<boolean> {
  if (!mode.value || !editorDirty.value) return true;
  const ok = await confirmAction({
    title: t('testing.editor.discardTitle'),
    message: t(mode.value === 'settings' ? 'testing.settings.discardMessage' : 'testing.editor.discardMessage'),
    confirmLabel: t('testing.editor.discardConfirm'),
  });
  if (ok) editorDirty.value = false;
  return ok;
}
onBeforeRouteLeave(() => leaveEditor());

async function go(query: Record<string, string>): Promise<void> {
  if (!(await leaveEditor())) return;
  await router.push({ query });
}
function openScenario(id: string): void {
  void go({ scenario: id });
}
function openRun(r: TestRun): void {
  void go({ run: r.id });
}
function openNew(): void {
  void go({ new: '1' });
}
function openEdit(): void {
  if (scenario.value) void go({ scenario: scenario.value.id, edit: '1' });
}
function openRefine(r: TestRun): void {
  if (r.scenarioId) void go({ scenario: r.scenarioId, edit: '1', refine: r.id });
}
function openSaveScenario(r: TestRun): void {
  void go({ new: '1', from: r.id });
}
// «←» of a run and a deleted run lead to the run's scenario; an exploratory run has none, and the
// page picks what to show.
function closeRun(r: TestRun): void {
  void go(r.scenarioId ? { scenario: r.scenarioId } : {});
}
function cancelEdit(): void {
  if (fromRun.value) void go({ run: fromRun.value.id });
  else void go(scenario.value && mode.value === 'edit' ? { scenario: scenario.value.id } : {});
}
function openSettings(): void {
  if (projectId.value) void go({ settings: projectId.value });
}
function closeSettings(): void {
  void go({});
}
function onSaved(saved: TestScenario): void {
  editorDirty.value = false;
  void router.push({ query: { scenario: saved.id } });
}

// Nothing named in the URL: the remembered scenario, else the first one.
watch(
  [scenarios, () => route.query],
  ([list]) => {
    if (!list?.length || mode.value || runId.value || scenario.value) return;
    const pid = projectId.value;
    const pick = list.find((s) => pid && s.id === remembered()[pid]) ?? list[0]!;
    void router.replace({ query: { scenario: pick.id } });
  },
  { immediate: true },
);

// A run link into another project (the QA button of a session there): once the read runs show
// whose run it is, that project opens. Only a run the URL just named is followed — a project the
// operator picks afterwards is never switched back.
const followRun = ref<string | undefined>(undefined);
watch(
  runId,
  (id) => {
    followRun.value = id && !run.value ? id : undefined;
  },
  { immediate: true },
);
watch(
  [followRun, () => testing.runs],
  ([id]) => {
    if (!id) return;
    if (run.value) {
      followRun.value = undefined;
      return;
    }
    for (const [pid, list] of Object.entries(testing.runs))
      if (pid !== projectId.value && list.some((r) => r.id === id)) {
        followRun.value = undefined;
        store.selectProject(pid);
        return;
      }
  },
  { immediate: true },
);

// A settings link for another project («ШІ-команда», «Увійти як»): that project opens once. A
// project picked afterwards closes the settings (below), so it is never switched back.
watch(
  [settingsFor, () => store.projects.length],
  ([pid]) => {
    if (pid && pid !== projectId.value && store.projects.some((p) => p.id === pid)) store.selectProject(pid);
  },
  { immediate: true },
);

// Another project picked in the sidebar: what was open belongs to the old one.
watch(projectId, (next, prev) => {
  if (!prev || next === prev) return;
  editorDirty.value = false;
  if (runId.value && testing.runs[next ?? '']?.some((r) => r.id === runId.value)) return;
  if (settingsFor.value && settingsFor.value === next) return;
  followRun.value = undefined;
  // An empty query stays: the selection watcher above has already picked for the new project.
  if (Object.keys(route.query).length) void router.replace({ query: {} });
});

// ── The rail ─────────────────────────────────────────────────────────────────
const search = ref('');
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  const list = scenarios.value ?? [];
  return q ? list.filter((s) => s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)) : list;
});
const lastRuns = computed(() => lastRunByScenario(runs.value ?? []));
const activeRuns = computed(() => activeRunsOf(runs.value ?? [], auth.user?.id));
function activeMeta(r: TestRun): string {
  if (r.status === 'queued') return runNoteText(t, r) || t('testing.status.queued');
  if (r.status === 'preparing') return `${targetText(r.target)} · ${t('testing.status.preparing')}`;
  const c = runCounts(r.plan);
  if (r.exploration) return `${targetText(r.target)} · ${t('testing.explore.recorded', { n: c.total }, c.total)}`;
  return `${targetText(r.target)} · ${t('testing.stepOf', { n: c.total - c.pending, total: c.total })}`;
}

// «Дослідження»: the finished exploratory runs; the first few, the rest behind «Усі».
const EXPLORED_SHOWN = 6;
const exploreOpen = ref(false);
const allExplored = ref(false);
const explored = computed(() => explorationsOf(runs.value ?? []));
const foundExplored = computed(() => explorationsOf(runs.value ?? [], search.value));
const shownExplored = computed(() => (allExplored.value ? foundExplored.value : foundExplored.value.slice(0, EXPLORED_SHOWN)));
// The scenario saved from each exploratory run, by run id.
const savedFrom = computed(() => new Map((scenarios.value ?? []).flatMap((s) => (s.sourceRunId ? [[s.sourceRunId, s] as const] : []))));
function exploredMeta(r: TestRun): string {
  const n = runCounts(r.plan).total;
  const steps = t('testing.card.steps', { n }, n);
  const saved = savedFrom.value.get(r.id);
  return saved ? `${steps} · ${t('testing.explore.savedAs', { title: saved.title })}` : steps;
}

// ── The scenario ─────────────────────────────────────────────────────────────
const detailTab = ref('steps');
const scenarioRuns = computed(() => (scenario.value ? (runs.value ?? []).filter((r) => r.scenarioId === scenario.value!.id) : []));
const detailTabs = computed(() => [
  { value: 'steps', label: t('testing.scenario.tabSteps') },
  { value: 'runs', label: t('testing.scenario.tabRuns'), count: scenarioRuns.value.length },
]);
const plan = computed(() =>
  scenario.value ? scenarioPlanView(scenario.value, scenarios.value ?? [], t('testing.scenario.missingRef')) : { main: [], cleanup: [] },
);
const usedIn = computed(() => (scenario.value ? scenarioUsers(scenario.value.id, scenarios.value ?? []) : []));
const refersTo = computed(() =>
  scenario.value ? scenarioRefs(scenario.value).flatMap((id) => scenarios.value?.find((s) => s.id === id) ?? []) : [],
);
// The exploratory run this scenario was saved from, while that run still exists.
const sourceRun = computed(() => {
  const id = scenario.value?.sourceRunId;
  return id ? runs.value?.find((r) => r.id === id) : undefined;
});
const runRefusal = computed(() => {
  const code = testRunRefusal({ platform: platform.value, browserHost: sessionBrowser.available, bound: bound.value });
  return code ? t(`testing.refusal.${code}`) : null;
});
const startOpen = ref(false);

const { run: removeScenario, busy: deleting } = useAsyncAction(async (s: TestScenario) => {
  const runsOf = scenarioRuns.value.length;
  const ok = await confirmAction({
    title: t('testing.scenario.deleteTitle'),
    message: t('testing.scenario.deleteMessage', { title: s.title, n: runsOf }),
    confirmLabel: t('testing.scenario.deleteConfirm'),
  });
  if (!ok) return;
  await testing.deleteScenario(s);
  void router.replace({ query: {} });
});
</script>

<style scoped lang="scss">
.tst {
  height: 100%;
  overflow: hidden;
  padding: var(--k-sp-3);
  display: flex;
  flex-direction: column;
}

.tst__content {
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--k-bg);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

// ── Rail ──
.tst__rail {
  flex: none;
  width: 250px;
  min-width: 0;
  overflow-y: auto;
  padding: var(--k-sp-4);
  border-right: 1px solid var(--k-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tst__rail-head {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
}

.tst__rail-title {
  display: flex;
  align-items: baseline;
}

.tst__rail-label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tst__rail-count {
  margin-left: var(--k-sp-2);
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
}

.tst__search {
  padding: 6px 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);

  &:focus {
    outline: none;
    border-color: var(--k-accent);
  }
}

.tst__rail-sub {
  font-size: var(--k-fs-xs);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.tst__rail-note {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.tst__active,
.tst__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tst__card,
.tst__run-card {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  cursor: pointer;

  &:hover {
    background: var(--k-surface);
  }
}

.tst__card--on,
.tst__run-card--on {
  border-color: var(--k-accent);
}

// Pinned to the bottom of the rail: pushed down when the list is short, held in view (sticky)
// when it scrolls. It sticks above the rail's bottom padding; the strip under it is painted in
// the rail's colour, so the cards scrolling behind do not show below the button.
.tst__settings {
  margin-top: auto;
  position: sticky;
  bottom: 0;
  width: 100%;
  text-align: left;
  padding: 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: var(--k-bg);
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  cursor: pointer;

  // `top` is measured from the padding box: one pixel more starts it under the bottom border.
  &::after {
    content: '';
    position: absolute;
    top: calc(100% + 1px);
    left: -1px;
    right: -1px;
    height: var(--k-sp-4);
    background: var(--k-bg);
  }

  &:hover:not(:disabled) {
    background: var(--k-surface);
  }

  &:disabled {
    color: var(--k-faint);
    cursor: default;
  }
}

.tst__settings--on {
  border-color: var(--k-accent);
}

.tst__more {
  align-self: flex-start;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  cursor: pointer;

  &:hover {
    color: var(--k-text);
    text-decoration: underline;
  }
}

.tst__card-title,
.tst__run-card-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tst__run-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.tst__card-meta,
.tst__run-card-meta {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  display: flex;
  gap: 5px;
  align-items: baseline;
  flex-wrap: wrap;
}

.tst__wait {
  color: var(--k-warning);
}

.tst__v {
  font-weight: var(--k-fw-semibold);
}
.tst__v--passed { color: var(--k-success); }
.tst__v--failed { color: var(--k-danger); }
.tst__v--queued,
.tst__v--preparing,
.tst__v--running { color: var(--k-accent); }
.tst__v--stopped { color: var(--k-muted); }
.tst__v--error { color: var(--k-warning); }

.tst__rail-empty {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);

  p { margin: 0 0 8px; }
  .mono { font-size: var(--k-fs-xs); color: var(--k-muted); line-height: 1.55; }
}

.tst__error {
  color: var(--k-danger);
}

// ── Scenario ──
.tst__detail {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.tst__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 8px 4px 16px;
  border-bottom: 2px solid var(--k-line-strong);
  flex-wrap: wrap;
}

.tst__id {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
  flex-wrap: wrap;
}

.tst__name {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tst__byline {
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tst__note {
  margin: 10px 16px 0;
  font-size: var(--k-fs-xs);
  color: var(--k-warning);
  line-height: 1.5;
}

.tst__tabs {
  padding: 0 16px;
  flex: none;
}

.tst__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tst__desc {
  margin: 0 0 6px;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  line-height: 1.55;
  max-width: 760px;
  white-space: pre-wrap;
}

.tst__section-label {
  margin-top: 12px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
  color: var(--k-faint);
}

.tst__used {
  margin-top: 12px;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__origin {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__ref {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-muted);
  font: inherit;
  cursor: pointer;

  &:hover {
    color: var(--k-text);
    text-decoration: underline;
  }
}

.tst__muted {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.tst__runs {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);

  th {
    text-align: left;
    font-weight: normal;
    font-size: var(--k-fs-xs);
    color: var(--k-faint);
    padding: 6px 8px;
    border-bottom: 1px solid var(--k-line);
  }

  td {
    padding: 8px;
    border-bottom: 1px solid var(--k-line);
    color: var(--k-text);
    white-space: nowrap;
  }

  td.mono { font-size: var(--k-fs-xs); }

  tbody tr {
    cursor: pointer;
    &:hover,
    &:focus-visible { background: var(--k-surface); outline: none; }
  }
}

.tst__faint {
  color: var(--k-faint);
}

.tst__blank {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--k-faint);
  font-size: var(--k-fs-sm);
  padding: 24px;
  text-align: center;
}

// A run on a small window: the browser needs the width more than the list does, so the rail
// steps aside; «← <сценарій>» in the run's bar leads back.
@media (max-width: 1199px) {
  .tst__rail--run {
    display: none;
  }
}
</style>
