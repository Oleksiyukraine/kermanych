// «Задача →» in a session's «Документація» (docs/specs/2026-12-08-unified-task-form.md, decision
// 10; docs/specs/2026-12-15-task-from-doc-picker.md, decision 14): the task form opens with the
// document as its first chip, read from the worktree — so an uncommitted one can go too — or from
// the session's branch once «Завершити» retired the worktree, or from the default branch once the
// merged branch is gone (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13). More documents
// can join it with «Документ»; the card remembers every one (`source`, decision 14).
// - An API request or a handoff goes to ANOTHER project of the same workspace, so the other side's
//   agent starts from it while this session keeps working; «Глибокий аналіз» is ticked for a
//   request (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md, decision 4).
// - A design README, and any other document, goes to its own project by default; a design's
//   screenshots become the card's images — the ones the design session marked as evidence, then an
//   older folder's `screens/*.png`, widest first (lib/design-screens.ts).
// Which documents, which projects and which framing are lib/doc-task.ts.
import { useI18n } from 'vue-i18n';
import { designDirOf, type Session } from '@kermanych/core';
import { useProjects } from 'stores/projects';
import { docTaskDeepAnalysis, docTaskScreensDir, docTaskTargets, docTaskTitle } from '../lib/doc-task';
import { readDesignScreens } from '../lib/design-screens';
import type { TaskEditorRequest } from '../lib/task-editor';
import { useDocChips } from './useDocChips';

/**
 * `repo`: the repository of a multi-repo session the document is in — its folder in the session
 * folder and its project's id (multi-repo spec, decision 7); `path` is the document's path inside
 * that repository. A finished session's card lists its documents by folder only: the api tells the
 * project then.
 */
export type DocTaskRepo = { id?: string | undefined; folder: string };

export function useDocTaskRequest(): (session: Session, path: string, repo?: DocTaskRepo) => TaskEditorRequest {
  const { t } = useI18n();
  const projects = useProjects();
  const { readChip } = useDocChips();

  return (s, path, repo) => {
    const folder = repo ? `${repo.folder}/` : '';
    const screensDir = docTaskScreensDir(path);
    const finished = (s.worktree && !s.worktreePath) || s.status === 'merged';
    return {
      origin: 'doc',
      heading: t('agents.docTask.title'),
      workspaceId: projects.byId.get(repo?.id ?? s.projectId)?.workspaceId,
      seed: { repos: [] },
      draftKey: `doc-task:${s.id}:${folder}${path}`,
      copyable: true,
      load: async () => {
        const chip = await readChip(
          { projectId: repo ? (repo.id ?? '') : s.projectId, path, from: { kind: 'session', sessionId: s.id, branch: s.branch, title: s.name, finished } },
          repo && !repo.id ? repo.folder : undefined,
        );
        if (chip.error || chip.content === undefined) throw new Error(chip.error ?? t('agents.docTask.unreadable'));
        // The document's own repository decides who the other side is.
        const home = projects.byId.get(chip.doc.projectId);
        // A list that could not be read is said as such, not as «не опубліковано».
        if (!home) throw new Error(t(projects.listRead ? 'agents.docTask.notCloud' : 'agents.docTask.cloudUnread'));
        const targets = docTaskTargets(projects.projects, home, path).map((p) => p.id);
        return {
          title: docTaskTitle(path, chip.content),
          text: '',
          docs: [chip],
          repos: targets.slice(0, 1),
          repoChoices: targets,
          deepAnalysis: docTaskDeepAnalysis(path) ?? false,
        };
      },
      // «Файли» paths of a multi-repo session start with the repository's folder.
      ...(screensDir
        ? { loadImages: async () => (await readDesignScreens(s.id, `${folder}${designDirOf(path)!}`)).map((x) => x.file) }
        : {}),
    };
  };
}
