<template>
  <q-layout view="hHh Lpr fFf" class="shell">
    <!-- LEFT SIDEBAR — first-run checklist + workspaces/projects + collapse toggle (v3 section 07).
         Focus mode takes it off screen entirely (the header's ⛶ / ⌘\); «« / »» only changes its
         width, and leaving focus mode brings back whichever width was set. -->
    <q-drawer :model-value="!focusMode" side="left" :width="collapsed ? 76 : 264" :breakpoint="0" class="shell__sidebar">
      <div class="shell__side-inner" :class="{ 'shell--min': minified }">
        <!-- FIRST-RUN CHECKLIST — stays until the account dismisses it (stores/onboarding.ts).
             Its hint doubles as a progress read (done/total); the row opens the modal. -->
        <KNavItem
          v-if="onb.sidebarVisible"
          :label="t('onboarding.checklist.navLabel')"
          icon="start"
          :hint="onbCountKnown ? t('onboarding.checklist.stepCount', { done: onb.doneCount, total: onb.totalCount }) : '\u00a0'"
          :tip="minified ? t('onboarding.checklist.navLabel') : undefined"
          :active="onb.open"
          @click="onb.show()"
        />
        <div v-if="onb.sidebarVisible" class="shell__divider"></div>
        <div class="shell__side-label shell__side-label--row">
          <span>{{ t('common.nav.workspaces') }}</span>
          <button
            class="shell__label-add"
            v-tip="t('common.nav.newWorkspace')"
            :aria-label="t('common.nav.newWorkspace')"
            @click="openCreateWorkspace"
          >+</button>
        </div>
        <!-- The tree. Real nested lists rather than a flat run of rows plus role="tree":
             a tree role promises arrow-key navigation this sidebar does not implement,
             while a <ul> inside a <li> states the one fact a screen reader is missing —
             that these projects BELONG to the workspace announced just before them.
             The inner list is named after its workspace, because a bare «list, 3 items»
             does not say whose. KWorkspaceRow's chevron cannot carry aria-controls
             (fallthrough attributes land on the row's root element, not on the button),
             so the containment is what supplies the relationship. -->
        <KSkeleton v-if="sidebarPhase === 'skeleton'" class="shell__projects-skeleton" variant="rows" :rows="4" />
        <ul v-else-if="sidebarPhase === 'ready'" class="shell__projects">
          <!-- The drop target is the whole GROUP, not just its header row. Groups are
               expanded by default, so an open workspace's projects occupy most of what the
               user reads as «that workspace» and the thin header is the smaller part of it;
               a release onto the obvious half must not silently do nothing. Bound on the
               <li> rather than on KWorkspaceRow so the header and the list are ONE target
               and one `relatedTarget` boundary — crossing from the row into its own project
               list is then not a leave at all, which is the same child-boundary problem the
               guard already solves for the row's chevron. The highlight cannot smear: only
               KWorkspaceRow styles `dropTarget`, so it renders on the header alone. -->
          <li
            v-for="group in tree"
            :key="group.workspace.id"
            class="shell__group"
            @dragover="onDragOver($event, group.workspace.id)"
            @dragleave="onDragLeave($event, group.workspace.id)"
            @drop.prevent="onDrop(group.workspace.id)"
          >
            <KWorkspaceRow
              :workspace="group.workspace"
              :active="isWorkspaceActive(group.workspace.id)"
              :expanded="isExpanded(group.workspace.id)"
              :attention="workspaceAttention(group.workspace.id)"
              :drop-target="dropTargetId === group.workspace.id"
              :menu-open="rowMenu?.kind === 'workspace' && rowMenu.id === group.workspace.id"
              draggable
              @select="onWorkspaceSelect(group.workspace.id)"
              @toggle="toggleWorkspace(group.workspace.id)"
              @menu="openRowMenu({ kind: 'workspace', id: group.workspace.id, label: group.workspace.name }, $event)"
              @dragstart="draggingWorkspaceId = $event"
              @dragend="onDragEnd"
            />
            <ul
              v-if="isExpanded(group.workspace.id)"
              class="shell__group-items"
              :aria-label="t('common.nav.workspaceProjects', { name: group.workspace.name })"
            >
              <li
                v-for="p in sidebarProjects.byWorkspace.get(group.workspace.id) ?? []"
                :key="p.id"
                :class="{ 'shell__item--pending': moving.busyFor(p.id) }"
                :aria-busy="moving.busyFor(p.id) || undefined"
              >
                <KRailItem
                  :project="p"
                  indent
                  :active="p.id === store.selectedProjectId"
                  :attention="rowAttention(p.id)"
                  :minion="minionProjects.has(p.id)"
                  minion-link
                  :mcp="mcpSummary.summary[p.id]"
                  mcp-link
                  :draggable="hasCloudList && !moving.busyFor(p.id)"
                  menu
                  :menu-open="rowMenu?.kind === 'project' && rowMenu.id === p.id"
                  @click="selectProject(p.id)"
                  @minion="openMinion(p.id)"
                  @open-mcp="openMcp(p.id)"
                  @menu="openRowMenu({ kind: 'project', id: p.id, label: p.name, state: p.state }, $event)"
                  @dragstart="draggingProjectId = $event"
                  @dragend="onDragEnd"
                />
              </li>
            </ul>
          </li>
          <li v-if="sidebarProjects.ungrouped.length" class="shell__group">
            <div id="shell-local-only" class="shell__side-label shell__side-label--sub">
              <span>{{ localOnlyLabel }}</span>
            </div>
            <ul class="shell__group-items" aria-labelledby="shell-local-only">
              <li v-for="p in sidebarProjects.ungrouped" :key="p.id">
                <KRailItem
                  :project="p"
                  indent
                  :active="p.id === store.selectedProjectId"
                  :attention="rowAttention(p.id)"
                  :minion="minionProjects.has(p.id)"
                  minion-link
                  :mcp="mcpSummary.summary[p.id]"
                  mcp-link
                  menu
                  :menu-open="rowMenu?.kind === 'project' && rowMenu.id === p.id"
                  @click="selectProject(p.id)"
                  @minion="openMinion(p.id)"
                  @open-mcp="openMcp(p.id)"
                  @menu="openRowMenu({ kind: 'project', id: p.id, label: p.name, state: p.state }, $event)"
                />
              </li>
            </ul>
          </li>
        </ul>
        <!-- The rows' «⋮» / right-click menu (docs/specs/2026-12-12-sidebar-item-menu.md): one for
             the whole tree, filled for the row that asked. -->
        <KRowMenu
          :open="!!rowMenu"
          :entries="rowMenuEntries"
          :anchor="rowMenu?.request.anchor"
          :opener="rowMenu?.request.opener"
          :label="rowMenu?.label ?? ''"
          @select="onRowMenuSelect"
          @close="closeRowMenu"
        />
        <div class="shell__side-foot">
          <button
            class="shell__toggle"
            v-tip="collapsed ? t('common.nav.expandPanel') : t('common.nav.collapsePanel')"
            :aria-label="collapsed ? t('common.nav.expandPanel') : t('common.nav.collapsePanel')"
            @click="collapsed = !collapsed"
          >{{ collapsed ? '»' : '«' }}</button>
        </div>
      </div>
    </q-drawer>

    <!-- TOP BAR — brand, focus toggle, project switcher + segmented view nav + app actions (v3).
         The version lives under Settings → «Загальне», not here: this row is where the
         operator reads where they are, and the switcher needs the room. -->
    <q-header class="shell__header">
      <div class="shell__brand">
        <svg class="shell__mark" viewBox="0 0 1024 1024" aria-hidden="true">
          <rect width="1024" height="1024" rx="200" fill="#12110f" />
          <path d="M244 214 L344 214 L642 512 L344 810 L244 810 L244 730 L462 512 L244 294 Z" fill="#ff563c" />
          <rect x="636" y="726" width="300" height="84" fill="#f3f2f2" />
        </svg>
        <span class="shell__logo">{{ t('common.nav.logo') }}</span>
        <!-- FOCUS MODE — hides the left sidebar so the work area takes the screen; the footer
             stays. Here rather than in the sidebar because the sidebar is what it hides: the
             way back has to be where the way in was. Ctrl/⌘ \ does the same. -->
        <KIconButton
          class="shell__focus"
          :active="focusMode"
          :aria-pressed="focusMode"
          :title="t('common.nav.focusMode')"
          @click="toggleFocusMode"
        ><KIcon name="focus" /></KIconButton>
        <!-- Where the operator is, and the way to anywhere else — always on screen, the only
             project list in focus mode (spec docs/specs/2026-10-29-agents-tab-and-focus-mode.md). -->
        <KProjectSwitcher
          :groups="switcherGroups"
          :ungrouped="sidebarProjects.ungrouped"
          :ungrouped-label="localOnlyLabel"
          :project-id="store.selectedProjectId"
          :workspace-id="store.selectedWorkspaceId"
          :attention-of="rowAttention"
          :workspace-attention="workspaceAttention"
          :minion="minionProjects"
          :outside="outsideAttention"
          :empty-label="t('common.nav.switcherEmpty')"
          :all-projects-label="(name: string) => t('common.nav.switcherAllProjects', { name })"
          :menu-label="t('common.nav.switcher')"
          :outside-hint="outsideHint"
          @select-project="selectProject"
          @select-workspace="selectWorkspace"
        />
      </div>
      <KTopNav
        class="shell__nav"
        :model-value="topView"
        :options="topOptions"
        @update:model-value="goView"
      />
      <div class="shell__actions">
        <!-- The voice conversation, wherever the operator is (docs/specs/2026-11-02-voice-conversation.md,
             decision 8): its session and time, the session one click away, 🔇 and «Завершити». -->
        <div v-if="voice.bar" class="shell__voice mono" role="status">
          <button
            type="button"
            class="shell__voice-open"
            v-tip="t('voice.pillOpen')"
            :aria-label="t('voice.pill', { name: voiceSessionName })"
            @click="openVoiceSession"
          >
            <KIcon class="shell__voice-icon" :name="voice.bar.muted ? 'micOff' : 'mic'" />
            <span class="shell__voice-name">{{ voiceSessionName }}</span>
            <span class="shell__voice-time">{{ voiceClock }}</span>
          </button>
          <KIconButton
            :active="voice.bar.muted"
            :disabled="voice.bar.phase !== 'live'"
            :title="voice.bar.muted ? t('kit.voiceBar.unmute') : t('kit.voiceBar.mute')"
            @click="voice.toggleMute()"
          ><KIcon class="shell__voice-icon" name="micOff" /></KIconButton>
          <KIconButton :loading="voice.bar.phase === 'ending'" :title="t('kit.voiceBar.end')" @click="void voice.end()">✕</KIconButton>
        </div>
        <!-- OMP LOGIN REQUIRED — omp, which runs «Керманич» and Kermanych's AI functions, is
             signed out on this machine (stores/omp-check.ts). Present only then; its tooltip
             names the command, a click asks again after the operator has logged in. -->
        <button
          v-if="ompCheck.signedOut"
          type="button"
          class="shell__signin mono"
          role="alert"
          v-tip="signInHint"
          :aria-label="`${t('common.nav.aiLoginRequired')}. ${signInHint}`"
          @click="ompCheck.recheck()"
        ><span aria-hidden="true">⚠</span> {{ t('common.nav.aiLoginRequired') }}</button>
        <!-- «Кімната відпочинку», a one-minute break game (docs/specs/2026-11-18-nail-hammer-minigame.md):
             a labelled button rather than a bare icon, so the break is found without hovering. The
             dot: a colleague's room waits for players (docs/specs/2026-11-23-lounge-multiplayer.md,
             decision 5). -->
        <button
          type="button"
          class="shell__break mono"
          :class="{ 'shell__break--on': nailGame.open }"
          :aria-pressed="nailGame.open"
          :title="lounge.waiting ? t('nailGame.lounge.waitingDot') : undefined"
          @click="nailGame.show()"
        >{{ t('nailGame.open') }}<i v-if="lounge.waiting" class="shell__break-dot" :aria-label="t('nailGame.lounge.waitingDot')" /></button>
        <!-- «Надіслати відгук» (docs/specs/2026-11-13-feedback-form.md): always on screen, so a
             bug can be reported from the screen it happened on. -->
        <KIconButton :title="t('feedback.open')" :active="feedback.open" @click="feedback.show()"><KIcon name="feedback" /></KIconButton>
        <!-- ONE gear, into pages/SettingsPage.vue. It used to be three controls —
             a workspace ⚙, a project ⚙ and a `$` for the `.env` — each opening its
             own modal; the settings screen holds all three behind a scope switcher,
             so the cluster no longer has to grow a button per scope. The target
             follows the sidebar selection, which is the scope the operator is
             already looking at. -->
        <KIconButton
          :active="route.name === 'settings'"
          :title="settingsHint"
          @click="openSettings"
        >⚙</KIconButton>
        <!-- Theme toggle. Stays in the shell rather than moving into the settings
             screen with the rest of the app scope: it is a one-click answer to
             glare, and «Загальне» carries the same control for whoever looks for it
             where settings live. The glyph names the theme the click moves TO. -->
        <KIconButton
          :title="themeToggleTitle"
          @click="onThemeToggle"
        >{{ themeToggleGlyph }}</KIconButton>
        <!-- Language toggle — twin of the theme toggle beside it: a one-click
             screen preference (uk↔en), also carried by «Загальне» settings. The
             code names the language the click moves TO. -->
        <KIconButton
          :title="locale === 'uk' ? t('common.nav.langEn') : t('common.nav.langUk')"
          @click="onLangToggle"
        >{{ locale === 'uk' ? 'EN' : 'UK' }}</KIconButton>
      </div>
      <KProgressBar :active="activity.barVisible" />
    </q-header>

    <!-- PAGE -->
    <q-page-container>
      <!-- The router view, flanked by the file-manager dock — a shell-level panel (VS Code /
           Zed style) showing the selected session's worktree. It docks left of or right of
           the page, toggled from the footer, and persists across views. Under both sits the
           integrated terminal panel, as in an IDE: it takes its height from the work area. -->
      <div class="shell__main">
        <!-- A downloaded app update: «What's new» and «Restart». Empty otherwise. -->
        <AppUpdateBanner />
        <div ref="workareaEl" class="shell__workarea">
          <template v-if="store.fileManagerVisible && store.fileManagerSide === 'left'">
            <KFileManager class="shell__fm shell__fm--left" :style="{ width: `${fmLeft.size.value}px` }" />
          <div
            class="shell__fm-resizer shell__fm-resizer--left"
            :class="{ 'shell__fm-resizer--on': fmLeft.resizing.value }"
            role="separator"
            aria-orientation="vertical"
            :aria-label="t('common.nav.fileManagerResize')"
            :aria-valuenow="Math.round(fmLeft.size.value)"
            :aria-valuemin="FM_MIN"
            tabindex="0"
            v-tip="t('common.nav.fileManagerResizeTip')"
            @pointerdown="fmLeft.startResize"
            @keydown="fmLeft.onKeydown"
          ></div>
          </template>
          <div class="shell__page">
            <router-view />
          </div>
          <template v-if="store.fileManagerVisible && store.fileManagerSide === 'right'">
          <div
            class="shell__fm-resizer shell__fm-resizer--right"
            :class="{ 'shell__fm-resizer--on': fmRight.resizing.value }"
            role="separator"
            aria-orientation="vertical"
            :aria-label="t('common.nav.fileManagerResize')"
            :aria-valuenow="Math.round(fmRight.size.value)"
            :aria-valuemin="FM_MIN"
            tabindex="0"
            v-tip="t('common.nav.fileManagerResizeTip')"
            @pointerdown="fmRight.startResize"
            @keydown="fmRight.onKeydown"
          ></div>
            <KFileManager class="shell__fm shell__fm--right" :style="{ width: `${fmRight.size.value}px` }" />
          </template>
        </div>
        <KTerminalPanel v-if="terminal.panelVisible" />
      </div>
    </q-page-container>

    <!-- STATUS BAR — a VS Code-style footer: the account with its plan spend, then git pull and
         the current branch for the selected repo. There is deliberately no Push: work leaves the
         machine through the PR flow only, never as a blind push of whatever branch the project
         repo sits on. -->
    <q-footer class="shell__footer">
      <!-- Account, at the bar's left edge under the sidebar it used to close: avatar, name over
           plan spend. One row per authenticated provider (in practice one), each window a
           percent of its rolling quota — the only unit providers meter plans in. -->
      <div class="shell__user">
        <KUserButton
          class="shell__account"
          :label="accountLabel"
          :avatar-url="auth.profile?.avatarUrl"
          :title="accountHint"
          @click="goSettings('app-account')"
        />
        <div class="shell__account-meta">
          <span class="shell__account-name">{{ accountName }}</span>
          <div
            v-for="p in planLines"
            :key="p.provider"
            v-tip="p.hint"
            class="shell__account-plan mono"
          >
            <span v-if="planLines.length > 1" class="shell__plan-provider">{{ p.provider }}</span>
            <span
              v-for="w in p.windows"
              :key="w.id"
              class="shell__plan-window"
              :class="{
                'shell__plan-window--warn': w.used >= 80 && w.used < 95,
                'shell__plan-window--hot': w.used >= 95,
              }"
            >{{ w.short }} {{ w.percent }}</span>
          </div>
        </div>
      </div>
      <!-- File-manager dock, left: shows the selected session's files between the sidebar and
           the page. Clicking it again collapses the dock. -->
      <button
        type="button"
        class="shell__foot-btn shell__foot-btn--icon"
        :class="{ 'shell__foot-btn--on': store.fileManagerVisible && store.fileManagerSide === 'left' }"
        v-tip="t('common.nav.fileManagerLeft')"
        :aria-label="t('common.nav.fileManagerLeft')"
        :aria-pressed="store.fileManagerVisible && store.fileManagerSide === 'left'"
        @click="store.toggleFileManager('left')"
      ><span aria-hidden="true">◧</span></button>
      <!-- Integrated terminal: the bottom panel with the selected project's shells. -->
      <button
        type="button"
        class="shell__foot-btn shell__foot-btn--icon shell__foot-btn--term"
        :class="{ 'shell__foot-btn--on': terminal.panelVisible }"
        v-tip="t('common.nav.terminal')"
        :aria-label="t('common.nav.terminal')"
        :aria-pressed="terminal.panelVisible"
        @click="toggleTerminal"
      ><span aria-hidden="true">&gt;_</span></button>
      <button
        type="button"
        class="shell__foot-btn"
        :disabled="!isBound || syncing"
        :aria-busy="syncing || undefined"
        v-tip="pullHint"
        :aria-label="isBound && incoming > 0 ? `Pull — ${t('common.nav.pullIncoming', { count: incoming })}` : 'Pull'"
        @click="gitPull()"
      ><KSpinner v-if="syncing" :size="10" /><span v-else class="k-glyph" aria-hidden="true">↓</span> Pull<span
        v-if="isBound && incoming > 0"
        class="shell__foot-badge"
        aria-hidden="true"
      >{{ incoming }} ↓</span></button>
      <!-- The branch the project repo is checked out on — a read-out, not a control: switching
           it here would race the in-place agents that own the checkout. Hidden until the first
           answer, so a slow api never flashes a wrong name. -->
      <span
        v-if="isBound && branch !== null"
        class="shell__foot-branch"
        v-tip="t('common.nav.branchTip')"
        :aria-label="`${t('common.nav.branchTip')}: ${branchLabel}`"
      ><KIcon name="worktree" class="shell__foot-branch-icon" /><span class="shell__foot-branch-name">{{ branchLabel }}</span></span>
      <!-- Re-reads the git status above (branch, Pull badge) on demand — local reads only,
           like `git status`; the remote is still fetched by the slow poll and on Pull. -->
      <button
        type="button"
        class="shell__foot-btn"
        :disabled="!isBound || refreshing"
        :aria-busy="refreshing || fetchingGit || undefined"
        v-tip="t('common.nav.refreshTip')"
        :aria-label="t('common.nav.refreshTip')"
        @click="refreshGitNow()"
      ><span class="k-glyph" :class="{ 'shell__foot-spin': refreshing || fetchingGit }" aria-hidden="true">↻</span></button>
      <span class="shell__foot-spacer"></span>
      <!-- The path is a STATUS read-out that doubles as the way to change it. It
           used to open the directory picker straight from here, which put the
           binding in two places once the settings screen grew its own; the picker
           lives with the rest of the project's «Основне» now, and this jumps
           there. -->
      <button
        v-if="store.selectedProjectId"
        type="button"
        class="shell__foot-btn shell__foot-folder"
        v-tip="isBound ? t('common.nav.changeInSettings', { label: contextLabel }) : BIND_HINT"
        :aria-label="isBound ? t('common.nav.changeFolder') : t('common.nav.bindFolder')"
        @click="goSettings('project-basics')"
      >
        <span class="shell__foot-folder-path mono">{{ contextLabel }}</span>
      </button>
      <!-- «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md, decision 7): while it is on,
           an always visible reminder that this computer is reachable from a phone; a click opens
           its section. Tinted when it is on but not reachable (blocked / error). -->
      <button
        v-if="remoteControl.state?.enabled"
        type="button"
        class="shell__foot-btn shell__foot-remote"
        :class="{
          'shell__foot-remote--warn': remoteControl.state.phase === 'blocked',
          'shell__foot-remote--bad': remoteControl.state.phase === 'error',
        }"
        v-tip="remoteTip"
        @click="goSettings('app-remote')"
      ><KSpinner v-if="remoteControl.state.phase === 'starting'" :size="10" />{{
        t('settings.remote.foot.label', { n: remoteControl.state.devices.length }, remoteControl.state.devices.length)
      }}</button>
      <!-- File-manager dock, right: shows the selected session's files past the page. -->
      <button
        type="button"
        class="shell__foot-btn shell__foot-btn--icon"
        :class="{ 'shell__foot-btn--on': store.fileManagerVisible && store.fileManagerSide === 'right' }"
        v-tip="t('common.nav.fileManagerRight')"
        :aria-label="t('common.nav.fileManagerRight')"
        :aria-pressed="store.fileManagerVisible && store.fileManagerSide === 'right'"
        @click="store.toggleFileManager('right')"
      ><span aria-hidden="true">◨</span></button>
    </q-footer>


    <!-- CREATE-WORKSPACE MODAL — the sidebar's two «+» buttons create different things, so
         they get two modals. A workspace is the group AND the team: membership hangs off it,
         which is what the hint below says out loud. -->
    <KModal v-model="createWorkspaceOpen" :title="t('common.nav.newWorkspace')" :persistent="createWorkspaceBusy">
      <div class="shell__form">
        <KField v-model="createWorkspaceName" :label="t('common.nav.nameLabel')" placeholder="AAA" />
        <p class="shell__hint">
          {{ t('common.nav.workspaceFormHint') }}
        </p>
        <p v-if="createError" class="shell__error" role="alert">{{ createError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="createWorkspaceBusy" @click="createWorkspaceOpen = false">{{ t('common.nav.cancel') }}</KBtn>
        <KBtn
          variant="primary"
          :disabled="!canCreateWorkspace"
          :loading="createWorkspaceBusy"
          @click="submitCreateWorkspace()"
        >
          {{ createWorkspaceBusy ? t('common.nav.creating') : t('common.nav.create') }}
        </KBtn>
      </template>
    </KModal>

    <!-- QUICK CREATE-PROJECT MODAL — the wizard's «Швидке створення: без теки на цій машині». A
         project is born in the CLOUD (Requirement 2: any signed-in user may create one and
         becomes its owner) INSIDE a known workspace, which is why the open state is that
         workspace's id rather than a boolean. The local row arrives through POST
         /api/projects/sync and starts out UNBOUND — no directory picker here. -->
    <KModal
      :model-value="createProjectFor !== undefined"
      :title="t('common.nav.newProjectIn', { name: projects.workspaceById.get(createProjectFor ?? '')?.name ?? '' })"
      :persistent="createProjectBusy"
      @update:model-value="createProjectBusy || (createProjectFor = undefined)"
    >
      <div class="shell__form">
        <KField v-model="createName" :label="t('common.nav.nameLabel')" placeholder="my-project" />
        <KField
          v-model="createRemote"
          :label="t('common.nav.gitRemoteLabel')"
          placeholder="git@github.com:org/repo.git"
        />
        <!-- What the project ships (docs/specs/2026-11-03-session-browser-preview.md, decision
             9): back-end and mobile get no session browser and no preview. Defaults to
             «Не визначено»; Settings → Проєкт → «Основне» changes it later. -->
        <KSelect
          v-model="createPlatform"
          :label="t('settings.project.platform')"
          :options="platformPickOptions"
        />
        <p class="shell__hint">
          {{ t('common.nav.projectFormHint') }}
        </p>
        <p v-if="createError" class="shell__error" role="alert">{{ createError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="createProjectBusy" @click="createProjectFor = undefined">{{ t('common.nav.cancel') }}</KBtn>
        <KBtn variant="primary" :disabled="!canCreate" :loading="createProjectBusy" @click="submitCreate()">
          {{ createProjectBusy ? t('common.nav.creating') : t('common.nav.create') }}
        </KBtn>
      </template>
    </KModal>

    <!-- ONBOARDING PROVIDER GATE — one-time choice when the account has no provider stored.
         Not dismissible: the operator MUST pick one. It sets the default launch mode and can be
         changed later in Settings. -->
    <KModal
      :model-value="showOnboarding"
      :title="t('onboarding.provider.title')"
      @update:model-value="() => {}"
    >
      <div class="shell__form">
        <p class="shell__hint">
          {{ t('onboarding.provider.blurb') }}
        </p>
        <!-- One row per provider, stacked: three side-by-side cards left each hint a word or two
             per line in the 440px modal. A radio group, so the choice reads as one of three. -->
        <div class="shell__runtime-picker" role="radiogroup" :aria-label="t('onboarding.provider.title')">
          <button
            v-for="opt in providerOptions"
            :key="opt.value"
            type="button"
            role="radio"
            class="shell__runtime-option"
            :class="{ 'shell__runtime-option--selected': onboardingChoice === opt.value }"
            :aria-checked="onboardingChoice === opt.value"
            @click="onboardingChoice = opt.value"
          >
            <span class="shell__runtime-option-mark" aria-hidden="true" />
            <span class="shell__runtime-option-text">
              <span class="shell__runtime-option-name mono">{{ opt.label }}</span>
              <span class="shell__runtime-option-hint">{{ opt.hint }}</span>
            </span>
          </button>
        </div>

        <!-- OMP CHECK — every choice uses omp for Kermanych's AI functions, so omp is asked once
             when the gate opens. Advisory: it never blocks the choice (the operator may be
             about to install or sign in); it names the one command that repairs it. The note
             and the check's verdict share one box: the verdict is about what the note says. -->
        <div class="shell__runtime-note">
          <p class="shell__hint">{{ t('onboarding.provider.ompNote') }}</p>
          <p v-if="ompChecking" class="shell__runtime-status">
            <KSpinner :size="10" />
            {{ t('onboarding.provider.checking') }}
          </p>
          <p v-else-if="ompProblem" class="shell__error" role="alert">{{ ompProblem }}</p>
          <p v-else-if="ompOk" class="shell__runtime-status">
            <span class="shell__runtime-status-dot" aria-hidden="true" />
            {{ t('onboarding.provider.ready') }}
          </p>
        </div>
      </div>
      <template #controls>
        <KBtn
          variant="primary"
          :disabled="!onboardingChoice"
          :loading="onboardingBusy"
          @click="submitOnboarding()"
        >
          {{ t('onboarding.provider.confirm') }}
        </KBtn>
      </template>
    </KModal>

    <!-- FIRST-RUN CHECKLIST — the «Розпочати» walk-through once a project is bound here
         (design/onboarding.html). Every card routes to its surface on its own. -->
    <OnboardingChecklist />

    <!-- PROJECT WIZARD — hosted once and opened through the onboarding store: the sidebar's
         «+», the welcome screen, the board's first «Запустити» and Settings' binding of an
         unbound project (docs/specs/2026-11-18-first-run-and-project-wizard.md). Keyed by the
         open, so each one starts from step 1. -->
    <ProjectWizard
      v-if="onb.wizard"
      :key="onb.wizardSeq"
      :mode="onb.wizard.mode"
      :workspace-id="onb.wizard.mode === 'create' ? onb.wizard.workspaceId : undefined"
      :project-id="onb.wizard.mode === 'connect' ? onb.wizard.projectId : undefined"
      :done-label="onb.wizard.mode === 'connect' ? onb.wizard.doneLabel : undefined"
      @close="onb.closeWizard()"
      @quick="onWizardQuick"
      @done="onWizardDone"
    />

    <!-- MACHINE RESOURCES CONSENT (spec decision 2). Dismissible, unlike the provider gate:
         Керманич runs without limits, so closing it any way other than the three buttons
         stores nothing and it simply comes back on the next start. -->
    <KModal
      :model-value="!!consent.offer.value"
      :title="t('resourcesConsent.title')"
      width="520px"
      @update:model-value="(v: boolean) => { if (!v) consent.close(); }"
    >
      <div v-if="consent.offer.value" class="shell__form">
        <p class="shell__hint">{{ t('resourcesConsent.blurb') }}</p>
        <p class="shell__hint mono">{{ hardwareLine(t, consent.offer.value) }}</p>
        <table class="shell__limits">
          <tbody>
            <tr v-for="row in consentRows" :key="row.label">
              <td>{{ row.label }}</td>
              <td class="mono">
                {{ row.value }}<span v-if="row.note" class="shell__limits-note"> · {{ row.note }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="consentBusy" @click="decideResources('declined')">
          {{ t('resourcesConsent.notNow') }}
        </KBtn>
        <KBtn variant="secondary" :disabled="consentBusy" @click="configureResources">
          {{ t('resourcesConsent.configure') }}
        </KBtn>
        <KBtn variant="primary" :disabled="consentBusy" @click="decideResources('applied')">
          {{ t('resourcesConsent.apply') }}
        </KBtn>
      </template>
    </KModal>

    <!-- TOAST STACK — transient notifications (errors etc.) -->
    <KToast :toasts="store.toasts" @dismiss="store.dismissToast" />
    <!-- Every destructive action asks here first (lib/confirm.ts). -->
    <KConfirmDialog />
    <!-- A click on an attached image opens it full size here (lib/image-viewer.ts). -->
    <KImageViewer />
    <!-- «Надіслати відгук»: the header icon and Налаштування → «Загальне» open it. -->
    <FeedbackDialog />
    <!-- The task form every screen opens (docs/specs/2026-12-08-unified-task-form.md, decision 9):
         «Агенти», «Дошка», selections, documents, prototypes, findings and ЦТ slips open it through
         stores/task-editor.ts without leaving the screen. -->
    <TaskEditor :model-value="taskEditor.open" :request="taskEditor.request" @update:model-value="taskEditor.setOpen" />
    <!-- «Кімната відпочинку»: the header's button of that name opens it. -->
    <NailGameOverlay />

    <!-- TRACKER MERGE PROMPTS — global on purpose: a shadow task reaches `merged` wherever
         the user happens to be, and the «куди перенести тікет?» question must not depend
         on the board page being open. Renders nothing until such a merge happens. -->
    <JiraMergePrompt />
    <LinearMergePrompt />
    <PlaneMergePrompt />
    <!-- The Менеджмент assistant from anywhere: the character at the left edge, ⌘K, the
         mouse circle, and the overlay they open (docs/specs/2026-11-03-assistant-overlay.md). -->
    <AssistantLauncher />
  </q-layout>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import type { AgentProvider, MachineResources, ResourceDecision } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useProjectDocs } from 'stores/project-docs';
import { useSeen } from 'stores/seen';
import { useMinion } from 'stores/minion';
import { useMcpSummary } from 'stores/mcp-summary';
import { useRemote } from 'stores/remote';
import { usePrLoop } from 'stores/pr-loop';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useNotificationCenter } from 'stores/notification-center';
import { IS_PREVIEW } from '../lib/preview';
import { api } from '../lib/api';
import { track, trackFeature } from '../lib/telemetry';
import { pullSummary } from '../lib/git-pull';
import { isPlatform, MANAGEMENT_DEFAULT_SECTION, MINION_AGENT_ID } from '@kermanych/core';
import { canDropProject, sessionScopedProjectIds } from '../lib/scope';
import { PLATFORM_CHOICES } from '../lib/settings';
import { attentionViews, attentionOutside, describeAttention, levelOf, sumAttention, yourTurnCount, NO_ATTENTION, reuseAttention, type Attention, type AttentionViews } from '../lib/attention';
import { dockBadgeOn } from '../lib/dock';
import { theme, toggleTheme } from '../lib/theme';
import type { KTheme } from '@kermanych/tokens';
import { locale, toggleLocale } from '../lib/locale';
import { isMoveRefusal, moveRefusalText } from '../lib/cloud-errors';
import { installReconcile } from '../lib/reconcile';
import { percent, planWindow, renderWindow } from '../lib/format';
import { until, renderTime } from '../lib/time';
import { useNow } from '../composables/useNow';
import { useSubscriptionUsage } from '../composables/useSubscriptionUsage';
import { hardwareLine, useResourcesConsent } from '../composables/useResourcesConsent';
import { useOmpCheck } from '../stores/omp-check';
import KRailItem, { type RailProject } from 'components/kit/KRailItem.vue';
import KWorkspaceRow from 'components/kit/KWorkspaceRow.vue';
import KRowMenu from 'components/kit/KRowMenu.vue';
import { IS_MAC, MOVE_PREFIX, SETTINGS_PREFIX, moveMenu, projectMenu, shortcutItem, workspaceMenu, type RowMenuEntry, type RowMenuRequest } from '../lib/row-menu';
import { overlayOnScreen } from '../composables/useOverlayOpen';
import { isTyping } from '../lib/typing';
import KTopNav from 'components/kit/KTopNav.vue';
import KProjectSwitcher from 'components/kit/KProjectSwitcher.vue';
import KNavItem from 'components/kit/KNavItem.vue';
import KModal from 'components/kit/KModal.vue';
import KField from 'components/kit/KField.vue';
import KSelect from 'components/kit/KSelect.vue';
import KBtn from 'components/kit/KBtn.vue';
import KToast from 'components/kit/KToast.vue';
import AppUpdateBanner from 'components/AppUpdateBanner.vue';
import KConfirmDialog from 'components/kit/KConfirmDialog.vue';
import KImageViewer from 'components/kit/KImageViewer.vue';
import KProgressBar from 'components/kit/KProgressBar.vue';
import { useActivity } from '../stores/activity';
import KIconButton from 'components/kit/KIconButton.vue';
import { useResizablePanel } from '../composables/useResizablePanel';
import KUserButton from 'components/kit/KUserButton.vue';
import KFileManager from 'components/kit/KFileManager.vue';
import { useFileSource } from '../composables/useFileSource';
import KTerminalPanel from 'components/kit/KTerminalPanel.vue';
import KIcon from 'components/kit/KIcon.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import { useAsyncAction, useKeyedAction, errorText } from '../composables/useAsyncAction';
import { useLoadPhase } from '../composables/useLoadPhase';
import { useTerminal } from 'stores/terminal';
import { useVoice } from 'stores/voice';
import { useResearch } from 'stores/research';
import JiraMergePrompt from 'components/jira/JiraMergePrompt.vue';
import LinearMergePrompt from 'components/linear/LinearMergePrompt.vue';
import PlaneMergePrompt from 'components/plane/PlaneMergePrompt.vue';
import AssistantLauncher from 'components/assistant/AssistantLauncher.vue';
import OnboardingChecklist from 'components/onboarding/OnboardingChecklist.vue';
import ProjectWizard from 'components/onboarding/ProjectWizard.vue';
import { useOnboarding } from 'stores/onboarding';
import FeedbackDialog from 'components/feedback/FeedbackDialog.vue';
import { useFeedback } from 'stores/feedback';
import TaskEditor from 'components/tasks/TaskEditor.vue';
import { useTaskEditor } from 'stores/task-editor';
import NailGameOverlay from 'components/nail-game/NailGameOverlay.vue';
import { useNailGame } from 'stores/nail-game';
import { useLounge } from 'stores/lounge';

// The Kermanych app shell (design-system section 07): project rail, brand header, page
// container, fleet status bar. Two stores back it — `store` (useOrchestrator) owns the LOCAL
// rows and sessions streamed over the socket, `projects` (useProjects) owns the CLOUD project
// list and membership. The rail is the join of the two.
const store = useOrchestrator();
const terminal = useTerminal();
const projects = useProjects();
// ── VOICE CONVERSATION PILL ─────────────────────────────────────────────────
const voice = useVoice();
const research = useResearch();
const voiceSessionName = computed(() => store.sessions.find((s) => s.id === voice.sessionId)?.name ?? '');
const voiceClock = computed(() => {
  const s = Math.floor((voice.bar?.elapsedMs ?? 0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
});
// A research's conversation lives in the avatar's window (docs/specs/2026-11-16-research-mode.md),
// an agent's on «Агенти».
function openVoiceSession(): void {
  const s = store.sessions.find((x) => x.id === voice.sessionId);
  if (!s) return;
  if (s.kind === 'chat') {
    store.selectProject(s.projectId);
    research.open(s.id);
    return;
  }
  store.revealSession(s);
  void router.push({ name: 'agents' });
}
const auth = useAuth();
// Foreground work started through useAsyncAction / trackLoad — drives the top progress bar.
const activity = useActivity();
const board = useBoard();
const projectDocs = useProjectDocs();
const onb = useOnboarding();
const feedback = useFeedback();
const taskEditor = useTaskEditor();
const notifications = useNotificationCenter();
const nailGame = useNailGame();
// Its lobby is joined with the shell, so the dot shows while the game is closed.
const lounge = useLounge();
// Created with the shell, before the socket connects: it listens for the first `snapshot` to
// read «Посіпака»'s state, and for every `minion_update` after it (a pause is announced from any
// screen, so the store cannot wait for the map or «ШІ-команда» to be opened). The sidebar marks
// the projects it is activated for on this machine.
const minion = useMinion();
const minionProjects = computed(() => new Set(minion.state?.projects ?? []));
// The MCP mark beside it (docs/specs/2026-12-02-sidebar-mcp-mark.md): created with the shell so
// the first snapshot reads every bound project's servers.
const mcpSummary = useMcpSummary();
// «Пульт» the same way: created with the shell so the first `snapshot` reads its state and the
// bottom bar can show «Пульт · N телефонів» on any screen (docs/specs/2026-11-24-mobile-remote-control.md,
// decision 7). Not `remote`: that name is a git remote further down.
const remoteControl = useRemote();
// The mark's tooltip: where «Пульт» stands, and the address while it is reachable.
const remoteTip = computed(() => {
  const s = remoteControl.state;
  if (!s) return '';
  const text = t(`settings.remote.phase.${s.phase}`);
  return s.phase === 'on' && s.url ? `${text} · ${s.url}` : text;
});
// Same reason as «Посіпака» above: «Петля після ПР» announces a pause, a PR ready to merge and
// the rest from any screen, so its store listens from the shell's start.
usePrLoop();
const route = useRoute();
const router = useRouter();
const { t, te } = useI18n();

// The left sidebar narrows to a 76px rail to give the board more width; the choice persists
// so a reload keeps the operator's layout. breakpoint:0 means the drawer never self-closes, so
// its model-value — `!focusMode` — is the only thing that shows/hides it.
const collapsed = ref(localStorage.getItem('kermanych.sidebar-collapsed') === '1');
watch(collapsed, (v) => localStorage.setItem('kermanych.sidebar-collapsed', v ? '1' : '0'));

// FOCUS MODE — the sidebar off screen entirely, on every route; the footer stays (account
// limits, terminal, file manager and git are needed mid-task). Independent of `collapsed`:
// leaving focus mode brings back whichever width the operator had. The header switcher is the
// project list meanwhile. Persisted like the width.
// Spec: docs/specs/2026-10-29-agents-tab-and-focus-mode.md, decisions 11–12.
const FOCUS_KEY = 'kermanych.focus-mode';
const focusMode = ref(localStorage.getItem(FOCUS_KEY) === '1');
watch(focusMode, (v) => localStorage.setItem(FOCUS_KEY, v ? '1' : '0'));
function toggleFocusMode(): void {
  focusMode.value = !focusMode.value;
}
// Ctrl/⌘ \ — matched on the PHYSICAL key (`code`), so the Ukrainian layout, where that key
// types «ґ», works too. Unlike ⌘B it fires inside text fields: the composer is where a
// focused operator types, and the chord types nothing there. The one exception is Ctrl+\
// inside the integrated terminal, which is the shell's SIGQUIT and stays the shell's; ⌘\
// never reaches a shell. Capture phase, so the terminal's own keydown handling cannot
// swallow the chord first.
function onFocusHotkey(e: KeyboardEvent): void {
  if (e.code !== 'Backslash' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if (!e.metaKey && (e.target as HTMLElement | null)?.closest?.('.xterm')) return;
  e.preventDefault();
  toggleFocusMode();
}
onMounted(() => window.addEventListener('keydown', onFocusHotkey, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onFocusHotkey, true));

// The rail's WIDTH tweens (css/app.scss transitions the drawer's inline width), but the
// content swap between labels and icons is a `display` switch that no transition can carry,
// so the two are deliberately out of phase. `minified` LEADS a collapse — the labels leave
// before the box narrows, or they would be clipped and reflowed inside a 76px column on the
// way down — and LAGS an expansion, returning once there is room for them and fading in
// (see the shell-reveal animation). One timer, cleared on re-entry, because a second click
// mid-flight must not later minify a sidebar the operator has re-opened.
const REVEAL_MS = 160;
const minified = ref(collapsed.value);
let revealTimer: ReturnType<typeof setTimeout> | undefined;
watch(collapsed, (v) => {
  clearTimeout(revealTimer);
  if (v) {
    minified.value = true;
    railOpen.value = [];
    return;
  }
  revealTimer = setTimeout(() => {
    minified.value = false;
  }, REVEAL_MS);
});
onBeforeUnmount(() => clearTimeout(revealTimer));

// Which workspace groups are FOLDED. Stored as a list of ids because a Set does not
// survive JSON, and stored at all because a fold the reload undoes is not a fold. Absent
// from the list means expanded, so a workspace created on another machine — or one this
// user has just been invited to — arrives open rather than silently hidden.
//
// The payload is VALIDATED, not cast. `raw ? JSON.parse(raw) : []` catches a throw but not
// valid JSON of the wrong shape: the literal string `null` is truthy and parses to `null`,
// as do `true`, `42` and `{}`, and `.includes()` on any of them throws a TypeError inside
// the render function of the layout that wraps every authenticated route — a whiteout no
// in-app action can clear. stores/projects.ts:52-79 validates its sibling key the same way.
const COLLAPSED_KEY = 'kermanych.workspace-collapsed';
const collapsedWorkspaces = ref<string[]>(
  (() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      // A corrupt entry is not worth a blank sidebar; the next toggle overwrites it.
      return [];
    }
  })(),
);

function isFolded(id: string): boolean {
  return collapsedWorkspaces.value.includes(id);
}

// The 76px rail keeps its OWN folds, separate from the full-width ones above. It hides the
// chevron — there is no room for three controls in that column — so the workspace mark is
// the control there: a click scopes to the workspace AND opens or closes its projects (see
// onWorkspaceSelect). Every group starts closed, so the rail is a strip of workspace marks
// and a project tile only shows under the workspace the operator opened. Not persisted, and
// emptied on every collapse: the rail is a glance, and reopening it should read the same way
// each time rather than replay whatever was open last. Sharing the full-width set instead
// would fold the tree the operator reads at full width every time they peeked into the rail.
const railOpen = ref<string[]>([]);

// Keyed on `minified`, not `collapsed`: this decides which ROWS render, and rows must appear
// and disappear in step with the styling that shapes them, not one animation frame apart.
function isExpanded(id: string): boolean {
  return minified.value ? railOpen.value.includes(id) : !isFolded(id);
}

function setRailOpen(id: string, open: boolean): void {
  if (open === railOpen.value.includes(id)) return;
  railOpen.value = open ? [...railOpen.value, id] : railOpen.value.filter((x) => x !== id);
}

// The row lights up when it IS the scope, or when the selected project sits inside it while
// its group is shut — otherwise a project selected before the collapse would leave the rail
// with no highlight at all, since the tile carrying it is not rendered.
function isWorkspaceActive(id: string): boolean {
  return store.selectedWorkspaceId === id && (!store.selectedProjectId || !isExpanded(id));
}

// The ONE place the folded set is written, so the toggle and the selection watcher below
// cannot drift into two persistence paths. The no-op guard matters: the watcher fires on
// every project selection, and without it each one would rewrite localStorage.
function setExpanded(id: string, expanded: boolean): void {
  if (expanded === !isFolded(id)) return;
  collapsedWorkspaces.value = expanded
    ? collapsedWorkspaces.value.filter((x) => x !== id)
    : [...collapsedWorkspaces.value, id];
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedWorkspaces.value));
}

function toggleWorkspace(id: string): void {
  setExpanded(id, isFolded(id));
}

// WHICH GROUP OWNS A PROJECT — the one resolver, used by the watcher below and by the tree's
// offline placement. Two lookups with different sources is how the bug beneath this comment
// comes back: the watcher used to read `projects.byId` alone, which is empty whenever the
// cloud read failed. That was harmless while offline rows sat in a fold-less bucket, and
// became a live failure the moment they moved into real, foldable, persisted groups.
//
// Cloud list first, because it is authoritative when present; the cached map second, because
// it is what remains when the read failed and it is what the offline tree renders from. The
// online tree agrees with the first branch by construction, not by convention:
// groupProjectsByWorkspace places a project by the same `workspaceId` field this reads off
// the same object.
function workspaceOf(projectId: string): string | undefined {
  return projects.byId.get(projectId)?.workspaceId ?? store.projectWorkspace[projectId];
}

// A project can be selected from OUTSIDE the sidebar — the create-project flow below, or the
// notification jump in stores/orchestrator.ts:99, which fires when a local agent finishes and
// keeps firing with Supabase down, because local work never blocks on the cloud. A selection
// landing inside a folded group renders nowhere: the highlight moves to a row the operator
// cannot see, and the workspace row loses its own highlight at the same time, since `:active`
// requires no project to be selected. That is exactly the "selection moves behind the
// operator's back" failure the navigation removal was meant to end, so any selection unfolds
// its own group, whoever caused it. The lookup still misses for a project with no group on
// either side — a local-only row — which has no group to unfold.
watch(
  () => store.selectedProjectId,
  (id) => {
    const workspaceId = id ? workspaceOf(id) : undefined;
    if (!workspaceId) return;
    setExpanded(workspaceId, true);
    if (minified.value) setRailOpen(workspaceId, true);
  },
);

// A Синергія session's one view is «Синергія» (docs/specs/2026-11-06-synergy.md): «Агенти» has
// no row for it. Whatever selects one — a desktop notification, a machine alert, a card on «Карта агентів» — lands on
// that page with the session open, and «Агенти» keeps no selection it cannot draw. The page
// itself switches to the session's project (its `session` query watcher).
watch(
  () => store.selectedSessionId,
  (id) => {
    const s = id ? store.sessions.find((x) => x.id === id) : undefined;
    if (!s?.synergy) return;
    store.selectSession(undefined);
    void router.push({ name: 'synergy', query: { session: s.id } });
  },
);

// A sidebar click changes SCOPE and never navigates (Requirement 5). It used to push
// /agents from any non-project-scoped view, which meant the team board threw the operator
// out the moment they touched the tree; both the board and Агенти read the scope, so there
// is nothing left for a navigation to fix.
function selectProject(id: string): void {
  store.selectProject(id);
}
function selectWorkspace(id: string): void {
  store.selectWorkspace(id);
}
// The «Посіпака» mark on a project row (docs/specs/2026-12-17-sidebar-minion-link.md): the
// project's «Посіпака» page, where it is activated on this machine. `scope=project` because the
// page keeps its scope as local state and may have been left at the workspace or user scope.
function openMinion(id: string): void {
  selectProject(id);
  void router.push({ name: 'ai-team', params: { section: 'agents', item: MINION_AGENT_ID }, query: { scope: 'project' } });
}
// The MCP plug on a project row (docs/specs/2026-12-18-sidebar-mcp-link.md): the project's
// «ШІ-команда» → «MCP-сервери», at the project scope for the same reason as above.
function openMcp(id: string): void {
  selectProject(id);
  void router.push({ name: 'ai-team', params: { section: 'mcp' }, query: { scope: 'project' } });
}
// At full width the row body only scopes and the chevron folds (KWorkspaceRow). In the rail
// the mark is the one control left, so it does both: the click that picks a workspace is also
// the one that shows or hides its projects.
function onWorkspaceSelect(id: string): void {
  selectWorkspace(id);
  if (minified.value) setRailOpen(id, !railOpen.value.includes(id));
}

// DO WE HOLD AN AUTHORITATIVE CLOUD PROJECT LIST? Everything in the sidebar that could state
// a falsehood about where a project lives asks this, and only this: which source the tree is
// built from, whether a missing local row is an orphan, and what the bucket's heading claims.
// One signal for all three, because three answers to one question is how they drift apart.
//
// The signal belongs to the STORE (`listRead`, stores/projects.ts) because it is a fact about
// what the cloud answered, and every local approximation of it was wrong in a real state.
// `projects.projects.length > 0` is satisfied by create()/publish() appending, so one create
// while Supabase recovered would have claimed a one-project cloud list and called seven
// unchecked projects «поза хмарою». A local flag set in onMounted is false for a read that
// resolves later — `remove()` re-reads at :1007 and a refused move re-reads at :1540 —
// leaving an authoritative list in hand and unusable.
const hasCloudList = computed(() => projects.listRead);

// SIDEBAR LOAD PHASE. Local rows arrive with the socket snapshot and the cloud tree with
// projects.load(); until both have answered, an empty or half-built tree would read as «no
// projects». A cached tree is shown as soon as the snapshot is in (refresh, not a load). A
// preview never calls load(), so only the snapshot counts there.
const sidebarPhase = useLoadPhase(
  () => !store.snapshotReceived || (!IS_PREVIEW && !projects.loadSettled && !projects.projectsByWorkspace.length),
);
// «Розпочати» done/total: both inputs (cloud list, local rows) must be in, or the count
// would start low and climb as the reads land.
const onbCountKnown = computed(() => store.snapshotReceived && (IS_PREVIEW || projects.loadSettled));

onMounted(async () => {
  // Socket first: the snapshot, and the project_update events the sync inside load() emits,
  // are how LOCAL rows reach the rail. Connecting afterwards would race those events.
  store.connect();
  // The router guard already keeps this layout signed-in-only, but on a cold start `ready`
  // may still be pending, and useProjects() needs the session for RLS to return any row.
  await auth.ready;
  // The terminal namespace authenticates its handshake with the session token, so it waits
  // for `ready` too. Connecting now, rather than on first open, is what puts the shells that
  // outlived a reload back under their tabs before the operator looks for them.
  terminal.connect();
  // A preview has no cloud (lib/preview.ts): skip the read entirely. Never calling load() is
  // the point — it leaves `listRead` false, so no seeded local row is labelled «поза хмарою»
  // on the strength of a list nobody read, and load()'s prune never runs against one.
  if (IS_PREVIEW) return;
  // load() reads the cloud list and mirrors it into the local registry itself
  // (api.syncProjects(list, true), see stores/projects.ts) — that mirror is what keeps
  // launching possible with Supabase unreachable (Requirement 7). Do not sync again here.
  // It never throws: an unreachable cloud degrades into `offlineError` and the cached list,
  // so the failure has to be read off the store rather than caught.
  await projects.load();
  if (projects.offlineError) {
    store.notify(
      t('common.nav.notifyOffline', { error: projects.offlineError }),
      'error',
      6000,
    );
  }
  // Now the cloud list is in, ask about machine resources. Skipped until the provider gate is
  // settled and down: the gate is answered first, and its watcher below asks the moment it is.
  if (providerSettled.value) void offerResources();
});

// The board store is app-wide now: Агенти renders my backlog cards from it and its «Задачі»
// tab counts them, so it must be live on every route, not only on /#/board. subscribe() is
// idempotent — BoardPage no longer owns this.
onMounted(() => void board.subscribe());
onUnmounted(() => board.unsubscribe());

// «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md, decision 5): main has put the
// shot in the clipboard and brought the window back. It goes on to the agent session opened last,
// on «Агенти», where AgentsPage attaches it; with no such session it stays in the clipboard. The
// avatar's window steps aside, as for any «show me» — the composer is behind it.
const assistantOverlay = useAssistantOverlay();
function onCaptureShot(shot: KermanychCaptureShot): void {
  if (!shot.ok) {
    store.notify(t('capture.noTool', { tools: shot.tools.join(', ') }), 'error', 15_000);
    return;
  }
  const s = store.sessions.find((x) => x.id === store.captureSessionId);
  trackFeature('screen_capture', { into_session: !!s });
  if (!s) {
    store.notify(t('capture.clipboardOnly'), 'info');
    return;
  }
  assistantOverlay.close();
  store.revealSession(s);
  store.captureRequest = { sessionId: s.id, path: shot.path, file: new File([shot.bytes], shot.path.split(/[\\/]/).pop() ?? 'shot.png', { type: 'image/png' }) };
  void router.push({ name: 'agents' });
}
let offCaptureShot: (() => void) | undefined;
onMounted(() => (offCaptureShot = window.kermanych?.capture?.onShot(onCaptureShot)));
onUnmounted(() => offCaptureShot?.());

// Global file-manager toggle. ⌘B / Ctrl+B opens or collapses the worktree dock on whichever
// side it last lived (store.fileManagerSide) — the VS Code binding operators reach for. On
// `window` because the focus is wherever the operator was working; skipped while typing so it
// never steals ⌘B from a contenteditable's bold (HomeTodoWidget), and preventDefault keeps a
// browser/Electron bookmark-bar toggle out of the same key.
function onFileManagerHotkey(e: KeyboardEvent): void {
  if (e.key !== 'b' && e.key !== 'B') return;
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if (isTyping(e.target)) return;
  e.preventDefault();
  store.toggleFileManager(store.fileManagerSide);
}
onMounted(() => window.addEventListener('keydown', onFileManagerHotkey));
onBeforeUnmount(() => window.removeEventListener('keydown', onFileManagerHotkey));

// The dock's width, dragged from the seam it shares with the page (or nudged with the arrows
// once the seam has focus). One remembered width per side, since the seam sits on the dock's
// inner edge: the right dock grows leftwards, the left one rightwards. The page always keeps
// FM_PAGE_MIN, so a wide dock cannot squeeze it away.
const FM_MIN = 240;
const FM_PAGE_MIN = 420;
const workareaEl = ref<HTMLElement | null>(null);
const fmMax = (): number =>
  workareaEl.value ? workareaEl.value.clientWidth - FM_PAGE_MIN : Number.POSITIVE_INFINITY;
const fmLeft = useResizablePanel({
  storageKey: 'kermanych.fileManager.width.left',
  defaultSize: 340,
  min: FM_MIN,
  max: fmMax,
  edge: 'right',
});
const fmRight = useResizablePanel({
  storageKey: 'kermanych.fileManager.width.right',
  defaultSize: 340,
  min: FM_MIN,
  max: fmMax,
  edge: 'left',
});
// Re-clamp once the work area can be measured, and whenever the dock opens or moves.
watch(
  () => [store.fileManagerVisible, store.fileManagerSide] as const,
  () => void nextTick(() => { fmLeft.refresh(); fmRight.refresh(); }),
  { immediate: true },
);

// The integrated terminal (KTerminalPanel). Opening the panel on a bound project that has no
// shell starts one, as VS Code does — the click means «give me a terminal», not «show me an
// empty box». Only once the api's list has answered: before that, «no shell» is unknown.
function toggleTerminal(): void {
  if (terminal.panelVisible) terminal.setPanel(false);
  else showTerminal();
}
// Shows the panel for the selected project, starting its first shell when it has none — the
// footer's toggle when shut, and the row menu's «Термінал», which selects the project first.
function showTerminal(): void {
  terminal.setPanel(true);
  const p = selectedProject.value;
  if (p?.localRepoPath && terminal.loaded && !terminal.projectTerminals(p.id).length) {
    void spawnFromToggle(p.id);
  }
}
// Through the store's per-project spawn guard, so the toggle and the panel's «+» never start
// two shells; the panel draws the pending tab while this runs.
const { run: spawnFromToggle } = useAsyncAction((projectId: string) => terminal.open(projectId));

// Ctrl+` — VS Code's terminal toggle, on every platform (⌘` is macOS's window cycling).
// Matched on the physical key, so it works on a Ukrainian layout too. Not skipped inside
// inputs: the terminal itself is a textarea, and toggling from there is the common case
// (KTerminalView lets this key through instead of sending it to the shell).
function onTerminalHotkey(e: KeyboardEvent): void {
  if (e.code !== 'Backquote' || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  e.preventDefault();
  toggleTerminal();
}
onMounted(() => window.addEventListener('keydown', onTerminalHotkey));
onBeforeUnmount(() => window.removeEventListener('keydown', onTerminalHotkey));

// 0 → n only, and it has to live here for the same reason the mount call does: the store
// rebuilds a channel on every project-set change but SKIPS a set that never had one
// (stores/board.ts:287, `!unsubscribeChannel`), so a user whose first cloud project
// appears mid-session would otherwise get no channel until a reload.
watch(
  () => projects.projects.length,
  (count, prev) => {
    if (count && !prev) void board.subscribe();
  },
);

// What each project's sidebar row reports (lib/attention.ts): who waits for an answer, who
// failed, who runs, which result is unread — in ONE pass over the sessions. Both the project
// rows and the group rows read it, and it has to be a computed rather than a function
// because the tree asks per project on EVERY MainLayout render — every socket session event,
// plus the 30-second useNow tick behind the account plan lines — and a filter-per-project
// there is O(projects × sessions) against a registry that already carries 69 sessions on one
// project.
const seen = useSeen();
// Both views (the summed figures and the project rows' own marks) come from one pass per
// sessions change; a project whose counts did not move keeps its object (lib/attention.ts).
const attention = computed<AttentionViews>((previous) => attentionViews(store.sessions, seen.isUnseen, previous));
const attentionById = computed(() => attention.value.all);

function attentionOf(projectId: string): Attention {
  return attentionById.value.get(projectId) ?? NO_ATTENTION;
}

// The marks beside a project's OWN row — in the sidebar and in the header switcher — leave a
// multi-repo session out (docs/specs/2026-12-05-multi-repo-tasks.md, decision 4 as amended on
// 2026-12-07): it is listed under its workspace only, so the workspace's sum of `attentionById`
// is its one mark, as it is the Dock's.
const attentionShown = computed(() => attention.value.rows);
function rowAttention(projectId: string): Attention {
  return attentionShown.value.get(projectId) ?? NO_ATTENTION;
}

// The Dock icon's number (docs/specs/2026-11-01-dock-attention.md): «ваш хід» summed over every
// project — questions, failures and unread results, the sidebar's marks without «працює». Sent on
// every change and when «Число на іконці» flips; 0 once this shell unmounts (sign-out). The web
// build has no Dock, and no bridge to send it through.
const dockCount = computed(() => (dockBadgeOn.value ? yourTurnCount(sumAttention(attentionById.value.values())) : 0));
watch(dockCount, (n) => window.kermanych?.dock?.setBadge(n), { immediate: true });
onBeforeUnmount(() => window.kermanych?.dock?.setBadge(0));

// Segmented view nav. One table drives the labels, the active segment and the
// push target, so a new view is one row here plus its route record. `section` is
// the record the URL must match — for the nested Менеджмент tab that is the
// PARENT, so all five of its sections light the same segment; `route` is the name
// the click pushes, which for Менеджмент is its default section (a named parent
// with children would render the shell with an empty body).
const VIEWS = [
  { value: 'agents', label: 'common.nav.viewAgents', route: 'agents', section: 'agents' },
  { value: 'board', label: 'common.nav.viewBoard', route: 'board', section: 'board' },
  { value: 'synergy', label: 'common.nav.viewSynergy', route: 'synergy', section: 'synergy' },
  // Right after «Синергія» (docs/specs/2026-12-02-testing-scenarios.md): one record, no children.
  { value: 'testing', label: 'common.nav.viewTesting', route: 'testing', section: 'testing' },
  {
    value: 'management',
    label: 'common.nav.viewManagement',
    route: MANAGEMENT_DEFAULT_SECTION,
    section: 'management',
  },
  // Right after Менеджмент, per the same rule: `route` is the name a click pushes and
  // `section` is what route.matched lights. «ШІ-команда» is one record, so both are its
  // own name — a bare push lands on the default section (aiTeamSection()).
  {
    value: 'ai-team',
    label: 'common.nav.viewAiTeam',
    route: 'ai-team',
    section: 'ai-team',
  },
  // Last, after «ШІ-команда» (docs/specs/2026-11-07-developer-analytics.md, decision 2): one
  // record with no children, so `route` and `section` are both its own name.
  {
    value: 'analytics',
    label: 'common.nav.viewAnalytics',
    route: 'analytics',
    section: 'analytics',
  },
] as const;
const topOptions = computed(() => VIEWS.map((v) => ({ value: v.value, label: t(v.label) })));
// Anything outside the table — /kit, /settings — selects NO segment. It used to
// fall back to «Агенти», which put a highlight on a view the operator was not
// looking at: on Налаштування that reads as «you are on Агенти», and the one
// control that could correct it is the highlight itself. KTopNav renders an
// unmatched value by hiding its thumb and parking the tab stop on the first
// segment, so the strip stays usable while claiming nothing.
const topView = computed(
  () => VIEWS.find((v) => route.matched.some((r) => r.name === v.section))?.value ?? '',
);
function goView(v: string): void {
  const name = VIEWS.find((x) => x.value === v)?.route ?? 'agents';
  if (route.name !== name) void router.push({ name });
}

// The theme reveal grows from the control that was activated, so the handler
// hands its rect to `toggleTheme`. The rect — not `event.clientX` — because
// keyboard activation reports a pointer at (0, 0), which would start the wipe
// in the far corner instead of under the button.
function onThemeToggle(e: MouseEvent): void {
  const el = e.currentTarget;
  toggleTheme(el instanceof HTMLElement ? el.getBoundingClientRect() : null);
}

// The shell toggle steps through every theme (dark → light → matrix → hermes); the
// glyph and title name the DESTINATION — the theme the next click moves TO. Half-width
// katakana ﾏ stands in for the Matrix rain; ☿ (Mercury, Hermes' Roman name) extends the
// celestial ☾/☀ pair for Hermes.
const NEXT_THEME: Record<KTheme, KTheme> = { dark: 'light', light: 'matrix', matrix: 'hermes', hermes: 'dark' };
const THEME_GLYPH: Record<KTheme, string> = { dark: '☾', light: '☀', matrix: 'ﾏ', hermes: '☿' };
const THEME_TITLE_KEY: Record<KTheme, string> = {
  dark: 'common.nav.themeDark',
  light: 'common.nav.themeLight',
  matrix: 'common.nav.themeMatrix',
  hermes: 'common.nav.themeHermes',
};
const themeToggleGlyph = computed(() => THEME_GLYPH[NEXT_THEME[theme.value]]);
const themeToggleTitle = computed(() => t(THEME_TITLE_KEY[NEXT_THEME[theme.value]]));

// The language wipe grows from the control that was pressed, twin of the theme
// toggle above. The rect — not `event.clientX` — because keyboard activation
// reports a pointer at (0, 0), which would start the wipe in the far corner.
function onLangToggle(e: MouseEvent): void {
  const el = e.currentTarget;
  toggleLocale(locale.value === 'uk' ? 'en' : 'uk', el instanceof HTMLElement ? el.getBoundingClientRect() : null);
}

// The tree: cloud workspaces, each with its own cloud projects, in cloud order.
// `groupProjectsByWorkspace` DROPS a project whose workspace is not in the list — RLS
// decides which workspaces this user can read, and inventing a group for one they cannot
// would render a name that does not exist. Such a project is simply not shown.
const tree = computed(() => projects.projectsByWorkspace);

const localById = computed(() => new Map(store.projects.map((p) => [p.id, p])));

// The tree's CONTENTS, both halves from one pass: which rail tiles hang under which
// workspace, and which have no group at all. One computed rather than two, because the two
// halves partition the same set — a project in a group AND in the bucket would render
// twice, a project in neither would be an agent nobody can select.
//
// ONLINE the cloud list is the truth about what exists and where it lives, joined with THIS
// machine's local row for the binding. A cloud project with no local row at all — the
// mount-time sync failed — reads as unbound, which is exactly what it is: nothing here can
// run it yet. The complement, a local row absent from the cloud list, is an orphan.
//
// OFFLINE — a cold start still loading, a read degraded into offlineError, or a preview with
// no cloud at all — the tree is rebuilt from the LOCAL rows placed through the cached
// projectId → workspaceId map (stores/projects.ts writes it beside the cached workspaces for
// exactly this). Without that placement the sidebar collapsed to a flat bucket under four
// empty groups, which is the offline collapse the cache exists to prevent. A row the map has
// no entry for goes to the bucket, NOT into a guessed group: same rule
// groupProjectsByWorkspace follows for a workspace RLS did not return — a group we cannot
// name is a group we must not draw. `has` rather than a bare lookup for the same reason;
// the store already drops map entries pointing outside the cached list, and this keeps that
// true if it ever stops.
//
// A computed, not a function: built per render it would mint fresh RailProject objects every
// time and every KRailItem would see a new prop identity on each socket session event.
const sidebarProjects = computed(() => {
  const byWorkspace = new Map<string, RailProject[]>();
  for (const group of tree.value) byWorkspace.set(group.workspace.id, []);
  const ungrouped: RailProject[] = [];

  if (hasCloudList.value) {
    for (const group of tree.value) {
      const tiles = byWorkspace.get(group.workspace.id);
      for (const c of group.projects) {
        const row = localById.value.get(c.id);
        tiles?.push({
          id: c.id,
          name: c.name,
          color: c.color ?? row?.color,
          state: row?.localRepoPath ? 'bound' : 'unbound',
        });
      }
    }
    const cloudIds = new Set(projects.projects.map((p) => p.id));
    for (const row of store.projects) {
      if (cloudIds.has(row.id)) continue;
      ungrouped.push({ id: row.id, name: row.name, color: row.color, state: 'orphan' });
    }
  } else {
    for (const row of store.projects) {
      // Name and colour come off the local row, which the last successful sync mirrored
      // from the cloud — the same values the online tree would show.
      const tile: RailProject = {
        id: row.id,
        name: row.name,
        color: row.color,
        state: row.localRepoPath ? 'bound' : 'unbound',
      };
      const workspaceId = workspaceOf(row.id);
      if (workspaceId !== undefined && byWorkspace.has(workspaceId)) {
        byWorkspace.get(workspaceId)?.push(tile);
      } else {
        ungrouped.push(tile);
      }
    }
  }

  return { byWorkspace, ungrouped };
});

// The bucket's heading is a CLAIM, and the claim is not the same one in both states. It turns
// on `hasCloudList`, the same signal the branch above does — the two must agree or the
// heading describes a bucket that was filled by different rules.
//
// WITH a cloud list it is precise: these rows are absent from a list we actually read, so
// this machine really is the only place they exist — made before the team cloud, or while
// Supabase was unreachable. The board's «Опублікувати в хмарі» is how such a row gets a
// workspace. They are kept rather than hidden because sync's prune deliberately keeps a row
// that still owns sessions, and agents you cannot select are agents you cannot stop.
//
// WITHOUT one it must be weaker. We have read no cloud list, so the only true statement about
// these rows is that we do not know their group: the cached map has no entry for them.
// «Лише на цій машині» there asserts something unchecked — on a cold offline start it used to
// say it about the team's entire project list.
const localOnlyLabel = computed(() =>
  hasCloudList.value ? t('common.nav.localOnly') : t('common.nav.workspaceUnknown'),
);

// The group header's mark: the sum over everything inside it, so a folded workspace still
// says whether it needs attention. Off the rail tiles rather than the cloud group, or the
// mark would read nothing for every offline group whose tiles came from the cached map.
// Summed once per change, an unchanged workspace keeping its object, so its row does not
// re-render with every sidebar render.
const workspaceAttentionById = computed<Map<string, Attention>>((previous) => {
  const next = new Map<string, Attention>();
  for (const [id, list] of sidebarProjects.value.byWorkspace) next.set(id, sumAttention(list.map((p) => attentionOf(p.id))));
  return reuseAttention(next, previous);
});
function workspaceAttention(workspaceId: string): Attention {
  return workspaceAttentionById.value.get(workspaceId) ?? NO_ATTENTION;
}

// THE HEADER SWITCHER reads the same tree, tiles and marks as the sidebar — one copy of
// each — so a project looks the same in both places.
const switcherGroups = computed(() =>
  tree.value.map((g) => ({ workspace: g.workspace, projects: sidebarProjects.value.byWorkspace.get(g.workspace.id) ?? [] })),
);
// Its mark: what needs the operator in the projects outside the current scope — the scope
// the Агенти list shows (lib/scope.ts), so nothing on screen is counted twice.
const outsideAttention = computed(() => {
  const inScope = new Set(
    sessionScopedProjectIds(
      { workspaceId: store.selectedWorkspaceId, projectId: store.selectedProjectId },
      { projects: projects.projects, listRead: projects.listRead },
      store.projectWorkspace,
    ),
  );
  const listed = [...sidebarProjects.value.byWorkspace.values()].flat().concat(sidebarProjects.value.ungrouped);
  return attentionOutside(attentionById.value, listed.map((p) => p.id), inScope);
});
const outsideHint = computed(() =>
  levelOf(outsideAttention.value) === 'idle'
    ? ''
    : ` · ${t('common.nav.switcherElsewhere')}${describeAttention(outsideAttention.value, t)}`,
);

// DRAG A PROJECT INTO ANOTHER WORKSPACE — hand-rolled HTML5 DnD. It is one gesture, and a
// drag-and-drop library would bring its own reactivity model along for it.
//
// The dragged id lives HERE, not in dataTransfer: getData() is unreadable during
// `dragover` (under the protected-mode rules the event exposes only the TYPES), so a
// drop-validity decision taken from dataTransfer would always read an empty payload and
// light up every row. KRailItem still calls setData — that is what makes this a
// standards-conformant drag — and emits the id for this pair of refs.
const draggingProjectId = ref<string | undefined>(undefined);
// The workspace being dragged to REORDER the sidebar (distinct from a project drag, which
// MOVES a project between groups). Only one of the two is ever set: a drag starts on either
// a KRailItem or a KWorkspaceRow, never both, and onDragEnd clears both.
const draggingWorkspaceId = ref<string | undefined>(undefined);
const dropTargetId = ref<string | undefined>(undefined);

// preventDefault ONLY for a valid destination. That one call is both what permits the drop
// and what turns the cursor from «no» into «move», so cancelling unconditionally would
// accept a release onto the project's OWN workspace and then quietly do nothing — a
// gesture that looks like it worked. An invalid row keeps the browser's refusal cursor.
function onDragOver(e: DragEvent, workspaceId: string): void {
  // Reorder path: a workspace dropped onto ANY other workspace's group lands before it.
  // Its own row is not a target — dropping a thing on itself is the no-op that must keep
  // the browser's «no» cursor, exactly as an invalid project row does below.
  if (draggingWorkspaceId.value) {
    if (draggingWorkspaceId.value === workspaceId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dropTargetId.value = workspaceId;
    return;
  }
  if (!canDropProject(draggingProjectId.value, workspaceId, projects.projects)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  dropTargetId.value = workspaceId;
}

// `dragleave` BUBBLES, and the row has three children: crossing from its chevron into its
// body arrives here as a leave of the row ITSELF and would clear the border until the next
// `dragover` repainted it — a flicker directly under the cursor. relatedTarget is the
// element being ENTERED, so one still inside the row means the pointer never left.
//
// Chosen over a dragenter/dragleave counter because a counter is state that has to be
// zeroed by hand on drop and on dragend, and any missed reset leaves a row that can no
// longer clear its own border for the rest of the session. This check holds no state.
// relatedTarget is null when the drag leaves the window entirely, which correctly clears.
function onDragLeave(e: DragEvent, workspaceId: string): void {
  const row = e.currentTarget;
  const entering = e.relatedTarget;
  if (row instanceof Node && entering instanceof Node && row.contains(entering)) return;
  if (dropTargetId.value === workspaceId) dropTargetId.value = undefined;
}

function onDragEnd(): void {
  draggingProjectId.value = undefined;
  draggingWorkspaceId.value = undefined;
  dropTargetId.value = undefined;
}

async function onDrop(workspaceId: string): Promise<void> {
  const workspaceDrag = draggingWorkspaceId.value;
  const projectId = draggingProjectId.value;
  // Cleared before the validity check and before the await, not after: once a drop has
  // been handled the source's `dragend` is not something to rely on, and the accent
  // border must not outlive the gesture that drew it.
  onDragEnd();
  // A workspace reorder is purely local (localStorage), so it neither awaits nor can be
  // refused — apply it and return before the project-move path.
  if (workspaceDrag) {
    if (workspaceDrag !== workspaceId) projects.moveWorkspace(workspaceDrag, workspaceId);
    return;
  }
  if (!projectId || !canDropProject(projectId, workspaceId, projects.projects)) return;
  await moving.run(projectId, workspaceId);
}

// The moved row stays dimmed (and undraggable) until the cloud patch — or, on a refusal,
// the re-read — resolves: the tile does not move until then, and without this the drop read
// as ignored. The refusal is handled inside, so the keyed action's own toast never fires.
const moving = useKeyedAction(async (projectId: string, workspaceId: string) => {
  const name = projects.byId.get(projectId)?.name ?? projectId;
  const target = projects.workspaceById.get(workspaceId)?.name ?? '';
  try {
    await projects.moveProject(projectId, workspaceId);
    store.notify(t('common.nav.notifyMoved', { name, target }));
  } catch (e) {
    const raw = errorText(e);
    // 6000 like every other full-sentence refusal here (the bind error, both member
    // errors): moveRefusalText() is a full sentence, and it is the one message a user
    // reads mid-gesture, with their attention on the pointer rather than on the corner of
    // the screen. notify's 4000 default is for confirmations, which are short.
    store.notify(isMoveRefusal(raw) ? moveRefusalText() : raw, 'error', 6000);
    // Nothing optimistic to undo — patch() throws before it touches projects.value. The
    // refetch is about the other direction: a refusal means the server's idea of this
    // tree differs from ours, and re-reading is how the tree stops lying. load() degrades
    // into offlineError rather than throwing, so this cannot reject.
    await projects.load();
  }
});

// The LOCAL row carries this machine's binding and the offline config cache; the CLOUD
// project is the source of truth for config. Same id, two lookups.
const selectedProject = computed(() =>
  store.projects.find((p) => p.id === store.selectedProjectId),
);

const selectedCloud = computed(() =>
  store.selectedProjectId ? projects.byId.get(store.selectedProjectId) : undefined,
);

// Prefer the cloud name, fall back to the cached row, so a project whose sync failed still
// shows a name rather than a UUID.
const selectedName = computed(
  () => selectedCloud.value?.name ?? selectedProject.value?.name ?? '',
);

// Requirement 3: only a bound project can touch the repo. Task 12 hangs every disabled
// affordance off this one computed.
const isBound = computed(() => !!selectedProject.value?.localRepoPath);

// Requirement 3: the binding is manual and per machine. Kermanych never clones — the path
// must already be a git repo, and each teammate binds their own checkout. One string for
// every disabled affordance, so the copy cannot drift.
const BIND_HINT = computed(() => t('common.nav.bindHint'));

// The picker, its three refusals and the write itself moved to
// pages/SettingsPage.vue with the rest of the project's «Основне»: the footer
// path below is a read-out that links there.

// The folder is the one the file dock browses (useFileSource): an agent's worktree while one is
// selected or at work, else the project's checkout.
const fileSource = useFileSource();
const contextLabel = computed(() => {
  if (!store.selectedProjectId) return t('common.nav.noProjectSelected');
  const folder = fileSource.current.value?.path || selectedProject.value?.localRepoPath;
  return `${selectedName.value} · ${folder || t('common.nav.notBound')}`;
});

// The workspace modal and the QUICK project modal (the wizard's «Швидке створення»). The
// project one is keyed by the workspace it will create INSIDE — an id rather than a boolean,
// since «new project» is not a question that can be asked without a group — and
// `createError` is shared: only one of the two can be open at a time. Each has its own busy
// (submitCreateWorkspace / submitCreate below).
//
// Neither has a directory field: the project wizard is the path that also brings the code
// onto this machine.
const createWorkspaceOpen = ref(false);
const createWorkspaceName = ref('');
// Asked from the welcome screen: a new workspace is followed by the wizard for its first
// project (decision 2). The sidebar's «+» creates just the workspace.
const wizardAfterWorkspace = ref(false);
const createProjectFor = ref<string | undefined>(undefined);
const createName = ref('');
const createRemote = ref('');
// '' is «Не визначено». KSelect speaks plain strings, so the value is narrowed at submit.
const createPlatform = ref('');
const platformPickOptions = computed(() => PLATFORM_CHOICES.map((p) => ({ value: p.value, label: t(p.labelKey) })));
const createError = ref<string | null>(null);

const canCreateWorkspace = computed(() => createWorkspaceName.value.trim() !== '');
const canCreate = computed(() => createName.value.trim() !== '');

function openCreateWorkspace(): void {
  createWorkspaceName.value = '';
  createError.value = null;
  wizardAfterWorkspace.value = false;
  createWorkspaceOpen.value = true;
}

watch(
  () => onb.createWorkspaceAsked,
  () => {
    openCreateWorkspace();
    wizardAfterWorkspace.value = true;
  },
);

// The sidebar's «+» on a workspace row: the project wizard.
function openCreateProject(workspaceId: string): void {
  onb.openWizard({ mode: 'create', workspaceId });
}

function openQuickCreateProject(workspaceId: string): void {
  createName.value = '';
  createRemote.value = '';
  createPlatform.value = '';
  createError.value = null;
  createProjectFor.value = workspaceId;
}

// PROJECT WIZARD host. «Швидке створення» swaps the wizard for the quick modal of the same
// workspace; a finished wizard runs the opener's own next step, or by default selects the
// project and lands on «Агенти», where its first task starts.
function onWizardQuick(): void {
  const req = onb.wizard;
  onb.closeWizard();
  if (req?.mode === 'create') openQuickCreateProject(req.workspaceId);
}

function onWizardDone(projectId: string): void {
  const req = onb.wizard;
  onb.closeWizard();
  if (req?.mode === 'connect' && req.onDone) {
    req.onDone(projectId);
    return;
  }
  store.selectProject(projectId);
  void router.push({ name: 'agents' });
}


// ONBOARDING PROVIDER GATE — a one-time modal shown when the cloud read succeeded and the
// account has no provider stored (a failed read raises nothing: «Керманич» is the default). The
// operator picks omp / claude / codex, which sets the default launch mode, and the choice is
// persisted through auth.chooseProvider. Not dismissible: the modal has no cancel, and the
// @update:model-value handler is a no-op, so the only way out is to make a choice. Held back
// while the provider is still being read, so it never flashes up for a returning user.
const showOnboarding = computed(() => !!auth.user && !auth.providerLoading && auth.providerUnset);
// Signed in, the provider read landed and the gate is not up: what the first-run checklist and
// the resources consent wait for, so neither stacks over the gate.
const providerSettled = computed(() => !!auth.user && !auth.providerLoading && !auth.providerUnset);
const onboardingChoice = ref<AgentProvider | null>(null);
const providerOptions = computed<{ value: AgentProvider; label: string; hint: string }[]>(() => [
  { value: 'omp', label: t('onboarding.provider.omp'), hint: t('onboarding.provider.ompHint') },
  { value: 'claude-code', label: t('onboarding.provider.claude'), hint: t('onboarding.provider.claudeHint') },
  { value: 'codex', label: t('onboarding.provider.codex'), hint: t('onboarding.provider.codexHint') },
]);

// OMP CHECK for the gate, run once when it opens. The operator learns omp is missing or signed
// out while choosing, instead of after a ЦУК or Менеджмент send that never answers. Advisory —
// `submitOnboarding` does not consult it — because a failing check is often about to be fixed
// in a terminal, and trapping the operator behind it would be worse than the silence.
const ompChecking = ref(false);
const ompOk = ref(false);
const ompProblem = ref('');

async function checkOmpForGate(): Promise<void> {
  ompChecking.value = true;
  ompOk.value = false;
  ompProblem.value = '';
  try {
    const verdict = await api.checkAccountRuntime();
    if (verdict.ok) {
      ompOk.value = true;
      return;
    }
    track('runtime_check_failed', { code: verdict.code ?? 'unknown', where: 'provider_gate' });
    // A classified cause has a localized `errors.runtime_*` message naming the fix; anything
    // else falls back to the check's own words, which beat a generic "something went wrong".
    const key = `errors.runtime_${verdict.code ?? ''}`;
    ompProblem.value =
      verdict.code && te(key)
        ? t(key)
        : verdict.reason || t('onboarding.provider.checkFailed');
  } catch {
    // The check itself could not run (api still booting). Not the operator's problem to solve,
    // and not a reason to claim omp is broken — say nothing and let them proceed.
    ompProblem.value = '';
  } finally {
    ompChecking.value = false;
  }
}
watch(showOnboarding, (open) => {
  if (open) void checkOmpForGate();
}, { immediate: true });

// A failure keeps the modal open for a retry and toasts the reason.
const { run: submitOnboarding, busy: onboardingBusy } = useAsyncAction(async () => {
  if (!onboardingChoice.value) return;
  // The provider is now set, showOnboarding becomes false, modal auto-hides.
  await auth.chooseProvider(onboardingChoice.value);
});

// Ask about machine resources once the provider gate is answered or the read lands without
// one. The onMounted call above covers an account already settled by the time the cloud
// project list is in.
watch(providerSettled, (settled) => {
  if (settled) void offerResources();
});

// ── MACHINE RESOURCES CONSENT ───────────────────────────────────────────────
// Asked once per window, after the provider gate (never stacked over it: both call sites wait
// for `providerSettled`) and never over the checklist or the project wizard, so two modals
// never stack.
const consent = useResourcesConsent();
const consentBusy = ref(false);
let resourcesOffered = false;

async function offerResources(): Promise<void> {
  if (resourcesOffered) return;
  resourcesOffered = true;
  let r: MachineResources;
  try {
    r = await api.machineResources();
  } catch {
    return; // an older api without the endpoint, or a restart: ask on the next start
  }
  if (!r.askConsent) return;
  // Never stacked over the checklist or the project wizard: asked once both are down.
  const busy = (): boolean => onb.open || !!onb.wizard;
  if (!busy()) {
    consent.open(r);
    return;
  }
  const stop = watch(busy, (up) => {
    if (up) return;
    stop();
    consent.open(r);
  });
}

// The EFFECTIVE values (profile ⊕ overrides kept from before), because that is what
// «Застосувати» turns on. A row the operator once changed says so and shows the profile value.
const consentRows = computed(() => {
  const r = consent.offer.value;
  if (!r) return [];
  const e = r.effective;
  const p = r.profile;
  const onOff = (v: boolean) => t(v ? 'resourcesConsent.on' : 'resourcesConsent.off');
  const row = (key: 'agents' | 'subagents' | 'background' | 'testWorkers' | 'lowerPriority' | 'watchdog') => {
    const show = (v: number | boolean) => (typeof v === 'boolean' ? onOff(v) : String(v));
    if (key === 'watchdog' && !r.watchdogSupported) {
      return { label: t('settings.resources.watchdog'), value: t('resourcesConsent.unsupported'), note: '' };
    }
    return {
      label: t('settings.resources.' + key),
      value: show(e[key]),
      note: e[key] !== p[key] ? t('resourcesConsent.yours', { profile: show(p[key]) }) : '',
    };
  };
  return (['agents', 'subagents', 'background', 'testWorkers', 'lowerPriority', 'watchdog'] as const).map(row);
});

async function decideResources(decision: ResourceDecision): Promise<void> {
  consentBusy.value = true;
  try {
    await api.updateMachineResources({ decision });
    consent.close();
    consent.markDecided();
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    consentBusy.value = false;
  }
}

// Stores nothing: the pane opens with the profile as an unsaved draft (switch on), and the
// operator's save there is the decision.
function configureResources(): void {
  consent.close();
  void router.push({ name: 'settings', params: { section: 'app-resources' }, query: { draft: 'profile' } });
}

// One busy per modal; the error renders inside the modal (onError), which stays open and
// persistent until the create returns.
const { run: submitCreateWorkspace, busy: createWorkspaceBusy } = useAsyncAction(
  async () => {
    if (!canCreateWorkspace.value) return;
    createError.value = null;
    const created = await projects.createWorkspace(createWorkspaceName.value.trim());
    track('workspace_created', { from_welcome_screen: wizardAfterWorkspace.value });
    createWorkspaceOpen.value = false;
    // Scope moves to the new group, so the next «+» on its row is the obvious next step.
    store.selectWorkspace(created.id);
    store.notify(t('common.nav.notifyWorkspaceCreated', { name: created.name }));
    if (wizardAfterWorkspace.value) onb.openWizard({ mode: 'create', workspaceId: created.id });
  },
  { onError: (e) => (createError.value = errorText(e)) },
);

// Keep the modal open on failure. The two real refusals are `not signed in` (the session
// expired between the router guard and this click) and an RLS refusal on a workspace this
// user has just lost access to; both are fixable without retyping the name.
const { run: submitCreate, busy: createProjectBusy } = useAsyncAction(
  async () => {
    const workspaceId = createProjectFor.value;
    if (!workspaceId || !canCreate.value) return;
    createError.value = null;
    const remote = createRemote.value.trim();
    // create() inserts under the user's JWT (projects_insert_member checks membership of
    // the destination workspace) and mirrors the one new project into the local registry,
    // so its tile appears under this group without a second full sync.
    const created = await projects.create(workspaceId, createName.value.trim(), {
      gitRemoteUrl: remote || undefined,
      platform: isPlatform(createPlatform.value) ? createPlatform.value : undefined,
    });
    track('project_created', { method: 'quick', platform: created.platform ?? 'unset', has_remote: !!remote });
    createProjectFor.value = undefined;
    store.selectProject(created.id);
    store.notify(t('common.nav.notifyProjectCreated', { name: created.name }));
  },
  { onError: (e) => (createError.value = errorText(e)) },
);

// SETTINGS ENTRY. Five modals used to live in this layout — the workspace's name,
// colour and team, the project's config, its `.env`, the project delete and the
// sign-out. They are one screen now (pages/SettingsPage.vue), so the shell keeps
// only the ways IN: the header gear, the footer's folder path and the account
// tile.
//
// The workspace in SCOPE, which the gear falls back to. Set both by a
// workspace-row click and by selecting a project (orchestrator.selectProject
// resolves the group), so it is there whenever anything in the tree is selected.
// Undefined for a workspace the cloud list no longer holds — access revoked
// mid-session — and the gear then lands on the app scope rather than on a group
// we cannot name.
const scopedWorkspace = computed(() =>
  store.selectedWorkspaceId ? projects.workspaceById.get(store.selectedWorkspaceId) : undefined,
);

// Guarded so a second click on the gear — or on the folder path while already on
// «Основне» — is not a fresh navigation onto the same record, which would remount
// the pane and drop an unsaved draft.
function goSettings(section: string): void {
  if (route.name === 'settings' && route.params.section === section) return;
  void router.push({ name: 'settings', params: { section } });
}

// ── The sidebar row menu (docs/specs/2026-12-12-sidebar-item-menu.md) ─────────────────────
// One menu for the tree, opened by a row's «⋮» or a right click. What it lists comes from
// lib/row-menu.ts; what each item does is here, beside the actions it reuses (the wizard, the
// task editor, Pull, the terminal, the file manager, the move behind the drag).
type RowMenuTarget =
  | { kind: 'workspace'; id: string; label: string }
  | { kind: 'project'; id: string; label: string; state: RailProject['state'] };
const rowMenu = ref<(RowMenuTarget & { request: RowMenuRequest; view: 'main' | 'move' }) | undefined>();

// Where a project may go: the workspaces its drop would be accepted on, in sidebar order.
function moveTargets(projectId: string): { id: string; name: string }[] {
  if (!hasCloudList.value || moving.busyFor(projectId)) return [];
  return tree.value.map((g) => g.workspace).filter((w) => canDropProject(projectId, w.id, projects.projects));
}

// A row's main list — the menu's, and what a shortcut checks against when the menu is shut.
function rowEntries(m: RowMenuTarget): RowMenuEntry[] {
  if (m.kind === 'workspace') return workspaceMenu(t);
  return projectMenu(
    {
      state: m.state,
      hasFolder: !!localById.value.get(m.id)?.localRepoPath,
      canMove: moveTargets(m.id).length > 0,
      mac: IS_MAC,
      pulling: pulling.busyFor(m.id),
    },
    t,
  );
}

const rowMenuEntries = computed<RowMenuEntry[]>(() => {
  const m = rowMenu.value;
  if (!m) return [];
  if (m.kind === 'project' && m.view === 'move') return moveMenu(moveTargets(m.id), t);
  return rowEntries(m);
});

// A second press of the same «⋮» closes the menu (the press is not «outside» it); a right click
// on any row, or «⋮» of another, opens it there.
function openRowMenu(target: RowMenuTarget, request: RowMenuRequest): void {
  if (request.opener && rowMenu.value?.kind === target.kind && rowMenu.value.id === target.id) {
    closeRowMenu(false);
    return;
  }
  rowMenu.value = { ...target, request, view: 'main' };
}

function closeRowMenu(refocus: boolean): void {
  const back = rowMenu.value?.request.focusBack;
  rowMenu.value = undefined;
  if (refocus) back?.focus();
}

// Settings, «Термінал» and «Файли» work on the SELECTED row, so they select it first; every other
// item runs on the row's own id and leaves the selection alone (decision 8).
function selectForMenu(m: RowMenuTarget): void {
  if (m.kind === 'project') {
    if (store.selectedProjectId !== m.id) selectProject(m.id);
  } else if (store.selectedWorkspaceId !== m.id || store.selectedProjectId) {
    selectWorkspace(m.id);
  }
}

function onRowMenuSelect(id: string): void {
  const m = rowMenu.value;
  if (!m) return;
  // The two items that swap the list instead of acting.
  if (m.kind === 'project' && (id === 'move' || id === 'back')) {
    m.view = id === 'move' ? 'move' : 'main';
    return;
  }
  closeRowMenu(true);
  runRowItem(m, id);
}

function runRowItem(m: RowMenuTarget, id: string): void {
  if (id.startsWith(SETTINGS_PREFIX)) {
    selectForMenu(m);
    goSettings(id.slice(SETTINGS_PREFIX.length));
    return;
  }
  if (m.kind === 'workspace') {
    if (id === 'newTask') taskEditor.openTaskEditor({ origin: 'agents', seed: { repos: [], mode: 'task' }, workspaceId: m.id });
    else if (id === 'newProject') openCreateProject(m.id);
    return;
  }
  if (id.startsWith(MOVE_PREFIX)) {
    const target = id.slice(MOVE_PREFIX.length);
    if (canDropProject(m.id, target, projects.projects)) void moving.run(m.id, target);
    return;
  }
  switch (id) {
    case 'newTask':
      taskEditor.openTaskEditor({ origin: 'agents', seed: { repos: [m.id], mode: 'task' }, workspaceId: store.projectWorkspace[m.id] });
      break;
    case 'editor':
    case 'reveal':
      void openFolder.run(m.id, id);
      break;
    case 'copyPath':
      void copyPath.run(m.id);
      break;
    case 'pull':
      void pulling.run(m.id);
      break;
    case 'terminal':
      selectForMenu(m);
      showTerminal();
      break;
    case 'files':
      selectForMenu(m);
      if (!store.fileManagerVisible) store.toggleFileManager(store.fileManagerSide);
      break;
    case 'connect':
      onb.openWizard({ mode: 'connect', projectId: m.id });
      break;
    case 'setup':
      notifications.openSetup(m.id);
      break;
  }
}

// «Відкрити в редакторі» / «Показати теку»: the api opens the app on this machine; a refusal
// (no editor binary, an unbound project) is the keyed action's toast.
const openFolder = useKeyedAction((projectId: string, target: 'editor' | 'reveal') => store.openProjectFolder(projectId, target));

const copyPath = useKeyedAction(async (projectId: string) => {
  const path = localById.value.get(projectId)?.localRepoPath;
  if (!path) return;
  await navigator.clipboard.writeText(path);
  store.notify(t('kit.rowMenu.pathCopied', { path }));
});

// The menu's shortcuts while it is shut (decision 12): they act on the SELECTED row — the
// project, else the workspace — and only through an item its menu would offer now. Never while
// typing, and never under a dialog or an open menu (the open row menu runs its own keys for its
// own row). «Термінал» (Ctrl+`) and «Файли» (⌘B) keep their own handlers above, which toggle.
const selectedRowTarget = computed<RowMenuTarget | undefined>(() => {
  const pid = store.selectedProjectId;
  if (pid) {
    const tiles = [...sidebarProjects.value.byWorkspace.values()].flat().concat(sidebarProjects.value.ungrouped);
    const p = tiles.find((x) => x.id === pid);
    return p ? { kind: 'project', id: p.id, label: p.name, state: p.state } : undefined;
  }
  const ws = scopedWorkspace.value;
  return ws ? { kind: 'workspace', id: ws.id, label: ws.name } : undefined;
});

function onRowHotkey(e: KeyboardEvent): void {
  if (!(e.metaKey || e.ctrlKey)) return;
  if (isTyping(e.target)) return;
  const m = selectedRowTarget.value;
  if (!m || overlayOnScreen()) return;
  const id = shortcutItem(e, rowEntries(m));
  if (!id || id === 'terminal' || id === 'files') return;
  e.preventDefault();
  runRowItem(m, id);
}
onMounted(() => window.addEventListener('keydown', onRowHotkey));
onBeforeUnmount(() => window.removeEventListener('keydown', onRowHotkey));

// The gear opens the scope the operator is ALREADY looking at: a project if one is
// selected, otherwise its group, otherwise the machine. The scope switcher inside
// the screen covers the rest, which is why the header needs one gear where it used
// to carry two plus a `$`.
function openSettings(): void {
  goSettings(
    store.selectedProjectId
      ? 'project-basics'
      : scopedWorkspace.value
        ? 'workspace-basics'
        : 'app-general',
  );
}

// The gear's tooltip AND its accessible name, one string so they cannot drift:
// KIconButton routes `title` into both `v-tip` and `aria-label`, so this is the
// whole accessible name of an otherwise wordless ⚙. It names the scope it opens,
// which keeps that name inside the accessible name (WCAG 2.5.3, Label in Name) —
// what a voice-control user needs to ask for it.
const settingsHint = computed(() => {
  if (store.selectedProjectId) return t('common.nav.settingsProject', { name: selectedName.value });
  const ws = scopedWorkspace.value;
  return ws ? t('common.nav.settingsWorkspace', { name: ws.name }) : t('common.nav.settingsApp');
});

// ACCOUNT — the rail tile and the sign-out modal name the same person: the GitHub handle
// first (that is what the board prints beside a task), the display name next, and a short
// user id as a last resort, so a profile GitHub sent no metadata for is still identifiable.
const accountLabel = computed(() => {
  const p = auth.profile;
  return p?.githubUsername ?? p?.displayName ?? auth.user?.id.slice(0, 8) ?? '';
});

// The handle gets its `@` for display only — the tile derives its initials from the bare
// name, so the sigil never becomes one of the two letters.
const accountName = computed(() =>
  auth.profile?.githubUsername ? `@${accountLabel.value}` : accountLabel.value,
);

// PLAN SPEND — what the provider subscription behind this machine's agents has left. The
// figure is a percent of a rolling window (`5h`, `7d`), because that is the only unit
// providers meter a plan in; there is no token count to show and none is invented.
const { usage: planUsage } = useSubscriptionUsage();
const planNow = useNow(30_000);

// OMP LOGIN REQUIRED — the top-bar pill. The tooltip reuses the launch-refusal sentence, which
// names the command that signs omp back in. This layout owns the shared check's refresh rules.
const ompCheck = useOmpCheck();
let stopOmpCheck: (() => void) | undefined;
onMounted(() => {
  stopOmpCheck = ompCheck.start();
});
onUnmounted(() => stopOmpCheck?.());
const signInHint = computed(() =>
  ompCheck.signedOut ? `${t('errors.runtime_omp_not_authenticated')}. ${t('common.nav.aiLoginRecheck')}` : '',
);

const planLines = computed(() =>
  (planUsage.value?.providers ?? []).map((p) => ({
    provider: p.provider,
    windows: p.windows.map((w) => ({
      id: w.id,
      short: renderWindow(t, planWindow(w.id)),
      percent: percent(w.usedPercent),
      used: w.usedPercent,
    })),
    // The detail the compact row drops: the provider's own window names, the countdown to
    // each reset, and — when omp balances across several accounts — that the figure is their
    // mean rather than one account's.
    hint: [
      p.provider[0]!.toUpperCase() + p.provider.slice(1),
      ...(p.accounts > 1 ? [t('common.nav.accountsAvg', { count: p.accounts })] : []),
      ...p.windows.map(
        (w) =>
          `${w.label}: ${percent(w.usedPercent)}` +
          (w.resetsAt ? t('common.nav.resetsIn', { time: renderTime(t, until(w.resetsAt, planNow.value)) }) : ''),
      ),
    ].join(' · '),
  })),
);

// The tile is a bare picture, so its tooltip (and aria-label) carries the identity, the
// same figures in short form, and the action.
const accountHint = computed(() => {
  const spend = planLines.value
    .flatMap((p) => p.windows.map((w) => `${w.short} ${w.percent}`))
    .join(' · ');
  return [accountName.value, ...(spend ? [spend] : []), t('common.nav.accountSettings')].join(' · ');
});

// Git pull of a bound project, keyed by project so the footer (the selected one) and a row menu
// (any one) share one guard: a double-click cannot fire two pulls of a repo, and the footer
// button spins while either runs. The one line of git's output that says what happened
// (lib/git-pull.ts — never the whole diffstat) surfaces as a toast — caught here, because it
// carries the «Pull:» prefix, which names the project when it is not the selected one.
const pulling = useKeyedAction(async (id: string) => {
  const prefix = id === store.selectedProjectId ? 'Pull' : `Pull «${localById.value.get(id)?.name ?? id}»`;
  try {
    const r = await store.pullProject(id);
    if (r.ok) {
      store.notify(`${prefix}: ${pullSummary(r.out) || t('common.nav.pullDone')}`);
      projectDocs.refreshIfActive(id);
    } else store.notify(`${prefix}: ${pullSummary(r.out) || t('common.nav.pullFailed')}`, 'error', 7000);
  } catch (e) {
    store.notify(`${prefix}: ${errorText(e)}`, 'error', 7000);
  }
  // The pull fetched on its own, so a local recount is enough to clear (or keep) the badge.
  if (id === store.selectedProjectId) void refreshGitStatus(false);
});
const syncing = computed(() => !!store.selectedProjectId && pulling.busyFor(store.selectedProjectId));
function gitPull(): void {
  const id = store.selectedProjectId;
  if (id && isBound.value) void pulling.run(id);
}

// Footer git read-out for the selected project: its current branch, and the Pull badge —
// commits waiting upstream for that branch, GitHub Desktop-style. The api fetches the remote
// on the project switch and on a slow visible-only poll; a hidden window costs nothing and
// catches up when it returns. The branch also moves under us — an in-place agent checks its
// branch out in the project repo, a `git checkout` in the terminal — so a fast fetch-less poll
// (two local git reads) and any in-place session change re-read it.
const INCOMING_POLL_MS = 5 * 60_000;
const BRANCH_POLL_MS = 10_000;
const incoming = ref(0);
// `null` until the api answers for this project; `''` is a detached HEAD.
const branch = ref<string | null>(null);
const branchLabel = computed(() => branch.value || t('common.nav.branchDetached'));
async function refreshGitStatus(fetch: boolean): Promise<void> {
  const id = store.selectedProjectId;
  if (!id || !isBound.value) return;
  try {
    const r = await api.projectIncoming(id, fetch);
    // A fetch can take seconds; the operator may have switched project meanwhile.
    if (store.selectedProjectId !== id) return;
    incoming.value = r.behind;
    branch.value = r.branch;
  } catch {
    // Local API unreachable or the binding just went away: keep the last known values.
  }
}
// The remote fetch on a project switch can take seconds, and the branch is a purely local
// read: ask fetch-less first so the branch shows at once, then fetch for the Pull badge.
// `fetchingGit` spins the footer ↻ for that fetch; the generation keeps a fetch for the
// previous project from stopping the spin of the current one.
const fetchingGit = ref(false);
let fetchGeneration = 0;
watch(
  () => [store.selectedProjectId, selectedProject.value?.localRepoPath] as const,
  async () => {
    incoming.value = 0;
    branch.value = null;
    const mine = ++fetchGeneration;
    fetchingGit.value = isBound.value;
    await refreshGitStatus(false);
    if (mine !== fetchGeneration) return;
    await refreshGitStatus(true);
    if (mine === fetchGeneration) fetchingGit.value = false;
  },
  { immediate: true },
);
// An in-place agent starting, finishing or going away is what switches the project repo's
// branch from inside Kermanych; re-read on it instead of waiting for the poll.
watch(
  () =>
    store.sessions
      .filter((s) => s.projectId === store.selectedProjectId && s.kind === 'agent' && !s.worktree)
      .map((s) => `${s.id}:${s.status}`)
      .join(','),
  () => void refreshGitStatus(false),
);
let stopIncomingPoll: (() => void) | undefined;
let stopBranchPoll: (() => void) | undefined;
onMounted(() => {
  stopIncomingPoll = installReconcile(() => void refreshGitStatus(true), {
    intervalMs: INCOMING_POLL_MS,
    staleHideMs: 60_000,
  });
  stopBranchPoll = installReconcile(() => void refreshGitStatus(false), { intervalMs: BRANCH_POLL_MS });
});
onUnmounted(() => {
  stopIncomingPoll?.();
  stopBranchPoll?.();
});

// Footer refresh: the same local read the branch poll does, on demand. useAsyncAction gates
// the button against piling up requests on a double-click. refreshGitStatus never throws.
const { run: refreshGitNow, busy: refreshing } = useAsyncAction(() => refreshGitStatus(false));

const pullHint = computed(() => {
  if (!isBound.value) return BIND_HINT.value;
  const tip = t('common.nav.pullTip');
  return incoming.value > 0 ? `${t('common.nav.pullIncoming', { count: incoming.value })} · ${tip}` : tip;
});
</script>

<style scoped lang="scss">

.shell__side-inner {
  background: var(--k-bg);
  border-radius: var(--k-r-lg);
  border: 1px solid var(--k-line);
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3) var(--k-sp-2);
  height: 100%;
}

// ── Minified (Slack-style) rail — icons only, ~64px wide ─────────────────────
// The only nav row here is «Розпочати», and it keeps its rocket at full width too: the mark is
// what tells the checklist apart from the workspace tree below it.
// A 76px rail has room for the icons and the toggle, nothing else.
.shell--min .shell__side-label {
  display: none;
}
.shell--min .shell__side-foot {
  justify-content: center;
}
.shell--min :deep(.k-nav-item) {
  justify-content: center;
  gap: 0;
  padding: var(--k-sp-2);
}
// The whole text column, not just the label inside it: the column is `flex: 1`, so leaving
// it in place would stretch an empty box across the rail and push the mark off centre.
.shell--min :deep(.k-nav-item__text),
.shell--min :deep(.k-count) {
  display: none;
}
// In the rail the mark IS the control — nothing else is left of the row — so it takes the
// largest step of the icon scale rather than the `lg` default it would use beside a label.
.shell--min :deep(.k-nav-item__icon) {
  --k-icon-size: var(--k-icon-xl);
}
.shell--min :deep(.k-rail) {
  justify-content: center;
  padding: var(--k-sp-1);
}
.shell--min :deep(.k-rail__name),
.shell--min :deep(.k-rail__minion),
.shell--min :deep(.k-rail__mcp),
.shell--min :deep(.k-rail__agents),
.shell--min :deep(.k-rail__more) {
  display: none;
}
.shell--min :deep(.k-rail__initials) {
  display: flex;
}
// The tree collapses to the icon strip like the rail always did: the workspace row keeps
// its colour dot as the group's marker and drops the name, the chevron and the end slot
// that carries the count and the «⋮» — a 76px column has no room for three controls; a right
// click on a tile opens its menu instead (docs/specs/2026-12-12-sidebar-item-menu.md). With the
// chevron gone the mark itself opens the group, and isExpanded() reads the rail's own
// `railOpen` set while `shell--min` is on rather than the full-width folds.
.shell--min :deep(.k-ws__name),
.shell--min :deep(.k-ws__end),
.shell--min :deep(.k-ws__chevron) {
  display: none;
}
.shell--min :deep(.k-ws__body) {
  justify-content: center;
}
.shell--min :deep(.k-rail--indent) {
  margin-left: 0;
  width: 100%;
}

// The return of the labels. Everything the rail hides is hidden with `display: none`, which
// no transition can tween, so the way back is an ENTRANCE animation: it plays the frame the
// `shell--min` class is dropped — 160ms into the width tween, when the column is already
// wide enough to hold a label — and never again while the sidebar sits open. The collapse
// needs no counterpart: `minified` flips first there, so the labels are gone before the box
// starts narrowing and there is nothing left to fade.
@keyframes shell-reveal {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
.shell__side-inner:not(.shell--min) {
  .shell__side-label,
  :deep(.k-nav-item__text),
  :deep(.k-count),
  :deep(.k-rail__name),
  :deep(.k-rail__minion),
  :deep(.k-rail__mcp),
  :deep(.k-rail__agents),
  :deep(.k-ws__name),
  :deep(.k-ws__end),
  :deep(.k-ws__chevron) {
    animation: shell-reveal 0.14s ease-out;
  }
}
// The row chrome itself does tween: padding and the indent are real lengths, so the marks
// glide to their centred rail positions instead of jumping there a frame before the box does.
:deep(.k-nav-item),
:deep(.k-rail) {
  transition: padding 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
:deep(.k-rail--indent) {
  transition:
    padding 0.25s cubic-bezier(0.4, 0, 0.2, 1),
    margin-left 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
@media (prefers-reduced-motion: reduce) {
  .shell__side-inner:not(.shell--min) :deep(*) {
    animation: none;
  }
  :deep(.k-nav-item),
  :deep(.k-rail),
  :deep(.k-rail--indent) {
    transition: none;
  }
}

// The right margin is 1px, not the 4px on the other three sides: the rows below carry a
// 1px transparent border and this heading does not, so that pixel is what puts this row's
// «+» in the same column as the one on KWorkspaceRow.
.shell__side-label {
  margin: var(--k-sp-3) 1px var(--k-sp-1) var(--k-sp-1);
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-medium);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--k-faint);
}
.shell__projects-skeleton {
  padding: 0 var(--k-sp-2);
}
// A project being moved to another workspace, until the cloud patch resolves.
.shell__item--pending {
  opacity: 0.55;
  pointer-events: none;
}
// The footer ↻ while a git status read / remote fetch is in flight.
.shell__foot-spin {
  display: inline-block;
  animation: shell-foot-spin 0.9s linear infinite;
}
@keyframes shell-foot-spin {
  to {
    transform: rotate(360deg);
  }
}

// Both levels are real <ul>s now (the grouping semantics), so both need the list chrome
// reset — markers, indent, margins — before the flex column that actually lays them out.
.shell__projects,
.shell__group-items {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

// The tree is the one part of the sidebar that grows with the account, so it scrolls inside
// the frame. Without `min-height: 0` a flex item never shrinks below its content, and a long
// tree pushed the foot's «« past the frame's bottom border.
.shell__projects {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
}

// A group is the header plus its children; the gap between GROUPS is the parent list's.
.shell__group {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
}

.shell__add {
  align-self: flex-start;
  margin-top: var(--k-sp-1);
}

// No margin of its own: the checklist row's padding and the column's gap already space it, and
// a margin on top of both left an empty band under «Розпочати».
.shell__divider {
  flex: none;
  height: 1px;
  background: var(--k-line);
}

.shell__side-label--row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

// The local-only bucket's heading. It sits INSIDE the tree rather than above it, so it is
// quieter than «Воркспейси» and closer to what it labels.
.shell__side-label--sub {
  margin-top: 10px;
  opacity: 0.75;
}

// A 28px-wide glyph box like the row controls, so its «+» centres on the same column as
// KWorkspaceRow's — but only as tall as the heading's own line, which keeps this band the
// height of a caption instead of the height of a row.
.shell__label-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  padding: 0;
  background: none;
  border: none;
  color: var(--k-faint);
  font-size: var(--k-fs-md);
  line-height: 1;
  cursor: pointer;

  &:hover { color: var(--k-text); }
}

// The sidebar's foot: the collapse toggle alone, pinned to the bottom and right-aligned.
.shell__side-foot {
  flex: none;
  margin-top: auto;
  display: flex;
  justify-content: flex-end;
  padding-top: var(--k-sp-3);
  border-top: 1px solid var(--k-line);
}

// Account chip at the footer's left edge: avatar, name over plan spend. It shrinks before
// the git controls do, and the name ellipsises inside it.
.shell__user {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 260px;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  margin-right: var(--k-sp-3);
}

.shell__account {
  flex: none;
}

// The name-over-spend column. It owns the row's free width, so the name keeps its ellipsis
// while the plan figures below it stay on one line.
.shell__account-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
}

.shell__account-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-text);
}

.shell__account-plan {
  display: flex;
  align-items: center;
  gap: var(--k-sp-1);
  font-size: var(--k-fs-xs);
  line-height: 1;
  color: var(--k-muted);
  cursor: default;
}

// A `·` between windows, from CSS so the markup carries figures only.
.shell__plan-window + .shell__plan-window::before {
  content: '·';
  margin-right: var(--k-sp-1);
  color: var(--k-faint);
}

// A nearly-spent window is the difference between "agents run tonight" and "they don't",
// so it leaves the muted register — status tokens, never the single accent.
.shell__plan-window--warn {
  color: var(--k-warning);
}

.shell__plan-window--hot {
  color: var(--k-danger);
}

.shell__plan-provider {
  color: var(--k-faint);
}

.shell__toggle {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--k-sp-2);
  background: none;
  border: none;
  border-radius: var(--k-r);
  color: var(--k-faint);
  font-size: var(--k-fs-md);
  line-height: 1;
  cursor: pointer;
}

.shell__toggle:hover {
  background: var(--k-surface2);
  color: var(--k-text);
}

// top bar — 2px rule below (zone separator), surface fill.
.shell__header {
  display: flex;
  align-items: center;
  gap: var(--k-sp-4);
  height: 56px;
  padding: 0 var(--k-sp-3);
  background: transparent;
  color: var(--k-text);
  box-shadow: none;
}

.shell__brand {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
}

.shell__mark {
  width: 20px;
  height: 20px;
  flex: none;
}

.shell__logo {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--k-text);
}

// The ⚙ / theme buttons' control, so the header has one kind of glyph button; its accent
// frame (`active`) says focus mode is on.
.shell__focus {
  flex: none;
  margin-left: var(--k-sp-2);
  --k-icon-size: var(--k-icon-md);
}

// The selected workspace, centred in the gap between the brand and the segmented nav.
// `flex: 1` claims the whole left span so the name sits midway between «КЕРМАНИЧ v0.1»
// and the nav; accent-coloured, large and heavy so it reads as the current context.
// Truncated so a long name never bleeds into the brand or the nav.
.shell__workspace {
  flex: 1;
  min-width: 0;
  text-align: center;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-lg);
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--k-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

// The nav is the widest thing in the row and the one that gives way on a narrow window: it
// shrinks first (a large shrink factor against the brand's 1) and scrolls its segments
// sideways, so it never paints over the brand and the project switcher. 120px keeps a couple
// of segments in view before the brand starts to give up its switcher.
.shell__nav {
  margin: 0 auto;
  flex: 0 1000 auto;
  min-width: 120px;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.shell__actions {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
}

// The voice pill: accent-framed — something live, not a blocker like the sign-out pill beside it.
.shell__voice {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 2px 0 8px;
  border: 1px solid var(--k-accent);
  border-radius: var(--k-r);
  color: var(--k-accent);
  font-size: 12px;
}
.shell__voice-open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 2px;
  }
}
.shell__voice-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--k-text);
}
.shell__voice-time { color: var(--k-muted); }
.shell__voice-icon { --k-icon-size: var(--k-icon-sm); }

// «Кімната відпочинку»: a text button in the quiet cluster's 28px frame, so the row stays one
// line; it lights the accent while the game is open, as KIconButton's `active` does.
.shell__break {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-muted);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;

  &:hover {
    border-color: var(--k-text);
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}
.shell__break--on {
  border-color: var(--k-accent);
  color: var(--k-accent);
}

.shell__break-dot {
  width: 7px;
  height: 7px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--k-accent);
}

// The sign-out pill: danger-framed so it reads as a blocker next to the quiet icon cluster,
// at the icon buttons' 28px height so the row stays one line.
.shell__signin {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--k-danger);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-danger);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;

  &:hover {
    background: var(--k-danger);
    color: var(--k-on-accent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.shell__form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.shell__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}

.shell__hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-muted);
}

.shell__limits {
  border-collapse: collapse;
  font-size: 12.5px;
  color: var(--k-text);

  td {
    padding: 4px 0;
    border-bottom: 1px solid var(--k-line);
  }

  td + td {
    padding-left: 16px;
    text-align: right;
  }
}

.shell__limits-note {
  color: var(--k-faint);
}

.shell__runtime-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shell__runtime-option {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  padding: 12px 14px;
  background: var(--k-bg);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  color: var(--k-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;

  &:hover {
    background: var(--k-surface);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 2px;
  }
}

// Selected: an accent frame and a faint accent wash; the text keeps its own colours so the
// hint stays readable.
.shell__runtime-option--selected,
.shell__runtime-option--selected:hover {
  background: color-mix(in srgb, var(--k-accent) 8%, var(--k-surface));
  border-color: var(--k-accent);
}

// The radio circle: an empty ring, filled with an accent dot once chosen.
.shell__runtime-option-mark {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border: 1px solid var(--k-line-strong);
  border-radius: 50%;
  transition: border-color 0.15s ease, background-color 0.15s ease;

  .shell__runtime-option:hover & {
    border-color: var(--k-muted);
  }

  .shell__runtime-option--selected & {
    border-color: var(--k-accent);
    background: var(--k-accent);
    box-shadow: inset 0 0 0 3px color-mix(in srgb, var(--k-accent) 8%, var(--k-surface));
  }
}

.shell__runtime-option-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.shell__runtime-option-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.shell__runtime-option-hint {
  font-size: 12px;
  line-height: 1.45;
  color: var(--k-muted);
}

// What every choice shares (omp behind the AI functions) and the check of that omp, in one
// quiet box under the choices.
.shell__runtime-note {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  background: var(--k-surface);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

/* The omp check's line. Muted rather than loud: a working omp is the expected case, and only
   the failure needs to catch the eye. */
.shell__runtime-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-muted);
}

.shell__runtime-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--k-success);
}
// A non-owner sees the value, cannot change it, and gets the same greyed-out signal as a
// disabled KField (which is why the opacity matches KField's :disabled rule).
.shell__readonly {
  opacity: 0.45;
  pointer-events: none;
}

.shell__members {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 16px;
  border-top: 1px solid var(--k-line);
}

.shell__members-label {
  text-align: left;
  font-size: 13px;
  color: var(--k-text);
}

.shell__member {
  display: flex;
  align-items: center;
  gap: 8px;
}

.shell__member-avatar {
  flex: none;
  width: 22px;
  height: 22px;
  border: 1px solid var(--k-line);
  border-radius: 0; // no circles anywhere in this system
  object-fit: cover;
}

.shell__member-avatar--blank {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--k-muted);
  background: var(--k-surface2);
}

.shell__member-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--k-text);
}

.shell__member-add {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.shell__keys {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shell__keys-label {
  text-align: left;
  font-size: 13px;
  color: var(--k-text);
}

.shell__keys-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.shell__dir {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shell__browse {
  align-self: flex-start;
}

.shell__danger {
  margin-right: auto; // destructive action sits apart, on the left of the footer
}

// STATUS BAR — VS Code-style footer. Full-width via the layout view "…lFf"; a thin top rule
// and compact ghost buttons, disabled until a bound project gives git a target.
.shell__footer {
  display: flex;
  align-items: center;
  gap: var(--k-sp-1);
  height: 44px;
  padding: 0 var(--k-sp-2);
  background: var(--k-bg);
  border-top: 1px solid var(--k-line-strong);
}

.shell__foot-btn {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 var(--k-sp-2);
  background: none;
  border: none;
  border-radius: var(--k-r);
  color: var(--k-muted);
  font-family: var(--k-font-mono);
  font-size: var(--k-fs-xs);
  cursor: pointer;
}

.shell__foot-btn:hover:not(:disabled) {
  background: var(--k-surface2);
  color: var(--k-text);
}

.shell__foot-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

// The Pull button's "N ↓" pill (GitHub Desktop's incoming-commits badge): shown only when
// the selected project's upstream has commits the local branch lacks.
.shell__foot-badge {
  display: inline-flex;
  align-items: center;
  margin-left: var(--k-sp-2);
  padding: 0 6px;
  height: 16px;
  border-radius: var(--k-r-pill);
  background: var(--k-line-strong);
  color: var(--k-text);
  font-weight: var(--k-fw-medium);
  line-height: 1;
}

// The current-branch read-out beside Pull: mono like the buttons, but not one — no hover, no
// pointer. A long branch name ellipsises from its tail (the prefix is what identifies it), so
// it never pushes the folder path off the bar.
.shell__foot-branch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 40ch;
  padding: 0 var(--k-sp-2);
  color: var(--k-muted);
  font-family: var(--k-font-mono);
  font-size: var(--k-fs-xs);
}
.shell__foot-branch-icon {
  --k-icon-size: var(--k-icon-xs);
}
.shell__foot-branch-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// Dock toggles are glyph-only controls, so they take the icon-button look of the ШІ-session
// header's KIconButton: a 28px square with a 1px rule and an icon-scale glyph, not a bare
// label-relative mark. `--on` (the docked side) lights the accent frame like the active state.
.shell__foot-btn--icon {
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--k-line);
  font-size: var(--k-icon-md);
}
.shell__foot-btn--icon:hover:not(:disabled) {
  background: transparent;
  border-color: var(--k-text);
  color: var(--k-text);
}
.shell__foot-btn--on {
  color: var(--k-accent);
}
.shell__foot-btn--icon.shell__foot-btn--on {
  border-color: var(--k-accent);
  color: var(--k-accent);
}
// `>_` is two characters: the label-sized mono glyph keeps it inside the 28px square.
.shell__foot-btn--term {
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-medium);
}

.shell__foot-spacer {
  flex: 1;
}

// The project folder, VS Code-style on the right edge: click to (re)bind. min-width:0 lets
// the path ellipsise instead of pushing the footer wider than the window.
.shell__foot-folder {
  max-width: 46%;
  min-width: 0;
  overflow: hidden;
}

.shell__foot-folder-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--k-faint);
}

// «Пульт · N телефонів»: a mono read-out like the rest of the bar, tinted while it is on but
// cannot be reached.
.shell__foot-remote {
  flex: none;
  gap: 6px;
  white-space: nowrap;
}
.shell__foot-remote--warn {
  color: var(--k-warning);
}
.shell__foot-remote--bad {
  color: var(--k-danger);
}

// ── File-manager dock (VS Code / Zed style) ─────────────────────────────────
// The work area and the terminal panel under it split the height between header and footer:
// the panel keeps its own (resizable) height and the work area takes the rest.
.shell__main {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 100px);
  min-height: 0;
  overflow: hidden;
}
// The page and the dock share the work area. The page keeps its own padding, so it fills
// whatever the dock leaves; the dock is a fixed column that owns its scroll. Its
// `flex: none` is what keeps the page from eating the dock's width.
.shell__workarea {
  display: flex;
  flex: 1 1 auto;
  align-items: stretch;
  min-height: 0;
  overflow: hidden;
}
.shell__page {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}
// The inset is a margin outside the card border (a padding would sit inside the frame and let
// the box fill the work area). Only top/bottom and the OUTER edge get it: the side that faces
// the page relies on the page's own 12px padding for the gutter, so the dock-to-page gap stays
// a single 12px instead of doubling to 24 (dock margin + page padding).
.shell__workarea > .shell__fm {
  flex: none;
  box-sizing: border-box;
  // The width itself is inline: dragged from .shell__fm-resizer, 340px until then.
  height: calc(100% - 2 * var(--k-sp-3));
  margin-top: var(--k-sp-3);
  margin-bottom: var(--k-sp-3);
}
.shell__workarea > .shell__fm--left {
  margin-left: var(--k-sp-3);
}
.shell__workarea > .shell__fm--right {
  margin-right: var(--k-sp-3);
}

// The seam between the page and the dock: a 7px grab strip laid over the page's own 12px
// gutter (negative margin, so it takes no width), with a 1px rule that shows only on hover,
// focus and drag — the gutter stays a plain gap at rest. Same feel as the Агенти board's
// resizer.
.shell__fm-resizer {
  position: relative;
  z-index: 3;
  flex: none;
  width: 7px;
  margin-block: var(--k-sp-3);
  cursor: col-resize;
  touch-action: none;
  user-select: none;

  &--right { margin-left: -9px; margin-right: 2px; }
  &--left { margin-right: -9px; margin-left: 2px; }

  &::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 1px;
    transform: translateX(-50%);
    background: transparent;
    transition: background 0.12s;
  }
  &:hover::before,
  &:focus-visible::before,
  &--on::before { background: var(--k-accent); }
  &:focus-visible { outline: none; }
}
</style>
