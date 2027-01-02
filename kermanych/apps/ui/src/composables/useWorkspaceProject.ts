// Which project of the workspace «Проєктна документація» shows, and whether the list it picks from
// has arrived. After a reload the workspace and the sidebar's project are restored from
// localStorage, and the project list comes from the cloud later.
import { computed, ref, watch } from 'vue';
import { useOrchestrator } from '../stores/orchestrator';
import { useProjects } from '../stores/projects';
import { cloudReadErrorText } from '../lib/cloud-errors';
import { IS_PREVIEW } from '../lib/preview';
import { useLoadPhase } from './useLoadPhase';

/** `onSelect` hears every change of the selection; '' means the workspace has no project to show. */
export function useWorkspaceProject(workspaceId: () => string, onSelect: (projectId: string) => void) {
  const projects = useProjects();
  const local = useOrchestrator();

  const wsProjects = computed(
    () => projects.projectsByWorkspace.find((g) => g.workspace.id === workspaceId())?.projects ?? [],
  );
  const selectedId = ref('');

  function select(id: string): void {
    if (id === selectedId.value) return;
    selectedId.value = id;
    onSelect(id);
  }

  // A project picked in the sidebar is taken over. A change of the list alone keeps the page's own
  // choice for as long as that project is in it.
  watch(
    () => [workspaceId(), local.selectedProjectId, wsProjects.value] as const,
    ([ws, sidebar, list], old) => {
      const inList = (id: string | undefined): id is string => !!id && list.some((p) => p.id === id);
      const moved = ws !== old?.[0] || sidebar !== old?.[1];
      if (inList(sidebar) && (moved || !inList(selectedId.value))) select(sidebar);
      else if (!inList(selectedId.value)) select(list[0]?.id ?? '');
    },
    { immediate: true },
  );

  // A failed first read is an answer too: its error stands where the list would, never «no projects».
  const listError = computed(() =>
    !projects.listRead && projects.offlineError && !wsProjects.value.length
      ? cloudReadErrorText(new Error(projects.offlineError))
      : '',
  );
  // The snapshot brings the local rows, and with them whether the project is bound to a checkout. A
  // preview never reads the cloud list (lib/preview.ts).
  const phase = useLoadPhase(
    () =>
      !local.snapshotReceived ||
      (!IS_PREVIEW && !projects.listRead && !projects.offlineError && !wsProjects.value.length),
  );

  return { wsProjects, selectedId, select, listError, phase };
}
