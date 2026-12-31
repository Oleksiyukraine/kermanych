// What the provider gate and the top-bar pill say about this machine's tools
// (docs/specs/2026-12-31-first-run-diagnostics.md), from the api's one report.
import { providerTools, type AgentProvider, type FoundTool, type MachineTool, type MissingTool, type RuntimeReport } from '@kermanych/core';

export interface ToolsView {
  missing: MissingTool[];
  found: FoundTool[];
  /** What is wrong with omp besides being absent: a message key, or the check's own words. */
  problem?: { key: string } | { text: string };
}

/** `te`: whether a message key exists, for a cause this build has no sentence for. */
export function toolsView(report: RuntimeReport, provider: AgentProvider | null, te: (key: string) => boolean): ToolsView {
  const needed = providerTools(provider);
  const tools = report.tools.filter((x) => needed.includes(x.tool));
  const missing = tools.filter((x): x is MissingTool => !x.found);
  const view: ToolsView = { missing, found: tools.filter((x): x is FoundTool => x.found) };
  // A missing omp is already one of the rows. An omp that is there and still fails to start is not.
  if (report.ok || (report.code === 'omp_binary_missing' && missing.some((x) => x.tool === 'omp'))) return view;
  const key = `errors.runtime_${report.code ?? ''}`;
  // A classified cause has a localized sentence naming the fix; anything else falls back to the
  // check's own words, which beat a generic «something went wrong».
  if (report.code && te(key)) return { ...view, problem: { key } };
  return { ...view, problem: report.reason ? { text: report.reason } : { key: 'onboarding.provider.checkFailed' } };
}

/** The `runtime_check_failed` properties of a report, or undefined when the provider has all it needs. */
export function checkFailure(report: RuntimeReport, provider: AgentProvider | null): { code: string; missing_tools: MachineTool[]; provider: string } | undefined {
  const needed = providerTools(provider);
  const missing = report.tools.filter((x) => !x.found && needed.includes(x.tool)).map((x) => x.tool);
  if (report.ok && !missing.length) return undefined;
  return { code: report.code ?? (report.ok ? 'tool_missing' : 'unknown'), missing_tools: missing, provider: provider ?? 'none' };
}
