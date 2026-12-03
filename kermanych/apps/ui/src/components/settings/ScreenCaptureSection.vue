<template>
  <!-- «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md): the global shortcut, the
       ⌥-flick and what this machine still needs for them. Applies on click, no save bar, like the
       ЦУК gesture above it: these are this machine's settings (main keeps them in userData). -->
  <div class="sc">
    <span class="sc__label">{{ t('settings.capture.title') }}</span>
    <p class="sc__note">{{ t('settings.capture.note') }}</p>
    <KSkeleton v-if="phase === 'skeleton'" variant="lines" :rows="3" />
    <template v-else-if="phase === 'ready' && state">
      <!-- ── Shortcut ─────────────────────────────────────────────────── -->
      <div class="sc__row">
        <span class="sc__name">{{ t('settings.capture.shortcut') }}</span>
        <KTag v-if="recording">{{ t('settings.capture.recording') }}</KTag>
        <KTag v-else>{{ state.shortcut ? acceleratorLabel(state.shortcut, mac) : t('settings.capture.noShortcut') }}</KTag>
        <KBtn v-if="!recording" variant="ghost" :loading="save.busy.value" @click="recording = true">{{ t('settings.capture.change') }}</KBtn>
        <KBtn v-else variant="ghost" @click="recording = false">{{ t('settings.capture.cancel') }}</KBtn>
        <KBtn v-if="state.shortcut && !recording" variant="ghost" :loading="save.busy.value" @click="save.run({ shortcut: null })">{{ t('settings.capture.clear') }}</KBtn>
      </div>
      <p v-if="recording" class="sc__note">{{ t('settings.capture.recordingNote') }}</p>
      <p v-else-if="state.shortcut && state.shortcutError" class="sc__warn" role="alert">{{ t('settings.capture.shortcutTaken') }}</p>

      <!-- ── Gesture ──────────────────────────────────────────────────── -->
      <div class="sc__group">
        <KCheckbox
          :model-value="gesturePick.value.value"
          :loading="gesturePick.pending.value"
          :label="t('settings.capture.gesture')"
          @update:model-value="gesturePick.set"
        />
        <p class="sc__note">{{ t('settings.capture.gestureNote') }}</p>
        <p v-if="state.gestureBlock" class="sc__warn">{{ t(`settings.capture.block.${state.gestureBlock}`) }}</p>
      </div>

      <!-- ── macOS permissions (decision 6): asked only from here ─────── -->
      <ul v-if="state.platform === 'mac'" class="sc__checks">
        <li class="sc__check">
          <span class="sc__mark" :class="state.screen === 'granted' ? 'sc__mark--ok' : 'sc__mark--bad'" aria-hidden="true">{{ state.screen === 'granted' ? '✓' : '✗' }}</span>
          <div class="sc__check-body">
            <span>{{ t('settings.capture.screen') }}</span>
            <p class="sc__note">{{ t('settings.capture.screenNote') }}</p>
          </div>
          <KBtn v-if="state.screen !== 'granted'" variant="ghost" :loading="ask.busy.value" @click="ask.run('screen')">{{ t('settings.capture.allow') }}</KBtn>
        </li>
        <li class="sc__check">
          <span class="sc__mark" :class="state.accessibility === 'granted' ? 'sc__mark--ok' : 'sc__mark--bad'" aria-hidden="true">{{ state.accessibility === 'granted' ? '✓' : '✗' }}</span>
          <div class="sc__check-body">
            <span>{{ t('settings.capture.accessibility') }}</span>
            <p class="sc__note">{{ t('settings.capture.accessibilityNote') }}</p>
          </div>
          <KBtn v-if="state.accessibility !== 'granted'" variant="ghost" :loading="ask.busy.value" @click="ask.run('accessibility')">{{ t('settings.capture.allow') }}</KBtn>
        </li>
      </ul>

      <!-- ── Linux: which program draws the selection (decision 7) ────── -->
      <template v-else-if="state.platform === 'linux'">
        <p v-if="state.tool" class="sc__note">{{ t('settings.capture.tool', { tool: state.tool }) }}</p>
        <p v-else class="sc__warn" role="alert">{{ t('settings.capture.noTool', { tools: state.tools.join(', ') }) }}</p>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { acceleratorFromKey, acceleratorLabel } from '../../lib/screen-capture';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useOptimisticValue } from '../../composables/useOptimisticValue';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KTag from 'components/kit/KTag.vue';

// The host renders this only where the bridge exists (the desktop app).
const bridge = window.kermanych!.capture!;
const { t } = useI18n();
const mac = /Mac/.test(navigator.platform);

const state = ref<KermanychCaptureState>();
const phase = useLoadPhase(() => state.value === undefined);
async function refresh(): Promise<void> {
  state.value = await bridge.state();
}

const save = useAsyncAction(async (patch: { shortcut: string | null }) => {
  state.value = await bridge.set(patch);
});
const gesturePick = useOptimisticValue(
  () => state.value?.gesture ?? false,
  async (next: boolean) => {
    state.value = await bridge.set({ gesture: next });
  },
);
// «Дозволити»: the system prompt or the Privacy pane opens; the state is read again when the
// operator comes back to the window.
const ask = useAsyncAction(async (permission: 'accessibility' | 'screen') => {
  state.value = await bridge.request(permission);
});

// Recording a new shortcut: the next key press with a modifier (or an F-key) is the shortcut;
// Esc cancels. Captured before anything else on the page sees the keys.
const recording = ref(false);
function onRecordKey(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    recording.value = false;
    return;
  }
  const accel = acceleratorFromKey(e, mac);
  if (!accel) return;
  recording.value = false;
  void save.run({ shortcut: accel });
}
watch(recording, (on) => {
  if (on) window.addEventListener('keydown', onRecordKey, true);
  else window.removeEventListener('keydown', onRecordKey, true);
});

// Back from System Settings: a permission may have been granted meanwhile.
function onFocus(): void {
  void refresh();
}
onMounted(() => {
  void refresh();
  window.addEventListener('focus', onFocus);
});
onBeforeUnmount(() => {
  window.removeEventListener('focus', onFocus);
  window.removeEventListener('keydown', onRecordKey, true);
});
</script>

<style scoped lang="scss">
// The settings pane's column (SettingsPage .set__group / .set__note), restated because those
// rules are scoped to the page.
.sc { display: flex; flex-direction: column; gap: 10px; }
.sc__group { display: flex; flex-direction: column; gap: 6px; }
.sc__label { font-family: var(--k-font-ui); font-size: var(--k-fs-base); color: var(--k-text); }
.sc__note { margin: 0; font-size: var(--k-fs-sm); line-height: 1.5; color: var(--k-faint); }
.sc__warn { margin: 0; font-size: var(--k-fs-sm); line-height: 1.5; color: var(--k-warning); }
.sc__row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sc__name { font-size: var(--k-fs-base); color: var(--k-muted); }
.sc__checks { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
.sc__check { display: flex; align-items: flex-start; gap: 10px; font-size: var(--k-fs-base); }
.sc__check-body { display: flex; flex: 1; flex-direction: column; gap: 4px; min-width: 0; }
.sc__mark { flex: none; width: 14px; font-weight: var(--k-fw-medium); }
.sc__mark--ok { color: var(--k-success); }
.sc__mark--bad { color: var(--k-danger); }
</style>
