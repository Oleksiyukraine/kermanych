// «Знахідки» filed through the task editor: the Jira issue type and the Plane type/priority it
// picks before the operator edits anything (docs/specs/2026-10-13-agent-findings.md, Decision 8;
// docs/specs/2026-11-04-plane-integration.md, Decision 14). Pure, so the editor stays wiring;
// the board card itself is lib/task-editor.ts. Also the project-wide «Знахідки» inbox's filters
// and its live open count (docs/specs/2026-12-08-findings-inbox.md).
import {
  findingIssueTypeName,
  findingKeys,
  findingKeysSimilarity,
  renderFindingDescription,
  triageClosable,
  type AgentFinding,
  type FindingKind,
  type FindingOrigin,
  type ProjectFinding,
  type Session,
} from '@kermanych/core';

type IssueType = { id: string; name: string; subtask: boolean };

// A plain new task (no finding behind it) is a `Task`.
const issueTypeName = (kind: FindingKind | undefined): string => (kind ? findingIssueTypeName(kind) : 'Task').toLowerCase();

/**
 * The Jira issue type a finding — or, without a kind, a plain new task — is filed as: the one
 * named `Bug` / `Task` for its kind (case-insensitive — sites rename casing, not meaning), else
 * the first non-subtask type the site offers. A finding is never a subtask: it has no parent to
 * hang from.
 */
export function pickFindingIssueType(types: readonly IssueType[], kind: FindingKind | undefined): string | undefined {
  const candidates = types.filter((t) => !t.subtask);
  const wanted = issueTypeName(kind);
  return (candidates.find((t) => t.name.toLowerCase() === wanted) ?? candidates[0])?.id;
}

/**
 * The Plane work-item type a finding (without a kind, a plain new task) is filed as. Types are a
 * Plane Pro feature a project may not use at all, so unlike Jira there is no «first type»
 * fallback: only a type named `Bug` / `Task` for its kind (case-insensitive) is preselected,
 * otherwise none is sent and Plane files the item untyped, as its own «New work item» does.
 */
export function pickPlaneFindingIssueType(types: readonly { id: string; name: string }[], kind: FindingKind | undefined): string | undefined {
  const wanted = issueTypeName(kind);
  return types.find((t) => t.name.toLowerCase() === wanted)?.id;
}

/** A Plane work item's priority by default: a bug or a vulnerability is `high`, the rest (a plain task too) `none`. */
export function planeFindingPriority(kind: FindingKind | undefined): 'high' | 'none' {
  return kind === 'bug' || kind === 'security' ? 'high' : 'none';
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

const GROUP_KEYS = ['security', 'solved', 'rest'] as const;

/** One block of the inbox. */
export type FindingGroup<F> = { key: (typeof GROUP_KEYS)[number]; rows: F[] };

/**
 * The inbox's rows in blocks: the open vulnerabilities first, so a leaked key does not wait
 * among docs fixes; then what a triage found solved and the operator has yet to confirm, of any
 * kind (docs/specs/2026-12-30-findings-triage.md, decision 6); then every other row. Each block
 * keeps the list's own order (newest first). Empty blocks are left out.
 */
export function groupFindings<F extends Pick<AgentFinding, 'kind' | 'status' | 'triage'>>(list: readonly F[]): FindingGroup<F>[] {
  const rows: Record<FindingGroup<F>['key'], F[]> = { security: [], solved: [], rest: [] };
  for (const f of list) rows[triageClosable(f) ? 'solved' : f.kind === 'security' && f.status === 'open' ? 'security' : 'rest'].push(f);
  return GROUP_KEYS.flatMap((key) => (rows[key].length ? [{ key, rows: rows[key] }] : []));
}

/**
 * The filed findings each open one looks like, best first, within its own project, by the match
 * `report_finding` refuses a duplicate with (core `findingKeysSimilarity`). The inbox tells the
 * operator that such a problem already has its card, so the open twin can be dismissed. Keys are
 * computed once per finding: a scope holds hundreds of open and of filed ones.
 */
export function filedTwins<F extends Pick<ProjectFinding, 'id' | 'projectId' | 'status' | 'title' | 'evidence'>>(
  list: readonly F[],
): Map<string, F[]> {
  const filed = list.filter((f) => f.status === 'filed').map((f) => ({ f, keys: findingKeys(f) }));
  const out = new Map<string, F[]>();
  if (!filed.length) return out;
  for (const f of list) {
    if (f.status !== 'open') continue;
    const keys = findingKeys(f);
    const twins = filed
      .map((c) => ({ c: c.f, score: c.f.projectId === f.projectId ? findingKeysSimilarity(keys, c.keys) : 0 }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.c);
    if (twins.length) out.set(f.id, twins);
  }
  return out;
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
