// apps/ui/src/lib/status-line.ts
// The session status line as a stage pipeline (components/kit/KStatusLine.vue,
// docs/specs/2026-11-25-status-line-pipeline.md): which stage a session is on and in what state.
// Pure, like lib/time.ts: every note is a catalog key and its params, rendered by the component,
// so the mapping is testable without vue-i18n. Also the stall threshold KPanel's banner uses on
// the surfaces that have no status line, and the device's choice to fold the line to bars.
import type { Ref } from 'vue';
import {
  detectGitProvider,
  GIT_PROVIDER_NAMES,
  isReadyToMerge,
  limitClock,
  LIMIT_AUTO_RESUME_MAX,
  reviewCheckActive,
  seriousFindings,
  unresolvedFindings,
  type GitProvider,
  type PrLoopState,
  type ReviewCheck,
  type Session,
  type WorktreeSetupRun,
} from '@kermanych/core';
// Directly from core's status module, like lib/attention.ts (see the note there).
import { awaitsReply, shownStatus, turnFailed } from '@kermanych/core/status';
import { dur, relativeTime } from './time';
import { needsSignIn } from './session-auth';
import { persisted } from './persisted';

/**
 * The full line folded to a strip of thin bars, one per stage (KStatusLine). One choice for the
 * whole device, not per session: it is how the operator wants the pane to look, and a per-session
 * fold would spring back open on every switch to another agent.
 */
export const statusLineMinimized: Ref<boolean> = persisted('kermanych.statusLine.minimized', false, (raw) => raw === '1', (on) => (on ? '1' : '0'));

/**
 * A running turn silent this long is stalled: KPanel's stall banner and the status line's
 * «Перезапустити» both key on it. `lastEventAt` is bumped on every agent event but NOT on the
 * operator's sends, so it isolates real agent progress from nudges.
 */
export const STALL_MS = 60_000;

/** Milliseconds a working (`thinking` / `tool`) session has been silent; 0 otherwise. */
export function silentMs(s: Pick<Session, 'status' | 'lastEventAt'>, now: number): number {
  const running = s.status === 'thinking' || s.status === 'tool';
  return running && s.lastEventAt ? Math.max(0, now - s.lastEventAt) : 0;
}

/**
 * The git host a PR lives on, as a note's `host` param (docs/specs/2026-12-07-git-providers.md):
 * the provider the api reported, else the one the PR's URL says, else «Git-хостинг».
 */
export function gitHostPart(provider: GitProvider | undefined, url?: string): NotePart {
  const p = provider ?? detectGitProvider(url);
  return p ? { text: GIT_PROVIDER_NAMES[p] } : { key: 'common.gitHost' };
}

/** The PR number from its URL (GitHub `…/pull/41`, GitLab `…/-/merge_requests/41`, Bitbucket
 *  `…/pull-requests/41`), for a session whose loop state has not arrived. */
export function prNumberFromUrl(url: string | undefined): number | undefined {
  const m = url ? /\/(?:pull|merge_requests|pull-requests)\/(\d+)/.exec(url) : null;
  return m ? Number(m[1]) : undefined;
}

/** What the line's buttons are busy with: bound to each button's `loading`. `pass` lists the
 *  untrusted comments being handed over one by one. */
export type StatusLineLoading = {
  runNow?: boolean;
  restart?: boolean;
  resume?: boolean;
  /** `stopped`: «Продовжити». */
  continue?: boolean;
  resolve?: boolean;
  loopResume?: boolean;
  loopSend?: boolean;
  pass?: readonly string[];
  /** «Запустити ще раз» of a failed worktree setup (the line's action and its panel's). */
  setupRerun?: boolean;
  /** The linked repositories (project ids) whose «Продовжити петлю» / «Передати агенту» runs. */
  repoLoopResume?: readonly string[];
  repoLoopSend?: readonly string[];
  /** «Продовжити зараз» / «Скасувати автопродовження» of a session paused on the plan's limit. */
  limitResume?: boolean;
  limitCancel?: boolean;
  /** «Відповідь не потрібна» of a turn that ended on a question. */
  replyDismiss?: boolean;
  /** «Пропустити перевірку» / «Зупинити перевірку», and the panel's «Передати незакрите виконавцю». */
  checkSkip?: boolean;
  checkHand?: boolean;
  /** «Запустити Ревізора» in the panel of a check that did not happen. */
  checkRun?: boolean;
  /** The minor findings whose «У Знахідки» runs, by number. */
  checkFile?: readonly number[];
};

/**
 * Which conflict «Виправити» fixes (docs/specs/2026-12-02-status-line-conflict-fix.md): `local` —
 * a turn ended mid-merge (status `conflict`), «Вирішувач конфліктів» on the unmerged files; `pr` —
 * the open PR conflicts with its base on GitHub, the api merges the base and pushes. null: none.
 */
export function conflictFix(s: Session, loop: PrLoopState | null | undefined): 'local' | 'pr' | null {
  if (s.status === 'conflict') return 'local';
  const hasPr = !!s.prOpened || s.status === 'in_review';
  return hasPr && loop?.mergeable === 'conflict' && loop.pr?.state === 'open' ? 'pr' : null;
}

/** A cross-repo session's linked repository's PR as the line lists it: the project id, its name
 *  and the loop's state (docs/specs/2026-12-02-cross-repo-cards.md, decision 11). */
export type RepoLoop = { repo: string; name: string; state: PrLoopState };

/**
 * The loop state the pipeline's PR stages follow: the session's own PR's; for a cross-repo session
 * whose own repository opened no PR (no `prUrl`, no state) the first linked PR's, so the pipeline
 * follows the PR that exists instead of showing «no data» for one that does not.
 */
export function pipelineLoop(
  s: Pick<Session, 'prUrl'>,
  own: PrLoopState | null | undefined,
  linked: readonly PrLoopState[],
): PrLoopState | null {
  if (own) return own;
  if (s.prUrl) return null;
  return linked.find((l) => l.pr) ?? null;
}

/** How many of a cross-repo session's PRs are merged, of all of them (its own and the linked
 *  repositories' that have one); null for a session without linked PRs. */
export function prTally(own: PrLoopState | null | undefined, linked: readonly PrLoopState[]): { merged: number; total: number } | null {
  if (!linked.some((l) => l.pr)) return null;
  const prs = [own, ...linked].flatMap((l) => (l?.pr ? [l.pr] : []));
  return { merged: prs.filter((p) => p.state === 'merged').length, total: prs.length };
}

// ── The pipeline ───────────────────────────────────────────────────────────

/** «Підготовка» (`setup`, docs/specs/2026-12-02-worktree-setup.md decision 3) is in the line only
 *  while the session has a worktree setup run (`Session.worktreeSetup`), and «Перевірка» (`check`,
 *  docs/specs/2026-12-22-agent-team-workflow.md decision 12) only once its branch has a check. */
export const STAGES = ['task', 'setup', 'agent', 'check', 'pr', 'ci', 'review', 'merge'] as const;
export type StageKey = (typeof STAGES)[number];

/**
 * The agent's turn runs: a worktree setup rerun is refused then (decision 5; the api is the
 * authority and answers `worktree_setup_turn_running`). Allowed when the turn is over
 * (`done`, `waiting_input`, `stopped`, `error`) and before the agent has started (`queued`).
 */
export function setupRerunBlocked(s: Pick<Session, 'status'>): boolean {
  return s.status === 'thinking' || s.status === 'tool';
}

/** ✓ / spinner / ● / ✗ / ○, and grey «no data» for the PR stages the loop cannot read. */
export type StageState = 'done' | 'running' | 'waiting' | 'failed' | 'todo' | 'unknown';

/** One piece of a note: a catalog key with its params (`n` picks the plural), or raw text
 *  (a tool name, an error message). A note's parts are joined with ` · `. */
export type NotePart = { key: string; params?: Record<string, unknown>; n?: number } | { text: string };

export type Stage = { key: StageKey; state: StageState; note: NotePart[]; tip?: NotePart[] };

export type Pipeline = {
  stages: Stage[];
  /** The stage the card names and the narrow line keeps spelled out. */
  current: StageKey;
};

const k = (key: string, params?: Record<string, unknown>, n?: number): NotePart =>
  n === undefined ? (params ? { key, params } : { key }) : { key, params: params ?? {}, n };

/**
 * Where the session is (decision 2). The work stage is «Агент» until the session has a PR and
 * «Ревʼю» after: an agent fixing review feedback never sends the pipeline back. The PR stages
 * after «ПР» come from «Петля після ПР»; without its state they are `unknown`. A session that is
 * not an agent (chat, discussion, review) has no branch and no PR: only its work stage.
 */
export function pipelineOf(s: Session, loop: PrLoopState | null | undefined, now: number): Pipeline {
  const hasPr = !!s.prOpened || s.status === 'in_review' || s.status === 'merged';
  const work: StageKey = hasPr ? 'review' : 'agent';
  // The worktree setup's run, for an agent only; it keeps its state for the whole session.
  const setup = s.kind === 'agent' ? s.worktreeSetup : undefined;
  const st = new Map<StageKey, Stage>(STAGES.map((key) => [key, { key, state: 'todo', note: [] }]));
  const set = (key: StageKey, state: StageState, note: NotePart[] = [], tip?: NotePart[]): void => {
    st.set(key, tip ? { key, state, note, tip } : { key, state, note });
  };

  set('task', 'done');
  if (hasPr) {
    set('agent', 'done');
    const number = loop?.pr?.number ?? prNumberFromUrl(s.prUrl);
    set('pr', 'done', number === undefined ? [] : [{ text: `#${number}` }]);
    prStages(set, s.baseBranch, loop);
  }

  // What the session itself is doing lands on the work stage, and is the current fact.
  let current: StageKey | undefined = work;
  const silence = silentMs(s, now);
  const since = dur(Math.max(0, now - Date.parse(s.lastActivityAt)));
  // A turn that ended on a question in plain text reads like one blocked on a form.
  switch (shownStatus(s)) {
    case 'queued': {
      const w = s.slotWait;
      const note = w
        ? [k('statusLine.note.queued'), k('statusLine.note.slots', { running: w.running, limit: w.limit })]
        : [k('statusLine.note.starting')];
      if (w && w.position > 1) note.push(k('statusLine.note.position', { position: w.position }));
      note.push(since);
      // With a setup the task is ✓: the setup runs (and is current), or it is over and the wait
      // for a slot or the spawn is the agent's. A setup running beside a slot wait shows both.
      if (hasPr) {
        set(work, 'waiting', note);
        current = work;
      } else if (setup?.state === 'running') {
        if (w) set('agent', 'waiting', note);
        current = 'setup';
      } else {
        current = setup ? 'agent' : 'task';
        set(current, 'waiting', note);
      }
      break;
    }
    case 'thinking':
    case 'tool': {
      const what = s.status === 'tool' ? (s.currentTool ? { text: s.currentTool } : k('statusLine.note.tool')) : k('statusLine.note.thinking');
      const fixing = hasPr && (s.loopTurn || loop?.loop.phase === 'fixing');
      const note = fixing ? [k('statusLine.note.fixing', { round: loop?.loop.round ?? 1 })] : [what];
      if (s.lastEventAt) note.push(k('statusLine.note.silence', { value: dur(silence) }));
      set(work, silence >= STALL_MS ? 'failed' : 'running', note, fixing ? [what] : undefined);
      break;
    }
    case 'waiting_input':
      set(work, 'waiting', [k('statusLine.note.waiting'), since], awaitsReply(s) ? [{ text: s.awaitingReply!.text }] : undefined);
      break;
    case 'error':
      set(work, 'failed', [k(needsSignIn(s.errorCode) ? 'statusLine.note.signIn' : 'statusLine.note.error')], s.error ? [{ text: s.error }] : undefined);
      break;
    case 'stopped':
      if (turnFailed(s)) set(work, 'failed', [k('statusLine.note.turnFailed'), relativeTime(s.lastActivityAt, now)], s.error ? [{ text: s.error }] : undefined);
      else set(work, 'todo', [k('statusLine.note.stopped'), relativeTime(s.lastActivityAt, now)]);
      break;
    case 'paused_limit':
      // Stopped by the plan's usage limit (docs/specs/2026-12-03-usage-limit-pause.md): settled,
      // unfinished, on the work stage like a running turn — when it continues, or why it will not.
      set(work, 'waiting', limitPauseNote(s, now));
      break;
    case 'conflict': {
      const note = [s.baseBranch ? k('statusLine.note.conflict', { base: s.baseBranch }) : k('statusLine.note.conflictPlain')];
      current = hasPr ? 'merge' : 'agent';
      set(current, 'failed', note);
      break;
    }
    case 'done':
      // A turn with a PR settles at `in_review`; a stray `done` there reads like review.
      if (hasPr) {
        current = undefined;
        break;
      }
      // `done` ends a turn, not the task: the conversation may go on (an interview, a follow-up),
      // so the ball is with the operator on «Агент». «ПР» moves only once a PR is opened.
      set('agent', 'waiting', [k('statusLine.note.turnDone'), relativeTime(s.lastActivityAt, now)]);
      break;
    case 'merged':
      for (const key of STAGES) if (key !== 'pr') set(key, 'done');
      if (s.branch) set('merge', 'done', [{ text: s.branch }]);
      current = 'merge';
      break;
    case 'backlog':
      set('task', 'todo');
      current = 'task';
      break;
    default:
      // `in_review`: nothing runs; the PR stages say where it is.
      current = undefined;
  }
  // After the switch: `merged` marks every stage done, but a failed setup stays ✗.
  if (setup) st.set('setup', setupStage(setup, now));
  // …and «Перевірка» says how the check ended. While it runs the reviewer has the ball: an agent
  // resting between turns (`done`, or a minion run held `queued`) is not the operator's move.
  const check = s.kind === 'agent' ? s.check : undefined;
  if (check) {
    st.set('check', checkStage(check));
    if (reviewCheckActive(check) && !hasPr && (s.status === 'done' || (s.status === 'queued' && !s.slotWait))) {
      set('task', 'done');
      set('agent', 'done');
      current = 'check';
    }
  }

  const all = STAGES.flatMap((key) => ((key === 'setup' && !setup) || (key === 'check' && !check) ? [] : [st.get(key)!]));
  if (s.kind !== 'agent') return { stages: [st.get(work)!], current: work };
  return { stages: all, current: current ?? settledCurrent(all) };
}

/** A `paused_limit` session's note: when Kermanych continues it, or — with a `hold` — why it
 *  waits for the operator instead. */
function limitPauseNote(s: Session, now: number): NotePart[] {
  const p = s.limitPause;
  if (!p) return [k('statusLine.note.pausedLimitPlain')];
  const time = limitClock(new Date(p.resumeAt), new Date(now));
  if (p.hold === 'cancelled') return [k('statusLine.note.pausedLimitCancelled')];
  if (p.hold === 'cap') return [k('statusLine.note.pausedLimitCap', { time, max: LIMIT_AUTO_RESUME_MAX })];
  return [k(p.hold === 'setting' ? 'statusLine.note.pausedLimitSetting' : 'statusLine.note.pausedLimit', { time })];
}

/** «Підготовка» from the run: running with its elapsed time, ✓ with its duration, ✗ with the
 *  exit code, the timeout or a plain «помилка» (killed / never started), the error in full as the
 *  tip. Also the summary of the «Сесія» tab's `WORKTREE` row. */
export function setupStage(run: WorktreeSetupRun, now: number): Stage {
  const took = dur(Math.max(0, (run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt)));
  if (run.state !== 'failed') return { key: 'setup', state: run.state, note: [took] };
  const note = run.timedOut
    ? k('statusLine.note.setupTimeout')
    : typeof run.exitCode === 'number'
      ? k('statusLine.note.setupCode', { code: run.exitCode })
      : k('statusLine.note.setupError');
  // A cross-repo run names the repository it stopped at (worktree-setup spec, decision 16).
  const tip = [run.repo, run.error].filter((x): x is string => !!x).map((text) => ({ text }));
  return tip.length ? { key: 'setup', state: 'failed', note: [note], tip } : { key: 'setup', state: 'failed', note: [note] };
}

/** «Перевірка» from the session's latest check: running while «Ревізор» or the agent works on it,
 *  ✓ when no blocker or major finding is left open, ✗ when some are or when the review did not
 *  happen (the reason is the tip); a check the operator skipped is grey, a cancelled one an
 *  empty ring. */
export function checkStage(c: ReviewCheck): Stage {
  const stage = (state: StageState, note: NotePart, tip?: NotePart): Stage => (tip ? { key: 'check', state, note: [note], tip: [tip] } : { key: 'check', state, note: [note] });
  const serious = seriousFindings(c.findings).length;
  const reason = c.reason ? k(`reviewCheck.reason.${c.reason}`) : undefined;
  switch (c.state) {
    case 'reviewing':
      return stage('running', k('statusLine.note.checkReviewing'));
    case 'fixing':
      return stage('running', k('statusLine.note.checkFixing', { n: c.findings.length }));
    case 'rechecking':
      return stage('running', k('statusLine.note.checkRechecking', { n: serious }));
    case 'passed':
      return stage('done', serious ? k('statusLine.note.checkClosed', { n: serious }) : k('statusLine.note.checkPassed'));
    case 'unresolved':
      return stage('failed', k('statusLine.note.checkUnresolved', { n: unresolvedFindings(c.findings).length }));
    case 'skipped':
      return stage('unknown', k('statusLine.note.checkSkipped'), reason);
    case 'failed':
      return stage('failed', k('statusLine.note.checkFailed'), reason);
    case 'cancelled':
      return stage('todo', k('statusLine.note.checkCancelled'), reason);
  }
}

/** A vue-i18n `t`, structural so this module stays free of the composer (as lib/time.ts). */
type Translate = (key: string, named?: Record<string, unknown>, plural?: number) => string;

/** A note's parts, `·`-joined. A param that is itself a note part (a time label is one: a key
 *  with an `n`) is rendered first. */
export function renderNote(t: Translate, parts: readonly NotePart[]): string {
  return parts
    .map((p) => {
      if ('text' in p) return p.text;
      const params = Object.fromEntries(
        Object.entries(p.params ?? {}).map(([name, v]) => [name, v && typeof v === 'object' && ('key' in v || 'text' in v) ? renderNote(t, [v as NotePart]) : v]),
      );
      const n = p.n ?? (typeof params.n === 'number' ? params.n : undefined);
      return n === undefined ? t(p.key, params) : t(p.key, params, n);
    })
    .join(' · ');
}

/** On review with nothing running: the first failure, else the first stage that waits or runs,
 *  else the last one done. «Підготовка» is behind the work by then: never picked. */
function settledCurrent(stages: Stage[]): StageKey {
  // «Перевірка» is behind an opened PR too; the PR stages say where the session is.
  const rest = stages.filter((x) => x.key !== 'setup' && x.key !== 'check');
  const pick =
    rest.find((x) => x.state === 'failed') ??
    rest.find((x) => x.state === 'running' || x.state === 'waiting') ??
    [...rest].reverse().find((x) => x.state === 'done') ??
    rest[0]!;
  return pick.key;
}

/** CI, Ревʼю and Злиття of one PR on its own: a linked repository's row on the full line. `base`:
 *  the repository's base branch, named in a conflict's note. */
export function prStagesOf(loop: PrLoopState | null | undefined, base: string | undefined): Stage[] {
  const st = new Map<StageKey, Stage>((['ci', 'review', 'merge'] as const).map((key) => [key, { key, state: 'todo', note: [] }]));
  prStages((key, state, note = [], tip) => st.set(key, tip ? { key, state, note, tip } : { key, state, note }), base, loop);
  return [...st.values()];
}

/** CI, Ревʼю and Злиття from the loop state; `unknown` with the reason when there is none. */
function prStages(
  set: (key: StageKey, state: StageState, note?: NotePart[], tip?: NotePart[]) => void,
  base: string | undefined,
  loop: PrLoopState | null | undefined,
): void {
  if (!loop || loop.unavailable) {
    const tip = [k(loop?.unavailable ? `prLoop.unavailable.${loop.unavailable}` : 'statusLine.note.notPolled', loop?.unavailable ? { host: gitHostPart(loop.provider, loop.pr?.url) } : undefined)];
    set('ci', 'unknown', [k('statusLine.note.noData')], tip);
    set('review', 'unknown', [k('statusLine.note.noData')], tip);
    return;
  }

  const ci = loop.ci;
  // A CI source the token may not read, or check runs read through GitHub Actions: the tip says so.
  // The rights to name and the «other GitHub Apps» note are GitHub's own (a state from before the
  // providers carries no `provider` and is GitHub's).
  const github = (loop.provider ?? 'github') === 'github';
  const ciTip = ci.checksDenied
    ? [github ? k('prLoop.ci.checksDenied') : k('prLoop.ci.checksDeniedHost', { host: gitHostPart(loop.provider) })]
    : ci.checksVia && github
      ? [k('prLoop.ci.viaActions')]
      : undefined;
  if (ci.state === 'failure') set('ci', 'failed', [k('statusLine.note.ciFailed', { n: ci.failed.length, total: ci.total }, ci.failed.length)], ciTip);
  else if (ci.stuckMin !== undefined) set('ci', 'waiting', [k('statusLine.note.ciStuck', { min: ci.stuckMin })], ciTip);
  else if (ci.state === 'pending') set('ci', 'running', [{ text: `${ci.done}/${ci.total}` }], ciTip);
  else if (ci.state === 'success') set('ci', 'done', [{ text: `${ci.total}/${ci.total}` }], ciTip);
  else if (ci.checksDenied) set('ci', 'unknown', [k('statusLine.note.noData')], ciTip);
  else set('ci', 'done', [k('statusLine.note.ciNone')], ciTip);

  const r = loop.review;
  const comments = r.pending + r.untrusted.length;
  // Bitbucket with a token that cannot read the workspace's members (decision 8): every comment
  // waits for «Передати», and the tip says why.
  const reviewTip = r.trustUnknown ? [k('prLoop.review.trustUnknown')] : undefined;
  if (loop.loop.phase === 'paused') set('review', 'failed', [k('statusLine.note.paused')], reviewTip);
  else if (comments) set('review', 'waiting', [k('statusLine.note.comments', { n: comments }, comments)], reviewTip);
  else if (r.decision === 'approved') set('review', 'done', [k('statusLine.note.approved')], reviewTip);
  else if (r.decision === 'changes_requested') set('review', 'waiting', [k('statusLine.note.changesRequested')], reviewTip);
  else set('review', 'waiting', [k('statusLine.note.awaitingReview')], reviewTip);

  // A merged PR is past review whatever the last poll said about it.
  if (loop.pr?.state === 'merged') {
    set('review', 'done');
    set('merge', 'done');
  } else if (loop.pr?.state === 'closed') set('merge', 'failed', [k('statusLine.note.prClosed')]);
  else if (loop.mergeable === 'conflict') {
    set('merge', 'failed', [base ? k('statusLine.note.conflict', { base }) : k('statusLine.note.conflictPlain')]);
  } else if (isReadyToMerge(loop)) set('merge', 'waiting', [k('statusLine.note.mergeReady')]);
}
