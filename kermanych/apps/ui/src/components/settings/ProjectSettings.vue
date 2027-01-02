<template>
  <SettingsFrame
    embedded
    scope="project"
    :section="section"
    :hints="[t('settings.rail.projectScope')]"
    :badges="{ 'project-env': envRows.length || undefined }"
    stateful
    :dirty="dirtyCount"
    :saving="saving"
    :error="paneError"
    @update:section="dialog.goTo"
    @save="save"
    @discard="discard"
  >
    <!-- Sections that read the bound folder say what is missing in their own fields; the way
         to fix it stands here, once, above them
         (docs/specs/2026-12-23-connect-folder-from-project-settings.md). -->
    <div v-if="connectOffered" class="set__connect" role="note">
      <div class="set__connect-text">
        <span>{{ t('settings.project.connectTitle') }}</span>
        <span class="set__note">{{ t('settings.project.connectHint') }}</span>
      </div>
      <KBtn class="set__connect-btn" variant="primary" @click="chooseFolder()">{{ t('settings.project.connect') }}</KBtn>
    </div>

    <!-- ── PROJECT · ОСНОВНЕ ────────────────────────────────────────────── -->
    <div v-if="section === 'project-basics' && draft" class="set__form">
      <!-- The binding is per machine and manual (Requirement 3): the path must
           already be a git repo, and each teammate binds their own checkout.
           Hence a picker rather than a text field, and hence this block sitting
           outside the cloud-locked group below — it works for a project the
           cloud has never heard of. First in the form: the footer's path button
           lands here, and a project a teammate created needs it before anything else. -->
      <div class="set__group">
        <span class="set__label">{{ t('settings.project.localFolder') }}</span>
        <KSkeleton v-if="folderPhase === 'skeleton'" variant="lines" :rows="2" />
        <template v-else-if="folderPhase === 'ready'">
          <div class="set__row set__row--center">
            <span class="set__path mono" :class="{ 'set__path--empty': !boundPath }">
              {{ boundPath || t('settings.project.notBound') }}
            </span>
            <KBtn :variant="isBound ? 'secondary' : 'primary'" :loading="binding" @click="chooseFolder()">
              {{ isBound ? t('settings.project.choose') : t('settings.project.connect') }}
            </KBtn>
          </div>
          <p class="set__note">{{ isBound ? t('settings.project.folderNote') : t('settings.project.connectHint') }}</p>
        </template>
      </div>

      <div class="set__rule"></div>

      <KField
        v-model="draft.name"
        :label="t('settings.project.name')"
        placeholder="my-project"
        :disabled="cloudLocked"
      />
      <KColorPicker
        v-model="draft.color"
        :label="t('settings.project.color')"
        :class="{ 'set__locked': cloudLocked }"
      />
      <!-- The non-mouse path to a move, and the only path to a COLLAPSED
           destination — a folded workspace renders no sidebar row, so it has no
           drop target at all. Same write as the drag: a patch of workspace_id. -->
      <KSelect
        v-model="draft.workspaceId"
        :label="t('settings.project.workspace')"
        :options="workspaceOptions"
        :disabled="cloudLocked"
      />
      <KField
        v-model="draft.gitRemoteUrl"
        :label="t('settings.project.gitRemote')"
        placeholder="git@github.com:org/repo.git"
        :disabled="!canEditLaunch"
      />
      <p v-if="launchManagersOnly" class="set__note">{{ t('settings.project.launchManagersOnly') }}</p>
      <!-- What the project ships (docs/specs/2026-11-03-session-browser-preview.md, decision 9).
           A cloud field like the rest of this form, so a local-only project shows it locked;
           publish() carries the local value across. '' is «Не визначено» (NULL). -->
      <div class="set__group">
        <span class="set__label">{{ t('settings.project.platform') }}</span>
        <div class="set__seg">
          <button
            v-for="p in PLATFORM_CHOICES"
            :key="p.value || 'none'"
            type="button"
            class="set__seg-btn"
            :class="{ 'set__seg-btn--on': draft.platform === p.value }"
            :aria-pressed="draft.platform === p.value"
            :disabled="cloudLocked"
            @click="draft.platform = p.value"
          >{{ t(p.labelKey) }}</button>
        </div>
        <p class="set__note">{{ t('settings.project.platformNote') }}</p>
      </div>

      <!-- DOCUMENTATION POLICY. A framed subsection of its own: the master switch
           (`docsRequired`, off by default — the operator's choice, never a migration's)
           and, while it is on, one rule per document kind in four groups. Each kind
           offers exactly DOCS_RULES[key]; the note under it explains the selected rule.
           The rules keep their values while the switch is off, so turning it back on
           restores them. `required` makes the api refuse «Створити ПР», «Закоміти» and
           «Завершити». -->
      <section class="set__docs">
        <div class="set__docs-head">
          <span class="set__docs-title">{{ t('settings.docs.policyTitle') }}</span>
          <p class="set__note">{{ t('settings.docs.policyLead') }}</p>
        </div>
        <div class="set__group">
          <KCheckbox
            v-model="draft.docsRequired"
            :label="t('settings.docs.enabled')"
            :disabled="cloudLocked"
          />
          <p class="set__note">{{ t('settings.docs.enabledHint') }}</p>
        </div>
        <template v-if="draft.docsRequired">
          <div v-for="g in DOCS_GROUPS" :key="g.key" class="set__docs-group">
            <span class="set__docs-group-title">{{ t(`settings.docs.group.${g.key}`) }}</span>
            <div v-for="k in g.kinds" :key="k" class="set__group">
              <span class="set__label">
                {{ t(`settings.docs.kind.${k}`) }}
                <code class="set__docs-path">{{ DOCS_KIND_PATH[k] }}</code>
              </span>
              <div class="set__seg">
                <button
                  v-for="r in DOCS_RULES[k]"
                  :key="r"
                  type="button"
                  class="set__seg-btn"
                  :class="{ 'set__seg-btn--on': draft[DOCS_DRAFT_FIELD[k]] === r }"
                  :aria-pressed="draft[DOCS_DRAFT_FIELD[k]] === r"
                  :disabled="cloudLocked"
                  @click="draft[DOCS_DRAFT_FIELD[k]] = r"
                >{{ t(`settings.docs.rule.${r}`) }}</button>
              </div>
              <p class="set__note">{{ t(`settings.docs.hint.${k}.${draft[DOCS_DRAFT_FIELD[k]]}`) }}</p>
            </div>
          </div>
        </template>
        <p class="set__note">
          {{ t('settings.docs.templatesBefore') }}
          <a href="#" class="set__docs-link" @click.prevent="openSkills()">{{ t('settings.docs.templatesLink') }}</a>{{ t('settings.docs.templatesAfter') }}
        </p>
      </section>

      <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>
    </div>

    <!-- ── PROJECT · GIT НАЛАШТУВАННЯ ────────────────────────────────────── -->
    <div v-else-if="section === 'project-git' && draft" class="set__form">
      <!-- The git provider (docs/specs/2026-12-07-git-providers.md, decision 2): which host's
           API every PR feature calls. «Автоматично» is what the saved remote says; an
           explicit pick is the override a host like git.company.com needs. Team-shared and
           saved on change, outside the draft and its save bar. -->
      <div class="set__group">
        <KSelect
          :label="t('settings.git.provider')"
          :model-value="gitProviderPick.value"
          :options="gitProviderOptions"
          :loading="gitProviderPick.pending"
          :disabled="cloudLocked"
          @update:model-value="gitProviderPick.set"
        />
        <p v-if="!cloudLocked && !cloudRow?.gitProvider && !detectedGitProvider" class="set__note" role="note">{{ t('settings.git.providerUnknown') }}</p>
        <p v-else class="set__note">{{ t('settings.git.providerNote') }}</p>
      </div>
      <!-- `searchable` for the same reason the launcher's fork base is: the list is the
           repo's whole `refs/heads`, so the default branch is found by typing it, not by
           scrolling past every feature branch anybody ever left behind. -->
      <KSelect
        v-model="draft.defaultBranch"
        :label="t('settings.git.defaultBranch')"
        :options="branches"
        :disabled="!canEditLaunch || !isBound"
        :loading="branchesLoading"
        :placeholder="t('settings.git.branchPlaceholder')"
        searchable
      />
      <p v-if="launchManagersOnly" class="set__note">{{ t('settings.project.launchManagersOnly') }}</p>
      <p v-else-if="!isBound" class="set__note">{{ t('settings.git.branchBindHint') }}</p>
      <KField
        v-model="draft.conventions"
        :label="t('settings.git.conventions')"
        :placeholder="t('settings.git.conventionsPlaceholder')"
        multiline
        :rows="8"
        :disabled="!canEditLaunch"
      />
      <p v-if="launchManagersOnly" class="set__note">{{ t('settings.project.launchManagersOnly') }}</p>

      <div class="set__group">
        <span class="set__label">{{ t('settings.docs.folders') }}</span>
        <p v-if="!isBound" class="set__note">{{ t('settings.docs.bindHint') }}</p>
        <div class="set__chips">
          <span v-for="(f, i) in draft.docFolders" :key="`${f}-${i}`" class="set__chip mono">
            {{ f }}
            <button
              type="button"
              class="set__chip-x"
              :aria-label="t('settings.docs.remove', { folder: f })"
              :disabled="cloudLocked"
              @click="draft.docFolders.splice(i, 1)"
            >✕</button>
          </span>
          <input
            v-model="docInput"
            class="set__chip-input mono"
            :placeholder="t('settings.docs.addPlaceholder')"
            :disabled="cloudLocked"
            @keydown.enter.prevent="addDocFolder"
            @blur="addDocFolder"
          />
        </div>
        <p class="set__note">{{ t('settings.docs.note') }}</p>
      </div>

      <div class="set__rule"></div>

      <!-- SECRETS. A token is a VALUE, so it lives where every value in this
           product lives: the bound repo's own `.env` (Requirement 9), which the
           launch path copies into each worktree via `carryFiles`. That is why
           this pane now loads the env file too, and why there is no second
           store, no second Save and no second dirty flag here — the field
           edits one row of the very table «Змінні середовища» draws.
           Masked by default for the same reason that table is: this screen is
           left open. -->
      <div class="set__group">
        <span class="set__label">{{ t('settings.git.secrets') }}</span>
        <!-- What the project's git calls work with now (docs/specs/2026-12-22-git-account-sign-in.md,
             decision 11): GIT_TOKEN, this machine's account, or nothing. The token below wins when set. -->
        <KSkeleton v-if="gitSourcePhase === 'skeleton'" variant="line" width="60%" />
        <template v-else-if="gitSourcePhase === 'ready' && gitSourceNow">
          <p v-if="gitSourceNow.kind === 'token'" class="set__note" role="status">{{ t('settings.git.source.token') }}</p>
          <template v-else-if="gitSourceNow.kind === 'account'">
            <p v-if="gitSourceNow.state === 'relogin'" class="set__note set__note--warn" role="status">
              {{ t('settings.git.source.relogin', { provider: GIT_PROVIDER_NAMES[gitSourceNow.provider] }) }}
              <a href="#" class="set__link" @click.prevent="leaveTo({ name: 'settings', params: { section: 'app-git' } })">{{ t('settings.git.source.toAccounts') }}</a>
            </p>
            <p v-else-if="gitSourceNow.reachable === false" class="set__note set__note--warn" role="status">
              {{ t('settings.git.source.unreachable') }}
              <a v-if="gitSourceNow.installUrl" class="set__link" :href="gitSourceNow.installUrl" target="_blank" rel="noopener">{{ t('settings.git.source.install') }}</a>
            </p>
            <p v-else class="set__note" role="status">
              {{ t('settings.git.source.account', { provider: GIT_PROVIDER_NAMES[gitSourceNow.provider], login: gitSourceNow.login }) }}
            </p>
          </template>
          <p v-else-if="gitSourceNow.provider && gitSourceNow.accountAvailable" class="set__note" role="status">
            {{ t('settings.git.source.none', { provider: GIT_PROVIDER_NAMES[gitSourceNow.provider] }) }}
          </p>
        </template>
        <template v-if="isBound">
          <!-- Not editable before the `.env` is read: a token typed now would be replaced
               by the late load (the same rule as the table in «Змінні середовища»). -->
          <KSkeleton v-if="envPhase === 'skeleton'" variant="block" height="52px" />
          <div v-else-if="envPhase === 'ready'" class="set__row">
            <KField
              v-model="gitToken"
              class="set__grow"
              :label="t('settings.git.token')"
              :placeholder="t('settings.git.tokenPlaceholder')"
              :type="tokenRevealed ? 'text' : 'password'"
            />
            <KBtn variant="secondary" @click="tokenRevealed = !tokenRevealed">
              {{ tokenRevealed ? t('settings.git.tokenHide') : t('settings.git.tokenReveal') }}
            </KBtn>
          </div>
          <i18n-t keypath="settings.git.secretsNote" tag="p" class="set__note">
            <template #env><span class="mono">.env</span></template>
          </i18n-t>
        </template>
        <i18n-t v-else keypath="settings.git.tokenBindHint" tag="p" class="set__note">
          <template #env><span class="mono">.env</span></template>
        </i18n-t>
      </div>

      <div class="set__rule"></div>

      <!-- «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): whether «Ревізор»
           reviews a session's branch before its pull request opens. Machine-local like «Петля
           після ПР» below, so it is read from the local api, never the cloud, and saves on change. -->
      <div class="set__group">
        <span class="set__label">{{ t('reviewCheck.settings.label') }} <span class="set__local">· {{ t('reviewCheck.settings.local') }}</span></span>
        <KSkeleton v-if="reviewCheckPhase === 'skeleton'" variant="line" width="60%" />
        <p v-else-if="reviewCheckError" class="set__note" role="alert">{{ reviewCheckError }}</p>
        <KCheckbox
          v-else-if="reviewCheckPhase === 'ready'"
          :model-value="reviewCheckPick.value"
          :loading="reviewCheckPick.pending"
          :label="t('reviewCheck.settings.enabled')"
          @update:model-value="reviewCheckPick.set"
        />
        <p class="set__note">{{ t('reviewCheck.settings.note') }}</p>
      </div>

      <div class="set__rule"></div>

      <!-- «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md, decision 2): machine-local
           like «Посіпака» — spend and provider limits are this machine's — so it is read from
           the local api, never the cloud, and each pick saves on change. -->
      <div class="set__group">
        <span class="set__label">{{ t('prLoop.settings.label') }} <span class="set__local">· {{ t('prLoop.settings.local') }}</span></span>
        <KSkeleton v-if="prLoopPhase === 'skeleton'" variant="lines" :rows="2" />
        <p v-else-if="prLoopError" class="set__note" role="alert">{{ prLoopError }}</p>
        <template v-else-if="prLoopPhase === 'ready'">
          <KSelect
            :label="t('prLoop.settings.mode')"
            :model-value="prLoopModePick.value"
            :options="PR_LOOP_MODE_OPTIONS"
            :loading="prLoopModePick.pending"
            @update:model-value="prLoopModePick.set"
          />
          <KSelect
            :label="t('prLoop.settings.rounds')"
            :model-value="prLoopRoundsPick.value"
            :options="PR_LOOP_ROUND_OPTIONS"
            :loading="prLoopRoundsPick.pending"
            @update:model-value="prLoopRoundsPick.set"
          />
          <!-- docs/specs/2026-12-31-auto-close-merged-sessions.md -->
          <KSelect
            :label="t('prLoop.settings.autoClose')"
            :model-value="prLoopAutoClosePick.value"
            :options="PR_LOOP_AUTO_CLOSE_OPTIONS"
            :loading="prLoopAutoClosePick.pending"
            @update:model-value="prLoopAutoClosePick.set"
          />
          <p class="set__note">{{ t('prLoop.settings.autoCloseNote') }}</p>
        </template>
        <p class="set__note">{{ t('prLoop.settings.note') }}</p>
      </div>
      <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>
    </div>

    <!-- ── PROJECT · ФАЙЛИ СЕСІЇ ────────────────────────────────────────── -->
    <!-- The preview commands left the cloud: the preview config is the repo's own
         `.kermanych/preview.json` (decision 2), so only the carry list stays here. -->
    <div v-else-if="section === 'project-files' && draft" class="set__form">
      <div class="set__group">
        <span class="set__label">{{ t('settings.commands.carryFiles') }}</span>
        <!-- Chips, not a comma-joined line: these are PATHS, and a list of
             paths in one input is a string nobody can read back. The input
             commits on Enter and on blur, so a typed path is never lost to a
             click somewhere else. -->
        <div class="set__chips">
          <span v-for="(f, i) in draft.carryFiles" :key="`${f}-${i}`" class="set__chip mono">
            {{ f }}
            <button
              type="button"
              class="set__chip-x"
              :aria-label="t('settings.commands.removeFile', { file: f })"
              :disabled="cloudLocked"
              @click="draft.carryFiles.splice(i, 1)"
            >✕</button>
          </span>
          <input
            v-model="carryInput"
            class="set__chip-input mono"
            :placeholder="t('settings.commands.addPathPlaceholder')"
            :disabled="cloudLocked"
            @keydown.enter.prevent="addCarryFile"
            @blur="addCarryFile"
          />
        </div>
        <i18n-t keypath="settings.commands.carryNote" tag="p" class="set__note">
          <template #env><span class="mono">.env</span></template>
        </i18n-t>
      </div>

      <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>

      <!-- «Підготовка worktree» (docs/specs/2026-12-03-project-worktree-setup.md, decision 4):
           what `origin/<base>` holds, read when the section opens. Read-only apart from the
           launch: it never joins the draft or «Зберегти». -->
      <div class="set__rule"></div>
      <div class="set__group">
        <span class="set__label">
          {{ t('settings.worktreeSetup.label') }}
          <span v-if="wtSetupValue" class="set__local mono">
            · {{ t('settings.worktreeSetup.source', { path: WORKTREE_CONFIG_PATH, ref: wtSetupValue.ref }) }}<template v-if="wtSetupValue.stale"> · {{ t('settings.worktreeSetup.stale') }}</template>
          </span>
        </span>
        <p v-if="!isBound" class="set__note">{{ t('settings.worktreeSetup.unbound') }}</p>
        <KSkeleton v-else-if="wtSetupPhase === 'skeleton'" variant="lines" :rows="2" />
        <p v-else-if="wtSetupError" class="set__error" role="alert">{{ t('settings.worktreeSetup.readFailed', { error: wtSetupError }) }}</p>
        <div v-else-if="wtSetupValue && wtSetupView" class="set__wt" :class="`set__wt--${wtSetupView.kind}`">
          <div class="set__wt-text">
            <template v-if="wtSetupView.kind === 'missing'">
              <span>⚠ {{ t('settings.worktreeSetup.missing') }}</span>
              <i18n-t v-if="wtSetupValue.previewSetup" keypath="settings.worktreeSetup.previewBase" tag="span" class="set__wt-sub">
                <template #command><span class="mono">{{ wtSetupValue.previewSetup }}</span></template>
              </i18n-t>
            </template>
            <span v-else-if="wtSetupView.kind === 'progress'">
              ○ {{ wtSetupView.card.branch ? t('settings.worktreeSetup.progressSession', { branch: wtSetupView.card.branch }) : t('settings.worktreeSetup.progressCard') }}
              · {{ t(`agents.statusWord.${STATUS_WORD[wtSetupView.card.status]}`) }}<template v-if="wtSetupView.card.prUrl">
                · <a class="set__link" :href="wtSetupView.card.prUrl" target="_blank" rel="noopener">{{ t('settings.worktreeSetup.pr', { number: prNumber(wtSetupView.card.prUrl) }) }}</a></template>
            </span>
            <i18n-t v-else-if="wtSetupView.kind === 'invalid'" keypath="settings.worktreeSetup.invalid" tag="span">
              <template #error><span class="mono">{{ wtSetupView.error }}</span></template>
            </i18n-t>
            <template v-else>
              <i18n-t keypath="settings.worktreeSetup.ready" tag="span">
                <template #command><span class="mono">{{ wtSetupView.setup }}</span></template>
              </i18n-t>
              <span class="set__wt-sub">
                {{ wtSetupView.teardown ? t('settings.worktreeSetup.teardownYes') : t('settings.worktreeSetup.teardownNo') }}
                · {{ t('settings.worktreeSetup.timeout', { n: wtSetupView.timeout }) }}
              </span>
            </template>
          </div>
          <template v-if="wtSetupView.kind === 'progress'">
            <KBtn
              v-if="wtSetupView.card.sessionId"
              variant="secondary"
              :loading="wtOpenSession.busy.value"
              @click="wtOpenSession.run(wtSetupView.card.sessionId)"
            >{{ t('settings.worktreeSetup.openSession') }}</KBtn>
            <KBtn
              v-else
              variant="secondary"
              :loading="wtOpenCard.busy.value"
              @click="wtOpenCard.run(wtSetupView.card.taskId)"
            >{{ t('settings.worktreeSetup.openCard') }}</KBtn>
          </template>
          <KBtn
            v-else
            :variant="wtSetupView.kind === 'ready' ? 'secondary' : 'primary'"
            :loading="wtLaunch.busy.value"
            :disabled="!wtSetupValue.cloud"
            :title="wtSetupValue.cloud ? t('settings.worktreeSetup.launchTip') : t('settings.worktreeSetup.cloudOff')"
            @click="wtLaunch.run()"
          ><KAiMark />{{ t(`settings.worktreeSetup.${WT_LAUNCH_LABEL[wtSetupView.kind]}`) }}</KBtn>
        </div>
      </div>
    </div>

    <!-- ── PROJECT · ЗАПУСК ЗАДАЧ ───────────────────────────────────────── -->
    <div v-else-if="section === 'project-defaults' && draft" class="set__form">
      <KSelect
        v-model="draft.defaultModel"
        :label="t('settings.defaults.model')"
        :options="defaultModelPickOptions"
        :placeholder="t('settings.defaults.placeholder')"
        :disabled="cloudLocked"
        :loading="store.modelsLoading"
        searchable
      />
      <ModelCatalogNote />
      <KSelect
        v-model="draft.defaultEffort"
        :label="t('settings.defaults.effort')"
        :options="defaultEffortPickOptions"
        :placeholder="t('settings.defaults.placeholder')"
        :disabled="cloudLocked"
      />
      <p class="set__note">{{ t('settings.defaults.note') }}</p>
      <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>
    </div>


    <!-- ── PROJECT · ЗМІННІ СЕРЕДОВИЩА ──────────────────────────────────── -->
    <div v-else-if="section === 'project-env'" class="set__form set__form--wide">
      <p v-if="!isBound" class="set__note">
        <i18n-t keypath="settings.env.bindHint" tag="span">
          <template #env><span class="mono">.env</span></template>
        </i18n-t>
      </p>
      <template v-else>
        <KEnvEditor v-model="envRows" :ignored="envFile.ignored" :flags-locked="cloudLocked" :loading="envNotLoaded" />
        <p v-if="missingRequired.length" class="set__error" role="alert">
          {{ t('settings.env.missingRequired', { keys: missingRequired.join(', ') }) }}
        </p>
        <p v-if="cloudLocked" class="set__note">
          {{ t('settings.env.requiredLocked', { hint: noCloudRowHint }) }}
        </p>
      </template>
    </div>

    <!-- ── PROJECT · НЕБЕЗПЕЧНА ЗОНА ────────────────────────────────────── -->
    <div v-else-if="section === 'project-danger'" class="set__form">
      <div class="set__danger">
        <span class="set__danger-text">
          <span class="set__danger-title">{{ t('settings.danger.projectTitle') }}</span>
          <span class="set__note">{{ t('settings.danger.projectNote') }}</span>
        </span>
        <KBtn
          variant="ghost"
          class="set__danger-btn"
          :disabled="!isOwnerOfProject"
          @click="deleteProjectOpen = true"
        >{{ t('settings.danger.delete') }}</KBtn>
      </div>
      <p v-if="!isOwnerOfProject" class="set__note">{{ t('settings.danger.projectOwnerOnly') }}</p>
    </div>

    <!-- Server-side directory browser (GET /api/fs/list). Its choice becomes THIS
         machine's binding for the selected project. -->
    <KDirPicker v-model="pickerOpen" :start="boundPath" @select="bindTo" />

    <!-- A short cloud write: the confirmation stays open and cannot be dismissed while it runs,
         and closes only on success — a failure is shown inside, beside the button that caused it. -->
    <KModal
      v-model="deleteProjectOpen"
      :title="t('settings.deleteProject.title', { name: projectName })"
      :persistent="deletingProject"
    >
      <div class="set__modal">
        <p class="set__error" role="alert">{{ t('settings.deleteProject.warn', { name: projectName }) }}</p>
        <p class="set__note">{{ t('settings.deleteProject.note') }}</p>
        <p v-if="deleteError" class="set__error" role="alert">{{ deleteError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="deletingProject" @click="deleteProjectOpen = false">{{ t('settings.modal.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="deletingProject" @click="confirmDeleteProject">{{ t('settings.danger.delete') }}</KBtn>
      </template>
    </KModal>
  </SettingsFrame>
</template>

<script setup lang="ts">
// A project's settings, the inside of the modal its sidebar menu opens
// (docs/specs/2026-12-27-settings-scopes-modal.md): the CLOUD config any workspace member may edit
// (projects_update_member) except the three launch fields, which belong to the workspace's owner
// and managers (projects_guard_managers), plus THIS machine's folder and its `.env`.
//
// `projectId` is the project the modal was opened for, not the selected one, and never changes
// under this component: SettingsDialog keys it by the opening, so nothing here handles a switch.
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';
import { useI18n } from 'vue-i18n';
import {
  DEFAULT_DOCS_POLICY,
  DOCS_LAYOUT,
  DOCS_RULES,
  GIT_PROVIDERS,
  GIT_PROVIDER_NAMES,
  PR_LOOP_DEFAULTS,
  PR_LOOP_MAX_ROUNDS_MAX,
  PR_LOOP_MAX_ROUNDS_MIN,
  REVIEW_CHECK_DEFAULTS,
  WORKTREE_CONFIG_PATH,
  WORKTREE_SETUP_DEFAULT_MINUTES,
  detectGitProvider,
  isGitProvider,
  PR_LOOP_AUTO_CLOSE,
  isPrLoopAutoClose,
  isPrLoopMode,
  type DocsPolicyKey,
  type DocsRule,
  type EnvFileView,
  type GitCredentialSource,
  type Platform,
  type PrLoopSettings,
  type ProjectWorktreeSetup,
  type ProjectWorktreeSetupCard,
  type ReviewCheckSettings,
  type SessionStatus,
  type ThinkingLevel,
} from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { usePrLoop } from 'stores/pr-loop';
import { useCukChat } from 'stores/cuk-chat';
import { useOnboarding } from 'stores/onboarding';
import { useSettingsDialog } from 'stores/settings-dialog';
import { api } from '../../lib/api';
import { modelOptions, effortOptions } from '../../lib/models';
import { EFFORT_OPTIONS } from '../../lib/effort';
import { isMoveRefusal, launchFieldsRefusalText, moveRefusalText, NO_ROWS } from '../../lib/cloud-errors';
import {
  buildEnvRows,
  changedFields,
  envEdits,
  envKeysChange,
  folderState,
  launchFieldsPatch,
  PLATFORM_CHOICES,
  setEnvValue,
  type EnvRow,
} from '../../lib/settings';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useOptimisticValue } from '../../composables/useOptimisticValue';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KField from 'components/kit/KField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KColorPicker from 'components/kit/KColorPicker.vue';
import KEnvEditor from 'components/kit/KEnvEditor.vue';
import KDirPicker from 'components/kit/KDirPicker.vue';
import KAiMark from 'components/kit/KAiMark.vue';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KModal from 'components/kit/KModal.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import SettingsFrame from './SettingsFrame.vue';

const props = defineProps<{ projectId: string; section: string }>();

const store = useOrchestrator();
const projects = useProjects();
const onb = useOnboarding();
const dialog = useSettingsDialog();
const router = useRouter();
const { t } = useI18n();

const paneError = ref<string | null>(null);
watch(
  () => props.section,
  () => (paneError.value = null),
);

// A link out of the settings: the modal steps aside for the screen it names, once the operator
// has agreed to lose what is not saved.
async function leaveTo(to: RouteLocationRaw): Promise<void> {
  if (await dialog.close()) await router.push(to);
}

// «ШІ-команда» shows the project selected at the top, which need not be the one configured here:
// it is selected first, or the templates would be overridden in another project. `scope=project`
// because that page keeps its scope as local state and may have been left at another one.
async function openSkills(): Promise<void> {
  if (!(await dialog.close())) return;
  if (store.selectedProjectId !== props.projectId) {
    store.selectProject(props.projectId);
    // «Тестування» under the modal clears its address for the new project; navigate after that,
    // or its `replace` cancels this one.
    await nextTick();
  }
  await router.push({ name: 'ai-team', params: { section: 'skills' }, query: { scope: 'project' } });
}

// The LOCAL row carries this machine's binding; the CLOUD project is the source
// of truth for config. Same id, two lookups — the shell's idiom.
const localRow = computed(() => store.projects.find((p) => p.id === props.projectId));
const cloudRow = computed(() => projects.byId.get(props.projectId));
const projectName = computed(() => cloudRow.value?.name ?? localRow.value?.name ?? '');
const boundPath = computed(() => localRow.value?.localRepoPath ?? '');
const isBound = computed(() => !!boundPath.value);
const folder = computed(() => folderState(store.snapshotReceived, boundPath.value));
const folderPhase = useLoadPhase(() => folder.value === 'loading');
// The «not connected» notice: only where a field needs the folder, and only once the snapshot
// has said so. «Основне» has the folder's own block instead.
const FOLDER_SECTIONS: ReadonlySet<string> = new Set(['project-git', 'project-files', 'project-env']);
const connectOffered = computed(() => FOLDER_SECTIONS.has(props.section) && folder.value === 'unbound');

// Deleting a project stays owner-only; everything else about it is shared work per
// the approved role matrix. Ownership resolves through the project's WORKSPACE —
// projects.owner_id was dropped.
const isOwnerOfProject = computed(() => projects.isOwner(props.projectId));

// IS THE PROJECT IN THE CLOUD AT ALL? A «поза хмарою» local row — made before the team cloud
// existed, or while Supabase was unreachable — has settings too, and shared config has nowhere
// to go for it. Its inputs are locked rather than merely unsaveable: a field that accepts text
// and drops it is worse than one that refuses it. The binding and the `.env` VALUES stay live;
// those are this machine's business and always worked without a cloud row.
const cloudLocked = computed(() => !cloudRow.value);

// The base branch, the conventions and the git remote decide what runs on every teammate's machine,
// so only the owner or a manager of the project's workspace changes them. The role comes from the
// workspace's roster, read each time the form opens: until it answers the fields are locked with no
// reason given, and a failed read leaves them locked.
const canEditLaunch = computed(() => !!cloudRow.value && projects.canManageWorkspace(cloudRow.value.workspaceId));
const launchManagersOnly = computed(
  () => !!cloudRow.value && projects.roleSettled(cloudRow.value.workspaceId) && !canEditLaunch.value,
);
watch(
  () => cloudRow.value?.workspaceId,
  (workspaceId) => {
    if (workspaceId) void projects.loadMembers(workspaceId).catch(() => undefined);
  },
  { immediate: true },
);

// The refusal behind those locked fields has to name the RIGHT reason, because the cloud row is
// missing in TWO states that are not the same sentence: a project we KNOW is local-only (a cloud
// list was read and it is not in it), and a cloud list we have not read yet or failed to read.
// Only the first has a way out to offer.
const noCloudRowHint = computed(() =>
  projects.listRead
    ? t('settings.project.noCloudRowLocal')
    : t('settings.project.noCloudRowPending'),
);

const workspaceOptions = computed(() =>
  // {value,label}, never bare names: two workspaces may legitimately share one,
  // and a name-keyed select would move the project into whichever matched first.
  projects.workspaces.map((w) => ({ value: w.id, label: w.name })),
);

// ── PROJECT DRAFT ───────────────────────────────────────────────────────────
interface ProjectDraft {
  name: string;
  color: string;
  workspaceId: string;
  gitRemoteUrl: string;
  defaultBranch: string;
  defaultModel: string;
  defaultEffort: ThinkingLevel | '';
  conventions: string;
  // What the project ships; '' is «Не визначено».
  platform: Platform | '';
  carryFiles: string[];
  docFolders: string[];
  docsRequired: boolean;
  // The documentation policy, flat so changedFields compares it field by field.
  docsSpec: DocsRule;
  docsPlan: DocsRule;
  docsSchemas: DocsRule;
  docsHandoff: DocsRule;
  docsApiRequest: DocsRule;
  docsDesign: DocsRule;
}

// The policy rows of the «Документація» subsection: four groups, the draft field each
// kind edits, and the folder shown beside its label.
type DocsDraftField = 'docsSpec' | 'docsPlan' | 'docsSchemas' | 'docsHandoff' | 'docsApiRequest' | 'docsDesign';
const DOCS_DRAFT_FIELD: Record<DocsPolicyKey, DocsDraftField> = {
  spec: 'docsSpec',
  plan: 'docsPlan',
  schemas: 'docsSchemas',
  handoff: 'docsHandoff',
  apiRequest: 'docsApiRequest',
  design: 'docsDesign',
};
const DOCS_KIND_PATH: Record<DocsPolicyKey, string> = {
  spec: `${DOCS_LAYOUT.specs}/`,
  plan: `${DOCS_LAYOUT.plans}/`,
  schemas: `${DOCS_LAYOUT.schemas}/`,
  handoff: `${DOCS_LAYOUT.handoffs}/`,
  apiRequest: `${DOCS_LAYOUT.apiRequests}/`,
  design: `${DOCS_LAYOUT.design}/`,
};
const DOCS_GROUPS: { key: 'task' | 'living' | 'frontBack' | 'screens'; kinds: DocsPolicyKey[] }[] = [
  { key: 'task', kinds: ['spec', 'plan'] },
  { key: 'living', kinds: ['schemas'] },
  { key: 'frontBack', kinds: ['handoff', 'apiRequest'] },
  // It decides whether every session of the project is told that designs live there (policyLine).
  { key: 'screens', kinds: ['design'] },
];

const draft = ref<ProjectDraft | null>(null);
const base = ref<ProjectDraft | null>(null);
const carryInput = ref('');
const docInput = ref('');

function seedProject(): void {
  const c = cloudRow.value;
  const row = localRow.value;
  if (!c && !row) {
    draft.value = null;
    base.value = null;
    return;
  }
  const policy = c?.docsPolicy ?? row?.docsPolicy ?? DEFAULT_DOCS_POLICY;
  const next: ProjectDraft = {
    name: c?.name ?? row?.name ?? '',
    color: c?.color ?? row?.color ?? '',
    workspaceId: c?.workspaceId ?? '',
    gitRemoteUrl: c?.gitRemoteUrl ?? '',
    defaultBranch: c?.defaultBranch ?? row?.defaultBranch ?? '',
    defaultModel: c?.defaultModel ?? row?.defaultModel ?? '',
    defaultEffort: c?.defaultEffort ?? row?.defaultEffort ?? '',
    conventions: c?.conventions ?? row?.conventions ?? '',
    platform: c?.platform ?? row?.platform ?? '',
    carryFiles: [...(c?.carryFiles ?? row?.carryFiles ?? ['.env'])],
    docFolders: [...(c?.docFolders ?? row?.docFolders ?? [])],
    docsRequired: c?.docsRequired ?? row?.docsRequired ?? false,
    docsSpec: policy.spec,
    docsPlan: policy.plan,
    docsSchemas: policy.schemas,
    docsHandoff: policy.handoff,
    docsApiRequest: policy.apiRequest,
    docsDesign: policy.design,
  };
  draft.value = { ...next, carryFiles: [...next.carryFiles], docFolders: [...next.docFolders] };
  base.value = next;
}

const configDirty = computed(() =>
  draft.value && base.value ? changedFields(draft.value, base.value) : [],
);

// Re-seed on a cloud row arriving or changing — load() may resolve after the modal opens, so a
// form seeded from an empty store would sit blank for good. Never while the operator has unsaved
// edits: a socket project_update from a teammate must not eat what is being typed.
watch(
  [cloudRow, localRow],
  () => {
    if (configDirty.value.length === 0) seedProject();
  },
  { immediate: true },
);

// GET /projects/:id/branches answers `project not bound` without a binding, so do not ask.
// Non-fatal either way: the picker degrades to the value already chosen. Re-opening the section
// refetches without blanking the list it already shows.
const branches = ref<string[]>([]);
const branchesRead = ref(false);
const branchesLoading = computed(() => isBound.value && !branchesRead.value);
watch(
  [() => props.section, isBound],
  async ([key, bound]) => {
    if (key !== 'project-git' || !bound) return;
    try {
      branches.value = (await store.listBranches(props.projectId)).branches;
    } catch {
      branches.value = [];
    }
    branchesRead.value = true;
  },
  { immediate: true },
);

function addCarryFile(): void {
  const path = carryInput.value.trim();
  carryInput.value = '';
  if (!path || !draft.value || draft.value.carryFiles.includes(path)) return;
  draft.value.carryFiles.push(path);
}

function addDocFolder(): void {
  const path = docInput.value.trim().replace(/^\/+|\/+$/g, '');
  docInput.value = '';
  if (!path || !draft.value || draft.value.docFolders.includes(path)) return;
  draft.value.docFolders.push(path);
}

// The «Запуск задач» pane's model and effort pickers, from the same omp catalog the launcher
// and the board editor read; «за замовчуванням» (the placeholder) leaves the choice to omp.
// The effort ladder narrows to the chosen model's own, exactly as the launcher's does.
const defaultModelPickOptions = computed(() => modelOptions(store.models));
const defaultEffortPickOptions = computed(() => {
  const allowed = effortOptions(store.models, draft.value?.defaultModel || undefined);
  return EFFORT_OPTIONS.filter((o) => allowed.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) }));
});

// ── ENV ─────────────────────────────────────────────────────────────────────
// `entries` is the file as loaded — the baseline every edit is diffed against and
// the input `envEdits` derives its removals from. `ignored: true` until proven
// otherwise, so a load that never happened does not accuse the repo of committing
// its secrets.
const envFile = ref<EnvFileView>({ entries: [], ignored: true });

// «Git» → what the project works with now (GET /projects/:id/git-source). Asks the host, so it may
// take a second; read again after every `.env` read or save, kept on screen while it refreshes.
// `undefined` until the first answer.
const gitSourceNow = ref<GitCredentialSource | null>();
const gitSourcePhase = useLoadPhase(() => gitSourceNow.value === undefined);
watch(
  [() => props.section, envFile],
  async ([key]) => {
    if (key !== 'project-git') return;
    try {
      gitSourceNow.value = await api.projectGitSource(props.projectId);
    } catch {
      // Nothing to say about the credential is better than a wrong line; the token field still works.
      gitSourceNow.value = null;
    }
  },
  { immediate: true },
);

const envRows = ref<EnvRow[]>([]);
const envBase = ref<EnvRow[]>([]);
// Whether the table below reflects a `.env` this machine really read. It is what stops a save
// made in any other section from patching `envKeys` off an empty table and wiping the shared
// checklist — see `envKeysChange`.
const envLoaded = ref(false);

function seedEnvRows(): void {
  const rows = buildEnvRows(envFile.value.entries, cloudRow.value?.envKeys ?? []);
  envRows.value = rows.map((r) => ({ ...r }));
  envBase.value = rows;
}

const envDirty = computed(() => {
  const a = envRows.value;
  const b = envBase.value;
  if (a.length !== b.length) return true;
  return a.some((r, i) => {
    const o = b[i];
    return !o || o.key !== r.key || o.value !== r.value || o.required !== r.required;
  });
});

const missingRequired = computed(() =>
  envRows.value.filter((r) => r.required && r.key.trim() && !r.value).map((r) => r.key.trim()),
);

// Lazily, and only for the sections that show it: reading a `.env` is a disk hit
// the other project sections have no use for. TWO of them need it — the env table
// and «Git Налаштування», whose GIT_TOKEN field is one row of the same file — and
// both go through this one read, so the token cannot be edited against a file the
// modal never loaded. Skipped while the table is dirty — a refetch there would
// silently replace typed secrets.
const ENV_SECTIONS = new Set(['project-env', 'project-git']);

// Whether the `.env` was read, or tried and failed. Until then the table and the GIT_TOKEN field
// are a skeleton and take no input — a row typed into the empty table would be replaced by the
// late load.
const envRead = ref(false);
const envNotLoaded = computed(() => isBound.value && !envRead.value);
const envPhase = useLoadPhase(() => envNotLoaded.value);
watch(
  [() => props.section, isBound],
  async ([key, bound]) => {
    if (!ENV_SECTIONS.has(key) || !bound || envDirty.value) return;
    let file: EnvFileView | null = null;
    let error: string | null = null;
    try {
      file = await store.getEnv(props.projectId);
    } catch (e) {
      error = errorText(e);
    }
    // Dropped: a reply that would replace rows typed while a refresh was in flight.
    if (envDirty.value) return;
    envFile.value = file ?? { entries: [], ignored: true };
    envLoaded.value = file !== null;
    paneError.value = error;
    envRead.value = true;
    seedEnvRows();
  },
  { immediate: true },
);

// THE «Секрети» FIELD of «Git Налаштування»: one row of the table above, not a
// store of its own. A token is a VALUE, and values live in the bound repo's `.env`
// (Requirement 9) which the launch path copies into every worktree — so writing
// here marks `envDirty` and rides saveProject() with everything else. The row
// arithmetic (add / update / drop, and what a required key does instead) is
// `setEnvValue` in lib/settings.ts, where it is tested.
const GIT_TOKEN_KEY = 'GIT_TOKEN';
const tokenRevealed = ref(false);
const gitToken = computed<string>({
  get: () => envRows.value.find((r) => r.key === GIT_TOKEN_KEY)?.value ?? '',
  set: (value) => {
    envRows.value = setEnvValue(envRows.value, GIT_TOKEN_KEY, value);
  },
});

// ── DIRTY / SAVE ────────────────────────────────────────────────────────────
const dirtyCount = computed(() => configDirty.value.length + (envDirty.value ? 1 : 0));

function discard(): void {
  paneError.value = null;
  seedProject();
  envRows.value = envBase.value.map((r) => ({ ...r }));
}

async function saveProject(d: ProjectDraft, name: string): Promise<void> {
  const id = props.projectId;
  // LOCAL VALUES FIRST, then cloud config — the same order the env modal used, and
  // the reason the catch below can say which half landed. The local write is the
  // one that cannot be refused for a permissions reason.
  if (envDirty.value && isBound.value) {
    const edits = envEdits(envRows.value, envFile.value.entries);
    if (Object.keys(edits.set).length || edits.remove.length) {
      envFile.value = await store.saveEnv(id, edits);
    }
  }
  const envKeys = envKeysChange(envLoaded.value, envRows.value, cloudRow.value?.envKeys ?? []);
  // `workspaceId` is sent only when it CHANGED. Re-sending the current one would
  // pass WITH CHECK anyway, but it would make every unrelated config save depend
  // on the move policy — and it is what tells the catch which refusal to expect.
  const moved = !!d.workspaceId && d.workspaceId !== cloudRow.value?.workspaceId;
  if (cloudRow.value && (configDirty.value.length > 0 || envKeys)) {
    // CLOUD first for config (design D1: it is the source of truth), and patch()
    // then mirrors the returned row into the local registry — so the offline cache
    // the launch path reads matches what the team sees. Empty strings become NULLs
    // in toProjectRow(), which is how a field gets cleared.
    await projects.patch(id, {
      name,
      color: d.color,
      ...(base.value ? launchFieldsPatch(d, base.value) : {}),
      defaultModel: d.defaultModel,
      defaultEffort: d.defaultEffort,
      platform: d.platform,
      // Never store an empty carry list: the launch path would copy nothing into
      // the worktree.
      carryFiles: d.carryFiles.length ? d.carryFiles : ['.env'],
      docFolders: d.docFolders,
      docsRequired: d.docsRequired,
      docsPolicy: {
        spec: d.docsSpec,
        plan: d.docsPlan,
        schemas: d.docsSchemas,
        handoff: d.docsHandoff,
        apiRequest: d.docsApiRequest,
        design: d.docsDesign,
      },
      ...(envKeys ? { envKeys } : {}),
      ...(moved ? { workspaceId: d.workspaceId } : {}),
    });
  }
  seedProject();
  seedEnvRows();
}

// One guard for the button and ⌘S: a second press while the write runs does nothing.
const { run: save, busy: saving } = useAsyncAction(async () => {
  const d = draft.value;
  if (!d || dirtyCount.value === 0) return;
  paneError.value = null;
  const name = d.name.trim();
  if (!name) {
    paneError.value = t('settings.project.nameRequired');
    return;
  }
  try {
    await saveProject(d, name);
    store.notify(t('settings.save.saved'));
  } catch (e) {
    const raw = errorText(e);
    const launchRefusal = launchFieldsRefusalText(raw);
    if (launchRefusal) {
      paneError.value = launchRefusal;
      // The role was taken away after the form read it. Read it again, which locks the fields, and
      // put back their saved values: a locked field nobody can change must not fail every next save.
      const workspaceId = cloudRow.value?.workspaceId;
      if (workspaceId) await projects.loadMembers(workspaceId).catch(() => undefined);
      if (draft.value && base.value) {
        draft.value.gitRemoteUrl = base.value.gitRemoteUrl;
        draft.value.defaultBranch = base.value.defaultBranch;
        draft.value.conventions = base.value.conventions;
      }
    } else if (d.workspaceId !== cloudRow.value?.workspaceId && isMoveRefusal(raw)) {
      paneError.value = moveRefusalText(raw);
      // The write was refused, so nothing moved; re-read so the tree cannot keep
      // showing a membership the server has already taken away. That refetch also
      // removes the destination from `workspaceOptions` while the draft still
      // holds its uuid — KSelect deliberately keeps a value it was never offered,
      // which here would put a bare uuid beside a Ukrainian refusal and let a
      // second Save re-attempt the same doomed move.
      await projects.load();
      if (draft.value) draft.value.workspaceId = cloudRow.value?.workspaceId ?? '';
    } else if (NO_ROWS.test(raw)) {
      paneError.value = envDirty.value
        ? t('settings.save.envSavedNotCloud')
        : t('settings.save.notMember');
    } else {
      paneError.value = raw;
    }
  }
});

// ── BINDING ─────────────────────────────────────────────────────────────────
const pickerOpen = ref(false);

// An unbound project is brought onto this machine by the project wizard in «Підключити» mode,
// which can also clone it; the modal is still here when it is done. Moving an already bound project
// to another folder is just the folder picker.
function chooseFolder(): void {
  if (folder.value === 'loading') return;
  if (folder.value === 'unbound') {
    onb.openWizard({ mode: 'connect', projectId: props.projectId, doneLabel: t('onboarding.wizard.done.toSettings'), onDone: () => {} });
    return;
  }
  pickerOpen.value = true;
}

// The three refusals PUT /api/projects/:id/binding actually returns — the first
// two from bindProject, the third from registry.patchProject when this machine has
// no row for the project at all. Anything else shows verbatim: the api's own
// message beats a guess.
const BIND_ERRORS = computed<Record<string, string>>(() => ({
  'local repo path cannot be empty': t('settings.binding.emptyPath'),
  'local repo path is not a git repo': t('settings.binding.notGitRepo'),
  'project not found': t('settings.binding.projectNotFound'),
}));

// Runs after the folder picker closes; «Обрати» spins until the binding is written.
const { run: bindTo, busy: binding } = useAsyncAction(
  async (path: string) => {
    const bound = await store.setProjectBinding(props.projectId, path);
    // project_update streams back over the socket, so the path above and the
    // sidebar tile refresh themselves.
    store.notify(t('settings.binding.bound', { path: bound.localRepoPath }));
  },
  {
    onError: (e) => {
      const raw = errorText(e);
      store.notify(BIND_ERRORS.value[raw] ?? raw, 'error', 6000);
    },
  },
);

// ── DANGER ──────────────────────────────────────────────────────────────────
const deleteProjectOpen = ref(false);
const deleteError = ref<string | null>(null);

const { run: confirmDeleteProject, busy: deletingProject } = useAsyncAction(
  async () => {
    deleteError.value = null;
    await projects.remove(props.projectId);
    deleteProjectOpen.value = false;
    // Nothing is left to configure. The prune emits project_removed over the socket, which clears
    // the selection if it was this project.
    dialog.drop();
    store.notify(t('settings.deleteProject.done'));
  },
  {
    onError: (e) => {
      const raw = errorText(e);
      if (raw.startsWith('cloud delete unconfirmed')) {
        // The delete itself did not error; only the confirming re-read did. Do not
        // accuse the user of a refusal for something that most likely landed.
        deleteError.value = t('settings.deleteProject.unconfirmed');
      } else if (raw.startsWith('cloud refused the delete')) {
        deleteError.value = t('settings.deleteProject.refused');
      } else {
        deleteError.value = raw;
      }
    },
  },
);

dialog.usePanel({ dirty: () => dirtyCount.value > 0, busy: () => saving.value || deletingProject.value });

// «Git-провайдер»: the cloud project's override, saved on change (any member, like the rest of
// the project config). 'auto' is no override — the provider the saved remote says.
const detectedGitProvider = computed(() => detectGitProvider(cloudRow.value?.gitRemoteUrl));
const gitProviderOptions = computed<KSelectOption[]>(() => [
  {
    value: 'auto',
    label: t('settings.git.providerAuto', {
      detected: detectedGitProvider.value ? GIT_PROVIDER_NAMES[detectedGitProvider.value] : t('settings.git.providerNone'),
    }),
  },
  ...GIT_PROVIDERS.map((p) => ({ value: p, label: GIT_PROVIDER_NAMES[p] })),
]);
const gitProviderPick = reactive(
  useOptimisticValue<string>(
    () => cloudRow.value?.gitProvider ?? 'auto',
    async (next) => {
      if (!cloudRow.value) return;
      await projects.patch(props.projectId, { gitProvider: isGitProvider(next) ? next : '' });
    },
  ),
);

// «Перевірка перед ПР» per project, on this machine only
// (docs/specs/2026-12-22-agent-team-workflow.md): read on entering «Git».
const reviewCheckSettings = ref<ReviewCheckSettings>();
const reviewCheckError = ref('');
const reviewCheckPhase = useLoadPhase(() => !reviewCheckSettings.value && !reviewCheckError.value);
const reviewCheckPick = reactive(
  useOptimisticValue<boolean>(
    () => reviewCheckSettings.value?.enabled ?? REVIEW_CHECK_DEFAULTS.enabled,
    async (next) => {
      reviewCheckSettings.value = await api.setReviewCheckSettings(props.projectId, { enabled: next });
    },
  ),
);
watch(
  () => props.section,
  async (key) => {
    if (key !== 'project-git') return;
    reviewCheckError.value = '';
    try {
      reviewCheckSettings.value = await api.reviewCheckSettings(props.projectId);
    } catch (e) {
      reviewCheckError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Петля після ПР» per project, on this machine only: read on entering «Git».
const prLoopStore = usePrLoop();
const prLoopSettings = ref<PrLoopSettings>();
const prLoopError = ref('');
const prLoopPhase = useLoadPhase(() => !prLoopSettings.value && !prLoopError.value);
const PR_LOOP_MODE_OPTIONS = computed<readonly KSelectOption[]>(() => [
  { value: 'auto', label: t('prLoop.settings.modeAuto') },
  { value: 'manual', label: t('prLoop.settings.modeManual') },
]);
const PR_LOOP_ROUND_OPTIONS: readonly KSelectOption[] = Array.from(
  { length: PR_LOOP_MAX_ROUNDS_MAX - PR_LOOP_MAX_ROUNDS_MIN + 1 },
  (_, i) => String(PR_LOOP_MAX_ROUNDS_MIN + i),
).map((n) => ({ value: n, label: n }));
const PR_LOOP_AUTO_CLOSE_OPTIONS = computed<readonly KSelectOption[]>(() =>
  PR_LOOP_AUTO_CLOSE.map((v) => ({ value: v, label: t(`prLoop.settings.autoCloseFor.${v}`) })),
);
async function savePrLoop(patch: Partial<PrLoopSettings>): Promise<void> {
  prLoopSettings.value = await prLoopStore.saveSettings(props.projectId, patch);
}
const prLoopModePick = reactive(
  useOptimisticValue<string>(
    () => prLoopSettings.value?.mode ?? PR_LOOP_DEFAULTS.mode,
    async (next) => {
      if (isPrLoopMode(next)) await savePrLoop({ mode: next });
    },
  ),
);
const prLoopRoundsPick = reactive(
  useOptimisticValue<string>(
    () => String(prLoopSettings.value?.maxRounds ?? PR_LOOP_DEFAULTS.maxRounds),
    (next) => savePrLoop({ maxRounds: Number(next) }),
  ),
);
const prLoopAutoClosePick = reactive(
  useOptimisticValue<string>(
    () => prLoopSettings.value?.autoClose ?? PR_LOOP_DEFAULTS.autoClose,
    async (next) => {
      if (isPrLoopAutoClose(next)) await savePrLoop({ autoClose: next });
    },
  ),
);
watch(
  () => props.section,
  async (key) => {
    if (key !== 'project-git') return;
    prLoopError.value = '';
    try {
      prLoopSettings.value = await prLoopStore.settings(props.projectId);
    } catch (e) {
      prLoopError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Підготовка worktree» in «Файли сесії» (docs/specs/2026-12-03-project-worktree-setup.md): read
// when the section opens for a bound project — the api fetches origin first, so a few seconds.
// A reread after a launch keeps the block on screen.
const wtSetupValue = ref<ProjectWorktreeSetup>();
const wtSetupError = ref('');
const wtSetupPhase = useLoadPhase(
  () => props.section === 'project-files' && isBound.value && !wtSetupValue.value && !wtSetupError.value,
);
async function loadWtSetup(): Promise<void> {
  try {
    wtSetupValue.value = await store.projectWorktreeSetup(props.projectId);
    wtSetupError.value = '';
  } catch (e) {
    wtSetupError.value = errorText(e);
  }
}
watch(
  [() => props.section, isBound],
  ([key, bound]) => {
    if (key === 'project-files' && bound) void loadWtSetup();
  },
  { immediate: true },
);

// Decision 4's four states. A valid file with `setup` wins over an open card (its PR merged);
// otherwise an open card is the setup in progress, whatever the file says.
type WtSetupView =
  | { kind: 'missing' }
  | { kind: 'progress'; card: ProjectWorktreeSetupCard }
  | { kind: 'invalid'; error: string }
  | { kind: 'ready'; setup: string; teardown: boolean; timeout: number };
const wtSetupView = computed<WtSetupView | null>(() => {
  const v = wtSetupValue.value;
  if (!v) return null;
  const c = v.config;
  if (c.kind === 'ok' && c.setup) {
    return { kind: 'ready', setup: c.setup, teardown: !!c.teardown, timeout: c.timeoutMinutes ?? WORKTREE_SETUP_DEFAULT_MINUTES };
  }
  if (v.card) return { kind: 'progress', card: v.card };
  if (c.kind === 'invalid') return { kind: 'invalid', error: c.error };
  return { kind: 'missing' };
});
const WT_LAUNCH_LABEL = { missing: 'configure', invalid: 'fix', ready: 'change' } as const;
// The card's status in the words the session list uses (`agents.statusWord`).
const STATUS_WORD: Record<SessionStatus, string> = {
  backlog: 'backlog',
  queued: 'queued',
  thinking: 'thinking',
  tool: 'tool',
  waiting_input: 'waiting',
  done: 'done',
  in_review: 'review',
  error: 'error',
  stopped: 'stopped',
  merged: 'merged',
  conflict: 'conflict',
  paused_limit: 'pausedLimit',
};
function prNumber(url: string): string {
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  return n ? `#${n}` : '';
}

// «Налаштувати» / «Виправити» / «Змінити»: one launch of the project's setup card (decision 2);
// the api builds the prompt from what the base holds. The new session opens at once, and the
// modal steps aside for it.
const cuk = useCukChat();
async function openSession(id: string): Promise<void> {
  if (await dialog.close()) await cuk.openSession(id);
}
const wtLaunch = useAsyncAction(async () => {
  const session = await store.configureProjectWorktreeSetup(props.projectId);
  store.notify(t('settings.worktreeSetup.started'));
  void loadWtSetup();
  await openSession(session.id);
});
const wtOpenSession = useAsyncAction(openSession);
const wtOpenCard = useAsyncAction((taskId: string) => leaveTo({ name: 'board', query: { task: taskId } }));
</script>

<style scoped lang="scss" src="./settings-form.scss"></style>
<style scoped lang="scss">
// «лише на цій машині» beside a label: a setting the local api keeps, never synced.
.set__local {
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.set__note--warn {
  color: var(--k-warning);
}

// The project is not connected on this machine: what that means and the button that fixes it.
.set__connect {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-4);
  max-width: 620px;
  margin-bottom: var(--k-sp-5);
  padding: var(--k-sp-3) var(--k-sp-4);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r);
  font-size: var(--k-fs-base);
  color: var(--k-text);
}

.set__connect-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.set__connect-btn {
  flex: none;
}

// «Підготовка worktree»: one framed row — the state on the left (a second muted line for the
// preview hint or the teardown and limit), its action on the right.
.set__wt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-3);
  padding: var(--k-sp-2) var(--k-sp-3);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-text);
}

.set__wt--invalid .set__wt-text > :first-child {
  color: var(--k-danger);
}

.set__wt-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.set__wt-sub {
  color: var(--k-muted);
}

.set__path {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  background: var(--k-surface);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 9px 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.set__path--empty {
  color: var(--k-faint);
  border-style: dashed;
}

// ── CARRY-FILE CHIPS ────────────────────────────────────────────────────────
.set__chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  background: var(--k-surface);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 8px 9px;

  &:focus-within {
    border-color: var(--k-accent);
  }
}

.set__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  background: var(--k-surface2);
  border-radius: var(--k-r-sm);
  padding: 4px 8px;
}

.set__chip-x {
  background: transparent;
  border: 0;
  padding: 0;
  // Glyph-only control: icon scale, not type scale. Same `--k-faint` + 11px compounding the
  // session card's ✕ had.
  font-size: var(--k-icon-xs);
  line-height: 1;
  color: var(--k-faint);
  cursor: pointer;

  &:hover:not(:disabled) {
    color: var(--k-accent);
  }

  &:disabled {
    cursor: not-allowed;
  }
}

.set__chip-input {
  flex: 1;
  min-width: 130px;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  background: transparent;
  border: 0;
  padding: 4px 2px;

  &::placeholder {
    color: var(--k-faint);
  }
}

// ── DOCUMENTATION POLICY ────────────────────────────────────────────────────
.set__docs {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-4);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  padding: var(--k-sp-4);
}

.set__docs-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.set__docs-title {
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.set__docs-group {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
  padding-top: var(--k-sp-3);
  border-top: var(--k-rule-thin) solid var(--k-line);
}

.set__docs-group-title {
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.set__docs-path {
  margin-left: var(--k-sp-2);
  font-family: var(--k-font-mono);
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
}

.set__docs-link {
  color: var(--k-accent);
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
}
</style>
