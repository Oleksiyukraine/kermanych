// «Переіндексувати» of «Документація»: the api walks the project's bound checkout and re-embeds
// every published doc file. That takes tens of seconds, so the operator may be on another project
// when it ends: the run and its result belong to the project it was started for.
import { computed, reactive, watch, type Ref } from 'vue';
import { api } from '../lib/api';
import { docIndexFailureText } from '../lib/doc-index';
import { errorText, useKeyedAction } from './useAsyncAction';

type Result = { level: 'ok' | 'error'; text: string };

/** `onIndexed` runs once the index is built, before the button is free again. */
export function useDocReindex(
  selected: Readonly<Ref<string>>,
  t: (key: string, named?: Record<string, unknown>) => string,
  onIndexed: (id: string) => Promise<void>,
) {
  const results = reactive(new Map<string, Result>());
  // Leaving a project drops the result seen there; one that comes later waits for the return.
  watch(selected, (_id, left) => results.delete(left));

  const action = useKeyedAction(async (id: string) => {
    results.delete(id);
    try {
      const res = await api.reindexDocs(id);
      const ok = t('docsPage.reindexOk', { files: res.indexedFiles, chunks: res.chunkCount });
      results.set(
        id,
        res.failed.length ? { level: 'error', text: `${ok}. ${docIndexFailureText(res.failed, t, 20)}` } : { level: 'ok', text: ok },
      );
    } catch (e) {
      results.set(id, { level: 'error', text: t('docsPage.reindexFail', { error: errorText(e) }) });
      return;
    }
    await onIndexed(id);
  });

  return {
    run: async (): Promise<void> => {
      if (selected.value) await action.run(selected.value);
    },
    busy: computed(() => action.busyFor(selected.value)),
    result: computed(() => results.get(selected.value)),
  };
}
