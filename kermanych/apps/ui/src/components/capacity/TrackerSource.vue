<template>
  <!-- Which tracker the numbers around it come from. Always shown once a tracker is connected:
       with one tracker there is nothing to pick, but «Jira or Plane?» still needs an answer.
       With both, the tracker name becomes the switch (stores/tracker.ts shares the pick between
       this screen and the Home tiles). `compact` (the Home tiles) moves the board/project
       name into the tip. -->
  <span v-if="kind && src.integration" v-tip="compact ? scope : undefined" class="tsrc">
    <span class="tsrc__label mono">{{ t('management.capacity.sourceLabel') }}</span>
    <KChipSelect
      v-if="src.available.length > 1"
      :model-value="kind"
      :options="TRACKER_SOURCE_OPTIONS"
      :title="t('management.capacity.source')"
      placement="down"
      @update:model-value="(v: string) => src.setKind(v)"
    />
    <strong v-else class="tsrc__kind">{{ kindLabel }}</strong>
    <span v-if="!compact" class="tsrc__scope mono">{{ scope }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import KChipSelect from 'components/kit/KChipSelect.vue';
import { useTrackerSource } from 'stores/tracker';
import { TRACKER_SOURCE_OPTIONS, trackerSourceScope } from '../../lib/tracker-source';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const { t } = useI18n();
const src = useTrackerSource();

const kind = computed(() => src.kind);
const kindLabel = computed(() => TRACKER_SOURCE_OPTIONS.find((o) => o.value === kind.value)?.label ?? '');
const scope = computed(() => (src.integration ? trackerSourceScope(src.integration) : ''));
</script>

<style scoped lang="scss">
.tsrc {
  display: inline-flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
}

.tsrc__label {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.tsrc__kind {
  font-size: var(--k-fs-sm);
  font-weight: 600;
  color: var(--k-text);
}

.tsrc__scope {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
