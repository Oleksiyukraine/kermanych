<template>
  <main class="agents">
    <!-- Nothing to work with on this machine yet: the first-run welcome leads the way
         (docs/specs/2026-11-18-first-run-and-project-wizard.md, decision 2). -->
    <WelcomeScreen v-if="showWelcome" />

    <!-- Nothing in scope — neither a workspace nor a project — so the rail invites a choice. -->
    <div v-else-if="!store.selectedProjectId && !store.selectedWorkspaceId" class="agents__blank">
      <div class="agents__blank-eyebrow mono">{{ t('agents.blank.eyebrow') }}</div>
      <p class="agents__blank-text">{{ t('agents.blank.text') }}</p>
    </div>

    <div v-else class="agents__content" ref="contentEl" :class="{ 'agents__content--resizing': resizing || splitResizing }">
      <!-- BOARD — one card per session in scope: one project, or every project of a workspace -->
      <section ref="boardEl" class="agents__board" :style="{ width: detailWidth + 'px' }">
        <header class="agents__board-head">
          <!-- «Карта агентів»: every agent on this machine and what it spawned, in place of the
               chat (spec docs/specs/2026-10-22-agent-map.md). The count is machine-wide, so an
               agent working outside this scope is never quiet. A toggle: pressed while open.
               It takes the place of the bucket's name and count: the tab row below shows
               both on the selected bucket, and the board gets a row back. -->
          <button
            type="button"
            class="agents__map-btn"
            :class="{ 'agents__map-btn--on': mapOpen }"
            :aria-pressed="mapOpen"
            @click="toggleAgentMap()"
          >
            <span class="agents__map-btn-label"><span aria-hidden="true">◈</span> {{ t('agents.map.title') }}</span>
            <span class="agents__map-btn-count mono">{{ t('agents.map.activeCount', activeAgents) }}</span>
          </button>
          <div class="agents__board-controls">
            <!-- A task starts from the scope itself: a project preselects its repository, a
                 workspace lets the launcher's «Репозиторії» pick one or several
                 (docs/specs/2026-12-05-multi-repo-tasks.md, decision 3).
                 A split button: the main half is the plain «Нова задача», ▾ offers the other
                 ways to start one — today «Глибокий аналіз». -->
            <KSplitButton
              :label="t('agents.board.newTask')"
              :menu-label="t('agents.board.newTaskMenu')"
              :items="newTaskModes"
              @click="openLauncher()"
              @select="onNewTaskMode"
            />
          </div>
        </header>

        <!-- TABS + SEARCH — sticky at the top of the scrolling column, so they stay reachable
             while the cards move under them. The tabs choose the bucket (lib/buckets.ts); they
             live here, on the list they filter, rather than in the sidebar, so focus mode can
             hide the sidebar without taking the filter with it (spec
             docs/specs/2026-10-29-agents-tab-and-focus-mode.md). Counts only on «Агенти» and
             «Задачі»: work waiting, not the size of the archive.
             The search is a magnifier until asked for. Its field drops under the tabs and
             stays open while it holds a query — a narrowed list always shows why it is narrow;
             empty, it folds on blur. Esc or the magnifier again clears and folds it. It
             narrows the ROWS only: the tab still counts its whole bucket, and «знайдено N з M»
             is where the matched figure is stated. -->
        <div class="agents__filter">
          <div class="agents__tabs-row">
            <KSubNav
              class="agents__tabs"
              :model-value="store.selectedBucket"
              :items="bucketTabs"
              :aria-label="t('agents.board.tabsAria')"
              @update:model-value="onBucketTab"
            />
            <KIconButton
              class="agents__search-btn"
              :active="searchShown"
              :title="searchShown ? t('agents.board.searchClose') : t('agents.board.searchOpen')"
              @click="toggleSearch"
            ><KIcon name="search" /></KIconButton>
          </div>
          <div
            v-if="searchShown"
            class="agents__search"
            @focusout="onSearchFocusOut"
            @keydown.esc.stop.prevent="closeSearch"
          >
            <KField
              ref="searchField"
              v-model="query"
              class="agents__search-field"
              type="search"
              :placeholder="t('agents.board.searchPlaceholder')"
            />
            <span v-if="filtering" class="agents__search-count mono">
              {{ t('agents.board.searchCount', { n: matchedCount, total: boardCount }) }}
            </span>
          </div>
        </div>
        <!-- Under a project, the tasks of several repositories it is one of are left out: they
             are listed under the workspace only, one row for all their repositories
             (docs/specs/2026-12-05-multi-repo-tasks.md, decision 4 as amended on 2026-12-07).
             This row says the tab has some and opens the workspace that lists them. -->
        <button
          v-if="sharedHere"
          type="button"
          class="agents__shared mono"
          v-tip="t('agents.board.sharedTip')"
          @click="store.selectWorkspace(store.selectedWorkspaceId)"
        >{{ t('agents.board.sharedHint', { n: sharedHere }) }}</button>

        <!-- THE LIST — one flat, windowed run of rows: under «Задачі» my cloud backlog cards
             first, then the note about whatever stranded pre-cutover local rows follow, then
             the session cards. Flat because it is VIRTUALISED — only the pages around the fold
             are mounted and two spacers stand in for the rest, which a nest of
             group-then-cards blocks cannot express. `data-vkey` on every row is how
             useVirtualList finds a height and whose it is. -->
        <div v-if="boardItems.length" ref="listEl" class="agents__cards">
          <div class="agents__pad" aria-hidden="true" :style="{ height: listWindow.padTop + 'px' }"></div>
          <div v-for="item in visibleItems" :key="item.key" class="agents__vrow" :data-vkey="item.key">
            <!-- Which project a run of cards belongs to; rendered only under a workspace scope. -->
            <div
              v-if="item.kind === 'group'"
              class="agents__group-label mono"
              :class="{ 'agents__group-label--lead': item.lead }"
            >{{ item.name }}</div>
            <!-- Whatever survived the publication pass: rows whose project has no cloud row at
                 all, so there is nothing for a card to point at. Only under «Задачі» — in every
                 other bucket these are ordinary local sessions. -->
            <p v-else-if="item.kind === 'note'" class="agents__note agents__note--stranded mono">
              {{ t('agents.board.stranded') }}
            </p>
            <!-- `branch` is deliberately EMPTY for a card, and must stay empty: KSessionCard
                 heads the card with `branch || title`, so anything passed wins over the title.
                 A card's `branch` is its BASE branch («Базова гілка»), seeded from the project
                 default — passing it made every card in the inbox read «main» and hid the
                 title in the ✕ tooltip. A BACKLOG card has no branch of its own to name; the
                 session cards do, which is why they pass theirs. -->
            <KSessionCard
              v-else-if="item.kind === 'card'"
              :repos="reposLabel(taskRepoIds(item.card))"
              :branch="''"
              :title="item.card.title"
              :time="renderTime(t, relativeTime(item.card.updatedAt, now))"
              :status="item.card.status"
              :status-line="markdownPreview(item.card.description)"
              :model="item.card.model"
              :deep-analysis="item.card.deepAnalysis"
              :marketer="item.card.marketer"
              :auto-run="item.card.autoRun"
              :needs-decision="cardDecisionReason(t, item.card)"
              :not-needed="cardNotNeededReason(t, item.card)"
              :selected="false"
              :draft="hasDraft(taskDraftKey(item.card.id))"
              :pending="cardDelete.busyFor(item.card.id)"
              removable
              :remove-title="t('agents.board.removeTask', { title: item.card.title })"
              @click="openLauncher(item.card)"
              @remove="onDeleteCard(item.card)"
            />
            <!-- A discussion/review branch sits right under its agent (boardRows/agentsOrder
                 keep it there) and draws as its fork: indented, tied back by an elbow. -->
            <KSessionCard
              v-else-if="item.kind === 'session'"
              :repos="reposLabel(sessionRepoIds(item.session))"
              :fork="item.fork"
              :fork-continues="item.forkContinues"
              :branch="item.session.branch"
              :title="item.session.name"
              :time="renderTime(t, relativeTime(item.session.lastActivityAt, now))"
              :status="item.session.status"
              :status-line="cardLine(item.session)"
              :model="item.session.model"
              :harness="item.session.kind === 'task' ? undefined : sessionLaunchMode(item.session)"
              :deep-analysis="item.session.deepAnalysis"
              :marketer="item.session.marketer"
              :minion="item.session.minion"
              :schedule="item.session.schedule?.name"
              :needs-decision="sessionDecisionReason(t, item.session)"
              :not-needed="sessionNotNeededReason(t, item.session)"
              :usage="item.session.usage"
              :selected="store.selectedSessionId === item.session.id"
              :removable="item.session.kind === 'task'"
              :browsing="sessionBrowser.agentLive.has(item.session.id)"
              :draft="store.selectedSessionId !== item.session.id && hasDraft(sessionDraftKey(item.session.id))"
              :findings="item.session.openFindings ?? 0"
              :pending="isSessionPending(item.session.id) || deleteAction.busyFor(item.session.id)"
              :session="item.session"
              :loop="prLoop.states[item.session.id]"
              :repo-loops="repoLoops[item.session.id] ?? NO_REPO_LOOPS"
              :remove-title="t('agents.board.removeStranded', { name: item.session.name })"
              @click="onRowClick(item.session)"
              @remove="onDeleteStranded(item.session)"
            />
          </div>
          <div class="agents__pad" aria-hidden="true" :style="{ height: listWindow.padBottom + 'px' }"></div>
        </div>
        <!-- Before the socket snapshot (and, under «Задачі», the cloud backlog read) an empty
             list is «not loaded», not «empty»: card skeletons, and never `emptyText`. -->
        <KSkeleton v-else-if="boardPhase === 'skeleton'" variant="card" :rows="4" />
        <template v-else-if="boardPhase === 'ready'">
          <p v-if="backlogError" class="agents__error" role="alert">{{ backlogError }}</p>
          <div v-else class="agents__empty mono">{{ emptyText }}</div>
        </template>
      </section>

      <!-- RESIZER — drag the seam to widen / narrow the chat section -->
      <div
        class="agents__resizer"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('agents.board.resizeAria')"
        :aria-valuenow="Math.round(detailWidth)"
        :aria-valuemin="MIN_DETAIL"
        tabindex="0"
        v-tip="t('agents.board.resizeTip')"
        @pointerdown="startResize"
        @keydown="onResizeKeydown"
      ></div>

      <!-- DETAIL — the full panel for the selected session -->
      <aside class="agents__detail">
        <AgentMap
          v-if="mapOpen"
          :focus-id="mapFocus.id"
          :unfold-focus="mapFocus.unfold"
          :selected-session-id="store.selectedSessionId"
          :session-line="cardLine"
          @open-session="onMapOpenSession"
          @close="mapOpen = false"
        />
        <template v-else-if="selectedSession">
        <!-- CONSOLIDATED HEADER — identity on the left, live status + controls on the right.
             One bar for the whole chat column: the embedded KPanel runs `bare`, so this is the
             only place the session's dot, name, branch, harness and actions appear. -->
        <div class="agents__detail-bar">
          <div class="agents__detail-id">
            <!-- A forked branch names the agent it hangs off, and opens it. -->
            <button
              v-if="parentOfSelected"
              type="button"
              class="agents__detail-parent"
              v-tip="t('agents.detail.openParent')"
              :aria-label="t('agents.detail.openParentAria', { name: parentOfSelected.name })"
              @click="store.selectSession(parentOfSelected.id)"
            >
              <span class="agents__detail-parent-mark" aria-hidden="true">↑</span>
              <span class="agents__detail-parent-name mono">{{ parentOfSelected.branch || parentOfSelected.name }}</span>
            </button>
            <KStatusDot :status="selectedSession.status" />
            <input
              v-if="renaming"
              ref="renameInput"
              v-model="renameDraft"
              class="agents__detail-rename"
              :aria-label="t('agents.detail.renameAria')"
              @keydown.enter.prevent="commitRename"
              @keydown.esc.prevent.stop="cancelRename"
              @blur="commitRename"
            />
            <span
              v-else
              class="agents__detail-name"
              :class="{ 'agents__detail-name--pending': renameOnScreen && sessionName.pending.value }"
              v-tip="t('agents.detail.renameHint')"
              @dblclick="startRename"
            >{{ shownName }}</span>
            <KTag v-if="selectedSession.branch" class="agents__detail-branch">⑂ {{ selectedSession.branch }}</KTag>
            <KAnalysisMark v-if="selectedSession.deepAnalysis" />
            <KMarketerMark v-if="selectedSession.marketer" />
              <KMinionMark v-if="selectedSession.minion" kind="running" />
            <KScheduleMark v-if="selectedSession.schedule" :name="selectedSession.schedule.name" />
            <!-- A tester walks this session's QA checklist: the run is one click away. A
                 «Тестування» run's agent is hidden here: the mark leads to the run on that page. -->
            <button
              v-if="runningTester"
              type="button"
              class="agents__detail-tester mono"
              v-tip="t('tester.run.runningTip')"
              @click="openTester(runningTester)"
            ><KSpinner :size="9" />{{ t('tester.run.running') }}</button>
            <KDecisionMark v-if="selectedDecision" :reason="selectedDecision" />
            <KNotNeededMark v-else-if="selectedNotNeeded" :reason="selectedNotNeeded" />
          </div>

          <div class="agents__detail-controls">
            <!-- The harness only: the status is the line under the tabs (KStatusLine). -->
            <span class="agents__detail-status mono">{{ harnessLabel }}</span>
            <!-- Waiting for an agent slot: one way past the limit for this session only. -->
            <KBtn
              v-if="selectedSession.slotWait"
              variant="secondary"
              :loading="runNowAction.busy.value"
              @click="onRunNow(selectedSession)"
            >{{ t('agents.slotWait.runNow') }}</KBtn>
            <!-- Primary session actions — one column that outlives the tab choice, so finish and
                 defer are on screen in Лог, Зміни and Сесія alike. -->
            <div class="agents__actions">
              <!-- The voice conversation runs only through KPanel («Керманич»): a native agent
                   shows 🎤 blocked with the reason — aria-disabled, so v-tip still gets
                   mouseenter/focusin; a click states the reason as a toast. -->
              <KIconButton
                v-if="selectedSession.native"
                class="agents__blocked-btn"
                aria-disabled="true"
                :title="t('agents.native.managedOnly')"
                :aria-label="`${t('kit.composer.voice')} — ${t('agents.native.managedOnly')}`"
                @click="explainBlocked(t('agents.native.managedOnly'))"
              ><KIcon name="mic" /></KIconButton>
              <KIconButton
                v-if="(store.subagents[selectedSession.id]?.length ?? 0) > 0"
                :title="t('agents.actions.agentMap')"
                @click="openAgentMapAt(selectedSession.id)"
              >◈</KIconButton>
              <template v-if="selectedSession.kind === 'discussion' || selectedSession.kind === 'review'">
                <KIconButton
                  v-if="selectedSession.status !== 'merged'"
                  :disabled="selectedPending"
                  :title="selectedSession.tester ? t('tester.handoff.title') : selectedSession.kind === 'review' ? t('agents.merge.reviewTitle') : t('agents.actions.mergeTip')"
                  @click="openMerge(selectedSession)"
                >⤴</KIconButton>
              </template>
              <template v-else-if="!selectedSession.archived">
                <KIconButton
                  v-if="selectedSession.status !== 'merged'"
                  :disabled="selectedPending"
                  :title="t('agents.actions.finish')"
                  @click="openFinish(selectedSession)"
                >✓</KIconButton>
                <KIconButton
                  v-if="selectedSession.status === 'merged'"
                  :loading="reopenAction.busy.value"
                  :disabled="selectedBlocked"
                  :title="t('agents.actions.reopen')"
                  @click="onReopen(selectedSession)"
                >↻</KIconButton>
                <KIconButton
                  :loading="archiveAction.busy.value"
                  :disabled="selectedBlocked"
                  :title="t('agents.actions.archive')"
                  @click="onArchive(selectedSession)"
                >⤓</KIconButton>
              </template>
              <template v-else>
                <KIconButton
                  :loading="unarchiveAction.busy.value"
                  :disabled="selectedBlocked"
                  :title="t('agents.actions.unarchive')"
                  @click="onUnarchive(selectedSession)"
                >⤒</KIconButton>
              </template>
              <!-- «Посіпака» (docs/specs/2026-11-09-minion-takeover.md): the composer's `/minion`
                   one click away, beside ⋯ — the agent decides what is left and opens the PR. A
                   native agent shows it blocked with the reason, like 🎤. -->
              <template v-if="minionTakeoverAllowed(selectedSession)">
                <KIconButton
                  v-if="selectedSession.native"
                  class="agents__blocked-btn"
                  aria-disabled="true"
                  :title="t('agents.native.managedOnly')"
                  :aria-label="`${t('agents.actions.minion')} — ${t('agents.native.managedOnly')}`"
                  @click="explainBlocked(t('agents.native.managedOnly'))"
                ><KIcon name="minion" /></KIconButton>
                <KIconButton
                  v-else
                  :loading="minionAction.busy.value"
                  :disabled="selectedBlocked"
                  :title="t('agents.actions.minion')"
                  :aria-label="t('agents.actions.minion')"
                  @click="onMinion(selectedSession)"
                ><KIcon name="minion" /></KIconButton>
              </template>
            </div>

            <!-- Overflow — the actions that don't earn a permanent glyph, plus the two
                 destructive ones, kept one click (or ⌘⌫) away so a slip can't fire them. -->
            <div class="agents__menu" ref="menuEl">
              <KIconButton
                :title="t('agents.detail.more')"
                :active="menuOpen"
                @click.stop="menuOpen = !menuOpen"
              >⋯</KIconButton>
              <div v-if="menuOpen" class="agents__menu-pop" role="menu">
                <template v-if="selectedSession.kind === 'discussion' || selectedSession.kind === 'review'">
                  <button type="button" class="agents__menu-item" role="menuitem" :disabled="selectedPending || editorAction.busy.value" @click="menuEditor">
                    <span class="agents__menu-mark" aria-hidden="true">⧉</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.editor') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘E</KKbd>
                  </button>
                  <div class="agents__menu-sep" role="separator"></div>
                  <button type="button" class="agents__menu-item agents__menu-item--danger" role="menuitem" :disabled="selectedBlocked" @click="menuDiscard">
                    <span class="agents__menu-mark" aria-hidden="true">✕</span>
                    <span class="agents__menu-label">{{ selectedSession.kind === 'review' ? t('agents.actions.discardReview') : t('agents.actions.discardBranch') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘⌫</KKbd>
                  </button>
                </template>
                <template v-else-if="!selectedSession.archived">
                  <!-- A native agent keeps ⚖ and ⑂ on screen, blocked with the reason
                       (aria-disabled: v-tip needs mouseenter/focusin, which a disabled button
                       never gets); a click states the reason as a toast. -->
                  <button
                    v-if="reviewShown(selectedSession)"
                    type="button"
                    class="agents__menu-item"
                    :class="{ 'agents__menu-item--blocked': selectedSession.native }"
                    role="menuitem"
                    :disabled="!selectedSession.native && selectedBlocked"
                    :aria-disabled="selectedSession.native || undefined"
                    v-tip="selectedSession.native ? t('agents.native.managedOnly') : undefined"
                    @click="menuReview"
                  >
                    <span class="agents__menu-mark" aria-hidden="true">⚖</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.review') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘D</KKbd>
                  </button>
                  <button
                    v-if="selectedSession.kind === 'agent'"
                    type="button"
                    class="agents__menu-item"
                    :class="{ 'agents__menu-item--blocked': selectedSession.native }"
                    role="menuitem"
                    :disabled="!selectedSession.native && selectedBlocked"
                    :aria-disabled="selectedSession.native || undefined"
                    v-tip="selectedSession.native ? t('agents.native.managedOnly') : undefined"
                    @click="menuBranch"
                  >
                    <span class="agents__menu-mark" aria-hidden="true">⑂</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.branch') }}</span>
                  </button>
                  <button type="button" class="agents__menu-item" role="menuitem" :disabled="selectedPending || editorAction.busy.value" @click="menuEditor">
                    <span class="agents__menu-mark" aria-hidden="true">⧉</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.editor') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘E</KKbd>
                  </button>
                  <div class="agents__menu-sep" role="separator"></div>
                  <!-- A managed agent is stopped from the chat: the composer's send FAB turns «■»
                       while it runs (KPanel `composer-stop`). A native one has no composer — its Лог
                       is the harness's own terminal — so its stop stays here. -->
                  <button v-if="selectedSession.kind === 'agent' && selectedSession.native" type="button" class="agents__menu-item agents__menu-item--danger" role="menuitem" :disabled="selectedBlocked" @click="menuStop">
                    <span class="agents__menu-mark" aria-hidden="true">■</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.stop') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘.</KKbd>
                  </button>
                  <button type="button" class="agents__menu-item agents__menu-item--danger" role="menuitem" :disabled="selectedBlocked" @click="menuDelete">
                    <span class="agents__menu-mark" aria-hidden="true">✕</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.delete') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘⌫</KKbd>
                  </button>
                </template>
                <template v-else>
                  <button type="button" class="agents__menu-item agents__menu-item--danger" role="menuitem" :disabled="selectedBlocked" @click="menuDelete">
                    <span class="agents__menu-mark" aria-hidden="true">✕</span>
                    <span class="agents__menu-label">{{ t('agents.detail.menu.delete') }}</span>
                    <KKbd tone="muted" class="agents__menu-kbd">⌘⌫</KKbd>
                  </button>
                </template>
              </div>
            </div>

            <button
              type="button"
              class="agents__close"
              v-tip="t('agents.detail.close')"
              :aria-label="t('agents.detail.close')"
              @click="store.selectSession(undefined)"
            >✕</button>
          </div>
        </div>
        <KTabs v-model="detailTab" :tabs="detailTabs" class="agents__detail-tabs" @close="onDetailTabClose">
          <template #end>
            <!-- The native Лог's find (KTerminalView): ⌘F inside the terminal does the same. -->
            <KIconButton
              v-if="detailTab === 'log' && selectedSession.native && selectedSession.terminalId"
              :title="t('agents.detail.findLog')"
              :active="!!logTermRef?.findOpen"
              :aria-pressed="!!logTermRef?.findOpen"
              @click="logTermRef?.toggleFind()"
            ><KIcon name="search" /></KIconButton>
            <template v-if="detailTab === 'log' && !selectedSession.native">
              <button type="button" class="agents__log-ctl" @click="onExpandAll(true)">{{ t('agents.detail.expandAll') }}</button>
              <button type="button" class="agents__log-ctl" @click="onExpandAll(false)">{{ t('agents.detail.collapseAll') }}</button>
            </template>
          </template>
        </KTabs>
        <!-- The status line, full (docs/specs/2026-11-25-status-line-pipeline.md): the task's stage
             pipeline under the tab row, the width of the pane, on every tab — the one place this
             pane states the status. Its buttons run the same actions as the header's and the composer's. -->
        <KStatusLine
          ref="statusLineRef"
          :session="selectedSession"
          :loop="prLoop.states[selectedSession.id]"
          :repo-loops="repoLoops[selectedSession.id] ?? NO_REPO_LOOPS"
          :loading="lineLoading"
          :blocked="selectedBlocked"
          @run-now="onRunNow(selectedSession)"
          @restart="onRestart"
          @answer="onLineAnswer"
          @resume="onLineResume"
          @sign-in="ompCheck.recheck()"
          @resolve="onLineResolve"
          @loop-resume="onLoopResume"
          @loop-send="onLoopSend"
          @setup-rerun="onSetupRerun"
          @limit-resume="onLimitResume"
          @limit-cancel="onLimitCancel"
          @pass="onLoopPass"
        />
        <!-- Лог, and — with «Поруч із логом» on (stores/browser.ts `split`) — the session browser
             beside it, behind its own seam. The browser half is mounted only while this tab is
             open, for the same parking reason as the Браузер tab below. -->
        <div
          v-show="detailTab === 'log'"
          ref="splitEl"
          class="agents__tabpane agents__tabpane--log"
          :class="{ 'agents__tabpane--split': paneSplit }"
        >
          <div class="agents__log-main">
            <!-- A native session's Лог is the harness's own TUI; Kermanych only hosts its pty. -->
            <template v-if="selectedSession.native">
              <KTerminalView
                v-if="selectedSession.terminalId"
                :key="selectedSession.terminalId"
                ref="logTermRef"
                class="agents__native-term"
                :terminal-id="selectedSession.terminalId"
                :active="detailTab === 'log'"
              />
              <div v-else class="agents__pane-blank agents__native-idle">
                <span class="agents__pane-blank-eyebrow mono">{{ harnessLabel }} · {{ statusWord(selectedSession) }}</span>
                <p class="agents__pane-blank-text">{{ t('agents.native.idle') }}</p>
                <KBtn
                  v-if="selectedSession.status !== 'merged' && !selectedSession.archived"
                  variant="primary"
                  :loading="resumeNativeAction.busy.value"
                  :disabled="selectedBlocked"
                  @click="onResumeNative(selectedSession)"
                >{{ t('agents.native.resume') }}</KBtn>
              </div>
            </template>
            <KPanel
              v-else
              ref="panelRef"
              class="agents__panel"
              :bare="true"
              :status-line="true"
              :session="selectedSession"
              :refreshing="refreshingId === selectedSession.id"
              :models="store.models"
              :branching="branchAction.busy.value"
              :stopping="stopAction.busy.value"
              :composer-stop="true"
              :restarting="restartAction.busy.value || selectedPending"
              :answering="answering"
              :summarizing="summaryAction.busy.value"
              :opening-editor="editorAction.busy.value"
              :pending="selectedPending"
              :outgoing="store.outgoing[selectedSession.id] ?? []"
              :model-override="pickOnScreen ? modelPick.value.value : undefined"
              :effort-override="pickOnScreen ? effortPick.value.value : undefined"
              :model-loading="pickOnScreen && modelPick.pending.value"
              :effort-loading="pickOnScreen && effortPick.pending.value"
              :composer-disabled="!transcriptLoaded"
              @stop="onStop"
              @send="onSend"
              @answer="onAnswer"
              @editor="onEditor"
              @branch="onBranch"
              @restart="onRestart"
              @refresh="onRefreshChat"
              @summary="onSummary"
              @newTask="openTaskFromText"
              @expand-all="onExpandAll"
              @effort="onEffort"
              @set-model="onSetModel"
              :voiceable="true"
              :voice="voicePanel.bar.value"
              :voice-modes="voicePanel.live"
              :voice-mode="voicePanel.mode.value"
              :dictation="voicePanel.dictation.value"
              @voice-start="voicePanel.start"
              @voice-mode="voicePanel.pick"
              @dictate="voicePanel.toggleDictation"
              @voice-mute="voicePanel.mute"
              @voice-end="voicePanel.end"
            >
              <!-- Not loaded yet ≠ empty: «Журнал порожній» only once the transcript answered. -->
              <KSkeleton v-if="logPhase === 'skeleton'" variant="lines" :rows="6" />
              <template v-else-if="logPhase === 'ready'">
                <template v-if="blocks.length">
                  <KRequestBlock
                    v-for="(block, i) in blocks"
                    :key="selectedSession.id + ':' + block.id"
                    :block="block"
                    :session-id="selectedSession.id"
                    :open="i === blocks.length - 1"
                    :expand-all="expandAll"
                  />
                </template>
                <div v-else class="agents__log-empty mono">{{ t('agents.detail.logEmpty') }}</div>
              </template>
            </KPanel>
          </div>
          <template v-if="paneSplit && detailTab === 'log'">
            <div
              class="agents__resizer"
              role="separator"
              aria-orientation="vertical"
              :aria-label="t('agents.browser.splitResizeAria')"
              :aria-valuenow="Math.round(splitWidth)"
              :aria-valuemin="MIN_SPLIT_BROWSER"
              tabindex="0"
              v-tip="t('agents.browser.splitResizeTip')"
              @pointerdown="startSplitResize"
              @keydown="onSplitResizeKeydown"
            ></div>
            <div class="agents__split-browser" :style="{ width: splitWidth + 'px' }">
              <KDevicePane
                v-if="deviceSession"
                :key="selectedSession.id"
                :session="deviceSession"
                :sending="sendingPicks"
                :busy-banner="!selectedSession.tester"
                @send="onSendDevicePicks"
              />
              <KBrowserPane
                v-else
                :key="selectedSession.id"
                :session="selectedSession"
                :sending="sendingPicks"
                :hold="resizing || splitResizing"
                @send="onSendPicks(selectedSession)"
              />
            </div>
          </template>
        </div>
        <!-- Desktop: mounted only while this tab is open — the pane parks the native view when it
             unmounts, so every other tab, a deselect and leaving Агенти hide the page. The web
             build has no page to embed: an `agent` session's tab is the preview row and logs. -->
        <div v-if="detailTab === 'browser' && browserTab && !paneSplit" class="agents__tabpane">
          <KBrowserPane
            v-if="sessionBrowser.available"
            :key="selectedSession.id"
            :session="selectedSession"
            :sending="sendingPicks"
            :hold="resizing"
            @send="onSendPicks(selectedSession)"
          />
          <KPreviewWebPane v-else :key="selectedSession.id" :session="selectedSession" />
        </div>
        <!-- A Mobile project's agent session and its tester (the doer's device), both builds:
             mounted only while shown, so the device's screen is watched (and streamed by the
             api) only then. -->
        <div v-if="detailTab === 'device' && deviceSession && !paneSplit" class="agents__tabpane">
          <KDevicePane
            :key="selectedSession.id"
            :session="deviceSession"
            :sending="sendingPicks"
            :busy-banner="!selectedSession.tester"
            @send="onSendDevicePicks"
          />
        </div>
        <div v-if="detailTab === 'changes'" class="agents__tabpane agents__changes">
          <div v-if="worktreeGone" class="agents__pane-blank">
            <span class="agents__pane-blank-eyebrow mono">{{ t('agents.changes.historyEyebrow') }}</span>
            <p class="agents__pane-blank-text">
              {{ t('agents.changes.gone') }}
            </p>
          </div>
          <p v-else-if="changesLoading" class="agents__log-empty mono">{{ t('agents.changes.preparing') }}</p>
          <p v-else-if="changesError" class="agents__error" role="alert">{{ changesError }}</p>
          <template v-else-if="changesInfo">
            <!-- One section per repository: a cross-repo session's own repository first, then
                 each linked one, under its project's name. A single-repo session has one
                 section and no name, as before. -->
            <template v-for="r in changesRepos" :key="r.repo ?? ''">
              <h3 v-if="changesRepos.length > 1" class="agents__changes-repo">{{ r.name }}</h3>
              <div class="agents__changes-summary mono">
                <span class="agents__changes-branch">{{ r.branch }} → {{ r.target || '—' }}</span>
                <span>{{ t('agents.changes.commits', { n: r.ahead }, r.ahead) }}</span>
                <span v-if="r.dirty" class="agents__changes-dirty">{{ t('agents.changes.dirty') }}</span>
              </div>
              <ul v-if="r.conflicts.length" class="agents__conflict mono">
                <li class="agents__conflict-head">{{ t('agents.changes.conflicts') }}</li>
                <li v-for="f in r.conflicts" :key="f">{{ f }}</li>
              </ul>
              <ul v-if="r.files.length" class="agents__file-list">
                <li v-for="f in r.files" :key="f.path" class="agents__file-item">
                  <button
                    type="button"
                    class="agents__file-row"
                    :class="{ 'agents__file-row--open': isOpenFile(f.path, r.repo) }"
                    :aria-expanded="isOpenFile(f.path, r.repo)"
                    @click="toggleFile(f.path, r.repo)"
                  >
                    <span class="agents__file-path mono">{{ f.path }}</span>
                    <span class="agents__file-stat mono">
                      <span class="agents__diff-add">+{{ f.added }}</span>
                      <span class="agents__diff-del">−{{ f.removed }}</span>
                    </span>
                  </button>
                  <KDiffView
                    v-if="isOpenFile(f.path, r.repo)"
                    class="agents__file-diff"
                    :path="f.path"
                    :diff="fileDiff"
                    :loading="fileDiffLoading"
                    :error="fileDiffError"
                    :load="loadSessionRaw"
                    :start-maximized="openFileMaximized"
                    @update:maximized="onFileMaximized"
                    @close="closeFile(true)"
                  />
                </li>
              </ul>
              <p v-else class="agents__log-empty mono">{{ t('agents.changes.noFiles') }}</p>
            </template>
          </template>
        </div>
        <div v-if="detailTab === 'session'" class="agents__tabpane agents__session">
          <section class="agents__task">
            <h3 class="agents__task-title">{{ t('agents.session.description') }}</h3>
            <p v-if="selectedSession.task" class="agents__task-desc">{{ selectedSession.task }}</p>
            <p v-else class="agents__task-empty">{{ t('agents.session.descriptionEmpty') }}</p>
            <!-- The card's copies are signed after the tab opens: one block per image meanwhile. -->
            <div v-if="cardImagesSigning && !taskImages.length" class="agents__task-images">
              <KSkeleton v-for="i in cardImagesSigning" :key="i" variant="block" width="160px" height="120px" />
            </div>
            <div v-else-if="taskImages.length" class="agents__task-images">
              <img
                v-for="(src, i) in taskImages"
                :key="i"
                :src="src"
                class="agents__task-img"
                :alt="t('agents.session.imageAlt')"
              />
            </div>
          </section>
          <dl class="agents__meta">
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.status') }}</dt>
              <dd class="agents__meta-value">
                <KStatusDot :status="selectedSession.status" />
                <span class="mono">{{ statusWord(selectedSession) }}</span>
              </dd>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.model') }}</dt>
              <dd class="agents__meta-value mono">{{ selectedSession.model || '—' }}</dd>
            </div>
            <div class="agents__meta-row">
              <dt v-tip="t('agents.session.sessionIdHint')" class="agents__meta-label">{{ t('agents.session.sessionId') }}</dt>
              <dd class="agents__meta-value mono">
                <button
                  v-if="selectedSession.ompSessionId"
                  type="button"
                  class="agents__meta-copy"
                  v-tip="t('agents.session.sessionIdCopy')"
                  @click="copySessionId(selectedSession.ompSessionId)"
                >{{ selectedSession.ompSessionId }}</button>
                <span v-else>{{ t('agents.session.sessionIdPending') }}</span>
              </dd>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.branch') }}</dt>
              <dd class="agents__meta-value mono">{{ selectedSession.branch || '—' }}</dd>
            </div>
            <!-- The repositories of the task (docs/specs/2026-12-05-multi-repo-tasks.md, decisions
                 4 and 8): every one the session works in, and «Додати репозиторій» — another
                 project of the workspace bound on this machine — for an agent that can take one.
                 The api refuses with its reason (a turn in flight, a branch already there). -->
            <div v-if="sessionRepos.length > 1 || addRepoOptions.length" class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('repos.label') }}</dt>
              <dd class="agents__meta-value mono agents__pulls">
                <span>{{ repoNames(sessionRepos, projectName) }}</span>
                <KSelect
                  v-if="addRepoOptions.length"
                  inline
                  model-value=""
                  :label="t('repos.add')"
                  :placeholder="t('repos.add')"
                  :options="addRepoOptions"
                  :loading="addRepoAction.busy.value"
                  @update:model-value="(id: string) => addRepoAction.run(id)"
                />
              </dd>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">Worktree</dt>
              <!-- Worktree setup (docs/specs/2026-12-02-worktree-setup.md, decision 13): agents with
                   a worktree only. A run opens «Підготовка»'s panel on the status line. -->
              <dd v-if="!setupRow" class="agents__meta-value mono">{{ selectedSession.worktree ? t('agents.session.worktreeYes') : t('agents.session.worktreeNo') }}</dd>
              <dd v-else class="agents__meta-value mono">
                <button
                  v-if="setupRow.kind === 'run'"
                  type="button"
                  class="agents__meta-copy agents__setup"
                  :class="`agents__setup--${setupRow.state}`"
                  aria-haspopup="dialog"
                  v-tip="setupRow.tip"
                  @click="statusLineRef?.openSetup()"
                ><KSpinner v-if="setupRow.state === 'running'" :size="11" />{{ setupRow.text }}</button>
                <template v-else-if="setupRow.kind === 'loading'">
                  {{ t('agents.session.worktreeYes') }}
                  <KSkeleton v-if="setupPhase === 'skeleton'" variant="line" width="120px" />
                </template>
                <span v-else-if="setupRow.kind === 'error'" v-tip="setupRow.tip">{{ t('agents.session.worktreeYes') }}</span>
                <template v-else>
                  <span v-if="projectSetupRow.kind === 'base'">{{ t('agents.session.worktreeSetupBaseReady', { base: projectSetupRow.base }) }}</span>
                  <span v-else v-tip="setupRow.kind === 'configure' ? setupRow.tip ?? '' : ''">{{ setupRow.text }}</span>
                  <!-- The project-level setup (docs/specs/2026-12-03-project-worktree-setup.md,
                       decision 7): «Налаштувати для проєкту» beside the session's own «У цій сесії»,
                       a link to the setup already running, or nothing when the base has it. -->
                  <template v-if="setupRow.kind === 'configure'">
                    <KSkeleton v-if="projectSetupRow.kind === 'loading'" v-show="projectSetupPhase === 'skeleton'" variant="line" width="120px" />
                    <KBtn
                      v-else-if="projectSetupRow.kind === 'card'"
                      variant="ghost"
                      :loading="openSetupCardAction.busy.value"
                      @click="openSetupCardAction.run(projectSetupRow.card)"
                    >{{ projectSetupRow.card.sessionId ? t('agents.session.worktreeSetupSession') : t('agents.session.worktreeSetupCard') }}</KBtn>
                    <template v-else-if="projectSetupRow.kind !== 'base'">
                      <KBtn
                        v-if="projectSetupRow.kind === 'buttons'"
                        variant="ghost"
                        :loading="configureProjectSetupAction.busy.value"
                        :disabled="!projectSetupRow.cloud"
                        :title="projectSetupRow.cloud ? t('agents.session.worktreeSetupProjectTip') : t('settings.worktreeSetup.cloudOff')"
                        @click="configureProjectSetupAction.run(selectedSession.projectId)"
                      ><KAiMark />{{ t('agents.session.worktreeSetupProject') }}</KBtn>
                      <KBtn
                        variant="ghost"
                        :loading="configureSetupAction.busy.value"
                        v-tip="t('agents.session.worktreeSetupConfigureTip')"
                        @click="onConfigureSetup"
                      >{{ t('agents.session.worktreeSetupConfigure') }}</KBtn>
                    </template>
                  </template>
                  <KBtn
                    v-else
                    variant="ghost"
                    :loading="setupRerunAction.busy.value"
                    :disabled="selectedBlocked || setupRerunBlocked(selectedSession)"
                    v-tip="setupRerunBlocked(selectedSession) ? t('statusLine.setup.turnRunning') : t('agents.session.worktreeSetupRunTip')"
                    @click="onSetupRerun"
                  >{{ t('agents.session.worktreeSetupRun') }}</KBtn>
                </template>
              </dd>
            </div>
            <!-- Decisions 7–8: the agent installed the dependencies itself (or borrowed the main
                 checkout's node_modules) — the first time, with the command's ordinal and time. -->
            <div v-if="selectedSession.worktree && selectedSession.selfInstall" class="agents__self-install mono">
              ⚠
              <i18n-t
                v-if="selectedSession.selfInstall.kind === 'install'"
                keypath="agents.session.worktreeSelfInstall"
                tag="span"
              >
                <template #command><strong v-tip="selectedSession.selfInstall.command">{{ selectedSession.selfInstall.command }}</strong></template>
                <template #nth>{{ selectedSession.selfInstall.nth }}</template>
                <template #time>{{ clockTime(selectedSession.selfInstall.at) }}</template>
              </i18n-t>
              <span v-else v-tip="selectedSession.selfInstall.command">{{
                t('agents.session.worktreeSelfBorrow', { nth: selectedSession.selfInstall.nth, time: clockTime(selectedSession.selfInstall.at) })
              }}</span>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.base') }}</dt>
              <dd class="agents__meta-value mono">{{ selectedSession.baseBranch || '—' }}</dd>
            </div>
            <!-- «Джерело»: the document this task was filed from with «Задача →» (decision 14). -->
            <div v-if="linkedTask?.source" class="agents__meta-row">
              <dt v-tip="t('agents.session.sourceHint')" class="agents__meta-label">{{ t('agents.session.source') }}</dt>
              <dd class="agents__meta-value mono">{{ taskSourceLabel(linkedTask.source, projectName) }}</dd>
            </div>
            <!-- The PR «Створити ПР» opened and what GitHub says about it now. Checked only when
                 the session is selected and eligible (prCheckEligible); otherwise just the link.
                 A cross-repo session lists every repository's PR with its own state. -->
            <div v-if="selectedSession.prOpened" class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.pr.label') }}</dt>
              <dd v-if="prPulls.length" class="agents__meta-value mono agents__pulls">
                <span v-for="p in prPulls" :key="p.key" class="agents__pull">
                  <span class="agents__pull-repo">{{ p.name }}</span>
                  <a
                    v-if="p.url"
                    class="agents__meta-link"
                    :href="p.url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >{{ p.label }}</a>
                  <span v-else>{{ p.label }}</span>
                  <span>{{ p.state }}</span>
                </span>
              </dd>
              <dd v-else class="agents__meta-value mono">
                <a
                  v-if="prLink"
                  class="agents__meta-link"
                  :href="prLink.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ prLink.label }}</a>
                <span v-if="prStateWord">{{ prStateWord }}</span>
                <template v-if="!prLink && !prStateWord">—</template>
              </dd>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.context') }}</dt>
              <dd class="agents__meta-value mono">{{ ctxOf(selectedSession) ?? '—' }}</dd>
            </div>
            <div class="agents__meta-row">
              <dt
                v-tip="skillsHint"
                class="agents__meta-label"
              >{{ t('agents.session.skills') }}</dt>
              <dd class="agents__meta-value mono">{{ usedSkills.join(', ') || '—' }}</dd>
            </div>
            <div class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.tokens') }}</dt>
              <dd class="agents__meta-value mono">{{ tokenTotal ?? '—' }}</dd>
            </div>
            <!-- claude writes no cost into its transcript, so a native claude session has none. -->
            <div v-if="sessionCostKnown(selectedSession)" class="agents__meta-row">
              <dt class="agents__meta-label">{{ t('agents.session.cost') }}</dt>
              <dd class="agents__meta-value mono">{{ costLabel || '—' }}</dd>
            </div>
            <div class="agents__meta-row">
              <dt
                v-tip="sessionIdHint"
                class="agents__meta-label"
              >{{ t('agents.session.id') }}</dt>
              <dd class="agents__meta-value mono agents__meta-value--id">{{ selectedSession.id }}</dd>
            </div>
            <div v-if="engineSessionId" class="agents__meta-row">
              <dt
                v-tip="engineSessionIdHint"
                class="agents__meta-label"
              >{{ t(engineIdLabelKey(selectedSession)) }}</dt>
              <dd class="agents__meta-value mono agents__meta-value--id">{{ engineSessionId }}</dd>
            </div>
          </dl>
        </div>
        <div v-if="detailTab === 'docs'" class="agents__tabpane agents__docs">
          <!-- Mid-task documents: the agent writes the request / handoff now, without the
               finish sheet. Agent sessions only — a chat has no branch to put it on. -->
          <div v-if="selectedSession.kind === 'agent' && !worktreeGone" class="agents__docs-actions">
            <KBtn
              v-for="k in DOCS_WRITE_KINDS"
              :key="k"
              variant="secondary"
              :loading="docWriting === k"
              :disabled="!!docWriting"
              :title="t(`agents.docs.write.${k}Hint`)"
              @click="writeDoc(k)"
            >{{ t(`agents.docs.write.${k}`) }}</KBtn>
          </div>
          <KSkeleton v-if="docsPhase === 'skeleton'" variant="rows" :rows="4" />
          <template v-else-if="docsPhase === 'blank'"></template>
          <template v-else-if="usedDocs.length || changedDocs.length">
            <section v-if="usedDocs.length" class="agents__docs-group">
              <h3 v-tip="docsUsedHint" class="agents__docs-title">{{ t('agents.docs.usedTitle') }}</h3>
              <ul class="agents__docs-read">
                <li v-for="p in usedDocs" :key="p" class="agents__docs-read-item">
                  <span class="agents__docs-read-path mono">{{ p }}</span>
                  <button
                    v-tip="t('agents.docs.copyPath')"
                    type="button"
                    class="agents__docs-copy"
                    :aria-label="t('agents.docs.copyPath')"
                    @click="copyDocPath(p)"
                  ><KIcon name="copy" /></button>
                </li>
              </ul>
            </section>
            <section v-if="changedDocs.length" class="agents__docs-group">
              <h3 class="agents__docs-title">{{ t('agents.docs.changedTitle') }}</h3>
              <!-- A finished session's rows are the card's copy: no worktree behind them, so no
                   diff — only the way back to it. «Задача →» still works: the document is read
                   from the session's branch (decision 13), which «Завершити» keeps. -->
              <p v-if="changedDocsListOnly" class="agents__hint mono">{{ t('agents.docs.finishedHint') }}</p>
              <ul class="agents__file-list">
                <li v-for="d in changedDocs" :key="d.path" class="agents__file-item">
                  <div v-if="changedDocsListOnly" class="agents__docs-row">
                    <div class="agents__file-row agents__file-row--static">
                      <span class="agents__file-path mono">{{ d.path }}</span>
                      <KTag v-if="docsLayoutKind(docFile(d))" class="agents__docs-kind">
                        {{ t(`agents.docs.kind.${docsLayoutKind(docFile(d))}`) }}
                      </KTag>
                      <span class="agents__file-stat mono">
                        <span class="agents__diff-add">+{{ d.added }}</span>
                        <span class="agents__diff-del">−{{ d.removed }}</span>
                      </span>
                    </div>
                    <button
                      v-tip="t('agents.docs.copyPath')"
                      type="button"
                      class="agents__docs-copy"
                      :aria-label="t('agents.docs.copyPath')"
                      @click="copyDocPath(d.path)"
                    ><KIcon name="copy" /></button>
                    <button
                      v-if="canTaskFromDoc(docFile(d)) && selectedSession.status !== 'merged'"
                      v-tip="t(isDesignReadme(docFile(d)) ? 'agents.docs.toTaskHintDesign' : 'agents.docs.toTaskHint')"
                      type="button"
                      class="agents__docs-handover mono"
                      @click="openDocTask(d)"
                    >{{ t('agents.docs.toTask') }}</button>
                  </div>
                  <div v-else class="agents__docs-row">
                    <button
                      type="button"
                      class="agents__file-row"
                      :class="{ 'agents__file-row--open': isOpenFile(docFile(d), d.repo) }"
                      :aria-expanded="isOpenFile(docFile(d), d.repo)"
                      @click="toggleFile(docFile(d), d.repo)"
                    >
                      <span class="agents__file-path mono">{{ d.path }}</span>
                      <KTag v-if="docsLayoutKind(docFile(d))" class="agents__docs-kind">
                        {{ t(`agents.docs.kind.${docsLayoutKind(docFile(d))}`) }}
                      </KTag>
                      <span class="agents__file-stat mono">
                        <span class="agents__diff-add">+{{ d.added }}</span>
                        <span class="agents__diff-del">−{{ d.removed }}</span>
                      </span>
                    </button>
                    <button
                      v-tip="t('agents.docs.copyPath')"
                      type="button"
                      class="agents__docs-copy"
                      :aria-label="t('agents.docs.copyPath')"
                      @click="copyDocPath(d.path)"
                    ><KIcon name="copy" /></button>
                    <button
                      v-if="canTaskFromDoc(docFile(d))"
                      v-tip="t(isDesignReadme(docFile(d)) ? 'agents.docs.toTaskHintDesign' : 'agents.docs.toTaskHint')"
                      type="button"
                      class="agents__docs-handover mono"
                      @click="openDocTask(d)"
                    >{{ t('agents.docs.toTask') }}</button>
                  </div>
                  <KDiffView
                    v-if="!changedDocsListOnly && isOpenFile(docFile(d), d.repo)"
                    class="agents__file-diff"
                    :path="docFile(d)"
                    :diff="fileDiff"
                    :loading="fileDiffLoading"
                    :error="fileDiffError"
                    :load="loadSessionRaw"
                    :start-maximized="openFileMaximized"
                    @update:maximized="onFileMaximized"
                    @close="closeFile(true)"
                  />
                </li>
              </ul>
            </section>
          </template>
          <p v-else class="agents__log-empty mono">{{ t('agents.docs.empty') }}</p>
        </div>
        <!-- Знахідки: what the agent reported outside its task; filed from here, never automatically. -->
        <div v-if="detailTab === 'findings'" class="agents__tabpane agents__docs">
          <SessionFindings :session="selectedSession" />
        </div>
        <!-- QA tab: the checklist lives on the linked cloud CARD, so it is read from the board
             store (not the transcript) and persists past this session's archive. A brand-new
             task has none until «Створити ПР» or the tester composes it — hence the empty state.
             «Виконати тестування» heads the tab either way; each item shows the tester's verdict
             beside the human tick. -->
        <div v-if="detailTab === 'qa'" class="agents__tabpane agents__docs">
          <KSkeleton v-if="qaPhase === 'skeleton'" variant="rows" :rows="4" />
          <template v-else-if="qaPhase === 'blank'"></template>
          <template v-else>
            <div class="agents__qa-head">
              <h3 class="agents__docs-title">{{ t('agents.qa.title') }}</h3>
              <span v-if="qaChecklist?.items.length" class="agents__qa-count mono">{{ qaDone }}/{{ qaChecklist.items.length }}</span>
              <!-- A tester child shows its doer's checklist; the doer's own tab and «Завершити» start runs. -->
              <QaRunButton v-if="!selectedSession.tester" class="agents__qa-run" :session="selectedSession" @select="store.selectSession" />
            </div>
            <ul v-if="qaChecklist?.items.length" class="agents__qa-list">
              <li v-for="item in qaChecklist.items" :key="item.id" class="agents__qa-item">
                <KCheckbox
                  :model-value="item.checked"
                  :label="item.text"
                  @update:model-value="(v: boolean) => onQaToggle(item.id, v)"
                />
                <QaVerdict v-if="item.agent" :verdict="item.agent" />
              </li>
            </ul>
            <p v-else class="agents__log-empty mono">{{ t('agents.qa.empty') }}</p>
          </template>
        </div>
        </template>
        <div v-else class="agents__detail-blank mono">{{ t('agents.detail.blank') }}</div>
      </aside>
    </div>

    <!-- NEW-TASK LAUNCHER — two columns: left = what to do, right = where it lands -->
    <!-- Persistent while a submit or a publish runs: Esc/backdrop cannot drop the form under a
         request that is still writing it, and `inert` holds every field still meanwhile. -->
    <KModal v-model="launcherOpen" :title="launcherTitle" width="880px" flush :persistent="launcherLocked">
      <template #head-meta>
        <div class="agents-launcher__headmeta">
          <span class="agents-launcher__spacer"></span>
          <span v-if="launchScopeName" class="agents-launcher__ws">{{ launchScopeName }}</span>
          <span class="agents-launcher__spacer"></span>
          <span class="agents-launcher__esc mono">{{ t('agents.launcher.esc') }}</span>
        </div>
      </template>

      <div class="agents-launcher" :inert="launcherLocked" @keydown="onLauncherKeydown">
        <!-- LEFT — what to do and which agent runs it -->
        <div class="agents-launcher__main">
          <div>
            <div class="agents-launcher__label-row">
              <span class="agents-launcher__label agents-launcher__label--strong">{{ t('agents.launcher.taskLabel') }}</span>
              <span class="agents-launcher__hint-inline mono">{{ t('agents.launcher.taskKbd') }}</span>
            </div>
            <!-- Хелпери, the same panel as the chat composer's: `/` on an empty task or the
                 «/ Хелпери» button below prepends a helper, and the launch expands it. A native
                 harness gets the text as-is, so there the button and `/` state why they cannot
                 act. Файли (`@` at a word start or «@ Файл») name a file of the project's
                 checkout as `@path` — plain text, so a native harness gets it too. -->
            <div class="agents-launcher__task-wrap">
              <KHelperPicker
                v-if="!launchNative"
                :open="launchHelperOpen"
                placement="below"
                @select="onLaunchHelper"
                @close="closeLaunchHelper"
              />
              <KFilePicker
                :open="launchMention.open.value"
                :source="launchFiles"
                placement="below"
                @select="launchMention.select"
                @close="launchMention.close"
              />
              <textarea
                ref="taskInput"
                v-model="draftTask"
                class="agents-launcher__task"
                rows="6"
                :placeholder="t('agents.launcher.taskPlaceholder')"
                @keydown="onTaskKeydown"
                @paste="onLaunchPasteEvent"
                @drop.prevent="onLaunchDropEvent"
                @dragover.prevent
              />
            </div>
            <!-- Диктування (docs/specs/2026-11-03-voice-dictation.md): ⌥D in the task does the same. -->
            <KDictation
              class="agents-launcher__dictate"
              :state="launchDictation.state.value"
              :caption="launchDictation.caption.value"
              :level="launchDictation.level.value"
              @toggle="launchDictation.toggle"
            />
          </div>

          <!-- In a native «Режим» the «Керманич»-only controls stay on screen, blocked with their
               reason: `aria-disabled` rather than `disabled`, because v-tip listens for
               mouseenter/focusin and Chromium dispatches neither on a disabled button. A click
               states the reason as a toast. -->
          <div class="agents-launcher__attach">
            <button
              type="button"
              class="agents-launcher__attach-btn mono"
              :class="{ 'agents-launcher__attach-btn--blocked': launchNative }"
              :aria-disabled="launchNative || undefined"
              v-tip="launchNative ? t('agents.native.managedOnly') : t('agents.launcher.helpersTip')"
              @click="onLaunchHelpersBtn"
            >{{ t('agents.launcher.helpers') }}</button>
            <button
              type="button"
              class="agents-launcher__attach-btn mono"
              v-tip="launchFiles ? t('agents.launcher.filesTip') : draftLinked.length ? t('repos.filesMulti') : t('agents.launcher.filesUnbound')"
              :disabled="!launchFiles"
              @click="launchMention.toggle"
            >{{ t('agents.launcher.files') }}</button>
            <button
              type="button"
              class="agents-launcher__attach-btn mono"
              :class="{ 'agents-launcher__attach-btn--blocked': launchNative }"
              :aria-disabled="launchNative || undefined"
              v-tip="launchNative ? t('agents.native.managedOnly') : undefined"
              @click="onLaunchImageBtn"
            >{{ t('agents.launcher.image') }}</button>
            <template v-if="!launchNative">
              <input
                ref="launchFileInput"
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                class="agents__file"
                @change="onLaunchFilePick"
              />
              <span class="agents-launcher__attach-note mono">{{ t('agents.launcher.dragHint') }}</span>
            </template>
          </div>
          <!-- A native launch sends no images, so the strip is not shown under one. -->
          <KAttachStrip v-if="launchImages.length && !launchNative" :images="launchImages" @remove="removeLaunchImage" />
          <p v-if="launchError" class="agents__error" role="alert">{{ launchError }}</p>

          <div class="agents-launcher__name">
            <div class="agents-launcher__label">{{ t('agents.launcher.nameLabel') }}</div>
            <input
              ref="nameField"
              v-model="draftName"
              class="agents-launcher__name-input"
              :placeholder="t('agents.launcher.namePlaceholder')"
              @input="nameEdited = true"
            />
          </div>

          <!-- «Модель» and «Рівень роздумів» — how the agent runs, not where it lands, so
               they sit under the ask rather than in the right column. Paired on one row: two
               narrow selects read as a couple and keep the modal from growing a scrollbar.
               A native harness takes its model in its own TUI (`/model`): the selects stay
               visible but inert, and this block carries the reason — the selects take no
               pointer events there, so hover and click reach the block, and it is focusable. -->
          <div
            class="agents-launcher__run"
            :class="{ 'agents-launcher__run--blocked': launchNative }"
            :role="launchNative ? 'group' : undefined"
            :tabindex="launchNative ? 0 : undefined"
            :aria-disabled="launchNative || undefined"
            :aria-label="launchNative ? t('agents.native.modelInTui') : undefined"
            v-tip="launchNative ? t('agents.native.modelInTui') : undefined"
            @click="launchNative && explainBlocked(t('agents.native.modelInTui'))"
          >
            <div class="agents-launcher__duo">
              <div>
                <div class="agents-launcher__label">{{ t('agents.session.model') }}</div>
                <!-- `searchable`: the catalog is ~26 rows all named «Claude …», so the way to
                     «Haiku» is to type it, not to scroll past twenty siblings. -->
                <KSelect
                  v-model="draftModel"
                  :options="modelPickOptions"
                  :placeholder="t('agents.launcher.defaultOption')"
                  :disabled="launchNative"
                  searchable
                />
              </div>
              <div>
                <div class="agents-launcher__label">{{ t('agents.launcher.effortLabel') }}</div>
                <KSelect v-model="draftEffort" :options="effortPickOptions" :placeholder="t('agents.launcher.defaultOption')" :disabled="launchNative" />
              </div>
            </div>
          </div>

          <!-- «Глибокий аналіз» — HOW the agent takes the task on, so it sits with the ask and
               the model rather than with where the branch lands. A card field: seeded from the
               «Нова задача» menu or from the card being edited, and switchable here either way,
               so a mis-picked menu item or a backlog card's mode is one click to change. Not
               conditional on «Режим»: a native harness gets the same opening prompt. -->
          <div class="agents-launcher__block agents-launcher__block--stack">
            <div class="agents-launcher__check">
              <KCheckbox
                :model-value="draftDeep"
                :label="t('agents.launcher.deepLabel')"
                :disabled="draftAutoRun || draftMarketer"
                @update:model-value="onDraftModes(withDeepAnalysis, $event)"
              />
              <p class="agents-launcher__check-desc">
                {{ draftMarketer ? t('agents.launcher.notWithMarketer') : t('agents.launcher.deepDesc') }}
              </p>
            </div>
            <!-- «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md, decision 13): the agent
                 analyses how people use the product or sets its tracking up. A card field like
                 «Глибокий аналіз», and excludes both other modes: it interviews the operator too. -->
            <div class="agents-launcher__check">
              <KCheckbox
                :model-value="draftMarketer"
                :label="t('agents.launcher.marketerLabel')"
                :disabled="draftDeep || draftAutoRun"
                @update:model-value="onDraftModes(withMarketer, $event)"
              />
              <p class="agents-launcher__check-desc">
                {{ draftDeep || draftAutoRun ? t('agents.launcher.marketerExcluded') : t('agents.launcher.marketerDesc') }}
              </p>
            </div>
            <!-- «Дозволити автовиконання»: «Посіпака» on the author's machine may take the card
                 by itself. It takes effect for «В беклог»; «Запустити» is a manual run and only
                 stores the flag. Not with «Глибокий аналіз» or «Маркетолог» (nobody is there to
                 interview), and only the author may switch it on — tasks_guard() refuses anyone else. -->
            <div class="agents-launcher__check">
              <KCheckbox
                :model-value="draftAutoRun"
                :label="t('minion.autoRun.label')"
                :disabled="draftDeep || draftMarketer || draftAutoRunLocked"
                @update:model-value="onDraftModes(withAutoRun, $event)"
              />
              <p class="agents-launcher__check-desc">
                {{
                  draftAutoRunLocked
                    ? t('minion.autoRun.authorOnly')
                    : draftMarketer
                      ? t('minion.autoRun.notWithMarketer')
                      : t('minion.autoRun.caption')
                }}
              </p>
            </div>
          </div>
        </div>

        <!-- RIGHT — where it lands -->
        <div class="agents-launcher__side">
          <!-- «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 3): the projects of
               the workspace this task works in — the same multi-select «Релізи» picks projects
               with. One is an ordinary task; several make one agent work in all of them, side by
               side in one session folder. None is the main one. -->
          <div>
            <div class="agents-launcher__label">{{ t('repos.label') }}</div>
            <KSelect
              multiple
              :values="draftRepos"
              :options="launchRepoOptions"
              :summary="launchReposSummary"
              :disabled="!!launchReposLocked"
              @update:values="onLaunchRepos"
            />
            <div class="agents-launcher__hint mono">{{ launchReposLocked ?? (draftLinked.length ? t('repos.hintMulti') : t('repos.hint')) }}</div>
          </div>

          <!-- «Гілка»: the branch name as it lands, `<prefix>/<slug>`, edited where it is read.
               The prefix is the ▾ chip in front (`tasks.prefix`, the type of work), the input
               is the rest (`tasks.branch_slug`). Left blank, the launch names it from the task
               with a model (docs/specs/2026-11-04-custom-branch-name.md); typed, it is slugified
               at launch, and the hint shows the name that lands when that changes what was
               typed. `for` points the box at the input, so a click on its padding or on the
               slash puts the caret there; a click on the chip stays the chip's (a button inside
               a <label> keeps its own activation). -->
          <div>
            <div class="agents-launcher__label">{{ t('agents.session.branch') }}</div>
            <label for="agents-launcher-branch-slug" class="agents-launcher__branch agents-launcher__branch--edit agents-launcher__branch--prefixed mono">
              <KSelect
                :model-value="draftPrefix"
                :options="prefixOptions"
                :label="t('agents.launcher.typeLabel')"
                inline
                @update:model-value="draftPrefix = $event as BranchPrefix"
              />
              <span class="agents-launcher__branch-slash" aria-hidden="true">/</span>
              <input
                id="agents-launcher-branch-slug"
                v-model="draftBranchSlug"
                class="agents-launcher__branch-input"
                :placeholder="t('agents.launcher.branchPlaceholder')"
                spellcheck="false"
                autocomplete="off"
              />
            </label>
            <div class="agents-launcher__hint mono">{{ branchNameHint }}</div>
            <div class="agents-launcher__hint mono">{{ branchHint }}</div>
          </div>

          <!-- «Оцінка, год»: the card's estimate (`tasks.estimate_minutes`), optional. The launch
               stamps it on the session and «Аналітика» compares it with the time to PR
               (docs/specs/2026-11-09-task-estimate.md). A refused value says so here and stops
               the save (submitLauncher). -->
          <div>
            <div class="agents-launcher__label">{{ t('agents.launcher.estimateLabel') }}</div>
            <label class="agents-launcher__branch agents-launcher__branch--edit mono">
              <input
                v-model="draftEstimate"
                class="agents-launcher__branch-input"
                inputmode="decimal"
                :placeholder="t('agents.launcher.estimatePlaceholder')"
                :aria-invalid="estimateInvalid || undefined"
                autocomplete="off"
              />
            </label>
            <div
              class="agents-launcher__hint mono"
              :class="{ 'agents-launcher__hint--error': estimateInvalid }"
              :role="estimateInvalid ? 'alert' : undefined"
            >{{ estimateInvalid ? t('agents.launcher.estimateInvalid') : t('agents.launcher.estimateHint') }}</div>
          </div>

          <!-- «Режим» — Kermanych's managed session, or the harness's own TUI in a terminal.
               Opens on the provider's default; a design card runs only in «Керманич», so its
               native modes are blocked with the reason (aria-disabled, as above). -->
          <div>
            <div class="agents-launcher__label">{{ t('agents.native.modeLabel') }}</div>
            <div class="agents-launcher__seg agents-launcher__seg--fit">
              <button
                v-for="opt in LAUNCH_MODES"
                :key="opt"
                type="button"
                class="agents-launcher__seg-btn mono"
                :class="{ 'agents-launcher__seg-btn--active': opt === draftMode, 'agents-launcher__seg-btn--blocked': !!modeBlockReason(opt) }"
                :aria-disabled="!!modeBlockReason(opt) || undefined"
                v-tip="modeBlockReason(opt)"
                @click="pickLaunchMode(opt)"
              >{{ opt === 'managed' ? t('agents.native.modeManaged') : opt }}</button>
            </div>
            <div class="agents-launcher__hint mono">{{ t('agents.native.modeHint') }}</div>
          </div>
          <div class="agents-launcher__block agents-launcher__block--stack">
            <div class="agents-launcher__check">
              <!-- Forced on while several repositories are picked: a multi-repo card always runs
                   in worktrees (its session folder holds one per repository). -->
              <KCheckbox
                :model-value="launchWorktree"
                :disabled="draftLinked.length > 0"
                :label="t('agents.launcher.worktreeLabel')"
                @update:model-value="(on: boolean) => (draftWorktree = on)"
              />
              <p class="agents-launcher__check-desc">
                {{ draftLinked.length ? t('repos.worktreeForced') : t('agents.launcher.worktreeDesc') }}
              </p>
            </div>
            <!-- The fork base is one repository's: several fork each from its own default branch. -->
            <div v-if="launchWorktree && !draftLinked.length" class="agents-launcher__from">
              <span class="agents-launcher__from-label mono">{{ t('agents.launcher.from') }}</span>
              <!-- `searchable`: `listBranches` hands over every local `refs/heads`, and in a
                   long-lived repo that is hundreds of rows sharing a handful of prefixes
                   («feature/…», «fix/…»). Scrolling to the base is hopeless there and
                   closed-list prefix type-ahead only walks the prefix; typing «csp» has to
                   find «fix/csp-iframe». -->
              <KSelect v-model="draftBaseBranch" :options="launchBranches" :loading="launchBranchesLoading" searchable />
            </div>
          </div>

          <!-- «Приховати з дошки» — a VIEW flag, so it sits beside the other launch
               switches rather than in the footer: it changes nothing about how the agent
               runs, only who has to look at the card. Not conditional on `draftWorktree`
               and not conditional on edit mode — unchecking it here is the only way back
               onto the board, since a hidden card has no card to click there. -->
          <div class="agents-launcher__block">
            <div class="agents-launcher__check">
              <KCheckbox v-model="draftHidden" :label="t('agents.launcher.hiddenLabel')" />
              <p class="agents-launcher__check-desc">
                {{ t('agents.launcher.hiddenDesc') }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <!-- The way out of a local-only project: a card lives in the cloud, so the project has
           to get there first. Below the form, above the controls, so it reads as the reason
           «В беклог» would refuse rather than as another launch option. -->
      <div v-if="needsPublish" class="agents-launcher__publish">
        <p class="agents__hint mono">{{ t('agents.hints.publishFirst') }}</p>
        <KSelect
          v-model="publishInto"
          :label="t('agents.launcher.workspaceLabel')"
          :options="workspaceOptions"
          :placeholder="t('agents.launcher.workspacePlaceholder')"
        />
        <KBtn :loading="publishing" :disabled="!publishInto || launchBusy !== null" @click="publishAndFile">
          {{ t('agents.launcher.publishBtn') }}
        </KBtn>
        <p v-if="!workspaceOptions.length" class="agents__hint mono">
          {{ t('agents.launcher.createWorkspaceFirst') }}
        </p>
      </div>

      <template #controls>
        <div class="agents-launcher__foot">
          <!-- Destructive, so it sits alone on the far side of the spacer instead of beside
               «Запустити». Only while editing: there is nothing to delete before the task
               exists, and this modal is the task's only detail view — the board's cards
               carry a ✕, but a task opened for editing must be closable from here too. -->
          <KBtn
            v-if="editingTask"
            variant="ghost"
            :loading="cardDelete.busyFor(editingTask.id)"
            :disabled="launcherLocked"
            @click="onDeleteCard(editingTask)"
          >
            {{ t('agents.launcher.delete') }}
          </KBtn>
          <span v-if="launcherError" class="agents__error" role="alert">{{ launcherError }}</span>
          <span v-else class="agents-launcher__foot-hint mono">{{ footHint }}</span>
          <span class="agents-launcher__spacer"></span>
          <KBtn variant="ghost" :disabled="launcherLocked" @click="launcherOpen = false">{{ t('agents.launcher.cancel') }}</KBtn>
          <KBtn
            variant="secondary"
            :loading="launchBusy === 'task'"
            :disabled="!canLaunch || launcherLocked"
            @click="submitLauncher(true)"
          >{{ editingTaskId ? t('agents.launcher.save') : t('agents.launcher.backlog') }}</KBtn>
          <!-- No `title` here either, and for the same reason: it only ever had content while
               the button was disabled, so it was never reachable. `footHint` above already
               renders BIND_HINT visibly, which is why the user never lost anything — the dead
               attribute only told the next reader that the reason was covered. -->
          <KBtn
            variant="primary"
            :loading="launchBusy === 'launch'"
            :disabled="!canLaunch || !isBound || launcherLocked"
            @click="submitLauncher(false)"
          >
            {{ t('agents.launcher.launch') }}<KKbd class="agents-launcher__kbd">⌘⏎</KKbd>
          </KBtn>
        </div>
      </template>
    </KModal>

    <!-- MERGE — pour a discussion branch's conclusion into its parent. A tester's run has no
         summary to edit: the api builds the doer's message from this run's verdicts. -->
    <KModal v-model="mergeOpen" :title="mergeTitle">
      <div class="agents__form">
        <p v-if="mergeIsTester" class="agents__hint">{{ t('tester.handoff.hint') }}</p>
        <template v-else>
          <label class="agents__field">
            <span class="agents__field-label">{{ t('agents.merge.summaryLabel') }}</span>
            <textarea
              v-model="mergeSummary"
              class="agents__textarea mono"
              rows="6"
              :placeholder="mergeIsReview ? t('agents.merge.summaryPlaceholderReview') : t('agents.merge.summaryPlaceholder')"
            />
          </label>
          <p class="agents__hint mono">
            {{ t('agents.merge.hint') }}
            (<code class="mono">merged</code>).
          </p>
        </template>
        <p v-if="mergeError" class="agents__error" role="alert">{{ mergeError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" @click="mergeOpen = false">{{ t('agents.launcher.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="mergeBusy" @click="submitMerge">{{ mergeIsTester ? t('tester.handoff.action') : mergeIsReview ? t('agents.merge.give') : t('agents.merge.pour') }}</KBtn>
      </template>
    </KModal>

    <!-- FINISH — retire the session: the worktree goes, the branch stays for its pull request -->
    <FinishSheet v-model="finishOpen" :session="finishFor" @focus="store.selectSession" />

    <!-- MERGED PR — the PR this session opened is merged on GitHub: offer to retire the session
         the way «Завершити» does (the api re-checks the merge and skips the documentation gate).
         Asked once per selection; «Не зараз» is not remembered. -->
    <KModal
      :model-value="!!prMerged"
      :title="t('agents.pr.mergedTitle')"
      :persistent="closeMergedAction.busy.value"
      @update:model-value="(open: boolean) => { if (!open) prMerged = null; }"
    >
      <div v-if="prMerged" class="agents__form">
        <!-- A cross-repo session: every repository's PR, all merged (the popup's rule). -->
        <template v-if="prMerged.check.pulls?.length">
          <p>{{ t('agents.pr.mergedLeadAll') }}</p>
          <ul class="agents__pull-list mono">
            <li v-for="p in pullsOf(prMerged.check)" :key="p.key" class="agents__pull">
              <span class="agents__pull-repo">{{ p.name }}</span>
              <a
                v-if="p.url"
                class="agents__meta-link"
                :href="p.url"
                target="_blank"
                rel="noopener noreferrer"
              >{{ p.label }}</a>
              <span v-else>{{ p.label }}</span>
              <span>{{ p.state }}</span>
            </li>
          </ul>
        </template>
        <i18n-t v-else keypath="agents.pr.mergedLead" tag="p">
          <template #pr>
            <a
              v-if="prMerged.check.url"
              class="agents__meta-link mono"
              :href="prMerged.check.url"
              target="_blank"
              rel="noopener noreferrer"
            >{{ prLabel(prMerged.check.url, prMerged.check.number) }}</a>
            <span v-else class="mono">PR</span>
          </template>
          <template #host>{{ hostName(prMerged.check.provider, prMerged.check.url) }}</template>
        </i18n-t>
        <template v-if="prMerged.check.leftover?.dirty || prMerged.check.leftover?.unpushed">
          <p v-if="prMerged.check.leftover?.dirty" class="agents__error">{{ t('agents.pr.leftoverDirty') }}</p>
          <p v-if="prMerged.check.leftover?.unpushed" class="agents__error">{{ t('agents.pr.leftoverUnpushed') }}</p>
          <i18n-t keypath="agents.pr.leftoverBranch" tag="p" class="agents__hint">
            <template #branch><code class="mono">{{ prMerged.branch }}</code></template>
          </i18n-t>
        </template>
        <p v-if="closeMergedError" class="agents__error" role="alert">{{ closeMergedError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="closeMergedAction.busy.value" @click="prMerged = null">{{ t('agents.pr.notNow') }}</KBtn>
        <KBtn
          variant="primary"
          :loading="closeMergedAction.busy.value"
          @click="prMerged && closeMergedAction.run(prMerged.id)"
        >{{ t('agents.pr.close') }}</KBtn>
      </template>
    </KModal>

    <DocTaskDialog v-model="docTaskOpen" :session="docTaskSession" :path="docTaskPath" :repo="docTaskRepo" />
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../lib/confirm';
import {
  buildChatBlocks,
  branchName,
  slugify,
  taskNameFromText,
  skillsUsed,
  docsRead,
  isDocPath,
  docsLayoutKind,
  type DocChange,
  type DocsWriteKind,
  type GitProvider,
  type ImageInput,
  type PrCheck,
  type PrCheckState,
  type RepoPull,
  type Session,
  type SessionStatus,
  type TranscriptEntry,
  type ThinkingLevel,
  type RpcExtensionUIResponse,
  type WorktreeSetupInfo,
  type ProjectWorktreeSetup,
  type ProjectWorktreeSetupCard,
} from '@kermanych/core';
import { createTask as cloudCreateTask, signedTaskImageUrls } from '@kermanych/cloud';
import type { Task } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useRouter } from 'vue-router';
import { useCukChat } from 'stores/cuk-chat';
import { useProjects } from 'stores/projects';
import { useBoard } from 'stores/board';
import { useAuth } from 'stores/auth';
import { api, type FileDiff, type MessageMode } from '../lib/api';
import { EXPAND_ALL_NONE, nextExpandAll, type ExpandAllCommand } from '../lib/expand-all';
import { sessionScopedProjectIds } from '../lib/scope';
import { BUCKETS } from '../lib/buckets';
import { terminalPath } from '../lib/screen-capture';
import { bucketOf, type Bucket } from '@kermanych/core';
import { activeAgentCount, projectNodeId, sessionNodeId, workspaceNodeId } from '../lib/agentMap';
import { changedDocsView, ownReports, unionInOrder } from '../lib/session-reports';
import { imageToFile } from '../lib/images';
import {
  autoRunSwitchLocked,
  cardModesFromCard,
  myBacklogTasks,
  estimateMinutesFromText,
  estimateTextFromMinutes,
  taskInsertFromDraft,
  taskPatchFromDraft,
  withAutoRun,
  withDeepAnalysis,
  withMarketer,
  type CardModes,
  type NewTaskMode,
} from '../lib/tasks-view';
import { planBacklogPublication } from '../lib/publish-backlog';
import {
  agentsOrder,
  byAgentsGroup,
  byNewestSession,
  byNewestTask,
  filterSessions,
  filterTaskCards,
  forkMarks,
  newestActivityAt,
  newestUpdateAt,
} from '../lib/agents-board';
import KPanel from 'components/kit/KPanel.vue';
import KRequestBlock from 'components/kit/KRequestBlock.vue';
import AgentMap from 'components/agents/AgentMap.vue';
import KStatusDot from 'components/kit/KStatusDot.vue';
import KTag from 'components/kit/KTag.vue';
import KSessionCard from 'components/kit/KSessionCard.vue';
import SessionFindings from 'components/agents/SessionFindings.vue';
import KAnalysisMark from 'components/kit/KAnalysisMark.vue';
import KMarketerMark from 'components/kit/KMarketerMark.vue';
import DocTaskDialog from 'components/docs/DocTaskDialog.vue';
import { canTaskFromDoc, isDesignReadme, taskSourceLabel } from '../lib/doc-task';
import KMinionMark from 'components/kit/KMinionMark.vue';
import KScheduleMark from 'components/kit/KScheduleMark.vue';
import KDecisionMark from 'components/kit/KDecisionMark.vue';
import KNotNeededMark from 'components/kit/KNotNeededMark.vue';
import { cardDecisionReason, cardNotNeededReason, sessionDecisionReason, sessionNotNeededReason } from '../lib/minion';
import KSplitButton from 'components/kit/KSplitButton.vue';
import { listedUnder, previewProjectOf, repoNames, repoOptions, sessionOwner, sessionRepoIds, sharedWith, taskRepoIds } from '../lib/task-repos';
import KIcon, { type KIconName } from 'components/kit/KIcon.vue';
import KSubNav from 'components/kit/KSubNav.vue';
import KTabs from 'components/kit/KTabs.vue';
import KDiffView from 'components/kit/KDiffView.vue';
import KAiMark from 'components/kit/KAiMark.vue';
import KBtn from 'components/kit/KBtn.vue';
import KKbd from 'components/kit/KKbd.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import KModal from 'components/kit/KModal.vue';
import KAttachStrip from 'components/kit/KAttachStrip.vue';
import KHelperPicker from 'components/kit/KHelperPicker.vue';
import KFilePicker from 'components/kit/KFilePicker.vue';
import KDictation from 'components/kit/KDictation.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KField from 'components/kit/KField.vue';
import KSelect from 'components/kit/KSelect.vue';
import { BRANCH_PREFIXES, minionTakeoverAllowed, platformHasBrowser, platformHasDevice, prependHelper, type BranchPrefix } from '@kermanych/core';
import { useImageAttach } from '../composables/useImageAttach';
import { useFileMention } from '../composables/useFileMention';
import { useDictationField } from '../composables/useDictationField';
import { useNow } from '../composables/useNow';
import { useMarkSeen } from '../composables/useMarkSeen';
import { hasDraft, newTaskDraftKey, sessionDraftKey, taskDraftKey, useDraft } from '../lib/drafts';
import { relativeTime, renderTime } from '../lib/time';
import { tokens, usageTokens, usd } from '../lib/format';
import { EFFORT_OPTIONS } from '../lib/effort';
import { modelOptions, effortOptions } from '../lib/models';
import { useResizablePanel } from '../composables/useResizablePanel';
import { useVirtualList } from '../composables/useVirtualList';
import { defaultLaunchMode, engineIdLabelKey, nativeHarnessName, nativeRuntimeFor, sessionCostKnown, sessionLaunchMode, LAUNCH_MODES, type LaunchMode } from '../lib/native-session';
import KTerminalView from 'components/kit/KTerminalView.vue';
import KBrowserPane from 'components/kit/KBrowserPane.vue';
import KPreviewWebPane from 'components/kit/KPreviewWebPane.vue';
import KDevicePane from 'components/kit/KDevicePane.vue';
import { previewTabStatus } from '../lib/preview-view';
import FinishSheet from 'components/agents/FinishSheet.vue';
import QaRunButton from 'components/agents/QaRunButton.vue';
import QaVerdict from 'components/agents/QaVerdict.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import { runningTesterOf, testRunRoute } from '../lib/tester';
import KStatusLine from 'components/kit/KStatusLine.vue';
import { conflictFix, gitHostPart, renderNote, setupRerunBlocked, setupStage, type RepoLoop, type StageState, type StatusLineLoading } from '../lib/status-line';
import { usePrLoop } from 'stores/pr-loop';
import { useOmpCheck } from 'stores/omp-check';
import { useSessionBrowser } from 'stores/browser';
import { useSendPicks } from '../composables/useSendPicks';
import { historyLoadFor } from '../lib/open-session-history';
import { slotWaitLabel } from '../lib/slot-wait';
import { markdownPreview } from '../lib/markdown-preview';
import KSkeleton from 'components/kit/KSkeleton.vue';
import { useAsyncAction, useKeyedAction, errorText } from '../composables/useAsyncAction';
import { useVoicePanel } from '../composables/useVoicePanel';
import { nextMode as modeFor } from '../lib/message-mode';
import { useOptimisticValue } from '../composables/useOptimisticValue';
import { useLoadPhase } from '../composables/useLoadPhase';
import { useHeldTranscript } from '../composables/useHeldTranscript';
import { useTaskDetails } from '../composables/useTaskDetails';
import { usePending } from 'stores/pending';
import { needsSignIn } from '../lib/session-auth';
import WelcomeScreen from 'components/onboarding/WelcomeScreen.vue';
import { useOnboarding } from 'stores/onboarding';

// The Агенти screen (design-system section 07): the board of session cards for whatever is
// in scope — one project, or every project of a workspace — plus the full panel for the
// selected session and the new-agent launcher. All mutations go through the Pinia store.
const store = useOrchestrator();
const prLoop = usePrLoop();
const ompCheck = useOmpCheck();
const { t, locale } = useI18n();
// Sessions waiting for the server to report an action's result (stopped, deleted, forked…).
const pending = usePending();

// The welcome takes the centre while the account has nothing bound here. While the lists are
// still loading it takes it only with nothing selected: a selection is a returning account,
// whose board is about to render, and a welcome skeleton in between would be a flash.
const onb = useOnboarding();
const showWelcome = computed(() =>
  onb.welcomeState === 'loading'
    ? !store.selectedProjectId && !store.selectedWorkspaceId
    : onb.welcomeState !== null,
);

// ── Agent map (spec docs/specs/2026-10-22-agent-map.md) ───────────────────
// Open: the map stands in for the chat pane. Not persisted — a reload shows the usual screen.
const mapOpen = ref(false);
// What the map fits into view when it opens: the button aims at the rail's selection, ◈ at its
// session (unfolded, so the subagents it was pressed for are on screen).
const mapFocus = ref<{ id: string | undefined; unfold: boolean }>({ id: undefined, unfold: false });
const activeAgents = computed(() => activeAgentCount(store.sessions));

function toggleAgentMap(): void {
  if (mapOpen.value) {
    mapOpen.value = false;
    return;
  }
  const scope = store.selectedProjectId
    ? projectNodeId(store.selectedProjectId)
    : store.selectedWorkspaceId
      ? workspaceNodeId(store.selectedWorkspaceId)
      : undefined;
  mapFocus.value = { id: scope, unfold: false };
  mapOpen.value = true;
}

function openAgentMapAt(sessionId: string): void {
  mapFocus.value = { id: sessionNodeId(sessionId), unfold: true };
  mapOpen.value = true;
}

// A session card on the map, like a card in the list, means «go to this agent». A Синергія
// session opens on «Синергія» instead (MainLayout's selection watcher), since this page has no row for it.
function onMapOpenSession(id: string): void {
  mapOpen.value = false;
  store.selectSession(id);
}
// Anything else that opens a session — a notification, the parent ↑ — shows its chat too.
watch(
  () => store.selectedSessionId,
  (id) => {
    if (id) mapOpen.value = false;
  },
);

// The cloud project list: the authority on which projects a selected workspace holds (see
// `scopedIds`), and the cloud row a card or a doc-task needs.
const projects = useProjects();
// The shared board's task cards. «Нова задача» files one here — a card is the only form of
// task a teammate can ever see — and «Задачі» lists the ones assigned to me.
const board = useBoard();
// The card's assignee is the person filing it, so the launcher needs to know who that is.
const auth = useAuth();

const now = useNow();

const router = useRouter();

// The tabs (lib/buckets.ts): Агенти / Завершені / Задачі, driven by store.selectedBucket.
// Active = an agent whose process is alive or is blocked on the operator. Archiving and a
// review refuse these (the API re-checks with core's ACTIVE_STATUSES).
const ACTIVE_STATUSES: readonly SessionStatus[] = ['queued', 'thinking', 'tool', 'waiting_input'];
// The one bucket whose ACTIONS differ (unarchive vs. the full control set) keys off the
// session's own `archived` flag, not this — a merged agent shares the «Завершені» view but
// keeps its reopen/delete controls.
const showCompleted = computed(() => store.selectedBucket === 'completed');
const showTasks = computed(() => store.selectedBucket === 'tasks');
const agentsTab = computed(() => store.selectedBucket === 'agents');
function onBucketTab(value: string): void {
  const bucket = BUCKETS.find((b) => b === value);
  if (bucket) store.setBucket(bucket);
}

// ── Search ────────────────────────────────────────────────────────────────
// One query over both kinds of row the column holds. It narrows what is RENDERED and nothing
// else: the tab still decides which bucket, and still counts that bucket whole.
const query = ref('');
const filtering = computed(() => query.value.trim() !== '');
// The field behind the magnifier. Shown while asked for, and for as long as it holds text, so
// a narrowed list is never on screen without the query that narrowed it.
const searchOpen = ref(false);
const searchShown = computed(() => searchOpen.value || query.value !== '');
const searchField = ref<InstanceType<typeof KField> | null>(null);
function closeSearch(): void {
  query.value = '';
  searchOpen.value = false;
}
function toggleSearch(): void {
  if (searchShown.value) {
    closeSearch();
    return;
  }
  searchOpen.value = true;
  void nextTick(() => searchField.value?.focus());
}
// An empty field folds when focus leaves it — unless focus went to the magnifier, whose own
// click is about to close it (folding here first would let that click open it again).
function onSearchFocusOut(e: FocusEvent): void {
  if (query.value !== '') return;
  const to = e.relatedTarget as HTMLElement | null;
  if (to?.closest('.agents__search, .agents__search-btn')) return;
  searchOpen.value = false;
}
// A query belongs to the list in front of the operator, so it dies with that list: a
// leftover «auth» after a click on another tab or another project reads as an empty board,
// and that tab's own empty-state text would then be a lie about what is there.
watch(
  () => [store.selectedBucket, store.selectedProjectId, store.selectedWorkspaceId],
  closeSearch,
);

// ── Scope: workspace → project → session ──────────────────────────────────
// The same three levels the board answers one step up, with the one difference that decides
// this whole file: a local session needs NO cloud to exist. So the cloud is consulted for
// exactly one question here — which projects a workspace holds — and nothing else on this
// page (the sessions, the buckets, the launcher, the log, the changes, git) reads it at all.
//
// The rule itself lives in lib/scope.ts, with its three cases and the reason each is what it
// is. It is there rather than here because it decides whether a developer's running agents
// render at all, apps/ui has no component tests, and a `.vue` file is where that decision
// cannot be covered (scope.ts:1-3). The tab counts ask the same function, so a count and the
// list under it cannot disagree about what is in scope.
const scopedIds = computed(() =>
  sessionScopedProjectIds(
    { workspaceId: store.selectedWorkspaceId, projectId: store.selectedProjectId },
    { projects: projects.projects, listRead: projects.listRead },
    store.projectWorkspace,
  ),
);
const inScope = computed(() => new Set(scopedIds.value));

// Every non-chat, non-Синергія session in scope, with the tab bucketOf files it
// under — the one rule the counts and the list share, so a fork sits in its parent's tab here
// exactly as it is counted there. Researches live in the avatar window and Синергія sessions on
// Синергія, each its only view; «Карта агентів» still shows them, because they are running
// agents (AgentMap reads the store itself). «Імплементувати» clears `synergy`, and the session
// shows up here as an ordinary agent. A «Тестування» run's agent (`testRun`) is neither here nor
// on the map: that page is its only view (docs/specs/2026-12-02-testing-scenarios.md).
const scopedBuckets = computed(() => {
  const byId = new Map(store.sessions.map((s) => [s.id, s]));
  const parent = (id: string): Session | undefined => byId.get(id);
  const projectId = store.selectedProjectId;
  const out: { session: Session; bucket: Bucket }[] = [];
  for (const s of store.sessions) {
    if (s.kind === 'chat' || s.synergy || s.testRun) continue;
    // A fork is wherever the agent it hangs off is; a multi-repo session is listed under its
    // workspace only, never under one of its projects (docs/specs/2026-12-05-multi-repo-tasks.md,
    // decision 4 as amended on 2026-12-07).
    const ids = sessionRepoIds(sessionOwner(s, parent));
    if (projectId ? !listedUnder(ids, projectId) : !ids.some((id) => inScope.value.has(id))) continue;
    out.push({ session: s, bucket: bucketOf(s, parent) });
  }
  return out;
});

// Every row the selected tab holds, before the search box narrows it. The tab's count and the
// «знайдено N з M» line are both stated against this.
const scopedSessions = computed(() =>
  scopedBuckets.value.filter((r) => r.bucket === store.selectedBucket).map((r) => r.session),
);

// Board order. «Агенти» puts the agents that need the operator first, then the rest, both in
// LAUNCH order (lib/agents-board.ts agentsOrder): every running agent stamps lastActivityAt on
// each event, so ordering live rows by it made two agents working at once trade places on
// every tool call. The other tabs hold work that has stopped moving, so recency there is
// stable and still means «the one that finished last leads»; each discussion child follows
// its parent (a one-level tree), and orphans (parent in another tab) still render, at the end.
const boardRows = computed<Session[]>(() => {
  const matched = filterSessions(scopedSessions.value, query.value);
  if (agentsTab.value) return agentsOrder(matched);
  const all = [...matched].sort(byNewestSession);
  const parents = all.filter((s) => !s.parentSessionId);
  const out: Session[] = [];
  for (const p of parents) {
    out.push(p);
    for (const c of all.filter((s) => s.parentSessionId === p.id)) out.push(c);
  }
  for (const s of all) if (!out.includes(s)) out.push(s);
  return out;
});

// One resolver for a project's label: the LOCAL row's name, which the last successful sync
// mirrored from the cloud — so it is the name the online tree shows, and it still reads with
// Supabase unreachable.
function projectName(id: string): string {
  return store.projects.find((p) => p.id === id)?.name ?? t('agents.board.unknownProject');
}

// Under a workspace scope the cards come from several projects, and KSessionCard names only
// the branch — so the project is stated once per run of cards rather than once per card: the
// column is 300px wide and a per-card label would cost more than it tells. Under a project
// scope there is one group and no label — the switcher already says which project that is.
//
// Group ORDER follows the rows' own promise. Under «Агенти» that is the tab's rule one level
// up — a project with an agent that needs the operator leads, then the newest launch
// (byAgentsGroup). Elsewhere a project leads on its freshest row, so «newest at the top»
// holds across the whole column and not merely inside each group — taken from the group's
// rows rather than from the first one pushed into it, which is not equivalent: a fork may be
// newer than the parent it follows, and boardRows sweeps orphans to the very END.
const groupByProject = computed(() => !store.selectedProjectId);
type BoardGroup = { projectId: string; name: string; rows: Session[] };
const boardGroups = computed<BoardGroup[]>(() => {
  const groups = new Map<string, BoardGroup>();
  for (const s of boardRows.value) {
    let group = groups.get(s.projectId);
    if (!group) {
      group = { projectId: s.projectId, name: projectName(s.projectId), rows: [] };
      groups.set(s.projectId, group);
    }
    group.rows.push(s);
  }
  const out = [...groups.values()];
  if (agentsTab.value) return out.sort((a, b) => byAgentsGroup(a.rows, b.rows));
  const newest = new Map(out.map((g) => [g.projectId, newestActivityAt(g.rows)]));
  return out.sort((a, b) => newest.get(b.projectId)! - newest.get(a.projectId)!);
});

// My backlog inbox: the cards I have to work, in the same scope the session list uses, so
// one sidebar click narrows both. Unclaimed team cards live on Дошка by design.
// A multi-repo card is in that scope under its workspace only, like its session.
const nearbyCards = computed(() =>
  myBacklogTasks(board.tasks, auth.user?.id ?? '', scopedIds.value),
);
const scopedCards = computed(() => {
  const projectId = store.selectedProjectId;
  return projectId ? nearbyCards.value.filter((c) => listedUnder(taskRepoIds(c), projectId)) : nearbyCards.value;
});
// myBacklogTasks filters WITHOUT sorting — the board store keeps the rows by `created_at`
// ascending — so this is where the inbox's order is decided: the card touched last leads.
const taskCards = computed(() =>
  [...filterTaskCards(scopedCards.value, query.value)].sort(byNewestTask),
);

type TaskGroup = { projectId: string; name: string; newest: number; rows: Task[] };
// Cards are all `backlog`, so there is no status to order groups by — and no need for one:
// the freshest card leads its project, the same rule the session groups follow.
const taskGroups = computed<TaskGroup[]>(() => {
  const groups = new Map<string, TaskGroup>();
  for (const c of taskCards.value) {
    let group = groups.get(c.projectId);
    if (!group) {
      group = { projectId: c.projectId, name: projectName(c.projectId), newest: 0, rows: [] };
      groups.set(c.projectId, group);
    }
    group.rows.push(c);
  }
  const out = [...groups.values()];
  for (const g of out) g.newest = newestUpdateAt(g.rows);
  return out.sort((a, b) => b.newest - a.newest);
});

// What each tab holds, whatever the search box left on screen: «знайдено N з M» states the
// matched figure beside the box that produced it. «Задачі» holds my backlog cards too, so
// its count includes them — a count that disagrees with the list it counts is worse than none.
const bucketCounts = computed(() => {
  const counts: Record<Bucket, number> = { agents: 0, completed: 0, tasks: scopedCards.value.length };
  for (const r of scopedBuckets.value) counts[r.bucket]++;
  return counts;
});
const boardCount = computed(() => bucketCounts.value[store.selectedBucket]);
// Under a project: the tasks of several repositories, this one among them, that each tab leaves
// out — my backlog cards under «Задачі», the agents (not their forks) in their own tabs. The row
// above the list states the selected tab's and opens the workspace that lists them.
const sharedCounts = computed(() => {
  const projectId = store.selectedProjectId;
  const counts: Record<Bucket, number> = { agents: 0, completed: 0, tasks: 0 };
  if (!projectId) return counts;
  counts.tasks = nearbyCards.value.filter((c) => sharedWith(taskRepoIds(c), projectId)).length;
  const parent = (id: string): Session | undefined => store.sessions.find((x) => x.id === id);
  for (const s of store.sessions) {
    if (s.kind === 'chat' || s.synergy || s.testRun || !sharedWith(sessionRepoIds(s), projectId)) continue;
    counts[bucketOf(s, parent)]++;
  }
  return counts;
});
const sharedHere = computed(() => sharedCounts.value[store.selectedBucket]);
const matchedCount = computed(
  () => boardRows.value.length + (showTasks.value ? taskCards.value.length : 0),
);
// The tabs. «Завершені» carries no number: it is the size of the archive, not work waiting,
// and it grows without bound — at the 300px column a third count would not fit the row.
const bucketTabs = computed(() =>
  BUCKETS.map((b) => ({
    value: b,
    label: t(`agents.bucket.${b}`),
    ...(b === 'completed' ? {} : { count: bucketCounts.value[b] }),
  })),
);

// ── The rendered list ─────────────────────────────────────────────────────
// One flat row model for the whole column, because the list is virtualised: a windowed list
// mounts rows by INDEX, and a nest of «group label, then its cards» blocks cannot answer what
// row 37 is. `lead` marks the very first row, so the leading group label drops the padding
// that separates the later ones from the cards above them.
type BoardItem =
  | { kind: 'group'; key: string; name: string; lead: boolean }
  | { kind: 'note'; key: string }
  | { kind: 'card'; key: string; card: Task }
  | { kind: 'session'; key: string; session: Session; fork: boolean; forkContinues: boolean };

const boardItems = computed<BoardItem[]>(() => {
  const items: BoardItem[] = [];
  if (showTasks.value) {
    for (const g of taskGroups.value) {
      if (groupByProject.value)
        items.push({ kind: 'group', key: `tg:${g.projectId}`, name: g.name, lead: !items.length });
      for (const c of g.rows) items.push({ kind: 'card', key: `t:${c.id}`, card: c });
    }
    if (boardRows.value.length) items.push({ kind: 'note', key: 'stranded' });
  }
  for (const g of boardGroups.value) {
    if (groupByProject.value)
      items.push({ kind: 'group', key: `sg:${g.projectId}`, name: g.name, lead: !items.length });
    // A fork and its parent share a project, so a group never splits a family.
    const marks = forkMarks(g.rows);
    g.rows.forEach((s, i) => {
      const m = marks[i]!;
      items.push({ kind: 'session', key: `s:${s.id}`, session: s, fork: m.fork, forkContinues: m.continues });
    });
  }
  return items;
});

// Rows per mounted page. The board is the one list in the app with no upper bound on its
// length — every agent a machine has ever run ends up in «Завершені» — and every row is a
// KSessionCard subtree with a status dot, a relative clock and an accounting line, so the
// cost of mounting them all is paid on every tick of `now`. Twenty is a screenful and a half
// at the 300px column's card height, which is what makes a page boundary invisible.
const BOARD_PAGE = 20;
// A card with no accounting line measures ~76px and one with ~104px; the estimate only has to
// make the scrollbar plausible for rows nobody has scrolled to yet, and is replaced by the
// real height the moment a row is mounted.
const BOARD_ROW_ESTIMATE = 96;
const boardEl = ref<HTMLElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const { window: listWindow } = useVirtualList({
  root: boardEl,
  list: listEl,
  count: () => boardItems.value.length,
  keyAt: (i) => boardItems.value[i]!.key,
  page: BOARD_PAGE,
  estimate: BOARD_ROW_ESTIMATE,
});
const visibleItems = computed(() =>
  boardItems.value.slice(listWindow.value.start, listWindow.value.end),
);

// Back to the top whenever the list itself changes meaning: a narrowed list shown from its
// middle hides its best matches above the fold, and a bucket switch that kept the old scroll
// offset would open the new list somewhere in its past.
watch([query, () => store.selectedBucket], () => {
  if (boardEl.value) boardEl.value.scrollTop = 0;
});

// «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1 and 3): the projects the
// card in the launcher works in, in the order they were picked. One is an ordinary task; several
// make one agent work in all of them. Creating: the selected project, or none yet under a
// workspace scope. Editing a backlog task or spinning one out of a transcript: that card's or
// session's own repositories — a workspace scope can list a task from a project other than the
// selection. Set by openLauncher()/openTaskFromText() and the field itself (onLaunchRepos).
const draftRepos = ref<string[]>([]);
// The first of them: the project the card's row is filed under. The head tag, the fork-base list
// and the default model answer about it; nothing in the form calls it the main one.
const launchProjectId = computed(() => draftRepos.value[0]);
const draftLinked = computed(() => draftRepos.value.slice(1));
// The workspace the launcher opened in: whose projects «Репозиторії» offers while none is picked.
const launchWorkspaceId = ref<string | undefined>(undefined);
const launchProject = computed(() =>
  store.projects.find((p) => p.id === launchProjectId.value),
);

// The single accented context name in the launcher head: the workspace the task lands in.
// `projectWorkspace` is the orchestrator's downward map (project id → workspace id); the
// name comes from the cloud workspace list. Falls back to the project name for a local
// project that has no workspace yet, so the head is never blank.
const launchScopeName = computed(() => {
  const id = launchProjectId.value;
  const wsId = (id ? store.projectWorkspace[id] : undefined) ?? launchWorkspaceId.value;
  return (wsId ? projects.workspaceById.get(wsId)?.name : undefined) ?? launchProject.value?.name;
});

// Requirement 3 in the UI: a task can be created, edited and moved without a binding, but
// nothing that touches the repo may run. A workspace is a place a task can start from too: the
// launcher's «Репозиторії» picks which of its projects the task works in. `unboundRepo` is the
// first picked repository this machine has no checkout of — what «Запустити» is refused for,
// while the card may still be filed (it is a saved plan).
const unboundRepo = computed(() => draftRepos.value.find((id) => !store.projects.find((p) => p.id === id)?.localRepoPath));
const isBound = computed(() => draftRepos.value.length > 0 && !unboundRepo.value);
// «FE · BE» on a card or a session of several repositories; a single one needs no label — its
// group heading and its branch already say where it is.
function reposLabel(ids: readonly string[]): string | undefined {
  return ids.length > 1 ? repoNames(ids, projectName) : undefined;
}
// The three explanatory bubbles in the meta list. `v-tip`, not the native `title` they used to
// be: that one drew the OS rectangle after a ~1s delay, the single square bubble left in a
// rounded UI. A <dt> is neither focusable nor disabled, so the directive fires on it.
const skillsHint = computed(() => t('agents.session.skillsHint'));
// The bubble says where to spend the id (bug reports, logs) rather than leaving an opaque uuid on
// screen; the worktree folder is named after the branch, not the id.
const sessionIdHint = computed(() => t('agents.session.idHint'));
// The engine's own handle, which is what `--resume` takes — our id names the folder, not the
// conversation. A claude or codex session keeps its id in `ompSessionId` (`codex resume`
// takes the id, not the rollout file). A managed omp agent reports
// a sessionId too, but its resume goes through Kermanych, so printing it would promise a
// `--resume` that does not exist; a native omp session prints its session FILE, which
// `omp --resume` takes. Read from the session row, so a dormant agent still states it.
const engineSessionId = computed(() => {
  const s = selectedSession.value;
  if (s?.runtime === 'claude-code' || s?.runtime === 'codex') return s.ompSessionId;
  return s?.native ? s.ompSessionFile ?? s.ompSessionId : undefined;
});
const engineSessionIdHint = computed(() => {
  const s = selectedSession.value;
  if (!s?.native || s.runtime === 'claude-code') return t('agents.session.engineIdHint');
  return s.runtime === 'codex' ? t('agents.native.engineIdHintCodex') : t('agents.native.engineIdHintOmp');
});
const selectedSession = computed(() =>
  store.sessions.find((s) => s.id === store.selectedSessionId),
);
// «Сесія» → «Репозиторії» (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 4 and 8): the
// session's repositories, and the ones it can still take — the other projects of its workspace
// bound on this machine. Offered to a managed agent with a worktree of its own; what only the
// api knows (a turn in flight, a branch already in that repository) it refuses with its reason.
const sessionRepos = computed(() => (selectedSession.value ? sessionRepoIds(selectedSession.value) : []));
const addRepoOptions = computed(() => {
  const s = selectedSession.value;
  const workspace = s ? store.projectWorkspace[s.projectId] : undefined;
  if (!s || !workspace || s.kind !== 'agent' || s.native || s.synergy || !s.worktree || !s.worktreePath) return [];
  return store.projects
    .filter((p) => p.localRepoPath && store.projectWorkspace[p.id] === workspace && !sessionRepos.value.includes(p.id))
    .map((p) => ({ value: p.id, label: p.name }));
});
// A single-repository session becomes a multi-repo one: its worktree moves and its agent starts
// again in the session folder, so the operator is asked first, in those words.
const addRepoAction = useAsyncAction(async (projectId: string) => {
  const s = selectedSession.value;
  if (!s) return;
  const project = projectName(projectId);
  const message = t(s.extraRepos?.length ? 'repos.addMulti' : 'repos.addSingle', { project, branch: s.branch });
  if (!(await confirmAction({ title: t('repos.addTitle', { project }), message, confirmLabel: t('repos.addConfirm') }))) return;
  await store.addSessionRepo(s.id, projectId);
  store.notify(t('repos.added', { project }), 'info');
});
// Voice from the detail panel: local dictation into its composer, or the Live conversation
// (docs/specs/2026-11-14-local-voice-dictation.md, decision 2; 2026-11-02-voice-conversation.md).
// The composer clears on send and the store shows the «надсилаю…» bubble at once; the panel
// ref is also how a refused message gets its text and images back.
const panelRef = ref<InstanceType<typeof KPanel> | null>(null);
const voicePanel = useVoicePanel(() => selectedSession.value, { live: true, composer: () => panelRef.value?.dictationHost });
const selectedDecision = computed(() => (selectedSession.value ? sessionDecisionReason(t, selectedSession.value) : undefined));

// Inline rename of the open agent: double-click its name in the header. Enter and blur
// commit, Esc discards; `renaming` also gates the blur so an Enter commit does not save twice
// (the «Дослідження» panel's rename works the same way). The new name shows at once and is held until the
// session row reports it (useOptimisticValue); it belongs to the session it was made on
// (`renameFor`), so switching agents mid-save never paints it onto another one.
const renaming = ref(false);
const renameDraft = ref('');
const renameInput = ref<HTMLInputElement | null>(null);
const renameFor = ref<string | null>(null);
const sessionName = useOptimisticValue<string>(
  () => (renameFor.value ? store.sessions.find((s) => s.id === renameFor.value)?.name ?? '' : ''),
  async (name) => {
    if (renameFor.value) await store.renameSession(renameFor.value, name);
  },
);
const renameOnScreen = computed(() => !!selectedSession.value && renameFor.value === selectedSession.value.id);
const shownName = computed(() =>
  renameOnScreen.value ? sessionName.value.value : selectedSession.value?.name ?? '',
);
function startRename(): void {
  if (!selectedSession.value) return;
  renameDraft.value = shownName.value;
  renaming.value = true;
  void nextTick(() => renameInput.value?.select());
}
function cancelRename(): void {
  renaming.value = false;
}
// One save at a time (useOptimisticValue ignores a set while one runs): a rename of another
// agent made while the last one is still saving waits its turn instead of being dropped, and
// `renameFor` moves only when its own save starts, so the in-flight name stays on its agent.
let renameQueue: Promise<void> = Promise.resolve();
function commitRename(): void {
  if (!renaming.value) return;
  renaming.value = false;
  const s = selectedSession.value;
  const name = renameDraft.value.trim();
  if (!s || !name || name === shownName.value) return;
  renameQueue = renameQueue.then(() => {
    renameFor.value = s.id;
    return sessionName.set(name);
  });
}
// Another agent opened mid-edit: the draft belonged to the one that was on screen.
watch(() => store.selectedSessionId, () => { renaming.value = false; });
const selectedNotNeeded = computed(() => (selectedSession.value ? sessionNotNeededReason(t, selectedSession.value) : undefined));

// The open session is read for the sidebar's unread-result ring and the Dock icon's number.
useMarkSeen(() => selectedSession.value);

// A session whose worktree has been retired keeps `worktree: true` but loses its
// `worktreePath` — this is every finished/merged agent now in «Завершені» or «Очікують». The
// git-backed Зміни pane has no directory to read then, so instead of firing a request that
// comes back «session has no worktree» / ENOENT and painting the pane with a red error, it
// shows a calm empty-state. Derived so the pane and the file-manager dock agree on it.
const worktreeGone = computed(
  () => !!selectedSession.value?.worktree && !selectedSession.value.worktreePath,
);

// The agent this session was forked off, when it is a branch. Read from the whole session
// list, not the board: a branch stays open while its parent sits in another bucket, and the
// way back up the tree has to work from there too — the board's elbow may be off screen.
const parentOfSelected = computed<Session | undefined>(() =>
  selectedSession.value?.parentSessionId
    ? store.sessions.find((s) => s.id === selectedSession.value?.parentSessionId)
    : undefined,
);
// The tester walking the selected doer's QA checklist right now (docs/specs/2026-11-04-qa-tester-agent.md).
const runningTester = computed(() => (selectedSession.value ? runningTesterOf(store.sessions, selectedSession.value.id) : undefined));
function openTester(s: Session): void {
  if (s.testRun) void router.push(testRunRoute(s.testRun));
  else store.selectSession(s.id);
}

// A plain load that failed leaves `transcripts[id]` unset; this ends the skeleton for it.
const transcriptFailed = ref<string | null>(null);
// `transcripts[id]` is `undefined` until the first load answers; the derived views below fold
// that into [] (nothing to count yet), and `logPhase` is what tells «not loaded» from «empty»,
// so «Журнал порожній» never stands in for a log that is still on its way.
const transcriptLoaded = computed(() => {
  const id = store.selectedSessionId;
  return !id || store.transcripts[id] !== undefined || transcriptFailed.value === id;
});
const logPhase = useLoadPhase(() => !transcriptLoaded.value);
// The selected session's log stays resident while it is on screen (the store evicts past its
// cap); one evicted after the operator moved on reads `undefined` again, and the watcher that
// loads history on selection brings it back.
useHeldTranscript(() => store.selectedSessionId);
const entries = computed<TranscriptEntry[]>(() =>
  store.selectedSessionId
    ? store.transcripts[store.selectedSessionId] ?? []
    : [],
);

// The session's cloud card. The QA checklist lives on it (the QA tab below), and so do the
// «Документація» / «Сесія» reports the api writes there after every turn and on «Завершити».
// Declared ahead of the image watcher below, which reads it eagerly.
const linkedTask = computed(() =>
  selectedSession.value?.taskId ? board.tasks.find((t) => t.id === selectedSession.value!.taskId) : undefined,
);
// The board's list carries no QA checklist or «Документація» report; the selected session
// holds its card so the store reads them.
useTaskDetails(() => selectedSession.value?.taskId);
// The card's «Документація» / «Сесія» reports, only when they describe THIS session — a
// relaunch of the card overwrites them with the newer run's.
const cardReports = computed(() => ownReports(linkedTask.value, selectedSession.value?.id));

// The images the operator attached at task creation ride the FIRST user message into the
// transcript (supervisor.userEntry maps them to data URLs). The «Сесія» tab surfaces them
// beside the full task text so the brief is visible without scrolling the whole log; a
// session created without attachments simply has none.
const logImages = computed<string[]>(() => {
  const first = entries.value.find(
    (e): e is Extract<TranscriptEntry, { kind: 'user_text' }> => e.kind === 'user_text',
  );
  return first?.images ?? [];
});
// After an api restart the log is only the dormant notice, so the images fall back to the
// card's copies (the launcher uploads what it sends; «Дошка» uploads its own). The bucket is
// private, so they render through short-lived signed URLs — re-signed whenever the session or
// the card's paths change, and a reply that lands after a newer request is dropped. A failed
// sign shows nothing: the images are a convenience beside the text, not worth an error line.
const cardImageUrls = ref<string[]>([]);
// How many card images are being signed — that many skeleton blocks stand in for them.
const cardImagesSigning = ref(0);
let cardImagesRun = 0;
watch(
  () => [store.selectedSessionId, logImages.value.length ? '' : (linkedTask.value?.imagePaths ?? []).join('\n')] as const,
  async ([, joined]) => {
    const run = ++cardImagesRun;
    cardImageUrls.value = [];
    cardImagesSigning.value = 0;
    if (!joined) return;
    const paths = joined.split('\n');
    cardImagesSigning.value = paths.length;
    try {
      const urls = await signedTaskImageUrls(auth.client, paths);
      if (run === cardImagesRun) cardImageUrls.value = urls;
    } catch {
      // See above: nothing to show.
    } finally {
      if (run === cardImagesRun) cardImagesSigning.value = 0;
    }
  },
  { immediate: true },
);
const taskImages = computed(() => (logImages.value.length ? logImages.value : cardImageUrls.value));

// Which library skills this session took, read straight off the transcript rows the
// reducer already produced, joined with the card's record of them — the transcript is only the
// dormant notice after an api restart, and the card's list is what survives it.
const usedSkills = computed(() => unionInOrder(cardReports.value.session?.skills, skillsUsed(entries.value)));

// The session's provider-side identifier — omp's session id, or Claude Code's session UUID —
// stored on the row as `ompSessionId` once the child answers its first state poll. The «Сесія»
// tab prints it so the operator can locate this exact run in the corresponding provider later;
// clicking copies it to the clipboard rather than making the operator select a wrapped UUID.
async function copySessionId(id: string | undefined): Promise<void> {
  if (!id) return;
  try {
    await navigator.clipboard.writeText(id);
    store.notify(t('agents.session.sessionIdCopied'), 'info');
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  }
}

// «Документація»: every listed path — read or changed, live or the card's copy after
// «Завершити» — copies as it is shown (repository-relative for a change, as the agent named it
// for a read), so the operator can paste it into a prompt or an editor without selecting it.
async function copyDocPath(path: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(path);
    store.notify(t('agents.docs.pathCopied'), 'info');
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  }
}

// The log is grouped into request blocks: one collapsed summary row per finished
// request. The detail toolbar drives the whole block — muted rows, coalesced groups,
// tool cards and reasoning chains — so it is a command with a sequence number rather
// than a boolean: pressing «стиснути все» while already collapsed still has to collapse
// what the operator opened by hand.
const expandAll = ref<ExpandAllCommand>(EXPAND_ALL_NONE);
function onExpandAll(on: boolean): void {
  expandAll.value = nextExpandAll(expandAll.value, on);
}
// Both row watchers on the command are immediate, and the blocks remount on switch (they
// are keyed on the session id), so a stale «розгорнути все» would be adopted by every row
// of the session the operator just opened. The command is per-session state: reset it.
watch(() => store.selectedSessionId, () => { expandAll.value = EXPAND_ALL_NONE; });
const blocks = computed(() => buildChatBlocks(entries.value));
// The «Сесія» tab's accounting, read off the session row the api keeps rather than summed
// out of the loaded transcript: a forked branch's transcript opens with its parent's turns,
// which it never paid for, and a transcript is only loaded for the session on screen. Both
// figures are absent — not zero — until the agent has taken a turn the api counted.
const tokenTotal = computed(() => {
  const u = selectedSession.value?.usage;
  return u ? t('agents.session.tokenTotal', { n: tokens(usageTokens(u)) }) : undefined;
});
const costLabel = computed(() => usd(selectedSession.value?.usage?.cost ?? 0));

// ── Resizable chat section ────────────────────────────────────────────────
// The detail column (KPanel = the chat) is drag-resizable via the seam on its
// left edge. Width is clamped so the board keeps at least MIN_BOARD and the
// chat at least MIN_DETAIL, then persisted across reloads.
const MIN_DETAIL = 360;
const MIN_BOARD = 300;
const contentEl = ref<HTMLElement | null>(null);
const {
  size: detailWidth,
  resizing,
  startResize,
  onKeydown: onResizeKeydown,
  refresh: refreshDetailWidth,
} = useResizablePanel({
  storageKey: 'kermanych.agents.board-width',
  defaultSize: 340,
  min: MIN_BOARD,
  edge: 'right',
  max: () =>
    contentEl.value ? contentEl.value.clientWidth - MIN_DETAIL : Number.POSITIVE_INFINITY,
});

// The list is «not loaded» until the socket snapshot has filled `store.sessions` and — under
// «Задачі» — until the cloud backlog read answers with nothing on screen yet. Before that an
// empty list is not an empty bucket, so it renders card skeletons rather than `emptyText`.
const boardPhase = useLoadPhase(
  () => !store.snapshotReceived || (showTasks.value && board.loading && !scopedCards.value.length),
);
// A failed backlog read is its own sentence, not «Беклог порожній».
const backlogError = computed(() => (showTasks.value && !scopedCards.value.length ? board.loadError : null));

// The empty list, per bucket. The two creatable buckets split again on scope, because
// «Нова задача» is disabled under a workspace scope and an invitation to press it would be a
// dead end there. The click that unblocks it is NOT repeated here — PICK_PROJECT_HINT is
// already on screen a few pixels above, and saying it twice reads as two different problems.
const emptyText = computed(() => {
  // A query that matched nothing is a different problem from an empty bucket, and it names
  // its own cure: change the words, not the scope.
  if (filtering.value) return t('agents.board.searchEmpty', { q: query.value.trim() });
  if (showCompleted.value) return t('agents.empty.completed');
  const pickFirst = !store.selectedProjectId;
  if (showTasks.value) {
    return pickFirst ? t('agents.empty.backlog') : t('agents.empty.backlogScoped');
  }
  return pickFirst
    ? t('agents.empty.none')
    : t('agents.empty.noneScoped');
});

// Re-clamp once the detail column mounts (the container is measurable by then),
// so a persisted width from a wider viewport can't overflow a narrower one.
watch(
  () => !!selectedSession.value,
  (open) => {
    if (open) void nextTick(refreshDetailWidth);
  },
  { immediate: true },
);

// ── Документація tab: docs the agent used vs docs it changed ────────────────
// The session's own data, joined with its report on the card (lib/session-reports.ts) so the
// tab survives an api restart and «Завершити». `usedDocs` is the documentation the agent READ —
// off the transcript, the same way usedSkills is, plus the card's accumulated list — as shortened
// display paths, hence list-only. `changedDocs` is the documentation among the Зміни listing while
// the worktree exists, so it carries full paths and opens the same diff view; once the session is
// finished it is the card's copy, list-only (`changedDocsListOnly`), because there is no worktree
// behind a row any more. A doc read and then edited legitimately appears in both. Only real
// documentation paths qualify (isDocPath), so source files never leak in.
const usedDocs = computed(() => unionInOrder(cardReports.value.docs?.read, docsRead(entries.value)));
// A row of «Створено або оновлено». A multi-repo session lists every repository's documentation,
// each under its repository's folder — the path the agent, «Файли» and the card's copy use
// (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7) — while the diff and «Задача →» go by
// the repository (`repo`) and the file's path in it (`file`). A single-repository session's row,
// and the card's copy, is the path alone.
type DocRow = DocChange & { repo?: string | undefined; file?: string | undefined };
const liveDocs = computed<DocRow[] | null>(() => {
  if (!changesInfo.value) return null;
  if (!ownRepo.value) return changesInfo.value.files;
  return changesRepos.value.flatMap((r) => r.files.map((f) => ({ ...f, path: `${r.folder}/${f.path}`, repo: r.repo, file: f.path })));
});
const changedDocsState = computed(() =>
  changedDocsView({
    finished: selectedSession.value?.status === 'merged' || worktreeGone.value,
    liveFiles: liveDocs.value,
    card: cardReports.value.docs?.changed,
  }),
);
const changedDocs = computed<DocRow[]>(() => changedDocsState.value.docs);
// The path of a row's file inside its repository: what names its kind, opens its diff and is
// handed over. The card's copy of a multi-repo session has only the path under the folder.
function docFile(d: DocRow): string {
  return d.file ?? (ownRepo.value ? d.path.slice(d.path.indexOf('/') + 1) : d.path);
}
const changedDocsListOnly = computed(() => changedDocsState.value.listOnly);
const docsUsedHint = computed(() => t('agents.docs.usedHint'));

// ── QA tab: the checklist off the linked cloud CARD ─────────────────────────
// Like «Документація»'s reports, the QA checklist lives on the task and outlives the session,
// so it is read off the card and ticked back through the same store method the board dialog
// uses. A «Тестувальник» child has no card of its own on purpose (its status must never mirror
// onto one): its QA tab shows the doer's card, where its verdicts land live.
const qaTaskId = computed(() => {
  const s = selectedSession.value;
  return s?.tester ? parentOfSelected.value?.taskId : s?.taskId;
});
const qaTask = computed(() => (qaTaskId.value ? board.tasks.find((t) => t.id === qaTaskId.value) : undefined));
// The selected session already holds its own card above; this hold covers the tester's parent.
useTaskDetails(() => (selectedSession.value?.tester ? qaTaskId.value : undefined));
const qaChecklist = computed(() => qaTask.value?.qaChecklist);
const qaDone = computed(() => qaChecklist.value?.items.filter((i) => i.checked).length ?? 0);
// Not loaded: the session has a card the board has not read yet, or whose checklist and
// reports the store has not read yet. A session without a card is «loaded» at once — its empty
// state is the true answer.
function cardNotLoaded(taskId: string | undefined, task: unknown): boolean {
  if (!taskId) return false;
  return task ? !board.detailsLoaded(taskId) : board.loading;
}
const qaNotLoaded = computed(() => cardNotLoaded(qaTaskId.value, qaTask.value));
const qaPhase = useLoadPhase(() => qaNotLoaded.value);
// «Документація» joins the transcript, the Зміни listing and the session's own card; until the
// first two have answered its lists are incomplete, so it is a skeleton rather than «немає документів».
const docsNotLoaded = computed(
  () =>
    !transcriptLoaded.value ||
    (changesLoading.value && changesInfo.value === null) ||
    cardNotLoaded(selectedSession.value?.taskId, linkedTask.value),
);

function onQaToggle(itemId: string, checked: boolean): void {
  const task = qaTask.value;
  if (task) void board.setQaItemChecked(task.id, itemId, checked);
}

// ── Detail tabs (Лог / Зміни / Сесія / Документація / QA / Браузер or Пристрій) ─────────
// The right panel splits the session into these views. The choice is persisted
// per session (localStorage `kermanych.agents.tab.<id>`) so reopening an agent lands where the
// operator left it; a fresh session defaults to the log.
const sessionBrowser = useSessionBrowser();
// The platform the tabs follow: the session's project's, or for a multi-repo session — and a
// child of one — the previewed repository's (lib/task-repos.ts previewProjectOf).
const selectedPlatform = computed(() => {
  const s = selectedSession.value;
  return s ? previewProjectOf(s, store.sessions, store.projects)?.platform : undefined;
});
// Whether the selected session has a Браузер tab (docs/specs/2026-11-03-session-browser-
// preview.md, decisions 8–9): never in a back-end or mobile project; in the desktop app for
// every session here (a discussion or review fork gets the plain browser, no preview — a
// «Тестувальник» child included: its tab is where the operator watches the run and passes an
// SSO login by hand); in the web build, which cannot embed the page, only for an `agent`
// session — its tab is the preview row and logs.
const browserTab = computed(() => {
  const s = selectedSession.value;
  if (!s) return false;
  return platformHasBrowser(selectedPlatform.value) && (sessionBrowser.available || s.kind === 'agent');
});
// A Mobile project's `agent` session has a Пристрій tab in its place, in both builds
// (docs/specs/2026-11-03-mobile-device-preview.md, decision 8). Its «Тестувальник» child gets one
// too, showing the doer's device: the pane is bound to the doer's session, so the preview row,
// the pause and the screen are the device's own (docs/specs/2026-11-04-tester-mobile-device.md,
// decision 3). Other forks and chats have no device.
const deviceSession = computed(() => {
  const s = selectedSession.value;
  if (!s || !platformHasDevice(selectedPlatform.value)) return undefined;
  if (s.kind === 'agent') return s;
  return s.tester === true ? parentOfSelected.value : undefined;
});
const deviceTab = computed(() => deviceSession.value !== undefined);
// «Надіслати агенту» from the device's picks tray: the picks are the device session's, so they go
// to the doer, also from its tester's tab.
function onSendDevicePicks(): void {
  const s = deviceSession.value;
  if (s) void onSendPicks(s);
}
// The tab of the pane that can go beside the Лог: the browser's in the desktop app only (the
// web build's is a note and a link), the device's in both.
const paneTab = computed<'browser' | 'device' | null>(() =>
  deviceTab.value ? 'device' : browserTab.value && sessionBrowser.available ? 'browser' : null,
);
// Beside the Лог instead of its own tab — see «Session browser beside the Лог» below.
const paneSplit = computed(() => paneTab.value !== null && sessionBrowser.split);
const detailTabs = computed(() => {
  const tabs: { value: string; label: string; count?: number; live?: boolean; status?: 'busy' | 'ok' | 'error'; closeLabel?: string }[] = [
    { value: 'log', label: t('agents.tabs.log') },
    // Counts appear once their data has: a «0» on a tab still loading would be a false answer.
    { value: 'changes', label: t('agents.tabs.changes'), ...(changesInfo.value ? { count: changesFileCount.value } : {}) },
    { value: 'session', label: t('agents.tabs.session') },
    { value: 'docs', label: t('agents.tabs.docs'), ...(docsNotLoaded.value ? {} : { count: usedDocs.value.length + changedDocs.value.length }) },
    { value: 'findings', label: t('agents.tabs.findings'), count: selectedSession.value?.openFindings ?? 0 },
  ];
  // Always present, like the other tabs — a missing tab reads as breakage. The pane shows the
  // checklist for a task-linked session and an empty state otherwise (it fills after «Створити
  // ПР»); the count is 0 until then.
  tabs.push({ value: 'qa', label: t('agents.tabs.qa'), ...(qaNotLoaded.value ? {} : { count: qaChecklist.value?.items.length ?? 0 }) });
  // Its dot pulses while the agent is driving the page (a browser tool call in the last few
  // seconds); its status mark is the live preview's (spinner starting, green running, red
  // crashed or failed). Beside the Лог («Поруч із логом») it has no tab of its own, and both
  // move to Лог, where the page now is. Its ✕ closes the page (not the preview) and is there
  // only while one is open: the tab itself always stays.
  const s = selectedSession.value;
  if (browserTab.value && s) {
    const live = sessionBrowser.agentLive.has(s.id);
    const status = s.kind === 'agent' ? previewTabStatus(store.previews[s.id]) : undefined;
    const marks = { live, ...(status ? { status } : {}) };
    if (paneSplit.value) Object.assign(tabs[0]!, marks);
    else
      tabs.push({
        value: 'browser',
        label: t('agents.tabs.browser'),
        ...marks,
        ...(sessionBrowser.states[s.id] ? { closeLabel: t('agents.browser.close') } : {}),
      });
  }
  // The Пристрій tab's mark is the preview's too, an app that exited counting as red. It has no
  // ✕: the device belongs to the preview, which ◼ stops. A tester's tab reads the doer's preview.
  const device = deviceSession.value;
  if (device) {
    const status = previewTabStatus(store.previews[device.id]);
    const marks = status ? { status } : {};
    if (paneSplit.value) Object.assign(tabs[0]!, marks);
    else tabs.push({ value: 'device', label: t('agents.tabs.device'), ...marks });
  }
  return tabs;
});
const detailTab = ref('log');
watch(
  () => store.selectedSessionId,
  (id) => {
    const saved = id ? localStorage.getItem(`kermanych.agents.tab.${id}`) : null;
    detailTab.value =
      saved === 'changes' || saved === 'session' || saved === 'docs' || saved === 'findings' || saved === 'qa' ||
      (saved === 'browser' && browserTab.value && !paneSplit.value) ||
      (saved === 'device' && deviceTab.value && !paneSplit.value)
        ? saved
        : 'log';
  },
  { immediate: true },
);
watch(detailTab, (t) => {
  const id = store.selectedSessionId;
  if (id) localStorage.setItem(`kermanych.agents.tab.${id}`, t);
});
// The Браузер tab's ✕: the page closes and the tab stays where it is, showing «Відкрити знову».
function onDetailTabClose(tab: string): void {
  const id = store.selectedSessionId;
  if (tab === 'browser' && id) sessionBrowser.close(id);
}

// ── Session browser / device beside the Лог («Поруч із логом») ───────────────
// One app-wide preference, toggled from the pane's own toolbar — so the operator is looking
// at the pane when it flips, and the detail follows it: on, the Браузер / Пристрій tab folds
// into Лог; off, the pane gets its tab back and stays on screen. The seam between log and pane
// works like the board's (drag or arrow keys), and both halves keep a usable minimum.
watch(
  () => sessionBrowser.split,
  (on) => {
    const tab = paneTab.value;
    if (!tab) return;
    if (on && detailTab.value === tab) detailTab.value = 'log';
    else if (!on && detailTab.value === 'log') detailTab.value = tab;
  },
);
// The project switched platform under the open tab: the tab is gone (spec decision 9 of the
// browser preview; decision 8 of the device preview).
watch(browserTab, (on) => {
  if (!on && detailTab.value === 'browser') detailTab.value = 'log';
});
watch(deviceTab, (on) => {
  if (!on && detailTab.value === 'device') detailTab.value = 'log';
});
const MIN_SPLIT_LOG = 360;
const MIN_SPLIT_BROWSER = 320;
// The seam's own width (.agents__resizer).
const SPLIT_SEAM = 7;
const splitEl = ref<HTMLElement | null>(null);
const {
  size: splitWidth,
  resizing: splitResizing,
  startResize: startSplitResize,
  onKeydown: onSplitResizeKeydown,
  refresh: refreshSplitWidth,
} = useResizablePanel({
  storageKey: 'kermanych.agents.browser-split-width',
  defaultSize: 480,
  min: MIN_SPLIT_BROWSER,
  edge: 'left',
  // A hidden Лог pane (v-show) measures 0: no bound yet, rather than clamping the stored width
  // down to the minimum and persisting that.
  max: () =>
    splitEl.value?.clientWidth ? splitEl.value.clientWidth - MIN_SPLIT_LOG - SPLIT_SEAM : Number.POSITIVE_INFINITY,
});
// Re-clamp whenever the split becomes measurable or its container changes width: the board
// seam narrows the detail column without a window resize.
watch(
  [paneSplit, () => detailTab.value === 'log', () => !!selectedSession.value, detailWidth],
  () => {
    if (paneSplit.value) void nextTick(refreshSplitWidth);
  },
);

// ── Consolidated header: overflow menu + keyboard shortcuts ─────────────────
// The chat column carries ONE header (the embedded KPanel runs `bare`): the session's
// harness and live status, the primary session actions, and — behind ⋯ — the rest.
const harnessLabel = computed(() => {
  const s = selectedSession.value;
  const harness = s?.runtime || 'omp';
  return s?.native ? t('agents.native.label', { harness: nativeHarnessName(harness) }) : harness;
});
const runningSelected = computed(
  () => selectedSession.value?.status === 'thinking' || selectedSession.value?.status === 'tool',
);

const menuOpen = ref(false);
// ── Session actions ──────────────────────────────────────────────────────────
// Each runs through useAsyncAction — one busy guard shared by the header icon, the ⋯ item and
// the ⌘ shortcut, and a failure becomes a toast — and on success marks the session pending
// (stores/pending) until the store shows the result: the HTTP call answers before the socket
// echo changes the row, and that gap is what made a click look ignored. While a session is
// pending, every action on it is blocked (header, menu, shortcuts, KPanel `pending`).
const sessionKey = (id: string): string => `session:${id}`;
const findSession = (id: string): Session | undefined => store.sessions.find((x) => x.id === id);
const goneFrom = (id: string) => (): boolean => !findSession(id);
// A child of `id` the store did not hold before the fork/review — the result being waited on. A
// «Тестування» run started on the session meanwhile is not it.
function childAppeared(id: string): () => boolean {
  const before = new Set(store.sessions.map((x) => x.id));
  return () => store.sessions.some((x) => x.parentSessionId === id && !x.testRun && !before.has(x.id));
}
const RUNNING_STATUSES: readonly SessionStatus[] = ['queued', 'thinking', 'tool'];
// A fork or a delete can run for longer than the echo window; while the call itself is still
// out, the session stays pending at least this long.
const CALL_PENDING_MS = 5 * 60_000;
// The card turns pending at the click, not at the HTTP answer — a fork or delete can take
// seconds before the server even replies. Once the call returns, the usual echo window
// (PENDING_TIMEOUT_MS) starts over; a failed call drops the mark at once (the toast says why).
async function pendingWhile<T>(id: string, settled: () => boolean, call: () => Promise<T>): Promise<T> {
  const key = sessionKey(id);
  pending.mark(key, settled, CALL_PENDING_MS);
  try {
    const res = await call();
    pending.mark(key, settled);
    return res;
  } catch (e) {
    pending.clear(key);
    throw e;
  }
}

const branchAction = useAsyncAction(async (s: Session) => {
  const child = await pendingWhile(s.id, childAppeared(s.id), () => store.branchSession(s.id));
  if (child?.id) store.selectSession(child.id);
});
const reviewAction = useAsyncAction(async (s: Session) => {
  const review = await pendingWhile(s.id, childAppeared(s.id), () => store.reviewSession(s.id));
  if (review?.id) store.selectSession(review.id);
});
const stopAction = useAsyncAction(async (s: Session) => {
  await pendingWhile(
    s.id,
    () => {
      const x = findSession(s.id);
      return !x || (!RUNNING_STATUSES.includes(x.status) && !(x.native && x.terminalId));
    },
    () => store.stopSession(s.id),
  );
});
// Keyed: ✕ on one stranded card must not block (or spin) the others.
const deleteAction = useKeyedAction(async (id: string) => {
  await pendingWhile(id, goneFrom(id), () => store.deleteSession(id));
  if (store.selectedSessionId === id) store.selectSession(undefined);
});
// Reopen a merged session: the server re-forks its worktree/branch from the base (seconds);
// jump to «Агенти» and select it so the operator can continue and finish again.
const reopenAction = useAsyncAction(async (s: Session) => {
  const session = await pendingWhile(s.id, () => findSession(s.id)?.status !== 'merged', () => store.reopenSession(s.id));
  store.setBucket('agents');
  if (session?.id) store.selectSession(session.id);
  store.notify(t('agents.notify.reopened', { name: s.name }));
});
const archiveAction = useAsyncAction(async (s: Session) => {
  await pendingWhile(
    s.id,
    () => { const x = findSession(s.id); return !x || x.archived === true; },
    () => store.archiveSession(s.id),
  );
  if (store.selectedSessionId === s.id) store.selectSession(undefined);
});
const unarchiveAction = useAsyncAction(async (s: Session) => {
  await pendingWhile(s.id, () => !findSession(s.id)?.archived, () => store.unarchiveSession(s.id));
});
// A native session whose harness is not running: start it again (resume) in a new pty.
const resumeNativeAction = useAsyncAction(async (s: Session) => {
  await pendingWhile(
    s.id,
    () => { const x = findSession(s.id); return !x || !!x.terminalId; },
    () => store.resumeSession(s.id),
  );
});
const editorAction = useAsyncAction((s: Session) => store.openEditor(s.id));
// The stall banner's «Перезапустити»: settled once the agent emits again or stops running.
const restartAction = useAsyncAction(async (s: Session) => {
  const lastEventAt = s.lastEventAt;
  await pendingWhile(
    s.id,
    () => {
      const x = findSession(s.id);
      return !x || x.lastEventAt !== lastEventAt || !RUNNING_STATUSES.includes(x.status);
    },
    () => store.restartSession(s.id),
  );
});
// A decision card stays «answering» until the session drops that request, not just until the
// POST answers — the card would otherwise come back clickable for a beat. Its own pending key
// (`answer:<id>`), not `session:<id>`: the rest of the session's actions stay usable meanwhile,
// and the 15 s cap frees the card if the session never reports the request gone. A «Крок для
// людини» keeps its request while its command runs: its «Запустити» is done once the step
// carries its terminal.
const answerKey = (id: string): string => `answer:${id}`;
const answerAction = useAsyncAction(async (s: Session, res: RpcExtensionUIResponse) => {
  await store.answerUi(s.id, res);
  pending.mark(answerKey(s.id), () => {
    const req = findSession(s.id)?.pendingUiRequest;
    return req?.id !== res.id || ('run' in res && !!req.step?.terminalId);
  });
});
const answering = computed(
  () => answerAction.busy.value || (!!selectedSession.value && pending.isPending(answerKey(selectedSession.value.id))),
);
const summaryAction = useAsyncAction((s: Session) => store.sendMessage(s.id, t('agents.prompt.summary'), nextMode(s)));
// The header's «Посіпака» button sends the composer's own command, so both reach the one api
// path (docs/specs/2026-11-09-minion-takeover.md); a refusal comes back as the toast.
const minionAction = useAsyncAction((s: Session) => store.sendMessage(s.id, '/minion', nextMode(s)));

// Any session action in flight (the actions are page-wide, like the one header they serve).
const actionInFlight = computed(
  () =>
    branchAction.busy.value ||
    reviewAction.busy.value ||
    stopAction.busy.value ||
    deleteAction.anyBusy() ||
    reopenAction.busy.value ||
    archiveAction.busy.value ||
    unarchiveAction.busy.value ||
    resumeNativeAction.busy.value ||
    restartAction.busy.value ||
    minionAction.busy.value,
);
function isSessionPending(id: string): boolean {
  return pending.isPending(sessionKey(id));
}
// Blocks every action on `s`: its own pending result, or another action still talking.
function sessionBlocked(s: Session): boolean {
  return isSessionPending(s.id) || actionInFlight.value;
}
const selectedPending = computed(() => !!selectedSession.value && isSessionPending(selectedSession.value.id));
const selectedBlocked = computed(() => !!selectedSession.value && sessionBlocked(selectedSession.value));
const menuEl = ref<HTMLElement | null>(null);
// Any pointerdown outside the ⋯ cluster dismisses the menu; captured so a click on another
// control closes the menu before that control's own handler runs.
function onMenuOutside(e: PointerEvent): void {
  if (menuEl.value && !menuEl.value.contains(e.target as Node)) menuOpen.value = false;
}
watch(menuOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onMenuOutside, true);
  else document.removeEventListener('pointerdown', onMenuOutside, true);
});
// A session switch (deselect included) drops an open menu — it belonged to the old session.
watch(() => store.selectedSessionId, () => { menuOpen.value = false; });

// Ревізор and branches run only in «Керманич»: on a native agent the item states why.
function menuReview(): void {
  const s = selectedSession.value;
  menuOpen.value = false;
  if (s?.native) explainBlocked(t('agents.native.managedOnly'));
  else if (s) void onReview(s);
}
function menuBranch(): void {
  menuOpen.value = false;
  if (selectedSession.value?.native) explainBlocked(t('agents.native.managedOnly'));
  else void onBranch();
}
function menuEditor(): void { menuOpen.value = false; void onEditor(); }
function menuStop(): void { menuOpen.value = false; void onStop(); }
function menuDelete(): void { const s = selectedSession.value; menuOpen.value = false; if (s) void onDeleteAgent(s); }
function menuDiscard(): void { const s = selectedSession.value; menuOpen.value = false; if (s) void onDiscardRow(s); }

// The menu's shortcuts, live whenever a session is open: ⌘ (or Ctrl) + key. Never while the
// operator is typing, and each is guarded by the same condition that renders its menu item —
// so a shortcut can't fire an action the header doesn't currently offer — and by the same
// pending/busy check that disables the items, so a held ⌘⌫ cannot delete twice. Never while
// the agent map covers the chat either: ⌘⌫ must not delete a session that is not on screen.
function onDetailShortcut(e: KeyboardEvent): void {
  const s = selectedSession.value;
  if (!s || mapOpen.value) return;
  if (e.key === 'Escape') {
    if (menuOpen.value) { menuOpen.value = false; e.preventDefault(); }
    return;
  }
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
  const branchKind = s.kind === 'discussion' || s.kind === 'review';
  const blocked = sessionBlocked(s);
  switch (e.key.toLowerCase()) {
    case 'd':
      if (!branchKind && !s.archived && reviewShown(s)) {
        e.preventDefault();
        menuOpen.value = false;
        if (s.native) explainBlocked(t('agents.native.managedOnly'));
        else if (!blocked) void onReview(s);
      }
      break;
    case 'e':
      if (!s.archived) {
        e.preventDefault();
        menuOpen.value = false;
        if (!isSessionPending(s.id)) void onEditor();
      }
      break;
    case '.':
      if (runningSelected.value || (s.native && s.terminalId)) {
        e.preventDefault();
        menuOpen.value = false;
        if (!blocked) void onStop();
      }
      break;
    case 'backspace':
      e.preventDefault();
      menuOpen.value = false;
      if (blocked) break;
      if (branchKind) void onDiscardRow(s);
      else void onDeleteAgent(s);
      break;
  }
}
onMounted(() => window.addEventListener('keydown', onDetailShortcut));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onDetailShortcut);
  document.removeEventListener('pointerdown', onMenuOutside, true);
});

// ── Зміни tab (finishInfo: ahead/dirty/conflicts + changed files) ──────────
// Loaded when the tab opens for a session, then refreshed while the agent works: the
// listing covers uncommitted work, so it goes stale on every edit the agent makes. A
// non-worktree session or a git error surfaces as a message rather than throwing.
const changesInfo = ref<Awaited<ReturnType<typeof store.finishInfo>> | null>(null);
type ChangedFile = { path: string; added: number; removed: number };
// One «Зміни» section per repository of the session (docs/specs/2026-12-05-multi-repo-tasks.md,
// decision 7). `repo` is the repository's project id; undefined only for a single-repository
// session, which has one section. `folder`: the repository's folder in the session folder.
type ChangesRepo = { repo: string | undefined; name: string; folder: string; branch: string; target: string; ahead: number; dirty: boolean; conflicts: string[]; files: ChangedFile[] };
// A multi-repo session's agent and «Файли» work from its session folder, so a file of ONE
// repository always travels with that repository's project id — the session's own project's
// included. Undefined for a single-repository session: its paths are its worktree's.
const ownRepo = computed(() => (selectedSession.value?.extraRepos?.length ? selectedSession.value.projectId : undefined));
const changesRepos = computed<ChangesRepo[]>(() => {
  const info = changesInfo.value;
  if (!info) return [];
  const s = selectedSession.value;
  const own: ChangesRepo = {
    repo: ownRepo.value,
    name: s ? projectName(s.projectId) : '',
    folder: s?.worktreePath.split('/').pop() ?? '',
    branch: info.branch,
    target: info.target,
    ahead: info.ahead,
    dirty: info.dirty,
    conflicts: info.conflicts,
    files: info.files,
  };
  return [own, ...(info.repos ?? []).map((r) => ({ ...r, repo: r.projectId, folder: r.path.split('/').pop() ?? '' }))];
});
const changesFileCount = computed(() => changesRepos.value.reduce((n, r) => n + r.files.length, 0));
// The changed files of one repository of the listing.
function changedFilesOf(info: NonNullable<typeof changesInfo.value>, repo: string | undefined): ChangedFile[] {
  return (repo && repo !== ownRepo.value ? info.repos?.find((r) => r.projectId === repo)?.files : info.files) ?? [];
}
const changesError = ref<string | null>(null);
const changesLoading = ref(false);
const docsPhase = useLoadPhase(() => docsNotLoaded.value);
// Orders overlapping loads: a reply that lands after a newer request is discarded.
let changesRun = 0;

// One file's diff, opened by clicking its row above: its path and its repository (`repo`: the
// project id, undefined in a single-repository session; a row that names none is the session's
// own repository's). The request is ordered the same way the listing is: a reply that lands after
// a newer click, a session switch or a collapse is dropped. `reset` separates opening a file
// (spinner) from re-reading the one already open, where blanking first would flash the pane on
// every refresh below.
type OpenFile = { path: string; repo: string | undefined };
const openFile = ref<OpenFile | null>(null);
const isOpenFile = (path: string, repo: string | undefined = ownRepo.value): boolean => openFile.value?.path === path && openFile.value.repo === repo;
const fileDiff = ref<FileDiff | null>(null);
const fileDiffError = ref<string | null>(null);
const fileDiffLoading = ref(false);
let fileDiffRun = 0;

async function loadFileDiff(id: string, file: OpenFile, reset: boolean): Promise<void> {
  const run = ++fileDiffRun;
  if (reset) {
    fileDiff.value = null;
    fileDiffError.value = null;
    fileDiffLoading.value = true;
  }
  try {
    const d = await store.fileDiff(id, file.path, file.repo);
    if (run !== fileDiffRun) return;
    fileDiff.value = d;
    fileDiffError.value = null;
  } catch (e) {
    if (run !== fileDiffRun) return;
    fileDiffError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (run === fileDiffRun) fileDiffLoading.value = false;
  }
}

// The diff open in «Зміни» / «Документація» (and whether it is full screen) survives a reload
// and a restart, per agent, like the open tab. Written when a file opens or goes full screen,
// cleared when the operator closes it; switching agents keeps each agent's own.
const openFileMaximized = ref(false);
const openFileKey = (id: string) => `kermanych.agents.openFile.${id}`;
function rememberOpenFile(): void {
  const id = store.selectedSessionId;
  if (!id) return;
  try {
    if (openFile.value) {
      const { path, repo } = openFile.value;
      localStorage.setItem(openFileKey(id), JSON.stringify({ path, ...(repo ? { repo } : {}), maximized: openFileMaximized.value }));
    } else localStorage.removeItem(openFileKey(id));
  } catch {
    /* storage unavailable: the diff is just not restored */
  }
}
function savedOpenFile(id: string): (OpenFile & { maximized: boolean }) | null {
  try {
    const v = JSON.parse(localStorage.getItem(openFileKey(id)) ?? 'null') as { path?: unknown; repo?: unknown; maximized?: unknown } | null;
    return v && typeof v.path === 'string'
      ? { path: v.path, repo: typeof v.repo === 'string' ? v.repo : undefined, maximized: v.maximized === true }
      : null;
  } catch {
    return null;
  }
}
function onFileMaximized(on: boolean): void {
  openFileMaximized.value = on;
  rememberOpenFile();
}
// Once the agent's changed files are listed: reopen the file from last time, if it is still
// among its repository's.
function restoreOpenFile(id: string): void {
  if (store.selectedSessionId !== id || openFile.value) return;
  const saved = savedOpenFile(id);
  const info = changesInfo.value;
  if (!saved || !info || !changedFilesOf(info, saved.repo).some((f) => f.path === saved.path)) return;
  openFileMaximized.value = saved.maximized;
  openFile.value = { path: saved.path, repo: saved.repo };
  void loadFileDiff(id, openFile.value, true);
}

// Bumping the run counter is what makes a collapse final: an in-flight reply for the file
// just closed would otherwise land in the pane the operator dismissed. `forget` for a close
// the operator asked for — the file is not reopened next time.
function closeFile(forget = false): void {
  openFile.value = null;
  openFileMaximized.value = false;
  fileDiffLoading.value = false;
  fileDiffRun++;
  if (forget) rememberOpenFile();
}

// Raw bytes for the diff's preview mode (Markdown/HTML/PDF), read from the worktree of the open
// file's repository.
function loadSessionRaw(path: string): Promise<Blob> {
  const id = store.selectedSessionId;
  if (!id) return Promise.reject(new Error('no session selected'));
  return store.sessionRaw(id, path, openFile.value?.repo);
}

function toggleFile(path: string, repo: string | undefined = ownRepo.value): void {
  const id = store.selectedSessionId;
  if (!id || isOpenFile(path, repo)) {
    closeFile(true);
    return;
  }
  openFileMaximized.value = false;
  openFile.value = { path, repo };
  rememberOpenFile();
  void loadFileDiff(id, openFile.value, true);
}

// `reset` separates opening the tab (blank + spinner) from refreshing it in place,
// where clearing first would flash the pane empty on every agent event.
async function loadChanges(id: string, reset: boolean): Promise<void> {
  const run = ++changesRun;
  if (reset) {
    changesInfo.value = null;
    changesError.value = null;
    changesLoading.value = true;
  }
  try {
    const info = await store.finishInfo(id);
    if (run !== changesRun) return;
    changesInfo.value = info;
    changesError.value = null;
    // The open file tracks the same refresh as the listing: the agent is still editing it.
    // It can also drop out of the listing entirely (an edit reverted), and then there is no
    // diff left to show.
    const open = openFile.value;
    if (open && !changedFilesOf(info, open.repo).some((f) => f.path === open.path)) closeFile();
    else if (open) void loadFileDiff(id, open, false);
  } catch (e) {
    if (run !== changesRun) return;
    changesError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (run === changesRun) changesLoading.value = false;
  }
}

watch(
  () => store.selectedSessionId,
  (id) => {
    // A new session invalidates whatever file was open in the changes pane.
    closeFile();
    changesInfo.value = null;
    // Load up front — not on tab-open — so the «Зміни» tab count is truthful the moment the
    // session opens, and switching to the pane is then instant. A retired worktree has
    // nothing to read; the pane renders `worktreeGone` instead.
    if (!id || worktreeGone.value) return;
    void loadChanges(id, true).then(() => restoreOpenFile(id));
  },
  { immediate: true },
);

// A working agent bumps lastActivityAt once per tool call; coalesce a burst of those
// into one trailing git read so the open tab tracks the worktree without hammering
// the api.
const CHANGES_REFRESH_MS = 2500;
let changesTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => selectedSession.value?.lastActivityAt,
  () => {
    if (changesTimer || worktreeGone.value || !selectedSession.value?.worktree) return;
    changesTimer = setTimeout(() => {
      changesTimer = undefined;
      const id = store.selectedSessionId;
      if (id) void loadChanges(id, false);
    }, CHANGES_REFRESH_MS);
  },
);
onBeforeUnmount(() => clearTimeout(changesTimer));

// ── Merged PR (docs/specs/2026-10-26-pr-merged-close-prompt.md) ─────────────
// Selecting a session that opened a PR asks GitHub (through the api) whether it is merged.
// Only a resting agent with its worktree still there is checked: an active agent is still
// working, a merged one is already retired. The answer lives here until the next selection;
// nothing is persisted.
function prCheckEligible(s: Session): boolean {
  return (
    s.kind === 'agent' &&
    !!s.prOpened &&
    s.status !== 'merged' &&
    !s.archived &&
    !ACTIVE_STATUSES.includes(s.status) &&
    !(s.worktree && !s.worktreePath)
  );
}

// Keyed by session id so a result never shows against another session's row.
const prCheckResult = ref<{ id: string; check: PrCheck } | null>(null);
const prChecking = ref(false);
// The popup: which session, its PR and its branch (captured, so the text survives the
// session row turning `merged` while the request settles).
const prMerged = ref<{ id: string; branch: string; check: PrCheck } | null>(null);
const closeMergedError = ref<string | null>(null);
// Orders overlapping checks: a reply for a previously selected session is dropped.
let prCheckRun = 0;

async function runPrCheck(s: Session): Promise<void> {
  const run = ++prCheckRun;
  prChecking.value = true;
  let check: PrCheck;
  try {
    check = await store.prCheck(s.id);
  } catch {
    // The api maps every GitHub failure to a state; a throw is the local api itself.
    check = { state: 'error' };
  }
  if (run !== prCheckRun) return;
  prChecking.value = false;
  prCheckResult.value = { id: s.id, check };
  // A failed check never prompts; manual «Завершити» stays available.
  if (check.state === 'merged') {
    closeMergedError.value = null;
    prMerged.value = { id: s.id, branch: s.branch, check };
  }
}

// Keyed on the resolved session's id rather than `selectedSessionId` alone: a selection that
// lands before the session list does still gets its check once the row arrives, while a
// `session_update` on the same session never re-asks.
watch(
  () => selectedSession.value?.id,
  () => {
    // Invalidate any check in flight and whatever the previous session showed.
    prCheckRun++;
    prChecking.value = false;
    prCheckResult.value = null;
    prMerged.value = null;
    const s = selectedSession.value;
    if (s && prCheckEligible(s)) void runPrCheck(s);
  },
  { immediate: true },
);

const closeMergedAction = useAsyncAction(
  async (id: string) => {
    closeMergedError.value = null;
    await store.closeMerged(id);
    // The row turns `merged` through the normal session_update; nothing new is selected.
    prMerged.value = null;
  },
  { onError: (e) => { closeMergedError.value = errorText(e); } },
);

// `#<number>` for a GitHub PR; a stored non-GitHub URL still ends in its number
// (GitLab `/merge_requests/12`, Bitbucket `/pull-requests/7`).
function prLabel(url: string, number?: number): string {
  const n = number ?? url.match(/\/(\d+)\/?$/)?.[1];
  return n != null ? `#${n}` : 'PR';
}

const PR_STATE_KEYS: Record<PrCheckState, string> = {
  open: 'agents.pr.state.open',
  merged: 'agents.pr.state.merged',
  closed: 'agents.pr.state.closed',
  not_found: 'agents.pr.state.notFound',
  unsupported: 'agents.pr.state.unsupported',
  no_access: 'agents.pr.state.noAccess',
  rate_limited: 'agents.pr.state.rateLimited',
  offline: 'agents.pr.state.offline',
  error: 'agents.pr.state.error',
};

const selectedPrCheck = computed(() =>
  prCheckResult.value && prCheckResult.value.id === selectedSession.value?.id ? prCheckResult.value.check : undefined,
);
const prLink = computed(() => {
  const url = selectedPrCheck.value?.url ?? selectedSession.value?.prUrl;
  return url ? { url, label: prLabel(url, selectedPrCheck.value?.number) } : undefined;
});
// The PR's host by name (docs/specs/2026-12-07-git-providers.md): the provider the api reported,
// else the one the URL says, else «Git-хостинг».
const hostName = (provider: GitProvider | undefined, url?: string): string => renderNote(t, [gitHostPart(provider, url)]);
const prStateWord = computed(() => {
  const c = selectedPrCheck.value;
  if (c) return t(PR_STATE_KEYS[c.state], { host: hostName(c.provider, c.url) });
  return prChecking.value ? t('agents.pr.state.checking') : undefined;
});
// A cross-repo session's PRs (docs/specs/2026-12-02-cross-repo-cards.md, decision 10): one per
// repository that needs one, the session's own first, each with GitHub's word for it — so a
// partly merged card says which PRs are still open.
function pullsOf(check: PrCheck | undefined): { key: string; name: string; url?: string; label: string; state: string }[] {
  return (check?.pulls ?? []).map((p: RepoPull) => ({
    key: p.projectId,
    name: projectName(p.projectId),
    ...(p.url ? { url: p.url } : {}),
    label: p.url ? prLabel(p.url, p.number) : p.number != null ? `#${p.number}` : 'PR',
    state: t(PR_STATE_KEYS[p.state], { host: hostName(p.provider, p.url) }),
  }));
}
const prPulls = computed(() => pullsOf(selectedPrCheck.value));

// ctx% is already 0–100 as reported by omp — render verbatim, never ×100.
function ctxOf(s: Session): string | undefined {
  return s.contextPercent != null ? `${s.contextPercent.toFixed(0)}%` : undefined;
}

// Card sub-line: the live tool, else the in-progress todo, else the status.
function activityOf(s: Session): string {
  if (s.currentTool) return s.currentTool;
  for (const phase of s.todoPhases ?? []) {
    const task = phase.tasks.find((t) => t.status === 'in_progress');
    if (task) return task.content;
  }
  return '';
}

// The whole sub-line a session card shows — on the board and on the agent map alike.
function cardLine(s: Session): string {
  return slotWaitLabel(s, t) ?? (activityOf(s) || statusWord(s));
}

function statusWord(s: Session): string {
  switch (s.status) {
    case 'thinking':
      return t('agents.statusWord.thinking');
    case 'tool':
      return t('agents.statusWord.tool');
    case 'waiting_input':
      return t('agents.statusWord.waiting');
    case 'done':
      return t('agents.statusWord.done');
    case 'in_review':
      return t('agents.statusWord.review');
    case 'error':
      return needsSignIn(s.errorCode) ? t('agents.statusWord.signIn') : t('agents.statusWord.error');
    case 'queued':
      return slotWaitLabel(s, t) ?? t('agents.statusWord.queued');
    case 'stopped':
      return t('agents.statusWord.stopped');
    case 'merged':
      return t('agents.statusWord.merged');
    case 'conflict':
      return t('agents.statusWord.conflict');
    case 'backlog':
      return t('agents.statusWord.backlog');
    case 'paused_limit':
      return t('agents.statusWord.pausedLimit');
    default:
      return s.status;
  }
}

// Bring the transcript back the first time a session is opened — resuming it when that is
// what it takes. A plain load cannot rehydrate: after an app restart the api has no child for
// the session, and once the idle reaper has stopped one but kept its Live, GET /transcript
// answers an EMPTY list that reads as «Журнал порожній» with nothing explaining why. Only a
// resume replays the harness's own persisted history. `historyLoadFor` holds which sessions
// must not be woken by a mere click (native, merged, backlog) and which are already live;
// `resumeSession` reloads the transcript itself, so no separate load follows it.
// Rehydration in flight for this session — the composer's ↻ spins (and stays down, so a second
// click cannot spawn a second respawn) both for the wake below and for ↻ itself. Declared here
// because the immediate watcher below reads it.
const refreshingId = ref<string | null>(null);
function loadTranscriptOf(id: string): void {
  transcriptFailed.value = null;
  void store.loadTranscript(id).catch((e: unknown) => {
    store.notify(errorText(e), 'error');
    // Ends the skeleton: the pane falls back to its empty state rather than loading forever.
    if (store.transcripts[id] === undefined) transcriptFailed.value = id;
  });
}
watch(
  () => store.selectedSessionId,
  (id) => {
    // A failure recorded on an earlier visit must not end this visit's skeleton: the session
    // is being loaded (or woken) again, so «Журнал порожній» waits for that answer.
    transcriptFailed.value = null;
    if (!id || store.transcripts[id] !== undefined) return;
    const s = store.sessions.find((x) => x.id === id);
    if (s && historyLoadFor(s) === 'resume') {
      refreshingId.value = id;
      void store
        .resumeSession(id)
        .catch((e: unknown) => {
          // A wake that fails (a worktree that will not come up, a signed-out CLI) must still
          // leave the operator with the pane they opened, so fall back to the dormant notice
          // the plain load serves rather than an empty log and a silent failure.
          store.notify(errorText(e), 'error');
          loadTranscriptOf(id);
        })
        .finally(() => {
          if (refreshingId.value === id) refreshingId.value = null;
        });
      return;
    }
    loadTranscriptOf(id);
  },
  { immediate: true },
);

// ── New-agent launcher ────────────────────────────────────────────────────
const launcherOpen = ref(false);
const draftName = ref('');
const draftTask = ref('');
// The title and the task text are kept as a draft (lib/drafts.ts): a new card's per project —
// the same slot the board's «Нова задача» editor uses — and an edited card's per card. Closing
// the launcher, opening an agent or leaving the screen keeps them; a save drops them.
const launcherDraft = useDraft({ title: draftName, description: draftTask });
const draftModel = ref('');
// Reasoning effort for the launch, the other half of `model`. '' is «за замовчуванням» —
// the card stores nothing and omp picks. A card being edited keeps its own.
const draftEffort = ref<ThinkingLevel | ''>('');
// The prefix picker offers core's vocabulary verbatim — the same constant openLauncher
// validates a card's free-text launch params against, so a prefix added to core cannot show
// up as accepted-but-unpickable here. Except `synergy`, which only a Синергія launch takes (docs/specs/2026-11-06-synergy.md, decision 5).
const draftPrefix = ref<BranchPrefix>('feature');
const prefixOptions = computed(() =>
  BRANCH_PREFIXES.filter((p) => p !== 'synergy'),
);
const modelPickOptions = computed(() => modelOptions(store.models));
// The effort ladder narrows to the chosen model's own (empty for a non-reasoning model);
// «за замовчуванням» or an unknown alias keeps the full ladder. Labels stay ours (lib/effort).
const effortPickOptions = computed(() => {
  const allowed = effortOptions(store.models, draftModel.value || undefined);
  return EFFORT_OPTIONS.filter((o) => allowed.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) }));
});
const draftWorktree = ref(true);
// Several repositories force the worktree and «Керманич» mode: the session folder is omp's launch.
const launchWorktree = computed(() => draftWorktree.value || draftLinked.value.length > 0);
// «Приховати з дошки». Off by default: a card is team work unless its author says
// otherwise, and a default-hidden launcher would quietly empty the board.
const draftHidden = ref(false);
// «Глибокий аналіз»: the card's agent interviews, documents and only then codes. Seeded from
// the «Нова задача» menu (a new card) or from the card being edited.
const draftDeep = ref(false);
// «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md): seeded like «Глибокий аналіз».
const draftMarketer = ref(false);
// «Дозволити автовиконання». The three modes exclude each other: checking one clears the others.
const draftAutoRun = ref(false);
function onDraftModes(flip: (m: CardModes, on: boolean) => CardModes, on: boolean): void {
  const next = flip({ deepAnalysis: draftDeep.value, marketer: draftMarketer.value, autoRun: draftAutoRun.value }, on);
  draftDeep.value = next.deepAnalysis;
  draftMarketer.value = next.marketer;
  draftAutoRun.value = next.autoRun;
}
const nameEdited = ref(false);
const draftBaseBranch = ref('');
// «Режим»: a launch choice, not a card field. Every launcher opens on the provider's default
// (`defaultLaunchMode`, docs/specs/2026-11-05-remove-managed-claude-code.md decision 4); a pick
// holds for this launcher only.
const draftMode = ref<LaunchMode>('managed');
function pickLaunchMode(mode: LaunchMode): void {
  const reason = modeBlockReason(mode);
  if (reason) {
    explainBlocked(reason);
    return;
  }
  draftMode.value = mode;
}
const launchNative = computed(() => draftMode.value !== 'managed');
// The rows «Репозиторії» offers (lib/task-repos.ts): the projects of the task's workspace. The
// cloud list is the authority on which projects share one; unread (offline), the local rows and
// their cached workspace stand in.
const launchRepoOptions = computed(() =>
  repoOptions({
    projects: projects.listRead
      ? projects.projects
      : store.projects.map((p) => ({ id: p.id, name: p.name, workspaceId: store.projectWorkspace[p.id] })),
    picked: draftRepos.value,
    workspaceId: launchWorkspaceId.value,
    nameOf: projectName,
    bound: (id) => !!store.projects.find((p) => p.id === id)?.localRepoPath,
    t,
  }),
);
const launchReposSummary = computed(() => (draftRepos.value.length ? repoNames(draftRepos.value, projectName) : t('repos.pickOne')));
function onLaunchRepos(next: string[]): void {
  // A task works in at least one repository: the last one is not unpicked, it is replaced.
  if (!next.length) {
    explainBlocked(t('repos.min'));
    return;
  }
  const first = draftRepos.value[0];
  draftRepos.value = next;
  // A native harness cannot take a session folder: several repositories take the launch back to «Керманич».
  if (next.length > 1 && launchNative.value) draftMode.value = 'managed';
  // The fork-base picker lists the first repository's branches.
  if (next[0] !== first) void loadLaunchBranches(undefined);
}
// A blocked control's reason, on click — hover and focus show it through v-tip.
function explainBlocked(reason: string): void {
  store.notify(reason, 'info');
}
const launchBranches = ref<string[]>([]);
const editingTaskId = ref<string | null>(null);
// The card `editingTaskId` points at, resolved from the store rather than snapshotted, so a
// realtime edit to the card being edited is not lost behind the modal.
const editingTask = computed<Task | undefined>(() =>
  editingTaskId.value ? board.tasks.find((t) => t.id === editingTaskId.value) : undefined,
);
// The repositories of a card that has started are its session's: they change only through
// «Додати репозиторій» there (decision 8).
const launchReposLocked = computed(() => (editingTask.value && editingTask.value.status !== 'backlog' ? t('repos.started') : undefined));
// Why a native «Режим» cannot be picked, or undefined when it can. A card that continues a
// «Синергія» prototype runs only in «Керманич» (docs/specs/2026-11-09-merge-design-into-synergy.md,
// decision 5), and so does a multi-repo one (docs/specs/2026-12-05-multi-repo-tasks.md, decision 3).
function modeBlockReason(mode: LaunchMode): string | undefined {
  if (mode === 'managed') return undefined;
  if (editingTask.value?.synergyBranch) return t('agents.native.synergyManagedOnly');
  if (draftLinked.value.length) return t('repos.managedOnly');
  return undefined;
}
// A colleague's card (one assigned to me from «Задачі») cannot be switched to auto-run by me.
const draftAutoRunLocked = computed(() => autoRunSwitchLocked(draftAutoRun.value, editingTask.value, auth.user?.id ?? ''));
// The switch as the launcher opened, so a save sends `autoRun` only when this form changed it.
let openedAutoRun = false;
// «Гілка»: the part after the prefix. Blank, a model names it from the task at launch
// (docs/specs/2026-10-26-branch-name-from-task.md). Typed, the launch slugifies it
// (docs/specs/2026-11-04-custom-branch-name.md), so the hint names the branch that lands whenever
// slugify changes what was typed — a ref must not differ from the box without saying so.
const draftBranchSlug = ref('');
// «Оцінка, год» as typed; lib/tasks-view turns it into minutes for the card.
const draftEstimate = ref('');
const estimateInvalid = computed(() => estimateMinutesFromText(draftEstimate.value) === 'invalid');
const branchNameHint = computed(() => {
  const typed = draftBranchSlug.value.trim();
  if (!typed) return t('agents.launcher.branchNameGenerated');
  const slug = slugify(typed);
  return slug === typed ? t('agents.launcher.branchNameOwn') : t('agents.launcher.branchNameSlugged', { branch: branchName(slug, draftPrefix.value) });
});
// Right-column summary line under the branch box.
const branchHint = computed(() => {
  if (draftLinked.value.length) return t('repos.branchHint');
  return launchWorktree.value
    ? t('agents.launcher.branchHintWorktree', { base: draftBaseBranch.value || launchProject.value?.defaultBranch || 'HEAD' })
    : t('agents.launcher.branchHintInplace');
});
const taskInput = ref<HTMLTextAreaElement | null>(null);
const nameField = ref<HTMLInputElement | null>(null);
const launcherError = ref<string | null>(null);
// Busy affordance for the launcher's submit buttons. `api.createSessionFromTask` takes a
// couple of seconds (git worktree + omp spawn), and «В беклог»/«Зберегти» hit the cloud too;
// without this the operator presses «Запустити» and sees nothing move. The value names WHICH
// button is in flight so only that one spins, and it doubles as the re-entrancy guard.
const launchBusy = ref<'task' | 'launch' | null>(null);
const {
  images: launchImages,
  error: launchError,
  onPaste: onLaunchPaste,
  onDrop: onLaunchDrop,
  remove: removeLaunchImage,
  clear: clearLaunchImages,
  addFiles: addLaunchFiles,
} = useImageAttach();
const launchFileInput = ref<HTMLInputElement | null>(null);

function onLaunchFilePick(e: Event): void {
  const input = e.target as HTMLInputElement;
  if (input.files) void addLaunchFiles(input.files);
  input.value = '';
}
function onLaunchImageBtn(): void {
  if (launchNative.value) explainBlocked(t('agents.native.managedOnly'));
  else launchFileInput.value?.click();
}
// A native launch sends no images: an image pasted or dropped there is refused with the
// reason; pasted text goes in as usual, also when the clipboard carries an image beside it.
function onLaunchPasteEvent(e: ClipboardEvent): void {
  if (!launchNative.value) {
    void onLaunchPaste(e);
    return;
  }
  const items = [...(e.clipboardData?.items ?? [])];
  if (!items.some((it) => it.kind === 'file' && it.type.startsWith('image/'))) return;
  if (!items.some((it) => it.kind === 'string' && it.type === 'text/plain')) e.preventDefault();
  explainBlocked(t('agents.native.managedOnly'));
}
function onLaunchDropEvent(e: DragEvent): void {
  if (!launchNative.value) {
    void onLaunchDrop(e);
    return;
  }
  if ([...(e.dataTransfer?.files ?? [])].some((f) => f.type.startsWith('image/'))) explainBlocked(t('agents.native.managedOnly'));
}

const canLaunch = computed(
  () => !!launchProjectId.value && draftName.value.trim() !== '' && draftTask.value.trim() !== '',
);

// A NEW deep-analysis or marketer card says so in the title too: the checkbox alone is easy to
// miss in a form the operator opened through a different menu item than they think.
const launcherTitle = computed(() => {
  if (editingTaskId.value) return t('agents.launcher.editTitle');
  if (draftDeep.value) return t('agents.launcher.deepTitle');
  return draftMarketer.value ? t('agents.launcher.marketerTitle') : t('agents.board.newTask');
});

// The «Нова задача» split button's menu: the ways a task can start, each with a caption that
// says how it differs. Picking «Нова задача» there is the main half's own click.
const newTaskModes = computed<{ value: NewTaskMode; label: string; caption: string; icon: KIconName }[]>(() => [
  { value: 'task', label: t('agents.board.newTaskModes.task'), caption: t('agents.board.newTaskModes.taskCaption'), icon: 'plus' },
  {
    value: 'deepAnalysis',
    label: t('agents.board.newTaskModes.deepAnalysis'),
    caption: t('agents.board.newTaskModes.deepAnalysisCaption'),
    icon: 'analysis',
  },
  {
    value: 'marketer',
    label: t('agents.board.newTaskModes.marketer'),
    caption: t('agents.board.newTaskModes.marketerCaption'),
    icon: 'marketer',
  },
]);
function onNewTaskMode(mode: NewTaskMode): void {
  openLauncher(undefined, mode);
}

// Why «Запустити» cannot act on this machine: no repository picked, or one of them not bound here.
const bindHint = computed(() => {
  if (!draftRepos.value.length) return t('repos.pickOne');
  if (!unboundRepo.value) return '';
  return draftRepos.value.length > 1 ? t('repos.bindOne', { project: projectName(unboundRepo.value) }) : t('agents.hints.bind');
});
// Footer status: the binding first (it blocks launching outright), then the form nudge,
// then silence once launchable.
const footHint = computed(() => bindHint.value || (canLaunch.value ? '' : t('agents.launcher.footDescribe')));

// The name is derived from the task text until the operator edits it by hand.
watch(draftTask, (t) => {
  if (!nameEdited.value) draftName.value = taskNameFromText(t);
});

// ⌘⏎ / Ctrl+⏎ anywhere in the launcher launches now (never saves to backlog).
function onLauncherKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    if (canLaunch.value && isBound.value) void submitLauncher(false);
  }
}

// Хелпери in the task text: `/` on an EMPTY task opens the picker instead of typing the slash,
// exactly as in KComposer — mid-text a slash is a path. A pick lands at the front of the task
// (prependHelper says why), where the launch expands it. A native harness gets the task as-is,
// so there `/` types the slash and states why no picker opens.
const launchHelperOpen = ref(false);
// A launcher reopened on a panel left open would hide the task it opens for.
watch(launcherOpen, (open) => {
  if (!open) launchHelperOpen.value = false;
});
function closeLaunchHelper(): void {
  launchHelperOpen.value = false;
  taskInput.value?.focus();
}
function onLaunchHelper(name: string): void {
  draftTask.value = prependHelper(draftTask.value, name);
}
function onLaunchHelpersBtn(): void {
  if (launchNative.value) explainBlocked(t('agents.native.managedOnly'));
  else launchHelperOpen.value = !launchHelperOpen.value;
}
function onTaskKeydown(e: KeyboardEvent): void {
  launchDictation.onKeydown(e);
  if (e.defaultPrevented) return;
  if (e.key === '/' && draftTask.value === '') {
    if (launchNative.value) {
      explainBlocked(t('agents.native.managedOnly'));
    } else {
      e.preventDefault();
      launchHelperOpen.value = true;
      return;
    }
  }
  launchMention.onKeydown(e);
}

// Диктування: the task is said rather than typed; phrases land at the caret.
const launchDictation = useDictationField({ el: () => taskInput.value, value: draftTask });
watch(launcherOpen, (open) => {
  if (!open) launchDictation.cancel();
});

// Файли: the launch project's checkout — the tree a worktree is cut from, so a repo-relative
// path names the same file in the session. An unbound project has no checkout to read here, and
// a multi-repo session starts in its session folder, where a repo-relative path names nothing.
const launchFiles = computed(() =>
  launchProject.value?.localRepoPath && !draftLinked.value.length ? { kind: 'project' as const, id: launchProject.value.id } : null,
);
const launchMention = useFileMention({
  el: () => taskInput.value,
  value: () => draftTask.value,
  set: (v) => (draftTask.value = v),
  enabled: () => !!launchFiles.value,
});
watch(launcherOpen, (open) => {
  if (!open) launchMention.open.value = false;
});

// Load the project's branches into the fork-base picker. `preferred` is a base already
// chosen on the task being edited; otherwise it falls back to the project default, then
// (after the fetch) to the repo's current HEAD, so the picker always shows a sane base.
// A reopened launcher (another project, another card) starts a newer run; the older reply is
// dropped so it cannot fill the picker with the wrong repo's branches.
const launchBranchesLoading = ref(false);
let launchBranchesRun = 0;
async function loadLaunchBranches(preferred: string | undefined): Promise<void> {
  const run = ++launchBranchesRun;
  const projectId = launchProjectId.value;
  launchBranches.value = [];
  draftBaseBranch.value = preferred ?? launchProject.value?.defaultBranch ?? '';
  launchBranchesLoading.value = false;
  if (!projectId || !launchProject.value?.localRepoPath) return;
  launchBranchesLoading.value = true;
  try {
    const info = await store.listBranches(projectId);
    if (run !== launchBranchesRun) return;
    launchBranches.value = info.branches;
    if (!draftBaseBranch.value) draftBaseBranch.value = info.default ?? info.current ?? '';
  } catch {
    // Non-fatal: the picker degrades to the preferred/default value only.
  } finally {
    if (run === launchBranchesRun) launchBranchesLoading.value = false;
  }
}

// What the opener of this launcher wants to hear once the popup has written a NEW card
// (openTaskFromText's `onCreated`); every other opening clears it.
let onCardCreated: ((card: Task) => void) | undefined;

// `mode` seeds «Глибокий аналіз» or «Маркетолог» for a NEW card; a card being edited keeps its own.
function openLauncher(card?: Task, mode: NewTaskMode = 'task'): void {
  // Before loadLaunchBranches(), which reads it. A card being edited keeps its own repositories
  // (ids the cloud list no longer holds — a deleted project — are dropped once that list is an
  // answer); a new one starts with the selected project, or with none under a workspace scope.
  draftRepos.value = card
    ? taskRepoIds(card).filter((id, i) => i === 0 || !projects.listRead || projects.byId.has(id))
    : store.selectedProjectId
      ? [store.selectedProjectId]
      : [];
  launchWorkspaceId.value = (launchProjectId.value ? store.projectWorkspace[launchProjectId.value] : undefined) ?? store.selectedWorkspaceId;
  onCardCreated = undefined;
  editingTaskId.value = card?.id ?? null;
  // The title and task text open on the target's draft, or on the card's own (blank for a new
  // card) when there is none — set through bind(), never assigned first (lib/drafts.ts). A new
  // card's slot is its project's, or the workspace's while no repository is picked yet.
  const draftScope = launchProjectId.value ?? launchWorkspaceId.value;
  launcherDraft.bind(card ? taskDraftKey(card.id) : draftScope ? newTaskDraftKey(draftScope) : null, {
    title: card?.title ?? '',
    description: card?.description ?? '',
  });
  // A NEW card inherits the project's «за замовчуванням» model (Запуск задач settings); a card
  // being EDITED keeps its own. `launchProjectId` is set just above, and the LOCAL row carries
  // the synced default so this works offline like the rest of the launch path.
  const launchDefault = card ? undefined : store.projects.find((p) => p.id === launchProjectId.value);
  draftModel.value = card?.model ?? launchDefault?.defaultModel ?? '';
  draftEffort.value = card?.effort ?? launchDefault?.defaultEffort ?? '';
  // The cloud stores launch params as free text; the local vocabularies are the authority,
  // exactly as createSessionFromTask validates them server-side.
  draftPrefix.value = (BRANCH_PREFIXES as readonly string[]).includes(card?.prefix ?? '')
    ? (card!.prefix as BranchPrefix)
    : 'feature';
  draftWorktree.value = card?.worktree ?? true;
  draftBranchSlug.value = card?.branchSlug ?? '';
  draftEstimate.value = estimateTextFromMinutes(card?.estimateMinutes);
  draftHidden.value = card?.hidden ?? false;
  const modes = cardModesFromCard(card, mode);
  draftDeep.value = modes.deepAnalysis;
  draftMarketer.value = modes.marketer;
  draftAutoRun.value = modes.autoRun;
  openedAutoRun = modes.autoRun;
  // `tasks.branch` IS the base branch (the board labels it «Базова гілка»).
  void loadLaunchBranches(card?.branch);
  // A restored title the operator wrote by hand must not be re-derived from the task text.
  nameEdited.value = !!card || draftName.value !== taskNameFromText(draftTask.value);
  launcherError.value = null;
  clearLaunchImages();
  draftMode.value = defaultLaunchMode(auth.provider, {
    synergy: !!card?.synergyBranch || draftLinked.value.length > 0,
  });
  launcherOpen.value = true;
  void nextTick(() => taskInput.value?.focus());
}

// Turn a transcript text selection into a new backlog task: prefill the launcher
// with the selection as the task body and a name suggested from its first line,
// defaulting to "save to backlog" so a finding is parked rather than run now. A schedule slip's
// «Створити задачу» comes here too (store.requestNewTask), with its own project, a title taken
// from the answer rather than its header, and a hook for the card it writes.
function openTaskFromText(
  text: string,
  projectId?: string,
  title = taskNameFromText(text),
  onCreated?: (card: Task) => void,
): void {
  // The finding belongs to the project the transcript came from, which under a workspace
  // scope is not necessarily the selected one.
  const from = projectId ?? selectedSession.value?.projectId ?? store.selectedProjectId;
  draftRepos.value = from ? [from] : [];
  launchWorkspaceId.value = (from ? store.projectWorkspace[from] : undefined) ?? store.selectedWorkspaceId;
  onCardCreated = onCreated;
  editingTaskId.value = null;
  // A selection prefills the form: it is not the project's «Нова задача» draft and must not
  // overwrite one, so this form keeps no draft.
  launcherDraft.bind(null, { title, description: text });
  // New task from a selection: same project default model as openLauncher's new-task branch.
  const textDefault = store.projects.find((p) => p.id === launchProjectId.value);
  draftModel.value = textDefault?.defaultModel ?? '';
  draftEffort.value = textDefault?.defaultEffort ?? '';
  draftPrefix.value = 'feature';
  draftWorktree.value = true;
  draftHidden.value = false;
  draftBranchSlug.value = '';
  draftEstimate.value = '';
  draftDeep.value = false;
  draftAutoRun.value = false;
  void loadLaunchBranches(undefined);
  nameEdited.value = true;
  launcherError.value = null;
  clearLaunchImages();
  draftMode.value = defaultLaunchMode(auth.provider);
  launcherOpen.value = true;
  void nextTick(() => nameField.value?.focus());
}

// «Створити задачу» in a schedule slip, from ЦТ: the request may be waiting when this page mounts.
watch(
  () => store.newTaskRequest,
  (req) => {
    if (!req) return;
    store.newTaskRequest = undefined;
    openTaskFromText(req.text, req.projectId, req.title, req.onCreated);
  },
  { immediate: true },
);

// Both buttons write a CLOUD card; «Запустити» then launches it on this machine. Creating
// the card FIRST is what makes the task visible to the team with an assignee, and it also
// means a failed launch loses nothing: the card is saved, assigned to me, and can be retried
// from here or from the board. (It also means from-task's claim rollback never fires on this
// path — the card is already mine, so `claimed` stays false there.)
async function submitLauncher(asTask: boolean): Promise<void> {
  if (launchBusy.value) return;
  // The phrase being spoken belongs to the task: it lands before the draft is read, under the
  // button's spinner.
  if (launchDictation.state.value !== 'idle') {
    launchBusy.value = asTask ? 'task' : 'launch';
    try {
      await launchDictation.beforeSubmit();
    } finally {
      launchBusy.value = null;
    }
  }
  const projectId = launchProjectId.value;
  const userId = auth.user?.id;
  if (!projectId || !canLaunch.value) return;
  if (!userId) {
    launcherError.value = t('agents.launcher.loginFirst');
    return;
  }
  // A card may be filed for an unbound project — it is a saved plan. Launching may not, and
  // the api would refuse it with `project not bound` anyway.
  if (!asTask && !isBound.value) {
    launcherError.value = bindHint.value;
    return;
  }
  // A card needs a project the cloud can check membership against; the publish hatch below
  // is the way out of a local-only project.
  if (projects.listRead && !projects.byId.has(projectId)) {
    launcherError.value = t('agents.hints.publishFirst');
    return;
  }
  if (estimateInvalid.value) {
    launcherError.value = t('agents.launcher.estimateInvalid');
    return;
  }
  const draft = {
    name: draftName.value.trim(),
    task: draftTask.value.trim(),
    model: draftModel.value.trim() || undefined,
    effort: draftEffort.value || undefined,
    prefix: draftPrefix.value,
    worktree: draftWorktree.value,
    hidden: draftHidden.value,
    deepAnalysis: draftDeep.value,
    marketer: draftMarketer.value,
    autoRun: draftAutoRun.value,
    baseBranch: draftBaseBranch.value || undefined,
    branchSlug: draftBranchSlug.value,
    estimate: draftEstimate.value,
    linked: draftLinked.value,
  };
  const images = launchImages.value.map((i) => ({ data: i.data, mimeType: i.mimeType }));
  launcherError.value = null;
  launchBusy.value = asTask ? 'task' : 'launch';
  try {
    let cardId: string;
    if (editingTaskId.value) {
      // A card whose first repository was replaced moves with it (decision 1).
      const moved = editingTask.value && editingTask.value.projectId !== projectId ? projectId : undefined;
      if (!(await board.updateTaskFields(editingTaskId.value, taskPatchFromDraft(draft, openedAutoRun, moved)))) return;
      cardId = editingTaskId.value;
    } else {
      const created = await board.createTask(taskInsertFromDraft(draft, projectId, userId));
      if (!created) return; // the store has already said why
      cardId = created.id;
      // The card exists now, so a retry after a failed launch must PATCH it, not mint a
      // second one: the modal stays open on that path by design (see below). From here the
      // launcher is in edit mode for this card — its footer offers «Видалити», which is
      // honest, and a retry carries any edit made in between into the same card.
      editingTaskId.value = created.id;
      // Once per card: a retried launch edits this card and is no new one.
      const hook = onCardCreated;
      onCardCreated = undefined;
      hook?.(created);
    }
    // The card holds the text now. A retry after a failed launch edits that card, so further
    // edits are its draft.
    launcherDraft.discard();
    launcherDraft.bind(taskDraftKey(cardId));
    if (asTask) {
      launcherOpen.value = false;
      clearLaunchImages();
      store.setBucket('tasks');
      return;
    }
    // The launch can still fail (omp down, project unbound, network), and its error belongs
    // in the launcher the operator is looking at — so the modal closes only after from-task
    // resolves. The card is already saved either way.
    const native = nativeRuntimeFor(draftMode.value);
    // Rebuilt before the await and before clearLaunchImages(): these are exactly the images the
    // agent receives (`images` above), and the strip is emptied below.
    const cardFiles = native ? [] : launchImages.value.map(imageToFile);
    const session = await api.createSessionFromTask(cardId, native ? undefined : images, native);
    // The same images go on the card too, so «Сесія» still shows them once the log is only the
    // dormant notice, and teammates can see them. Only after the session exists — uploading
    // earlier would put a retry of a failed launch through a second upload — and best-effort:
    // the agent already has them, so a storage failure is the store's toast, never a failed
    // launch. A native launch sends none, so it uploads none.
    if (cardFiles.length) void board.addTaskImages(cardId, cardFiles);
    launcherOpen.value = false;
    clearLaunchImages();
    // A multi-repo session is listed under its workspace only: revealSession moves the scope there.
    store.revealSession(session);
  } catch (e) {
    // Keep the launcher open so the name and body are not lost. The card, if it was created,
    // is already safe on the board.
    launcherError.value = e instanceof Error ? e.message : String(e);
  } finally {
    launchBusy.value = null;
  }
}

// ── Publish-and-file: the way out of a local-only project ─────────────────
// `listRead` guards the same false positive BoardPage's `unpublished` guards: until the cloud
// project list is an ANSWER, every project looks local-only.
const needsPublish = computed(
  () => !!launchProjectId.value && projects.listRead && !projects.byId.has(launchProjectId.value),
);
const publishInto = ref('');
const publishing = ref(false);
// The launcher is locked (persistent, fields inert, every footer button down) while a submit
// or a publish is writing the card.
const launcherLocked = computed(() => launchBusy.value !== null || publishing.value);
const workspaceOptions = computed(() =>
  projects.workspaces.map((w) => ({ value: w.id, label: w.name })),
);

// A publish is permanent, so it is asked for explicitly rather than guessed from the
// current scope. It reuses the LOCAL project id, so bindings, sessions and worktrees
// survive (stores/projects.ts publish()).
async function publishAndFile(): Promise<void> {
  const row = store.projects.find((p) => p.id === launchProjectId.value);
  if (!row || !publishInto.value || publishing.value) return;
  publishing.value = true;
  launcherError.value = null;
  try {
    await projects.publish(row, publishInto.value);
    await submitLauncher(true);
  } catch (e) {
    launcherError.value = e instanceof Error ? e.message : String(e);
  } finally {
    publishing.value = false;
  }
}

// Deleting a card is a cloud row and nothing else — it owns no branch, no worktree and no
// omp child — so one confirm is the whole guard; tasks_guard refuses an active card anyway.
// Keyed per card: the pressed card spins, the others stay usable. `board.deleteTask` reports
// its own failure (toast) and answers false.
const cardDelete = useKeyedAction(async (id: string) => {
  if (!(await board.deleteTask(id))) return;
  // The editor is this card's only detail view; it must not outlive the row it edits.
  if (editingTaskId.value === id) launcherOpen.value = false;
});
async function onDeleteCard(card: Task): Promise<void> {
  if (cardDelete.busyFor(card.id)) return;
  const ok = await confirmAction({
    title: t('confirmations.deleteCard'),
    message: t('agents.notify.deleteCard', { title: card.title }),
    confirmLabel: t('confirmations.label.delete'),
  });
  if (ok) void cardDelete.run(card.id);
}

// A stranded pre-cutover row: local SQLite and nothing else, so this stays a plain delete.
async function onDeleteStranded(s: Session): Promise<void> {
  if (isSessionPending(s.id) || deleteAction.busyFor(s.id)) return;
  const ok = await confirmAction({
    title: t('confirmations.deleteStranded'),
    message: t('agents.notify.deleteStranded', { name: s.name }),
    confirmLabel: t('confirmations.label.delete'),
  });
  if (ok) void deleteAction.run(s.id);
}

// ── One-time publication of pre-cutover local backlog rows ────────────────
// Spec §Migrating existing local backlog rows: before this change «В беклог» filed a LOCAL
// SQLite session and nothing else, so every machine holds a few tasks the team has never
// seen. The pass runs when the cloud project list is an ANSWER — `listRead` guards the same
// false positive `needsPublish` does, and before that every project looks local-only and
// every row would look stranded.
//
// cloudCreateTask is called DIRECTLY rather than through board.createTask, because that
// wrapper reports failures with a toast and the duplicate-key collision below is an
// expected, silent outcome — not something to greet the user with. The direct function
// wants `createdBy` spelled out.
let publishedPass = false;

async function publishLegacyBacklog(): Promise<void> {
  const userId = auth.user?.id;
  if (publishedPass || !userId || !projects.listRead || projects.offlineError) return;
  publishedPass = true;
  const plan = planBacklogPublication(
    store.sessions,
    new Set(projects.projects.map((p) => p.id)),
    userId,
  );
  // A plan with neither half is not «nothing to do» — it is «the local session list has not
  // arrived yet», because the snapshot ServerEvent is what fills store.sessions and it has
  // no read flag to guard on. Latching here would strand every leftover row for the rest of
  // the run, so the pass un-arms itself and waits for the sessions count to move it again.
  if (!plan.publish.length && !plan.stranded.length) {
    publishedPass = false;
    return;
  }
  for (const { sessionId, insert } of plan.publish) {
    try {
      await cloudCreateTask(auth.client, { ...insert, createdBy: userId });
    } catch (e) {
      // A primary-key collision means an earlier pass already published this row — the card
      // id IS the local session id — so the local row is safe to drop. Anything else is a
      // real failure: leave the row alone and let a later pass retry rather than deleting
      // work nobody else can see yet.
      const message = e instanceof Error ? e.message : String(e);
      if (!/duplicate key|already exists/i.test(message)) {
        publishedPass = false;
        continue;
      }
    }
    // The card is safe now, so the local row is redundant — but this is the local API and it
    // can fail on its own (Electron restarting). Nobody awaits this pass, so a throw here
    // would surface as an unhandled rejection and skip the rows behind it; re-arm instead and
    // let a later run hit the collision branch above.
    try {
      await store.deleteSession(sessionId);
    } catch {
      publishedPass = false;
    }
  }
}

// `plan.stranded` needs no state: a row that cannot move stays a local backlog session, and
// «Задачі» already renders exactly those. The note above that list explains them.
//
// The session COUNT is in the source on purpose, and is not redundant with the three cloud
// values next to it: the local snapshot can land after the cloud list has been read, and
// without it a pass that saw an empty session list would never be retried.
watch(
  () => [auth.user?.id, projects.listRead, projects.offlineError, store.sessions.length] as const,
  () => void publishLegacyBacklog(),
  { immediate: true },
);

function onRowClick(s: Session): void {
  // A stranded backlog row has no chat to open and no cloud card to edit — the note above
  // the list says what to do with it (publish its project).
  if (s.kind === 'task') return;
  // The list always means «go to this agent», even to the one already selected under the map.
  mapOpen.value = false;
  store.selectSession(s.id);
}

// ── Detail panel emits → store actions ───────────────────────────────────
// Which omp message mode the session's next message takes (lib/message-mode.ts).
function nextMode(s: Session): MessageMode {
  return modeFor(s, store.transcripts[s.id] ?? []);
}

const logTermRef = ref<InstanceType<typeof KTerminalView> | null>(null);
async function onSend(text: string, images: ImageInput[]): Promise<void> {
  const s = selectedSession.value;
  if (!s) return;
  try {
    await store.sendMessage(s.id, text, nextMode(s), images);
  } catch (e) {
    // A failed send (e.g. the agent's omp child died and could not be respawned) must be
    // visible, not swallowed — otherwise the chat looks silently stuck — and must not cost
    // the operator what they wrote: it goes back into the composer, if still on this session.
    store.notify(errorText(e), 'error');
    if (store.selectedSessionId === s.id) panelRef.value?.restoreDraft(text, images);
  }
}

// Браузер → «Надіслати агенту» (composables/useSendPicks.ts). Beside the Лог the operator
// already sees where the message went; otherwise the Лог tab opens on it.
const { send: onSendPicks, sending: sendingPicks } = useSendPicks({
  mode: nextMode,
  onSent: (s) => {
    if (store.selectedSessionId === s.id && !paneSplit.value) detailTab.value = 'log';
  },
});

// Composer ↻ — wake a dormant session so its history comes back. After an app restart the
// api has no omp child for the session, so the transcript endpoint can only serve a "dormant"
// notice and every chat reads empty; this respawns the child and reloads its transcript
// WITHOUT sending anything, which used to be the only way to trigger the same rehydration.
async function onRefreshChat(): Promise<void> {
  const s = selectedSession.value;
  if (!s || refreshingId.value) return;
  refreshingId.value = s.id;
  try {
    await store.resumeSession(s.id);
  } catch (e) {
    store.notify(errorText(e), 'error');
  } finally {
    refreshingId.value = null;
  }
}

// Composer ≡ — ask the agent itself to recap, rather than stitching a digest out of the
// transcript locally: it has the whole session in context and can say where the work stands.
// A canned operator message, the same shape as the server-side resolve/PR prompts; the store
// shows it as a «надсилаю…» bubble, and `summaryAction` keeps ≡ down until the POST answers.
async function onSummary(): Promise<void> {
  const s = selectedSession.value;
  if (s) await summaryAction.run(s);
}

async function onBranch(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await branchAction.run(s);
}

async function onReview(s: Session): Promise<void> {
  if (!sessionBlocked(s)) await reviewAction.run(s);
}

async function onStop(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await stopAction.run(s);
}

async function onRestart(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await restartAction.run(s);
}

async function onMinion(s: Session): Promise<void> {
  if (!sessionBlocked(s)) await minionAction.run(s);
}

// The composer's effort chip and model picker, save-on-change: the chip shows the pick (and a
// spinner) at once and holds it until the session row reports it. omp refuses a level or a
// model its provider cannot run, and the api reports that refusal rather than writing the row
// — so a failure rolls the chip back with a toast. The pick belongs to the session it was made
// on (`optimisticFor`): both the source and the overrides follow THAT session, so switching
// sessions mid-save neither paints it onto another one nor compares it with another's row.
const optimisticFor = ref<string | null>(null);
let pickedProvider: string | undefined;
const effortPick = useOptimisticValue<ThinkingLevel | undefined>(
  () => (optimisticFor.value ? findSession(optimisticFor.value)?.effort : undefined),
  async (level) => {
    if (optimisticFor.value && level) await store.setEffort(optimisticFor.value, level);
  },
);
const modelPick = useOptimisticValue<string | undefined>(
  () => (optimisticFor.value ? findSession(optimisticFor.value)?.model : undefined),
  async (model) => {
    if (!optimisticFor.value || !model) return;
    await store.setSessionModel(optimisticFor.value, pickedProvider ? { model, provider: pickedProvider } : { model });
  },
);
const pickOnScreen = computed(() => !!selectedSession.value && optimisticFor.value === selectedSession.value.id);
// One pick at a time: while either save runs, `optimisticFor` must keep naming the session it
// writes to, so a pick made meanwhile (here or on another session) is refused before it can
// re-point it. The saving chip itself is disabled by its `loading`.
const pickSaving = computed(() => effortPick.pending.value || modelPick.pending.value);
async function onEffort(level: ThinkingLevel): Promise<void> {
  const s = selectedSession.value;
  if (!s || pickSaving.value) return;
  optimisticFor.value = s.id;
  await effortPick.set(level);
}
async function onSetModel(patch: { model: string; provider?: string }): Promise<void> {
  const s = selectedSession.value;
  if (!s || pickSaving.value) return;
  optimisticFor.value = s.id;
  pickedProvider = patch.provider;
  await modelPick.set(patch.model);
}

async function onReopen(s: Session): Promise<void> {
  if (!sessionBlocked(s)) await reopenAction.run(s);
}

async function onResumeNative(s: Session): Promise<void> {
  if (!sessionBlocked(s)) await resumeNativeAction.run(s);
}

// «Запустити зараз»: one session past the slot limit.
const runNowAction = useAsyncAction((s: Session) => store.runSessionNow(s.id));
async function onRunNow(s: Session): Promise<void> {
  await runNowAction.run(s);
}

// «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md, decision 6): «Продовжити зараз»
// sends the continue at once; «Скасувати автопродовження» keeps the pause and drops its timer.
const limitResumeAction = useAsyncAction((s: Session) => store.resumeAfterLimit(s.id));
const limitCancelAction = useAsyncAction((s: Session) => store.cancelLimitResume(s.id));
async function onLimitResume(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await limitResumeAction.run(s);
}
async function onLimitCancel(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await limitCancelAction.run(s);
}

// ── The status line (components/kit/KStatusLine.vue) ─────────────────────────────────────
// Every button runs an action this page already has: «Запустити зараз» is the header's,
// «Перезапустити» the stall restart KPanel offers elsewhere; «Відновити» / «Продовжити» wake the session as the
// composer's ↻ does (a native one as its idle pane's «Відновити»); «Виправити» on a mid-merge turn is
// the finish sheet's «Вирішити автоматично»; «Увійти» re-checks the sign-in as the top bar's pill does.
// New here: the loop's own, and «Виправити» on a PR conflict.
async function onLineResume(): Promise<void> {
  const s = selectedSession.value;
  if (!s) return;
  if (s.native) await onResumeNative(s);
  else await onRefreshChat();
}

// «Відповісти»: the answer goes where the Лог takes it — an «Анкета рішень» when one waits (its
// open question, the focus on the chosen option), the decision block when the agent asked
// through one, else the composer; a native session's answer is typed into its terminal.
function onLineAnswer(): void {
  const s = selectedSession.value;
  if (!s) return;
  detailTab.value = 'log';
  void nextTick(() => {
    const panel = panelRef.value;
    const host = panel?.dictationHost;
    if (s.native) logTermRef.value?.focus();
    else if (!panel?.focusForm()) (host?.request() ? host.blockField() : host?.field())?.focus();
  });
}

// «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md, decision 5): MainLayout put
// the capture's session on screen and left the shot here. It lands once that session's Лог is
// mounted: a managed session's composer gets the image, a native one's terminal the file's path.
// A merged session (no composer) or a stopped native one (no terminal) keeps it in the clipboard.
watch(
  [() => store.captureRequest, () => selectedSession.value?.id, panelRef, logTermRef],
  () => {
    const req = store.captureRequest;
    const s = selectedSession.value;
    if (!req || s?.id !== req.sessionId) return;
    detailTab.value = 'log';
    const term = logTermRef.value;
    if (s.native ? s.terminalId && !term : !panelRef.value) return;
    store.captureRequest = undefined;
    if (s.native && term) {
      term.paste(terminalPath(req.path));
      term.focus();
    } else if (s.native || !panelRef.value?.attachImages([req.file])) {
      store.notify(t('capture.clipboardOnly'), 'info');
    }
  },
  { immediate: true, flush: 'post' },
);

// «Виправити» (docs/specs/2026-12-02-status-line-conflict-fix.md): a turn that ended mid-merge goes to
// «Вирішувач конфліктів» as the finish sheet's «Вирішити автоматично» does, and the line spins until
// the status moves; a PR that conflicts with its base asks the api to merge the base — the line
// spins until the agent's turn starts, or not at all once the api merged cleanly and pushed itself
// (the `conflict_fix` toast says how that went).
const resolveAction = useAsyncAction(async (s: Session) => {
  if (conflictFix(s, prLoop.states[s.id]) !== 'pr') {
    await pendingWhile(s.id, () => findSession(s.id)?.status !== 'conflict', () => store.resolveConflict(s.id));
    return;
  }
  const started = (): boolean => RUNNING_STATUSES.includes(findSession(s.id)?.status ?? 'done');
  const { outcome } = await pendingWhile(s.id, started, () => store.fixPrConflict(s.id));
  if (outcome !== 'agent') pending.clear(sessionKey(s.id));
});
async function onLineResolve(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await resolveAction.run(s);
}

// «Петля після ПР»: «Продовжити петлю», «Передати агенту», and «Передати» on one comment from an
// author without access. Keyed: the first two by the PR's repository ('' for the session's own,
// else a linked project's id), «Передати» by the comment — one row's spinner leaves the others
// alone.
const loopResumeAction = useKeyedAction((repo: string, s: Session) => prLoop.resume(s.id, repo || undefined));
const loopSendAction = useKeyedAction((repo: string, s: Session) => prLoop.send(s.id, undefined, repo || undefined));
const loopPassAction = useKeyedAction((key: string, s: Session, repo: string | undefined) => prLoop.send(s.id, [key], repo));
async function onLoopResume(repo?: string): Promise<void> {
  const s = selectedSession.value;
  if (s) await loopResumeAction.run(repo ?? '', s);
}
async function onLoopSend(repo?: string): Promise<void> {
  const s = selectedSession.value;
  if (s) await loopSendAction.run(repo ?? '', s);
}
async function onLoopPass(key: string, repo?: string): Promise<void> {
  const s = selectedSession.value;
  if (s) await loopPassAction.run(key, s, repo);
}

// A cross-repo session's linked repositories' PRs for its status line and its card, per session
// id, each under its project's name. Built once per change, so a card's prop keeps its identity.
const NO_REPO_LOOPS: readonly RepoLoop[] = [];
const repoLoops = computed<Record<string, RepoLoop[]>>(() =>
  Object.fromEntries(
    Object.entries(prLoop.repos).map(([id, of]) => [id, Object.entries(of).map(([repo, state]) => ({ repo, name: projectName(repo), state }))]),
  ),
);

const lineLoading = computed<StatusLineLoading>(() => {
  const s = selectedSession.value;
  const linked = s ? repoLoops.value[s.id] ?? NO_REPO_LOOPS : NO_REPO_LOOPS;
  const untrusted = [s ? prLoop.states[s.id] : undefined, ...linked.map((r) => r.state)].flatMap((l) => l?.review.untrusted ?? []);
  return {
    runNow: runNowAction.busy.value,
    restart: restartAction.busy.value || selectedPending.value,
    resume: resumeNativeAction.busy.value || (!!s && refreshingId.value === s.id),
    resolve: resolveAction.busy.value,
    loopResume: loopResumeAction.busyFor(''),
    loopSend: loopSendAction.busyFor(''),
    repoLoopResume: linked.filter((r) => loopResumeAction.busyFor(r.repo)).map((r) => r.repo),
    repoLoopSend: linked.filter((r) => loopSendAction.busyFor(r.repo)).map((r) => r.repo),
    pass: untrusted.filter((c) => loopPassAction.busyFor(c.key)).map((c) => c.key),
    setupRerun: setupRerunAction.busy.value,
    limitResume: limitResumeAction.busy.value,
    limitCancel: limitCancelAction.busy.value,
  };
});

// ── Worktree setup (docs/specs/2026-12-02-worktree-setup.md) ────────────────────────────
// «Запустити ще раз» (the status line's action and its «Підготовка» panel) and «Запустити» (the
// «Сесія» tab, a configured setup that never ran) are one rerun; the api refuses it during a
// turn (`worktree_setup_turn_running`), which the action's error toast shows. «Налаштувати» asks
// the agent to write `.kermanych/worktree.json`, as the preview's «Доручити агенту» does.
const statusLineRef = ref<InstanceType<typeof KStatusLine> | null>(null);
const setupRerunAction = useAsyncAction((s: Session) => store.rerunWorktreeSetup(s.id));
async function onSetupRerun(): Promise<void> {
  const s = selectedSession.value;
  if (s && !sessionBlocked(s)) await setupRerunAction.run(s);
}
const configureSetupAction = useAsyncAction(async (s: Session) => {
  await store.configureWorktreeSetup(s.id);
  store.notify(t('agents.session.worktreeSetupConfigureSent'));
});
async function onConfigureSetup(): Promise<void> {
  const s = selectedSession.value;
  if (s) await configureSetupAction.run(s);
}

// The `WORKTREE` row reads the file fresh (GET …/worktree-setup) while the «Сесія» tab shows an
// agent with a worktree, and again whenever its run moves. A late answer for another session is
// dropped. The row's elapsed time ticks by the second only while it is on screen.
const setupInfo = ref<{ id: string; info: WorktreeSetupInfo } | { id: string; error: string } | null>(null);
const setupNow = useNow(1000);
const setupRowId = computed(() => {
  const s = selectedSession.value;
  return detailTab.value === 'session' && s?.kind === 'agent' && s.worktree && s.worktreePath ? s.id : null;
});
async function loadSetupInfo(id: string): Promise<void> {
  try {
    const info = await store.worktreeSetup(id);
    if (setupRowId.value === id) setupInfo.value = { id, info };
  } catch (e) {
    if (setupRowId.value === id) setupInfo.value = { id, error: errorText(e) };
  }
}
watch(
  [setupRowId, () => {
    const r = selectedSession.value?.worktreeSetup;
    return r ? `${r.startedAt}|${r.state}` : '';
  }],
  ([id], [prevId]) => {
    if (id !== prevId && setupInfo.value?.id !== id) setupInfo.value = null;
    if (id) void loadSetupInfo(id);
  },
  { immediate: true },
);
const setupPhase = useLoadPhase(() => !!setupRowId.value && setupInfo.value?.id !== setupRowId.value);

type SetupRow =
  | { kind: 'loading' }
  | { kind: 'error'; tip: string }
  | { kind: 'run'; state: StageState; text: string; tip: string }
  | { kind: 'configure'; text: string; tip?: string }
  | { kind: 'ready'; text: string };
const setupRow = computed<SetupRow | null>(() => {
  const id = setupRowId.value;
  const s = selectedSession.value;
  if (!id || !s) return null;
  const got = setupInfo.value?.id === id ? setupInfo.value : null;
  // The run the socket carries is the freshest; the file's answer covers a session row without one.
  const run = s.worktreeSetup ?? (got && 'info' in got ? got.info.run : null);
  if (run) {
    const stage = setupStage(run, setupNow.value);
    const note = renderNote(t, stage.note);
    const key = stage.state === 'running' ? 'worktreeSetupRunning' : stage.state === 'done' ? 'worktreeSetupDone' : 'worktreeSetupFailed';
    const text = t(`agents.session.${key}`, { time: note, note });
    return { kind: 'run', state: stage.state, text, tip: [t('agents.session.worktreeSetupOpen'), stage.tip ? renderNote(t, stage.tip) : ''].filter(Boolean).join(' · ') };
  }
  if (!got) return { kind: 'loading' };
  if ('error' in got) return { kind: 'error', tip: t('agents.session.worktreeSetupReadFailed', { error: got.error }) };
  const c = got.info.config;
  if (c.kind === 'invalid') return { kind: 'configure', text: t('agents.session.worktreeSetupInvalid'), tip: c.error };
  if (c.kind === 'missing' || !c.setup) return { kind: 'configure', text: t('agents.session.worktreeSetupNone') };
  return { kind: 'ready', text: t('agents.session.worktreeSetupReady') };
});

// The project-level setup for the `configure` row (docs/specs/2026-12-03-project-worktree-setup.md,
// decision 7): GET /projects/:id/worktree-setup, read once per project while the «Сесія» tab is
// open (it fetches origin) and again after «Налаштувати для проєкту». The setup session itself
// (`worktreeConfig`) keeps today's row.
const projectSetups = ref<Record<string, { value: ProjectWorktreeSetup } | { error: string }>>({});
const projectSetupId = computed(() => {
  const s = selectedSession.value;
  return setupRow.value?.kind === 'configure' && s && !s.worktreeConfig ? s.projectId : null;
});
async function loadProjectSetup(projectId: string): Promise<void> {
  let got: { value: ProjectWorktreeSetup } | { error: string };
  try {
    got = { value: await store.projectWorktreeSetup(projectId) };
  } catch (e) {
    got = { error: errorText(e) };
  }
  if (detailTab.value === 'session') projectSetups.value = { ...projectSetups.value, [projectId]: got };
}
watch(
  projectSetupId,
  (id) => {
    if (id && !(id in projectSetups.value)) void loadProjectSetup(id);
  },
  { immediate: true },
);
watch(
  () => detailTab.value === 'session',
  (open) => {
    if (!open) projectSetups.value = {};
  },
);
const projectSetupPhase = useLoadPhase(() => !!projectSetupId.value && !(projectSetupId.value in projectSetups.value));

// `buttons`: «Налаштувати для проєкту» + «У цій сесії» (an unread status leaves both — a refused
// launch says why); `card`: a setup is already running elsewhere; `base`: the base has a setup
// this branch forked before; `own`: today's row.
type ProjectSetupRow =
  | { kind: 'own' }
  | { kind: 'loading' }
  | { kind: 'buttons'; cloud: boolean }
  | { kind: 'card'; card: ProjectWorktreeSetupCard }
  | { kind: 'base'; base: string };
const projectSetupRow = computed<ProjectSetupRow>(() => {
  const s = selectedSession.value;
  const id = projectSetupId.value;
  if (!s || !id) return { kind: 'own' };
  const got = projectSetups.value[id];
  if (!got) return { kind: 'loading' };
  if ('error' in got) return { kind: 'buttons', cloud: true };
  const { config, card, base, cloud } = got.value;
  if (config.kind === 'ok' && config.setup) return { kind: 'base', base };
  if (card?.sessionId === s.id) return { kind: 'own' };
  if (card) return { kind: 'card', card };
  return { kind: 'buttons', cloud };
});
const cuk = useCukChat();
const configureProjectSetupAction = useAsyncAction(async (projectId: string) => {
  const session = await store.configureProjectWorktreeSetup(projectId);
  store.notify(t('settings.worktreeSetup.started'));
  void loadProjectSetup(projectId);
  await cuk.openSession(session.id);
});
// «Сесія налаштування ↗» opens this machine's setup session; «Картка налаштування ↗» the card on
// the board, when the session runs on another machine or has not started.
const openSetupCardAction = useAsyncAction(async (card: ProjectWorktreeSetupCard) => {
  if (card.sessionId) await cuk.openSession(card.sessionId);
  else await router.push({ name: 'board', query: { task: card.taskId } });
});
function clockTime(at: string): string {
  return new Date(at).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' });
}

// Physical delete (archive teardown + removal): stops the omp process, removes the
// worktree/branch and the registry row, cascading to child branches. Works on any
// status, unlike archive which refuses active agents.
async function onDeleteAgent(s: Session): Promise<void> {
  if (sessionBlocked(s)) return;
  const ok = await confirmAction({
    title: t('confirmations.deleteAgent'),
    // Says what goes with it (apps/api deleteSession): the worktree and the branch, or — for an
    // agent working in the project folder — the branch, with the project back on its base.
    message: !s.branch
      ? t('agents.notify.deleteAgent', { name: s.name })
      : s.worktree
        ? t('agents.notify.deleteAgentWorktree', { name: s.name, branch: s.branch })
        : t('agents.notify.deleteAgentBranch', { name: s.name, branch: s.branch }),
    confirmLabel: t('confirmations.label.delete'),
  });
  if (ok) await deleteAction.run(s.id);
}

async function onAnswer(res: RpcExtensionUIResponse): Promise<void> {
  const s = selectedSession.value;
  if (s && !answering.value) await answerAction.run(s, res);
}

// ⚖ in the ⋯ menu (and ⌘D): independent review of a settled (non-active, non-merged) agent that
// owns a branch to audit; the API re-checks (refuses a mid-turn or non-agent session). A native
// agent with a branch shows it blocked with the reason whatever its turn is doing — Ревізор is
// «Керманич»-only.
function reviewShown(s: Session): boolean {
  if (s.kind !== 'agent' || !s.branch || s.status === 'merged') return false;
  return !!s.native || !ACTIVE_STATUSES.includes(s.status);
}

// ── Archive / unarchive ────────────────────────────────────────────────────
// Active agents can't be archived: pre-check and toast (the API also enforces).
async function onArchive(s: Session): Promise<void> {
  if (ACTIVE_STATUSES.includes(s.status)) {
    store.notify(t('agents.notify.cannotArchive'), 'error');
    return;
  }
  if (!sessionBlocked(s)) await archiveAction.run(s);
}

async function onUnarchive(s: Session): Promise<void> {
  if (!sessionBlocked(s)) await unarchiveAction.run(s);
}

// ── Finish (retire the worktree; the branch stays for its PR) ──────────────
// The sheet itself is components/agents/FinishSheet.vue; it reads the
// branch on open. `finishFor` is the session as it was when ✓ was pressed.
const finishOpen = ref(false);
const finishFor = ref<Session | null>(null);

function openFinish(s: Session): void {
  finishFor.value = s;
  finishOpen.value = true;
}

// ⧉ / ⌘E. A failure (no editor configured, a worktree gone) is a toast, not a silent no-op.
async function onEditor(): Promise<void> {
  const s = selectedSession.value;
  if (s && !isSessionPending(s.id)) await editorAction.run(s);
}

// ── Merge / discard a discussion branch ──────────────────────────────────
const mergeOpen = ref(false);
const mergeFor = ref<Session | null>(null);
const mergeSummary = ref('');
const mergeBusy = ref(false);
const mergeError = ref<string | null>(null);
const mergeIsReview = computed(() => mergeFor.value?.kind === 'review');
// ⤴ «Передати виконавцю» of a tester (docs/specs/2026-11-04-qa-tester-agent.md, decision 13): the
// same merge, sent with no summary — the api writes the message from this run's verdicts, or
// sends nothing when every item passed.
const mergeIsTester = computed(() => mergeFor.value?.tester === true);
const mergeTitle = computed(() =>
  mergeIsTester.value ? t('tester.handoff.title') : mergeIsReview.value ? t('agents.merge.reviewTitle') : t('agents.merge.branchTitle'),
);

function openMerge(s: Session): void {
  mergeFor.value = s;
  mergeError.value = null;
  mergeBusy.value = false;
  const t = store.transcripts[s.id] ?? [];
  const last = [...t].reverse().find((e) => e.kind === 'assistant_text') as
    | { kind: 'assistant_text'; text: string }
    | undefined;
  mergeSummary.value = last?.text ?? '';
  mergeOpen.value = true;
}

async function submitMerge(): Promise<void> {
  const s = mergeFor.value;
  if (!s) return;
  mergeBusy.value = true;
  mergeError.value = null;
  try {
    await store.mergeBranch(s.id, s.tester ? undefined : mergeSummary.value.trim() || undefined);
    mergeOpen.value = false;
    if (s.parentSessionId) store.selectSession(s.parentSessionId);
  } catch (e) {
    mergeError.value = e instanceof Error ? e.message : String(e);
  } finally {
    mergeBusy.value = false;
  }
}

async function onDiscardRow(s: Session): Promise<void> {
  if (sessionBlocked(s)) return;
  const ok = await confirmAction({
    title: t('confirmations.discard'),
    message: t('agents.notify.discard', { kind: s.kind === 'review' ? t('agents.notify.kindReview') : t('agents.notify.kindBranch'), name: s.name }),
    confirmLabel: t('confirmations.label.discard'),
  });
  if (ok) await deleteAction.run(s.id);
}

// ── Mid-task documents (Документація tab) ─────────────────────────────────
// «Написати запит на API» / «Написати хендоф»: one Kermanych prompt for that document, sent
// whatever the project's rules say.
const DOCS_WRITE_KINDS: readonly DocsWriteKind[] = ['apiRequest', 'handoff'];
const docWriting = ref<DocsWriteKind | null>(null);

async function writeDoc(kind: DocsWriteKind): Promise<void> {
  const s = selectedSession.value;
  if (!s || docWriting.value) return;
  docWriting.value = kind;
  try {
    await store.writeDoc(s.id, kind);
    store.notify(t(`agents.notify.docWriting.${kind}`, { name: s.name }), 'info');
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    docWriting.value = null;
  }
}

// «Задача з документа» (components/docs/DocTaskDialog.vue): the dialog reads the document from
// the session it is opened on, which stays fixed while the operator switches agents behind it.
// `docTaskRepo`: the repository of a multi-repo session the document is in — its folder, and its
// project while the worktrees stand (a finished session's card lists documents by folder only).
const docTaskOpen = ref(false);
const docTaskSession = ref<Session | null>(null);
const docTaskPath = ref('');
const docTaskRepo = ref<{ id?: string | undefined; folder: string } | undefined>(undefined);

function openDocTask(d: DocRow): void {
  docTaskSession.value = selectedSession.value ?? null;
  docTaskPath.value = docFile(d);
  docTaskRepo.value = ownRepo.value ? { id: d.repo, folder: d.path.slice(0, d.path.indexOf('/')) } : undefined;
  docTaskOpen.value = true;
}
</script>

<style scoped lang="scss">
// The Агенти screen fills exactly the work area between the header and the footer — less
// the terminal panel when it is open (MainLayout .shell__main).
.agents {
  height: 100%;
  overflow: hidden;
  padding: var(--k-sp-3);
}

// ── Blank / nothing-in-scope state ────────────────────────────────────────
.agents__blank {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 10px;
  padding: 0 40px;
}

.agents__blank-eyebrow {
  font-size: 11px;
  letter-spacing: 0.2em;
  color: var(--k-muted);
}

.agents__blank-text {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 15px;
  color: var(--k-muted);
}

// ── Board + detail split ──────────────────────────────────────────────────
.agents__content {
  display: flex;
  gap: 0;
  height: 100%;
  min-height: 0;
  background: var(--k-bg);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

// While dragging the seam, force the resize cursor everywhere and kill text
// selection so a fast drag doesn't highlight the board or the log.
.agents__content--resizing,
.agents__content--resizing * {
  cursor: col-resize !important;
  user-select: none;
}

// The draggable seam between the board and the chat section. It stands in for
// the detail column's old static left border: a faint line by default, accent
// on hover / focus / active drag.
.agents__resizer {
  flex: none;
  width: 7px;
  position: relative;
  z-index: 3;
  padding: 0;
  border: none;
  background: transparent;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}

.agents__resizer::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--k-line);
  transition: background 0.12s;
}

.agents__resizer:hover::before,
.agents__resizer:focus-visible::before,
.agents__content--resizing .agents__resizer::before {
  background: var(--k-accent);
}

.agents__resizer:focus-visible {
  outline: none;
}

.agents__board {
  flex: none;
  min-width: 0;
  overflow-y: auto;
  padding: var(--k-sp-4);
}

.agents__board-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-3);
  margin-bottom: 20px;
}

.agents__board-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
}

// The tabs + search bar, pinned to the top of the scrolling column so both stay reachable
// while the cards move under them. The cards pass BEHIND the bar — hence the opaque fill (the
// same --k-bg the board sits on) and the rule beneath it, which is what tells a scrolled card
// from the bar.
//
// The offsets are the column's own padding, twice over, and neither is decoration. A sticky
// element is constrained to its scroller's CONTENT box, so `top: 0` parks the bar 16px below
// the scrollport edge and cards ride visibly through the band above it — measured in
// Chromium at exactly --k-sp-4. The negative side margins are the same story sideways: the
// bar has to reach the padding edges, or a card shows through the strips either side of it.
.agents__filter {
  position: sticky;
  top: calc(-1 * var(--k-sp-4));
  z-index: 2;
  margin: 0 calc(-1 * var(--k-sp-4)) var(--k-sp-2);
  padding: 0 var(--k-sp-4);
  background: var(--k-bg);
}

// One rule under the whole row, magnifier included: KSubNav's own baseline would stop where
// its last tab does. The tab bar is pulled 1px down so its accent bar lies ON the rule, the
// way it does in a bare KSubNav.
.agents__tabs-row {
  display: flex;
  align-items: flex-end;
  gap: var(--k-sp-2);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

// 16px between tabs rather than KSubNav's 20: three labels, two counts and the magnifier have
// to share the column's 268px of content at its narrowest.
.agents__tabs {
  flex: 1 1 auto;
  min-width: 0;
  gap: var(--k-sp-4);
  margin-bottom: calc(-1 * var(--k-rule-thin));

  &::after {
    display: none;
  }
}

.agents__search-btn {
  flex: none;
  margin-bottom: 6px;
  --k-icon-size: var(--k-icon-sm);
}

.agents__search {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) 0;
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.agents__search-field {
  flex: 1 1 auto;
  min-width: 0;
}

// Wraps under the field in a narrow column rather than squeezing it: the board can be
// dragged down to 300px, where the two side by side leave no room to read either.
.agents__search-count {
  flex: none;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.agents__hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--k-muted);
}

.agents__empty {
  padding: 24px 2px;
  font-size: 13px;
  color: var(--k-muted);
}

// The row that points a project's scope at its workspace's tasks of several repositories: a
// link-coloured line of the board's own width, so it reads as a way out rather than as a card.
.agents__shared {
  display: block;
  width: 100%;
  margin: 0 0 var(--k-sp-3);
  padding: 0;
  border: none;
  background: transparent;
  text-align: left;
  font-size: var(--k-fs-xs);
  line-height: 1.5;
  color: var(--k-accent);
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

// «Карта агентів» — fills the board header beside «Нова задача»: the name on the left, the
// machine-wide active count on the right, pressed (accent frame) while the map is open. In a
// narrow board the name gives way (ellipsis) before the count or the split button do.
.agents__map-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-2);
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--k-sp-2) var(--k-sp-3);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: var(--k-surface);
  color: var(--k-text);
  font-size: var(--k-fs-sm);
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;

  &:hover {
    border-color: var(--k-line-strong);
    background: var(--k-surface2);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.agents__map-btn--on {
  border-color: var(--k-accent);
  background: var(--k-surface2);
}

.agents__map-btn-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agents__map-btn-count {
  flex: none;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

// The scope notice — why «Нова задача» cannot act. Muted like every other hint on this
// screen, because it reports a fact the operator may act on rather than a warning. The rule
// and the spacing live on the container so the cards below read as a separate list rather
// than as a continuation of the prose.
.agents__notes {
  margin: 0 0 var(--k-sp-3);
  padding-bottom: var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
}

.agents__note {
  margin: 0;
  font-size: var(--k-fs-xs);
  line-height: 1.5;
  color: var(--k-muted);
}

// Standalone, unlike the scope notices: it introduces the card list right below it and gets
// no spacing from .agents__notes, so it carries its own.
.agents__note--stranded {
  margin-bottom: var(--k-sp-2);
}

// Which project a run of cards belongs to; rendered only under a workspace scope. The
// padding goes on TOP so the label sits closer to the cards it introduces than to the ones
// above it — .agents__cards is a flex column with a uniform gap, which on its own would
// leave the label floating equidistant between two groups.
.agents__group-label {
  padding-top: var(--k-sp-2);
  font-size: var(--k-fs-xs);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-faint);
}

// The list's very first row — a `:first-child` rule cannot say this any more: each row sits
// in its own wrapper, where every label is a first child, and the leading one is a matter of
// the row model (BoardItem.lead) rather than of the DOM.
.agents__group-label--lead {
  padding-top: 0;
}

// ── Detail column ─────────────────────────────────────────────────────────
// No top padding, unlike the board next to it: the first thing in this column is a title
// bar with its own rule, and 16px of background above it read as slack in the bar rather
// than as a margin — the title and the ✕ then sit low in a 50px strip instead of centred
// in a 34px one. The bar is flush with the column's top edge and centres its own content.
.agents__detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

.agents__detail-blank {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--k-faint);
  font-size: var(--k-fs-sm);
}

// Worktree-gone empty-state for the git-backed Зміни pane: a retired session
// has no directory to read, so the pane invites reopening rather than surfacing the api's
// error. Centred in the pane, mirroring the page-level blank states (mgmt__blank et al.).
.agents__pane-blank {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--k-sp-2);
  padding: 24px 12px;
  text-align: center;
}

.agents__pane-blank-eyebrow {
  font-size: 11px;
  letter-spacing: 0.2em;
  color: var(--k-muted);
}

.agents__pane-blank-text {
  margin: 0;
  max-width: 44ch;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  line-height: 1.55;
  color: var(--k-faint);
}

// THE CHAT COLUMN'S GUTTER. This bar, the tabs under it, both other panes and every floor
// of KPanel below them (header, tools, log, status row, composer) inset their content by
// 12px on each side, and the trailing control sits 6px in — one left edge and one control
// column for the whole stack. They used to disagree by 2px, which is enough to see when
// five rules sit on top of each other in one narrow column.
.agents__detail-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 0 6px 0 12px;
  background: var(--k-bg);
  border-bottom: 2px solid var(--k-line-strong);
  flex: none;
}

// The bar's left half: for a branch, the parent it hangs off; then the status dot, the
// session's own name, and its branch tag.
.agents__detail-id {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
}

// The way back up to the agent this branch was forked off. A trailing «/» separates it from
// the session name, so the two read as one path.
.agents__detail-parent {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 1 auto;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--k-faint);
  font-size: 12px;
  cursor: pointer;

  &:hover { color: var(--k-accent); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }

  &::after {
    content: '/';
    margin-left: 5px;
    color: var(--k-faint);
  }
}

.agents__detail-parent-mark {
  flex: none;
  font-size: 13px;
  line-height: 1;
}

.agents__detail-parent-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// «Тестування триває» on a doer whose tester runs: opens the tester's session.
.agents__detail-tester {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-muted);
  font-size: 11px;
  cursor: pointer;

  &:hover { color: var(--k-accent); border-color: var(--k-accent); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

// The session's own name — the bar's title, so it carries the UI face at full text colour,
// not the muted mono the old path label wore.
// The name's own box while it is edited: same type, an accent underline for the field.
.agents__detail-rename {
  min-width: 0;
  flex: 0 1 auto;
  padding: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--k-accent);
  outline: none;
}
// Saved but not yet echoed back by the session row.
.agents__detail-name--pending { opacity: 0.6; }
.agents__detail-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

// The branch tag ellipsises before the name does: a branch name is recognisable from its
// head, and the name is the thing being labelled. `display: block` is what makes
// `text-overflow` bite on the tag's own text (its inline-flex would wrap it in an item).
.agents__detail-branch {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

// The bar's right half: the live status word, the primary session glyphs, the overflow menu,
// then the way out. `flex: none` so the cluster keeps its width and the name yields instead.
.agents__detail-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

// Harness · status — «omp · готово». The one place the session's runtime is named now that
// the embedded panel is `bare`.
.agents__detail-status {
  font-size: 11px;
  color: var(--k-muted);
  white-space: nowrap;
}

// A «Керманич»-only header control on a native session (🎤): KIconButton's own disabled look,
// kept on an aria-disabled button so its tooltip stays reachable.
.agents__blocked-btn.k-icon-btn {
  opacity: 0.45;
  cursor: default;

  &:hover {
    border-color: var(--k-line);
    color: var(--k-muted);
  }
}

// The house 28px glyph box (KIconButton's size), so this ✕ centres on the same column as the
// panel controls; borderless, because a title bar is not an actions cluster.
.agents__close {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--k-muted);
  font-size: 13px;
  cursor: pointer;

  &:hover { color: var(--k-text); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: -1px; }
}

// ── Overflow menu ──────────────────────────────────────────────────────────
.agents__menu {
  position: relative;
  display: flex;
  align-items: center;
}

.agents__menu-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 20;
  min-width: 224px;
  padding: var(--k-sp-1);
  display: flex;
  flex-direction: column;
  background: var(--k-grad-raise), var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  box-shadow: var(--k-sheen), var(--k-shadow-pop);
}

.agents__menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 9px;
  border: none;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;

  &:hover:not(:disabled):not(.agents__menu-item--blocked) { background: var(--k-surface2); }
  // The session is pending a result (or another action is out): the row stays, unpressable.
  // `--blocked`: «Керманич»-only on a native agent — the same look, focusable for its tooltip.
  &:disabled,
  &.agents__menu-item--blocked { opacity: 0.45; cursor: default; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: -1px; }
}

// The destructive rows carry the accent, and take a faint accent wash on hover.
.agents__menu-item--danger {
  color: var(--k-accent);

  &:hover { background: var(--k-accent-weak, var(--k-surface2)); }
}

.agents__menu-mark {
  flex: none;
  width: 16px;
  text-align: center;
  font-size: var(--k-icon-sm);
  line-height: 1;
  color: var(--k-muted);
}

.agents__menu-item--danger .agents__menu-mark { color: inherit; }

.agents__menu-label { flex: 1; }

.agents__menu-kbd { flex: none; }

.agents__menu-sep {
  height: 1px;
  margin: var(--k-sp-1) 6px;
  background: var(--k-line);
}

.agents__panel {
  flex: 1;
  min-height: 0;
}

// In the unified session card the panel is not its own box — the outer card owns the
// border, so the transcript flows flat on the card surface instead of a box-in-a-box.
.agents__tabpane .agents__panel {
  border: none;
  border-radius: 0;
  background: transparent;
}

// The virtualised list: a plain block, NOT a flex column with a gap. The gap moves onto each
// row (.agents__vrow) so that the height useVirtualList measures CONTAINS it — a flex gap
// lives between children instead, and the spacers would then be short by one gap per page,
// which reads as a scrollbar drifting as the column is scrolled.
// `--k-fork-gap` is the gap a fork's elbow crosses up to its parent (KSessionCard) — here the
// .agents__vrow padding, so the spine meets the card above instead of stopping short of it.
.agents__cards {
  display: block;
  --k-fork-gap: var(--k-sp-3);
}

// One virtualised row: a card, a group label or the stranded note, plus the vertical gap
// below it as PADDING for the reason above.
.agents__vrow {
  padding-bottom: var(--k-sp-3);
}

// ── Detail tabs + panes ────────────────────────────────────────────────────
.agents__detail-tabs {
  flex: none;
  padding: 0 12px;
}

// The log's density switch, moved off the old panel toolbar onto the tab row's right edge.
.agents__log-ctl {
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  cursor: pointer;
  transition: color 0.12s;

  &:hover { color: var(--k-text); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

.agents__tabpane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

// The Лог's own content (KPanel or the native TUI) sits in this column whether or not the
// browser is beside it, so the split adds a sibling instead of reshaping the log.
.agents__log-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

// «Поруч із логом»: log | seam | browser. The browser keeps its dragged width; the log takes
// the rest (the seam's max keeps it at MIN_SPLIT_LOG or more).
.agents__tabpane--split {
  flex-direction: row;
}

.agents__split-browser {
  flex: none;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

// A native session's TUI fills the Лог pane; KTerminalView sizes itself to 100% of it.
.agents__native-term {
  flex: 1;
  min-height: 0;
}

.agents__changes,
.agents__session,
.agents__docs {
  overflow-y: auto;
  gap: 14px;
  padding: 16px 12px;
}

.agents__changes-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--k-muted);
}
.agents__changes-branch { color: var(--k-text); }
.agents__changes-dirty { color: var(--k-accent); }
// A cross-repo session's repository name over its section; every one after the first is set
// apart from the file list above it.
.agents__changes-repo {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
  font-weight: 600;

  &:not(:first-child) {
    padding-top: 14px;
    border-top: 1px solid var(--k-line);
  }
}

.agents__conflict {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--k-accent);
}
.agents__conflict-head { list-style: none; margin-left: -18px; }

.agents__file-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
}
.agents__file-item {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--k-line);
}
// A row is the control that opens the file's diff, so it is a button — focus and Enter
// come with it — stripped back to the plain list row it looks like.
.agents__file-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 5px 0;
  border: none;
  background: transparent;
  font-size: 12px;
  text-align: left;
  cursor: pointer;

  &:hover .agents__file-path { color: var(--k-accent); }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: -1px;
  }
}
.agents__file-row--open .agents__file-path { color: var(--k-accent); }
// A finished session's document row has nothing to open: same row, no pointer, no hover cue.
.agents__file-row--static {
  cursor: default;

  &:hover .agents__file-path { color: var(--k-text); }
}
.agents__file-diff { margin: 0 0 8px; }
.agents__file-path {
  color: var(--k-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agents__file-stat {
  flex: none;
  display: inline-flex;
  gap: 8px;
}
.agents__diff-add { color: var(--k-diff-add); }
.agents__diff-del { color: var(--k-diff-del); }

// ── Документація tab: read list (transcript) + changed-docs list (shares the changes pane).
.agents__docs-group { display: flex; flex-direction: column; gap: 8px; }
.agents__docs-title {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}
.agents__docs-read { margin: 0; padding: 0; list-style: none; }
// The layout badge (специфікація/план/схема/хендоф) sits right before the +/− stat: the row is
// space-between, so the auto margin keeps it off the middle of a short path.
.agents__docs-kind { flex: none; margin-left: auto; }
// «Написати запит на API» / «Написати хендоф» above the lists.
.agents__docs-actions { display: flex; flex-wrap: wrap; gap: 8px; }
// A changed document's row and its «Задача →» side by side; the row keeps the width.
.agents__docs-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.agents__docs-row .agents__file-row { flex: 1; min-width: 0; }
.agents__docs-handover {
  flex: none;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--k-accent);
  font-size: 12px;
  cursor: pointer;

  &:hover { text-decoration: underline; }
}
// «Скопіювати шлях»: a bare muted mark beside every path, so the row keeps its height and the
// accent stays on «Задача →».
.agents__docs-copy {
  flex: none;
  display: flex;
  padding: 2px;
  border: none;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: var(--k-muted);
  --k-icon-size: var(--k-icon-sm);
  cursor: pointer;

  &:hover { color: var(--k-text); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 1px; }
}
.agents__docs-read-item {
  padding: 6px 0;
  border-bottom: 1px solid var(--k-line);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.agents__docs-read-path {
  flex: 1;
  min-width: 0;
  color: var(--k-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// ── QA tab: checklist off the linked card ──────────────────────────────────
.agents__qa-head { display: flex; align-items: baseline; gap: 8px; }
.agents__qa-head .agents__docs-title { white-space: nowrap; }
.agents__qa-count { font-size: 11.5px; color: var(--k-muted); }
.agents__qa-run { margin-left: auto; }
.agents__qa-list { margin: 8px 0 0; padding: 0; list-style: none; display: grid; gap: 8px; }

// ── Task brief (full description + creation images) ────────────────────────
.agents__task {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agents__task-title {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
  font-weight: 600;
}
.agents__task-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--k-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.agents__task-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--k-muted);
}
.agents__task-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.agents__task-img {
  display: block;
  max-width: 220px;
  max-height: 220px;
  border-radius: 4px;
  border: 1px solid var(--k-line);
}
// ── Session metadata + actions ─────────────────────────────────────────────
.agents__meta {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agents__meta-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.agents__meta-label {
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}
.agents__meta-value {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--k-text);
  text-align: right;
  overflow-wrap: anywhere;
}
// A cross-repo session's PRs: one line per repository — its name, the link and GitHub's word.
.agents__pulls {
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.agents__pull-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
}
.agents__pull {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.agents__pull-repo { color: var(--k-muted); }
// The one value nobody reads and everybody copies: one click takes the whole uuid, so a
// 36-character drag across a wrapped line can't end up short.
.agents__meta-value--id {
  user-select: all;
}
// The provider session id is a click-to-copy target: it reads as the plain mono value the row
// beside it wears (no button chrome), and only the pointer + a hover underline mark it as live.
.agents__meta-copy {
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  text-align: right;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.agents__meta-copy:hover {
  text-decoration: underline;
}
// The `WORKTREE` row's setup run: the copy target's plain look, with the stage's tone.
.agents__setup {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.agents__setup--done { color: var(--k-success); }
.agents__setup--failed { color: var(--k-danger); }
.agents__setup--running { color: var(--k-accent); }
// Under the `WORKTREE` row: the agent installed dependencies itself — a warning, right-aligned
// with the row's value, the command in bold.
.agents__self-install {
  margin-top: -4px;
  font-size: 11.5px;
  color: var(--k-warning);
  text-align: right;
  overflow-wrap: anywhere;
}
// The PR link (the «PR» row and the merged-PR popup): opens in the OS browser, and like
// the copy target it reads as plain text with a hover underline.
.agents__meta-link {
  color: inherit;
  text-decoration: none;
}
.agents__meta-link:hover {
  text-decoration: underline;
}
// No wrapping: the bar is 34px and a second row of glyphs would grow it. At most five fit
// beside an ellipsised name at the detail pane's min width.
.agents__actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
}

.agents__log-empty {
  font-size: 12px;
  color: var(--k-muted);
}

// ── Launcher form ─────────────────────────────────────────────────────────
.agents__form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.agents__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: var(--k-font-ui);
}

.agents__field-label {
  text-align: left;
  font-size: 13px;
  color: var(--k-text);
}

.agents__textarea {
  font-family: var(--k-font-mono);
  font-size: 13px;
  line-height: 1.5;
  color: var(--k-text);
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  padding: 9px 11px;
  border-radius: var(--k-r);
  outline: none;
  resize: vertical;
  transition: border-color 0.12s, box-shadow 0.12s;

  &::placeholder {
    color: var(--k-muted);
  }

  &:focus {
    border-color: var(--k-accent);
    box-shadow: inset 0 0 0 1px var(--k-accent);
  }
}

.agents__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}

.agents__file {
  display: none;
}

// ── New-task launcher (two-column) ────────────────────────────────────────
.agents-launcher__headmeta {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
}
.agents-launcher__spacer {
  flex: 1;
}
// The workspace name — the single context label in this head, centred by the two flex
// spacers between the «Нова задача» title and «Esc — закрити». Accented and heavy so the
// shared board a task lands on is the line the eye catches.
.agents-launcher__ws {
  font-family: var(--k-font-ui);
  font-size: 13.5px;
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--k-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agents-launcher__esc {
  font-size: 11.5px;
  color: var(--k-muted);
}

.agents-launcher {
  display: grid;
  grid-template-columns: 1fr 320px;
}
// Tight gutters: both columns stack a growing set of blocks, and every pixel here decides
// whether the form fits a laptop window without scrolling its body.
.agents-launcher__main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 24px;
  border-right: 1px solid var(--k-line);
}
.agents-launcher__side {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 16px;
  padding: 18px 24px;
  background: var(--k-surface);
}

// The flush body supplies no padding of its own, so this strip carries the launcher's own
// gutter and a rule that separates it from the two columns above.
.agents-launcher__publish {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--k-sp-3);
  padding: 16px 24px;
  border-top: 1px solid var(--k-line);
  background: var(--k-surface);
}
// The prose states the situation and the controls answer it, so each explanation takes a
// row of its own instead of squeezing the select and the button off the end.
.agents-launcher__publish > p {
  flex: 1 0 100%;
}

.agents-launcher__label {
  font-family: var(--k-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-muted);
  margin-bottom: 8px;
}
.agents-launcher__label--strong {
  color: var(--k-text);
}
.agents-launcher__label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 8px;
}
.agents-launcher__label-row .agents-launcher__label {
  margin-bottom: 0;
}
.agents-launcher__hint-inline {
  font-size: 11px;
  color: var(--k-muted);
}

.agents-launcher__task {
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
.agents-launcher__task::placeholder {
  color: var(--k-muted);
}
// The anchor the Хелпери panel hangs from.
.agents-launcher__task-wrap {
  position: relative;
}
.agents-launcher__dictate {
  margin-top: 6px;
}

.agents-launcher__attach {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.agents-launcher__attach-btn {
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
.agents-launcher__attach-btn:hover:not(:disabled):not(.agents-launcher__attach-btn--blocked) {
  border-color: var(--k-accent);
  color: var(--k-text);
}
// «@ Файл» without a local checkout to read: shown, so the feature is findable, but inert.
// `--blocked`: a «Керманич»-only control in a native «Режим» — the same look, but focusable
// (aria-disabled), so its tooltip still shows.
.agents-launcher__attach-btn:disabled,
.agents-launcher__attach-btn--blocked {
  opacity: 0.5;
  cursor: default;
}
.agents-launcher__attach-note {
  font-size: 11.5px;
  color: var(--k-muted);
}

.agents-launcher__name {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
// The launch pair («Модель» / «Рівень роздумів»). A rule off the name field above, then two
// selects side by side: the growing option set stays one row tall instead of two stacked
// blocks that pushed the modal past the viewport.
.agents-launcher__run {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
// Native «Режим»: the selects are disabled and take no pointer events, so hover and click land
// on the block, which carries the reason.
.agents-launcher__run--blocked .k-select {
  pointer-events: none;
}
.agents-launcher__run--blocked:focus-visible {
  outline: 1px solid var(--k-accent);
  outline-offset: 2px;
}
.agents-launcher__duo {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.agents-launcher__name-input {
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
.agents-launcher__name-input::placeholder {
  color: var(--k-muted);
}
.agents-launcher__name-input:focus {
  border-color: var(--k-accent);
}
.agents-launcher__hint {
  margin-top: 7px;
  font-family: var(--k-font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--k-muted);
}
.agents-launcher__hint--error {
  color: var(--k-danger);
}

.agents-launcher__branch {
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 10px 12px;
  font-family: var(--k-font-mono);
  font-weight: 500;
  font-size: 13px;
  color: var(--k-text);
  word-break: break-all;
}
// The editable box: a text input with the box's frame and focus ring.
.agents-launcher__branch--edit {
  display: flex;
  align-items: baseline;
  cursor: text;
  word-break: normal;
}
.agents-launcher__branch--edit:focus-within {
  border-color: var(--k-accent);
}
// «Гілка»: the prefix chip (KSelect `inline`), a slash, then the slug input — the branch name
// in the order it lands. The chip is taller than a line of text, so the box trades vertical
// padding for it and stays the height of «Оцінка, год» below; the chip sits close to the left
// edge, an inset token rather than a second column.
.agents-launcher__branch--prefixed {
  align-items: center;
  padding: 8px 12px 8px 8px;
}
.agents-launcher__branch-slash {
  flex: none;
  padding: 0 5px 0 6px;
  color: var(--k-muted);
}
.agents-launcher__branch-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 0;
  outline: none;
  color: inherit;
  font: inherit;
}
.agents-launcher__branch-input::placeholder {
  color: var(--k-muted);
  font-weight: 400;
}

.agents-launcher__seg {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  background: var(--k-line-strong);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  overflow: hidden;
}
/* Labels of uneven length (`Керманич` beside `omp`): each button starts at its own width, so
   the long one is not cut to a quarter of the row, and a row that runs out of room wraps
   rather than truncating a label. */
.agents-launcher__seg--fit .agents-launcher__seg-btn {
  flex: 1 0 auto;
}
.agents-launcher__seg-btn {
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
.agents-launcher__seg-btn:hover:not(.agents-launcher__seg-btn--blocked) {
  color: var(--k-text);
}
// A native mode for a design card: shown with its reason (aria-disabled), not pickable.
.agents-launcher__seg-btn--blocked {
  opacity: 0.5;
  cursor: default;
}
.agents-launcher__seg-btn--active {
  background: var(--k-accent);
  color: var(--k-on-accent);
}

.agents-launcher__block {
  border-top: 1px solid var(--k-line);
  padding-top: 16px;
}
.agents-launcher__block--stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.agents-launcher__check-desc {
  margin: 3px 0 0;
  padding-left: 24px;
  font-family: var(--k-font-ui);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--k-muted);
}
.agents-launcher__from {
  display: flex;
  align-items: center;
  gap: 10px;
}
.agents-launcher__from-label {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--k-muted);
}
.agents-launcher__from :deep(.k-select) {
  flex: 1;
  min-width: 0;
}
.agents-launcher__from :deep(.k-select__input) {
  background: var(--k-bg);
  font-size: 12.5px;
  padding: 8px 10px;
  width: 100%;
  min-width: 0;
}

.agents-launcher__foot {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
}
.agents-launcher__foot-hint {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
// Spacing only. The chip's size and colour are KKbd's business — this row used to set an
// 11px font-size and `opacity: .7` on top of each other, and the two reductions compounded
// into a shortcut nobody could read on the accent fill.
.agents-launcher__kbd {
  margin-left: var(--k-sp-2);
}
</style>
