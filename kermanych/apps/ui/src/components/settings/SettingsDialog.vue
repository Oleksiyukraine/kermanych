<template>
  <KModal
    :model-value="!!dialog.target"
    :title="title"
    width="min(1040px, 92vw)"
    flush
    no-route-dismiss
    :persistent="dialog.busy"
    @update:model-value="(open: boolean) => { if (!open) void dialog.close(); }"
  >
    <template #head-meta>
      <KIconButton :title="t('settings.dialog.close')" :disabled="dialog.busy" @click="dialog.close()">✕</KIconButton>
    </template>
    <!-- Keyed by the opening, so each starts from its own data and drafts. -->
    <ProjectSettings v-if="shown?.scope === 'project'" :key="dialog.seq" :project-id="shown.id" :section="shown.section" />
    <WorkspaceSettings v-else-if="shown" :key="dialog.seq" :workspace-id="shown.id" :section="shown.section" />
  </KModal>
</template>

<script setup lang="ts">
// Hosts stores/settings-dialog.ts: a project's or a workspace's settings over the current screen
// (docs/specs/2026-12-27-settings-scopes-modal.md).
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useSettingsDialog, type SettingsTarget } from 'stores/settings-dialog';
import KModal from 'components/kit/KModal.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import ProjectSettings from './ProjectSettings.vue';
import WorkspaceSettings from './WorkspaceSettings.vue';

const dialog = useSettingsDialog();
const store = useOrchestrator();
const projects = useProjects();
const { t } = useI18n();

// Kept through the closing transition, which would otherwise play over an empty box.
const shown = shallowRef<SettingsTarget>();
const shownName = ref('');
const title = computed(() => (shown.value ? t(`settings.dialog.${shown.value.scope}`, { name: shownName.value }) : ''));

// `undefined` once neither the cloud list nor this machine holds the row.
function nameOf(target: SettingsTarget): string | undefined {
  if (target.scope === 'workspace') return projects.workspaceById.get(target.id)?.name;
  return projects.byId.get(target.id)?.name ?? store.projects.find((p) => p.id === target.id)?.name;
}
const name = computed(() => dialog.target && nameOf(dialog.target));

watch(
  [() => dialog.target, name],
  ([target, now], [before, was]) => {
    if (!target) return;
    shown.value = target;
    if (now !== undefined) shownName.value = now;
    // Deleted by a teammate while open: nothing is left to configure. A delete made here answers
    // for itself first (a refusal has to be read), so not while it runs.
    else if (was !== undefined && before?.id === target.id && !dialog.busy) dialog.drop();
  },
  { immediate: true },
);

// Going to another SCREEN closes it, through the same question about unsaved edits as Esc and ✕.
// Not a change of the address alone: the screen under it rewrites its own query or section when the
// selection changes («Тестування» picks the new project's scenario, Менеджмент leaves a section the
// role may not see), and ЦУК selects a project right before it opens that project's settings.
// `matched[1]` is the screen's record under MainLayout, whatever its section.
const route = useRoute();
watch(
  () => route.matched[1],
  () => {
    if (dialog.target) void dialog.close();
  },
);

onBeforeUnmount(() => dialog.drop());
</script>
