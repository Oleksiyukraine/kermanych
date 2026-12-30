<template>
  <!-- The details of «Перевірка» (docs/specs/2026-12-22-agent-team-workflow.md, decision 12):
       inside the status line's popover, like «Підготовка»'s. -->
  <div class="k-rcp">
    <p class="k-rcp__state" :class="`k-rcp--${stage.state}`">
      <KSpinner v-if="stage.state === 'running'" :size="11" />
      <span>{{ t(`reviewCheck.state.${check.state}`) }}</span>
    </p>
    <p class="k-rcp__meta">
      {{ t(`reviewCheck.trigger.${check.trigger}`) }}<template v-if="check.reason !== 'pr_unchecked'"> · {{ timeText }}</template><template v-if="check.reason"> · {{ t(`reviewCheck.reason.${check.reason}`) }}</template>
    </p>
    <p v-if="check.detail" class="k-rcp__detail">{{ check.detail }}</p>

    <!-- The moves before the findings: the popover scrolls as a whole, and a long list must
         not push them out of sight. -->
    <div v-if="reviewer || canSkip || canRun || (open.length && !active)" class="k-rcp__actions">
      <KBtn v-if="reviewer" variant="ghost" @click="emit('openReviewer', reviewer)">{{ t('reviewCheck.openReviewer') }}</KBtn>
      <KBtn v-if="canSkip" variant="secondary" :loading="skipLoading" @click="emit('skip')">{{ t(check.trigger === 'pr' ? 'statusLine.action.checkSkip' : 'statusLine.action.checkStop') }}</KBtn>
      <KBtn
        v-if="canRun"
        variant="secondary"
        :loading="runLoading"
        :disabled="busySession"
        v-tip="busySession ? t('reviewCheck.runBusy') : ''"
        @click="emit('run')"
      >{{ t('reviewCheck.run') }}</KBtn>
      <KBtn
        v-if="open.length && !active"
        variant="secondary"
        :loading="handLoading"
        v-tip="busySession ? t('reviewCheck.handBusy') : ''"
        @click="emit('hand')"
      >{{ t('reviewCheck.hand') }}</KBtn>
    </div>

    <ul v-if="rows.length" class="k-rcp__list">
      <li v-for="f in rows" :key="f.id" class="k-rcp__finding">
        <p class="k-rcp__head">
          <span class="k-rcp__sev mono" :class="`k-rcp__sev--${f.severity}`">{{ t(`reviewCheck.severity.${f.severity}`) }}</span>
          <span class="k-rcp__where mono">{{ f.path }}<template v-if="f.line">:{{ f.line }}</template></span>
          <span class="k-rcp__res" :class="`k-rcp__res--${f.tone}`">{{ t(`reviewCheck.resolution.${f.status}`) }}</span>
        </p>
        <p class="k-rcp__title">{{ f.title }}</p>
        <p v-if="f.answerNote" class="k-rcp__meta">{{ t(f.answer === 'left' ? 'reviewCheck.leftBecause' : 'reviewCheck.fixedHow', { text: f.answerNote }) }}</p>
        <details class="k-rcp__more">
          <summary>{{ t(`reviewCheck.confidence.${f.confidence}`) }}</summary>
          <p class="k-rcp__label mono">{{ t('reviewCheck.why') }}</p>
          <p class="k-rcp__text">{{ f.why }}</p>
          <p class="k-rcp__label mono">{{ t('reviewCheck.evidence') }}</p>
          <p class="k-rcp__text">{{ f.evidence }}</p>
          <template v-if="f.note">
            <p class="k-rcp__label mono">{{ t('reviewCheck.recheck') }}</p>
            <p class="k-rcp__text">{{ f.note }}</p>
          </template>
        </details>
        <p v-if="f.findingId" class="k-rcp__meta">{{ t('reviewCheck.filed') }}</p>
        <div v-else-if="!active && isLeftMinor(f)" class="k-rcp__actions">
          <KBtn
            variant="ghost"
            :loading="fileLoading?.includes(f.id)"
            :disabled="prOpening"
            v-tip="t(prOpening ? 'reviewCheck.filePrOpening' : 'reviewCheck.fileTip')"
            @click="emit('file', f.id)"
          >{{ t('reviewCheck.file') }}</KBtn>
        </div>
      </li>
    </ul>
    <p v-else-if="check.verdict" class="k-rcp__meta">{{ t('reviewCheck.none') }}</p>
    <p v-if="check.notChecked" class="k-rcp__meta">{{ t('reviewCheck.notChecked', { text: check.notChecked }) }}</p>
  </div>
</template>

<script setup lang="ts">
// One check of a session's branch: how it stands, what started it and how long it took, every
// finding with how it ended (the open blockers and majors first; a minor one by the agent's word,
// said as such), and the operator's moves — open the reviewer's conversation, skip or stop a
// running check, hand what stayed open to the agent again, run the review an open pull request went
// without, keep a minor finding that was not fixed in «Знахідки». Presentational: every button
// emits, and the page runs the action.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isLeftMinor, reviewCheckActive, unresolvedFindings, type ReviewCheck, type ReviewFinding, type Session } from '@kermanych/core';
// Directly from core's status module, like KStatusLine (see lib/attention.ts).
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import KBtn from './KBtn.vue';
import KSpinner from './KSpinner.vue';
import { useNow } from '../../composables/useNow';
import { checkStage } from '../../lib/status-line';
import { dur, renderTime } from '../../lib/time';

const props = withDefaults(
  defineProps<{
    session: Session;
    check: ReviewCheck;
    /** The reviewer's session id while its row still exists: «Відкрити сесію Ревізора». */
    reviewer?: string | undefined;
    skipLoading?: boolean | undefined;
    handLoading?: boolean | undefined;
    runLoading?: boolean | undefined;
    /** The findings whose «У Знахідки» runs. */
    fileLoading?: readonly number[] | undefined;
  }>(),
  { reviewer: undefined, skipLoading: false, handLoading: false, runLoading: false, fileLoading: undefined },
);
const emit = defineEmits<{ skip: []; hand: []; run: []; file: [finding: number]; openReviewer: [sessionId: string] }>();

const { t } = useI18n();
const now = useNow(1000);

const stage = computed(() => checkStage(props.check));
const active = computed(() => reviewCheckActive(props.check));
// Nobody skips a minion run's check (decision 13).
const canSkip = computed(() => active.value && props.check.trigger !== 'minion');
const busySession = computed(() => ACTIVE_STATUSES.includes(props.session.status));
// The PR is open and nobody reviewed it (docs/specs/2026-12-24-self-opened-pr-review.md). Before a
// PR «Створити ПР» checks again by itself.
const canRun = computed(() => props.check.state === 'failed' && (!!props.session.prOpened || props.session.status === 'in_review'));
// The «Знахідка» links the pull request, so it waits for the turn that is opening it.
const prOpening = computed(() => busySession.value && !props.session.prOpened && props.check.trigger !== 'manual');
const open = computed(() => unresolvedFindings(props.check.findings));
const timeText = computed(() => {
  const c = props.check;
  const time = renderTime(t, dur(Math.max(0, (c.endedAt ? Date.parse(c.endedAt) : now.value) - Date.parse(c.startedAt))));
  return t(active.value ? 'reviewCheck.running' : 'reviewCheck.took', { time });
});

type Row = ReviewFinding & { status: NonNullable<ReviewFinding['resolution']> | 'open' | 'listed' | 'said_fixed' | 'said_left'; tone: 'ok' | 'bad' | 'none' };
// How a finding stands: a serious one says what the recheck found, or «без відповіді» until there
// is one. A minor one says what the agent said — never in the green of a fix the reviewer saw — and
// one of a check from before minor findings went to the agent is only listed in the PR.
function row(f: ReviewFinding): Row {
  if (f.severity === 'minor') {
    const said = f.answer === 'fixed' ? 'said_fixed' : f.answer === 'left' ? 'said_left' : f.answer || active.value ? 'open' : 'listed';
    return { ...f, status: said, tone: 'none' };
  }
  const status = f.resolution ?? 'open';
  const tone = status === 'fixed' || status === 'dispute_accepted' ? 'ok' : status === 'open' && active.value ? 'none' : 'bad';
  return { ...f, status, tone };
}
const rows = computed(() => {
  const still = new Set(open.value.map((f) => f.id));
  return [...props.check.findings].sort((a, b) => Number(still.has(b.id)) - Number(still.has(a.id)) || a.id - b.id).map(row);
});
</script>

<style scoped lang="scss">
.k-rcp {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  min-width: 0;
}

.k-rcp__state {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  margin: 0;
  font-weight: var(--k-fw-semibold);
}

.k-rcp--done { color: var(--k-success); }
.k-rcp--failed { color: var(--k-danger); }
.k-rcp--running { color: var(--k-state-running); }

.k-rcp__meta,
.k-rcp__detail {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  overflow-wrap: anywhere;
}

.k-rcp__detail { color: var(--k-warning); }

.k-rcp__list {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.k-rcp__finding {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
  padding: var(--k-sp-2);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-sm);
}

.k-rcp__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--k-sp-2);
  margin: 0;
  font-size: var(--k-fs-xs);
}

.k-rcp__sev {
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.k-rcp__sev--blocker { color: var(--k-danger); }
.k-rcp__sev--major { color: var(--k-warning); }

.k-rcp__where {
  flex: 1 1 0;
  min-width: 0;
  color: var(--k-muted);
  overflow-wrap: anywhere;
}

.k-rcp__res { color: var(--k-faint); }
.k-rcp__res--ok { color: var(--k-success); }
.k-rcp__res--bad { color: var(--k-danger); }

.k-rcp__title {
  margin: 0;
  overflow-wrap: anywhere;
}

.k-rcp__more {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);

  summary { cursor: pointer; }
}

.k-rcp__label {
  margin: var(--k-sp-1) 0 0;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.k-rcp__text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.k-rcp__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--k-sp-2);
}
</style>
