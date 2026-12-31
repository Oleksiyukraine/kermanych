import { describe, expect, it } from 'vitest';
import type { PrLoopState, ReviewCheck, ReviewFinding, Session, WorktreeSetupRun } from '@kermanych/core';
import { conflictFix, pipelineLoop, pipelineOf, prStagesOf, prTally, renderNote, type StageKey, type StageState } from '../src/lib/status-line';

// docs/specs/2026-11-25-status-line-pipeline.md, decision 2: which stage a session is on.
const NOW = Date.parse('2026-11-25T12:00:00Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

function session(over: Partial<Session>): Session {
  return {
    id: 's', projectId: 'p', name: 'Пагінація', task: '', worktreePath: '', branch: 'feature/pagination',
    worktree: true, baseBranch: 'dev', kind: 'agent', status: 'done', createdAt: ago(3_600_000), lastActivityAt: ago(60_000),
    ...over,
  };
}

function loop(over: Partial<PrLoopState> = {}): PrLoopState {
  return {
    sessionId: 's',
    pr: { number: 41, url: 'https://github.com/acme/web/pull/41', state: 'open' },
    ci: { state: 'success', total: 4, done: 4, failed: [] },
    review: { decision: 'none', pending: 0, untrusted: [] },
    mergeable: 'clean',
    loop: { mode: 'auto', round: 0, maxRounds: 3, phase: 'idle' },
    checkedAt: ago(0),
    ...over,
  };
}

/** `stage:state` for each stage, and the current one — the shape a reader checks by eye. */
function shape(s: Session, l?: PrLoopState | null): { states: string; current: StageKey } {
  const p = pipelineOf(s, l, NOW);
  return { states: p.stages.map((x) => `${x.key}:${x.state}`).join(' '), current: p.current };
}

const states = (...xs: StageState[]): string =>
  (['task', 'agent', 'pr', 'ci', 'review', 'merge'] as const).map((k, i) => `${k}:${xs[i]}`).join(' ');

describe('pipelineOf', () => {
  it('queued waits on «Задача»', () => {
    expect(shape(session({ status: 'queued', slotWait: { position: 2, running: 2, limit: 2 } }))).toEqual({
      states: states('waiting', 'todo', 'todo', 'todo', 'todo', 'todo'),
      current: 'task',
    });
  });

  it('a working agent runs «Агент»; a silent one past the stall threshold fails it', () => {
    expect(shape(session({ status: 'tool', currentTool: 'bash', lastEventAt: NOW - 5_000 }))).toEqual({
      states: states('done', 'running', 'todo', 'todo', 'todo', 'todo'),
      current: 'agent',
    });
    expect(shape(session({ status: 'thinking', lastEventAt: NOW - 120_000 })).states).toBe(states('done', 'failed', 'todo', 'todo', 'todo', 'todo'));
  });

  it('waiting, error and stopped land on «Агент» while there is no PR', () => {
    expect(shape(session({ status: 'waiting_input' })).states).toBe(states('done', 'waiting', 'todo', 'todo', 'todo', 'todo'));
    expect(shape(session({ status: 'error', error: 'exit 1' })).states).toBe(states('done', 'failed', 'todo', 'todo', 'todo', 'todo'));
    expect(shape(session({ status: 'stopped' }))).toEqual({ states: states('done', 'todo', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
  });

  it('a stop by an error of the model’s provider fails the stage and carries what the provider answered', () => {
    const p = pipelineOf(session({ status: 'stopped', restartHold: 'failed', error: '400 no such model' }), null, NOW);
    const stage = p.stages.find((s) => s.key === p.current)!;
    expect(stage).toMatchObject({ key: 'agent', state: 'failed', tip: [{ text: '400 no such model' }] });
    expect(stage.note[0]).toEqual({ key: 'statusLine.note.turnFailed' });
  });

  it('done without a PR waits for the operator on «Агент», not on «ПР»', () => {
    const p = pipelineOf(session({ status: 'done' }), null, NOW);
    expect(shape(session({ status: 'done' }))).toEqual({ states: states('done', 'waiting', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
    expect(p.stages.find((x) => x.key === 'agent')!.note[0]).toEqual({ key: 'statusLine.note.turnDone' });
  });

  it('a turn that ended on a question reads as waiting for an answer, with the question as the tip', () => {
    const awaitingReply = { text: 'Підтверджуєте документ?', since: ago(60_000) };
    const agent = pipelineOf(session({ status: 'done', awaitingReply }), null, NOW).stages.find((x) => x.key === 'agent')!;
    expect(agent).toMatchObject({ state: 'waiting', tip: [{ text: 'Підтверджуєте документ?' }] });
    expect(agent.note[0]).toEqual({ key: 'statusLine.note.waiting' });
    // With a PR open the question stands on «Ревʼю», whatever CI is doing.
    expect(shape(session({ status: 'in_review', prOpened: true, awaitingReply }), loop({ ci: { state: 'pending', total: 4, done: 3, failed: [] } })).current).toBe('review');
  });

  it('a pause on the plan\'s usage limit waits on «Агент» and says when it continues, or why it waits for the operator', () => {
    const pause = { resumeAt: new Date(NOW + 40 * 60_000).toISOString(), pausedAt: ago(60_000) };
    const note = (s: Session) => pipelineOf(s, null, NOW).stages.find((x) => x.key === 'agent')!.note;
    const paused = session({ status: 'paused_limit', limitPause: pause });
    expect(shape(paused)).toEqual({ states: states('done', 'waiting', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
    expect(note(paused)).toEqual([{ key: 'statusLine.note.pausedLimit', params: { time: expect.stringMatching(/^\d\d:\d\d$/) } }]);
    expect(note(session({ status: 'paused_limit', limitPause: { ...pause, hold: 'cap' } }))).toEqual([
      { key: 'statusLine.note.pausedLimitCap', params: { time: expect.any(String), max: 3 } },
    ]);
    expect(note(session({ status: 'paused_limit', limitPause: { ...pause, hold: 'cancelled' } }))).toEqual([{ key: 'statusLine.note.pausedLimitCancelled' }]);
  });

  it('a conflict fails «Агент» before the PR and «Злиття» after it', () => {
    expect(shape(session({ status: 'conflict' }))).toEqual({ states: states('done', 'failed', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
    expect(shape(session({ status: 'conflict', prOpened: true }), loop()).current).toBe('merge');
  });

  it('on review the PR stages follow the loop, and the first open one is current', () => {
    const l = loop({ ci: { state: 'pending', total: 4, done: 3, failed: [] }, review: { decision: 'none', pending: 2, untrusted: [] } });
    expect(shape(session({ status: 'in_review', prOpened: true }), l)).toEqual({
      states: states('done', 'done', 'done', 'running', 'waiting', 'todo'),
      current: 'ci',
    });
  });

  it('a failed CI and a paused loop are failures; the failure is current', () => {
    const l = loop({ ci: { state: 'failure', total: 4, done: 4, failed: [{ name: 'e2e' }] }, loop: { mode: 'auto', round: 3, maxRounds: 3, phase: 'paused' } });
    expect(shape(session({ status: 'in_review', prOpened: true }), l)).toEqual({
      states: states('done', 'done', 'done', 'failed', 'failed', 'todo'),
      current: 'ci',
    });
  });

  it('green CI, approval and no conflict wait on «Злиття»', () => {
    const l = loop({ review: { decision: 'approved', pending: 0, untrusted: [] } });
    expect(shape(session({ status: 'in_review', prOpened: true }), l)).toEqual({
      states: states('done', 'done', 'done', 'done', 'done', 'waiting'),
      current: 'merge',
    });
  });

  it('the second review round runs «Ревʼю», never «Агент» again', () => {
    const l = loop({ ci: { state: 'failure', total: 4, done: 4, failed: [{ name: 'e2e' }] }, loop: { mode: 'auto', round: 2, maxRounds: 3, phase: 'fixing' } });
    const p = pipelineOf(session({ status: 'tool', currentTool: 'edit', lastEventAt: NOW - 1_000, prOpened: true, loopTurn: true }), l, NOW);
    expect(p.stages.find((x) => x.key === 'agent')!.state).toBe('done');
    expect(p.stages.find((x) => x.key === 'review')!).toMatchObject({ state: 'running', note: [{ key: 'statusLine.note.fixing', params: { round: 2 } }, expect.anything()] });
    expect(p.current).toBe('review');
  });

  it('without loop data CI and «Ревʼю» are unknown, with the reason as the tip', () => {
    const p = pipelineOf(session({ status: 'in_review', prOpened: true, prUrl: 'https://github.com/acme/web/pull/41' }), loop({ unavailable: 'no_token' }), NOW);
    expect(p.stages.map((x) => x.state)).toEqual(['done', 'done', 'done', 'unknown', 'unknown', 'todo']);
    expect(p.stages.find((x) => x.key === 'ci')!.tip).toEqual([{ key: 'prLoop.unavailable.no_token', params: { host: { text: 'GitHub' } } }]);
    expect(p.stages.find((x) => x.key === 'pr')!.note).toEqual([{ text: '#41' }]);
    expect(p.current).toBe('pr');
  });

  it('check runs the token may not read: CI is unknown with the reason, and an approval does not make it mergeable', () => {
    const l = loop({ ci: { state: 'none', total: 0, done: 0, failed: [], checksDenied: true }, review: { decision: 'approved', pending: 0, untrusted: [] } });
    const p = pipelineOf(session({ status: 'in_review', prOpened: true }), l, NOW);
    expect(p.stages.map((x) => x.state)).toEqual(['done', 'done', 'done', 'unknown', 'done', 'todo']);
    expect(p.stages.find((x) => x.key === 'ci')!.tip).toEqual([{ key: 'prLoop.ci.checksDenied' }]);
  });

  it('check runs read through GitHub Actions: CI is known, the tip says only Actions are seen', () => {
    const l = loop({ ci: { state: 'success', total: 2, done: 2, failed: [], checksVia: 'actions' } });
    const ci = pipelineOf(session({ status: 'in_review', prOpened: true }), l, NOW).stages.find((x) => x.key === 'ci')!;
    expect(ci).toMatchObject({ state: 'done', note: [{ text: '2/2' }], tip: [{ key: 'prLoop.ci.viaActions' }] });
  });

  // docs/specs/2026-12-07-git-providers.md: the texts name the PR's own host, never GitHub by default.
  it('a GitLab PR names GitLab in the reason, and an unknown provider names none', () => {
    const mr = { number: 7, url: 'https://gitlab.com/g/sub/web/-/merge_requests/7', state: 'open' as const };
    const gitlab = pipelineOf(session({ status: 'in_review', prOpened: true, prUrl: mr.url }), loop({ provider: 'gitlab', pr: mr, unavailable: 'rate_limited' }), NOW);
    expect(gitlab.stages.find((x) => x.key === 'ci')!.tip).toEqual([{ key: 'prLoop.unavailable.rate_limited', params: { host: { text: 'GitLab' } } }]);
    expect(gitlab.stages.find((x) => x.key === 'pr')!.note).toEqual([{ text: '#7' }]);

    const bare = loop({ unavailable: 'unsupported_host' });
    delete bare.pr;
    const unknown = pipelineOf(session({ status: 'in_review', prOpened: true }), bare, NOW);
    const tip = unknown.stages.find((x) => x.key === 'ci')!.tip!;
    expect(renderNote((key, named) => `${key}${named && Object.keys(named).length ? JSON.stringify(named) : ''}`, tip)).toBe('prLoop.unavailable.unsupported_host{"host":"common.gitHost"}');
  });

  it('CI the token may not read on GitLab or Bitbucket names the host, never GitHub’s rights or Actions', () => {
    const denied = loop({ provider: 'bitbucket', ci: { state: 'none', total: 0, done: 0, failed: [], checksDenied: true } });
    expect(prStagesOf(denied, 'main').find((x) => x.key === 'ci')!.tip).toEqual([{ key: 'prLoop.ci.checksDeniedHost', params: { host: { text: 'Bitbucket' } } }]);
    const via = loop({ provider: 'gitlab', ci: { state: 'success', total: 2, done: 2, failed: [], checksVia: 'actions' } });
    expect(prStagesOf(via, 'main').find((x) => x.key === 'ci')!.tip).toBeUndefined();
  });

  it('a Bitbucket token that cannot read the workspace says so on «Ревʼю»', () => {
    const l = loop({ provider: 'bitbucket', review: { decision: 'none', pending: 0, untrusted: [], trustUnknown: true } });
    expect(prStagesOf(l, 'main').find((x) => x.key === 'review')!.tip).toEqual([{ key: 'prLoop.review.trustUnknown' }]);
  });

  it('a PR merged on GitHub while the session is still on review settles on «Злиття» ✓, even with CI unreadable', () => {
    const l = loop({ pr: { number: 41, url: '', state: 'merged' }, ci: { state: 'none', total: 0, done: 0, failed: [], checksDenied: true } });
    expect(shape(session({ status: 'in_review', prOpened: true }), l)).toEqual({
      states: states('done', 'done', 'done', 'unknown', 'done', 'done'),
      current: 'merge',
    });
  });

  it('merged is done end to end', () => {
    expect(shape(session({ status: 'merged', prOpened: true }), loop({ pr: { number: 41, url: '', state: 'merged' } }))).toEqual({
      states: states('done', 'done', 'done', 'done', 'done', 'done'),
      current: 'merge',
    });
  });

  it('a session that is not an agent shows only its work stage', () => {
    expect(shape(session({ kind: 'chat', status: 'thinking', lastEventAt: NOW - 1_000 }))).toEqual({ states: 'agent:running', current: 'agent' });
    expect(shape(session({ kind: 'discussion', status: 'done' }))).toEqual({ states: 'agent:waiting', current: 'agent' });
  });
});

// docs/specs/2026-12-02-status-line-conflict-fix.md: which conflict «Виправити» fixes.
describe('conflictFix', () => {
  it('a turn that ended mid-merge is the local fix, with or without a PR', () => {
    expect(conflictFix(session({ status: 'conflict' }), null)).toBe('local');
    expect(conflictFix(session({ status: 'conflict', prOpened: true }), loop({ mergeable: 'conflict' }))).toBe('local');
  });

  it('an open PR GitHub calls conflicted is the PR fix, whatever the agent is doing', () => {
    expect(conflictFix(session({ status: 'in_review', prOpened: true }), loop({ mergeable: 'conflict' }))).toBe('pr');
    expect(conflictFix(session({ status: 'thinking', prOpened: true }), loop({ mergeable: 'conflict' }))).toBe('pr');
  });

  it('nothing to fix: a mergeable or unknown PR, a closed one, no PR, no loop data', () => {
    expect(conflictFix(session({ status: 'in_review', prOpened: true }), loop())).toBeNull();
    expect(conflictFix(session({ status: 'in_review', prOpened: true }), loop({ mergeable: 'unknown' }))).toBeNull();
    expect(conflictFix(session({ status: 'in_review', prOpened: true }), loop({ mergeable: 'conflict', pr: { number: 41, url: '', state: 'closed' } }))).toBeNull();
    expect(conflictFix(session({ status: 'done' }), loop({ mergeable: 'conflict' }))).toBeNull();
    expect(conflictFix(session({ status: 'in_review', prOpened: true }), null)).toBeNull();
  });
});

// docs/specs/2026-12-02-worktree-setup.md, decision 3: «Підготовка» between «Задача» and «Агент».
describe('pipelineOf · worktree setup', () => {
  const setupStates = (...xs: StageState[]): string =>
    (['task', 'setup', 'agent', 'pr', 'ci', 'review', 'merge'] as const).map((k, i) => `${k}:${xs[i]}`).join(' ');
  const run = (over: Partial<WorktreeSetupRun>): WorktreeSetupRun => ({ state: 'running', command: 'pnpm install', startedAt: ago(6_000), ...over });
  const stage = (s: Session) => pipelineOf(s, null, NOW).stages.find((x) => x.key === 'setup');

  it('without a setup run the pipeline has no «Підготовка» and is unchanged', () => {
    expect(stage(session({ status: 'queued' }))).toBeUndefined();
    expect(shape(session({ status: 'queued' }))).toEqual({ states: states('waiting', 'todo', 'todo', 'todo', 'todo', 'todo'), current: 'task' });
    expect(shape(session({ kind: 'chat', status: 'done', worktreeSetup: run({}) })).states).toBe('agent:waiting');
  });

  it('a running setup is current, with its elapsed time, and the task is ✓', () => {
    const s = session({ status: 'queued', worktreeSetup: run({}) });
    expect(shape(s)).toEqual({ states: setupStates('done', 'running', 'todo', 'todo', 'todo', 'todo', 'todo'), current: 'setup' });
    expect(stage(s)!.note).toEqual([{ key: 'common.time.seconds', params: { n: 6 } }]);
  });

  it('a setup done while the session waits for a slot: ✓ with its duration, the wait on «Агент»', () => {
    const s = session({
      status: 'queued',
      slotWait: { position: 2, running: 2, limit: 2 },
      worktreeSetup: run({ state: 'done', startedAt: ago(30_000), finishedAt: ago(16_000), exitCode: 0 }),
    });
    const p = pipelineOf(s, null, NOW);
    expect(shape(s)).toEqual({ states: setupStates('done', 'done', 'waiting', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
    expect(stage(s)!.note).toEqual([{ key: 'common.time.seconds', params: { n: 14 } }]);
    expect(p.stages.find((x) => x.key === 'agent')!.note[0]).toEqual({ key: 'statusLine.note.queued' });
  });

  it('a failed setup is ✗ with the exit code or the timeout, the error as the tip, and stays so', () => {
    const failed = run({ state: 'failed', finishedAt: ago(1_000), exitCode: 1, error: 'exit code 1' });
    const s = session({ status: 'tool', currentTool: 'bash', lastEventAt: NOW - 1_000, worktreeSetup: failed });
    expect(shape(s)).toEqual({ states: setupStates('done', 'failed', 'running', 'todo', 'todo', 'todo', 'todo'), current: 'agent' });
    expect(stage(s)).toMatchObject({ note: [{ key: 'statusLine.note.setupCode', params: { code: 1 } }], tip: [{ text: 'exit code 1' }] });
    expect(stage(session({ worktreeSetup: run({ state: 'failed', exitCode: null, timedOut: true }) }))!.note).toEqual([{ key: 'statusLine.note.setupTimeout' }]);
    expect(shape(session({ status: 'merged', prOpened: true, worktreeSetup: failed }), loop({ pr: { number: 41, url: '', state: 'merged' } })).states).toBe(
      setupStates('done', 'failed', 'done', 'done', 'done', 'done', 'done'),
    );
  });

  it('a cross-repo setup that failed names its repository first in the tip', () => {
    const s = session({ worktreeSetup: run({ state: 'failed', exitCode: 1, repo: 'api', error: 'exited with code 1' }) });
    expect(stage(s)!.tip).toEqual([{ text: 'api' }, { text: 'exited with code 1' }]);
  });
});

// docs/specs/2026-12-02-cross-repo-cards.md: a cross-repo session's linked repositories' PRs.
describe('cross-repo PRs', () => {
  // `pr: undefined` stands for a linked repository whose PR the loop has not found.
  const api = (over: { [K in keyof PrLoopState]?: PrLoopState[K] | undefined } = {}): PrLoopState =>
    loop({ repo: 'api', pr: { number: 7, url: 'https://github.com/acme/api/pull/7', state: 'open' }, ...over } as Partial<PrLoopState>);

  it('the pipeline follows the own PR, and a linked one only when the own repository opened none', () => {
    const own = loop();
    expect(pipelineLoop(session({ prUrl: own.pr!.url }), own, [api()])).toBe(own);
    // The own PR exists but is not polled yet: no data, never another repository's PR.
    expect(pipelineLoop(session({ prUrl: own.pr!.url }), undefined, [api()])).toBeNull();
    const linked = api();
    expect(pipelineLoop(session({}), undefined, [api({ pr: undefined }), linked])).toBe(linked);
    expect(pipelineLoop(session({}), null, [])).toBeNull();
  });

  it('a pipeline borrowing a linked PR shows its number and CI rather than «no data»', () => {
    const s = session({ status: 'in_review', prOpened: true });
    const p = pipelineOf(s, pipelineLoop(s, undefined, [api({ ci: { state: 'pending', total: 4, done: 1, failed: [] } })]), NOW);
    expect(p.stages.find((x) => x.key === 'pr')?.note).toEqual([{ text: '#7' }]);
    expect(p.stages.find((x) => x.key === 'ci')?.state).toBe('running');
  });

  it('a linked PR\'s own stages name its base on a conflict and settle on a merge', () => {
    const conflict = prStagesOf(api({ mergeable: 'conflict' }), 'main');
    expect(conflict.map((x) => `${x.key}:${x.state}`)).toEqual(['ci:done', 'review:waiting', 'merge:failed']);
    expect(conflict[2]!.note).toEqual([{ key: 'statusLine.note.conflict', params: { base: 'main' } }]);
    expect(prStagesOf(api({ pr: { number: 7, url: '', state: 'merged' } }), 'main').map((x) => x.state)).toEqual(['done', 'done', 'done']);
    expect(prStagesOf(null, undefined).map((x) => x.state)).toEqual(['unknown', 'unknown', 'todo']);
  });

  it('the tally counts every PR, own included, and is absent without linked PRs', () => {
    const merged = { number: 7, url: '', state: 'merged' as const };
    expect(prTally(loop(), [api({ pr: merged })])).toEqual({ merged: 1, total: 2 });
    expect(prTally(undefined, [api(), api({ pr: undefined })])).toEqual({ merged: 0, total: 1 });
    expect(prTally(loop(), [])).toBeNull();
    expect(prTally(loop(), [api({ pr: undefined })])).toBeNull();
  });
});

// docs/specs/2026-12-22-agent-team-workflow.md, decision 12: «Перевірка» between «Агент» and «ПР».
describe('«Перевірка»', () => {
  const check = (over: Partial<ReviewCheck> = {}): ReviewCheck => ({ id: 'c', sessionId: 's', trigger: 'pr', state: 'reviewing', startedAt: ago(120_000), findings: [], ...over });
  const finding = (id: number, severity: ReviewFinding['severity'], resolution?: ReviewFinding['resolution']): ReviewFinding => ({
    id, severity, path: 'src/a.ts', title: 't', why: 'w', evidence: 'e', confidence: 'high', ...(resolution ? { resolution } : {}),
  });
  const stageOf = (s: Session, l?: PrLoopState) => pipelineOf(s, l, NOW).stages.find((x) => x.key === 'check');

  it('is in the line only once the branch has a check', () => {
    expect(stageOf(session({ status: 'done' }))).toBeUndefined();
    expect(pipelineOf(session({ status: 'done', check: check() }), null, NOW).stages.map((x) => x.key)).toEqual(['task', 'agent', 'check', 'pr', 'ci', 'review', 'merge']);
    // A chat or a branch has no check stage, whatever its row carries.
    expect(pipelineOf(session({ kind: 'review', check: check() }), null, NOW).stages.map((x) => x.key)).toEqual(['agent']);
  });

  it('while «Ревізор» works the ball is not with the operator: «Агент» is done and «Перевірка» current', () => {
    expect(shape(session({ status: 'done', check: check() }))).toEqual({
      states: 'task:done agent:done check:running pr:todo ci:todo review:todo merge:todo',
      current: 'check',
    });
    // A minion run held between its turns reads the same — not «запускаю» on «Задача».
    expect(shape(session({ status: 'queued', minion: true, check: check({ trigger: 'minion' }) }))).toEqual({
      states: 'task:done agent:done check:running pr:todo ci:todo review:todo merge:todo',
      current: 'check',
    });
  });

  it('the agent answering the findings runs «Агент», and «Перевірка» counts what it answers', () => {
    const s = session({ status: 'tool', currentTool: 'edit', lastEventAt: NOW - 1_000, check: check({ state: 'fixing', findings: [finding(1, 'blocker'), finding(2, 'major'), finding(3, 'minor')] }) });
    expect(shape(s)).toEqual({ states: 'task:done agent:running check:running pr:todo ci:todo review:todo merge:todo', current: 'agent' });
    expect(stageOf(s)?.note).toEqual([{ key: 'statusLine.note.checkFixing', params: { n: 3 } }]);
  });

  it('ends ✓ with nothing serious left open, ✗ with some or with no review at all, grey when it was skipped', () => {
    const reviewed = (c: ReviewCheck) => stageOf(session({ status: 'in_review', prOpened: true, check: c }), loop());
    expect(reviewed(check({ state: 'passed' }))).toMatchObject({ state: 'done', note: [{ key: 'statusLine.note.checkPassed' }] });
    expect(reviewed(check({ state: 'passed', findings: [finding(1, 'major', 'fixed'), finding(2, 'minor')] }))).toMatchObject({
      state: 'done',
      note: [{ key: 'statusLine.note.checkClosed', params: { n: 1 } }],
    });
    expect(reviewed(check({ state: 'unresolved', findings: [finding(1, 'blocker', 'not_fixed'), finding(2, 'major', 'dispute_accepted')] }))).toMatchObject({
      state: 'failed',
      note: [{ key: 'statusLine.note.checkUnresolved', params: { n: 1 } }],
    });
    expect(reviewed(check({ state: 'skipped', reason: 'operator_skip' }))).toMatchObject({ state: 'unknown', tip: [{ key: 'reviewCheck.reason.operator_skip' }] });
    expect(reviewed(check({ state: 'failed', reason: 'timeout' }))).toMatchObject({ state: 'failed', tip: [{ key: 'reviewCheck.reason.timeout' }] });
    expect(reviewed(check({ state: 'cancelled', reason: 'operator_message' }))?.state).toBe('todo');
  });

  it('a settled check never takes the line from the PR stages, and the agent\'s own turn stays the operator\'s', () => {
    const open = check({ state: 'unresolved', findings: [finding(1, 'blocker', 'not_fixed')] });
    expect(pipelineOf(session({ status: 'in_review', prOpened: true, check: open }), loop(), NOW).current).toBe('review');
    // The operator's own ⚖ ended with no PR: the turn is theirs again, on «Агент».
    expect(shape(session({ status: 'done', check: open }))).toEqual({
      states: 'task:done agent:waiting check:failed pr:todo ci:todo review:todo merge:todo',
      current: 'agent',
    });
  });
});
