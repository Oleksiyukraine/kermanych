<template>
  <!-- PROBLEM → CARD / ISSUE / WORK ITEM — the operator files what an agent reported (a finding,
       a test run's problems). Nothing reaches the board, Jira or Plane without this click, and
       every field can be edited first. -->
  <KModal v-model="open" :title="heading ?? t('agents.findings.dialog.title')" width="720px" :persistent="busy">
    <div class="filing__form">
      <slot name="above" :busy="busy" />
      <div class="filing__seg" role="radiogroup" :aria-label="t('agents.findings.dialog.target')">
        <button
          type="button"
          role="radio"
          class="filing__seg-btn mono"
          :class="{ 'filing__seg-btn--active': target === 'board' }"
          :aria-checked="target === 'board'"
          @click="target = 'board'"
        >{{ t('agents.findings.dialog.board') }}</button>
        <button
          type="button"
          role="radio"
          class="filing__seg-btn mono"
          :class="{ 'filing__seg-btn--active': target === 'jira' }"
          :aria-checked="target === 'jira'"
          :disabled="!jiraBoards.length"
          @click="target = 'jira'"
        >Jira</button>
        <button
          type="button"
          role="radio"
          class="filing__seg-btn mono"
          :class="{ 'filing__seg-btn--active': target === 'plane' }"
          :aria-checked="target === 'plane'"
          :disabled="!planeProjects.length"
          @click="target = 'plane'"
        >Plane</button>
      </div>
      <p v-if="jiraHint" class="filing__hint mono">{{ jiraHint }}</p>
      <p v-if="planeHint" class="filing__hint mono">{{ planeHint }}</p>
      <!-- Said only once the cloud list has answered: before that, a published project reads
           as absent too. A list that could not be read is said as such, not as «не опубліковано». -->
      <p v-if="!cloudReading && !workspaceId" class="filing__hint mono">
        {{ t(projects.listRead ? 'agents.findings.dialog.notCloud' : 'agents.findings.dialog.cloudUnread') }}
      </p>

      <template v-if="target === 'board'">
        <KSelect
          v-model="project"
          :label="t('agents.findings.dialog.project')"
          :options="projectOptions"
          :loading="cloudReading"
        />
        <KSelect
          v-model="assignee"
          :label="t('agents.findings.dialog.assignee')"
          :options="assigneeOptions"
          :placeholder="t('agents.findings.dialog.unassigned')"
          :loading="membersLoading || cloudReading"
        />
        <!-- «Дозволити автовиконання»: off by default, the operator's own decision per card.
             The card is theirs (they file it), so the author rule never locks it here. -->
        <div class="filing__check">
          <KCheckbox v-model="autoRun" :label="t('minion.autoRun.label')" />
          <p class="filing__check-desc">{{ t('minion.autoRun.caption') }}</p>
        </div>
      </template>
      <template v-else-if="target === 'jira'">
        <KSelect
          v-model="jiraBoard"
          :label="t('agents.findings.dialog.jiraBoard')"
          :options="jiraBoardOptions"
          :loading="jiraProbe === 'pending'"
        />
        <KSelect
          v-model="issueType"
          :label="t('agents.findings.dialog.issueType')"
          :options="issueTypeOptions"
          :loading="issueTypesLoading"
        />
        <!-- Jira's refusal to list the board's issue types belongs to this half only: the
             board is auto-picked on open, so it must not surface on the «Дошка» side. -->
        <p v-if="issueTypesError" class="filing__error" role="alert">{{ issueTypesError }}</p>
      </template>
      <template v-else>
        <KSelect
          v-model="planeProject"
          :label="t('agents.findings.dialog.planeProject')"
          :options="planeProjectOptions"
          :loading="planeProbe === 'pending'"
        />
        <!-- Work-item types are Plane Pro: a project without them gets no type picker, and
             the item is filed untyped. Shown while loading so the field does not pop in. -->
        <KSelect
          v-if="planeOptionsLoading || planeTypeOptions.length"
          v-model="planeIssueType"
          :label="t('plane.issueEditor.typeLabel')"
          :options="planeTypeOptions"
          placeholder="—"
          :loading="planeOptionsLoading"
        />
        <KSelect v-model="planePriority" :label="t('plane.issueEditor.priorityLabel')" :options="planePriorityOptions" />
        <p v-if="planeOptionsError" class="filing__error" role="alert">{{ planeOptionsError }}</p>
      </template>
      <KField v-model="title" :label="t('agents.findings.dialog.taskTitle')" />
      <div>
        <KField ref="descriptionField" v-model="description" :label="t('agents.findings.dialog.description')" multiline :rows="14" @keydown="dictation.onKeydown" />
        <!-- Диктування (docs/specs/2026-11-03-voice-dictation.md). -->
        <KDictation
          class="filing__dictate"
          :state="dictation.state.value"
          :caption="dictation.caption.value"
          :level="dictation.level.value"
          @toggle="dictation.toggle"
        />
      </div>
      <p v-if="dialogError" class="filing__error" role="alert">{{ dialogError }}</p>
    </div>
    <template #controls>
      <KBtn variant="ghost" :disabled="busy" @click="open = false">{{ t('agents.finish.close') }}</KBtn>
      <KBtn variant="primary" :loading="busy" :disabled="!canCreate" @click="submitAction.run">{{ t('agents.findings.dialog.create') }}</KBtn>
    </template>
  </KModal>
</template>

<script setup lang="ts">
// «Створити задачу →»: one reported problem (a finding — docs/specs/2026-10-13-agent-findings.md —
// or a test run's problems — docs/specs/2026-12-02-testing-scenarios.md, decision 6) filed as a
// native board card, a Jira issue or a Plane work item. The card / issue is created here, under
// the operator's own JWT or tracker token, and only then does the caller's `record` report the
// target — so a failed create, or a failed record, keeps the dialog open with its edits.
//
// Every open (`modelValue` false → true) starts from `prefill`, then the draft under `draftKey`
// (lib/drafts.ts) when it was typed over the same prefill. A `prefill` that changes while the
// dialog is open (a run's issue checkboxes in the `above` slot) replaces the title and the
// description.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FindingKind, FindingTarget } from '@kermanych/core';
import { listJiraIntegrations, listPlaneIntegrations, type JiraIntegration, type PlaneIntegration } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useBoard } from 'stores/board';
import { useAuth } from 'stores/auth';
import { usePlane } from 'stores/plane';
import { api, type JiraEditorOptions, type PlaneEditorOptions } from '../../lib/api';
import { IS_PREVIEW } from '../../lib/preview';
import { handleOf } from '../../lib/members';
import { findingTaskInsert, pickFindingIssueType, pickPlaneFindingIssueType, planeFindingPriority } from '../../lib/findings';
import { PLANE_PRIORITIES, planeIssueUrl, priorityValue } from '../../lib/plane-view';
import KModal from 'components/kit/KModal.vue';
import KField from 'components/kit/KField.vue';
import KDictation from 'components/kit/KDictation.vue';
import KBtn from 'components/kit/KBtn.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useDictationField } from '../../composables/useDictationField';
import { useDraft } from '../../lib/drafts';

const props = withDefaults(
  defineProps<{
    /** Open (`v-model`). Opening starts from `prefill` and probes the trackers again. */
    modelValue: boolean;
    /** The home project (a session's, a run's): the board picker's default and the workspace. */
    projectId: string;
    /** The title and the description the dialog opens with. */
    prefill: { title: string; description: string };
    /** The defaults it picks: the Jira issue type, the Plane type and priority, the card's prefix. */
    kind: FindingKind;
    /** The labels a Jira issue / Plane work item gets. */
    labels: string[];
    /** Where the edited title/description are kept as a draft; `null` keeps none. */
    draftKey: string | null;
    /** The board card records `findingKind` (a finding-born card). */
    recordFindingKind?: boolean;
    /** Images uploaded with a board card (Jira and Plane get none). */
    images?: File[];
    /** The modal's title; the finding one by default. */
    heading?: string;
    /** Called with the created card / issue; a throw stays in the dialog. */
    record: (target: FindingTarget) => Promise<void>;
  }>(),
  { recordFindingKind: true, images: () => [] },
);
const emit = defineEmits<{ 'update:modelValue': [open: boolean]; filed: [target: FindingTarget] }>();

const { t } = useI18n();
const store = useOrchestrator();
const projects = useProjects();
const board = useBoard();
const auth = useAuth();

const open = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const target = ref<'board' | 'jira' | 'plane'>('board');
const title = ref('');
const description = ref('');
const descriptionField = ref<InstanceType<typeof KField> | null>(null);
// Диктування: the description is said rather than typed; closing the dialog drops the phrase.
const dictation = useDictationField({ el: () => descriptionField.value?.el(), value: description });
// The edited title/description outlive the dialog and the tab (lib/drafts.ts): the host often
// unmounts on a tab or session switch, so without it the edits would be lost.
const draft = useDraft({ title, description });
const project = ref('');
const assignee = ref('');
const autoRun = ref(false);
const dialogError = ref<string | null>(null);
// The workspace's members are read on the first open; the assignee picker spins meanwhile.
const membersLoading = ref(false);
// The cloud list being re-read because the run never managed to (stores/projects.ts,
// ensureList): until it answers the home project has no workspace, so both pickers spin
// and the trackers are not probed.
const cloudReading = ref(false);
// A reopened dialog's reads supersede the previous open's late answers.
let openRun = 0;

const home = computed(() => projects.byId.get(props.projectId));
const workspaceId = computed(() => home.value?.workspaceId);
// Any project of the home workspace: a frontend agent often finds a backend problem.
const projectOptions = computed<KSelectOption[]>(() =>
  projects.projects.filter((p) => p.workspaceId === workspaceId.value).map((p) => ({ value: p.id, label: p.name })),
);
const assigneeOptions = computed<KSelectOption[]>(() => [
  { value: '', label: t('agents.findings.dialog.unassigned') },
  ...(projects.members[workspaceId.value ?? ''] ?? []).map((m) => ({ value: m.userId, label: handleOf(m) })),
]);

// Jira and Plane alike: the workspace's connected boards / projects for which this machine
// holds the operator's token. Probed per dialog open — a token added meanwhile under
// Менеджмент → Integrations is picked up without a reload.
type TrackerProbe = 'pending' | 'unavailable' | 'noBoard' | 'noToken' | 'ready';
// «Nothing connected» is said about a tracker only while the other one has nothing either: a
// Plane-only workspace must not be told about Jira on every filing, nor a Jira one about Plane.
const noTracker = (p: TrackerProbe) => p === 'noBoard' || p === 'unavailable';
const jiraProbe = ref<TrackerProbe>('pending');
const jiraBoards = ref<JiraIntegration[]>([]);
const jiraBoard = ref('');
const jiraBoardOptions = computed<KSelectOption[]>(() =>
  jiraBoards.value.map((b) => ({ value: b.id, label: `${b.boardName} · ${b.projectKey}` })),
);
const issueTypes = ref<JiraEditorOptions['issueTypes']>([]);
const issueType = ref('');
const issueTypesLoading = ref(false);
const issueTypesError = ref<string | null>(null);
const issueTypeOptions = computed<KSelectOption[]>(() =>
  issueTypes.value.filter((it) => !it.subtask).map((it) => ({ value: it.id, label: it.name })),
);
const jiraHint = computed(() => {
  switch (jiraProbe.value) {
    case 'unavailable':
      return t('agents.findings.dialog.jiraUnavailable');
    case 'noBoard':
      return noTracker(planeProbe.value) ? t('agents.findings.dialog.jiraNoBoard') : '';
    case 'noToken':
      return t('agents.findings.dialog.jiraNoToken');
    case 'pending':
      // Only while the dialog is open and the probe has not answered — the Jira half is
      // disabled meanwhile, and this says why it is not offered yet.
      return t('agents.findings.dialog.jiraProbing');
    default:
      return '';
  }
});

async function probeJira(ws: string | undefined): Promise<void> {
  jiraBoards.value = [];
  jiraBoard.value = '';
  if (IS_PREVIEW || !auth.user || !ws) {
    jiraProbe.value = 'unavailable';
    return;
  }
  jiraProbe.value = 'pending';
  try {
    const rows = await listJiraIntegrations(auth.client, ws);
    if (!rows.length) {
      jiraProbe.value = 'noBoard';
      return;
    }
    const sites = [...new Set(rows.map((r) => r.siteUrl))];
    const present = new Set<string>();
    await Promise.all(
      sites.map(async (site) => {
        if ((await api.jiraTokenStatus(site).catch(() => ({ present: false }))).present) present.add(site);
      }),
    );
    jiraBoards.value = rows.filter((r) => present.has(r.siteUrl));
    jiraProbe.value = jiraBoards.value.length ? 'ready' : 'noToken';
    if (jiraBoards.value.length === 1) jiraBoard.value = jiraBoards.value[0]!.id;
  } catch {
    // An unreachable cloud: the board half is the offline story, Jira simply is not offered.
    jiraProbe.value = 'unavailable';
  }
}

// The issue types belong to the chosen board's Jira project; the default follows the kind.
watch(jiraBoard, async (id) => {
  issueTypes.value = [];
  issueType.value = '';
  issueTypesError.value = null;
  if (!id) return;
  issueTypesLoading.value = true;
  try {
    const opts = await api.jiraEditorOptions(id);
    if (jiraBoard.value !== id) return;
    issueTypes.value = opts.issueTypes;
    issueType.value = pickFindingIssueType(opts.issueTypes, props.kind) ?? '';
  } catch (e) {
    if (jiraBoard.value === id) issueTypesError.value = errorText(e);
  } finally {
    if (jiraBoard.value === id) issueTypesLoading.value = false;
  }
});

// Plane: a token is keyed by the Plane address AND the Plane workspace slug, so the answer is
// per pair — two connected projects may live in different Plane workspaces.
const plane = usePlane();
const planeProbe = ref<TrackerProbe>('pending');
const planeProjects = ref<PlaneIntegration[]>([]);
const planeProject = ref('');
const planeProjectOptions = computed<KSelectOption[]>(() =>
  planeProjects.value.map((p) => ({ value: p.id, label: `${p.projectName} · ${p.projectIdentifier}` })),
);
const planeIssueTypes = ref<PlaneEditorOptions['issueTypes']>([]);
const planeIssueType = ref('');
const planeOptionsLoading = ref(false);
const planeOptionsError = ref<string | null>(null);
const planeTypeOptions = computed<KSelectOption[]>(() => planeIssueTypes.value.map((it) => ({ value: it.id, label: it.name })));
const planePriority = ref<string>('none');
const planePriorityOptions = computed<KSelectOption[]>(() =>
  PLANE_PRIORITIES.map((p) => ({ value: p, label: t(`plane.priority.${p}`) })),
);
const planeHint = computed(() => {
  switch (planeProbe.value) {
    case 'unavailable':
      return t('agents.findings.dialog.planeUnavailable');
    case 'noBoard':
      return noTracker(jiraProbe.value) ? t('agents.findings.dialog.planeNoBoard') : '';
    case 'noToken':
      return t('agents.findings.dialog.planeNoToken');
    case 'pending':
      return t('agents.findings.dialog.planeProbing');
    default:
      return '';
  }
});
// A reopened dialog's probe supersedes the previous one's late answer.
let planeProbeRun = 0;

async function probePlane(ws: string | undefined): Promise<void> {
  const mine = ++planeProbeRun;
  planeProjects.value = [];
  planeProject.value = '';
  if (IS_PREVIEW || !auth.user || !ws) {
    planeProbe.value = 'unavailable';
    return;
  }
  planeProbe.value = 'pending';
  try {
    const rows = await listPlaneIntegrations(auth.client, ws);
    if (mine !== planeProbeRun) return;
    if (!rows.length) {
      planeProbe.value = 'noBoard';
      return;
    }
    const pairKey = (r: PlaneIntegration) => `${r.siteUrl}\n${r.workspaceSlug}`;
    const pairs = [...new Map(rows.map((r) => [pairKey(r), r])).values()];
    const present = new Set<string>();
    await Promise.all(
      pairs.map(async (r) => {
        const status = await api.planeTokenStatus(r.siteUrl, r.workspaceSlug).catch(() => ({ present: false }));
        if (status.present) present.add(pairKey(r));
      }),
    );
    if (mine !== planeProbeRun) return;
    planeProjects.value = rows.filter((r) => present.has(pairKey(r)));
    planeProbe.value = planeProjects.value.length ? 'ready' : 'noToken';
    // One project is always preselected: the one the Plane board last showed in this
    // workspace when the operator can write to it, else the first.
    planeProject.value = (planeProjects.value.find((p) => p.id === plane.activeId) ?? planeProjects.value[0])?.id ?? '';
  } catch {
    // An unreachable cloud: the board half is the offline story, Plane simply is not offered.
    if (mine === planeProbeRun) planeProbe.value = 'unavailable';
  }
}

// The work-item types belong to the chosen Plane project; the default follows the kind.
watch(planeProject, async (id) => {
  planeIssueTypes.value = [];
  planeIssueType.value = '';
  planeOptionsError.value = null;
  if (!id) return;
  planeOptionsLoading.value = true;
  try {
    const opts = await api.planeEditorOptions(id);
    if (planeProject.value !== id) return;
    planeIssueTypes.value = opts.issueTypes;
    planeIssueType.value = pickPlaneFindingIssueType(opts.issueTypes, props.kind) ?? '';
  } catch (e) {
    if (planeProject.value === id) planeOptionsError.value = errorText(e);
  } finally {
    if (planeProject.value === id) planeOptionsLoading.value = false;
  }
});

// The prefill, then the draft typed over that same prefill. Unbound before the prefill
// overwrites the fields, so it is not stored as the previous target's edit.
function fill(): void {
  draft.bind(null);
  title.value = props.prefill.title;
  description.value = props.prefill.description;
  draft.bind(props.draftKey);
}

async function onOpen(): Promise<void> {
  const run = ++openRun;
  const homeId = props.projectId;
  fill();
  target.value = 'board';
  project.value = home.value?.id ?? '';
  assignee.value = '';
  autoRun.value = false;
  planePriority.value = planeFindingPriority(props.kind);
  dialogError.value = null;
  jiraProbe.value = 'pending';
  planeProbe.value = 'pending';
  if (!home.value && !projects.listRead) {
    cloudReading.value = true;
    try {
      await projects.ensureList();
    } finally {
      if (run === openRun) cloudReading.value = false;
    }
    if (run !== openRun) return;
    // The picker spun while the list was read, so nothing was picked meanwhile.
    project.value = projects.byId.has(homeId) ? homeId : '';
  }
  const ws = workspaceId.value;
  if (ws && !projects.members[ws]) {
    membersLoading.value = true;
    void projects
      .loadMembers(ws)
      .catch(() => undefined)
      .finally(() => { membersLoading.value = false; });
  }
  void probeJira(ws);
  void probePlane(ws);
}

watch(
  () => props.modelValue,
  (isOpen) => {
    if (isOpen) void onOpen();
    else dictation.cancel();
  },
  { immediate: true },
);
watch(
  () => [props.prefill.title, props.prefill.description, props.draftKey],
  () => {
    if (props.modelValue) fill();
  },
);

const submitAction = useAsyncAction(submit, {
  onError: (e) => {
    dialogError.value = errorText(e);
  },
});
const busy = submitAction.busy;

// Whether the form can be filed. Not `busy`: `submit` re-checks this from inside the running
// action, where `busy` is already true — the button's `loading` and `run`'s own guard cover
// the press during a create.
const canCreate = computed(() => {
  if (!title.value.trim()) return false;
  if (target.value === 'board') return projects.byId.has(project.value);
  if (target.value === 'jira') return !!jiraBoards.value.find((b) => b.id === jiraBoard.value) && !!issueType.value;
  // The type is optional in Plane, but a create before the project's options answer would
  // skip the preselected one.
  return !!planeProjects.value.find((p) => p.id === planeProject.value) && !planeOptionsLoading.value;
});

// Creates the card / issue. `undefined`: nothing was created (the reason is in the dialog).
async function createTarget(): Promise<FindingTarget | undefined> {
  if (target.value === 'board') {
    const dest = projects.byId.get(project.value);
    if (!dest) return undefined;
    const card = await board.createTask(
      findingTaskInsert(
        { kind: props.kind },
        dest,
        { title: title.value, description: description.value, assigneeId: assignee.value, autoRun: autoRun.value },
        props.recordFindingKind,
      ),
      props.images,
    );
    if (!card) {
      // The store has already toasted the reason; the dialog keeps the operator's edits.
      dialogError.value = t('agents.findings.dialog.boardFailed');
      return undefined;
    }
    return { kind: 'board', taskId: card.id };
  }
  if (target.value === 'plane') {
    const pp = planeProjects.value.find((p) => p.id === planeProject.value);
    if (!pp) return undefined;
    const item = await api.planeCreateIssue(pp.id, {
      summary: title.value.trim(),
      description: description.value,
      ...(planeIssueType.value ? { issueTypeId: planeIssueType.value } : {}),
      priority: priorityValue(planePriority.value),
      labels: props.labels,
    });
    return { kind: 'plane', key: item.key, url: planeIssueUrl(pp, item.key) };
  }
  const jb = jiraBoards.value.find((b) => b.id === jiraBoard.value);
  if (!jb) return undefined;
  const issue = await api.jiraCreateIssue(jb.id, {
    summary: title.value.trim(),
    description: description.value,
    issueTypeId: issueType.value,
    labels: props.labels,
  });
  return { kind: 'jira', key: issue.key, url: `${jb.siteUrl.replace(/\/$/, '')}/browse/${issue.key}` };
}

// Creates the card / issue, then the caller records it. Either step's refusal stays in the dialog.
async function submit(): Promise<void> {
  if (!canCreate.value) return;
  dialogError.value = null;
  // The phrase being spoken belongs to the description: it lands before the task is written.
  await dictation.beforeSubmit();
  const dest = await createTarget();
  if (!dest) return;
  await props.record(dest);
  draft.discard();
  open.value = false;
  emit('filed', dest);
  store.notify(
    dest.kind === 'jira'
      ? t('agents.findings.filedJiraNotify', { key: dest.key })
      : dest.kind === 'plane'
        ? t('agents.findings.filedPlaneNotify', { key: dest.key })
        : t('agents.findings.filedBoardNotify', { title: title.value.trim(), project: projects.byId.get(project.value)?.name ?? '' }),
    'info',
  );
}
</script>

<style scoped lang="scss">
.filing__form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.filing__dictate {
  margin-top: 6px;
}

.filing__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}

.filing__hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--k-muted);
}

/* A card switch with its caption under the label, the launcher's layout. */
.filing__check-desc {
  margin: 3px 0 0;
  padding-left: 24px;
  font-size: 11px;
  color: var(--k-muted);
}

// The launcher's segmented picker, for the «Дошка / Jira / Plane» switch.
.filing__seg {
  display: flex;
  gap: 2px;
  background: var(--k-line-strong);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  overflow: hidden;
}

.filing__seg-btn {
  flex: 1;
  min-width: 0;
  padding: 7px 8px;
  background: var(--k-bg);
  border: 0;
  color: var(--k-muted);
  font-weight: 500;
  font-size: 12px;
  text-align: center;
  cursor: pointer;

  &:hover:not(:disabled) { color: var(--k-text); }
  &:disabled { cursor: not-allowed; opacity: 0.45; }
}

.filing__seg-btn--active {
  background: var(--k-accent);
  color: var(--k-on-accent);
}
</style>
