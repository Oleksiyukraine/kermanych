// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): the guide's place in «Лог» and
// its hand-over into the task form, kept out of the .vue files so they can be tested.
import { PORT_GUIDE_TOOL, type PortGuideVersion, type TranscriptEntry } from '@kermanych/core';
import type { TaskEditorRequest } from './task-editor';

type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;

/** A `submit_port_guide` call: omp names a `kermanych` MCP tool by its bare name, as `report_finding`. */
export function isPortGuideCall(entry: TranscriptEntry): entry is ToolEntry {
  return entry.kind === 'tool' && entry.tool === PORT_GUIDE_TOOL;
}

/**
 * Which version each successful `submit_port_guide` call handed over (decision 4). Matched from the
 * END — the last ok call is the last version — so a transcript `/compact` shortened still lines up
 * with the versions the api kept. An earlier call with no version left gets none.
 */
export function matchPortGuides(entries: readonly TranscriptEntry[], versions: readonly PortGuideVersion[]): Map<string, PortGuideVersion> {
  const calls = entries.filter((e) => isPortGuideCall(e) && e.status === 'ok');
  const out = new Map<string, PortGuideVersion>();
  for (let i = 1; i <= Math.min(calls.length, versions.length); i++) out.set(calls[calls.length - i]!.id, versions[versions.length - i]!);
  return out;
}

/**
 * «Створити задачу →» (decision 8): the ordinary task form for ANY project — no repository picked
 * and no workspace fixed, so every workspace's projects are offered — with the guide's title, the
 * framing paragraph before the guide, «Глибокий аналіз» ticked and the card the operator's own. No
 * `source` and no origin line: the target card knows nothing of where the guide came from.
 */
export function portGuideTaskRequest(guide: Pick<PortGuideVersion, 'title' | 'markdown'>, framing: string): TaskEditorRequest {
  return {
    origin: 'portGuide',
    anyWorkspace: true,
    seed: { repos: [], title: guide.title, text: `${framing}\n\n${guide.markdown}`, mode: 'deepAnalysis' },
    draftKey: null,
  };
}
