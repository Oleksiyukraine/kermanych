<template>
  <!-- «⚙ Налаштування тестування» in the centre of «Тестування», like the scenario editor. -->
  <section class="tss">
    <div class="tss__bar">
      <span class="tss__name">{{ t('testing.settings.title') }}</span>
      <div class="tss__actions">
        <KBtn variant="ghost" :disabled="save.busy.value" @click="emit('close')">{{ t('testing.settings.close') }}</KBtn>
        <KBtn v-if="phase === 'ready' && draft" variant="ghost" :disabled="!dirty || save.busy.value" @click="cancel">{{ t('testing.settings.cancel') }}</KBtn>
        <KBtn v-if="phase === 'ready' && draft" variant="primary" :disabled="!dirty" :loading="save.busy.value" @click="save.run()">{{ t('testing.settings.save') }}</KBtn>
      </div>
    </div>

    <div class="tss__body">
      <p class="tss__lead">{{ t('testing.settings.lead') }}</p>

      <p v-if="loadError" class="tss__error mono" role="alert">{{ t('testing.settings.loadFailed', { error: loadError }) }}</p>
      <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="6" />
      <form v-else-if="phase === 'ready' && draft" class="tss__form" :inert="save.busy.value || undefined" @submit.prevent="save.run()">
        <!-- АКАУНТИ — in the order the tester sees them. The agent gets names, logins and notes;
             a password is typed by Kermanych itself (browser_type_credential). -->
        <p class="tss__label mono">{{ t('testing.settings.accounts') }}</p>
        <ol v-if="draft.accounts.length" class="tss__accounts">
          <li v-for="(acc, i) in draft.accounts" :key="keyOf(acc)" class="tss__account">
            <div class="tss__grid">
              <KField v-model="acc.name" :label="t('testing.settings.name')" :placeholder="t('testing.settings.namePlaceholder')" />
              <KField v-model="acc.login" :label="t('testing.settings.login')" />
              <div class="tss__secret">
                <KField v-model="acc.password" :label="t('testing.settings.password')" :type="shown.has(keyOf(acc)) ? 'text' : 'password'" />
                <button type="button" class="tss__link" @click="toggleShown(acc)">
                  {{ shown.has(keyOf(acc)) ? t('testing.settings.hide') : t('testing.settings.show') }}
                </button>
              </div>
              <KField v-model="acc.note" :label="t('testing.settings.note')" :placeholder="t('testing.settings.notePlaceholder')" />
            </div>
            <div class="tss__account-actions">
              <KIconButton :title="t('testing.settings.moveUp')" :disabled="i === 0" @click="move(i, -1)">↑</KIconButton>
              <KIconButton :title="t('testing.settings.moveDown')" :disabled="i === draft.accounts.length - 1" @click="move(i, 1)">↓</KIconButton>
              <KIconButton :title="t('testing.settings.remove')" @click="remove(i)">✕</KIconButton>
            </div>
          </li>
        </ol>
        <p v-else class="tss__hint">{{ t('testing.settings.noAccounts') }}</p>
        <div class="tss__add">
          <KBtn variant="ghost" @click="add">{{ t('testing.settings.add') }}</KBtn>
        </div>

        <div class="tss__path">
          <KField v-model="draft.loginPath" :label="t('testing.settings.loginPath')" :placeholder="loginPathPlaceholder" />
          <p class="tss__hint">{{ loginPathHint }}</p>
        </div>
        <KField v-model="draft.notes" :label="t('testing.settings.notes')" :placeholder="t('testing.settings.notesPlaceholder')" multiline :rows="4" />
        <!-- What a run starts on (docs/specs/2026-11-18-faster-tester-runs.md, decision 2). Empty is
             Kermanych's fast default, named in the first row of each list. -->
        <div class="tss__run">
          <KSelect :model-value="draft.model" :label="t('testing.settings.model')" :options="modelPick" :loading="store.modelsLoading" searchable @update:model-value="pickModel" />
          <KSelect :model-value="draft.effort" :label="t('testing.settings.effort')" :options="effortPick" @update:model-value="pickEffort" />
        </div>
        <ModelCatalogNote />
        <p class="tss__hint">{{ t('testing.settings.runHint') }}</p>

        <p v-if="saveError" class="tss__error" role="alert">{{ saveError }}</p>
        <p v-else-if="dirty" class="tss__hint">{{ t('testing.settings.unsaved') }}</p>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
// «Тестування» → «⚙ Налаштування тестування» (docs/specs/2026-12-03-testing-settings-on-testing-page.md;
// the settings themselves: docs/specs/2026-11-04-qa-tester-agent.md, decisions 4, 5 and 14).
// Machine-local settings of THIS project — accounts the testers log in with, the sign-in path, free
// notes, the model and effort — read from and saved to the local api (SQLite), never the cloud.
// Both «Тестувальник» and «Тестування за сценарієм» use them, and «Увійти як» offers the accounts.
// An explicit Save/Cancel form: a half-typed account must not be written as it is typed. The page
// asks before leaving it with unsaved changes (`dirty`).
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { isThinkingLevel, platformHasDevice, TESTER_DEFAULT_EFFORT, TESTER_DEFAULT_MODEL, type TesterAccount, type TesterSettings } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { EFFORT_OPTIONS, effortLabelKey } from '../../lib/effort';
import { effortOptions, modelOptions } from '../../lib/models';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import KSelect from 'components/kit/KSelect.vue';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ close: []; dirty: [dirty: boolean] }>();

const { t } = useI18n();
const store = useOrchestrator();

// «Сторінка входу» is a path in a web project and a deep link in a Mobile one
// (docs/specs/2026-11-04-tester-mobile-device.md, decision 5).
const deepLink = computed(() => platformHasDevice(store.projects.find((p) => p.id === props.projectId)?.platform));
const loginPathPlaceholder = computed(() => t(deepLink.value ? 'testing.settings.loginPathPlaceholderDevice' : 'testing.settings.loginPathPlaceholder'));
const loginPathHint = computed(() => t(deepLink.value ? 'testing.settings.loginPathHintDevice' : 'testing.settings.loginPathHint'));

// `saved`: what the api holds; `draft`: the form. Both undefined until the read for the
// current project answers.
const saved = ref<TesterSettings | undefined>(undefined);
const draft = ref<TesterSettings | undefined>(undefined);
const loadError = ref('');
const saveError = ref('');
const phase = useLoadPhase(() => !saved.value && !loadError.value);

const copy = (s: TesterSettings): TesterSettings => ({ ...s, accounts: s.accounts.map((a) => ({ ...a })) });
const dirty = computed(() => !!draft.value && !!saved.value && JSON.stringify(draft.value) !== JSON.stringify(saved.value));
watch(dirty, (d) => emit('dirty', d), { immediate: true });

// The model and effort pickers: the machine's catalogue behind a «default» row that names the
// fast pair a run gets when nothing is chosen. The efforts are those the effective model admits.
const modelPick = computed(() => {
  const name = store.models.find((m) => m.id === TESTER_DEFAULT_MODEL)?.name ?? TESTER_DEFAULT_MODEL;
  return [{ value: '', label: t('testing.settings.defaultOption', { name }) }, ...modelOptions(store.models)];
});
const allowedEfforts = computed(() => effortOptions(store.models, draft.value?.model || TESTER_DEFAULT_MODEL));
const effortPick = computed(() => [
  { value: '', label: t('testing.settings.defaultOption', { name: t(effortLabelKey(TESTER_DEFAULT_EFFORT)) }) },
  ...EFFORT_OPTIONS.filter((o) => allowedEfforts.value.includes(o.value)).map((o) => ({ value: o.value, label: t(o.labelKey) })),
]);
// A model picked that does not admit the chosen effort drops it back to the default.
function pickModel(model: string): void {
  if (!draft.value) return;
  draft.value.model = model;
  if (draft.value.effort && !effortOptions(store.models, model || TESTER_DEFAULT_MODEL).includes(draft.value.effort)) draft.value.effort = '';
}
function pickEffort(effort: string): void {
  if (draft.value) draft.value.effort = isThinkingLevel(effort) ? effort : '';
}

// A new account has no id until the api assigns one, so rows are keyed by object identity.
const keys = new WeakMap<TesterAccount, number>();
let nextKey = 0;
function keyOf(acc: TesterAccount): number {
  let k = keys.get(acc);
  if (k === undefined) {
    k = nextKey++;
    keys.set(acc, k);
  }
  return k;
}

// Which rows show their password in clear text. Forgotten on reload: masked is the default.
const shown = reactive(new Set<number>());
function toggleShown(acc: TesterAccount): void {
  const k = keyOf(acc);
  if (shown.has(k)) shown.delete(k);
  else shown.add(k);
}

watch(
  () => props.projectId,
  async (projectId) => {
    saved.value = undefined;
    draft.value = undefined;
    loadError.value = '';
    saveError.value = '';
    shown.clear();
    try {
      const res = await store.getTesterSettings(projectId);
      // A late reply for a project the operator has since left must not paint here.
      if (projectId !== props.projectId) return;
      saved.value = res;
      draft.value = copy(res);
    } catch (e) {
      if (projectId === props.projectId) loadError.value = errorText(e);
    }
  },
  { immediate: true },
);

function add(): void {
  draft.value?.accounts.push({ id: '', name: '', login: '', password: '', note: '' });
}

function remove(i: number): void {
  draft.value?.accounts.splice(i, 1);
}

function move(i: number, by: -1 | 1): void {
  const list = draft.value?.accounts;
  const j = i + by;
  if (!list || j < 0 || j >= list.length) return;
  const [acc] = list.splice(i, 1);
  list.splice(j, 0, acc!);
}

function cancel(): void {
  if (saved.value) draft.value = copy(saved.value);
  saveError.value = '';
}

// The api trims, drops accounts without a name or login and assigns ids; the form then shows
// exactly what is stored. The error stays inside the form (README → Async states).
const save = useAsyncAction(
  async () => {
    const projectId = props.projectId;
    if (!draft.value) return;
    saveError.value = '';
    const res = await store.putTesterSettings(projectId, draft.value);
    if (projectId !== props.projectId) return;
    saved.value = res;
    draft.value = copy(res);
    store.notify(t('testing.settings.saved'), 'info');
  },
  { onError: (e) => (saveError.value = errorText(e)) },
);
</script>

<style scoped lang="scss">
.tss {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.tss__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 8px 4px 16px;
  border-bottom: 2px solid var(--k-line-strong);
  flex-wrap: wrap;
}

.tss__name {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tss__actions { display: flex; gap: 6px; }

.tss__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 900px;
}

.tss__lead { margin: 0; font-size: 13px; line-height: 1.5; color: var(--k-muted); }
.tss__form { display: grid; gap: 12px; }
.tss__label { margin: 8px 0 0; font-size: var(--k-fs-xs); letter-spacing: 0.04em; color: var(--k-faint); }
.tss__hint { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--k-muted); }
.tss__error { margin: 0; font-size: var(--k-fs-sm); color: var(--k-danger); overflow-wrap: anywhere; }
.tss__accounts { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.tss__account {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 8px 10px;
  background: var(--k-surface2);
  border-radius: var(--k-r);
}
.tss__grid { flex: 1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; }
.tss__secret { display: grid; gap: 2px; }
.tss__account-actions { display: flex; flex-direction: column; gap: 2px; padding-top: 20px; }
.tss__add { display: flex; }
.tss__path { display: grid; gap: 4px; max-width: 320px; }
.tss__run { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 8px 12px; max-width: 760px; }
.tss__link {
  justify-self: start;
  padding: 0;
  font: inherit;
  font-size: 11px;
  color: var(--k-accent);
  background: none;
  border: 0;
  cursor: pointer;
}
</style>
