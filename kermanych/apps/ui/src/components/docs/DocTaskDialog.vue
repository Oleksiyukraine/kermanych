<template>
  <!-- DOCUMENT → CARD — an API request (or handoff) becomes a task on another project's board
       mid-task: the other side's agent starts from the card, this session keeps working. A design
       README becomes the task that implements the screen, with the saved screenshots attached. -->
  <KModal
    :model-value="modelValue"
    :title="t('agents.docTask.title')"
    width="720px"
    :persistent="busy"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <div class="doc-task">
      <p class="doc-task__hint mono">{{ t('agents.docTask.source', { path }) }}</p>
      <KSelect
        v-model="project"
        :label="t('agents.docTask.project')"
        :options="projectOptions"
        :placeholder="t(screensDir ? 'agents.docTask.projectPlaceholderAny' : 'agents.docTask.projectPlaceholder')"
        :loading="cloudReading"
      />
      <KSkeleton v-if="readPhase === 'skeleton'" variant="line" :label="t('agents.docTask.taskTitle')" />
      <KField v-else v-model="title" :label="t('agents.docTask.taskTitle')" />
      <KSelect
        v-model="assignee"
        :label="t('agents.docTask.assignee')"
        :options="assigneeOptions"
        :placeholder="t('agents.docTask.unassigned')"
        :loading="membersLoading || cloudReading"
      />
      <KSkeleton v-if="readPhase === 'skeleton'" variant="lines" :rows="8" :label="t('agents.docTask.description')" />
      <div v-else>
        <KField ref="descriptionField" v-model="description" :label="t('agents.docTask.description')" multiline :rows="12" @keydown="dictation.onKeydown" />
        <!-- Диктування (docs/specs/2026-11-03-voice-dictation.md). -->
        <KDictation
          class="doc-task__dictate"
          :state="dictation.state.value"
          :caption="dictation.caption.value"
          :level="dictation.level.value"
          @toggle="dictation.toggle"
        />
      </div>
      <!-- «Глибокий аналіз» for an API request (ticked) or a handoff (clear), not for a design:
           the other side checks the document against its own architecture before code
           (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md, decision 4). -->
      <div v-if="deepOffered" class="doc-task__check">
        <KCheckbox v-model="deepAnalysis" :label="t('agents.launcher.deepLabel')" />
        <p class="doc-task__hint">{{ t('agents.launcher.deepDesc') }}</p>
      </div>
      <!-- A design card carries the folder's screenshots, so the implementing agent sees the
           target as images and not only as text. -->
      <div v-if="screensDir" class="doc-task__screens">
        <span class="doc-task__label">{{ t('agents.docTask.screens') }}</span>
        <KSkeleton v-if="screensPhase === 'skeleton'" variant="block" height="72px" :label="t('agents.docTask.screens')" />
        <template v-else-if="screens">
          <p v-if="!screens.length" class="doc-task__hint mono">{{ t('agents.docTask.screensNone', { dir: screensDir }) }}</p>
          <template v-else>
            <p class="doc-task__hint mono">{{ t('agents.docTask.screensCount', { n: screens.length }) }}</p>
            <ul class="doc-task__thumbs">
              <li v-for="s in screens" :key="s.path" class="doc-task__thumb" v-tip="s.path">
                <img :src="s.url" :alt="s.path" />
              </li>
            </ul>
          </template>
        </template>
        <p v-if="screensError" class="doc-task__error" role="alert">{{ t('agents.docTask.screensFailed', { error: screensError }) }}</p>
      </div>
      <p v-if="error" class="doc-task__error" role="alert">{{ error }}</p>
    </div>
    <template #controls>
      <KBtn variant="ghost" :disabled="busy" @click="emit('update:modelValue', false)">{{ t('agents.finish.close') }}</KBtn>
      <KBtn variant="secondary" :disabled="!description.trim()" @click="copy">{{ t('agents.docTask.copy') }}</KBtn>
      <KBtn
        :variant="runnable ? 'secondary' : 'primary'"
        :loading="createAction.busy.value"
        :disabled="!ready || runAction.busy.value"
        @click="createAction.run()"
      >{{ t('agents.docTask.create') }}</KBtn>
      <!-- «Створити й запустити» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13): the
           target project is bound on this machine, and the card is nobody else's. -->
      <KBtn
        v-if="runnable"
        variant="primary"
        :loading="runAction.busy.value"
        :disabled="!ready || createAction.busy.value"
        @click="runAction.run()"
      >{{ t('agents.docTask.createRun') }}</KBtn>
    </template>
  </KModal>
</template>

<script setup lang="ts">
// «Задача з документа»: a document of a session becomes a card on the board. It is read from
// the worktree, so an uncommitted document can go too — and from the session's branch once
// «Завершити» retired the worktree (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13). The
// card remembers where it came from (`source`, decision 14).
// - An API request or a handoff goes to ANOTHER project of the same workspace, so the other
//   side's agent starts from it while this session keeps working.
// - A design README (docs/specs/2026-10-29-design-tab.md, «From design to implementation») goes
//   to its own project by default, as web work, with the folder's screenshots as the card's
//   images — widest first, so the agent sees the desktop view before the phone one.
// Which documents, which projects and which platform are lib/doc-task.ts; this is the form.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { designDirOf, type Session } from '@kermanych/core';
import type { TaskSource } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useBoard } from 'stores/board';
import { useAuth } from 'stores/auth';
import { api } from '../../lib/api';
import { defaultLaunchMode, nativeRuntimeFor } from '../../lib/native-session';
import { handleOf } from '../../lib/members';
import { docTaskDeepAnalysis, docTaskFraming, docTaskScreensDir, docTaskTargets, docTaskTitle } from '../../lib/doc-task';
import { readDesignScreens } from '../../lib/design-screens';
import { errorText, useAsyncAction } from '../../composables/useAsyncAction';
import { useDictationField } from '../../composables/useDictationField';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useDraft } from '../../lib/drafts';
import KModal from 'components/kit/KModal.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KField from 'components/kit/KField.vue';
import KDictation from 'components/kit/KDictation.vue';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';

// `repo`: the repository of a multi-repo session the document is in — its folder in the session
// folder and its project's id (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7). The card
// is then filed from that project, and `path` is the document's path inside that repository. A
// finished session's card lists its documents by folder only: the api tells the project then.
const props = defineProps<{ modelValue: boolean; session: Session | null; path: string; repo?: { id?: string | undefined; folder: string } | undefined }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

const { t } = useI18n();
const store = useOrchestrator();
const projects = useProjects();
const board = useBoard();
const auth = useAuth();

const project = ref('');
const title = ref('');
const assignee = ref('');
const description = ref('');
const deepAnalysis = ref(false);
const error = ref<string | null>(null);
// The repository the document is in, and what the card will remember of its origin: both known
// for certain once the document is read (api sessionDoc).
const repoId = ref<string | undefined>(undefined);
const source = ref<TaskSource | undefined>(undefined);
const descriptionField = ref<InstanceType<typeof KField> | null>(null);
// Диктування: the description is said rather than typed; closing the dialog drops the phrase.
const dictation = useDictationField({ el: () => descriptionField.value?.el(), value: description });
// The edited title/description outlive the dialog (lib/drafts.ts), per (session, document). Bound
// only once the document text has filled them, so the draft is kept against that prefill.
const docDraft = useDraft({ title, description });
watch(
  () => props.modelValue,
  (open) => {
    if (!open) dictation.cancel();
  },
);
// The document text, the workspace's members and a design's screenshots are read after the
// dialog opens; until they answer the title/description are skeletons, the assignee picker
// spins and the screenshot strip is a skeleton. `screens` stays undefined until the listing
// answers, so «no screenshots yet» never shows while they are still being read.
const reading = ref(false);
const membersLoading = ref(false);
// The cloud list being re-read because the run never managed to (stores/projects.ts,
// ensureList): the session's project cannot be resolved to its workspace before it answers.
const cloudReading = ref(false);
const screensLoading = ref(false);
const screens = ref<{ path: string; file: File; url: string }[] | undefined>(undefined);
const screensError = ref<string | null>(null);
const readPhase = useLoadPhase(() => reading.value || cloudReading.value);
const screensPhase = useLoadPhase(() => screensLoading.value);

const home = computed(() => projects.byId.get(repoId.value ?? props.session?.projectId ?? ''));
const screensDir = computed(() => docTaskScreensDir(props.path));
const deepOffered = computed(() => docTaskDeepAnalysis(props.path) !== undefined);
const projectOptions = computed<KSelectOption[]>(() =>
  home.value ? docTaskTargets(projects.projects, home.value, props.path).map((p) => ({ value: p.id, label: p.name })) : [],
);
const assigneeOptions = computed<KSelectOption[]>(() =>
  (projects.members[home.value?.workspaceId ?? ''] ?? []).map((m) => ({ value: m.userId, label: handleOf(m) })),
);

// Every open is a fresh read of (session, path); a late reply for an earlier one is dropped.
let generation = 0;

function dropScreens(): void {
  for (const s of screens.value ?? []) URL.revokeObjectURL(s.url);
  screens.value = undefined;
}

watch(
  () => [props.modelValue, props.session?.id, props.path] as const,
  ([open]) => {
    generation += 1;
    // Unbound before load() resets the fields, so the blanks are not stored as the previous open's edit.
    docDraft.bind(null);
    if (open) void load(generation);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  generation += 1;
  dropScreens();
});

async function load(gen: number): Promise<void> {
  const s = props.session;
  const path = props.path;
  repoId.value = props.repo?.id;
  source.value = undefined;
  if (s && !home.value && !projects.listRead) {
    cloudReading.value = true;
    try {
      await projects.ensureList();
    } finally {
      if (gen === generation) cloudReading.value = false;
    }
    if (gen !== generation) return;
  }
  const h = home.value;
  if (!s || !h) {
    // A list that could not be read is said as such, not as «не опубліковано».
    store.notify(t(projects.listRead ? 'agents.docTask.notCloud' : 'agents.docTask.cloudUnread'), 'error');
    emit('update:modelValue', false);
    return;
  }
  project.value = projectOptions.value[0]?.value ?? '';
  title.value = '';
  assignee.value = '';
  description.value = '';
  deepAnalysis.value = docTaskDeepAnalysis(path) ?? false;
  error.value = null;
  dropScreens();
  screensError.value = null;
  // A reply dropped for an earlier open never cleared its flag; this open owns them now.
  screensLoading.value = false;
  reading.value = false;
  if (!projects.members[h.workspaceId]) {
    membersLoading.value = true;
    void projects
      .loadMembers(h.workspaceId)
      .catch(() => undefined)
      .finally(() => { membersLoading.value = false; });
  }
  // «Файли» paths of a multi-repo session start with the repository's folder.
  if (screensDir.value) void loadScreens(gen, s.id, `${props.repo ? `${props.repo.folder}/` : ''}${designDirOf(path)!}`);
  reading.value = true;
  try {
    const doc = await api.sessionDoc(s.id, props.repo && !props.repo.id ? `${props.repo.folder}/${path}` : path, props.repo?.id);
    if (gen !== generation) return;
    if (doc.binary || doc.truncated) {
      error.value = t('agents.docTask.unreadable');
      return;
    }
    // The document's own repository decides who the other side is.
    repoId.value = doc.projectId;
    const from = home.value ?? h;
    if (!projectOptions.value.some((o) => o.value === project.value)) project.value = projectOptions.value[0]?.value ?? '';
    title.value = docTaskTitle(path, doc.content);
    // The other side's agent reads the description as its task. Its first line says where the
    // document is — the commit it is at and the pull request, when there are any — and whether
    // that branch is still being worked on; the framing says what in the document binds it and
    // what is only a proposal (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md,
    // decision 3).
    const pr = doc.projectId === s.projectId ? s.prUrl : s.extraRepos?.find((r) => r.projectId === doc.projectId)?.prUrl;
    const origin = [
      t('agents.docTask.origin', { project: from.name, branch: s.branch, path, commit: doc.sha ? t('agents.docTask.originCommit', { sha: doc.sha }) : '' }),
      ...(pr ? [t('agents.docTask.originPr', { url: pr })] : []),
      t(s.worktree && !s.worktreePath ? 'agents.docTask.originFinished' : 'agents.docTask.originOpen'),
    ].join(' ');
    const framing = docTaskFraming(path);
    const head = [origin, ...(framing ? [t(`agents.docTask.framing.${framing}`)] : [])].join('\n\n');
    description.value = `${head}\n\n${doc.content.trim()}\n`;
    source.value = { projectId: from.id, branch: s.branch, doc: path, ...(s.taskId ? { taskId: s.taskId } : {}), ...(doc.sha ? { sha: doc.sha } : {}) };
    docDraft.bind(`doc-task:${s.id}:${props.repo ? `${props.repo.folder}/` : ''}${path}`);
  } catch (e) {
    if (gen === generation) error.value = errorText(e);
  } finally {
    if (gen === generation) reading.value = false;
  }
}

// The design folder's screenshots, read as files the card upload takes, each with an object
// URL for its thumbnail.
async function loadScreens(gen: number, sessionId: string, designDir: string): Promise<void> {
  screensLoading.value = true;
  try {
    const read = await readDesignScreens(sessionId, designDir);
    if (gen !== generation) return;
    screens.value = read.map((s) => ({ ...s, url: URL.createObjectURL(s.file) }));
  } catch (e) {
    if (gen === generation) screensError.value = errorText(e);
  } finally {
    if (gen === generation) screensLoading.value = false;
  }
}

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(description.value);
    store.notify(t('agents.docTask.copied'), 'info');
  } catch (e) {
    store.notify(errorText(e), 'error');
  }
}

// «Створити й запустити» is offered when the agent can start here and now: the target project is
// bound on this machine, and the card is not assigned to somebody else.
const ready = computed(() => !!title.value.trim() && projects.byId.has(project.value) && !screensLoading.value);
const runnable = computed(
  () => !!store.projects.find((p) => p.id === project.value)?.localRepoPath && (!assignee.value || assignee.value === auth.user?.id),
);
const createAction = useAsyncAction(() => submit(false));
const runAction = useAsyncAction(() => submit(true));
const busy = computed(() => createAction.busy.value || runAction.busy.value);

// A card like the board's own «Нова задача»: the target project's default model and effort,
// unassigned unless picked. `run`: its agent starts at once, in the operator's default mode, as
// the board's ▶ would; the card stays if the launch is refused, and the toast says why.
async function submit(run: boolean): Promise<void> {
  const target = projects.byId.get(project.value);
  const name = title.value.trim();
  if (!target || !name) return;
  error.value = null;
  // The phrase being spoken belongs to the description: it lands before the card is written.
  await dictation.beforeSubmit();
  const card = await board.createTask(
    {
      projectId: target.id,
      title: name,
      description: description.value,
      prefix: 'feature',
      worktree: true,
      ...(target.defaultModel ? { model: target.defaultModel } : {}),
      ...(target.defaultEffort ? { effort: target.defaultEffort } : {}),
      ...(assignee.value ? { assigneeId: assignee.value } : {}),
      ...(deepOffered.value && deepAnalysis.value ? { deepAnalysis: true } : {}),
      ...(source.value ? { source: source.value } : {}),
    },
    (screens.value ?? []).map((s) => s.file),
  );
  if (!card) return; // the store has already said why
  docDraft.discard();
  emit('update:modelValue', false);
  if (!run) {
    store.notify(t('agents.docTask.created', { title: name, project: target.name }), 'info');
    return;
  }
  try {
    await api.createSessionFromTask(card.id, undefined, nativeRuntimeFor(defaultLaunchMode(auth.provider)));
    store.notify(t('agents.docTask.started', { title: name, project: target.name }), 'info');
  } catch (e) {
    store.notify(t('agents.docTask.startFailed', { title: name, error: errorText(e) }), 'error');
  }
}
</script>

<style scoped lang="scss">
.doc-task {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.doc-task__dictate {
  margin-top: 6px;
}

.doc-task__check {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.doc-task__hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--k-muted);
}

.doc-task__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}

.doc-task__screens {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-task__label {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.doc-task__thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.doc-task__thumb {
  height: 72px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  overflow: hidden;

  img {
    display: block;
    height: 100%;
    width: auto;
  }
}
</style>
