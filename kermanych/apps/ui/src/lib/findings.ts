// «Знахідки» filing dialog: the Jira issue type and the Plane type/priority it picks before the
// operator edits anything (docs/specs/2026-10-13-agent-findings.md, Decision 8;
// docs/specs/2026-11-04-plane-integration.md, Decision 14), and the board card it files. Pure,
// so the dialog stays wiring. Also the project-wide «Знахідки» inbox's filters and its live
// open count (docs/specs/2026-12-08-findings-inbox.md).
import {
  findingIssueTypeName,
  renderFindingDescription,
  type AgentFinding,
  type FindingKind,
  type FindingOrigin,
  type ProjectFinding,
  type Session,
} from '@kermanych/core';
import type { CloudProject, TaskInsert } from '@kermanych/cloud';

type IssueType = { id: string; name: string; subtask: boolean };

/**
 * The Jira issue type a finding is filed as: the one named `Bug` / `Task` for its kind
 * (case-insensitive — sites rename casing, not meaning), else the first non-subtask type the
 * site offers. A finding is never a subtask: it has no parent to hang from.
 */
export function pickFindingIssueType(types: readonly IssueType[], kind: FindingKind): string | undefined {
  const candidates = types.filter((t) => !t.subtask);
  const wanted = findingIssueTypeName(kind).toLowerCase();
  return (candidates.find((t) => t.name.toLowerCase() === wanted) ?? candidates[0])?.id;
}

/**
 * The Plane work-item type a finding is filed as. Types are a Plane Pro feature a project may
 * not use at all, so unlike Jira there is no «first type» fallback: only a type named `Bug` /
 * `Task` for its kind (case-insensitive) is preselected, otherwise none is sent and Plane
 * files the item untyped, as its own «New work item» does.
 */
export function pickPlaneFindingIssueType(types: readonly { id: string; name: string }[], kind: FindingKind): string | undefined {
  const wanted = findingIssueTypeName(kind).toLowerCase();
  return types.find((t) => t.name.toLowerCase() === wanted)?.id;
}

/** A Plane work item's priority by default: a bug or a vulnerability is `high`, the rest `none`. */
export function planeFindingPriority(kind: FindingKind): 'high' | 'none' {
  return kind === 'bug' || kind === 'security' ? 'high' : 'none';
}

/**
 * The board card a finding becomes. Like the board's own «Нова задача»: the target project's
 * default model and effort, a worktree; a bug or a vulnerability is a fix, the rest
 * is new work. `findingKind` is set unless `recordKind` is false — it is how a finding-born card
 * is counted later (docs/specs/2026-10-23-minion-auto-run.md, decision 4); a card filed from a
 * test run borrows the kind for its defaults only — and `autoRun` is the dialog's «Дозволити
 * автовиконання», off unless the operator checks it.
 */
export function findingTaskInsert(
  f: Pick<AgentFinding, 'kind'>,
  dest: Pick<CloudProject, 'id' | 'defaultModel' | 'defaultEffort'>,
  fields: { title: string; description: string; assigneeId: string; autoRun: boolean },
  recordKind = true,
): TaskInsert {
  return {
    projectId: dest.id,
    title: fields.title.trim(),
    description: fields.description,
    prefix: f.kind === 'bug' || f.kind === 'security' ? 'fix' : 'feature',
    worktree: true,
    ...(dest.defaultModel ? { model: dest.defaultModel } : {}),
    ...(dest.defaultEffort ? { effort: dest.defaultEffort } : {}),
    ...(fields.assigneeId ? { assigneeId: fields.assigneeId } : {}),
    autoRun: fields.autoRun,
    ...(recordKind ? { findingKind: f.kind } : {}),
  };
}

/**
 * A scheduled run's task seed with the run's findings after it
 * (docs/specs/2026-12-02-board-window-and-slip-task-context.md, decision 8): each under its own
 * heading, in the body its own card would get, so the agent that takes the task reads what
 * the run found and not only its first line.
 */
export function seedWithFindings(
  text: string,
  findings: readonly AgentFinding[],
  origin: FindingOrigin,
  heading: (title: string) => string,
): string {
  return [text, ...findings.map((f) => `# ${heading(f.title)}\n\n${renderFindingDescription(f, origin)}`)].join('\n\n');
}

// ── The project-wide «Знахідки» inbox (docs/specs/2026-12-08-findings-inbox.md) ───────────────

/** The age filter: any, or reported at least this long ago. */
export const FINDING_AGES = ['any', 'day', 'week', 'weeks3'] as const;
export type FindingAge = (typeof FINDING_AGES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_MS: Record<Exclude<FindingAge, 'any'>, number> = { day: DAY_MS, week: 7 * DAY_MS, weeks3: 21 * DAY_MS };

/** The inbox's client-side filters; `kind: 'all'` and `projectId: ''` filter nothing. */
export type FindingFilter = { kind: FindingKind | 'all'; projectId: string; age: FindingAge };

/**
 * The rows the inbox shows: the kind, the project and the age the operator picked. Age is by
 * `createdAt` — when the agent reported it; a row whose date does not parse is old by no
 * measure, so only «будь-яка» keeps it.
 */
export function filterFindings<F extends Pick<ProjectFinding, 'kind' | 'projectId' | 'createdAt'>>(
  list: readonly F[],
  filter: FindingFilter,
  nowMs: number,
): F[] {
  const cutoff = filter.age === 'any' ? undefined : nowMs - AGE_MS[filter.age];
  return list.filter((f) => {
    if (filter.kind !== 'all' && f.kind !== filter.kind) return false;
    if (filter.projectId && f.projectId !== filter.projectId) return false;
    if (cutoff === undefined) return true;
    const at = Date.parse(f.createdAt);
    return !Number.isNaN(at) && at <= cutoff;
  });
}

/**
 * The open findings of a scope as the sessions already report them (`Session.openFindings`),
 * without a request: `total` is the «Знахідки» tab's count, `signature` changes whenever any
 * in-scope session's count does — a new report or a decision made elsewhere — even when the
 * total stays the same. `projectIds` undefined is every project.
 */
export function scopeOpenFindings(
  sessions: readonly Pick<Session, 'id' | 'projectId' | 'openFindings'>[],
  projectIds: readonly string[] | undefined,
): { total: number; signature: string } {
  const scope = projectIds ? new Set(projectIds) : undefined;
  let total = 0;
  const parts: string[] = [];
  for (const s of sessions) {
    const n = s.openFindings ?? 0;
    if (n <= 0 || (scope && !scope.has(s.projectId))) continue;
    total += n;
    parts.push(`${s.id}:${n}`);
  }
  return { total, signature: parts.sort().join(',') };
}
