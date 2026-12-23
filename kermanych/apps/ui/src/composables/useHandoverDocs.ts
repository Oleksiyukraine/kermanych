// What the task form's «Документ» lists and what is already taken
// (docs/specs/2026-12-15-task-from-doc-picker.md, decisions 1, 4, 6, 9 and 19): the documents of
// the workspace's repositories bound here and of this machine's sessions (the api), and the
// workspace's cards that may name one (the cloud). Read on each `load()`, the two together — the
// cards from a short-lived cache (below); the cloud's answer may fail on its own (offline), and
// then nothing reads as taken.
import { ref } from 'vue';
import { listDocReferences, type DocReference } from '@kermanych/cloud';
import type { HandoverDoc } from '@kermanych/core';
import { useAuth } from 'stores/auth';
import { useProjects } from 'stores/projects';
import { api } from '../lib/api';
import { errorText } from './useAsyncAction';

// The cards' descriptions carry whole documents: the answer runs to hundreds of kilobytes on a
// busy workspace, and the task form and «Документація» ask for it on every opening — the egress
// the board was cut down for (docs/specs/2026-11-03-board-egress-and-lag.md). One answer per
// workspace (its projects, as this user sees them) serves every reader for a minute, and a load
// still on its way serves the readers that ask meanwhile. A failed read is not kept.
const REFERENCES_TTL_MS = 60_000;
const referencesCache = new Map<string, { at: number; got: Promise<DocReference[]> }>();

function readReferences(client: Parameters<typeof listDocReferences>[0], userId: string, ids: string[]): Promise<DocReference[]> {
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

/** The workspace's cards that may name a document; `[]` until read or when the cloud is out of reach. */
export function useDocReferences() {
  const auth = useAuth();
  const projects = useProjects();
  const refs = ref<DocReference[]>([]);
  let run = 0;

  async function load(workspaceId: string | undefined): Promise<void> {
    const mine = ++run;
    const ids = workspaceId ? projects.projects.filter((p) => p.workspaceId === workspaceId).map((p) => p.id) : [];
    let got: DocReference[] = [];
    try {
      got = ids.length ? await readReferences(auth.client, auth.user?.id ?? '', ids) : [];
    } catch (e) {
      console.warn(`[docs] cards naming documents not read: ${errorText(e)}`);
    }
    if (mine === run) refs.value = got;
  }

  return { refs, load };
}

/** The documents «Документ» offers, with the cards that took them. */
export function useHandoverDocs() {
  const docs = ref<HandoverDoc[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const references = useDocReferences();
  let run = 0;

  async function load(workspaceId: string | undefined): Promise<void> {
    const mine = ++run;
    docs.value = [];
    error.value = null;
    if (!workspaceId) return;
    loading.value = true;
    try {
      const [list] = await Promise.all([api.handoverDocs(workspaceId), references.load(workspaceId)]);
      if (mine === run) docs.value = list;
    } catch (e) {
      if (mine === run) error.value = errorText(e);
    } finally {
      if (mine === run) loading.value = false;
    }
  }

  return { docs, refs: references.refs, loading, error, load };
}
