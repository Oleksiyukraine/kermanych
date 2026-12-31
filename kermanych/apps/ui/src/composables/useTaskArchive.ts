// «Архів» on «Дошка» (docs/specs/2026-12-31-task-archive.md): the deleted cards of the sidebar's
// scope — a project, a workspace's projects, or with nothing picked every project of the user —
// with «Повернути» and «Видалити назавжди». The view only places it on screen.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ARCHIVE_PAGE_SIZE, deleteArchivedTask, listArchivedTasks, type ArchiveCursor, type ArchivedTask } from '@kermanych/cloud';
import { useAuth } from '../stores/auth';
import { useBoard } from '../stores/board';
import { useOrchestrator } from '../stores/orchestrator';
import { useProjects } from '../stores/projects';
import { cloudReadErrorText } from '../lib/cloud-errors';
import { IS_PREVIEW } from '../lib/preview';
import { scopedProjectIds } from '../lib/scope';
import { useAsyncAction, useKeyedAction } from './useAsyncAction';

export function useTaskArchive() {
  const auth = useAuth();
  const board = useBoard();
  const cloud = useProjects();
  const store = useOrchestrator();
  const { t } = useI18n();

  // `undefined` while the cloud has not said which projects there are. A preview has no cloud, so
  // nothing is what its archive holds.
  const scope = computed<string[] | undefined>(() => {
    if (IS_PREVIEW) return [];
    if (!cloud.listRead) return undefined;
    const project = store.selectedProjectId;
    const ids = scopedProjectIds({ workspaceId: store.selectedWorkspaceId, projectId: project }, cloud.projects);
    return project ? ids.filter((id) => id === project) : ids;
  });
  const key = computed(() => scope.value?.join(','));

  const rows = ref<ArchivedTask[]>([]);
  // The scope the rows answer for; `undefined` until a read of the current one lands.
  const loadedFor = ref<string>();
  const readError = ref('');
  const hasMore = ref(false);
  let cursor: ArchiveCursor | undefined;
  // Only the newest read lands; a reply for a scope no longer shown is dropped with it.
  let seq = 0;
  // The rows that left while a read was on its way: its answer may still hold them.
  const gone = new Set<string>();

  const loaded = computed(() => key.value !== undefined && loadedFor.value === key.value);
  const failure = computed(() => {
    if (loaded.value) return '';
    if (key.value === undefined) return cloud.offlineError ? cloudReadErrorText(new Error(cloud.offlineError)) : '';
    return readError.value;
  });

  function take(page: ArchivedTask[]): ArchivedTask[] {
    const last = page.at(-1);
    if (last) cursor = { id: last.id, deletedAt: last.deletedAt };
    hasMore.value = page.length === ARCHIVE_PAGE_SIZE;
    return page.filter((r) => !gone.has(r.id));
  }

  async function load(): Promise<void> {
    const ids = scope.value;
    if (!ids) return;
    const mine = ++seq;
    const forKey = key.value;
    gone.clear();
    try {
      await auth.ready;
      const page = await listArchivedTasks(auth.client, ids);
      if (mine !== seq) return;
      rows.value = take(page);
      loadedFor.value = forKey;
      readError.value = '';
    } catch (e) {
      if (mine === seq) readError.value = cloudReadErrorText(e);
    }
  }

  watch(
    key,
    () => {
      seq++;
      rows.value = [];
      loadedFor.value = undefined;
      readError.value = '';
      hasMore.value = false;
      cursor = undefined;
      void load();
    },
    { immediate: true },
  );

  const loadMore = useAsyncAction(async () => {
    const mine = seq;
    if (!scope.value || !cursor) return;
    const page = await listArchivedTasks(auth.client, scope.value, { before: cursor });
    if (mine === seq) rows.value = [...rows.value, ...take(page)];
  });

  // Without the project list there is no scope to read: that list comes first, and its arrival
  // starts the read by itself.
  const retry = useAsyncAction(() => (scope.value ? load() : cloud.ensureList()));

  function drop(id: string): void {
    gone.add(id);
    rows.value = rows.value.filter((r) => r.id !== id);
  }

  // Both end with the row leaving the list. When the archive held it no more, a colleague got there
  // first, and the toast says so.
  const restore = useKeyedAction(async (id: string, title: string) => {
    const card = await board.restoreTask(id);
    drop(id);
    store.notify(card ? t('board.archive.restored', { title }) : t('board.archive.gone', { title }), 'info');
  });
  const purge = useKeyedAction(async (id: string, title: string) => {
    const deleted = await deleteArchivedTask(auth.client, id);
    drop(id);
    if (!deleted) store.notify(t('board.archive.gone', { title }), 'info');
  });

  // UX only: the archive's delete policy decides.
  function canPurge(row: ArchivedTask): boolean {
    if (row.createdBy && row.createdBy === auth.user?.id) return true;
    const workspaceId = cloud.byId.get(row.projectId)?.workspaceId;
    return !!workspaceId && cloud.isWorkspaceOwner(workspaceId);
  }

  return { rows, loaded, failure, hasMore, loadMore, retry, restore, purge, canPurge };
}
