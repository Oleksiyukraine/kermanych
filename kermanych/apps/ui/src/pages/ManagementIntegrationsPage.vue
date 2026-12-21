<template>
  <section class="int">
    <p class="int__lead">
      {{ t('management.integrations.lead') }}
      <span class="int__lead-workspace mono">{{ workspaceName }}</span>
    </p>

    <div class="int__grid">
      <article
        v-for="brand in BRANDS"
        :key="brand.id"
        class="int__tile"
        :style="{ '--brand': brand.color }"
      >
        <span class="int__mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">
            <path :d="brand.path" fill="currentColor" />
          </svg>
        </span>
        <h3 class="int__name">{{ brand.name }}</h3>
        <p class="int__blurb">{{ t(brand.blurb) }}</p>

        <!-- Each tile is live: its own state line and its own connect/settings modals. -->
        <div class="int__foot">
          <!-- Not probed for THIS workspace yet: «не підключено» and a Connect button would be
               claims about a workspace nobody has asked about. -->
          <template v-if="!tileState[brand.id]">
            <KSkeleton v-if="tilePhase[brand.id].value === 'skeleton'" variant="line" width="140px" />
          </template>
          <template v-else>
          <!-- One line whatever the name's length: it truncates, and the tip carries it whole. -->
          <span class="int__state mono" v-tip="tileState[brand.id]!.on ? tileState[brand.id]!.label : ''">
            <i class="int__state-dot" :class="{ 'int__state-dot--on': tileState[brand.id]!.on }" aria-hidden="true"></i>
            <span class="int__state-text">{{ tileState[brand.id]!.label }}</span>
          </span>
          <template v-if="brand.id === 'jira'">
            <template v-if="jira.integrations.length">
              <button class="int__cta" type="button" @click="openSettings">{{ t('jira.connect.configure') }}</button>
              <button
                v-if="canConnect && jira.integrations.length < 10"
                class="int__cta"
                type="button"
                @click="openConnect"
              >{{ t('jira.connect.addBoard') }}</button>
            </template>
            <button
              v-else
              v-tip="canConnect ? '' : t('jira.connect.ownerOnly')"
              class="int__cta"
              type="button"
              :disabled="!canConnect"
              @click="openConnect"
            >{{ t('management.integrations.connect') }}</button>
          </template>
          <template v-else-if="brand.id === 'linear'">
            <button
              v-if="linear.integration"
              class="int__cta"
              type="button"
              @click="openLinearSettings"
            >{{ t('linear.connect.configure') }}</button>
            <button
              v-else
              v-tip="canConnect ? '' : t('linear.connect.ownerOnly')"
              class="int__cta"
              type="button"
              :disabled="!canConnect"
              @click="openLinearConnect"
            >{{ t('management.integrations.connect') }}</button>
          </template>
          <template v-else-if="brand.id === 'plane'">
            <template v-if="plane.integrations.length">
              <button class="int__cta" type="button" @click="openPlaneSettings">{{ t('plane.connect.configure') }}</button>
              <button
                v-if="canConnect && plane.integrations.length < 10"
                class="int__cta"
                type="button"
                @click="openPlaneConnect"
              >{{ t('plane.connect.addProject') }}</button>
            </template>
            <button
              v-else
              v-tip="canConnect ? '' : t('plane.connect.ownerOnly')"
              class="int__cta"
              type="button"
              :disabled="!canConnect"
              @click="openPlaneConnect"
            >{{ t('management.integrations.connect') }}</button>
          </template>
          <template v-else-if="brand.id === 'slack'">
            <button
              v-if="slackIntegration"
              class="int__cta"
              type="button"
              @click="openSlackSettings"
            >{{ t('slack.connect.configure') }}</button>
            <button
              v-else
              v-tip="canConnect ? '' : t('slack.connect.ownerOnly')"
              class="int__cta"
              type="button"
              :disabled="!canConnect"
              @click="openSlackConnect"
            >{{ t('management.integrations.connect') }}</button>
          </template>
          </template>
        </div>
      </article>
    </div>

    <!-- CONNECT — the owner's three steps: site → personal token → board. -->
    <KModal v-model="connectOpen" :title="t('jira.connect.title')" width="520px" :persistent="busy">
      <div class="int__flow">
        <template v-if="connectStep === 'site'">
          <KField
            v-model="siteInput"
            :label="t('jira.connect.siteLabel')"
            placeholder="team.atlassian.net"
            @keydown.enter="siteNext"
          />
          <p class="int__hint">{{ t('jira.connect.siteHint') }}</p>
        </template>

        <template v-else-if="connectStep === 'token'">
          <KField v-model="emailInput" :label="t('jira.connect.emailLabel')" placeholder="you@company.com" />
          <KField v-model="tokenInput" :label="t('jira.connect.tokenLabel')" type="password" placeholder="ATATT…" />
          <p class="int__hint">
            {{ t('jira.connect.tokenHintBefore') }}
            <a class="int__link" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener noreferrer">id.atlassian.com → API tokens</a>.
            {{ t('jira.connect.tokenHintAfter') }}
          </p>
        </template>

        <template v-else>
          <KSelect
            v-model="boardPick"
            :label="t('jira.connect.boardLabel')"
            :options="boardOptions"
            :placeholder="t('jira.connect.boardPlaceholder')"
            searchable
          />
          <p class="int__hint">{{ t('jira.connect.boardHint') }}</p>
        </template>

        <p v-if="flowError" class="int__error mono">{{ flowError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="busy" @click="connectOpen = false">{{ t('jira.connect.cancel') }}</KBtn>
        <KBtn v-if="connectStep === 'site'" variant="primary" :loading="busy" :disabled="!siteInput.trim()" @click="siteNext">{{ t('jira.connect.next') }}</KBtn>
        <KBtn v-else-if="connectStep === 'token'" variant="primary" :loading="busy" :disabled="!emailInput.trim() || !tokenInput.trim()" @click="tokenNext">
          {{ busy ? t('jira.connect.checking') : t('jira.connect.next') }}
        </KBtn>
        <KBtn v-else variant="primary" :loading="busy" :disabled="!boardPick" @click="connectFinish">
          {{ busy ? t('jira.connect.connecting') : t('management.integrations.connect') }}
        </KBtn>
      </template>
    </KModal>

    <!-- SETTINGS — the connected tile's card: facts, the member's own token, owner actions. -->
    <KModal v-model="settingsOpen" title="Jira" width="520px">
      <div v-if="settingsBoard" class="int__flow">
        <!-- With several boards the card opens on a picker: whose facts, token and disconnect
             the rest of the modal is about. -->
        <KSelect
          v-if="jira.integrations.length > 1"
          v-model="settingsBoardId"
          :label="t('jira.connect.boardLabel')"
          :options="settingsBoardOptions"
        />
        <dl class="int__facts">
          <div><dt>{{ t('jira.connect.siteFact') }}</dt><dd class="mono">{{ settingsBoard.siteUrl }}</dd></div>
          <div><dt>{{ t('jira.connect.boardLabel') }}</dt><dd>{{ settingsBoard.boardName }}</dd></div>
          <div><dt>{{ t('jira.connect.projectFact') }}</dt><dd class="mono">{{ settingsBoard.projectKey }}</dd></div>
        </dl>

        <div class="int__token">
          <!-- The token status is a second read per board: until it answers, «немає токена»
               and its token form would be a false state. -->
          <KSkeleton v-if="!settingsTokenKnown" variant="lines" :rows="2" />
          <template v-else>
          <p class="int__token-state">
            <template v-if="settingsTokenPresent">
              {{ t('jira.connect.tokenOnMachine') }} <span class="mono">{{ settingsTokenEmail }}</span>
            </template>
            <template v-else>
              {{ t('jira.connect.noToken') }}
            </template>
          </p>
          <template v-if="tokenEditing || !settingsTokenPresent">
            <KField v-model="emailInput" :label="t('jira.connect.emailLabel')" placeholder="you@company.com" />
            <KField v-model="tokenInput" :label="t('jira.connect.tokenLabel')" type="password" placeholder="ATATT…" />
            <p class="int__hint">
              <a class="int__link" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener noreferrer">id.atlassian.com → API tokens</a>
            </p>
            <div class="int__row">
              <KBtn variant="secondary" :loading="busy" :disabled="!emailInput.trim() || !tokenInput.trim()" @click="saveToken">
                {{ busy ? t('jira.connect.checking') : t('jira.connect.saveToken') }}
              </KBtn>
              <KBtn v-if="tokenEditing" variant="ghost" @click="tokenEditing = false">{{ t('jira.connect.cancel') }}</KBtn>
            </div>
          </template>
          <div v-else class="int__row">
            <KBtn variant="ghost" @click="startTokenEdit">{{ t('jira.connect.replaceToken') }}</KBtn>
            <KBtn variant="ghost" :loading="removingToken" @click="removeToken">{{ t('jira.connect.removeToken') }}</KBtn>
          </div>
          </template>
        </div>

        <p v-if="flowError" class="int__error mono">{{ flowError }}</p>

        <div v-if="isOwner" class="int__danger">
          <KBtn v-if="jira.integrations.length < 10" variant="ghost" @click="addBoardFromSettings">{{ t('jira.connect.addBoard') }}</KBtn>
          <KBtn variant="ghost" :loading="disconnecting" @click="disconnect">{{ t('jira.connect.disconnect') }}</KBtn>
        </div>
      </div>
      <template #controls>
        <KBtn variant="primary" @click="settingsOpen = false">{{ t('jira.connect.done') }}</KBtn>
      </template>
    </KModal>

    <!-- LINEAR CONNECT — the owner's two steps: personal API key → team. -->
    <KModal v-model="linearConnectOpen" :title="t('linear.connect.title')" width="520px" :persistent="linearBusy">
      <div class="int__flow">
        <template v-if="linearConnectStep === 'token'">
          <KField v-model="linearApiKeyInput" :label="t('linear.connect.tokenLabel')" type="password" placeholder="lin_api_…" @keydown.enter="linearTokenNext" />
          <p class="int__hint">
            {{ t('linear.connect.tokenHintBefore') }}
            <a class="int__link" href="https://linear.app/settings/api" target="_blank" rel="noopener noreferrer">linear.app → Settings → API</a>.
            {{ t('linear.connect.tokenHintAfter') }}
          </p>
        </template>

        <template v-else>
          <KSelect
            v-model="linearTeamPick"
            :label="t('linear.connect.teamLabel')"
            :options="linearTeamOptions"
            :placeholder="t('linear.connect.teamPlaceholder')"
            searchable
          />
          <p class="int__hint">{{ t('linear.connect.teamHint') }}</p>
        </template>

        <p v-if="linearFlowError" class="int__error mono">{{ linearFlowError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="linearBusy" @click="linearConnectOpen = false">{{ t('linear.connect.cancel') }}</KBtn>
        <KBtn v-if="linearConnectStep === 'token'" variant="primary" :loading="linearBusy" :disabled="!linearApiKeyInput.trim()" @click="linearTokenNext">
          {{ linearBusy ? t('linear.connect.checking') : t('linear.connect.next') }}
        </KBtn>
        <KBtn v-else variant="primary" :loading="linearBusy" :disabled="!linearTeamPick" @click="linearConnectFinish">
          {{ linearBusy ? t('linear.connect.connecting') : t('management.integrations.connect') }}
        </KBtn>
      </template>
    </KModal>

    <!-- LINEAR SETTINGS — facts, the member's own API key, owner actions. -->
    <KModal v-model="linearSettingsOpen" title="Linear" width="520px">
      <div v-if="linear.integration" class="int__flow">
        <dl class="int__facts">
          <div><dt>{{ t('linear.connect.orgFact') }}</dt><dd class="mono">{{ linear.integration.orgUrlKey }}</dd></div>
          <div><dt>{{ t('linear.connect.teamLabel') }}</dt><dd>{{ linear.integration.teamName }}</dd></div>
          <div><dt>{{ t('linear.connect.teamFact') }}</dt><dd class="mono">{{ linear.integration.teamKey }}</dd></div>
        </dl>

        <div class="int__token">
          <p class="int__token-state">
            <template v-if="linear.tokenPresent">
              {{ t('linear.connect.tokenOnMachine') }}
            </template>
            <template v-else>
              {{ t('linear.connect.noToken') }}
            </template>
          </p>
          <template v-if="linearTokenEditing || !linear.tokenPresent">
            <KField v-model="linearApiKeyInput" :label="t('linear.connect.tokenLabel')" type="password" placeholder="lin_api_…" />
            <p class="int__hint">
              <a class="int__link" href="https://linear.app/settings/api" target="_blank" rel="noopener noreferrer">linear.app → Settings → API</a>
            </p>
            <div class="int__row">
              <KBtn variant="secondary" :loading="linearBusy" :disabled="!linearApiKeyInput.trim()" @click="saveLinearToken">
                {{ linearBusy ? t('linear.connect.checking') : t('linear.connect.saveToken') }}
              </KBtn>
              <KBtn v-if="linearTokenEditing" variant="ghost" @click="linearTokenEditing = false">{{ t('linear.connect.cancel') }}</KBtn>
            </div>
          </template>
          <div v-else class="int__row">
            <KBtn variant="ghost" @click="startLinearTokenEdit">{{ t('linear.connect.replaceToken') }}</KBtn>
            <KBtn variant="ghost" :loading="removingLinearToken" @click="removeLinearToken">{{ t('linear.connect.removeToken') }}</KBtn>
          </div>
        </div>

        <p v-if="linearFlowError" class="int__error mono">{{ linearFlowError }}</p>

        <div v-if="isOwner" class="int__danger">
          <KBtn variant="ghost" @click="changeLinearTeam">{{ t('linear.connect.changeTeam') }}</KBtn>
          <KBtn variant="ghost" :loading="disconnectingLinear" @click="disconnectLinear">{{ t('linear.connect.disconnect') }}</KBtn>
        </div>
      </div>
      <template #controls>
        <KBtn variant="primary" @click="linearSettingsOpen = false">{{ t('linear.connect.done') }}</KBtn>
      </template>
    </KModal>

    <!-- PLANE CONNECT — the owner's three steps: Plane address + workspace → personal API
         token → project. -->
    <KModal v-model="planeConnectOpen" :title="t('plane.connect.title')" width="520px" :persistent="planeBusy">
      <div class="int__flow">
        <template v-if="planeConnectStep === 'site'">
          <KField
            v-model="planeSiteInput"
            :label="t('plane.connect.siteLabel')"
            placeholder="https://app.plane.so/my-team/"
            @keydown.enter="planeSiteNext"
          />
          <p class="int__hint">{{ t('plane.connect.siteHint') }}</p>
          <KField
            v-model="planeSlugInput"
            :label="t('plane.connect.slugLabel')"
            placeholder="my-team"
            @keydown.enter="planeSiteNext"
          />
          <p class="int__hint">{{ t('plane.connect.slugHint') }}</p>
        </template>

        <template v-else-if="planeConnectStep === 'token'">
          <KField v-model="planeTokenInput" :label="t('plane.connect.tokenLabel')" type="password" placeholder="plane_api_…" @keydown.enter="planeTokenNext" />
          <p class="int__hint">
            {{ t('plane.connect.tokenHintBefore') }}
            <a class="int__link" :href="planeTokenLink" target="_blank" rel="noopener noreferrer">{{ t('plane.connect.tokenPath') }}</a>.
            {{ t('plane.connect.tokenHintAfter') }}
          </p>
        </template>

        <template v-else>
          <KSelect
            v-if="planeProjectOptions.length"
            v-model="planeProjectPick"
            :label="t('plane.connect.projectLabel')"
            :options="planeProjectOptions"
            :placeholder="t('plane.connect.projectPlaceholder')"
            searchable
          />
          <p v-else class="int__token-state">{{ t('plane.connect.noProjects') }}</p>
          <p class="int__hint">{{ t('plane.connect.projectHint') }}</p>
        </template>

        <p v-if="planeFlowError" class="int__error mono">{{ planeFlowError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="planeBusy" @click="planeConnectOpen = false">{{ t('plane.connect.cancel') }}</KBtn>
        <KBtn
          v-if="planeConnectStep === 'site'"
          variant="primary"
          :loading="planeBusy"
          :disabled="!planeSiteInput.trim()"
          @click="planeSiteNext"
        >{{ t('plane.connect.next') }}</KBtn>
        <KBtn v-else-if="planeConnectStep === 'token'" variant="primary" :loading="planeBusy" :disabled="!planeTokenInput.trim()" @click="planeTokenNext">
          {{ planeBusy ? t('plane.connect.checking') : t('plane.connect.next') }}
        </KBtn>
        <KBtn v-else variant="primary" :loading="planeBusy" :disabled="!planeProjectPick" @click="planeConnectFinish">
          {{ planeBusy ? t('plane.connect.connecting') : t('management.integrations.connect') }}
        </KBtn>
      </template>
    </KModal>

    <!-- PLANE SETTINGS — the connected tile's card: facts, the member's own token, owner
         actions. -->
    <KModal v-model="planeSettingsOpen" title="Plane" width="520px">
      <div v-if="planeSettingsRow" class="int__flow">
        <!-- With several projects the card opens on a picker: whose facts, token and
             disconnect the rest of the modal is about. -->
        <KSelect
          v-if="plane.integrations.length > 1"
          v-model="planeSettingsId"
          :label="t('plane.connect.projectLabel')"
          :options="planeSettingsOptions"
        />
        <dl class="int__facts">
          <div><dt>{{ t('plane.connect.siteFact') }}</dt><dd class="mono">{{ planeSettingsRow.siteUrl }}</dd></div>
          <div><dt>{{ t('plane.connect.slugFact') }}</dt><dd class="mono">{{ planeSettingsRow.workspaceSlug }}</dd></div>
          <div><dt>{{ t('plane.connect.projectLabel') }}</dt><dd>{{ planeSettingsRow.projectName }}</dd></div>
          <div><dt>{{ t('plane.connect.identifierFact') }}</dt><dd class="mono">{{ planeSettingsRow.projectIdentifier }}</dd></div>
        </dl>

        <div class="int__token">
          <!-- The token status is a second read per project: until it answers, «немає
               токена» and its token form would be a false state. -->
          <KSkeleton v-if="!planeSettingsTokenKnown" variant="lines" :rows="2" />
          <template v-else>
          <p class="int__token-state">
            <template v-if="planeSettingsTokenPresent">
              {{ t('plane.connect.tokenOnMachine') }} <span class="mono">{{ planeSettingsTokenName }}</span>
            </template>
            <template v-else>
              {{ t('plane.connect.noToken') }}
            </template>
          </p>
          <template v-if="planeTokenEditing || !planeSettingsTokenPresent">
            <KField v-model="planeTokenInput" :label="t('plane.connect.tokenLabel')" type="password" placeholder="plane_api_…" />
            <p class="int__hint">
              {{ t('plane.connect.tokenHintBefore') }}
              <a class="int__link" :href="planeTokenLink" target="_blank" rel="noopener noreferrer">{{ t('plane.connect.tokenPath') }}</a>.
            </p>
            <div class="int__row">
              <KBtn variant="secondary" :loading="planeBusy" :disabled="!planeTokenInput.trim()" @click="savePlaneToken">
                {{ planeBusy ? t('plane.connect.checking') : t('plane.connect.saveToken') }}
              </KBtn>
              <KBtn v-if="planeTokenEditing" variant="ghost" @click="planeTokenEditing = false">{{ t('plane.connect.cancel') }}</KBtn>
            </div>
          </template>
          <div v-else class="int__row">
            <KBtn variant="ghost" @click="startPlaneTokenEdit">{{ t('plane.connect.replaceToken') }}</KBtn>
            <KBtn variant="ghost" :loading="removingPlaneToken" @click="removePlaneToken">{{ t('plane.connect.removeToken') }}</KBtn>
          </div>
          </template>
        </div>

        <p v-if="planeFlowError" class="int__error mono">{{ planeFlowError }}</p>

        <div v-if="isOwner" class="int__danger">
          <KBtn v-if="plane.integrations.length < 10" variant="ghost" @click="addPlaneProjectFromSettings">{{ t('plane.connect.addProject') }}</KBtn>
          <KBtn variant="ghost" :loading="disconnectingPlane" @click="disconnectPlane">{{ t('plane.connect.disconnect') }}</KBtn>
        </div>
      </div>
      <template #controls>
        <KBtn variant="primary" @click="planeSettingsOpen = false">{{ t('plane.connect.done') }}</KBtn>
      </template>
    </KModal>

    <!-- SLACK CONNECT — the owner's two steps: the app and its tokens → the channel. -->
    <KModal v-model="slackConnectOpen" :title="t('slack.connect.title')" width="520px" :persistent="slackBusy">
      <div class="int__flow">
        <template v-if="slackConnectStep === 'app'">
          <ol class="int__hint int__steps">
            <li>
              {{ t('slack.connect.stepCreateBefore') }}
              <a class="int__link" href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a>
              {{ t('slack.connect.stepCreateAfter') }}
            </li>
            <li>{{ t('slack.connect.stepInstall') }}</li>
            <li>{{ t('slack.connect.stepBotToken') }} <span class="mono">xoxb-…</span></li>
            <li>{{ t('slack.connect.stepAppToken') }} <span class="mono">connections:write</span> → <span class="mono">xapp-…</span></li>
          </ol>
          <div class="int__row">
            <KBtn variant="secondary" @click="copySlackManifest">{{ t('slack.connect.copyManifest') }}</KBtn>
          </div>
          <KField v-model="slackBotTokenInput" :label="t('slack.connect.botTokenLabel')" type="password" placeholder="xoxb-…" />
          <KField v-model="slackAppTokenInput" :label="t('slack.connect.appTokenLabel')" type="password" placeholder="xapp-…" @keydown.enter="slackTokenNext" />
          <p class="int__hint">{{ t('slack.connect.tokenHint') }}</p>
        </template>

        <template v-else>
          <!-- The bot's channels are read when this step opens: «Бота ще не додано в жоден
               канал» must wait for that answer. -->
          <template v-if="slackChannelsPhase !== 'ready'">
            <KSkeleton v-if="slackChannelsPhase === 'skeleton'" variant="line" width="100%" height="32px" />
          </template>
          <KSelect
            v-else-if="slackChannelOptions.length"
            v-model="slackChannelPick"
            :label="t('slack.connect.channelLabel')"
            :options="slackChannelOptions"
            :placeholder="t('slack.connect.channelPlaceholder')"
            searchable
          />
          <p v-else class="int__token-state">{{ t('slack.connect.noChannels') }}</p>
          <p class="int__hint">
            {{ t('slack.connect.inviteBefore') }} <span class="mono">/invite @Kermanych</span>{{ t('slack.connect.inviteAfter') }}
          </p>
          <div class="int__row">
            <KBtn variant="ghost" :loading="slackLoadingChannels" @click="refreshSlackChannels">{{ t('slack.connect.refresh') }}</KBtn>
          </div>
          <p v-if="slackChannelOptions.length" class="int__hint">{{ t('slack.connect.channelHint') }}</p>
        </template>

        <p v-if="slackFlowError" class="int__error mono">{{ slackFlowError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="slackBusy" @click="slackConnectOpen = false">{{ t('slack.connect.cancel') }}</KBtn>
        <KBtn v-if="slackConnectStep === 'channel'" variant="ghost" :disabled="slackBusy" @click="slackConnectStep = 'app'">{{ t('slack.connect.otherTokens') }}</KBtn>
        <KBtn
          v-if="slackConnectStep === 'app'"
          variant="primary"
          :loading="slackBusy"
          :disabled="!slackBotTokenInput.trim() || !slackAppTokenInput.trim()"
          @click="slackTokenNext"
        >
          {{ slackBusy ? t('slack.connect.checking') : t('slack.connect.next') }}
        </KBtn>
        <KBtn v-else variant="primary" :loading="slackBusy" :disabled="!slackChannelPick" @click="slackConnectFinish">
          {{ slackBusy ? t('slack.connect.connecting') : t('management.integrations.connect') }}
        </KBtn>
      </template>
    </KModal>

    <!-- SLACK SETTINGS — facts, this machine's tokens and whether the bot is up here, owner actions. -->
    <KModal v-model="slackSettingsOpen" title="Slack" width="520px">
      <div v-if="slackIntegration" class="int__flow">
        <dl class="int__facts">
          <div><dt>{{ t('slack.connect.teamFact') }}</dt><dd>{{ slackIntegration.teamName }}</dd></div>
          <div><dt>{{ t('slack.connect.channelLabel') }}</dt><dd class="mono">#{{ slackIntegration.channelName }}</dd></div>
        </dl>

        <div class="int__token">
          <p class="int__token-state">
            <template v-if="slackTokenPresent">
              {{ t('slack.connect.tokenOnMachine') }}
              <span class="int__state mono">
                <!-- Listening is live machine state, re-read each time the card opens: the
                     last probe's answer may be stale, so the dot waits for the fresh one. -->
                <KSkeleton v-if="!slackListeningKnown" variant="line" width="96px" />
                <template v-else>
                <i class="int__state-dot" :class="{ 'int__state-dot--on': slackListening }" aria-hidden="true"></i>
                {{ slackListening ? t('slack.connect.listening') : t('slack.connect.notListening') }}
                </template>
              </span>
            </template>
            <template v-else>
              {{ t('slack.connect.noToken') }}
            </template>
          </p>
          <template v-if="slackTokenEditing || !slackTokenPresent">
            <KField v-model="slackBotTokenInput" :label="t('slack.connect.botTokenLabel')" type="password" placeholder="xoxb-…" />
            <KField v-model="slackAppTokenInput" :label="t('slack.connect.appTokenLabel')" type="password" placeholder="xapp-…" />
            <p class="int__hint">
              {{ t('slack.connect.tokenWhere') }}
              <a class="int__link" href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a>
            </p>
            <div class="int__row">
              <KBtn
                variant="secondary"
                :loading="slackBusy"
                :disabled="!slackBotTokenInput.trim() || !slackAppTokenInput.trim()"
                @click="saveSlackToken"
              >
                {{ slackBusy ? t('slack.connect.checking') : t('slack.connect.saveToken') }}
              </KBtn>
              <KBtn v-if="slackTokenEditing" variant="ghost" @click="slackTokenEditing = false">{{ t('slack.connect.cancel') }}</KBtn>
            </div>
          </template>
          <div v-else class="int__row">
            <KBtn variant="ghost" @click="startSlackTokenEdit">{{ t('slack.connect.replaceToken') }}</KBtn>
            <KBtn variant="ghost" :loading="removingSlackToken" @click="removeSlackToken">{{ t('slack.connect.removeToken') }}</KBtn>
          </div>
        </div>

        <p v-if="slackFlowError" class="int__error mono">{{ slackFlowError }}</p>

        <div v-if="isOwner" class="int__danger">
          <KBtn variant="ghost" @click="changeSlackChannel">{{ t('slack.connect.changeChannel') }}</KBtn>
          <KBtn variant="ghost" :loading="disconnectingSlack" @click="disconnectSlack">{{ t('slack.connect.disconnect') }}</KBtn>
        </div>
      </div>
      <template #controls>
        <KBtn variant="primary" @click="slackSettingsOpen = false">{{ t('slack.connect.done') }}</KBtn>
      </template>
    </KModal>
  </section>
</template>

<script setup lang="ts">
// Integrations — Jira, Linear, Plane and Slack are all LIVE tiles: the workspace-level
// connection (owner) and this member's personal tokens (everyone) both live here, one
// independent set of controls each so a workspace may connect all of them.
//
// It takes the same props every section gets from ManagementPage, so the workspace it
// connects is already named for it.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../lib/confirm';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';
import KModal from 'components/kit/KModal.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import { useAsyncAction, errorText } from '../composables/useAsyncAction';
import { useLoadPhase } from '../composables/useLoadPhase';
import type { SlackIntegration } from '@kermanych/cloud';
import { getSlackIntegration } from '@kermanych/cloud';
import {
  api,
  type JiraBoardOption,
  type LinearTeamOption,
  type PlaneProjectOption,
  type SlackChannelOption,
} from '../lib/api';
import { parsePlaneAddress, planeTokenUrl } from '../lib/plane-view';
import { IS_PREVIEW } from '../lib/preview';
import { track } from '../lib/telemetry';
import { SLACK_MANIFEST } from '../lib/slack-manifest';
import { useAuth } from 'stores/auth';
import { useJira } from 'stores/jira';
import { useLinear } from 'stores/linear';
import { usePlane } from 'stores/plane';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';

const props = defineProps<{ workspaceId: string; workspaceName: string }>();

const jira = useJira();
const cloud = useProjects();
const local = useOrchestrator();
const linear = useLinear();
const plane = usePlane();
const auth = useAuth();

const isOwner = computed(() => cloud.isWorkspaceOwner(props.workspaceId));
const canConnect = computed(() => isOwner.value);

// ── connect stepper ───────────────────────────────────────────────────────────
const connectOpen = ref(false);
const connectStep = ref<'site' | 'token' | 'board'>('site');
const siteInput = ref('');
const emailInput = ref('');
const tokenInput = ref('');
const boards = ref<JiraBoardOption[]>([]);
const boardPick = ref('');
const flowError = ref('');
// One guard for every step of the Jira flow — the button and the field's Enter both go
// through `run`, so a second Enter while the first check is in flight is dropped. Errors
// render inside the modal, which stays open.
const jiraFlow = useAsyncAction((step: () => Promise<void>) => step(), {
  onError: (e) => (flowError.value = errorText(e)),
});
const busy = jiraFlow.busy;

const settingsOpen = ref(false);
// Which connected board the settings card is about. Defaults to the active board, and the
// picker (shown only with more than one) moves it.
const settingsBoardId = ref('');
// Token status for the SELECTED board's site, read here rather than off the store: the
// store's `tokenPresent` follows the board view's active board, while this card can be about
// any of the workspace's boards, each possibly on its own Jira site.
const settingsTokenPresent = ref(false);
const settingsTokenEmail = ref<string | undefined>(undefined);
// Whether the selected board's token status has answered; the card shows a skeleton until then.
const settingsTokenKnown = ref(false);
const tokenEditing = ref(false);
const removingToken = ref(false);
const disconnecting = ref(false);

const settingsBoard = computed(() => jira.integrations.find((b) => b.id === settingsBoardId.value) ?? null);
const settingsBoardOptions = computed<KSelectOption[]>(() =>
  jira.integrations.map((b) => ({ value: b.id, label: `${b.boardName} · ${b.projectKey}` })),
);

// Boards without a project cannot be mirrored (the JQL needs a project key), so they are
// not offered rather than failing at the last step.
const boardOptions = computed<KSelectOption[]>(() =>
  boards.value
    .filter((b) => !!b.projectKey)
    .map((b) => ({ value: String(b.id), label: `${b.name} · ${b.projectKey}` })),
);

// A new board's connect flow prefills the site of the first board, since a workspace often
// mirrors several boards off ONE Jira site — one keystroke gets a second board there.
function openConnect(): void {
  connectStep.value = 'site';
  siteInput.value = jira.integrations[0]?.siteUrl ?? '';
  boardPick.value = '';
  flowError.value = '';
  connectOpen.value = true;
}

function openSettings(): void {
  flowError.value = '';
  tokenEditing.value = false;
  emailInput.value = '';
  tokenInput.value = '';
  settingsBoardId.value = jira.activeId ?? jira.integrations[0]?.id ?? '';
  settingsTokenKnown.value = false;
  void loadSettingsToken();
  settingsOpen.value = true;
}

function siteNext(): void {
  const site = siteInput.value.trim();
  if (!site) return;
  flowError.value = '';
  void jiraFlow.run(async () => {
    // A token already on this machine for this site skips the token step entirely.
    const status = await api.jiraTokenStatus(site);
    if (status.present) {
      await loadBoards();
      connectStep.value = 'board';
    } else {
      connectStep.value = 'token';
    }
  });
}

function tokenNext(): void {
  flowError.value = '';
  void jiraFlow.run(async () => {
    await api.jiraSetToken(siteInput.value.trim(), emailInput.value.trim(), tokenInput.value.trim());
    tokenInput.value = '';
    await loadBoards();
    connectStep.value = 'board';
  });
}

async function loadBoards(): Promise<void> {
  // Boards already connected are dropped from the picker: the same board cannot be added
  // twice (the db upserts on workspace+board), and offering it would read as a new one.
  const connected = new Set(jira.integrations.map((b) => b.boardId));
  boards.value = (await api.jiraBoards(siteInput.value.trim())).filter((b) => !connected.has(b.id));
  boardPick.value = boardOptions.value[0]?.value ?? '';
}

function connectFinish(): void {
  if (!boardPick.value) return;
  flowError.value = '';
  void jiraFlow.run(async () => {
    const created = await api.jiraConnect(props.workspaceId, siteInput.value.trim(), Number(boardPick.value));
    track('integration_connected', { integration: 'jira' });
    await jira.probe(props.workspaceId);
    // Land on the board just added.
    await jira.setActive(created.id);
    connectOpen.value = false;
    local.notify(t('jira.notify.connected'), 'info');
  });
}

// ── settings actions ──────────────────────────────────────────────────────────
function startTokenEdit(): void {
  tokenEditing.value = true;
  emailInput.value = settingsTokenEmail.value ?? '';
  tokenInput.value = '';
}

// The selected board's site token. Reloaded whenever the picker moves so the card always
// shows the token for the board it is describing.
async function loadSettingsToken(): Promise<void> {
  const site = settingsBoard.value?.siteUrl;
  if (!site) {
    settingsTokenPresent.value = false;
    settingsTokenEmail.value = undefined;
    settingsTokenKnown.value = true;
    return;
  }
  try {
    const status = await api.jiraTokenStatus(site);
    // The picker may have moved on to another board's site meanwhile.
    if (site !== settingsBoard.value?.siteUrl) return;
    settingsTokenPresent.value = status.present;
    settingsTokenEmail.value = status.email;
  } catch {
    if (site !== settingsBoard.value?.siteUrl) return;
    settingsTokenPresent.value = false;
  }
  settingsTokenKnown.value = true;
}

watch(settingsBoardId, () => {
  tokenEditing.value = false;
  emailInput.value = '';
  tokenInput.value = '';
  flowError.value = '';
  if (settingsOpen.value) {
    settingsTokenKnown.value = false;
    void loadSettingsToken();
  }
});

function saveToken(): void {
  const site = settingsBoard.value?.siteUrl;
  if (!site) return;
  flowError.value = '';
  void jiraFlow.run(async () => {
    await api.jiraSetToken(site, emailInput.value.trim(), tokenInput.value.trim());
    tokenInput.value = '';
    tokenEditing.value = false;
    await loadSettingsToken();
    // Keep the board view's active-board token in step if it shares this site.
    await jira.probe(props.workspaceId);
    local.notify(t('jira.notify.tokenSaved'), 'info');
  });
}

async function removeToken(): Promise<void> {
  const site = settingsBoard.value?.siteUrl;
  if (!site || removingToken.value) return;
  const ok = await confirmAction({
    title: t('confirmations.removeToken.title', { service: 'Jira' }),
    message: t('confirmations.removeToken.message', { service: 'Jira' }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (!ok) return;
  removingToken.value = true;
  try {
    await api.jiraDeleteToken(site);
    await loadSettingsToken();
    await jira.probe(props.workspaceId);
  } finally {
    removingToken.value = false;
  }
}

function addBoardFromSettings(): void {
  settingsOpen.value = false;
  openConnect();
}

async function disconnect(): Promise<void> {
  const board = settingsBoard.value;
  if (!board || disconnecting.value) return;
  const ok = await confirmAction({
    title: t('confirmations.disconnect.title', { service: 'Jira' }),
    message: t('confirmations.disconnect.message', { service: 'Jira' }),
    confirmLabel: t('confirmations.label.disconnect'),
  });
  if (!ok) return;
  flowError.value = '';
  disconnecting.value = true;
  try {
    await api.jiraDisconnect(board.id);
    await jira.probe(props.workspaceId);
    local.notify(t('jira.notify.disconnected'), 'info');
    // Stay on the card for the workspace's remaining boards; close it when the last goes.
    if (jira.integrations.length) {
      settingsBoardId.value = jira.activeId ?? jira.integrations[0]?.id ?? '';
      await loadSettingsToken();
    } else {
      settingsOpen.value = false;
    }
  } catch (e) {
    flowError.value = e instanceof Error ? e.message : String(e);
  } finally {
    disconnecting.value = false;
  }
}

// ── Linear connect stepper ─────────────────────────────────────────────────────
// Two steps, not Jira's three: Linear needs no site (the org travels with the personal API
// key) and no email. The key is validated by the api, which discovers the org and returns
// its url-key — the key everything else about this connection is stored under.
const linearConnectOpen = ref(false);
const linearConnectStep = ref<'token' | 'team'>('token');
const linearApiKeyInput = ref('');
const linearOrgUrlKey = ref('');
const linearTeams = ref<LinearTeamOption[]>([]);
const linearTeamPick = ref('');
const linearFlowError = ref('');
// Same single guard as the Jira flow: button and Enter share `run`.
const linearFlow = useAsyncAction((step: () => Promise<void>) => step(), {
  onError: (e) => (linearFlowError.value = errorText(e)),
});
const linearBusy = linearFlow.busy;

const linearSettingsOpen = ref(false);
const linearTokenEditing = ref(false);
const removingLinearToken = ref(false);
const disconnectingLinear = ref(false);

const linearTeamOptions = computed<KSelectOption[]>(() =>
  linearTeams.value.map((tm) => ({ value: tm.id, label: `${tm.name} · ${tm.key}` })),
);

function openLinearConnect(): void {
  linearConnectStep.value = 'token';
  linearApiKeyInput.value = '';
  linearOrgUrlKey.value = linear.integration?.orgUrlKey ?? '';
  linearFlowError.value = '';
  linearConnectOpen.value = true;
}

function openLinearSettings(): void {
  linearFlowError.value = '';
  linearTokenEditing.value = false;
  linearApiKeyInput.value = '';
  linearSettingsOpen.value = true;
}

// The key is stored keyed by the discovered org url-key + this viewer, and its org is what
// the team list is fetched against.
function linearTokenNext(): void {
  const apiKey = linearApiKeyInput.value.trim();
  if (!apiKey) return;
  linearFlowError.value = '';
  void linearFlow.run(async () => {
    const res = await api.linearSetToken(apiKey);
    linearApiKeyInput.value = '';
    linearOrgUrlKey.value = res.orgUrlKey;
    await loadLinearTeams();
    linearConnectStep.value = 'team';
  });
}

async function loadLinearTeams(): Promise<void> {
  linearTeams.value = await api.linearTeams(linearOrgUrlKey.value);
  linearTeamPick.value = linearTeamOptions.value[0]?.value ?? '';
}

function linearConnectFinish(): void {
  if (!linearTeamPick.value) return;
  linearFlowError.value = '';
  void linearFlow.run(async () => {
    await api.linearConnect(props.workspaceId, linearOrgUrlKey.value, linearTeamPick.value);
    track('integration_connected', { integration: 'linear' });
    await linear.probe(props.workspaceId);
    linearConnectOpen.value = false;
    local.notify(t('linear.notify.connected'), 'info');
  });
}

// ── Linear settings actions ─────────────────────────────────────────────────────
function startLinearTokenEdit(): void {
  linearTokenEditing.value = true;
  linearApiKeyInput.value = '';
}

function saveLinearToken(): void {
  const apiKey = linearApiKeyInput.value.trim();
  if (!apiKey) return;
  linearFlowError.value = '';
  void linearFlow.run(async () => {
    await api.linearSetToken(apiKey);
    linearApiKeyInput.value = '';
    linearTokenEditing.value = false;
    await refreshLinearTokenState();
    local.notify(t('linear.notify.tokenSaved'), 'info');
  });
}

async function removeLinearToken(): Promise<void> {
  const org = linear.integration?.orgUrlKey;
  if (!org || removingLinearToken.value) return;
  const ok = await confirmAction({
    title: t('confirmations.removeToken.title', { service: 'Linear' }),
    message: t('confirmations.removeToken.message', { service: 'Linear' }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (!ok) return;
  removingLinearToken.value = true;
  try {
    await api.linearDeleteToken(org);
    await refreshLinearTokenState();
  } finally {
    removingLinearToken.value = false;
  }
}

// Re-read the token alone, after THIS page changed it — the same reason as Jira's
// refreshTokenState: saving or deleting a key must not re-fetch the integration row.
async function refreshLinearTokenState(): Promise<void> {
  const org = linear.integration?.orgUrlKey;
  if (!org) return;
  try {
    const status = await api.linearTokenStatus(org);
    linear.tokenPresent = status.present;
  } catch {
    linear.tokenPresent = false;
  }
}

function changeLinearTeam(): void {
  linearSettingsOpen.value = false;
  openLinearConnect();
}

async function disconnectLinear(): Promise<void> {
  if (disconnectingLinear.value) return;
  const ok = await confirmAction({
    title: t('confirmations.disconnect.title', { service: 'Linear' }),
    message: t('confirmations.disconnect.message', { service: 'Linear' }),
    confirmLabel: t('confirmations.label.disconnect'),
  });
  if (!ok) return;
  linearFlowError.value = '';
  disconnectingLinear.value = true;
  try {
    await api.linearDisconnect(props.workspaceId);
    linearSettingsOpen.value = false;
    await linear.probe(props.workspaceId);
    local.notify(t('linear.notify.disconnected'), 'info');
  } catch (e) {
    linearFlowError.value = e instanceof Error ? e.message : String(e);
  } finally {
    disconnectingLinear.value = false;
  }
}

// ── Plane connect stepper ──────────────────────────────────────────────────────
// Jira's three steps with Plane's addressing: the token is keyed by the Plane address AND
// the Plane workspace slug (spec Decision 3), so the first step asks for both. A pasted
// workspace URL fills both at once; a self-hosted origin or a bare `app.plane.so` leaves the
// slug to its own field. The api validates the token (who am I + one projects read) before
// it is stored.
const planeConnectOpen = ref(false);
const planeConnectStep = ref<'site' | 'token' | 'project'>('site');
const planeSiteInput = ref('');
const planeSlugInput = ref('');
const planeTokenInput = ref('');
// The address and slug the flow settled on at its first step — what the token and project
// steps are about, whatever the fields hold afterwards.
const planeSite = ref('');
const planeSlug = ref('');
const planeProjects = ref<PlaneProjectOption[]>([]);
const planeProjectPick = ref('');
const planeFlowError = ref('');
// Same single guard as the Jira flow: button and Enter share `run`.
const planeFlow = useAsyncAction((step: () => Promise<void>) => step(), {
  onError: (e) => (planeFlowError.value = errorText(e)),
});
const planeBusy = planeFlow.busy;

const planeSettingsOpen = ref(false);
// Which connected project the settings card is about. Defaults to the board view's active
// project; the picker (shown only with more than one) moves it.
const planeSettingsId = ref('');
// Token status for the SELECTED project's address + workspace, read here rather than off the
// store: the store's flag follows the board view's active project, while this card can be
// about any of the workspace's projects.
const planeSettingsTokenPresent = ref(false);
const planeSettingsTokenName = ref<string | undefined>(undefined);
const planeSettingsTokenKnown = ref(false);
const planeTokenEditing = ref(false);
const removingPlaneToken = ref(false);
const disconnectingPlane = ref(false);

const planeSettingsRow = computed(() => plane.integrations.find((p) => p.id === planeSettingsId.value) ?? null);
const planeSettingsOptions = computed<KSelectOption[]>(() =>
  plane.integrations.map((p) => ({ value: p.id, label: `${p.projectName} · ${p.projectIdentifier}` })),
);
const planeProjectOptions = computed<KSelectOption[]>(() =>
  planeProjects.value.map((p) => ({ value: p.id, label: `${p.name} · ${p.identifier}` })),
);
// Where the owner makes a token: Plane's Personal Access Tokens page. The settings card points
// at the selected project's workspace.
const planeTokenLink = computed(() => {
  const row = planeSettingsOpen.value ? planeSettingsRow.value : null;
  return planeTokenUrl(row?.siteUrl ?? planeSite.value, row?.workspaceSlug ?? planeSlug.value);
});

// A pasted workspace URL names the slug too: fill the slug field from it, so the paste is
// the whole first step.
watch(planeSiteInput, (raw) => {
  const parsed = parsePlaneAddress(raw);
  if (parsed?.slug) planeSlugInput.value = parsed.slug;
});

// A new project's flow prefills the first project's address and workspace: a workspace
// usually mirrors several projects of ONE Plane workspace, and the token is already there.
function openPlaneConnect(): void {
  const first = plane.integrations[0];
  planeConnectStep.value = 'site';
  planeSiteInput.value = first?.siteUrl ?? '';
  planeSlugInput.value = first?.workspaceSlug ?? '';
  planeTokenInput.value = '';
  planeProjectPick.value = '';
  planeFlowError.value = '';
  planeConnectOpen.value = true;
}

function openPlaneSettings(): void {
  planeFlowError.value = '';
  planeTokenEditing.value = false;
  planeTokenInput.value = '';
  planeSettingsId.value = plane.activeId ?? plane.integrations[0]?.id ?? '';
  planeSettingsTokenKnown.value = false;
  void loadPlaneSettingsToken();
  planeSettingsOpen.value = true;
}

function planeSiteNext(): void {
  const parsed = parsePlaneAddress(planeSiteInput.value);
  planeFlowError.value = '';
  if (!parsed) {
    planeFlowError.value = t('plane.connect.badAddress');
    return;
  }
  const slug = planeSlugInput.value.trim() || parsed.slug;
  if (!slug) {
    planeFlowError.value = t('plane.connect.slugRequired');
    return;
  }
  planeSite.value = parsed.site;
  planeSlug.value = slug;
  void planeFlow.run(async () => {
    // A token already on this machine for this address + workspace skips the token step.
    const status = await api.planeTokenStatus(planeSite.value, planeSlug.value);
    if (status.present) {
      await loadPlaneProjects();
      planeConnectStep.value = 'project';
    } else {
      planeConnectStep.value = 'token';
    }
  });
}

function planeTokenNext(): void {
  const token = planeTokenInput.value.trim();
  if (!token) return;
  planeFlowError.value = '';
  void planeFlow.run(async () => {
    await api.planeSetToken(planeSite.value, planeSlug.value, token);
    planeTokenInput.value = '';
    await loadPlaneProjects();
    planeConnectStep.value = 'project';
  });
}

async function loadPlaneProjects(): Promise<void> {
  // Projects already connected are dropped from the picker: the same project cannot be
  // added twice (the db is unique on workspace+project), and offering it would read as new.
  const connected = new Set(plane.integrations.map((p) => p.projectId));
  planeProjects.value = (await api.planeProjects(planeSite.value, planeSlug.value)).filter((p) => !connected.has(p.id));
  planeProjectPick.value = planeProjectOptions.value[0]?.value ?? '';
}

function planeConnectFinish(): void {
  if (!planeProjectPick.value) return;
  planeFlowError.value = '';
  void planeFlow.run(async () => {
    const created = await api.planeConnect(props.workspaceId, planeSite.value, planeSlug.value, planeProjectPick.value);
    track('integration_connected', { integration: 'plane' });
    await plane.probe(props.workspaceId);
    // Land on the project just added.
    await plane.setActive(created.id);
    planeConnectOpen.value = false;
    local.notify(t('plane.notify.connected'), 'info');
  });
}

// ── Plane settings actions ──────────────────────────────────────────────────────
function startPlaneTokenEdit(): void {
  planeTokenEditing.value = true;
  planeTokenInput.value = '';
}

// The selected project's token, reloaded whenever the picker moves so the card always shows
// the token for the project it is describing.
async function loadPlaneSettingsToken(): Promise<void> {
  const row = planeSettingsRow.value;
  if (!row) {
    planeSettingsTokenPresent.value = false;
    planeSettingsTokenName.value = undefined;
    planeSettingsTokenKnown.value = true;
    return;
  }
  // The picker may have moved on to another project meanwhile.
  const stillSelected = () => planeSettingsRow.value?.id === row.id;
  try {
    const status = await api.planeTokenStatus(row.siteUrl, row.workspaceSlug);
    if (!stillSelected()) return;
    planeSettingsTokenPresent.value = status.present;
    planeSettingsTokenName.value = status.displayName;
  } catch {
    if (!stillSelected()) return;
    planeSettingsTokenPresent.value = false;
  }
  planeSettingsTokenKnown.value = true;
}

watch(planeSettingsId, () => {
  planeTokenEditing.value = false;
  planeTokenInput.value = '';
  planeFlowError.value = '';
  if (planeSettingsOpen.value) {
    planeSettingsTokenKnown.value = false;
    void loadPlaneSettingsToken();
  }
});

function savePlaneToken(): void {
  const row = planeSettingsRow.value;
  const token = planeTokenInput.value.trim();
  if (!row || !token) return;
  planeFlowError.value = '';
  void planeFlow.run(async () => {
    await api.planeSetToken(row.siteUrl, row.workspaceSlug, token);
    planeTokenInput.value = '';
    planeTokenEditing.value = false;
    await loadPlaneSettingsToken();
    // Keep the board view's active-project token in step if it shares this workspace.
    await plane.probe(props.workspaceId);
    local.notify(t('plane.notify.tokenSaved'), 'info');
  });
}

async function removePlaneToken(): Promise<void> {
  const row = planeSettingsRow.value;
  if (!row || removingPlaneToken.value) return;
  const ok = await confirmAction({
    title: t('confirmations.removeToken.title', { service: 'Plane' }),
    message: t('confirmations.removeToken.message', { service: 'Plane' }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (!ok) return;
  removingPlaneToken.value = true;
  try {
    await api.planeDeleteToken(row.siteUrl, row.workspaceSlug);
    await loadPlaneSettingsToken();
    await plane.probe(props.workspaceId);
  } finally {
    removingPlaneToken.value = false;
  }
}

function addPlaneProjectFromSettings(): void {
  planeSettingsOpen.value = false;
  openPlaneConnect();
}

async function disconnectPlane(): Promise<void> {
  const row = planeSettingsRow.value;
  if (!row || disconnectingPlane.value) return;
  const ok = await confirmAction({
    title: t('confirmations.disconnect.title', { service: 'Plane' }),
    message: t('confirmations.disconnect.message', { service: 'Plane' }),
    confirmLabel: t('confirmations.label.disconnect'),
  });
  if (!ok) return;
  planeFlowError.value = '';
  disconnectingPlane.value = true;
  try {
    await api.planeDisconnect(row.id);
    await plane.probe(props.workspaceId);
    local.notify(t('plane.notify.disconnected'), 'info');
    // Stay on the card for the workspace's remaining projects; close it when the last goes.
    if (plane.integrations.length) {
      planeSettingsId.value = plane.activeId ?? plane.integrations[0]?.id ?? '';
      await loadPlaneSettingsToken();
    } else {
      planeSettingsOpen.value = false;
    }
  } catch (e) {
    planeFlowError.value = e instanceof Error ? e.message : String(e);
  } finally {
    disconnectingPlane.value = false;
  }
}

// ── Slack ──────────────────────────────────────────────────────────────────────
// Page-local state, not a store: unlike Jira/Linear/Plane there is no board elsewhere in the
// app that reads the row — the bot answers in Slack, and this tile is its only screen.
//
// Tokens are keyed by the Kermanych workspace (one Slack app per workspace), so their
// status is asked with or without a row: an owner who already stored tokens skips straight
// to the channel step, and a member sees whether the bot is up on THIS machine.
const slackIntegration = ref<SlackIntegration | null | undefined>(undefined);
const slackTokenPresent = ref(false);
const slackListening = ref(false);

const slackConnectOpen = ref(false);
const slackConnectStep = ref<'app' | 'channel'>('app');
const slackBotTokenInput = ref('');
const slackAppTokenInput = ref('');
const slackChannels = ref<SlackChannelOption[]>([]);
const slackChannelPick = ref('');
const slackLoadingChannels = ref(false);
const slackFlowError = ref('');
// Same single guard as the Jira flow: button and the app-token field's Enter share `run`.
const slackFlow = useAsyncAction((step: () => Promise<void>) => step(), {
  onError: (e) => (slackFlowError.value = errorText(e)),
});
const slackBusy = slackFlow.busy;
// Whether `slackListening` is a fresh answer for this workspace — the settings card re-reads
// it on open, and its dot shows a skeleton until then.
const slackListeningKnown = ref(false);
const slackChannelsPhase = useLoadPhase(() => slackLoadingChannels.value && !slackChannels.value.length);

const slackSettingsOpen = ref(false);
const slackTokenEditing = ref(false);
const removingSlackToken = ref(false);
const disconnectingSlack = ref(false);

// The stale-completion guard (the stores' `generation` idiom): a probe for a workspace the
// user already switched away from must not install its row here.
let slackGeneration = 0;
let slackRecheck: ReturnType<typeof setTimeout> | undefined;

// KSelect options carry only a label, so «private» is spelled out in it — the one fact
// worth knowing before binding the bot to a channel not everyone can read.
const slackChannelOptions = computed<KSelectOption[]>(() =>
  slackChannels.value.map((c) => ({
    value: c.id,
    label: c.isPrivate ? `#${c.name} · ${t('slack.connect.private')}` : `#${c.name}`,
  })),
);

async function probeSlack(workspaceId: string): Promise<void> {
  if (IS_PREVIEW || !auth.user) {
    slackIntegration.value = null;
    slackTokenPresent.value = false;
    slackListening.value = false;
    slackListeningKnown.value = true;
    return;
  }
  const mine = ++slackGeneration;
  try {
    const row = await getSlackIntegration(auth.client, workspaceId);
    if (mine !== slackGeneration) return;
    slackIntegration.value = row ?? null;
  } catch {
    // An unreachable cloud reads as «not connected», the Linear store's rule.
    if (mine === slackGeneration) slackIntegration.value = null;
  }
  await refreshSlackTokenState(workspaceId, mine);
}

// A local sqlite read through the api, never a Slack call — cheap enough for every probe.
async function refreshSlackTokenState(workspaceId = props.workspaceId, mine = slackGeneration): Promise<void> {
  try {
    const status = await api.slackTokenStatus(workspaceId);
    if (mine !== slackGeneration) return;
    slackTokenPresent.value = status.present;
    slackListening.value = status.listening;
  } catch {
    if (mine !== slackGeneration) return;
    slackTokenPresent.value = false;
    slackListening.value = false;
  }
  slackListeningKnown.value = true;
}

// Saving tokens or connecting kicks the api's socket refresh without waiting for Slack's
// `hello`, so an immediate status still says «not listening». One re-read a moment later
// shows the state the user actually has, instead of a false «check the tokens».
function recheckSlackSoon(): void {
  clearTimeout(slackRecheck);
  const workspaceId = props.workspaceId;
  slackRecheck = setTimeout(() => {
    if (workspaceId === props.workspaceId) void refreshSlackTokenState(workspaceId);
  }, 2000);
}

// Tokens already on this machine skip the app step — the same shortcut as Jira's site step.
// «Use other tokens» on the channel step goes back for an owner whose stored pair is stale.
function openSlackConnect(): void {
  slackBotTokenInput.value = '';
  slackAppTokenInput.value = '';
  slackChannels.value = [];
  slackChannelPick.value = '';
  slackFlowError.value = '';
  slackConnectStep.value = slackTokenPresent.value ? 'channel' : 'app';
  slackConnectOpen.value = true;
  if (slackConnectStep.value === 'channel') void refreshSlackChannels();
}

function openSlackSettings(): void {
  slackFlowError.value = '';
  slackTokenEditing.value = false;
  slackBotTokenInput.value = '';
  slackAppTokenInput.value = '';
  slackSettingsOpen.value = true;
  // Listening is live machine state — it may have dropped since the tile was probed.
  slackListeningKnown.value = false;
  void refreshSlackTokenState();
}

async function copySlackManifest(): Promise<void> {
  try {
    await navigator.clipboard.writeText(JSON.stringify(SLACK_MANIFEST, null, 2));
    local.notify(t('slack.notify.copied'), 'info');
  } catch (e) {
    local.notify(e instanceof Error ? e.message : String(e), 'error');
  }
}

function slackTokenNext(): void {
  const botToken = slackBotTokenInput.value.trim();
  const appToken = slackAppTokenInput.value.trim();
  if (!botToken || !appToken) return;
  slackFlowError.value = '';
  void slackFlow.run(async () => {
    await api.slackSetToken(props.workspaceId, botToken, appToken);
    slackBotTokenInput.value = '';
    slackAppTokenInput.value = '';
    slackTokenPresent.value = true;
    await loadSlackChannels();
    slackConnectStep.value = 'channel';
  });
}

// Only channels the bot is a MEMBER of come back (it cannot read the others), so the list
// grows by inviting it in Slack and pressing Refresh — the pick survives the reload.
async function loadSlackChannels(): Promise<void> {
  slackChannels.value = await api.slackChannels(props.workspaceId);
  const ids = new Set(slackChannels.value.map((c) => c.id));
  const keep = [slackChannelPick.value, slackIntegration.value?.channelId ?? ''].find((id) => ids.has(id));
  slackChannelPick.value = keep ?? slackChannelOptions.value[0]?.value ?? '';
}

async function refreshSlackChannels(): Promise<void> {
  if (slackLoadingChannels.value) return;
  slackFlowError.value = '';
  slackLoadingChannels.value = true;
  try {
    await loadSlackChannels();
  } catch (e) {
    slackFlowError.value = e instanceof Error ? e.message : String(e);
  } finally {
    slackLoadingChannels.value = false;
  }
}

function slackConnectFinish(): void {
  if (!slackChannelPick.value) return;
  slackFlowError.value = '';
  void slackFlow.run(async () => {
    const row = await api.slackConnect(props.workspaceId, slackChannelPick.value);
    track('integration_connected', { integration: 'slack' });
    await probeSlack(props.workspaceId);
    slackConnectOpen.value = false;
    local.notify(t('slack.notify.connected', { channel: `#${row.channelName}` }), 'info');
    recheckSlackSoon();
  });
}

// ── Slack settings actions ──────────────────────────────────────────────────────
function startSlackTokenEdit(): void {
  slackTokenEditing.value = true;
  slackBotTokenInput.value = '';
  slackAppTokenInput.value = '';
}

// Any member may save the pair to host the bot from their machine too; the api refuses a
// pair from another Slack workspace than the connected one.
async function saveSlackToken(): Promise<void> {
  const botToken = slackBotTokenInput.value.trim();
  const appToken = slackAppTokenInput.value.trim();
  if (!botToken || !appToken) return;
  slackFlowError.value = '';
  void slackFlow.run(async () => {
    await api.slackSetToken(props.workspaceId, botToken, appToken);
    slackBotTokenInput.value = '';
    slackAppTokenInput.value = '';
    slackTokenEditing.value = false;
    await refreshSlackTokenState();
    local.notify(t('slack.notify.tokenSaved'), 'info');
    recheckSlackSoon();
  });
}

async function removeSlackToken(): Promise<void> {
  if (removingSlackToken.value) return;
  const ok = await confirmAction({
    title: t('confirmations.removeToken.title', { service: 'Slack' }),
    message: t('confirmations.removeToken.message', { service: 'Slack' }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (!ok) return;
  removingSlackToken.value = true;
  try {
    await api.slackDeleteToken(props.workspaceId);
    await refreshSlackTokenState();
  } finally {
    removingSlackToken.value = false;
  }
}

function changeSlackChannel(): void {
  slackSettingsOpen.value = false;
  openSlackConnect();
}

async function disconnectSlack(): Promise<void> {
  if (disconnectingSlack.value) return;
  const ok = await confirmAction({
    title: t('confirmations.disconnect.title', { service: 'Slack' }),
    message: t('confirmations.disconnect.message', { service: 'Slack' }),
    confirmLabel: t('confirmations.label.disconnect'),
  });
  if (!ok) return;
  slackFlowError.value = '';
  disconnectingSlack.value = true;
  try {
    await api.slackDisconnect(props.workspaceId);
    slackSettingsOpen.value = false;
    await probeSlack(props.workspaceId);
    local.notify(t('slack.notify.disconnected'), 'info');
  } catch (e) {
    slackFlowError.value = e instanceof Error ? e.message : String(e);
  } finally {
    disconnectingSlack.value = false;
  }
}

onMounted(() => {
  void jira.probe(props.workspaceId);
  void linear.probe(props.workspaceId);
  void plane.probe(props.workspaceId);
  void probeSlack(props.workspaceId);
});
watch(
  () => props.workspaceId,
  (id) => {
    // The Slack row is page-local: drop the old workspace's at once (tile skeleton) and let
    // probeSlack's generation bump discard a reply still in flight for it. Jira, Linear and
    // Plane reset themselves inside probe().
    slackGeneration++;
    slackIntegration.value = undefined;
    slackTokenPresent.value = false;
    slackListening.value = false;
    slackListeningKnown.value = false;
    void jira.probe(id);
    void linear.probe(id);
    void plane.probe(id);
    void probeSlack(id);
  },
);
onBeforeUnmount(() => clearTimeout(slackRecheck));

const { t } = useI18n();

type BrandId = 'jira' | 'linear' | 'plane' | 'slack';

type Brand = {
  id: BrandId;
  name: string;
  blurb: string;
  // Display colour, NOT the raw brand hex. Each is mixed toward `--k-text` in the
  // stylesheet, which is what keeps one value legible in both palettes: on the dark
  // set it lightens, on the light set it darkens. A raw #4A154B (Slack aubergine)
  // is invisible on near-black; a raw #36C5F0 washes out on white.
  color: string;
  // Official marks, single path, 24×24 — simple-icons (CC0). Kept as data rather
  // than five inline <svg> blocks so a fourth service is one row.
  path: string;
};

// The tile's state line. A connected label carries a user-chosen name (board, team,
// channel) of any length — the template truncates it to the tile and tips it whole.
// `undefined` = not probed for this workspace yet (skeleton), never «не підключено».
const tileState = computed<Record<BrandId, { on: boolean; label: string } | undefined>>(() => {
  const off = t('management.integrations.notConnected');
  const boards = jira.integrations.length;
  const planeProjectsConnected = plane.integrations.length;
  return {
    jira: jira.integration === undefined
      ? undefined
      : { on: boards > 0, label: boards ? t('jira.connect.stateConnectedN', boards) : off },
    linear: linear.integration === undefined
      ? undefined
      : linear.integration
        ? { on: true, label: t('linear.connect.stateConnected', { board: linear.integration.teamName }) }
        : { on: false, label: off },
    plane: plane.integration === undefined
      ? undefined
      : {
          on: planeProjectsConnected > 0,
          label: planeProjectsConnected ? t('plane.connect.stateConnectedN', planeProjectsConnected) : off,
        },
    slack: slackIntegration.value === undefined
      ? undefined
      : slackIntegration.value
        ? { on: true, label: t('slack.connect.stateConnected', { channel: `#${slackIntegration.value.channelName}` }) }
        : { on: false, label: off },
  };
});
const tilePhase = {
  jira: useLoadPhase(() => jira.integration === undefined),
  linear: useLoadPhase(() => linear.integration === undefined),
  plane: useLoadPhase(() => plane.integration === undefined),
  slack: useLoadPhase(() => slackIntegration.value === undefined),
};

const BRANDS: readonly Brand[] = [
  {
    id: 'linear',
    name: 'Linear',
    blurb: 'management.integrations.linearBlurb',
    color: '#5E6AD2',
    path: 'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z',
  },
  {
    id: 'jira',
    name: 'Jira',
    blurb: 'management.integrations.jiraBlurb',
    color: '#0052CC',
    path: 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z',
  },
  {
    id: 'plane',
    name: 'Plane',
    blurb: 'management.integrations.planeBlurb',
    color: '#3F76FF',
    path: 'M0 5.358a.854.854 0 0 1 1.235-.767L6.134 7.05v5.768c0 .81.456 1.553 1.179 1.915l4.42 2.218v1.692a.853.853 0 0 1-1.235.766L1.18 14.732A2.14 2.14 0 0 1 0 12.817zm6.134 0a.853.853 0 0 1 1.235-.766l4.898 2.458v5.768c0 .81.457 1.552 1.18 1.915l4.42 2.218v1.692a.853.853 0 0 1-1.235.765l-4.899-2.457v-5.769a2.14 2.14 0 0 0-1.179-1.914L6.134 7.05zm6.133 0a.853.853 0 0 1 1.235-.766l9.319 4.676A2.14 2.14 0 0 1 24 11.182v7.46a.853.853 0 0 1-1.235.766l-4.899-2.457v-5.769a2.14 2.14 0 0 0-1.179-1.914l-4.42-2.218z',
  },
  {
    id: 'slack',
    name: 'Slack',
    blurb: 'management.integrations.slackBlurb',
    color: '#36C5F0',
    path: 'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zM18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zM15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z',
  },
];
</script>

<style scoped lang="scss">
.int {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-4);
  // Same measure as the docked composer, so the column and the input share an edge.
  width: min(680px, 100%);
  padding: var(--k-sp-4) 0;
}

.int__lead {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  color: var(--k-muted);
}

.int__lead-workspace {
  color: var(--k-text);
}

.int__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: var(--k-sp-3);
}

.int__tile {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-4);
  // A grid item's min-width is its content's by default, so a long label would push
  // the tile past its track instead of truncating inside it.
  min-width: 0;
  background: color-mix(in srgb, var(--k-surface2) 40%, transparent);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  transition:
    border-color 0.16s ease,
    background 0.16s ease,
    transform 0.16s ease;

  // The surface answers the pointer even though the action does not: the disabled
  // button is what states «not yet», not a dead tile.
  &:hover {
    transform: translateY(-1px);
    border-color: color-mix(in srgb, var(--brand) 45%, var(--k-line));
    background: color-mix(in srgb, var(--k-surface2) 62%, transparent);
  }
}

.int__mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--k-r);
  // Brand hue, legibility borrowed from the text token — see the `color` note above.
  color: color-mix(in srgb, var(--brand) 76%, var(--k-text));
  background: color-mix(in srgb, var(--brand) 14%, transparent);
  border: var(--k-rule-thin) solid color-mix(in srgb, var(--brand) 28%, transparent);

  svg {
    width: 18px;
    height: 18px;
    display: block;
  }
}

.int__name {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  letter-spacing: -0.01em;
  color: var(--k-text);
}

.int__blurb {
  margin: 0;
  flex: 1;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  line-height: 1.4;
  color: var(--k-muted);
}

.int__foot {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--k-sp-2);
  margin-top: var(--k-sp-1);
}

.int__state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
  font-size: 10px;
  letter-spacing: 0.04em;
  white-space: nowrap;
  color: var(--k-faint);
}

.int__state-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

// Hollow while nothing is live behind it; the connected dot fills — a live link is a
// running thing, the same vocabulary as a session dot.
.int__state-dot {
  // A flex item shrinks by default: an overlong label squeezed the dot to a sliver.
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--k-r-pill);
  border: var(--k-rule-thin) solid var(--k-faint);

  &--on {
    border-color: var(--k-success);
    background: var(--k-success);
  }
}

.int__cta {
  appearance: none;
  // Full width, on its own row: side by side with the status line it overflowed a
  // three-up tile and broke «не підключено» across two lines.
  width: 100%;
  padding: 6px var(--k-sp-3);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-medium);
  color: var(--k-text);
  background: transparent;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-pill);
  cursor: pointer;

  &:disabled {
    cursor: not-allowed;
    color: var(--k-faint);
    border-color: var(--k-line);
  }
}

// ── the connect/settings modals ────────────────────────────────────────────────
.int__flow {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
}

.int__hint {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  line-height: 1.4;
  color: var(--k-muted);
}

// The Slack app's numbered setup: hint type, only the list indent pulled in to the modal's.
.int__steps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: var(--k-sp-4);
}

.int__link {
  color: var(--k-accent);
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
}

.int__error {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-accent);
}

// One shared label column sized to the widest label, so a long translation («Ідентифікатор»)
// pushes the values over instead of running into them.
.int__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px var(--k-sp-3);
  margin: 0;
  font-size: var(--k-fs-sm);

  div {
    display: contents;
  }

  dt {
    color: var(--k-muted);
  }

  dd {
    margin: 0;
    color: var(--k-text);
    overflow-wrap: anywhere;
  }
}

.int__token {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  background: color-mix(in srgb, var(--k-surface2) 40%, transparent);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r);
}

.int__token-state {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  line-height: 1.4;
  color: var(--k-text);
}

.int__row {
  display: flex;
  gap: var(--k-sp-2);
}

.int__danger {
  display: flex;
  gap: var(--k-sp-2);
  padding-top: var(--k-sp-2);
  border-top: var(--k-rule-thin) solid var(--k-line);
}

@media (prefers-reduced-motion: reduce) {
  .int__tile:hover {
    transform: none;
  }
}
</style>
