// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h } from 'vue';
import { TestScenarioCycleError, type TestRun, type TestScenario } from '@kermanych/core';
import { TestScenarioInUseError } from '@kermanych/cloud';
import { runNoteText, scenarioErrorText, upsertRun, upsertScenario, withFilings } from '../src/lib/test-runs';
import { useTesting } from '../src/stores/testing';

const cloudDelete = vi.fn<() => Promise<void>>();
const forgetRun = vi.fn<() => Promise<void>>();
let cloudRuns: TestRun[] = [];
vi.mock('@kermanych/cloud', async (original) => ({
  ...(await original<object>()),
  listTestScenarios: async () => [],
  listTestRuns: async () => cloudRuns,
  deleteTestRun: () => cloudDelete(),
}));
vi.mock('../src/lib/api', () => ({ api: { testingForgetRun: () => forgetRun() } }));
vi.mock('../src/lib/socket', () => ({ connectSocket: () => ({}) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u1' }, client: {}, ready: Promise.resolve() }) }));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

// docs/specs/2026-12-02-testing-scenarios.md. What the operator would notice going wrong: a run
// pushed by the socket landing out of order or twice in the history, a problem filed twice
// (decision 6: a filed problem keeps its card / issue), a scenario refusal shown as raw SQL.

function run(over: Partial<TestRun> = {}): TestRun {
  return {
    id: 'r1',
    projectId: 'p1',
    scenarioId: 's1',
    scenarioTitle: 'Вхід',
    startedBy: 'u1',
    target: { kind: 'branch', branch: 'dev' },
    status: 'queued',
    plan: { main: [], cleanup: [] },
    problems: [],
    summary: '',
    filings: {},
    startedAt: '2026-12-02T10:00:00.000Z',
    ...over,
  };
}

function scenario(over: Partial<TestScenario> = {}): TestScenario {
  return {
    id: 's1',
    projectId: 'p1',
    title: 'Вхід',
    description: '',
    steps: [],
    cleanup: [],
    createdBy: 'u1',
    updatedBy: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...over,
  };
}

describe('upsertRun', () => {
  it('replaces a run by id instead of adding it twice', () => {
    const list = [run({ id: 'r2', startedAt: '2026-12-02T11:00:00.000Z' }), run()];
    const next = upsertRun(list, run({ status: 'running' }));
    expect(next.map((r) => [r.id, r.status])).toEqual([
      ['r2', 'queued'],
      ['r1', 'running'],
    ]);
  });

  it('keeps the history newest first whatever order the updates come in', () => {
    const older = run({ id: 'old', startedAt: '2026-12-01T09:00:00.000Z' });
    const newer = run({ id: 'new', startedAt: '2026-12-02T12:00:00.000Z' });
    expect(upsertRun(upsertRun([], older), newer).map((r) => r.id)).toEqual(['new', 'old']);
    expect(upsertRun(upsertRun([], newer), older).map((r) => r.id)).toEqual(['new', 'old']);
  });
});

describe('upsertScenario', () => {
  it('keeps the list by title after a rename', () => {
    const list = [scenario({ id: 'a', title: 'Авторизація' }), scenario({ id: 'b', title: 'Кошик' })];
    expect(upsertScenario(list, scenario({ id: 'a', title: 'Оплата' })).map((s) => s.title)).toEqual(['Кошик', 'Оплата']);
  });
});

describe('withFilings', () => {
  it('records the new problems and keeps the first filing of one filed before', () => {
    const first = { kind: 'jira' as const, key: 'K-1', url: 'https://j/browse/K-1' };
    const card = { kind: 'board' as const, taskId: 't1' };
    const next = withFilings(run({ filings: { '2': first } }), ['2', 'p1'], card);
    expect(next.filings).toEqual({ '2': first, p1: card });
  });

  it('answers the same run when nothing new was filed', () => {
    const r = run({ filings: { '2': { kind: 'board', taskId: 't1' } } });
    expect(withFilings(r, ['2'], { kind: 'board', taskId: 't2' })).toBe(r);
  });
});

describe('scenarioErrorText', () => {
  const t = (key: string, named: Record<string, unknown> = {}) => `${key} ${JSON.stringify(named)}`;

  it('names the scenario a cycle runs through, by its title', () => {
    const text = scenarioErrorText(new TestScenarioCycleError('s1'), t, (id) => (id === 's1' ? 'Вхід' : undefined));
    expect(text).toBe('testing.errors.cycle {"title":"Вхід"}');
  });

  it('names the scenarios that still use the one being deleted', () => {
    const e = new TestScenarioInUseError([{ id: 'a', title: 'Оплата' }, { id: 'b', title: 'Кошик' }]);
    expect(scenarioErrorText(e, t, () => undefined)).toBe('testing.errors.inUse {"titles":"«Оплата», «Кошик»"}');
  });

  it('passes any other refusal through as it is', () => {
    expect(scenarioErrorText(new Error('permission denied'), t, () => undefined)).toBe('permission denied');
  });
});

describe('runNoteText', () => {
  const t = (key: string, named: Record<string, unknown> = {}) => `${key} ${JSON.stringify(named)}`;
  const branch = { kind: 'branch' as const, branch: 'main' };

  it('words what a queued run waits for from its note, not the stored sentence', () => {
    const run = { target: branch, error: 'Чекає: на гілці main іде "Товар"', note: { code: 'waiting' as const, title: 'Товар' } };
    expect(runNoteText(t, run)).toBe('testing.run.waitBranch {"branch":"main","title":"Товар"}');
    const session = { kind: 'session' as const, sessionId: 's1', sessionName: 'Кошик', branch: 'feature/cart' };
    expect(runNoteText(t, { target: session, note: { code: 'waiting' } })).toBe(
      'testing.run.waitSession {"session":"Кошик","title":"testing.run.waitExploration {}"}',
    );
  });

  it('words an exploration that built nothing, the note-less rows of before included', () => {
    expect(runNoteText(t, { target: branch, note: { code: 'no_flow' } })).toBe('testing.run.noFlow {}');
    expect(runNoteText(t, { target: branch, error: 'Агент завершив дослідження, не записавши жодного кроку' })).toBe('testing.run.noFlow {}');
  });

  it('words a run stopped at the time cap', () => {
    expect(runNoteText(t, { target: branch, error: 'Перевищено ліміт часу: 60 хв', note: { code: 'time_cap' } })).toBe('testing.run.timeCap {"n":60}');
  });

  it('shows any other error as it was stored', () => {
    expect(runNoteText(t, { target: branch, error: 'Kermanych restarted during the run' })).toBe('Kermanych restarted during the run');
    expect(runNoteText(t, { target: branch })).toBe('');
  });
});

// The page shows a run while the store lists it, as TestingPage does with TestRunView: a run that
// left the list has unmounted its screen, whose emit then reaches nobody.
describe('deleteRun', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    cloudDelete.mockReset().mockResolvedValue();
    forgetRun.mockReset().mockResolvedValue();
    cloudRuns = [run(), run({ id: 'r2' })];
  });

  async function screen() {
    const testing = useTesting();
    await testing.load('p1');
    const closed = vi.fn();
    let remove = (): Promise<void> => Promise.resolve();
    const RunScreen = defineComponent({
      emits: ['deleted'],
      setup(_props, { emit }) {
        remove = () => testing.deleteRun(run(), () => emit('deleted'));
        return () => h('p');
      },
    });
    const app = createApp({ render: () => (testing.runs.p1?.some((r) => r.id === 'r1') ? h(RunScreen, { onDeleted: closed }) : null) });
    app.mount(document.createElement('div'));
    return { testing, closed, remove: () => remove() };
  }

  it('takes the run off the list and closes its screen even when its session here could not be removed', async () => {
    const { testing, closed, remove } = await screen();
    forgetRun.mockRejectedValue(new Error('api is restarting'));
    await expect(remove()).resolves.toBeUndefined();
    expect(testing.runs.p1?.map((r) => r.id)).toEqual(['r2']);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps the run and its screen when the cloud refused', async () => {
    const { testing, closed, remove } = await screen();
    cloudDelete.mockRejectedValue(new Error('permission denied'));
    await expect(remove()).rejects.toThrow('permission denied');
    expect(testing.runs.p1).toHaveLength(2);
    expect(closed).not.toHaveBeenCalled();
    expect(forgetRun).not.toHaveBeenCalled();
  });
});
