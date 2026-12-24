<template>
  <!-- A scheduled task's form over the console (docs/specs/2026-12-22-schedule-projects-and-form.md,
       decision 4): a new task from «+» in «Розклад», or «Змінити» in a task's view. The projects
       are «Репозиторії»'s picker (decision 5), and none is a personal task. The kind is chosen
       once: an edit never changes it. -->
  <section class="stf" :aria-labelledby="headingId">
    <header class="stf__head">
      <button
        ref="backEl"
        class="stf__back mono"
        type="button"
        :aria-label="t('cuk.notifications.entry.close')"
        v-tip="t('cuk.notifications.entry.close')"
        @click="back"
      >←</button>
      <h2 :id="headingId" class="stf__title mono">{{ editing ? t('cuk.schedule.form.editTitle', { name: editing.name }) : t('cuk.schedule.form.newTitle') }}</h2>
    </header>

    <p v-if="id && !editing" class="stf__note" role="note">{{ t('cuk.schedule.detail.gone') }}</p>
    <form v-else class="stf__body" @submit.prevent="save.run()">
      <div class="stf__row">
        <span class="stf__label mono">{{ t('cuk.card.type') }}</span>
        <KToggle
          v-if="!editing"
          :options="kindLabels"
          :model-value="t(`cuk.schedule.kind.${form.kind}`)"
          @update:model-value="form.kind = $event === kindLabels[1] ? 'agent' : 'reminder'"
        />
        <span v-else class="stf__fixed">{{ t(`cuk.schedule.kind.${form.kind}`) }}</span>
      </div>

      <KField v-model="form.name" :label="t('cuk.card.name')" :placeholder="t('cuk.schedule.form.namePlaceholder')" />
      <KField
        v-model="form.prompt"
        multiline
        :rows="4"
        :label="t(form.kind === 'reminder' ? 'cuk.card.reminderText' : 'cuk.card.prompt')"
        :placeholder="t(form.kind === 'reminder' ? 'cuk.schedule.form.reminderPlaceholder' : 'cuk.schedule.form.promptPlaceholder')"
      />

      <div class="stf__field">
        <div class="stf__label-group">
          <span class="stf__label mono">{{ t('cuk.card.projects') }}</span>
          <KInfoTip :text="t(form.kind === 'agent' ? 'cuk.schedule.form.projectsAgentTip' : 'cuk.schedule.form.projectsReminderTip')" />
        </div>
        <KSelect
          multiple
          :values="form.projectIds"
          :options="projectOptions"
          :summary="projectsSummary"
          :loading="!projects.listRead && !local.projects.length"
          @update:values="onProjects"
        />
      </div>

      <div class="stf__field">
        <span class="stf__label mono">{{ t('cuk.card.when') }}</span>
        <div class="stf__when">
          <KSelect :model-value="form.type" :options="typeOptions" @update:model-value="form.type = $event as ScheduleType" />
          <template v-if="form.type === 'once'">
            <KDateField v-model="form.date" :now-ms="nowMs" />
            <KField v-model="form.time" type="time" />
          </template>
          <template v-else-if="form.type === 'hourly'">
            <KSelect :model-value="String(form.every)" :options="everyOptions" @update:model-value="form.every = Number($event)" />
            <KSelect :model-value="String(form.minute)" :options="minuteOptions" searchable @update:model-value="form.minute = Number($event)" />
          </template>
          <template v-else>
            <KSelect v-if="form.type === 'monthly'" :model-value="String(form.day)" :options="dayOptions" searchable @update:model-value="form.day = Number($event)" />
            <KField v-model="form.time" type="time" />
          </template>
        </div>
        <div v-if="form.type === 'weekly'" class="stf__days" role="group" :aria-label="t('cuk.schedule.form.days')">
          <button
            v-for="d in weekdays"
            :key="d.value"
            type="button"
            class="stf__day mono"
            :class="{ 'stf__day--on': form.days.includes(d.value) }"
            :aria-pressed="form.days.includes(d.value)"
            @click="toggleDay(d.value)"
          >{{ d.label }}</button>
        </div>
        <p class="stf__hint mono">{{ preview }}</p>
      </div>

      <template v-if="form.kind === 'agent'">
        <div class="stf__field">
          <span class="stf__label mono">{{ t('cuk.card.skills') }}</span>
          <KSelect
            multiple
            :values="form.skills"
            :options="skillOptions"
            :summary="form.skills.length ? form.skills.join(', ') : t('cuk.card.noSkills')"
            :loading="loadSkills.busy.value"
            @update:values="form.skills = $event"
          />
        </div>
        <div class="stf__field">
          <span class="stf__label mono">{{ t('cuk.card.model') }}</span>
          <KSelect :model-value="form.model" :options="modelPick" :loading="local.modelsLoading" searchable @update:model-value="form.model = $event" />
          <ModelCatalogNote />
        </div>
      </template>
    </form>

    <!-- The api's refusal sits beside the buttons, not at the end of a scrolled form. -->
    <footer v-if="!id || editing" class="stf__controls">
      <p v-if="error" class="stf__error" role="alert">{{ error }}</p>
      <KBtn variant="ghost" :disabled="save.busy.value" @click="back">{{ t('cuk.card.cancel') }}</KBtn>
      <KBtn variant="primary" :loading="save.busy.value" :disabled="!ready" @click="save.run()">
        {{ editing ? t('cuk.schedule.form.save') : t('cuk.schedule.form.create') }}
      </KBtn>
    </footer>
  </section>
</template>

<script setup lang="ts">
// Rendered by AssistantLauncher over the console while `notification-center.form` is set. Saving
// goes through stores/schedules.ts; the api validates (an unknown project, projects of two
// workspaces, a «once» in the past) and its refusal shows above the buttons. A saved task opens
// in its view.
import { computed, nextTick, onMounted, reactive, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { describeSchedule, nextOccurrences, type ScheduleType, type Weekday } from '@kermanych/core';
import { useSchedules } from 'stores/schedules';
import { useProjects } from 'stores/projects';
import { useOrchestrator } from 'stores/orchestrator';
import { useCukChat } from 'stores/cuk-chat';
import { useNotificationCenter } from 'stores/notification-center';
import { useAsyncAction, errorText } from '../../composables/useAsyncAction';
import {
  formatFiring,
  machineTimeZone,
  scheduleFormDraft,
  scheduleFormOf,
  scheduleFormPatch,
  scheduleFormReady,
  scheduleSpecOf,
} from '../../lib/schedules';
import { pickRepos, repoNames, repoOptions } from '../../lib/task-repos';
import { modelOptions } from '../../lib/models';
import { locale as localeRef } from '../../lib/locale';
import KBtn from 'components/kit/KBtn.vue';
import KField from 'components/kit/KField.vue';
import KSelect from 'components/kit/KSelect.vue';
import ModelCatalogNote from 'components/ModelCatalogNote.vue';
import KToggle from 'components/kit/KToggle.vue';
import KDateField from 'components/kit/KDateField.vue';
import KInfoTip from 'components/kit/KInfoTip.vue';

const props = defineProps<{ id?: string | undefined }>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const schedules = useSchedules();
const projects = useProjects();
const local = useOrchestrator();
const chat = useCukChat();
const nc = useNotificationCenter();
const headingId = useId();
const backEl = ref<HTMLButtonElement | null>(null);
const locale = computed(() => localeRef.value);
const nowMs = Date.now();

const editing = computed(() => (props.id ? schedules.tasks?.find((x) => x.id === props.id) : undefined));
const zone = editing.value?.timeZone ?? machineTimeZone();
// A new task is for the project picked at the top, if one is; personal otherwise.
const form = reactive(scheduleFormOf(editing.value, new Date(nowMs), zone, local.selectedProjectId ? [local.selectedProjectId] : []));
const error = ref('');
const ready = computed(() => scheduleFormReady(form));

const kindLabels = computed(() => [t('cuk.schedule.kind.reminder'), t('cuk.schedule.kind.agent')]);

// ── Projects: «Репозиторії»'s list (lib/task-repos.ts) — one workspace's, none allowed ────────

function projectName(id: string): string {
  return projects.byId.get(id)?.name ?? local.projects.find((p) => p.id === id)?.name ?? '';
}
function workspaceOf(id: string): string | undefined {
  return projects.byId.get(id)?.workspaceId ?? local.projectWorkspace[id];
}
const projectOptions = computed(() =>
  repoOptions({
    projects: projects.listRead
      ? projects.projects
      : local.projects.map((p) => ({ id: p.id, name: p.name, workspaceId: local.projectWorkspace[p.id] })),
    picked: form.projectIds,
    workspaceId: local.selectedWorkspaceId ?? (local.selectedProjectId ? workspaceOf(local.selectedProjectId) : undefined),
    nameOf: projectName,
    bound: (id) => !!local.projects.find((p) => p.id === id)?.localRepoPath,
    t,
  }),
);
const projectsSummary = computed(() => (form.projectIds.length ? repoNames(form.projectIds, projectName) : t('cuk.card.personal')));
function onProjects(next: string[]): void {
  form.projectIds = next.length ? pickRepos(form.projectIds, next, { single: false, workspaceOf }) : [];
}

// ── When ───────────────────────────────────────────────────────────────────────────────────

const TYPES: ScheduleType[] = ['once', 'daily', 'weekdays', 'weekly', 'monthly', 'hourly'];
const typeOptions = computed(() => TYPES.map((v) => ({ value: v, label: t(`cuk.schedule.form.type.${v}`) })));
const everyOptions = computed(() => Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: t('cuk.schedule.form.every', { n: i + 1 }) })));
const minuteOptions = computed(() => Array.from({ length: 60 }, (_, i) => ({ value: String(i), label: t('cuk.schedule.form.minute', { m: String(i).padStart(2, '0') }) })));
const dayOptions = computed(() => Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: t('cuk.schedule.form.dayOfMonth', { n: i + 1 }) })));
// Monday first, as ISO counts them; 1 January 2024 was a Monday.
const weekdays = computed(() =>
  ([1, 2, 3, 4, 5, 6, 7] as Weekday[]).map((value) => ({
    value,
    label: new Intl.DateTimeFormat(locale.value === 'uk' ? 'uk-UA' : 'en-GB', { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, value))),
  })),
);
function toggleDay(d: Weekday): void {
  form.days = form.days.includes(d) ? form.days.filter((x) => x !== d) : [...form.days, d];
}

// «щодня о 09:00 · наступне: пт, 25 груд., 09:00» — how the task will read once saved.
const preview = computed(() => {
  if (form.type === 'weekly' && !form.days.length) return t('cuk.schedule.form.pickDay');
  const spec = scheduleSpecOf(form);
  const next = nextOccurrences(spec, zone, new Date(), 1)[0];
  const words = describeSchedule(spec, locale.value);
  return next ? `${words} · ${t('cuk.schedule.next', { at: formatFiring(next, zone, locale.value) })}` : words;
});

// ── Agent only: skills and model ───────────────────────────────────────────────────────────

const skillNames = ref<string[]>([]);
const loadSkills = useAsyncAction(async () => {
  skillNames.value = await chat.skillNames();
});
const skillOptions = computed(() => [...new Set([...skillNames.value, ...form.skills])].sort().map((n) => ({ value: n, label: n })));
const modelPick = computed(() => [{ value: '', label: t('cuk.schedule.detail.defaultModel') }, ...modelOptions(local.models)]);

onMounted(() => {
  void loadSkills.run();
  void local.loadModels();
  void nextTick(() => backEl.value?.focus());
});

// ── Save ───────────────────────────────────────────────────────────────────────────────────

const save = useAsyncAction(
  async () => {
    if (!ready.value) return;
    error.value = '';
    const task = editing.value;
    if (task) {
      const patch = scheduleFormPatch(task, form);
      if (Object.keys(patch).length) await schedules.update(task.id, patch);
      local.notify(t('cuk.schedule.form.saved', { name: form.name.trim() }), 'info');
      nc.openTask(task.id);
      return;
    }
    const created = await schedules.create(scheduleFormDraft(form, zone));
    local.notify(t('cuk.schedule.form.created', { name: created.name }), 'info');
    nc.openTask(created.id);
  },
  { onError: (e) => (error.value = errorText(e)) },
);

// Back: an edit returns to its task, a new form closes.
function back(): void {
  if (props.id && editing.value) nc.openTask(props.id);
  else emit('close');
}
</script>

<style scoped lang="scss">
// ScheduleTaskView's frame (.stv): opaque, over the console.
.stf {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-lg);
  background: var(--k-surface);
  box-shadow: var(--k-shadow-pop);
  overflow: hidden;
}

.stf__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.stf__back {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-pill);
  background: transparent;
  color: var(--k-text);
  cursor: pointer;

  &:hover,
  &:focus-visible {
    border-color: var(--k-accent);
  }
}

.stf__title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
}

.stf__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
  padding: var(--k-sp-3);
  overflow: auto;
}

.stf__row {
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
}

.stf__field {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
}

.stf__label-group {
  display: flex;
  align-items: center;
  gap: var(--k-sp-1);
}

.stf__label {
  font-size: var(--k-fs-xs);
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.stf__fixed {
  font-size: var(--k-fs-sm);
}

.stf__when {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-2);

  > * {
    flex: 1 1 140px;
  }
}

.stf__days {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-1);
}

.stf__day {
  min-width: 40px;
  padding: 4px 8px;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-pill);
  background: transparent;
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  cursor: pointer;

  &:hover,
  &:focus-visible {
    border-color: var(--k-accent);
  }
}

.stf__day--on {
  border-color: var(--k-accent);
  background: var(--k-accent);
  color: var(--k-on-accent);
}

.stf__hint {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.stf__note {
  margin: 0;
  padding: var(--k-sp-3);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.stf__error {
  flex: 1;
  min-width: 0;
  margin: 0;
  align-self: center;
  font-size: var(--k-fs-sm);
  color: var(--k-danger);
}

.stf__controls {
  flex: none;
  display: flex;
  justify-content: flex-end;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) var(--k-sp-3);
  border-top: var(--k-rule-thin) solid var(--k-line);
}
</style>
