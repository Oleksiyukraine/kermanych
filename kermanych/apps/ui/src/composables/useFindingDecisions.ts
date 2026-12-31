// The decisions on a list of «Знахідки» (docs/specs/2026-10-13-agent-findings.md), shared by a
// session's «Знахідки» tab (SessionFindings.vue) and the project-wide inbox on «Дошка»
// (FindingsInbox.vue): «Відхилити» and «Повернути до відкритих» per row, «Створити задачу →» through
// the task editor (components/tasks/TaskEditor.vue), and the names of the board cards filed
// findings became.
//
// The card / issue is created by the editor, under the operator's own JWT or tracker token, and
// only then is the target reported to the api — so a failed create leaves the finding open. A
// decided row is merged into the one on screen, so the inbox keeps its project and session
// fields; a reply for a row the list no longer holds (the scope moved on) changes nothing.
import { computed, ref, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { FINDING_JIRA_LABEL, renderFindingDescription, type AgentFinding, type FindingTarget } from '@kermanych/core';
import { listTasksByIds } from '@kermanych/cloud';
import { api, type TriageDecision } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { trackFeature } from '../lib/telemetry';
import { findingPrefix } from '../lib/task-editor';
import { useKeyedAction } from './useAsyncAction';
import { useAuth } from 'stores/auth';
import { useBoard } from 'stores/board';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useTaskEditor } from 'stores/task-editor';

/** Where a finding came from: its session's project (the editor's home), branch and name. */
export type FindingSource = { projectId: string; branch: string; session: string };

export function useFindingDecisions<F extends AgentFinding>(list: Ref<F[]>, sourceOf: (f: F) => FindingSource) {
  const { t } = useI18n();
  const store = useOrchestrator();
  const projects = useProjects();
  const board = useBoard();
  const auth = useAuth();
  const taskEditor = useTaskEditor();

  function projectName(id: string): string | undefined {
    return projects.byId.get(id)?.name ?? store.projects.find((p) => p.id === id)?.name;
  }

  // Where a closed finding had gone is absent from a reopened one, so it must not survive the merge.
  function replace(updated: AgentFinding): void {
    list.value = list.value.map((x) => (x.id === updated.id ? { ...x, target: undefined, prs: undefined, notNeeded: undefined, ...updated } : x));
  }

  // «Відхилити», per finding: the pressed row spins, a failure is a toast.
  const dismissAction = useKeyedAction(async (findingId: string) => {
    const f = list.value.find((x) => x.id === findingId);
    if (!f) return;
    replace(await api.dismissFinding(f.sessionId, f.id));
    trackFeature('finding_dismissed', { finding_kind: f.kind });
  });

  // «Повернути до відкритих» on any closed finding: resolved by its card, by a triage, or dismissed.
  const reopenAction = useKeyedAction(async (findingId: string) => {
    const f = list.value.find((x) => x.id === findingId);
    if (f) replace(await api.reopenFinding(f.sessionId, f.id));
  });

  // The operator's decision on what a triage found solved (docs/specs/2026-12-30-findings-triage.md,
  // decision 6). Answers the ids it moved; the rows on screen follow at once, and one that was
  // decided elsewhere meanwhile comes with the list's next read.
  async function decideTriage(ids: readonly string[], decision: TriageDecision): Promise<string[]> {
    const { ids: moved } = await api.decideTriage(ids, decision);
    list.value = list.value.map((f) => {
      if (!moved.includes(f.id)) return f;
      if (decision === 'reject') return f.triage ? { ...f, triage: { ...f.triage, rejected: true as const } } : f;
      return { ...f, status: decision === 'confirm' ? ('resolved' as const) : ('open' as const) };
    });
    if (decision === 'confirm' && moved.length) trackFeature('findings_triage_confirmed', { count: moved.length });
    return moved;
  }
  const triageAction = useKeyedAction((id: string, decision: TriageDecision) => decideTriage([id], decision));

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

  // ── «Створити задачу →» ────────────────────────────────────────────────
  // The task editor creates the card / issue («Куди»: Дошка, Jira, Plane); `record` then reports
  // the target to the api — a refusal of either stays in the editor and the finding stays open.
  // The edits are kept as a draft per finding.
  function openFile(f: F): void {
    const src = sourceOf(f);
    taskEditor.openTaskEditor({
      origin: 'finding',
      heading: t('agents.findings.dialog.title'),
      seed: {
        repos: [src.projectId],
        title: f.title,
        text: renderFindingDescription(f, { project: projectName(src.projectId) ?? src.projectId, branch: src.branch, session: src.session }),
        prefix: findingPrefix(f.kind),
      },
      draftKey: `finding:${f.sessionId}:${f.id}`,
      tracker: { kind: f.kind, labels: [FINDING_JIRA_LABEL, f.kind] },
      // How a finding-born card is counted later (docs/specs/2026-10-23-minion-auto-run.md, decision 4).
      insert: { findingKind: f.kind },
      record: async (target: FindingTarget) => {
        replace(await api.fileFinding(f.sessionId, f.id, target));
        trackFeature('finding_filed', { finding_kind: f.kind, target: target.kind });
      },
    });
  }

  return { dismissAction, reopenAction, decideTriage, triageAction, cardTitles, projectName, openFile };
}
