<template>
  <div class="ga">
    <p v-if="git.loadError" class="ga__error" role="alert">{{ git.loadError }}</p>
    <KSkeleton v-if="phase === 'skeleton'" variant="lines" :rows="3" />
    <template v-else-if="phase === 'ready'">
      <template v-for="(p, i) in GIT_PROVIDERS" :key="p">
        <div v-if="i > 0" class="ga__rule"></div>
        <div class="ga__group">
          <span class="ga__label">{{ GIT_PROVIDER_NAMES[p] }}</span>
          <p v-if="p === 'gitlab'" class="ga__note">{{ t('gitAccounts.gitlabOnly') }}</p>
          <template v-if="git.account(p)?.state === 'ok'">
            <div class="ga__row">
              <span class="ga__ok">{{ t('gitAccounts.connectedAs', { login: git.account(p)!.login }) }}</span>
              <KBtn variant="ghost" :loading="disconnect.busyFor(p)" @click="disconnect.run(p)">{{ t('gitAccounts.disconnect') }}</KBtn>
            </div>
          </template>
          <template v-else-if="git.account(p)?.state === 'relogin'">
            <p class="ga__warn">{{ t('gitAccounts.relogin', { login: git.account(p)!.login }) }}</p>
            <div class="ga__row">
              <GitSignIn :provider="p" :label="t('gitAccounts.signIn')" />
              <KBtn variant="ghost" :loading="disconnect.busyFor(p)" @click="disconnect.run(p)">{{ t('gitAccounts.disconnect') }}</KBtn>
            </div>
          </template>
          <GitSignIn v-else :provider="p" :label="t('gitAccounts.signIn')" />
          <p v-if="git.account(p)" class="ga__note">
            <a class="ga__link" :href="REVOKE_URL[p]" target="_blank" rel="noopener">{{ t('gitAccounts.revoke', { host: REVOKE_HOST[p] }) }}</a>
          </p>
        </div>
      </template>
      <p class="ga__note">{{ t('gitAccounts.note') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
// Налаштування → Застосунок → «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md,
// decisions 11 and 18): one row per provider, this machine's sign-in. Applies on click, no save bar.
import { onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { GIT_PROVIDER_NAMES, GIT_PROVIDERS, type GitProvider } from '@kermanych/core';
import { useGitAccounts } from 'stores/git-accounts';
import { useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import GitSignIn from './GitSignIn.vue';

// Where the host lets the person revoke Kermanych's authorisation (decision 18).
const REVOKE_URL: Record<GitProvider, string> = {
  github: 'https://github.com/settings/applications',
  gitlab: 'https://gitlab.com/-/user_settings/applications',
  bitbucket: 'https://bitbucket.org/account/settings/app-authorizations/',
};
const REVOKE_HOST: Record<GitProvider, string> = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };

const { t } = useI18n();
const git = useGitAccounts();
const phase = useLoadPhase(() => git.accounts === undefined);
const disconnect = useKeyedAction((p: string) => git.disconnect(p as GitProvider));

onMounted(() => void git.load());
</script>

<style scoped lang="scss">
// The settings pane's own column, restated because SettingsPage's rules are scoped to the page.
.ga { display: flex; flex-direction: column; gap: var(--k-sp-5); }
.ga__group { display: flex; flex-direction: column; gap: 6px; }
.ga__label { font-family: var(--k-font-ui); font-size: var(--k-fs-base); color: var(--k-text); }
.ga__note { margin: 0; font-size: var(--k-fs-sm); line-height: 1.5; color: var(--k-faint); }
.ga__ok { font-size: var(--k-fs-base); color: var(--k-text); }
.ga__warn { margin: 0; font-size: var(--k-fs-base); color: var(--k-warning); }
.ga__error { margin: 0; font-size: var(--k-fs-sm); color: var(--k-danger); overflow-wrap: anywhere; }
.ga__link { color: var(--k-accent); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
.ga__rule { height: var(--k-rule-thin); background: var(--k-line); }
.ga__row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
</style>
