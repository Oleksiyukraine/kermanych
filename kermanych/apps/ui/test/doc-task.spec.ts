import { describe, expect, it } from 'vitest';
import type { DocReference } from '@kermanych/cloud';
import type { HandoverDoc } from '@kermanych/core';
import {
  canTaskFromDoc,
  docsNamedIn,
  docTakenBy,
  docTaskDeepAnalysis,
  docTaskFraming,
  docTaskScreensDir,
  docTaskTargets,
  docTaskTitle,
  handoverGroups,
  isDesignReadme,
} from '../src/lib/doc-task';

const README = 'docs/design/2026-10-29-orders-list/README.md';

describe('isDesignReadme', () => {
  it('is the README directly in a design folder', () => expect(isDesignReadme(README)).toBe(true));
  it('is not another file of the folder', () =>
    expect(isDesignReadme('docs/design/2026-10-29-orders-list/notes.md')).toBe(false));
  it('is not a README nested deeper in the folder', () =>
    expect(isDesignReadme('docs/design/2026-10-29-orders-list/screens/README.md')).toBe(false));
  it('is not a README directly under docs/design', () => expect(isDesignReadme('docs/design/README.md')).toBe(false));
});

// docs/specs/2026-12-15-task-from-doc-picker.md, decision 2: any Markdown under docs/.
describe('canTaskFromDoc', () => {
  it('offers an API request, a handoff, a design README and any other Markdown under docs/', () => {
    expect(canTaskFromDoc('docs/api-requests/2026-10-01-orders.md')).toBe(true);
    expect(canTaskFromDoc('docs/handoffs/2026-10-01-orders.md')).toBe(true);
    expect(canTaskFromDoc(README)).toBe(true);
    expect(canTaskFromDoc('docs/research/2026-12-14-test-fixes-task.md')).toBe(true);
  });
  it('does not offer a screenshot of a design, nor a file outside docs/', () => {
    expect(canTaskFromDoc('docs/design/2026-10-29-orders-list/screens/list-empty@390.png')).toBe(false);
    expect(canTaskFromDoc('README.md')).toBe(false);
    expect(canTaskFromDoc('research/2026-12-14-task.md')).toBe(false);
  });
});

// docs/specs/2026-12-15-task-from-doc-picker.md, decisions 2, 6, 7 and 9.
describe('the task form\'s «Документ»', () => {
  const base = (projectId: string, path: string): HandoverDoc => ({ projectId, path, from: { kind: 'base', branch: 'dev', sha: 'abc' } });
  const session = (projectId: string, path: string, finished: boolean): HandoverDoc => ({
    projectId,
    path,
    from: { kind: 'session', sessionId: 's1', branch: 'feature/x', title: 'X', finished },
  });
  const ref = (id: string, patch: Partial<DocReference>): DocReference => ({ id, projectId: 'fe', title: id, status: 'backlog', description: '', ...patch });
  const fe = { id: 'fe', platform: 'web' as const };

  it('heads the list with the other side\'s handoffs for a client, not yet taken first, newest first; the rest waits for a search', () => {
    const docs = [
      base('be', 'docs/handoffs/2026-12-01-old.md'),
      base('be', 'docs/handoffs/2026-12-10-new.md'),
      base('be', 'docs/handoffs/2026-12-12-taken.md'),
      base('be', 'docs/api-requests/2026-12-11-req.md'),
      base('fe', 'docs/handoffs/2026-12-13-own.md'),
      base('be', 'docs/specs/2026-12-01-spec.md'),
    ];
    const refs = [ref('c1', { source: [{ projectId: 'be', branch: 'dev', doc: 'docs/handoffs/2026-12-12-taken.md' }] })];
    const { here, rest } = handoverGroups(docs, [fe], refs);
    expect(here.map((d) => d.path)).toEqual(['docs/handoffs/2026-12-10-new.md', 'docs/handoffs/2026-12-01-old.md', 'docs/handoffs/2026-12-12-taken.md']);
    expect(here[2]!.takenBy.map((r) => r.id)).toEqual(['c1']);
    // The card's own repository, a request for a back end and a spec are found by the search.
    expect(rest.map((d) => d.path).sort()).toEqual(['docs/api-requests/2026-12-11-req.md', 'docs/handoffs/2026-12-13-own.md', 'docs/specs/2026-12-01-spec.md']);
  });

  it('offers a finished session\'s document once, from the base, and keeps a running session\'s copy beside it', () => {
    const path = 'docs/handoffs/2026-12-10-new.md';
    const finished = handoverGroups([base('be', path), session('be', path, true)], [fe], []).here;
    expect(finished.map((d) => d.from.kind)).toEqual(['base']);
    const running = handoverGroups([base('be', path), session('be', path, false)], [fe], []).here;
    expect(running.map((d) => d.from.kind).sort()).toEqual(['base', 'session']);
  });

  it('counts a card as taking a document by its source or by the path in its description, but not the author\'s own card', () => {
    const path = 'docs/handoffs/2026-12-10-new.md';
    const refs = [
      ref('by-source', { source: [{ projectId: 'be', branch: 'dev', doc: path }] }),
      ref('by-hand', { description: `${path} — новий хендоф від бекенда, скажи чи зрозуміла задача` }),
      ref('other-repo', { source: [{ projectId: 'fe', branch: 'dev', doc: path }] }),
      ref('author', { description: `Write ${path}` }),
    ];
    expect(docTakenBy(refs, 'be', path, 'author').map((r) => r.id)).toEqual(['by-source', 'by-hand']);
  });

  it('finds every path a description names wherever it stands, a path inside a longer one too, as the list is read at once', () => {
    const short = 'docs/a.md';
    const long = 'docs/a.md.bak/docs/handoffs/2026-12-10-new.md';
    const inner = 'docs/handoffs/2026-12-10-new.md';
    const docs = [base('be', short), base('be', long), base('be', inner), base('be', 'docs/handoffs/2026-12-11-none.md')];
    const refs = [
      ref('nested', { description: `see ../plat-back-end/${long}` }),
      ref('short-only', { description: `${short}x` }),
      ref('source-other-repo', { source: [{ projectId: 'fe', branch: 'dev', doc: inner }] }),
    ];
    const taken = Object.fromEntries(handoverGroups(docs, [], refs).rest.map((d) => [d.path, d.takenBy.map((r) => r.id)]));
    expect(taken).toEqual({ [short]: ['nested', 'short-only'], [long]: ['nested'], [inner]: ['nested'], 'docs/handoffs/2026-12-11-none.md': [] });
    for (const d of docs) expect(taken[d.path]).toEqual(refs.filter((r) => r.description.includes(d.path)).map((r) => r.id));
  });

  it('offers to take a path the text names, once, unless the card has it already', () => {
    const path = 'docs/handoffs/2026-12-10-new.md';
    const docs = [session('be', path, false), base('be', path), base('be', 'docs/handoffs/other.md')];
    const text = `../plat-back-end/${path} — вот новий хендоф`;
    expect(docsNamedIn(text, docs, [])).toEqual([base('be', path)]);
    expect(docsNamedIn(text, docs, [{ projectId: 'be', path }])).toEqual([]);
  });
});

describe('docTaskTitle', () => {
  it('takes the first heading', () => expect(docTaskTitle(README, 'intro\n# Orders list\n## Screens')).toBe('Orders list'));
  it('falls back to the file name without the date', () =>
    expect(docTaskTitle('docs/handoffs/2026-10-01-orders-api.md', 'no heading')).toBe('orders-api'));
  it('falls back to the folder name for a design README', () =>
    expect(docTaskTitle(README, 'no heading')).toBe('orders-list'));
});

describe('docTaskTargets', () => {
  const home = { id: 'fe', workspaceId: 'w1' };
  const projects = [
    { id: 'api', workspaceId: 'w1' },
    { id: 'fe', workspaceId: 'w1' },
    { id: 'other', workspaceId: 'w2' },
    { id: 'mobile', workspaceId: 'w1' },
  ];
  // A workspace whose projects say what they are: the session's own back end, an admin with no
  // platform set, a web front end, a mobile app and a second back end.
  const typed = [
    { id: 'be', workspaceId: 'w1', platform: 'backend' as const },
    { id: 'admin', workspaceId: 'w1', platform: null },
    { id: 'web', workspaceId: 'w1', platform: 'web' as const },
    { id: 'app', workspaceId: 'w1', platform: 'mobile' as const },
    { id: 'be2', workspaceId: 'w1', platform: 'backend' as const },
  ];

  it('offers only the other projects of the workspace for a handoff', () =>
    expect(docTaskTargets(projects, home, 'docs/handoffs/x.md').map((p) => p.id)).toEqual(['api', 'mobile']));
  it('puts the own project first for a design, the rest of the workspace after it', () =>
    expect(docTaskTargets(projects, home, README).map((p) => p.id)).toEqual(['fe', 'api', 'mobile']));
  it('puts the own project first for any other document too', () =>
    expect(docTaskTargets(projects, home, 'docs/research/x-task.md').map((p) => p.id)).toEqual(['fe', 'api', 'mobile']));
  it('puts the clients first for a handoff: it describes what a back end built', () =>
    expect(docTaskTargets(typed, { id: 'be', workspaceId: 'w1' }, 'docs/handoffs/x.md').map((p) => p.id)).toEqual(['web', 'app', 'admin', 'be2']));
  it('puts the back ends first for an API request: it is what a client needs', () =>
    expect(docTaskTargets(typed, { id: 'web', workspaceId: 'w1' }, 'docs/api-requests/x.md').map((p) => p.id)).toEqual(['be', 'be2', 'admin', 'app']));
});

describe('docTaskScreensDir', () => {
  it('is the folder screens/ for a design README', () =>
    expect(docTaskScreensDir(README)).toBe('docs/design/2026-10-29-orders-list/screens'));
  it('is undefined for any other document', () => expect(docTaskScreensDir('docs/handoffs/x.md')).toBeUndefined());
});

// What the other side is told binds it, and how it starts
// (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md, decisions 3–5).
describe('docTaskFraming and docTaskDeepAnalysis', () => {
  it('frames an API request and offers deep analysis ticked', () => {
    expect(docTaskFraming('docs/api-requests/2026-10-01-orders.md')).toBe('apiRequest');
    expect(docTaskDeepAnalysis('docs/api-requests/2026-10-01-orders.md')).toBe(true);
  });
  it('frames a handoff and offers deep analysis clear', () => {
    expect(docTaskFraming('docs/handoffs/2026-10-01-orders.md')).toBe('handoff');
    expect(docTaskDeepAnalysis('docs/handoffs/2026-10-01-orders.md')).toBe(false);
  });
  it('leaves a design README as it is: no framing, no checkbox', () => {
    expect(docTaskFraming(README)).toBeUndefined();
    expect(docTaskDeepAnalysis(README)).toBeUndefined();
  });
});
