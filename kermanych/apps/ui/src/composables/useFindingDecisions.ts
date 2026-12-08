// The decisions on a list of «Знахідки» (docs/specs/2026-10-13-agent-findings.md), shared by a
// session's «Знахідки» tab (SessionFindings.vue) and the project-wide inbox on «Дошка»
// (FindingsInbox.vue): «Відхилити» per row, «Створити задачу →» through the shared filing dialog
// (TaskFilingDialog.vue), and the names of the board cards filed findings became.
//
// The card / issue is created by the dialog, under the operator's own JWT or tracker token, and
// only then is the target reported to the api — so a failed create leaves the finding open. A
// decided row is merged into the one on screen, so the inbox keeps its project and session
// fields; a reply for a row the list no longer holds (the scope moved on) changes nothing.
import { computed, ref, watch, type Ref } from 'vue';
import { renderFindingDescription, type AgentFinding, type FindingTarget } from '@kermanych/core';
import { listTasksByIds } from '@kermanych/cloud';
import { api } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { useKeyedAction } from './useAsyncAction';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';

/** Where a finding came from: its session's project (the dialog's home), branch and name. */
export type FindingSource = { projectId: string; branch: string; session: string };

export function useFindingDecisions<F extends AgentFinding>(list: Ref<F[]>, sourceOf: (f: F) => FindingSource) {
  const store = useOrchestrator();
  const projects = useProjects();
  const board = useBoard();
  const auth = useAuth();

  function projectName(id: string): string | undefined {
    return projects.byId.get(id)?.name ?? store.projects.find((p) => p.id === id)?.name;
  }

  function replace(updated: AgentFinding): void {
    list.value = list.value.map((x) => (x.id === updated.id ? { ...x, ...updated } : x));
  }

  // «Відхилити», per finding: the pressed row spins, a failure is a toast.
  const dismissAction = useKeyedAction(async (findingId: string) => {
    const f = list.value.find((x) => x.id === findingId);
    if (!f) return;
    replace(await api.dismissFinding(f.sessionId, f.id));
  });

  // A board card is named by its title: from the board's window when it holds the card, else read
  // by id once (the window is the newest cards of one workspace only); a plain word until then.
  const readTitles = ref(new Map<string, string>());
  const cardTitles = computed(() => {
    const out = new Map(readTitles.value);
    for (const c of board.tasks) out.set(c.id, c.title);
    return out;
  });
  watch(list, async (rows) => {
    if (IS_PREVIEW || !auth.user) return;
    const missing = [
      ...new Set(rows.flatMap((f) => (f.target?.kind === 'board' && !cardTitles.value.has(f.target.taskId) ? [f.target.taskId] : []))),
    ];
    if (!missing.length) return;
    try {
      const found = await listTasksByIds(auth.client, missing);
      readTitles.value = new Map([...readTitles.value, ...found.map((r) => [r.id, r.title] as const)]);
    } catch {
      // The link still opens the card; it is only named by the plain word.
    }
  });

  // ── The filing dialog ──────────────────────────────────────────────────
  // The dialog creates the card / issue; `record` then reports the target to the api — a refusal
  // of either stays in the dialog and the finding stays open.
  const dialogOpen = ref(false);
  const filing = ref<F | null>(null);
  const filingProjectId = ref('');
  const prefill = ref({ title: '', description: '' });
  // Fixed at open: the edits belong to the finding the dialog was opened for.
  const draftKey = ref<string | null>(null);

  function openFile(f: F): void {
    const src = sourceOf(f);
    filing.value = f;
    filingProjectId.value = src.projectId;
    draftKey.value = `finding:${f.sessionId}:${f.id}`;
    prefill.value = {
      title: f.title,
      description: renderFindingDescription(f, {
        project: projectName(src.projectId) ?? src.projectId,
        branch: src.branch,
        session: src.session,
      }),
    };
    dialogOpen.value = true;
  }

  async function record(target: FindingTarget): Promise<void> {
    const f = filing.value;
    if (!f) return;
    replace(await api.fileFinding(f.sessionId, f.id, target));
  }

  return { dismissAction, cardTitles, projectName, dialogOpen, filing, filingProjectId, prefill, draftKey, openFile, record };
}
