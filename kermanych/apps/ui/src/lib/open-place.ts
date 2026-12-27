// apps/ui/src/lib/open-place.ts
// Opening a place of lib/cuk-places.ts: what ЦУК's `navigate`, the setup list's buttons and a feature
// tip's button all do (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decisions 11 and 12).
import { nextTick } from 'vue';
import type { Router } from 'vue-router';
import { useAssistantOverlay } from '../stores/assistant-overlay';
import { useNotificationCenter } from '../stores/notification-center';
import { useOrchestrator } from '../stores/orchestrator';
import { useSettingsDialog } from '../stores/settings-dialog';
import type { Place } from './cuk-places';

/**
 * `projectId`: the project the place is about. The per-project screens read the header's selection, so
 * it is selected for them; the settings modal takes the id. Without it the settings are the
 * selection's, and `false` says that nothing of their kind is selected.
 */
export async function openPlace(place: Place, router: Router | undefined, projectId?: string): Promise<boolean> {
  const overlay = useAssistantOverlay();
  if ('inside' in place) {
    const center = useNotificationCenter();
    center.close();
    if (place.inside === 'schedule') center.tab = 'schedule';
    else overlay.panel = place.inside;
    overlay.show();
    return true;
  }
  if ('settings' in place) {
    const { scope, section } = place.settings;
    const dialog = useSettingsDialog();
    if (projectId && scope === 'project') await dialog.open({ scope, id: projectId, section });
    else if (!(await dialog.openSelected(scope, section))) return false;
    overlay.close();
    return true;
  }
  const local = useOrchestrator();
  if (projectId && local.selectedProjectId !== projectId) {
    local.selectProject(projectId);
    // «Тестування» under the window clears its address for the new project; navigate after that, or
    // its `replace` cancels this one.
    await nextTick();
  } else if (place.everyProject && (local.selectedProjectId || local.selectedWorkspaceId)) {
    local.selectWorkspace();
    // An open «Дошка» first shows the tab remembered for the new scope; the address picks its own after.
    await nextTick();
  }
  await router?.push(place.to);
  // The operator asked to SEE the place: the window steps aside for it. ⌘K brings it back.
  overlay.close();
  return true;
}
