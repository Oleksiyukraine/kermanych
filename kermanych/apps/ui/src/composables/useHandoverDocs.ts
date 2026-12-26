// What the task form's «Документ» lists and what is already taken
// (docs/specs/2026-12-15-task-from-doc-picker.md, decisions 1, 4, 6, 9 and 19): the documents of
// the workspace's repositories bound here and of this machine's sessions (the api), and the
// workspace's cards that may name one (the cloud). Read on each `load()`, the two together — the
// cards from a short-lived cache (lib/doc-references.ts); the cloud's answer may fail on its own
// (offline), and then nothing reads as taken.
import { computed, ref } from 'vue';
import type { DocReference } from '@kermanych/cloud';
import type { HandoverDoc } from '@kermanych/core';
import { useAuth } from 'stores/auth';
import { useProjects } from 'stores/projects';
import { api } from '../lib/api';
import { deletedCards, readDocReferences } from '../lib/doc-references';
import { errorText } from './useAsyncAction';

/** The workspace's cards that may name a document; `[]` until read or when the cloud is out of reach. */
export function useDocReferences() {
  const auth = useAuth();
  const projects = useProjects();
  const read = ref<DocReference[]>([]);
  const refs = computed(() => read.value.filter((r) => !deletedCards.has(r.id)));
  let run = 0;

  async function load(workspaceId: string | undefined): Promise<void> {
    const mine = ++run;
    const ids = workspaceId ? projects.projects.filter((p) => p.workspaceId === workspaceId).map((p) => p.id) : [];
    let got: DocReference[] = [];
    try {
      got = ids.length ? await readDocReferences(auth.client, auth.user?.id ?? '', ids) : [];
    } catch (e) {
      console.warn(`[docs] cards naming documents not read: ${errorText(e)}`);
    }
    if (mine === run) read.value = got;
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
