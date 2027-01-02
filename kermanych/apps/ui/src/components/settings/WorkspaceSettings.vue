<template>
  <SettingsFrame
    embedded
    scope="workspace"
    :section="section"
    :hints="[t('settings.rail.workspaceScope')]"
    :badges="{ 'workspace-members': members.length || undefined }"
    stateful
    :dirty="dirtyCount"
    :saving="saving"
    :error="paneError"
    @update:section="dialog.goTo"
    @save="save"
    @discard="discard"
  >
    <!-- ── WORKSPACE · ОСНОВНЕ ──────────────────────────────────────────── -->
    <div v-if="section === 'workspace-basics'" class="set__form">
      <KField
        v-model="wsDraft.name"
        :label="t('settings.workspace.name')"
        placeholder="AAA"
        :disabled="!isOwnerOfWorkspace"
      />
      <KColorPicker
        v-model="wsDraft.color"
        :label="t('settings.workspace.color')"
        :class="{ 'set__locked': !isOwnerOfWorkspace }"
      />
      <KEmojiPicker
        v-model="wsDraft.icon"
        :label="t('settings.workspace.icon')"
        :class="{ 'set__locked': !isOwnerOfWorkspace }"
      />
      <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.workspace.ownerOnly') }}</p>
    </div>

    <!-- ── WORKSPACE · УЧАСНИКИ ─────────────────────────────────────────── -->
    <div v-else-if="section === 'workspace-members'" class="set__form set__form--wide">
      <!-- Invite and remove take effect IMMEDIATELY — they are server calls with
           their own confirmation, not a draft. Only name and colour queue up in
           the save bar, which is why this section shows no dirty state of its
           own. -->
      <div v-if="isOwnerOfWorkspace" class="set__row">
        <KField
          v-model="memberEmail"
          class="set__grow"
          :label="t('settings.members.inviteLabel')"
          placeholder="colleague@example.com"
          type="email"
        />
        <KBtn
          variant="primary"
          :disabled="memberEmail.trim() === '' || memberBusy"
          @click="invite"
        >{{ memberBusy ? t('settings.members.inviting') : t('settings.members.invite') }}</KBtn>
      </div>

      <div class="set__table">
        <div v-if="membersLoading" class="set__empty">{{ t('settings.members.loading') }}</div>
        <div v-for="m in members" :key="m.userId" class="set__member">
          <img
            v-if="m.profile?.avatarUrl"
            class="set__avatar"
            :src="m.profile.avatarUrl"
            :alt="m.profile.githubUsername ?? ''"
          />
          <span v-else class="set__avatar set__avatar--blank mono">?</span>
          <span class="set__member-name mono">
            @{{ m.profile?.githubUsername ?? m.profile?.displayName ?? m.userId.slice(0, 8) }}
          </span>
          <KTag v-if="isOwnerSeat(m.userId)">{{ t('settings.roles.owner') }}</KTag>
          <KSelect
            v-else-if="isOwnerOfWorkspace"
            class="set__role"
            :model-value="roleControl(m).value"
            :options="ROLE_OPTIONS"
            :loading="roleControl(m).pending"
            :disabled="removeAction.busyFor(m.userId)"
            @update:model-value="(role: string) => roleControl(m).set(role)"
          />
          <KTag v-else>{{ ROLE_LABELS[m.role] }}</KTag>
          <KIconButton
            v-if="isOwnerOfWorkspace && !isOwnerSeat(m.userId)"
            :title="t('settings.members.remove')"
            :loading="removeAction.busyFor(m.userId)"
            :disabled="roleControl(m).pending"
            @click="askRemoveMember(m)"
          >✕</KIconButton>
        </div>
        <div v-if="!membersLoading && !members.length" class="set__empty">
          {{ t('settings.members.empty') }}
        </div>
      </div>

      <p class="set__note">{{ t('settings.members.note') }}</p>
      <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.members.ownerOnly') }}</p>
    </div>

    <!-- ── WORKSPACE · НЕБЕЗПЕЧНА ЗОНА ──────────────────────────────────── -->
    <div v-else-if="section === 'workspace-danger'" class="set__form">
      <div v-if="!isOwnerOfWorkspace" class="set__danger">
        <span class="set__danger-text">
          <span class="set__danger-title">{{ t('settings.danger.leaveTitle') }}</span>
          <span class="set__note">{{ t('settings.danger.leaveNote') }}</span>
        </span>
        <KBtn variant="ghost" class="set__danger-btn" :loading="leaving" @click="askLeave">
          {{ t('settings.danger.leave') }}
        </KBtn>
      </div>
      <div class="set__danger">
        <span class="set__danger-text">
          <span class="set__danger-title">{{ t('settings.danger.workspaceTitle') }}</span>
          <span class="set__note">{{ t('settings.danger.workspaceNote') }}</span>
        </span>
        <KBtn
          variant="ghost"
          class="set__danger-btn"
          :disabled="!isOwnerOfWorkspace || workspaceHasProjects"
          @click="deleteWorkspaceOpen = true"
        >{{ t('settings.danger.delete') }}</KBtn>
      </div>
      <!-- Why this is VISIBLE text and not the button's tooltip: a disabled
           <button> dispatches no mouseenter and takes no focus, so v-tip on it
           never shows — the reason has to live where it can be read. -->
      <p v-if="isOwnerOfWorkspace && workspaceHasProjects" class="set__note">{{ t('settings.danger.workspaceHasProjects') }}</p>
      <p v-if="!isOwnerOfWorkspace" class="set__note">{{ t('settings.danger.workspaceOwnerOnly') }}</p>
    </div>

    <!-- A short cloud write: the confirmation stays open and cannot be dismissed while it runs,
         and closes only on success — a failure is shown inside, beside the button that caused it. -->
    <KModal
      v-model="deleteWorkspaceOpen"
      :title="t('settings.deleteWorkspace.title', { name: workspaceName })"
      :persistent="deletingWorkspace"
    >
      <div class="set__modal">
        <p class="set__error" role="alert">{{ t('settings.deleteWorkspace.warn', { name: workspaceName }) }}</p>
        <p v-if="deleteError" class="set__error" role="alert">{{ deleteError }}</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" :disabled="deletingWorkspace" @click="deleteWorkspaceOpen = false">{{ t('settings.modal.cancel') }}</KBtn>
        <KBtn variant="primary" :loading="deletingWorkspace" @click="confirmDeleteWorkspace">
          {{ t('settings.danger.delete') }}
        </KBtn>
      </template>
    </KModal>
  </SettingsFrame>
</template>

<script setup lang="ts">
// A workspace's settings, the inside of the modal its sidebar menu opens
// (docs/specs/2026-12-27-settings-scopes-modal.md): the group's name, colour and icon, and its
// TEAM. Owner-only, because one invitation opens every project in the group.
//
// `workspaceId` is the workspace the modal was opened for, not the selected one, and never
// changes under this component: SettingsDialog keys it by the opening.
import { computed, effectScope, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AssignableRole, WorkspaceMember, WorkspaceRole } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useSettingsDialog } from 'stores/settings-dialog';
import { memberErrorText, NO_ROWS } from '../../lib/cloud-errors';
import { confirmAction } from '../../lib/confirm';
import { changedFields } from '../../lib/settings';
import { errorText, useAsyncAction, useKeyedAction } from '../../composables/useAsyncAction';
import { useOptimisticValue } from '../../composables/useOptimisticValue';
import KField from 'components/kit/KField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KColorPicker from 'components/kit/KColorPicker.vue';
import KEmojiPicker from 'components/kit/KEmojiPicker.vue';
import KBtn from 'components/kit/KBtn.vue';
import KIconButton from 'components/kit/KIconButton.vue';
import KModal from 'components/kit/KModal.vue';
import KTag from 'components/kit/KTag.vue';
import SettingsFrame from './SettingsFrame.vue';

const props = defineProps<{ workspaceId: string; section: string }>();

const store = useOrchestrator();
const projects = useProjects();
const dialog = useSettingsDialog();
const { t } = useI18n();

const paneError = ref<string | null>(null);
watch(
  () => props.section,
  () => (paneError.value = null),
);

const workspace = computed(() => projects.workspaceById.get(props.workspaceId));
const workspaceName = computed(() => workspace.value?.name ?? '');

// Every affordance in the workspace scope is decided by `workspaces.owner_id`,
// never by `workspace_members.role`: no policy and no security-definer function
// consults that column, and the workspaces migration copied across whatever
// project_members SAID — so a backfilled row can claim a role the database will
// not honour.
const isOwnerOfWorkspace = computed(() => projects.isWorkspaceOwner(props.workspaceId));

function isOwnerSeat(userId: string): boolean {
  return workspace.value?.ownerId === userId;
}

// Role labels for the roster, and the two roles the owner may hand out. 'owner' is
// the creator's seat — shown but never offered, since transfer is out of scope.
const ROLE_LABELS = computed<Record<WorkspaceRole, string>>(() => ({
  owner: t('settings.roles.owner'),
  manager: t('settings.roles.manager'),
  developer: t('settings.roles.developer'),
}));
const ROLE_OPTIONS = computed<KSelectOption[]>(() => [
  { value: 'developer', label: t('settings.roles.developer') },
  { value: 'manager', label: t('settings.roles.manager') },
]);

// The FK from projects.workspace_id is `on delete restrict`, so a group still
// holding projects cannot go. Read off the same array useProjects.removeWorkspace
// pre-checks, so the button and the store agree about when a delete is possible.
const workspaceHasProjects = computed(() => projects.projects.some((p) => p.workspaceId === props.workspaceId));

// ── DRAFT ───────────────────────────────────────────────────────────────────
const wsDraft = ref({ name: '', color: '', icon: '' });
const wsBase = ref({ name: '', color: '', icon: '' });
const dirtyCount = computed(() => changedFields(wsDraft.value, wsBase.value).length);

// Re-seeded when the row changes under the form, never over unsaved edits.
watch(
  workspace,
  (ws) => {
    if (dirtyCount.value > 0) return;
    wsBase.value = { name: ws?.name ?? '', color: ws?.color ?? '', icon: ws?.icon ?? '' };
    wsDraft.value = { ...wsBase.value };
  },
  { immediate: true },
);

function discard(): void {
  paneError.value = null;
  wsDraft.value = { ...wsBase.value };
}

// One guard for the button and ⌘S: a second press while the write runs does nothing.
const { run: save, busy: saving } = useAsyncAction(
  async () => {
    if (dirtyCount.value === 0) return;
    paneError.value = null;
    const name = wsDraft.value.name.trim();
    if (!name) {
      paneError.value = t('settings.workspace.nameRequired');
      return;
    }
    // patchWorkspace replaces the row in the store list and rewrites the tree
    // cache, so the sidebar picks the new name, colour and emoji up on its own.
    const { color, icon } = wsDraft.value;
    await projects.patchWorkspace(props.workspaceId, { name, color, icon });
    wsBase.value = { name, color, icon };
    wsDraft.value = { ...wsBase.value };
    store.notify(t('settings.save.saved'));
  },
  {
    onError: (e) => {
      // workspaces_update_owner refuses a non-owner by matching zero rows, which
      // surfaces as NO_ROWS rather than as anything mentioning RLS. Reachable
      // despite the locked fields: ownership can change under an open pane.
      const raw = errorText(e);
      paneError.value = NO_ROWS.test(raw) ? t('settings.workspace.saveRefused') : raw;
    },
  },
);

// ── TEAM ────────────────────────────────────────────────────────────────────
// Keyed by WORKSPACE id and missing entirely before the first read — the `?? []`
// is load-bearing (noUncheckedIndexedAccess is on).
const members = computed<WorkspaceMember[]>(() => projects.members[props.workspaceId] ?? []);
const membersLoading = ref(false);
const memberEmail = ref('');
const memberBusy = ref(false);

watch(
  () => props.section,
  async (key) => {
    if (key !== 'workspace-members') return;
    membersLoading.value = true;
    try {
      await projects.loadMembers(props.workspaceId);
    } catch (e) {
      paneError.value = t('settings.members.loadError', { error: errorText(e) });
    } finally {
      membersLoading.value = false;
    }
  },
  { immediate: true },
);

async function invite(): Promise<void> {
  const ws = workspace.value;
  const email = memberEmail.value.trim();
  if (!ws || !email) return;
  memberBusy.value = true;
  try {
    const invited = await projects.inviteMember(ws.id, email);
    memberEmail.value = '';
    // Name WHO the address resolved to: the roster lists github handles, so this
    // is the caller's confirmation that the invite landed on the person they meant.
    store.notify(t('settings.members.invited', { handle: invited.profile?.githubUsername ?? email, workspace: ws.name }));
  } catch (e) {
    store.notify(memberErrorText(e), 'error', 6000);
  } finally {
    memberBusy.value = false;
  }
}

// The ✕ asks first, naming who and where; only a «yes» starts the (spinning) removal.
async function askRemoveMember(m: WorkspaceMember): Promise<void> {
  if (removeAction.busyFor(m.userId)) return;
  const ok = await confirmAction({
    title: t('confirmations.removeMember.title'),
    message: t('confirmations.removeMember.message', {
      who: m.profile?.githubUsername ?? m.userId,
      workspace: workspaceName.value,
    }),
    confirmLabel: t('confirmations.label.remove'),
  });
  if (ok) void removeAction.run(m.userId, m);
}

// Per member: ✕ on one row neither blocks nor spins the others.
const removeAction = useKeyedAction(
  async (_userId: string, m: WorkspaceMember) => {
    const ws = workspace.value;
    if (!ws) return;
    const who = m.profile?.githubUsername ?? m.userId;
    await projects.removeMember(ws.id, m.userId);
    // A DELETE the owner-only policy refuses does NOT error — it matches zero rows,
    // while the store has already dropped the row locally. Re-read so the roster
    // cannot show a removal that never happened.
    const after = await projects.loadMembers(ws.id);
    if (after.some((x) => x.userId === m.userId)) {
      store.notify(t('settings.members.removeRefused'), 'error', 6000);
      return;
    }
    store.notify(t('settings.members.removed', { handle: who }));
  },
  { onError: (e) => store.notify(memberErrorText(e), 'error', 6000) },
);

// The role select of each member row is save-on-change: it shows the pick at once and spins
// until the rpc answers. The rpc RAISES on refusal (unlike the silent zero-rows delete), and
// the store updates the roster only on success — so a failure drops the pick and the select
// returns to the stored role. One optimistic control per member, created on first render
// inside a scope this panel owns.
const roleScope = effectScope();
type RoleControl = { value: string; pending: boolean; set: (next: string) => Promise<void> };
const roleControls = new Map<string, RoleControl>();

function roleControl(m: WorkspaceMember): RoleControl {
  let control = roleControls.get(m.userId);
  if (!control) {
    const current = () => members.value.find((x) => x.userId === m.userId);
    control = roleScope.run(() =>
      reactive(
        useOptimisticValue<string>(
          () => current()?.role ?? '',
          async (next) => {
            const member = current();
            if (!member || member.role === next) return;
            const role = next as AssignableRole;
            await projects.setMemberRole(props.workspaceId, member.userId, role);
            const who = member.profile?.githubUsername ?? member.userId;
            store.notify(t('settings.members.roleChanged', { handle: who, role: ROLE_LABELS.value[role] }));
          },
          { onError: (e) => store.notify(memberErrorText(e), 'error', 6000) },
        ),
      ),
    )!;
    roleControls.set(m.userId, control);
  }
  return control;
}

// ── DANGER ──────────────────────────────────────────────────────────────────
const deleteWorkspaceOpen = ref(false);
const deleteError = ref<string | null>(null);

const { run: confirmDeleteWorkspace, busy: deletingWorkspace } = useAsyncAction(
  async () => {
    const ws = workspace.value;
    if (!ws) return;
    deleteError.value = null;
    // removeWorkspace confirms the delete with a re-read and clears the scope when
    // it was this group's, so nothing here navigates.
    await projects.removeWorkspace(ws.id);
    deleteWorkspaceOpen.value = false;
    dialog.drop();
    store.notify(t('settings.deleteWorkspace.done', { name: ws.name }));
  },
  {
    onError: (e) => {
      const raw = errorText(e);
      // The pre-check above and `workspaceHasProjects` both read the last cloud list
      // THIS session read, so a project a teammate added since then is invisible to
      // both: the button renders enabled and the `on delete restrict` FK is what
      // says no — in English. The database is the authority; translate it.
      deleteError.value = raw.includes('violates foreign key constraint')
        ? t('settings.deleteWorkspace.hasProjects')
        : raw;
    },
  },
);

// Anyone but the owner may leave, and asks nobody: an invitation seats people without their consent.
async function askLeave(): Promise<void> {
  if (leaving.value) return;
  const ok = await confirmAction({
    title: t('confirmations.leaveWorkspace.title'),
    message: t('confirmations.leaveWorkspace.message', { workspace: workspaceName.value }),
    confirmLabel: t('confirmations.label.leaveWorkspace'),
  });
  if (ok) void leave();
}

const { run: leave, busy: leaving } = useAsyncAction(
  async () => {
    // Read first: the row is gone from the store once the exit lands.
    const name = workspaceName.value;
    await projects.leaveWorkspace(props.workspaceId);
    dialog.drop();
    store.notify(t('settings.danger.left', { name }));
  },
  { onError: (e) => store.notify(memberErrorText(e), 'error', 6000) },
);

dialog.usePanel({
  dirty: () => dirtyCount.value > 0,
  busy: () => saving.value || deletingWorkspace.value || leaving.value,
});
</script>

<style scoped lang="scss" src="./settings-form.scss"></style>
<style scoped lang="scss">
// The role picker sits where the «власник/учасник» tag used to — kept narrow so the
// member name keeps the row's stretch, not the control.
.set__role {
  flex: none;
  width: 140px;
}

.set__member-name {
  flex: 1;
  min-width: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
