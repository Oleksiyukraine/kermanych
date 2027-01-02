// apps/ui/src/lib/cuk-assignee.ts
// Whom a name in ЦУК's `task.create` / `agent.start` means
// (docs/specs/2027-01-02-cuk-work-state-digest.md, decision 6).
import type { WorkspaceMember } from '@kermanych/cloud';
import { findMemberByName } from '../stores/management-actions';
import { handleOf } from './members';

/**
 * The one member the name fits: as the roster prints them, else by either of their names, else by a
 * word of one (`findMemberByName`). Undefined when nobody or several fit — two people who share a
 * display name too, whom `findMemberByName` would settle by order.
 */
export function findAssignee(roster: readonly WorkspaceMember[], name: string): WorkspaceMember | undefined {
  const wanted = name.trim().toLowerCase();
  const printed = roster.filter((m) => handleOf(m).toLowerCase() === wanted);
  const named = printed.length
    ? printed
    : roster.filter((m) => [m.profile?.githubUsername, m.profile?.displayName].some((n) => n?.trim().toLowerCase() === wanted));
  return named.length ? (named.length === 1 ? named[0] : undefined) : findMemberByName(roster, name);
}
