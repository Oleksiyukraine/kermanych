<template>
  <span class="finding-state mono">
    <!-- «Посіпака» took the card and found nothing left to do; its reason is in the body. -->
    <span v-if="finding.status === 'resolved' && finding.notNeeded" class="finding-state__word">{{ t('agents.findings.notNeeded') }}</span>
    <!-- The merged pull requests of the card it was filed or handed over with
         (docs/specs/2026-12-31-findings-resolve-on-merge.md). -->
    <template v-else-if="finding.status === 'resolved'">
      <span class="finding-state__word">{{ t(finding.target ? 'agents.findings.resolved' : 'agents.findings.resolvedByTriage') }}</span>
      <a v-for="url in finding.prs ?? []" :key="url" class="finding-state__link" :href="url" target="_blank" rel="noopener">{{ pullLabel(url) }}</a>
    </template>
    <template v-else-if="finding.target?.kind === 'jira'">
      <span class="finding-state__word">{{ t('agents.findings.filedJira') }}</span>
      <a class="finding-state__link" :href="finding.target.url" target="_blank" rel="noopener">{{ finding.target.key }}</a>
    </template>
    <template v-else-if="finding.target?.kind === 'plane'">
      <span class="finding-state__word">{{ t('agents.findings.filedPlane') }}</span>
      <a class="finding-state__link" :href="finding.target.url" target="_blank" rel="noopener">{{ finding.target.key }}</a>
    </template>
    <template v-else-if="finding.target?.kind === 'board'">
      <span class="finding-state__word">{{ t('agents.findings.filedBoard') }}</span>
      <!-- Opens the card itself (docs/specs/2026-12-02-board-window-and-slip-task-context.md,
           decision 11), not the board in general: the card may be outside its window. -->
      <RouterLink class="finding-state__link" :to="{ name: 'board', query: { task: finding.target.taskId } }" @click="leaveConsole">{{
        cardTitle ?? t('agents.findings.card')
      }}</RouterLink>
    </template>
    <span v-else class="finding-state__word">{{ t('agents.findings.dismissed') }}</span>
  </span>
</template>

<script setup lang="ts">
// Where a decided finding went: the Jira issue, the Plane work item or the board card it was filed
// as, what resolved it, or «відхилено». Shown under a finding on a session's «Знахідки» tab and in
// the head of a row of the project-wide inbox.
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import type { AgentFinding } from '@kermanych/core';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useNotificationCenter } from 'stores/notification-center';
import { pullLabel } from '../../lib/delegation';

defineProps<{
  finding: AgentFinding;
  /** The board card's title, when the finding became one and its title is known. */
  cardTitle?: string | undefined;
}>();

const { t } = useI18n();

// The card link leaves for «Дошка»: the console (ЦТ) and an open notification step aside, as the
// slip's «Створити задачу» does. Both are no-ops when the finding sits on «Агенти» or «Дошка».
const overlay = useAssistantOverlay();
const nc = useNotificationCenter();
function leaveConsole(): void {
  nc.close();
  overlay.close();
}
</script>

<style scoped lang="scss">
.finding-state {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}

.finding-state__word {
  color: var(--k-muted);
}

.finding-state__link {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--k-accent);
  text-decoration: none;

  &:hover { text-decoration: underline; }
}
</style>
