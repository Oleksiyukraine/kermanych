<template>
  <!-- THE TASK FORM (docs/specs/2026-12-08-unified-task-form.md): every place that files or
       edits a Kermanych card opens this one — «Нова задача» on «Агенти» and «Дошка», a card of
       either, a selection, a document, a prototype, a finding, a test run, a ЦТ slip. What to do
       and which agent runs it on the left; where it lands on the right. -->
  <KModal :model-value="modelValue" :title="heading" width="880px" flush :persistent="locked" @update:model-value="close">
    <template #head-meta>
      <div class="task-editor__headmeta">
        <span class="task-editor__spacer"></span>
        <span v-if="scopeName" class="task-editor__ws">{{ scopeName }}</span>
        <span class="task-editor__spacer"></span>
        <span class="task-editor__esc mono">{{ t('taskEditor.esc') }}</span>
      </div>
    </template>

    <div class="task-editor" :inert="locked" @keydown="onEditorKeydown">
      <!-- LEFT — what to do and which agent runs it -->
      <div class="task-editor__main">
        <slot name="above" :busy="locked" />
        <p v-if="request?.sourceNote" class="task-editor__hint mono">{{ request.sourceNote }}</p>
        <div>
          <div class="task-editor__label-row">
            <span class="task-editor__label task-editor__label--strong">{{ t('taskEditor.taskLabel') }}</span>
            <span v-if="onBoard && launchOffered" class="task-editor__hint-inline mono">{{ t('taskEditor.taskKbd') }}</span>
          </div>
          <!-- The documents the card carries (docs/specs/2026-12-15-task-from-doc-picker.md,
               decisions 3 and 5): each is read when added and goes into the description after
               the text below, with its framing. -->
          <ul v-if="chips.length" class="task-editor__docs">
            <li v-for="c in chips" :key="c.key" class="task-editor__doc mono" :class="{ 'task-editor__doc--error': c.error }">
              <span class="task-editor__doc-name">{{ chipLabel(c) }}</span>
              <span v-if="c.error" class="task-editor__doc-state">{{ t('taskEditor.docs.chipFailed', { error: c.error }) }}</span>
              <span v-else-if="c.content === undefined" class="task-editor__doc-state">{{ t('taskEditor.docs.chipReading') }}</span>
              <button
                v-if="docsOffered"
                v-tip="t('taskEditor.docs.remove')"
                type="button"
                class="task-editor__doc-x"
                :aria-label="t('taskEditor.docs.remove')"
                @click="docChips.remove(c.key)"
              >✕</button>
            </li>
          </ul>
          <KSkeleton v-if="readPhase === 'skeleton'" variant="lines" :rows="6" :label="t('taskEditor.taskLabel')" />
          <!-- Хелпери, the same panel as the chat composer's: `/` on an empty task or the
               «/ Хелпери» button below prepends a helper, and the launch expands it. A native
               harness gets the text as-is, so there the button and `/` state why they cannot
               act. Файли (`@` at a word start or «@ Файл») name a file or folder of the project's
               checkout as `@path`, or one anywhere on this machine as `@/abs/path` — plain text,
               so a native harness gets it too. -->
          <div v-else class="task-editor__task-wrap">
            <KHelperPicker v-if="!native" :open="helperOpen" placement="below" @select="onHelper" @close="closeHelper" />
            <KFilePicker :open="mention.open.value" :source="filesSource" placement="below" @select="mention.select" @close="mention.close" />
            <textarea
              ref="taskInput"
              v-model="text"
              class="task-editor__task"
              rows="6"
              :placeholder="chips.length ? t('taskEditor.docs.taskPlaceholder') : t('taskEditor.taskPlaceholder')"
              @keydown="onTaskKeydown"
              @paste="onPasteEvent"
              @drop.prevent="onDropEvent"
              @dragover.prevent
            />
          </div>
          <!-- Диктування (docs/specs/2026-11-03-voice-dictation.md): ⌥D in the task does the same. -->
          <KDictation
            class="task-editor__dictate"
            :state="dictation.state.value"
            :caption="dictation.caption.value"
            :level="dictation.level.value"
            @toggle="dictation.toggle"
          />
          <!-- A path typed or pasted into the text (decision 7): one click makes it a chip. -->
          <p v-for="d in namedDocs" :key="`${d.projectId}:${d.path}`" class="task-editor__hint mono">
            <button type="button" class="task-editor__pull" @click="addDoc(d)">{{ t('taskEditor.docs.pullIn', { path: d.path }) }}</button>
          </p>
        </div>

        <!-- In a native «Режим» the «Керманич»-only controls stay on screen, blocked with their
             reason: `aria-disabled` rather than `disabled`, because v-tip listens for
             mouseenter/focusin and Chromium dispatches neither on a disabled button. -->
        <div v-if="onBoard || docsOffered" class="task-editor__attach">
          <template v-if="onBoard">
            <button
              type="button"
              class="task-editor__attach-btn mono"
              :class="{ 'task-editor__attach-btn--blocked': native }"
              :aria-disabled="native || undefined"
              v-tip="native ? t('agents.native.managedOnly') : t('taskEditor.helpersTip')"
              @click="onHelpersBtn"
            >{{ t('taskEditor.helpers') }}</button>
            <button
              type="button"
              class="task-editor__attach-btn mono"
              v-tip="filesSource ? t('taskEditor.filesTip') : linked.length ? t('repos.filesMulti') : t('taskEditor.filesUnbound')"
              @click="mention.toggle"
            >{{ t('taskEditor.files') }}</button>
          </template>
          <!-- «Документ» (decisions 3 and 4): the count is of the handoffs and requests for this
               card's repositories that no card took yet. -->
          <span v-if="docsOffered" class="task-editor__doc-anchor">
            <button
              type="button"
              class="task-editor__attach-btn mono"
              :aria-expanded="docPickerOpen"
              v-tip="t('taskEditor.docs.tip')"
              @click="docPickerOpen = !docPickerOpen"
            >{{ docsFresh ? t('taskEditor.docs.buttonCount', { n: docsFresh }) : t('taskEditor.docs.button') }}</button>
            <DocPicker
              :open="docPickerOpen"
              :loading="handover.loading.value"
              :error="handover.error.value"
              :here="docGroups.here"
              :rest="docGroups.rest"
              :picked="chips.map((c) => c.key)"
              :name-of="projectName"
              @toggle="toggleDoc"
              @close="docPickerOpen = false"
            />
          </span>
          <button
            v-if="onBoard"
            type="button"
            class="task-editor__attach-btn mono"
            :class="{ 'task-editor__attach-btn--blocked': native }"
            :aria-disabled="native || undefined"
            v-tip="native ? t('agents.native.managedOnly') : undefined"
            @click="onImageBtn"
          >{{ t('taskEditor.image') }}</button>
          <template v-if="onBoard && !native">
            <input
              ref="fileInput"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              class="task-editor__file"
              @change="onFilePick"
            />
            <span class="task-editor__attach-note mono">{{ t('taskEditor.dragHint') }}</span>
          </template>
        </div>
        <!-- A native launch sends no images, and Jira or Plane get none: no strip there. -->
        <KSkeleton v-if="onBoard && imagesPhase === 'skeleton'" variant="block" height="56px" :label="t('taskEditor.imagesLoading')" />
        <KAttachStrip v-else-if="onBoard && images.length && !native" :images="images" @remove="removeImage" />
        <p v-if="imagesNote" class="task-editor__hint mono">{{ imagesNote }}</p>
        <p v-for="s in imagesSkipped" :key="s.name" class="task-editor__hint mono" role="status">{{ t('taskEditor.imageSkipped', s) }}</p>
        <p v-if="imageError" class="task-editor__error" role="alert">{{ imageError }}</p>

        <div class="task-editor__name">
          <div class="task-editor__label">{{ t('taskEditor.nameLabel') }}</div>
          <KSkeleton v-if="readPhase === 'skeleton'" variant="line" :label="t('taskEditor.nameLabel')" />
          <input
            v-else
            ref="nameField"
            v-model="title"
            class="task-editor__name-input"
            :placeholder="t('taskEditor.namePlaceholder')"
            @input="nameEdited = true"
          />
        </div>
        <!-- «Тип задачі» — the card modes (docs/specs/2026-12-02-marketer-agent.md, decision 10;
             docs/specs/2026-12-14-investigation-card.md; docs/specs/2026-12-15-feature-port-guide.md):
             a card has one at most, so it is one select, not a checkbox each. It sits under the name
             and above «Модель»: the type decides which agent runs and what the right column asks
             for, and it stays visible in a folded context flow. «Маркетолог» is listed only on its
             own card, which keeps it (a card becomes one only from the «Нова задача» ▾ menu);
             auto-run is left out where tasks_guard would refuse it (a colleague's card). -->
        <div v-if="onBoard" class="task-editor__block">
          <div class="task-editor__label-group">
            <span class="task-editor__label">{{ t('taskEditor.cardType.label') }}</span>
            <KInfoTip :text="cardTypeInfo" />
          </div>
          <KSelect :model-value="cardType" :options="cardTypeOptions" :disabled="marketer" @update:model-value="onCardType" />
        </div>

        <!-- «Модель» and «Рівень роздумів» — how the agent runs, so they sit under the ask. A
             native harness takes its model in its own TUI (`/model`): the selects stay visible
             but inert, and the block carries the reason. Folded with the launch parameters in a
             context flow (decision 4). -->
        <div
          v-if="onBoard && !folded"
          class="task-editor__run"
          :class="{ 'task-editor__run--blocked': native }"
          :role="native ? 'group' : undefined"
          :tabindex="native ? 0 : undefined"
          :aria-disabled="native || undefined"
          :aria-label="native ? t('agents.native.modelInTui') : undefined"
          v-tip="native ? t('agents.native.modelInTui') : undefined"
          @click="native && explainBlocked(t('agents.native.modelInTui'))"
        >
          <div class="task-editor__duo">
            <div>
              <div class="task-editor__label">{{ t('taskEditor.model') }}</div>
              <!-- `searchable`: the catalog is ~26 rows all named «Claude …». -->
              <KSelect v-model="model" :options="modelPickOptions" :placeholder="t('taskEditor.defaultOption')" :disabled="native" :loading="store.modelsLoading" searchable />
            </div>
            <div>
              <div class="task-editor__label">{{ t('taskEditor.effort') }}</div>
              <KSelect v-model="effort" :options="effortPickOptions" :placeholder="t('taskEditor.defaultOption')" :disabled="native" />
            </div>
          </div>
          <ModelCatalogNote v-if="!native" class="task-editor__no-models" />
        </div>

        <!-- QA checklist: the pull-request agent generated it, a human ticks it off here. A tick
             is saved at once, not on «Зберегти» — it is a fact about the card, not a draft. -->
        <div v-if="card?.qaChecklist?.items.length" class="task-editor__block">
          <div class="task-editor__label-row">
            <span class="task-editor__label-group">
              <span class="task-editor__label">{{ t('taskEditor.qaTitle') }}</span>
              <KInfoTip :text="t('taskEditor.qaHint')" />
            </span>
            <span class="task-editor__hint-inline mono">{{ qaDone }}/{{ card.qaChecklist.items.length }}</span>
          </div>
          <ul class="task-editor__qa">
            <li v-for="item in card.qaChecklist.items" :key="item.id" class="task-editor__qa-item">
              <KCheckbox
                :model-value="item.checked"
                :label="item.text"
                @update:model-value="(v: boolean) => board.setQaItemChecked(card!.id, item.id, v)"
              />
              <QaVerdict v-if="item.agent" :verdict="item.agent" />
            </li>
          </ul>
        </div>
      </div>

      <!-- RIGHT — where it lands -->
      <div class="task-editor__side">
        <!-- «Куди»: every new card may go to Jira or Plane instead (docs/specs/2026-12-09-tracker-target-in-every-new-task.md);
             an existing card stays where it is. -->
        <div v-if="!card">
          <div class="task-editor__label-group">
            <span class="task-editor__label">{{ t('taskEditor.tracker.target') }}</span>
            <KInfoTip v-if="trackerInfo" :text="trackerInfo" />
          </div>
          <div class="task-editor__seg" role="radiogroup" :aria-label="t('taskEditor.tracker.target')">
            <button
              v-for="opt in TARGETS"
              :key="opt"
              type="button"
              role="radio"
              class="task-editor__seg-btn mono"
              :class="{ 'task-editor__seg-btn--active': targets.target.value === opt }"
              :aria-checked="targets.target.value === opt"
              :disabled="opt !== 'board' && (boardOnly || (opt === 'jira' && !targets.jiraBoards.value.length) || (opt === 'plane' && !targets.planeProjects.value.length))"
              @click="targets.target.value = opt"
            >{{ opt === 'board' ? t('taskEditor.tracker.board') : opt === 'jira' ? 'Jira' : 'Plane' }}</button>
          </div>
        </div>

        <template v-if="targets.target.value === 'jira'">
          <KSelect v-model="targets.jiraBoard.value" :label="t('taskEditor.tracker.jiraBoard')" :options="targets.jiraBoardOptions.value" :loading="targets.jiraProbe.value === 'pending'" />
          <KSelect v-model="targets.issueType.value" :label="t('taskEditor.tracker.issueType')" :options="targets.issueTypeOptions.value" :loading="targets.issueTypesLoading.value" />
          <p v-if="targets.issueTypesError.value" class="task-editor__error" role="alert">{{ targets.issueTypesError.value }}</p>
        </template>
        <template v-else-if="targets.target.value === 'plane'">
          <KSelect v-model="targets.planeProject.value" :label="t('taskEditor.tracker.planeProject')" :options="targets.planeProjectOptions.value" :loading="targets.planeProbe.value === 'pending'" />
          <!-- Work-item types are Plane Pro: a project without them gets no type picker. -->
          <KSelect
            v-if="targets.planeOptionsLoading.value || targets.planeTypeOptions.value.length"
            v-model="targets.planeIssueType.value"
            :label="t('plane.issueEditor.typeLabel')"
            :options="targets.planeTypeOptions.value"
            placeholder="—"
            :loading="targets.planeOptionsLoading.value"
          />
          <KSelect v-model="targets.planePriority.value" :label="t('plane.issueEditor.priorityLabel')" :options="targets.planePriorityOptions.value" />
          <p v-if="targets.planeOptionsError.value" class="task-editor__error" role="alert">{{ targets.planeOptionsError.value }}</p>
        </template>

        <template v-else>
          <!-- «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 3) and «Виконавець»
               (decision 5), one section under one name: where the card lands and who holds it. The
               two lists carry no names of their own; the section's ⓘ says which is which. -->
          <div>
            <div class="task-editor__label-group">
              <span class="task-editor__label">{{ t('taskEditor.reposAndAssignee') }}</span>
              <KInfoTip :text="placeInfo" />
            </div>
            <div class="task-editor__stack">
              <KSelect
                multiple
                :values="repos"
                :options="repoPickOptions"
                :summary="reposSummary"
                :disabled="!!reposLocked"
                :loading="cloudReading"
                @update:values="onRepos"
              />
              <!-- Editing writes the assignee at once, as the board always did: an active card
                   cannot be reassigned, and tasks_guard says who may. -->
              <KSelect
                :model-value="assigneeId"
                :options="assigneeOptions"
                :placeholder="t('taskEditor.unassigned')"
                :loading="membersLoading || cloudReading"
                :disabled="!!card && (isActive(card) || !canAssign(card))"
                @update:model-value="onAssignee"
              />
            </div>
            <!-- «Джерело»: the documents the card was filed from (multi-repo spec, decision 14;
                 docs/specs/2026-12-15-task-from-doc-picker.md, decision 16). -->
            <div v-for="(s, i) in card?.source ?? []" :key="i" class="task-editor__hint mono">{{ t('taskEditor.source', { source: taskSourceLabel(s, projectName) }) }}</div>
          </div>

          <!-- «Доступ до даних» (docs/specs/2026-12-14-investigation-card.md, decisions 6 and 13): an
               investigation's MCP servers with their checks, in place of «Гілка» and «Режим». -->
          <InvestigationAccess
            v-if="investigation"
            v-model:ticked="ticked"
            :project-id="firstRepo"
            :project-name="firstRepo ? projectName(firstRepo) : ''"
            @update:block="accessBlock = $event"
          />
          <!-- «Перенесення фічі» reads the checkout as it is (docs/specs/2026-12-15-feature-port-guide.md,
               decision 2): its drift from the base is said, never a block. -->
          <CheckoutDrift v-if="featurePort && firstRepo && !unboundRepo" :project-id="firstRepo" />

          <!-- Folded in a context flow (decision 4): one line says what the launch will be. -->
          <button
            v-if="folded"
            type="button"
            class="task-editor__fold mono"
            :aria-expanded="false"
            @click="folded = false"
          >
            <span class="task-editor__label">{{ t('taskEditor.params') }} ▸</span>
            <span class="task-editor__fold-line">{{ paramsSummary }}</span>
          </button>

          <template v-else>
            <!-- «Гілка» and where it is checked out, one section: the branch name as it lands,
                 `<prefix>/<slug>`, edited where it is read (left blank, the launch names it from the
                 task with a model), then the worktree and the base it forks from. -->
            <div v-if="!investigation && !featurePort" class="task-editor__branch">
              <div>
                <div class="task-editor__label-group">
                  <span class="task-editor__label">{{ t('taskEditor.branch') }}</span>
                  <KInfoTip :text="branchInfo" />
                </div>
                <label for="task-editor-branch-slug" class="task-editor__box task-editor__box--edit task-editor__box--prefixed mono">
                  <KSelect
                    :model-value="prefix"
                    :options="prefixOptions"
                    :label="t('taskEditor.typeLabel')"
                    inline
                    @update:model-value="prefix = $event as BranchPrefix"
                  />
                  <span class="task-editor__branch-slash" aria-hidden="true">/</span>
                  <input
                    id="task-editor-branch-slug"
                    v-model="branchSlug"
                    class="task-editor__box-input"
                    :placeholder="t('taskEditor.branchPlaceholder')"
                    spellcheck="false"
                    autocomplete="off"
                  />
                </label>
                <!-- Not in the ⓘ: what the typed name turns into is news the operator has to see. -->
                <div v-if="branchSlugged" class="task-editor__hint mono">{{ branchSlugged }}</div>
              </div>
              <div class="task-editor__check-row">
                <!-- Forced on while several repositories are picked: each gets its worktree. -->
                <KCheckbox
                  :model-value="worktreeOn"
                  :disabled="linked.length > 0"
                  :label="t('taskEditor.worktreeLabel')"
                  @update:model-value="(on: boolean) => (worktree = on)"
                />
                <KInfoTip :text="linked.length ? t('repos.worktreeForced') : worktreeOn ? t('taskEditor.worktreeDesc') : t('taskEditor.branchHintInplace')" />
              </div>
              <!-- The fork base is one repository's: several fork each from its own default branch. -->
              <div v-if="worktreeOn && !linked.length" class="task-editor__from">
                <span class="task-editor__from-label mono">{{ t('taskEditor.from') }}</span>
                <KSelect v-model="baseBranch" :options="branches" :loading="branchesLoading" searchable />
              </div>
            </div>

            <!-- «Оцінка, год» (docs/specs/2026-11-09-task-estimate.md): optional; a refused
                 value says so here and stops the save. -->
            <div>
              <div class="task-editor__label-group">
                <span class="task-editor__label">{{ t('taskEditor.estimate') }}</span>
                <KInfoTip :text="t('taskEditor.estimateHint')" />
              </div>
              <label class="task-editor__box task-editor__box--edit mono">
                <input
                  v-model="estimate"
                  class="task-editor__box-input"
                  inputmode="decimal"
                  :placeholder="t('taskEditor.estimatePlaceholder')"
                  :aria-invalid="estimateInvalid || undefined"
                  autocomplete="off"
                />
              </label>
              <div v-if="estimateInvalid" class="task-editor__hint task-editor__hint--error mono" role="alert">{{ t('taskEditor.estimateInvalid') }}</div>
            </div>

            <!-- «Режим» — a launch choice, not a card field: Kermanych's managed session, or the
                 harness's own TUI in a terminal. -->
            <div v-if="launchOffered && !investigation && !featurePort">
              <div class="task-editor__label-group">
                <span class="task-editor__label">{{ t('agents.native.modeLabel') }}</span>
                <KInfoTip :text="t('agents.native.modeHint')" />
              </div>
              <div class="task-editor__seg task-editor__seg--fit">
                <button
                  v-for="opt in LAUNCH_MODES"
                  :key="opt"
                  type="button"
                  class="task-editor__seg-btn mono"
                  :class="{ 'task-editor__seg-btn--active': opt === mode, 'task-editor__seg-btn--blocked': !!modeBlockReason(opt) }"
                  :aria-disabled="!!modeBlockReason(opt) || undefined"
                  v-tip="modeBlockReason(opt)"
                  @click="pickMode(opt)"
                >{{ opt === 'managed' ? t('agents.native.modeManaged') : opt }}</button>
              </div>
            </div>

            <!-- «Приховати з дошки» — a view flag: the card stays in «Задачі» and runs as usual. -->
            <div class="task-editor__block task-editor__check-row">
              <KCheckbox v-model="hidden" :label="t('taskEditor.hiddenLabel')" />
              <KInfoTip :text="t('taskEditor.hiddenDesc')" />
            </div>
          </template>
        </template>
      </div>
    </div>

    <!-- The way out of a local-only project: a card lives in the cloud, so the project has to get
         there first. -->
    <div v-if="needsPublish" class="task-editor__publish">
      <p class="task-editor__hint mono">{{ t('agents.hints.publishFirst') }}</p>
      <KSelect v-model="publishInto" :label="t('taskEditor.workspaceLabel')" :options="workspaceOptions" :placeholder="t('taskEditor.workspacePlaceholder')" />
      <KBtn :loading="publishAction.busy.value" :disabled="!publishInto || submitting" @click="publishAction.run()">{{ t('taskEditor.publishBtn') }}</KBtn>
      <p v-if="!workspaceOptions.length" class="task-editor__hint mono">{{ t('taskEditor.createWorkspaceFirst') }}</p>
    </div>

    <template #controls>
      <div class="task-editor__foot">
        <KBtn v-if="card" variant="ghost" :loading="deleteAction.busy.value" :disabled="locked" @click="deleteAction.run()">
          {{ t('taskEditor.delete') }}
        </KBtn>
        <KBtn v-if="card && request?.forceStop && canForceStop(card)" variant="ghost" :disabled="locked" @click="onForceStop(card)">
          {{ t('board.forceStop.mark') }}
        </KBtn>
        <span v-if="error" class="task-editor__error" role="alert">{{ error }}</span>
        <span v-else-if="footNote" class="task-editor__foot-hint mono" :class="{ 'task-editor__foot-hint--warn': staleCard }">{{ footNote }}</span>
        <!-- A repository not bound here: the project wizard connects it, and the editor stays open
             under it, so «Запустити» works once it is done. -->
        <button v-if="bindable" type="button" class="task-editor__bind mono" :disabled="locked" @click="bindRepo">{{ t('taskEditor.bind') }}</button>
        <span class="task-editor__spacer"></span>
        <KBtn variant="ghost" :disabled="locked" @click="close(false)">{{ t('taskEditor.cancel') }}</KBtn>
        <KBtn v-if="request?.copyable" variant="secondary" :disabled="(!text.trim() && !docChips.ready.value.length) || locked" @click="copy">{{ t('taskEditor.copy') }}</KBtn>
        <KBtn
          :variant="launchOffered ? 'secondary' : 'primary'"
          :loading="submitting && pressed === 'save'"
          :disabled="!canSave || locked"
          @click="submit(false)"
        >{{ card ? t('taskEditor.save') : t('taskEditor.create') }}</KBtn>
        <KBtn
          v-if="launchOffered"
          variant="primary"
          :loading="submitting && pressed === 'launch'"
          :disabled="!canLaunch || locked"
          @click="submit(true)"
        >
          {{ t('taskEditor.launch') }}<KKbd class="task-editor__kbd">⌘⏎</KKbd>
        </KBtn>
      </div>
    </template>
  </KModal>
  <TaskConflictDialog :conflicts="conflictRows" :saving="settleAction.busy.value ? keeping : undefined" @keep="onKeep" @cancel="conflict = undefined" />
</template>

<script setup lang="ts">
// One component for every task form (docs/specs/2026-12-08-unified-task-form.md). The opener
// hands a request (lib/task-editor.ts): where it opened, the card or the new card's seed, and the
// context's hooks; the fields, their defaults, checks, drafts and the card they write are here
// and in lib/task-editor.ts, nowhere else.
//
// «Створити» files the card; «Запустити» files (or saves) it and starts its agent on this
// machine. Once a card exists the editor is in edit mode for it: a retry after a failed launch,
// a failed `after` or a failed `record` saves the same card and finishes what is left, and never
// files a second one.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { branchName, prependHelper, slugify, taskNameFromText, BRANCH_PREFIXES, type BranchPrefix, type FindingTarget, type HandoverDoc, type ThinkingLevel } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useBoard } from 'stores/board';
import { useAuth } from 'stores/auth';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useOnboarding } from 'stores/onboarding';
import { launchErrorText } from '../../lib/launch-error';
import { api } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { handleOf } from '../../lib/members';
import { imageToFile, type AttachedImage } from '../../lib/images';
import { newTaskDraftKey, taskDraftKey } from '../../lib/drafts';
import { useDraft } from 'stores/drafts';
import { EFFORT_OPTIONS, effortLabelKey } from '../../lib/effort';
import { modelOptions, effortOptions } from '../../lib/models';
import { defaultLaunchMode, nativeRuntimeFor, LAUNCH_MODES, type LaunchMode } from '../../lib/native-session';
import { pickRepos, repoNames, repoOptions } from '../../lib/task-repos';
import { docTaskFraming, docTaskTitle, docsNamedIn, handoverGroups, taskSourceLabel, type DocChip, type DocPick } from '../../lib/doc-task';
import {
  autoRunSwitchLocked,
  canAssignTask,
  canRunTask,
  estimateMinutesFromText,
  isStaleTask,
  cardTypeOf,
  withCardType,
  withDeepAnalysis,
  type CardModes,
  type CardType,
} from '../../lib/tasks-view';
import {
  fieldsCardType,
  fieldsFromCard,
  fieldsProblem,
  foldedAtOpen,
  mergeTaskEdit,
  newTaskFields,
  settleConflict,
  shapedFields,
  taskInsertFromFields,
  type LoadedImages,
  type SkippedImage,
  type TaskEditorRequest,
  type TaskField,
  type TaskFields,
  type TaskFormBase,
  visibleConflicts,
  type TaskInsertExtra,
} from '../../lib/task-editor';
import { useImageAttach } from '../../composables/useImageAttach';
import { useDocChips } from '../../composables/useDocChips';
import { useHandoverDocs } from '../../composables/useHandoverDocs';
import { useFileMention } from '../../composables/useFileMention';
import { useDictationField } from '../../composables/useDictationField';
import { useTaskDetails } from '../../composables/useTaskDetails';
import { useTrackerTargets, type TrackerTarget } from '../../composables/useTrackerTargets';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useNow } from '../../composables/useNow';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import KModal from 'components/kit/KModal.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KInfoTip from 'components/kit/KInfoTip.vue';
import KBtn from 'components/kit/KBtn.vue';
import KKbd from 'components/kit/KKbd.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import InvestigationAccess from './InvestigationAccess.vue';
import CheckoutDrift from './CheckoutDrift.vue';
import DocPicker from './DocPicker.vue';
import TaskConflictDialog, { type ConflictRow } from './TaskConflictDialog.vue';
import KAttachStrip from 'components/kit/KAttachStrip.vue';
import KHelperPicker from 'components/kit/KHelperPicker.vue';
import KFilePicker from 'components/kit/KFilePicker.vue';
import KDictation from 'components/kit/KDictation.vue';
import QaVerdict from 'components/agents/QaVerdict.vue';

const props = defineProps<{ modelValue: boolean; request: TaskEditorRequest | undefined }>();
const emit = defineEmits<{ 'update:modelValue': [open: boolean] }>();
defineSlots<{ above?: (props: { busy: boolean }) => unknown }>();

const { t } = useI18n();
const router = useRouter();
const store = useOrchestrator();
const projects = useProjects();
const board = useBoard();
const auth = useAuth();
const overlay = useAssistantOverlay();
const onb = useOnboarding();
const now = useNow();

const TARGETS: readonly TrackerTarget[] = ['board', 'jira', 'plane'];
// Core's prefixes, less `synergy`: only a Синергія launch takes it (docs/specs/2026-11-06-synergy.md).
const prefixOptions = BRANCH_PREFIXES.filter((p) => p !== 'synergy');

// ── The fields ──────────────────────────────────────────────────────────────
const title = ref('');
const text = ref('');
const repos = ref<string[]>([]);
const assigneeId = ref('');
const model = ref('');
const effort = ref<ThinkingLevel | ''>('');
const prefix = ref<BranchPrefix>('feature');
const branchSlug = ref('');
const baseBranch = ref('');
const estimate = ref('');
const worktree = ref(true);
const hidden = ref(false);
const deepAnalysis = ref(false);
const marketer = ref(false);
const autoRun = ref(false);
const investigation = ref(false);
const featurePort = ref(false);
// «Доступ до даних»: the servers ticked for this launch (not stored on the card) and why the
// gate holds «Запустити» back, or '' (docs/specs/2026-12-14-investigation-card.md, decision 13).
const ticked = ref<string[]>([]);
const accessBlock = ref('');

const fields = computed<TaskFields>(() => ({
  title: title.value,
  text: text.value,
  repos: repos.value,
  assigneeId: assigneeId.value,
  model: model.value,
  effort: effort.value,
  prefix: prefix.value,
  branchSlug: branchSlug.value,
  baseBranch: baseBranch.value,
  estimate: estimate.value,
  worktree: worktree.value,
  hidden: hidden.value,
  deepAnalysis: deepAnalysis.value,
  marketer: marketer.value,
  autoRun: autoRun.value,
  investigation: investigation.value,
  featurePort: featurePort.value,
}));

function apply(f: TaskFields): void {
  repos.value = [...f.repos];
  assigneeId.value = f.assigneeId;
  model.value = f.model;
  effort.value = f.effort;
  prefix.value = f.prefix;
  branchSlug.value = f.branchSlug;
  baseBranch.value = f.baseBranch;
  estimate.value = f.estimate;
  worktree.value = f.worktree;
  hidden.value = f.hidden;
  deepAnalysis.value = f.deepAnalysis;
  marketer.value = f.marketer;
  autoRun.value = f.autoRun;
  investigation.value = f.investigation;
  featurePort.value = f.featurePort;
}

// The documents on the card (docs/specs/2026-12-15-task-from-doc-picker.md) and the list
// «Документ» picks them from.
const docChips = useDocChips();
const chips = docChips.chips;
const handover = useHandoverDocs();
const docPickerOpen = ref(false);
// What the draft keeps of the chips (decision 18): which documents, as text.
const docsDraft = ref('');

// The title and the task text are kept as a draft (lib/drafts.ts), under the request's key: a
// new card's per project — the slot «Агенти» and «Дошка» share — an edited card's per card, a
// context's own — and with them the documents picked. Closing the editor keeps them; a save drops
// them.
const draft = useDraft({ title, description: text, docs: docsDraft });
watch(chips, () => (docsDraft.value = docChips.stored()), { flush: 'sync' });

// ── The request and the card ────────────────────────────────────────────────
const request = computed(() => props.request);
// The card being edited — the request's, or the one «Створити» wrote — resolved from the store,
// so a realtime edit to it is not lost behind the modal.
const cardId = ref<string | null>(null);
const createdCard = ref<Task | undefined>(undefined);
const card = computed<Task | undefined>(() => {
  const id = cardId.value;
  if (!id) return undefined;
  return board.tasks.find((x) => x.id === id) ?? (createdCard.value?.id === id ? createdCard.value : request.value?.card);
});
// This open wrote the card: the request's `after` / `record` may still be owed for it.
const created = computed(() => !!createdCard.value && createdCard.value.id === cardId.value);
let afterOwed = false;
let createdHookFired = false;
let filedTarget: FindingTarget | undefined;
// The stored card as the form opened on it, and the form as it opened: a save writes what changed
// since (docs/specs/2026-12-31-concurrent-card-edits.md). Absent while the card is new.
let opened: TaskFormBase | undefined;
// Two people's edits of the same fields: the question, and what the answer goes on with. While it
// is open nothing has been written.
const conflict = ref<{ launch: boolean; current: Task; fields: TaskField[]; mine: TaskFields }>();
// The images already on the card: an edit appends only the new ones.
let onCard = new WeakSet<AttachedImage>();
// Columns a request's `load` learned (a document's origin), joined to the insert.
let loadedInsert: TaskInsertExtra = {};
const repoChoices = ref<string[] | undefined>(undefined);

useTaskDetails(() => (props.modelValue ? (cardId.value ?? undefined) : undefined));
const qaDone = computed(() => card.value?.qaChecklist?.items.filter((i) => i.checked).length ?? 0);

const heading = computed(() => {
  if (request.value?.heading) return request.value.heading;
  if (card.value) return t('taskEditor.editTitle');
  if (deepAnalysis.value) return t('taskEditor.deepTitle');
  if (investigation.value) return t('taskEditor.investigation.title');
  if (featurePort.value) return t('taskEditor.featurePort.title');
  return marketer.value ? t('taskEditor.marketerTitle') : t('taskEditor.newTitle');
});

// ── Where it lands ──────────────────────────────────────────────────────────
function projectName(id: string): string {
  return projects.byId.get(id)?.name ?? store.projects.find((p) => p.id === id)?.name ?? t('taskEditor.unknownProject');
}
const firstRepo = computed(() => repos.value[0]);
const linked = computed(() => repos.value.slice(1));
const localProject = computed(() => store.projects.find((p) => p.id === firstRepo.value));
// The workspace the editor opened in: whose projects «Репозиторії» offers while none is picked.
const workspaceAtOpen = ref<string | undefined>(undefined);
// A new card opened for any project (`anyWorkspace`, «Перенесення фічі»): «Репозиторії» keeps
// offering every workspace's projects after a pick, so a wrong one can be replaced.
const anyWorkspace = ref(false);
function workspaceOfProject(id: string): string | undefined {
  return projects.byId.get(id)?.workspaceId ?? store.projectWorkspace[id];
}
const workspaceId = computed(() => {
  const id = firstRepo.value;
  return (id ? workspaceOfProject(id) : undefined) ?? workspaceAtOpen.value;
});
// The single accented context name in the head: the workspace the task lands in, or the project
// of a local one that has no workspace yet.
const scopeName = computed(() => (workspaceId.value ? projects.workspaceById.get(workspaceId.value)?.name : undefined) ?? localProject.value?.name);
// The cloud list being re-read because the run never managed to (stores/projects.ts,
// ensureList): until it answers, the workspace's projects and members are unknown.
const cloudReading = ref(false);

// The cloud list is the authority on which projects share a workspace; unread (offline), the
// local rows and their cached workspace stand in.
const repoPickOptions = computed(() => {
  const options = repoOptions({
    projects: projects.listRead
      ? projects.projects
      : store.projects.map((p) => ({ id: p.id, name: p.name, workspaceId: store.projectWorkspace[p.id] })),
    picked: repos.value,
    workspaceId: workspaceId.value,
    anyWorkspace: anyWorkspace.value,
    workspaceName: (id) => projects.workspaceById.get(id)?.name,
    nameOf: projectName,
    bound: (id) => !!store.projects.find((p) => p.id === id)?.localRepoPath,
    t,
  });
  const only = repoChoices.value;
  return only ? options.filter((o) => only.includes(o.value) || repos.value.includes(o.value)) : options;
});
const reposSummary = computed(() => (repos.value.length ? repoNames(repos.value, projectName) : t('repos.pickOne')));
// The repositories of a card that has started are its session's (multi-repo spec, decision 8).
const reposLocked = computed(() => (card.value && card.value.status !== 'backlog' ? t('repos.started') : undefined));
function onRepos(next: string[]): void {
  // A task works in at least one repository: the last one is not unpicked, it is replaced.
  if (!next.length) {
    explainBlocked(t('repos.min'));
    return;
  }
  const first = repos.value[0];
  const wasIn = workspaceId.value;
  repos.value = pickRepos(repos.value, next, { single: investigation.value || featurePort.value, workspaceOf: workspaceOfProject });
  // A native harness cannot take a session folder: several repositories go back to «Керманич».
  if (repos.value.length > 1 && native.value) mode.value = 'managed';
  if (repos.value[0] !== first) void loadBranches(undefined);
  // Another workspace (a form opened for any project): its trackers, and an assignee of its own —
  // the card goes back to the operator. The members and the documents follow `workspaceId` itself.
  if (!card.value && workspaceId.value !== wasIn) {
    if (assigneeId.value && assigneeId.value !== auth.user?.id) assigneeId.value = auth.user?.id ?? '';
    if (!boardOnly.value) targets.reset(workspaceId.value);
  }
}

// ── «Виконавець» ────────────────────────────────────────────────────────────
const membersLoading = ref(false);
// The workspace's roster; the operator is offered as «я» while it is unread or not reachable
// (offline), so a card that starts as theirs never shows a raw user id.
const assigneeOptions = computed<KSelectOption[]>(() => {
  const roster = (projects.members[workspaceId.value ?? ''] ?? []).map((m) => ({ value: m.userId, label: handleOf(m) }));
  const me = auth.user?.id;
  return [
    { value: '', label: t('taskEditor.unassigned') },
    ...(me && !roster.some((o) => o.value === me) ? [{ value: me, label: t('taskEditor.me') }] : []),
    ...roster,
  ];
});
watch(workspaceId, (ws) => void loadMembers(ws));
async function loadMembers(ws: string | undefined): Promise<void> {
  if (!ws || projects.members[ws] || !props.modelValue) return;
  membersLoading.value = true;
  try {
    await projects.loadMembers(ws);
  } catch {
    /* no roster: the picker offers «не призначено» only */
  } finally {
    membersLoading.value = false;
  }
}
function isActive(c: Task): boolean {
  return ACTIVE_STATUSES.includes(c.status);
}
function canAssign(c: Task): boolean {
  return !!auth.user && canAssignTask(c, auth.user.id, projects.isOwner(c.projectId));
}
function onAssignee(id: string): void {
  const c = card.value;
  if (!c) {
    assigneeId.value = id;
    return;
  }
  // Editing: written at once (tasks_guard decides), the field follows the card.
  if ((c.assigneeId ?? '') === id) return;
  void board.assignTask(c.id, id || null);
}
watch(
  () => card.value?.assigneeId,
  (id) => {
    if (card.value) assigneeId.value = id ?? '';
  },
);

// ── Launch parameters ───────────────────────────────────────────────────────
const folded = ref(false);
const modelPickOptions = computed(() => modelOptions(store.models));
// The effort ladder narrows to the chosen model's own; «за замовчуванням» keeps the full ladder.
const effortPickOptions = computed(() => {
  const allowed = effortOptions(store.models, model.value || undefined);
  return EFFORT_OPTIONS.filter((o) => allowed.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) }));
});
const worktreeOn = computed(() => worktree.value || linked.value.length > 0);
const estimateInvalid = computed(() => estimateMinutesFromText(estimate.value) === 'invalid');
// What the typed name turns into, shown under «Гілка» only when it differs from what was typed.
const branchSlugged = computed(() => {
  const typed = branchSlug.value.trim();
  const slug = slugify(typed);
  return typed && slug !== typed ? t('taskEditor.branchNameSlugged', { branch: branchName(slug, prefix.value) }) : '';
});
const baseShown = computed(() => baseBranch.value || localProject.value?.defaultBranch || 'HEAD');
// «Гілка»'s ⓘ: who names the branch; where it is checked out is the worktree row's ⓘ below it.
const branchInfo = computed(() =>
  [branchSlug.value.trim() ? t('taskEditor.branchNameOwn') : t('taskEditor.branchNameGenerated'), ...(linked.value.length ? [t('repos.branchHint')] : [])].join('\n'),
);
// «Репозиторії й виконавець»'s ⓘ: what the repositories mean, then which list is the assignee.
const placeInfo = computed(() =>
  [reposLocked.value ?? (linked.value.length ? t('repos.hintMulti') : t('repos.hint')), t('taskEditor.assigneeHint')].join('\n'),
);
// «Куди»'s ⓘ: why Jira or Plane is off, when one is.
const trackerInfo = computed(() =>
  boardOnly.value ? t('taskEditor.tracker.boardOnly') : [targets.jiraHint.value, targets.planeHint.value].filter(Boolean).join('\n'),
);
// The folded row: the branch, where it forks, and the mode.
const paramsSummary = computed(() =>
  [
    `${prefix.value}/${branchSlug.value.trim() ? slugify(branchSlug.value.trim()) : '…'}`,
    linked.value.length ? t('taskEditor.paramsMulti') : worktreeOn.value ? t('taskEditor.paramsWorktree', { base: baseShown.value }) : t('taskEditor.paramsInplace'),
    mode.value === 'managed' ? t('agents.native.modeManaged') : mode.value,
  ].join(' · '),
);

// «Глибокий аналіз» as the operator left it: a request's chip ticks it only while the operator
// has not picked a type (decision 15).
let deepTouched = false;

const modes = computed<CardModes>(() => ({
  deepAnalysis: deepAnalysis.value,
  marketer: marketer.value,
  investigation: investigation.value,
  featurePort: featurePort.value,
  autoRun: autoRun.value,
}));
const cardType = computed(() => cardTypeOf(modes.value));
// A colleague's card cannot be switched to auto-run by me (tasks_guard; the mirror leaves it out).
const autoRunLocked = computed(() => autoRunSwitchLocked(autoRun.value, card.value, auth.user?.id ?? ''));
function cardTypeName(type: CardType): string {
  const names: Record<CardType, string> = {
    task: t('taskEditor.cardType.task'),
    deepAnalysis: t('taskEditor.deepLabel'),
    marketer: t('taskEditor.marketerTitle'),
    investigation: t('taskEditor.investigation.label'),
    featurePort: t('taskEditor.featurePort.label'),
    autoRun: t('minion.autoRun.label'),
  };
  return names[type];
}
const cardTypeOptions = computed<KSelectOption[]>(() => {
  const types: CardType[] = ['task', 'deepAnalysis', ...(marketer.value ? (['marketer'] as const) : []), 'investigation', 'featurePort', ...(autoRunLocked.value ? [] : (['autoRun'] as const))];
  return types.map((value) => ({ value, label: cardTypeName(value) }));
});
// «Тип задачі»'s ⓘ: what the picked type does, then why a type is not offered.
const cardTypeInfo = computed(() => {
  const what: Record<CardType, string> = {
    task: t('taskEditor.cardType.taskDesc'),
    deepAnalysis: t('taskEditor.deepDesc'),
    marketer: t('taskEditor.cardType.marketerFixed'),
    investigation: t('taskEditor.investigation.desc'),
    featurePort: t('taskEditor.featurePort.desc'),
    autoRun: t('minion.autoRun.caption'),
  };
  return [what[cardType.value], autoRunLocked.value ? t('minion.autoRun.authorOnly') : ''].filter(Boolean).join('\n');
});
function onCardType(type: string): void {
  deepTouched = true;
  setModes(withCardType(type as CardType));
}

function setModes(next: CardModes): void {
  deepAnalysis.value = next.deepAnalysis;
  marketer.value = next.marketer;
  autoRun.value = next.autoRun;
  investigation.value = next.investigation;
  featurePort.value = next.featurePort;
  // An investigation or a feature port runs in «Керманич» in one repository, and shows its own parameters.
  if (next.investigation || next.featurePort) {
    mode.value = 'managed';
    folded.value = false;
    repos.value = repos.value.slice(0, 1);
  }
}

// The fork-base picker: the first repository's local branches. A reopened editor or a replaced
// repository starts a newer run; an older reply is dropped.
// `opening`: the picker shows the default of a card that names no base. That is the form's
// starting point, not the operator's pick, so it is not saved as one.
const branches = ref<string[]>([]);
const branchesLoading = ref(false);
let branchesRun = 0;
async function loadBranches(preferred: string | undefined, opening = false): Promise<void> {
  const run = ++branchesRun;
  const projectId = firstRepo.value;
  const start = (branch: string): void => {
    baseBranch.value = branch;
    if (opening && opened) opened.fields.baseBranch = branch;
  };
  branches.value = [];
  start(preferred ?? localProject.value?.defaultBranch ?? '');
  branchesLoading.value = false;
  if (!projectId || !localProject.value?.localRepoPath) return;
  branchesLoading.value = true;
  try {
    const info = await store.listBranches(projectId);
    if (run !== branchesRun) return;
    branches.value = info.branches;
    if (!baseBranch.value) start(info.default ?? info.current ?? '');
  } catch {
    // Non-fatal: the picker keeps the preferred/default value only.
  } finally {
    if (run === branchesRun) branchesLoading.value = false;
  }
}

// «Режим»: a launch choice, not a card field. Every open starts on the provider's default
// (docs/specs/2026-11-05-remove-managed-claude-code.md, decision 4).
const mode = ref<LaunchMode>('managed');
const native = computed(() => mode.value !== 'managed');
// A card that continues a «Синергія» prototype runs only in «Керманич», and so does a multi-repo one.
function modeBlockReason(m: LaunchMode): string | undefined {
  if (m === 'managed') return undefined;
  if (request.value?.managedOnly || card.value?.synergyBranch) return t('agents.native.synergyManagedOnly');
  if (investigation.value) return t('taskEditor.investigation.managedOnly');
  if (featurePort.value) return t('taskEditor.featurePort.managedOnly');
  if (linked.value.length) return t('repos.managedOnly');
  return undefined;
}
function pickMode(m: LaunchMode): void {
  const reason = modeBlockReason(m);
  if (reason) explainBlocked(reason);
  else mode.value = m;
}
function explainBlocked(reason: string): void {
  store.notify(reason, 'info');
}

// ── The text: helpers, files, images, dictation ─────────────────────────────
const taskInput = ref<HTMLTextAreaElement | null>(null);
const nameField = ref<HTMLInputElement | null>(null);
// The title is derived from the task text until the operator edits it by hand.
const nameEdited = ref(false);
watch(text, (v) => {
  if (!nameEdited.value) title.value = taskNameFromText(v);
});

const helperOpen = ref(false);
function closeHelper(): void {
  helperOpen.value = false;
  taskInput.value?.focus();
}
function onHelper(name: string): void {
  text.value = prependHelper(text.value, name);
}
function onHelpersBtn(): void {
  if (native.value) explainBlocked(t('agents.native.managedOnly'));
  else helperOpen.value = !helperOpen.value;
}
const dictation = useDictationField({ el: () => taskInput.value, value: text });
// Файли: the first repository's checkout on this machine — the tree a worktree is cut from. A
// multi-repo session starts in its session folder, where a repo-relative path names nothing.
// Without that tree the picker still offers this machine's folders (absolute paths).
const filesSource = computed(() =>
  localProject.value?.localRepoPath && !linked.value.length ? { kind: 'project' as const, id: localProject.value.id } : null,
);
const mention = useFileMention({ el: () => taskInput.value, value: () => text.value, set: (v) => (text.value = v), enabled: () => true });
function onTaskKeydown(e: KeyboardEvent): void {
  dictation.onKeydown(e);
  if (e.defaultPrevented) return;
  if (e.key === '/' && text.value === '' && onBoard.value) {
    if (native.value) {
      explainBlocked(t('agents.native.managedOnly'));
    } else {
      e.preventDefault();
      helperOpen.value = true;
      return;
    }
  }
  mention.onKeydown(e);
}

const {
  images,
  error: imageError,
  reading: imagesReading,
  onPaste,
  onDrop,
  remove: removeImage,
  clear: clearImages,
  addFiles,
} = useImageAttach();
const fileInput = ref<HTMLInputElement | null>(null);
function onFilePick(e: Event): void {
  const input = e.target as HTMLInputElement;
  if (input.files) void addFiles(input.files);
  input.value = '';
}
function onImageBtn(): void {
  if (native.value) explainBlocked(t('agents.native.managedOnly'));
  else fileInput.value?.click();
}
// A native launch sends no images: an image pasted or dropped there is refused with the reason;
// pasted text goes in as usual. Jira and Plane get no images either.
function onPasteEvent(e: ClipboardEvent): void {
  if (onBoard.value && !native.value) {
    void onPaste(e);
    return;
  }
  const items = [...(e.clipboardData?.items ?? [])];
  if (!items.some((it) => it.kind === 'file' && it.type.startsWith('image/'))) return;
  if (!items.some((it) => it.kind === 'string' && it.type === 'text/plain')) e.preventDefault();
  if (native.value) explainBlocked(t('agents.native.managedOnly'));
}
function onDropEvent(e: DragEvent): void {
  if (onBoard.value && !native.value) {
    void onDrop(e);
    return;
  }
  if (native.value && [...(e.dataTransfer?.files ?? [])].some((f) => f.type.startsWith('image/'))) explainBlocked(t('agents.native.managedOnly'));
}
// A context's images read after the editor opened (a design's screens, a prototype's pages).
const imagesLoading = ref(false);
const imagesFailed = ref<string | null>(null);
const imagesSkipped = ref<SkippedImage[]>([]);
const imagesPhase = useLoadPhase(() => imagesLoading.value);
const imagesNote = computed(() => (imagesFailed.value ? t('taskEditor.imagesFailed', { error: imagesFailed.value }) : ''));

// ── Opening ─────────────────────────────────────────────────────────────────
const reading = ref(false);
const readPhase = useLoadPhase(() => reading.value);
const error = ref<string | null>(null);
const targets = useTrackerTargets(() => request.value?.tracker?.kind);
// A request whose hooks act on the written card (Синергія's pushed branch and closed session, a
// slip's taken run and filed findings) has nothing to act on in Jira or Plane: «Дошка» only.
const boardOnly = computed(() => !!(request.value?.before || request.value?.after || request.value?.onCreated));
// «Дошка» is the target unless «Куди» says Jira or Plane.
const onBoard = computed(() => targets.target.value === 'board');
// Every open is fresh; a late reply for an earlier one is dropped.
let generation = 0;

function defaultsOf(projectId: string | undefined) {
  if (!projectId) return undefined;
  return store.projects.find((p) => p.id === projectId) ?? projects.byId.get(projectId);
}

function draftKeyFor(req: TaskEditorRequest, c: Task | undefined): string | null {
  if (req.draftKey !== undefined) return req.draftKey;
  if (c) return taskDraftKey(c.id);
  const scope = repos.value[0] ?? workspaceAtOpen.value;
  return scope ? newTaskDraftKey(scope) : null;
}

// Fills the title, the text and the documents from the opener (a seed, a loaded document), then
// the draft typed over that same prefill: a draft that picked other documents reads those again.
// Unbound first, so the prefill is not stored as an edit.
function fillText(key: string | null, base: { title: string; text: string; docs?: DocChip[] | undefined }): void {
  draft.bind(null);
  docChips.reset(base.docs);
  const opened = docChips.stored();
  draft.bind(key, { title: base.title, description: base.text, docs: opened });
  if (docsDraft.value !== opened) docChips.restore(docsDraft.value);
  nameEdited.value = !!card.value || !!base.title || title.value !== taskNameFromText(text.value);
}

async function onOpen(): Promise<void> {
  const gen = ++generation;
  const req = props.request;
  if (!req) return;
  const userId = auth.user?.id ?? '';
  const stored = req.card ? (board.tasks.find((x) => x.id === req.card!.id) ?? req.card) : undefined;
  cardId.value = stored?.id ?? null;
  createdCard.value = undefined;
  afterOwed = false;
  createdHookFired = false;
  filedTarget = undefined;
  onCard = new WeakSet();
  loadedInsert = { ...req.insert };
  repoChoices.value = req.repoChoices;
  error.value = null;
  imagesFailed.value = null;
  imagesSkipped.value = [];
  helperOpen.value = false;
  docPickerOpen.value = false;
  deepTouched = false;
  // Unbound before the chips are cleared: a request that arrived with the open may have bound
  // this open's draft already, and the clearing must not be stored in it.
  draft.bind(null);
  docChips.reset();
  clearImages();
  folded.value = foldedAtOpen(req.origin, !!stored);
  // `anyWorkspace`: no workspace at all, so every workspace's projects are offered.
  workspaceAtOpen.value = req.anyWorkspace ? undefined : (req.workspaceId ?? store.selectedWorkspaceId);
  anyWorkspace.value = !!req.anyWorkspace && !stored;

  let f: TaskFields;
  if (stored) {
    f = fieldsFromCard(stored);
    // Ids the cloud list no longer holds (a deleted project) are dropped once it is an answer.
    f.repos = f.repos.filter((id, i) => i === 0 || !projects.listRead || projects.byId.has(id));
  } else {
    const seedRepos = req.seed?.repos ?? (store.selectedProjectId && !req.anyWorkspace ? [store.selectedProjectId] : []);
    f = newTaskFields(req.origin, { ...req.seed, repos: seedRepos }, defaultsOf(seedRepos[0]), userId);
  }
  apply(f);
  opened = stored ? { card: stored, fields: f } : undefined;
  fillText(req.load ? null : draftKeyFor(req, stored), { title: f.title, text: f.text });
  const checkoutMode = f.investigation || f.featurePort;
  mode.value = checkoutMode ? 'managed' : defaultLaunchMode(auth.provider, { synergy: !!req.managedOnly || !!stored?.synergyBranch || f.repos.length > 1 });
  if (checkoutMode) folded.value = false;
  void loadBranches(f.baseBranch || undefined, true);
  if (req.images?.length) void addFiles(req.images);
  targets.pending();
  void nextTick(() => (stored || f.title ? nameField.value : taskInput.value)?.focus());

  // The cloud list: the workspace's projects, members and trackers wait for it.
  if (!projects.listRead) {
    cloudReading.value = true;
    try {
      await projects.ensureList();
    } catch {
      /* offline: the local rows stand in */
    } finally {
      if (gen === generation) cloudReading.value = false;
    }
    if (gen !== generation) return;
  }
  void loadMembers(workspaceId.value);
  if (!stored && !boardOnly.value) targets.reset(workspaceId.value);
  // «Документ» lists the workspace's documents for a new card only: a card's `source` is frozen.
  if (!stored) void handover.load(workspaceId.value);
  if (req.loadImages) void readImages(gen, req.loadImages);
  if (req.load) await readText(gen, req);
}

async function readText(gen: number, req: TaskEditorRequest): Promise<void> {
  reading.value = true;
  try {
    const got = await req.load!();
    if (gen !== generation) return;
    if (got.repos?.length) repos.value = [...got.repos];
    if (got.repoChoices) repoChoices.value = got.repoChoices;
    if (got.deepAnalysis !== undefined) setModes(withDeepAnalysis(modes.value, got.deepAnalysis));
    loadedInsert = { ...loadedInsert, ...got.insert };
    title.value = got.title ?? title.value;
    text.value = got.text ?? text.value;
    fillText(draftKeyFor(req, undefined), { title: title.value, text: text.value, docs: got.docs });
  } catch (e) {
    if (gen === generation) error.value = errorText(e);
  } finally {
    if (gen === generation) reading.value = false;
  }
}

async function readImages(gen: number, load: () => Promise<LoadedImages>): Promise<void> {
  imagesLoading.value = true;
  try {
    const { files, skipped } = await load();
    if (gen !== generation) return;
    imagesSkipped.value = skipped ?? [];
    await addFiles(files);
  } catch (e) {
    if (gen === generation) imagesFailed.value = errorText(e);
  } finally {
    if (gen === generation) imagesLoading.value = false;
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) void onOpen();
    else {
      generation += 1;
      dictation.cancel();
      helperOpen.value = false;
      mention.open.value = false;
      docPickerOpen.value = false;
      conflict.value = undefined;
      draft.bind(null);
    }
  },
  { immediate: true },
);
// Another request while open: the same flow (a test run's picks changed its title and text)
// refills those; anything else is a fresh open.
watch(
  () => props.request,
  (next, prev) => {
    if (!props.modelValue || !next || next === prev) return;
    if (prev && next.origin === prev.origin && next.card?.id === prev.card?.id && next.draftKey === prev.draftKey && !cardId.value) {
      title.value = next.seed?.title ?? '';
      text.value = next.seed?.text ?? '';
      fillText(draftKeyFor(next, undefined), { title: title.value, text: text.value });
      if (next.images !== prev.images) {
        clearImages();
        if (next.images?.length) void addFiles(next.images);
      }
      return;
    }
    void onOpen();
  },
);
onBeforeUnmount(() => {
  generation += 1;
});

// ── «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md) ──────────────
// A new card's only: an edited card's documents are its frozen `source` (decision 16).
const docsOffered = computed(() => !card.value);
watch(workspaceId, (ws, was) => {
  if (props.modelValue && docsOffered.value && ws !== was) void handover.load(ws);
});
function platformOf(id: string) {
  return projects.byId.get(id)?.platform ?? store.projects.find((p) => p.id === id)?.platform;
}
const docGroups = computed(() =>
  handoverGroups(
    handover.docs.value,
    repos.value.map((id) => ({ id, platform: platformOf(id) })),
    handover.refs.value,
  ),
);
// The handoffs and requests for this card that nobody took and that are not on it yet (decision 4).
const docsFresh = computed(() => (handover.loading.value ? 0 : docGroups.value.here.filter((d) => !d.takenBy.length && !chips.value.some((c) => c.key === d.key)).length));
// Paths of listed documents the text names (decision 7).
const namedDocs = computed(() => (docsOffered.value ? docsNamedIn(text.value, handover.docs.value, chips.value.map((c) => c.doc)) : []));

function chipLabel(c: DocChip): string {
  const { doc } = c;
  const at = doc.from.kind === 'base' ? (c.sha ?? doc.from.sha) : c.sha;
  return [doc.projectId ? projectName(doc.projectId) : c.folder, doc.path, `${doc.from.branch}${at ? `@${at}` : ''}`].filter(Boolean).join(' · ');
}

// A document read: it names a card that has no name yet, and a request asks for deep analysis
// while the operator has not touched that box (decisions 5 and 15).
function onChipRead(c: DocChip): void {
  if (!nameEdited.value && !text.value.trim() && c.content !== undefined && chips.value[0]?.key === c.key) title.value = docTaskTitle(c.doc.path, c.content);
  if (!deepTouched && !deepAnalysis.value && docTaskFraming(c.doc.path) === 'apiRequest' && !investigation.value && !marketer.value && !featurePort.value) setModes(withDeepAnalysis(modes.value, true));
}
function addDoc(doc: HandoverDoc): void {
  void docChips.add(doc, onChipRead);
}
function toggleDoc(d: DocPick): void {
  if (chips.value.some((c) => c.key === d.key)) docChips.remove(d.key);
  else addDoc({ projectId: d.projectId, path: d.path, from: d.from });
}

// ── What may be done ────────────────────────────────────────────────────────
const launchOffered = computed(() => request.value?.launchable !== false && onBoard.value);
const unboundRepo = computed(() => repos.value.find((id) => !store.projects.find((p) => p.id === id)?.localRepoPath));
const loading = computed(() => reading.value || cloudReading.value || imagesLoading.value || imagesReading.value > 0 || docChips.reading.value);
// A document that could not be read is not dropped from the card silently: it is removed by hand.
const docsUnread = computed(() => chips.value.some((c) => !!c.error));
// A card needs a project the cloud can check membership against; the publish hatch below is the
// way out of a local-only one.
const needsPublish = computed(() => onBoard.value && !!firstRepo.value && projects.listRead && !projects.byId.has(firstRepo.value));
const canSave = computed(() => {
  if (loading.value || docsUnread.value || !title.value.trim()) return false;
  if (!onBoard.value) return targets.trackerReady.value;
  return !fieldsProblem(fields.value) && !needsPublish.value;
});
// Why «Запустити» cannot act here, or '' when it can.
const launchBlock = computed(() => {
  if (!repos.value.length) return t('repos.pickOne');
  if (unboundRepo.value) return repos.value.length > 1 ? t('repos.bindOne', { project: projectName(unboundRepo.value) }) : t('agents.hints.bind');
  const userId = auth.user?.id ?? '';
  if (assigneeId.value && assigneeId.value !== userId) return t('taskEditor.launchOther');
  if (card.value && !canRunTask(card.value, userId)) return t('taskEditor.launchOther');
  if (card.value && isActive(card.value)) return t('taskEditor.launchActive');
  if (!text.value.trim() && !chips.value.length) return t('taskEditor.footDescribe');
  if (investigation.value && accessBlock.value) return accessBlock.value;
  return '';
});
const canLaunch = computed(() => canSave.value && launchOffered.value && !launchBlock.value);
const staleCard = computed(() => !!card.value && isStaleTask(card.value, now.value));
const footNote = computed(() => {
  if (staleCard.value) return t('taskEditor.staleNote');
  if (docsUnread.value) return t('taskEditor.docs.unreadNote');
  if (launchOffered.value && launchBlock.value) return launchBlock.value;
  return request.value?.footNote ?? '';
});
// The single repository is not bound on this machine: the wizard connects it (clone or a folder).
const bindable = computed(() => launchOffered.value && repos.value.length === 1 && !!unboundRepo.value && !error.value);
function bindRepo(): void {
  const id = unboundRepo.value;
  if (id) onb.openWizard({ mode: 'connect', projectId: id, doneLabel: t('taskEditor.bindDone'), onDone: () => undefined });
}

function canForceStop(c: Task): boolean {
  if (!isActive(c)) return false;
  return (!!auth.user && c.assigneeId === auth.user.id) || projects.isOwner(c.projectId);
}

// ── Submitting ──────────────────────────────────────────────────────────────
const pressed = ref<'save' | 'launch'>('save');
const submitAction = useAsyncAction((launch: boolean) => (onBoard.value ? fileCard(launch) : fileIssue()), {
  onError: (e) => (error.value = errorText(e)),
});
const keeping = ref<'mine' | 'theirs'>('mine');
const settleAction = useAsyncAction(
  async () => {
    const c = conflict.value;
    if (!c || !opened) return;
    const settled = settleConflict(formNow(), opened, c.current, c.fields, keeping.value);
    opened = settled.base;
    if (keeping.value === 'theirs') show(settled.now);
    await fileCard(c.launch);
  },
  {
    onError: (e) => {
      conflict.value = undefined;
      error.value = errorText(e);
    },
  },
);
function onKeep(side: 'mine' | 'theirs'): void {
  keeping.value = side;
  void settleAction.run();
}
const submitting = computed(() => submitAction.busy.value || settleAction.busy.value);
const conflictRows = computed<ConflictRow[] | undefined>(() => {
  const c = conflict.value;
  if (!c) return undefined;
  const mine = shapedFields(c.mine);
  const theirs = shapedFields(fieldsFromCard(c.current));
  // The rest of `c.fields` is settled by the same answer, but there is nothing to choose between.
  return visibleConflicts(mine, theirs, c.fields).map((field) => ({ field, label: fieldLabel(field), theirs: fieldText(theirs, field), mine: fieldText(mine, field) }));
});
function fieldLabel(field: TaskField): string {
  const labels: Record<TaskField, string> = {
    title: t('taskEditor.nameLabel'),
    text: t('taskEditor.taskLabel'),
    type: t('taskEditor.cardType.label'),
    model: t('taskEditor.model'),
    effort: t('taskEditor.effort'),
    repos: t('repos.label'),
    prefix: t('taskEditor.typeLabel'),
    branchSlug: t('taskEditor.branch'),
    baseBranch: t('taskEditor.conflict.baseBranch'),
    worktree: t('taskEditor.worktreeLabel'),
    estimate: t('taskEditor.estimate'),
    hidden: t('taskEditor.hiddenLabel'),
  };
  return labels[field];
}
// A field's value in the words the form uses for it; '' is a blank one.
function fieldText(f: TaskFields, field: TaskField): string {
  switch (field) {
    case 'type':
      return cardTypeName(fieldsCardType(f));
    case 'model':
      return f.model ? (modelPickOptions.value.find((o) => o.value === f.model)?.label ?? f.model) : t('taskEditor.defaultOption');
    case 'effort':
      return f.effort ? t(effortLabelKey(f.effort)) : t('taskEditor.defaultOption');
    case 'repos':
      return repoNames(f.repos, projectName);
    case 'baseBranch':
      return f.baseBranch || t('taskEditor.defaultOption');
    case 'worktree':
    case 'hidden':
      return f[field] ? t('taskEditor.conflict.on') : t('taskEditor.conflict.off');
    case 'estimate':
      return f.estimate.trim() || t('taskEditor.estimatePlaceholder');
    default:
      return f[field].trim();
  }
}
const publishInto = ref('');
const workspaceOptions = computed(() => projects.workspaces.map((w) => ({ value: w.id, label: w.name })));
// A publish is permanent, so it is asked for explicitly. It reuses the LOCAL project id, so
// bindings, sessions and worktrees survive (stores/projects.ts publish()).
const publishAction = useAsyncAction(
  async () => {
    const row = localProject.value;
    if (!row || !publishInto.value) return;
    error.value = null;
    await projects.publish(row, publishInto.value);
    await submit(false);
  },
  { onError: (e) => (error.value = errorText(e)) },
);
const deleteAction = useAsyncAction(async () => {
  const c = card.value;
  if (!c) return;
  const ok = await confirmAction({
    title: t('confirmations.deleteCard'),
    message: t('agents.notify.deleteCard', { title: c.title }),
    confirmLabel: t('confirmations.label.delete'),
  });
  if (ok && (await board.deleteTask(c.id))) close(false);
});
// The editor is locked (persistent, fields inert, every button down) while anything writes.
const locked = computed(() => submitting.value || publishAction.busy.value || deleteAction.busy.value);

async function submit(launch: boolean): Promise<void> {
  pressed.value = launch ? 'launch' : 'save';
  // The phrase being spoken belongs to the task: it lands before the form is read.
  await dictation.beforeSubmit();
  if (launch ? !canLaunch.value : !canSave.value) return;
  await submitAction.run(launch);
}

function onEditorKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    if (canLaunch.value && !locked.value) void submit(true);
  }
}

// The form as a save reads it. A card this form just created keeps its documents in the
// description on a retry.
function formNow(): TaskFields {
  return { ...fields.value, text: docChips.description(text.value) };
}

// The whole form, the title and the text too: what the operator chose or what the server answered.
function show(f: TaskFields): void {
  nameEdited.value = true;
  if (docChips.description(text.value) !== f.text) {
    docChips.reset();
    text.value = f.text;
  }
  title.value = f.title;
  apply(f);
  // Their type or repositories may rule out the harness this form was going to launch in.
  if (modeBlockReason(mode.value)) mode.value = 'managed';
}

// Writes the operator's edit onto the stored card and shows the row the server answered with. A
// field two people changed, or for a launch any content somebody else changed, opens the question
// instead: `undefined`, and nothing was written.
async function saveCard(base: TaskFormBase, launch: boolean): Promise<Task | undefined> {
  const mine = formNow();
  const saved = await board.saveTask(base.card, (current) => {
    const edit = mergeTaskEdit(mine, base, current, launch);
    if (!edit.conflicts.length) return edit.patch;
    conflict.value = { launch, current, fields: edit.conflicts, mine };
    return undefined;
  }, launch);
  if (!saved) return undefined;
  conflict.value = undefined;
  draft.discard();
  const first = firstRepo.value;
  const f = fieldsFromCard(saved);
  // A card without a base of its own: the picker keeps showing the default it opened with.
  f.baseBranch ||= baseBranch.value;
  show(f);
  opened = { card: saved, fields: f };
  if (firstRepo.value !== first) void loadBranches(saved.branch, true);
  draft.bind(taskDraftKey(saved.id));
  return saved;
}

async function fileCard(launch: boolean): Promise<void> {
  const req = request.value;
  const userId = auth.user?.id;
  if (!req) return;
  if (!userId) throw new Error(t('taskEditor.loginFirst'));
  error.value = null;
  const problem = fieldsProblem(fields.value);
  if (problem === 'estimate') throw new Error(t('taskEditor.estimateInvalid'));
  if (problem) return;
  const fresh = images.value.filter((img) => !onCard.has(img));
  let c = card.value;
  if (!c) {
    const source = docChips.sources();
    const extra = { ...loadedInsert, ...(source.length ? { source } : {}), ...(req.before ? await req.before() : {}) };
    const made = await board.createTask(taskInsertFromFields(formNow(), extra), fresh.map(imageToFile), req.origin);
    if (!made) throw new Error(t('taskEditor.createFailed'));
    c = made;
    createdCard.value = made;
    cardId.value = made.id;
    for (const img of fresh) onCard.add(img);
    opened = { card: made, fields: formNow() };
    afterOwed = true;
    // The card holds the text now; a retry edits it, so further edits are its draft.
    draft.discard();
    draft.bind(taskDraftKey(made.id));
    if (!createdHookFired) {
      createdHookFired = true;
      req.onCreated?.(made);
    }
  } else {
    const saved = await saveCard(opened!, launch);
    if (!saved) return;
    c = saved;
    if (created.value) createdCard.value = saved;
    if (fresh.length && (await board.addTaskImages(c.id, fresh.map(imageToFile)))) for (const img of fresh) onCard.add(img);
  }
  if (afterOwed) {
    await req.after?.(c);
    await req.record?.({ kind: 'board', taskId: c.id });
    afterOwed = false;
  }
  draft.discard();
  if (!launch) {
    const wasNew = created.value;
    close(false);
    if (wasNew) reveal(c);
    return;
  }
  const runtime = nativeRuntimeFor(mode.value);
  let session;
  try {
    session = await api.createSessionFromTask(
      c.id,
      runtime ? undefined : images.value.map((i) => ({ data: i.data, mimeType: i.mimeType })),
      runtime,
      investigation.value ? ticked.value : undefined,
    );
  } catch (e) {
    // The card is saved either way; the editor stays open on it, so a retry launches the same card.
    throw new Error(launchErrorText(t, e));
  }
  close(false);
  // A multi-repo session is listed under its workspace only: revealSession moves the scope there.
  store.revealSession(session);
  overlay.close();
  if (router.currentRoute.value.name !== 'agents') void router.push({ name: 'agents' });
}

// Jira or Plane: the issue first, then the opener's record of it; a refused record keeps the
// issue, and a retry records it again instead of filing a second one.
async function fileIssue(): Promise<void> {
  const req = request.value;
  if (!req) return;
  error.value = null;
  filedTarget ??= await targets.createIssue(title.value.trim(), docChips.description(text.value), req.tracker?.labels ?? []);
  if (!filedTarget) return;
  await req.record?.(filedTarget);
  const dest = filedTarget;
  draft.discard();
  close(false);
  if (dest.kind !== 'board') store.notify(t(dest.kind === 'jira' ? 'taskEditor.filedJira' : 'taskEditor.filedPlane', { key: dest.key }), 'info');
}

// After «Створити» the operator stays where they were (decision 7): «Агенти» shows its own card
// in «Задачі», «Дошка» shows the card in its column, everywhere else a toast offers «Відкрити».
function reveal(c: Task): void {
  const req = request.value;
  const mine = !!auth.user && c.assigneeId === auth.user.id;
  const here = router.currentRoute.value.name;
  if (req?.origin === 'board' && here === 'board' && !c.hidden) return;
  if (req?.origin === 'agents' && here === 'agents' && mine) {
    store.setBucket('tasks');
    return;
  }
  const message = req?.createdMessage?.(c) ?? t('taskEditor.created', { title: c.title, project: projectName(c.projectId) });
  store.notify(message, 'info', 6000, { label: t('taskEditor.open'), run: () => openCard(c, mine) });
}

// «Відкрити»: the operator's own card in «Задачі», anyone else's on «Дошка», opened there.
function openCard(c: Task, mine: boolean): void {
  overlay.close();
  if (mine) {
    const listed = store.selectedProjectId === c.projectId || (!store.selectedProjectId && store.selectedWorkspaceId === store.projectWorkspace[c.projectId]);
    if (!listed) store.selectProject(c.projectId);
    store.setBucket('tasks');
    void router.push({ name: 'agents' });
    return;
  }
  void router.push({ name: 'board', query: { task: c.id } });
}

function onForceStop(c: Task): void {
  close(false);
  request.value?.forceStop?.(c);
}

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(docChips.description(text.value));
    store.notify(t('taskEditor.copied'), 'info');
  } catch (e) {
    store.notify(errorText(e), 'error');
  }
}

function close(open: boolean): void {
  if (!open) emit('update:modelValue', false);
}
</script>

<style scoped lang="scss">
.task-editor__headmeta {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
}
.task-editor__spacer {
  flex: 1;
}
// The workspace name — the single context label in this head, centred by the two spacers.
.task-editor__ws {
  font-family: var(--k-font-ui);
  font-size: 13.5px;
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--k-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.task-editor__esc {
  font-size: 11.5px;
  color: var(--k-muted);
}

.task-editor {
  display: grid;
  grid-template-columns: 1fr 320px;
}
// Tight gutters: both columns stack a growing set of blocks, and every pixel decides whether the
// form fits a laptop window without scrolling its body.
.task-editor__main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 24px;
  border-right: 1px solid var(--k-line);
}
.task-editor__side {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 16px;
  padding: 18px 24px;
  background: var(--k-surface);
}

// The flush body supplies no padding of its own, so this strip carries the form's gutter.
.task-editor__publish {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--k-sp-3);
  padding: 16px 24px;
  border-top: 1px solid var(--k-line);
  background: var(--k-surface);
}
.task-editor__publish > p {
  flex: 1 0 100%;
}

.task-editor__label {
  font-family: var(--k-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-muted);
  margin-bottom: 8px;
}
.task-editor__label--strong {
  color: var(--k-text);
}
.task-editor__label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 8px;
}
.task-editor__label-row .task-editor__label {
  margin-bottom: 0;
}
// A section's name and the ⓘ that explains it: every name in the right column is one, so names
// with and without an ⓘ sit at the same height.
.task-editor__label-group {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 18px;
  margin-bottom: 8px;
}
.task-editor__label-group .task-editor__label,
.task-editor__label-row .task-editor__label-group {
  margin-bottom: 0;
}
// «Репозиторії й виконавець»: the two lists of one section, one under the other.
.task-editor__stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
// «Гілка» and the worktree it is checked out in, as one section.
.task-editor__branch {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.task-editor__hint-inline {
  font-size: 11px;
  color: var(--k-muted);
}

.task-editor__task {
  width: 100%;
  background: var(--k-surface);
  border: none;
  border-left: 2px solid var(--k-accent);
  border-radius: var(--k-r);
  color: var(--k-text);
  font-family: var(--k-font-mono);
  font-size: 13.5px;
  line-height: 1.7;
  padding: 12px 13px;
  resize: vertical;
  outline: none;
}
.task-editor__task::placeholder {
  color: var(--k-muted);
}
// The anchor the Хелпери panel hangs from.
.task-editor__task-wrap {
  position: relative;
}
.task-editor__dictate {
  margin-top: 6px;
}

.task-editor__attach {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.task-editor__attach-btn {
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
.task-editor__attach-btn:hover:not(:disabled):not(.task-editor__attach-btn--blocked) {
  border-color: var(--k-accent);
  color: var(--k-text);
}
// A «Керманич»-only control in a native «Режим»: shown, so the feature is findable, but inert.
.task-editor__attach-btn:disabled,
.task-editor__attach-btn--blocked {
  opacity: 0.5;
  cursor: default;
}
// «Документ»'s list hangs from its button.
.task-editor__doc-anchor {
  position: relative;
}
// The documents on the card, over «Завдання».
.task-editor__docs {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
}
.task-editor__doc {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: var(--k-bg);
  font-size: 12px;
  color: var(--k-text);
}
.task-editor__doc--error {
  border-color: var(--k-danger);
}
.task-editor__doc-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.task-editor__doc-state {
  flex: none;
  color: var(--k-muted);
  font-size: 11.5px;
}
.task-editor__doc--error .task-editor__doc-state {
  color: var(--k-danger);
}
.task-editor__doc-x {
  flex: none;
  padding: 0 2px;
  border: none;
  background: transparent;
  color: var(--k-muted);
  cursor: pointer;
}
.task-editor__doc-x:hover {
  color: var(--k-text);
}
// «Підтягнути … як документ»: a link-like button in the hint line.
.task-editor__pull {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-accent);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.task-editor__pull:hover {
  text-decoration: underline;
}
.task-editor__attach-note {
  font-size: 11.5px;
  color: var(--k-muted);
}
.task-editor__file {
  display: none;
}

.task-editor__name {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
.task-editor__run {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
// Native «Режим»: the selects take no pointer events, so hover and click land on the block.
.task-editor__run--blocked .k-select {
  pointer-events: none;
}
.task-editor__run--blocked:focus-visible {
  outline: 1px solid var(--k-accent);
  outline-offset: 2px;
}
.task-editor__duo {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.task-editor__no-models {
  margin-top: 14px;
}
.task-editor__name-input {
  width: 100%;
  background: var(--k-bg);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  color: var(--k-text);
  font-family: var(--k-font-mono);
  font-size: 13px;
  padding: 9px 11px;
  outline: none;
}
.task-editor__name-input::placeholder {
  color: var(--k-muted);
}
.task-editor__name-input:focus {
  border-color: var(--k-accent);
}
.task-editor__hint {
  margin: 7px 0 0;
  font-family: var(--k-font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--k-muted);
  overflow-wrap: anywhere;
}
.task-editor__hint--error {
  color: var(--k-danger);
}
.task-editor__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}

// «Гілка» and «Оцінка, год»: a text input with the box's frame and focus ring.
.task-editor__box {
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 10px 12px;
  font-family: var(--k-font-mono);
  font-weight: 500;
  font-size: 13px;
  color: var(--k-text);
}
.task-editor__box--edit {
  display: flex;
  align-items: baseline;
  cursor: text;
}
.task-editor__box--edit:focus-within {
  border-color: var(--k-accent);
}
// The prefix chip (KSelect `inline`), a slash, then the slug input — the branch in the order it
// lands. The chip is taller than a line of text, so the box trades vertical padding for it.
.task-editor__box--prefixed {
  align-items: center;
  padding: 8px 12px 8px 8px;
}
.task-editor__branch-slash {
  flex: none;
  padding: 0 5px 0 6px;
  color: var(--k-muted);
}
.task-editor__box-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 0;
  outline: none;
  color: inherit;
  font: inherit;
}
.task-editor__box-input::placeholder {
  color: var(--k-muted);
  font-weight: 400;
}

// «Параметри запуску ▸»: the folded launch parameters, one line that opens them.
.task-editor__fold {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0;
  background: transparent;
  border: 0;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
.task-editor__fold-line {
  padding: 10px 12px;
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  font-family: var(--k-font-mono);
  font-size: 12.5px;
  color: var(--k-text);
  overflow-wrap: anywhere;
}
.task-editor__fold:hover .task-editor__fold-line,
.task-editor__fold:focus-visible .task-editor__fold-line {
  border-color: var(--k-accent);
}

.task-editor__seg {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  background: var(--k-line-strong);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  overflow: hidden;
}
// Labels of uneven length (`Керманич` beside `omp`): each starts at its own width, and a row that
// runs out of room wraps rather than truncating a label.
.task-editor__seg--fit .task-editor__seg-btn {
  flex: 1 0 auto;
}
.task-editor__seg-btn {
  flex: 1;
  min-width: 0;
  padding: 7px 8px;
  background: var(--k-bg);
  border: 0;
  color: var(--k-muted);
  font-family: var(--k-font-mono);
  font-weight: 500;
  font-size: 12px;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.task-editor__seg-btn:hover:not(.task-editor__seg-btn--blocked):not(:disabled) {
  color: var(--k-text);
}
.task-editor__seg-btn--blocked,
.task-editor__seg-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.task-editor__seg-btn--active {
  background: var(--k-accent);
  color: var(--k-on-accent);
}

.task-editor__block {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
// A checkbox and the ⓘ that explains it, on one line.
.task-editor__check-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.task-editor__qa {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.task-editor__qa-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.task-editor__from {
  display: flex;
  align-items: center;
  gap: 10px;
}
.task-editor__from-label {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--k-muted);
}
.task-editor__from :deep(.k-select) {
  flex: 1;
  min-width: 0;
}
.task-editor__from :deep(.k-select__input) {
  background: var(--k-bg);
  font-size: 12.5px;
  padding: 8px 10px;
  width: 100%;
  min-width: 0;
}

.task-editor__foot {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
}
.task-editor__foot-hint {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
.task-editor__foot-hint--warn {
  color: var(--k-warning);
}
.task-editor__bind {
  flex: none;
  padding: 5px 9px;
  background: transparent;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  color: var(--k-text);
  font-size: 11.5px;
  cursor: pointer;

  &:hover:not(:disabled) { border-color: var(--k-accent); }
  &:disabled { opacity: 0.5; cursor: default; }
}
.task-editor__kbd {
  margin-left: var(--k-sp-2);
}
</style>
