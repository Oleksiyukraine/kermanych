<template>
  <!-- «Доступ до даних» (docs/specs/2026-12-14-investigation-card.md, decisions 3, 6, 7 and 13):
       the MCP servers of the investigation's repository, each checked on this machine the way a
       session starts it. A ticked server must answer for «Запустити»; the checkout's drift is a
       warning, never a block. -->
  <div class="inv-access">
    <div class="inv-access__label-group">
      <span class="inv-access__label">{{ t('taskEditor.investigation.access') }}</span>
      <KInfoTip :text="t('taskEditor.investigation.accessHint')" />
    </div>

    <p v-if="!projectId" class="inv-access__hint mono">{{ t('repos.pickOne') }}</p>
    <p v-else-if="!bound" class="inv-access__hint mono">{{ t('agents.hints.bind') }}</p>
    <KSkeleton v-else-if="phase === 'skeleton'" variant="lines" :rows="2" />
    <template v-else-if="phase === 'ready'">
      <p v-if="loadError" class="inv-access__hint inv-access__hint--bad mono" role="alert">{{ t('taskEditor.investigation.loadFailed', { error: loadError }) }}</p>
      <p v-else-if="!rows.length" class="inv-access__hint inv-access__hint--bad mono">{{ t('taskEditor.investigation.none', { project: projectName }) }}</p>
      <ul v-else class="inv-access__list">
        <li v-for="row in rows" :key="row.name" class="inv-access__row">
          <span class="inv-access__mark" :class="markClass(row.name)" aria-hidden="true">{{ markOf(row.name) }}</span>
          <span class="inv-access__body">
            <KCheckbox class="mono" :model-value="ticked.includes(row.name)" :label="row.name" @update:model-value="(on: boolean) => toggle(row.name, on)" />
            <span class="inv-access__state mono">{{ stateText(row) }}</span>
          </span>
          <KBtn v-if="failed(row.name)" variant="ghost" :loading="recheck.busyFor(row.name)" @click="recheck.run(row.name)">
            {{ t('taskEditor.investigation.recheck') }}
          </KBtn>
        </li>
      </ul>
      <p v-if="driftText" class="inv-access__hint inv-access__hint--warn mono">{{ driftText }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
// The access gate's view in the task form. The checks are «ШІ-команда → MCP-сервери»'s own
// (`POST /projects/:id/mcp/:name/check`), so the api remembers each answer and the launch's gate
// reuses it (McpService.gate). The parent owns the ticks (they go with the launch request) and
// reads `block`: why «Запустити» cannot act, or '' when every ticked server answered.
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { CheckoutState, McpCheckResult, McpServerRow } from '@kermanych/core';
import { api } from '../../lib/api';
import { useOrchestrator } from 'stores/orchestrator';
import { errorText, useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KInfoTip from 'components/kit/KInfoTip.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';

const props = defineProps<{ projectId: string | undefined; projectName: string; ticked: string[] }>();
const emit = defineEmits<{ 'update:ticked': [names: string[]]; 'update:block': [reason: string] }>();
const { t } = useI18n();
const store = useOrchestrator();

const bound = computed(() => !!props.projectId && !!store.projects.find((p) => p.id === props.projectId)?.localRepoPath);
const rows = ref<McpServerRow[]>([]);
const loadError = ref('');
const checkout = ref<CheckoutState>();
// `pending` while a server's check runs; absent before the first.
const checks = reactive<Record<string, McpCheckResult | 'pending'>>({});
// The project whose read last finished, either way: anything else is the skeleton.
const loadedFor = ref('');
const phase = useLoadPhase(() => loadedFor.value !== props.projectId);

let run = 0;
async function load(projectId: string): Promise<void> {
  const mine = ++run;
  for (const k of Object.keys(checks)) delete checks[k];
  checkout.value = undefined;
  try {
    const [view, state] = await Promise.all([api.mcpView(projectId), api.projectCheckout(projectId).catch(() => undefined)]);
    if (mine !== run) return;
    // The servers every session of the project gets: the git root's and the base branch's.
    rows.value = view.servers.filter((r) => r.location === 'root');
    checkout.value = state;
    loadError.value = '';
    emit('update:ticked', rows.value.map((r) => r.name));
  } catch (e) {
    if (mine !== run) return;
    rows.value = [];
    loadError.value = errorText(e);
    emit('update:ticked', []);
  } finally {
    if (mine === run) loadedFor.value = projectId;
  }
  if (mine === run) await Promise.all(rows.value.map((r) => check(projectId, r.name, mine)));
}

async function check(projectId: string, name: string, mine: number): Promise<void> {
  checks[name] = 'pending';
  let result: McpCheckResult;
  try {
    result = await api.mcpCheck(projectId, name, 'root');
  } catch (e) {
    result = { ok: false, error: errorText(e), stderr: [], ms: 0 };
  }
  if (mine === run) checks[name] = result;
}

const recheck = useKeyedAction(async (name: string) => {
  if (props.projectId) await check(props.projectId, name, run);
});

watch(
  () => [props.projectId, bound.value] as const,
  ([id, isBound]) => {
    if (id && isBound) void load(id);
    else {
      run += 1;
      rows.value = [];
      loadedFor.value = id ?? '';
    }
  },
  { immediate: true },
);

function toggle(name: string, on: boolean): void {
  const next = on ? [...props.ticked, name] : props.ticked.filter((n) => n !== name);
  emit('update:ticked', rows.value.map((r) => r.name).filter((n) => next.includes(n)));
}

function failed(name: string): boolean {
  const c = checks[name];
  return !!c && c !== 'pending' && !c.ok;
}

function markOf(name: string): string {
  const c = checks[name];
  return !c || c === 'pending' ? '…' : c.ok ? '✓' : '✗';
}
function markClass(name: string): string {
  const c = checks[name];
  return !c || c === 'pending' ? '' : c.ok ? 'inv-access__mark--ok' : 'inv-access__mark--bad';
}
function unsetVars(row: McpServerRow): string[] {
  return row.vars.filter((v) => v.state === 'unset' && !v.optional).map((v) => v.name);
}
function failText(row: McpServerRow, c: Extract<McpCheckResult, { ok: false }>): string {
  if (c.auth) return t('taskEditor.investigation.signIn');
  const unset = unsetVars(row);
  return unset.length ? t('taskEditor.investigation.unset', { vars: unset.join(', ') }) : t('taskEditor.investigation.fails', { error: c.error });
}
function stateText(row: McpServerRow): string {
  const c = checks[row.name];
  if (!c || c === 'pending') return t('taskEditor.investigation.checking');
  if (c.ok) return t(c.keys === 'unchecked' ? 'taskEditor.investigation.worksUnchecked' : 'taskEditor.investigation.works', { n: c.tools.length }, c.tools.length);
  return failText(row, c);
}

// The checkout's drift (decision 3): said whenever the checkout is not level with the base.
const driftText = computed(() => {
  const c = checkout.value;
  if (!c?.ref || (!c.behind && !c.ahead)) return '';
  const branch = c.branch ?? t('taskEditor.investigation.detached');
  if (c.behind && c.ahead) return t('taskEditor.investigation.diverged', { branch, ref: c.ref, behind: c.behind, ahead: c.ahead });
  if (c.behind) return t('taskEditor.investigation.behind', { branch, ref: c.ref, n: c.behind }, c.behind);
  return t('taskEditor.investigation.ahead', { branch, ref: c.ref, n: c.ahead }, c.ahead);
});

// Why «Запустити» cannot act yet, or '' when every ticked server answered.
const block = computed(() => {
  if (!props.projectId || !bound.value) return '';
  if (phase.value !== 'ready') return t('taskEditor.investigation.waitChecks');
  if (loadError.value) return t('taskEditor.investigation.loadFailed', { error: loadError.value });
  if (!rows.value.length) return t('taskEditor.investigation.none', { project: props.projectName });
  if (!props.ticked.length) return t('taskEditor.investigation.noneTicked');
  if (props.ticked.some((n) => !checks[n] || checks[n] === 'pending')) return t('taskEditor.investigation.waitChecks');
  const broken = props.ticked.filter(failed);
  return broken.length ? t('taskEditor.investigation.blocked', { servers: broken.join(', ') }) : '';
});
watch(block, (reason) => emit('update:block', reason), { immediate: true });
</script>

<style scoped lang="scss">
.inv-access { display: flex; flex-direction: column; gap: 8px; }
.inv-access__label-group { display: flex; align-items: center; gap: 6px; }
.inv-access__label { font-family: var(--k-font-ui); font-size: 11px; font-weight: 800; letter-spacing: 0.14em; text-transform: uppercase; color: var(--k-muted); }
.inv-access__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.inv-access__row { display: flex; align-items: flex-start; gap: 8px; font-size: 12.5px; }
.inv-access__mark { width: 12px; text-align: center; font-weight: 700; color: var(--k-faint); }
.inv-access__mark--ok { color: var(--k-success); }
.inv-access__mark--bad { color: var(--k-accent); }
.inv-access__body { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.inv-access__state { font-size: 11.5px; color: var(--k-muted); overflow-wrap: anywhere; }
.inv-access__hint { margin: 0; font-size: 11.5px; color: var(--k-muted); overflow-wrap: anywhere; }
.inv-access__hint--bad { color: var(--k-accent); }
.inv-access__hint--warn { color: var(--k-warning); }
</style>
