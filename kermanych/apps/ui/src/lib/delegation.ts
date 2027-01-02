// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): the card's rules, kept out of the
// .vue files so they can be tested.
import { proposedDelegationId, renderDelegationDescription, type Delegation, type ThinkingLevel, type TranscriptEntry } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { taskRepoIds } from './task-repos';
import type { TaskFieldsSeed } from './task-editor';

type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;

/** The delegation a finished `delegate_task` call proposed: its result names the id. */
export function delegationOfCall(entry: ToolEntry, list: readonly Delegation[]): Delegation | undefined {
  for (const line of entry.detail?.lines ?? []) {
    const id = 'text' in line ? proposedDelegationId(line.text) : undefined;
    if (id) return list.find((d) => d.id === id);
  }
  return undefined;
}

/** The order of the «Доручення» tab: what waits for a decision first, then the rest; each part newest first. */
export function delegationsOrder(list: readonly Delegation[]): Delegation[] {
  const newest = [...list].reverse();
  return [...newest.filter((d) => d.status === 'proposed'), ...newest.filter((d) => d.status !== 'proposed')];
}

/** What the operator picked on the card; '' is «за замовчуванням». */
export type DelegationModel = { model: string; effort: ThinkingLevel | '' };

/** The board card a proposal becomes: the same with «Запустити» and as «Правити» opens it. */
export function delegationSeed(d: Delegation, pick: DelegationModel, origin: { project: string; branch: string; session: string }): TaskFieldsSeed {
  return { repos: d.projectIds, title: d.title, text: renderDelegationDescription(d.text, origin, d.documents), ...pick };
}

/** A created card as `POST /delegations/:id/filed` takes it: what will really run. */
export function filedCard(card: Task) {
  return {
    taskId: card.id,
    title: card.title,
    description: card.description ?? '',
    projectIds: taskRepoIds(card),
    ...(card.model ? { model: card.model } : {}),
    ...(card.effort ? { effort: card.effort } : {}),
  };
}

/** A pull request's short name off its address: `#12`, GitLab's `!12`; the address when it has none. */
export function pullLabel(url: string): string {
  const m = /\/(pull|merge_requests|pull-requests)\/(\d+)/.exec(url);
  return m ? `${m[1] === 'merge_requests' ? '!' : '#'}${m[2]}` : url;
}
