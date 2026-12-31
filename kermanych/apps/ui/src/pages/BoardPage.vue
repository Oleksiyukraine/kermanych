<template>
  <main class="board">
    <!-- VIEW SWITCHER — always there: «Задачі» is the native five-column board, untouched;
         «Знахідки» is the project-wide findings inbox of the scope (docs/specs/2026-12-08-findings-
         inbox.md), any scope included; «Jira»/«Linear»/«Plane» reproduce each mirrored board's own
         columns and appear when the scoped workspace mirrors that tracker — several may at once;
         «Архів» closes the row: the deleted cards (docs/specs/2026-12-31-task-archive.md). -->
    <div class="board__views" role="tablist">
      <button
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'tasks' }"
        role="tab"
        :aria-selected="boardView === 'tasks'"
        @click="setBoardView('tasks')"
      >{{ t('board.viewSwitch.tasks') }}</button>
      <!-- The count is the scope's open findings as its sessions report them: live, no request.
           «⚠ N», the open vulnerabilities among them, is read (`openSecurity`). -->
      <button
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'findings' }"
        role="tab"
        :aria-selected="boardView === 'findings'"
        @click="setBoardView('findings')"
      >{{ t('board.viewSwitch.findings') }}<span v-if="openFindings.total > 0" class="board__view-count">{{
        openFindings.total
      }}</span><span
        v-if="openSecurity > 0"
        v-tip="t('board.viewSwitch.findingsSecurity', { n: openSecurity })"
        class="board__view-security"
      >· ⚠ {{ openSecurity }}</span></button>
      <button
        v-if="jiraAvailable"
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'jira' }"
        role="tab"
        :aria-selected="boardView === 'jira'"
        @click="setBoardView('jira')"
      >{{ t('board.viewSwitch.jira') }}</button>
      <button
        v-if="linearAvailable"
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'linear' }"
        role="tab"
        :aria-selected="boardView === 'linear'"
        @click="setBoardView('linear')"
      >{{ t('board.viewSwitch.linear') }}</button>
      <button
        v-if="planeAvailable"
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'plane' }"
        role="tab"
        :aria-selected="boardView === 'plane'"
        @click="setBoardView('plane')"
      >{{ t('board.viewSwitch.plane') }}</button>
      <button
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'archive' }"
        role="tab"
        :aria-selected="boardView === 'archive'"
        @click="setBoardView('archive')"
      >{{ t('board.viewSwitch.archive') }}</button>
    </div>

    <FindingsInbox v-if="boardView === 'findings'" />

    <TaskArchive v-if="boardView === 'archive'" />

    <JiraBoardView
      v-if="boardView === 'jira' && local.selectedWorkspaceId"
      :workspace-id="local.selectedWorkspaceId"
    />

    <LinearBoardView
      v-if="boardView === 'linear' && local.selectedWorkspaceId"
      :workspace-id="local.selectedWorkspaceId"
    />

    <PlaneBoardView
      v-if="boardView === 'plane' && local.selectedWorkspaceId"
      :workspace-id="local.selectedWorkspaceId"
    />

    <!-- This workspace remembers «Jira»/«Linear»/«Plane» as its default but that integration
         has not been probed yet: a skeleton, not the native board flashing up and then
         swapping. -->
    <div v-if="viewPhase === 'skeleton'" class="board__columns">
      <div v-for="col in COLUMNS" :key="col.key" class="board__skeleton-col">
        <KSkeleton variant="line" width="60%" />
        <KSkeleton variant="card" />
      </div>
    </div>

    <template v-if="boardView === 'tasks' && viewPhase === 'ready'">
    <header class="board__head">
      <div class="board__title">
        <h1 class="board__heading">{{ scopeHeading }}</h1>
        <!-- The board holds a window of its workspace (docs/specs/2026-12-02-board-window-and-
             slip-task-context.md, decisions 3 and 6): while older cards remain, the heading
             says how many of how many are loaded and offers the next page. -->
        <template v-if="local.selectedWorkspaceId && tasksPhase === 'ready'">
          <template v-if="board.hasMore && board.total !== undefined">
            <span class="board__count mono">{{ t('board.header.loaded', { n: board.tasks.length, total: Math.max(board.total, board.tasks.length) }) }}</span>
            <button
              type="button"
              class="board__more mono"
              :disabled="loadMore.busy.value"
              :aria-busy="loadMore.busy.value || undefined"
              @click="loadMore.run()"
            ><KSpinner v-if="loadMore.busy.value" :size="10" /> {{ t('board.header.loadMore') }}</button>
          </template>
          <span v-else class="board__count mono">{{ t('board.header.count', { n: visibleTasks.length }, visibleTasks.length) }}</span>
        </template>
      </div>
      <div class="board__controls">
        <KSelect v-model="projectFilter" :options="projectOptions" :placeholder="t('board.filter.allProjects')" />
        <KSelect
          v-model="assigneeFilter"
          :options="assigneeOptions"
          :placeholder="t('board.filter.allAssignees')"
          :loading="assigneeRosterPending"
        />
        <!-- A task row needs a `project_id` the tasks policies can check membership
             against, so with no project IN SCOPE there is nothing to create a task on.
             Say so: a grey button with no explanation is what made this look broken. -->
        <KBtn
          variant="primary"
          :disabled="!projectOptions.length"
          :title="newTaskHint"
          @click="openCreate"
        >{{ t('board.header.newTask') }}</KBtn>
      </div>
    </header>

    <p v-if="loadHint" class="board__hint mono">{{ loadHint }}</p>
    <!-- «Проєкти» naming a project leaves out the cards of several repositories it is one of:
         they are listed under the workspace only (docs/specs/2026-12-05-multi-repo-tasks.md,
         decision 4 as amended on 2026-12-07). This line says so and widens to the workspace. -->
    <p v-if="sharedCards" class="board__hint">
      <button
        type="button"
        class="board__more mono"
        v-tip="t('agents.board.sharedTip')"
        @click="showWorkspace"
      >{{ t('agents.board.sharedHint', { n: sharedCards }) }}</button>
    </p>
    <!-- Five empty columns under a «Дошка команди» heading read as breakage, so a scope
         that is legitimately empty names itself. -->
    <p v-if="localOnlyHint" class="board__hint mono">{{ localOnlyHint }}</p>
    <!-- No workspace, no read (decision 2): the columns stay and say why they are empty. -->
    <p v-else-if="!local.selectedWorkspaceId && cloud.projects.length" class="board__hint mono">{{ t('board.loadHint.noWorkspace') }}</p>
    <!-- The way out of «дошка порожня, а кнопка сіра». A project that lives only in this
         machine's registry has no cloud row for a task to point at, and nothing else in the
         app can give it one — so every project made before the team cloud (or while
         Supabase was unreachable) used to dead-end here. -->
    <section v-if="unpublished.length" class="board__publish">
      <p class="board__publish-note">
        {{ t('board.publish.note') }}
      </p>
      <!-- `cloud.workspaces` is authoritative here rather than merely empty: this whole
           section renders only once `unpublished` is non-empty, and that list is gated on
           the cloud read having answered — workspaces and projects arrive in the same
           Promise.all. Without that, an unread list reads as «you have no workspace». -->
      <p v-if="!cloud.workspaces.length" class="board__publish-note">
        {{ t('board.publish.needWorkspace') }}
      </p>
      <div v-for="p in unpublished" :key="p.id" class="board__publish-row">
        <span class="board__publish-name">{{ p.name }}</span>
        <span class="board__publish-path mono">{{ p.localRepoPath || t('board.publish.unbound') }}</span>
        <!-- Not v-model: an untouched row has NO key in `publishInto`, and passing that
             `undefined` through as the model value is exactly what
             exactOptionalPropertyTypes refuses. '' is the placeholder, i.e. "not chosen". -->
        <KSelect
          :model-value="publishInto[p.id] ?? ''"
          :options="workspaceOptions"
          :placeholder="t('board.publish.pickWorkspace')"
          @update:model-value="(id: string) => (publishInto[p.id] = id)"
        />
        <KBtn
          variant="primary"
          :disabled="!!publishing || !publishInto[p.id]"
          :title="t('board.publish.createTip', { name: p.name })"
          @click="publishProject(p)"
        >{{ publishing === p.id ? t('board.publish.publishing') : t('board.publish.publish') }}</KBtn>
      </div>
      <p v-if="publishError" class="board__error" role="alert">{{ publishError }}</p>
    </section>

    <!-- Two different failures, two different lines: the browser's own channel to the cloud
         (board.offline, computed by the store) and this machine's unsent push queue. -->
    <div v-if="board.offline || outboxPending > 0" class="board__alerts">
      <p v-if="board.offline" class="board__alert board__alert--offline" role="status">
        {{ t('board.alert.offline') }}
      </p>
      <p v-if="outboxPending > 0" class="board__alert board__alert--outbox" role="status">
        {{ t('board.alert.outbox', { n: outboxPending }) }}
      </p>
    </div>

    <!-- The task read for this board has not answered: skeleton columns, never «—» / 0, which
         would claim an empty board. -->
    <div v-if="cloud.projects.length && tasksPhase === 'skeleton'" class="board__columns">
      <div v-for="col in COLUMNS" :key="col.key" class="board__skeleton-col">
        <span class="board__skeleton-label">{{ t(col.labelKey) }}</span>
        <KSkeleton variant="card" />
        <KSkeleton variant="card" />
      </div>
    </div>

    <div v-else-if="cloud.projects.length && tasksPhase === 'ready'" class="board__columns">
      <KKanbanColumn
        v-for="col in COLUMNS"
        :key="col.key"
        :label="t(col.labelKey)"
        :count="byColumn[col.key]?.length ?? 0"
      >
        <KKanbanCard
          v-for="task in byColumn[col.key]"
          :key="task.id"
          :title="task.title"
          :branch="task.branch ?? ''"
          :project="repoNames(taskRepoIds(task), projectName)"
          :time="renderTime(t, relativeTime(task.updatedAt, now))"
          :status="task.status"
          :assignee="resolveAssignee(task.assigneeId, membersOf(task.projectId))"
          :assignee-loading="!!task.assigneeId && rosterPending(task.projectId)"
          :deep-analysis="task.deepAnalysis"
          :marketer="task.marketer"
          :investigation="task.kind === INVESTIGATION_CARD_KIND"
          :feature-port="task.kind === FEATURE_PORT_CARD_KIND"
          :auto-run="task.autoRun"
          :needs-decision="cardDecisionReason(t, task)"
          :not-needed="cardNotNeededReason(t, task)"
          :takeback="!!takebackSessionOf(task)"
          :takeback-busy="takebackBusy(task.id)"
          @click="openEdit(task)"
          @takeback="(mode) => onTakeback(task, mode)"
        />

        <p v-if="!byColumn[col.key]?.length" class="board__column-empty mono">—</p>
      </KKanbanColumn>
    </div>

    <div v-else-if="!cloud.projects.length" class="board__blank">
      <div class="board__blank-eyebrow mono">{{ t('board.blank.eyebrow') }}</div>
      <p class="board__blank-text">{{ blankText }}</p>
    </div>
    </template>

    <!-- STUCK TASK: say plainly what this does and, more importantly, what it does NOT do.
         A user who reads this as «зупинити агента» would walk away believing a session on
         another machine is dead when it may be running fine. -->
    <KModal :model-value="!!forceStopTarget" :title="t('board.forceStop.title')" @update:model-value="closeForceStop">
      <div class="board__force">
        <p class="board__force-note">
          {{ t('board.forceStop.note', { title: forceStopTarget?.title ?? '', status: forceStopTarget?.status ?? '' }) }}
        </p>
        <p class="board__force-warn">
          {{ t('board.forceStop.warn') }}
        </p>
      </div>
      <template #controls>
        <KBtn variant="ghost" @click="closeForceStop(false)">{{ t('board.action.cancel') }}</KBtn>
        <KBtn variant="primary" :disabled="forcingStop" @click="confirmForceStop">
          {{ t('board.forceStop.mark') }}
        </KBtn>
      </template>
    </KModal>
  </main>
</template>

<script setup lang="ts">
// The shared cloud board (design deviation D6): a NEW page with status columns, kept apart
// from AgentsPage's LOCAL session table. Cards are cloud tasks; a card opens in the task editor
// (components/tasks/TaskEditor.vue), which launches it on this machine.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { FEATURE_PORT_CARD_KIND, INVESTIGATION_CARD_KIND, minionTakebackAllowed, type Project, type Session } from '@kermanych/core';
import type { Task, TaskStatus, WorkspaceMember } from '@kermanych/cloud';
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useProjects } from 'stores/projects';
import { useOrchestrator } from 'stores/orchestrator';
import KBtn from 'components/kit/KBtn.vue';
import KModal from 'components/kit/KModal.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KKanbanCard from 'components/kit/KKanbanCard.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import { useLoadPhase } from '../composables/useLoadPhase';
import { useAsyncAction, useKeyedAction } from '../composables/useAsyncAction';
import KKanbanColumn from 'components/kit/KKanbanColumn.vue';
import { useNow } from '../composables/useNow';
import { useDelayedTrue } from '../composables/useDelayedTrue';
import { relativeTime, renderTime } from '../lib/time';
import { handleOf, resolveAssignee } from '../lib/members';
import { api } from '../lib/api';
import { installReconcile } from '../lib/reconcile';
import { UNASSIGNED, filterTasks, scopedProjectIds } from '../lib/scope';
import { boardTasks } from '../lib/tasks-view';
import { cardDecisionReason, cardNotNeededReason, sessionNeedsDecision, takebackCommand, type TakebackMode } from '../lib/minion';
import { repoNames, sharedWith, taskRepoIds } from '../lib/task-repos';
import { useTaskEditor } from 'stores/task-editor';
import JiraBoardView from 'components/jira/JiraBoardView.vue';
import LinearBoardView from 'components/linear/LinearBoardView.vue';
import PlaneBoardView from 'components/plane/PlaneBoardView.vue';
import FindingsInbox from 'components/findings/FindingsInbox.vue';
import TaskArchive from 'components/tasks/TaskArchive.vue';
import { useFindingsScope } from '../composables/useFindingsScope';
import { useJira } from 'stores/jira';
import { useLinear } from 'stores/linear';
import { usePlane } from 'stores/plane';

const auth = useAuth();
const board = useBoard();
const cloud = useProjects();
const local = useOrchestrator();
const now = useNow();
const router = useRouter();
const { t } = useI18n();
const jiraStore = useJira();
const linearStore = useLinear();
const planeStore = usePlane();

// ── the view switcher: «Задачі», «Знахідки», Jira / Linear / Plane, «Архів» ──
// «Задачі», «Знахідки» and «Архів» are always there. The trackers are probed per scoped workspace; no
// integration (or no workspace scope at all — «Дошка команди» across groups has no single board
// to show) means no tracker tab. Jira, Linear and Plane are independent: a workspace may mirror
// any of them, or several.
//
// The chosen tab IS the default: picking a tab persists per workspace (the kermanych.agents.tab
// idiom; «nothing selected» is a slot of its own), so the next visit opens on it — falling back
// to the native board whenever that integration is gone. A workspace with nothing remembered
// opens on «Задачі». «Архів» is an errand, not a default: it is never remembered.
type BoardViewKind = 'tasks' | 'findings' | 'jira' | 'linear' | 'plane' | 'archive';
const boardView = ref<BoardViewKind>('tasks');
const jiraAvailable = computed(() => !!local.selectedWorkspaceId && !!jiraStore.integration);
const linearAvailable = computed(() => !!local.selectedWorkspaceId && !!linearStore.integration);
const planeAvailable = computed(() => !!local.selectedWorkspaceId && !!planeStore.integration);
// The «Знахідки» tab's count: the same scope the inbox lists (composables/useFindingsScope.ts).
const { open: openFindings, scopeIds: findingScopeIds, scopeKey: findingScopeKey } = useFindingsScope();
// «⚠ N» on the tab: the scope's open vulnerabilities. The sessions report only how many findings
// are open, so this number is read from `GET /findings`: once the scope is known, and again
// whenever an in-scope session's open count moves (a report, a decision). Nothing open, no read.
const openSecurity = ref(0);
// Only the newest read lands: the scope or the counts may move while one is in flight.
let securitySeq = 0;
watch(
  [findingScopeKey, () => openFindings.value.signature],
  async ([key]) => {
    const mine = ++securitySeq;
    if (!key || openFindings.value.total === 0) {
      openSecurity.value = 0;
      return;
    }
    // The local api is guarded: an unauthorised read signs the user out (stores/auth.ts).
    await auth.ready;
    try {
      const list = await api.findings({ projectIds: findingScopeIds.value, status: 'open' });
      if (mine === securitySeq) openSecurity.value = list.filter((f) => f.kind === 'security').length;
    } catch {
      // A count of another scope would mislead; the inbox says why its own read failed.
      if (mine === securitySeq) openSecurity.value = 0;
    }
  },
  { immediate: true },
);

const viewKey = (ws: string | undefined) => `kermanych.board-view.${ws ?? '-'}`;

function setBoardView(v: BoardViewKind): void {
  boardView.value = v;
  if (v === 'archive') return;
  try {
    localStorage.setItem(viewKey(local.selectedWorkspaceId), v);
  } catch {
    /* storage unavailable — the choice still holds for this session */
  }
}

function readBoardView(ws: string | undefined): BoardViewKind {
  try {
    const v = localStorage.getItem(viewKey(ws));
    return v === 'findings' || v === 'jira' || v === 'linear' || v === 'plane' ? v : 'tasks';
  } catch {
    return 'tasks';
  }
}

// The remembered default of this workspace is a mirrored board whose probe has not answered
// (the stores reset `integration` to undefined on a workspace change, before awaiting): the
// view is not decided yet, so neither the native board nor the mirrored one renders.
const viewPhase = useLoadPhase(() => {
  const ws = local.selectedWorkspaceId;
  if (!ws) return false;
  const stored = readBoardView(ws);
  if (stored === 'jira') return jiraStore.integration === undefined && jiraStore.loading;
  if (stored === 'linear') return linearStore.integration === undefined && linearStore.loading;
  if (stored === 'plane') return planeStore.integration === undefined && planeStore.loading;
  return false;
});
watch(
  () => local.selectedWorkspaceId,
  (ws) => {
    if (!ws) return;
    void jiraStore.probe(ws);
    void linearStore.probe(ws);
    void planeStore.probe(ws);
  },
  { immediate: true },
);

// The one owner of what the switcher shows: a workspace switch or a disconnect folds back
// to the native board; a workspace whose remembered default is «Знахідки» opens on it, one
// whose default is a tracker's tab only while that integration is actually connected.
watch(
  () => [local.selectedWorkspaceId, jiraAvailable.value, linearAvailable.value, planeAvailable.value] as const,
  ([ws, jira, lin, pln]) => {
    const stored = readBoardView(ws);
    if (stored === 'findings') boardView.value = 'findings';
    else if (stored === 'jira' && jira) boardView.value = 'jira';
    else if (stored === 'linear' && lin) boardView.value = 'linear';
    else if (stored === 'plane' && pln) boardView.value = 'plane';
    else boardView.value = 'tasks';
  },
  { immediate: true },
);

// Back to the LOCAL board of whatever the rail has selected. The named route, not '/', so
// this stays the same hop the Агенти view's «Дошка команди» button makes in reverse.
function goToAgents(): void {
  void router.push({ name: 'agents' });
}

// Twelve task statuses, five columns: `thinking` and `tool` are one human state («агент
// працює»), and the five end states are all «не рухається». Twelve lanes would be twelve
// mostly-empty columns.
//
// `paused_limit` (the plan's usage limit stopped the turn, Kermanych continues it itself after the
// reset — docs/specs/2026-12-03-usage-limit-pause.md, decision 12) sits with the running work: it
// is not finished and owes nobody anything.
//
// `queued` has no lane: it is the local session's transient start status (INITIAL_STATUS)
// that is never mirrored to the cloud before it flips to `thinking` — the first status
// CloudSyncService pushes for any task is `thinking` — so a card never actually rests here.
//
// `in_review` gets a lane of its own instead of joining «Завершені»: a pushed PR is the one
// end state that is waiting on a PERSON, so a card there is a request, not a result — and a
// request filed under «Завершені» is a request nobody reads.
type Column = { key: string; labelKey: string; statuses: TaskStatus[] };
const COLUMNS: Column[] = [
  { key: 'backlog', labelKey: 'board.column.backlog', statuses: ['backlog'] },
  { key: 'running', labelKey: 'board.column.running', statuses: ['thinking', 'tool', 'paused_limit'] },
  { key: 'waiting', labelKey: 'board.column.waiting', statuses: ['waiting_input'] },
  { key: 'review', labelKey: 'board.column.review', statuses: ['in_review'] },
  { key: 'closed', labelKey: 'board.column.closed', statuses: ['done', 'merged', 'stopped', 'error', 'conflict'] },
];

// The Realtime subscription is NOT this page's any more: MainLayout owns subscribe() and
// unsubscribe(), because «Агенти» and the sidebar count read the same store and it has to
// be live on every route. What is left here is page-local — the workspace member rosters
// the cards name assignees by.
//
// `opening` is component-local and not reactive: a concurrent project load landing while
// open() is still in flight would grow the list under the watcher below and queue a second
// open() on top of the one already running, re-reading the same rosters.
let opening = false;

async function open(): Promise<void> {
  opening = true;
  try {
    // The workspace rosters, not the tasks: the store's own load() owns those.
    await loadMembers();
  } finally {
    opening = false;
  }
}

onMounted(open);

// 5 s: fast enough that «щойно відправили» feels immediate, slow enough to be a rounding
// error against the local API (one SELECT COUNT-shaped read of a table with at most a few
// rows), and it only ticks while the board is on screen.
const OUTBOX_POLL_MS = 5_000;

// ── Local push queue ──────────────────────────────────────────────────────────
// The local queue is invisible to Supabase: this browser can be perfectly online while
// THIS machine's pushes are stuck (expired token, blocked host). Only the local API knows,
// and only by polling — there is no ServerEvent for it (see cloud.controller.ts).
//
// installReconcile, not a bare setInterval: it already owns the "poll while visible, stop
// while hidden, catch up on return, detach everything on teardown" contract the board's
// task reconcile uses, so a hidden tab costs nothing and unmount leaves no timer.
const outboxPending = ref(0);
let stopOutboxPoll: (() => void) | undefined;

async function refreshOutbox(): Promise<void> {
  try {
    outboxPending.value = (await api.cloudOutbox()).pending;
  } catch {
    // Local API unreachable (Electron still booting, dev server restarting): keep the last
    // known count rather than flashing a false "all clear".
  }
}

onMounted(() => {
  void refreshOutbox();
  stopOutboxPoll = installReconcile(() => void refreshOutbox(), { intervalMs: OUTBOX_POLL_MS });
});
onUnmounted(() => {
  stopOutboxPoll?.();
  stopOutboxPoll = undefined;
});

// 0 → n only: the rosters' first read, for a page mounted before this user had any cloud
// project. The channel behind those projects is the layout's business now.
watch(
  () => cloud.projects.length,
  (count, prev) => {
    if (count && !prev && !opening) void open();
  },
);

// Cards show assignees by GitHub handle, which lives in `profiles` and reaches the UI
// through the membership join — a WORKSPACE join now, so a roster is read once per
// workspace rather than once per project.
//
// Every VISIBLE workspace, not only the scoped one. An unscoped board shows cards from
// every workspace this user belongs to, and the editor has to be able to name the
// assignee of any card it opens: reading only the scoped roster would render a card from
// another group with a raw uuid where a handle belongs. The count is the number of teams
// this user is on, each roster is read at most once, and one group's failure must not
// blank the whole board.
async function loadMembers(): Promise<void> {
  await Promise.all(
    cloud.workspaces.map(async (w) => {
      if (cloud.members[w.id]) return;
      try {
        await cloud.loadMembers(w.id);
      } catch {
        /* membership is decoration here; the cards render with raw ids instead */
        rosterFailed.value = new Set(rosterFailed.value).add(w.id);
      }
    }),
  );
}

// A workspace that arrives after mount — created from the sidebar, or first seen by a
// retried load — has no roster yet, and `loadMembers()` skips one it already holds, so this
// watcher is the only thing that can trigger that first read.
//
// Keyed on the joined IDS, not the count: `removeWorkspace` re-reads the whole RLS-scoped
// list, so deleting one group while a teammate adds you to another leaves the length
// identical and the new group's members would render as raw uuids until a reload. Same
// pattern stores/board.ts uses for the project set.
watch(() => cloud.workspaces.map((w) => w.id).join(','), () => void loadMembers());

// ── Scope and filters ─────────────────────────────────────────────────────────
// Scope comes from the sidebar: a workspace narrows to its projects, and a selected project
// carrying no workspace is local-only and scopes to nothing (lib/scope.ts explains why empty
// is the exact answer there). The store itself reads, watches and reconciles only the selected
// workspace, and nothing at all without one (docs/specs/2026-12-02-board-window-and-slip-task-
// context.md, decisions 1, 2 and 7); this narrows what it holds to the selection.
const scoped = computed(() =>
  scopedProjectIds(
    {
      ...(local.selectedWorkspaceId ? { workspaceId: local.selectedWorkspaceId } : {}),
      ...(local.selectedProjectId ? { projectId: local.selectedProjectId } : {}),
    },
    cloud.projects,
  ),
);

const projectFilter = ref('');
const assigneeFilter = ref('');

function projectName(id: string): string {
  return cloud.projects.find((p) => p.id === id)?.name ?? '—';
}

// Keyed by ID, not by name: two workspaces may legitimately hold projects with the same
// name, and the name-keyed filter this replaces then matched whichever came first.
const projectOptions = computed<KSelectOption[]>(() =>
  cloud.projects.filter((p) => scoped.value.includes(p.id)).map((p) => ({ value: p.id, label: p.name })),
);

// The roster «Виконавці» offers. With a workspace selected it is that workspace's; with
// nothing selected the board spans every workspace this user can see, so the options are
// the union of their rosters, deduped by user id because the same person is often on
// several teams. The alternative — an empty roster until a workspace is picked — would
// leave the filter showing exactly one option on the screen the board opens with.
//
// «Не призначено» leads, and it is the category that had no representation at all before:
// an unclaimed task was reachable only as a column state, never as a filter.
const assigneeOptions = computed<KSelectOption[]>(() => {
  const ws = local.selectedWorkspaceId;
  const rosters = ws
    ? [cloud.members[ws] ?? []]
    : cloud.workspaces.map((w) => cloud.members[w.id] ?? []);
  const out: KSelectOption[] = [{ value: UNASSIGNED, label: t('board.filter.unassigned') }];
  const seen = new Set<string>();
  for (const roster of rosters) {
    for (const m of roster) {
      if (seen.has(m.userId)) continue;
      seen.add(m.userId);
      out.push({ value: m.userId, label: handleOf(m) });
    }
  }
  return out;
});

const scopeHeading = computed(() => {
  const id = local.selectedWorkspaceId;
  if (!id) return t('board.heading.team');
  const name = cloud.workspaceById.get(id)?.name;
  if (name) return t('board.heading.scoped', { name });
  // Scoped, but the name has not arrived. «Дошка команди» would claim the OPPOSITE of what
  // the board is showing — one group's tasks announced as every group's — so while the list
  // is unread the heading keeps the scoped SHAPE and says «читаю…» where the name goes.
  // After a read an unresolvable id means the group is gone, and there is no name to wait
  // for any more.
  return cloud.listRead ? t('board.heading.team') : t('board.heading.reading');
});

// Which cards the columns may show at all is lib/tasks-view.boardTasks (Jira shadows and
// «Приховати з дошки»); what is left is narrowed by the operator's own scope and filters.
const visibleTasks = computed(() =>
  filterTasks(boardTasks(board.tasks), {
    scopedProjectIds: scoped.value,
    projectFilter: projectFilter.value,
    assigneeFilter: assigneeFilter.value,
  }),
);

// The cards «Проєкти» leaves out because they span several repositories, this one among them —
// the scope and the assignee filter still apply — and the way to them: the whole workspace.
const sharedCards = computed(() => {
  const project = projectFilter.value;
  if (!project) return 0;
  return filterTasks(boardTasks(board.tasks), { scopedProjectIds: scoped.value, assigneeFilter: assigneeFilter.value })
    .filter((t) => sharedWith(taskRepoIds(t), project)).length;
});
function showWorkspace(): void {
  projectFilter.value = '';
  if (local.selectedProjectId) local.selectWorkspace(local.selectedWorkspaceId);
}

const byColumn = computed<Record<string, Task[]>>(() => {
  const out: Record<string, Task[]> = {};
  for (const col of COLUMNS) out[col.key] = visibleTasks.value.filter((t) => col.statuses.includes(t.status));
  return out;
});

// Requirement 6: clicking a project in the sidebar arrives here with that project already
// in «Проєкти». A manual change afterwards is not clobbered, because only a NEW sidebar
// selection fires this — and a workspace click clears the project, which clears the
// filter, which is exactly the widening the user just asked for.
//
// `immediate: true` is what makes the ordinary path work at all. A sidebar project click
// deliberately does not navigate (Requirement 5), `<router-view>` has no `<keep-alive>`, and
// `agents` is the default route — so «pick a project, then press Дошка» MOUNTS this page
// after the selection was made, and a change-only watcher never fires for it.
watch(
  () => local.selectedProjectId,
  (id) => {
    projectFilter.value = id ?? '';
  },
  { immediate: true },
);

// A filter naming a project outside the new scope would silently empty the board. This
// covers what the watcher above cannot see: a project MOVED to another workspace, and a
// cloud list that only arrives after the click.
//
// `immediate: true`, matching the pre-select above, because the two must agree AT MOUNT.
// A LOCAL-ONLY project scopes to `[]` by design (lib/scope.ts), so `projectOptions` is
// empty while the pre-select has already written the project's uuid into `projectFilter` —
// and KSelect deliberately keeps a value it was never offered, which renders a bare
// 36-character uuid where a project name belongs. Deferring this to the first CHANGE of
// `scoped` leaves that on screen until something else moves.
//
// Gated on `listRead` because `scoped` is `[]` both when the filter is out of scope and
// when no list has been read YET — the store's own flag for that distinction. That gate is
// also what makes running at mount safe: with a warm store a local-only selection clears
// and a real cloud project survives because `scoped` contains it, while an unread list
// returns early and leaves the pre-select standing until the list lands.
// Same rule as the assignee filter below: validating against an asynchronously-loaded list
// is only sound once you know the list arrived.
watch(
  scoped,
  (ids) => {
    if (!cloud.listRead) return;
    if (projectFilter.value && !ids.includes(projectFilter.value)) projectFilter.value = '';
  },
  { immediate: true },
);

// The assignee filter is CLEARED on a workspace change rather than validated against the
// new roster: that roster loads asynchronously, so a validity check would drop a person
// who really is on the new team merely because their row had not arrived yet. Switching
// group is a deliberate act, and resetting a person filter on it is not a surprise.
// Selecting a project inside the current workspace leaves it alone, so the two filters
// still compose.
//
// UNASSIGNED is exempt, and that is not a special case but the rule read literally: it is
// a constant belonging to no roster, offered unconditionally, and filterTasks resolves it
// without consulting membership — so no roster load can invalidate it. Clearing it would
// break the composition this task exists for, since `undefined → W` is exactly what a
// project click produces on the unscoped board the app opens with.
watch(() => local.selectedWorkspaceId, () => {
  if (assigneeFilter.value !== UNASSIGNED) assigneeFilter.value = '';
});

// The read itself takes ~150 ms against a warm cloud, and a hint nobody can read is just a
// flicker in the same spot the offline banner used to blink: say «читаю» only once the wait
// is long enough to be worth explaining. An error is not transient, so it shows at once.
const SLOW_LOAD_MS = 500;
const slowLoad = useDelayedTrue(() => board.loading, SLOW_LOAD_MS);
// The columns' skeleton: no task read has answered yet for this user (reset on sign-out). A
// later reconcile read — even of an empty board — keeps what is on screen.
const tasksPhase = useLoadPhase(() => !board.loaded);

const loadHint = computed(() => {
  if (slowLoad.value) return t('board.loadHint.reading');
  if (board.loadError) return t('board.loadHint.error', { error: board.loadError });
  return '';
});

// ── Local-only projects ───────────────────────────────────────────────────────
// A LOCAL project row with no cloud project behind it. Two ways in, one way out. Either it
// was born before the team cloud existed — the `groups`→`projects` migration renamed the
// table and kept the local uuid, but nothing ever pushed those projects up — or its cloud
// row is gone (membership revoked, project deleted, a transient RLS-empty read) and the row
// survived because the api never prunes one that still owns sessions.
//
// The board still shows no CARD for these: every card and every project option comes from
// cloud.projects, so no cloud action is offered on a project this user does not belong to.
// What it offers is publishing, which is the only control in the app that turns a
// local-only project into one the team can put tasks on.
//
// Two guards, and both say the same thing: this list is only meaningful once the cloud list
// is an ANSWER. `offlineError` covers a read that failed; `listRead` covers one that has not
// come back yet, when `cloud.byId` is empty and EVERY local row — published ones included —
// looks local-only. Without them the user is offered a publish the cloud is going to refuse
// with a duplicate key, reported back as «ви не його учасник» about a project they own.
//
// The guard lives HERE, on the collection, rather than at each of its readers: the publish
// section, its «спершу потрібен воркспейс» note, `localOnlyHint` and `blankText` all form
// their belief from this array, and four copies of one condition is how two of them came to
// disagree in the first place.
const unpublished = computed(() =>
  !cloud.listRead || cloud.offlineError
    ? []
    : local.projects.filter((p) => !cloud.byId.has(p.id)),
);

// A local-only project SELECTED in the sidebar scopes the board to nothing (lib/scope.ts),
// so every column is empty and the count reads 0 — a state indistinguishable from breakage
// unless it says what it is.
//
// The unread window needs no guard here: `unpublished` is empty until the cloud list is an
// answer, so this cannot assert that a published project lives only on this machine. A hint
// that names a thing is held to a higher standard than a control that merely appears,
// because the user can act on it.
const localOnlyHint = computed(() => {
  const id = local.selectedProjectId;
  if (!id || local.selectedWorkspaceId) return '';
  const row = unpublished.value.find((p) => p.id === id);
  return row
    ? t('board.localOnly.hint', { name: row.name })
    : '';
});

// «Читаю дошку…» is about the TASK read; this is the project read, and the two finish
// independently. One key so the two surfaces that say it cannot drift.

// Why «Нова задача» is grey. `tasks.project_id` is what tasks_insert_member checks
// membership against, so with no project to hang a task on there is nothing to create —
// and that is now three different situations, only some of which the user can act on.
const newTaskHint = computed(() => {
  if (!cloud.projects.length) {
    if (cloud.offlineError) return t('board.newTaskHint.offline');
    // Unread is not empty. Saying the cloud holds no project yet — and pointing at a publish
    // section this window deliberately hides — hands the user a reason that is not the real
    // one, on a button that is grey for a reason that will pass on its own.
    if (!cloud.listRead) return t('board.readingProjects');
    return t('board.newTaskHint.noCloudProjects');
  }
  // Projects exist, but none in the current scope: the create picker offers only what the
  // board is showing, so the way out is a sidebar click, not this button.
  if (!projectOptions.value.length) {
    return localOnlyHint.value
      ? t('board.newTaskHint.localOnly')
      : t('board.newTaskHint.emptyWorkspace');
  }
  return t('board.newTaskHint.create');
});

// The same states, spelled out where the board is empty. Telling a user with two local
// projects that they are «не в жодному проєкті» is how this page dead-ended — and telling
// them so while the list is still being read is the same dead end one beat earlier, since
// the list above that this text sends them to is hidden until the read lands.
const blankText = computed(() => {
  if (cloud.offlineError) {
    return t('board.blank.offline');
  }
  if (!cloud.listRead) return t('board.readingProjects');
  if (unpublished.value.length) {
    return t('board.blank.unpublished');
  }
  return t('board.blank.noProjects');
});

const publishing = ref<string | null>(null);
const publishError = ref<string | null>(null);

// projectId → destination workspace id. `projects.workspace_id` is `not null`, so there is
// no such thing as publishing into nothing: the row's button stays disabled until this is
// picked, which is also why the destination is asked for HERE rather than guessed from the
// current scope — the board's scope is wherever the user happens to be looking, and a
// publish is permanent.
const publishInto = ref<Record<string, string>>({});
const workspaceOptions = computed<KSelectOption[]>(() =>
  cloud.workspaces.map((w) => ({ value: w.id, label: w.name })),
);

async function publishProject(project: Project): Promise<void> {
  if (publishing.value) return;
  const workspaceId = publishInto.value[project.id];
  // The button is disabled without a destination; this is the refusal for a submit that
  // arrives anyway (a stale click, a keyboard activation), so the call site can never hand
  // publish() an empty workspace.
  if (!workspaceId) {
    publishError.value = t('board.publish.selectWorkspace', { name: project.name });
    return;
  }
  publishing.value = project.id;
  publishError.value = null;
  try {
    await cloud.publish(project, workspaceId);
    // Membership is a workspace fact, so publishing into a group whose roster is already
    // loaded needs nothing new — this is the retry for a roster whose earlier read failed,
    // and the first read for a group that had no visible project until now.
    await loadMembers();
    local.notify(t('board.notify.published', { name: project.name }));
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    // A primary-key collision is the one refusal that means something specific: the cloud
    // row exists and this user simply cannot see it. Publishing again would never help.
    publishError.value = /duplicate key|already exists/i.test(raw)
      ? t('board.publish.duplicate', { name: project.name })
      : t('board.publish.failed', { name: project.name, error: raw });
  } finally {
    publishing.value = null;
  }
}

// ── Assignee ──────────────────────────────────────────────────────────────────
// Membership is a WORKSPACE fact now, so a task's roster is the roster of its project's
// workspace — resolved through the project rather than read off it. A project whose cloud
// row is not held (local-only, or a list that failed to read) has no roster, and the
// picker then renders raw ids, which is what it did before for an unloaded membership.
function membersOf(projectId: string): WorkspaceMember[] {
  const workspaceId = cloud.byId.get(projectId)?.workspaceId;
  return workspaceId ? cloud.members[workspaceId] ?? [] : [];
}

// Workspaces whose roster read failed: they render raw ids (see loadMembers), not a skeleton
// that would never resolve.
const rosterFailed = ref<Set<string>>(new Set());
function rosterPendingFor(workspaceId: string): boolean {
  return cloud.members[workspaceId] === undefined && !rosterFailed.value.has(workspaceId);
}
// The card's assignee cannot be named yet — its workspace roster has not been read: the avatar
// is a skeleton instead of a raw uuid.
function rosterPending(projectId: string): boolean {
  const workspaceId = cloud.byId.get(projectId)?.workspaceId;
  return !!workspaceId && rosterPendingFor(workspaceId);
}
// «Виконавці» filter options come from the rosters (scoped one, or all of them unscoped); the
// select spins until they are read instead of offering only «Не призначено».
const assigneeRosterPending = computed(() => {
  const ws = local.selectedWorkspaceId;
  return ws ? rosterPendingFor(ws) : cloud.workspaces.some((w) => rosterPendingFor(w.id));
});

// ── Active cards ──────────────────────────────────────────────────────────────
function isActiveTask(task: Task): boolean {
  return ACTIVE_STATUSES.includes(task.status);
}

// ── Stuck-task recovery ───────────────────────────────────────────────────────
// A task's status is written only by the machine running it and there is no heartbeat (spec
// Non-goals), so a machine that crashes leaves the card active forever — and tasks_guard()
// then refuses to reassign or delete it. Forcing 'stopped' is the way out, and tasks_guard()
// permits exactly two callers: the assignee (from any machine) and the project's owner.
// This mirrors that rule so a third member is never shown a button the cloud would refuse;
// the guard, not this predicate, is the actual gate.
function canForceStop(task: Task): boolean {
  if (!isActiveTask(task)) return false;
  return (!!auth.user && task.assigneeId === auth.user.id) || cloud.isOwner(task.projectId);
}

const forceStopTarget = ref<Task | null>(null);
const forcingStop = ref(false);

function openForceStop(task: Task): void {
  forceStopTarget.value = task;
}

// Also the modal's own update:modelValue handler, so Esc and the backdrop close it the same
// way the cancel button does.
function closeForceStop(open: boolean): void {
  if (!open) forceStopTarget.value = null;
}

async function confirmForceStop(): Promise<void> {
  const task = forceStopTarget.value;
  if (!task || forcingStop.value) return;
  forcingStop.value = true;
  try {
    // Left open on refusal: the store has already toasted why, and closing would throw the
    // user back to a card that still looks stuck with no explanation on screen.
    if (await board.forceStop(task.id)) forceStopTarget.value = null;
  } finally {
    forcingStop.value = false;
  }
}

// ── Create / edit ─────────────────────────────────────────────────────────────
// The task editor (components/tasks/TaskEditor.vue, docs/specs/2026-12-08-unified-task-form.md)
// is the app's one task form. A new card opens on whatever the board is filtered to — the
// project the user is looking at — and otherwise on the first project in scope; a card opens as
// itself, with the board's «Позначити зупиненою» for a stuck one.
const taskEditor = useTaskEditor();
function openCreate(): void {
  const first = projectFilter.value || (projectOptions.value[0]?.value ?? '');
  taskEditor.openTaskEditor({ origin: 'board', seed: { repos: first ? [first] : [] }, workspaceId: local.selectedWorkspaceId });
}
function openEdit(task: Task): void {
  taskEditor.openTaskEditor({ origin: 'board', card: task, forceStop: openForceStop });
}

// «Потрібне рішення» (docs/specs/2026-12-14-minion-needs-decision-handoff.md): a card whose
// «Посіпака» session lives on this machine and waits on a decision can be taken back from here.
// The button sends the composer's `/take` or `/deep` and opens the session in «Агенти», where
// the conversation goes on; a refusal is the toast.
function takebackSessionOf(task: Task): Session | undefined {
  return local.sessions.find((s) => s.taskId === task.id && minionTakebackAllowed(s) && sessionNeedsDecision(s));
}
const takeback = useKeyedAction(async (_key: string, s: Session, mode: TakebackMode) => {
  await local.sendMessage(s.id, takebackCommand(mode), 'prompt');
  local.revealSession(s);
  void router.push({ name: 'agents' });
});
function takebackBusy(taskId: string): TakebackMode | undefined {
  if (takeback.busyFor(`${taskId}:attended`)) return 'attended';
  if (takeback.busyFor(`${taskId}:deep`)) return 'deep';
  return undefined;
}
async function onTakeback(task: Task, mode: TakebackMode): Promise<void> {
  const s = takebackSessionOf(task);
  if (s && !takebackBusy(task.id)) await takeback.run(`${task.id}:${mode}`, s, mode);
}

// «Завантажити ще» (decision 6): the next page of the workspace; a refusal is a toast.
const loadMore = useAsyncAction(() => board.loadMore());

// «на дошці: …» in a filed finding opens its card here, as `?task=<id>` (decision 11). The card
// is read by id, the scope moves to its project when the board does not show it, and it joins
// the window when the new scope's first page did not bring it.
const route = useRoute();
const revealCard = useAsyncAction(async (id: string) => {
  const card = board.tasks.find((x) => x.id === id) ?? (await board.readTask(id));
  if (!card) {
    local.notify(t('board.notify.cardGone'), 'error');
    return;
  }
  // A card of several repositories is listed under its workspace only, with no project filter.
  const workspaceId = local.projectWorkspace[card.projectId];
  if (taskRepoIds(card).length > 1 && workspaceId) {
    if (local.selectedProjectId || local.selectedWorkspaceId !== workspaceId) local.selectWorkspace(workspaceId);
    projectFilter.value = '';
  } else if (!scoped.value.includes(card.projectId) || (projectFilter.value && projectFilter.value !== card.projectId)) {
    local.selectProject(card.projectId);
  }
  await board.settled();
  board.adopt(card);
  openEdit(board.tasks.find((x) => x.id === id) ?? card);
});
watch(
  () => route.query.task,
  (id) => {
    if (typeof id !== 'string' || !id) return;
    // Consumed: a reload or «назад» must not open it again.
    void router.replace({ query: { ...route.query, task: undefined } });
    void revealCard.run(id);
  },
  { immediate: true },
);
// A link to «Знахідки» (`?view=findings`: a feature tip, ЦУК's `navigate`) picks the tab as a click does.
watch(
  () => route.query.view,
  (view) => {
    if (view !== 'findings') return;
    void router.replace({ query: { ...route.query, view: undefined } });
    setBoardView('findings');
  },
  { immediate: true },
);
</script>

<style scoped lang="scss">
.board {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%; // the work area (MainLayout .shell__workarea), which the terminal panel shares
  min-height: 0;
  padding: var(--k-sp-3);
  background: var(--k-canvas);
}

.board__head {
  display: flex;
  align-items: flex-end;
  gap: 16px;
}

.board__title {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.board__heading {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--k-text);
}

.board__views {
  display: flex;
  gap: var(--k-sp-1);
  align-self: flex-start;
}

.board__view {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 14px;
  font-size: 11px;
  letter-spacing: 0.04em;
  color: var(--k-muted);
  background: transparent;
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-pill);
  cursor: pointer;

  &--on {
    color: var(--k-text);
    border-color: var(--k-line-strong);
    background: var(--k-surface2);
  }
}

.board__view-count {
  color: var(--k-faint);
}

.board__view-security {
  color: var(--k-danger);
}

.board__more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--k-font-mono);
  font-size: 11px;
  color: var(--k-accent);
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:disabled { opacity: 0.5; cursor: default; text-decoration: none; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

.board__count,
.board__hint,
.board__column-empty {
  font-family: var(--k-font-mono);
  font-size: 11px;
  color: var(--k-muted);
}

.board__controls {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-left: auto;
}

.board__hint {
  margin: 0;
}

// The local-only projects block. Surface2 with an accent rule on the leading edge: it is an
// action the user has to take, not one of the muted status lines above it.
.board__publish {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  background: var(--k-surface2);
  border-left: 2px solid var(--k-accent);
}

.board__publish-note {
  margin: 0;
  max-width: 780px;
  font-family: var(--k-font-ui);
  font-size: 12px;
  line-height: 1.6;
  color: var(--k-muted);
}

.board__publish-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.board__publish-name {
  font-family: var(--k-font-ui);
  font-size: 13px;
  font-weight: 800;
  color: var(--k-text);
}

// The path is the disambiguator when two local rows share a name, so it must not be the
// thing that pushes the button off the row: it shrinks first and ellipsises.
.board__publish-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--k-font-mono);
  font-size: 11px;
  color: var(--k-muted);
}

.board__columns {
  display: grid;
  grid-template-columns: repeat(5, minmax(220px, 1fr));
  grid-auto-rows: 1fr;
  gap: var(--k-sp-4);
  flex: 1;
  min-height: 0;
  overflow-x: auto;
}


.board__column-empty {
  padding: var(--k-sp-3);
}

// Stands in for a KKanbanColumn while the tasks (or the board view) are not read yet.
.board__skeleton-col {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  min-width: 0;
  padding: var(--k-sp-2);
}

.board__skeleton-label {
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.board__blank {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex: 1;
}

.board__blank-eyebrow {
  font-family: var(--k-font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--k-muted);
}

.board__blank-text {
  margin: 0;
  max-width: 420px;
  text-align: center;
  font-family: var(--k-font-ui);
  font-size: 13px;
  line-height: 1.6;
  color: var(--k-muted);
}

.board__error {
  margin: 0;
  font-family: var(--k-font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-accent);
}

.board__force {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.board__force-note {
  margin: 0;
  font-size: 13px;
  color: var(--k-text);
}

// The «what this does NOT do» half. Accented and set apart, because a user who skims past
// it walks away believing a session on another machine is dead when it may be running fine.
.board__force-warn {
  margin: 0;
  padding: 8px 10px;
  font-size: 12px;
  background: var(--k-surface2);
  color: var(--k-accent);
}

.board__alerts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}

.board__alert {
  margin: 0;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  background: var(--k-surface2);
}

.board__alert--offline {
  color: var(--k-muted);
}

.board__alert--outbox {
  color: var(--k-accent);
}
</style>
