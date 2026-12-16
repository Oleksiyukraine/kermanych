// The repositories of a task (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1, 3 and 4): a
// card names one or several projects of its workspace, all equal. The row is filed under the
// first one (`projectId`, which RLS and every per-project query key on) and names the others in
// `linkedProjectIds`; a session keeps its own project and `extraRepos`. Nothing the operator sees
// calls one of them the main one — these helpers are where the two shapes become one list.
// A card or a session of several repositories is listed under its WORKSPACE only, never under
// one of its projects (decision 4 as amended on 2026-12-07): listed under each, one task read as
// one per repository plus the workspace's.
import { previewProjectId, type Project, type Session } from '@kermanych/core';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export type RepoChoice = { id: string; name: string; workspaceId?: string | undefined };

/** Every repository of a card, the one its row is filed under first. */
export function taskRepoIds(t: { projectId: string; linkedProjectIds?: readonly string[] | undefined }): string[] {
  return [t.projectId, ...(t.linkedProjectIds ?? []).filter((id) => id !== t.projectId)];
}

/** Every repository of a session, its own project first. */
export function sessionRepoIds(s: { projectId: string; extraRepos?: readonly { projectId: string }[] | undefined }): string[] {
  return [s.projectId, ...(s.extraRepos ?? []).map((r) => r.projectId).filter((id) => id !== s.projectId)];
}

/** The agent a session hangs off: a discussion, review or tester of a multi-repo session carries
 *  no `extraRepos` of its own, so its repositories are its parent's. */
export function sessionOwner<S extends { parentSessionId?: string | undefined; extraRepos?: unknown }>(
  s: S,
  parent: (id: string) => S | undefined,
): S {
  return s.extraRepos || !s.parentSessionId ? s : (parent(s.parentSessionId) ?? s);
}

/** Is a card or a session of these repositories listed under this project: only when it is
 *  its one repository — a multi-repo one is the workspace's. */
export function listedUnder(ids: readonly string[], projectId: string): boolean {
  return ids.length === 1 && ids[0] === projectId;
}

/** A card or a session of several repositories, one of them this project: what a project's
 *  scope leaves out and points to its workspace for. */
export function sharedWith(ids: readonly string[], projectId: string): boolean {
  return ids.length > 1 && ids.includes(projectId);
}

/** «FE · BE»: the names of a card's or a session's repositories, as its label. */
export function repoNames(ids: readonly string[], nameOf: (id: string) => string): string {
  return ids.map(nameOf).filter(Boolean).join(' · ');
}

/**
 * The project a session's browser, device, live preview and tester follow (core
 * previewProjectId): its own, or for a multi-repo session — and a discussion, review or tester
 * of one — the repository its preview runs from (decision 7).
 */
export function previewProjectOf(s: Session, sessions: readonly Session[], projects: readonly Project[]): Project | undefined {
  const owner = sessionOwner(s, (id) => sessions.find((x) => x.id === id));
  const id = previewProjectId(owner, (projectId) => projects.find((p) => p.id === projectId)?.platform);
  return projects.find((p) => p.id === id);
}

/**
 * The rows «Репозиторії» offers — options of a multi-select (KSelect). All of a card's
 * repositories are projects of one workspace, so the list is that workspace's: the one the picked
 * projects belong to, else — nothing picked yet — `workspaceId` (the scope the form opened in),
 * else every project, which narrows to one workspace with the first pick. A picked project the
 * list cannot place in a workspace (a local-only one, one deleted since) offers nothing beside
 * itself, and any picked id stays offered so it can be unpicked. A project not bound on this
 * machine is marked, not withheld: a card may be filed for it, only the launch refuses it.
 * `anyWorkspace` (a form opened for any project, as «Перенесення фічі»'s): the list never narrows,
 * so a wrong pick can be replaced by another workspace's project (pickRepos), and each row names
 * its workspace — two workspaces often hold a «BE» each.
 */
export function repoOptions(args: {
  projects: readonly RepoChoice[];
  picked: readonly string[];
  workspaceId?: string | undefined;
  anyWorkspace?: boolean | undefined;
  workspaceName?: ((id: string) => string | undefined) | undefined;
  nameOf: (id: string) => string;
  bound: (id: string) => boolean;
  t: Translate;
}): { value: string; label: string }[] {
  const { projects, picked, anyWorkspace, nameOf, bound, t } = args;
  const known = new Map(projects.map((p) => [p.id, p] as const));
  const workspaceId = anyWorkspace ? undefined : picked.length ? picked.map((id) => known.get(id)?.workspaceId).find(Boolean) : args.workspaceId;
  const offered = picked.length && !workspaceId && !anyWorkspace ? [] : projects.filter((p) => !workspaceId || p.workspaceId === workspaceId);
  const strays = picked.filter((id) => !offered.some((p) => p.id === id)).map((id): RepoChoice => known.get(id) ?? { id, name: nameOf(id) });
  const nameIn = (p: RepoChoice): string => {
    const ws = anyWorkspace && p.workspaceId ? args.workspaceName?.(p.workspaceId) : undefined;
    return ws ? t('repos.inWorkspace', { project: p.name, workspace: ws }) : p.name;
  };
  return [...offered, ...strays].map((p) => ({ value: p.id, label: bound(p.id) ? nameIn(p) : t('repos.notBound', { project: nameIn(p) }) }));
}

/**
 * The repositories after a change in «Репозиторії» (`next`, the select's new values). An
 * investigation and a feature port work in one repository: a new pick replaces the old one. All
 * of a card's repositories are one workspace's: a pick from another workspace — offered only by a
 * form opened for any project — replaces the picks instead of joining them.
 */
export function pickRepos(
  prev: readonly string[],
  next: readonly string[],
  opts: { single: boolean; workspaceOf: (id: string) => string | undefined },
): string[] {
  const added = next.find((id) => !prev.includes(id));
  if (opts.single) return [added ?? next[0]!];
  if (added && prev.length && opts.workspaceOf(added) !== opts.workspaceOf(prev[0]!)) return [added];
  return [...next];
}
