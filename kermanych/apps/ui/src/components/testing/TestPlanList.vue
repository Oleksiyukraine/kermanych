<template>
  <!-- A scenario's steps or a run's plan: actions and referenced scenarios as nested groups, with
       the verdicts when `verdicts` is on. One list for the scenario view and the run's column. -->
  <ol class="tpl" :class="{ 'tpl--nested': nested }">
    <li
      v-for="(node, i) in nodes"
      :key="node.id"
      class="tpl__item"
      :class="node.kind === 'action' && node.result ? `tpl__item--${node.result.status}` : ''"
    >
      <template v-if="node.kind === 'group'">
        <div class="tpl__row tpl__row--group">
          <span v-if="verdicts" class="tpl__mark mono" :class="markClass(groupStatus(node))">{{ markOf(groupStatus(node)) }}</span>
          <span class="tpl__n mono">{{ number(i) }}</span>
          <button type="button" class="tpl__group-title" :title="t('testing.plan.openScenario')" @click="emit('open', node.scenarioId)">
            <span class="tpl__link" aria-hidden="true">↳</span> {{ node.title }}
          </button>
        </div>
        <TestPlanList
          v-if="node.children.length"
          :nodes="node.children"
          :prefix="`${number(i)}.`"
          :nested="true"
          :verdicts="verdicts"
          :current="current"
          :group-titles="groupTitles"
          :image-urls="imageUrls"
          :disputes="disputes"
          :who="who"
          :when="when"
          @open="emit('open', $event)"
          @dispute="emit('dispute', $event)"
        />
      </template>
      <div v-else class="tpl__row">
        <span v-if="verdicts" class="tpl__mark mono" :class="markClass(node.result?.status)">
          <KSpinner v-if="node.id === current" :size="11" />
          <template v-else>{{ markOf(node.result?.status) }}</template>
        </span>
        <span class="tpl__n mono">{{ number(i) }}</span>
        <div class="tpl__body">
          <span class="tpl__text">{{ node.text }}</span>
          <span v-if="node.expected && (!verdicts || node.result?.status === 'failed')" class="tpl__expected">→ {{ node.expected }}</span>
          <span v-if="node.result?.note" class="tpl__note">{{ node.result.note }}</span>
          <!-- The agent changed its verdict in «Обговорення»: what it said during the run stays visible. -->
          <span v-if="node.result?.revised" class="tpl__note tpl__note--muted">
            <s>{{ markOf(node.result.revised.from) }} {{ node.result.revised.note }}</s>
            {{ t('testing.run.revised', { who: who?.(node.result.revised.by) ?? '—', when: when?.(node.result.revised.at) ?? '' }) }}
          </span>
          <span v-if="node.result?.blockedBy" class="tpl__note tpl__note--muted">{{
            t('testing.run.blockedBy', { title: groupTitles?.get(node.result.blockedBy) ?? '—' })
          }}</span>
          <a
            v-if="node.result?.screenshot && imageUrls?.[node.result.screenshot]"
            class="tpl__shot"
            :href="imageUrls[node.result.screenshot]"
            target="_blank"
            rel="noopener"
          >
            <img class="tpl__thumb" :src="imageUrls[node.result.screenshot]" :alt="t('testing.run.screenshot')" />
          </a>
          <button v-if="disputes && isDisputable(node)" type="button" class="tpl__dispute mono" @click="emit('dispute', node.id)">
            {{ t('testing.run.dispute') }}
          </button>
        </div>
      </div>
    </li>
  </ol>
</template>

<script setup lang="ts">
// The read-only step tree of «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decision 4):
// numbered by position («1», «1.2»), a group is a referenced scenario and opens it.
import { useI18n } from 'vue-i18n';
import { groupStatus, isDisputable, type TestRunNode, type TestStepStatus } from '@kermanych/core';
import KSpinner from 'components/kit/KSpinner.vue';

const props = withDefaults(
  defineProps<{
    nodes: readonly TestRunNode[];
    /** Prepended to every number: «3.» inside the third step's group. */
    prefix?: string;
    /** The first number of this list: the cleanup section continues the main one's. */
    start?: number;
    nested?: boolean | undefined;
    /** Show the verdict column (a run), or not (a saved scenario). */
    verdicts?: boolean | undefined;
    /** The action a live run is on: a spinner instead of its mark. */
    current?: string | undefined;
    groupTitles?: ReadonlyMap<string, string> | undefined;
    /** Signed screenshot URLs by storage path. */
    imageUrls?: Readonly<Record<string, string>> | undefined;
    /** A finished run: «Оскаржити» on each verdict the agent gave (docs/specs/2026-12-14-testing-verdict-dispute.md). */
    disputes?: boolean | undefined;
    /** A teammate's name and a time, for a verdict the agent changed after a dispute. */
    who?: ((userId: string) => string) | undefined;
    when?: ((iso: string) => string) | undefined;
  }>(),
  { prefix: '', start: 1, nested: false, verdicts: false, current: undefined, groupTitles: undefined, imageUrls: undefined, disputes: false, who: undefined, when: undefined },
);
const emit = defineEmits<{ open: [scenarioId: string]; dispute: [stepId: string] }>();
const { t } = useI18n();

const MARK: Record<TestStepStatus, string> = { passed: '✓', failed: '✗', blocked: '⏸', skipped: '–' };

function number(i: number): string {
  return `${props.prefix}${props.start + i}`;
}
function markOf(status: TestStepStatus | undefined): string {
  return status ? MARK[status] : '·';
}
function markClass(status: TestStepStatus | undefined): string {
  return status ? `tpl__mark--${status}` : '';
}
</script>

<style scoped lang="scss">
.tpl {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tpl--nested {
  margin: 2px 0 4px 26px;
  padding-left: 10px;
  border-left: 1px dashed var(--k-line-strong);
}

.tpl__row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--k-r);
}

.tpl__row--group {
  align-items: center;
}

.tpl__mark {
  flex: none;
  width: 14px;
  display: inline-flex;
  justify-content: center;
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
  padding-top: 1px;
}

.tpl__mark--passed { color: var(--k-success); }
.tpl__mark--failed { color: var(--k-danger); }
.tpl__mark--blocked { color: var(--k-warning); }

.tpl__n {
  flex: none;
  min-width: 22px;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  padding-top: 2px;
}

.tpl__group-title {
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  text-align: left;

  &:hover {
    text-decoration: underline;
  }
}

.tpl__link {
  color: var(--k-muted);
}

.tpl__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.tpl__text {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.45;
}

.tpl__expected {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  line-height: 1.45;
}

.tpl__note {
  font-size: var(--k-fs-xs);
  color: var(--k-text);
  line-height: 1.5;
  opacity: 0.85;
  white-space: pre-wrap;
}

.tpl__note--muted {
  color: var(--k-muted);
}

.tpl__item--failed > .tpl__row {
  background: color-mix(in srgb, var(--k-danger) 8%, transparent);
}

.tpl__shot {
  align-self: flex-start;
}

// Offered on every verdict, so it stays out of sight until the row is pointed at or focused.
.tpl__dispute {
  align-self: flex-start;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  opacity: 0;

  &:hover {
    color: var(--k-text);
    text-decoration: underline;
  }

  &:focus-visible {
    opacity: 1;
  }
}

.tpl__row:hover .tpl__dispute,
.tpl__item--failed > .tpl__row .tpl__dispute {
  opacity: 1;
}

.tpl__thumb {
  display: block;
  width: 96px;
  height: 60px;
  object-fit: cover;
  object-position: top;
  border-radius: var(--k-r-sm);
  border: 1px solid var(--k-line-strong);
}
</style>
