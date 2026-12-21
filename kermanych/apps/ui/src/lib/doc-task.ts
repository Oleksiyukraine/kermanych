import type { DocReference } from '@kermanych/cloud';
import { DESIGN_SCREENS_DIR, designDirOf, designReadmePath, docsLayoutKind, type HandoverDoc, type Platform } from '@kermanych/core';

// «Задача з документа» (composables/useDocTaskRequest.ts): a document of a running session
// becomes a card. The rules that decide WHICH documents, WHERE the card goes and WHAT it carries
// live here, so the «Документація» tab, the Дизайн page and the task form agree on them.

// A design folder's own README — the one document a design session is judged by — and not
// another Markdown file the folder happens to hold.
export function isDesignReadme(path: string): boolean {
  const dir = designDirOf(path);
  return !!dir && path === designReadmePath(dir);
}

// The documents «Задача →» and the task form's «Документ» are offered for: any Markdown under
// `docs/` (docs/specs/2026-12-15-task-from-doc-picker.md, decision 2). An API request or a
// handoff goes to the other side's project with its framing; a design README goes to whoever
// implements the screen (docs/specs/2026-10-29-design-tab.md, «From design to implementation»);
// any other document goes as it is.
export function canTaskFromDoc(path: string): boolean {
  return /^docs\/.+\.mdx?$/i.test(path);
}

// Whether a document is addressed to a project of this platform: a handoff to a client (web or
// mobile), an API request to a back end. Any other document is addressed to nobody in particular.
export function docAddressedTo(path: string, platform: Platform | null | undefined): boolean {
  const framing = docTaskFraming(path);
  if (framing === 'handoff') return platform === 'web' || platform === 'mobile';
  return framing === 'apiRequest' && platform === 'backend';
}

// The title the dialog proposes: the document's first heading, else its file name without the
// date prefix — for a design README, whose file name says nothing, the folder's name.
export function docTaskTitle(path: string, content: string): string {
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
  if (heading) return heading;
  const named = isDesignReadme(path) ? designDirOf(path)! : path;
  return (named.split('/').pop() ?? named).replace(/\.[^.]+$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
}

// The projects the card may go to, in the order the picker lists them (the first is the
// default). A handoff or an API request is for the OTHER side, so the session's own project is
// not offered, and the projects of the opposite role come first
// (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13): a handoff describes what a back end
// built, so it goes to a web or mobile project; an API request is what a client needs, so it
// goes to a back end. A design is usually implemented where it was drawn, so its own project
// comes first and the rest of the workspace stays selectable.
export function docTaskTargets<P extends { id: string; workspaceId: string; platform?: Platform | null | undefined }>(
  projects: readonly P[],
  home: { id: string; workspaceId: string },
  path: string,
): P[] {
  const others = projects.filter((p) => p.workspaceId === home.workspaceId && p.id !== home.id);
  // A design, and any document that is neither a handoff nor a request, is usually worked on
  // where it was written: its own project first, the rest of the workspace selectable.
  if (!docTaskFraming(path)) {
    const own = projects.find((p) => p.id === home.id);
    return own ? [own, ...others] : others;
  }
  const wanted = (p: P): boolean => docAddressedTo(path, p.platform);
  return [...others.filter(wanted), ...others.filter((p) => !wanted(p))];
}

// ── The task form's «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md) ─────────────────

/**
 * One document on the form, as a chip over «Завдання» (decision 3). `folder`: a finished
 * multi-repo session lists its documents by the repository's folder only; the read tells the
 * project then. `content` is `undefined` while the document is read; `error` says why it was not.
 */
export type DocChip = {
  key: string;
  doc: HandoverDoc;
  folder?: string | undefined;
  content?: string | undefined;
  sha?: string | undefined;
  error?: string | undefined;
};

/** One document in the picker, and the cards that already took it (decision 6). */
export type DocPick = HandoverDoc & { key: string; takenBy: DocReference[] };

/** Which document, read from where: the same file of a session and of the base are two picks. */
export function docKey(d: Pick<HandoverDoc, 'projectId' | 'path' | 'from'>): string {
  return `${d.projectId}\n${d.path}\n${d.from.kind === 'session' ? d.from.sessionId : 'base'}`;
}

// The cards that took a document (decision 9): it is in a card's `source`, or its path is named
// in the card's description, as the cards written by hand name it. `except`: the card of the
// session that wrote it, which names its own document without taking it.
export function docTakenBy(refs: readonly DocReference[], projectId: string, path: string, except?: string): DocReference[] {
  return docTakers(refs, [path])(projectId, path, except);
}

// docTakenBy's rule for a whole list of paths at once. A workspace holds up to a thousand cards,
// many carrying whole documents in their descriptions, against hundreds of paths: searched for
// path by path, they held the task form's thread for up to a second. Here each description is
// read once — at every place a path's first characters stand, each length a path of that head
// comes in is looked up — which finds exactly the paths `includes` would.
const PATH_HEAD = 5;
export function docTakers(refs: readonly DocReference[], paths: Iterable<string>): (projectId: string, path: string, except?: string) => DocReference[] {
  const wanted = new Set(paths);
  wanted.delete('');
  const heads = new Map<string, Set<number>>();
  for (const p of wanted) {
    const head = p.slice(0, PATH_HEAD);
    heads.set(head, (heads.get(head) ?? new Set()).add(p.length));
  }
  // Per path, the cards that name it in their description or their source, in the order of `refs`.
  const byPath = new Map<string, { ref: DocReference; named: boolean }[]>();
  for (const ref of refs) {
    const text = ref.description;
    const hits = new Map<string, boolean>();
    for (const [head, lengths] of heads)
      for (let at = text.indexOf(head); at !== -1; at = text.indexOf(head, at + 1))
        for (const n of lengths) {
          const p = text.slice(at, at + n);
          if (wanted.has(p)) hits.set(p, true);
        }
    for (const s of ref.source ?? []) if (wanted.has(s.doc) && !hits.has(s.doc)) hits.set(s.doc, false);
    for (const [p, named] of hits) {
      const takers = byPath.get(p);
      if (takers) takers.push({ ref, named });
      else byPath.set(p, [{ ref, named }]);
    }
  }
  return (projectId, path, except) =>
    (byPath.get(path) ?? [])
      .filter(({ ref, named }) => ref.id !== except && (named || !!ref.source?.some((s) => s.projectId === projectId && s.doc === path)))
      .map(({ ref }) => ref);
}

// A merged or finished session's document that the default branch holds as well is offered once,
// from the base; a session still at work keeps its own copy beside the base's, which may differ.
function withoutStaleCopies(docs: readonly HandoverDoc[]): HandoverDoc[] {
  const onBase = new Set(docs.filter((d) => d.from.kind === 'base').map((d) => `${d.projectId}\n${d.path}`));
  return docs.filter((d) => !(d.from.kind === 'session' && d.from.finished && onBase.has(`${d.projectId}\n${d.path}`)));
}

// Newest first: handoffs and requests are named by date, so the file name orders them.
const newestFirst = (a: DocPick, b: DocPick): number =>
  (b.path.split('/').pop() ?? '').localeCompare(a.path.split('/').pop() ?? '') || a.key.localeCompare(b.key);

/**
 * The picker's two groups (decisions 2 and 6). `here`: handoffs and API requests of the other
 * repositories of the workspace addressed to a repository of the card — those not yet taken
 * first, newest first. `rest`: every other document, which the search finds. `repos`: the card's
 * repositories with their platforms.
 */
export function handoverGroups(
  docs: readonly HandoverDoc[],
  repos: readonly { id: string; platform?: Platform | null | undefined }[],
  refs: readonly DocReference[],
): { here: DocPick[]; rest: DocPick[] } {
  const listed = withoutStaleCopies(docs);
  const takenBy = docTakers(refs, listed.map((d) => d.path));
  const picks = listed.map((d) => ({ ...d, key: docKey(d), takenBy: takenBy(d.projectId, d.path) }));
  const forHere = (d: DocPick): boolean => !repos.some((r) => r.id === d.projectId) && repos.some((r) => docAddressedTo(d.path, r.platform));
  const here = picks.filter(forHere).sort((a, b) => Number(a.takenBy.length > 0) - Number(b.takenBy.length > 0) || newestFirst(a, b));
  return { here, rest: picks.filter((d) => !forHere(d)).sort(newestFirst) };
}

// The documents of the list whose path the task text names, not yet on the card (decision 7):
// what «Підтягнути як документ» offers. One per document — the base's copy when there is one.
export function docsNamedIn(text: string, docs: readonly HandoverDoc[], chosen: readonly Pick<HandoverDoc, 'projectId' | 'path'>[]): HandoverDoc[] {
  const out = new Map<string, HandoverDoc>();
  for (const d of withoutStaleCopies(docs)) {
    const id = `${d.projectId}\n${d.path}`;
    if (!text.includes(d.path) || chosen.some((c) => c.projectId === d.projectId && c.path === d.path)) continue;
    if (!out.has(id) || d.from.kind === 'base') out.set(id, d);
  }
  return [...out.values()];
}

// The paragraph the card's description gets for the agent on the other side
// (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md): an API request binds by its
// requirements and only proposes its contract; a handoff's contract is built, its client advice is
// not binding. A design README gets none — its prototype and screenshots are the specification.
export type DocTaskFraming = 'apiRequest' | 'handoff';
export function docTaskFraming(path: string): DocTaskFraming | undefined {
  const kind = docsLayoutKind(path);
  if (kind === 'api-request') return 'apiRequest';
  if (kind === 'handoff') return 'handoff';
  return undefined;
}

// Whether the dialog offers «Глибокий аналіз», and ticked or not: on for an API request, so the
// backend checks the proposal against its architecture before building; off for a handoff, whose
// contract is already fact; not offered for a design README. Undefined means no checkbox.
export function docTaskDeepAnalysis(path: string): boolean | undefined {
  const framing = docTaskFraming(path);
  return framing === undefined ? undefined : framing === 'apiRequest';
}

// Where a design README's screenshots sit: `<designDir>/screens`. Undefined for any other
// document — only a design card carries images.
export function docTaskScreensDir(path: string): string | undefined {
  return isDesignReadme(path) ? `${designDirOf(path)!}/${DESIGN_SCREENS_DIR}` : undefined;
}

// «Джерело» of a card filed from a document (docs/specs/2026-12-05-multi-repo-tasks.md, decision
// 14), as «Сесія» and the task form show it: the project, the session's branch, the document
// and the commit it was at.
export function taskSourceLabel(
  source: { projectId: string; branch: string; doc: string; sha?: string | undefined },
  nameOf: (id: string) => string,
): string {
  return `${nameOf(source.projectId)} · ${source.branch} · ${source.doc}${source.sha ? ` (${source.sha})` : ''}`;
}
