// apps/ui/src/lib/board-digest.ts
// The workspace's own board as the Менеджмент assistant is told it every turn, pure, and how its
// `ticket.assign` finds the card it named
// (docs/specs/2027-01-02-management-assistant-native-board.md).
import type { ManagementBoard } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { sessionRef } from './cuk-digest';
import { boardTasks } from './tasks-view';

// How many cards one turn carries; the rest travel as a number.
export const MANAGEMENT_MAX_BOARD = 60;

// The cards «Дошка» itself would show (lib/tasks-view.ts `boardTasks`), latest change first.
export function boardDigest(
  cards: readonly Task[],
  read: { projectName: (projectId: string) => string; assigneeName: (card: Task) => string; older: boolean },
): ManagementBoard {
  const shown = boardTasks([...cards]).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return {
    rows: shown.slice(0, MANAGEMENT_MAX_BOARD).map((t) => ({
      ref: sessionRef(t.id),
      title: t.title,
      project: read.projectName(t.projectId),
      status: t.status,
      assignee: read.assigneeName(t),
    })),
    omitted: Math.max(0, shown.length - MANAGEMENT_MAX_BOARD),
    ...(read.older ? { older: true as const } : {}),
  };
}

// The card a `ref` names: the one card of the board whose id starts with it. A fragment shorter
// than a ref names nothing, and two matches name nobody — the card is somebody's work, so a guess
// hands over the wrong one.
export function findCardByRef(cards: readonly Task[], ref: string): Task | undefined {
  const wanted = ref.trim().toLowerCase();
  if (wanted.length < 8) return undefined;
  const hits = boardTasks([...cards]).filter((t) => t.id.toLowerCase().startsWith(wanted));
  return hits.length === 1 ? hits[0] : undefined;
}
