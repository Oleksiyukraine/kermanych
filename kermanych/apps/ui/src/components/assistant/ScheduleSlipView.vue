<template>
  <!-- One schedule slip over the console (docs/specs/2026-11-06-scheduled-tasks.md, decision 6),
       opened from the feed the way a «Розклад» row opens its task: what fired, when, for which
       project, how it ended and the text — a reminder's, a run's answer or the reason it did not
       run. A run with a result takes the operator's reaction
       (docs/specs/2026-11-23-scheduled-task-run-memory.md, decision 5), and a project run's
       findings follow its text (docs/specs/2026-12-01-schedule-run-findings-in-slip.md). The
       footer holds the two things to do with a slip
       (docs/specs/2026-11-24-notification-panel-actions.md): delete it, or turn what it says into
       a task. -->
  <section class="ssv" :aria-labelledby="headingId">
    <header class="ssv__head">
      <button
        ref="backEl"
        class="ssv__back mono"
        type="button"
        :aria-label="t('cuk.notifications.entry.close')"
        v-tip="t('cuk.notifications.entry.close')"
        @click="emit('close')"
      >←</button>
      <h2 :id="headingId" class="ssv__title mono">{{ slip?.scheduleName ?? '' }}</h2>
      <span v-if="badge" class="ssv__state mono">{{ badge }}</span>
    </header>

    <div class="ssv__body">
      <p v-if="!slip" class="ssv__note" role="note">{{ t('cuk.notifications.gone') }}</p>
      <template v-else>
        <p class="ssv__meta mono">{{ renderTime(t, relativeTime(slip.at, now)) }}</p>
        <dl class="ssv__facts">
          <dt>{{ t('cuk.card.type') }}</dt>
          <dd>{{ t(slip.kind === 'reminder' ? 'cuk.schedule.kind.reminder' : 'cuk.schedule.kind.agent') }}</dd>
          <template v-if="slip.workspaceId">
            <dt>{{ t('cuk.card.workspace') }}</dt>
            <dd>{{ projects.workspaceById.get(slip.workspaceId)?.name ?? '' }}</dd>
          </template>
          <template v-if="slip.kind === 'run'">
            <template v-if="!slip.workspaceId">
              <dt>{{ t('cuk.card.project') }}</dt>
              <dd>{{ project || t('cuk.card.noProject') }}</dd>
            </template>
            <template v-if="slip.status">
              <dt>{{ t('cuk.notifications.slip.status') }}</dt>
              <dd>{{ t(`cuk.schedule.status.${slip.status}`) }}</dd>
            </template>
          </template>
          <dt>{{ t('cuk.card.when') }}</dt>
          <dd>{{ formatFiring(slip.at, zone, locale) }}</dd>
          <template v-if="slip.scheduledFor">
            <dt>{{ t('cuk.notifications.slip.scheduledFor') }}</dt>
            <dd>{{ formatFiring(slip.scheduledFor, zone, locale) }}</dd>
          </template>
          <template v-if="reactable && (run || runPhase !== 'ready')">
            <dt>{{ t('cuk.schedule.reaction.label') }}</dt>
            <dd>
              <ScheduleRunReaction v-if="run" :run="run" />
              <KSkeleton v-else-if="runPhase === 'skeleton'" width="220px" />
            </dd>
          </template>
        </dl>
        <p v-if="failed" class="ssv__reason">{{ reasonText(t, slip.reason, slip.text) }}</p>
        <div v-else class="k-log__markdown ssv__text" v-html="renderMarkdown(slip.body ?? doneText(slip))"></div>
        <!-- The run's findings live in its session; shown once its list says there are any. -->
        <section v-if="session" v-show="showFindings" class="ssv__findings" :aria-labelledby="findingsId">
          <h3 :id="findingsId" class="ssv__findings-head mono">
            {{ findingsCount === undefined ? t('agents.tabs.findings') : t('cuk.notifications.slip.findings', { n: findingsCount }) }}
          </h3>
          <SessionFindings :session="session" @count="findingsCount = $event" />
        </section>
      </template>
    </div>

    <footer v-if="slip" class="ssv__controls">
      <KBtn variant="ghost" :loading="remove.busy.value" @click="deleteSlip">{{ t('cuk.notifications.slip.delete') }}</KBtn>
      <KBtn
        variant="primary"
        :loading="create.busy.value"
        :disabled="!taskProjectId || remove.busy.value"
        :title="taskProjectId ? '' : t('cuk.notifications.slip.noProject')"
        @click="create.run()"
      >{{ t('cuk.notifications.slip.createTask') }}</KBtn>
    </footer>
  </section>
</template>

<script setup lang="ts">
// Rendered by AssistantLauncher over the console while `notification-center.openSlipId` is set;
// opening it marks the slip seen (stores/notification-center.ts openSlip).
import { computed, nextTick, onMounted, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { taskNameFromText, type AgentFinding } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { useNotificationCenter } from 'stores/notification-center';
import { useSchedules } from 'stores/schedules';
import { useProjects } from 'stores/projects';
import { useOrchestrator } from 'stores/orchestrator';
import { useTaskEditor } from 'stores/task-editor';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useNow } from '../../composables/useNow';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { confirmAction } from '../../lib/confirm';
import { relativeTime, renderTime } from '../../lib/time';
import { renderMarkdown } from '../../lib/markdown';
import { formatFiring, machineTimeZone, reasonText } from '../../lib/schedules';
import { locale } from '../../lib/locale';
import { api } from '../../lib/api';
import { seedWithFindings } from '../../lib/findings';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import ScheduleRunReaction from './ScheduleRunReaction.vue';
import SessionFindings from 'components/agents/SessionFindings.vue';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const nc = useNotificationCenter();
const schedules = useSchedules();
const projects = useProjects();
const local = useOrchestrator();
const taskEditor = useTaskEditor();
const overlay = useAssistantOverlay();
const now = useNow(60_000);
const headingId = useId();
const backEl = ref<HTMLButtonElement | null>(null);
const findingsId = useId();

const slip = computed(() => schedules.slips?.find((s) => s.id === props.id));
// The task the slip came from, while it is still in the schedule.
const task = computed(() => schedules.tasks?.find((x) => x.id === slip.value?.scheduleId));
const zone = computed(() => task.value?.timeZone ?? machineTimeZone());
const failed = computed(() => slip.value?.status === 'skipped' || slip.value?.status === 'failed');

// How it ended when that is news: a run that did not happen, a missed reminder, a late catch-up,
// one the computer's sleep held back.
const badge = computed(() => {
  const s = slip.value;
  if (!s) return '';
  if (failed.value && s.status) return t(`cuk.schedule.status.${s.status}`);
  if (!s.late) return '';
  if (s.reason === 'asleep') return t('cuk.notifications.slip.afterWake');
  return t(s.kind === 'reminder' ? 'cuk.notifications.slip.missed' : 'cuk.notifications.slip.late');
});

// Named from the cloud list first, then this machine's registry, as the feed names an improvement's.
const project = computed(() => {
  const id = slip.value?.projectId;
  return id ? (projects.byId.get(id)?.name ?? local.projects.find((p) => p.id === id)?.name ?? '') : '';
});

// The task's project: the slip's own, else the one picked at the top; none leaves «Створити
// задачу» disabled (docs/specs/2026-11-24-notification-panel-actions.md, decision 3).
const taskProjectId = computed(() => slip.value?.projectId ?? local.selectedProjectId);

// The run behind a slip with a result, from the task's history (read here when no view has yet):
// the reaction is the run's, so the slip and the history show one record. A task that is gone,
// or a run the history no longer keeps, takes no reaction.
const reactable = computed(() => slip.value?.kind === 'run' && slip.value.status === 'done' && !!slip.value.runId && !!task.value);
const taskRuns = computed(() => (slip.value ? schedules.runs[slip.value.scheduleId] : undefined));
const run = computed(() => taskRuns.value?.find((r) => r.id === slip.value?.runId));
const loadRuns = useAsyncAction(async () => {
  if (slip.value) await schedules.loadRuns(slip.value.scheduleId);
});
const runPhase = useLoadPhase(() => reactable.value && !taskRuns.value && loadRuns.busy.value);

onMounted(() => {
  if (reactable.value && !taskRuns.value) void loadRuns.run();
  void nextTick(() => backEl.value?.focus());
});

// The run's session, while this machine still has it (archived ones included): its findings
// follow the text (docs/specs/2026-12-01-schedule-run-findings-in-slip.md, decision 1). The block
// shows as soon as open findings are known, so their list loads with a skeleton, and stays only
// when the list holds any; a session without findings shows none.
const session = computed(() => {
  const id = slip.value?.sessionId;
  return id ? local.sessions.find((s) => s.id === id) : undefined;
});
const findingsCount = ref<number>();
const showFindings = computed(() => (findingsCount.value ?? session.value?.openFindings ?? 0) > 0);

// «Видалити сповіщення»: gone for good, and the panel with it; the run stays in the task's history.
const remove = useAsyncAction(async () => {
  await schedules.removeSlip(props.id);
  emit('close');
});

// Open findings are not dropped out of sight silently (decision 3): the operator is told they
// stay in the session on «Агенти» first. Deleting the slip never touches them.
async function deleteSlip(): Promise<void> {
  const open = session.value?.openFindings ?? 0;
  if (
    open > 0 &&
    !(await confirmAction({
      title: t('confirmations.deleteSlipWithFindings.title'),
      message: t('confirmations.deleteSlipWithFindings.message', { n: open }),
      confirmLabel: t('confirmations.label.delete'),
    }))
  )
    return;
  await remove.run();
}

// A run that finished without a summary carries no text: «done» is worded here, in the UI's language.
function doneText(s: NonNullable<typeof slip.value>): string {
  return s.text || (s.status === 'done' ? t('cuk.schedule.doneText') : '');
}

// What the panel shows, headed by where it came from (decision 4): the answer, the reason a run
// did not happen, or the reminder's text. The title comes from the text, not from the header.
function taskSeed(s: NonNullable<typeof slip.value>): { title: string; text: string } {
  const content = failed.value ? reasonText(t, s.reason, s.text) : (s.body ?? doneText(s));
  const params = { name: s.scheduleName, when: formatFiring(s.at, zone.value, locale.value) };
  const head =
    s.kind === 'reminder'
      ? t('cuk.notifications.slip.taskHeadReminder', params)
      : t(failed.value ? 'cuk.notifications.slip.taskHeadFailed' : 'cuk.notifications.slip.taskHeadRun', params);
  return { title: taskNameFromText(content), text: `${head}\n\n${content}` };
}

// A card made from a run's result marks that run «Взято в роботу» (decision 5), so the next runs
// do not repeat it. Runs after this view is gone, so the run is looked up then.
function takeRun(scheduleId: string, runId: string): void {
  const r = schedules.runs[scheduleId]?.find((x) => x.id === runId);
  if (!r || r.reaction === 'taken') return;
  schedules.react(r, 'taken').catch((e: unknown) => local.notify(t('cuk.notifications.slip.reactFailed', { error: errorText(e) }), 'error'));
}

// The findings that went into the card are filed on it
// (docs/specs/2026-12-02-board-window-and-slip-task-context.md, decision 10): their rows say
// «на дошці», the slip's «⚑ N» drops, and a second filing cannot duplicate the card.
function fileFindings(sessionId: string, findings: readonly AgentFinding[], card: Task): void {
  for (const f of findings) {
    api
      .fileFinding(sessionId, f.id, { kind: 'board', taskId: card.id })
      .catch((e: unknown) => local.notify(t('cuk.notifications.slip.fileFailed', { title: f.title, error: errorText(e) }), 'error'));
  }
}

// «Створити задачу»: ЦТ steps aside and the task editor opens over the screen the operator is on,
// prefilled (docs/specs/2026-12-08-unified-task-form.md, decision 9). The run's open findings
// follow its answer in the description, read now so a finding filed or dismissed a moment ago is
// not carried (docs/specs/2026-12-02-board-window-and-slip-task-context.md, decision 8).
const create = useAsyncAction(async () => {
  const s = slip.value;
  const projectId = taskProjectId.value;
  if (!s || !projectId) return;
  const runSession = session.value;
  const open = runSession ? (await api.sessionFindings(runSession.id)).filter((f) => f.status === 'open') : [];
  const seed = taskSeed(s);
  const text = runSession && open.length
    ? seedWithFindings(
        seed.text,
        open,
        { project: project.value || runSession.projectId, branch: runSession.branch, session: runSession.name },
        (title) => t('cuk.notifications.slip.taskFinding', { title }),
      )
    : seed.text;
  const runId = reactable.value ? s.runId : undefined;
  taskEditor.openTaskEditor({
    origin: 'slip',
    seed: { repos: [projectId], title: seed.title, text },
    draftKey: null,
    ...(runId || open.length
      ? {
          onCreated: (card: Task) => {
            if (runId) takeRun(s.scheduleId, runId);
            if (runSession && open.length) fileFindings(runSession.id, open, card);
          },
        }
      : {}),
  });
  nc.close();
  overlay.close();
});
</script>

<style scoped lang="scss">
// The improvement view's frame (SkillImprovementView .siv): opaque, over the console.
.ssv {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-lg);
  background: var(--k-surface);
  box-shadow: var(--k-shadow-pop);
  overflow: hidden;
}

.ssv__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.ssv__back {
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

.ssv__title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
}

.ssv__state {
  flex: none;
  margin-left: auto;
  padding: 0 6px;
  border: var(--k-rule-thin) solid var(--k-warning);
  border-radius: var(--k-r-pill);
  font-size: var(--k-fs-xs);
}

.ssv__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  overflow: auto;
}

.ssv__meta {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.ssv__note {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.ssv__text {
  font-size: var(--k-fs-sm);
  line-height: 1.5;
}

// The run's findings under its text, set off by a rule like the facts above the text.
.ssv__findings {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
  margin-top: var(--k-sp-2);
  padding-top: var(--k-sp-2);
  border-top: var(--k-rule-thin) solid var(--k-line);
}

.ssv__findings-head {
  margin: 0;
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-semibold);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}

// The task view's facts (ScheduleTaskView .stv__facts).
.ssv__facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px var(--k-sp-3);
  margin: 0;
  font-size: var(--k-fs-sm);

  dt {
    color: var(--k-muted);
  }

  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
}

// A run that did not happen says why, in the colour its slip does (ScheduleSlipCard .ssc--failed).
.ssv__reason {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.5;
  color: var(--k-danger);
}

.ssv__controls {
  flex: none;
  display: flex;
  justify-content: flex-end;
  gap: var(--k-sp-2);
  padding: var(--k-sp-2) var(--k-sp-3);
  border-top: var(--k-rule-thin) solid var(--k-line);
}
</style>
