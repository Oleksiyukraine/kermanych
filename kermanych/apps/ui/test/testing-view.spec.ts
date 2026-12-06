import { describe, expect, it } from 'vitest';
import type { TestRun, TestScenario, TestStep } from '@kermanych/core';
import { activeRunsOf, currentStepId, explorationsOf, lastRunByScenario, planNumbers, referableScenarios, scenarioPlanView } from '../src/lib/testing-view';

// docs/specs/2026-12-02-testing-scenarios.md. What the operator would notice on «Тестування»: the
// rail showing an older run as the last one, a reference picker offering a scenario whose save the
// database then refuses as a cycle, a scenario with a deleted reference that no longer opens, step
// numbers in an issue that do not match the step list, the spinner on the wrong step.

function run(over: Partial<TestRun> = {}): TestRun {
  return {
    id: 'r1',
    projectId: 'p1',
    scenarioId: 's1',
    scenarioTitle: 'Вхід',
    startedBy: 'u1',
    target: { kind: 'branch', branch: 'dev' },
    status: 'passed',
    plan: { main: [], cleanup: [] },
    problems: [],
    summary: '',
    filings: {},
    startedAt: '2026-12-02T10:00:00.000Z',
    ...over,
  };
}

function scenario(id: string, steps: TestStep[] = [], cleanup: TestStep[] = []): TestScenario {
  return {
    id,
    projectId: 'p1',
    title: `«${id}»`,
    description: '',
    steps,
    cleanup,
    createdBy: 'u1',
    updatedBy: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
}

const act = (id: string, text = id): TestStep => ({ id, kind: 'action', text, expected: '' });
const ref = (id: string, scenarioId: string): TestStep => ({ id, kind: 'scenario', scenarioId });

describe('lastRunByScenario', () => {
  it('keeps the newest run of each scenario from a newest-first list', () => {
    const last = lastRunByScenario([
      run({ id: 'new', scenarioId: 's1', startedAt: '2026-12-02T12:00:00.000Z' }),
      run({ id: 'other', scenarioId: 's2' }),
      run({ id: 'old', scenarioId: 's1', startedAt: '2026-12-01T12:00:00.000Z' }),
    ]);
    expect(last.get('s1')?.id).toBe('new');
    expect(last.get('s2')?.id).toBe('other');
  });
});

// docs/specs/2026-12-06-exploratory-testing.md: an exploratory run walks no scenario. What the
// operator would notice: it shown as some scenario's last result, or a finished exploration
// missing from «Дослідження».
describe('exploratory runs', () => {
  const { scenarioId: _none, ...base } = run();
  const explored = (over: Partial<TestRun> = {}): TestRun => ({ ...base, scenarioTitle: '', exploration: { hint: '', description: '' }, ...over });

  it('are no scenario’s last run', () => {
    const last = lastRunByScenario([explored({ id: 'x' }), run({ id: 'r', scenarioId: 's1' })]);
    expect([...last].map(([scenarioId, r]) => [scenarioId, r.id])).toEqual([['s1', 'r']]);
  });

  it('are listed once finished, and found by the flow’s title or the operator’s hint', () => {
    const runs = [
      explored({ id: 'live', status: 'running' }),
      explored({ id: 'named', scenarioTitle: 'Товар: створити' }),
      explored({ id: 'hinted', exploration: { hint: 'розділ Замовлення', description: '' } }),
      run({ id: 'of-a-scenario' }),
    ];
    expect(explorationsOf(runs).map((r) => r.id)).toEqual(['named', 'hinted']);
    expect(explorationsOf(runs, 'товар').map((r) => r.id)).toEqual(['named']);
    expect(explorationsOf(runs, 'ЗАМОВЛЕННЯ').map((r) => r.id)).toEqual(['hinted']);
  });
});

describe('activeRunsOf', () => {
  it('lists only the operator’s active runs, oldest first', () => {
    const list = activeRunsOf(
      [
        run({ id: 'b', status: 'queued', startedAt: '2026-12-02T12:00:00.000Z' }),
        run({ id: 'mate', status: 'running', startedBy: 'u2' }),
        run({ id: 'done', status: 'failed' }),
        run({ id: 'a', status: 'running', startedAt: '2026-12-02T11:00:00.000Z' }),
      ],
      'u1',
    );
    expect(list.map((r) => r.id)).toEqual(['a', 'b']);
    expect(activeRunsOf([run({ status: 'running' })], undefined)).toEqual([]);
  });
});

describe('referableScenarios', () => {
  // login ← product ← order: «order» references «product», which references «login».
  const all = [
    scenario('login', [act('1')]),
    scenario('product', [ref('1', 'login'), act('2')]),
    scenario('order', [ref('1', 'product')]),
    scenario('profile', [act('1')]),
  ];

  it('leaves out the scenario itself and every one that leads back to it', () => {
    expect(referableScenarios('product', all).map((s) => s.id)).toEqual(['login', 'profile']);
    expect(referableScenarios('login', all).map((s) => s.id)).toEqual(['profile']);
  });

  it('offers every scenario to a new one', () => {
    expect(referableScenarios(undefined, all)).toHaveLength(4);
  });
});

describe('scenarioPlanView', () => {
  it('expands a reference into its scenario’s steps', () => {
    const login = scenario('login', [act('a', 'Відкрити /login'), act('b', 'Увійти')]);
    const product = scenario('product', [ref('r', 'login'), act('c', 'Створити товар')]);
    const plan = scenarioPlanView(product, [login, product], '—');
    expect(plan.main[0]).toMatchObject({ kind: 'group', title: '«login»' });
    expect(plan.main[0]?.kind === 'group' && plan.main[0].children.map((c) => c.kind === 'action' && c.text)).toEqual(['Відкрити /login', 'Увійти']);
  });

  it('still shows a scenario whose referenced scenario was deleted', () => {
    const product = scenario('product', [ref('r', 'gone'), act('c', 'Створити товар')], [act('d', 'Видалити товар')]);
    const plan = scenarioPlanView(product, [product], 'сценарію більше немає');
    expect(plan.main).toMatchObject([
      { kind: 'group', title: 'сценарію більше немає', children: [] },
      { kind: 'action', text: 'Створити товар' },
    ]);
    expect(plan.cleanup).toMatchObject([{ kind: 'action', text: 'Видалити товар' }]);
  });
});

describe('planNumbers and currentStepId', () => {
  // Action ids run through the group (1, 2, 3, 4); the list shows 1.1, 1.2, 2, 3.
  const plan = {
    main: [
      {
        kind: 'group' as const,
        id: 'g1',
        scenarioId: 'login',
        title: 'Вхід',
        children: [
          { kind: 'action' as const, id: '1', text: 'a', expected: '', result: { status: 'passed' as const, note: '', at: '' } },
          { kind: 'action' as const, id: '2', text: 'b', expected: '', result: { status: 'passed' as const, note: '', at: '' } },
        ],
      },
      { kind: 'action' as const, id: '3', text: 'c', expected: '' },
    ],
    cleanup: [{ kind: 'action' as const, id: '4', text: 'd', expected: '' }],
  };

  it('numbers the steps by their place in the list, the cleanup after the main section', () => {
    const n = planNumbers(plan);
    expect([n.get('g1'), n.get('1'), n.get('2'), n.get('3'), n.get('4')]).toEqual(['1', '1.1', '1.2', '2', '3']);
  });

  it('puts a running run on its first step without a verdict, and nothing else on it', () => {
    expect(currentStepId({ status: 'running', plan })).toBe('3');
    expect(currentStepId({ status: 'preparing', plan })).toBeUndefined();
  });
});
