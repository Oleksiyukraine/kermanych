<template>
  <section class="finding-triage">
    <h4 class="finding-triage__label">{{ t('agents.findings.triage.title') }}</h4>
    <p class="finding-triage__verdict">
      {{ t(`agents.findings.triage.verdict.${triage.verdict}`) }}
      <span class="finding-triage__when mono">{{ longDate(triage.at, locale, timeZone) }} · {{ triage.sha.slice(0, 7) }}</span>
      <span v-if="triage.rejected" class="finding-triage__when">{{ t('agents.findings.triage.rejected') }}</span>
    </p>
    <p v-if="triage.note" class="finding-triage__text">{{ triage.note }}</p>
    <p v-if="triage.question" class="finding-triage__text finding-triage__text--question">{{ t('agents.findings.triage.question', { question: triage.question }) }}</p>
    <ul v-if="triage.evidence.length" class="finding-triage__lines mono">
      <li v-for="e in triage.evidence" :key="e">{{ e }}</li>
    </ul>
    <p v-if="triage.recheck" class="finding-triage__text">{{ t('agents.findings.triage.recheck', { text: triage.recheck }) }}</p>
  </section>
</template>

<script setup lang="ts">
// What the latest «Розбір знахідок» saw of a finding (docs/specs/2026-12-30-findings-triage.md): the
// verdict with its day and base commit, the proof, what is left or asked, and the second agent's look.
import { useI18n } from 'vue-i18n';
import type { FindingTriage } from '@kermanych/core';
import { longDate } from '../../lib/analytics';

defineProps<{ triage: FindingTriage }>();

const { t, locale } = useI18n();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
</script>

<style scoped lang="scss">
.finding-triage {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--k-text);
}

.finding-triage__label {
  margin: 0;
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-muted);
}

.finding-triage__verdict,
.finding-triage__text {
  margin: 0;
  white-space: pre-wrap;
}

.finding-triage__when {
  margin-left: 6px;
  font-size: 11px;
  color: var(--k-muted);
}

.finding-triage__text--question {
  padding-left: 10px;
  border-left: 2px solid var(--k-warning);
}

.finding-triage__lines {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  word-break: break-word;
}
</style>
