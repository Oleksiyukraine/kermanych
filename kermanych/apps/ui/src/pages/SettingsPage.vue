<template>
  <!-- The section is addressed by the URL (`/settings/<key>`), so a deep link, the browser's Back
       button and the header gear all arrive at the same pane with no state of their own. -->
  <SettingsFrame
    scope="app"
    :section="section.key"
    :rail-title="t('common.nav.settingsApp')"
    :hints="[t('settings.rail.appScope'), t('settings.rail.elsewhere')]"
    :stateful="section.key === 'app-resources'"
    :dirty="resDirty.length"
    :saving="saving"
    :error="paneError"
    @update:section="goSection"
    @save="onSave"
    @discard="discard"
  >
    <!-- ── APP · ЗАГАЛЬНЕ ───────────────────────────────────────────────── -->
    <div v-if="section.key === 'app-general'" class="set__form">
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
          <!-- docs/specs/2026-12-31-update-check-and-errors.md: the desktop app only. -->
          <AppUpdateAction v-if="appUpdate.desktop" :state="appUpdate.state" />
          <KBtn variant="ghost" @click="appUpdate.openAllNotes()">{{ t('settings.appGeneral.whatsNew') }}</KBtn>
          <KBtn variant="ghost" @click="feedback.show()">{{ t('feedback.open') }}</KBtn>
          <!-- docs/specs/2026-12-31-app-log-diagnostics.md: the desktop app only. -->
          <KBtn v-if="hasLogs" variant="ghost" :loading="openLogs.busy.value" @click="openLogs.run()">{{ t('settings.appGeneral.openLogs') }}</KBtn>
        </div>
        <AppUpdateStatus v-if="appUpdate.desktop" class="set__note" :state="appUpdate.state" />
      </div>
      <!-- docs/specs/2026-12-31-registry-backups.md: the desktop app only, and not over a
           temporary database (`null`). -->
      <div v-if="hasBackups && backups !== null" class="set__group">
        <span class="set__label">{{ t('settings.appGeneral.backups') }}</span>
        <div class="set__row set__row--center">
          <KSkeleton v-if="backupsPhase === 'skeleton'" variant="line" width="220px" />
          <span v-else-if="backupsError" class="set__note" role="alert">{{ backupsError }}</span>
          <span v-else-if="backupsPhase === 'ready'" class="set__note">
            {{ backups?.lastAt ? t('settings.appGeneral.backupsLast', { at: formatFiring(backups.lastAt, machineTimeZone(), locale) }) : t('settings.appGeneral.backupsNone') }}
          </span>
          <KBtn variant="ghost" :loading="openBackups.busy.value" @click="openBackups.run()">{{ t('settings.appGeneral.backupsOpen') }}</KBtn>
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
      <!-- What the sidebar's marks mean (docs/specs/2026-12-29-awaiting-reply.md): in every build. -->
      <div class="set__group">
        <span class="set__label">{{ t('settings.notifications.legend') }}</span>
        <KAttentionLegend />
        <p class="set__note">{{ t('settings.notifications.legendNote') }}</p>
      </div>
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
  </SettingsFrame>
</template>

<script setup lang="ts">
// The app's own settings, what the header gear opens: the theme, the keys the app listens to, the
// account, this machine. A project's and a workspace's settings are NOT here — they open in a modal
// from the row's sidebar menu (components/settings/SettingsDialog.vue,
// docs/specs/2026-12-27-settings-scopes-modal.md), so nobody has to work out which of the three a
// screen is about.
//
// It is a ROUTE and not a third modal: these settings belong to no row on screen, they are read as
// often as they are written, and links into a section («Пульт» in the footer, the account tile)
// need an address and a Back button.
// WHAT IS DELIBERATELY ABSENT. Everything drawn here is backed by a real read and
// a real write. Provider API keys, spend caps, a context-warning threshold, harness
// paths and remappable keys have no storage, no endpoint and no column anywhere in
// this repo — see lib/settings.ts. A panel for them would be a control that silently
// forgets. (The parallel-agent limit is real now: «Ресурси машини», `/machine/resources`.)
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../lib/confirm';
import { localizeError } from '../lib/i18n-coded';
import { IS_MAC, ROW_SHORTCUTS, shortcutLabel } from '../lib/row-menu';
import type { AdviceSettings, AgentLanguage, LimitPauseSettings, MachineResources, NativeSettings, QuestionnaireSettings, RestartResumeSettings } from '@kermanych/core';
import {
  AGENT_LANGUAGES,
  AGENT_LANGUAGE_LABELS,
  DEFAULT_SKILL_IMPROVEMENT_LEVEL,
  SKILL_IMPROVEMENT_LEVELS,
  VOICE_IDS,
  isAgentProvider,
  isSkillImprovementLevel,
} from '@kermanych/core';
import type { KTheme } from '@kermanych/tokens';
import { useOrchestrator } from 'stores/orchestrator';
import { useAuth } from 'stores/auth';
import { useSettingsDialog } from 'stores/settings-dialog';
import { api, type VoiceKeyStatus } from '../lib/api';
import { theme, setTheme } from '../lib/theme';
import { percent, planWindow, renderWindow } from '../lib/format';
import { until, renderTime } from '../lib/time';
import { useNow } from '../composables/useNow';
import { useSubscriptionUsage } from '../composables/useSubscriptionUsage';
import { hardwareLine, useResourcesConsent } from '../composables/useResourcesConsent';
import { errorText, useAsyncAction } from '../composables/useAsyncAction';
import { useOptimisticValue } from '../composables/useOptimisticValue';
import { useLoadPhase } from '../composables/useLoadPhase';
import { dockBadgeOn, dockBounceOn } from '../lib/dock';
import { setTelemetryEnabled, telemetryOn } from '../lib/telemetry';
import { ASSISTANT_MASCOTS, assistantGestureOn, assistantMascot } from 'stores/assistant-overlay';
import AssistantMascot from 'components/assistant/AssistantMascot.vue';
import { voiceGatePick, voicePick } from '../lib/voice';
import { VOICE_GATE_LEVELS, type VoiceGateLevel } from '../lib/voice-gate';
import { locale } from '../lib/locale';
import { formatFiring, machineTimeZone } from '../lib/schedules';
import { sttModelMegabytes, useSttModel } from 'stores/stt-model';
import {
  changedFields,
  parseLimitCount,
  parseOptionalLimit,
  resourcesDraft,
  resourcesUpdate,
  settingsSection,
  type ResourcesDraft,
} from '../lib/settings';
import KField from 'components/kit/KField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KBtn from 'components/kit/KBtn.vue';
import KAttentionLegend from 'components/kit/KAttentionLegend.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KModal from 'components/kit/KModal.vue';
import KTag from 'components/kit/KTag.vue';
import KLangToggle from 'components/kit/KLangToggle.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import SettingsFrame from 'components/settings/SettingsFrame.vue';
import SteGuide from 'components/settings/SteGuide.vue';
import RemoteSection from 'components/settings/RemoteSection.vue';
import GitAccountsSection from 'components/settings/GitAccountsSection.vue';
import ScreenCaptureSection from 'components/settings/ScreenCaptureSection.vue';
import AppUpdateAction from 'components/AppUpdateAction.vue';
import AppUpdateStatus from 'components/AppUpdateStatus.vue';
import { APP_VERSION, useAppUpdate } from 'stores/app-update';
import { useFeedback } from 'stores/feedback';

const store = useOrchestrator();
const { t, te } = useI18n();
const auth = useAuth();
const appUpdate = useAppUpdate();
const feedback = useFeedback();
const hasLogs = !!window.kermanych?.logs;
const openLogs = useAsyncAction(async () => window.kermanych?.logs?.open());
const hasBackups = !!window.kermanych?.backups;
const openBackups = useAsyncAction(async () => window.kermanych?.backups?.open());
const dialog = useSettingsDialog();
const route = useRoute();
const router = useRouter();

const section = computed(() => settingsSection('app', route.params.section));

const paneError = ref<string | null>(null);

function goSection(key: string): void {
  paneError.value = null;
  if (key !== section.value.key) void router.push({ name: 'settings', params: { section: key } });
}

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
      ['settings', 'settings'],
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
  { act: 'settings.keymap.acts.saveSettings', keys: '⌘S', where: 'settings.keymap.where.settings' },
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

// ── DATA COPIES ─────────────────────────────────────────────────────────────
// Read on every entry to «Загальне»: a copy may have been made since. `undefined` until main
// answers, `null` over a temporary database.
const backups = ref<KermanychBackupsState | null | undefined>(undefined);
const backupsError = ref('');
const backupsPhase = useLoadPhase(() => backups.value === undefined && !backupsError.value);
watch(
  () => section.value.key,
  async (key) => {
    const read = window.kermanych?.backups?.state;
    if (key !== 'app-general' || !read) return;
    backupsError.value = '';
    try {
      backups.value = await read();
    } catch (e) {
      backupsError.value = errorText(e);
    }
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

// ── SAVE ────────────────────────────────────────────────────────────────────
// Every other app control applies on click and queues nothing; «Ресурси машини» is the one pane
// with a draft, because its values only make sense saved together with the switch.
function discard(): void {
  paneError.value = null;
  if (resBase.value) resDraft.value = { ...resBase.value };
}

// One guard for the button and ⌘S: a second press while the write runs does nothing.
const { run: save, busy: saving } = useAsyncAction(
  async () => {
    paneError.value = null;
    await saveResources();
    store.notify(t('settings.save.saved'));
  },
  { onError: (e) => (paneError.value = errorText(e)) },
);

// ⌘S in a project's or workspace's modal over this screen saves the modal, not what is under it.
function onSave(): void {
  if (!dialog.target) void save();
}

// Switching sections keeps the draft — it is the same page — so this only fires on the way OUT
// of the settings, where the draft really is lost. A native confirm rather than a KModal: the
// router wants a synchronous verdict, and a promise-based dialog here would mean parking the
// navigation in state.
onBeforeRouteLeave(() => {
  if (resDirty.value.length === 0) return true;
  return window.confirm(t('settings.save.unsavedConfirm'));
});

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
</script>

<style scoped lang="scss" src="../components/settings/settings-form.scss"></style>
<style scoped lang="scss">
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

.set__avatar--lg {
  width: 34px;
  height: 34px;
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

</style>
