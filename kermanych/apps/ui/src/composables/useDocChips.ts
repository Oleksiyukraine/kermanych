// The documents a task form carries (docs/specs/2026-12-15-task-from-doc-picker.md, decisions 3, 5
// and 18): each is read when it is added — from its project's default branch, or from the session
// that wrote it — and shown as a chip over «Завдання». On «Створити» every one becomes a section
// of the card's description, after the operator's own text: where it is (project, branch, file,
// commit, pull request, whether that branch is still worked on), the framing that says what in it
// binds the other side, and its text. The card's `source` names them all.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { TaskSource } from '@kermanych/cloud';
import type { HandoverDoc } from '@kermanych/core';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { api } from '../lib/api';
import { docKey, docTaskFraming, type DocChip } from '../lib/doc-task';
import { errorText } from './useAsyncAction';

// What a draft keeps of a chip: which document, never its text (decision 18).
type StoredChip = { doc: HandoverDoc; folder?: string };

// A draft is device-local JSON: one written by another version, or edited, is not trusted.
function isStoredChip(v: unknown): v is StoredChip {
  if (!v || typeof v !== 'object' || !('doc' in v)) return false;
  const doc: unknown = v.doc;
  if (!doc || typeof doc !== 'object' || !('projectId' in doc) || !('path' in doc) || !('from' in doc)) return false;
  const from: unknown = doc.from;
  return typeof doc.projectId === 'string' && typeof doc.path === 'string' && !!from && typeof from === 'object' && 'kind' in from && 'branch' in from;
}

export function useDocChips() {
  const { t } = useI18n();
  const store = useOrchestrator();
  const projects = useProjects();
  const chips = ref<DocChip[]>([]);
  // Reads of an earlier set are dropped once the set was replaced (another open, a draft).
  let generation = 0;

  function projectName(id: string): string {
    return projects.byId.get(id)?.name ?? store.projects.find((p) => p.id === id)?.name ?? t('taskEditor.unknownProject');
  }

  /** Reads a document as a chip; a refusal is the chip's `error`, never a throw. */
  async function readChip(doc: HandoverDoc, folder?: string): Promise<DocChip> {
    try {
      const from = doc.from;
      const read =
        from.kind === 'base'
          ? await api.baseDoc(doc.projectId, doc.path)
          : await api.sessionDoc(from.sessionId, folder ? `${folder}/${doc.path}` : doc.path, folder ? undefined : doc.projectId);
      if (read.binary || read.truncated) throw new Error(t('agents.docTask.unreadable'));
      const known = { ...doc, projectId: read.projectId };
      return { key: docKey(known), doc: known, content: read.content, ...(read.sha ? { sha: read.sha } : {}) };
    } catch (e) {
      return { key: docKey(doc), doc, ...(folder ? { folder } : {}), error: errorText(e) };
    }
  }

  function put(chip: DocChip): void {
    const at = chips.value.findIndex((c) => c.key === chip.key);
    if (at === -1) chips.value = [...chips.value, chip];
    else chips.value = chips.value.map((c, i) => (i === at ? chip : c));
  }

  /** Adds a document and reads it; `then` gets the chip once it is read (the title, the mode). */
  async function add(doc: HandoverDoc, then?: (chip: DocChip) => void): Promise<void> {
    const key = docKey(doc);
    if (chips.value.some((c) => c.key === key)) return;
    const gen = generation;
    put({ key, doc });
    const chip = await readChip(doc);
    if (gen !== generation || !chips.value.some((c) => c.key === key)) return;
    put(chip);
    if (!chip.error) then?.(chip);
  }

  function remove(key: string): void {
    chips.value = chips.value.filter((c) => c.key !== key);
  }

  /** A fresh set: an open, or a draft's documents read again. */
  function reset(next: DocChip[] = []): void {
    generation += 1;
    chips.value = next;
  }

  /** The draft's value of the set ('' for none) and back (decision 18). */
  function stored(): string {
    return chips.value.length ? JSON.stringify(chips.value.map((c): StoredChip => ({ doc: c.doc, ...(c.folder ? { folder: c.folder } : {}) }))) : '';
  }
  function restore(value: string): void {
    let list: StoredChip[] = [];
    try {
      const parsed: unknown = value ? JSON.parse(value) : [];
      list = Array.isArray(parsed) ? parsed.filter(isStoredChip) : [];
    } catch {
      /* a draft of another shape: no documents */
    }
    reset(list.map((s) => ({ key: docKey(s.doc), doc: s.doc, ...(s.folder ? { folder: s.folder } : {}) })));
    const gen = generation;
    for (const s of list)
      void readChip(s.doc, s.folder).then((chip) => {
        if (gen === generation) put({ ...chip, key: docKey(s.doc) });
      });
  }

  const reading = computed(() => chips.value.some((c) => c.content === undefined && !c.error));
  const ready = computed(() => chips.value.filter((c): c is DocChip & { content: string } => c.content !== undefined));

  // The pull request of the branch a session's document is on, when it has one.
  function prOf(doc: HandoverDoc): string | undefined {
    if (doc.from.kind !== 'session') return undefined;
    const sessionId = doc.from.sessionId;
    const s = store.sessions.find((x) => x.id === sessionId);
    return doc.projectId === s?.projectId ? s.prUrl : s?.extraRepos?.find((r) => r.projectId === doc.projectId)?.prUrl;
  }

  // One document's section of the description: where it is, what binds, its text.
  function section(chip: DocChip & { content: string }): string {
    const { doc } = chip;
    const pr = prOf(doc);
    const origin = [
      t('agents.docTask.origin', {
        project: projectName(doc.projectId),
        branch: doc.from.branch,
        path: doc.path,
        commit: chip.sha ? t('agents.docTask.originCommit', { sha: chip.sha }) : '',
      }),
      ...(pr ? [t('agents.docTask.originPr', { url: pr })] : []),
      t(doc.from.kind === 'base' ? 'agents.docTask.originBase' : doc.from.finished ? 'agents.docTask.originFinished' : 'agents.docTask.originOpen'),
    ].join(' ');
    const framing = docTaskFraming(doc.path);
    return [origin, ...(framing ? [t(`agents.docTask.framing.${framing}`)] : []), chip.content.trim()].join('\n\n');
  }

  /** The card's description: the operator's text, then every document read (decision 5). */
  function description(own: string): string {
    return [own.trim(), ...ready.value.map(section)].filter(Boolean).join('\n\n---\n\n');
  }

  /** The card's `source`: every document read, in order. */
  function sources(): TaskSource[] {
    return ready.value.map(({ doc, sha }) => {
      const from = doc.from;
      const s = from.kind === 'session' ? store.sessions.find((x) => x.id === from.sessionId) : undefined;
      return { projectId: doc.projectId, branch: from.branch, doc: doc.path, ...(s?.taskId ? { taskId: s.taskId } : {}), ...(sha ? { sha } : {}) };
    });
  }

  return { chips, ready, reading, readChip, add, put, remove, reset, stored, restore, description, sources, projectName };
}
