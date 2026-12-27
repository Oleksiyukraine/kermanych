import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { confirmOpen } from '../src/lib/confirm';
import { useSettingsDialog } from '../src/stores/settings-dialog';

const selection = { selectedProjectId: undefined as string | undefined, selectedWorkspaceId: undefined as string | undefined };
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/lib/telemetry', () => ({ trackModalScreen: () => () => undefined }));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => selection }));

// docs/specs/2026-12-27-settings-scopes-modal.md, decisions 3 and 6.
describe('the settings modal', () => {
  const dirty = ref(false);
  const busy = ref(false);
  beforeEach(() => {
    setActivePinia(createPinia());
    confirmOpen.value = null;
    dirty.value = false;
    busy.value = false;
  });

  // Opens project `a` with a panel attached, the way ProjectSettings attaches in its setup.
  async function openA() {
    const dialog = useSettingsDialog();
    await dialog.open({ scope: 'project', id: 'a' });
    const scope = effectScope();
    scope.run(() => dialog.usePanel({ dirty: () => dirty.value, busy: () => busy.value }));
    return { dialog, scope };
  }

  it('opens on the scope’s first section, and an unknown one falls back to it', async () => {
    const { dialog } = await openA();
    expect(dialog.target).toEqual({ scope: 'project', id: 'a', section: 'project-basics' });
    await dialog.open({ scope: 'project', id: 'a', section: 'workspace-members' });
    expect(dialog.target?.section).toBe('project-basics');
  });

  it('stays, edits and all, until the operator agrees to lose them', async () => {
    const { dialog } = await openA();
    dirty.value = true;
    const refused = dialog.close();
    confirmOpen.value!.resolve(false);
    expect(await refused).toBe(false);
    expect(dialog.target?.id).toBe('a');

    const agreed = dialog.close();
    confirmOpen.value!.resolve(true);
    expect(await agreed).toBe(true);
    expect(dialog.target).toBeUndefined();
  });

  it('switches sections without asking, but asks before other settings replace unsaved edits', async () => {
    const { dialog } = await openA();
    dirty.value = true;
    dialog.goTo('project-git');
    expect(confirmOpen.value).toBeNull();
    expect(dialog.target?.section).toBe('project-git');

    const other = dialog.open({ scope: 'workspace', id: 'w' });
    confirmOpen.value!.resolve(false);
    await other;
    expect(dialog.target).toEqual({ scope: 'project', id: 'a', section: 'project-git' });
  });

  it('cannot be closed while a write runs', async () => {
    const { dialog } = await openA();
    busy.value = true;
    expect(await dialog.close()).toBe(false);
    expect(dialog.target?.id).toBe('a');
  });

  // The closing panel is still mounted for the length of the fade: a second close (a link that
  // leads away after the modal is gone) must not ask about edits nobody can see.
  it('asks nothing once it is closed, and each opening is a new one', async () => {
    const { dialog } = await openA();
    const first = dialog.seq;
    dirty.value = true;
    dialog.drop();
    expect(await dialog.close()).toBe(true);
    expect(confirmOpen.value).toBeNull();
    await dialog.open({ scope: 'project', id: 'a' });
    expect(dialog.seq).not.toBe(first);
  });

  it('opens the selected one’s settings, and says so when nothing is selected', async () => {
    const dialog = useSettingsDialog();
    selection.selectedWorkspaceId = 'w';
    expect(await dialog.openSelected('project')).toBe(false);
    expect(dialog.target).toBeUndefined();
    expect(await dialog.openSelected('workspace', 'workspace-members')).toBe(true);
    expect(dialog.target).toEqual({ scope: 'workspace', id: 'w', section: 'workspace-members' });
  });
});
