<template>
  <div class="gna" role="alert">
    <p class="gna__error">{{ t('onboarding.wizard.appAccess.refused', { login, repo: repo.path }) }}</p>
    <p class="gna__note">{{ t('onboarding.wizard.appAccess.install', { owner }) }}</p>
    <div class="gna__row">
      <a class="gna__link" :href="GITHUB_APP_INSTALL_URL" target="_blank" rel="noopener">{{ t('onboarding.wizard.appAccess.open') }}</a>
      <KBtn variant="secondary" :loading="copying" @click="copy()">{{ t('onboarding.wizard.appAccess.copy') }}</KBtn>
    </div>
    <p class="gna__note">{{ t('onboarding.wizard.appAccess.token') }}</p>
  </div>
</template>

<script setup lang="ts">
// GitHub refused a repository to the connected account (docs/specs/2026-12-22-git-account-sign-in.md,
// decision 19). The account's token reaches only repositories whose OWNER installed Kermanych's
// App, and a collaborator cannot install it on somebody else's personal account: hence a link to
// send to the owner, not only one to open.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RepoRef } from '@kermanych/core';
import { GITHUB_APP_INSTALL_URL } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useAsyncAction } from '../../composables/useAsyncAction';
import KBtn from 'components/kit/KBtn.vue';

const props = defineProps<{ repo: RepoRef; login: string }>();

const { t } = useI18n();
const store = useOrchestrator();
const owner = computed(() => props.repo.path.split('/')[0]!);

const { run: copy, busy: copying } = useAsyncAction(async () => {
  await navigator.clipboard.writeText(GITHUB_APP_INSTALL_URL);
  store.notify(t('onboarding.wizard.appAccess.copied'), 'info');
});
</script>

<style scoped lang="scss">
.gna { display: flex; flex-direction: column; gap: 10px; }
.gna__error,
.gna__note { margin: 0; font-size: 12.5px; line-height: 1.5; overflow-wrap: anywhere; }
.gna__error { color: var(--k-accent); }
.gna__note { color: var(--k-muted); }
.gna__row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.gna__link { font-size: var(--k-fs-sm); color: var(--k-accent); }
</style>
