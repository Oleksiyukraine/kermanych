// «Задача з документа» in the task editor (docs/specs/2026-12-08-unified-task-form.md, decision
// 10): a document of a session becomes a card. The editor opens at once; the document is read from
// the worktree — so an uncommitted one can go too — or from the session's branch once «Завершити»
// retired the worktree (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13), and the card
// remembers where it came from (`source`, decision 14).
// - An API request or a handoff goes to ANOTHER project of the same workspace, so the other side's
//   agent starts from it while this session keeps working; «Глибокий аналіз» is ticked for a
//   request (docs/specs/2026-11-07-cross-agent-request-handoff-framing.md, decision 4).
// - A design README goes to its own project by default, with the folder's screenshots as the
//   card's images — widest first, so the agent sees the desktop view before the phone one.
// Which documents, which projects and which framing are lib/doc-task.ts.
import { useI18n } from 'vue-i18n';
import { designDirOf, type Session } from '@kermanych/core';
import { useProjects } from 'stores/projects';
import { api } from '../lib/api';
import { docTaskDeepAnalysis, docTaskFraming, docTaskScreensDir, docTaskTargets, docTaskTitle } from '../lib/doc-task';
import { readDesignScreens } from '../lib/design-screens';
import type { TaskEditorRequest } from '../lib/task-editor';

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

  return (s, path, repo) => {
    const folder = repo ? `${repo.folder}/` : '';
    const screensDir = docTaskScreensDir(path);
    return {
      origin: 'doc',
      heading: t('agents.docTask.title'),
      sourceNote: t('agents.docTask.source', { path }),
      workspaceId: projects.byId.get(repo?.id ?? s.projectId)?.workspaceId,
      seed: { repos: [] },
      draftKey: `doc-task:${s.id}:${folder}${path}`,
      copyable: true,
      load: async () => {
        const doc = await api.sessionDoc(s.id, repo && !repo.id ? `${repo.folder}/${path}` : path, repo?.id);
        if (doc.binary || doc.truncated) throw new Error(t('agents.docTask.unreadable'));
        // The document's own repository decides who the other side is.
        const home = projects.byId.get(doc.projectId ?? repo?.id ?? s.projectId);
        // A list that could not be read is said as such, not as «не опубліковано».
        if (!home) throw new Error(t(projects.listRead ? 'agents.docTask.notCloud' : 'agents.docTask.cloudUnread'));
        const targets = docTaskTargets(projects.projects, home, path).map((p) => p.id);
        // The other side's agent reads the description as its task. Its first line says where the
        // document is — the commit and the pull request, when there are any — and whether that
        // branch is still being worked on; the framing says what in the document binds it.
        const pr = doc.projectId === s.projectId ? s.prUrl : s.extraRepos?.find((r) => r.projectId === doc.projectId)?.prUrl;
        const origin = [
          t('agents.docTask.origin', { project: home.name, branch: s.branch, path, commit: doc.sha ? t('agents.docTask.originCommit', { sha: doc.sha }) : '' }),
          ...(pr ? [t('agents.docTask.originPr', { url: pr })] : []),
          t(s.worktree && !s.worktreePath ? 'agents.docTask.originFinished' : 'agents.docTask.originOpen'),
        ].join(' ');
        const framing = docTaskFraming(path);
        const head = [origin, ...(framing ? [t(`agents.docTask.framing.${framing}`)] : [])].join('\n\n');
        return {
          title: docTaskTitle(path, doc.content),
          text: `${head}\n\n${doc.content.trim()}\n`,
          repos: targets.slice(0, 1),
          repoChoices: targets,
          deepAnalysis: docTaskDeepAnalysis(path) ?? false,
          insert: {
            source: { projectId: home.id, branch: s.branch, doc: path, ...(s.taskId ? { taskId: s.taskId } : {}), ...(doc.sha ? { sha: doc.sha } : {}) },
          },
        };
      },
      // «Файли» paths of a multi-repo session start with the repository's folder.
      ...(screensDir
        ? { loadImages: async () => (await readDesignScreens(s.id, `${folder}${designDirOf(path)!}`)).map((x) => x.file) }
        : {}),
    };
  };
}
