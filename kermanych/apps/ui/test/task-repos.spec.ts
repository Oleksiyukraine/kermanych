import { describe, expect, it } from 'vitest';
import type { Project, Session } from '@kermanych/core';
import { listedUnder, pickRepos, previewProjectOf, repoNames, repoOptions, sessionRepoIds, sharedWith, taskRepoIds, type RepoChoice } from '../src/lib/task-repos';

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

  // Decision 4 as amended on 2026-12-07: a task of several repositories is the workspace's.
  it('lists a task under a project only when it is its one repository, and counts it as shared otherwise', () => {
    expect(listedUnder(['fe'], 'fe')).toBe(true);
    expect(listedUnder(['fe', 'be'], 'fe')).toBe(false);
    expect(listedUnder(['be'], 'fe')).toBe(false);
    expect(sharedWith(['fe', 'be'], 'be')).toBe(true);
    expect(sharedWith(['fe'], 'fe')).toBe(false);
    expect(sharedWith(['fe', 'be'], 'other')).toBe(false);
  });

  // Decision 7: the «Браузер» tab, the device and the tester follow the previewed repository.
  it('gives a multi-repo session, and its tester, the project of the repository its preview runs from', () => {
    const rows = [{ id: 'be', name: 'shop-api', platform: 'backend' }, { id: 'fe', name: 'shop-web', platform: 'web' }] as Project[];
    const agent = { id: 's1', projectId: 'be', extraRepos: [{ projectId: 'fe', worktreePath: '/w/fe' }] } as Session;
    const tester = { id: 't1', projectId: 'be', parentSessionId: 's1' } as Session;
    expect(previewProjectOf(agent, [agent, tester], rows)?.id).toBe('fe');
    expect(previewProjectOf(tester, [agent, tester], rows)?.id).toBe('fe');
    expect(previewProjectOf({ id: 's2', projectId: 'be' } as Session, [], rows)?.id).toBe('be');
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

  // docs/specs/2026-12-15-feature-port-guide.md, decision 8 as amended on 2026-12-16.
  it('keeps every workspace offered, each row naming its workspace, in a form opened for any project', () => {
    const rows = repoOptions({ projects, picked: ['be'], anyWorkspace: true, workspaceName: (id) => ({ w1: 'Shop', w2: 'Blog' })[id], nameOf, bound: (id) => id !== 'other', t: (key, p) => `${key}:${String(p?.project)}/${String(p?.workspace)}` });
    expect(rows).toEqual([
      { value: 'fe', label: 'repos.inWorkspace:shop-web/Shop' },
      { value: 'be', label: 'repos.inWorkspace:shop-api/Shop' },
      { value: 'other', label: 'repos.notBound:repos.inWorkspace:blog/Blog/undefined' },
    ]);
  });

  it('marks a project not bound on this machine instead of withholding it', () => {
    const rows = repoOptions({ projects, picked: ['fe'], nameOf, bound: (id) => id === 'fe', t });
    expect(rows).toEqual([
      { value: 'fe', label: 'shop-web' },
      { value: 'be', label: 'repos.notBound:shop-api' },
    ]);
  });
});

describe('pickRepos', () => {
  const workspaceOf = (id: string): string | undefined => projects.find((p) => p.id === id)?.workspaceId;

  it('adds a project of the same workspace beside the picked ones', () => {
    expect(pickRepos(['fe'], ['fe', 'be'], { single: false, workspaceOf })).toEqual(['fe', 'be']);
    expect(pickRepos(['fe', 'be'], ['be'], { single: false, workspaceOf })).toEqual(['be']);
  });

  it('replaces the picks with a project of another workspace', () => {
    expect(pickRepos(['fe', 'be'], ['fe', 'be', 'other'], { single: false, workspaceOf })).toEqual(['other']);
    expect(pickRepos(['other'], ['other', 'fe'], { single: false, workspaceOf })).toEqual(['fe']);
  });

  it('keeps one repository for an investigation or a feature port', () => {
    expect(pickRepos(['fe'], ['fe', 'be'], { single: true, workspaceOf })).toEqual(['be']);
  });
});
