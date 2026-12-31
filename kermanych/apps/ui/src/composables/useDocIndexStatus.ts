// The index block of «Документація»: the api compares the project's checkout with the cloud index,
// which takes a moment, so the answer belongs to the project it was asked for.
import { ref, watch, type Ref } from 'vue';
import type { DocIndexStatus } from '@kermanych/core';
import { api } from '../lib/api';
import { errorText } from './useAsyncAction';

/** `scope` is the project to read, '' for none; a change of `rev` reads the same project again. */
export function useDocIndexStatus(scope: Readonly<Ref<string>>, rev: () => number) {
  const status = ref<DocIndexStatus>();
  const error = ref('');
  // The project that has answered. Until it is `scope` the block is a skeleton, never «not indexed».
  const loadedFor = ref('');
  let seq = 0;

  async function load(): Promise<void> {
    const id = scope.value;
    const mine = ++seq;
    if (id !== loadedFor.value) {
      status.value = undefined;
      error.value = '';
      loadedFor.value = '';
    }
    if (!id) return;
    try {
      const got = await api.docsIndex(id);
      if (mine !== seq) return;
      status.value = got;
      error.value = '';
    } catch (e) {
      if (mine !== seq) return;
      error.value = errorText(e);
    }
    loadedFor.value = id;
  }

  watch([scope, rev], () => void load(), { immediate: true });
  return { status, error, loadedFor };
}
