<template>
  <main class="board">
    <!-- VIEW SWITCHER — always there: «Задачі» is the native five-column board, untouched;
         «Знахідки» is the project-wide findings inbox of the scope (docs/specs/2026-12-08-findings-
         inbox.md), any scope included; «Jira»/«Linear»/«Plane» reproduce each mirrored board's own
         columns and appear when the scoped workspace mirrors that tracker — several may at once. -->
    <div class="board__views" role="tablist">
      <button
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'tasks' }"
        role="tab"
        :aria-selected="boardView === 'tasks'"
        @click="setBoardView('tasks')"
      >{{ t('board.viewSwitch.tasks') }}</button>
      <!-- The count is the scope's open findings as its sessions report them: live, no request. -->
      <button
        class="board__view mono"
        :class="{ 'board__view--on': boardView === 'findings' }"
        role="tab"
        :aria-selected="boardView === 'findings'"
        @click="setBoardView('findings')"
      >{{ t('board.viewSwitch.findings') }}<span v-if="openFindings.total > 0" class="board__view-count">{{
        openFindings.total
      }}</span></button>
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
    </div>

    <FindingsInbox v-if="boardView === 'findings'" />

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
          :auto-run="task.autoRun"
          :needs-decision="cardDecisionReason(t, task)"
          :not-needed="cardNotNeededReason(t, task)"
          @click="openEdit(task)"
        />

        <p v-if="!byColumn[col.key]?.length" class="board__column-empty mono">—</p>
      </KKanbanColumn>
    </div>

    <div v-else-if="!cloud.projects.length" class="board__blank">
      <div class="board__blank-eyebrow mono">{{ t('board.blank.eyebrow') }}</div>
      <p class="board__blank-text">{{ blankText }}</p>
    </div>
    </template>

    <!-- CREATE / EDIT TASK — same launch vocabulary as the local launcher -->
    <KModal
      v-model="editorOpen"
      :title="editingId ? t('board.editor.editTitle') : t('board.editor.createTitle')"
      width="720px"
      :persistent="editorBusy"
    >
      <template #head-meta>
        <span class="board__esc mono">{{ t('board.editor.esc') }}</span>
      </template>

      <div class="board__form">
        <!-- «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 3): the projects of
             one workspace this task works in — one is an ordinary task, several make one agent
             work in all of them. The same multi-select «Релізи» picks projects with. A card that
             has started keeps its set: its session owns the repositories from then on. -->
        <div>
          <KSelect
            multiple
            :values="draftRepos"
            :label="t('repos.label')"
            :options="editorRepoOptions"
            :summary="editorReposSummary"
            :disabled="!!editorReposLocked"
            @update:values="onEditorRepos"
          />
          <p class="board__field-note mono">{{ editorReposLocked ?? (draftRepos.length > 1 ? t('repos.hintMulti') : t('repos.hint')) }}</p>
          <!-- «Джерело»: the document the card was filed from with «Задача →» (decision 14). -->
          <p v-if="editingTask?.source" class="board__field-note mono">{{ t('board.editor.source', { source: taskSourceLabel(editingTask.source, projectName) }) }}</p>
        </div>
        <KField v-model="draftTitle" :label="t('board.editor.title')" :placeholder="t('board.editor.titlePlaceholder')" />
        <!-- Хелпери, the same panel as the chat composer's: `/` on an empty description or the
             «/ Хелпери» button below prepends a helper, and the launch expands it. Файли (`@` at
             a word start or «@ Файл») name a file of the project's local checkout as `@path`. -->
        <div class="board__desc">
          <KHelperPicker :open="helperOpen" placement="below" @select="onDraftHelper" @close="closeDraftHelper" />
          <KFilePicker
            :open="draftMention.open.value"
            :source="draftFiles"
            placement="below"
            @select="draftMention.select"
            @close="draftMention.close"
          />
          <KField
            ref="descriptionField"
            v-model="draftDescription"
            :label="t('board.editor.description')"
            :placeholder="t('board.editor.descriptionPlaceholder')"
            multiline
            :rows="6"
            @keydown="onDescriptionKeydown"
            @paste="editingId ? undefined : onDraftPaste($event)"
            @drop.prevent="editingId ? undefined : onDraftDrop($event)"
            @dragover.prevent
          />
        </div>
        <!-- Диктування (docs/specs/2026-11-03-voice-dictation.md): ⌥D in the description does the same. -->
        <KDictation
          :state="draftDictation.state.value"
          :caption="draftDictation.caption.value"
          :level="draftDictation.level.value"
          @toggle="draftDictation.toggle"
        />
        <div class="board__attach">
          <button
            type="button"
            class="board__attach-btn mono"
            v-tip="t('board.editor.helpersTip')"
            @click="helperOpen = !helperOpen"
          >{{ t('board.editor.helpers') }}</button>
          <button
            type="button"
            class="board__attach-btn mono"
            v-tip="draftFiles ? t('board.editor.filesTip') : draftRepos.length > 1 ? t('repos.filesMulti') : t('board.editor.filesUnbound')"
            :disabled="!draftFiles"
            @click="draftMention.toggle"
          >{{ t('board.editor.files') }}</button>
          <template v-if="!editingId">
            <button type="button" class="board__attach-btn mono" @click="draftFileInput?.click()">
              {{ t('board.editor.image') }}
            </button>
            <input
              ref="draftFileInput"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              class="board__file"
              @change="onDraftFilePick"
            />
            <span class="board__attach-note mono">{{ t('board.editor.dragHint') }}</span>
          </template>
        </div>
        <KAttachStrip v-if="!editingId && draftImages.length" :images="draftImages" @remove="removeDraftImage" />
        <p v-if="!editingId && draftImageError" class="board__error" role="alert">{{ draftImageError }}</p>
        <div class="board__form-row">
          <!-- `searchable` on the model picker only: same ~26-row catalog as the local
               launcher's, and the same reason typing beats scrolling it. -->
          <KSelect
            v-model="draftModel"
            :label="t('board.editor.model')"
            :options="modelPickOptions"
            :placeholder="t('board.editor.default')"
            searchable
          />
          <KSelect v-model="draftEffort" :label="t('board.editor.effort')" :options="effortPickOptions" :placeholder="t('board.editor.default')" />
          <KSelect v-model="draftPrefix" :label="t('board.editor.prefix')" :options="PREFIX_OPTIONS" placeholder="feature" />
        </div>
        <!-- «Базова гілка» is one repository's: several fork each from its own default branch. -->
        <KField v-if="draftRepos.length < 2" v-model="draftBranch" :label="t('board.editor.branch')" :placeholder="t('board.editor.branchPlaceholder')" />
        <!-- «Оцінка, год» (docs/specs/2026-11-09-task-estimate.md): optional; a refused value is
             said under the field and stops the save (submitEditor). -->
        <KField v-model="draftEstimate" :label="t('board.editor.estimate')" :placeholder="t('board.editor.estimatePlaceholder')" />
        <p v-if="estimateInvalid" class="board__error" role="alert">{{ t('agents.launcher.estimateInvalid') }}</p>
        <!-- «Дозволити автовиконання». Only the author switches it on (tasks_guard() refuses
             anyone else), so for a colleague's card the box is locked while it is off — and stays
             clickable while on, because anyone may switch it off. This form does not show «Глибокий
             аналіз», so a deep-analysis card keeps the box off rather than losing its mode unseen. -->
        <div class="board__check">
          <KCheckbox
            :model-value="draftAutoRun"
            :label="t('minion.autoRun.label')"
            :disabled="!!autoRunLockReason"
            @update:model-value="draftAutoRun = $event"
          />
          <p class="board__check-desc">{{ autoRunLockReason ?? t('minion.autoRun.caption') }}</p>
        </div>
        <!-- The label is hoisted OUT of KSelect so the avatar can be centred on the
             control itself: inside the component the label and the input are one column,
             and centring the face on that column parks it in the gap between them. -->
        <div v-if="editingTask" class="board__assign">
          <span class="board__assign-label">{{ t('board.editor.assignee') }}</span>
          <div class="board__assign-row">
            <KAvatar
              :name="editingAssignee?.name ?? t('board.editor.unassignedName')"
              :avatar-url="editingAssignee?.avatarUrl"
              :empty="!editingAssignee"
              :size="26"
            />
            <KSelect
              :model-value="editingTask.assigneeId ?? ''"
              :options="editorAssigneeOptions"
              :placeholder="t('board.editor.unassigned')"
              :disabled="isActiveTask(editingTask) || !canAssign(editingTask)"
              @update:model-value="(id: string) => onAssign(editingTask!, id)"
            />
          </div>
        </div>
        <!-- Creating: nobody holds the card yet, so tasks_guard has nobody to protect it
             from — any member may name any member, and «не призначено» stays the default. -->
        <div v-else-if="!editingId" class="board__assign">
          <KSelect
            v-model="draftAssignee"
            :label="t('board.editor.assignee')"
            :options="editorAssigneeOptions"
            :placeholder="t('board.editor.unassigned')"
          />
        </div>
        <!-- QA checklist: the pull-request agent generated it, a human ticks it off here. The
             checkbox is the ONLY edit and it persists immediately (not on Save) — a tester's
             tick is a fact about the card, not a draft. Shown only once a «Створити ПР» run
             produced one. -->
        <div v-if="editingTask?.qaChecklist?.items.length" class="board__qa">
          <div class="board__qa-head">
            <span class="board__qa-title">{{ t('board.editor.qaTitle') }}</span>
            <span class="board__qa-count mono">{{ qaDone }}/{{ editingTask.qaChecklist.items.length }}</span>
          </div>
          <p class="board__qa-hint">{{ t('board.editor.qaHint') }}</p>
          <ul class="board__qa-list">
            <li v-for="item in editingTask.qaChecklist.items" :key="item.id" class="board__qa-item">
              <KCheckbox
                :model-value="item.checked"
                :label="item.text"
                @update:model-value="(v: boolean) => board.setQaItemChecked(editingTask!.id, item.id, v)"
              />
              <QaVerdict v-if="item.agent" :verdict="item.agent" />
            </li>
          </ul>
        </div>
        <p v-if="editingTask && isStale(editingTask)" class="board__stale-note mono" role="alert">
          {{ t('board.editor.staleNote') }}
        </p>
        <p v-if="editorError" class="board__error" role="alert">{{ editorError }}</p>
      </div>

      <template #controls>
        <KBtn v-if="editingTask" variant="ghost" :disabled="editorBusy" @click="onDelete(editingTask)">{{ t('board.editor.delete') }}</KBtn>
        <KBtn
          v-if="editingTask && canForceStop(editingTask)"
          variant="ghost"
          :disabled="editorBusy"
          @click="editorOpen = false; openForceStop(editingTask)"
        >{{ t('board.forceStop.mark') }}</KBtn>
        <KBtn variant="ghost" :disabled="editorBusy" @click="editorOpen = false">{{ t('board.action.cancel') }}</KBtn>
        <KBtn
          v-if="editingTask"
          variant="secondary"
          :loading="launching === editingTask.id"
          :disabled="launching !== null || submitting || isActiveTask(editingTask) || !canRun(editingTask)"
          :title="launchHint(editingTask)"
          @click="launchFromEditor(editingTask)"
        >{{ t('board.editor.launch') }}</KBtn>
        <KBtn variant="primary" :loading="submitting" :disabled="!canSubmit || submitting || launching !== null" @click="submitEditor">{{ editingId ? t('board.editor.save') : t('board.editor.create') }}</KBtn>
      </template>
    </KModal>

    <!-- LOCAL BINDING: a cloud task only runs where its repo actually lives -->
    <KModal v-model="bindingOpen" :title="t('board.binding.title')" :persistent="binding">
      <div class="board__bind">
        <p class="board__bind-note">
          {{ t('board.binding.note', { title: pendingLaunch?.title ?? '', project: bindingProjectId ? projectName(bindingProjectId) : '' }) }}
        </p>
        <KField v-model="bindingPath" :label="t('board.binding.pathLabel')" placeholder="/Users/me/code/project" />
        <KBtn variant="secondary" :disabled="binding" @click="pickerOpen = true">{{ t('board.binding.pick') }}</KBtn>
        <p v-if="bindingError" class="board__bind-error" role="alert">{{ bindingError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="binding" @click="bindingOpen = false">{{ t('board.action.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="binding" :disabled="!bindingPath.trim() || binding" @click="confirmBinding">
          {{ t('board.binding.confirm') }}
        </KBtn>
      </template>
    </KModal>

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
    <KDirPicker v-model="pickerOpen" :start="bindingPath" @select="bindingPath = $event" />
  </main>
</template>

<script setup lang="ts">
// The shared cloud board (design deviation D6): a NEW page with status columns, kept apart
// from AgentsPage's LOCAL session table. Cards are cloud tasks; execution still happens
// on the assignee's own machine, which is why «Запустити» needs a local binding.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../lib/confirm';
import { BRANCH_PREFIXES, prependHelper, type Project, type ThinkingLevel } from '@kermanych/core';
import type { Task, TaskStatus, WorkspaceMember } from '@kermanych/cloud';
import { SELF_DRIVING_TASK_STATUSES } from '@kermanych/cloud';
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useProjects } from 'stores/projects';
import { useOrchestrator } from 'stores/orchestrator';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';
import KModal from 'components/kit/KModal.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import QaVerdict from 'components/agents/QaVerdict.vue';
import KKanbanCard from 'components/kit/KKanbanCard.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import { useLoadPhase } from '../composables/useLoadPhase';
import { useAsyncAction } from '../composables/useAsyncAction';
import KKanbanColumn from 'components/kit/KKanbanColumn.vue';
import KAvatar from 'components/kit/KAvatar.vue';
import KAttachStrip from 'components/kit/KAttachStrip.vue';
import KHelperPicker from 'components/kit/KHelperPicker.vue';
import KFilePicker from 'components/kit/KFilePicker.vue';
import KDictation from 'components/kit/KDictation.vue';
import KDirPicker from 'components/kit/KDirPicker.vue';
import { useNow } from '../composables/useNow';
import { useDelayedTrue } from '../composables/useDelayedTrue';
import { useImageAttach } from '../composables/useImageAttach';
import { useFileMention } from '../composables/useFileMention';
import { useDictationField } from '../composables/useDictationField';
import { useTaskDetails } from '../composables/useTaskDetails';
import { imageToFile } from '../lib/images';
import { relativeTime, renderTime } from '../lib/time';
import { EFFORT_OPTIONS } from '../lib/effort';
import { modelOptions, effortOptions } from '../lib/models';
import { handleOf, resolveAssignee } from '../lib/members';
import { api } from '../lib/api';
import { installReconcile } from '../lib/reconcile';
import { UNASSIGNED, filterTasks, scopedProjectIds } from '../lib/scope';
import { ASSIGNMENT_REFUSALS } from '../lib/cloud-errors';
import {
  autoRunSwitchLocked,
  boardTasks,
  canAssignTask,
  canRunTask,
  cardModesFromCard,
  estimateMinutesFromText,
  estimateTextFromMinutes,
} from '../lib/tasks-view';
import { cardDecisionReason, cardNotNeededReason } from '../lib/minion';
import { defaultLaunchMode, nativeRuntimeFor } from '../lib/native-session';
import { newTaskDraftKey, taskDraftKey, useDraft } from '../lib/drafts';
import { repoNames, repoOptions, sharedWith, taskRepoIds } from '../lib/task-repos';
import { taskSourceLabel } from '../lib/doc-task';
import JiraBoardView from 'components/jira/JiraBoardView.vue';
import LinearBoardView from 'components/linear/LinearBoardView.vue';
import PlaneBoardView from 'components/plane/PlaneBoardView.vue';
import FindingsInbox from 'components/findings/FindingsInbox.vue';
import { useFindingsScope } from '../composables/useFindingsScope';
import { useJira } from 'stores/jira';
import { useLinear } from 'stores/linear';
import { usePlane } from 'stores/plane';
import { useOnboarding } from 'stores/onboarding';

const auth = useAuth();
const board = useBoard();
const cloud = useProjects();
const local = useOrchestrator();
const onb = useOnboarding();
const now = useNow();
const router = useRouter();
const { t } = useI18n();
const jiraStore = useJira();
const linearStore = useLinear();
const planeStore = usePlane();

// ── the view switcher: «Задачі», «Знахідки», Jira / Linear / Plane ───────────
// «Задачі» and «Знахідки» are always there. The trackers are probed per scoped workspace; no
// integration (or no workspace scope at all — «Дошка команди» across groups has no single board
// to show) means no tracker tab. Jira, Linear and Plane are independent: a workspace may mirror
// any of them, or several.
//
// The chosen tab IS the default: picking a tab persists per workspace (the kermanych.agents.tab
// idiom; «nothing selected» is a slot of its own), so the next visit opens on it — falling back
// to the native board whenever that integration is gone. A workspace with nothing remembered
// opens on «Задачі».
type BoardViewKind = 'tasks' | 'findings' | 'jira' | 'linear' | 'plane';
const boardView = ref<BoardViewKind>('tasks');
const jiraAvailable = computed(() => !!local.selectedWorkspaceId && !!jiraStore.integration);
const linearAvailable = computed(() => !!local.selectedWorkspaceId && !!linearStore.integration);
const planeAvailable = computed(() => !!local.selectedWorkspaceId && !!planeStore.integration);
// The «Знахідки» tab's count: the same scope the inbox lists (composables/useFindingsScope.ts).
const { open: openFindings } = useFindingsScope();

const viewKey = (ws: string | undefined) => `kermanych.board-view.${ws ?? '-'}`;

function setBoardView(v: BoardViewKind): void {
  boardView.value = v;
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

// ── Staleness ─────────────────────────────────────────────────────────────────
// Stale = the card claims to be working, but nothing has moved for a while. The age of
// `updated_at` is the signal — tasks_guard() overwrites it with now() on every push, so that
// age measures time since the executing machine last PUSHED, which is exactly the thing that
// goes quiet. A live machine re-pushes a self-driving status every TASK_STATUS_KEEPALIVE_MS
// (45 s, CloudSyncService), so STALE_MS must stay well above that.
//
// Only self-driving statuses qualify. `waiting_input` is excluded on purpose: a task
// blocked on its owner's answer is legitimately idle for hours — that is not staleness,
// that is the design (model B1). `backlog` and the five end states are not moving by
// definition, so age says nothing about them either.
const STALE_MS = 90_000;

function isStale(task: Task): boolean {
  return SELF_DRIVING_TASK_STATUSES.includes(task.status) && now.value - new Date(task.updatedAt).getTime() > STALE_MS;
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

function onAssign(task: Task, userId: string): void {
  // Id-keyed like both filters. '' is KSelect's placeholder, i.e. «не призначено».
  const next = userId || null;
  if (next === (task.assigneeId ?? null)) return;
  void board.assignTask(task.id, next);
}

// ── Launch ────────────────────────────────────────────────────────────────────
function isActiveTask(task: Task): boolean {
  return ACTIVE_STATUSES.includes(task.status);
}

// A cloud task runs where its repo actually lives, so a launch needs THIS machine's
// binding: the LOCAL project row's localRepoPath ('' when unbound).
function isBound(task: Task): boolean {
  return !!local.projects.find((p) => p.id === task.projectId)?.localRepoPath;
}

// Whether THIS machine is the one running the card. `taskId` is set on every session
// launched from the board, so its absence means the active status was pushed by someone
// else's machine — or by a machine that is no longer pushing anything at all.
function hasLocalSession(task: Task): boolean {
  return local.sessions.some((s) => s.taskId === task.id);
}

// The API refuses `task assigned to someone else` and tasks_guard refuses the reassignment;
// showing that BEFORE the click is the difference between a rule and a surprise. Both are
// mirrors of a server-side rule (lib/tasks-view.ts) — never the rule itself.
function canRun(task: Task): boolean {
  return !!auth.user && canRunTask(task, auth.user.id);
}

function canAssign(task: Task): boolean {
  return !!auth.user && canAssignTask(task, auth.user.id, cloud.isOwner(task.projectId));
}

// The old text told everyone with a disabled button to «зупини сесію», which on any machine
// but the executing one names a session that does not exist there — leaving the user hunting
// for a stop button they cannot have. Say where the work actually is instead, and point at
// the recovery control when there is one.
function launchHint(task: Task): string {
  if (!isActiveTask(task)) {
    // Ordered before the binding hint because a card held by someone else cannot be run
    // from here at all — pointing at the folder picker would be a dead end. An ACTIVE card
    // keeps the branches below instead: «де воно виконується» is the more useful answer
    // there, and it is the only place the force-stop pointer lives.
    if (!canRun(task)) return t('board.launchHint.assignedOther');
    return isBound(task)
      ? t('board.launchHint.runLocal')
      : t('board.launchHint.notBound');
  }
  if (hasLocalSession(task)) {
    return t('board.launchHint.alreadyRunningLocal');
  }
  return canForceStop(task)
    ? t('board.launchHint.maybeOtherMachine')
    : t('board.launchHint.runningRemote');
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

const launching = ref<string | null>(null);
const bindingOpen = ref(false);
const bindingProjectId = ref<string | null>(null);
const bindingPath = ref('');
const bindingError = ref<string | null>(null);
const binding = ref(false);
const pickerOpen = ref(false);
const pendingLaunch = ref<Task | null>(null);

// Every refusal `POST /sessions/from-task` can produce, phrased for the person who pressed
// the button. `project not bound` is deliberately absent: it is not a toast, it opens the
// picker — a dead end would leave the user with no way to fix it from here.
const launchErrors = computed<Record<string, string>>(() => ({
  'task not found': t('board.launchError.notFound'),
  // tasks_guard's own two sentences, shared with every other surface that renders a refused
  // assignment so the wording cannot drift between them.
  ...Object.fromEntries(Object.entries(ASSIGNMENT_REFUSALS).map(([raw, key]) => [raw, t(key)])),
  'task already claimed': t('board.launchError.claimed'),
  'task is already running': t('board.launchError.running'),
  'not signed in': t('board.launchError.notSignedIn'),
}));

// The board is a shared surface, so this is a pre-check for UX only: the API re-checks the
// binding and the RLS-backed assignee rule regardless of what the button allowed.
//
// The editor stays open (persistent, «Запустити» spinning) until the session exists — closing
// it first left a seconds-long gap where nothing on screen said a launch was under way — and
// a refusal is shown inside it. An unbound project hands over to the binding modal instead.
async function launchFromEditor(task: Task): Promise<void> {
  if (launching.value) return;
  editorError.value = null;
  if (!isBound(task)) {
    editorOpen.value = false;
    openBinding(task);
    return;
  }
  const outcome = await runLaunch(task, (msg) => (editorError.value = msg));
  if (outcome === 'unbound') editorOpen.value = false;
}

type LaunchOutcome = 'started' | 'unbound' | 'failed';

// Starts the session and, once it exists, closes whichever modal asked and goes to the
// Агенти board. `report` puts a refusal where the operator is looking (the open modal).
// The mode is the provider's default; a card that continues a «Синергія» prototype is always «Керманич».
async function runLaunch(task: Task, report: (message: string) => void): Promise<LaunchOutcome> {
  launching.value = task.id;
  try {
    const native = nativeRuntimeFor(defaultLaunchMode(auth.provider, { synergy: !!task.synergyBranch }));
    const session = await api.createSessionFromTask(task.id, undefined, native);
    editorOpen.value = false;
    bindingOpen.value = false;
    local.notify(t('board.notify.sessionStarted', { name: session.name }), 'info');
    // The local session lives on the Агенти board, so go where the work is.
    await router.push('/');
    return 'started';
  } catch (e) {
    // `fetch` itself rejects with a TypeError; every refusal from the api arrives as a
    // plain Error carrying the server's message. That is what separates "the local
    // Kermanych is not answering" from "it answered no".
    if (e instanceof TypeError) {
      report(t('board.notify.localUnreachable'));
      return 'failed';
    }
    const message = e instanceof Error ? e.message : String(e);
    if (message === 'project not bound') {
      // Raced with someone unbinding, or the row vanished — offer the picker instead of a toast.
      openBinding(task);
      return 'unbound';
    }
    report(launchErrors.value[message] ?? t('board.launchError.generic', { error: message }));
    return 'failed';
  } finally {
    launching.value = null;
  }
}

// A project with no folder here gets the project wizard in «Підключити» mode (it can clone
// too), and the launch continues once it is done; the wizard is closed by then, so a refused
// launch is a toast. A row that still names a folder (the api raced an unbind) keeps the
// plain path modal.
function openBinding(task: Task): void {
  const path = local.projects.find((p) => p.id === task.projectId)?.localRepoPath ?? '';
  if (!path) {
    onb.openWizard({
      mode: 'connect',
      projectId: task.projectId,
      doneLabel: t('board.binding.launchAfter', { title: task.title }),
      onDone: () => void runLaunch(task, (msg) => local.notify(msg, 'error')),
    });
    return;
  }
  pendingLaunch.value = task;
  bindingProjectId.value = task.projectId;
  bindingPath.value = path;
  bindingError.value = null;
  bindingOpen.value = true;
}

// The binding modal stays open (persistent, primary spinning) through the bind AND the launch
// that follows it; it closes when the session exists, and either refusal is shown inside it.
async function confirmBinding(): Promise<void> {
  const projectId = bindingProjectId.value;
  const task = pendingLaunch.value;
  if (binding.value) return;
  if (!projectId || !task) return;
  bindingError.value = null;
  binding.value = true;
  try {
    await api.setProjectBinding(projectId, bindingPath.value.trim());
    await runLaunch(task, (msg) => (bindingError.value = msg));
  } catch (e) {
    // Same split as `runLaunch`: a dropped connection is a `TypeError` whose message is the
    // browser's own English text, which has no business inside this modal. Everything else
    // is the api's refusal and is shown as it came.
    if (e instanceof TypeError) {
      bindingError.value = t('board.notify.localUnreachable');
      return;
    }
    bindingError.value = e instanceof Error ? e.message : String(e);
  } finally {
    binding.value = false;
  }
}

// ── Create / edit ─────────────────────────────────────────────────────────────
// Same launch vocabulary as the local launcher (AgentsPage.vue:658-661), so a task born
// on the board and an agent started by hand offer identical choices.
const modelPickOptions = computed(() => modelOptions(local.models));
// The effort ladder narrows to the chosen model's own (empty for a non-reasoning model);
// «за замовчуванням» or an unknown alias keeps the full ladder. Labels stay ours (lib/effort).
const effortPickOptions = computed(() => {
  const allowed = effortOptions(local.models, draftModel.value || undefined);
  return EFFORT_OPTIONS.filter((o) => allowed.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) }));
});
// Core's prefixes, less `synergy`: only a Синергія launch takes it (docs/specs/2026-11-06-synergy.md).
const PREFIX_OPTIONS = BRANCH_PREFIXES.filter((p) => p !== 'synergy');

const editorOpen = ref(false);
const editingId = ref<string | null>(null);
const editorError = ref<string | null>(null);
const submitting = ref(false);
// A save or a launch from the editor is in flight: the modal is persistent and its other
// controls are down until it answers.
const editorBusy = computed(() => submitting.value || launching.value !== null);
const editingTask = computed(() =>
  editingId.value ? board.tasks.find((t) => t.id === editingId.value) : undefined,
);
// The list carries no QA checklist; the open editor holds its card so the store reads it.
useTaskDetails(() => (editorOpen.value ? (editingId.value ?? undefined) : undefined));
// How many QA items are ticked, for the «n/total» counter beside the checklist heading.
const qaDone = computed(() => editingTask.value?.qaChecklist?.items.filter((i) => i.checked).length ?? 0);

// The same face the card shows, beside the picker that changes it: a re-assign is confirmed
// by the picture changing, without closing the modal.
const editingAssignee = computed(() => {
  const task = editingTask.value;
  return task ? resolveAssignee(task.assigneeId, membersOf(task.projectId)) : null;
});

// «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1 and 3): the projects the
// card in the editor works in, in the order they were picked. `draftProject` — the first — is the
// project the card's row is filed under: its roster, its defaults and its draft slot.
const draftRepos = ref<string[]>([]);
const draftProject = computed(() => draftRepos.value[0] ?? '');
// The rows the field offers (lib/task-repos.ts): the projects of the picked ones' workspace —
// every project of it, not only the one the board is scoped to, which is how a second repository
// gets picked — and, nothing picked yet, of the scope's.
const editorRepoOptions = computed(() =>
  repoOptions({
    projects: cloud.projects,
    picked: draftRepos.value,
    workspaceId: local.selectedWorkspaceId,
    nameOf: projectName,
    bound: (id) => local.projects.some((p) => p.id === id && !!p.localRepoPath),
    t,
  }),
);
const editorReposSummary = computed(() => (draftRepos.value.length ? repoNames(draftRepos.value, projectName) : t('repos.pickOne')));
// The repositories of a card that has started are its session's (decision 8).
const editorReposLocked = computed(() => (editingTask.value && editingTask.value.status !== 'backlog' ? t('repos.started') : undefined));
function onEditorRepos(next: string[]): void {
  // A task works in at least one repository: the last one is not unpicked, it is replaced.
  if (next.length) draftRepos.value = next;
  else local.notify(t('repos.min'), 'info');
}
const draftTitle = ref('');
const draftDescription = ref('');
// The title and description are kept as a draft (lib/drafts.ts): a new card's under the project
// the form opened on — the slot the Агенти launcher's «Нова задача» shares — an edited card's
// under the card. A project re-picked mid-form does not move it: the text is the same either way.
const editorDraft = useDraft({ title: draftTitle, description: draftDescription });
const draftModel = ref('');
const draftEffort = ref<ThinkingLevel | ''>('');
const draftPrefix = ref('');
const draftBranch = ref('');
// «Оцінка, год» as typed; lib/tasks-view turns it into minutes.
const draftEstimate = ref('');
const estimateInvalid = computed(() => estimateMinutesFromText(draftEstimate.value) === 'invalid');
// Creation only: while editing, the select writes through onAssign and the card itself is
// the value. '' is «не призначено».
const draftAssignee = ref('');
// «Дозволити автовиконання», sent on both create and save.
const draftAutoRun = ref(false);
// Why the box cannot be switched on, or undefined when it can: a colleague's card (only its
// author may allow it), or a «Глибокий аналіз» or «Маркетолог» card (those agents interview,
// nobody is there).
const autoRunLockReason = computed(() => {
  if (autoRunSwitchLocked(draftAutoRun.value, editingTask.value, auth.user?.id ?? '')) return t('minion.autoRun.authorOnly');
  if (!draftAutoRun.value && editingTask.value?.deepAnalysis) return t('minion.autoRun.notWithDeep');
  if (!draftAutoRun.value && editingTask.value?.marketer) return t('minion.autoRun.notWithMarketer');
  return undefined;
});
// The switch as the form opened on a card.
let openedAutoRun = false;

// Images attached at task creation (paste ⌘V, drag-drop, or the ⛶ file-pick). Create only:
// `board.createTask` uploads them to the task-images bucket and writes their paths onto the
// new row. Editing has no store path to change a card's images, so the strip is hidden then.
const {
  images: draftImages,
  error: draftImageError,
  onPaste: onDraftPaste,
  onDrop: onDraftDrop,
  remove: removeDraftImage,
  clear: clearDraftImages,
  addFiles: addDraftFiles,
} = useImageAttach();
const draftFileInput = ref<HTMLInputElement | null>(null);
function onDraftFilePick(e: Event): void {
  const input = e.target as HTMLInputElement;
  if (input.files) void addDraftFiles(input.files);
  input.value = '';
}

// Хелпери in the description: `/` on an EMPTY description opens the picker instead of typing
// the slash, exactly as in KComposer — mid-text a slash is a path. A pick lands at the front of
// the description (prependHelper says why), which is the text the launch expands.
const descriptionField = ref<InstanceType<typeof KField> | null>(null);
const helperOpen = ref(false);
// An editor reopened on a panel left open would hide the description it opens for.
watch(editorOpen, (open) => {
  if (!open) {
    helperOpen.value = false;
    draftMention.open.value = false;
    draftDictation.cancel();
  }
});
function closeDraftHelper(): void {
  helperOpen.value = false;
  descriptionField.value?.focus();
}
function onDraftHelper(name: string): void {
  draftDescription.value = prependHelper(draftDescription.value, name);
}
function onDescriptionKeydown(e: KeyboardEvent): void {
  draftDictation.onKeydown(e);
  if (e.defaultPrevented) return;
  if (e.key === '/' && draftDescription.value === '') {
    e.preventDefault();
    helperOpen.value = true;
    return;
  }
  draftMention.onKeydown(e);
}

// Файли: the card's project as checked out on THIS machine — the tree its session will run
// in. A project not bound here has nothing to read, so the button stays inert; so does a card
// of several repositories, whose session starts in a folder above them.
const draftFiles = computed(() =>
  draftRepos.value.length === 1 && local.projects.some((p) => p.id === draftProject.value && p.localRepoPath)
    ? { kind: 'project' as const, id: draftProject.value }
    : null,
);
const draftMention = useFileMention({
  el: () => descriptionField.value?.el(),
  value: () => draftDescription.value,
  set: (v) => (draftDescription.value = v),
  enabled: () => !!draftFiles.value,
});
// Диктування: the description is said rather than typed; phrases land at the caret.
const draftDictation = useDictationField({ el: () => descriptionField.value?.el(), value: draftDescription });

// The editor's assignee picker reads the roster of the picker's OWN project, which is not
// necessarily the scoped one: an unscoped board shows cards from every workspace, and
// «Виконавець» must name the person who actually holds the card. `draftProject` is the key
// for both modes — it is the edited card's (immutable) project while editing, and the
// project the create dialog is currently pointed at otherwise.
const editorAssigneeOptions = computed<KSelectOption[]>(() =>
  membersOf(draftProject.value).map((m) => ({ value: m.userId, label: handleOf(m) })),
);

// A task always needs a title; a NEW one also needs a project, because `project_id` is what
// the tasks INSERT policy checks membership against. `draftProject` holds an ID now, so it
// is checked against the cloud list rather than merely being non-empty: a stale id must not
// reach the insert.
const canSubmit = computed(
  () => !!draftTitle.value.trim() && (!!editingId.value || cloud.byId.has(draftProject.value)),
);

function openCreate(): void {
  editingId.value = null;
  editorError.value = null;
  // Default to whatever the board is already filtered to — that is the project the user is
  // looking at — and otherwise to the first project IN SCOPE, since those are the only ones
  // the picker offers.
  const first = projectFilter.value || (projectOptions.value[0]?.value ?? '');
  draftRepos.value = first ? [first] : [];
  // Through bind(), never assigned first (lib/drafts.ts): the project's draft, or blanks.
  editorDraft.bind(draftProject.value ? newTaskDraftKey(draftProject.value) : null, { title: '', description: '' });
  // A NEW card seeds its Модель and Ефорт from the chosen project's «за замовчуванням» (Запуск
  // задач settings); an EDIT keeps the card's own. `draftProject` is set just above.
  const createDefault = cloud.byId.get(draftProject.value);
  draftModel.value = createDefault?.defaultModel ?? '';
  draftEffort.value = createDefault?.defaultEffort ?? '';
  draftPrefix.value = '';
  draftBranch.value = '';
  draftEstimate.value = '';
  draftAssignee.value = '';
  draftAutoRun.value = false;
  clearDraftImages();
  editorOpen.value = true;
}

function openEdit(task: Task): void {
  editingId.value = task.id;
  editorError.value = null;
  draftRepos.value = taskRepoIds(task);
  editorDraft.bind(taskDraftKey(task.id), { title: task.title, description: task.description ?? '' });
  draftModel.value = task.model ?? '';
  draftEffort.value = task.effort ?? '';
  draftPrefix.value = task.prefix ?? '';
  draftBranch.value = task.branch ?? '';
  draftEstimate.value = estimateTextFromMinutes(task.estimateMinutes);
  // Reset with the rest of the draft set rather than left over from a previous dialog: only
  // the create branch reads it, and a half-reset draft set is a trap for the next edit here.
  draftAssignee.value = task.assigneeId ?? '';
  draftAutoRun.value = cardModesFromCard(task).autoRun;
  openedAutoRun = draftAutoRun.value;
  clearDraftImages();
  editorOpen.value = true;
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

async function submitEditor(): Promise<void> {
  if (submitting.value) return;
  // The phrase being spoken belongs to the description: it lands before the form is read.
  if (draftDictation.state.value !== 'idle') {
    submitting.value = true;
    try {
      await draftDictation.beforeSubmit();
    } finally {
      submitting.value = false;
    }
  }
  editorError.value = null;
  const estimate = estimateMinutesFromText(draftEstimate.value);
  if (estimate === 'invalid') {
    editorError.value = t('agents.launcher.estimateInvalid');
    return;
  }
  // Blank strings are meaningful: toTaskRow() turns them into NULL, which is how a user
  // clears a launch param they set earlier.
  const [projectId = '', ...linked] = draftRepos.value;
  const fields = {
    title: draftTitle.value.trim(),
    description: draftDescription.value,
    model: draftModel.value,
    effort: draftEffort.value,
    prefix: draftPrefix.value,
    // «Базова гілка» is one repository's: a multi-repo card forks each from its own default.
    branch: linked.length ? '' : draftBranch.value,
    // Sent only when this form changed it (lib/tasks-view taskPatchFromDraft says why); a new
    // card always carries it.
    ...(!editingId.value || draftAutoRun.value !== openedAutoRun ? { autoRun: draftAutoRun.value } : {}),
  };

  // The title is the ONE field nothing downstream defends: `tasks.title` is `text not null`
  // with no non-empty check, and patchTask sends the trimmed value as-is, so a whitespace
  // title would persist and the card would lose its name. `canSubmit` already disables the
  // control; this is the refusal for a submit that arrives anyway (Enter, a stale click).
  if (!fields.title) {
    editorError.value = t('board.editor.noTitle');
    local.notify(t('board.editor.noTitle'), 'error');
    return;
  }

  submitting.value = true;
  try {
    if (editingId.value) {
      // A blank field clears the estimate on an edit: null is «не оцінено». The repositories
      // travel only when this form changed them (decision 1): the card moves with its first one,
      // within the same workspace, and a card that has started keeps its set.
      const card = editingTask.value;
      const repos =
        card && !editorReposLocked.value && taskRepoIds(card).join() !== draftRepos.value.join()
          ? { ...(projectId !== card.projectId ? { projectId } : {}), linkedProjectIds: linked }
          : {};
      if (!(await board.updateTaskFields(editingId.value, { ...fields, ...repos, estimateMinutes: estimate }))) {
        editorError.value = t('board.editor.updateFailed');
        return;
      }
    } else {
      if (!cloud.byId.has(projectId)) {
        editorError.value = t('board.editor.selectProject');
        return;
      }
      if (
        !(await board.createTask(
          {
            projectId,
            ...(linked.length ? { linkedProjectIds: linked, worktree: true } : {}),
            ...fields,
            ...(estimate !== null ? { estimateMinutes: estimate } : {}),
            // «не призначено» is still the default: the board is the shared backlog. An assignee
            // picked here is the «this one is yours» case, and tasks_guard refuses a non-member.
            ...(draftAssignee.value ? { assigneeId: draftAssignee.value } : {}),
          },
          draftImages.value.map(imageToFile),
        ))
      ) {
        editorError.value = t('board.editor.createFailed');
        return;
      }
    }
    editorDraft.discard();
    editorOpen.value = false;
  } finally {
    submitting.value = false;
  }
}

// Asks first, like the same delete on the Агенти board; the editor closes only on «yes».
async function onDelete(task: Task): Promise<void> {
  const ok = await confirmAction({
    title: t('confirmations.deleteCard'),
    message: t('agents.notify.deleteCard', { title: task.title }),
    confirmLabel: t('confirmations.label.delete'),
  });
  if (!ok) return;
  editorOpen.value = false;
  void board.deleteTask(task.id);
}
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

.board__assign {
  display: flex;
  flex-direction: column;
  /* Same label-to-control gap KSelect uses, so a hoisted label sits where its own would. */
  gap: 6px;
}

.board__assign-label {
  font-size: 13px;
  color: var(--k-text);
}

.board__assign-row {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
}

.board__stale-note {
  font-size: 11.5px;
  color: var(--k-warning);
}

/* A card switch with its caption under the label, the launcher's layout (agents-launcher__check). */
.board__check-desc {
  margin: 3px 0 0;
  padding-left: 24px;
  font-size: 11.5px;
  color: var(--k-muted);
}

/* QA checklist: a bordered block inside the form so it reads as the card's own artifact, not
   another editable field. `surface2`, the verbatim/read treatment other panes give text the
   operator did not type. */
.board__qa {
  padding: 10px 12px;
  background: var(--k-surface2);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}
.board__qa-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.board__qa-title {
  font-size: 13px;
  color: var(--k-text);
}
.board__qa-count {
  font-size: 11.5px;
  color: var(--k-muted);
}
.board__qa-hint {
  margin: 4px 0 8px;
  font-size: 11.5px;
  color: var(--k-muted);
}
// The line under «Репозиторії»: what picking several means.
.board__field-note {
  margin: 4px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--k-faint);
}
.board__qa-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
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

.board__form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.board__form-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

// The anchor the Хелпери panel hangs from.
.board__desc {
  position: relative;
}
.board__attach {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.board__attach-btn {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  background: transparent;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  color: var(--k-muted);
  font-size: 12px;
  cursor: pointer;
}
.board__attach-btn:hover:not(:disabled) {
  border-color: var(--k-accent);
  color: var(--k-text);
}
// «@ Файл» for a project not bound on this machine: shown, so it is findable, but inert.
.board__attach-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.board__attach-note {
  font-size: 11.5px;
  color: var(--k-muted);
}
.board__file {
  display: none;
}

.board__esc {
  font-family: var(--k-font-mono);
  font-size: 11px;
  color: var(--k-muted);
}

.board__error {
  margin: 0;
  font-family: var(--k-font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-accent);
}

.board__bind {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.board__bind-note {
  margin: 0;
  font-size: 12px;
  color: var(--k-muted);
}

.board__bind-error {
  margin: 0;
  font-size: 12px;
  // The kit has no `--k-danger`; `--k-accent` is what every other refusal on this page uses.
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

.board__stale {
  font-size: 11px;
  white-space: nowrap;
  color: var(--k-accent);
}
</style>
