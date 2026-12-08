// The project-wide «Знахідки» inbox's scope (docs/specs/2026-12-08-findings-inbox.md): the sidebar
// selection, read exactly as «Аналітика» reads it (lib/analytics.ts `analyticsProjectIds`) — a
// project, a workspace's projects on this machine, or nothing selected = every project here.
// The board's tab count and the inbox's list share it, so the number on the tab and the rows
// under it always speak about the same projects.
import { computed } from 'vue';
import { analyticsProjectIds } from '../lib/analytics';
import { scopeOpenFindings } from '../lib/findings';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';

export function useFindingsScope() {
  const store = useOrchestrator();
  const projects = useProjects();

  const scopeIds = computed(() =>
    analyticsProjectIds(
      { workspaceId: store.selectedWorkspaceId, projectId: store.selectedProjectId },
      { projects: projects.projects, listRead: projects.listRead },
      store.projectWorkspace,
      store.projects.map((p) => p.id),
    ),
  );
  // Which of a workspace's projects are on this machine is unknown until the socket's first
  // snapshot lists the local projects; asking before would ask for none of them.
  const scopeReady = computed(() => !!store.selectedProjectId || !store.selectedWorkspaceId || store.snapshotReceived);
  /** The scope as one comparable string; '' while it is not known yet. */
  const scopeKey = computed(() => (scopeReady.value ? (scopeIds.value?.join(',') ?? '*') : ''));
  /** How many projects the scope spans: the inbox names a row's project only when it is more than one. */
  const scopeProjectCount = computed(() => scopeIds.value?.length ?? store.projects.length);
  // The sessions' own open counts: no request, live with every `session_update`.
  const open = computed(() => scopeOpenFindings(store.sessions, scopeIds.value));

  return { scopeIds, scopeReady, scopeKey, scopeProjectCount, open };
}
