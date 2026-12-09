// «Куди: Дошка / Jira / Plane» in the task editor (docs/specs/2026-12-08-unified-task-form.md,
// decision 8; docs/specs/2026-12-09-tracker-target-in-every-new-task.md): a new card — a plain
// task, a finding or a test run's problems — can go to Jira or Plane instead of the board.
// For each tracker: the workspace's connected boards / projects for which this machine holds the
// operator's token, probed per editor open — a token added meanwhile under Менеджмент →
// Integrations is picked up without a reload — then the chosen one's issue types, and the create.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FindingKind, FindingTarget } from '@kermanych/core';
import { listJiraIntegrations, listPlaneIntegrations, type JiraIntegration, type PlaneIntegration } from '@kermanych/cloud';
import { useAuth } from 'stores/auth';
import { usePlane } from 'stores/plane';
import { api, type JiraEditorOptions, type PlaneEditorOptions } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { pickFindingIssueType, pickPlaneFindingIssueType, planeFindingPriority } from '../lib/findings';
import { PLANE_PRIORITIES, planeIssueUrl, priorityValue } from '../lib/plane-view';
import { errorText } from './useAsyncAction';
import type { KSelectOption } from 'components/kit/KSelect.vue';

type TrackerProbe = 'pending' | 'unavailable' | 'noBoard' | 'noToken' | 'ready';
// «Nothing connected» is said about a tracker only while the other one has nothing either: a
// Plane-only workspace must not be told about Jira on every filing, nor a Jira one about Plane.
const noTracker = (p: TrackerProbe) => p === 'noBoard' || p === 'unavailable';

export type TrackerTarget = 'board' | 'jira' | 'plane';

export function useTrackerTargets(kind: () => FindingKind | undefined) {
  const { t } = useI18n();
  const auth = useAuth();
  const plane = usePlane();

  const target = ref<TrackerTarget>('board');

  // ── Jira ────────────────────────────────────────────────────────────────
  const jiraProbe = ref<TrackerProbe>('pending');
  const jiraBoards = ref<JiraIntegration[]>([]);
  const jiraBoard = ref('');
  const jiraBoardOptions = computed<KSelectOption[]>(() =>
    jiraBoards.value.map((b) => ({ value: b.id, label: `${b.boardName} · ${b.projectKey}` })),
  );
  const issueTypes = ref<JiraEditorOptions['issueTypes']>([]);
  const issueType = ref('');
  const issueTypesLoading = ref(false);
  const issueTypesError = ref<string | null>(null);
  const issueTypeOptions = computed<KSelectOption[]>(() =>
    issueTypes.value.filter((it) => !it.subtask).map((it) => ({ value: it.id, label: it.name })),
  );

  // ── Plane ───────────────────────────────────────────────────────────────
  // A token is keyed by the Plane address AND the Plane workspace slug, so the answer is per
  // pair — two connected projects may live in different Plane workspaces.
  const planeProbe = ref<TrackerProbe>('pending');
  const planeProjects = ref<PlaneIntegration[]>([]);
  const planeProject = ref('');
  const planeProjectOptions = computed<KSelectOption[]>(() =>
    planeProjects.value.map((p) => ({ value: p.id, label: `${p.projectName} · ${p.projectIdentifier}` })),
  );
  const planeIssueTypes = ref<PlaneEditorOptions['issueTypes']>([]);
  const planeIssueType = ref('');
  const planeOptionsLoading = ref(false);
  const planeOptionsError = ref<string | null>(null);
  const planeTypeOptions = computed<KSelectOption[]>(() => planeIssueTypes.value.map((it) => ({ value: it.id, label: it.name })));
  const planePriority = ref<string>('none');
  const planePriorityOptions = computed<KSelectOption[]>(() => PLANE_PRIORITIES.map((p) => ({ value: p, label: t(`plane.priority.${p}`) })));

  function probeHint(p: TrackerProbe, other: TrackerProbe, name: 'jira' | 'plane'): string {
    switch (p) {
      case 'unavailable':
        return t(`taskEditor.tracker.${name}Unavailable`);
      case 'noBoard':
        return noTracker(other) ? t(`taskEditor.tracker.${name}NoBoard`) : '';
      case 'noToken':
        return t(`taskEditor.tracker.${name}NoToken`);
      case 'pending':
        // While the probe has not answered, the tracker's half is disabled, and this says why.
        return t(`taskEditor.tracker.${name}Probing`);
      default:
        return '';
    }
  }
  const jiraHint = computed(() => probeHint(jiraProbe.value, planeProbe.value, 'jira'));
  const planeHint = computed(() => probeHint(planeProbe.value, jiraProbe.value, 'plane'));

  // A reprobe (a reopened editor) supersedes the previous one's late answers.
  let jiraRun = 0;
  let planeRun = 0;

  async function probeJira(ws: string | undefined): Promise<void> {
    const mine = ++jiraRun;
    jiraBoards.value = [];
    jiraBoard.value = '';
    if (IS_PREVIEW || !auth.user || !ws) {
      jiraProbe.value = 'unavailable';
      return;
    }
    jiraProbe.value = 'pending';
    try {
      const rows = await listJiraIntegrations(auth.client, ws);
      if (mine !== jiraRun) return;
      if (!rows.length) {
        jiraProbe.value = 'noBoard';
        return;
      }
      const sites = [...new Set(rows.map((r) => r.siteUrl))];
      const present = new Set<string>();
      await Promise.all(
        sites.map(async (site) => {
          if ((await api.jiraTokenStatus(site).catch(() => ({ present: false }))).present) present.add(site);
        }),
      );
      if (mine !== jiraRun) return;
      jiraBoards.value = rows.filter((r) => present.has(r.siteUrl));
      jiraProbe.value = jiraBoards.value.length ? 'ready' : 'noToken';
      if (jiraBoards.value.length === 1) jiraBoard.value = jiraBoards.value[0]!.id;
    } catch {
      // An unreachable cloud: the board half is the offline story, Jira simply is not offered.
      if (mine === jiraRun) jiraProbe.value = 'unavailable';
    }
  }

  async function probePlane(ws: string | undefined): Promise<void> {
    const mine = ++planeRun;
    planeProjects.value = [];
    planeProject.value = '';
    if (IS_PREVIEW || !auth.user || !ws) {
      planeProbe.value = 'unavailable';
      return;
    }
    planeProbe.value = 'pending';
    try {
      const rows = await listPlaneIntegrations(auth.client, ws);
      if (mine !== planeRun) return;
      if (!rows.length) {
        planeProbe.value = 'noBoard';
        return;
      }
      const pairKey = (r: PlaneIntegration) => `${r.siteUrl}\n${r.workspaceSlug}`;
      const pairs = [...new Map(rows.map((r) => [pairKey(r), r])).values()];
      const present = new Set<string>();
      await Promise.all(
        pairs.map(async (r) => {
          const status = await api.planeTokenStatus(r.siteUrl, r.workspaceSlug).catch(() => ({ present: false }));
          if (status.present) present.add(pairKey(r));
        }),
      );
      if (mine !== planeRun) return;
      planeProjects.value = rows.filter((r) => present.has(pairKey(r)));
      planeProbe.value = planeProjects.value.length ? 'ready' : 'noToken';
      // One project is always preselected: the one the Plane board last showed in this workspace
      // when the operator can write to it, else the first.
      planeProject.value = (planeProjects.value.find((p) => p.id === plane.activeId) ?? planeProjects.value[0])?.id ?? '';
    } catch {
      if (mine === planeRun) planeProbe.value = 'unavailable';
    }
  }

  // The issue types belong to the chosen Jira board's project; the default follows the kind.
  watch(jiraBoard, async (id) => {
    issueTypes.value = [];
    issueType.value = '';
    issueTypesError.value = null;
    if (!id) return;
    issueTypesLoading.value = true;
    try {
      const opts = await api.jiraEditorOptions(id);
      if (jiraBoard.value !== id) return;
      issueTypes.value = opts.issueTypes;
      issueType.value = pickFindingIssueType(opts.issueTypes, kind()) ?? '';
    } catch (e) {
      if (jiraBoard.value === id) issueTypesError.value = errorText(e);
    } finally {
      if (jiraBoard.value === id) issueTypesLoading.value = false;
    }
  });

  // The work-item types belong to the chosen Plane project; the default follows the kind.
  watch(planeProject, async (id) => {
    planeIssueTypes.value = [];
    planeIssueType.value = '';
    planeOptionsError.value = null;
    if (!id) return;
    planeOptionsLoading.value = true;
    try {
      const opts = await api.planeEditorOptions(id);
      if (planeProject.value !== id) return;
      planeIssueTypes.value = opts.issueTypes;
      planeIssueType.value = pickPlaneFindingIssueType(opts.issueTypes, kind()) ?? '';
    } catch (e) {
      if (planeProject.value === id) planeOptionsError.value = errorText(e);
    } finally {
      if (planeProject.value === id) planeOptionsLoading.value = false;
    }
  });

  /** A fresh open: back on «Дошка», both trackers probed again for the workspace. */
  function reset(ws: string | undefined): void {
    target.value = 'board';
    planePriority.value = planeFindingPriority(kind());
    void probeJira(ws);
    void probePlane(ws);
  }

  /** Before the probes answer: nothing is probed, the tracker halves stay disabled. */
  function pending(): void {
    target.value = 'board';
    jiraProbe.value = 'pending';
    planeProbe.value = 'pending';
  }

  /** Whether the chosen tracker's half can file: a board or project, and its type when it needs one. */
  const trackerReady = computed(() => {
    if (target.value === 'jira') return !!jiraBoards.value.find((b) => b.id === jiraBoard.value) && !!issueType.value;
    // The type is optional in Plane, but a create before the project's options answer would skip
    // the preselected one.
    if (target.value === 'plane') return !!planeProjects.value.find((p) => p.id === planeProject.value) && !planeOptionsLoading.value;
    return true;
  });

  /** Files the issue / work item in the chosen tracker; undefined when nothing is chosen. */
  async function createIssue(summary: string, description: string, labels: string[]): Promise<FindingTarget | undefined> {
    if (target.value === 'plane') {
      const pp = planeProjects.value.find((p) => p.id === planeProject.value);
      if (!pp) return undefined;
      const item = await api.planeCreateIssue(pp.id, {
        summary,
        description,
        ...(planeIssueType.value ? { issueTypeId: planeIssueType.value } : {}),
        priority: priorityValue(planePriority.value),
        labels,
      });
      return { kind: 'plane', key: item.key, url: planeIssueUrl(pp, item.key) };
    }
    const jb = jiraBoards.value.find((b) => b.id === jiraBoard.value);
    if (!jb) return undefined;
    const issue = await api.jiraCreateIssue(jb.id, { summary, description, issueTypeId: issueType.value, labels });
    return { kind: 'jira', key: issue.key, url: `${jb.siteUrl.replace(/\/$/, '')}/browse/${issue.key}` };
  }

  return {
    target,
    jiraBoards,
    jiraBoard,
    jiraBoardOptions,
    jiraProbe,
    jiraHint,
    issueType,
    issueTypeOptions,
    issueTypesLoading,
    issueTypesError,
    planeProjects,
    planeProject,
    planeProjectOptions,
    planeProbe,
    planeHint,
    planeIssueType,
    planeTypeOptions,
    planeOptionsLoading,
    planeOptionsError,
    planePriority,
    planePriorityOptions,
    trackerReady,
    reset,
    pending,
    createIssue,
  };
}
