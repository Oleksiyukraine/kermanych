<template>
  <component :is="embedded ? 'div' : 'main'" class="set" :class="{ 'set--embedded': embedded }">
    <!-- CATEGORY RAIL — the sections of ONE scope. -->
    <aside class="set__rail">
      <div class="set__rail-head">
        <h2 v-if="railTitle" class="set__rail-title">{{ railTitle }}</h2>
        <p v-for="hint in hints" :key="hint" class="set__hint">{{ hint }}</p>
      </div>
      <nav class="set__cats" :aria-label="t('settings.rail.categoriesAria', { scope: t(`settings.scope.${scope}`) })">
        <button
          v-for="c in categories"
          :key="c.key"
          type="button"
          class="set__cat"
          :class="{ 'set__cat--on': c.key === section, 'set__cat--danger': c.danger }"
          :aria-current="c.key === section ? 'page' : undefined"
          @click="emit('update:section', c.key)"
        >
          <span class="set__cat-text">
            <span class="set__cat-label">{{ t(`settings.categories.${c.key}.label`) }}</span>
            <span class="set__cat-sub">{{ t(`settings.categories.${c.key}.sub`) }}</span>
          </span>
          <KCount v-if="badges?.[c.key] !== undefined" :value="badges[c.key]!" />
        </button>
      </nav>
    </aside>

    <!-- CONTENT PANE — heading, the section itself, and the save bar docked to the
         foot. The bar is the ONLY way a draft reaches the server, so it lives
         outside the scroll area: a change made at the top of a long section must
         not need scrolling to be saved. -->
    <section class="set__pane">
      <header class="set__head">
        <div class="set__head-text">
          <component :is="embedded ? 'h4' : 'h1'" class="set__title">{{ t(`settings.categories.${section}.label`) }}</component>
          <p class="set__blurb">{{ t(`settings.categories.${section}.blurb`) }}</p>
        </div>
        <span v-if="stateful" class="set__saved" :class="{ 'set__saved--dirty': dirty > 0 }">{{
          dirty > 0 ? t('settings.head.unsaved') : t('settings.head.saved')
        }}</span>
      </header>

      <div ref="bodyEl" class="set__body">
        <slot />
      </div>

      <!-- Outside the scroll area like the bar under it: a refused save has to be seen from
           wherever in a long section ⌘S was pressed. -->
      <p v-if="error" class="set__pane-error" role="alert">{{ error }}</p>

      <!-- SAVE BAR — appears only with something to save, so it is never furniture. -->
      <div v-if="dirty > 0" class="set__bar">
        <span class="set__bar-dot" aria-hidden="true"></span>
        <span class="set__bar-text">
          {{ dirty === 1 ? t('settings.bar.oneField') : t('settings.bar.manyFields', { count: dirty }) }}
        </span>
        <KBtn variant="ghost" :disabled="saving" @click="askDiscard">{{ t('settings.bar.discard') }}</KBtn>
        <KBtn variant="primary" :loading="saving" @click="emit('save')">
          {{ saving ? t('settings.bar.saving') : t('settings.bar.save') }}
        </KBtn>
      </div>
    </section>
  </component>
</template>

<script setup lang="ts">
// The two columns every settings scope is drawn in: its sections on the left, the open one on the
// right, the save bar at the foot. The app screen (pages/SettingsPage.vue) fills the work area
// with it; the project and workspace panels fill the modal (`embedded`). It owns no data: the
// caller says how many fields are dirty and does the saving.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { confirmAction } from '../../lib/confirm';
import { settingsCategories, type SettingsScope } from '../../lib/settings';
import KBtn from 'components/kit/KBtn.vue';
import KCount from 'components/kit/KCount.vue';

const props = defineProps<{
  scope: SettingsScope;
  /** The open category's key. */
  section: string;
  /** What these settings apply to, above the sections. */
  hints: readonly string[];
  railTitle?: string;
  /** Counts beside a section's name, by its key. */
  badges?: Readonly<Record<string, number | undefined>>;
  /** Whether the section has a saved state to report («збережено»); most app ones apply on click. */
  stateful?: boolean;
  dirty: number;
  saving: boolean;
  error?: string | null;
  embedded?: boolean;
}>();
const emit = defineEmits<{ 'update:section': [key: string]; save: []; discard: [] }>();

const { t } = useI18n();

const categories = computed(() => settingsCategories(props.scope));

// Another section starts at its top, not at the scroll position the last one was left at.
const bodyEl = ref<HTMLElement | null>(null);
watch(
  () => props.section,
  () => {
    if (bodyEl.value) bodyEl.value.scrollTop = 0;
  },
  { flush: 'post' },
);

// The save bar's «Відкинути» — unsaved edits are lost, so it asks first.
async function askDiscard(): Promise<void> {
  const ok = await confirmAction({
    title: t('confirmations.discardEdits.title'),
    message: t('confirmations.discardEdits.message'),
    confirmLabel: t('confirmations.label.discard'),
  });
  if (ok) emit('discard');
}

// ⌘S / Ctrl+S. On `window` because the bar is at the foot of the pane and the
// focus is wherever the operator was typing; `preventDefault` keeps the browser's
// own «save page» dialog out of an Electron window.
function onSaveKey(e: KeyboardEvent): void {
  if (e.key !== 's' || !(e.metaKey || e.ctrlKey)) return;
  if (props.dirty === 0) return;
  e.preventDefault();
  emit('save');
}
onMounted(() => window.addEventListener('keydown', onSaveKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onSaveKey));
</script>

<style scoped lang="scss">
.set {
  display: flex;
  gap: var(--k-sp-3);
  height: 100%; // the work area (MainLayout .shell__workarea), which the terminal panel shares
  min-height: 0;
  padding: var(--k-sp-4);
  background: var(--k-canvas);
  overflow: hidden;
}

// In the modal: one box, the columns split by a rule. A fixed height, so the modal does not jump
// from section to section; the second term is QDialog's own cap (the viewport less 48px) less the
// modal's head, below which the columns scroll instead of the modal.
.set--embedded {
  gap: 0;
  height: min(700px, calc(100vh - 116px));
  padding: 0;
  background: transparent;
}

// ── RAIL ────────────────────────────────────────────────────────────────────
.set__rail {
  flex: none;
  width: 280px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;

  .set--embedded & {
    width: 250px;
    background: transparent;
    border-width: 0 var(--k-rule-thin) 0 0;
    border-radius: 0;
  }
}

.set__rail-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.set__rail-title {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  line-height: 1.3;
  color: var(--k-text);
}

.set__hint {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.45;
  color: var(--k-faint);
}

.set__cats {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--k-sp-2);
}

// Two lines per row: the category and what is inside it. The sub-line is what
// makes the rail navigable without opening every pane — «Git Налаштування» alone
// does not say whether the commit conventions or the token are in there.
.set__cat {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-2) 10px;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--k-r);
  cursor: pointer;
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-surface2) 60%, transparent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.set__cat--on {
  background: var(--k-surface2);
}

.set__cat-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.set__cat-label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  .set__cat--on & {
    font-weight: var(--k-fw-semibold);
    color: var(--k-text);
  }

  .set__cat--danger & {
    color: var(--k-accent);
  }
}

.set__cat-sub {
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// ── PANE ────────────────────────────────────────────────────────────────────
.set__pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;

  .set--embedded & {
    background: transparent;
    border: 0;
    border-radius: 0;
  }
}

.set__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: var(--k-sp-3);
  padding: var(--k-sp-4) var(--k-sp-6) var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.set__head-text {
  flex: 1;
  min-width: 0;
}

// line-height: Quasar's global heading one is sized for a display heading.
.set__title {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-lg);
  font-weight: var(--k-fw-semibold);
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--k-text);
}

.set__blurb {
  margin: 4px 0 0;
  font-size: var(--k-fs-base);
  line-height: 1.5;
  color: var(--k-faint);
}

.set__saved {
  flex: none;
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
  background: color-mix(in srgb, var(--k-surface2) 55%, transparent);
  border-radius: var(--k-r-pill);
  padding: 4px 11px;
  white-space: nowrap;
}

// Unsaved work is a WARNING, not an error: nothing is broken, something is
// pending. Same colour the agent board uses for «waiting on you».
.set__saved--dirty {
  color: var(--k-warning);
}

.set__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--k-sp-6);
}

.set__pane-error {
  flex: none;
  margin: 0;
  padding: var(--k-sp-2) var(--k-sp-6);
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
  color: var(--k-accent);
  border-top: var(--k-rule-thin) solid var(--k-line);
}

// ── SAVE BAR ────────────────────────────────────────────────────────────────
.set__bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
  padding: 10px var(--k-sp-6);
  background: var(--k-surface);
  border-top: var(--k-rule-strong) solid var(--k-line-strong);
}

// The modal clips nothing itself, so the bar rounds the corner it sits in.
.set--embedded .set__bar {
  border-bottom-right-radius: var(--k-r-lg);
}

.set__bar-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--k-r-pill);
  background: var(--k-warning);
}

.set__bar-text {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-base);
  color: var(--k-text);
}
</style>
