<template>
  <button
    type="button"
    class="k-image-thumb"
    :class="{ 'k-image-thumb--cover': cover }"
    :aria-label="t('kit.imageViewer.open')"
    @click="open"
  >
    <img :src="src" :alt="alt" draggable="false" />
  </button>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { viewImage } from '../../lib/image-viewer';

// An attached image that opens full size on a click (lib/image-viewer.ts → KImageViewer).
// The caller's class lands on the button and sizes it: the picture keeps within the
// button's max-width / max-height, or — `cover` — fills a fixed tile, cropped. `group` is
// the whole set it belongs to, so ← / → in the viewer reach the rest; `index` is its place
// there (by default the first entry equal to `src`).
const props = defineProps<{
  src: string;
  alt: string;
  group?: readonly string[];
  index?: number;
  cover?: boolean;
}>();

const { t } = useI18n();

function open(): void {
  const group = props.group ?? [props.src];
  viewImage(group, props.index ?? Math.max(0, group.indexOf(props.src)));
}
</script>

<style scoped lang="scss">
.k-image-thumb {
  display: block;
  padding: 0;
  border: 0;
  background: none;
  line-height: 0;
  overflow: hidden;
  cursor: zoom-in;

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }

  img {
    display: block;
    max-width: inherit;
    max-height: inherit;
  }
}

.k-image-thumb--cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
