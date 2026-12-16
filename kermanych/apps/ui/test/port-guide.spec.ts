import { describe, expect, it } from 'vitest';
import type { PortGuideVersion, TranscriptEntry } from '@kermanych/core';
import { matchPortGuides, portGuideTaskRequest } from '../src/lib/port-guide';
import { newTaskFields, taskInsertFromFields } from '../src/lib/task-editor';

// docs/specs/2026-12-15-feature-port-guide.md, decisions 4 and 8.

function call(id: string, status: 'pending' | 'ok' | 'error', tool = 'submit_port_guide'): TranscriptEntry {
  return { kind: 'tool', id, at: 0, tool, status };
}
function version(n: number): PortGuideVersion {
  return { version: n, title: `Guide ${n}`, markdown: `# Guide ${n}`, createdAt: '2026-12-15T10:00:00.000Z', hits: [], review: { state: 'running' } };
}

describe('the guide calls in «Лог»', () => {
  it('matches the successful calls to the versions from the end, skipping refused and running ones', () => {
    const entries = [call('1', 'ok'), call('x', 'error'), call('2', 'ok'), call('3', 'ok'), call('p', 'pending')];
    const map = matchPortGuides(entries, [version(1), version(2), version(3)]);
    expect([...map].map(([id, v]) => [id, v.version])).toEqual([
      ['3', 3],
      ['2', 2],
      ['1', 1],
    ]);
  });

  it('lines a compacted transcript up with the latest versions', () => {
    // `/compact` dropped the first two calls: the remaining one is the last version.
    const map = matchPortGuides([call('late', 'ok')], [version(1), version(2), version(3)]);
    expect(map.get('late')?.version).toBe(3);
    expect(map.size).toBe(1);
    // More calls than versions: the earliest call has none.
    const more = matchPortGuides([call('a', 'ok'), call('b', 'ok')], [version(1)]);
    expect(more.get('b')?.version).toBe(1);
    expect(more.has('a')).toBe(false);
  });
});

describe('«Створити задачу →»', () => {
  const guide = { title: 'Assistant chat', markdown: '# Assistant chat\n\nSteps…' };
  const request = portGuideTaskRequest(guide, 'FRAMING');

  it('opens the form for any project: no repository, no workspace, no source', () => {
    expect(request.anyWorkspace).toBe(true);
    expect(request.workspaceId).toBeUndefined();
    expect(request.seed?.repos).toEqual([]);
    expect(request.insert).toBeUndefined();
    expect(request.repoChoices).toBeUndefined();
    expect(request.sourceNote).toBeUndefined();
  });

  it('starts the card as mine, with the title, the framing before the guide and deep analysis', () => {
    const f = newTaskFields(request.origin, request.seed!, undefined, 'u-me');
    expect(f).toMatchObject({ title: 'Assistant chat', text: 'FRAMING\n\n# Assistant chat\n\nSteps…', assigneeId: 'u-me', deepAnalysis: true, featurePort: false, repos: [] });
    const insert = taskInsertFromFields({ ...f, repos: ['target'] });
    expect(insert).toMatchObject({ projectId: 'target', deepAnalysis: true, assigneeId: 'u-me' });
    expect(insert).not.toHaveProperty('source');
    expect(insert).not.toHaveProperty('kind');
  });
});
