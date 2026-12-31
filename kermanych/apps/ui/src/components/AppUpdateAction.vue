<template>
  <AppUpdateRestart v-if="state.phase === 'ready'" />
  <KBtn
    v-else
    :loading="check.busy.value || state.phase === 'checking'"
    :disabled="state.phase === 'downloading' || state.phase === 'manual'"
    @click="check.run()"
  >{{ t(state.phase === 'error' ? 'appUpdate.retry' : 'appUpdate.check') }}</KBtn>
</template>

<script setup lang="ts">
// The one update button of Settings → «Загальне»: check, try again or restart, by what the updater
// is at. AppUpdateStatus says the rest in words.
import { useI18n } from 'vue-i18n';
import { useAsyncAction } from '../composables/useAsyncAction';
import KBtn from 'components/kit/KBtn.vue';
import AppUpdateRestart from 'components/AppUpdateRestart.vue';
import { useAppUpdate } from '../stores/app-update';

defineProps<{ state: KermanychUpdateState }>();

const { t } = useI18n();
const upd = useAppUpdate();
const check = useAsyncAction(() => upd.check());
</script>
