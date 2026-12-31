<template>
  <div v-if="text || required" class="aus" :role="state.phase === 'error' ? 'alert' : 'status'">
    <p v-if="text" class="aus__text" :class="{ 'aus__text--error': state.phase === 'error' }">{{ text }}</p>
    <a v-if="required || state.phase === 'error' || state.phase === 'manual'" class="aus__link" :href="RELEASES_URL" target="_blank" rel="noopener">{{
      t('appUpdate.openReleases')
    }}</a>
  </div>
</template>

<script setup lang="ts">
// What the updater is doing, in words (docs/specs/2026-12-31-update-check-and-errors.md): under the
// version in Settings → «Загальне», and in the blocking «Потрібне оновлення» window (`required`),
// where the running version is known to be too old and the manual download is always offered.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useNow } from '../composables/useNow';
import { relativeTime, renderTime } from '../lib/time';
import { RELEASES_URL } from '../stores/app-update';

const props = defineProps<{ state: KermanychUpdateState; required?: boolean }>();

const { t } = useI18n();
const now = useNow();

const text = computed(() => {
  const s = props.state;
  switch (s.phase) {
    case 'idle':
      return '';
    case 'manual':
      return t('appUpdate.manual');
    case 'checking':
      return t('appUpdate.checking');
    case 'current':
      return t(props.required ? 'appUpdate.requiredCurrent' : 'appUpdate.current', { time: renderTime(t, relativeTime(s.checkedAt, now.value)) });
    case 'downloading':
      return t('appUpdate.downloading', { version: s.version });
    case 'ready':
      return `${t('appUpdate.ready', { version: s.version })}. ${t('appUpdate.readyHint')}`;
    case 'error':
      return t(s.step === 'check' ? 'appUpdate.checkFailed' : 'appUpdate.downloadFailed', { error: s.message });
  }
});
</script>

<style scoped lang="scss">
.aus {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px var(--k-sp-2);
}

.aus__text {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.aus__text--error {
  color: var(--k-danger);
}

.aus__link {
  color: var(--k-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
