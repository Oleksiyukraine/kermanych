<template>
  <section class="mka">
    <p class="mka__title">{{ t('aiTeam.marketer.title') }}</p>
    <p class="mka__lead">{{ t('aiTeam.marketer.lead') }}</p>

    <p v-if="!bound" class="mka__hint">{{ t('aiTeam.marketer.notBound') }}</p>
    <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="2" />
    <template v-else-if="phase === 'ready'">
      <p v-if="error" class="mka__error mono">{{ t('aiTeam.marketer.loadFailed', { error }) }}</p>
      <ul v-else-if="servers.length" class="mka__list">
        <li v-for="s in servers" :key="s.row.name" class="mka__row">
          <span class="mka__name mono">{{ s.row.name }}</span>
          <span class="mka__tool">{{ s.tool }}</span>
          <span class="mka__state" :class="checkClass(s.row.name)">{{ checkText(s.row) }}</span>
          <KBtn :loading="checking.busyFor(s.row.name)" @click="checking.run(s.row.name)">
            {{ t('aiTeam.mcp.check') }}
          </KBtn>
        </li>
      </ul>
      <p v-else class="mka__hint">
        {{ t('aiTeam.marketer.none') }}
        <RouterLink :to="{ name: 'ai-team', params: { section: 'mcp' } }">{{ t('aiTeam.marketer.connect') }}</RouterLink>
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
// «ШІ-команда» → project → «Агенти» → «Маркетолог»: which analytics this project's agents can read
// (docs/specs/2026-12-02-marketer-agent.md, decision 16). The connected (root) MCP servers that
// reach PostHog or Google Analytics, by the same detection the launch uses for the agent's
// `{{analytics}}`, each with the «MCP-сервери» check; none → where to connect one.
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { analyticsTool, type McpCheckResult, type McpProjectView, type McpServerRow } from '@kermanych/core';
import { api } from '../../lib/api';
import { useOrchestrator } from 'stores/orchestrator';
import { errorText, useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';

const props = defineProps<{ projectId: string }>();
const { t } = useI18n();
const store = useOrchestrator();

const bound = computed(() => !!store.projects.find((p) => p.id === props.projectId)?.localRepoPath);
const view = ref<McpProjectView>();
const error = ref('');
// The project whose read last finished, either way: anything else is the skeleton.
const loadedFor = ref('');
const phase = useLoadPhase(() => loadedFor.value !== props.projectId);
const checks = reactive<Record<string, McpCheckResult>>({});

const servers = computed(() =>
  (view.value?.servers ?? []).flatMap((row) => {
    const tool = row.location === 'root' ? analyticsTool(row.def) : undefined;
    return tool ? [{ row, tool }] : [];
  }),
);

let loadRun = 0;
async function load(): Promise<void> {
  const projectId = props.projectId;
  const run = ++loadRun;
  try {
    const next = await api.mcpView(projectId);
    if (run !== loadRun) return;
    view.value = next;
    error.value = '';
  } catch (e) {
    if (run !== loadRun) return;
    view.value = undefined;
    error.value = errorText(e);
  } finally {
    if (run === loadRun) loadedFor.value = projectId;
  }
}

watch(
  () => [props.projectId, bound.value] as const,
  () => {
    for (const k of Object.keys(checks)) delete checks[k];
    if (bound.value) void load();
  },
  { immediate: true },
);

const checking = useKeyedAction(async (name: string) => {
  checks[name] = await api.mcpCheck(props.projectId, name, 'root');
});

function checkText(row: McpServerRow): string {
  const c = checks[row.name];
  if (!c) return t('aiTeam.marketer.unchecked');
  if (c.ok) return t(c.keys === 'unchecked' ? 'aiTeam.mcp.checkStarts' : 'aiTeam.mcp.checkOk', { n: c.tools.length, ms: c.ms }, c.tools.length);
  if (c.auth) return t('aiTeam.marketer.signIn');
  if (c.token) {
    // A header whose variable is not set is turned down too, and there is nothing to replace.
    const unset = row.vars.filter((v) => v.state === 'unset' && !v.optional).map((v) => v.name);
    if (unset.length) return t('aiTeam.marketer.unset', { vars: unset.join(', ') });
    return c.token.var ? t('aiTeam.marketer.token', { var: c.token.var }) : t('aiTeam.marketer.tokenLiteral');
  }
  return t('aiTeam.mcp.checkFail', { ms: c.ms });
}

function checkClass(name: string): string {
  const c = checks[name];
  return c ? (c.ok ? 'mka__state--ok' : 'mka__state--bad') : '';
}
</script>

<style scoped lang="scss">
.mka { padding: 10px 12px; background: var(--k-surface); border: 1px solid var(--k-line); border-radius: var(--k-r); }
.mka__title { margin: 0; font-size: 12.5px; }
.mka__lead { margin: 8px 0 0; font-size: 13px; color: var(--k-muted); }
.mka__hint { margin: 10px 0 0; font-size: 12px; color: var(--k-muted); }
.mka__error { margin: 10px 0 0; font-size: 11.5px; color: var(--k-accent); overflow-wrap: anywhere; }
.mka__list { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.mka__row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12.5px; }
.mka__name { color: var(--k-text); }
.mka__tool { color: var(--k-muted); }
.mka__state { margin-left: auto; font-size: 11.5px; color: var(--k-faint); }
.mka__state--ok { color: var(--k-success); }
.mka__state--bad { color: var(--k-accent); }
</style>
