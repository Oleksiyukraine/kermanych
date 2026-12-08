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
          <span v-if="findingSeenBy(f) > 1" v-tip="t('agents.findings.seenByTip')" class="findings__seen mono">{{
            t('agents.findings.seenBy', { n: findingSeenBy(f) }, findingSeenBy(f))
          }}</span>
          <KTag class="findings__kind">{{ t(`agents.findings.kind.${f.kind}`) }}</KTag>
        </div>
        <FindingBody :finding="f" />
        <FindingFoot
          :finding="f"
          :card-title="f.target?.kind === 'board' ? cardTitles.get(f.target.taskId) : undefined"
          :busy="dismissAction.busyFor(f.id)"
          @file="openFile(f)"
          @dismiss="dismissAction.run(f.id)"
        />
      </li>
    </ul>
    <p v-else-if="phase === 'ready' && !loadError" class="findings__empty mono">{{ t('agents.findings.empty') }}</p>

    <!-- FINDING → CARD / ISSUE / WORK ITEM: the shared filing dialog (TaskFilingDialog.vue). -->
    <TaskFilingDialog
      v-if="filing"
      v-model="dialogOpen"
      :project-id="filingProjectId"
      :prefill="prefill"
      :kind="filing.kind"
      :labels="[FINDING_JIRA_LABEL, filing.kind]"
      :draft-key="draftKey"
      :record="record"
    />
  </div>
</template>

<script setup lang="ts">
// «Знахідки» (docs/specs/2026-10-13-agent-findings.md): what the session's agent noticed
// outside its own task, reported through the `report_finding` MCP tool and kept on this
// machine. The pane lists them; «Створити задачу →» files one as a native board card, a Jira
// issue or a Plane work item, «Відхилити» drops it (composables/useFindingDecisions.ts, shared
// with the project-wide inbox on «Дошка»).
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { FINDING_JIRA_LABEL, findingSeenBy, type AgentFinding, type Session } from '@kermanych/core';
import { api } from '../../lib/api';
import KTag from 'components/kit/KTag.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import FindingBody from 'components/findings/FindingBody.vue';
import FindingFoot from 'components/findings/FindingFoot.vue';
import TaskFilingDialog from './TaskFilingDialog.vue';
import { errorText } from '../../composables/useAsyncAction';
import { useFindingDecisions } from '../../composables/useFindingDecisions';
import { useLoadPhase } from '../../composables/useLoadPhase';

const props = defineProps<{ session: Session }>();
// How many findings the session holds, in every state, once its list has answered: a host
// that shows the pane only when there is something in it (ScheduleSlipView) reads it here.
const emit = defineEmits<{ count: [n: number] }>();

const { t } = useI18n();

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

// «Відхилити», «Створити задачу →» and the filed cards' names. Every finding here is this
// session's: the dialog's home project, branch and name are the session's own.
const { dismissAction, cardTitles, dialogOpen, filing, filingProjectId, prefill, draftKey, openFile, record } = useFindingDecisions(
  findings,
  () => ({ projectId: props.session.projectId, branch: props.session.branch, session: props.session.name }),
);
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

.findings__seen {
  flex: none;
  font-size: 11px;
  color: var(--k-muted);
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
