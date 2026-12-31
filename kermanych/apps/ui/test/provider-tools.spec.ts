import { describe, expect, it } from 'vitest';
import { MACHINE_TOOLS, toolInstall, type MachineTool, type RuntimeReport, type ToolStatus } from '@kermanych/core';
import { en } from '../src/i18n/en';
import { uk } from '../src/i18n/uk';
import { checkFailure, toolsView } from '../src/lib/provider-tools';

// What the provider gate says (docs/specs/2026-12-31-first-run-diagnostics.md).
const tools = (...present: MachineTool[]): ToolStatus[] =>
  MACHINE_TOOLS.map((tool) => (present.includes(tool) ? { tool, found: true } : { tool, found: false, install: toolInstall(tool) }));
const report = (r: Omit<RuntimeReport, 'tools'>, ...present: MachineTool[]): RuntimeReport => ({ ...r, tools: tools(...present) });
const known = (key: string): boolean => key.replace('errors.', '') in uk.errors;
const names = (list: { tool: MachineTool }[]) => list.map((x) => x.tool);

describe('the gate', () => {
  it.each([
    [null, ['omp']],
    ['omp', ['omp']],
    ['claude-code', ['omp', 'claude']],
    ['codex', ['omp', 'codex']],
  ] as const)('for %s names the missing tools that provider needs, and no other', (provider, missing) => {
    const view = toolsView(report({ ok: false, code: 'omp_binary_missing' }, 'git'), provider, known);
    expect(names(view.missing)).toEqual(missing);
    expect(names(view.found)).toEqual(['git']);
    // The row says it; a second sentence would repeat it.
    expect(view.problem).toBeUndefined();
  });

  it('is content with a working omp when claude and codex were not picked', () => {
    const view = toolsView(report({ ok: true }, 'git', 'omp'), 'omp', known);
    expect(view.missing).toEqual([]);
    expect(view.problem).toBeUndefined();
  });

  it.each([
    ['a signed-out omp', { ok: false, code: 'omp_not_authenticated' }, { key: 'errors.runtime_omp_not_authenticated' }],
    ['an omp that is there and does not start', { ok: false, code: 'omp_binary_missing' }, { key: 'errors.runtime_omp_binary_missing' }],
    ['a code this build has no words for', { ok: false, code: 'brand_new', reason: 'raw words' }, { text: 'raw words' }],
    ['an unclassified failure', { ok: false, reason: '503' }, { text: '503' }],
    ['a failure without a cause', { ok: false }, { key: 'onboarding.provider.checkFailed' }],
  ])('says what is wrong with %s', (_name, verdict, problem) => {
    expect(toolsView(report(verdict, 'git', 'omp'), 'omp', known).problem).toEqual(problem);
  });

  it('has a description of every tool in both locales', () => {
    for (const locale of [uk, en]) expect(Object.keys(locale.onboarding.provider.tools).sort()).toEqual([...MACHINE_TOOLS].sort());
  });
});

describe('runtime_check_failed', () => {
  it('names the cause and what is missing for the provider', () => {
    expect(checkFailure(report({ ok: false, code: 'omp_binary_missing' }, 'git'), 'claude-code')).toEqual({
      code: 'omp_binary_missing',
      missing_tools: ['omp', 'claude'],
      provider: 'claude-code',
    });
    expect(checkFailure(report({ ok: true }, 'git', 'omp'), 'codex')).toEqual({ code: 'tool_missing', missing_tools: ['codex'], provider: 'codex' });
    expect(checkFailure(report({ ok: false }, 'git', 'omp'), null)).toEqual({ code: 'unknown', missing_tools: [], provider: 'none' });
  });

  it('is not sent when the provider has all it needs', () => {
    expect(checkFailure(report({ ok: true }, 'git', 'omp'), 'omp')).toBeUndefined();
  });
});
