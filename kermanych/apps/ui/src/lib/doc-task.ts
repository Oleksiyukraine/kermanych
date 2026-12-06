import { DESIGN_SCREENS_DIR, designDirOf, designReadmePath, docsLayoutKind, type Platform } from '@kermanych/core';

// «Задача з документа» (components/docs/DocTaskDialog.vue): a document of a running session
// becomes a card. The rules that decide WHICH documents, WHERE the card goes and WHAT it carries
// live here, so the «Документація» tab, the Дизайн page and the dialog agree on them.

// A design folder's own README — the one document a design session is judged by — and not
// another Markdown file the folder happens to hold.
export function isDesignReadme(path: string): boolean {
  const dir = designDirOf(path);
  return !!dir && path === designReadmePath(dir);
}

// The documents «Задача →» is offered for: an API request or a handoff goes to the other side's
// project; a design README goes to whoever implements the screen
// (docs/specs/2026-10-29-design-tab.md, «From design to implementation»).
export function canTaskFromDoc(path: string): boolean {
  const kind = docsLayoutKind(path);
  return kind === 'api-request' || kind === 'handoff' || isDesignReadme(path);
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
  if (isDesignReadme(path)) {
    const own = projects.find((p) => p.id === home.id);
    return own ? [own, ...others] : others;
  }
  const handoff = docTaskFraming(path) === 'handoff';
  const wanted = (p: P): boolean => (handoff ? p.platform === 'web' || p.platform === 'mobile' : p.platform === 'backend');
  return [...others.filter(wanted), ...others.filter((p) => !wanted(p))];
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
// 14), as «Сесія» and the card editor show it: the project, the session's branch, the document
// and the commit it was at.
export function taskSourceLabel(
  source: { projectId: string; branch: string; doc: string; sha?: string | undefined },
  nameOf: (id: string) => string,
): string {
  return `${nameOf(source.projectId)} · ${source.branch} · ${source.doc}${source.sha ? ` (${source.sha})` : ''}`;
}
