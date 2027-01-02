// apps/ui/src/stores/passwords.ts
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type {
  PasswordHolder,
  PasswordView,
  WorkspacePassword,
  WorkspacePasswordAccess,
  WorkspacePasswordContents,
  WorkspacePasswordSecret,
  WorkspacePasswordSecretPatch,
} from '@kermanych/cloud';
import {
  clearPasswordFile as cloudClearFile,
  createWorkspacePassword as cloudCreate,
  decidePasswordAccess as cloudDecide,
  deleteWorkspacePassword as cloudDelete,
  listPasswordAccess as cloudListAccess,
  listPasswordHolders as cloudListHolders,
  listPasswordViews as cloudListViews,
  listWorkspacePasswords as cloudList,
  openPasswordFile as cloudOpenFile,
  openPasswordSecret as cloudOpenSecret,
  patchPasswordSecret as cloudPatchSecret,
  patchWorkspacePassword as cloudRename,
  requestPasswordAccess as cloudRequest,
  revokePasswordAccess as cloudRevoke,
  setPasswordFile as cloudSetFile,
  sharePassword as cloudShare,
} from '@kermanych/cloud';
import { useAuth } from './auth';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';

// The workspace password vault ("Storage"). Keyed by WORKSPACE, like the risk register: it
// is a screen you open for one group, and the group's membership plus each member's role is
// what decides who may read a secret.
//
// Three caches, because the vault's list is three reads with different audiences:
//   * `byWorkspace` — the TITLES, which every member sees;
//   * `accessByWorkspace` — the request ledger the caller may see (own rows for a developer,
//     all rows for a manager/owner), the input for the Request/Approve/Decline buttons;
//   * `holdersByWorkspace` — WHO may read each password (owner, managers, approved grants),
//     which every member sees as the table's access column; people only, never contents.
//
// SECRETS are never cached: `reveal` asks the database every time, because the database records
// each opening in the password's view log, and a copy served from here would be an opening
// nobody sees. The screen holds the contents only while its dialog is open.
//
// Deliberately no Realtime channel (the three tables are not in the supabase_realtime
// publication): the vault is edited a handful of times, by people looking at it. The screen
// refetches on open, exactly like the register.
export const usePasswords = defineStore('passwords', () => {
  const auth = useAuth();

  const byWorkspace = ref<Record<string, WorkspacePassword[]>>({});
  const accessByWorkspace = ref<Record<string, WorkspacePasswordAccess[]>>({});
  const holdersByWorkspace = ref<Record<string, PasswordHolder[]>>({});
  const loading = ref(false);
  // Inline on the screen, never a toast: an unreachable Supabase must not greet someone who
  // opened the vault only to read it (same call as the register).
  const loadError = ref<string | null>(null);

  // What one account read is not the next one's (docs/specs/2027-01-02-isolate-account-data-on-switch.md).
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      byWorkspace.value = {};
      accessByWorkspace.value = {};
      holdersByWorkspace.value = {};
      loading.value = false;
      loadError.value = null;
    },
    { flush: 'sync' },
  );

  // For work that awaits: taken when it starts, false once the account that started it is gone.
  function forAccount(): () => boolean {
    const mine = account;
    return () => mine === account;
  }

  // Replace-or-append keyed by id, then re-sorted by title so a rename does not jump the row.
  function upsertPassword(workspaceId: string, password: WorkspacePassword): void {
    const rows = (byWorkspace.value[workspaceId] ?? []).filter((p) => p.id !== password.id);
    rows.push(password);
    rows.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    byWorkspace.value = { ...byWorkspace.value, [workspaceId]: rows };
  }

  function upsertAccess(workspaceId: string, row: WorkspacePasswordAccess): void {
    const rows = (accessByWorkspace.value[workspaceId] ?? []).filter((a) => a.id !== row.id);
    rows.unshift(row);
    accessByWorkspace.value = { ...accessByWorkspace.value, [workspaceId]: rows };
  }

  // Only the newest load owns `loading`/`loadError`: a slow reply for the workspace the
  // operator just left still lands in its own cache slot, but must neither clear the spinner
  // nor paint its error over the workspace now on screen.
  let loadSeq = 0;

  async function load(workspaceId: string): Promise<void> {
    const seq = ++loadSeq;
    await auth.ready;
    if (seq !== loadSeq || !workspaceId) return;
    // A preview signs in against a cloudless api (lib/preview.ts): there is no Supabase
    // project behind it, so there is no vault to read — an empty one, so the screen reaches
    // its empty state instead of waiting on a load that never comes.
    if (IS_PREVIEW || !auth.user) {
      if (!byWorkspace.value[workspaceId]) byWorkspace.value = { ...byWorkspace.value, [workspaceId]: [] };
      return;
    }
    const current = forAccount();
    loading.value = true;
    loadError.value = null;
    try {
      const [passwords, access, holders] = await Promise.all([
        cloudList(auth.client, workspaceId),
        cloudListAccess(auth.client, workspaceId),
        cloudListHolders(auth.client, workspaceId),
      ]);
      if (!current()) return;
      byWorkspace.value = { ...byWorkspace.value, [workspaceId]: passwords };
      accessByWorkspace.value = { ...accessByWorkspace.value, [workspaceId]: access };
      holdersByWorkspace.value = { ...holdersByWorkspace.value, [workspaceId]: holders };
    } catch (e) {
      if (seq === loadSeq && current()) loadError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (seq === loadSeq && current()) loading.value = false;
    }
  }

  // Re-read who holds what after a write that changes it (a new password, a decision). Not
  // worth a toast or the inline load error when it fails: the column simply keeps its last
  // answer until the next open.
  async function refreshHolders(workspaceId: string): Promise<void> {
    const current = forAccount();
    try {
      const holders = await cloudListHolders(auth.client, workspaceId);
      if (current()) holdersByWorkspace.value = { ...holdersByWorkspace.value, [workspaceId]: holders };
    } catch {
      /* stale column until the next load */
    }
  }

  // Writes THROW so the editor can keep its form open and say WHY. Manager/owner only by RLS;
  // a developer's insert is refused on the title row before anything else runs.
  async function create(
    workspaceId: string,
    input: { title: string } & WorkspacePasswordContents,
    file?: File | null,
  ): Promise<WorkspacePassword> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const password = await cloudCreate(auth.client, { workspaceId, ...input }, file);
    if (!current()) return password;
    upsertPassword(workspaceId, password);
    void refreshHolders(workspaceId);
    return password;
  }

  async function rename(workspaceId: string, id: string, title: string): Promise<WorkspacePassword> {
    const current = forAccount();
    const updated = await cloudRename(auth.client, id, { title });
    if (current()) upsertPassword(workspaceId, updated);
    return updated;
  }

  async function saveSecret(passwordId: string, patch: WorkspacePasswordSecretPatch): Promise<void> {
    await cloudPatchSecret(auth.client, passwordId, patch);
  }

  async function attachFile(passwordId: string, file: File, previousPath?: string): Promise<void> {
    await cloudSetFile(auth.client, passwordId, file, previousPath);
  }

  async function removeFile(passwordId: string, filePath: string): Promise<void> {
    await cloudClearFile(auth.client, passwordId, filePath);
  }

  // Reveal one secret, which the database records as an opening. A `null` is not an error — it
  // is the database saying "not permitted". Real failures (offline) throw.
  async function reveal(passwordId: string): Promise<WorkspacePasswordSecret | null> {
    return cloudOpenSecret(auth.client, passwordId);
  }

  // A link to the password's file; asking for it is recorded too.
  async function fileUrl(passwordId: string): Promise<string | null> {
    return cloudOpenFile(auth.client, passwordId);
  }

  // Who opened the secret or the file, newest first. Empty for anyone but the workspace owner
  // and managers.
  async function views(passwordId: string): Promise<PasswordView[]> {
    return cloudListViews(auth.client, passwordId);
  }

  // Removes a password for good — secret, view log and every access row cascade in Postgres, the
  // file object is removed by the cloud helper. THROWS like create: the commonest failure here is
  // one the operator can act on ("delete is manager-only").
  async function remove(workspaceId: string, id: string): Promise<void> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    await cloudDelete(auth.client, id);
    if (!current()) return;
    byWorkspace.value = {
      ...byWorkspace.value,
      [workspaceId]: (byWorkspace.value[workspaceId] ?? []).filter((p) => p.id !== id),
    };
    accessByWorkspace.value = {
      ...accessByWorkspace.value,
      [workspaceId]: (accessByWorkspace.value[workspaceId] ?? []).filter((a) => a.passwordId !== id),
    };
    holdersByWorkspace.value = {
      ...holdersByWorkspace.value,
      [workspaceId]: (holdersByWorkspace.value[workspaceId] ?? []).filter((h) => h.passwordId !== id),
    };
  }

  // A developer asks to see one secret. THROWS so the button can report a refusal. Merges the
  // returned row so the button flips to "requested" without a refetch.
  async function requestAccess(workspaceId: string, passwordId: string): Promise<WorkspacePasswordAccess> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const row = await cloudRequest(auth.client, passwordId);
    if (current()) upsertAccess(workspaceId, row);
    return row;
  }

  // A manager/owner approves or declines. Merges the decided row in place; an approval adds a
  // holder, and a decline may take one away (a re-request resets an approved grant), so the
  // access column is re-read either way.
  async function decideAccess(
    workspaceId: string,
    requestId: string,
    approve: boolean,
  ): Promise<WorkspacePasswordAccess> {
    const current = forAccount();
    const row = await cloudDecide(auth.client, requestId, approve);
    if (!current()) return row;
    upsertAccess(workspaceId, row);
    void refreshHolders(workspaceId);
    return row;
  }

  // The password's owner (its filer, the workspace owner or a manager) hands it to one or more
  // members without a request, all or nothing. Merges the approved rows — which also clears
  // those members' pending asks from the requests panel, the rpc having turned them into these
  // grants — and re-reads the access column, which gains the recipients. THROWS so the dialog
  // can say why.
  async function share(
    workspaceId: string,
    passwordId: string,
    userIds: readonly string[],
  ): Promise<WorkspacePasswordAccess[]> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const rows = await cloudShare(auth.client, passwordId, userIds);
    if (!current()) return rows;
    for (const row of rows) upsertAccess(workspaceId, row);
    await refreshHolders(workspaceId);
    return rows;
  }

  // The same owner takes one member's grant back. The ledger row is gone in Postgres, so it
  // goes here too, and the member leaves the access column at once — before the re-read, which
  // may fail quietly. A refusal re-reads the column as well: the commonest one is a grant that
  // is already gone, and the stale row would otherwise keep offering it. THROWS so the dialog
  // can say why.
  async function revoke(workspaceId: string, passwordId: string, userId: string): Promise<void> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    try {
      await cloudRevoke(auth.client, passwordId, userId);
    } catch (e) {
      if (current()) void refreshHolders(workspaceId);
      throw e;
    }
    if (!current()) return;
    accessByWorkspace.value = {
      ...accessByWorkspace.value,
      [workspaceId]: (accessByWorkspace.value[workspaceId] ?? []).filter(
        (a) => !(a.passwordId === passwordId && a.requesterId === userId),
      ),
    };
    holdersByWorkspace.value = {
      ...holdersByWorkspace.value,
      [workspaceId]: (holdersByWorkspace.value[workspaceId] ?? []).filter(
        (h) => !(h.passwordId === passwordId && h.userId === userId && h.via === 'grant'),
      ),
    };
    await refreshHolders(workspaceId);
  }

  return {
    byWorkspace,
    accessByWorkspace,
    holdersByWorkspace,
    loading,
    loadError,
    load,
    create,
    rename,
    saveSecret,
    attachFile,
    removeFile,
    reveal,
    fileUrl,
    views,
    remove,
    requestAccess,
    decideAccess,
    share,
    revoke,
  };
});
