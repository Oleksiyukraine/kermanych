// apps/ui/src/stores/testing.ts
// «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): per project, its saved test
// scenarios and its runs. Both live in the cloud (decision 5) and are read per project when a
// screen asks (`ensure`); a run this machine drives is pushed by the local api as
// `test_run_update` (it writes the cloud row and echoes it), and every socket (re)connect's
// `snapshot` re-reads the projects already read. Starting, stopping and drafting steps go through
// the local api (it owns the agent and the testing copy); the rest are cloud writes under the
// operator's JWT, RLS deciding who may do what (decision 15).
//
// A preview has no cloud (lib/preview.ts): every read answers «empty» and loaded, every write is
// refused with a sentence the screen shows.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { DraftedSteps, FindingTarget, RefinedSteps, TestRun, TestRunMessage, TestScenario, TestScenarioInput } from '@kermanych/core';
import {
  createTestScenario as cloudCreateScenario,
  deleteTestRun as cloudDeleteRun,
  deleteTestScenario as cloudDeleteScenario,
  fileTestRunIssues as cloudFileIssues,
  listTestRunMessages as cloudListMessages,
  listTestRuns as cloudListRuns,
  listTestScenarios as cloudListScenarios,
  testRunImageUrls as cloudImageUrls,
  updateTestScenario as cloudUpdateScenario,
} from '@kermanych/cloud';
import { api, type TestRunStartTarget } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { trackFeature } from '../lib/telemetry';
import { scenarioErrorText, upsertRun, upsertScenario, withFilings } from '../lib/test-runs';
import { globalTr } from '../boot/i18n';
import { useAuth } from './auth';
import { useOrchestrator } from './orchestrator';

// A signed screenshot URL lives an hour (cloud `testRunImageUrls`); it is asked again a little
// before that, so an image never points at an expired URL.
const IMAGE_URL_TTL_S = 3600;
const IMAGE_URL_MARGIN_MS = 5 * 60_000;

export const useTesting = defineStore('testing', () => {
  const auth = useAuth();
  const local = useOrchestrator();

  // By project id; a project is absent until its read answered — «not loaded» is not «none»
  // (README «Async states»).
  const scenarios = ref<Record<string, TestScenario[]>>({});
  const runs = ref<Record<string, TestRun[]>>({});
  // Why the project's last read failed; cleared by the next good one.
  const loadError = ref<Record<string, string>>({});
  // A finished run's «Обговорення» by run id, oldest first; absent until read
  // (docs/specs/2026-12-14-testing-verdict-dispute.md).
  const messages = ref<Record<string, TestRunMessage[]>>({});
  // Signed URLs of run screenshots by storage path, and when each stops being good.
  const imageUrls = ref<Record<string, string>>({});
  const imageExpiry = new Map<string, number>();

  // Per project, only the newest read paints; a sign-out outdates every read in flight.
  const reads = new Map<string, number>();
  let epoch = 0;

  /** The project's scenarios and runs have both been read (or a preview answered «none»). */
  function loaded(projectId: string): boolean {
    return projectId in scenarios.value && projectId in runs.value;
  }

  function refused(): Error {
    return new Error(globalTr.t('testing.errors.preview'));
  }

  function titleOf(id: string): string | undefined {
    for (const list of Object.values(scenarios.value)) {
      const hit = list.find((s) => s.id === id);
      if (hit) return hit.title;
    }
    return undefined;
  }

  // A refused scenario write in words; the screen shows the message (useAsyncAction's toast or
  // a modal's line).
  function scenarioError(e: unknown): Error {
    return new Error(scenarioErrorText(e, globalTr.t, titleOf));
  }

  async function load(projectId: string): Promise<void> {
    if (IS_PREVIEW) {
      scenarios.value = { ...scenarios.value, [projectId]: [] };
      runs.value = { ...runs.value, [projectId]: [] };
      return;
    }
    if (!auth.user) return;
    const mine = (reads.get(projectId) ?? 0) + 1;
    reads.set(projectId, mine);
    const at = epoch;
    try {
      const [s, r] = await Promise.all([cloudListScenarios(auth.client, projectId), cloudListRuns(auth.client, projectId)]);
      if (at !== epoch || reads.get(projectId) !== mine) return;
      scenarios.value = { ...scenarios.value, [projectId]: s };
      runs.value = { ...runs.value, [projectId]: r };
      const { [projectId]: _cleared, ...rest } = loadError.value;
      loadError.value = rest;
    } catch (e) {
      if (at !== epoch || reads.get(projectId) !== mine) return;
      loadError.value = { ...loadError.value, [projectId]: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Read the project once; a project already read stays as it is (the socket keeps it current). */
  async function ensure(projectId: string): Promise<void> {
    if (!loaded(projectId)) await load(projectId);
  }

  function clear(): void {
    epoch++;
    reads.clear();
    scenarios.value = {};
    runs.value = {};
    messages.value = {};
    loadError.value = {};
    imageUrls.value = {};
    imageExpiry.clear();
  }

  function putRun(run: TestRun): void {
    const list = runs.value[run.projectId];
    // A project nobody has read yet: its first read brings the run.
    if (!list) return;
    runs.value = { ...runs.value, [run.projectId]: upsertRun(list, run) };
  }

  function putScenario(scenario: TestScenario): void {
    const list = scenarios.value[scenario.projectId];
    if (!list) return;
    scenarios.value = { ...scenarios.value, [scenario.projectId]: upsertScenario(list, scenario) };
  }

  watch(
    () => auth.user?.id,
    () => clear(),
  );

  local.onServerEvent((e) => {
    // The api may have driven runs while the socket was down: what was read is read again.
    if (e.type === 'snapshot') for (const projectId of Object.keys(runs.value)) void load(projectId);
    else if (e.type === 'test_run_update') putRun(e.run);
  });

  // ── Scenarios ──────────────────────────────────────────────────────────

  /** `sourceRunId`: the exploratory run the scenario is saved from («Зберегти як сценарій»). */
  async function createScenario(projectId: string, input: TestScenarioInput, sourceRunId?: string): Promise<TestScenario> {
    if (IS_PREVIEW) throw refused();
    const created = await cloudCreateScenario(auth.client, projectId, input, sourceRunId).catch((e: unknown) => {
      throw scenarioError(e);
    });
    putScenario(created);
    return created;
  }

  async function updateScenario(id: string, input: TestScenarioInput): Promise<TestScenario> {
    if (IS_PREVIEW) throw refused();
    const updated = await cloudUpdateScenario(auth.client, id, input).catch((e: unknown) => {
      throw scenarioError(e);
    });
    putScenario(updated);
    return updated;
  }

  /** Refused while another scenario references it; its runs go with it (the cloud cascades). */
  async function deleteScenario(scenario: Pick<TestScenario, 'id' | 'projectId'>): Promise<void> {
    if (IS_PREVIEW) throw refused();
    await cloudDeleteScenario(auth.client, scenario.id).catch((e: unknown) => {
      throw scenarioError(e);
    });
    const list = scenarios.value[scenario.projectId];
    if (list) scenarios.value = { ...scenarios.value, [scenario.projectId]: list.filter((s) => s.id !== scenario.id) };
    const projectRuns = runs.value[scenario.projectId];
    if (projectRuns) runs.value = { ...runs.value, [scenario.projectId]: projectRuns.filter((r) => r.scenarioId !== scenario.id) };
  }

  /** «Розбити на кроки»: the operator's text → steps and warnings; the editor shows them before anything is saved. */
  async function draftSteps(projectId: string, text: string): Promise<DraftedSteps> {
    if (IS_PREVIEW) throw refused();
    return api.testingDraftSteps(projectId, text);
  }

  /** «Уточнити кроки за запуском»: the changes run `runId` suggests to the scenario as edited; nothing is saved. */
  async function refineSteps(projectId: string, runId: string, scenarioId: string, input: TestScenarioInput): Promise<RefinedSteps> {
    if (IS_PREVIEW) throw refused();
    return api.testingRefineSteps({ projectId, runId, scenarioId, ...input });
  }

  // ── Runs ───────────────────────────────────────────────────────────────

  /** The run answers `queued` at once; `test_run_update` carries every later change. */
  async function startRun(projectId: string, scenarioId: string, target: TestRunStartTarget): Promise<TestRun> {
    if (IS_PREVIEW) throw refused();
    const run = await api.testingStartRun({ projectId, scenarioId, target });
    trackFeature('testing_run');
    putRun(run);
    return run;
  }

  /**
   * «Дослідити застосунок» (docs/specs/2026-12-06-exploratory-testing.md): a run with no scenario —
   * its agent builds the flow itself, from `hint` when the operator gave one. Answers `queued`
   * like startRun.
   */
  async function startExploration(projectId: string, target: TestRunStartTarget, hint: string): Promise<TestRun> {
    if (IS_PREVIEW) throw refused();
    const run = await api.testingStartRun({ projectId, target, exploration: { hint } });
    trackFeature('testing_exploration');
    putRun(run);
    return run;
  }

  /** «Зупинити»: the `stopped` status arrives as `test_run_update`. */
  async function stopRun(id: string): Promise<void> {
    if (IS_PREVIEW) throw refused();
    await api.testingStopRun(id);
  }

  /**
   * The run is deleted once its cloud row is. `onDeleted` runs before it leaves the list: after
   * that its screen is unmounted and can emit nothing. Its session on this machine goes next, best
   * effort: the api's housekeeping removes what is left, as it does on another machine.
   */
  async function deleteRun(run: Pick<TestRun, 'id' | 'projectId'>, onDeleted?: () => void): Promise<void> {
    if (IS_PREVIEW) throw refused();
    await cloudDeleteRun(auth.client, run);
    onDeleted?.();
    const list = runs.value[run.projectId];
    if (list) runs.value = { ...runs.value, [run.projectId]: list.filter((r) => r.id !== run.id) };
    await api.testingForgetRun(run.id).catch((e: unknown) => console.warn(`[testing] the session of the deleted run ${run.id} stays for housekeeping: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Records where the run's problems (`refs`) went; a problem filed before keeps its first filing. */
  async function fileIssues(run: Pick<TestRun, 'id' | 'projectId'>, refs: string[], target: FindingTarget): Promise<void> {
    if (IS_PREVIEW) throw refused();
    await cloudFileIssues(auth.client, run.id, refs, target);
    const list = runs.value[run.projectId];
    if (list) runs.value = { ...runs.value, [run.projectId]: list.map((r) => (r.id === run.id ? withFilings(r, refs, target) : r)) };
  }

  // ── «Обговорення» (docs/specs/2026-12-14-testing-verdict-dispute.md) ──────

  function putMessages(runId: string, list: readonly TestRunMessage[]): void {
    const known = messages.value[runId] ?? [];
    const merged = [...known.filter((m) => !list.some((x) => x.id === m.id)), ...list].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    messages.value = { ...messages.value, [runId]: merged };
  }

  /** The run's discussion from the cloud: teammates' messages are not pushed, so each opening reads it. */
  async function loadMessages(runId: string): Promise<void> {
    if (IS_PREVIEW) {
      messages.value = { ...messages.value, [runId]: [] };
      return;
    }
    const at = epoch;
    const list = await cloudListMessages(auth.client, runId);
    if (at === epoch) messages.value = { ...messages.value, [runId]: list };
  }

  /**
   * A message about step `stepId` (or the run) and the tester agent's reply, which may change the
   * verdict; the run comes back as the reply left it. On a failure the member's message may already
   * be saved, so the discussion is read again before the error goes on.
   */
  async function discuss(run: Pick<TestRun, 'id'>, text: string, stepId?: string): Promise<void> {
    if (IS_PREVIEW) throw refused();
    try {
      const res = await api.testingDiscuss(run.id, { text, ...(stepId ? { stepId } : {}) });
      putMessages(run.id, [res.message, res.reply]);
      putRun(res.run);
    } catch (e) {
      await loadMessages(run.id).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Signed URLs for run screenshots (storage paths), from the cache while they are good; the
   * answer also lands in `imageUrls`. A path that could not be signed is absent.
   */
  async function loadImageUrls(paths: readonly string[]): Promise<Record<string, string>> {
    if (IS_PREVIEW) return {};
    const now = Date.now();
    const stale = [...new Set(paths)].filter((p) => !imageUrls.value[p] || (imageExpiry.get(p) ?? 0) <= now);
    if (stale.length) {
      const at = epoch;
      const signed = await cloudImageUrls(auth.client, stale, IMAGE_URL_TTL_S);
      if (at === epoch) {
        const until = now + IMAGE_URL_TTL_S * 1000 - IMAGE_URL_MARGIN_MS;
        for (const p of Object.keys(signed)) imageExpiry.set(p, until);
        imageUrls.value = { ...imageUrls.value, ...signed };
      }
    }
    const out: Record<string, string> = {};
    for (const p of paths) {
      const url = imageUrls.value[p];
      if (url) out[p] = url;
    }
    return out;
  }

  return {
    scenarios,
    runs,
    messages,
    loadError,
    imageUrls,
    loaded,
    load,
    ensure,
    createScenario,
    updateScenario,
    deleteScenario,
    draftSteps,
    refineSteps,
    startRun,
    startExploration,
    stopRun,
    deleteRun,
    fileIssues,
    loadMessages,
    discuss,
    loadImageUrls,
  };
});
