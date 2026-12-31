<template>
  <div v-if="upd.readyVersion && !upd.bannerDismissed" class="aub" role="status">
    <span class="aub__text">
      <b>{{ t('appUpdate.ready', { version: upd.readyVersion }) }}</b>
      <span class="aub__hint">{{ t('appUpdate.readyHint') }}</span>
    </span>
    <KBtn variant="ghost" @click="upd.openReadyNotes()">{{ t('appUpdate.whatsNew') }}</KBtn>
    <AppUpdateRestart />
    <KIconButton :title="t('appUpdate.dismiss')" @click="upd.bannerDismissed = true">✕</KIconButton>
  </div>
</template>

<script setup lang="ts">
// A downloaded update (decision 7 of docs/specs/2026-10-12-desktop-releases-and-updates.md):
// never installs by itself while the app runs.
import { useI18n } from 'vue-i18n';
import KBtn from 'components/kit/KBtn.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import AppUpdateRestart from 'components/AppUpdateRestart.vue';
import { useAppUpdate } from '../stores/app-update';

const { t } = useI18n();
const upd = useAppUpdate();
</script>

<style scoped lang="scss">
.aub {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  padding: var(--k-sp-1) var(--k-sp-3);
  border-bottom: 1px solid var(--k-line);
  background: color-mix(in srgb, var(--k-accent) 10%, var(--k-surface));
  color: var(--k-text);
  font-size: var(--k-fs-xs);
}

.aub__text {
  flex: 1;
  min-width: 0;
}

.aub__hint {
  margin-left: var(--k-sp-2);
  color: var(--k-muted);
}
</style>
