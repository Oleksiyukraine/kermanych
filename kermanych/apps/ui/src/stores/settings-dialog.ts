// The modal with a project's or a workspace's settings (docs/specs/2026-12-27-settings-scopes-modal.md):
// one instance in MainLayout (components/settings/SettingsDialog.vue), opened from the sidebar row
// menu, the footer's folder path, ЦУК and every link into a section, over whatever screen is on.
// The app's own settings are not here: they are a screen, behind the header gear.
import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import { globalTr } from '../boot/i18n';
import { confirmAction } from '../lib/confirm';
import { settingsSection, type SettingsDialogScope } from '../lib/settings';
import { trackModalScreen } from '../lib/telemetry';
import { useOrchestrator } from './orchestrator';

export interface SettingsTarget {
  scope: SettingsDialogScope;
  /** The project's or the workspace's id. Not the selection: opening leaves that as it is. */
  id: string;
  section: string;
}

/** What the open panel tells about itself: edits that would be lost, a write that is running. */
export interface SettingsPanelState {
  dirty: () => boolean;
  busy: () => boolean;
}

export const useSettingsDialog = defineStore('settings-dialog', () => {
  const orch = useOrchestrator();
  const target = shallowRef<SettingsTarget>();
  // One per opening: the host keys the panel by it, so a modal reopened while the last one is
  // still fading out starts from saved values, not from the edits just discarded.
  const seq = ref(0);
  const panel = shallowRef<SettingsPanelState>();
  const busy = computed(() => panel.value?.busy() ?? false);

  let leaveScreen: (() => void) | undefined;
  function show(next: SettingsTarget | undefined): void {
    leaveScreen?.();
    leaveScreen = next && trackModalScreen('settings', next.section);
    if (next && !target.value) seq.value++;
    target.value = next;
  }

  /** Opens on the first section unless one is named. Other settings already open are closed first. */
  async function open(next: Omit<SettingsTarget, 'section'> & { section?: string }): Promise<void> {
    const now = target.value;
    if (now && (now.scope !== next.scope || now.id !== next.id) && !(await close())) return;
    const section = settingsSection(next.scope, next.section).key;
    if (target.value?.section !== section) show({ scope: next.scope, id: next.id, section });
  }

  /** The settings of what is selected at the top; `false` when nothing of that kind is. */
  async function openSelected(scope: SettingsDialogScope, section?: string): Promise<boolean> {
    const id = scope === 'project' ? orch.selectedProjectId : orch.selectedWorkspaceId;
    if (!id) return false;
    await open({ scope, id, ...(section ? { section } : {}) });
    return true;
  }

  function goTo(section: string): void {
    if (target.value) void open({ ...target.value, section });
  }

  /** Asks about unsaved edits first; `false` when the modal stays. */
  async function close(): Promise<boolean> {
    if (!target.value) return true;
    if (busy.value) return false;
    if (panel.value?.dirty()) {
      const t = globalTr.t.bind(globalTr);
      const ok = await confirmAction({
        title: t('confirmations.discardEdits.title'),
        message: t('confirmations.discardEdits.message'),
        confirmLabel: t('confirmations.label.discard'),
      });
      if (!ok) return false;
    }
    drop();
    return true;
  }

  /** Closes without asking: what it configured no longer exists. */
  function drop(): void {
    show(undefined);
  }

  /** Called by the panel in its setup; forgotten when it unmounts. */
  function usePanel(state: SettingsPanelState): void {
    panel.value = state;
    onScopeDispose(() => {
      if (panel.value === state) panel.value = undefined;
    });
  }

  return { target, seq, busy, open, openSelected, goTo, close, drop, usePanel };
});
