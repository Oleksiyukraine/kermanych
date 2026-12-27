// apps/ui/src/lib/notification-feed.ts
// «Центр сповіщень»'s one feed (docs/specs/2026-11-06-scheduled-tasks.md, decision 6): the skill
// improvements read from the cloud, this machine's schedule slips and the updates of Kermanych
// this machine received (docs/specs/2026-10-12-desktop-releases-and-updates.md, decision 12) and its
// «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 1), merged by time, newest first. Pure, so the order and the «new» count are one rule for the
// column, its head and the avatar's dot.
import type { Advice, ScheduleSlip, SkillImprovementEntry } from '@kermanych/core';
import type { AppUpdateEntry } from '../stores/app-update';

/** One row of the column. */
export type NotificationItem =
  | { kind: 'skill-improvement'; entry: SkillImprovementEntry }
  | { kind: 'schedule-slip'; slip: ScheduleSlip }
  | { kind: 'app-update'; update: AppUpdateEntry }
  | { kind: 'advice'; advice: Advice };

function itemAt(i: NotificationItem): number {
  const ms = Date.parse(rawAt(i));
  return Number.isNaN(ms) ? 0 : ms;
}

function rawAt(i: NotificationItem): string {
  if (i.kind === 'skill-improvement') return i.entry.createdAt;
  if (i.kind === 'app-update') return i.update.createdAt;
  return i.kind === 'advice' ? i.advice.at : i.slip.at;
}

/** The row's key in the column; the kinds' own ids are not unique together. */
export function itemKey(i: NotificationItem): string {
  if (i.kind === 'skill-improvement') return i.entry.id;
  if (i.kind === 'app-update') return i.update.id;
  return i.kind === 'advice' ? `advice:${i.advice.id}` : `slip:${i.slip.id}`;
}

/** Newest first; equal times keep the cloud rows before the local ones, each list in its own order. */
export function mergeFeed(
  improvements: readonly SkillImprovementEntry[],
  slips: readonly ScheduleSlip[],
  updates: readonly AppUpdateEntry[],
  advice: readonly Advice[],
): NotificationItem[] {
  const items: NotificationItem[] = [
    ...improvements.map((entry) => ({ kind: 'skill-improvement' as const, entry })),
    ...slips.map((slip) => ({ kind: 'schedule-slip' as const, slip })),
    ...updates.map((update) => ({ kind: 'app-update' as const, update })),
    ...advice.map((a) => ({ kind: 'advice' as const, advice: a })),
  ];
  // Array.prototype.sort is stable, so ties keep the order above.
  return items.sort((a, b) => itemAt(b) - itemAt(a));
}

/** New = not marked seen: an improvement or an update without `seenAt`, a slip or an advice card with `seen: false`. */
export function isUnseen(i: NotificationItem): boolean {
  if (i.kind === 'skill-improvement') return !i.entry.seenAt;
  if (i.kind === 'app-update') return !i.update.seenAt;
  return i.kind === 'advice' ? !i.advice.seen : !i.slip.seen;
}

/** The project an item is about; an app update, and a reminder or a one-shot run without a project, have none. */
export function itemProjectId(i: NotificationItem): string | undefined {
  if (i.kind === 'skill-improvement') return i.entry.projectId;
  if (i.kind === 'schedule-slip') return i.slip.projectId;
  if (i.kind === 'advice') return i.advice.projectId;
  return undefined;
}

/**
 * The feed narrowed to the header's scope: an item of one of `projectIds`, or of no project at all —
 * those are about the operator or the app, not a project, so every scope shows them (as
 * lib/schedules.ts tasksInWorkspace keeps the tasks without a project). `undefined` is no scope.
 */
export function feedInScope(items: NotificationItem[], projectIds: readonly string[] | undefined): NotificationItem[] {
  if (!projectIds) return items;
  const inScope = new Set(projectIds);
  return items.filter((i) => {
    const id = itemProjectId(i);
    return !id || inScope.has(id);
  });
}
