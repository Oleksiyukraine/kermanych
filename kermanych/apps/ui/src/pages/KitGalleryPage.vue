<template>
  <main class="kit">
    <header class="kit__masthead">
      <div class="kit__eyebrow mono">{{ t('kit.gallery.eyebrow') }}</div>
      <h1 class="kit__title">UI-kit</h1>
      <p class="kit__lede">
        Two themes on one token set. Single vermilion accent, rounded cards, mono for machine text.
      </p>
    </header>

    <!-- 00 — foundations (design system) -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.basics') }}</div>
      <div class="kit__swatches">
        <div v-for="c in swatches" :key="c.var" class="kit__swatch">
          <span class="kit__chip" :style="{ background: `var(${c.var})` }"></span>
          <span class="kit__swatch-name mono">{{ c.var }}</span>
        </div>
      </div>
      <div class="kit__typescale">
        <div v-for="t in typeScale" :key="t.var" class="kit__type" :style="{ fontSize: `var(${t.var})` }">
          {{ t.label }} <span class="mono kit__type-tag">{{ t.var }}</span>
        </div>
      </div>
      <div class="kit__radii">
        <div v-for="r in radii" :key="r.var" class="kit__radius" :style="{ borderRadius: `var(${r.var})` }">
          <span class="mono">{{ r.var }}</span>
        </div>
      </div>
    </section>

    <!-- 03 — agent statuses -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.statuses') }}</div>
      <div class="kit__row">
        <div v-for="s in statusSamples" :key="s.status" class="kit__status">
          <KStatusDot :status="s.status" />
          <span class="kit__status-name">{{ s.name }}</span>
          <KTag>{{ s.status }}</KTag>
        </div>
      </div>
      <!-- The project marks beside the dots: one colour per state in both. -->
      <KAttentionLegend class="kit__legend" />
    </section>

    <!-- 04 — buttons -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.buttons') }}</div>
      <div class="kit__row">
        <KBtn variant="primary">{{ t('kit.gallery.btn.newAgent') }}</KBtn>
        <KBtn variant="secondary">{{ t('kit.gallery.btn.changePath') }}</KBtn>
        <KBtn variant="ghost">{{ t('kit.gallery.btn.restore') }}</KBtn>
        <KBtn variant="secondary" disabled>{{ t('kit.gallery.btn.apply') }}</KBtn>
        <KBtn variant="primary" loading>{{ t('kit.gallery.btn.apply') }}</KBtn>
        <KBtn variant="icon">⊞</KBtn>
      </div>
      <div class="kit__caption mono">
        primary · secondary · ghost · disabled · loading · icon
      </div>
      <!-- AI — KAiMark before the label of a button that hands the work to an agent (a session
           starts and does it), in the button's own ink. -->
      <div class="kit__row" style="margin-top: var(--k-sp-3)">
        <KBtn variant="primary"><KAiMark />{{ t('kit.gallery.btn.configure') }}</KBtn>
        <KBtn variant="secondary"><KAiMark />{{ t('kit.gallery.btn.configure') }}</KBtn>
        <KBtn variant="ghost"><KAiMark />{{ t('kit.gallery.btn.configure') }}</KBtn>
        <KBtn variant="primary" loading><KAiMark />{{ t('kit.gallery.btn.configure') }}</KBtn>
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.aiMark') }}</div>
      <!-- SPLIT — the default action on the main half, the alternatives under ▾, each with a
           caption (the «Нова задача» button on «Агенти»). -->
      <div class="kit__row" style="margin-top: var(--k-sp-3)">
        <KSplitButton :label="t('agents.board.newTask')" :menu-label="t('agents.board.newTaskMenu')" :items="splitItems" />
        <KSplitButton :label="t('agents.board.newTask')" :menu-label="t('agents.board.newTaskMenu')" :items="splitItems" disabled />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.splitButton') }}</div>
    </section>

    <!-- 04 — action icon buttons (dense, for icon clusters) -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.actionButtons') }}</div>
      <div class="kit__row">
        <KIconButton :title="t('kit.gallery.iconTip.run')">▶</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.edit')">✎</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.fork')">⑂</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.merge')">⤴</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.reviewer')">⚖</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.finish')">✓</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.archive')">⤓</KIconButton>
        <KIconButton :title="t('kit.gallery.iconTip.delete')">✕</KIconButton>
        <KIconButton active :title="t('kit.gallery.iconTip.previewActive')">◼</KIconButton>
        <KFullscreenButton :on="galleryFullscreen" @click="galleryFullscreen = !galleryFullscreen" />
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.actionButtons') }}
      </div>
    </section>

    <!-- 04b — keyboard shortcut chips. Shown ON the primary fill and on the panel, because
         the two tones are the whole of KKbd's API and the on-accent case is the one that
         regressed: sized off the type scale it vanished into the accent. -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.kbd') }}</div>
      <div class="kit__row">
        <KBtn variant="primary">{{ t('kit.gallery.kbd.launch') }}<KKbd class="kit__kbd">⌘⏎</KKbd></KBtn>
        <span class="mono">{{ t('kit.gallery.kbd.save') }} <KKbd tone="muted">⌘S</KKbd></span>
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.kbd') }}
      </div>
    </section>

    <!-- 04 — tags & metadata -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.tags') }}</div>
      <div class="kit__row">
        <KTag>⑂ main</KTag>
        <KTag>opus-5</KTag>
        <KTag>142k</KTag>
        <KTag plain>{{ t('kit.gallery.tag.done') }}</KTag>
        <KTag plain>{{ t('kit.gallery.tag.waiting') }}</KTag>
      </div>
    </section>

    <!-- 04 — toggles -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.toggles') }}</div>
      <div class="kit__row">
        <KToggle v-model="harness" :options="['OMP', 'zsh']" />
        <KToggle v-model="view" :options="[t('kit.gallery.toggle.workspace'), t('kit.gallery.toggle.history')]" />
      </div>
      <div class="kit__caption mono">harness={{ harness }} · view={{ view }}</div>
    </section>

    <!-- 04 — fields -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.fields') }}</div>
      <div class="kit__row kit__row--fields">
        <KField v-model="branch" :label="t('kit.gallery.field.branch')" placeholder="feat/auth" />
        <KField v-model="focused" :label="t('kit.gallery.field.focused')" placeholder="click to focus" />
      </div>
      <div class="kit__row kit__row--fields">
        <KSelect v-model="galleryBranch" :label="t('kit.gallery.field.branchRows')" :options="galleryBranches" />
        <KSelect
          v-model="galleryWorkspace"
          :label="t('kit.gallery.field.workspacePairs')"
          :options="galleryWorkspaceOptions"
          :placeholder="t('kit.gallery.field.allWorkspaces')"
        />
      </div>
      <div class="kit__row kit__row--fields">
        <KSelect
          v-model="galleryModel"
          :label="t('kit.gallery.field.modelSearch')"
          :options="galleryModelOptions"
          :placeholder="t('kit.gallery.field.default')"
          searchable
        />
      </div>
      <div class="kit__row kit__row--fields">
        <KDateField v-model="galleryDate" :label="t('kit.gallery.field.dateCustom')" />
        <KDateField v-model="galleryDate" :label="t('kit.gallery.field.dateLocked')" disabled />
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.fields', { branch, branchSel: galleryBranch, wsSel: galleryWorkspace || '—', modelSel: galleryModel || '—', date: galleryDate || '—' }) }}
      </div>
    </section>

    <!-- 05 — agent panels -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.panel') }}</div>
      <div class="kit__panels">
        <KPanel
          :session="runningSession"
          @send="onSend"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
          @effort="onPanelEffort"
        >
          <KLogBlock v-for="(e, i) in panelLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="waitingSession"
          @send="onSend"
          @answer="onAnswer"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="questionnaireSession"
          @send="onSend"
          @answer="onAnswer"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="questionnaireOneSession"
          @send="onSend"
          @answer="onAnswer"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="humanStepSession"
          @send="onSend"
          @answer="onAnswer"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="stalledSession"
          @send="onSend"
          @restart="onRestart"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel :session="undeliveredSession" @send="onSend" @expand-all="onGalleryExpandAll">
          <KRequestBlock :block="undeliveredBlock" session-id="kit-demo" :open="true" :expand-all="galleryExpandAll" />
        </KPanel>
        <KPanel
          :session="stoppedSession"
          :continuable="true"
          @send="onSend"
          @continue="onContinue"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.lastAction', { action: lastAction || '—' }) }}</div>
      <!-- «Анкета рішень» wide enough to stand its list beside the open question -->
      <div class="kit__panels kit__panels--wide">
        <KPanel
          :session="questionnaireWideSession"
          @send="onSend"
          @answer="onAnswer"
          @stop="onStop"
          @expand-all="onGalleryExpandAll"
        >
          <KLogBlock v-for="(e, i) in waitingLog" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        </KPanel>
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.questionnaire') }}</div>
    </section>

    <!-- 06 — log blocks -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.logBlocks') }}</div>
      <div class="kit__logblocks">
        <KLogBlock v-for="(e, i) in logSamples" :key="i" :entry="e" session-id="kit-demo" :expand-all="galleryExpandAll" />
        <KRequestBlock :block="instructionBlock" session-id="kit-demo" :open="true" :expand-all="galleryExpandAll" />
        <!-- omp's «Tool commands» burst, as KRequestBlock renders it once buildChatBlocks coalesced it -->
        <KToolCommandsRow :notices="toolCommandNotices" :expand-all="galleryExpandAll" class="kit__tool-commands" />
      </div>
    </section>

    <!-- 07 — window chrome: rail & status bar -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.rail') }}</div>
      <div class="kit__rail">
        <KRailItem
          v-for="r in railProjects"
          :key="r.project.id"
          :project="r.project"
          :active="r.active"
          :attention="r.attention"
          :mcp="r.mcp"
        />
        <KUserButton label="oleksii-motornyi" :title="t('kit.gallery.userTitle')" />
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.rail') }}
      </div>
      <div class="kit__ws-tree">
        <template v-for="w in galleryWorkspaces" :key="w.id">
          <KWorkspaceRow
            :workspace="w"
            :active="w.id === wsActive"
            :expanded="wsExpanded.includes(w.id)"
            :attention="sumAttention(railProjects.filter((p) => p.workspaceId === w.id).map((p) => p.attention))"
            :drop-target="w.id === wsDropTarget"
            :menu-open="galleryMenu?.rowId === w.id"
            @select="onWsSelect(w.id)"
            @toggle="onWsToggle(w.id)"
            @menu="openGalleryMenu(w.id, w.name, $event, workspaceMenu(t))"
            @dragover.prevent="wsDropTarget = w.id"
            @dragleave="wsDropTarget = wsDropTarget === w.id ? '' : wsDropTarget"
            @drop.prevent="onWsDrop(w.id)"
          />
          <KRailItem
            v-for="r in railProjects.filter((p) => p.workspaceId === w.id)"
            v-show="wsExpanded.includes(w.id)"
            :key="r.project.id"
            :project="r.project"
            :active="r.project.id === wsDragged"
            :attention="r.attention"
            :minion="!!r.minion"
            minion-link
            :mcp="r.mcp"
            mcp-link
            proposal-link
            indent
            draggable
            menu
            :menu-open="galleryMenu?.rowId === r.project.id"
            @minion="lastAction = `minion: ${r.project.id}`"
            @open-mcp="lastAction = `mcp: ${r.project.id}`"
            @proposals="lastAction = `proposals: ${r.project.id}`"
            @menu="openGalleryMenu(r.project.id, r.project.name, $event, galleryProjectMenu(r.project))"
            @dragstart="wsDragged = $event"
            @dragend="wsDragged = ''"
          />
        </template>
      </div>
      <KRowMenu
        :open="!!galleryMenu"
        :entries="galleryMenu?.entries ?? []"
        :anchor="galleryMenu?.request.anchor"
        :opener="galleryMenu?.request.opener"
        :label="galleryMenu?.label ?? ''"
        @select="onGalleryMenuSelect"
        @close="closeGalleryMenu"
      />
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.wsTree', { action: lastAction || '—' }) }}
      </div>
      <div class="kit__statusbar-wrap">
        <KStatusBar
          :counts="{ running: 1, waiting: 1, done: 2 }"
          model="opus-5"
          :tokens="142000"
          :cost="3.18"
        />
      </div>
    </section>

    <!-- 08 — dialog -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.dialog') }}</div>
      <div class="kit__row">
        <KBtn variant="primary" @click="modalOpen = true">{{ t('kit.gallery.btn.openModal') }}</KBtn>
      </div>
      <KModal v-model="modalOpen" :title="t('kit.gallery.modal.title')">
        <template #head-meta>
          <KTag>⌘N</KTag>
        </template>
        <KField v-model="branch" :label="t('kit.gallery.field.branch')" placeholder="feat/auth" />
        <p class="kit__modal-copy">
          {{ t('kit.gallery.modal.copy') }}
        </p>
        <template #controls>
          <KBtn variant="ghost" @click="modalOpen = false">{{ t('kit.gallery.btn.cancel') }}</KBtn>
          <KBtn variant="primary" @click="modalOpen = false">{{ t('kit.gallery.btn.launch') }}</KBtn>
        </template>
      </KModal>
    </section>

    <!-- 08 — the task form's question when two people changed the same fields of a card -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.taskConflict') }}</div>
      <div class="kit__row">
        <KBtn @click="conflictOpen = true">{{ t('kit.gallery.btn.openConflict') }}</KBtn>
      </div>
      <TaskConflictDialog :conflicts="conflictOpen ? conflictRows : undefined" @keep="conflictOpen = false" @cancel="conflictOpen = false" />
    </section>

    <!-- 09 — data table -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.table') }}</div>
      <KTable
        class="kit__table"
        :columns="agentColumns"
        :rows="tableSessions"
        :row-key="(s) => s.id"
        :selected-key="tableSelected"
        :row-class="(s) => (s.status === 'thinking' || s.status === 'tool' ? 'kit__row--running' : undefined)"
        clickable
        @row-click="tableSelected = $event.id"
      >
        <template #cell-status="{ row }">
          <span class="kit__cell-status">
            <KStatusDot :status="row.status" />
            <span class="mono">{{ row.status }}</span>
          </span>
        </template>
        <template #cell-name="{ row }">
          <strong>{{ row.name }}</strong>
        </template>
        <template #cell-branch="{ row }">
          <KTag>⑂ {{ row.branch }}</KTag>
        </template>
        <template #cell-ctx="{ row }">
          {{ row.contextPercent != null ? row.contextPercent + '%' : '—' }}
        </template>
        <template #cell-activity="{ row }">
          <span class="mono">{{ row.currentTool ?? '—' }}</span>
        </template>
        <template #cell-actions="{ row }">
          <div class="kit__cell-actions">
            <KIconButton :title="t('kit.gallery.iconTip.preview')" @click.stop="onTableAction(row.id + ':preview')">▶</KIconButton>
            <KIconButton :title="t('kit.gallery.iconTip.finish')" @click.stop="onTableAction(row.id + ':finish')">✓</KIconButton>
            <KIconButton :title="t('kit.gallery.iconTip.archive')" @click.stop="onTableAction(row.id + ':archive')">⤓</KIconButton>
          </div>
        </template>
      </KTable>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.table', { selected: tableSelected, action: lastTableAction || '—' }) }}</div>
    </section>

    <!-- v3 navigation + tabs -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.navV3') }}</div>
      <div class="kit__row"><KTopNav v-model="topNav" :options="topNavOptions" /></div>
      <div class="kit__row" style="margin-top: var(--k-sp-3)"><KTabs v-model="detailTab" :tabs="detailTabs" /></div>
      <div class="kit__row" style="margin-top: var(--k-sp-3)">
        <KSubNav v-model="subNav" :items="subNavItems" :aria-label="t('kit.gallery.subNavAria')" />
      </div>
      <!-- No `icon` here: the leading mark is a MINIFIED-rail affordance, and the layout
           hides it whenever the labels are on screen. Passing one would document a
           combination the app never renders. -->
      <div class="kit__sidebar">
        <KNavItem :label="t('kit.gallery.nav.agents')" :count="3" :active="navActive === 'agents'" @click="navActive = 'agents'" />
        <KNavItem :label="t('kit.gallery.nav.completed')" :count="12" :active="navActive === 'completed'" @click="navActive = 'completed'" />
        <KNavItem :label="t('kit.gallery.nav.tasks')" :count="5" :active="navActive === 'tasks'" @click="navActive = 'tasks'" />
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.navRow') }}
      </div>
      <div class="kit__sidebar">
        <KNavItem
          label="Skills"
          :hint="t('kit.gallery.skillsHint')"
          :active="navStacked === 'skills'"
          @click="navStacked = 'skills'"
        />
        <KNavItem
          label="Integrations"
          hint="Linear, Jira, Plane, Slack"
          :active="navStacked === 'integrations'"
          @click="navStacked = 'integrations'"
        />
      </div>
    </section>

    <!-- session cards -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.sessionCards') }}</div>
      <div class="kit__cards">
        <KSessionCard
          v-for="(c, i) in sessionCards" :key="c.branch"
          :branch="c.branch" :time="c.time"
          :status="c.status" :status-line="c.statusLine" :selected="i === 0"
          :model="c.model" :usage="c.usage" :harness="c.harness"
        />
      </div>

      <!-- A FORK — a discussion/review branch of the card above it. It has to read as that
           agent's child rather than one more agent that happens to sit there, so it is
           indented and tied back by an elbow; the last fork ends the spine, the ones before
           it carry it on. The container leaves the gap the spine is drawn to cross. -->
      <div class="kit__cards kit__group">
        <KSessionCard
          branch="feature/dark-theme" :time="t('kit.gallery.sessionCard.waitTime')" status="waiting_input"
          :status-line="t('kit.gallery.sessionCard.s2Status')" model="opus-5"
          :usage="{ input: 9800, output: 4100, cacheRead: 480000, cacheWrite: 27000, cost: 1.41 }"
        />
        <KSessionCard
          :depth="1" branch="" :title="t('kit.gallery.sessionCard.forkTitle')" :time="t('kit.gallery.sessionCard.forkTime')" status="thinking"
          :status-line="t('kit.gallery.sessionCard.forkStatus')" model="haiku"
          :usage="{ input: 410, output: 180, cacheRead: 6200, cacheWrite: 0, cost: 0.004 }"
        />
        <KSessionCard
          :depth="1" branch="" :title="t('kit.gallery.sessionCard.reviewTitle')" :time="t('kit.gallery.sessionCard.reviewTime')" status="done"
          :status-line="t('kit.gallery.sessionCard.reviewStatus')" model="opus-5" selected
          :usage="{ input: 7400, output: 2900, cacheRead: 132000, cacheWrite: 9600, cost: 0.88 }"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionFork') }}</div>

      <!-- REMOVABLE — a backlog task, whose card click opens its editor and so cannot also
           be the way out. The ✕ appears under the cursor; its width is reserved in the top
           row, which is why the time sits a notch left of the cards above. -->
      <div class="kit__cards">
        <KSessionCard
          removable branch="" :title="t('kit.gallery.sessionCard.removeTitle')" :time="t('kit.gallery.sessionCard.removeTime')" status="backlog"
          :status-line="t('kit.gallery.sessionCard.removeStatus')" model="opus-5"
          :remove-title="t('kit.gallery.sessionCard.removeTip')"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionRemove') }}</div>

      <!-- SEVERAL REPOSITORIES — a task that works in more than one names them under its branch
           (docs/specs/2026-12-05-multi-repo-tasks.md, decision 4). -->
      <div class="kit__cards">
        <KSessionCard
          branch="feature/order-status" repos="shop-api · shop-web" :time="t('kit.gallery.sessionCard.s1Time')" status="tool"
          :status-line="t('kit.gallery.sessionCard.s1Status')" model="opus-5"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionRepos') }}</div>

      <!-- FINDINGS — the agent reported problems outside its task; ⚑ counts the open ones,
           waiting for the operator to file or dismiss them. -->
      <div class="kit__cards">
        <KSessionCard
          branch="chore/pnpm-10" :title="t('kit.gallery.sessionCard.findingsTitle')" :time="t('kit.gallery.sessionCard.findingsTime')"
          status="thinking" :status-line="t('kit.gallery.sessionCard.findingsStatus')" model="opus-5" harness="managed" :findings="3"
          :usage="{ input: 6100, output: 2400, cacheRead: 96000, cacheWrite: 8100, cost: 0.42 }"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionFindings') }}</div>

      <!-- DELEGATIONS — the agent proposed tasks; the row stays until the operator decides on them. -->
      <div class="kit__cards">
        <KSessionCard
          branch="chore/pnpm-10" :title="t('kit.gallery.sessionCard.findingsTitle')" :time="t('kit.gallery.sessionCard.findingsTime')"
          status="done" :status-line="t('kit.gallery.sessionCard.s3Status')" model="opus-5" harness="managed" :delegations="2"
          @delegations="lastAction = 'delegations'"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionDelegations') }}</div>

      <!-- DEEP ANALYSIS — a «Глибокий аналіз» task: the mark sits in the accounting line, right
           after the harness, so it never clips. -->
      <div class="kit__cards">
        <KSessionCard
          branch="feature/rebuild-billing" :title="t('kit.gallery.sessionCard.deepTitle')" :time="t('kit.gallery.sessionCard.deepTime')"
          status="waiting_input" :status-line="t('kit.gallery.sessionCard.deepStatus')" model="opus-5" harness="managed" deep-analysis
          :usage="{ input: 5200, output: 1900, cacheRead: 88000, cacheWrite: 7400, cost: 0.31 }"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionDeep') }}</div>

      <!-- «ПОСІПАКА» — a session the minion runs (KMinionMark), one whose run stopped on a
           choice for the operator (KDecisionMark, the reason in its tooltip), and one that found
           nothing to change (KNotNeededMark, muted, the evidence in its tooltip). -->
      <div class="kit__cards">
        <KSessionCard
          branch="fix/stale-token-log" :title="t('kit.gallery.sessionCard.minionTitle')" :time="t('kit.gallery.sessionCard.minionTime')"
          status="tool" :status-line="t('kit.gallery.sessionCard.minionStatus')" model="opus-5" harness="managed" minion
          :usage="{ input: 4300, output: 1600, cacheRead: 72000, cacheWrite: 6100, cost: 0.27 }"
        />
        <KSessionCard
          branch="feature/date-format" :title="t('kit.gallery.sessionCard.decisionTitle')" :time="t('kit.gallery.sessionCard.decisionTime')"
          status="in_review" :status-line="t('kit.gallery.sessionCard.decisionStatus')" model="opus-5" harness="managed" minion
          :needs-decision="t('kit.gallery.sessionCard.decisionReason')"
        />
        <KSessionCard
          branch="fix/legacy-cache-flag" :title="t('kit.gallery.sessionCard.notNeededTitle')" :time="t('kit.gallery.sessionCard.notNeededTime')"
          status="done" :status-line="t('kit.gallery.sessionCard.notNeededStatus')" model="opus-5" harness="managed" minion
          :not-needed="t('kit.gallery.sessionCard.notNeededReason')"
        />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.sessionMinion') }}</div>
    </section>

    <!-- status line — the stage pipeline in both variants for every status, and a session on
         review with each phase of «Петля після ПР» (docs/specs/2026-11-25-status-line-pipeline.md).
         The full line as it sits under the session tabs; the compact one in the list card it belongs to. -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.statusLine') }}</div>
      <div class="kit__status-lines">
        <template v-for="x in statusLineSamples" :key="x.label">
          <div class="kit__status-line-label mono">{{ x.label }}</div>
          <div class="kit__status-line-full">
            <KStatusLine :session="x.session" :loop="x.loop" :repo-loops="x.repoLoops ?? []" :loading="x.loading" />
          </div>
          <KSessionCard
            :branch="x.session.branch" :title="x.session.name" :time="t('kit.gallery.sessionCard.s1Time')"
            :status="x.session.status" :session="x.session" :loop="x.loop" :repo-loops="x.repoLoops ?? []"
          />
        </template>
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.statusLine') }}</div>
    </section>

    <!-- kanban -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.kanban') }}</div>
      <div class="kit__kanban">
        <KKanbanColumn :label="t('kit.gallery.kanbanCol.backlog')" :count="3">
          <KKanbanCard :title="t('kit.gallery.kanbanCard.keychainTitle')" branch="feature/keychain-rotate" project="Backend-core" :time="t('kit.gallery.kanbanCard.keychainTime')" status="backlog" :assignee="{ name: 'oleksii-motornyi' }" />
          <KKanbanCard :title="t('kit.gallery.kanbanCard.pathTitle')" branch="chore/path-ellipsis" project="FE-kit" :time="t('kit.gallery.kanbanCard.pathTime')" status="backlog" />
          <KKanbanCard :title="t('kit.gallery.kanbanCard.autoTitle')" branch="chore/billing-dead-code" project="Backend-core" :time="t('kit.gallery.kanbanCard.autoTime')" status="backlog" auto-run />
        </KKanbanColumn>
        <KKanbanColumn :label="t('kit.gallery.kanbanCol.inProgress')" :count="1">
          <KKanbanCard :title="t('kit.gallery.kanbanCard.rateTitle')" branch="feature/rate-limit" project="Backend-core" :time="t('kit.gallery.kanbanCard.rateTime')" status="thinking" :assignee="{ name: t('kit.gallery.kanbanCard.assignee'), avatarUrl: sampleAvatar }" deep-analysis />
        </KKanbanColumn>
        <KKanbanColumn :label="t('kit.gallery.kanbanCol.review')" :count="1">
          <KKanbanCard :title="t('kit.gallery.sessionCard.decisionTitle')" branch="feature/date-format" project="FE-kit" :time="t('kit.gallery.sessionCard.decisionTime')" status="in_review" :assignee="{ name: 'oleksii-motornyi' }" auto-run :needs-decision="t('kit.gallery.sessionCard.decisionReason')" />
        </KKanbanColumn>
        <KKanbanColumn :label="t('kit.gallery.kanbanCol.done')" :count="1">
          <KKanbanCard :title="t('kit.gallery.sessionCard.notNeededTitle')" branch="fix/legacy-cache-flag" project="Backend-core" :time="t('kit.gallery.sessionCard.notNeededTime')" status="done" :assignee="{ name: 'oleksii-motornyi' }" :not-needed="t('kit.gallery.sessionCard.notNeededReason')" />
        </KKanbanColumn>
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.kanban') }}
      </div>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.kanbanMinion') }}
      </div>
    </section>

    <!-- chat + thought -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.chat') }}</div>
      <KChatMessage role="user">{{ t('kit.gallery.chat.user') }}</KChatMessage>
      <KThoughtToggle :label="t('kit.gallery.chat.thought')" :open="thoughtOpen" @toggle="thoughtOpen = !thoughtOpen">
        {{ t('kit.gallery.chat.thoughtBody') }}
      </KThoughtToggle>
      <KChatMessage role="assistant">{{ t('kit.gallery.chat.assistant') }}</KChatMessage>
    </section>

    <!-- composer -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.composer') }}</div>
      <!-- The Хелпери picker lives inside the composer: press `/` on the empty field, or the
           `/` button in the controls row. -->
      <!-- The voice conversation's bar sits right above the composer of the session it is bound to;
           🎤 in the controls row starts and ends it. -->
      <KVoiceBar
        v-if="voiceSample"
        phase="live"
        activity="hearing"
        :caption="{ who: 'operator', text: 'Давай другий варіант, і додай тест на порожній список' }"
        :mic-level="0.55"
        :gate="0.08"
        :gate-open="true"
        :muted="false"
        :elapsed-ms="252_000"
        @mute="() => {}"
        @end="voiceSample = false"
      />
      <KComposer
        v-model="composerDraft"
        :model="composerModel"
        :models="composerModels"
        :effort="composerEffort"
        :worktree="true"
        :context="14"
        :usage="{ input: 18_400, output: 9_200, cacheRead: 214_000, cacheWrite: 620, cost: 0.62 }"
        @send="() => {}"
        @effort="(level) => (composerEffort = level)"
        @set-model="(p) => (composerModel = p.model)"
        :voice="true"
        :voice-active="voiceSample"
        @voice="voiceSample = !voiceSample"
      />
      <!-- Composer dictation: 🎤 with the ▾ mode menu («Агенти», «Дослідження»), the dictation line and the
           auto-send countdown ringing the send button. -->
      <KComposer
        v-model="dictatedDraft"
        :context="14"
        @send="() => {}"
        :voice="true"
        :voice-modes="true"
        :voice-mode="voiceModeSample"
        :dictation="composerDictation"
        @voice="composerDictation = composerDictation ? null : dictationSample()"
        @voice-mode="(m) => (voiceModeSample = m)"
        @dictate="composerDictation = composerDictation ? null : dictationSample()"
      />
      <!-- Voice dictation sits under a task popup's description: the toggle, then the phrase's
           status and the mic level. The text lands in the field once a phrase is recognised. -->
      <KDictation
        :state="dictateSample ? 'live' : 'idle'"
        :caption="t('dictation.listening')"
        :level="0.4"
        @toggle="dictateSample = !dictateSample"
      />
    </section>

    <!-- file diff -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.diff') }}</div>
      <KDiffView
        v-if="diffOpen"
        path="src/pages/grano/fields/field-overview.component.vue"
        :diff="diffSample"
        @close="diffOpen = false"
      />
      <KBtn v-else variant="secondary" @click="diffOpen = true">{{ t('kit.gallery.btn.showDiff') }}</KBtn>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.diff') }}
      </div>
    </section>

    <!-- view mode switch — KDiffView / KFileView header controls for Markdown, HTML and PDF.
         Local state here, so trying it out never changes the viewers' remembered choice. -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.viewMode') }}</div>
      <div class="kit__row">
        <KIconButton
          :title="galleryDiffOn ? t('kit.diff.hideDiff') : t('kit.diff.showDiff')"
          :active="galleryDiffOn"
          :aria-pressed="galleryDiffOn"
          @click="galleryDiffOn = !galleryDiffOn"
        ><KIcon class="kit__view-icon" name="viewDiff" /></KIconButton>
        <span class="kit__view-sep" aria-hidden="true"></span>
        <KViewModeToggle v-model="galleryViewMode" />
      </div>
      <!-- No storage-key: dragging the sample's divider leaves the viewers' split alone. -->
      <KSplitPanes
        class="kit__view-frame"
        :show="galleryViewMode === 'source' ? 'start' : galleryViewMode === 'preview' ? 'end' : 'both'"
      >
        <template #start>
          <pre class="kit__view-source mono">{{ viewModeSample }}</pre>
        </template>
        <template #end>
          <KDocPreview path="docs/specs/view-mode.md" :load="loadViewModeSample" :text="viewModeSample" />
        </template>
      </KSplitPanes>
      <div class="kit__caption mono">
        {{ t('kit.gallery.cap.viewMode') }}
      </div>
    </section>

    <!-- async states — README «Design → Async states» -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.async') }}</div>
      <div class="kit__row">
        <KBtn variant="primary" loading>{{ t('kit.gallery.btn.launch') }}</KBtn>
        <KIconButton loading :title="t('kit.gallery.iconTip.run')">▶</KIconButton>
        <KChipSelect model-value="high" :options="asyncChipOptions" icon="⚡" :title="t('kit.composer.effort')" loading placement="down" />
        <KCheckbox :model-value="true" :label="t('kit.gallery.async.checkbox')" loading />
        <KToggle :options="['omp', 'claude']" model-value="claude" loading />
      </div>
      <div class="kit__row kit__row--fields" style="margin-top: var(--k-sp-3)">
        <KSelect :label="t('kit.gallery.async.select')" model-value="" :options="[]" :placeholder="t('kit.gallery.async.selectPlaceholder')" loading />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.asyncControls') }}</div>

      <div class="kit__async-grid" style="margin-top: var(--k-sp-3)">
        <KSkeleton variant="rows" :rows="3" />
        <KSkeleton variant="card" :rows="2" />
        <KSkeleton variant="lines" :rows="3" />
        <div class="kit__row">
          <KSkeleton variant="avatar" />
          <KSkeleton variant="line" width="120px" />
          <KSkeleton variant="block" width="96px" height="48px" />
        </div>
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.asyncSkeleton') }}</div>

      <div class="kit__async-grid" style="margin-top: var(--k-sp-3)">
        <KSessionCard branch="feature/add-loading-states" time="2 хв" status="thinking" pending />
        <KKanbanCard title="Прелоадери" branch="feature/add-loading-states" project="kermanych" time="2 хв" status="thinking" :assignee="null" pending />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.asyncPending') }}</div>

      <div class="kit__async-bar">
        <KProgressBar :active="true" />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.asyncBar') }}</div>
    </section>

    <!-- the updater's states — left: Settings → «Загальне», right: the blocking window's body -->
    <section id="kit-updates" class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.updates') }}</div>
      <div v-for="(s, i) in updateSamples" :key="i" class="kit__update">
        <span class="kit__caption mono">{{ s.phase }}{{ s.phase === 'error' ? ` · ${s.step}` : '' }}</span>
        <div>
          <div class="kit__row"><KTag>1.8.0</KTag><AppUpdateAction :state="s" /></div>
          <AppUpdateStatus :state="s" />
        </div>
        <AppUpdateStatus :state="s" required />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.updates') }}</div>
    </section>

    <!-- ═══ 13 · АНАЛІТИКА ═══ -->
    <section class="kit__section">
      <div class="kit__label">{{ t('kit.gallery.sec.analytics') }}</div>
      <AnalyticsBars
        :buckets="analyticsBuckets"
        granularity="day"
        time-zone="UTC"
        :series="analyticsSeries"
        metric="cost"
        :format="money"
        @toggle="toggleAnalyticsSeries"
      />
      <div class="kit__caption mono">{{ t('kit.gallery.cap.analyticsBars') }}</div>

      <div style="margin-top: var(--k-sp-3); max-width: 640px">
        <AnalyticsHeatmap :rhythm="analyticsRhythm" />
      </div>
      <div class="kit__caption mono">{{ t('kit.gallery.cap.analyticsHeatmap') }}</div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  SessionStatus, Session, TranscriptEntry, RpcExtensionUIResponse, ThinkingLevel, Usage, ModelOption, McpRailEntry,
} from '@kermanych/core';
import { DICTATION_SEND_MS, buildChatBlocks, emptyPrLoopCi, type PrLoopState } from '@kermanych/core';
import type { RepoLoop, StatusLineLoading } from '../lib/status-line';
import type { ComposerDictationState } from '../composables/useComposerDictation';
import type { VoiceMode } from '../composables/useVoicePanel';
import { EXPAND_ALL_NONE, nextExpandAll, type ExpandAllCommand } from '../lib/expand-all';
import KAiMark from 'components/kit/KAiMark.vue';
import KBtn from 'components/kit/KBtn.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import KKbd from 'components/kit/KKbd.vue';
import KTag from 'components/kit/KTag.vue';
import KStatusDot from 'components/kit/KStatusDot.vue';
import KAttentionLegend from 'components/kit/KAttentionLegend.vue';
import KField from 'components/kit/KField.vue';
import KToggle from 'components/kit/KToggle.vue';
import KModal from 'components/kit/KModal.vue';
import TaskConflictDialog, { type ConflictRow } from 'components/tasks/TaskConflictDialog.vue';
import KPanel from 'components/kit/KPanel.vue';
import KLogBlock from 'components/kit/KLogBlock.vue';
import KRequestBlock from 'components/kit/KRequestBlock.vue';
import KToolCommandsRow from 'components/kit/KToolCommandsRow.vue';
import KRailItem, { type RailProject } from 'components/kit/KRailItem.vue';
import KWorkspaceRow from 'components/kit/KWorkspaceRow.vue';
import KRowMenu from 'components/kit/KRowMenu.vue';
import { IS_MAC, projectMenu, workspaceMenu, type RowMenuEntry, type RowMenuRequest } from '../lib/row-menu';
import { sumAttention, NO_ATTENTION, type Attention } from '../lib/attention';
import KSelect from 'components/kit/KSelect.vue';
import KDateField from 'components/kit/KDateField.vue';
import KUserButton from 'components/kit/KUserButton.vue';
import KStatusBar from 'components/kit/KStatusBar.vue';
import KTable, { type KTableColumn } from 'components/kit/KTable.vue';
import KTopNav from 'components/kit/KTopNav.vue';
import KNavItem from 'components/kit/KNavItem.vue';
import KSessionCard from 'components/kit/KSessionCard.vue';
import KStatusLine from 'components/kit/KStatusLine.vue';
import KKanbanColumn from 'components/kit/KKanbanColumn.vue';
import KKanbanCard from 'components/kit/KKanbanCard.vue';
import KSplitButton from 'components/kit/KSplitButton.vue';
import KChatMessage from 'components/kit/KChatMessage.vue';
import KThoughtToggle from 'components/kit/KThoughtToggle.vue';
import KTabs from 'components/kit/KTabs.vue';
import KSubNav from 'components/kit/KSubNav.vue';
import KComposer from 'components/kit/KComposer.vue';
import KVoiceBar from 'components/kit/KVoiceBar.vue';
import KDictation from 'components/kit/KDictation.vue';
import KChipSelect from 'components/kit/KChipSelect.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KProgressBar from 'components/kit/KProgressBar.vue';
import KDiffView from 'components/kit/KDiffView.vue';
import KDocPreview from 'components/kit/KDocPreview.vue';
import KIcon from 'components/kit/KIcon.vue';
import KFullscreenButton from 'components/kit/KFullscreenButton.vue';
import KViewModeToggle from 'components/kit/KViewModeToggle.vue';
import KSplitPanes from 'components/kit/KSplitPanes.vue';
import type { ViewMode } from '../lib/doc-preview';
import type { FileDiff } from '../lib/api';
import type { LaunchMode } from '../lib/native-session';
import AnalyticsBars from 'components/analytics/AnalyticsBars.vue';
import AnalyticsHeatmap from 'components/analytics/AnalyticsHeatmap.vue';
import AppUpdateAction from 'components/AppUpdateAction.vue';
import AppUpdateStatus from 'components/AppUpdateStatus.vue';
import { ANALYTICS_OTHERS, money, seriesColor, type AnalyticsBarSeries } from '../lib/analytics';

const { t } = useI18n();

// Every state the updater can be in (docs/specs/2026-12-31-update-check-and-errors.md).
const updateSamples: KermanychUpdateState[] = [
  { phase: 'idle' },
  { phase: 'checking' },
  { phase: 'current', checkedAt: new Date(Date.now() - 5 * 60_000).toISOString() },
  { phase: 'downloading', version: '1.9.0' },
  { phase: 'ready', version: '1.9.0' },
  { phase: 'error', step: 'check', message: 'net::ERR_INTERNET_DISCONNECTED' },
  { phase: 'error', step: 'download', message: '404 Not Found' },
  { phase: 'manual' },
];

const topNav = ref('agents');
const topNavOptions = [
  { value: 'agents', label: t('kit.gallery.topNav.agents') },
  { value: 'board', label: t('kit.gallery.topNav.board') },
];
const subNav = ref('storage');
const subNavItems = [
  { value: 'home', label: 'Home' },
  { value: 'storage', label: 'Storage' },
  { value: 'risks', label: 'Risk Registry' },
  { value: 'releases', label: 'Release Notes' },
];
const navActive = ref('agents');
const navStacked = ref('skills');
const detailTab = ref('log');
const detailTabs = [
  { value: 'log', label: t('kit.gallery.detailTab.log') },
  { value: 'changes', label: t('kit.gallery.detailTab.changes') },
  { value: 'session', label: t('kit.gallery.detailTab.session') },
];
const composerDraft = ref('');
// The voice bar sample: 🎤 in the composer below shows and hides it, «Завершити» hides it.
const voiceSample = ref(true);
// The dictation sample: its own toggle flips it between idle and listening.
const dictateSample = ref(true);
// Composer dictation (docs/specs/2026-11-14-local-voice-dictation.md): 🎤 with the ▾ mode menu,
// the «слухаю…» line and the auto-send countdown on the send button. 🎤 restarts the countdown.
const dictatedDraft = ref('Додай тест на порожній список');
const voiceModeSample = ref<VoiceMode>('dictation');
function dictationSample(): ComposerDictationState {
  return {
    phase: 'live',
    level: 0.3,
    hearing: false,
    recognising: false,
    countdown: { at: Date.now() + DICTATION_SEND_MS, ms: DICTATION_SEND_MS, answer: false },
    highlight: null,
  };
}
const composerDictation = ref<ComposerDictationState | null>(dictationSample());
// The gallery has no session behind the chip, so the pick is held locally — the point here is
// that the menu opens upward inside the row and reports the level it landed on.
const composerEffort = ref<ThinkingLevel>('high');
// A stand-in omp catalogue so the composer's model chip renders as a picker here, with the
// pick held locally (the gallery has no session behind it). An empty list degrades the chip
// to a read-only label — the without-catalogue case.
const composerModel = ref('opus-5');
const composerModels: readonly ModelOption[] = [
  { id: 'opus-5', name: 'Claude Opus 5', provider: 'anthropic', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'sonnet-4.5', name: 'Claude Sonnet 4.5', provider: 'anthropic', efforts: ['low', 'medium', 'high'] },
  { id: 'gpt-5.2', name: 'GPT-5.2', provider: 'openai', efforts: ['minimal', 'low', 'medium', 'high'] },
];
const diffOpen = ref(true);
// Every row shape at once: context, a paired replacement, a one-sided addition and a
// one-sided removal — the four cases the two columns have to keep aligned.
const diffSample: FileDiff = {
  hunks: [
    {
      header: '@@ -14,7 +14,8 @@ function statusWord(s: Session)',
      rows: [
        { kind: 'ctx', old: { no: 14, text: '  switch (s.status) {' }, new: { no: 14, text: '  switch (s.status) {' } },
        { kind: 'mod', old: { no: 15, text: t('kit.gallery.diffRow.modOld') }, new: { no: 15, text: t('kit.gallery.diffRow.modNew') } },
        { kind: 'add', old: null, new: { no: 16, text: t('kit.gallery.diffRow.add') } },
        { kind: 'del', old: { no: 16, text: t('kit.gallery.diffRow.del') }, new: null },
        { kind: 'ctx', old: { no: 17, text: '  }' }, new: { no: 17, text: '  }' } },
      ],
    },
  ],
  binary: false,
  truncated: false,
};
const galleryDiffOn = ref(true);
// The action row's full-screen sample: a toggle, so both of its drawn states show.
const galleryFullscreen = ref(false);
const galleryViewMode = ref<ViewMode>('split');
const viewModeSample = t('kit.gallery.viewModeSample');
// KDocPreview reads images and the body through `load`; the sample has neither to fetch.
function loadViewModeSample(): Promise<Blob> {
  return Promise.resolve(new Blob([viewModeSample], { type: 'text/markdown' }));
}
const thoughtOpen = ref(false);
// The status line's samples: one session per status, then a session on review with each loop
// phase. Times are relative to opening the page, so the durations read as they would live.
const galleryNow = Date.now();
const minutesAgo = (m: number): string => new Date(galleryNow - m * 60_000).toISOString();
function lineSession(over: Partial<Session>): Session {
  return {
    id: `line-${over.status}`, projectId: 'kit', name: 'Пагінація списку', task: '', worktreePath: '', branch: 'feature/pagination',
    worktree: true, baseBranch: 'main', kind: 'agent', status: 'done', createdAt: minutesAgo(60), lastActivityAt: minutesAgo(10),
    ...over,
  };
}
function lineLoop(over: Partial<PrLoopState> & { phase?: PrLoopState['loop']['phase'] }): PrLoopState {
  const { phase = 'idle', ...rest } = over;
  return {
    sessionId: 'line-in_review',
    pr: { number: 41, url: 'https://github.com/acme/web/pull/41', state: 'open' },
    ci: { state: 'success', total: 4, done: 4, failed: [] },
    review: { decision: 'none', pending: 0, untrusted: [] },
    mergeable: 'clean',
    loop: { mode: 'auto', round: 0, maxRounds: 3, phase },
    checkedAt: minutesAgo(1),
    ...rest,
  };
}
const review = lineSession({ status: 'in_review', prOpened: true, prUrl: 'https://github.com/acme/web/pull/41' });
const failedCi = {
  state: 'failure' as const, total: 4, done: 4,
  failed: [{ name: 'unit-tests', url: 'https://github.com/acme/web/actions/runs/1/job/2' }],
};
const statusLineSamples: { label: string; session: Session; loop?: PrLoopState; repoLoops?: RepoLoop[]; loading?: StatusLineLoading }[] = [
  { label: 'queued', session: lineSession({ status: 'queued', slotWait: { position: 1, running: 2, limit: 2 }, lastActivityAt: minutesAgo(3) }) },
  // «Підготовка» (docs/specs/2026-12-02-worktree-setup.md): the worktree setup's stage, with its
  // ✗ action «Запустити ще раз» — enabled after a turn, disabled while one runs.
  {
    label: 'setup · running',
    session: lineSession({
      id: 'line-setup-running', status: 'queued', lastActivityAt: minutesAgo(0),
      worktreeSetup: { state: 'running', command: 'cd kermanych && pnpm install', startedAt: new Date(galleryNow - 6_000).toISOString() },
    }),
  },
  {
    label: 'setup · done · slot wait',
    session: lineSession({
      id: 'line-setup-done', status: 'queued', slotWait: { position: 2, running: 2, limit: 2 }, lastActivityAt: minutesAgo(1),
      worktreeSetup: { state: 'done', command: 'cd kermanych && pnpm install', startedAt: minutesAgo(2), finishedAt: new Date(Date.parse(minutesAgo(2)) + 14_000).toISOString(), exitCode: 0 },
    }),
  },
  {
    label: 'setup · failed · code 1',
    session: lineSession({
      id: 'line-setup-failed', status: 'done',
      worktreeSetup: { state: 'failed', command: 'cd kermanych && pnpm install', startedAt: minutesAgo(30), finishedAt: minutesAgo(29), exitCode: 1, error: 'exit code 1: ERR_PNPM_FETCH_404 GET https://registry.npmjs.org/@acme%2Fui: Not Found' },
    }),
  },
  {
    label: 'setup · failed · turn runs',
    session: lineSession({
      id: 'line-setup-turn', status: 'thinking', lastEventAt: galleryNow - 8_000,
      worktreeSetup: { state: 'failed', command: 'cd kermanych && pnpm install', startedAt: minutesAgo(30), finishedAt: minutesAgo(20), exitCode: null, timedOut: true, error: 'timed out after 10 min' },
    }),
  },
  {
    label: 'setup · failed · rerun',
    session: lineSession({
      id: 'line-setup-rerun', status: 'stopped', archived: true, lastActivityAt: minutesAgo(12),
      worktreeSetup: { state: 'failed', command: 'cd kermanych && pnpm install', startedAt: minutesAgo(30), finishedAt: minutesAgo(29), exitCode: null, error: 'spawn sh ENOENT' },
    }),
    loading: { setupRerun: true },
  },
  { label: 'thinking', session: lineSession({ status: 'thinking', lastEventAt: galleryNow - 12_000 }) },
  { label: 'tool', session: lineSession({ status: 'tool', currentTool: 'bash: pnpm test', lastEventAt: galleryNow - 40_000 }) },
  { label: 'tool · stall', session: lineSession({ status: 'tool', currentTool: 'bash: pnpm e2e', lastEventAt: galleryNow - 4 * 60_000 }) },
  { label: 'thinking · stalled', session: lineSession({ id: 'line-stalled', status: 'thinking', lastEventAt: galleryNow - 7 * 60_000, stalled: true }) },
  { label: 'waiting_input', session: lineSession({ status: 'waiting_input', lastActivityAt: minutesAgo(5) }) },
  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): with its timer, both actions;
  // held (three automatic continues in a row ran out), «Продовжити зараз» only.
  {
    label: 'paused_limit',
    session: lineSession({ id: 'line-paused', status: 'paused_limit', limitPause: { resumeAt: new Date(galleryNow + 95 * 60_000).toISOString(), pausedAt: minutesAgo(2) } }),
  },
  {
    label: 'paused_limit · cap',
    session: lineSession({ id: 'line-paused-cap', status: 'paused_limit', limitPause: { resumeAt: new Date(galleryNow + 40 * 60_000).toISOString(), pausedAt: minutesAgo(1), hold: 'cap' }, limitResumes: 3 }),
  },
  { label: 'error', session: lineSession({ status: 'error', error: 'omp exited with code 1' }) },
  { label: 'error · sign-in', session: lineSession({ status: 'error', errorCode: 'omp_not_authenticated' }) },
  { label: 'conflict', session: lineSession({ status: 'conflict' }) },
  { label: 'stopped', session: lineSession({ status: 'stopped', lastActivityAt: minutesAgo(12) }) },
  { label: 'stopped · provider error', session: lineSession({ id: 'line-turn-failed', status: 'stopped', restartHold: 'failed', error: '400 The model `nope` is not valid (type=invalid_request_error)', lastActivityAt: minutesAgo(2) }) },
  { label: 'done', session: lineSession({ status: 'done' }) },
  { label: 'done · question', session: lineSession({ status: 'done', awaitingReply: { text: t('kit.gallery.awaitingReply'), since: minutesAgo(5) } }) },
  { label: 'in_review', session: review },
  { label: 'in_review · no_token', session: review, loop: lineLoop({ unavailable: 'no_token', ci: emptyPrLoopCi() }) },
  { label: 'loop · idle', session: review, loop: lineLoop({ review: { decision: 'approved', pending: 0, untrusted: [] } }) },
  {
    label: 'loop · quiet', session: review,
    loop: lineLoop({ phase: 'quiet', review: { decision: 'changes_requested', pending: 3, untrusted: [] }, loop: { mode: 'auto', round: 1, maxRounds: 3, phase: 'quiet', lastSentAt: minutesAgo(40) } }),
  },
  { label: 'loop · waiting_ci', session: review, loop: lineLoop({ phase: 'waiting_ci', ci: { state: 'pending', total: 4, done: 2, failed: [] }, review: { decision: 'none', pending: 1, untrusted: [] } }) },
  {
    label: 'loop · fixing', session: lineSession({ status: 'tool', currentTool: 'edit', lastEventAt: galleryNow - 5_000, prOpened: true, loopTurn: true }),
    loop: lineLoop({ ci: failedCi, loop: { mode: 'auto', round: 2, maxRounds: 3, phase: 'fixing', lastSentAt: minutesAgo(2) } }),
  },
  {
    label: 'loop · paused', session: review,
    loop: lineLoop({ ci: { ...failedCi, stuckMin: 72 }, review: { decision: 'changes_requested', pending: 2, untrusted: [] }, loop: { mode: 'auto', round: 3, maxRounds: 3, phase: 'paused', lastSentAt: minutesAgo(25) } }),
  },
  {
    label: 'loop · manual_ready', session: review,
    loop: lineLoop({
      ci: failedCi, mergeable: 'conflict',
      review: { decision: 'none', pending: 1, untrusted: [{ key: 'conversation:7', author: 'drive-by', url: 'https://github.com/acme/web/pull/41#issuecomment-7' }] },
      loop: { mode: 'manual', round: 0, maxRounds: 3, phase: 'manual_ready' },
    }),
    loading: { loopSend: true },
  },
  { label: 'loop · ended', session: review, loop: lineLoop({ phase: 'ended', pr: { number: 41, url: 'https://github.com/acme/web/pull/41', state: 'merged' } }) },
  {
    // A cross-repo card: its own PR approved, the linked api repository's PR paused with a
    // failing CI and a comment from an author without access.
    label: 'cross-repo', session: review,
    loop: lineLoop({ review: { decision: 'approved', pending: 0, untrusted: [] } }),
    repoLoops: [{
      repo: 'kit-api', name: 'acme-api',
      state: lineLoop({
        repo: 'kit-api', pr: { number: 17, url: 'https://github.com/acme/api/pull/17', state: 'open' }, ci: failedCi,
        review: { decision: 'none', pending: 0, untrusted: [{ key: 'conversation:9', author: 'drive-by', url: 'https://github.com/acme/api/pull/17#issuecomment-9' }] },
        loop: { mode: 'auto', round: 3, maxRounds: 3, phase: 'paused' },
      }),
    }],
    loading: { repoLoopSend: ['kit-api'] },
  },
  { label: 'merged', session: lineSession({ status: 'merged' }) },
];

// One row per harness mark, then the last row, which deliberately carries neither harness,
// model nor usage: an agent whose turns were never counted drops the accounting line rather
// than printing a zero.
const sessionCards: { branch: string; title: string; time: string; status: SessionStatus; statusLine: string; model?: string; usage?: Usage; harness?: LaunchMode }[] = [
  { branch: 'feature/rate-limit', title: t('kit.gallery.sessionCard.s1Title'), time: t('kit.gallery.sessionCard.s1Time'), status: 'thinking', statusLine: t('kit.gallery.sessionCard.s1Status'), model: 'opus-5', usage: { input: 18_400, output: 9_200, cacheRead: 1_240_000, cacheWrite: 62_000, cost: 3.18 }, harness: 'managed' },
  { branch: 'refactoring/session-store', title: t('kit.gallery.sessionCard.s2Title'), time: t('kit.gallery.sessionCard.s2Time'), status: 'waiting_input', statusLine: t('kit.gallery.sessionCard.s2Status'), model: 'sonnet-4.5', usage: { input: 2_100, output: 640, cacheRead: 31_000, cacheWrite: 4_800, cost: 0.004 }, harness: 'omp' },
  { branch: 'fix/remove-button', title: 'remove + button', time: t('kit.gallery.sessionCard.s3Time'), status: 'merged', statusLine: t('kit.gallery.sessionCard.s3Status'), model: 'haiku', usage: { input: 900, output: 310, cacheRead: 0, cacheWrite: 0, cost: 0.02 }, harness: 'claude' },
  { branch: 'feat/codex-harness', title: 'codex harness', time: t('kit.gallery.sessionCard.s2Time'), status: 'waiting_input', statusLine: t('kit.gallery.sessionCard.s2Status'), model: 'gpt-5-codex', usage: { input: 4_300, output: 1_100, cacheRead: 52_000, cacheWrite: 0, cost: 0 }, harness: 'codex' },
  { branch: 'chore/ci-node-22', title: t('kit.gallery.sessionCard.s4Title'), time: t('kit.gallery.sessionCard.s4Time'), status: 'done', statusLine: t('kit.gallery.sessionCard.s4Status') },
];

const swatches = [
  { var: '--k-canvas' }, { var: '--k-bg' }, { var: '--k-surface' }, { var: '--k-surface2' },
  { var: '--k-text' }, { var: '--k-muted' }, { var: '--k-faint' },
  { var: '--k-accent' }, { var: '--k-success' }, { var: '--k-warning' }, { var: '--k-danger' },
];
const typeScale = [
  { var: '--k-fs-lg', label: t('kit.gallery.typeScale.lg') },
  { var: '--k-fs-md', label: t('kit.gallery.typeScale.md') },
  { var: '--k-fs-base', label: t('kit.gallery.typeScale.base') },
  { var: '--k-fs-sm', label: t('kit.gallery.typeScale.sm') },
  { var: '--k-fs-xs', label: t('kit.gallery.typeScale.xs') },
];
const radii = [
  { var: '--k-r-sm' }, { var: '--k-r' }, { var: '--k-r-lg' }, { var: '--k-r-pill' },
];

const statusSamples: { status: SessionStatus; name: string }[] = [
  { status: 'thinking', name: t('kit.gallery.status.working') },
  { status: 'waiting_input', name: t('kit.gallery.status.waiting') },
  { status: 'in_review', name: t('kit.gallery.status.review') },
  { status: 'done', name: t('kit.gallery.status.done') },
  { status: 'error', name: t('kit.gallery.status.error') },
  { status: 'conflict', name: t('kit.gallery.status.conflict') },
  { status: 'paused_limit', name: t('kit.gallery.status.paused') },
  { status: 'queued', name: t('kit.gallery.status.cold') },
];

const harness = ref('OMP');
const view = ref(t('kit.gallery.toggle.workspace'));
const branch = ref('feat/auth');
const focused = ref('');
const modalOpen = ref(false);
const conflictOpen = ref(false);
const conflictRows = computed<ConflictRow[]>(() => [
  { field: 'title', label: t('taskEditor.nameLabel'), theirs: t('kit.gallery.conflict.theirsTitle'), mine: t('kit.gallery.conflict.mineTitle') },
  { field: 'text', label: t('taskEditor.taskLabel'), theirs: t('kit.gallery.conflict.theirsText'), mine: t('kit.gallery.conflict.mineText') },
  { field: 'branchSlug', label: t('taskEditor.branch'), theirs: 'report-export', mine: '' },
  { field: 'estimate', label: t('taskEditor.estimate'), theirs: '4', mine: '1,5' },
]);

const now = new Date().toISOString();
// Sessions carry ISO strings; transcript entries carry epoch millis.
const nowMs = Date.now();
function mkSession(over: Partial<Session>): Session {
  return {
    id: 's', projectId: 'p1', name: 'api-gateway', task: '',
    worktreePath: '', worktree: true, branch: 'main', kind: 'agent', status: 'thinking', createdAt: now, lastActivityAt: now, ...over,
  };
}
const runningSession = mkSession({ id: 's1', status: 'thinking', branch: 'main', model: 'opus-5', effort: 'high', contextPercent: 42, usage: { input: 18_400, output: 9_200, cacheRead: 1_240_000, cacheWrite: 62_000, cost: 3.18 } });
const stalledSession = mkSession({ id: 's3', status: 'thinking', branch: 'feat/wedged', lastEventAt: Date.now() - 90_000 });
const stoppedSession = mkSession({ id: 's4', status: 'stopped', branch: 'feat/stopped' });
// A message that waited for a slot and was not delivered.
const undeliveredSession = mkSession({
  id: 's5', status: 'error', error: 'omp did not start', branch: 'feat/undelivered',
  undelivered: { text: t('kit.gallery.panelLog.user4'), at: now, reason: 'omp did not start' },
});
const waitingSession = mkSession({
  id: 's2', status: 'waiting_input', branch: 'feat/schema',
  pendingUiRequest: {
    type: 'extension_ui_request', id: 'req-1', method: 'select',
    title: t('kit.gallery.request.title'),
    options: [t('kit.gallery.request.optMerge'), t('kit.gallery.request.optKeep')],
  },
});
// «Анкета рішень»: five questions, the first with a long Markdown text, three options and a
// long description — the same form narrow (the list above the question) and wide (beside it) —
// and a form of one question, which has no list.
const galleryQuestion = (id: string, recommended: number, options: string[]) => ({
  id,
  header: t(`kit.gallery.questionnaire.${id}Header`),
  question: t(`kit.gallery.questionnaire.${id}Question`),
  recommended,
  options: options.map((o) => ({ label: t(`kit.gallery.questionnaire.${o}`), description: t(`kit.gallery.questionnaire.${o}Desc`) })),
});
const galleryQuestions = [
  galleryQuestion('storage', 0, ['storageMemory', 'storageDisk', 'storageFile']),
  galleryQuestion('scope', 0, ['scopeUi', 'scopeAll']),
  galleryQuestion('tests', 1, ['testsUnit', 'testsE2e']),
  galleryQuestion('phone', 0, ['phoneFull', 'phoneNotice']),
  galleryQuestion('voice', 0, ['voiceRead', 'voiceAnnounce']),
];
const questionnaireSession = mkSession({
  id: 's4', status: 'waiting_input', branch: 'feat/questionnaire',
  pendingUiRequest: { type: 'extension_ui_request', id: 'req-q', method: 'questionnaire', questions: galleryQuestions },
});
const questionnaireWideSession = mkSession({
  id: 's4w', status: 'waiting_input', branch: 'feat/questionnaire-wide',
  pendingUiRequest: { type: 'extension_ui_request', id: 'req-q-wide', method: 'questionnaire', questions: galleryQuestions },
});
const questionnaireOneSession = mkSession({
  id: 's4o', status: 'waiting_input', branch: 'feat/go-ahead',
  pendingUiRequest: {
    type: 'extension_ui_request', id: 'req-q-one', method: 'questionnaire',
    questions: [galleryQuestion('go', 0, ['goYes', 'goNo'])],
  },
});
// «Крок для людини» before its run (docs/specs/2026-12-07-human-step.md); the running state needs a
// live pty of the api, so the gallery shows only this one.
const humanStepSession = mkSession({
  id: 's4h', status: 'waiting_input', branch: 'feat/db-push',
  pendingUiRequest: {
    type: 'extension_ui_request', id: 'req-step', method: 'human_step',
    step: {
      command: 'supabase db push --linked',
      cwd: '/Users/me/Projects/acme-web',
      place: 'checkout',
      purpose: t('kit.gallery.humanStep.purpose'),
      expected: t('kit.gallery.humanStep.expected'),
    },
  },
});
const agentColumns: KTableColumn[] = [
  { key: 'status', label: t('kit.gallery.column.status'), width: '132px' },
  { key: 'name', label: t('kit.gallery.column.name') },
  { key: 'branch', label: t('kit.gallery.column.branch'), width: '150px' },
  { key: 'ctx', label: t('kit.gallery.column.ctx'), align: 'right', width: '96px', mono: true },
  { key: 'activity', label: t('kit.gallery.column.activity') },
  { key: 'actions', label: '', align: 'right', width: '96px' },
];
const tableSessions: Session[] = [
  mkSession({ id: 't1', name: 'api-gateway', status: 'thinking', branch: 'main', currentTool: 'Edit', contextPercent: 42 }),
  mkSession({ id: 't2', name: 'schema-migrate', status: 'waiting_input', branch: 'feat/schema', currentTool: 'Read', contextPercent: 68 }),
  mkSession({ id: 't3', name: 'billing-fix', status: 'done', branch: 'fix/billing', contextPercent: 90 }),
  mkSession({ id: 't4', name: 'web-client', status: 'queued', branch: 'feat/ui', contextPercent: 12 }),
];
const tableSelected = ref('t1');
const lastTableAction = ref('');
function onTableAction(a: string): void { lastTableAction.value = a; }
// Log fixtures use the v2 transcript shape, and deliberately mirror what the core
// reducers actually emit: tool names are the lowercase runtime vocabulary (`read`,
// `edit`, `grep`, `bash` — `KToolCard` keys its wrapping mode off `edit`/`write`),
// `stat` follows each reducer's own format, and every `detail.totalLines` equals the
// lines supplied so no sample offers a «показати всі» button the gallery cannot serve.
// A tiny inline SVG stands in for a pasted screenshot — the catalogue never hits the network.
const sampleImage =
  'data:image/svg+xml;utf8,' +
  '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="110">' +
  '<rect width="180" height="110" fill="%232a2724"/>' +
  '<text x="14" y="60" fill="%238f8b88" font-family="monospace" font-size="11">session.png</text></svg>';
// Same rule for the assignee's picture: inline SVG, so the face on a card is not one more
// avatar url that can 404 in a catalogue. A member with no picture (the Беклог card above)
// falls back to initials, which is the state this one is contrasted against.
const sampleAvatar =
  'data:image/svg+xml;utf8,' +
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">' +
  '<rect width="80" height="80" fill="%23c4643a"/>' +
  '<circle cx="40" cy="32" r="14" fill="%23f2e6dc"/>' +
  '<rect x="14" y="52" width="52" height="30" rx="14" fill="%23f2e6dc"/></svg>';
const panelLog: TranscriptEntry[] = [
  { kind: 'user_text', id: '0', at: nowMs, text: t('kit.gallery.panelLog.user0') },
  {
    kind: 'tool', id: '1', at: nowMs, tool: 'edit', status: 'ok',
    target: 'auth/token.service.ts', stat: '+1 −0',
    detail: { lines: [{ t: 'add', n: '84', text: '    this.rotateShared(token);' }], totalLines: 1 },
  },
  {
    kind: 'tool', id: '2', at: nowMs, tool: 'bash', status: 'ok',
    target: 'npm run test:e2e -- auth', stat: t('kit.gallery.panelLog.statSec84'),
    detail: {
      lines: [
        { t: 'head', text: '$ npm run test:e2e -- auth' },
        { t: 'ctx', text: '12 passed, 0 failed' },
        { t: 'head', text: t('kit.gallery.panelLog.wall84') },
      ],
      totalLines: 3,
    },
  },
  { kind: 'assistant_text', id: '3', at: nowMs, text: t('kit.gallery.panelLog.assistant3') },
  // Two operator turns on purpose (kept from dev): the panel's my-message navigation
  // (▲/▼) only appears above a second user message, and the gallery is where that
  // control is documented. It now targets `.k-rb__head`, so a second request block is
  // what makes it visible at all.
  { kind: 'user_text', id: '4', at: nowMs, text: t('kit.gallery.panelLog.user4') },
];
// «Створити ПР»: Kermanych's own instruction as KRequestBlock renders it — open, as the latest
// block is, and still one line; the full text is behind «Показати інструкцію»
// (docs/specs/2026-12-22-collapse-kermanych-instructions.md).
const instructionBlock = buildChatBlocks([
  { kind: 'user_text', id: 'k0', at: nowMs, text: t('kit.gallery.instruction.text'), from: 'kermanych' },
  { kind: 'assistant_text', id: 'k1', at: nowMs, text: t('kit.gallery.instruction.reply') },
])[0]!;
const undeliveredBlock = buildChatBlocks([
  { kind: 'user_text', id: 'undelivered', at: nowMs, text: t('kit.gallery.panelLog.user4'), undelivered: true },
  { kind: 'notice', id: 'undelivered-reason', at: nowMs, level: 'error', text: '', code: 'message_undelivered', params: { reason: 'omp did not start' } },
])[0]!;
const waitingLog: TranscriptEntry[] = [
  { kind: 'user_text', id: '0', at: nowMs, text: t('kit.gallery.waitingLog.user0') },
  { kind: 'tool', id: '1', at: nowMs, tool: 'read', status: 'pending', target: 'src/session.ts' },
  { kind: 'assistant_text', id: '2', at: nowMs, text: t('kit.gallery.waitingLog.assistant2') },
];
// omp's «Tool commands» notices as a session with three MCP servers produces them: two mounted
// as they connect, one unmounted with a single tool. KToolCommandsRow folds the run into one row.
const tcMount = (id: string, code: 'tool_commands_added' | 'tool_commands_removed', names: string[]): Extract<TranscriptEntry, { kind: 'notice' }> => ({
  kind: 'notice', id, at: nowMs, level: 'info', code, text: names.join(', '), params: { names: names.join(', '), count: names.length },
});
const toolCommandNotices = [
  tcMount('tc1', 'tool_commands_added', ['get_nestjs_manual', 'get_project_spec', 'search_nestjs_api', 'search_nestjs_manual', 'search_project_specs'].map((n) => `mcp__nestjs_docs_${n}`)),
  tcMount('tc2', 'tool_commands_added', [
    'execute_sql', 'generate_typescript_types', 'get_advisors', 'get_edge_function', 'get_notebook', 'get_project_url',
    'get_publishable_keys', 'list_branches', 'list_edge_functions', 'list_extensions', 'list_migrations', 'list_notebooks',
    'list_tables', 'query_logs', 'run_notebook', 'search_docs',
  ].map((n) => `mcp__supabase_v1_${n}`)),
  tcMount('tc3', 'tool_commands_removed', ['mcp__context7_query_docs']),
];

const logSamples: TranscriptEntry[] = [
  {
    kind: 'user_text', id: '0', at: nowMs,
    text: t('kit.gallery.logSamples.user0'),
    images: [sampleImage],
  },
  // A partial read is one of exactly three tools that flag upstream truncation (`read`,
  // `glob`, `grep`); the marker belongs on a row whose reducer can actually set it.
  {
    kind: 'tool', id: '1', at: nowMs, tool: 'read', status: 'ok',
    target: 'routes/login.tsx', stat: '4/145 ln', count: 4,
    detail: {
      lines: [
        { t: 'ctx', n: '1', text: "import { useAuth } from '../auth';" },
        { t: 'ctx', n: '2', text: 'export function Login() {' },
        { t: 'ctx', n: '3', text: '  return <Form onSubmit={useAuth().login} />;' },
        { t: 'ctx', n: '4', text: '}' },
      ],
      totalLines: 4,
      truncatedUpstream: true,
    },
  },
  {
    kind: 'tool', id: '2', at: nowMs, tool: 'edit', status: 'ok',
    target: 'db/schema/users.ts', stat: '+1 −1',
    detail: {
      lines: [
        { t: 'del', n: '17', text: '  seenAt: timestamp("seen_at"),' },
        { t: 'add', n: '17', text: '  lastSeenAt: timestamp("last_seen_at"),' },
      ],
      totalLines: 2,
    },
  },
  // A grep with no hits is the real detail-less row: expanding it shows the empty state.
  { kind: 'tool', id: '3', at: nowMs, tool: 'grep', status: 'ok', target: '/useAuth/ src', stat: t('kit.gallery.logSamples.grepStat'), count: 0 },
  {
    kind: 'tool', id: '4', at: nowMs, tool: 'bash', status: 'error',
    target: 'pnpm test', stat: t('kit.gallery.logSamples.bashStat'),
    detail: {
      lines: [
        { t: 'head', text: '$ pnpm test' },
        { t: 'ctx', text: '2 failing specs' },
        { t: 'head', text: t('kit.gallery.logSamples.bashWall') },
      ],
      totalLines: 3,
    },
  },
  // All three chip forms: both metrics, duration only, tokens only.
  {
    kind: 'assistant_thinking', id: '5', at: nowMs, ms: 12_400, tokens: 1840,
    text: t('kit.gallery.logSamples.think5'),
  },
  { kind: 'assistant_thinking', id: '5a', at: nowMs, ms: 4_200, text: t('kit.gallery.logSamples.think5a') },
  { kind: 'assistant_thinking', id: '5b', at: nowMs, tokens: 320, text: t('kit.gallery.logSamples.think5b') },
  { kind: 'assistant_text', id: '6', at: nowMs, text: t('kit.gallery.logSamples.assistant6') },
  { kind: 'notice', id: '7', at: nowMs, level: 'info', text: t('kit.gallery.logSamples.notice7') },
  { kind: 'notice', id: '8', at: nowMs, level: 'warn', text: t('kit.gallery.logSamples.notice8') },
  { kind: 'notice', id: '9', at: nowMs, level: 'error', text: t('kit.gallery.logSamples.notice9') },
  { kind: 'notice', id: '9a', at: nowMs, level: 'warn', code: 'turn_failed_reason', text: '', params: { reason: '400 The model `nope` is not valid (type=invalid_request_error)' } },
  // `turn` is ledger data for block summaries — it renders nothing, by design.
  { kind: 'turn', id: '10', at: nowMs, model: 'claude-opus-5', ms: 21_300 },
];
// One row per attention level, top priority first, so every mark the sidebar can wear shows —
// plus a running pill that also carries the error flag.
// The MCP mark's three looks: servers (p1), a server missing its variable (p4), none (p5); the
// unbound p2 has no checkout to read, so no mark. In the tree every row carries the «Посіпака»
// link: bright on p1, where it is active, faint on the rest.
const railProjects: { project: RailProject; active: boolean; attention: Attention; workspaceId: string; mcp?: McpRailEntry; minion?: boolean }[] = [
  {
    project: { id: 'p1', name: 'api-gateway', state: 'bound' },
    active: true,
    attention: { ...NO_ATTENTION, input: 1, running: 3 },
    workspaceId: 'w1',
    minion: true,
    mcp: { servers: [{ name: 'project-docs', seenBy: ['omp', 'claude'], unset: [] }, { name: 'playwright', seenBy: ['omp', 'claude', 'codex'], unset: [] }], hidden: [], errors: [] },
  },
  { project: { id: 'p2', name: 'web client', state: 'unbound' }, active: false, attention: NO_ATTENTION, workspaceId: 'w1' },
  { project: { id: 'p3', name: 'billing', state: 'orphan' }, active: false, attention: { ...NO_ATTENTION, running: 12, error: 1 }, workspaceId: 'w2' },
  {
    project: { id: 'p4', name: 'docs site', state: 'bound' },
    active: false,
    attention: { ...NO_ATTENTION, error: 1, result: 1 },
    workspaceId: 'w2',
    mcp: { servers: [{ name: 'dev-db', seenBy: ['omp', 'claude'], unset: ['DEV_DB_RO_URL'] }], hidden: ['figma'], errors: [] },
  },
  {
    project: { id: 'p5', name: 'mobile', state: 'bound' },
    active: false,
    attention: { ...NO_ATTENTION, result: 2 },
    workspaceId: 'w2',
    mcp: { servers: [], hidden: [], errors: [] },
  },
  {
    project: { id: 'p6', name: 'search', state: 'bound' },
    active: false,
    attention: { ...NO_ATTENTION, proposal: 2, running: 1 },
    workspaceId: 'w2',
  },
];

// One coloured, one not, so both dot states show. The ids are what KSelect's pair form
// carries below — a filter keyed by the NAME breaks the day a second «Особисте» appears.
const galleryWorkspaces = [
  { id: 'w1', name: t('kit.gallery.workspace.kermanych'), color: '#ff563c' },
  { id: 'w2', name: t('kit.gallery.workspace.personal') },
];
const wsActive = ref('w1');
const wsExpanded = ref(['w1', 'w2']);
const wsDropTarget = ref('');
// The dragged id lives here rather than in dataTransfer because `getData()` is unreadable
// during `dragover` — exactly the reason KRailItem emits the id from `dragstart`.
const wsDragged = ref('');

function onWsSelect(id: string) {
  wsActive.value = id;
  lastAction.value = `select: ${id}`;
}
function onWsToggle(id: string) {
  wsExpanded.value = wsExpanded.value.includes(id)
    ? wsExpanded.value.filter((x) => x !== id)
    : [...wsExpanded.value, id];
  lastAction.value = `toggle: ${id}`;
}
function onWsDrop(id: string) {
  lastAction.value = wsDragged.value ? `drop: ${wsDragged.value} -> ${id}` : `drop: ${id}`;
  wsDropTarget.value = '';
  wsDragged.value = '';
}

// The row menu as the sidebar opens it (docs/specs/2026-12-12-sidebar-item-menu.md) — the
// workspace rows are only here in the preview build, which has no cloud workspaces. A pick only
// names itself in the caption below.
const galleryMenu = ref<{ rowId: string; label: string; entries: RowMenuEntry[]; request: RowMenuRequest } | undefined>();
function galleryProjectMenu(p: RailProject): RowMenuEntry[] {
  return projectMenu({ state: p.state, hasFolder: p.state !== 'unbound', canMove: true, mac: IS_MAC, pulling: false }, t);
}
function openGalleryMenu(rowId: string, label: string, request: RowMenuRequest, entries: RowMenuEntry[]) {
  // A second press of the same «⋮» closes the menu: the press itself is not «outside» it.
  if (galleryMenu.value?.rowId === rowId && request.opener) {
    closeGalleryMenu(false);
    return;
  }
  galleryMenu.value = { rowId, label, entries, request };
}
function closeGalleryMenu(refocus: boolean) {
  const back = galleryMenu.value?.request.focusBack;
  galleryMenu.value = undefined;
  if (refocus) back?.focus();
}
function onGalleryMenuSelect(id: string) {
  lastAction.value = `menu: ${galleryMenu.value?.rowId} -> ${id}`;
  closeGalleryMenu(true);
}

const galleryBranches = ['main', 'develop', 'feat/schema'];
const galleryBranch = ref('main');
const galleryWorkspaceOptions = galleryWorkspaces.map((w) => ({ value: w.id, label: w.name }));
const galleryWorkspace = ref('');
// The searchable form's reason to exist, in miniature: labels sharing every leading word, so
// prefix type-ahead is useless and a substring search is the only way in. Real ids as values —
// `filterByQuery` searches those too, which is how a pinned snapshot is found by its date.
const galleryModelOptions = [
  { value: 'claude-opus-4-1', label: 'Claude Opus 4.1' },
  { value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
  { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 · claude-haiku-4-5-20251001' },
];
const galleryModel = ref('');
// Seeded rather than empty: a calendar showcase whose only state is «нічого не вибрано»
// shows neither the selected day nor the today ring.
const galleryDate = ref('2026-09-20');
const lastAction = ref('');
// The split button's sample menu: the real «Нова задача» options, so the gallery shows the
// captions the operator actually reads.
const splitItems = [
  { value: 'task', label: t('agents.board.newTaskModes.task'), caption: t('agents.board.newTaskModes.taskCaption'), icon: 'plus' as const },
  { value: 'deepAnalysis', label: t('agents.board.newTaskModes.deepAnalysis'), caption: t('agents.board.newTaskModes.deepAnalysisCaption'), icon: 'analysis' as const },
];
// The «Async states» chip sample: the composer's effort ladder, frozen mid-save.
const asyncChipOptions = [
  { value: 'medium', label: t('kit.gallery.async.chipMedium') },
  { value: 'high', label: t('kit.gallery.async.chipHigh') },
];
// The gallery panels carry the real detail toolbar, so it drives a real command here too
// — a showcase with a dead button showcases the wrong thing.
const galleryExpandAll = ref<ExpandAllCommand>(EXPAND_ALL_NONE);
function onGalleryExpandAll(on: boolean): void {
  galleryExpandAll.value = nextExpandAll(galleryExpandAll.value, on);
}
function onSend(text: string) { lastAction.value = `send: ${text}`; }
function onAnswer(res: RpcExtensionUIResponse) { lastAction.value = `answer: ${JSON.stringify(res)}`; }
function onStop() { lastAction.value = 'stop'; }
function onRestart() { lastAction.value = 'restart'; }
function onContinue() { lastAction.value = 'continue'; }
// The panel demo carries a live effort chip, so the pick is reported like every other action
// here: these sample sessions are plain objects, and a chip that swallowed the choice would
// be showing a control that does nothing.
function onPanelEffort(level: ThinkingLevel) { lastAction.value = `effort: ${level}`; }

// The «Аналітика» samples (docs/specs/2026-11-07-developer-analytics.md, decision 10): two
// weeks of spend on four models, and a working week that starts late and runs into the
// evening. Deterministic, so the gallery reads the same on every open; the legend toggles live.
const analyticsBuckets = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 9, 25 + i)).toISOString());
const ANALYTICS_SAMPLE = [
  { key: 'claude-opus-4', base: 6.2 },
  { key: 'gpt-5-codex', base: 3.1 },
  { key: 'claude-sonnet-4', base: 1.8 },
  { key: ANALYTICS_OTHERS, base: 0.6 },
];
const analyticsHidden = ref<ReadonlySet<string>>(new Set());
const analyticsSeries = computed<AnalyticsBarSeries[]>(() =>
  ANALYTICS_SAMPLE.map((s, i) => ({
    key: s.key,
    label: s.key === ANALYTICS_OTHERS ? t('analytics.others') : s.key,
    color: seriesColor(s.key, i),
    // Weekends (the 6th and 7th day of each week) stay light, as a real fortnight does.
    values: analyticsBuckets.map((_, d) => (d % 7 >= 5 ? 0.15 : 1) * s.base * (1 + ((d * 7 + i * 3) % 5) / 4)),
    off: analyticsHidden.value.has(s.key),
  })),
);
function toggleAnalyticsSeries(key: string): void {
  const next = new Set(analyticsHidden.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  analyticsHidden.value = next;
}
const analyticsRhythm = Array.from({ length: 7 }, (_, d) =>
  Array.from({ length: 24 }, (_, h) => (d < 5 && h >= 10 && h <= 21 ? ((h * 13 + d * 7) % 9) * 600_000 : d === 5 && h >= 12 && h <= 15 ? 900_000 : 0)),
);
</script>

<style scoped lang="scss">
.kit__sidebar { display: flex; flex-direction: column; gap: var(--k-sp-1); max-width: 240px; margin-top: var(--k-sp-4); background: var(--k-surface); border: 1px solid var(--k-line); border-radius: var(--k-r-lg); padding: var(--k-sp-2); }
.kit__cards { display: flex; flex-direction: column; gap: var(--k-sp-2); max-width: 340px; }
.kit__group { margin-top: var(--k-sp-4); }
// The status line's samples: the case, the full line in a session pane's width, its list card.
.kit__status-lines {
  display: grid;
  grid-template-columns: 150px minmax(0, 640px) 300px;
  gap: var(--k-sp-3) var(--k-sp-4);
  align-items: start;
}
.kit__status-line-label { font-size: var(--k-fs-xs); color: var(--k-faint); padding-top: var(--k-sp-3); }
.kit__status-line-full { border: 1px solid var(--k-line); border-radius: var(--k-r); background: var(--k-surface); }
.kit__kanban { display: flex; gap: var(--k-sp-3); align-items: flex-start; }
.kit__kanban > * { flex: 1; max-width: 280px; }
.kit__swatches { display: flex; flex-wrap: wrap; gap: var(--k-sp-3); }
.kit__swatch { display: flex; flex-direction: column; gap: var(--k-sp-1); align-items: center; }
.kit__chip { width: 56px; height: 40px; border-radius: var(--k-r); border: 1px solid var(--k-line-strong); }
.kit__swatch-name { font-size: var(--k-fs-xs); color: var(--k-muted); }
.kit__typescale { display: flex; flex-direction: column; gap: var(--k-sp-2); margin-top: var(--k-sp-4); color: var(--k-text); }
.kit__type-tag { font-size: var(--k-fs-xs); color: var(--k-faint); }
.kit__radii { display: flex; gap: var(--k-sp-3); margin-top: var(--k-sp-4); }
.kit__radius { width: 72px; height: 48px; background: var(--k-surface); border: 1px solid var(--k-line-strong); display: flex; align-items: center; justify-content: center; font-size: var(--k-fs-xs); color: var(--k-muted); }
.kit {
  max-width: 960px;
  margin: 0 auto;
  padding: 48px 40px 96px;
  background: var(--k-canvas);
  color: var(--k-text);
}

.kit__masthead {
  margin-bottom: 40px;
}

.kit__eyebrow {
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.kit__title {
  margin: 10px 0 0;
  font-family: var(--k-font-ui);
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.kit__lede {
  margin: 12px 0 0;
  max-width: 560px;
  color: var(--k-muted);
  font-size: 14px;
  line-height: 1.65;
}

.kit__section {
  padding: 24px 0;
  border-top: 2px solid var(--k-line-strong);
}

.kit__label {
  font-family: var(--k-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--k-muted);
  margin-bottom: 18px;
}

// Spacing only — the chip's size and colour belong to KKbd, which is the point of the sample.
.kit__kbd {
  margin-left: var(--k-sp-2);
}

.kit__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;

  &--fields {
    align-items: flex-start;
  }
}

// Same sizing as KDiffView's header: the drawn icon at the icon-button's step, a hairline
// between the ± and the three-way toggle.
.kit__view-icon { --k-icon-size: var(--k-icon-md); }
.kit__view-sep {
  width: 1px;
  height: 18px;
  background: var(--k-line-strong);
}
.kit__view-frame {
  height: 220px;
  margin-top: var(--k-sp-3);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  overflow: hidden;
}
.kit__view-source {
  margin: 0;
  padding: var(--k-sp-3);
  overflow: auto;
  font-size: var(--k-fs-xs);
  line-height: 18px;
  color: var(--k-text);
  background: var(--k-bg);
}
.kit__caption {
  margin-top: 14px;
  font-size: 11px;
  color: var(--k-muted);
}

.kit__async-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--k-sp-4);
  align-items: start;
}

// The real bar sits along the header's bottom edge; here a framed strip stands in for it.
.kit__async-bar {
  position: relative;
  height: 34px;
  margin-top: var(--k-sp-3);
  border: 1px solid var(--k-line);
}

.kit__update {
  display: grid;
  grid-template-columns: 130px 1fr 1fr;
  gap: var(--k-sp-4);
  align-items: start;
  padding: var(--k-sp-2) 0;
  border-top: 1px solid var(--k-line);
  font-size: var(--k-fs-sm);
}

.kit__status {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 200px;
}

.kit__legend {
  margin-top: var(--k-sp-3);
}

.kit__status-name {
  font-size: 13px;
}

.kit__modal-copy {
  margin: 16px 0 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--k-muted);
}

.kit__panels {
  display: flex;
  flex-direction: column;
  max-width: 640px;
}

.kit__panels > * + * {
  margin-top: -1px; // dock panels on a shared 2px rule
}

// «Анкета рішень» stands its list beside the open question from 840px of its own width.
.kit__panels--wide {
  max-width: 1100px;
  margin-top: 16px;
}

.kit__logblocks {
  max-width: 640px;
  padding: 16px;
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
}
.kit__tool-commands { margin-top: 10px; }

.kit__rail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 44px;
}

// The workspace tree is drawn at the sidebar's real expanded width — .kit__rail above is
// the 44px minified rail, and a group header collapsed to that is unreadable.
.kit__ws-tree {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 240px;
  margin-top: 20px;
}

.kit__statusbar-wrap {
  margin-top: 20px;
  max-width: 640px;
  border: 1px solid var(--k-line-strong);
  border-top: none;
}

.kit__cell-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.kit__cell-actions {
  display: inline-flex;
  gap: 4px;
  justify-content: flex-end;
}

// running — accent strip on the row's leading edge (via KTable rowClass).
.kit__table :deep(tr.kit__row--running td:first-child) {
  box-shadow: inset 2px 0 0 0 var(--k-accent);
}
</style>
