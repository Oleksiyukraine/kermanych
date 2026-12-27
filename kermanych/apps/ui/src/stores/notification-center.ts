// apps/ui/src/stores/notification-center.ts
// ЦУК's «Центр сповіщень» (docs/specs/2026-11-04-skill-self-improvement.md, decision 6): what the
// operator should hear about, in the avatar window's left column. Several sources, one feed by time
// (docs/specs/2026-11-06-scheduled-tasks.md, decision 6):
// - a skill an agent improved in the operator's personal layer, read from the cloud
//   (`skill_improvements`) once after sign-in and kept current by a Realtime binding on the
//   operator's own rows. A change an agent made on another machine (a «Посіпака» box) therefore
//   arrives here too, with its toast;
// - this machine's schedule slips (stores/schedules.ts): a reminder fired, an agent run ended, a
//   run skipped or failed. Each that arrives gets a toast, a Dock bounce and, while the window is
//   unfocused, a system notification;
// - this machine's «Поради» (stores/advice.ts): a project's setup is not finished. Not urgent, so only
//   a toast, held back until the window has focus
//   (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decisions 1 and 2).
// The column's head also switches to «Розклад», the task list, and «Оновлення», this build's
// changelog (docs/specs/2026-11-16-changelog-tab.md); what the column opens over the
// console (an improvement, a slip's full answer, a task) is held here, one at a time.
//
// Egress is the hosted project's scarce resource (docs/specs/2026-11-03-board-egress-and-lag.md):
// the list and the binding carry light columns; a record's text is read only when its entry is
// opened, a rollback is planned or a share made.
//
// Rollback and sharing run here, in the browser, under the operator's JWT — like every other
// library write from the UI. RLS is the gate: a share to a scope the caller does not own fails.

import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import {
  deleteAiSkill,
  getAiSkill,
  getSkillImprovement,
  listAppliedSkillImprovements,
  listSkillImprovementEntries,
  markSkillImprovementsSeen,
  setSkillImprovementState,
  subscribeSkillImprovements,
  upsertAiSkill,
  type AiOwner,
  type SkillImprovementChange,
} from '@kermanych/cloud';
import {
  DEFAULT_SKILLS,
  SKILL_IMPROVEMENTS_KEEP,
  copyOrigin,
  rollbackPlan,
  shareTarget,
  type Advice,
  type ScheduleSlip,
  type SkillImprovement,
  type SkillImprovementEntry,
  type SkillImprovementState,
  type SkillRollbackPlan,
  type SkillShareTarget,
} from '@kermanych/core';
import { useAuth } from './auth';
import { useOrchestrator } from './orchestrator';
import { useAssistantOverlay } from './assistant-overlay';
import { useAdvice } from './advice';
import { useSchedules } from './schedules';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';
import { bounceDock } from '../lib/dock';
import { setupAdviceText } from '../lib/advice';
import { reasonText } from '../lib/schedules';
import { track } from '../lib/telemetry';
import { feedInScope, isUnseen, mergeFeed, type NotificationItem } from '../lib/notification-feed';
import { sessionScopedProjectIds } from '../lib/scope';
import { useProjects } from './projects';
import { useAppUpdate } from './app-update';
import { cloudReadErrorText } from '../lib/cloud-errors';

export type { NotificationItem };

/** One cloud row of the column. */
export type SkillImprovementItem = Extract<NotificationItem, { kind: 'skill-improvement' }>;

/** The column's tabs: the feed, the scheduled tasks, and the changelog. */
export type NotificationTab = 'feed' | 'schedule' | 'changelog';

export type NotificationPhase = 'idle' | 'loading' | 'ready' | 'error';

/** What the entry view shows: the whole record, and whether the team text moved under the copy. */
export type SkillImprovementDetail = { record: SkillImprovement; teamChanged: boolean };

/** A rollback the operator is about to confirm, with the personal copy's description to keep. */
export type PlannedRollback = { plan: SkillRollbackPlan; description: string };

/** A share the operator is about to confirm. `teamChanged`: sharing would overwrite a newer team text. */
export type PlannedShare = {
  target: SkillShareTarget;
  chain: SkillImprovement[];
  text: string;
  description: string;
  teamChanged: boolean;
};

// Long enough to read a skill name and a summary and reach for «Переглянути».
const TOAST_MS = 10_000;

// A failed list read tries again on its own (the cloud unreachable at launch or after a sleep is
// the usual cause): sooner at first, then once a minute, and at once when Realtime rejoins.
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

export const useNotificationCenter = defineStore('notification-center', () => {
  const auth = useAuth();
  const ui = useOrchestrator();
  const overlay = useAssistantOverlay();
  const schedules = useSchedules();
  const advice = useAdvice();
  const appUpdate = useAppUpdate();
  const projects = useProjects();

  // The cloud rows. Newest first, at most SKILL_IMPROVEMENTS_KEEP: the cloud keeps no more, so
  // neither does the column.
  const items = ref<SkillImprovementItem[]>([]);
  const phase = ref<NotificationPhase>('idle');
  const error = ref('');
  // The improvement the view over the console shows; undefined while it is closed.
  const openId = ref<string | undefined>(undefined);
  // A schedule slip's details (with a run's full answer when it has no project, decision 9), a
  // scheduled task, or one version of the «Оновлення» tab's changelog, shown over the console
  // instead. At most one view is open.
  const openSlipId = ref<string | undefined>(undefined);
  const openTaskId = ref<string | undefined>(undefined);
  const openVersion = ref<string | undefined>(undefined);
  // The scheduled-task form over the console (docs/specs/2026-12-22-schedule-projects-and-form.md,
  // decision 4): `{}` creates a task, `{ id }` edits that one.
  const form = ref<{ id?: string } | undefined>(undefined);
  // The project whose setup list is open («Поради», decision 6).
  const openSetupProjectId = ref<string | undefined>(undefined);
  const viewOpen = computed(
    () => !!(openId.value || openSlipId.value || openTaskId.value || openVersion.value || form.value || openSetupProjectId.value),
  );
  // Which tab the column's head shows.
  const tab = ref<NotificationTab>('feed');
  // Opened entries, by id. A record's text never changes; its state is patched from Realtime.
  const details = ref<Record<string, SkillImprovementDetail>>({});

  // The one feed: cloud improvements, and this machine's slips, app updates and advice, by time
  // (lib/notification-feed.ts).
  const feed = computed(() => mergeFeed(items.value.map((i) => i.entry), schedules.slips ?? [], appUpdate.updates, advice.list ?? []));
  const unread = computed(() => feed.value.filter(isUnseen).length);

  // The column shows the header's scope by default: the selected project, or the selected
  // workspace's projects read as the Агенти page reads them (lib/scope.ts sessionScopedProjectIds).
  // Nothing selected is no scope. «Усі» (`showAll`) lifts it for the life of the app; the count
  // and the avatar's dot stay on the whole feed, so news of another project is still heard.
  const showAll = ref(false);
  const scopeIds = computed<string[] | undefined>(() => {
    const workspaceId = ui.selectedWorkspaceId;
    const projectId = ui.selectedProjectId;
    if (!workspaceId && !projectId) return undefined;
    return sessionScopedProjectIds(
      { workspaceId, projectId },
      { projects: projects.projects, listRead: projects.listRead },
      ui.projectWorkspace,
    );
  });
  const scopedFeed = computed(() => feedInScope(feed.value, scopeIds.value));
  const visibleFeed = computed(() => (showAll.value ? feed.value : scopedFeed.value));
  // What the scope keeps out — the count on «Усі».
  const outOfScope = computed(() => feed.value.length - scopedFeed.value.length);

  let started = false;
  // Bumped by every (re)bind, so a read that lands after a sign-out or a user switch is dropped.
  let generation = 0;
  let stopChannel: (() => void) | undefined;
  // The automatic retry of a failed read, and the generation whose read is in flight.
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = RETRY_MIN_MS;
  let readingFor: number | undefined;

  function owner(): AiOwner {
    const id = auth.user?.id;
    if (!id) throw new Error(globalTr.t('common.notify.signInFirst'));
    return { scope: 'user', id };
  }

  function patch(ids: readonly string[], change: Partial<SkillImprovementEntry>): void {
    const set = new Set(ids);
    items.value = items.value.map((i) => (set.has(i.entry.id) ? { ...i, entry: { ...i.entry, ...change } } : i));
    for (const id of ids) {
      const d = details.value[id];
      if (d) details.value = { ...details.value, [id]: { ...d, record: { ...d.record, ...change } } };
    }
  }

  function toast(entry: SkillImprovementEntry): void {
    ui.notify(
      globalTr.t('cuk.notifications.toast', { skill: entry.skillName, summary: entry.summary }),
      'info',
      TOAST_MS,
      { label: globalTr.t('cuk.notifications.view'), run: () => open(entry.id) },
    );
  }

  // A slip that arrived (spec «Defaults → Notifications»): the toast with «Переглянути», a Dock
  // bounce, and a system notification while the window is unfocused or hidden — the pair the
  // watchdog and «Посіпака» use. An unsigned build, where macOS refuses the notification, keeps
  // the rest.
  function announceSlip(slip: ScheduleSlip): void {
    const t = globalTr.t.bind(globalTr);
    const failed = slip.status === 'skipped' || slip.status === 'failed';
    // A run that finished without a summary carries no text: «done» is worded here.
    const body = failed ? reasonText(t, slip.reason, slip.text) : slip.text || (slip.status === 'done' ? t('cuk.schedule.doneText') : '');
    const message =
      slip.kind === 'reminder'
        ? t('cuk.notifications.slip.toastReminder', { text: body })
        : t(failed ? 'cuk.notifications.slip.toastFailed' : 'cuk.notifications.slip.toastRun', { name: slip.scheduleName, text: body });
    ui.notify(message, failed ? 'error' : 'info', TOAST_MS, { label: t('cuk.notifications.view'), run: () => viewSlip(slip) });
    bounceDock();
    if (typeof document !== 'undefined' && (!document.hasFocus() || document.hidden) && typeof Notification !== 'undefined') {
      const title = slip.kind === 'reminder' ? t('cuk.schedule.kind.reminder') : slip.scheduleName;
      const n = new Notification(title, { body });
      n.onclick = () => {
        window.kermanych?.focus();
        viewSlip(slip);
      };
    }
  }

  // «Переглянути» on a slip: a run without a project opens its full answer; any other slip opens
  // the window on the feed, where it sits on top — with «Усі» on when the scope would hide it.
  function viewSlip(slip: ScheduleSlip): void {
    if (slip.body && !slip.sessionId) {
      openSlip(slip.id);
      return;
    }
    showFeed(slip.projectId);
  }

  // The window on the feed, with «Усі» on when the scope would hide an item of `projectId`.
  function showFeed(projectId: string | undefined): void {
    close();
    const ids = scopeIds.value;
    if (ids && projectId && !ids.includes(projectId)) showAll.value = true;
    tab.value = 'feed';
    overlay.show();
  }

  // A card raised while nobody looks at the window waits for the focus: its toast would be gone
  // by then, and a tip is no reason for the Dock or a system notification.
  const waiting = new Set<string>();
  const watched = (): boolean => document.hasFocus() && !document.hidden;

  function announceAdvice(a: Advice): void {
    if (watched()) toastAdvice(a);
    else waiting.add(a.id);
  }

  function announceWaiting(): void {
    if (!watched()) return;
    // One answered or gone in the meantime is no news.
    for (const a of advice.list ?? []) if (waiting.has(a.id) && !a.seen) toastAdvice(a);
    waiting.clear();
  }

  function toastAdvice(a: Advice): void {
    if (a.kind !== 'setup') return;
    const project = projects.projects.find((p) => p.id === a.projectId)?.name ?? ui.projects.find((p) => p.id === a.projectId)?.name ?? '';
    track('advice_shown', { kind: a.kind, code: a.code });
    ui.notify(setupAdviceText(globalTr.t.bind(globalTr), a, project), 'info', TOAST_MS, {
      label: globalTr.t('cuk.notifications.view'),
      run: () => {
        advice.act(a, 'view');
        showFeed(a.projectId);
      },
    });
  }

  // A Realtime change. An INSERT is news: it joins the column and raises the toast. An UPDATE is
  // a state or seen change made elsewhere (another machine, or this window's own write echoing).
  function onChange(change: SkillImprovementChange): void {
    const { entry } = change;
    if (items.value.some((i) => i.entry.id === entry.id)) {
      patch([entry.id], entry);
      return;
    }
    if (change.kind !== 'insert') return;
    items.value = [{ kind: 'skill-improvement' as const, entry }, ...items.value].slice(0, SKILL_IMPROVEMENTS_KEEP);
    toast(entry);
  }

  async function bind(uid: string | undefined): Promise<void> {
    const mine = ++generation;
    stopChannel?.();
    stopChannel = undefined;
    stopRetry();
    retryDelay = RETRY_MIN_MS;
    items.value = [];
    details.value = {};
    close();
    error.value = '';
    // A preview signs itself in against a cloudless api: there is nothing to read, and the empty
    // column is the answer, not a pending one.
    if (!uid || IS_PREVIEW) {
      phase.value = IS_PREVIEW ? 'ready' : 'idle';
      return;
    }
    phase.value = 'loading';
    // Bound before the read, so a change landing during it is not lost; the read then fills in
    // behind whatever already arrived. A failed read retries as soon as the channel (re)joins:
    // the cloud answers again.
    stopChannel = subscribeSkillImprovements(auth.client, uid, onChange, (state) => {
      if (state === 'SUBSCRIBED' && mine === generation && phase.value === 'error') void read(mine);
    });
    await read(mine);
  }

  // The list read. Rows Realtime already delivered stay; a failure keeps what is shown, says why
  // and schedules the next try. While it is in error the column keeps its rows, not a skeleton.
  async function read(mine: number): Promise<void> {
    if (readingFor === mine) return;
    readingFor = mine;
    stopRetry();
    try {
      const rows = await listSkillImprovementEntries(auth.client);
      if (mine !== generation) return;
      const arrived = new Set(items.value.map((i) => i.entry.id));
      items.value = [
        ...items.value,
        ...rows.filter((r) => !arrived.has(r.id)).map((entry) => ({ kind: 'skill-improvement' as const, entry })),
      ].slice(0, SKILL_IMPROVEMENTS_KEEP);
      error.value = '';
      phase.value = 'ready';
      retryDelay = RETRY_MIN_MS;
    } catch (e) {
      if (mine !== generation) return;
      error.value = cloudReadErrorText(e);
      phase.value = 'error';
      retryTimer = setTimeout(() => void read(mine), retryDelay);
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
    } finally {
      if (readingFor === mine) readingFor = undefined;
    }
  }

  function stopRetry(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  /** Follow the signed-in user for the life of the app. Idempotent; the shell calls it once. */
  function start(): void {
    if (started) return;
    started = true;
    watch(
      () => auth.user?.id,
      (uid) => void bind(uid),
      { immediate: true },
    );
    schedules.start();
    schedules.onSlip(announceSlip);
    advice.start();
    advice.onAdvice(announceAdvice);
    window.addEventListener('focus', announceWaiting);
    document.addEventListener('visibilitychange', announceWaiting);
  }

  /** Read the list again after a failed read («Спробувати ще»). */
  function reload(): Promise<void> {
    return bind(auth.user?.id);
  }

  async function markSeen(ids: readonly string[]): Promise<void> {
    const unseen = ids.filter((id) => items.value.some((i) => i.entry.id === id && !i.entry.seenAt));
    if (!unseen.length) return;
    patch(unseen, { seenAt: new Date().toISOString() });
    try {
      await markSkillImprovementsSeen(auth.client, unseen);
    } catch (e) {
      // Back to new: the mark never reached the cloud, so the next read would bring it back anyway.
      const back = new Set(unseen);
      items.value = items.value.map((i) => {
        if (!back.has(i.entry.id)) return i;
        const { seenAt: _dropped, ...entry } = i.entry;
        return { ...i, entry };
      });
      throw e;
    }
  }

  // Every source at once; a refusal is the action's error, and its rows stay new. The updates
  // are this machine's own and cannot fail.
  async function markAllSeen(): Promise<void> {
    appUpdate.markUpdatesSeen(appUpdate.updates.map((u) => u.id));
    const slips = (schedules.slips ?? []).filter((s) => !s.seen).map((s) => s.id);
    await Promise.all([
      markSeen(items.value.map((i) => i.entry.id)),
      schedules.markSlipsSeen(slips),
      advice.markSeen((advice.list ?? []).map((a) => a.id)),
    ]);
  }

  /** Open the window on one entry — the toast's «Переглянути» and a click in the column. */
  function open(id: string): void {
    close();
    openId.value = id;
    overlay.show();
    // Seen is a mark, not an action the operator waits for: a failed write leaves it new.
    void markSeen([id]).catch(() => undefined);
  }

  /** Open a schedule slip's details over the console — a click on the slip in the feed. */
  function openSlip(id: string): void {
    close();
    openSlipId.value = id;
    overlay.show();
    void schedules.markSlipsSeen([id]).catch(() => undefined);
  }

  /** Open one scheduled task over the console: its prompt, history and actions. */
  function openTask(id: string): void {
    close();
    openTaskId.value = id;
    overlay.show();
  }

  /** Open the scheduled-task form over the console: a new task, or task `id` to edit. */
  function openForm(id?: string): void {
    close();
    form.value = id ? { id } : {};
    overlay.show();
  }

  /** Open one version's notes from the «Оновлення» tab over the console. */
  function openChangelog(version: string): void {
    close();
    openVersion.value = version;
    overlay.show();
  }

  /** Open a project's setup list over the console: a click on its card, or the project's menu. */
  function openSetup(projectId: string): void {
    close();
    openSetupProjectId.value = projectId;
    overlay.show();
    const cards = (advice.list ?? []).filter((a) => a.kind === 'setup' && a.projectId === projectId);
    void advice.markSeen(cards.map((a) => a.id)).catch(() => undefined);
  }

  function close(): void {
    openSetupProjectId.value = undefined;
    openId.value = undefined;
    openSlipId.value = undefined;
    openTaskId.value = undefined;
    openVersion.value = undefined;
    form.value = undefined;
  }

  // The text the skill resolves to without the personal layer, where the record says it came
  // from. Undefined when there is none to compare (a personal-only skill, a scope row gone).
  async function teamText(r: SkillImprovement): Promise<string | undefined> {
    if (r.teamScope === 'default') return DEFAULT_SKILLS.find((d) => d.name === r.skillName)?.body;
    if ((r.teamScope === 'project' || r.teamScope === 'workspace') && r.teamOwnerId)
      return (await getAiSkill(auth.client, { scope: r.teamScope, id: r.teamOwnerId }, r.skillName))?.body;
    return undefined;
  }

  // Whether the team text moved since the personal copy was made: the copy then hides it.
  function changedUnder(chain: readonly SkillImprovement[], skillName: string, team: string | undefined): boolean {
    const origin = copyOrigin(chain, skillName);
    return !!origin && team !== undefined && team !== origin.beforeBody;
  }

  /** The entry view's data: the whole record, and for an applied one whether the team text moved. */
  async function inspect(id: string): Promise<SkillImprovementDetail> {
    const known = details.value[id];
    if (known) return known;
    const record = await getSkillImprovement(auth.client, id);
    if (!record) throw new Error(globalTr.t('cuk.notifications.gone'));
    let teamChanged = false;
    if (record.state === 'applied') {
      const [chain, team] = await Promise.all([listAppliedSkillImprovements(auth.client, record.skillName), teamText(record)]);
      teamChanged = changedUnder(chain, record.skillName, team);
    }
    const detail = { record, teamChanged };
    details.value = { ...details.value, [id]: detail };
    return detail;
  }

  async function planRollback(id: string): Promise<PlannedRollback> {
    const { record } = await inspect(id);
    const [chain, personal] = await Promise.all([
      listAppliedSkillImprovements(auth.client, record.skillName),
      getAiSkill(auth.client, owner(), record.skillName),
    ]);
    const plan = rollbackPlan(chain, id, personal?.body);
    if (!plan) throw new Error(globalTr.t('cuk.notifications.settled'));
    return { plan, description: personal?.description ?? '' };
  }

  async function applyRollback({ plan, description }: PlannedRollback): Promise<void> {
    const name = plan.records[0]!.skillName;
    if (plan.action.kind === 'delete-copy') await deleteAiSkill(auth.client, owner(), name);
    else if (plan.action.kind === 'restore')
      await upsertAiSkill(auth.client, { owner: owner(), name, description, body: plan.action.text, enabled: true });
    const ids = plan.records.map((r) => r.id);
    await setSkillImprovementState(auth.client, ids, 'rolled_back');
    settle(ids, 'rolled_back');
  }

  async function planShare(id: string): Promise<PlannedShare> {
    const { record } = await inspect(id);
    const target = shareTarget(record);
    if (!target) throw new Error(globalTr.t('cuk.notifications.shareNoWorkspace'));
    const [chain, personal, team] = await Promise.all([
      listAppliedSkillImprovements(auth.client, record.skillName),
      getAiSkill(auth.client, owner(), record.skillName),
      teamText(record),
    ]);
    if (!personal) throw new Error(globalTr.t('cuk.notifications.shareNoCopy'));
    return {
      target,
      chain,
      text: personal.body,
      description: personal.description,
      teamChanged: changedUnder(chain, record.skillName, team),
    };
  }

  async function applyShare(share: PlannedShare): Promise<void> {
    const name = share.chain[0]?.skillName;
    if (!name) throw new Error(globalTr.t('cuk.notifications.settled'));
    await upsertAiSkill(auth.client, { owner: share.target, name, description: share.description, body: share.text, enabled: true });
    await deleteAiSkill(auth.client, owner(), name);
    const ids = share.chain.map((r) => r.id);
    await setSkillImprovementState(auth.client, ids, 'promoted');
    settle(ids, 'promoted');
  }

  // A settled chain: its records leave `applied`, and a cached «team text moved» no longer applies.
  function settle(ids: readonly string[], state: SkillImprovementState): void {
    patch(ids, { state });
    for (const id of ids) {
      const d = details.value[id];
      if (d) details.value = { ...details.value, [id]: { ...d, teamChanged: false } };
    }
  }

  return {
    items,
    feed,
    visibleFeed,
    showAll,
    scopeIds,
    outOfScope,
    phase,
    error,
    tab,
    openId,
    openSlipId,
    openTaskId,
    form,
    openForm,
    openVersion,
    openSetupProjectId,
    openSetup,
    viewOpen,
    details,
    unread,
    start,
    reload,
    markSeen,
    markAllSeen,
    open,
    openSlip,
    openTask,
    openChangelog,
    viewSlip,
    close,
    inspect,
    planRollback,
    applyRollback,
    planShare,
    applyShare,
  };
});
