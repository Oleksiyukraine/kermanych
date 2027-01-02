import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { type DocLinkEmbedCheck, type FileContent, type TreeEntry } from '@kermanych/core';
import {
  createWorkspaceDocLink,
  deleteWorkspaceDocLink,
  listWorkspaceDocLinks,
  patchWorkspaceDocLink,
  type WorkspaceDocLink,
  type WorkspaceDocLinkPatch,
} from '@kermanych/cloud';
import { api } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';
import { useAuth } from './auth';

// View state for the Project Documentation screen. Two sources feed its preview pane, on two
// different levels:
//
//   * repository files — PROJECT level: fetched live from the selected project's bound local
//     checkout through the api on every navigation (decision A — nothing is cached in the
//     cloud). The screen's viewer (KFileView) reads raw bytes for previews itself;
//   * documentation links — WORKSPACE level: rows of `workspace_doc_links`, read from the
//     cloud under the operator's own JWT. A link is not tied to any project, so switching the
//     project leaves the list and the open link alone. Only the pointer is stored; the page
//     itself is loaded by the preview's iframe straight from its host.
//
// The screen shows them on two tabs, and each tab keeps its own selection: opening a file
// switches to the Repository tab without closing the open link, and vice versa, so going back
// to a tab finds the page the reader left there.
export type DocSource = 'repo' | 'links';

export const useProjectDocs = defineStore('project-docs', () => {
  const auth = useAuth();
  const activeProjectId = ref('');
  // Which tab the screen shows. Store-held (not page-local) because a file is also opened from
  // outside the screen — a documentation citation in the management chat — and must land on
  // the tab that draws it.
  const source = ref<DocSource>('repo');
  const openFolder = ref('');
  const openPath = ref('');
  const file = ref<FileContent | null>(null);
  const loadingFile = ref(false);
  const fileError = ref<string | null>(null);
  // Guards openFile against an out-of-order answer: a slow earlier click must not overwrite a
  // later one.
  let openSeq = 0;
  // Bumped by refreshIfActive so the docs screen re-fetches the currently-expanded tree
  // level after a pull (files added/removed under an open folder must appear).
  const refreshNonce = ref(0);

  // The workspace whose links are listed, and those links in the order they were added.
  const activeWorkspaceId = ref('');
  const links = ref<WorkspaceDocLink[]>([]);
  const linksLoading = ref(false);
  // The workspace whose list has answered (rows or nothing to read). Until it equals the
  // active workspace the screen shows a skeleton and no count, never «no links yet».
  const linksLoadedFor = ref('');
  // Inline on the screen, never a toast: an unreachable cloud must not greet someone who came
  // to read the repository docs (same call as stores/risks.ts).
  const linksError = ref<string | null>(null);
  const openLinkId = ref('');
  // Per embed URL, for the life of the app: whether the host lets the page be framed. A
  // missing key means «not asked yet»; the answer is a property of the host, not the workspace.
  const embedChecks = ref<Record<string, DocLinkEmbedCheck>>({});
  const embedInFlight = new Set<string>();

  // The links are cloud rows of the account that read them; the files are this machine's
  // (docs/specs/2027-01-02-isolate-account-data-on-switch.md).
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      resetLinks('');
    },
    { flush: 'sync' },
  );

  // For work that awaits: taken when it starts, false once the account that started it is gone.
  function forAccount(): () => boolean {
    const mine = account;
    return () => mine === account;
  }

  function setActive(projectId: string): void {
    if (projectId === activeProjectId.value) return;
    // Orphan any open still in flight so it cannot land in the new project's preview.
    activeProjectId.value = projectId;
    closeFile();
  }

  function closeFile(): void {
    openSeq += 1;
    openFolder.value = '';
    openPath.value = '';
    file.value = null;
    fileError.value = null;
    loadingFile.value = false;
  }

  // The links belong to the workspace, so only a workspace switch resets them.
  function setWorkspace(workspaceId: string): void {
    if (workspaceId === activeWorkspaceId.value) return;
    resetLinks(workspaceId);
    void loadLinks(workspaceId);
  }

  function resetLinks(workspaceId: string): void {
    activeWorkspaceId.value = workspaceId;
    openLinkId.value = '';
    links.value = [];
    linksLoadedFor.value = '';
    linksError.value = null;
    linksLoading.value = false;
  }

  async function treeOf(projectId: string, folder: string, path: string): Promise<TreeEntry[]> {
    return api.projectDocsTree(projectId, folder, path);
  }

  async function openFile(projectId: string, folder: string, path: string): Promise<void> {
    const seq = ++openSeq;
    source.value = 'repo';
    openFolder.value = folder;
    openPath.value = path;
    loadingFile.value = true;
    fileError.value = null;
    file.value = null;
    try {
      const fc = await api.projectDocsFile(projectId, folder, path);
      if (seq === openSeq) file.value = fc;
    } catch (e) {
      if (seq === openSeq) fileError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (seq === openSeq) loadingFile.value = false;
    }
  }

  function refreshIfActive(projectId: string): void {
    if (projectId !== activeProjectId.value) return;
    // A pull may have changed the tree too: bump the nonce so the screen re-fetches its open
    // folders (the open file is re-read below).
    refreshNonce.value += 1;
    if (!openFolder.value || !openPath.value) return;
    void openFile(projectId, openFolder.value, openPath.value);
  }

  async function loadLinks(workspaceId: string): Promise<void> {
    await auth.ready;
    // A preview signs in against a cloudless api (lib/preview.ts): there are no links to read.
    if (IS_PREVIEW || !auth.user || !workspaceId) {
      if (workspaceId === activeWorkspaceId.value) linksLoadedFor.value = workspaceId;
      return;
    }
    const current = forAccount();
    const shown = (): boolean => current() && workspaceId === activeWorkspaceId.value;
    linksLoading.value = true;
    linksError.value = null;
    try {
      const rows = await listWorkspaceDocLinks(auth.client, workspaceId);
      if (shown()) {
        links.value = rows;
        linksLoadedFor.value = workspaceId;
      }
    } catch (e) {
      if (shown()) linksError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (shown()) linksLoading.value = false;
    }
  }

  // Show the link on the Links tab. The open file stays open on the Repository tab.
  function openLink(id: string): void {
    source.value = 'links';
    openLinkId.value = id;
  }

  // Writes THROW so the add/edit dialog can stay open and say why; the row lands in the list
  // only once Postgres has accepted it (the audit columns are server-stamped).
  async function addLink(workspaceId: string, title: string, url: string): Promise<WorkspaceDocLink> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const created = await createWorkspaceDocLink(auth.client, { workspaceId, title, url });
    if (current() && workspaceId === activeWorkspaceId.value) links.value = [...links.value, created];
    return created;
  }

  async function saveLink(id: string, patch: WorkspaceDocLinkPatch): Promise<WorkspaceDocLink> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const saved = await patchWorkspaceDocLink(auth.client, id, patch);
    links.value = links.value.map((l) => (l.id === id ? saved : l));
    return saved;
  }

  async function removeLink(id: string): Promise<void> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    await deleteWorkspaceDocLink(auth.client, id);
    links.value = links.value.filter((l) => l.id !== id);
    if (openLinkId.value === id) openLinkId.value = '';
  }

  // Ask the local api once per embed URL whether its host allows framing. A failure of the
  // api itself is recorded as «unknown», which the screen treats as «try the iframe».
  async function checkEmbed(embedUrl: string): Promise<void> {
    if (embedChecks.value[embedUrl] || embedInFlight.has(embedUrl)) return;
    embedInFlight.add(embedUrl);
    let res: DocLinkEmbedCheck;
    try {
      res = await api.docsEmbedCheck(embedUrl);
    } catch {
      res = { embeddable: null, reason: 'unreachable' };
    } finally {
      embedInFlight.delete(embedUrl);
    }
    embedChecks.value = { ...embedChecks.value, [embedUrl]: res };
  }

  return {
    source, activeProjectId, activeWorkspaceId, openFolder, openPath, file, loadingFile, fileError, refreshNonce,
    links, linksLoading, linksLoadedFor, linksError, openLinkId, embedChecks,
    setActive, setWorkspace, treeOf, openFile, closeFile, refreshIfActive,
    loadLinks, openLink, addLink, saveLink, removeLink, checkEmbed,
  };
});
