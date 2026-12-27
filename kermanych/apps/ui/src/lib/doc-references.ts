import { shallowReactive } from 'vue';
import { listDocReferences, type DocReference } from '@kermanych/cloud';

// The task form and «Документація» ask for these cards on every opening, up to a thousand of them,
// and the cloud's egress is limited (docs/specs/2026-11-03-board-egress-and-lag.md). One answer
// per workspace (its projects, as this user sees them) serves every reader for a minute, and a
// load still on its way serves the readers that ask meanwhile. A failed read is not kept.
// Apart from `useHandoverDocs`, so the board store, which every card write goes through, can reach it.
const REFERENCES_TTL_MS = 60_000;
const referencesCache = new Map<string, { at: number; got: Promise<DocReference[]> }>();

export function readDocReferences(client: Parameters<typeof listDocReferences>[0], userId: string, ids: string[]): Promise<DocReference[]> {
  const key = `${userId}\n${[...ids].sort().join(',')}`;
  const now = Date.now();
  const hit = referencesCache.get(key);
  if (hit && now - hit.at < REFERENCES_TTL_MS) return hit.got;
  const got = listDocReferences(client, ids);
  const entry = { at: now, got };
  referencesCache.set(key, entry);
  got.catch(() => {
    if (referencesCache.get(key) === entry) referencesCache.delete(key);
  });
  return got;
}

/** Drop the kept answers: a card was just saved here, and the next reader must see it. */
export function forgetDocReferences(): void {
  referencesCache.clear();
}

/** The cards deleted here: they hold no document, whatever a kept or a late answer says. */
export const deletedCards = shallowReactive(new Set<string>());
