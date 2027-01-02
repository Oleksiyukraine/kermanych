// apps/ui/src/stores/risks.ts
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type {
  WorkspaceRisk,
  WorkspaceRiskEvent,
  WorkspaceRiskInsert,
  WorkspaceRiskPatch,
} from '@kermanych/cloud';
import {
  createWorkspaceRisk as cloudCreateRisk,
  deleteWorkspaceRisk as cloudDeleteRisk,
  listWorkspaceRisks as cloudListRisks,
  listRiskEvents as cloudListRiskEvents,
  patchWorkspaceRisk as cloudPatchRisk,
} from '@kermanych/cloud';
import { useAuth } from './auth';
import { useOrchestrator } from './orchestrator';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';

// The workspace risk register. Keyed by WORKSPACE rather than held as one flat list: the
// register is a screen you open for one workspace, and a shared list would flash the
// previous workspace's rows for the length of a fetch every time the sidebar selection
// changes.
//
// The register lives a level above the project because membership — and therefore who may
// read a risk at all — is a workspace fact (`is_workspace_member`). A per-project register
// was scoped more narrowly than its own access rule: the same people could always read it,
// yet the same «ключова людина піде» row had to be filed again under every project.
//
// Deliberately no Realtime channel (`workspace_risks` is not in the supabase_realtime
// publication): a register is edited a handful of times a week by people who are looking at
// it, so a live socket would cost a connection to deliver almost nothing. The screen
// refetches on open.
export const useRisks = defineStore('risks', () => {
  const auth = useAuth();
  const local = useOrchestrator();

  const byWorkspace = ref<Record<string, WorkspaceRisk[]>>({});
  // One risk's audit trail, fetched when its history is opened. Dozens of risks each carry a
  // history nobody is reading until they ask for it.
  const eventsByRisk = ref<Record<string, WorkspaceRiskEvent[]>>({});
  const loading = ref(false);
  // Inline on the screen, never a toast: an unreachable Supabase must not greet someone who
  // opened the register only to read it (same call as stores/board.ts).
  const loadError = ref<string | null>(null);

  // What one account read is not the next one's (docs/specs/2027-01-02-isolate-account-data-on-switch.md):
  // a developer may not open the register a manager just had on screen.
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      byWorkspace.value = {};
      eventsByRisk.value = {};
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

  function fail(e: unknown): void {
    local.notify(e instanceof Error ? e.message : String(e), 'error');
  }

  // Replace-or-append keyed by id, then re-sorted the way the cloud returns a fresh page, so
  // an edited row does not jump to the end of the table it was edited in.
  function upsert(workspaceId: string, risk: WorkspaceRisk): void {
    const rows = (byWorkspace.value[workspaceId] ?? []).filter((r) => r.id !== risk.id);
    rows.push(risk);
    rows.sort((a, b) => b.exposure - a.exposure || a.code.localeCompare(b.code));
    byWorkspace.value = { ...byWorkspace.value, [workspaceId]: rows };
  }

  async function load(workspaceId: string): Promise<void> {
    await auth.ready;
    if (!workspaceId) return;
    // A preview signs in against a cloudless api (lib/preview.ts): there is no Supabase
    // project behind it, so there is no register to read — an empty one, settled, so the
    // screen shows its empty state instead of a skeleton that never resolves.
    if (IS_PREVIEW || !auth.user) {
      if (!byWorkspace.value[workspaceId]) byWorkspace.value = { ...byWorkspace.value, [workspaceId]: [] };
      return;
    }
    const current = forAccount();
    loading.value = true;
    loadError.value = null;
    try {
      const risks = await cloudListRisks(auth.client, workspaceId);
      if (current()) byWorkspace.value = { ...byWorkspace.value, [workspaceId]: risks };
    } catch (e) {
      if (current()) loadError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (current()) loading.value = false;
    }
  }

  // Writes THROW; reads report inline. Two callers now write to this register — the editor
  // on the screen and the management assistant's action executor
  // (stores/management-chat.ts) — and they answer a failure differently: the editor stays
  // open with a toast, the chat prints the reason into the transcript as the line that says
  // the risk was NOT filed. A store that swallowed the error into a toast would leave the
  // chat with nothing to say but «не вдалося», which is the message an operator cannot act on.
  //
  // No optimistic row: `code` is minted by the trigger under a per-workspace advisory lock,
  // so the register's own identifier only exists once Postgres has answered. Showing R-???
  // for a moment would be showing a number that is about to change.
  async function create(
    workspaceId: string,
    input: Omit<WorkspaceRiskInsert, 'workspaceId'>,
  ): Promise<WorkspaceRisk> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const created = await cloudCreateRisk(auth.client, { workspaceId, ...input });
    if (current()) upsert(workspaceId, created);
    return created;
  }

  // Optimistic writes are pointless here and would be wrong: `exposure`, `residualExposure`,
  // `emv` and `closedAt` are generated by Postgres, so a locally patched row would show the
  // OLD severity beside the new scores until the response landed. The editor stays busy
  // instead, and the row arrives complete.
  async function save(
    workspaceId: string,
    id: string,
    patch: WorkspaceRiskPatch,
  ): Promise<WorkspaceRisk> {
    const current = forAccount();
    const saved = await cloudPatchRisk(auth.client, id, patch);
    if (!current()) return saved;
    upsert(workspaceId, saved);
    // The history changed with the row, so a cached copy would be a lie the next time the
    // «Історія» tab opens. Drop it rather than guess what the trigger recorded.
    const next = { ...eventsByRisk.value };
    delete next[id];
    eventsByRisk.value = next;
    return saved;
  }

  // The review cadence, recorded. This is the one audit column a client may write, and only
  // to «now»: the trigger files it as a `reviewed` event, which is what turns «we review
  // weekly» into something a phase gate can check.
  //
  // The one write that reports its own failure, because it is the one write with no form and
  // no transcript behind it: a row's «переглянуто» button takes no input, so there is nothing
  // for a caller to keep open and nothing better to say than the toast.
  async function markReviewed(workspaceId: string, id: string): Promise<WorkspaceRisk | undefined> {
    try {
      return await save(workspaceId, id, { lastReviewedAt: new Date().toISOString() });
    } catch (e) {
      fail(e);
      return undefined;
    }
  }

  // Removes a risk from the register for good. THROWS like create and save, and for the same
  // reason: both callers — the screen's delete button and the chat's action executor — have
  // something specific to say about a failure, and the commonest failure here is one an
  // operator can act on («delete is owner-only»), which a swallowed toast would reduce to
  // «не вдалося».
  //
  // Not optimistic, unlike board.ts's deleteTask. There the rollback is honest: a task that
  // fails to delete comes back exactly as it was. Here the row would have to be re-inserted
  // into a list ordered by exposure, and — more to the point — a register that flickers a
  // risk out of existence and then back in is a register nobody trusts. The row leaves once
  // Postgres has agreed it left.
  //
  // The event cache goes with it. Those rows are already gone in the database (the risk_id
  // foreign key cascades), so a cached history for a deleted risk is not stale, it is a
  // record of something that no longer exists.
  async function remove(workspaceId: string, id: string): Promise<void> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    await cloudDeleteRisk(auth.client, id);
    if (!current()) return;
    byWorkspace.value = {
      ...byWorkspace.value,
      [workspaceId]: (byWorkspace.value[workspaceId] ?? []).filter((r) => r.id !== id),
    };
    const next = { ...eventsByRisk.value };
    delete next[id];
    eventsByRisk.value = next;
  }

  async function loadEvents(riskId: string): Promise<void> {
    if (IS_PREVIEW || !auth.user || eventsByRisk.value[riskId]) return;
    const current = forAccount();
    try {
      const events = await cloudListRiskEvents(auth.client, riskId);
      if (current()) eventsByRisk.value = { ...eventsByRisk.value, [riskId]: events };
    } catch (e) {
      if (current()) fail(e);
    }
  }

  return { byWorkspace, eventsByRisk, loading, loadError, load, create, save, remove, markReviewed, loadEvents };
});
