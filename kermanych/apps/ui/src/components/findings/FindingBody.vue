<template>
  <div class="finding-body">
    <!-- The earlier fix did not hold: which one, before anything else about the problem. -->
    <p v-if="finding.recurrence" class="finding-body__back">
      <span>{{ recurredLine }}</span>
      <a v-for="url in finding.recurrence.prs" :key="url" class="finding-body__link mono" :href="url" target="_blank" rel="noopener">{{ pullLabel(url) }}</a>
    </p>
    <section v-if="finding.notNeeded" class="finding-body__group">
      <h4 class="finding-body__label">{{ t('agents.findings.notNeededWhy') }}</h4>
      <p class="finding-body__text">{{ finding.notNeeded }}</p>
    </section>
    <p class="finding-body__text">{{ finding.context }}</p>
    <section class="finding-body__group">
      <h4 class="finding-body__label">{{ t('agents.findings.evidence') }}</h4>
      <!-- The reporter's evidence, then what later sightings added (docs/specs/2026-12-08-findings-inbox.md). -->
      <ul class="finding-body__lines mono">
        <li v-for="e in evidence" :key="e">{{ e }}</li>
      </ul>
    </section>
    <section class="finding-body__group">
      <h4 class="finding-body__label">{{ t('agents.findings.acceptance') }}</h4>
      <ul class="finding-body__lines">
        <li v-for="a in finding.acceptanceCriteria" :key="a">{{ a }}</li>
      </ul>
    </section>
    <section v-if="finding.suggestedFix" class="finding-body__group">
      <h4 class="finding-body__label">{{ t('agents.findings.suggestedFix') }}</h4>
      <p class="finding-body__text">{{ finding.suggestedFix }}</p>
    </section>
    <FindingTriage v-if="finding.triage" :triage="finding.triage" />
    <!-- What the base branch looked like right before «Посіпака» took the card: a fact for the
         operator to weigh, never a verdict on whether the problem is still there. -->
    <section v-if="check" class="finding-body__group">
      <p class="finding-body__check mono">{{ checkLine }}</p>
      <ul v-if="check.commits.length" class="finding-body__lines mono">
        <li v-for="c in check.commits" :key="c.sha">
          <span class="finding-body__sha">{{ c.sha.slice(0, 7) }}</span> {{ c.subject }}
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
// The body of one «Знахідка»: what it came back after, why it was closed as no longer relevant, what
// is wrong, the evidence (merged with other sessions' sightings), what must hold once fixed, the
// suggested fix, and the base check «Посіпака» made. Shared by a session's «Знахідки» tab and the
// project-wide inbox on «Дошка».
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { findingEvidence, type AgentFinding } from '@kermanych/core';
import { longDate } from '../../lib/analytics';
import { pullLabel } from '../../lib/delegation';
import FindingTriage from './FindingTriage.vue';

const props = defineProps<{ finding: AgentFinding }>();

const { t, locale } = useI18n();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const evidence = computed(() => findingEvidence(props.finding));
const recurredLine = computed(() => {
  const r = props.finding.recurrence;
  if (!r) return '';
  const date = longDate(r.at, locale.value, timeZone);
  if (r.prs.length) return t('agents.findings.recurred.afterPrs', { date });
  return r.notNeeded ? t('agents.findings.recurred.afterNotNeeded', { date, reason: r.notNeeded }) : t('agents.findings.recurred.afterTriage', { date });
});
const check = computed(() => props.finding.baseCheck);
const checkLine = computed(() => {
  const c = check.value;
  if (!c) return '';
  const date = longDate(c.at, locale.value, timeZone);
  if (!c.paths.length) return t('agents.findings.baseCheck.noFiles', { date });
  if (!c.commits.length) return t('agents.findings.baseCheck.unchanged', { date });
  return t('agents.findings.baseCheck.changed', { date, n: c.commits.length }, c.commits.length);
});
</script>

<style scoped lang="scss">
.finding-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.finding-body__text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-text);
  white-space: pre-wrap;
}

.finding-body__back {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  padding: 6px 10px;
  border-left: 2px solid var(--k-warning);
  background: color-mix(in srgb, var(--k-warning) 8%, transparent);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-text);
}

.finding-body__link {
  color: var(--k-accent);
  font-size: 12px;
  text-decoration: none;

  &:hover { text-decoration: underline; }
}

.finding-body__group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.finding-body__label {
  margin: 0;
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.finding-body__lines {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-text);
  word-break: break-word;
}

.finding-body__check {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-muted);
}

.finding-body__sha {
  color: var(--k-muted);
}
</style>
