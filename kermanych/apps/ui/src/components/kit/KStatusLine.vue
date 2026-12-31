<template>
  <!-- COMPACT: the status row of an agent's card in the «Агенти» list — the pipeline as dots and
       the current stage's name only: a note would not fit the card, so it lives in the tooltip.
       Two exceptions: an agent that waits for an answer says that instead of the stage — a finished
       turn stands on the same stage in the same colour, and this is what the list is scanned for —
       and so does one whose turn hangs.
       No actions: the card is itself a button. -->
  <div v-if="variant === 'compact'" v-tip="compactTip" class="k-sl k-sl--compact">
    <span class="k-sl__dots" aria-hidden="true">
      <span v-for="s in pipeline.stages" :key="s.key" class="k-sl__dot" :class="`k-sl--${s.state}`" />
    </span>
    <span class="k-sl__compact-text mono" :class="`k-sl--${currentStage.state}`">{{ t(waitsForAnswer ? 'statusLine.note.waiting' : session.stalled ? 'statusLine.note.stalled' : `statusLine.stage.${currentStage.key}`) }}</span>
  </div>

  <!-- MINIMIZED: the full line folded by the operator (`statusLineMinimized`) — one thin bar per
       stage across the pane, each with its tooltip. The whole strip unfolds it; no actions. -->
  <div v-else-if="minimized" class="k-sl k-sl--mini" role="status" :aria-label="t('statusLine.label')">
    <button type="button" class="k-sl__bars" :aria-label="t('statusLine.expand')" @click="minimized = false">
      <span v-for="s in pipeline.stages" :key="s.key" v-tip="tipOf(s)" class="k-sl__bar" :class="`k-sl--${s.state}`" />
      <KIcon name="chevronDown" class="k-sl__bars-icon" />
    </button>
  </div>

  <!-- FULL: under the session tab row, the width of the pane, on every tab. -->
  <div v-else class="k-sl k-sl--full" role="status" :aria-label="t('statusLine.label')">
    <ol class="k-sl__pipe">
      <li
        v-for="(s, i) in pipeline.stages"
        :key="s.key"
        class="k-sl__stage"
        :class="[`k-sl--${s.state}`, { 'k-sl__stage--key': s.key === pipeline.current || s.state === 'failed' }]"
      >
        <span v-if="i" class="k-sl__link" :class="{ 'k-sl__link--on': s.state !== 'todo' && s.state !== 'unknown' }" aria-hidden="true" />
        <button
          v-if="detailed(s.key)"
          :ref="(el) => setAnchor(null, s.key, el)"
          type="button"
          class="k-sl__body k-sl__body--btn"
          aria-haspopup="dialog"
          :aria-expanded="isOpen(null, s.key)"
          :aria-label="t('statusLine.details', { stage: t(`statusLine.stage.${s.key}`) })"
          v-tip="tipOf(s)"
          @click="toggleStage(s.key, null)"
        >
          <span class="k-sl__node"><KSpinner v-if="s.state === 'running'" :size="11" /><template v-else>{{ NODE[s.state] }}</template></span>
          <span class="k-sl__name">{{ t(`statusLine.stage.${s.key}`) }}</span>
        </button>
        <a
          v-else-if="s.key === 'pr' && prUrl && s.state === 'done'"
          class="k-sl__body k-sl__body--link"
          :href="prUrl"
          target="_blank"
          rel="noopener"
          v-tip="[t('statusLine.openPr', { host: hostName(loop?.provider, prUrl) }), renderNote(t, s.note)].filter(Boolean).join(' · ')"
        >
          <span class="k-sl__node">{{ NODE[s.state] }}</span>
          <span class="k-sl__name">{{ t(`statusLine.stage.${s.key}`) }}</span>
        </a>
        <span v-else class="k-sl__body" v-tip="tipOf(s)">
          <span class="k-sl__node"><KSpinner v-if="s.state === 'running'" :size="11" /><template v-else>{{ NODE[s.state] }}</template></span>
          <span class="k-sl__name">{{ t(`statusLine.stage.${s.key}`) }}</span>
        </span>
      </li>
    </ol>

    <span class="k-sl__actions">
      <!-- Not while the worktree setup runs: the agent starts once it ends, and the api refuses a skip then. -->
      <KBtn v-if="session.status === 'queued' && session.slotWait && session.worktreeSetup?.state !== 'running'" variant="secondary" :loading="busy.runNow" :disabled="blocked" @click="emit('runNow')">{{ t('statusLine.action.runNow') }}</KBtn>
      <KBtn v-if="stalled" variant="secondary" :loading="busy.restart" :disabled="blocked" @click="emit('restart')">{{ t('statusLine.action.restart') }}</KBtn>
      <KBtn v-if="waitsForAnswer" variant="secondary" @click="emit('answer')">{{ t('statusLine.action.answer') }}</KBtn>
      <!-- Asked in plain text (docs/specs/2026-12-29-awaiting-reply.md): the mark waits for an answer,
           so a question that needs none has its own way out. -->
      <KBtn v-if="awaitsReply(session)" variant="ghost" :loading="busy.replyDismiss" :disabled="blocked" v-tip="t('statusLine.replyDismissTip')" @click="emit('replyDismiss')">{{ t('statusLine.action.replyDismiss') }}</KBtn>
      <template v-if="session.status === 'error'">
        <KBtn v-if="signIn" variant="secondary" @click="emit('signIn')">{{ t('statusLine.action.signIn') }}</KBtn>
        <KBtn v-else variant="secondary" :loading="busy.resume" :disabled="blocked" @click="emit('resume')">{{ t('statusLine.action.resume') }}</KBtn>
      </template>
      <KBtn
        v-if="fix"
        variant="secondary"
        :loading="busy.resolve"
        :disabled="blocked || busySession"
        v-tip="busySession ? t('statusLine.fixBusy') : ''"
        @click="emit('resolve')"
      >{{ t('statusLine.action.resolve') }}</KBtn>
      <KBtn v-if="session.status === 'stopped' && !session.archived" variant="secondary" :loading="busy.continue" :disabled="blocked" @click="emit('continue')">{{ t('statusLine.action.continue') }}</KBtn>
      <!-- Paused on the plan's usage limit: continue now, or keep the pause without its timer. -->
      <template v-if="session.status === 'paused_limit'">
        <KBtn variant="secondary" :loading="busy.limitResume" :disabled="blocked" @click="emit('limitResume')">{{ t('statusLine.action.limitResume') }}</KBtn>
        <KBtn v-if="session.limitPause && !session.limitPause.hold" variant="ghost" :loading="busy.limitCancel" :disabled="blocked" @click="emit('limitCancel')">{{ t('statusLine.action.limitCancel') }}</KBtn>
      </template>
      <!-- The session's own PR's loop. A pipeline that follows a linked repository's PR (the
           own repository opened none) leaves its actions to that repository's row below. -->
      <template v-if="watching && !loop!.repo">
        <KBtn v-if="loop!.loop.phase === 'paused'" variant="secondary" :loading="busy.loopResume" @click="emit('loopResume')">{{ t('prLoop.action.resume') }}</KBtn>
        <KBtn
          v-if="canSend(loop!)"
          variant="secondary"
          :loading="busy.loopSend"
          :disabled="busySession"
          v-tip="busySession ? t('prLoop.busy') : ''"
          @click="emit('loopSend')"
        >{{ t('prLoop.action.send') }}</KBtn>
      </template>
      <!-- A check in flight (docs/specs/2026-12-22-agent-team-workflow.md, decision 13): before a
           pull request «Пропустити» opens the PR without it; the operator's own ⚖ just stops.
           Not a minion run's: nobody skips that one. -->
      <KBtn v-if="checkSkippable" variant="secondary" :loading="busy.checkSkip" @click="emit('checkSkip')">{{ t(session.check?.trigger === 'pr' ? 'statusLine.action.checkSkip' : 'statusLine.action.checkStop') }}</KBtn>
      <!-- A failed worktree setup (decision 5), when the status asks for nothing else. -->
      <KBtn
        v-if="setupRetry"
        variant="secondary"
        :loading="busy.setupRerun"
        :disabled="blocked || setupBlocked"
        v-tip="setupBlocked ? t('statusLine.setup.turnRunning') : ''"
        @click="emit('setupRerun')"
      >{{ t('statusLine.action.setupRerun') }}</KBtn>
      <!-- Folds the line to bars (`statusLineMinimized`); the last control, so it stays put. -->
      <KIconButton :title="t('statusLine.minimize')" @click="minimized = true"><KIcon name="chevronUp" class="k-sl__fold-icon" /></KIconButton>
    </span>

    <!-- A cross-repo session's linked repositories' PRs (docs/specs/2026-12-02-cross-repo-cards.md,
         decision 11): one row each — the repository, its PR, CI / Ревʼю / Злиття (CI and Ревʼю
         open the same details popover) and the loop's own actions for that PR. -->
    <ul v-if="repoRows.length" class="k-sl__repos" :aria-label="t('prLoop.repos.label')">
      <li v-for="r in repoRows" :key="r.repo" class="k-sl__repo">
        <span class="k-sl__repo-name">{{ r.name }}</span>
        <a v-if="r.state.pr" class="k-sl__pop-link mono" :href="r.state.pr.url" target="_blank" rel="noopener" v-tip="t('statusLine.openPr', { host: hostName(r.state.provider, r.state.pr.url) })">#{{ r.state.pr.number }}</a>
        <span v-else class="k-sl__muted">{{ t('prLoop.repos.noPr') }}</span>
        <template v-for="s in r.stages" :key="s.key">
          <button
            v-if="r.watching && s.key !== 'merge'"
            :ref="(el) => setAnchor(r.repo, s.key, el)"
            type="button"
            class="k-sl__chip k-sl__chip--btn"
            :class="`k-sl--${s.state}`"
            aria-haspopup="dialog"
            :aria-expanded="isOpen(r.repo, s.key)"
            :aria-label="t('prLoop.repos.details', { stage: t(`statusLine.stage.${s.key}`), repo: r.name })"
            v-tip="tipOf(s)"
            @click="toggleStage(s.key, r.repo)"
          ><span class="k-sl__chip-dot" aria-hidden="true" />{{ t(`statusLine.stage.${s.key}`) }}</button>
          <span v-else class="k-sl__chip" :class="`k-sl--${s.state}`" v-tip="tipOf(s)"><span class="k-sl__chip-dot" aria-hidden="true" />{{ t(`statusLine.stage.${s.key}`) }}</span>
        </template>
        <span v-if="r.watching" class="k-sl__repo-actions">
          <KBtn
            v-if="r.state.loop.phase === 'paused'"
            variant="secondary"
            :loading="busy.repoLoopResume?.includes(r.repo)"
            @click="emit('loopResume', r.repo)"
          >{{ t('prLoop.action.resume') }}</KBtn>
          <KBtn
            v-if="canSend(r.state)"
            variant="secondary"
            :loading="busy.repoLoopSend?.includes(r.repo)"
            :disabled="busySession"
            v-tip="busySession ? t('prLoop.busy') : ''"
            @click="emit('loopSend', r.repo)"
          >{{ t('prLoop.action.send') }}</KBtn>
        </span>
      </li>
    </ul>

    <!-- The details of «Підготовка» (worktree setup: command, run, live log, «Запустити ще раз»)
         and of CI and Ревʼю (decision 4): what the merge-box rows used to say, with the
         per-comment «Передати». Under <body>, placed by useAnchoredMenu. -->
    <Teleport to="body">
      <div
        v-if="menu.open.value && openStage === 'setup' && session.worktreeSetup"
        ref="menuEl"
        class="k-sl__pop k-sl__pop--wide"
        role="dialog"
        :aria-label="t('statusLine.details', { stage: t('statusLine.stage.setup') })"
      >
        <p class="k-sl__pop-title mono">{{ t('statusLine.stage.setup') }}</p>
        <KWorktreeSetupPanel :session="session" :run="session.worktreeSetup" :loading="busy.setupRerun" @rerun="emit('setupRerun')" />
      </div>
      <div
        v-else-if="menu.open.value && openStage === 'check' && session.check"
        ref="menuEl"
        class="k-sl__pop k-sl__pop--wide"
        role="dialog"
        :aria-label="t('statusLine.details', { stage: t('statusLine.stage.check') })"
      >
        <p class="k-sl__pop-title mono">{{ t('statusLine.stage.check') }}</p>
        <KReviewCheckPanel
          :session="session"
          :check="session.check"
          :reviewer="checkReviewer"
          :skip-loading="busy.checkSkip"
          :hand-loading="busy.checkHand"
          :run-loading="busy.checkRun"
          :file-loading="busy.checkFile"
          @skip="emit('checkSkip')"
          @hand="emit('checkHand')"
          @run="emit('checkRun')"
          @file="emit('checkFile', $event)"
          @open-reviewer="onOpenReviewer"
        />
      </div>
      <div
        v-else-if="menu.open.value && openStage && popLoop"
        ref="menuEl"
        class="k-sl__pop"
        role="dialog"
        :aria-label="t('statusLine.details', { stage: t(`statusLine.stage.${openStage}`) })"
      >
        <p class="k-sl__pop-title mono">{{ t(`statusLine.stage.${openStage}`) }}<template v-if="popName"> · {{ popName }}</template></p>

        <template v-if="openStage === 'ci'">
          <p class="k-sl__pop-row" :class="`k-sl__ci--${popLoop.ci.state}`">{{ ciText(popLoop) }}</p>
          <ul v-if="popLoop.ci.failed.length" class="k-sl__pop-list">
            <li v-for="f in popLoop.ci.failed" :key="f.name">
              <a v-if="f.url" class="k-sl__pop-link" :href="f.url" target="_blank" rel="noopener">{{ f.name }}</a>
              <span v-else>{{ f.name }}</span>
            </li>
          </ul>
          <p v-if="popLoop.ci.stuckMin !== undefined" class="k-sl__pop-row k-sl__warn">{{ t('prLoop.ci.stuck', { min: popLoop.ci.stuckMin }) }}</p>
          <!-- The rights it names and the «other GitHub Apps» note are GitHub's own. -->
          <template v-if="(popLoop.provider ?? 'github') === 'github'">
            <p v-if="popLoop.ci.checksDenied" class="k-sl__pop-row k-sl__warn">{{ t('prLoop.ci.checksDenied') }}</p>
            <p v-else-if="popLoop.ci.checksVia" class="k-sl__pop-row">{{ t('prLoop.ci.viaActions') }}</p>
          </template>
          <p v-else-if="popLoop.ci.checksDenied" class="k-sl__pop-row k-sl__warn">{{ t('prLoop.ci.checksDeniedHost', { host: hostName(popLoop.provider) }) }}</p>
        </template>

        <template v-else>
          <p class="k-sl__pop-row">
            {{ t(`prLoop.review.${popLoop.review.decision}`) }}<template v-if="popLoop.review.pending"> · {{ t('prLoop.review.pending', { n: popLoop.review.pending }, popLoop.review.pending) }}</template>
          </p>
          <p v-if="popLoop.review.trustUnknown" class="k-sl__pop-row k-sl__warn">{{ t('prLoop.review.trustUnknown') }}</p>
          <ul v-if="popLoop.review.untrusted.length" class="k-sl__pop-list">
            <li v-for="c in popLoop.review.untrusted" :key="c.key" class="k-sl__pop-item">
              <a class="k-sl__pop-link" :href="c.url" target="_blank" rel="noopener">@{{ c.author }}</a>
              <span class="k-sl__muted">{{ t('prLoop.review.untrusted') }}</span>
              <KBtn
                variant="ghost"
                :loading="busy.pass?.includes(c.key)"
                :disabled="busySession"
                v-tip="busySession ? t('prLoop.busy') : ''"
                @click="emit('pass', c.key, popLoop?.repo)"
              >{{ t('prLoop.review.pass') }}</KBtn>
            </li>
          </ul>
          <p class="k-sl__pop-label mono">{{ t('prLoop.row.loop') }}</p>
          <p class="k-sl__pop-row">{{ loopText(popLoop) }}</p>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue';
import { useI18n } from 'vue-i18n';
import { reviewCheckActive, type GitProvider, type PrLoopState, type Session } from '@kermanych/core';
// Directly from core's status module, like lib/attention.ts (see the note there).
import { ACTIVE_STATUSES, awaitsReply, looksStalled, shownStatus } from '@kermanych/core/status';
import KBtn from './KBtn.vue';
import KIcon from './KIcon.vue';
import KIconButton from './KIconButton.vue';
import KSpinner from './KSpinner.vue';
import KWorktreeSetupPanel from './KWorktreeSetupPanel.vue';
import KReviewCheckPanel from './KReviewCheckPanel.vue';
import { useNow } from '../../composables/useNow';
import { useAnchoredMenu } from '../../composables/useAnchoredMenu';
import { relativeTime, renderTime } from '../../lib/time';
import { needsSignIn } from '../../lib/session-auth';
import {
  conflictFix,
  gitHostPart,
  pipelineLoop,
  pipelineOf,
  prStagesOf,
  prTally,
  renderNote,
  setupRerunBlocked,
  statusLineMinimized,
  type RepoLoop,
  type Stage,
  type StageKey,
  type StageState,
  type StatusLineLoading,
} from '../../lib/status-line';

// The session status line as a stage pipeline, «like GitLab»
// (docs/specs/2026-11-25-status-line-pipeline.md): `Задача → Підготовка → Агент → ПР → CI → Ревʼю →
// Злиття` («Підготовка» only with a worktree setup run, docs/specs/2026-12-02-worktree-setup.md),
// each stage ✓ / spinner / ● / ✗ / ○, its short note in the stage's tooltip; which stage and what
// state is lib/status-line.ts `pipelineOf`. Two variants: `full` sits under the session tab row
// with the action the status asks for, and the operator can fold it to a strip of thin bars (one
// device-wide choice, `statusLineMinimized`); `compact` is the status row of an agent's card.
// A narrow pane keeps the current and failed stages named and shrinks the rest to their node (a
// container query, no measuring). CI and Ревʼю open a popover with the «Петля після ПР» details,
// «Підготовка» one with the setup's command, run and live log (KWorktreeSetupPanel); the page
// opens the latter itself through `openSetup` (the «Сесія» tab's `WORKTREE` row). «Перевірка»
// (only once the branch has a check, docs/specs/2026-12-22-agent-team-workflow.md) opens one with
// the check's findings and the operator's moves on it (KReviewCheckPanel).
//
// Presentational like the rest of the kit: every button emits, and the page wires it to the
// action the rest of the page runs (AgentsPage). `loading` drives each button's spinner;
// `blocked` — another action on this session is still settling (stores/pending). `repoLoops`: a
// cross-repo session's linked repositories' PRs (docs/specs/2026-12-02-cross-repo-cards.md): the
// full line lists each with its own loop actions, the compact one counts the merged PRs.
const props = withDefaults(
  defineProps<{
    session: Session;
    loop?: PrLoopState | null | undefined;
    repoLoops?: readonly RepoLoop[] | undefined;
    variant?: 'full' | 'compact';
    loading?: StatusLineLoading | undefined;
    blocked?: boolean;
    /** The session of the check's «Ревізор» while its row exists: the panel can open it. */
    checkReviewer?: string | undefined;
  }>(),
  { loop: null, repoLoops: () => [], variant: 'full', loading: undefined, blocked: false, checkReviewer: undefined },
);

const emit = defineEmits<{
  /** `queued` behind the slot limit: «Запустити зараз». */
  runNow: [];
  /** A stalled turn: «Перезапустити». */
  restart: [];
  /** The agent waits for an answer: «Відповісти» — the page focuses where it goes. */
  answer: [];
  /** A question asked in plain text: «Відповідь не потрібна». */
  replyDismiss: [];
  /** `error` «Відновити»: wake the session. */
  resume: [];
  /** `stopped` «Продовжити»: the agent goes on with its work. */
  continue: [];
  /** A provider sign-in error: «Увійти» — the page re-checks the sign-in. */
  signIn: [];
  /** «Виправити»: a turn that ended mid-merge (`conflict`), or an open PR that conflicts with its
   *  base (`conflictFix`); the page picks the action by the same rule. */
  resolve: [];
  /** The loop paused on its round limit: «Продовжити петлю». `repo`: a linked repository's PR
   *  (its project id); absent = the session's own. */
  loopResume: [repo?: string];
  /** «Передати агенту»: hand the PR's feedback over now. */
  loopSend: [repo?: string];
  /** «Передати» on one comment from an author without access: its key, and the PR's repo. */
  pass: [key: string, repo?: string];
  /** A failed worktree setup: «Запустити ще раз» (the line's action and the panel's button). */
  setupRerun: [];
  /** `paused_limit`: «Продовжити зараз». */
  limitResume: [];
  /** `paused_limit` with a timer: «Скасувати автопродовження». */
  limitCancel: [];
  /** A check in flight: «Пропустити перевірку» / «Зупинити перевірку». */
  checkSkip: [];
  /** A settled check with findings left open: «Передати незакрите виконавцю». */
  checkHand: [];
  /** An open PR whose review did not happen: «Запустити Ревізора». */
  checkRun: [];
  /** «У Знахідки» on a minor finding the agent did not fix: its number. */
  checkFile: [finding: number];
  /** «Відкрити сесію Ревізора» in the check's panel. */
  openSession: [sessionId: string];
}>();

const { t } = useI18n();
// The full line shows a silence in seconds; a list card only minutes.
const now = useNow(props.variant === 'full' ? 1000 : 15_000);

// `todo` is the empty ring itself; a glyph inside it would read as ◎.
const NODE: Record<StageState, string> = { done: '✓', running: '', waiting: '●', failed: '✗', todo: '', unknown: '–' };

const linkedStates = computed(() => props.repoLoops.map((r) => r.state));
// The loop the pipeline's PR stages follow: the own PR's, or a linked one's when the own
// repository opened none (lib/status-line.ts `pipelineLoop`).
const pipeLoop = computed(() => pipelineLoop(props.session, props.loop, linkedStates.value));
const pipeline = computed(() => pipelineOf(props.session, pipeLoop.value, now.value));
const currentStage = computed(() => pipeline.value.stages.find((s) => s.key === pipeline.value.current) ?? pipeline.value.stages[0]!);

// An open form or step, or a turn that ended on a question.
const waitsForAnswer = computed(() => shownStatus(props.session) === 'waiting_input');
const signIn = computed(() => props.session.status === 'error' && needsSignIn(props.session.errorCode));
const stalled = computed(() => looksStalled(props.session, now.value));
const busySession = computed(() => ACTIVE_STATUSES.includes(props.session.status));
const fix = computed(() => conflictFix(props.session, props.loop));
const checkSkippable = computed(() => reviewCheckActive(props.session.check) && props.session.check?.trigger !== 'minion');
const busy = computed<StatusLineLoading>(() => props.loading ?? {});

// The loop state worth acting on: an open PR the loop can read.
const loop = computed(() => (props.session.prOpened || props.session.status === 'in_review' ? pipeLoop.value : null));
const isWatching = (l: PrLoopState): boolean => !l.unavailable && l.loop.phase !== 'ended';
const watching = computed(() => !!loop.value && isWatching(loop.value));
const prUrl = computed(() => loop.value?.pr?.url ?? props.session.prUrl);
// The PR's host by name for «Відкрити PR на …» and the CI notes: GitHub, GitLab, Bitbucket or
// «Git-хостинг» (docs/specs/2026-12-07-git-providers.md).
const hostName = (provider: GitProvider | undefined, url?: string): string => renderNote(t, [gitHostPart(provider, url)]);

// «Передати агенту»: manual mode with something to pass, or a loop paused on its limit (the
// manual pass works past it). The api refuses a pass with nothing in it and says so.
function canSend(state: PrLoopState): boolean {
  const l = state.loop;
  return l.mode === 'manual' || l.phase === 'paused' || l.phase === 'manual_ready';
}

// The linked repositories' rows: CI / Ревʼю / Злиття of each PR, its base named in a conflict.
const repoRows = computed(() =>
  props.repoLoops.map((r) => ({
    ...r,
    stages: prStagesOf(r.state, props.session.extraRepos?.find((x) => x.projectId === r.repo)?.baseBranch),
    watching: isWatching(r.state),
  })),
);

// «Запустити ще раз» on the right: the setup failed and the status asks for nothing else. Disabled
// while the agent's turn runs (the api refuses then too).
const setupBlocked = computed(() => setupRerunBlocked(props.session));
const setupRetry = computed(() => {
  const s = props.session;
  if (s.kind !== 'agent' || s.worktreeSetup?.state !== 'failed') return false;
  const other =
    (s.status === 'queued' && !!s.slotWait) ||
    stalled.value ||
    waitsForAnswer.value ||
    s.status === 'error' ||
    s.status === 'conflict' ||
    (s.status === 'stopped' && !s.archived) ||
    s.status === 'paused_limit' ||
    watching.value;
  return !other;
});

/** The stage's tooltip: its name, its note in full (the line itself shows only the name) and
 *  the reason. */
function tipOf(s: Stage): string {
  return [t(`statusLine.stage.${s.key}`), renderNote(t, s.note), s.tip ? renderNote(t, s.tip) : ''].filter(Boolean).join(' · ');
}

// A cross-repo session's card also says how many of its PRs are merged.
const compactTip = computed(() => {
  const tally = prTally(props.loop, linkedStates.value);
  const tip = tipOf(currentStage.value);
  return tally ? `${tip} · ${t('prLoop.repos.tally', { merged: tally.merged, total: tally.total })}` : tip;
});

// A local alias, so the template can assign it (an imported binding is read-only there).
const minimized = statusLineMinimized;

// ── Подробиці: Підготовка / CI / Ревʼю ──────────────────────────────────────────────────────
// One popover for the pipeline's PR (`openFor` null) and each linked repository's row
// (`openFor` its project id).
const detailed = (key: StageKey): boolean =>
  key === 'setup' ? !!props.session.worktreeSetup : key === 'check' ? !!props.session.check : watching.value && (key === 'ci' || key === 'review');
const anchors = new Map<string, HTMLElement>();
const anchorKey = (repo: string | null, key: StageKey): string => `${repo ?? ''}|${key}`;
function setAnchor(repo: string | null, key: StageKey, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLElement) anchors.set(anchorKey(repo, key), el);
  else anchors.delete(anchorKey(repo, key));
}
const anchorEl = ref<HTMLElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const openStage = ref<StageKey | null>(null);
// «Перевірка»'s findings are read as a whole: its panel takes the height the window has.
const menu = useAnchoredMenu(anchorEl, menuEl, () => (openStage.value === 'check' ? Infinity : undefined));
const openFor = ref<string | null>(null);
const isOpen = (repo: string | null, key: StageKey): boolean => menu.open.value && openStage.value === key && openFor.value === repo;
function toggleStage(key: StageKey, repo: string | null): void {
  if (isOpen(repo, key)) {
    menu.close();
    return;
  }
  menu.close();
  openStage.value = key;
  openFor.value = repo;
  anchorEl.value = anchors.get(anchorKey(repo, key)) ?? null;
  void menu.show();
}
// The open row, the state the popover shows (null once it can no longer be watched) and the
// repository it names.
const openRow = computed(() => (openFor.value === null ? undefined : repoRows.value.find((r) => r.repo === openFor.value)));
const popLoop = computed<PrLoopState | null>(() => {
  if (openFor.value === null) return watching.value ? loop.value : null;
  return openRow.value?.watching ? openRow.value.state : null;
});
const popName = computed(() => openRow.value?.name ?? '');
// What the open popover shows: the session's worktree setup, its check, or a PR's loop state.
const popOpen = computed(() => {
  if (openFor.value !== null) return !!popLoop.value;
  if (openStage.value === 'setup') return !!props.session.worktreeSetup;
  return openStage.value === 'check' ? !!props.session.check : !!popLoop.value;
});
// The loop went away (PR merged, session left review), the line folded to bars, or another
// session took the line: nothing left to anchor the popover to.
watch([popOpen, minimized, () => props.session.id], ([open, folded], [, , id]) => {
  if (!open || folded || id !== props.session.id) menu.close();
});

// The reviewer's session takes the pane: the popover would hang over another session's line.
function onOpenReviewer(sessionId: string): void {
  menu.close();
  emit('openSession', sessionId);
}

/** Open «Підготовка»'s panel from elsewhere on the page; a folded line unfolds first. */
async function openSetup(): Promise<void> {
  if (!props.session.worktreeSetup || props.variant !== 'full') return;
  minimized.value = false;
  await nextTick();
  if (!isOpen(null, 'setup')) toggleStage('setup', null);
}
defineExpose({ openSetup });


function ciText(l: PrLoopState): string {
  const ci = l.ci;
  switch (ci.state) {
    case 'pending':
      return t('prLoop.ci.pending', { done: ci.done, total: ci.total });
    case 'success':
      return t('prLoop.ci.success', { total: ci.total });
    case 'failure':
      return t('prLoop.ci.failure', { n: ci.failed.length, total: ci.total }, ci.failed.length);
    default:
      return t(ci.checksDenied ? 'statusLine.note.noData' : 'prLoop.ci.none');
  }
}

function loopText(state: PrLoopState): string {
  const l = state.loop;
  const parts = [t(`prLoop.mode.${l.mode}`)];
  if (l.mode === 'auto') parts.push(t('prLoop.round', { round: l.round, max: l.maxRounds }));
  if (l.lastSentAt) parts.push(t('prLoop.lastSent', { time: renderTime(t, relativeTime(l.lastSentAt, now.value)) }));
  parts.push(l.phase === 'paused' ? t('prLoop.phase.paused', { n: l.maxRounds }, l.maxRounds) : t(`prLoop.phase.${l.phase}`));
  return parts.join(' · ');
}
</script>

<style scoped lang="scss">
.k-sl {
  --k-sl-tone: var(--k-faint);
  min-width: 0;
  color: var(--k-muted);
}

.k-sl--done { --k-sl-tone: var(--k-state-done); }
.k-sl--running { --k-sl-tone: var(--k-state-running); }
.k-sl--waiting { --k-sl-tone: var(--k-state-waiting); }
.k-sl--failed { --k-sl-tone: var(--k-state-error); }
.k-sl--todo,
.k-sl--unknown { --k-sl-tone: var(--k-faint); }

// ── Compact ──────────────────────────────────────────────────────────────────
// One line that never wraps: the card keeps its height; the whole line is the tooltip.
.k-sl--compact {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
}

.k-sl__dots {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.k-sl__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--k-sl-tone);

  &.k-sl--todo,
  &.k-sl--unknown {
    background: transparent;
    border: 1px solid var(--k-line-strong);
  }

  // The stage that runs pulses, as KStatusDot does.
  &.k-sl--running { animation: k-sl-pulse 1.1s ease-in-out infinite; }
}

.k-sl__compact-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: var(--k-fs-xs);
  color: var(--k-sl-tone);

  &.k-sl--done,
  &.k-sl--todo,
  &.k-sl--unknown { color: var(--k-muted); }
}

// ── Minimized ────────────────────────────────────────────────────────────────
// The full line folded: one thin bar per stage, the width of the pane. A bar's box is taller
// than its paint so its tooltip is easy to hover.
.k-sl--mini {
  flex: none;
  border-bottom: 1px solid var(--k-line);
}

.k-sl__bars {
  display: flex;
  align-items: center;
  gap: 3px;
  width: 100%;
  padding: 2px var(--k-sp-3);
  border: 0;
  background: transparent;
  color: var(--k-faint);
  cursor: pointer;

  &:hover { background: var(--k-surface2); color: var(--k-muted); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: -1px; }
}

.k-sl__bar {
  flex: 1 1 0;
  position: relative;
  height: 10px;

  &::before {
    content: '';
    position: absolute;
    inset: 3px 0;
    border-radius: 2px;
    background: var(--k-sl-tone);
  }

  &.k-sl--todo::before,
  &.k-sl--unknown::before { background: var(--k-line-strong); }

  &.k-sl--running::before { animation: k-sl-pulse 1.1s ease-in-out infinite; }
}

.k-sl__bars-icon,
.k-sl__fold-icon { --k-icon-size: var(--k-icon-xs); }

.k-sl__bars-icon {
  flex: none;
  margin-left: var(--k-sp-1);
}

// ── Full ─────────────────────────────────────────────────────────────────────
.k-sl--full {
  flex: none;
  display: flex;
  // The buttons drop under the pipeline when both cannot share the row (a narrow pane with
  // two loop actions): the pipeline never runs under them.
  flex-wrap: wrap;
  align-items: center;
  gap: var(--k-sp-2) var(--k-sp-3);
  padding: var(--k-sp-2) var(--k-sp-3);
  border-bottom: 1px solid var(--k-line);
  font-size: var(--k-fs-sm);
  container-type: inline-size;
}

.k-sl__pipe {
  flex: 1 1 auto;
  // Every node, the links at their shortest and the current stage's name.
  min-width: min(100%, 220px);
  overflow: hidden;
  display: flex;
  align-items: flex-start;
  margin: 0;
  padding: 0;
  list-style: none;
}

.k-sl__stage {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: flex-start;
}

.k-sl__link {
  // A `width`, not a flex-basis: an empty span's max-content is 0, so a basis would be left out
  // of the stage's intrinsic width and then taken from the words.
  flex: 0 1 auto;
  width: 32px;
  min-width: 8px;
  height: 1.5px;
  margin: 10px 6px 0;
  background: var(--k-line-strong);

  &--on { background: var(--k-success); }
}

.k-sl__body {
  min-width: 0;
  display: grid;
  // `auto`, not minmax(0, …): the stage keeps its natural width while there is room, and the
  // name (overflow hidden, so its automatic minimum is 0) ellipsizes when there is not.
  grid-template-columns: 20px auto;
  grid-template-rows: 20px;
  column-gap: 6px;
  align-items: center;
  padding: 1px 4px 1px 1px;
  border: 0;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: none;
}

.k-sl__body--btn,
.k-sl__body--link {
  cursor: pointer;

  &:hover { background: var(--k-surface2); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 1px; }
}

.k-sl__node {
  grid-row: 1;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  box-sizing: border-box;
  border: 1.5px solid var(--k-sl-tone);
  border-radius: 50%;
  color: var(--k-sl-tone);
  font-size: 10px;
  line-height: 1;
}

.k-sl--done .k-sl__node,
.k-sl--failed .k-sl__node {
  background: var(--k-sl-tone);
  color: var(--k-on-accent);
}

.k-sl__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--k-text);
  font-weight: var(--k-fw-medium);
}

.k-sl--todo .k-sl__name,
.k-sl--unknown .k-sl__name { color: var(--k-faint); font-weight: var(--k-fw-regular); }

// Narrow pane (decision 5): only the current and failed stages keep their names.
@container (max-width: 760px) {
  // The shrunk stages keep their node whole; the names of the key ones take what is left.
  .k-sl__stage:not(.k-sl__stage--key) {
    flex: none;

    .k-sl__name { display: none; }
    .k-sl__body { column-gap: 0; padding-right: 1px; }
  }

  .k-sl__link { width: 16px; min-width: 6px; margin-inline: 3px; }
}

// Very narrow (a button beside the pipeline in a ~400px pane): the links go hairline-short so
// the current stage keeps a readable name.
@container (max-width: 480px) {
  .k-sl__link { width: 4px; min-width: 4px; margin-inline: 1px; }
}

.k-sl__actions {
  flex: none;
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  // Two actions side by side («Продовжити зараз» + «Скасувати автопродовження») wrap onto a
  // second row in a narrow pane instead of running past its edge.
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 100%;

  &:empty { display: none; }
}

// ── Linked repositories' PRs ─────────────────────────────────────────────────
// Under the pipeline, the full width: one row per linked repository's PR.
.k-sl__repos {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.k-sl__repo {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--k-sp-1) var(--k-sp-3);
  min-width: 0;
}

.k-sl__repo-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--k-text);
  font-weight: var(--k-fw-medium);
}

// A stage of a linked PR: its tone as a dot and its name.
.k-sl__chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 4px;
  border: 0;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: inherit;
  font: inherit;
}

.k-sl__chip--btn {
  cursor: pointer;

  &:hover { background: var(--k-surface2); }
  &:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 1px; }
}

.k-sl__chip-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--k-sl-tone);

  .k-sl--todo > &,
  .k-sl--unknown > & {
    background: transparent;
    border: 1px solid var(--k-line-strong);
  }
}

.k-sl__repo-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
}

// ── The CI / Ревʼю popover ───────────────────────────────────────────────────
// «Підготовка»: the log needs the width of a terminal line, as far as the window allows.
.k-sl__pop.k-sl__pop--wide { width: min(560px, calc(100vw - 2 * var(--k-sp-3))); }

.k-sl__pop {
  position: fixed;
  z-index: 6500;
  width: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  background: var(--k-surface);
  border: var(--k-rule-thin) solid var(--k-line-strong);
  border-radius: var(--k-r-lg);
  box-shadow: var(--k-shadow-toast);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
}

.k-sl__pop-title,
.k-sl__pop-label {
  margin: 0;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-accent);
}

.k-sl__pop-label { color: var(--k-faint); }
.k-sl__pop-row { margin: 0; }

.k-sl__pop-list {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.k-sl__pop-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 var(--k-sp-2);
}

.k-sl__pop-link {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--k-line-strong);
  text-underline-offset: 2px;

  &:hover { text-decoration-color: currentColor; }
}

.k-sl__muted { color: var(--k-faint); }
.k-sl__warn { color: var(--k-warning); }
.k-sl__ci--failure { color: var(--k-danger); }
.k-sl__ci--success { color: var(--k-success); }
.k-sl__ci--pending { color: var(--k-state-running); }

@keyframes k-sl-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .k-sl__dot.k-sl--running,
  .k-sl__bar.k-sl--running::before { animation: none; }
}
</style>
