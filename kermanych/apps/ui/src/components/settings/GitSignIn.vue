<template>
  <div class="gs">
    <!-- GitHub's device flow in progress: the code to type on github.com/login/device. -->
    <div v-if="provider === 'github' && git.device" class="gs__device" role="status">
      <p class="gs__note">{{ t('gitAccounts.device.lead') }}</p>
      <div class="gs__code-row">
        <span class="gs__code mono">{{ git.device.userCode }}</span>
        <KBtn variant="secondary" :loading="copy.busy.value" @click="copy.run()">{{ t('gitAccounts.device.copy') }}</KBtn>
      </div>
      <p class="gs__note">
        <a class="gs__link" :href="git.device.verificationUri" target="_blank" rel="noopener">{{ git.device.verificationUri }}</a>
      </p>
      <div class="gs__wait">
        <KSpinner :size="12" />
        <span class="gs__note">{{ t('gitAccounts.device.waiting') }}</span>
        <KBtn variant="ghost" @click="git.cancelGithub()">{{ t('gitAccounts.device.cancel') }}</KBtn>
      </div>
    </div>
    <template v-else>
      <p v-if="provider !== 'github' && !git.canOAuth" class="gs__note">{{ t('gitAccounts.desktopOnly') }}</p>
      <KBtn v-else :variant="variant ?? 'secondary'" :loading="signIn.busy.value" @click="signIn.run()">{{ label }}</KBtn>
      <template v-if="provider === 'github'">
        <p v-if="git.deviceEnd" class="gs__error" role="alert">{{ t(`gitAccounts.device.${git.deviceEnd}`) }}</p>
        <p v-else-if="git.deviceError" class="gs__error" role="alert">{{ git.deviceError }}</p>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
// «Увійти» for one git provider (docs/specs/2026-12-22-git-account-sign-in.md, decisions 6–8),
// shared by Settings → «Git-акаунти» and the project wizard's step 1. GitHub shows the device
// code until GitHub approves it; GitLab and Bitbucket run the desktop loopback round trip.
import { useI18n } from 'vue-i18n';
import type { GitProvider } from '@kermanych/core';
import { useGitAccounts } from 'stores/git-accounts';
import { useOrchestrator } from 'stores/orchestrator';
import { useAsyncAction } from '../../composables/useAsyncAction';
import KBtn from 'components/kit/KBtn.vue';
import KSpinner from 'components/kit/KSpinner.vue';

const props = withDefaults(
  defineProps<{ provider: GitProvider; label: string; variant?: 'primary' | 'secondary' | 'ghost' }>(),
  { variant: 'secondary' },
);

const { t } = useI18n();
const git = useGitAccounts();
const store = useOrchestrator();

const signIn = useAsyncAction(async () => {
  if (props.provider === 'github') await git.startGithub();
  else await git.connectOAuth(props.provider);
});
const copy = useAsyncAction(async () => {
  if (!git.device) return;
  await navigator.clipboard.writeText(git.device.userCode);
  store.notify(t('gitAccounts.device.copied'), 'info');
});
</script>

<style scoped lang="scss">
.gs { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.gs__note { margin: 0; font-size: var(--k-fs-sm); line-height: 1.5; color: var(--k-faint); }
.gs__error { margin: 0; font-size: var(--k-fs-sm); color: var(--k-danger); overflow-wrap: anywhere; }
.gs__link { color: var(--k-accent); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
.gs__device { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--k-line); border-radius: var(--k-r); background: var(--k-surface2); }
.gs__code-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.gs__code { font-size: 24px; letter-spacing: 0.12em; color: var(--k-text); user-select: all; }
.gs__wait { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
</style>
