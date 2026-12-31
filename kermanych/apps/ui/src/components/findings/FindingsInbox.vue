<template>
  <section class="inbox">
    <header class="inbox__head">
      <div class="inbox__title">
        <h1 class="inbox__heading">{{ t('board.findings.title') }}</h1>
        <span v-if="shown" class="inbox__count mono">{{ countLine }}</span>
      </div>
      <div class="inbox__filters">
        <KChipSelect v-model="status" :options="statusOptions" :title="t('board.findings.statusTitle')" placement="down" />
        <KChipSelect v-model="kind" :options="kindOptions" :title="t('board.findings.kindTitle')" placement="down" />
        <KChipSelect
          v-if="multiProject"
          v-model="projectFilter"
          :options="projectOptions"
          :title="t('board.findings.projectTitle')"
          placement="down"
        />
        <KChipSelect v-model="age" :options="ageOptions" :title="t('board.findings.ageTitle')" placement="down" />
        <TriageStart :findings="triageable" :project-id="triageProject" :project-name="projectName(triageProject) ?? ''" />
      </div>
    </header>

    <!-- Confirming many at once is one click, and so is taking it back. -->
    <p v-if="confirmed.length" class="inbox__confirmed" role="status">
      <span>{{ t('board.findings.solved.done', { n: confirmed.length }, confirmed.length) }}</span>
      <KBtn :loading="undoConfirmed.busy.value" @click="undoConfirmed.run()">{{ t('board.findings.solved.undo') }}</KBtn>
    </p>
    <!-- Not loaded for THIS scope and status: blank, then the skeleton (useLoadPhase); a failed
         first read is said with its retry, never left as an endless skeleton. -->
    <div v-if="failedNow" class="inbox__error" role="alert">
      <span>{{ failure }}</span>
      <KBtn :loading="retry.busy.value" @click="retry.run()">{{ t('board.findings.retry') }}</KBtn>
    </div>
    <KSkeleton v-else-if="phase === 'skeleton'" variant="rows" :rows="6" />
    <!-- Open vulnerabilities first, as their own block (lib/findings.ts `groupFindings`); the
         blocks are titled only when there are two. -->
    <div v-else-if="visible.length" class="inbox__groups">
      <section
        v-for="g in groups"
        :key="g.key"
        class="inbox__group"
        :class="`inbox__group--${g.key}`"
        :aria-label="t(`board.findings.group.${g.key}`)"
      >
        <header v-if="groups.length > 1 || g.key === 'solved'" class="inbox__group-head mono">
          <h2 class="inbox__group-title">{{ t(`board.findings.group.${g.key}`) }} · {{ g.rows.length }}</h2>
          <KBtn v-if="g.key === 'solved'" :loading="confirmAll.busy.value" :title="t('board.findings.solved.confirmAllTip')" @click="confirmAll.run(g.rows.map((f) => f.id))">{{
            t('board.findings.solved.confirmAll', { n: g.rows.length })
          }}</KBtn>
        </header>
        <ul class="inbox__list">
          <li
            v-for="f in g.rows"
            :key="f.id"
            class="inbox__item"
            :class="{ 'inbox__item--dismissed': f.status === 'dismissed', 'inbox__item--open': expanded.has(f.id) }"
          >
            <div class="inbox__row">
              <button type="button" class="inbox__toggle" :aria-expanded="expanded.has(f.id)" @click="toggle(f.id)">
                <span class="inbox__caret mono" aria-hidden="true">{{ expanded.has(f.id) ? '▾' : '▸' }}</span>
                <span class="inbox__name">{{ f.title }}</span>
              </button>
              <KTag class="inbox__kind" :class="{ 'inbox__kind--security': f.kind === 'security' }">{{
                t(`agents.findings.kind.${f.kind}`)
              }}</KTag>
              <span class="inbox__meta mono">
                <span v-if="multiProject" class="inbox__project">{{ projectName(f.projectId) ?? t('board.findings.removedProject') }}</span>
                <span class="inbox__session">
                  <KMinionMark v-if="f.sessionOrigin === 'minion'" icon-only />
                  <KScheduleMark v-else-if="f.sessionOrigin === 'schedule'" :name="scheduleName(f)" icon-only />
                  <span class="inbox__session-name">{{ f.sessionName }}</span>
                </span>
                <span>{{ renderTime(t, relativeTime(f.createdAt, now)) }}</span>
                <span v-if="findingSeenBy(f) > 1" v-tip="t('agents.findings.seenByTip')">{{
                  t('agents.findings.seenBy', { n: findingSeenBy(f) }, findingSeenBy(f))
                }}</span>
                <span v-if="f.triage" v-tip="f.triage.note">{{
                  t(f.triage.rejected ? 'agents.findings.triage.lineRejected' : 'agents.findings.triage.line', {
                    date: longDate(f.triage.at, locale, timeZone),
                    verdict: t(`agents.findings.triage.verdict.${f.triage.verdict}`),
                  })
                }}</span>
                <FindingRecurredMark v-if="findingRecurred(f)" />
                <span v-if="twinOf(f)" class="inbox__twin" v-tip="t('board.findings.twinTip', { title: twinOf(f)?.title })">{{
                  t('board.findings.twin')
                }}</span>
              </span>
              <FindingState v-if="f.status !== 'open'" class="inbox__state" :finding="f" :card-title="cardTitle(f)" />
            </div>
            <!-- The proof is on the row: a bulk «Підтвердити» must not ask to open each one. -->
            <div v-if="g.key === 'solved'" class="inbox__proof mono">
              <span class="inbox__proof-line">{{ f.triage?.evidence[0] }}</span>
              <button type="button" class="inbox__link" :disabled="triageAction.busyFor(f.id)" @click="triageAction.run(f.id, 'confirm')">{{ t('board.findings.solved.confirm') }}</button>
              <button type="button" class="inbox__link" :disabled="triageAction.busyFor(f.id)" v-tip="t('board.findings.solved.rejectTip')" @click="triageAction.run(f.id, 'reject')">{{ t('board.findings.solved.reject') }}</button>
              <KSpinner v-if="triageAction.busyFor(f.id)" :size="10" />
            </div>
            <div v-if="expanded.has(f.id)" class="inbox__body">
              <FindingBody :finding="f" />
              <!-- The problem may already have its card: say where, and that this one can go. -->
              <p v-if="twinOf(f)" class="inbox__twin-note">
                <span>{{ t('board.findings.twinNote', { title: twinOf(f)?.title }) }}</span>
                <FindingState :finding="twinOf(f)!" :card-title="cardTitle(twinOf(f)!)" />
                <span>{{ t('board.findings.twinHint') }}</span>
              </p>
              <FindingFoot
                :finding="f"
                :card-title="cardTitle(f)"
                :busy="dismissAction.busyFor(f.id) || reopenAction.busyFor(f.id) || triageAction.busyFor(f.id)"
                :show-state="false"
                @file="openFile(f)"
                @dismiss="dismissAction.run(f.id)"
                @reopen="reopenAction.run(f.id)"
              >
                <!-- Only while this machine still holds the session: the operator may have deleted it. -->
                <button
                  v-if="store.sessions.some((s) => s.id === f.sessionId)"
                  type="button"
                  class="inbox__link"
                  :title="t('agents.findings.openSessionTip')"
                  @click="openSession(f.sessionId)"
                >{{ t('agents.findings.openSession') }}</button>
              </FindingFoot>
            </div>
          </li>
        </ul>
      </section>
    </div>
    <!-- Said only once a list for this scope has answered. -->
    <p v-else-if="byStatus && phase === 'ready'" class="inbox__empty mono">
      {{ byStatus.length ? t('board.findings.noMatch') : t(`board.findings.empty.${status}`) }}
    </p>
  </section>
</template>

<script setup lang="ts">
// «Знахідки» on «Дошка» (docs/specs/2026-12-08-findings-inbox.md): every finding of the scoped
// projects, from every session — merged, archived, «Посіпака», «Розклад» included — in one list,
// decided here without opening the sessions. The scope is the sidebar's, read as «Аналітика»
// reads it (composables/useFindingsScope.ts); the decisions are a session tab's own
// (composables/useFindingDecisions.ts), made through each finding's reporting session.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { FINDING_KINDS, findingRecurred, findingSeenBy, type FindingKind, type ProjectFinding } from '@kermanych/core';
import KBtn from 'components/kit/KBtn.vue';
import KChipSelect from 'components/kit/KChipSelect.vue';
import KMinionMark from 'components/kit/KMinionMark.vue';
import KScheduleMark from 'components/kit/KScheduleMark.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KTag from 'components/kit/KTag.vue';
import FindingBody from './FindingBody.vue';
import FindingFoot from './FindingFoot.vue';
import FindingRecurredMark from './FindingRecurredMark.vue';
import FindingState from './FindingState.vue';
import TriageStart from './TriageStart.vue';
import { longDate } from '../../lib/analytics';
import { api } from '../../lib/api';
import { FINDING_AGES, filedTwins, filterFindings, groupFindings, type FindingAge } from '../../lib/findings';
import { relativeTime, renderTime } from '../../lib/time';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useFindingDecisions } from '../../composables/useFindingDecisions';
import { useFindingsScope } from '../../composables/useFindingsScope';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useNow } from '../../composables/useNow';
import { useAuth } from 'stores/auth';
import { useRouter } from 'vue-router';
import { useOrchestrator } from 'stores/orchestrator';

const { t, locale } = useI18n();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const store = useOrchestrator();
const auth = useAuth();
const router = useRouter();
const now = useNow(60_000);
const { scopeIds, scopeKey, scopeProjectCount, open } = useFindingsScope();

// ── Filters ────────────────────────────────────────────────────────────────
// One read answers every status: «Відкриті» and «Усі» filter it here, with kind, project and age,
// and the filed rows it holds tell which open finding already has its card (`filedTwins`).
type InboxStatus = 'open' | 'all';
const status = ref<InboxStatus>('open');
const kind = ref<FindingKind | 'all'>('all');
const projectFilter = ref('');
const age = ref<FindingAge>('any');

const multiProject = computed(() => scopeProjectCount.value > 1);

const statusOptions = computed(() => [
  { value: 'open' as const, label: t('board.findings.status.open') },
  { value: 'all' as const, label: t('board.findings.status.all') },
]);
const kindOptions = computed(() => [
  { value: 'all' as const, label: t('board.findings.kindAll') },
  ...FINDING_KINDS.map((k) => ({ value: k, label: t(`agents.findings.kind.${k}`) })),
]);
const ageOptions = computed(() => FINDING_AGES.map((value) => ({ value, label: t(`board.findings.age.${value}`) })));
const projectOptions = computed(() => [
  { value: '', label: t('board.findings.projectAll') },
  ...(scopeIds.value ?? store.projects.map((p) => p.id))
    .map((id) => ({ value: id, label: projectName(id) ?? t('board.findings.removedProject') }))
    .sort((a, b) => a.label.localeCompare(b.label)),
]);
// A project picked in another scope filters nothing here: back to every project.
watch(scopeKey, () => {
  projectFilter.value = '';
});

// ── Loading ────────────────────────────────────────────────────────────────
// What the list answers for: the scope. A reply or an error for another key is someone else's
// and is dropped.
const requestKey = scopeKey;
const findings = ref<ProjectFinding[]>([]);
const loadedFor = ref('');
const failedFor = ref('');
const failure = ref('');
// Orders the reads within one key: a retry and a refresh may overlap, and only the newest lands.
let seq = 0;

async function load(): Promise<void> {
  const key = requestKey.value;
  if (!key) return;
  const mine = ++seq;
  try {
    const list = await api.findings({ projectIds: scopeIds.value, status: 'all' });
    if (mine !== seq || key !== requestKey.value) return;
    findings.value = list;
    loadedFor.value = key;
    failedFor.value = '';
  } catch (e) {
    if (mine !== seq || key !== requestKey.value) return;
    // A failed refresh keeps the rows on screen; only a key with nothing shown says so.
    if (loadedFor.value === key) return;
    failure.value = errorText(e);
    failedFor.value = key;
  }
}

watch(
  requestKey,
  async (key) => {
    findings.value = [];
    loadedFor.value = '';
    failedFor.value = '';
    if (!key) return;
    // The local api is guarded: an unauthorised read signs the user out (stores/auth.ts).
    await auth.ready;
    if (key === requestKey.value) await load();
  },
  { immediate: true },
);
// A new report, or a decision made elsewhere (a session's tab, another window), moves some
// in-scope session's open count; the sessions' counts are the only signal there is.
watch(
  // …except a triage's verdicts, which move no count (`findings_changed`).
  () => [open.value.signature, store.findingsRev],
  () => {
    if (requestKey.value) void load();
  },
);

const retry = useAsyncAction(() => load());

const shown = computed(() => (loadedFor.value && loadedFor.value === requestKey.value ? findings.value : undefined));
const failedNow = computed(() => !!failedFor.value && failedFor.value === requestKey.value);
const phase = useLoadPhase(() => !shown.value && !failedNow.value);
const byStatus = computed(() => (status.value === 'all' ? shown.value : shown.value?.filter((f) => f.status === 'open')));
const visible = computed(() =>
  byStatus.value
    ? filterFindings(byStatus.value, { kind: kind.value, projectId: multiProject.value ? projectFilter.value : '', age: age.value }, now.value)
    : [],
);
const groups = computed(() => groupFindings(visible.value));
const twins = computed(() => (shown.value ? filedTwins(shown.value) : new Map<string, ProjectFinding[]>()));
function twinOf(f: ProjectFinding): ProjectFinding | undefined {
  return twins.value.get(f.id)?.[0];
}
const countLine = computed(() => {
  const n = visible.value.length;
  const total = byStatus.value?.length ?? 0;
  return n === total ? t('board.findings.count', { n }, n) : t('board.findings.countOf', { n, total });
});

// ── Rows ───────────────────────────────────────────────────────────────────
const expanded = ref(new Set<string>());
function toggle(id: string): void {
  const next = new Set(expanded.value);
  if (!next.delete(id)) next.add(id);
  expanded.value = next;
}

const { dismissAction, reopenAction, decideTriage, triageAction, cardTitles, projectName, openFile } =
  useFindingDecisions(findings, (f) => ({ projectId: f.projectId, branch: f.sessionBranch, session: f.sessionName }));

// ── «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) ────────────────
// What «Розібрати» takes: the open findings the filters left, of one project.
const triageable = computed(() => visible.value.filter((f) => f.status === 'open'));
const triageProject = computed(() => (multiProject.value ? projectFilter.value : (scopeIds.value ?? store.projects.map((p) => p.id))[0]) ?? '');
// The findings the last «Підтвердити всі» closed, for one «Скасувати» of them together.
const confirmed = ref<string[]>([]);
const confirmAll = useAsyncAction(async (ids: string[]) => {
  confirmed.value = await decideTriage(ids, 'confirm');
});
const undoConfirmed = useAsyncAction(async () => {
  await decideTriage(confirmed.value, 'undo');
  confirmed.value = [];
});
watch(scopeKey, () => {
  confirmed.value = [];
});

function cardTitle(f: ProjectFinding): string | undefined {
  return f.target?.kind === 'board' ? cardTitles.value.get(f.target.taskId) : undefined;
}

// A scheduled run's mark names its task; the session's own name stands in once the session is gone.
function scheduleName(f: ProjectFinding): string {
  return store.sessions.find((s) => s.id === f.sessionId)?.schedule?.name ?? f.sessionName;
}

// «Сесія →»: the reporting session on «Агенти» (or «Синергія» for a prototype), on its «Знахідки»
// tab (AgentsPage keeps the tab per session under this key), with the sidebar scope following it
// as every «Відкрити сесію» does (orchestrator.revealSession). The router is this page's own: the
// ЦТ store's is bound only once the console has mounted.
function openSession(id: string): void {
  const s = store.sessions.find((x) => x.id === id);
  if (!s) return;
  try {
    localStorage.setItem(`kermanych.agents.tab.${id}`, 'findings');
  } catch {
    // storage refused: the session opens on its last tab
  }
  store.revealSession(s);
  void router.push(s.synergy ? { name: 'synergy', query: { session: s.id } } : { name: 'agents' });
}
</script>

<style scoped lang="scss">
.inbox {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.inbox__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.inbox__title {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.inbox__heading {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--k-text);
}

.inbox__count {
  font-size: 11px;
  color: var(--k-muted);
}

.inbox__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--k-sp-2);
}

.inbox__groups {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-4);
}

.inbox__group-title {
  margin: 0;
  font: inherit;
}

.inbox__confirmed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 0;
  font-size: 12.5px;
  color: var(--k-text);
}

.inbox__proof {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 16px;
  padding-left: 16px;
  font-size: 12px;
}

.inbox__proof-line {
  flex: 1 1 320px;
  min-width: 0;
  color: var(--k-muted);
  word-break: break-word;
}

.inbox__group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--k-line);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.inbox__group--security .inbox__group-head {
  color: var(--k-danger);
  border-bottom-color: color-mix(in srgb, var(--k-danger) 45%, var(--k-line));
}

.inbox__list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
}

.inbox__item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 0;
  border-bottom: 1px solid var(--k-line);
}

// A dismissed finding stays on «Усі» as a record, one step back from the live ones. Its actions do
// not dim: «Повернути до відкритих» must not look disabled.
.inbox__item--dismissed .inbox__row,
.inbox__item--dismissed .finding-body {
  opacity: 0.55;
}

.inbox__row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 12px;
  row-gap: 4px;
  min-width: 0;
}

.inbox__toggle {
  display: flex;
  flex: 1 1 320px;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-text);
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover .inbox__name { text-decoration: underline; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

.inbox__caret {
  flex: none;
  width: 10px;
  font-size: 10px;
  color: var(--k-muted);
}

.inbox__name {
  min-width: 0;
  font-size: 13.5px;
  font-weight: 500;
}

.inbox__kind {
  flex: none;
}

// A vulnerability is told apart at a glance, in any block and in any state. Two classes: KTag's
// own scoped rule has the same weight otherwise.
.inbox__row .inbox__kind--security {
  color: var(--k-danger);
  background: color-mix(in srgb, var(--k-danger) 10%, transparent);
  border-color: color-mix(in srgb, var(--k-danger) 45%, var(--k-line));
}

.inbox__meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 11px;
  color: var(--k-muted);
}

.inbox__session {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.inbox__session-name {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox__state {
  flex: none;
}

// An open finding whose problem already has its card: a hint in the head, where in the body.
.inbox__twin {
  color: var(--k-warning);
}

.inbox__twin-note {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  padding: 6px 10px;
  border-left: 2px solid var(--k-warning);
  background: color-mix(in srgb, var(--k-warning) 8%, transparent);
  font-size: 12.5px;
  color: var(--k-text);
}

.inbox__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-left: 16px;
}

.inbox__link {
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--k-accent);
  font: inherit;
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:disabled { opacity: 0.5; cursor: default; text-decoration: none; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

.inbox__empty {
  margin: 0;
  font-size: 12px;
  color: var(--k-muted);
}

.inbox__error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-3);
  font-size: 12.5px;
  color: var(--k-text);
}
</style>
