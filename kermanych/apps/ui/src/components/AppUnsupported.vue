<template>
  <!-- Persistent and without a close control: this version no longer works with the shared
       cloud (decision 8 of docs/specs/2026-10-12-desktop-releases-and-updates.md). -->
  <KModal :model-value="upd.unsupported" persistent :title="t('appUpdate.unsupportedTitle')">
    <p>{{ t('appUpdate.unsupportedBody', { current: APP_VERSION, minimum: upd.minVersion ?? '' }) }}</p>
    <AppUpdateStatus :state="state" required />
    <template #controls>
      <!-- Nothing is on its way, so there is nothing to install: ask again rather than wait for the
           next hourly check. -->
      <KBtn
        v-if="state.phase === 'error' || state.phase === 'current' || check.busy.value"
        variant="primary"
        :loading="check.busy.value"
        @click="check.run()"
      >{{ t('appUpdate.retry') }}</KBtn>
      <KBtn v-else variant="primary" :disabled="state.phase !== 'ready'" @click="upd.install()">{{ t('appUpdate.install') }}</KBtn>
    </template>
  </KModal>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import KModal from 'components/kit/KModal.vue';
import KBtn from 'components/kit/KBtn.vue';
import AppUpdateStatus from 'components/AppUpdateStatus.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { APP_VERSION, useAppUpdate } from '../stores/app-update';

const { t } = useI18n();
const upd = useAppUpdate();
const { state } = storeToRefs(upd);
const check = useAsyncAction(() => upd.check());
</script>
