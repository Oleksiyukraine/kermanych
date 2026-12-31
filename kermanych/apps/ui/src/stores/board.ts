// apps/ui/src/stores/board.ts
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import type { Task, TaskChange, TaskChannelState, TaskCursor, TaskInsert, TaskPage, TaskPatch } from '@kermanych/cloud';
import type { QaChecklist, QaChecklistItem } from '@kermanych/core';
import {
  createTask as cloudCreateTask,
  deleteTask as cloudDeleteTask,
  forceStopTask as cloudForceStopTask,
  getTask as cloudGetTask,
  listTaskPage as cloudListTaskPage,
  listTasksByIds as cloudListTasksByIds,
  listTaskVersions as cloudListTaskVersions,
  listTaskVersionsSince as cloudListTaskVersionsSince,
  patchTask as cloudPatchTask,
  patchTaskAt as cloudPatchTaskAt,
  patchQaItems as cloudPatchQaItems,
  restoreTask as cloudRestoreTask,
  subscribeTasks as cloudSubscribeTasks,
  uploadTaskImages as cloudUploadTaskImages,
  TASK_IMAGE_BUCKET,
  TASK_PAGE_SIZE,
} from '@kermanych/cloud';
// Import from core's status module directly (not the barrel): @kermanych/core is a CJS
// workspace dep whose named exports vite/rollup only sees once its dist is commonjs-
// transformed (see quasar.config commonjsOptions.include); status.js has a direct export.
import { ACTIVE_STATUSES } from '@kermanych/core/status';
import { useAuth } from './auth';
import { useProjects } from './projects';
import { useOrchestrator } from './orchestrator';
import { installReconcile, type ReconcileOptions } from '../lib/reconcile';
import { assignmentRefusalText } from '../lib/cloud-errors';
import { deletedCards, forgetDocReferences } from '../lib/doc-references';
import { useDelayedTrue } from '../composables/useDelayedTrue';
import { IS_PREVIEW } from '../lib/preview';
import { track } from '../lib/telemetry';
import type { TaskEditorOrigin } from '../lib/task-editor';
import { globalTr } from '../boot/i18n';

// Where a task was filed from, for product analytics: the place the task form opened from, or
// the assistant that filed the card without the form.
export type TaskVia = TaskEditorOrigin | 'cuk' | 'management' | 'research';

// How many times one save starts over because somebody else's write got in first. Each retry
// needs another write within one round trip, so a card that outruns this is being written in a loop.
const SAVE_ATTEMPTS = 5;

// The shared board's TASKS, and nothing else. Cloud projects and membership live in
// stores/projects.ts; local sessions and the socket live in stores/orchestrator.ts. Writes
// are optimistic and roll back when the cloud refuses, because RLS and tasks_guard() — not
// this store — decide what is allowed.
//
// It holds a WINDOW, not the table (docs/specs/2026-12-02-board-window-and-slip-task-context.md):
// the newest TASK_PAGE_SIZE cards of the selected workspace, «Завантажити ще» adding the next
// as many, plus whatever Realtime, a write or a card opened by id brings. No workspace selected
// means nothing is read. Supabase answers at most 1000 rows to a read, so the whole table —
// every workspace's history — could never arrive anyway, and the newest cards were the ones lost.
export const useBoard = defineStore('board', () => {
  const auth = useAuth();
  const cloud = useProjects();
  const local = useOrchestrator();

  const tasks = ref<Task[]>([]);
  const loading = ref(false);
  const loadError = ref<string | null>(null);
  // A task read has answered (rows or an error) for the signed-in user. Before that an empty
  // `tasks` is «not read», not «no tasks» — the columns show a skeleton, never «—» / 0.
  const loaded = ref(false);
  // The raw channel state, 'CLOSED' until a subscription reports otherwise. Nothing may
  // read it on its own as "the board is stale" — see `offline` for why.
  const channelState = ref<TaskChannelState>('CLOSED');
  // True only while a channel is actually installed. subscribeTasks() is never called with
  // no cloud project, and a cloud read that FAILED is already spelled out by `loadError`;
  // neither is allowed to masquerade as a dead connection.
  const watching = ref(false);
  // Anything other than a live SUBSCRIBED channel means "the board may be stale" — but only
  // once it lasts. Realtime answers SUBSCRIBED a few hundred ms after the channel opens,
  // and every (re)subscribe — a board reopened, a project added, a token refreshed — passes
  // through CLOSED first. Rendering that verbatim flashed «немає звʼязку з хмарою» onto the
  // board for ~200 ms on every single open: long enough to be seen, far too short to be
  // read, and untrue — subscribe() refetches the whole board BEFORE opening the channel, so
  // nothing is stale during the handshake. So the claim waits out the grace window and
  // clears the instant the channel answers.
  const OFFLINE_GRACE_MS = 5_000;
  const offline = useDelayedTrue(
    () => watching.value && channelState.value !== 'SUBSCRIBED',
    OFFLINE_GRACE_MS,
  );

  // The scope (decisions 1–2): the selected workspace — a selected project carries its own —
  // or none, and then nothing is read, watched or reconciled.
  const projectIds = computed(() => {
    const ws = local.selectedWorkspaceId;
    return ws ? cloud.projects.filter((p) => p.workspaceId === ws).map((p) => p.id) : [];
  });
  // Every card of the scope, hidden and shadow ones included, as the last page read counted
  // it; a card arriving or leaving meanwhile moves it (apply). `undefined` until a page answers.
  const total = ref<number>();
  // The last page came back short: there is nothing older to ask for.
  const exhausted = ref(false);
  const hasMore = computed(() => loaded.value && !exhausted.value);
  // The oldest card the pages read so far ended on; «Завантажити ще» asks for what is older.
  let cursor: TaskCursor | undefined;
  // Bumped by every scope change and sign-out: a read that answers for a scope no longer
  // shown is dropped rather than mixed into the new one.
  let scopeRun = 0;
  // subscribe() was asked for and unsubscribe() has not taken it back: a scope change then
  // re-reads and rebuilds the channel by itself.
  let wanted = false;

  // Store-local, not reactive: nothing renders it, and exposing it would let a component
  // tear the channel down behind the store's back.
  let unsubscribeChannel: (() => void) | undefined;
  let stopReconcile: (() => void) | undefined;
  // Remembered so a channel rebuilt by the project-set watcher keeps the settings the
  // caller subscribed with, instead of silently reverting to the defaults.
  let reconcileOptions: ReconcileOptions = {};
  // Bumped by every subscribe(). A call that was superseded while it awaited load()
  // abandons its own build instead of racing a second channel — and a second reconcile
  // timer — into existence, which the single `unsubscribeChannel` handle could no longer
  // tear down.
  let generation = 0;

  // The report blobs the list shape leaves out (cloud TASK_LIST_COLUMNS), per card a screen
  // holds: how many holders, and the `updated_at` the held blobs were read at. The count is
  // store-local; `detailsAt` is reactive because a screen shows «not read yet» from it.
  const holds = new Map<string, number>();
  const detailsAt = ref<Record<string, number>>({});
  const detailsInFlight = new Set<string>();

  // When a row was written. `updated_at` is server-owned (tasks_guard sets now()); parsed
  // rather than compared as text because PostgREST and Realtime are two printers of one
  // timestamptz.
  function versionOf(t: Pick<Task, 'updatedAt'>): number {
    return Date.parse(t.updatedAt);
  }

  // The one rule every write goes through. A held row is never replaced by an older version
  // of itself: a reconcile read can land after a Realtime event that was newer. A LIGHT row
  // (`full` false — the list, the reconcile, Realtime, an optimistic edit) keeps the blobs the
  // store already holds, so an open card does not lose its checklist to a status push; a FULL
  // row (getTask, a write's answer) is the whole truth and records that its blobs are current.
  function merge(prev: Task | undefined, next: Task, full: boolean): Task {
    if (prev && versionOf(next) < versionOf(prev)) return prev;
    if (full) {
      detailsAt.value[next.id] = versionOf(next);
      return next;
    }
    if (!prev || (!prev.qaChecklist && !prev.docsReport)) return next;
    return {
      ...next,
      ...(next.qaChecklist === undefined && prev.qaChecklist ? { qaChecklist: prev.qaChecklist } : {}),
      ...(next.docsReport === undefined && prev.docsReport ? { docsReport: prev.docsReport } : {}),
    };
  }

  // The newest card of the scope the store holds: what a card arriving is compared against to
  // tell a new one (counted into `total`) from an old one outside the window (counted already).
  function newestInScope(scope: ReadonlySet<string>, except?: string): string | undefined {
    for (let i = tasks.value.length - 1; i >= 0; i--) {
      const t = tasks.value[i]!;
      if (t.id !== except && scope.has(t.projectId)) return t.createdAt;
    }
    return undefined;
  }

  // One array write per batch, sorted by createdAt so a Realtime insert lands in a stable
  // place instead of appending to whichever column happened to render last. Keyed by id, so
  // the optimistic row, the awaited response and the Realtime echo all collapse into one.
  // `total` follows: a card of the scope that is gone leaves it, one newer than anything held
  // joins it; an older one (a page, a card opened by id, an old card's update) was counted.
  function apply(rows: readonly Task[], gone: readonly string[] = [], full = false): void {
    const scope = new Set(projectIds.value);
    const newest = newestInScope(scope);
    const newestAt = newest === undefined ? -Infinity : Date.parse(newest);
    let delta = 0;
    const byId = new Map(tasks.value.map((t) => [t.id, t]));
    for (const id of gone) {
      const t = byId.get(id);
      if (t && scope.has(t.projectId)) delta--;
      byId.delete(id);
    }
    for (const row of rows) {
      const prev = byId.get(row.id);
      if (!prev && scope.has(row.projectId) && Date.parse(row.createdAt) > newestAt) delta++;
      // Deleted here, and back from the archive: its documents are taken again.
      if (deletedCards.delete(row.id)) forgetDocReferences();
      byId.set(row.id, merge(prev, row, full));
    }
    tasks.value = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (delta && total.value !== undefined) total.value = Math.max(0, total.value + delta);
    for (const id of holds.keys()) if (needsDetails(id)) void loadDetails(id);
  }

  function upsert(task: Task): void {
    apply([task]);
  }

  function upsertFull(task: Task): void {
    apply([task], [], true);
  }

  // A Realtime row that came without some columns (`partial`): the card is read by id instead. The
  // held values must not be put under the event's version — an event that changed them may have been
  // missed while the channel was down, and a stale text under a current `updated_at` passes both the
  // reconcile and a conditional save. Until the read lands, or when it fails, the held row keeps its
  // own version, so either one still finds out. One read per card at a time; an event that arrives
  // during it gets one more.
  const rereads = new Map<string, boolean>();
  async function reread(id: string): Promise<void> {
    if (rereads.has(id)) {
      rereads.set(id, true);
      return;
    }
    const run = scopeRun;
    try {
      do {
        rereads.set(id, false);
        const rows = await cloudListTasksByIds(auth.client, [id]);
        if (run !== scopeRun) return;
        if (rows.length) apply(rows);
      } while (rereads.get(id));
    } catch {
      // The card stays as it is; the reconcile sees its version moved.
    } finally {
      rereads.delete(id);
    }
  }

  function needsDetails(id: string): boolean {
    if (!holds.has(id)) return false;
    const t = tasks.value.find((x) => x.id === id);
    return !!t && detailsAt.value[id] !== versionOf(t);
  }

  // Reads the held card's full row. Only for a card the board holds: the board's project set
  // decides what is on it, and a full row must not smuggle in a card the next reconcile drops.
  // One read per card at a time; a change that lands mid-read gets one more.
  async function loadDetails(id: string, again = true): Promise<void> {
    if (detailsInFlight.has(id) || !auth.user) return;
    detailsInFlight.add(id);
    let read = false;
    try {
      const full = await cloudGetTask(auth.client, id);
      read = true;
      if (full && tasks.value.some((t) => t.id === id)) upsertFull(full);
    } catch {
      // The card keeps what it shows; the row's next change asks again.
    } finally {
      detailsInFlight.delete(id);
    }
    if (read && again && needsDetails(id)) await loadDetails(id, false);
  }

  // A screen that shows a card's QA checklist or «Документація» report holds the card while it
  // is on screen (composables/useTaskDetails.ts). The store reads the full row now if it holds
  // no current blobs, and again whenever a lighter row with a newer `updated_at` arrives.
  // Returns the release; calling it twice is a no-op.
  function holdDetails(id: string): () => void {
    holds.set(id, (holds.get(id) ?? 0) + 1);
    if (needsDetails(id)) void loadDetails(id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (holds.get(id) ?? 1) - 1;
      if (left > 0) holds.set(id, left);
      else holds.delete(id);
    };
  }

  // The card's blobs have been read at least once. A later refresh keeps showing the previous
  // ones until it lands, so this never flips back while the card is open.
  function detailsLoaded(id: string): boolean {
    return id in detailsAt.value;
  }

  // TaskStatus === SessionStatus, so core's constant applies verbatim. Active = the omp
  // process is mid-work or blocked on its user.
  function isActive(task: Task): boolean {
    return ACTIVE_STATUSES.includes(task.status);
  }

  function fail(e: unknown): void {
    const raw = e instanceof Error ? e.message : String(e);
    // tasks_guard's refusals are sentences a user should be able to read; everything
    // else falls through as-is (lib/cloud-errors.ts owns the single copy of each text).
    local.notify(assignmentRefusalText(raw) ?? raw, 'error');
  }

  // Everything after the first read: which of the held cards still exist and when each
  // changed (`id, updated_at`), the cards created after the newest one held, then only the
  // rows that moved or are new. A quiet board costs two small reads and no array write at all.
  async function catchUp(ids: string[]): Promise<void> {
    const run = scopeRun;
    // The drop set comes from what was held BEFORE the versions read: a card inserted after
    // that read reaches the board through Realtime and must not be dropped for missing from it.
    const before = new Map(tasks.value.map((t) => [t.id, versionOf(t)]));
    const after = newestInScope(new Set(ids));
    // Nothing held to compare against: the first page is the answer.
    if (!after) return readFirstPage();
    const [known, fresh] = await Promise.all([
      cloudListTaskVersions(auth.client, [...before.keys()]),
      cloudListTaskVersionsSince(auth.client, ids, after),
    ]);
    if (run !== scopeRun) return;
    const live = new Set(known.map((v) => v.id));
    const versions = [...known, ...fresh.filter((v) => !live.has(v.id))];
    const moved = versions.filter((v) => before.get(v.id) !== Date.parse(v.updatedAt)).map((v) => v.id);
    const gone = [...before.keys()].filter((id) => !live.has(id));
    const rows = moved.length ? await cloudListTasksByIds(auth.client, moved) : [];
    if (run !== scopeRun) return;
    if (rows.length || gone.length) apply(rows, gone);
  }

  function takePage(page: TaskPage): void {
    total.value = page.total;
    const last = page.tasks.at(-1);
    if (last) cursor = { createdAt: last.createdAt, id: last.id };
    exhausted.value = page.tasks.length < TASK_PAGE_SIZE;
  }

  // The newest page of the scope replaces what the store holds. No scope, no read (decision 2).
  async function readFirstPage(): Promise<void> {
    const run = scopeRun;
    const ids = projectIds.value;
    const page: TaskPage = ids.length ? await cloudListTaskPage(auth.client, ids, { limit: TASK_PAGE_SIZE }) : { tasks: [], total: 0 };
    if (run !== scopeRun) return;
    const held = new Set(page.tasks.map((t) => t.id));
    apply(page.tasks, tasks.value.filter((t) => !held.has(t.id)).map((t) => t.id));
    takePage(page);
  }

  // The task query is scoped by project, so the cloud project list is a hard prerequisite.
  // Loading it here keeps every caller a one-liner instead of sequencing two stores.
  async function load(): Promise<void> {
    await auth.ready;
    // A preview signs itself in against a cloudless api (lib/preview.ts), so `auth.user`
    // is set but there are no tasks to read — and cloud.load() below would prune the
    // previewed registry against an empty project list. Nothing to load, so: nothing.
    if (IS_PREVIEW || !auth.user) {
      // Nothing will be read, so the empty board is the answer, not a pending one.
      if (IS_PREVIEW) loaded.value = true;
      return;
    }
    // Only the first read of a scope is a page (`loaded` resets on a scope change and on
    // sign-out); only it shows as loading, so a reconcile never flashes a hint.
    const first = !loaded.value;
    const run = scopeRun;
    if (first) loading.value = true;
    loadError.value = null;
    try {
      if (!cloud.projects.length) await cloud.load();
      // cloud.load() may have changed the scope meanwhile; that change starts its own read.
      if (run !== scopeRun) return;
      if (first) await readFirstPage();
      else await catchUp(projectIds.value);
    } catch (e) {
      // Deliberately NOT a toast: an unreachable Supabase must not greet the user with a
      // popup on a screen they may have opened only to read the columns. BoardPage renders
      // loadError inline instead.
      if (run === scopeRun) loadError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (run === scopeRun) {
        if (first) loading.value = false;
        loaded.value = true;
      }
    }
  }

  // «Завантажити ще»: the next page, older than the oldest one read. A refusal is the caller's
  // to show (useAsyncAction toasts it); the window keeps what it holds.
  async function loadMore(): Promise<void> {
    if (!hasMore.value || !cursor || !auth.user) return;
    const run = scopeRun;
    const page = await cloudListTaskPage(auth.client, projectIds.value, { limit: TASK_PAGE_SIZE, before: cursor });
    if (run !== scopeRun) return;
    apply(page.tasks);
    takePage(page);
  }

  // Resolves once the current scope's first read has answered (rows or an error).
  function settled(): Promise<void> {
    if (loaded.value) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const stop = watch(loaded, (v) => {
      if (!v) return;
      stop();
      resolve();
    });
    return promise;
  }

  // A card asked for by id (a finding's «на дошці» link, decision 11): the whole row, read
  // without touching the window. `adopt` then puts it on the board, outside the page count.
  function readTask(id: string): Promise<Task | undefined> {
    return cloudGetTask(auth.client, id);
  }

  function adopt(card: Task): void {
    if (!tasks.value.some((t) => t.id === card.id)) upsertFull(card);
  }

  // A reconcile on every (re)subscribe is the whole staleness story: events that fired while
  // the channel was down are gone forever, so the snapshot has to be re-checked rather than
  // patched. Idempotent — calling it twice rebuilds one channel, never two.
  //
  // The same reconcile also runs on a schedule, because Realtime cannot deliver every change:
  // a filtered postgres_changes binding never carries DELETE (see lib/reconcile.ts for the
  // replica-identity reason and why `replica identity full` was rejected). Without that
  // reconcile a card someone else deleted would sit on this board forever.
  //
  // `reconcile` is the injection seam for the schedule — the board has no component test
  // harness, so a live harness passes its own document stand-in, clock and interval the
  // way installVisibilityResync's tests do.
  async function subscribe(reconcile: ReconcileOptions = reconcileOptions): Promise<void> {
    const mine = ++generation;
    wanted = true;
    reconcileOptions = reconcile;
    teardown();
    await load();
    if (mine !== generation || !auth.user || !projectIds.value.length) return;
    // The channel listens to the scope's projects only (decision 7): a card of another
    // workspace is none of this board's business until that workspace is selected.
    unsubscribeChannel = cloudSubscribeTasks(
      auth.client,
      projectIds.value,
      (change: TaskChange) => {
        if (change.kind === 'delete') apply([], [change.taskId]);
        else if (change.partial) void reread(change.task.id);
        else upsert(change.task);
      },
      (state) => {
        channelState.value = state;
      },
    );
    // From here on a channel exists, so its state is worth reporting: the grace window
    // starts now, not when the page mounted.
    watching.value = true;
    stopReconcile = installReconcile(() => void load(), reconcile);
  }

  function unsubscribe(): void {
    wanted = false;
    teardown();
  }

  function teardown(): void {
    unsubscribeChannel?.();
    unsubscribeChannel = undefined;
    stopReconcile?.();
    stopReconcile = undefined;
    // Leaving the board, signing out and rebuilding are not «немає звʼязку»: no channel is
    // expected, so the grace window is cancelled rather than left ticking towards a banner
    // the next visit would open with.
    watching.value = false;
    channelState.value = 'CLOSED';
  }

  // Apply a patch to a local copy exactly the way Postgres will, so the optimistic row and
  // the eventual server row agree. `assigneeId: null` means "clear it", which on the Task
  // type is an absent key, not a null.
  function applyPatch(task: Task, patch: TaskPatch): Task {
    const next: Task = { ...task };
    // The card's first repository replaced (docs/specs/2026-12-05-multi-repo-tasks.md, decision 1).
    if (patch.projectId !== undefined) next.projectId = patch.projectId;
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.description !== undefined) next.description = patch.description;
    if (patch.assigneeId !== undefined) {
      if (patch.assigneeId === null) delete next.assigneeId;
      else next.assigneeId = patch.assigneeId;
    }
    if (patch.model !== undefined) next.model = patch.model;
    if (patch.prefix !== undefined) next.prefix = patch.prefix;
    if (patch.kind !== undefined) next.kind = patch.kind;
    if (patch.branch !== undefined) next.branch = patch.branch;
    // The booleans, which have no "clear it" spelling: `false` is a value. They were
    // missing here while `worktree` was the only one, and the launcher sends them on every
    // save — leaving `hidden` out would keep a just-hidden card on the board until the
    // Realtime echo landed, which is exactly the flicker this function exists to prevent.
    if (patch.worktree !== undefined) next.worktree = patch.worktree;
    if (patch.hidden !== undefined) next.hidden = patch.hidden;
    if (patch.deepAnalysis !== undefined) next.deepAnalysis = patch.deepAnalysis;
    // tasks_guard() may still answer otherwise (a colleague's content edit clears it); the
    // Realtime echo of the stored row corrects the optimistic one then.
    if (patch.autoRun !== undefined) next.autoRun = patch.autoRun;
    // '' is the «за замовчуванням» clear (toTaskRow nulls it), so drop the key rather than
    // storing a blank that is not a valid ThinkingLevel.
    if (patch.effort !== undefined) {
      if (patch.effort) next.effort = patch.effort;
      else delete next.effort;
    }
    // toTask maps an empty array to an absent key, so an emptied list drops it the same way.
    // Without this the optimistic row of an image append would still show the old list.
    if (patch.imagePaths !== undefined) {
      if (patch.imagePaths.length) next.imagePaths = patch.imagePaths;
      else delete next.imagePaths;
    }
    // Same shape as imagePaths: toTask maps an empty selection to an absent key.
    if (patch.linkedProjectIds !== undefined) {
      if (patch.linkedProjectIds.length) next.linkedProjectIds = patch.linkedProjectIds;
      else delete next.linkedProjectIds;
    }
    if (patch.qaChecklist !== undefined) next.qaChecklist = patch.qaChecklist;
    return next;
  }

  // Images are uploaded to the private task-images bucket BEFORE the row, so the id the
  // insert mints already carries their paths — one write, one Realtime echo. An upload
  // needs the project id (the storage RLS keys on it), which the insert has anyway.
  async function createTask(input: TaskInsert, images: File[], via: TaskVia): Promise<Task | undefined> {
    const userId = auth.user?.id;
    if (!userId) {
      local.notify(globalTr.t('common.notify.signInFirst'), 'error');
      return undefined;
    }
    let imagePaths: string[] = [];
    try {
      if (images.length) imagePaths = await cloudUploadTaskImages(auth.client, input.projectId, images);
    } catch (e) {
      fail(e);
      return undefined;
    }
    try {
      // No optimistic row here: the id is minted by Postgres. Realtime delivers the same
      // task moments later and the store dedupes it by id.
      const created = await cloudCreateTask(auth.client, {
        ...input,
        ...(imagePaths.length ? { imagePaths } : {}),
        createdBy: userId,
      });
      upsertFull(created);
      forgetDocReferences();
      track('task_created', {
        via,
        kind: input.kind ?? 'task',
        deep_analysis: !!input.deepAnalysis,
        marketer: !!input.marketer,
        auto_run: !!input.autoRun,
        from_tracker: !!(input.jiraKey || input.linearKey || input.planeKey),
        multi_repo: !!input.linkedProjectIds?.length,
        has_images: imagePaths.length > 0,
      });
      return created;
    } catch (e) {
      // The row never landed, so the objects it would have named are orphans — remove them
      // rather than leave storage littered with images no task points at.
      if (imagePaths.length) {
        await auth.client.storage.from(TASK_IMAGE_BUCKET).remove(imagePaths).catch(() => {});
      }
      fail(e);
      return undefined;
    }
  }

  async function updateTaskFields(id: string, patch: TaskPatch): Promise<boolean> {
    const before = tasks.value.find((t) => t.id === id);
    if (!before) return false;
    // UX pre-check only. tasks_guard() refuses this server-side with `task is active`
    // whatever the UI allows — this exists so the user gets an instant, readable answer
    // instead of a round trip and a Postgres sentence.
    if (patch.assigneeId !== undefined && isActive(before)) {
      local.notify(globalTr.t('board.notify.cannotReassignActive'), 'error');
      return false;
    }
    upsert(applyPatch(before, patch));
    try {
      upsertFull(await cloudPatchTask(auth.client, id, patch));
      // Only what `listDocReferences` answers with; an assignment costs no new read.
      if (patch.description !== undefined || patch.title !== undefined || patch.projectId !== undefined) forgetDocReferences();
      return true;
    } catch (e) {
      // The cloud refused — an RLS policy or tasks_guard(). Put the row back exactly as it
      // was and surface the Postgres message, which names the invariant that fired.
      upsert(before);
      fail(e);
      return false;
    }
  }

  // A write computed from the card's current content, never over a change it has not seen
  // (docs/specs/2026-12-31-concurrent-card-edits.md). `patchFor` gets the row the patch is written
  // onto: `base` first — the one the caller read — then, each time somebody else's write got in
  // first, the row as they left it. It answers the patch, or `undefined` to write nothing and
  // leave the decision to the operator. Resolves with the row as the server has it, `undefined`
  // when `patchFor` stopped; a refusal is thrown, for the form to show. Not optimistic: until the
  // answer nobody knows which of two edits the card holds.
  // An empty patch sends nothing, so it learns of nobody's change. `fresh` (a launch) has the card
  // read first in that case, and `patchFor` decides on the row the agent would start from.
  async function saveTask(base: Task, patchFor: (current: Task) => TaskPatch | undefined, fresh = false): Promise<Task | undefined> {
    let current = base;
    let fromServer = !fresh;
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const patch = patchFor(current);
      if (!patch) return undefined;
      const empty = !Object.keys(patch).length;
      if (empty && fromServer) return current;
      const answer = empty
        ? { saved: false as const, current: await cloudGetTask(auth.client, base.id) }
        : await cloudPatchTaskAt(auth.client, base.id, patch, current.updatedAt);
      if (answer.saved) {
        upsertFull(answer.task);
        if (patch.description !== undefined || patch.title !== undefined || patch.projectId !== undefined) forgetDocReferences();
        return answer.task;
      }
      if (!answer.current) {
        apply([], [base.id]);
        throw new Error(globalTr.t('board.notify.cardGone'));
      }
      current = answer.current;
      fromServer = true;
      upsertFull(current);
    }
    throw new Error(globalTr.t('board.notify.cardBusy'));
  }

  // Assignment is just the field edit tasks_guard() guards, so it shares the pre-check and
  // the rollback rather than duplicating them.
  function assignTask(id: string, assigneeId: string | null): Promise<boolean> {
    return updateTaskFields(id, { assigneeId });
  }

  // Append images to an EXISTING card: the «Агенти» launcher puts the images its launch sent on
  // the card, after the session started. Appended, never replaced — the card may already hold
  // images uploaded from «Дошка». Best-effort by design: the caller has already done the work the
  // images were for, so every failure is a toast here and a `false`, never a throw.
  async function addTaskImages(id: string, files: File[]): Promise<boolean> {
    const card = tasks.value.find((t) => t.id === id);
    if (!card || !files.length) return false;
    let added: string[];
    try {
      added = await cloudUploadTaskImages(auth.client, card.projectId, files);
    } catch (e) {
      fail(e);
      return false;
    }
    // Re-read after the upload: a Realtime echo may have changed the card's images meanwhile,
    // and the append has to land on what the card holds now.
    const current = tasks.value.find((t) => t.id === id) ?? card;
    try {
      await saveTask(current, (now) => ({ imagePaths: [...(now.imagePaths ?? []), ...added] }));
      return true;
    } catch (e) {
      fail(e);
      // The patch never landed, so the objects it would have named are orphans — the same
      // cleanup createTask does.
      await auth.client.storage.from(TASK_IMAGE_BUCKET).remove(added).catch(() => {});
      return false;
    }
  }

  async function deleteTask(id: string): Promise<boolean> {
    const before = tasks.value.find((t) => t.id === id);
    if (!before) return false;
    if (isActive(before)) {
      local.notify(globalTr.t('board.notify.cannotDeleteActive'), 'error');
      return false;
    }
    apply([], [id]);
    try {
      await cloudDeleteTask(auth.client, id);
      deletedCards.add(id);
      return true;
    } catch (e) {
      upsert(before);
      fail(e);
      return false;
    }
  }

  // «Повернути» in «Архів» (docs/specs/2026-12-31-task-archive.md): the card is on the board at once,
  // whatever its age, without waiting for the Realtime echo. `undefined`: the archive holds it no
  // more. A failure is the caller's to show (useKeyedAction toasts it).
  async function restoreTask(id: string): Promise<Task | undefined> {
    const card = await cloudRestoreTask(auth.client, id);
    if (!card) return undefined;
    // Also when the board shows another scope and `apply` below does not run.
    deletedCards.delete(id);
    forgetDocReferences();
    const scope = new Set(projectIds.value);
    if (!scope.has(card.projectId)) return card;
    // `apply` takes a card older than the newest held one as counted already; this one left the
    // count with its delete. Compared without the card itself: the echo may have come first.
    const newest = newestInScope(scope, id);
    if (total.value !== undefined && newest !== undefined && Date.parse(card.createdAt) <= Date.parse(newest)) total.value++;
    upsertFull(card);
    return card;
  }

  // The stuck-card escape hatch. With no heartbeat (spec Non-goals) a status written by a
  // machine that then crashed never changes again, and tasks_guard() refuses to reassign or
  // delete an active task — so the card would be stuck forever. The guard lets exactly two
  // callers force 'stopped': the assignee, from ANY machine, and the project's owner.
  //
  // No isActive() pre-check here, unlike assign and delete: this is the one write whose
  // whole point is that the task IS active. Optimistic + rollback like updateTaskFields,
  // because whether this caller is allowed is the server's answer, not the store's.
  async function forceStop(id: string): Promise<boolean> {
    const before = tasks.value.find((t) => t.id === id);
    if (!before) return false;
    upsert({ ...before, status: 'stopped' });
    try {
      upsertFull(await cloudForceStopTask(auth.client, id));
      return true;
    } catch (e) {
      upsert(before);
      // The guard's sentence names the invariant but is English and does not name the two
      // people who CAN do this, which is the only thing the user needs. Everything else —
      // offline, a revoked membership, a row someone already deleted — is shown verbatim.
      const raw = e instanceof Error ? e.message : String(e);
      if (raw.includes('only the assignee can change status')) {
        local.notify(globalTr.t('board.notify.forceStopForbidden'), 'error');
      } else fail(e);
      return false;
    }
  }

  // Forgets the window: a scope change and a sign-out start from nothing, never mixing two
  // scopes' cards. The holds stay — the screens still on show read their card again once it
  // is back.
  function reset(): void {
    scopeRun++;
    tasks.value = [];
    detailsAt.value = {};
    total.value = undefined;
    cursor = undefined;
    exhausted.value = false;
    loadError.value = null;
    loading.value = false;
    loaded.value = false;
  }

  // A new scope (another workspace, a project added or gone) is a new window and a new
  // channel: a postgres_changes filter cannot be edited in place. Synchronous, so a caller that
  // switches the workspace and then awaits settled() waits for the NEW scope's read.
  watch(
    () => projectIds.value.join(','),
    (next, prev) => {
      if (next === prev) return;
      reset();
      if (wanted) void subscribe();
    },
    { flush: 'sync' },
  );

  // Sign-out must take the channel with it. Left running, the socket would keep a revoked
  // token alive and the next user on this machine would inherit this user's cards.
  watch(
    () => auth.user,
    (u) => {
      if (u) return;
      unsubscribe();
      reset();
    },
  );

  // Puts a checklist the cloud answered with onto the card, keeping the row's version: the
  // write's Realtime echo (a newer `updated_at`) re-reads the held card as usual. Used for the
  // answer of an item patch and for `qa_checklist_update` — the api's own writes (a tester's
  // verdict, a checklist it composed, verdicts cleared at a run's start), which reach this
  // machine over the socket before Realtime and so show live on an open QA tab and card.
  function applyQaChecklist(id: string, checklist: QaChecklist): void {
    if (!tasks.value.some((t) => t.id === id)) return;
    tasks.value = tasks.value.map((t) => (t.id === id ? { ...t, qaChecklist: checklist } : t));
  }

  function replaceQaItem(id: string, item: QaChecklistItem): void {
    const t = tasks.value.find((x) => x.id === id);
    if (!t?.qaChecklist) return;
    const items = t.qaChecklist.items.map((it) => (it.id === item.id ? item : it));
    applyQaChecklist(id, { ...t.qaChecklist, items });
  }

  local.onServerEvent((e) => {
    if (e.type === 'qa_checklist_update') applyQaChecklist(e.taskId, e.checklist);
  });

  // A human ticking one QA checklist item. The tester writes verdicts into the same column
  // meanwhile (docs/specs/2026-11-04-qa-tester-agent.md, decision 3), so the write patches only
  // this item in the database — never the whole column from a possibly stale local copy.
  // Optimistic: the item flips at once and goes back to what it was when the cloud refuses.
  // `checkedBy` / `checkedAt` are stamped on a tick and dropped on an untick, so the row never
  // names a person behind an unchecked box; the item's `agent` verdict is never touched.
  async function setQaItemChecked(id: string, itemId: string, checked: boolean): Promise<boolean> {
    const before = tasks.value.find((t) => t.id === id)?.qaChecklist?.items.find((it) => it.id === itemId);
    if (!before) return false;
    const userId = auth.user?.id;
    const stamp = checked ? { checkedAt: new Date().toISOString(), ...(userId ? { checkedBy: userId } : {}) } : {};
    const optimistic: QaChecklistItem = { ...before, checked, ...stamp };
    if (!checked) {
      delete optimistic.checkedBy;
      delete optimistic.checkedAt;
    }
    replaceQaItem(id, optimistic);
    try {
      const checklist = await cloudPatchQaItems(
        auth.client,
        id,
        [itemId],
        { checked, ...stamp },
        checked ? [] : ['checkedBy', 'checkedAt'],
      );
      applyQaChecklist(id, checklist);
      return true;
    } catch (e) {
      replaceQaItem(id, before);
      fail(e);
      return false;
    }
  }

  return {
    tasks,
    loading,
    loadError,
    loaded,
    total,
    hasMore,
    channelState,
    offline,
    load,
    loadMore,
    settled,
    readTask,
    adopt,
    subscribe,
    unsubscribe,
    createTask,
    addTaskImages,
    updateTaskFields,
    saveTask,
    assignTask,
    deleteTask,
    restoreTask,
    forceStop,
    setQaItemChecked,
    holdDetails,
    detailsLoaded,
  };
});
