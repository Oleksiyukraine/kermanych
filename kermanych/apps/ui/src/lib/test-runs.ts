// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): the pure list rules stores/testing.ts
// keeps its scenarios and runs by, and the readable text of a refused scenario write.
import { TEST_RUN_CAP_MS, TestScenarioCycleError, TestScenarioMissingError, type FindingTarget, type TestRun, type TestScenario } from '@kermanych/core';
import { TestScenarioInUseError } from '@kermanych/cloud';

/** The run in place of its old self (or added), the list newest first as the cloud lists them. */
export function upsertRun(list: readonly TestRun[], run: TestRun): TestRun[] {
  return [...list.filter((r) => r.id !== run.id), run].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id));
}

/** By title, as the cloud lists them. */
export function upsertScenario(list: readonly TestScenario[], scenario: TestScenario): TestScenario[] {
  return [...list.filter((s) => s.id !== scenario.id), scenario].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/**
 * The run with its problems `refs` filed to `target`, as the cloud records it: a problem filed
 * before keeps its first filing (the duplicate insert is skipped, not an error).
 */
export function withFilings(run: TestRun, refs: readonly string[], target: FindingTarget): TestRun {
  const added = refs.filter((ref) => !run.filings[ref]);
  if (!added.length) return run;
  return { ...run, filings: { ...run.filings, ...Object.fromEntries(added.map((ref) => [ref, target])) } };
}

type Tr = (key: string, named?: Record<string, unknown>) => string;

// The `error` an exploration that recorded no step was stored with before runs carried a note.
const LEGACY_NO_FLOW = 'Агент завершив дослідження, не записавши жодного кроку';

/**
 * A run's `error` in the operator's words: its structured note when it has one (what a queued run
 * waits for, an exploration that built nothing, an agent stopped at the time cap), else the text as
 * it was stored. '' for none.
 */
export function runNoteText(t: Tr, run: Pick<TestRun, 'error' | 'note' | 'target'>): string {
  const note = run.note;
  if (note?.code === 'waiting') {
    const title = note.title || t('testing.run.waitExploration');
    return run.target.kind === 'branch'
      ? t('testing.run.waitBranch', { branch: run.target.branch, title })
      : t('testing.run.waitSession', { session: run.target.sessionName, title });
  }
  if (note?.code === 'no_flow' || run.error === LEGACY_NO_FLOW) return t('testing.run.noFlow');
  if (note?.code === 'time_cap') return t('testing.run.timeCap', { n: TEST_RUN_CAP_MS / 60_000 });
  return run.error ?? '';
}

/** A refused scenario write in the operator's words; anything else keeps its own message. */
export function scenarioErrorText(e: unknown, t: Tr, titleOf: (id: string) => string | undefined): string {
  if (e instanceof TestScenarioCycleError) return t('testing.errors.cycle', { title: titleOf(e.scenarioId) ?? '—' });
  if (e instanceof TestScenarioMissingError) return t('testing.errors.missing');
  if (e instanceof TestScenarioInUseError) return t('testing.errors.inUse', { titles: e.usedBy.map((u) => `«${u.title}»`).join(', ') || '—' });
  return e instanceof Error ? e.message : String(e);
}
