<template>
  <!-- Under every model picker while this machine lists no models: why the list is empty and the
       way to ask again. Without it the picker offers only «за замовчуванням» and looks broken. -->
  <div v-if="recheck.busy.value || (!store.modelsLoading && !store.models.length)" class="model-note" role="status">
    <p class="model-note__text">{{ t('common.omp.noModels', { reason }) }}</p>
    <KBtn :loading="recheck.busy.value" @click="recheck.run()">{{ t('common.omp.recheck') }}</KBtn>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import KBtn from 'components/kit/KBtn.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useOmpCheck } from '../stores/omp-check';
import { useOrchestrator } from '../stores/orchestrator';

const { t } = useI18n();
const store = useOrchestrator();
const ompCheck = useOmpCheck();

const reason = computed(() => t(ompCheck.code ? `errors.runtime_${ompCheck.code}` : 'common.omp.noModelsUnknown'));

// A check that finds omp working reads the catalog too, and the note goes away with it.
const recheck = useAsyncAction(() => ompCheck.recheck());
</script>

<style scoped lang="scss">
.model-note {
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
}

.model-note__text {
  flex: 1;
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-warning);
}
</style>
