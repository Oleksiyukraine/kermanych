<template>
  <div class="k-ts" role="group" :aria-label="t('kit.toolShots.label', { n: names.length })">
    <template v-for="(name, i) in names" :key="name">
      <KImageThumb
        v-if="urls[i]"
        :src="urls[i]!"
        :alt="t('kit.toolShots.alt', { n: i + 1 })"
        :group="shown"
        :index="shown.indexOf(urls[i]!)"
        cover
        class="k-ts__img"
      />
      <span v-else-if="failed[i]" class="k-ts__img k-ts__missing">{{ t('kit.toolShots.missing') }}</span>
      <KSkeleton v-else-if="phase === 'skeleton'" variant="block" width="112px" height="72px" class="k-ts__img" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { shotUrl } from '../../lib/shot-urls';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KImageThumb from './KImageThumb.vue';
import KSkeleton from './KSkeleton.vue';

// The screenshots a tool row's result carried (docs/specs/2026-12-18-agent-screenshots.md): a
// strip of thumbnails under the row, shown without expanding it; a click opens the viewer, whose
// ← / → walk the row's other shots. Each is a Blob fetched once per session (lib/shot-urls.ts);
// a shot the api no longer has reads «знімок недоступний» instead of a broken image.
const props = defineProps<{ sessionId: string; names: readonly string[] }>();

const { t } = useI18n();
const urls = ref<(string | undefined)[]>([]);
const failed = ref<boolean[]>([]);
const shown = computed(() => urls.value.filter((u): u is string => !!u));
const phase = useLoadPhase(() => props.names.some((_, i) => !urls.value[i] && !failed.value[i]));

// The log renders rows index-keyed, so one instance is rebound to another call: an answer for the
// names it showed before is dropped.
let generation = 0;
watch(
  () => `${props.sessionId}|${props.names.join(',')}`,
  () => {
    const mine = ++generation;
    urls.value = props.names.map(() => undefined);
    failed.value = props.names.map(() => false);
    props.names.forEach((name, i) => {
      shotUrl(props.sessionId, name).then(
        (url) => {
          if (mine === generation) urls.value[i] = url;
        },
        () => {
          if (mine === generation) failed.value[i] = true;
        },
      );
    });
  },
  { immediate: true },
);
</script>

<style scoped lang="scss">
.k-ts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-2);
  margin: 4px 0 8px 17px;
}
.k-ts__img {
  width: 112px;
  height: 72px;
  border: 1px solid var(--k-line);
}
.k-ts__missing {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  font-size: 11px;
  text-align: center;
  color: var(--k-muted);
}
</style>
