import { describe, expect, it } from 'vitest';
import { repoNames, repoOptions, sessionRepoIds, taskRepoIds, type RepoChoice } from '../src/lib/task-repos';

// docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1, 3 and 4.

const projects: RepoChoice[] = [
  { id: 'fe', name: 'shop-web', workspaceId: 'w1' },
  { id: 'be', name: 'shop-api', workspaceId: 'w1' },
  { id: 'other', name: 'blog', workspaceId: 'w2' },
];
const nameOf = (id: string): string => projects.find((p) => p.id === id)?.name ?? id;
const t = (key: string, params?: Record<string, unknown>): string => `${key}:${String(params?.project)}`;
const offered = (picked: string[], workspaceId?: string, list: readonly RepoChoice[] = projects, bound: (id: string) => boolean = () => true): string[] =>
  repoOptions({ projects: list, picked, workspaceId, nameOf, bound, t }).map((o) => o.value);

describe('the repositories of a card and of a session', () => {
  it('lists the one the row is filed under first, once', () => {
    expect(taskRepoIds({ projectId: 'fe' })).toEqual(['fe']);
    expect(taskRepoIds({ projectId: 'fe', linkedProjectIds: ['be', 'fe'] })).toEqual(['fe', 'be']);
    expect(sessionRepoIds({ projectId: 'fe' })).toEqual(['fe']);
    expect(sessionRepoIds({ projectId: 'fe', extraRepos: [{ projectId: 'be' }] })).toEqual(['fe', 'be']);
  });

  it('names them as equals', () => {
    expect(repoNames(['fe', 'be'], nameOf)).toBe('shop-web · shop-api');
  });
});

describe('repoOptions', () => {
  it('offers the projects of the workspace the form opened in while nothing is picked', () => {
    expect(offered([], 'w1')).toEqual(['fe', 'be']);
    expect(offered([])).toEqual(['fe', 'be', 'other']);
  });

  // All of a card's repositories are projects of one workspace: the first pick settles which.
  it('narrows to the workspace of what is picked, whatever the scope says', () => {
    expect(offered(['be'])).toEqual(['fe', 'be']);
    expect(offered(['other'], 'w1')).toEqual(['other']);
  });

  it('offers nothing beside a picked project it cannot place in a workspace', () => {
    // A project that lives only on this machine: the cloud list does not hold it.
    expect(offered(['local'], 'w1')).toEqual(['local']);
    // The same project in the offline stand-in list, where it has no workspace.
    expect(offered(['local'], undefined, [...projects, { id: 'local', name: 'scratch' }])).toEqual(['local']);
  });

  it('keeps a picked project of another workspace offered, so it can be unpicked', () => {
    expect(offered(['fe', 'other'])).toEqual(['fe', 'be', 'other']);
  });

  it('marks a project not bound on this machine instead of withholding it', () => {
    const rows = repoOptions({ projects, picked: ['fe'], nameOf, bound: (id) => id === 'fe', t });
    expect(rows).toEqual([
      { value: 'fe', label: 'shop-web' },
      { value: 'be', label: 'repos.notBound:shop-api' },
    ]);
  });
});
