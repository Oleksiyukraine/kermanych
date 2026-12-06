// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): what pages/TestingPage.vue shows,
// as pure functions — the rail's last result per scenario, the steps of a saved scenario as the
// tree a run would walk, which scenarios a step may reference, the step a live run is on.
import {
  expandScenario,
  isTestRunActive,
  planActions,
  runCounts,
  scenarioRefs,
  type TestRun,
  type TestRunNode,
  type TestRunPlan,
  type TestScenario,
  type TestStep,
} from '@kermanych/core';

type ScenarioShape = Pick<TestScenario, 'id' | 'title' | 'steps' | 'cleanup'>;

/** The newest run of each scenario; `runs` is newest first, as the store keeps it. An exploratory run has no scenario. */
export function lastRunByScenario(runs: readonly TestRun[]): Map<string, TestRun> {
  const out = new Map<string, TestRun>();
  for (const r of runs) if (r.scenarioId && !out.has(r.scenarioId)) out.set(r.scenarioId, r);
  return out;
}

/**
 * «Дослідження» of the rail (docs/specs/2026-12-06-exploratory-testing.md): the team's finished
 * exploratory runs, newest first; the active ones are in «Зараз». `query` narrows them by the
 * flow's title and the operator's hint.
 */
export function explorationsOf(runs: readonly TestRun[], query = ''): TestRun[] {
  const q = query.trim().toLowerCase();
  return runs.filter((r) => r.exploration && !isTestRunActive(r.status) && (!q || r.scenarioTitle.toLowerCase().includes(q) || r.exploration.hint.toLowerCase().includes(q)));
}

/** «Зараз»: the operator's own queued, preparing and running runs, oldest first (queue order). */
export function activeRunsOf(runs: readonly TestRun[], userId: string | undefined): TestRun[] {
  if (!userId) return [];
  return runs.filter((r) => r.startedBy === userId && isTestRunActive(r.status)).reverse();
}

/**
 * A saved scenario as the tree a run would walk: references expanded into groups. A reference
 * that cannot be expanded (its scenario is gone, a cycle) stays one empty group named by
 * `missingTitle`, so the scenario still reads; the run itself refuses such a scenario.
 */
export function scenarioPlanView(scenario: ScenarioShape, all: readonly ScenarioShape[], missingTitle: string): TestRunPlan {
  const byId = new Map(all.map((s) => [s.id, s] as const));
  try {
    return expandScenario(scenario, byId);
  } catch {
    let n = 0;
    let g = 0;
    const shallow = (steps: readonly TestStep[]): TestRunNode[] =>
      steps.map((s): TestRunNode =>
        s.kind === 'action'
          ? { kind: 'action', id: String(++n), text: s.text, expected: s.expected }
          : { kind: 'group', id: `g${++g}`, scenarioId: s.scenarioId, title: byId.get(s.scenarioId)?.title ?? missingTitle, children: [] },
      );
    return { main: shallow(scenario.steps), cleanup: shallow(scenario.cleanup) };
  }
}

/** Whether `from` reaches `to` through references, any depth (`from` itself included). */
function reaches(from: string, to: string, byId: ReadonlyMap<string, ScenarioShape>): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const s = byId.get(cur);
    if (s) stack.push(...scenarioRefs(s));
  }
  return false;
}

/**
 * The scenarios a step of scenario `selfId` may reference: every other one that does not lead
 * back to it (the database refuses a cycle). A new scenario (`selfId` undefined) may reference any.
 */
export function referableScenarios<T extends ScenarioShape>(selfId: string | undefined, all: readonly T[]): T[] {
  if (!selfId) return [...all];
  const byId = new Map(all.map((s) => [s.id, s] as const));
  return all.filter((s) => s.id !== selfId && !reaches(s.id, selfId, byId));
}

/** The action a running run is on: the first one without a verdict, the main section first. */
export function currentStepId(run: Pick<TestRun, 'status' | 'plan'>): string | undefined {
  if (run.status !== 'running') return undefined;
  return [...planActions(run.plan.main), ...planActions(run.plan.cleanup)].find((a) => !a.result)?.id;
}

/**
 * The number each node of a plan shows, by id: «2», «1.3» inside the first step's group — the
 * position in the tree, as TestPlanList numbers it; the cleanup section continues the main one.
 * The action ids themselves run through the groups, so they are not what the operator sees.
 */
export function planNumbers(plan: TestRunPlan): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (nodes: readonly TestRunNode[], prefix: string, start: number) =>
    nodes.forEach((n, i) => {
      const num = `${prefix}${start + i}`;
      out.set(n.id, num);
      if (n.kind === 'group') visit(n.children, `${num}.`, 1);
    });
  visit(plan.main, '', 1);
  visit(plan.cleanup, '', plan.main.length + 1);
  return out;
}

/** The titles of a plan's groups by id: a step blocked by a group names it. */
export function groupTitles(plan: TestRunPlan): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (nodes: readonly TestRunNode[]) => {
    for (const n of nodes)
      if (n.kind === 'group') {
        out.set(n.id, n.title);
        visit(n.children);
      }
  };
  visit(plan.main);
  visit(plan.cleanup);
  return out;
}

type Tr = (key: string, named?: Record<string, unknown>) => string;

/** «5 ✓ · 1 ✗ · 2 не виконано»: a run's verdicts, zeros left out. */
export function runCountsText(t: Tr, plan: TestRunPlan): string {
  const c = runCounts(plan);
  return (['passed', 'failed', 'blocked', 'skipped'] as const)
    .filter((k) => c[k] > 0)
    .map((k) => t(`testing.counts.${k}`, { n: c[k] }))
    .join(' · ');
}

/** What a run is called: its scenario's title; an exploratory one the flow its agent built, once it named it. */
export function runTitle(t: Tr, run: Pick<TestRun, 'scenarioTitle'>): string {
  return run.scenarioTitle || t('testing.explore.untitled');
}

/** Steps and cleanup moved: `list` with the item at `from` moved by `by` (−1 up, +1 down). */
export function moveStep<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item!);
  return out;
}
