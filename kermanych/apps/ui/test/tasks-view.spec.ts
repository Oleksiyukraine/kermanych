import { describe, expect, it } from 'vitest';
import type { Task } from '@kermanych/cloud';
import {
  autoRunSwitchLocked,
  boardTasks,
  canAllowAutoRun,
  canAssignTask,
  canRunTask,
  cardModesFromCard,
  myBacklogTasks,
  estimateMinutesFromText,
  estimateTextFromMinutes,
  withAutoRun,
  withDeepAnalysis,
  withFeaturePort,
  withInvestigation,
} from '../src/lib/tasks-view';

const ME = 'u-me';
const OTHER = 'u-other';

function task(over: Partial<Task> & { id: string }): Task {
  return {
    projectId: 'p1',
    title: over.id,
    status: 'backlog',
    worktree: true,
    hidden: false,
    deepAnalysis: false,
    marketer: false,
    autoRun: false,
    createdAt: '2026-08-30T10:00:00.000Z',
    updatedAt: '2026-08-30T10:00:00.000Z',
    ...over,
  } as Task;
}

describe('«Оцінка, год»', () => {
  it('reads hours with a comma or a dot, blank as «не оцінено», and refuses the rest', () => {
    expect(estimateMinutesFromText('2')).toBe(120);
    expect(estimateMinutesFromText('1,5')).toBe(90);
    expect(estimateMinutesFromText(' 0.25 ')).toBe(15);
    expect(estimateMinutesFromText('  ')).toBeNull();
    expect(estimateMinutesFromText(undefined)).toBeNull();
    expect(estimateMinutesFromText('0')).toBe('invalid');
    expect(estimateMinutesFromText('-2')).toBe('invalid');
    expect(estimateMinutesFromText('2h')).toBe('invalid');
    // Rounds to no minute at all.
    expect(estimateMinutesFromText('0.001')).toBe('invalid');
  });

  it('writes a card back into the field in the same notation', () => {
    expect(estimateTextFromMinutes(90)).toBe('1,5');
    expect(estimateTextFromMinutes(120)).toBe('2');
    expect(estimateTextFromMinutes(80)).toBe('1,33');
    expect(estimateTextFromMinutes(undefined)).toBe('');
    expect(estimateMinutesFromText(estimateTextFromMinutes(90))).toBe(90);
  });
});

// «Дозволити автовиконання» (docs/specs/2026-10-23-minion-auto-run.md, decision 3) and the other
// card modes (docs/specs/2026-12-02-marketer-agent.md, decision 10;
// docs/specs/2026-12-14-investigation-card.md, decision 12).
describe('the card modes', () => {
  it('checking one mode clears the others; unchecking leaves them alone', () => {
    const none = { deepAnalysis: false, marketer: false, investigation: false, featurePort: false, autoRun: false };
    expect(withAutoRun({ ...none, deepAnalysis: true }, true)).toEqual({ ...none, autoRun: true });
    expect(withAutoRun({ ...none, marketer: true }, true)).toEqual({ ...none, autoRun: true });
    expect(withDeepAnalysis({ ...none, autoRun: true }, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withDeepAnalysis({ ...none, marketer: true }, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withInvestigation({ ...none, autoRun: true }, true)).toEqual({ ...none, investigation: true });
    expect(withDeepAnalysis({ ...none, investigation: true }, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withAutoRun({ ...none, autoRun: true }, false)).toEqual(none);
    expect(withDeepAnalysis({ ...none, deepAnalysis: true }, false)).toEqual(none);
    expect(withInvestigation({ ...none, investigation: true }, false)).toEqual(none);
  });

  // docs/specs/2026-12-15-feature-port-guide.md: «Перенесення фічі» excludes every other mode, both ways.
  it('a feature port clears every other mode, and every other mode clears it', () => {
    const none = { deepAnalysis: false, marketer: false, investigation: false, featurePort: false, autoRun: false };
    const all = { deepAnalysis: true, marketer: true, investigation: true, featurePort: false, autoRun: true };
    expect(withFeaturePort(all, true)).toEqual({ ...none, featurePort: true });
    const port = { ...none, featurePort: true };
    expect(withDeepAnalysis(port, true)).toEqual({ ...none, deepAnalysis: true });
    expect(withInvestigation(port, true)).toEqual({ ...none, investigation: true });
    expect(withAutoRun(port, true)).toEqual({ ...none, autoRun: true });
    expect(withFeaturePort(port, false)).toEqual(none);
  });

  it('reads the modes from a card, and seeds a new one from the menu', () => {
    const none = { deepAnalysis: false, marketer: false, investigation: false, featurePort: false, autoRun: false };
    expect(cardModesFromCard(task({ id: 'a', autoRun: true }))).toEqual({ ...none, autoRun: true });
    expect(cardModesFromCard(task({ id: 'b', deepAnalysis: true, autoRun: true }))).toEqual({ ...none, deepAnalysis: true });
    expect(cardModesFromCard(task({ id: 'c', marketer: true, autoRun: true }))).toEqual({ ...none, marketer: true });
    expect(cardModesFromCard(task({ id: 'd', deepAnalysis: true, marketer: true }))).toEqual({ ...none, deepAnalysis: true });
    // The investigation is the card's kind: it wins over a stored flag an older client left.
    expect(cardModesFromCard(task({ id: 'e', kind: 'investigation', deepAnalysis: true, autoRun: true }))).toEqual({ ...none, investigation: true });
    expect(cardModesFromCard(task({ id: 'f', kind: 'worktree-setup' }))).toEqual(none);
    expect(cardModesFromCard(undefined, 'deepAnalysis')).toEqual({ ...none, deepAnalysis: true });
    expect(cardModesFromCard(undefined, 'marketer')).toEqual({ ...none, marketer: true });
    expect(cardModesFromCard(undefined, 'investigation')).toEqual({ ...none, investigation: true });
    // A feature port is the card's kind too, and wins over stale flags the same way.
    expect(cardModesFromCard(task({ id: 'g', kind: 'feature-port', deepAnalysis: true, marketer: true, autoRun: true }))).toEqual({ ...none, featurePort: true });
    expect(cardModesFromCard(undefined, 'featurePort')).toEqual({ ...none, featurePort: true });
    expect(cardModesFromCard(undefined)).toEqual(none);
  });

  it('lets only the author switch auto-run on, and anyone switch it off', () => {
    const mine = task({ id: 'a', createdBy: ME });
    const theirs = task({ id: 'b', createdBy: OTHER, autoRun: true });
    expect(canAllowAutoRun(undefined, ME)).toBe(true);
    expect(canAllowAutoRun(mine, ME)).toBe(true);
    expect(canAllowAutoRun(theirs, ME)).toBe(false);
    expect(canAllowAutoRun(task({ id: 'c' }), ME)).toBe(false);
    expect(autoRunSwitchLocked(false, theirs, ME)).toBe(true);
    expect(autoRunSwitchLocked(true, theirs, ME)).toBe(false);
    expect(autoRunSwitchLocked(false, mine, ME)).toBe(false);
  });
});

describe('myBacklogTasks', () => {
  it('keeps only my backlog cards, and only in scope', () => {
    const mine = task({ id: 'a', assigneeId: ME });
    const theirs = task({ id: 'b', assigneeId: OTHER });
    const unclaimed = task({ id: 'c' });
    const running = task({ id: 'd', assigneeId: ME, status: 'thinking' });
    const elsewhere = task({ id: 'e', assigneeId: ME, projectId: 'p9' });

    const rows = myBacklogTasks([mine, theirs, unclaimed, running, elsewhere], ME, ['p1']);

    expect(rows.map((t) => t.id)).toEqual(['a']);
  });

  // docs/specs/2026-12-05-multi-repo-tasks.md, decision 4.
  it('lists a backlog card in the inbox under any of its repositories', () => {
    const card = task({ id: 'both', assigneeId: ME, linkedProjectIds: ['p2'] });
    expect(myBacklogTasks([card], ME, ['p2']).map((t) => t.id)).toEqual(['both']);
    expect(myBacklogTasks([card], ME, ['p3'])).toEqual([]);
  });

  // The whole contract of «приховати»: off the team board, still in my own list. If this
  // ever filtered, the flag would silently discard work instead of quietening it — and the
  // sidebar badge, which calls this same function, would agree with the wrong list.
  it('keeps a hidden card — the flag is the board\'s business, not the inbox\'s', () => {
    const rows = myBacklogTasks([task({ id: 'a', assigneeId: ME, hidden: true })], ME, ['p1']);
    expect(rows.map((t) => t.id)).toEqual(['a']);
  });

  it('is empty for a signed-out reader rather than showing everyone', () => {
    expect(myBacklogTasks([task({ id: 'a', assigneeId: ME })], '', ['p1'])).toEqual([]);
  });
});

describe('boardTasks', () => {
  // The kanban's whole guest list. Order is preserved — the columns rely on the board store's
  // `created_at` ascending — and the two exclusions are the card's own properties, not the
  // operator's filters, which is why they are decided before filterTasks runs.
  it('drops hidden cards and tracker shadows, keeps everything else in order', () => {
    const plain = task({ id: 'a', assigneeId: ME });
    const hidden = task({ id: 'b', assigneeId: ME, hidden: true });
    const shadow = task({ id: 'c', jiraKey: 'KAN-42' });
    const theirs = task({ id: 'd', assigneeId: OTHER });
    const planeShadow = task({ id: 'e', planeKey: 'WEB-7' });

    expect(boardTasks([plain, hidden, shadow, theirs, planeShadow]).map((t) => t.id)).toEqual(['a', 'd']);
  });

  // A hidden card that is RUNNING is still hidden: the flag is about the board, not about
  // the backlog column, so a launched errand does not reappear as a «в роботі» card.
  it('hides a hidden card in every status, not just backlog', () => {
    const running = task({ id: 'a', assigneeId: ME, hidden: true, status: 'thinking' });
    expect(boardTasks([running])).toEqual([]);
  });
});

describe('canRunTask', () => {
  // Mirrors supervisor.service.ts («task assigned to someone else») so the button is grey
  // BEFORE the POST instead of explaining itself in a toast afterwards.
  it('allows an unclaimed card and my own, refuses somebody else’s', () => {
    expect(canRunTask(task({ id: 'a' }), ME)).toBe(true);
    expect(canRunTask(task({ id: 'b', assigneeId: ME }), ME)).toBe(true);
    expect(canRunTask(task({ id: 'c', assigneeId: OTHER }), ME)).toBe(false);
  });
});

describe('canAssignTask', () => {
  // Mirrors tasks_guard rule 2b: `null -> X` open, `X -> anything` only X or the owner.
  it('follows the database rule, including the owner hatch', () => {
    expect(canAssignTask(task({ id: 'a' }), ME, false)).toBe(true);
    expect(canAssignTask(task({ id: 'b', assigneeId: ME }), ME, false)).toBe(true);
    expect(canAssignTask(task({ id: 'c', assigneeId: OTHER }), ME, false)).toBe(false);
    expect(canAssignTask(task({ id: 'd', assigneeId: OTHER }), ME, true)).toBe(true);
  });
});
