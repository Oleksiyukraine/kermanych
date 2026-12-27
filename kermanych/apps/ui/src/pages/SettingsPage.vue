<template>
  <main class="set">
    <!-- CATEGORY RAIL — scope switcher on top, its categories below. The rail is
         addressed by the URL (`/settings/<key>`), so a deep link, the browser's
         Back button and the header gear all arrive at the same pane with no state
         of their own. -->
    <aside class="set__rail">
      <div class="set__rail-head">
        <KTopNav
          dense
          :model-value="section.scope"
          :options="scopeOptions"
          @update:model-value="goScope"
        />
        <p class="set__hint">{{ scopeHint }}</p>
      </div>
      <nav class="set__cats" :aria-label="t('settings.rail.categoriesAria', { scope: scopeLabel })">
        <template v-for="c in scopeCategories" :key="c.key">
          <button
            type="button"
            class="set__cat"
            :class="{ 'set__cat--on': c.key === section.key, 'set__cat--danger': c.danger }"
            :aria-current="c.key === section.key ? 'page' : undefined"
            @click="goSection(c.key)"
          >
            <span class="set__cat-text">
              <span class="set__cat-label">{{ t('settings.categories.' + c.key + '.label') }}</span>
              <span class="set__cat-sub">{{ t('settings.categories.' + c.key + '.sub') }}</span>
            </span>
            <KCount v-if="badges[c.key] !== undefined" :value="badges[c.key]!" />
          </button>
        </template>
      </nav>
    </aside>

    <!-- CONTENT PANE — heading, the section itself, and the save bar docked to the
         foot. The bar is the ONLY way a draft reaches the server, so it lives
         outside the scroll area: a change made at the top of a long section must
         not need scrolling to be saved. -->
    <section class="set__pane">
      <header class="set__head">
        <div class="set__head-text">
          <h1 class="set__title">{{ t('settings.categories.' + section.key + '.label') }}</h1>
          <p class="set__blurb">{{ t('settings.categories.' + section.key + '.blurb') }}</p>
        </div>
        <span
          v-if="section.scope !== 'app' || section.key === 'app-resources'"
          class="set__saved"
          :class="{ 'set__saved--dirty': dirtyCount > 0 }"
        >{{ dirtyCount > 0 ? t('settings.head.unsaved') : t('settings.head.saved') }}</span>
      </header>

      <div class="set__body">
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

        <!-- The selection IS the access rule for the two team scopes: with nothing
             chosen in the sidebar there is no row to configure. Same invitation the
             Менеджмент tab shows, once per scope rather than once per section. -->
        <div v-if="section.scope === 'project' && !projectId" class="set__blank">
          <span class="set__blank-eyebrow mono">{{ t('settings.blank.eyebrow') }}</span>
          <p>{{ t('settings.blank.project') }}</p>
        </div>
        <div v-else-if="section.scope === 'workspace' && !workspace" class="set__blank">
          <span class="set__blank-eyebrow mono">{{ t('settings.blank.eyebrow') }}</span>
          <p>{{ t('settings.blank.workspace') }}</p>
        </div>

        <!-- ── PROJECT · ОСНОВНЕ ────────────────────────────────────────────── -->
        <div v-else-if="section.key === 'project-basics' && draft" class="set__form">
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
            :disabled="cloudLocked"
          />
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
              <router-link class="set__docs-link" :to="{ name: 'ai-team', params: { section: 'skills' } }">{{ t('settings.docs.templatesLink') }}</router-link>{{ t('settings.docs.templatesAfter') }}
            </p>
          </section>

          <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>
        </div>

        <!-- ── PROJECT · GIT НАЛАШТУВАННЯ ────────────────────────────────────── -->
        <div v-else-if="section.key === 'project-git' && draft" class="set__form">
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
            :disabled="cloudLocked || !isBound"
            :loading="branchesLoading"
            :placeholder="t('settings.git.branchPlaceholder')"
            searchable
          />
          <p v-if="!isBound" class="set__note">{{ t('settings.git.branchBindHint') }}</p>
          <KField
            v-model="draft.conventions"
            :label="t('settings.git.conventions')"
            :placeholder="t('settings.git.conventionsPlaceholder')"
            multiline
            :rows="8"
            :disabled="cloudLocked"
          />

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
                  <a href="#" class="set__link" @click.prevent="goSection('app-git')">{{ t('settings.git.source.toAccounts') }}</a>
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
            </template>
            <p class="set__note">{{ t('prLoop.settings.note') }}</p>
          </div>
          <p v-if="cloudLocked" class="set__note">{{ noCloudRowHint }}</p>
        </div>

        <!-- ── PROJECT · ФАЙЛИ СЕСІЇ ────────────────────────────────────────── -->
        <!-- The preview commands left the cloud: the preview config is the repo's own
             `.kermanych/preview.json` (decision 2), so only the carry list stays here. -->
        <div v-else-if="section.key === 'project-files' && draft" class="set__form">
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
        <div v-else-if="section.key === 'project-defaults' && draft" class="set__form">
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
        <div v-else-if="section.key === 'project-env'" class="set__form set__form--wide">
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
        <div v-else-if="section.key === 'project-danger'" class="set__form">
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

        <!-- ── WORKSPACE · ОСНОВНЕ ──────────────────────────────────────────── -->
        <div v-else-if="section.key === 'workspace-basics'" class="set__form">
          <KField
            v-model="wsDraft.name"
            :label="t('settings.workspace.name')"
            placeholder="AAA"
            :disabled="!isOwnerOfWorkspace"
          />
          <KColorPicker
            v-model="wsDraft.color"
            :label="t('settings.workspace.color')"
            :class="{ 'set__locked': !isOwnerOfWorkspace }"
          />
          <KEmojiPicker
            v-model="wsDraft.icon"
            :label="t('settings.workspace.icon')"
            :class="{ 'set__locked': !isOwnerOfWorkspace }"
          />
          <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.workspace.ownerOnly') }}</p>
        </div>

        <!-- ── WORKSPACE · УЧАСНИКИ ─────────────────────────────────────────── -->
        <div v-else-if="section.key === 'workspace-members'" class="set__form set__form--wide">
          <!-- Invite and remove take effect IMMEDIATELY — they are server calls with
               their own confirmation, not a draft. Only name and colour queue up in
               the save bar, which is why this section shows no dirty state of its
               own. -->
          <div v-if="isOwnerOfWorkspace" class="set__row">
            <KField
              v-model="memberEmail"
              class="set__grow"
              :label="t('settings.members.inviteLabel')"
              placeholder="colleague@example.com"
              type="email"
            />
            <KBtn
              variant="primary"
              :disabled="memberEmail.trim() === '' || memberBusy"
              @click="invite"
            >{{ memberBusy ? t('settings.members.inviting') : t('settings.members.invite') }}</KBtn>
          </div>

          <div class="set__table">
            <div v-if="membersLoading" class="set__empty">{{ t('settings.members.loading') }}</div>
            <div v-for="m in members" :key="m.userId" class="set__member">
              <img
                v-if="m.profile?.avatarUrl"
                class="set__avatar"
                :src="m.profile.avatarUrl"
                :alt="m.profile.githubUsername ?? ''"
              />
              <span v-else class="set__avatar set__avatar--blank mono">?</span>
              <span class="set__member-name mono">
                @{{ m.profile?.githubUsername ?? m.profile?.displayName ?? m.userId.slice(0, 8) }}
              </span>
              <KTag v-if="isOwnerSeat(m.userId)">{{ t('settings.roles.owner') }}</KTag>
              <KSelect
                v-else-if="isOwnerOfWorkspace"
                class="set__role"
                :model-value="roleControl(m).value"
                :options="ROLE_OPTIONS"
                :loading="roleControl(m).pending"
                :disabled="removeAction.busyFor(m.userId)"
                @update:model-value="(role: string) => roleControl(m).set(role)"
              />
              <KTag v-else>{{ ROLE_LABELS[m.role] }}</KTag>
              <KIconButton
                v-if="isOwnerOfWorkspace && !isOwnerSeat(m.userId)"
                :title="t('settings.members.remove')"
                :loading="removeAction.busyFor(m.userId)"
                :disabled="roleControl(m).pending"
                @click="askRemoveMember(m)"
              >✕</KIconButton>
            </div>
            <div v-if="!membersLoading && !members.length" class="set__empty">
              {{ t('settings.members.empty') }}
            </div>
          </div>

          <p class="set__note">{{ t('settings.members.note') }}</p>
          <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.members.ownerOnly') }}</p>
        </div>

        <!-- ── WORKSPACE · НЕБЕЗПЕЧНА ЗОНА ──────────────────────────────────── -->
        <div v-else-if="section.key === 'workspace-danger'" class="set__form">
          <div class="set__danger">
            <span class="set__danger-text">
              <span class="set__danger-title">{{ t('settings.danger.workspaceTitle') }}</span>
              <span class="set__note">{{ t('settings.danger.workspaceNote') }}</span>
            </span>
            <KBtn
              variant="ghost"
              class="set__danger-btn"
              :disabled="!isOwnerOfWorkspace || workspaceHasProjects"
              @click="deleteWorkspaceOpen = true"
            >{{ t('settings.danger.delete') }}</KBtn>
          </div>
          <!-- Why this is VISIBLE text and not the button's tooltip: a disabled
               <button> dispatches no mouseenter and takes no focus, so v-tip on it
               never shows — the reason has to live where it can be read. -->
          <p v-if="isOwnerOfWorkspace && workspaceHasProjects" class="set__note">{{ t('settings.danger.workspaceHasProjects') }}</p>
          <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.danger.workspaceOwnerOnly') }}</p>
        </div>

        <!-- ── APP · ЗАГАЛЬНЕ ───────────────────────────────────────────────── -->
        <div v-else-if="section.key === 'app-general'" class="set__form">
          <div class="set__group">
            <span class="set__label">{{ t('settings.app.theme') }}</span>
            <!-- Applies on click, with no save bar: the theme is what you are
                 looking at, so a queued theme would be a preview of a preview.
                 `toggleTheme` gets the button's rect so its reveal grows from the
                 control that was pressed. -->
            <div class="set__seg">
              <button
                v-for="th in THEMES"
                :key="th.value"
                type="button"
                class="set__seg-btn"
                :class="{ 'set__seg-btn--on': theme === th.value }"
                :aria-pressed="theme === th.value"
                @click="pickTheme(th.value, $event)"
              >{{ th.label }}</button>
            </div>
            <p class="set__note">{{ t('settings.app.themeNote') }}</p>
          </div>
          <div class="set__group">
            <span class="set__label">{{ t('settings.appGeneral.language') }}</span>
            <!-- Beside the theme: both are device-local screen preferences, not
                 account settings, and both apply on click with no save bar. -->
            <KLangToggle />
          </div>
          <!-- The character at the window's left edge (docs/specs/2026-11-03-assistant-mascot-
               choice.md): each tile is the character itself. Device-local, applied on click. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.appGeneral.assistantMascot') }}</span>
            <div class="set__mascots">
              <button
                v-for="m in ASSISTANT_MASCOTS"
                :key="m"
                type="button"
                class="set__mascot"
                :class="{ 'set__mascot--on': mascot === m }"
                :aria-pressed="mascot === m"
                @click="mascot = m"
              >
                <span class="set__mascot-art"><AssistantMascot :busy="false" :variant="m" /></span>
                <span class="set__mascot-name">{{ t(`settings.appGeneral.assistantMascots.${m}`) }}</span>
              </button>
            </div>
            <p class="set__note">{{ t('settings.appGeneral.assistantMascotNote') }}</p>
          </div>
          <!-- The assistant's mouse circle (docs/specs/2026-11-03-assistant-overlay.md): a
               device-local preference like the theme, applied on click. -->
          <div class="set__group">
            <KCheckbox v-model="assistantGesture" :label="t('settings.appGeneral.assistantGesture')" />
            <p class="set__note">{{ t('settings.appGeneral.assistantGestureNote') }}</p>
          </div>
          <!-- «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md): beside the other
               gesture; the desktop app only. -->
          <div v-if="hasCapture" class="set__group">
            <ScreenCaptureSection />
          </div>
          <!-- Product analytics (docs/specs/2026-12-21-posthog-product-analytics.md): on by
               default, device-local, applied on click. -->
          <div class="set__group">
            <KCheckbox :model-value="telemetryOn" :label="t('settings.appGeneral.telemetry')" @update:model-value="setTelemetryEnabled" />
            <p class="set__note">{{ t('settings.appGeneral.telemetryNote') }}</p>
          </div>
          <!-- The app's version. It used to sit beside the logo; the header gave that room to
               the project switcher, and «what am I running» is a settings-page question. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.appGeneral.version') }}</span>
            <div class="set__row set__row--center">
              <KTag>{{ APP_VERSION }}</KTag>
              <KBtn variant="ghost" @click="appUpdate.openAllNotes()">{{ t('settings.appGeneral.whatsNew') }}</KBtn>
              <KBtn variant="ghost" @click="feedback.show()">{{ t('feedback.open') }}</KBtn>
            </div>
          </div>
        </div>

        <!-- ── APP · СПОВІЩЕННЯ ─────────────────────────────────────────────── -->
        <!-- docs/specs/2026-11-01-dock-attention.md. The switches apply on click, with no save
             bar, like the theme: both are this machine's screen preferences. -->
        <div v-else-if="section.key === 'app-notifications'" class="set__form">
          <template v-if="hasDock">
            <div class="set__group">
              <KCheckbox v-model="badgeOn" :label="t('settings.notifications.badge')" />
              <p class="set__note">{{ t('settings.notifications.badgeNote') }}</p>
            </div>
            <div class="set__group">
              <KCheckbox v-model="bounceOn" :label="t('settings.notifications.bounce')" />
              <p class="set__note">{{ t('settings.notifications.bounceNote') }}</p>
            </div>
            <div class="set__group">
              <span class="set__label">{{ t('settings.notifications.popups') }}</span>
              <KSkeleton v-if="popupsPhase === 'skeleton'" variant="line" width="60%" />
              <p v-else-if="popupsPhase === 'ready'" class="set__note">
                {{ popupsBlocked ? t('settings.notifications.popupsBlocked') : t('settings.notifications.popupsAllowed') }}
              </p>
            </div>
          </template>
          <p v-else class="set__note">{{ t('settings.notifications.desktopOnly') }}</p>
          <!-- «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 13): the toast is
               the app's own, so the web build has the switches too. Kept by the api (advice_settings). -->
          <div class="set__group">
            <KSkeleton v-if="advicePhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="adviceError" class="set__note" role="alert">{{ adviceError }}</p>
            <KCheckbox
              v-else-if="advicePhase === 'ready'"
              :model-value="setupAdvicePick.value"
              :loading="setupAdvicePick.pending"
              :label="t('settings.notifications.setupAdvice')"
              @update:model-value="setupAdvicePick.set"
            />
            <p class="set__note">{{ t('settings.notifications.setupAdviceNote') }}</p>
          </div>
          <div class="set__group">
            <KSkeleton v-if="advicePhase === 'skeleton'" variant="line" width="60%" />
            <KCheckbox
              v-else-if="advicePhase === 'ready' && !adviceError"
              :model-value="featureAdvicePick.value"
              :loading="featureAdvicePick.pending"
              :label="t('settings.notifications.featureAdvice')"
              @update:model-value="featureAdvicePick.set"
            />
            <p class="set__note">{{ t('settings.notifications.featureAdviceNote') }}</p>
          </div>
        </div>

        <!-- ── APP · ПУЛЬТ ──────────────────────────────────────────────────── -->
        <!-- docs/specs/2026-11-24-mobile-remote-control.md, decision 7: the switch, the Tailscale
             checks, pairing a phone and the paired phones. Applies on click, no save bar. -->
        <div v-else-if="section.key === 'app-remote'" class="set__form">
          <RemoteSection />
        </div>

        <!-- ── APP · ГАРЯЧІ КЛАВІШІ ─────────────────────────────────────────── -->
        <div v-else-if="section.key === 'app-keymap'" class="set__form set__form--wide">
          <div class="set__table">
            <div v-for="k in KEYMAP" :key="k.act" class="set__keyrow">
              <span class="set__keyrow-act">{{ t(k.act) }}</span>
              <KTag>{{ k.keys }}</KTag>
              <span class="set__keyrow-where mono">{{ t(k.where) }}</span>
            </div>
          </div>
          <p class="set__note">{{ t('settings.keymap.note') }}</p>
        </div>

        <!-- ── APP · ШІ-ПРОВАЙДЕР ───────────────────────────────────────────── -->
        <div v-else-if="section.key === 'app-runtime'" class="set__form">
          <div class="set__group">
            <span class="set__label">{{ t('settings.runtime.label') }}</span>
            <!-- Applies on selection: the provider is written to the cloud immediately and sets
                 the default launch mode of launches made afterwards. -->
            <KSelect
              :model-value="providerPick.value"
              :options="PROVIDER_OPTIONS"
              :loading="providerPick.pending"
              @update:model-value="providerPick.set"
            />
            <p class="set__note">{{ t('settings.runtime.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <!-- Machine-local (api native_settings), applied when a native session next starts. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.runtime.nativeLabel') }}</span>
            <KSkeleton v-if="nativePhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="nativeError" class="set__note" role="alert">{{ nativeError }}</p>
            <KCheckbox
              v-else-if="nativePhase === 'ready'"
              :model-value="claudeFullScreenPick.value"
              :loading="claudeFullScreenPick.pending"
              :label="t('settings.runtime.claudeFullScreen')"
              @update:model-value="claudeFullScreenPick.set"
            />
            <p class="set__note">{{ t('settings.runtime.claudeFullScreenNote') }}</p>
          </div>

          <div class="set__rule"></div>

          <!-- docs/specs/2026-12-02-decision-questionnaire-switch.md: machine-local (api
               questionnaire_settings), applied when a session next starts or resumes. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.questionnaire.label') }}</span>
            <KSkeleton v-if="questionnairePhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="questionnaireError" class="set__note" role="alert">{{ questionnaireError }}</p>
            <KCheckbox
              v-else-if="questionnairePhase === 'ready'"
              :model-value="questionnairePick.value"
              :loading="questionnairePick.pending"
              :label="t('settings.questionnaire.enabled')"
              @update:model-value="questionnairePick.set"
            />
            <p class="set__note">{{ t('settings.questionnaire.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <!-- docs/specs/2026-12-03-usage-limit-pause.md, decision 7: machine-local (api
               limit_pause_settings), read when a turn pauses on the plan's usage limit. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.limitPause.label') }}</span>
            <KSkeleton v-if="limitPausePhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="limitPauseError" class="set__note" role="alert">{{ limitPauseError }}</p>
            <KCheckbox
              v-else-if="limitPausePhase === 'ready'"
              :model-value="limitPausePick.value"
              :loading="limitPausePick.pending"
              :label="t('settings.limitPause.enabled')"
              @update:model-value="limitPausePick.set"
            />
            <p class="set__note">{{ t('settings.limitPause.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <!-- docs/specs/2026-12-05-resume-agents-after-restart.md, decision 12: machine-local (api
               restart_resume_settings), read when Kermanych starts. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.restartResume.label') }}</span>
            <KSkeleton v-if="restartResumePhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="restartResumeError" class="set__note" role="alert">{{ restartResumeError }}</p>
            <KCheckbox
              v-else-if="restartResumePhase === 'ready'"
              :model-value="restartResumePick.value"
              :loading="restartResumePick.pending"
              :label="t('settings.restartResume.enabled')"
              @update:model-value="restartResumePick.set"
            />
            <p class="set__note">{{ t('settings.restartResume.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.language.label') }}</span>
            <!-- Applies on selection: the language is written to the cloud immediately and
                 injected into the system prompt of sessions launched afterwards. -->
            <KSelect
              :model-value="languagePick.value"
              :options="LANGUAGE_OPTIONS"
              :loading="languagePick.pending"
              @update:model-value="languagePick.set"
            />
            <p class="set__note">{{ t('settings.language.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <!-- What the «English — ASD-STE100» entries mean. Always visible: the table is needed
               BEFORE a level is picked, not only after. -->
          <SteGuide />

          <div class="set__rule"></div>

          <!-- docs/specs/2026-11-06-skill-improvement-reflection.md: how low this account's bar for
               skill improvements is, `off` included. Cloud profile first, then the api's cache:
               Kermanych's PR, commit and design-save turns follow it at once, the tool's
               description from the next launch. -->
          <div class="set__group">
            <span class="set__label">{{ t('settings.skillImprovement.label') }}</span>
            <KSelect
              :model-value="skillImprovementPick.value"
              :options="SKILL_IMPROVEMENT_OPTIONS"
              :loading="skillImprovementPick.pending"
              @update:model-value="skillImprovementPick.set"
            />
            <p class="set__note">{{ t(`settings.skillImprovement.hint.${skillImprovementPick.value}`) }}</p>
            <p class="set__note">{{ t('settings.skillImprovement.note') }}</p>
          </div>
        </div>

        <!-- ── APP · ГОЛОС ──────────────────────────────────────────────────── -->
        <!-- docs/specs/2026-11-02-voice-conversation.md, decisions 3 and 11. The key lives in the
             api on this machine; the window only learns its source and last four characters.
             docs/specs/2026-11-14-local-voice-dictation.md, decision 5: dictation's model is
             downloaded here, and the key is for Live alone (decision 15). -->
        <div v-else-if="section.key === 'app-voice'" class="set__form">
          <div class="set__group">
            <span class="set__label">{{ t('settings.voice.stt.label') }}</span>
            <KSkeleton v-if="sttPhase === 'skeleton'" variant="lines" :rows="2" />
            <template v-else-if="sttPhase === 'ready' && sttModel.status">
              <p class="set__note">
                {{ t(`settings.voice.stt.engine.${sttModel.status.engine}`) }} ·
                {{ t('settings.voice.stt.size', { size: sttModelMegabytes(sttModel.status.totalBytes) }) }} ·
                {{ t(`settings.voice.stt.state.${sttModel.status.state}`) }}
              </p>
              <template v-if="sttModel.status.state === 'downloading'">
                <div
                  class="set__progress"
                  role="progressbar"
                  :aria-label="t('settings.voice.stt.state.downloading')"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="sttPercent"
                >
                  <span class="set__progress-fill" :style="{ transform: `scaleX(${sttPercent / 100})` }"></span>
                </div>
                <p class="set__note">
                  {{ t('settings.voice.stt.progress', {
                    received: sttModelMegabytes(sttModel.status.receivedBytes ?? 0),
                    total: sttModelMegabytes(sttModel.status.totalBytes),
                    percent: sttPercent,
                  }) }}
                </p>
              </template>
              <div class="set__row">
                <KBtn
                  v-if="sttModel.status.state === 'absent'"
                  variant="secondary"
                  :loading="sttDownload.busy.value"
                  @click="sttDownload.run()"
                >{{ t(sttModel.status.receivedBytes ? 'settings.voice.stt.resume' : 'settings.voice.stt.download', { size: sttModelMegabytes(sttModel.status.totalBytes) }) }}</KBtn>
                <KBtn
                  v-else-if="sttModel.status.state === 'downloading'"
                  variant="ghost"
                  :loading="sttCancel.busy.value"
                  @click="sttCancel.run()"
                >{{ t('settings.voice.stt.cancel') }}</KBtn>
                <KBtn v-else variant="ghost" :loading="sttRemove.busy.value" @click="sttRemove.run()">
                  {{ t('settings.voice.stt.remove') }}
                </KBtn>
              </div>
              <p v-if="sttModel.status.error" class="set__error" role="alert">
                {{
                  t('settings.voice.stt.failed', {
                    error: localizeError({ t, te }, sttModel.status.errorCode, sttModel.status.errorParams, sttModel.status.error),
                  })
                }}
              </p>
            </template>
            <p v-else-if="sttPhase === 'ready'" class="set__note">{{ t('settings.voice.stt.unknown') }}</p>
            <p class="set__note">{{ t('settings.voice.stt.note') }}</p>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.voice.key') }}</span>
            <KSkeleton v-if="voiceKeyPhase === 'skeleton'" variant="line" width="60%" />
            <template v-else-if="voiceKeyPhase === 'ready' && voiceKey">
              <p class="set__note">
                {{ voiceKey.source === 'env' ? t('settings.voice.keyEnv', { hint: voiceKey.hint })
                  : voiceKey.source === 'stored' ? t('settings.voice.keyStored', { hint: voiceKey.hint })
                  : t('settings.voice.keyNone') }}
              </p>
              <KField
                v-if="voiceKey.source !== 'env'"
                v-model="voiceKeyInput"
                type="password"
                placeholder="sk-…"
                :label="voiceKey.source === 'stored' ? t('settings.voice.keyReplace') : t('settings.voice.keyField')"
                @keydown.enter="saveVoiceKey.run()"
              />
              <div class="set__row">
                <KBtn
                  v-if="voiceKey.source !== 'env'"
                  variant="secondary"
                  :loading="saveVoiceKey.busy.value"
                  :disabled="!voiceKeyInput.trim()"
                  @click="saveVoiceKey.run()"
                >{{ t('settings.voice.save') }}</KBtn>
                <KBtn v-if="voiceKey.source" variant="ghost" :loading="checkVoiceKey.busy.value" @click="checkVoiceKey.run()">
                  {{ t('settings.voice.check') }}
                </KBtn>
                <KBtn v-if="voiceKey.source === 'stored'" variant="ghost" :loading="removeVoiceKey.busy.value" @click="removeVoiceKey.run()">
                  {{ t('settings.voice.remove') }}
                </KBtn>
              </div>
              <p v-if="voiceCheck" class="set__note" role="status">{{ voiceCheck }}</p>
            </template>
            <p v-else-if="voiceKeyPhase === 'blank'" class="set__note">{{ t('settings.voice.keyUnknown') }}</p>
            <p class="set__note">{{ t('settings.voice.keyNote') }}</p>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.voice.voice') }}</span>
            <!-- Applies on selection, to the next conversation: GPT-Live fixes the voice at start. -->
            <KSelect v-model="voiceChoice" :options="VOICE_OPTIONS" searchable />
            <p class="set__note">{{ t('settings.voice.voiceNote') }}</p>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.voice.gate') }}</span>
            <!-- docs/specs/2026-11-04-voice-background-noise.md, decision 4: applies at once,
                 to a running conversation too. -->
            <KSelect v-model="voiceGateChoice" :options="VOICE_GATE_OPTIONS" />
            <p class="set__note">{{ t('settings.voice.gateNote') }}</p>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.voice.language') }}</span>
            <p class="set__note">{{ t('settings.voice.languageNote', { language: voiceLanguageLabel }) }}</p>
          </div>
        </div>

        <!-- ── APP · GIT-АКАУНТИ ────────────────────────────────────────────── -->
        <!-- docs/specs/2026-12-22-git-account-sign-in.md, decision 11. Applies on click, no save bar. -->
        <div v-else-if="section.key === 'app-git'" class="set__form">
          <GitAccountsSection />
        </div>

        <!-- ── APP · АКАУНТ ─────────────────────────────────────────────────── -->
        <div v-else-if="section.key === 'app-account'" class="set__form">
          <div class="set__group">
            <span class="set__label">{{ t('settings.account.loggedInAs') }}</span>
            <div class="set__row">
              <img
                v-if="auth.profile?.avatarUrl"
                class="set__avatar set__avatar--lg"
                :src="auth.profile.avatarUrl"
                :alt="accountName"
              />
              <span v-else class="set__avatar set__avatar--lg set__avatar--blank mono">?</span>
              <span class="set__account">
                <span class="set__account-name mono">{{ accountName }}</span>
                <span v-if="auth.profile?.displayName" class="set__note">
                  {{ auth.profile.displayName }}
                </span>
              </span>
            </div>
          </div>

          <div class="set__rule"></div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.account.providerPlan') }}</span>
            <!-- Percent of a rolling window, because that is the only unit a
                 provider meters a plan in. There is no token figure to show here
                 and none is invented; the cap itself lives with the provider, not
                 with Керманич, so nothing on this screen can change it. -->
            <!-- Nothing until the first poll answers: «no windows» before it would be a claim
                 about the plan made without reading it. -->
            <KSkeleton v-if="planPhase === 'skeleton'" variant="lines" :rows="2" />
            <template v-else-if="planPhase === 'ready'">
              <div v-if="!planLines.length" class="set__note">
                {{ t('settings.plan.noWindows') }}
              </div>
              <div v-for="p in planLines" :key="p.provider" class="set__plan">
                <span class="set__plan-prov">{{ p.provider }}</span>
                <span v-for="w in p.windows" :key="w.id" class="set__plan-win mono">
                  {{ w.label }} · {{ w.percent }}<template v-if="w.resets"> · {{ w.resets }}</template>
                </span>
              </div>
            </template>
          </div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.account.outboxLabel') }}</span>
            <KSkeleton v-if="outboxPhase === 'skeleton'" variant="line" width="60%" />
            <p v-else-if="outboxPhase === 'ready'" class="set__note">
              {{
                outbox === null
                  ? t('settings.account.outboxNoService')
                  : outbox === 0
                    ? t('settings.account.outboxEmpty')
                    : t('settings.account.outboxPending', { count: outbox })
              }}
            </p>
          </div>

          <div class="set__group">
            <span class="set__label">{{ t('settings.categories.app-resources.label') }}</span>
            <p class="set__note">
              {{ t('settings.account.resourcesNote') }}
              <a href="#" class="set__link" @click.prevent="goSection('app-resources')">{{ t('settings.account.resourcesLink') }}</a>
            </p>
          </div>

          <div class="set__rule"></div>

          <div class="set__danger">
            <span class="set__danger-text">
              <span class="set__danger-title">{{ t('settings.account.signOutTitle') }}</span>
              <span class="set__note">{{ t('settings.account.signOutNote') }}</span>
            </span>
            <KBtn variant="ghost" class="set__danger-btn" @click="signOutOpen = true">{{ t('settings.account.signOut') }}</KBtn>
          </div>
        </div>

        <!-- ── APP · РЕСУРСИ МАШИНИ ─────────────────────────────────────────── -->
        <div v-else-if="section.key === 'app-resources'" class="set__form">
          <p v-if="!resources || !resDraft" class="set__note">{{ t('settings.resources.loading') }}</p>
          <template v-else>
            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.detected') }}</span>
              <p class="set__note mono">{{ hardwareLine(t, resources) }}</p>
              <p class="set__note">{{ t('settings.resources.pressureLine', { level: pressureText }) }}</p>
              <p class="set__note">
                {{ t('settings.resources.slots', { running: resources.running, waiting: resources.waiting }) }}
              </p>
              <div class="set__row">
                <KBtn variant="ghost" :disabled="resBusy" @click="redetectResources">
                  {{ t('settings.resources.redetect') }}
                </KBtn>
                <KBtn
                  variant="ghost"
                  :disabled="resBusy || Object.keys(resources.overrides).length === 0"
                  @click="resetResources"
                >{{ t('settings.resources.reset') }}</KBtn>
              </div>
            </div>

            <div class="set__rule"></div>

            <div class="set__group">
              <KCheckbox v-model="resDraft.applied" :label="t('settings.resources.apply')" />
              <p class="set__note">{{ t('settings.resources.applyNote') }}</p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.agents') }}</span>
              <KField
                type="number"
                :model-value="String(resDraft.agents)"
                @update:model-value="(v: string) => setCount('agents', v)"
              />
              <p class="set__note">{{ t('settings.resources.agentsNote') }}</p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.subagents') }}</span>
              <KField
                type="number"
                :model-value="String(resDraft.subagents)"
                @update:model-value="(v: string) => setCount('subagents', v)"
              />
              <p v-for="o in resources.overriddenBy.subagents ?? []" :key="o.source" class="set__note mono">
                {{ t('settings.resources.overridden', { source: o.source, value: o.value }) }}
              </p>
            </div>

            <div class="set__group">
              <KCheckbox v-model="resDraft.background" :label="t('settings.resources.background')" />
              <p v-for="o in resources.overriddenBy.background ?? []" :key="o.source" class="set__note mono">
                {{ t('settings.resources.overridden', { source: o.source, value: o.value }) }}
              </p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.testWorkers') }}</span>
              <KField
                type="number"
                :model-value="String(resDraft.testWorkers)"
                @update:model-value="(v: string) => setCount('testWorkers', v)"
              />
              <p class="set__note">{{ t('settings.resources.nextStart') }}</p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.residentChildren') }}</span>
              <KField
                type="number"
                :model-value="resDraft.residentChildren === null ? '' : String(resDraft.residentChildren)"
                :placeholder="t('settings.resources.noCap')"
                @update:model-value="(v: string) => setCap('residentChildren', v)"
              />
              <p class="set__note">{{ t('settings.resources.residentChildrenNote') }}</p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.browserViews') }}</span>
              <KField
                type="number"
                :model-value="String(resDraft.browserViews)"
                @update:model-value="(v: string) => setCount('browserViews', v)"
              />
              <p class="set__note">{{ t('settings.resources.browserViewsNote') }}</p>
            </div>

            <div class="set__group">
              <span class="set__label">{{ t('settings.resources.previewIdleMin') }}</span>
              <KField
                type="number"
                :model-value="resDraft.previewIdleMin === null ? '' : String(resDraft.previewIdleMin)"
                :placeholder="t('settings.resources.noCap')"
                @update:model-value="(v: string) => setCap('previewIdleMin', v)"
              />
              <p class="set__note">{{ t('settings.resources.previewIdleMinNote') }}</p>
            </div>

            <div class="set__rule"></div>

            <div class="set__group">
              <KCheckbox v-model="resDraft.lowerPriority" :label="t('settings.resources.lowerPriority')" />
              <p class="set__note">{{ t('settings.resources.lowerPriorityNote') }}</p>
            </div>

            <div class="set__group">
              <KCheckbox
                v-model="resDraft.watchdog"
                :disabled="!resources.watchdogSupported"
                :label="t('settings.resources.watchdog')"
              />
              <p v-if="!resources.watchdogSupported" class="set__note">{{ t('settings.resources.watchdogUnsupported') }}</p>
              <template v-else>
                <span class="set__label">{{ t('settings.resources.watchdogActionLabel') }}</span>
                <KSelect
                  :model-value="resDraft.watchdogAction"
                  :options="WATCHDOG_ACTION_OPTIONS"
                  :disabled="!resDraft.watchdog"
                  @update:model-value="(v: string) => resDraft && (resDraft.watchdogAction = v === 'notify' ? 'notify' : 'kill')"
                />
              </template>
            </div>
          </template>
        </div>

        <p v-if="paneError" class="set__error" role="alert">{{ paneError }}</p>
      </div>

      <!-- SAVE BAR — appears only with something to save, so it is never furniture. -->
      <div v-if="dirtyCount > 0" class="set__bar">
        <span class="set__bar-dot" aria-hidden="true"></span>
        <span class="set__bar-text">
          {{ dirtyCount === 1 ? t('settings.bar.oneField') : t('settings.bar.manyFields', { count: dirtyCount }) }}
        </span>
        <KBtn variant="ghost" :disabled="saving" @click="askDiscard">{{ t('settings.bar.discard') }}</KBtn>
        <KBtn variant="primary" :loading="saving" @click="save">
          {{ saving ? t('settings.bar.saving') : t('settings.bar.save') }}
        </KBtn>
      </div>
    </section>

    <!-- Server-side directory browser (GET /api/fs/list). Its choice becomes THIS
         machine's binding for the selected project. -->
    <KDirPicker v-model="pickerOpen" :start="boundPath" @select="bindTo" />

    <!-- The three confirmations below are short cloud writes: each stays open and cannot be
         dismissed while its write runs, and closes only on success — a failure is shown
         inside, beside the button that caused it. -->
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

    <KModal
      v-model="deleteWorkspaceOpen"
      :title="t('settings.deleteWorkspace.title', { name: workspaceName })"
      :persistent="deletingWorkspace"
    >
      <div class="set__modal">
        <p class="set__error" role="alert">{{ t('settings.deleteWorkspace.warn', { name: workspaceName }) }}</p>
        <p v-if="deleteError" class="set__error" role="alert">{{ deleteError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="deletingWorkspace" @click="deleteWorkspaceOpen = false">{{ t('settings.modal.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="deletingWorkspace" @click="confirmDeleteWorkspace">
          {{ t('settings.danger.delete') }}
        </KBtn>
      </template>
    </KModal>

    <KModal v-model="signOutOpen" :title="t('settings.signOutModal.title')" :persistent="signOutBusy">
      <div class="set__modal">
        <i18n-t keypath="settings.signOutModal.body" tag="p" class="set__note">
          <template #name><span class="mono">{{ accountName }}</span></template>
        </i18n-t>
        <p v-if="signOutError" class="set__error" role="alert">{{ signOutError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="signOutBusy" @click="signOutOpen = false">{{ t('settings.modal.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="signOutBusy" @click="confirmSignOut">{{ t('settings.account.signOut') }}</KBtn>
      </template>
    </KModal>
  </main>
</template>

<script setup lang="ts">
// The Налаштування screen. Three scopes, one surface:
//
//   Проєкт     — CLOUD config any workspace member may edit (projects_update_member),
//                plus THIS machine's repo binding and its `.env`.
//   Воркспейс  — the group's name/colour and its TEAM. Owner-only, because one
//                invitation opens every project in the group.
//   Застосунок — what belongs to this screen and this session: the theme, the
//                keys the app listens to, the account.
//
// It replaces five modals that used to hang off layouts/MainLayout.vue. The reason
// it is a ROUTE and not a bigger modal: settings are read as often as they are
// written (which command runs the preview? which branch does the agent leave from?),
// and a dialog cannot be left open beside the work it describes, cannot be deep
// linked, and has no Back button.
// WHAT IS DELIBERATELY ABSENT. Everything drawn here is backed by a real read and
// a real write. Provider API keys, spend caps, a context-warning threshold, harness
// paths and remappable keys have no storage, no endpoint and no column anywhere in
// this repo — see lib/settings.ts. A panel for them would be a control that silently
// forgets. (The parallel-agent limit is real now: «Ресурси машини», `/machine/resources`.)
import { computed, effectScope, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../lib/confirm';
import { localizeError } from '../lib/i18n-coded';
import { IS_MAC, ROW_SHORTCUTS, shortcutLabel } from '../lib/row-menu';
import type { AdviceSettings, EnvFileView, GitCredentialSource, ThinkingLevel, AgentLanguage, DocsPolicyKey, DocsRule, LimitPauseSettings, MachineResources, NativeSettings, Platform, PrLoopSettings, ProjectWorktreeSetup, ProjectWorktreeSetupCard, QuestionnaireSettings, RestartResumeSettings, ReviewCheckSettings, SessionStatus, SkillImprovementLevel } from '@kermanych/core';
import {
  AGENT_LANGUAGES,
  AGENT_LANGUAGE_LABELS,
  DEFAULT_DOCS_POLICY,
  DEFAULT_SKILL_IMPROVEMENT_LEVEL,
  DOCS_LAYOUT,
  DOCS_RULES,
  GIT_PROVIDERS,
  GIT_PROVIDER_NAMES,
  SKILL_IMPROVEMENT_LEVELS,
  PR_LOOP_DEFAULTS,
  PR_LOOP_MAX_ROUNDS_MAX,
  PR_LOOP_MAX_ROUNDS_MIN,
  REVIEW_CHECK_DEFAULTS,
  WORKTREE_CONFIG_PATH,
  WORKTREE_SETUP_DEFAULT_MINUTES,
  VOICE_IDS,
  detectGitProvider,
  isAgentProvider,
  isGitProvider,
  isSkillImprovementLevel,
  isPrLoopMode,
} from '@kermanych/core';
import type { AssignableRole, WorkspaceMember, WorkspaceRole } from '@kermanych/cloud';
import type { KTheme } from '@kermanych/tokens';
import { useOrchestrator } from 'stores/orchestrator';
import { usePrLoop } from 'stores/pr-loop';
import { useCukChat } from 'stores/cuk-chat';
import { useProjects } from 'stores/projects';
import { modelOptions, effortOptions } from '../lib/models';
import { EFFORT_OPTIONS } from '../lib/effort';
import { useAuth } from 'stores/auth';
import { api, type VoiceKeyStatus } from '../lib/api';
import { theme, setTheme } from '../lib/theme';
import { percent, planWindow, renderWindow } from '../lib/format';
import { until, renderTime } from '../lib/time';
import { useNow } from '../composables/useNow';
import { useSubscriptionUsage } from '../composables/useSubscriptionUsage';
import { hardwareLine, useResourcesConsent } from '../composables/useResourcesConsent';
import { errorText, useAsyncAction, useKeyedAction } from '../composables/useAsyncAction';
import { useOptimisticValue } from '../composables/useOptimisticValue';
import { useLoadPhase } from '../composables/useLoadPhase';
import { dockBadgeOn, dockBounceOn } from '../lib/dock';
import { setTelemetryEnabled, telemetryOn } from '../lib/telemetry';
import { ASSISTANT_MASCOTS, assistantGestureOn, assistantMascot } from 'stores/assistant-overlay';
import AssistantMascot from 'components/assistant/AssistantMascot.vue';
import { voiceGatePick, voicePick } from '../lib/voice';
import { VOICE_GATE_LEVELS, type VoiceGateLevel } from '../lib/voice-gate';
import { locale } from '../lib/locale';
import { sttModelMegabytes, useSttModel } from 'stores/stt-model';
import { isMoveRefusal, memberErrorText, moveRefusalText, NO_ROWS } from '../lib/cloud-errors';
import {
  buildEnvRows,
  changedFields,
  envEdits,
  envKeysChange,
  envRequiredKeys,
  folderState,
  parseLimitCount,
  parseOptionalLimit,
  PLATFORM_CHOICES,
  resourcesDraft,
  resourcesUpdate,
  setEnvValue,
  settingsScopeEntry,
  settingsSection,
  SETTINGS_CATEGORIES,
  SETTINGS_SCOPES,
  type EnvRow,
  type ResourcesDraft,
  type SettingsScope,
} from '../lib/settings';
import KTopNav from 'components/kit/KTopNav.vue';
import KCount from 'components/kit/KCount.vue';
import KField from 'components/kit/KField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import KColorPicker from 'components/kit/KColorPicker.vue';
import KEmojiPicker from 'components/kit/KEmojiPicker.vue';
import KEnvEditor from 'components/kit/KEnvEditor.vue';
import KDirPicker from 'components/kit/KDirPicker.vue';
import KAiMark from 'components/kit/KAiMark.vue';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import KModal from 'components/kit/KModal.vue';
import KTag from 'components/kit/KTag.vue';
import KLangToggle from 'components/kit/KLangToggle.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import SteGuide from 'components/settings/SteGuide.vue';
import RemoteSection from 'components/settings/RemoteSection.vue';
import GitAccountsSection from 'components/settings/GitAccountsSection.vue';
import ScreenCaptureSection from 'components/settings/ScreenCaptureSection.vue';
import { APP_VERSION, useAppUpdate } from 'stores/app-update';
import { useFeedback } from 'stores/feedback';
import { useOnboarding } from 'stores/onboarding';

const store = useOrchestrator();
const projects = useProjects();
const onb = useOnboarding();
const { t, te } = useI18n();
const auth = useAuth();
const appUpdate = useAppUpdate();
const feedback = useFeedback();
const route = useRoute();
const router = useRouter();

const section = computed(() => settingsSection(route.params.section));
const scopeCategories = computed(() =>
  SETTINGS_CATEGORIES.filter((c) => c.scope === section.value.scope),
);
const scopeOptions = computed(() =>
  SETTINGS_SCOPES.map((s) => ({ value: s, label: t('settings.scope.' + s) })),
);
const scopeLabel = computed(() => t('settings.scope.' + section.value.scope));

const paneError = ref<string | null>(null);

function goSection(key: string): void {
  paneError.value = null;
  if (key !== section.value.key) void router.push({ name: 'settings', params: { section: key } });
}

function goScope(scope: string): void {
  goSection(settingsScopeEntry(scope as SettingsScope).key);
}

// ── SCOPE SUBJECTS ──────────────────────────────────────────────────────────
// The LOCAL row carries this machine's binding; the CLOUD project is the source
// of truth for config. Same id, two lookups — the shell's idiom.
const projectId = computed(() => store.selectedProjectId);
const localRow = computed(() => store.projects.find((p) => p.id === projectId.value));
const cloudRow = computed(() => (projectId.value ? projects.byId.get(projectId.value) : undefined));
const projectName = computed(() => cloudRow.value?.name ?? localRow.value?.name ?? '');
const boundPath = computed(() => localRow.value?.localRepoPath ?? '');
const isBound = computed(() => !!localRow.value?.localRepoPath);
const folder = computed(() => folderState(store.snapshotReceived, boundPath.value));
const folderPhase = useLoadPhase(() => folder.value === 'loading');
// The «not connected» notice: only where a field needs the folder, and only once the snapshot
// has said so. «Основне» has the folder's own block instead.
const FOLDER_SECTIONS: ReadonlySet<string> = new Set(['project-git', 'project-files', 'project-env']);
const connectOffered = computed(
  () => FOLDER_SECTIONS.has(section.value.key) && !!projectId.value && folder.value === 'unbound',
);

// The workspace in SCOPE. Set both by a workspace-row click and by selecting a
// project (selectProject resolves the group), so it is there whenever anything in
// the tree is selected. Undefined for a workspace the cloud list no longer holds —
// access revoked mid-session — and the pane then says so rather than naming a
// group we cannot resolve.
const workspace = computed(() =>
  store.selectedWorkspaceId ? projects.workspaceById.get(store.selectedWorkspaceId) : undefined,
);
const workspaceName = computed(() => workspace.value?.name ?? '');

// Every affordance in the workspace scope is decided by `workspaces.owner_id`,
// never by `workspace_members.role`: no policy and no security-definer function
// consults that column, and the workspaces migration copied across whatever
// project_members SAID — so a backfilled row can claim a role the database will
// not honour.
const isOwnerOfWorkspace = computed(
  () => !!workspace.value && projects.isWorkspaceOwner(workspace.value.id),
);

function isOwnerSeat(userId: string): boolean {
  return workspace.value?.ownerId === userId;
}

// Role labels for the roster, and the two roles the owner may hand out. 'owner' is
// the creator's seat — shown but never offered, since transfer is out of scope.
const ROLE_LABELS = computed<Record<WorkspaceRole, string>>(() => ({
  owner: t('settings.roles.owner'),
  manager: t('settings.roles.manager'),
  developer: t('settings.roles.developer'),
}));
const ROLE_OPTIONS = computed<KSelectOption[]>(() => [
  { value: 'developer', label: t('settings.roles.developer') },
  { value: 'manager', label: t('settings.roles.manager') },
]);

// The FK from projects.workspace_id is `on delete restrict`, so a group still
// holding projects cannot go. Read off the same array useProjects.removeWorkspace
// pre-checks, so the button and the store agree about when a delete is possible.
const workspaceHasProjects = computed(() =>
  projects.projects.some((p) => p.workspaceId === workspace.value?.id),
);

// Deleting a project stays owner-only; everything else about it is shared work per
// the approved role matrix. Ownership resolves through the project's WORKSPACE —
// projects.owner_id was dropped.
const isOwnerOfProject = computed(() => !!projectId.value && projects.isOwner(projectId.value));

// IS THE SELECTED PROJECT IN THE CLOUD AT ALL? A «поза хмарою» local row — made
// before the team cloud existed, or while Supabase was unreachable — is
// selectable, and shared config has nowhere to go for it. Its inputs are locked
// rather than merely unsaveable: a field that accepts text and drops it is worse
// than one that refuses it. The binding and the `.env` VALUES stay live; those are
// this machine's business and always worked without a cloud row.
const isInCloud = computed(() => !!projectId.value && projects.byId.has(projectId.value));
const cloudLocked = computed(() => !isInCloud.value);

// The refusal behind those locked fields has to name the RIGHT reason, because
// `isInCloud` is false in TWO states that are not the same sentence: a project we
// KNOW is local-only (a cloud list was read and it is not in it), and a cloud list
// we have not read yet or failed to read. Only the first has a way out to offer.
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
const branches = ref<string[]>([]);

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

// Re-seed on a NEW project, and on a cloud row arriving for the current one —
// load() resolves after this page mounts, so a form seeded at mount from an empty
// store would sit blank for good. Never while the operator has unsaved edits: a
// socket project_update from a teammate must not eat what is being typed.
watch(
  [projectId, cloudRow, localRow],
  ([id], [prevId]) => {
    if (id !== prevId || configDirty.value.length === 0) seedProject();
  },
  { immediate: true },
);

// Whose repo `branches` lists. A project switch empties the list at once and a reply for
// the project just left is dropped, so the picker never offers another repo's branches;
// re-opening the section refetches without blanking the list it already shows.
const branchesFor = ref<string | null>(null);
const branchesLoading = computed(
  () => isBound.value && !!projectId.value && branchesFor.value !== projectId.value,
);

watch(projectId, () => {
  branches.value = [];
  branchesFor.value = null;
});

// GET /projects/:id/branches answers `project not bound` without a binding, so do
// not ask. Non-fatal either way: the picker degrades to the value already chosen.
watch(
  [() => section.value.key, projectId, isBound],
  async ([key, id, bound]) => {
    if (key !== 'project-git' || !id || !bound) return;
    let next: string[];
    try {
      next = (await store.listBranches(id)).branches;
    } catch {
      next = [];
    }
    if (projectId.value !== id) return;
    branches.value = next;
    branchesFor.value = id;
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
const gitSource = ref<{ projectId: string; value: GitCredentialSource | null } | null>(null);
const gitSourceNow = computed(() => {
  const s = gitSource.value;
  return s && s.projectId === projectId.value ? s.value : null;
});
const gitSourcePhase = useLoadPhase(() => !!projectId.value && gitSource.value?.projectId !== projectId.value);
watch(
  [() => section.value.key, projectId, envFile],
  async ([key, id]) => {
    if (key !== 'project-git' || !id) return;
    let value: GitCredentialSource | null;
    try {
      value = await api.projectGitSource(id);
    } catch {
      // Nothing to say about the credential is better than a wrong line; the token field still works.
      value = null;
    }
    if (projectId.value === id) gitSource.value = { projectId: id, value };
  },
  { immediate: true },
);
const envRows = ref<EnvRow[]>([]);
const envBase = ref<EnvRow[]>([]);
// Whether the table below reflects a `.env` this machine really read for the
// CURRENT project. It is what stops a save made in any other section from
// patching `envKeys` off an empty table and wiping the shared checklist —
// see `envKeysChange`.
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
// page never loaded. Skipped while the table is dirty — a refetch there would
// silently replace typed secrets.
const ENV_SECTIONS = new Set(['project-env', 'project-git']);

// The project whose `.env` the table holds (read, or tried and failed). Until it is the
// selected one the table and the GIT_TOKEN field are a skeleton and take no input — a
// row typed into the empty table would be replaced by the late load.
const envReadFor = ref<string | null>(null);
const envNotLoaded = computed(
  () => isBound.value && !!projectId.value && envReadFor.value !== projectId.value,
);
const envPhase = useLoadPhase(() => envNotLoaded.value);

const GIT_TOKEN_KEY = 'GIT_TOKEN';
const tokenRevealed = ref(false);

// A project switch invalidates the loaded file immediately, so the table cannot
// show one project's secrets under another's name while the fetch below is in
// flight. Declared BEFORE the load watcher so it runs first on a switch: the
// load's «skip while dirty» check must see the cleared table, not the edits left
// behind in the project just left.
watch(projectId, () => {
  envFile.value = { entries: [], ignored: true };
  envLoaded.value = false;
  envReadFor.value = null;
  seedEnvRows();
  // Nor may a revealed token stay revealed under another project's name.
  tokenRevealed.value = false;
});

watch(
  [() => section.value.key, projectId, isBound],
  async ([key, id, bound]) => {
    if (!ENV_SECTIONS.has(key) || !id || !bound || envDirty.value) return;
    let file: EnvFileView | null = null;
    let error: string | null = null;
    try {
      file = await store.getEnv(id);
    } catch (e) {
      error = errorText(e);
    }
    // Dropped: a reply for a project already left, and one that would replace rows
    // typed while a refresh was in flight.
    if (projectId.value !== id || envDirty.value) return;
    envFile.value = file ?? { entries: [], ignored: true };
    envLoaded.value = file !== null;
    paneError.value = error;
    envReadFor.value = id;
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
const gitToken = computed<string>({
  get: () => envRows.value.find((r) => r.key === GIT_TOKEN_KEY)?.value ?? '',
  set: (value) => {
    envRows.value = setEnvValue(envRows.value, GIT_TOKEN_KEY, value);
  },
});

// ── WORKSPACE DRAFT ─────────────────────────────────────────────────────────
const wsDraft = ref({ name: '', color: '', icon: '' });
const wsBase = ref({ name: '', color: '', icon: '' });
const wsDirty = computed(() => changedFields(wsDraft.value, wsBase.value));

watch(
  workspace,
  (ws, prev) => {
    if (ws?.id !== prev?.id || wsDirty.value.length === 0) {
      wsBase.value = { name: ws?.name ?? '', color: ws?.color ?? '', icon: ws?.icon ?? '' };
      wsDraft.value = { ...wsBase.value };
    }
  },
  { immediate: true },
);

const members = computed<WorkspaceMember[]>(() =>
  // Keyed by WORKSPACE id and missing entirely before the first read — the `?? []`
  // is load-bearing (noUncheckedIndexedAccess is on).
  workspace.value ? projects.members[workspace.value.id] ?? [] : [],
);
const membersLoading = ref(false);
const memberEmail = ref('');
const memberBusy = ref(false);

watch(
  [() => section.value.key, workspace],
  async ([key, ws]) => {
    if (key !== 'workspace-members' || !ws) return;
    membersLoading.value = true;
    try {
      await projects.loadMembers(ws.id);
    } catch (e) {
      paneError.value = t('settings.members.loadError', { error: e instanceof Error ? e.message : String(e) });
    } finally {
      membersLoading.value = false;
    }
  },
  { immediate: true },
);

async function invite(): Promise<void> {
  const ws = workspace.value;
  const email = memberEmail.value.trim();
  if (!ws || !email) return;
  memberBusy.value = true;
  try {
    const invited = await projects.inviteMember(ws.id, email);
    memberEmail.value = '';
    // Name WHO the address resolved to: the roster lists github handles, so this
    // is the caller's confirmation that the invite landed on the person they meant.
    store.notify(t('settings.members.invited', { handle: invited.profile?.githubUsername ?? email, workspace: ws.name }));
  } catch (e) {
    store.notify(memberErrorText(e), 'error', 6000);
  } finally {
    memberBusy.value = false;
  }
}

// The ✕ asks first, naming who and where; only a «yes» starts the (spinning) removal.
async function askRemoveMember(m: WorkspaceMember): Promise<void> {
  if (removeAction.busyFor(m.userId)) return;
  const ok = await confirmAction({
    title: t('confirmations.removeMember.title'),
    message: t('confirmations.removeMember.message', {
      who: m.profile?.githubUsername ?? m.userId,
      workspace: workspaceName.value,
    }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (ok) void removeAction.run(m.userId, m);
}

// Per member: ✕ on one row neither blocks nor spins the others.
const removeAction = useKeyedAction(
  async (_userId: string, m: WorkspaceMember) => {
    const ws = workspace.value;
    if (!ws) return;
    const who = m.profile?.githubUsername ?? m.userId;
    await projects.removeMember(ws.id, m.userId);
    // A DELETE the owner-only policy refuses does NOT error — it matches zero rows,
    // while the store has already dropped the row locally. Re-read so the roster
    // cannot show a removal that never happened.
    const after = await projects.loadMembers(ws.id);
    if (after.some((x) => x.userId === m.userId)) {
      store.notify(t('settings.members.removeRefused'), 'error', 6000);
      return;
    }
    store.notify(t('settings.members.removed', { handle: who }));
  },
  { onError: (e) => store.notify(memberErrorText(e), 'error', 6000) },
);

// The role select of each member row is save-on-change: it shows the pick at once and spins
// until the rpc answers. The rpc RAISES on refusal (unlike the silent zero-rows delete), and
// the store updates the roster only on success — so a failure drops the pick and the select
// returns to the stored role. One optimistic control per (workspace, member), created on
// first render inside a scope this page owns, so they stop with the page.
const roleScope = effectScope();
type RoleControl = { value: string; pending: boolean; set: (next: string) => Promise<void> };
const roleControls = new Map<string, RoleControl>();

function roleControl(m: WorkspaceMember): RoleControl {
  const wsId = workspace.value?.id ?? '';
  const key = `${wsId}:${m.userId}`;
  let control = roleControls.get(key);
  if (!control) {
    const current = () => projects.members[wsId]?.find((x) => x.userId === m.userId);
    control = roleScope.run(() =>
      reactive(
        useOptimisticValue<string>(
          () => current()?.role ?? '',
          async (next) => {
            const member = current();
            if (!wsId || !member || member.role === next) return;
            const role = next as AssignableRole;
            await projects.setMemberRole(wsId, member.userId, role);
            const who = member.profile?.githubUsername ?? member.userId;
            store.notify(t('settings.members.roleChanged', { handle: who, role: ROLE_LABELS.value[role] }));
          },
          { onError: (e) => store.notify(memberErrorText(e), 'error', 6000) },
        ),
      ),
    )!;
    roleControls.set(key, control);
  }
  return control;
}

// ── DIRTY / SAVE ────────────────────────────────────────────────────────────
// Most app-scope controls apply on click and queue nothing; «Ресурси машини» is the one
// app pane with a draft, because its values only make sense saved together with the switch.
const dirtyCount = computed(() => {
  if (section.value.scope === 'project') return configDirty.value.length + (envDirty.value ? 1 : 0);
  if (section.value.scope === 'workspace') return wsDirty.value.length;
  return resDirty.value.length;
});

// The save bar's «Відкинути» — unsaved edits are lost, so it asks first.
async function askDiscard(): Promise<void> {
  const ok = await confirmAction({
    title: t('confirmations.discardEdits.title'),
    message: t('confirmations.discardEdits.message'),
    confirmLabel: t('confirmations.label.discard'),
  });
  if (ok) discard();
}

function discard(): void {
  paneError.value = null;
  if (section.value.scope === 'project') {
    seedProject();
    envRows.value = envBase.value.map((r) => ({ ...r }));
    return;
  }
  if (section.value.scope === 'app') {
    if (resBase.value) resDraft.value = { ...resBase.value };
    return;
  }
  wsDraft.value = { ...wsBase.value };
}

async function saveProject(): Promise<void> {
  const id = projectId.value;
  const d = draft.value;
  if (!id || !d) return;
  const name = d.name.trim();
  if (!name) {
    paneError.value = t('settings.project.nameRequired');
    return;
  }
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
  if (isInCloud.value && (configDirty.value.length > 0 || envKeys)) {
    // CLOUD first for config (design D1: it is the source of truth), and patch()
    // then mirrors the returned row into the local registry — so the offline cache
    // the launch path reads matches what the team sees. Empty strings become NULLs
    // in toProjectRow(), which is how a field gets cleared.
    await projects.patch(id, {
      name,
      color: d.color,
      gitRemoteUrl: d.gitRemoteUrl,
      defaultBranch: d.defaultBranch,
      defaultModel: d.defaultModel,
      defaultEffort: d.defaultEffort,
      conventions: d.conventions,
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

async function doSave(): Promise<void> {
  if (dirtyCount.value === 0) return;
  paneError.value = null;
  const scope = section.value.scope;
  try {
    if (scope === 'project') {
      await saveProject();
    } else if (scope === 'workspace') {
      const ws = workspace.value;
      const name = wsDraft.value.name.trim();
      if (!ws) return;
      if (!name) {
        paneError.value = t('settings.workspace.nameRequired');
        return;
      }
      // patchWorkspace replaces the row in the store list and rewrites the tree
      // cache, so the sidebar picks the new name, colour and emoji up on its own.
      const icon = wsDraft.value.icon;
      await projects.patchWorkspace(ws.id, { name, color: wsDraft.value.color, icon });
      wsBase.value = { name, color: wsDraft.value.color, icon };
      wsDraft.value = { ...wsBase.value };
    } else if (scope === 'app') {
      await saveResources();
    }
    store.notify(t('settings.save.saved'));
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    if (scope === 'workspace') {
      // workspaces_update_owner refuses a non-owner by matching zero rows, which
      // surfaces as NO_ROWS rather than as anything mentioning RLS. Reachable
      // despite the locked fields: ownership can change under an open pane.
      paneError.value = NO_ROWS.test(raw)
        ? t('settings.workspace.saveRefused')
        : raw;
    } else if (draft.value && draft.value.workspaceId !== cloudRow.value?.workspaceId && isMoveRefusal(raw)) {
      paneError.value = moveRefusalText();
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
}

// One guard for the button and ⌘S: a second press while the write runs does nothing.
const { run: save, busy: saving } = useAsyncAction(doSave);

// ⌘S / Ctrl+S. On `window` because the bar is at the foot of the pane and the
// focus is wherever the operator was typing; `preventDefault` keeps the browser's
// own «save page» dialog out of an Electron window.
function onSaveKey(e: KeyboardEvent): void {
  if (e.key !== 's' || !(e.metaKey || e.ctrlKey)) return;
  if (dirtyCount.value === 0) return;
  e.preventDefault();
  void save();
}

onMounted(() => window.addEventListener('keydown', onSaveKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onSaveKey));

// Section and scope switches keep the drafts — they are the same page — so this
// only fires on the way OUT of Налаштування, where the drafts really are lost.
// A native confirm rather than a KModal: the router wants a synchronous verdict,
// and a promise-based dialog here would mean parking the navigation in state.
onBeforeRouteLeave(() => {
  if (dirtyCount.value === 0) return true;
  return window.confirm(t('settings.save.unsavedConfirm'));
});

// ── BINDING ─────────────────────────────────────────────────────────────────
const pickerOpen = ref(false);

// An unbound project is brought onto this machine by the project wizard in «Підключити» mode,
// which can also clone it; it stays on this screen when done. Moving an already bound project
// to another folder is just the folder picker.
function chooseFolder(): void {
  if (folder.value === 'loading') return;
  const id = projectId.value;
  if (id && folder.value === 'unbound') {
    onb.openWizard({ mode: 'connect', projectId: id, doneLabel: t('onboarding.wizard.done.toSettings'), onDone: () => {} });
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
    const id = projectId.value;
    if (!id) return;
    const bound = await store.setProjectBinding(id, path);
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
const deleteWorkspaceOpen = ref(false);
const deleteError = ref<string | null>(null);

const { run: confirmDeleteProject, busy: deletingProject } = useAsyncAction(
  async () => {
    const id = projectId.value;
    if (!id) return;
    deleteError.value = null;
    await projects.remove(id);
    deleteProjectOpen.value = false;
    // The prune emits project_removed over the socket, which clears the selection;
    // this pane then falls back to its «виберіть проєкт» state on its own.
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

const { run: confirmDeleteWorkspace, busy: deletingWorkspace } = useAsyncAction(
  async () => {
    const ws = workspace.value;
    if (!ws) return;
    deleteError.value = null;
    // removeWorkspace confirms the delete with a re-read and clears the scope when
    // it was this group's, so nothing here navigates.
    await projects.removeWorkspace(ws.id);
    deleteWorkspaceOpen.value = false;
    store.notify(t('settings.deleteWorkspace.done', { name: ws.name }));
  },
  {
    onError: (e) => {
      const raw = errorText(e);
      // The pre-check above and `workspaceHasProjects` both read the last cloud list
      // THIS session read, so a project a teammate added since then is invisible to
      // both: the button renders enabled and the `on delete restrict` FK is what
      // says no — in English. The database is the authority; translate it.
      deleteError.value = raw.includes('violates foreign key constraint')
        ? t('settings.deleteWorkspace.hasProjects')
        : raw;
    },
  },
);

// ── APP SCOPE ───────────────────────────────────────────────────────────────
const THEMES = computed<readonly { value: KTheme; label: string }[]>(() => [
  { value: 'dark', label: t('settings.app.themeDark') },
  { value: 'light', label: t('settings.app.themeLight') },
  { value: 'matrix', label: t('settings.app.themeMatrix') },
  { value: 'hermes', label: t('settings.app.themeHermes') },
]);

function pickTheme(next: KTheme, e: MouseEvent): void {
  if (theme.value === next) return;
  // The rect — not `event.clientX` — because keyboard activation reports a pointer
  // at (0, 0), which would start the wipe in the far corner instead of under the
  // control.
  const el = e.currentTarget;
  setTheme(next, el instanceof HTMLElement ? el.getBoundingClientRect() : null);
}

const PROVIDER_OPTIONS = computed<readonly KSelectOption[]>(() => [
  { value: 'omp', label: t('settings.runtime.omp') },
  { value: 'claude-code', label: t('settings.runtime.claude') },
  { value: 'codex', label: t('settings.runtime.codex') },
]);

// Unset shows omp: it is the effective default («Керманич»).
const providerPick = reactive(
  useOptimisticValue<string>(
    () => auth.provider ?? 'omp',
    async (next) => {
      if (auth.provider === next || !isAgentProvider(next)) return;
      await auth.chooseProvider(next);
    },
  ),
);

// Native sessions' launch preference (api native_settings), read on entering this section.
const nativeSettings = ref<NativeSettings | null>(null);
const nativeError = ref('');
const nativePhase = useLoadPhase(() => nativeSettings.value === null && !nativeError.value);
const claudeFullScreenPick = reactive(
  useOptimisticValue<boolean>(
    () => nativeSettings.value?.claudeFullScreen ?? false,
    async (next) => {
      nativeSettings.value = await api.setNativeSettings({ claudeFullScreen: next });
    },
  ),
);
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-runtime') return;
    nativeError.value = '';
    try {
      nativeSettings.value = await api.nativeSettings();
    } catch (e) {
      nativeError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Анкета рішень» on this machine (api questionnaire_settings,
// docs/specs/2026-12-02-decision-questionnaire-switch.md), read on entering this section.
const questionnaireSettings = ref<QuestionnaireSettings | null>(null);
const questionnaireError = ref('');
const questionnairePhase = useLoadPhase(() => questionnaireSettings.value === null && !questionnaireError.value);
const questionnairePick = reactive(
  useOptimisticValue<boolean>(
    () => questionnaireSettings.value?.enabled ?? true,
    async (next) => {
      questionnaireSettings.value = await api.setQuestionnaireSettings({ enabled: next });
    },
  ),
);
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-runtime') return;
    questionnaireError.value = '';
    try {
      questionnaireSettings.value = await api.questionnaireSettings();
    } catch (e) {
      questionnaireError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Пропонувати доналаштувати проєкти» and «Радити можливості Керманича» on this machine (api advice_settings,
// docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 13), read on entering «Сповіщення».
const adviceSettings = ref<AdviceSettings | null>(null);
const adviceError = ref('');
const advicePhase = useLoadPhase(() => adviceSettings.value === null && !adviceError.value);
const advicePick = (kind: keyof AdviceSettings) =>
  reactive(
    useOptimisticValue<boolean>(
      () => adviceSettings.value?.[kind] ?? true,
      async (next) => {
        adviceSettings.value = await api.setAdviceSettings({ [kind]: next });
      },
    ),
  );
const setupAdvicePick = advicePick('setup');
const featureAdvicePick = advicePick('feature');
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-notifications') return;
    adviceError.value = '';
    try {
      adviceSettings.value = await api.adviceSettings();
    } catch (e) {
      adviceError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Пауза на ліміті» on this machine (api limit_pause_settings,
// docs/specs/2026-12-03-usage-limit-pause.md, decision 7), read on entering this section.
const limitPauseSettings = ref<LimitPauseSettings | null>(null);
const limitPauseError = ref('');
const limitPausePhase = useLoadPhase(() => limitPauseSettings.value === null && !limitPauseError.value);
const limitPausePick = reactive(
  useOptimisticValue<boolean>(
    () => limitPauseSettings.value?.autoResume ?? true,
    async (next) => {
      limitPauseSettings.value = await api.setLimitPauseSettings({ autoResume: next });
    },
  ),
);
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-runtime') return;
    limitPauseError.value = '';
    try {
      limitPauseSettings.value = await api.limitPauseSettings();
    } catch (e) {
      limitPauseError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Продовжити після перезапуску» on this machine (api restart_resume_settings,
// docs/specs/2026-12-05-resume-agents-after-restart.md, decision 12), read on entering this section.
const restartResumeSettings = ref<RestartResumeSettings | null>(null);
const restartResumeError = ref('');
const restartResumePhase = useLoadPhase(() => restartResumeSettings.value === null && !restartResumeError.value);
const restartResumePick = reactive(
  useOptimisticValue<boolean>(
    () => restartResumeSettings.value?.autoResume ?? true,
    async (next) => {
      restartResumeSettings.value = await api.setRestartResumeSettings({ autoResume: next });
    },
  ),
);
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-runtime') return;
    restartResumeError.value = '';
    try {
      restartResumeSettings.value = await api.restartResumeSettings();
    } catch (e) {
      restartResumeError.value = errorText(e);
    }
  },
  { immediate: true },
);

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
      const id = projectId.value;
      if (!id || !isInCloud.value) return;
      await projects.patch(id, { gitProvider: isGitProvider(next) ? next : '' });
    },
  ),
);

// «Перевірка перед ПР» per project, on this machine only
// (docs/specs/2026-12-22-agent-team-workflow.md): read on entering «Git». Held with the project
// it was read for, like «Петля після ПР» below, so a project switch shows the skeleton at once
// and a late reply for the previous project is dropped.
const reviewCheckSettings = ref<{ projectId: string; value: ReviewCheckSettings } | null>(null);
const reviewCheckError = ref('');
const reviewCheckPhase = useLoadPhase(
  () => reviewCheckSettings.value?.projectId !== projectId.value && !reviewCheckError.value,
);
const reviewCheckPick = reactive(
  useOptimisticValue<boolean>(
    () => reviewCheckSettings.value?.value.enabled ?? REVIEW_CHECK_DEFAULTS.enabled,
    async (next) => {
      const id = projectId.value;
      if (!id) return;
      const value = await api.setReviewCheckSettings(id, { enabled: next });
      if (projectId.value === id) reviewCheckSettings.value = { projectId: id, value };
    },
  ),
);
watch(
  [() => section.value.key, projectId],
  async ([key, id]) => {
    if (key !== 'project-git' || !id) return;
    reviewCheckError.value = '';
    if (reviewCheckSettings.value?.projectId !== id) reviewCheckSettings.value = null;
    try {
      const value = await api.reviewCheckSettings(id);
      if (projectId.value === id) reviewCheckSettings.value = { projectId: id, value };
    } catch (e) {
      if (projectId.value === id) reviewCheckError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Петля після ПР» per project, on this machine only: read on entering «Git». Held with the
// project it was read for, so a project switch shows the skeleton at once and a late reply for
// the previous project is dropped.
const prLoopStore = usePrLoop();
const prLoopSettings = ref<{ projectId: string; value: PrLoopSettings } | null>(null);
const prLoopError = ref('');
const prLoopPhase = useLoadPhase(() => prLoopSettings.value?.projectId !== projectId.value && !prLoopError.value);
const PR_LOOP_MODE_OPTIONS = computed<readonly KSelectOption[]>(() => [
  { value: 'auto', label: t('prLoop.settings.modeAuto') },
  { value: 'manual', label: t('prLoop.settings.modeManual') },
]);
const PR_LOOP_ROUND_OPTIONS: readonly KSelectOption[] = Array.from(
  { length: PR_LOOP_MAX_ROUNDS_MAX - PR_LOOP_MAX_ROUNDS_MIN + 1 },
  (_, i) => String(PR_LOOP_MAX_ROUNDS_MIN + i),
).map((n) => ({ value: n, label: n }));
async function savePrLoop(patch: Partial<PrLoopSettings>): Promise<void> {
  const id = projectId.value;
  if (!id) return;
  const value = await prLoopStore.saveSettings(id, patch);
  if (projectId.value === id) prLoopSettings.value = { projectId: id, value };
}
const prLoopModePick = reactive(
  useOptimisticValue<string>(
    () => prLoopSettings.value?.value.mode ?? PR_LOOP_DEFAULTS.mode,
    async (next) => {
      if (isPrLoopMode(next)) await savePrLoop({ mode: next });
    },
  ),
);
const prLoopRoundsPick = reactive(
  useOptimisticValue<string>(
    () => String(prLoopSettings.value?.value.maxRounds ?? PR_LOOP_DEFAULTS.maxRounds),
    (next) => savePrLoop({ maxRounds: Number(next) }),
  ),
);
watch(
  [() => section.value.key, projectId],
  async ([key, id]) => {
    if (key !== 'project-git' || !id) return;
    prLoopError.value = '';
    if (prLoopSettings.value?.projectId !== id) prLoopSettings.value = null;
    try {
      const value = await prLoopStore.settings(id);
      if (projectId.value === id) prLoopSettings.value = { projectId: id, value };
    } catch (e) {
      if (projectId.value === id) prLoopError.value = errorText(e);
    }
  },
  { immediate: true },
);

// «Підготовка worktree» in «Файли сесії» (docs/specs/2026-12-03-project-worktree-setup.md): read
// when the section opens for a bound project — the api fetches origin first, so a few seconds.
// Held with the project it was read for: a project switch shows the skeleton at once and a late
// reply for the previous project is dropped; a reread after a launch keeps the block on screen.
const wtSetup = ref<{ projectId: string; value: ProjectWorktreeSetup } | { projectId: string; error: string } | null>(null);
const wtSetupFor = computed(() => (wtSetup.value?.projectId === projectId.value ? wtSetup.value : null));
const wtSetupValue = computed(() => (wtSetupFor.value && 'value' in wtSetupFor.value ? wtSetupFor.value.value : null));
const wtSetupError = computed(() => (wtSetupFor.value && 'error' in wtSetupFor.value ? wtSetupFor.value.error : ''));
const wtSetupPhase = useLoadPhase(() => section.value.key === 'project-files' && isBound.value && !wtSetupFor.value);
async function loadWtSetup(id: string): Promise<void> {
  try {
    const value = await store.projectWorktreeSetup(id);
    if (projectId.value === id) wtSetup.value = { projectId: id, value };
  } catch (e) {
    if (projectId.value === id) wtSetup.value = { projectId: id, error: errorText(e) };
  }
}
watch(
  [() => section.value.key, projectId, isBound],
  ([key, id, bound]) => {
    if (key === 'project-files' && id && bound) void loadWtSetup(id);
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
// the api builds the prompt from what the base holds. The new session opens at once.
const cuk = useCukChat();
const wtLaunch = useAsyncAction(async () => {
  const id = projectId.value;
  if (!id) return;
  const session = await store.configureProjectWorktreeSetup(id);
  store.notify(t('settings.worktreeSetup.started'));
  void loadWtSetup(id);
  await cuk.openSession(session.id);
});
const wtOpenSession = useAsyncAction((id: string) => cuk.openSession(id));
const wtOpenCard = useAsyncAction((taskId: string) => router.push({ name: 'board', query: { task: taskId } }));

// Endonym labels come from core so the picker reads the same in every app locale. The list is
// the frozen AGENT_LANGUAGES tuple; there is no '' row, so a pick always sets a real language.
const LANGUAGE_OPTIONS = computed<readonly KSelectOption[]>(() =>
  AGENT_LANGUAGES.map((code) => ({ value: code, label: AGENT_LANGUAGE_LABELS[code] })),
);

const languagePick = reactive(
  useOptimisticValue<string>(
    () => auth.language ?? '',
    async (next) => {
      if (!next || auth.language === next) return;
      await auth.chooseLanguage(next as AgentLanguage);
    },
  ),
);

// «Вдосконалювати навички». Unread (null) shows the cloud column's default.
const SKILL_IMPROVEMENT_OPTIONS = computed<readonly KSelectOption[]>(() =>
  SKILL_IMPROVEMENT_LEVELS.map((level) => ({ value: level, label: t(`settings.skillImprovement.level.${level}`) })),
);
const skillImprovementPick = reactive(
  useOptimisticValue<string>(
    () => auth.skillImprovementLevel ?? DEFAULT_SKILL_IMPROVEMENT_LEVEL,
    async (next) => {
      if (!isSkillImprovementLevel(next) || auth.skillImprovementLevel === next) return;
      await auth.chooseSkillImprovementLevel(next);
    },
  ),
);

const hasCapture = typeof window !== 'undefined' && !!window.kermanych?.capture;
// Every binding the app actually listens to, and the file that owns it. A read-only sheet: the
// only stored one, the screen capture's global shortcut, is changed in «Загальне» and listed here
// with its default — and only in the desktop app, the one place it exists.
const KEYMAP: readonly { act: string; keys: string; where: string }[] = [
  { act: 'settings.keymap.acts.sendMsg', keys: '⏎', where: 'settings.keymap.where.composer' },
  { act: 'settings.keymap.acts.newLine', keys: '⇧⏎', where: 'settings.keymap.where.composer' },
  { act: 'settings.keymap.acts.historyStep', keys: '↑ ↓', where: 'settings.keymap.where.composer' },
  { act: 'settings.keymap.acts.historySearch', keys: '⌃R', where: 'settings.keymap.where.composer' },
  { act: 'settings.keymap.acts.acceptWord', keys: '⇥ →', where: 'settings.keymap.where.composer' },
  { act: 'settings.keymap.acts.runTask', keys: '⌘⏎', where: 'settings.keymap.where.agentLauncher' },
  { act: 'settings.keymap.acts.prevNextMsg', keys: '⌥↑ ⌥↓', where: 'settings.keymap.where.sessionLog' },
  { act: 'settings.keymap.acts.resizePane', keys: '← →', where: 'settings.keymap.where.divider' },
  { act: 'settings.keymap.acts.switchNav', keys: '← → ⇱ ⇲', where: 'settings.keymap.where.navBars' },
  { act: 'settings.keymap.acts.openRow', keys: '⏎', where: 'settings.keymap.where.tables' },
  { act: 'settings.keymap.acts.toggleFiles', keys: '⌘B', where: 'settings.keymap.where.everywhere' },
  { act: 'settings.keymap.acts.toggleTerminal', keys: shortcutLabel(ROW_SHORTCUTS.terminal!, IS_MAC), where: 'settings.keymap.where.everywhere' },
  // The sidebar row menu's own items (docs/specs/2026-12-12-sidebar-item-menu.md, decision 12).
  ...(
    [
      ['newTask', 'newTask'],
      ['editor', 'editor'],
      ['reveal', 'reveal'],
      ['copyPath', 'copyPath'],
      ['pull', 'pull'],
      ['settings:project-basics', 'settings'],
    ] as const
  ).map(([id, act]) => ({
    act: `settings.keymap.acts.row.${act}`,
    keys: shortcutLabel(ROW_SHORTCUTS[id]!, IS_MAC),
    where: 'settings.keymap.where.selectedRow',
  })),
  { act: 'settings.keymap.acts.focusMode', keys: '⌘\\', where: 'settings.keymap.where.everywhere' },
  { act: 'settings.keymap.acts.assistant', keys: '⌘K', where: 'settings.keymap.where.everywhere' },
  { act: 'settings.keymap.acts.assistantGesture', keys: '↺', where: 'settings.keymap.where.everywhere' },
  ...(hasCapture
    ? [
        { act: 'settings.keymap.acts.capture', keys: '⇧⌘2', where: 'settings.keymap.where.anyApp' },
        { act: 'settings.keymap.acts.captureGesture', keys: '⌥ ↗', where: 'settings.keymap.where.anyApp' },
      ]
    : []),
  { act: 'settings.keymap.acts.saveSettings', keys: '⌘S', where: 'settings.keymap.where.thisScreen' },
  { act: 'settings.keymap.acts.closeWindow', keys: '⎋', where: 'settings.keymap.where.everywhere' },
];

const accountName = computed(() => {
  const p = auth.profile;
  const handle = p?.githubUsername;
  return handle ? `@${handle}` : (p?.displayName ?? auth.user?.id.slice(0, 8) ?? '');
});

const { usage: planUsage, failed: planFailed } = useSubscriptionUsage();
const planNow = useNow(30_000);
// The usage poll stays `undefined` until its first answer; until then the plan lines are a
// skeleton, never «no windows». A failed poll with nothing to show ends the skeleton (the
// api is down — the poll keeps retrying each minute) and the pane says «no windows».
const planPhase = useLoadPhase(() => planUsage.value === undefined && !planFailed.value);

const planLines = computed(() =>
  (planUsage.value?.providers ?? []).map((p) => ({
    provider:
      p.provider[0]!.toUpperCase() +
      p.provider.slice(1) +
      (p.accounts > 1 ? t('settings.plan.accountsAvg', { count: p.accounts }) : ''),
    windows: p.windows.map((w) => ({
      id: w.id,
      label: `${w.label} (${renderWindow(t, planWindow(w.id))})`,
      percent: percent(w.usedPercent),
      resets: w.resetsAt ? t('settings.plan.resetsIn', { time: renderTime(t, until(w.resetsAt, planNow.value)) }) : '',
    })),
  })),
);

// How many status pushes THIS machine still owes the cloud. Only the local process
// can see that, so it is a fetch rather than a store field. `null` means the local
// api did not answer, which is a different statement from «нічого не чекає»;
// `undefined` means it has not been asked yet — a skeleton, not «не відповів».
const outbox = ref<number | null | undefined>(undefined);
const outboxPhase = useLoadPhase(() => outbox.value === undefined);

watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-account') return;
    try {
      outbox.value = (await api.cloudOutbox()).pending;
    } catch {
      outbox.value = null;
    }
  },
  { immediate: true },
);

// ── NOTIFICATIONS ───────────────────────────────────────────────────────────
// The Dock icon's two switches are device-local refs (lib/dock.ts) that apply on click. Pop-ups
// are only reported: macOS shows them for an app signed by an Apple team alone, and main reads
// the signature once per launch. The web build has neither, and says so.
const hasDock = typeof window !== 'undefined' && !!window.kermanych?.dock;
const badgeOn = dockBadgeOn;
const bounceOn = dockBounceOn;
const assistantGesture = assistantGestureOn;
const mascot = assistantMascot;
// `undefined` until main answers: a skeleton, not a guess.
const popupsBlocked = ref<boolean | undefined>(undefined);
const popupsPhase = useLoadPhase(() => popupsBlocked.value === undefined);
watch(
  () => section.value.key,
  async (key) => {
    const read = window.kermanych?.notificationsBlocked;
    if (key !== 'app-notifications' || !read || popupsBlocked.value !== undefined) return;
    popupsBlocked.value = await read();
  },
  { immediate: true },
);

// ── VOICE ───────────────────────────────────────────────────────────────────
// docs/specs/2026-11-02-voice-conversation.md. The OpenAI key is written to the api (this machine
// only) and never read back; `undefined` until the api answers, `null` when it did not.
const voiceKey = ref<VoiceKeyStatus | null | undefined>(undefined);
const voiceKeyPhase = useLoadPhase(() => voiceKey.value === undefined);
const voiceKeyInput = ref('');
// The last «Перевірити» verdict, cleared whenever the key changes.
const voiceCheck = ref('');
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-voice' || voiceKey.value) return;
    try {
      voiceKey.value = await api.voiceKey();
    } catch {
      voiceKey.value = null;
    }
  },
  { immediate: true },
);
const saveVoiceKey = useAsyncAction(async () => {
  if (!voiceKeyInput.value.trim()) return;
  voiceKey.value = await api.setVoiceKey(voiceKeyInput.value);
  voiceKeyInput.value = '';
  voiceCheck.value = '';
});
const removeVoiceKey = useAsyncAction(async () => {
  voiceKey.value = await api.setVoiceKey('');
  voiceCheck.value = '';
});
const checkVoiceKey = useAsyncAction(async () => {
  voiceCheck.value = '';
  try {
    await api.checkVoiceKey();
    voiceCheck.value = t('settings.voice.checkOk');
  } catch (e) {
    voiceCheck.value = errorText(e);
  }
});
const voiceChoice = voicePick;
const VOICE_OPTIONS: readonly KSelectOption[] = VOICE_IDS.map((id) => ({ value: id, label: id }));
const voiceGateChoice = voiceGatePick;
const VOICE_GATE_OPTIONS = computed<readonly KSelectOption[]>(() =>
  (Object.keys(VOICE_GATE_LEVELS) as VoiceGateLevel[]).map((level) => ({ value: level, label: t(`settings.voice.gateLevels.${level}`) })),
);
// The conversation speaks the agent's language, or the screen's when none is set (decision 11).
const voiceLanguageLabel = computed(() =>
  auth.language ? AGENT_LANGUAGE_LABELS[auth.language] : locale.value === 'en' ? 'English' : 'Українська',
);

// Dictation's local recogniser (docs/specs/2026-11-14-local-voice-dictation.md, decision 5). The
// store polls while a download runs, wherever it was started from.
const sttModel = useSttModel();
// The last refresh failed, so no status is coming: the pane says so instead of a skeleton.
const sttFailed = ref(false);
const sttPhase = useLoadPhase(() => sttModel.status === null && !sttFailed.value);
watch(
  () => section.value.key,
  async (key) => {
    if (key !== 'app-voice') return;
    try {
      await sttModel.refresh();
      sttFailed.value = false;
    } catch {
      sttFailed.value = true;
    }
  },
  { immediate: true },
);
const sttPercent = computed(() => {
  const s = sttModel.status;
  return s?.totalBytes ? Math.min(100, Math.floor(((s.receivedBytes ?? 0) / s.totalBytes) * 100)) : 0;
});
const sttDownload = useAsyncAction(() => sttModel.download());
const sttCancel = useAsyncAction(() => sttModel.cancelDownload());
const sttRemove = useAsyncAction(async () => {
  const ok = await confirmAction({
    title: t('settings.voice.stt.removeConfirm.title'),
    message: t('settings.voice.stt.removeConfirm.message', { size: sttModelMegabytes(sttModel.status?.totalBytes ?? 0) }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (ok) await sttModel.remove();
});

// ── RESOURCES ───────────────────────────────────────────────────────────────
// This machine's profile (spec decision 8). The saved state is the api's effective values plus
// the decision; the draft goes through the same bar as the cloud scopes, and save sends only
// what differs from the profile as overrides (lib/settings.ts `resourcesUpdate`).
const consent = useResourcesConsent();
const resources = ref<MachineResources | null>(null);
const resBase = ref<ResourcesDraft | null>(null);
const resDraft = ref<ResourcesDraft | null>(null);
const resDirty = computed(() =>
  resDraft.value && resBase.value ? changedFields(resDraft.value, resBase.value) : [],
);
const resBusy = ref(false);

// A fresh read replaces the saved side always, and the draft only when nothing is pending:
// the 5 s pressure poll must not wipe what the operator is typing.
function takeResources(r: MachineResources, reseed: boolean): void {
  resources.value = r;
  resBase.value = resourcesDraft(r);
  if (reseed || !resDraft.value || resDirty.value.length === 0) resDraft.value = resourcesDraft(r);
}

async function loadResources(reseed: boolean): Promise<void> {
  try {
    takeResources(await api.machineResources(), reseed);
  } catch {
    /* api down or restarting — keep the last known figures, like the plan chip */
  }
}

let resTimer: ReturnType<typeof setInterval> | undefined;
// Bumped on every section change and on unmount. A run that awaited past a newer one (or past
// unmount) sees a stale number and starts no timer, so at most one poll ever exists.
let resGen = 0;
watch(
  () => section.value.key,
  async (key) => {
    const gen = ++resGen;
    clearInterval(resTimer);
    resTimer = undefined;
    if (key !== 'app-resources') return;
    await auth.ready;
    await loadResources(false);
    if (gen !== resGen) return;
    seedProfileDraft();
    // Pressure changes on its own; 5 s matches the watchdog's own sampling.
    clearInterval(resTimer);
    resTimer = setInterval(() => void loadResources(false), 5000);
  },
  { immediate: true },
);

// The popup can also open while this pane is already showing (redetect), so the flag is
// watched on its own and not only on section entry.
watch(
  () => route.query.draft,
  () => {
    if (section.value.key === 'app-resources') seedProfileDraft();
  },
);

// «Налаштувати» in the consent popup: the detected profile with the switch on, as an UNSAVED
// draft. The flag is dropped at once so a reload does not re-seed over a save.
function seedProfileDraft(): void {
  if (route.query.draft !== 'profile' || !resources.value) return;
  resDraft.value = resourcesDraft(resources.value, true);
  void router.replace({ name: 'settings', params: { section: 'app-resources' } });
}

onBeforeUnmount(() => {
  resGen += 1;
  clearInterval(resTimer);
});
watch(consent.decided, () => void loadResources(true));

const pressureText = computed(() => {
  const p = resources.value?.pressure;
  if (p == null) return t('settings.resources.pressure.unavailable');
  return t('settings.resources.pressure.' + (p === 1 ? 'normal' : p === 2 ? 'warn' : 'critical'));
});

const WATCHDOG_ACTION_OPTIONS = computed<KSelectOption[]>(() => [
  { value: 'kill', label: t('settings.resources.watchdogAction.kill') },
  { value: 'notify', label: t('settings.resources.watchdogAction.notify') },
]);

function setCount(key: 'agents' | 'subagents' | 'testWorkers' | 'browserViews', text: string): void {
  const n = parseLimitCount(text);
  if (n !== null && resDraft.value) resDraft.value[key] = n;
}

// The idle stop counts minutes, up to a day; the resident cap counts processes like the others.
function setCap(key: 'residentChildren' | 'previewIdleMin', text: string): void {
  const n = parseOptionalLimit(text, key === 'previewIdleMin' ? 24 * 60 : 64);
  if (n !== undefined && resDraft.value) resDraft.value[key] = n;
}

async function redetectResources(): Promise<void> {
  resBusy.value = true;
  try {
    const r = await api.redetectMachineResources();
    takeResources(r, true);
    if (r.askConsent) consent.open(r);
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    resBusy.value = false;
  }
}

// Not a draft edit: it clears every override on the server at once, like the spec's button.
async function resetResources(): Promise<void> {
  const ok = await confirmAction({
    title: t('confirmations.resetResources.title'),
    message: t('confirmations.resetResources.message'),
    confirmLabel: t('confirmations.label.reset'),
  });
  if (!ok) return;
  resBusy.value = true;
  try {
    takeResources(await api.updateMachineResources({ overrides: null }), true);
  } catch (e) {
    store.notify(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    resBusy.value = false;
  }
}

async function saveResources(): Promise<void> {
  if (!resDraft.value || !resources.value) return;
  takeResources(await api.updateMachineResources(resourcesUpdate(resDraft.value, resources.value.profile)), true);
}

const signOutOpen = ref(false);
const signOutError = ref<string | null>(null);

// signOut() ends the Supabase session and, through apply(null), drops the local
// api's token; the router's watcher on `auth.user` performs the navigation to
// /login. It only rejects on an unexpected fault (the sign-out's own network
// failure is swallowed by supabase-js), and then the modal stays open with the error.
const { run: confirmSignOut, busy: signOutBusy } = useAsyncAction(
  async () => {
    signOutError.value = null;
    await auth.signOut();
    signOutOpen.value = false;
  },
  { onError: (e) => (signOutError.value = t('settings.account.signOutError', { error: errorText(e) })) },
);

// ── RAIL FURNITURE ──────────────────────────────────────────────────────────
const scopeHint = computed(() => {
  if (section.value.scope === 'project') {
    return projectName.value ? t('settings.rail.projectScope', { name: projectName.value }) : t('settings.rail.noProject');
  }
  if (section.value.scope === 'workspace') {
    return workspaceName.value
      ? t('settings.rail.workspaceScope', { name: workspaceName.value })
      : t('settings.rail.noWorkspace');
  }
  return t('settings.rail.appScope');
});

// Counts the rail can state without lying. Env is the file as LOADED, so it stays
// absent until the section has been opened — a zero there would read as «no
// variables» rather than «not read yet».
const badges = computed<Record<string, number | undefined>>(() => ({
  'workspace-members': members.value.length || undefined,
  'project-env': envRows.value.length || undefined,
}));
</script>

<style scoped lang="scss">
.set {
  display: flex;
  gap: var(--k-sp-3);
  height: 100%; // the work area (MainLayout .shell__workarea), which the terminal panel shares
  min-height: 0;
  padding: var(--k-sp-4);
  background: var(--k-canvas);
  overflow: hidden;
}

// ── RAIL ────────────────────────────────────────────────────────────────────
.set__rail {
  flex: none;
  // 280 rather than the 264 the sidebar uses: three Ukrainian scope words need
  // it, even on a dense strip, and a switcher that clips its last segment hides
  // a whole scope.
  width: 280px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

.set__rail-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.set__hint {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.45;
  color: var(--k-faint);
}

.set__cats {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--k-sp-2);
}

// The group caption. Same eyebrow vocabulary as the blank state's — 10px with wide
// tracking — indented to the rows' own padding so it reads as their heading and not as
// a row of its own; the top margin is what separates the group from the ungrouped rows
// above it. No `text-transform`: the copy is authored in the case it should render in,
// the way «КЕРМАНИЧ» is, and «ШІ-команда» uppercased loses the hyphenated abbreviation.
.set__cat-cap {
  margin: var(--k-sp-3) 0 2px;
  padding: 0 10px;
  font-size: 10px;
  letter-spacing: 0.22em;
  color: var(--k-faint);

  &:first-child {
    margin-top: 0;
  }
}

// Two lines per row: the category and what is inside it. The sub-line is what
// makes the rail navigable without opening every pane — «Git Налаштування» alone
// does not say whether the commit conventions or the token are in there.
.set__cat {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-2) 10px;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--k-r);
  cursor: pointer;
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-surface2) 60%, transparent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.set__cat--on {
  background: var(--k-surface2);
}

.set__cat-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.set__cat-label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  .set__cat--on & {
    font-weight: var(--k-fw-semibold);
    color: var(--k-text);
  }

  .set__cat--danger & {
    color: var(--k-accent);
  }
}

.set__cat-sub {
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// ── PANE ────────────────────────────────────────────────────────────────────
.set__pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

.set__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: var(--k-sp-3);
  padding: var(--k-sp-4) var(--k-sp-6) var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.set__head-text {
  flex: 1;
  min-width: 0;
}

.set__title {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-lg);
  font-weight: var(--k-fw-semibold);
  letter-spacing: -0.01em;
  color: var(--k-text);
}

.set__blurb {
  margin: 4px 0 0;
  font-size: var(--k-fs-base);
  line-height: 1.5;
  color: var(--k-faint);
}

.set__saved {
  flex: none;
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
  background: color-mix(in srgb, var(--k-surface2) 55%, transparent);
  border-radius: var(--k-r-pill);
  padding: 4px 11px;
  white-space: nowrap;
}

// Unsaved work is a WARNING, not an error: nothing is broken, something is
// pending. Same colour the agent board uses for «waiting on you».
.set__saved--dirty {
  color: var(--k-warning);
}

.set__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--k-sp-6);
}

// One measure for every form on this screen. Wider for the two sections that are
// tables (env, members) — a key/value grid squeezed into a reading measure wraps
// its values.
.set__form {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-5);
  max-width: 620px;
}

.set__form--wide {
  max-width: 860px;
}

.set__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

// Matches KField's own label, so a hand-built group and a kit control read as one
// column of fields.
.set__label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  color: var(--k-text);
}

// «лише на цій машині» beside a label: a setting the local api keeps, never synced.
.set__local {
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.set__note {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-faint);
}

.set__link {
  color: var(--k-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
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

.set__error {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-accent);
}

// The model download's progress (Голос → «Локальне розпізнавання»). Determinate: the kit's
// KProgressBar is the indeterminate «something is running» sweep.
.set__progress {
  height: 4px;
  border-radius: 2px;
  background: var(--k-line);
  overflow: hidden;
}

.set__progress-fill {
  display: block;
  height: 100%;
  background: var(--k-accent);
  transform-origin: left center;
  transition: transform 300ms linear;
}

@media (prefers-reduced-motion: reduce) {
  .set__progress-fill {
    transition: none;
  }
}

.set__rule {
  height: var(--k-rule-thin);
  background: var(--k-line);
}

.set__row {
  display: flex;
  align-items: flex-end;
  gap: var(--k-sp-2);
}

// A tag beside a button (Загальне → Версія): centred, not bottom-aligned like field rows.
.set__row--center {
  align-items: center;
}

.set__grow {
  flex: 1;
  min-width: 0;
}

// A locked KColorPicker: it has no `disabled` prop, and this greys it out and
// takes its clicks the same way a disabled KField reads (hence the matching
// opacity).
.set__locked {
  opacity: 0.45;
  pointer-events: none;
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

// ── TABLES (members, keymap) ────────────────────────────────────────────────
.set__table {
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  overflow: hidden;
}

.set__member,
.set__keyrow {
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
  padding: 10px var(--k-sp-3);

  & + & {
    border-top: var(--k-rule-thin) solid var(--k-line);
  }
}

// The role picker sits where the «власник/учасник» tag used to — kept narrow so the
// member name keeps the row's stretch, not the control.
.set__role {
  flex: none;
  width: 140px;
}

.set__avatar {
  flex: none;
  width: 22px;
  height: 22px;
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-sm);
  object-fit: cover;
}

.set__avatar--lg {
  width: 34px;
  height: 34px;
}

.set__avatar--blank {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  background: var(--k-surface);
}

.set__member-name {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.set__keyrow-act {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-base);
  color: var(--k-text);
}

.set__keyrow-where {
  flex: none;
  width: 150px;
  text-align: right;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.set__empty {
  padding: var(--k-sp-3);
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
}

// ── ACCOUNT ─────────────────────────────────────────────────────────────────
.set__account {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.set__account-name {
  font-size: var(--k-fs-md);
  color: var(--k-text);
}

.set__plan {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--k-sp-2) var(--k-sp-3);
  padding: var(--k-sp-2) 0;
}

.set__plan-prov {
  font-size: var(--k-fs-base);
  color: var(--k-text);
}

.set__plan-win {
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

// ── SEGMENTED (theme) ───────────────────────────────────────────────────────
.set__seg {
  display: flex;
  gap: 2px;
  width: max-content;
  padding: 3px;
  background: var(--k-surface);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
}

.set__seg-btn {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-muted);
  background: transparent;
  border: 0;
  border-radius: var(--k-r-sm);
  padding: 6px 14px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.set__seg-btn--on {
  color: var(--k-text);
  background: var(--k-surface2);
  font-weight: var(--k-fw-semibold);
}

// ── ASSISTANT CHARACTER PICKER ──────────────────────────────────────────────
.set__mascots {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-2);
}

.set__mascot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 104px;
  padding: 10px 6px 8px;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  background: var(--k-surface);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;

  &:hover {
    color: var(--k-text);
    border-color: var(--k-line-strong);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.set__mascot--on {
  color: var(--k-text);
  font-weight: var(--k-fw-medium);
  border-color: var(--k-accent);
  box-shadow: var(--k-glow-focus);
}

.set__mascot-art {
  display: block;
  width: 44px;
  height: 44px;
}

.set__mascot-name {
  text-align: center;
  line-height: 1.2;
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

.set__seg-btn:disabled {
  cursor: default;
  opacity: 0.6;
}

// ── DANGER ROWS ─────────────────────────────────────────────────────────────
.set__danger {
  display: flex;
  align-items: center;
  gap: var(--k-sp-4);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
  padding: var(--k-sp-3) var(--k-sp-4);
}

.set__danger-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.set__danger-title {
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-text);
}

// The accent frame is the warning. A filled accent button here would compete with
// the save bar's primary, which is the one action on this screen that is safe.
.set__danger-btn {
  flex: none;
  color: var(--k-accent);
  border: var(--k-rule-thin) solid color-mix(in srgb, var(--k-accent) 45%, transparent);
}

// ── SAVE BAR ────────────────────────────────────────────────────────────────
.set__bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
  padding: 10px var(--k-sp-6);
  background: var(--k-surface);
  border-top: var(--k-rule-strong) solid var(--k-line-strong);
}

.set__bar-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--k-r-pill);
  background: var(--k-warning);
}

.set__bar-text {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-base);
  color: var(--k-text);
}

// ── BLANK STATE ─────────────────────────────────────────────────────────────
.set__blank {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--k-sp-3);
  height: 100%;
  color: var(--k-faint);
  font-size: var(--k-fs-base);
}

.set__blank-eyebrow {
  font-size: 10px;
  letter-spacing: 0.22em;
  color: var(--k-faint);
}

.set__modal {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
}
</style>
