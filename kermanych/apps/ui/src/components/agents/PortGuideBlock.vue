<template>
  <!-- «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decisions 4 and 7): a
       `submit_port_guide` call in «Лог». While it runs, one quiet row; a refused call is the
       ordinary tool row; a handed-over version is the agent's answer — the guide's Markdown, full
       width — with the hand-over section under the latest version. -->
  <div v-if="entry.status === 'pending'" class="port-guide__coming mono">
    <KSpinner :size="10" />{{ t('agents.portGuide.coming') }}
  </div>
  <KToolRow v-else-if="entry.status === 'error'" :entry="entry" :session-id="sessionId" :expand-all="expandAll" />
  <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="4" :label="t('agents.portGuide.loading')" />
  <template v-else-if="phase === 'blank'"></template>
  <section v-else-if="guide" class="port-guide" :aria-label="heading">
    <header class="port-guide__head mono">
      <span class="port-guide__title">{{ heading }}</span>
      <KTag v-if="stale" plain class="port-guide__stale">{{ t('agents.portGuide.stale') }}</KTag>
    </header>
    <div class="k-log__markdown port-guide__body" v-html="rendered" />

    <p v-if="stale" class="port-guide__stale-line mono">{{ t('agents.portGuide.staleLine') }}</p>
    <div v-else class="port-guide__handover">
      <!-- The checks (decisions 5 and 6): the word result is there at once; the model review
           runs for a few seconds after it. -->
      <div class="port-guide__checks">
        <span class="port-guide__label">{{ t('agents.portGuide.checks') }}</span>
        <p v-if="guide.review.state === 'done' && !openCount" class="port-guide__clean mono">✓ {{ t('agents.portGuide.clean') }}</p>
        <ul v-if="guide.hits.length || notes.length" class="port-guide__list">
          <li v-for="h in guide.hits" :key="`hit:${h.term}`" class="port-guide__item">
            <span class="port-guide__term">«{{ h.term }}» ×{{ h.count }}</span>
            <KTag plain class="port-guide__source">{{ t(`agents.portGuide.source.${h.source}`) }}</KTag>
            <span v-if="headingsOf(h.headings)" class="port-guide__where mono">{{ t('agents.portGuide.under', { headings: headingsOf(h.headings) }) }}</span>
          </li>
          <li v-for="n in notes" :key="`note:${n.quote}`" class="port-guide__item">
            <span class="port-guide__term">«{{ n.quote }}»</span>
            <span class="port-guide__why">— {{ n.why }}</span>
          </li>
        </ul>
        <KSkeleton v-if="guide.review.state === 'running'" variant="lines" :rows="2" :label="t('agents.portGuide.reviewing')" />
        <p v-else-if="guide.review.state === 'failed'" class="port-guide__failed mono" role="alert">
          {{ t('agents.portGuide.reviewFailed', { error: guide.review.error }) }}
          <KBtn variant="ghost" :loading="reviewAction.busy.value" @click="reviewAction.run(guide)">{{ t('agents.portGuide.retry') }}</KBtn>
        </p>
      </div>

      <div class="port-guide__actions">
        <KBtn v-if="openCount" :loading="askFixAction.busy.value" v-tip="t('agents.portGuide.askFixTip')" @click="askFixAction.run(guide)">
          {{ t('agents.portGuide.askFix') }}
        </KBtn>
        <KBtn :loading="copyAction.busy.value" @click="copyAction.run(guide)">{{ t('agents.portGuide.copy') }}</KBtn>
        <KBtn variant="primary" :loading="createAction.busy.value" v-tip="t('agents.portGuide.createTip')" @click="createAction.run(guide)">
          {{ t('agents.portGuide.create') }}
        </KBtn>
      </div>
    </div>
  </section>
  <KToolRow v-else :entry="entry" :session-id="sessionId" :expand-all="expandAll" />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { portGuideOpenCount, type PortGuideVersion, type TranscriptEntry } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useTaskEditor } from 'stores/task-editor';
import { api } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { renderMarkdown } from '../../lib/markdown';
import { matchPortGuides, portGuideTaskRequest } from '../../lib/port-guide';
import type { ExpandAllCommand } from '../../lib/expand-all';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KTag from 'components/kit/KTag.vue';
import KToolRow from 'components/kit/KToolRow.vue';

const props = defineProps<{ entry: Extract<TranscriptEntry, { kind: 'tool' }>; sessionId: string; expandAll: ExpandAllCommand }>();
const { t } = useI18n();
const store = useOrchestrator();
const taskEditor = useTaskEditor();

const versions = computed(() => store.portGuides[props.sessionId]);
const phase = useLoadPhase(() => props.entry.status === 'ok' && !versions.value);
// The version this call handed over: the transcript's ok calls ↔ the versions, from the end.
const guide = computed<PortGuideVersion | undefined>(() =>
  versions.value ? matchPortGuides(store.transcripts[props.sessionId] ?? [props.entry], versions.value).get(props.entry.id) : undefined,
);
const stale = computed(() => !!guide.value && guide.value.version !== versions.value?.[versions.value.length - 1]?.version);
const heading = computed(() => t('agents.portGuide.title', { n: guide.value?.version ?? 0 }));
const rendered = computed(() => (guide.value ? renderMarkdown(guide.value.markdown) : ''));
const notes = computed(() => (guide.value?.review.state === 'done' ? guide.value.review.notes : []));
const openCount = computed(() => (guide.value ? portGuideOpenCount(guide.value) : 0));

// «» is the text before the first heading.
function headingsOf(list: string[]): string {
  return list.map((h) => h || t('agents.portGuide.top')).join('; ');
}

// «Ще раз»: the review restarts at once (`running`); its result arrives as `port_guide_update`.
const reviewAction = useAsyncAction(async (v: PortGuideVersion) => {
  store.putPortGuide(props.sessionId, await api.reviewPortGuide(props.sessionId, v.version));
});
const askFixAction = useAsyncAction(async (v: PortGuideVersion) => {
  await api.askPortGuideFix(props.sessionId, v.version);
  store.notify(t('agents.portGuide.askFixSent'), 'info');
});
const copyAction = useAsyncAction(async (v: PortGuideVersion) => {
  await navigator.clipboard.writeText(v.markdown);
  store.notify(t('agents.portGuide.copied'), 'info');
});
// «Створити задачу →» (decision 8): with open matches the operator confirms first; the form opens
// for any project, and the button stays for another target.
const createAction = useAsyncAction(async (v: PortGuideVersion) => {
  const n = portGuideOpenCount(v);
  if (
    n &&
    !(await confirmAction({
      title: t('agents.portGuide.confirmTitle', { n }, n),
      message: t('agents.portGuide.confirmMessage', { n, version: v.version }, n),
      confirmLabel: t('agents.portGuide.confirmLabel'),
    }))
  )
    return;
  taskEditor.openTaskEditor(portGuideTaskRequest(v, t('agents.portGuide.framing')));
});
</script>

<style scoped lang="scss">
.port-guide__coming {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--k-muted);
}

.port-guide { display: flex; flex-direction: column; gap: 10px; }
.port-guide__head { display: flex; align-items: center; gap: 8px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--k-muted); }
.port-guide__title { font-weight: 700; }
.port-guide__body { font-family: var(--k-font-ui); }
.port-guide__stale-line { margin: 0; font-size: 11.5px; color: var(--k-faint); }

.port-guide__handover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  background: var(--k-surface);
  font-family: var(--k-font-ui);
}
.port-guide__checks { display: flex; flex-direction: column; gap: 6px; }
.port-guide__label { font-size: 11px; font-weight: 800; letter-spacing: 0.14em; text-transform: uppercase; color: var(--k-muted); }
.port-guide__clean { margin: 0; font-size: 12.5px; color: var(--k-success); }
.port-guide__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.port-guide__item { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 12.5px; }
.port-guide__term { font-weight: 600; color: var(--k-text); overflow-wrap: anywhere; }
.port-guide__why,
.port-guide__where { color: var(--k-muted); font-size: 12px; overflow-wrap: anywhere; }
.port-guide__failed { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 12px; color: var(--k-accent); }
.port-guide__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>
