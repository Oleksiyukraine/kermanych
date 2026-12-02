<template>
  <div class="findings">
    <p v-if="loadError" class="findings__error" role="alert">{{ loadError }}</p>
    <!-- Not loaded for this session yet ≠ no findings: rows of skeleton, never «немає». -->
    <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="3" />
    <ul v-else-if="findings.length" class="findings__list">
      <li
        v-for="f in findings"
        :key="f.id"
        class="findings__item"
        :class="{ 'findings__item--dismissed': f.status === 'dismissed' }"
      >
        <div class="findings__head">
          <span class="findings__title">{{ f.title }}</span>
          <KTag class="findings__kind">{{ t(`agents.findings.kind.${f.kind}`) }}</KTag>
        </div>
        <p class="findings__context">{{ f.context }}</p>
        <section class="findings__group">
          <h4 class="findings__label">{{ t('agents.findings.evidence') }}</h4>
          <ul class="findings__lines mono">
            <li v-for="e in f.evidence" :key="e">{{ e }}</li>
          </ul>
        </section>
        <section class="findings__group">
          <h4 class="findings__label">{{ t('agents.findings.acceptance') }}</h4>
          <ul class="findings__lines">
            <li v-for="a in f.acceptanceCriteria" :key="a">{{ a }}</li>
          </ul>
        </section>
        <section v-if="f.suggestedFix" class="findings__group">
          <h4 class="findings__label">{{ t('agents.findings.suggestedFix') }}</h4>
          <p class="findings__context">{{ f.suggestedFix }}</p>
        </section>
        <div class="findings__foot mono">
          <template v-if="f.status === 'open'">
            <button type="button" class="findings__action" @click="openFile(f)">{{ t('agents.findings.file') }}</button>
            <button
              type="button"
              class="findings__action findings__action--quiet"
              :disabled="dismissAction.busyFor(f.id)"
              :aria-busy="dismissAction.busyFor(f.id) || undefined"
              @click="dismissAction.run(f.id)"
            ><KSpinner v-if="dismissAction.busyFor(f.id)" :size="10" /> {{ t('agents.findings.dismiss') }}</button>
          </template>
          <template v-else-if="f.target?.kind === 'jira'">
            <span class="findings__state">{{ t('agents.findings.filedJira') }}</span>
            <a class="findings__link" :href="f.target.url" target="_blank" rel="noopener">{{ f.target.key }}</a>
          </template>
          <template v-else-if="f.target?.kind === 'plane'">
            <span class="findings__state">{{ t('agents.findings.filedPlane') }}</span>
            <a class="findings__link" :href="f.target.url" target="_blank" rel="noopener">{{ f.target.key }}</a>
          </template>
          <template v-else-if="f.target?.kind === 'board'">
            <span class="findings__state">{{ t('agents.findings.filedBoard') }}</span>
            <!-- Opens the card itself (docs/specs/2026-12-02-board-window-and-slip-task-context.md,
                 decision 11), not the board in general: the card may be outside its window. -->
            <RouterLink class="findings__link" :to="{ name: 'board', query: { task: f.target.taskId } }" @click="leaveConsole">{{
              cardTitles.get(f.target.taskId) ?? t('agents.findings.card')
            }}</RouterLink>
          </template>
          <span v-else class="findings__state">{{ t('agents.findings.dismissed') }}</span>
        </div>
      </li>
    </ul>
    <p v-else-if="phase === 'ready' && !loadError" class="findings__empty mono">{{ t('agents.findings.empty') }}</p>

    <!-- FINDING → CARD / ISSUE / WORK ITEM: the shared filing dialog (TaskFilingDialog.vue). -->
    <TaskFilingDialog
      v-if="finding"
      v-model="dialogOpen"
      :project-id="session.projectId"
      :prefill="prefill"
      :kind="finding.kind"
      :labels="[FINDING_JIRA_LABEL, finding.kind]"
      :draft-key="draftKey"
      :record="record"
    />
  </div>
</template>

<script setup lang="ts">
// «Знахідки» (docs/specs/2026-10-13-agent-findings.md): what the session's agent noticed
// outside its own task, reported through the `report_finding` MCP tool and kept on this
// machine. The pane lists them; «Створити задачу →» files one as a native board card, a Jira
// issue or a Plane work item, «Відхилити» drops it. The card / issue is created here, under the
// operator's own JWT or tracker token, and only then is the target reported to the api — so a
// failed create leaves the finding open.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { FINDING_JIRA_LABEL, renderFindingDescription, type AgentFinding, type FindingTarget, type Session } from '@kermanych/core';
import { listTasksByIds } from '@kermanych/cloud';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useNotificationCenter } from 'stores/notification-center';
import { useAuth } from 'stores/auth';
import { IS_PREVIEW } from '../../lib/preview';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useBoard } from 'stores/board';
import { api } from '../../lib/api';
import KTag from 'components/kit/KTag.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import TaskFilingDialog from './TaskFilingDialog.vue';
import { errorText, useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';

const props = defineProps<{ session: Session }>();
// How many findings the session holds, in every state, once its list has answered: a host
// that shows the pane only when there is something in it (ScheduleSlipView) reads it here.
const emit = defineEmits<{ count: [n: number] }>();

const { t } = useI18n();
const store = useOrchestrator();
const projects = useProjects();
const board = useBoard();
const auth = useAuth();

// ── The list ─────────────────────────────────────────────────────────────
// Reloaded whenever the session's open count moves: a new report arrives as an ordinary
// `session_update`, so the count is the only signal there is.
const findings = ref<AgentFinding[]>([]);
// The session whose list `findings` holds; anything else means «not loaded» (a skeleton), so
// «немає знахідок» is never said about a session whose list has not answered yet. A refresh
// of the same session keeps the rows on screen.
const loadedFor = ref<string | null>(null);
const loadError = ref<string | null>(null);
const phase = useLoadPhase(() => loadedFor.value !== props.session.id && !loadError.value);

async function load(): Promise<void> {
  const id = props.session.id;
  try {
    const list = await api.sessionFindings(id);
    if (props.session.id !== id) return;
    findings.value = list;
    loadedFor.value = id;
    loadError.value = null;
  } catch (e) {
    if (props.session.id === id) loadError.value = errorText(e);
  }
}

watch([findings, loadedFor], () => {
  if (loadedFor.value === props.session.id) emit('count', findings.value.length);
});

watch(
  () => props.session.id,
  () => {
    findings.value = [];
    loadedFor.value = null;
    loadError.value = null;
  },
);
watch(() => [props.session.id, props.session.openFindings], () => void load(), { immediate: true });

// «Відхилити», per finding: the pressed row spins, a failure is a toast.
const dismissAction = useKeyedAction(async (findingId: string) => {
  const sessionId = props.session.id;
  const updated = await api.dismissFinding(sessionId, findingId);
  if (props.session.id !== sessionId) return;
  findings.value = findings.value.map((x) => (x.id === updated.id ? updated : x));
});

// A board card is named by its title: from the board's window when it holds the card, else read
// by id once (the window is the newest cards of one workspace only); a plain word until then.
const readTitles = ref(new Map<string, string>());
const cardTitles = computed(() => {
  const out = new Map(readTitles.value);
  for (const c of board.tasks) out.set(c.id, c.title);
  return out;
});
watch(
  findings,
  async (list) => {
    if (IS_PREVIEW || !auth.user) return;
    const missing = list.flatMap((f) =>
      f.target?.kind === 'board' && !cardTitles.value.has(f.target.taskId) ? [f.target.taskId] : [],
    );
    if (!missing.length) return;
    try {
      const rows = await listTasksByIds(auth.client, missing);
      readTitles.value = new Map([...readTitles.value, ...rows.map((r) => [r.id, r.title] as const)]);
    } catch {
      // The link still opens the card; it is only named by the plain word.
    }
  },
);

// The link leaves for «Дошка»: the console (ЦТ) and an open notification step aside, as the
// slip's «Створити задачу» does. Both are no-ops when this pane sits on «Агенти».
const overlay = useAssistantOverlay();
const nc = useNotificationCenter();
function leaveConsole(): void {
  nc.close();
  overlay.close();
}

// ── The filing dialog ────────────────────────────────────────────────────
// The dialog creates the card / issue (TaskFilingDialog.vue); `record` then reports the target to
// the api — a refusal of either stays in the dialog and the finding stays open.
const dialogOpen = ref(false);
const finding = ref<AgentFinding | null>(null);
const prefill = ref({ title: '', description: '' });
// Fixed at open: the edits belong to the finding the dialog was opened for.
const draftKey = ref<string | null>(null);

function openFile(f: AgentFinding): void {
  const s = props.session;
  finding.value = f;
  draftKey.value = `finding:${s.id}:${f.id}`;
  prefill.value = {
    title: f.title,
    description: renderFindingDescription(f, {
      project: projects.byId.get(s.projectId)?.name ?? store.projects.find((p) => p.id === s.projectId)?.name ?? s.projectId,
      branch: s.branch,
      session: s.name,
    }),
  };
  dialogOpen.value = true;
}

async function record(target: FindingTarget): Promise<void> {
  const f = finding.value;
  if (!f) return;
  const updated = await api.fileFinding(props.session.id, f.id, target);
  findings.value = findings.value.map((x) => (x.id === updated.id ? updated : x));
}
</script>

<style scoped lang="scss">
.findings {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.findings__list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
}

.findings__item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
  border-bottom: 1px solid var(--k-line);
}

// A dismissed finding stays on the list as a record, one step back from the live ones.
.findings__item--dismissed {
  opacity: 0.55;
}

.findings__head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.findings__title {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--k-text);
}

.findings__kind {
  flex: none;
}

.findings__context {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-text);
  white-space: pre-wrap;
}

.findings__group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.findings__label {
  margin: 0;
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.findings__lines {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-text);
  word-break: break-word;
}

.findings__foot {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 12px;
}

.findings__action {
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--k-accent);
  font: inherit;
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:disabled { opacity: 0.5; cursor: default; text-decoration: none; }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
}

.findings__action--quiet {
  color: var(--k-muted);

  &:hover { color: var(--k-text); }
}

.findings__state {
  color: var(--k-muted);
}

.findings__link {
  color: var(--k-accent);
  text-decoration: none;

  &:hover { text-decoration: underline; }
}

.findings__empty {
  margin: 0;
  font-size: 12px;
  color: var(--k-muted);
}

.findings__error {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-accent);
}
</style>
