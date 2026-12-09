<template>
  <q-dialog
    :model-value="!!view"
    maximized
    transition-show="fade"
    transition-hide="fade"
    @update:model-value="(open: boolean) => { if (!open) closeImageView(); }"
  >
    <div v-if="shown" class="k-image-viewer" :aria-label="t('kit.imageViewer.label')" @click.self="closeImageView">
      <!-- Pinch or ⌘-scroll to zoom inside the fitted frame, drag to move, double-click to fit
           (usePanZoom's `inline` stage: it never shrinks below the fit). -->
      <div ref="stageEl" class="k-image-viewer__stage" data-pz-stage="inline" v-on="panZoom.listeners">
        <img
          class="k-image-viewer__img"
          :src="shown.images[shown.index]"
          :alt="t('kit.imageViewer.alt', { n: shown.index + 1, total: shown.images.length })"
          draggable="false"
        />
      </div>
      <KIconButton class="k-image-viewer__close" :title="t('kit.imageViewer.close')" @click="closeImageView">✕</KIconButton>
      <template v-if="shown.images.length > 1">
        <button
          type="button"
          class="k-image-viewer__nav k-image-viewer__nav--prev"
          v-tip="t('kit.imageViewer.prev')"
          :aria-label="t('kit.imageViewer.prev')"
          @click="stepImageView(-1)"
        >
          <KIcon name="chevronLeft" />
        </button>
        <button
          type="button"
          class="k-image-viewer__nav k-image-viewer__nav--next"
          v-tip="t('kit.imageViewer.next')"
          :aria-label="t('kit.imageViewer.next')"
          @click="stepImageView(1)"
        >
          <KIcon name="chevronRight" />
        </button>
        <span class="k-image-viewer__count mono">
          {{ t('kit.imageViewer.count', { n: shown.index + 1, total: shown.images.length }) }}
        </span>
      </template>
    </div>
  </q-dialog>
</template>

<script setup lang="ts">
// The dialog behind lib/image-viewer.ts `viewImage` — mounted once, in MainLayout. A maximized
// QDialog: Esc closes it (only the topmost dialog, so the task form under it stays open), and
// being role="dialog" it parks the session browser's native view while it is open. A click on
// the dark field around the picture closes it too; ← / → step through the group.
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { QDialog } from 'quasar';
import { useI18n } from 'vue-i18n';
import { usePanZoom } from '../../composables/usePanZoom';
import { closeImageView, imageView, stepImageView, type ImageView } from '../../lib/image-viewer';
import KIcon from './KIcon.vue';
import KIconButton from './KIconButton.vue';

const { t } = useI18n();

const view = imageView;
// The last view, kept through the fade-out so the picture does not blank while it leaves.
const shown = shallowRef<ImageView | null>(null);
const stageEl = ref<HTMLElement | null>(null);
const panZoom = usePanZoom();

function onKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowLeft') stepImageView(-1);
  else if (e.key === 'ArrowRight') stepImageView(1);
  else return;
  e.preventDefault();
}

watch(view, (v, prev) => {
  if (v) shown.value = v;
  // A new picture opens at fit, not at the zoom the previous one was left in.
  panZoom.reset(stageEl.value);
  if (v && !prev) document.addEventListener('keydown', onKey);
  else if (!v && prev) document.removeEventListener('keydown', onKey);
});

onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<style scoped lang="scss">
.k-image-viewer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, #000 88%, transparent);
}

// Exactly the fitted picture's box: the zoomed picture is clipped to it.
.k-image-viewer__stage {
  overflow: hidden;
  line-height: 0;
  touch-action: pan-x pan-y;

  &[data-panzoom='zoomed'] {
    cursor: grab;
  }

  &[data-panzoom='dragging'] {
    cursor: grabbing;
  }
}

// Natural size when it fits, else scaled down to the screen less room for the controls.
.k-image-viewer__img {
  display: block;
  max-width: calc(100vw - 128px);
  max-height: calc(100vh - 96px);
  transform-origin: 0 0;
  user-select: none;
  box-shadow: var(--k-shadow-modal);
}

.k-image-viewer__close {
  position: absolute;
  top: 16px;
  right: 16px;
  background: var(--k-bg);
}

.k-image-viewer__nav {
  position: absolute;
  top: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  transform: translateY(-50%);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: var(--k-bg);
  color: var(--k-muted);
  cursor: pointer;

  &:hover {
    border-color: var(--k-text);
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.k-image-viewer__nav--prev {
  left: 16px;
}

.k-image-viewer__nav--next {
  right: 16px;
}

.k-image-viewer__count {
  position: absolute;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}
</style>
