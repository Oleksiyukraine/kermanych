// apps/ui/src/stores/transcript-update.ts
import type { ServerEvent, TranscriptEntry } from '@kermanych/core';

type Update = Extract<ServerEvent, { type: 'transcript_update' }>;

// Patch the finished tool entry copy-on-write: the matched entry and the list are
// rebuilt, never mutated. Returns the SAME array when nothing matched, so the
// store can skip a pointless reactive write.
export function applyTranscriptUpdate(list: TranscriptEntry[], e: Update): TranscriptEntry[] {
  let hit = false;
  const next = list.map((x) => {
    if (x.kind !== 'tool' || x.id !== e.id) return x;
    hit = true;
    return {
      ...x,
      status: e.status,
      // The result can improve on the call-time target (an `edit` reporting an authoritative
      // repo-relative path), so the patch carries it and the row adopts it.
      ...(e.target === undefined ? {} : { target: e.target }),
      ...(e.stat === undefined ? {} : { stat: e.stat }),
      ...(e.count === undefined ? {} : { count: e.count }),
      ...(e.ms === undefined ? {} : { ms: e.ms }),
      ...(e.detail === undefined ? {} : { detail: e.detail }),
      // The screenshots the result carried (docs/specs/2026-12-18-agent-screenshots.md).
      ...(e.images === undefined ? {} : { images: e.images }),
    };
  });
  return hit ? next : list;
}
