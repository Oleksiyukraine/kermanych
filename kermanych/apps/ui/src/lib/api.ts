// apps/ui/src/lib/api.ts
// Typed REST helpers against the Kermanych API (NestJS, global prefix "api").
import type {
  Advice,
  AdviceSettings,
  AnalyticsPeriod,
  AnalyticsReport,
  AssistantStreamFrame,
  CukChatAsk,
  CukChatReply,
  DecisionAnswer,
  DirListing,
  DocIndexFailure,
  DocIndexStatus,
  DocSearchRefresh,
  EvidenceItem,
  ImageInput,
  ManagementChatAsk,
  ManagementChatReply,
  Project,
  ProjectSetup,
  SetupItemKey,
  EnvFileView,
  Session,
  ReleaseNotesAsk,
  ReleaseNotesReply,
  ReleaseNotesAuthorsAsk,
  ReleaseNotesAuthorsReply,
  SubscriptionUsage,
  ProjectSkillsPayload,
  SkillImportRead,
  SkillImportRoot,
  SkillImportScan,
  CheckoutState,
  McpCheckResult,
  McpProjectView,
  McpSaveBody,
  McpServerRow,
  McpSummary,
  PortGuideVersion,
  Delegation,
  McpWriteResult,
  TranscriptEntry,
  ThinkingLevel,
  ToolLine,
  RpcExtensionUIResponse,
  TreeEntry,
  FileContent,
  SessionDoc,
  HandoverDoc,
  BaseDoc,
  DocLinkEmbedCheck,
  ModelOption,
  NailGameBoard,
  NailGameMove,
  ApiErrorCode,
  SttModelStatus,
  ApiErrorParams,
  NativeHarness,
  AgentLanguage,
  SkillImprovementLevel,
  DocsWriteKind,
  DocsGate,
  DocsGateFailure,
  PreviewInfo,
  PreviewLogs,
  PreviewState,
  WorktreeSetupInfo,
  WorktreeSetupLogs,
  ProjectWorktreeSetup,
  DeviceChoice,
  DeviceInfo,
  DevicePick,
  DevicePlatform,
  AgentFinding,
  FindingTarget,
  ProjectFinding,
  MachineResources,
  ResourcesUpdate,
  MinionState,
  Locale,
  RemoteHint,
  RemotePairing,
  RemoteState,
  PrLoopSettings,
  ReviewCheckSettings,
  PrLoopState,
  NativeSettings,
  QuestionnaireSettings,
  LimitPauseSettings,
  RestartResumeSettings,
  RuntimeReport,
  PrCheck,
  RepoChanges,
  QaRunScope,
  TesterSettings,
  SynergyStepsView,
  ScheduledTask,
  ScheduleDraft,
  SchedulePatch,
  ScheduleRun,
  ScheduleRunReaction,
  ScheduleSlip,
  GitInspect,
  GitRepo,
  GitProvider,
  GitAccount,
  GitCredentialSource,
  GitDeviceCode,
  GitCloneState,
  DraftedSteps,
  RefinedSteps,
  TestRun,
  TestRunMessage,
  TestRunRefusal,
  TestScenarioInput,
} from '@kermanych/core';
import { LineSplitter } from '@kermanych/core';
import type {
  CloudProject,
  JiraIntegration,
  JiraIssue,
  LinearIntegration,
  LinearIssue,
  PlaneIntegration,
  PlaneIssue,
  ReleaseNotesSlack,
  SlackIntegration,
} from '@kermanych/cloud';
import { globalTr } from '../boot/i18n';
import { localizeError } from './i18n-coded';
import { trackApiFailure } from './telemetry';

const BASE =
  (typeof window !== 'undefined' && window.kermanych?.apiBase) ||
  import.meta.env.VITE_API_BASE ||
  'http://localhost:4317/api';

// The local API is guarded by SupabaseAuthGuard: every route except
// /auth/session needs the user's Supabase access token. boot/supabase.ts
// pushes the token in here on every auth state change, so this module never
// imports the auth store (that would be circular: store → api → store).
let authToken: string | undefined;
let onUnauthorized: (() => Promise<boolean>) | undefined;

// POST and DELETE /auth/session are accepted only from this ui (apps/api/src/auth/ui-proof.ts):
// with the current bearer, the desktop app's per-launch key (`UI_KEY` below), or — the web
// build — from the dev ui's own origin, which the browser sets.
const AUTH_SESSION = '/auth/session';
const UI_KEY: Record<string, string> =
  typeof window !== 'undefined' && window.kermanych?.uiKey ? { 'x-kermanych-ui-key': window.kermanych.uiKey } : {};

export function setAuthToken(token: string | undefined): void {
  authToken = token;
}

// For the one transport that cannot go through authHeaders(): the terminal socket's
// handshake (stores/terminal.ts), read on every (re)connect so a refreshed token is used.
export function getAuthToken(): string | undefined {
  return authToken;
}

// What a 401 on the token the ui still holds runs (stores/auth.ts `renewHandoff`): it hands the
// session over again and resolves `true` when the api took it, so the request is worth
// repeating. It never rejects.
export function setUnauthorizedHandler(fn: () => Promise<boolean>): void {
  onUnauthorized = fn;
}

function authHeaders(json: boolean, token: string | undefined): Record<string, string> {
  const h: Record<string, string> = json ? { 'content-type': 'application/json' } : {};
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

// Every helper below funnels through here, so the bearer and the 401 rule cannot be
// forgotten at a new call site. The bearer is captured PER REQUEST: a 401 for a token
// the ui has since replaced — a refresh handed over while the request was in flight, or
// a sign-out followed by a new sign-in — says nothing about the CURRENT session and must
// not end it. Only the guard answers 401 (integration-token refusals are 403), so the
// handler never ran and re-sending with the current token is safe for any method.
//
// A 401 on the token the ui STILL holds means the api lost track of it (a handoff a sleep
// broke, an api restarted with a cleared cache): the session is handed over once and the request
// repeated once, whatever it answers. The handoff's own route is left out: it would wait on itself.
async function send(
  method: string,
  path: string,
  body?: { json: unknown },
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const attempt = (token: string | undefined) =>
    fetch(BASE + path, {
      method,
      headers: { ...authHeaders(body !== undefined, token), ...extraHeaders },
      ...(body !== undefined ? { body: JSON.stringify(body.json) } : {}),
    });
  let used = authToken;
  let r: Response;
  try {
    r = await attempt(used);
    if (r.status === 401 && used !== authToken && authToken) {
      used = authToken;
      r = await attempt(used);
    }
    if (r.status === 401 && used === authToken && path !== AUTH_SESSION && (await onUnauthorized?.())) {
      r = await attempt(authToken);
    }
  } catch (e) {
    // Never reached the local api (it is down or restarting): status 0 in the analytics.
    trackApiFailure(method, path, 0);
    throw e;
  }
  if (!r.ok) {
    const err = await toError(r);
    // A 401 shows in the analytics through the handoff it triggers: as `session_expired` when the
    // api refuses the session (stores/auth.ts), as that request's own failure otherwise.
    if (r.status !== 401) trackApiFailure(method, path, r.status, err.code);
    throw err;
  }
  return r;
}

export type MessageMode = 'prompt' | 'follow_up' | 'steer';
/** What the operator does with findings a triage found solved (docs/specs/2026-12-30-findings-triage.md). */
export type TriageDecision = 'confirm' | 'undo' | 'reject';

// The error a failed request throws. A management endpoint carries `{ code, message, params }`
// (apps/api/src/management/coded-error.ts): `message` is the server's Ukrainian sentence,
// `code`+`params` let the UI re-render it in the active locale. `message` is the localized
// line (falling back to `serverMessage` for an unknown code), so every existing `e.message`
// call site shows localized prose with no change; `code`/`serverMessage` stay available.
// `body` is the parsed error body, for a route that answers more than a message (a test run's
// `refusal`). `status` is the HTTP status; absent on an error a stream reported.
export class ApiError extends Error {
  readonly code: ApiErrorCode | undefined;
  readonly params: ApiErrorParams | undefined;
  readonly serverMessage: string;
  readonly body: Record<string, unknown> | undefined;
  readonly status: number | undefined;
  constructor(message: string, serverMessage: string, code?: ApiErrorCode, params?: ApiErrorParams, body?: Record<string, unknown>, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.serverMessage = serverMessage;
    this.code = code;
    this.params = params;
    this.body = body;
    this.status = status;
  }
}

// `POST /testing/runs` refused the run (400 `{ message, refusal }`): `refusal` is core's
// `TestRunRefusal`, which the page words in the active locale; `message` is the server's line.
export class TestRunRefusedError extends ApiError {
  constructor(
    e: ApiError,
    readonly refusal: TestRunRefusal,
  ) {
    super(e.message, e.serverMessage, e.code, e.params, e.body, e.status);
    this.name = 'TestRunRefusedError';
  }
}

// Turn a non-2xx Response into an ApiError. Nest error bodies look like
// { statusCode, message, error } — or, from a coded refusal, { code, message, params };
// message may be a string or an array of validation strings. Fall back to statusText.
async function toError(r: Response): Promise<ApiError> {
  const text = await r.text();
  let serverMessage = r.statusText || `HTTP ${r.status}`;
  let code: ApiErrorCode | undefined;
  let params: ApiErrorParams | undefined;
  let parsed: Record<string, unknown> | undefined;
  if (text) {
    try {
      const body = JSON.parse(text) as {
        message?: string | string[];
        error?: string;
        code?: ApiErrorCode;
        params?: ApiErrorParams;
      };
      const m = Array.isArray(body.message) ? body.message.join(', ') : body.message;
      serverMessage = m || body.error || serverMessage;
      code = body.code;
      params = body.params;
      if (typeof body === 'object' && body !== null) parsed = body as Record<string, unknown>;
    } catch {
      serverMessage = text;
    }
  }
  return new ApiError(localizeError(globalTr, code, params, serverMessage), serverMessage, code, params, parsed, r.status);
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await send('POST', path, { json: body });
  // NestJS message/answer endpoints return an empty body; tolerate no-JSON.
  const text = await r.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

// What a streamed chat answer reports before its reply (core/assistant-stream.ts).
export type AssistantProgress = Extract<AssistantStreamFrame<unknown>, { type: 'delta' | 'step' }>;

// One streamed chat turn (docs/specs/2026-11-15-faster-assistant-answers.md, decision 4): the
// NDJSON body is read as it arrives, `onProgress` hears each delta and step, the promise
// resolves with the reply, and an `error` frame throws the ApiError a refused request throws.
// A failure before the stream opened is an ordinary HTTP error and throws from `send`.
async function postStream<R>(path: string, body: unknown, onProgress: (p: AssistantProgress) => void): Promise<R> {
  const r = await send('POST', path, { json: body });
  const reader = r.body?.pipeThrough(new TextDecoderStream()).getReader();
  const lines = new LineSplitter();
  for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {
    for (const line of lines.push(chunk.value)) {
      const frame = JSON.parse(line) as AssistantStreamFrame<R>;
      if (frame.type === 'reply') return frame.reply;
      if (frame.type === 'error')
        throw new ApiError(localizeError(globalTr, frame.code, frame.params, frame.message), frame.message, frame.code, frame.params);
      onProgress(frame);
    }
  }
  // Closed with neither a reply nor an error: the connection went, not the turn.
  const lost = globalTr.t('management.assistant.streamLost');
  throw new ApiError(lost, lost);
}

async function get<T>(path: string): Promise<T> {
  return (await (await send('GET', path)).json()) as T;
}

async function getBlob(path: string): Promise<Blob> {
  return await (await send('GET', path)).blob();
}

// `&repo=` for a linked repository of a cross-repo session; nothing for the session's own.
const repoQuery = (repo: string | undefined): string => (repo ? `&repo=${encodeURIComponent(repo)}` : '');

async function put<T>(path: string, body: unknown): Promise<T> {
  return (await (await send('PUT', path, { json: body })).json()) as T;
}

async function patch<T>(path: string, body: unknown): Promise<T> {
  return (await (await send('PATCH', path, { json: body })).json()) as T;
}

async function del(path: string): Promise<void> {
  await send('DELETE', path);
}

// A DELETE whose answer matters: the Jira worklog route replies with the refreshed issue,
// the same way every other Jira write does, so the caller can upsert the moved time
// counters without a second round trip.
async function delJson<T>(path: string): Promise<T> {
  return (await (await send('DELETE', path)).json()) as T;
}

// One changed file, already paired into side-by-side rows by the api (see
// apps/api/src/worktree/split-diff.ts). A row fills the original column, the changed
// column, or both — that is what keeps the two columns aligned line for line.
export type DiffCell = { no: number; text: string };
export type DiffRow = {
  kind: 'ctx' | 'add' | 'del' | 'mod';
  old: DiffCell | null;
  new: DiffCell | null;
};
export type DiffHunk = { header: string; rows: DiffRow[] };
export type FileDiff = { hunks: DiffHunk[]; binary: boolean; truncated: boolean };

// ── Jira (all proxied through the local api: Jira REST forbids browser CORS, and the
// per-user token lives in this machine's registry, never in the browser) ────────────────
export type JiraTokenStatus = { present: boolean; email?: string };
export type JiraBoardOption = { id: number; name: string; type: string; projectKey?: string };
export type JiraTransitionWire = {
  id: string;
  name: string;
  to: { id: string; name: string; statusCategory: { key: string } };
};
export type JiraIssueDraftWire = {
  summary?: string;
  description?: string;
  issueTypeId?: string;
  priorityId?: string;
  labels?: string[];
  assigneeAccountId?: string | null;
  originalEstimate?: string;
  // YYYY-MM-DD, or '' to clear the date. `startDate` only where the site has a
  // start-date field (JiraEditorOptions.startDateSupported).
  startDate?: string;
  dueDate?: string;
  parentKey?: string;
};
export type JiraEditorOptions = {
  issueTypes: { id: string; name: string; subtask: boolean }[];
  priorities: { id: string; name: string }[];
  startDateSupported: boolean;
  // Who this machine's token is in Jira, and what Jira says it may do to worklogs in this
  // project. An entry is «mine» when its authorAccountId matches `myAccountId`; Jira gates
  // own and others' entries on separate permissions, so both halves travel.
  myAccountId: string;
  worklog: { editOwn: boolean; editAll: boolean; deleteOwn: boolean; deleteAll: boolean };
};
export type JiraAssignableUser = { accountId: string; displayName: string; avatar?: string };

// Jira's «Log work» dialog on the wire. `started` is an ISO INSTANT (the picker's wall
// time, converted through Date); omitted = now on a NEW entry, and required on an edit
// (an omitted one would restamp the entry to now). `adjust` is Jira's own estimate
// choice; omitted = its default «auto». `manual` means `reduceBy` when logging and
// `increaseBy` when deleting — Jira's own asymmetry — and the update endpoint has no
// relative form at all, so the edit form does not offer one.
export type JiraWorklogAdjustWire =
  | { mode: 'auto' }
  | { mode: 'leave' }
  | { mode: 'new'; value: string }
  | { mode: 'manual'; value: string };
export type JiraWorklogDraftWire = {
  timeSpent: string;
  started?: string;
  comment?: string;
  adjust?: JiraWorklogAdjustWire;
};

// ── Linear (GraphQL, proxied through the local api for the same reason as Jira: the
// per-user API key lives in this machine's registry, never in the browser) ───────────────
export type LinearTokenStatus = { present: boolean };
export type LinearTeamOption = { id: string; key: string; name: string };
// The team's workflow states shaped as Jira-style transitions (id === stateId), so the
// board, the ticket dialog and the merge prompt share one vocabulary with the Jira views.
export type LinearTransitionWire = {
  id: string;
  name: string;
  to: { id: string; name: string; statusCategory: { key: string } };
};
// Create/edit a Linear issue. `dueDate` '' clears the date; `estimate` null clears the
// points; `labels` are NAMES (the api resolves them to Linear label ids). `stateId` moves
// the issue to a workflow state — the same field a drag-to-column write uses.
export type LinearIssueDraftWire = {
  title?: string;
  description?: string;
  priority?: number;
  assigneeId?: string | null;
  labels?: string[];
  estimate?: number | null;
  dueDate?: string;
  parentKey?: string;
  stateId?: string;
};
// The editor's live lists. Linear has no issue types and no priorities endpoint (priority
// is a fixed 0–4 scale rendered from i18n), so only the team's labels travel.
export type LinearEditorOptions = {
  labels: { id: string; name: string }[];
};
export type LinearAssignableUser = { id: string; name: string; avatar?: string };

// ── Plane (REST v1, proxied through the local api for the same reason as Jira: the
// per-user API token lives in this machine's registry, never in the browser). A token is
// keyed by the Plane address AND the Plane workspace slug — some editions scope a token to
// one workspace — so every token route carries both. ──────────────────────────────────────
export type PlaneTokenStatus = { present: boolean; displayName?: string };
export type PlaneProjectOption = { id: string; name: string; identifier: string };
// The project's states shaped as Jira-style transitions (id === stateId): Plane has no
// workflow, so every other state is a «transition», and the board, the ticket dialog and the
// merge prompt share one vocabulary with the Jira views.
export type PlaneTransition = {
  id: string;
  name: string;
  to: { id: string; name: string; statusCategory: { key: string } };
};
// Plane's fixed priority enum — no priorities endpoint, the five values are the whole set.
export type PlanePriority = 'urgent' | 'high' | 'medium' | 'low' | 'none';
// Create/edit a Plane work item. `description` is markdown (the api renders Plane's editor
// HTML); `labels` are NAMES (the api resolves them to the project's label ids, creating a
// missing one best-effort); `assigneeAccountId` null and `estimatePointId` null clear;
// `startDate`/`dueDate` '' clear. `stateId` moves the item — the drag-to-column field.
export type PlaneIssueDraft = {
  summary?: string;
  description?: string;
  issueTypeId?: string;
  priority?: PlanePriority;
  labels?: string[];
  assigneeAccountId?: string | null;
  estimatePointId?: string | null;
  startDate?: string;
  dueDate?: string;
  parentKey?: string;
  stateId?: string;
};
// The editor's live lists, plus what the token may do to worklogs. `issueTypes` and
// `estimatePoints` are empty where the project (or the edition) has none; time tracking is
// a project switch Plane Pro owns, so the worklog surfaces read `timeTrackingEnabled` and
// hide rather than break. An entry is «mine» when its authorAccountId is `myAccountId`.
export type PlaneEditorOptions = {
  issueTypes: { id: string; name: string }[];
  priorities: { id: string; name: string }[];
  labels: { id: string; name: string; color: string }[];
  states: { id: string; name: string; group: string; color: string }[];
  estimatePoints: { id: string; value: string }[];
  estimateType: 'points' | 'categories' | 'time' | '';
  timeTrackingEnabled: boolean;
  myAccountId: string;
  worklog: { editOwn: boolean; editAll: boolean; deleteOwn: boolean; deleteAll: boolean };
};
export type PlaneAssignableUser = { accountId: string; displayName: string; avatar?: string };
// Plane's worklog is a duration and an optional note — no «started», no estimate
// adjustment. The duration is typed in Jira's spelling (`3h 20m`, `45m`, `1.5h`); the api
// converts it to Plane's minutes.
export type PlaneWorklogDraft = { timeSpent: string; description?: string };

// ── Slack (the documentation Q&A bot; its bot and app-level tokens live in this machine's
// registry, keyed by the Kermanych workspace, and never reach the browser or the cloud) ────
// `listening` = this machine holds an open Socket Mode connection answering for the
// workspace — the only machine-local fact that says whether the bot is actually up.
export type SlackTokenStatus = { present: boolean; listening: boolean };
export type SlackTokenResult = { teamId: string; teamName: string; botUserId: string };
export type SlackChannelOption = { id: string; name: string; isPrivate: boolean };

// ── Release notes → Slack, posted under the member's own name. The member's Slack user
// token lives in this machine's registry like the bot's; the browser only ever sees whether
// it exists and whose it is.
export type SlackAccountStatus =
  | { connected: false }
  | { connected: true; teamName: string; userName: string; clientId: string };
export type ReleaseNoteSent = { channelName: string; ts: string };

// ── «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): a run's target as the operator
// picks it (the api snapshots the session's name and branch into the run), what the run does — a
// saved scenario, or an exploration with the operator's hint
// (docs/specs/2026-12-06-exploratory-testing.md) —, and a machine-local testing copy — a detached
// worktree of `origin/<branch>` a branch run works in (decision 7).
export type TestRunStartTarget = { kind: 'branch'; branch: string } | { kind: 'session'; sessionId: string };
export type TestRunStartInput = { projectId: string; target: TestRunStartTarget } & ({ scenarioId: string } | { exploration: { hint: string } });
export type TestingCopy = { id: string; branch: string; path: string; lastUsedAt: string; busy: boolean };

// How a wizard call reaches the host: a token (with the provider it is for), or the account
// connected on this machine for the provider (always its default host).
export type GitAuth = { token: string; provider: GitProvider } | { account: true; provider: GitProvider };
export type GitHostTarget = { provider: GitProvider; server?: string; token: string } | { provider: GitProvider; account: true };
export type GitDevicePoll =
  | { status: 'pending'; interval: number }
  | { status: 'done'; account: GitAccount }
  | { status: 'expired' }
  | { status: 'denied' };

export const api = {
  // LOCAL project rows. Creation and deletion live in the cloud (see stores/projects.ts);
  // these routes cache cloud config and own this machine's binding.
  listProjects: (): Promise<Project[]> => get<Project[]>('/projects'),

  // The resolved library (defaults + project rows, with the repo-shadowed ones marked), AND
  // the names the bound checkout's own skill directories define. The second list is the only
  // way a caller can tell an assignment to a deleted skill from one the repository provides
  // under a name the library never had.
  //
  // A read, and only a read: skill rows are written straight to Supabase by the editor,
  // because RLS — not this loopback api — is what makes them owner-only.
  projectSkills: (id: string): Promise<ProjectSkillsPayload> =>
    get<ProjectSkillsPayload>(`/projects/${id}/skills`),
  setProjectBinding: (id: string, localRepoPath: string): Promise<Project> =>
    put<Project>(`/projects/${id}/binding`, { localRepoPath }),

  // `prune` is only safe when `projects` is the FULL cloud list; a single-project refresh
  // must leave it false or it would sweep every other cached row.
  syncProjects: (projects: CloudProject[], prune = false): Promise<Project[]> =>
    post<Project[]>('/projects/sync', { projects, prune }),

  // A research of the avatar window (docs/specs/2026-11-16-research-mode.md): a read-only
  // `kind: 'chat'` session in the project's checkout.
  createChat: (projectId: string): Promise<Session> =>
    post<Session>('/sessions/chat', { projectId }),

  // The user is NOT sent: the api takes it from the guard's cached token, so a board
  // client cannot launch a task on somebody else's behalf.
  // `native` launches the harness's own TUI in a pty instead of a managed session. `servers`: the
  // MCP servers a «Розслідування» card's form ticked (docs/specs/2026-12-14-investigation-card.md).
  createSessionFromTask: (taskId: string, images?: ImageInput[], native?: NativeHarness, servers?: string[]): Promise<Session> =>
    post<Session>('/sessions/from-task', { taskId, images, ...(native ? { native } : {}), ...(servers ? { servers } : {}) }),

  // ── Jira. The acting user comes from the guard's token; their Jira token from the
  // machine's registry. Every write returns the refreshed mirror issue so the caller can
  // upsert it without waiting for realtime.
  jiraTokenStatus: (site: string): Promise<JiraTokenStatus> =>
    get<JiraTokenStatus>(`/jira/token?site=${encodeURIComponent(site)}`),
  jiraSetToken: (siteUrl: string, email: string, token: string): Promise<{ displayName: string }> =>
    put<{ displayName: string }>('/jira/token', { siteUrl, email, token }),
  jiraDeleteToken: (site: string): Promise<void> => del(`/jira/token?site=${encodeURIComponent(site)}`),

  jiraBoards: (site: string): Promise<JiraBoardOption[]> =>
    get<JiraBoardOption[]>(`/jira/boards?site=${encodeURIComponent(site)}`),
  jiraConnect: (workspaceId: string, siteUrl: string, boardId: number): Promise<JiraIntegration> =>
    post<JiraIntegration>('/jira/integrations', { workspaceId, siteUrl, boardId }),
  // Disconnect ONE board by its integration id — the workspace's other boards stay.
  jiraDisconnect: (integrationId: string): Promise<void> => del(`/jira/integrations/${integrationId}`),

  jiraSync: (integrationId: string, full = false): Promise<{ synced: boolean }> =>
    post<{ synced: boolean }>(`/jira/sync/${integrationId}`, { full }),

  jiraTransitions: (integrationId: string, key: string): Promise<JiraTransitionWire[]> =>
    get<JiraTransitionWire[]>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/transitions`),
  jiraTransition: (integrationId: string, key: string, transitionId: string): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/transition`, { transitionId }),
  jiraComment: (integrationId: string, key: string, body: string): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/comments`, { body }),
  jiraRefreshIssue: (integrationId: string, key: string): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/refresh`, {}),
  jiraLogWork: (integrationId: string, key: string, draft: JiraWorklogDraftWire): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/worklogs`, draft),
  jiraEditWorklog: (
    integrationId: string,
    key: string,
    worklogId: string,
    draft: JiraWorklogDraftWire,
  ): Promise<JiraIssue> =>
    put<JiraIssue>(
      `/jira/issues/${integrationId}/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}`,
      draft,
    ),
  // The estimate adjustment rides in the query string: a DELETE body is the kind of thing
  // intermediaries drop, and this is the shape the token route already uses.
  jiraDeleteWorklog: (
    integrationId: string,
    key: string,
    worklogId: string,
    adjust?: JiraWorklogAdjustWire,
  ): Promise<JiraIssue> => {
    const q = adjust
      ? `?adjust=${adjust.mode}${'value' in adjust ? `&value=${encodeURIComponent(adjust.value)}` : ''}`
      : '';
    return delJson<JiraIssue>(
      `/jira/issues/${integrationId}/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}${q}`,
    );
  },

  jiraCreateIssue: (integrationId: string, draft: JiraIssueDraftWire): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}`, draft),
  jiraEditIssue: (integrationId: string, key: string, draft: JiraIssueDraftWire): Promise<JiraIssue> =>
    put<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}`, draft),
  // An existing ticket's description as markdown (from Jira's ADF) — the editor's start.
  jiraIssueDescription: (integrationId: string, key: string): Promise<{ markdown: string }> =>
    get<{ markdown: string }>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/description`),
  jiraDeleteIssue: (integrationId: string, key: string): Promise<void> =>
    del(`/jira/issues/${integrationId}/${encodeURIComponent(key)}`),

  jiraEditorOptions: (integrationId: string): Promise<JiraEditorOptions> =>
    get<JiraEditorOptions>(`/jira/editor-options/${integrationId}`),
  jiraAssignableUsers: (integrationId: string, q: string): Promise<JiraAssignableUser[]> =>
    get<JiraAssignableUser[]>(`/jira/assignable/${integrationId}?q=${encodeURIComponent(q)}`),

  jiraUploadAttachment: (
    integrationId: string,
    key: string,
    filename: string,
    data: string,
    mimeType: string,
  ): Promise<JiraIssue> =>
    post<JiraIssue>(`/jira/issues/${integrationId}/${encodeURIComponent(key)}/attachments`, { filename, data, mimeType }),

  // A fetch, not an <a href>: the proxy route is behind the same bearer guard as
  // everything else, so the bytes come back as a Blob the caller turns into an object
  // URL for the actual save.
  jiraDownloadAttachment: (integrationId: string, attachmentId: string): Promise<Blob> =>
    getBlob(`/jira/attachments/${integrationId}/${attachmentId}`),

  // `native` launches the harness's own TUI in a pty instead of a managed session.
  jiraLaunch: (
    integrationId: string,
    key: string,
    projectId: string,
    transitionId?: string,
    images?: ImageInput[],
    native?: NativeHarness,
  ): Promise<{ session: Session; transitionError?: string }> =>
    post<{ session: Session; transitionError?: string }>(
      `/jira/issues/${integrationId}/${encodeURIComponent(key)}/launch`,
      native ? { projectId, transitionId, images, native } : { projectId, transitionId, images },
    ),

  // ── Linear. The acting user comes from the guard's token; their Linear API key from the
  // machine's registry. Every write returns the refreshed mirror issue so the caller can
  // upsert it without waiting for realtime. The action key is the issue identifier («ENG-42»).
  linearTokenStatus: (org: string): Promise<LinearTokenStatus> =>
    get<LinearTokenStatus>(`/linear/token?org=${encodeURIComponent(org)}`),
  linearSetToken: (apiKey: string): Promise<{ displayName: string; orgUrlKey: string; orgName: string }> =>
    put<{ displayName: string; orgUrlKey: string; orgName: string }>('/linear/token', { apiKey }),
  linearDeleteToken: (org: string): Promise<void> => del(`/linear/token?org=${encodeURIComponent(org)}`),

  linearTeams: (org: string): Promise<LinearTeamOption[]> =>
    get<LinearTeamOption[]>(`/linear/teams?org=${encodeURIComponent(org)}`),
  linearConnect: (workspaceId: string, orgUrlKey: string, teamId: string): Promise<LinearIntegration> =>
    post<LinearIntegration>('/linear/integrations', { workspaceId, orgUrlKey, teamId }),
  linearDisconnect: (workspaceId: string): Promise<void> => del(`/linear/integrations/${workspaceId}`),

  linearSync: (workspaceId: string, full = false): Promise<{ synced: boolean }> =>
    post<{ synced: boolean }>(`/linear/sync/${workspaceId}`, { full }),

  linearTransitions: (workspaceId: string, key: string): Promise<LinearTransitionWire[]> =>
    get<LinearTransitionWire[]>(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}/transitions`),
  linearTransition: (workspaceId: string, key: string, transitionId: string): Promise<LinearIssue> =>
    post<LinearIssue>(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}/transition`, { transitionId }),
  linearComment: (workspaceId: string, key: string, body: string): Promise<LinearIssue> =>
    post<LinearIssue>(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}/comments`, { body }),
  linearRefreshIssue: (workspaceId: string, key: string): Promise<LinearIssue> =>
    post<LinearIssue>(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}/refresh`, {}),

  linearCreateIssue: (workspaceId: string, draft: LinearIssueDraftWire): Promise<LinearIssue> =>
    post<LinearIssue>(`/linear/issues/${workspaceId}`, draft),
  linearEditIssue: (workspaceId: string, key: string, draft: LinearIssueDraftWire): Promise<LinearIssue> =>
    put<LinearIssue>(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}`, draft),
  linearDeleteIssue: (workspaceId: string, key: string): Promise<void> =>
    del(`/linear/issues/${workspaceId}/${encodeURIComponent(key)}`),

  linearEditorOptions: (workspaceId: string): Promise<LinearEditorOptions> =>
    get<LinearEditorOptions>(`/linear/editor-options/${workspaceId}`),
  linearAssignableUsers: (workspaceId: string, q: string): Promise<LinearAssignableUser[]> =>
    get<LinearAssignableUser[]>(`/linear/assignable/${workspaceId}?q=${encodeURIComponent(q)}`),

  linearLaunch: (
    workspaceId: string,
    key: string,
    projectId: string,
    transitionId?: string,
    images?: ImageInput[],
    native?: NativeHarness,
  ): Promise<{ session: Session; transitionError?: string }> =>
    post<{ session: Session; transitionError?: string }>(
      `/linear/issues/${workspaceId}/${encodeURIComponent(key)}/launch`,
      native ? { projectId, transitionId, images, native } : { projectId, transitionId, images },
    ),

  // ── Plane. The acting user comes from the guard's token; their Plane API token from the
  // machine's registry, keyed by site + Plane workspace slug. Every write returns the
  // refreshed mirror issue so the caller can upsert it without waiting for realtime. The
  // action key is the work item's key («WEB-42»).
  planeTokenStatus: (site: string, workspace: string): Promise<PlaneTokenStatus> =>
    get<PlaneTokenStatus>(`/plane/token?site=${encodeURIComponent(site)}&workspace=${encodeURIComponent(workspace)}`),
  planeSetToken: (siteUrl: string, workspaceSlug: string, token: string): Promise<{ displayName: string }> =>
    put<{ displayName: string }>('/plane/token', { siteUrl, workspaceSlug, token }),
  planeDeleteToken: (site: string, workspace: string): Promise<void> =>
    del(`/plane/token?site=${encodeURIComponent(site)}&workspace=${encodeURIComponent(workspace)}`),

  planeProjects: (site: string, workspace: string): Promise<PlaneProjectOption[]> =>
    get<PlaneProjectOption[]>(
      `/plane/projects?site=${encodeURIComponent(site)}&workspace=${encodeURIComponent(workspace)}`,
    ),
  planeIntegrations: (workspaceId: string): Promise<PlaneIntegration[]> =>
    get<PlaneIntegration[]>(`/plane/integrations/${workspaceId}`),
  planeConnect: (
    workspaceId: string,
    siteUrl: string,
    workspaceSlug: string,
    projectId: string,
  ): Promise<PlaneIntegration> =>
    post<PlaneIntegration>('/plane/integrations', { workspaceId, siteUrl, workspaceSlug, projectId }),
  // Disconnect ONE project by its integration id — the workspace's other projects stay.
  planeDisconnect: (integrationId: string): Promise<void> => del(`/plane/integrations/${integrationId}`),

  // `rateLimited`: Plane's 60-requests-a-minute budget ran out mid-tick and the api ended the
  // tick quietly — not a failure, the next tick carries on.
  planeSync: (integrationId: string, full = false): Promise<{ synced: boolean; rateLimited?: boolean }> =>
    post<{ synced: boolean; rateLimited?: boolean }>(`/plane/sync/${integrationId}`, { full }),

  planeTransitions: (integrationId: string, key: string): Promise<PlaneTransition[]> =>
    get<PlaneTransition[]>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/transitions`),
  planeTransition: (integrationId: string, key: string, transitionId: string): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/transition`, { transitionId }),
  planeComment: (integrationId: string, key: string, body: string): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/comments`, { body }),
  planeRefreshIssue: (integrationId: string, key: string): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/refresh`, {}),
  planeLogWork: (integrationId: string, key: string, draft: PlaneWorklogDraft): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/worklogs`, draft),
  planeEditWorklog: (
    integrationId: string,
    key: string,
    worklogId: string,
    draft: PlaneWorklogDraft,
  ): Promise<PlaneIssue> =>
    put<PlaneIssue>(
      `/plane/issues/${integrationId}/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}`,
      draft,
    ),
  planeDeleteWorklog: (integrationId: string, key: string, worklogId: string): Promise<PlaneIssue> =>
    delJson<PlaneIssue>(
      `/plane/issues/${integrationId}/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}`,
    ),

  planeCreateIssue: (integrationId: string, draft: PlaneIssueDraft): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}`, draft),
  planeEditIssue: (integrationId: string, key: string, draft: PlaneIssueDraft): Promise<PlaneIssue> =>
    put<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}`, draft),
  // An existing work item's description as markdown (from Plane's editor HTML) — the
  // editor's start.
  planeIssueDescription: (integrationId: string, key: string): Promise<{ markdown: string }> =>
    get<{ markdown: string }>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/description`),
  planeDeleteIssue: (integrationId: string, key: string): Promise<void> =>
    del(`/plane/issues/${integrationId}/${encodeURIComponent(key)}`),

  planeEditorOptions: (integrationId: string): Promise<PlaneEditorOptions> =>
    get<PlaneEditorOptions>(`/plane/editor-options/${integrationId}`),
  planeAssignableUsers: (integrationId: string, q: string): Promise<PlaneAssignableUser[]> =>
    get<PlaneAssignableUser[]>(`/plane/assignable/${integrationId}?q=${encodeURIComponent(q)}`),

  planeUploadAttachment: (
    integrationId: string,
    key: string,
    filename: string,
    data: string,
    mimeType: string,
  ): Promise<PlaneIssue> =>
    post<PlaneIssue>(`/plane/issues/${integrationId}/${encodeURIComponent(key)}/attachments`, { filename, data, mimeType }),

  // A fetch, not an <a href>, for Jira's reason (the bearer guard); the api follows Plane's
  // presigned redirect itself, so the Plane key never reaches the storage host.
  planeDownloadAttachment: (integrationId: string, key: string, attachmentId: string): Promise<Blob> =>
    getBlob(`/plane/attachments/${integrationId}/${encodeURIComponent(key)}/${encodeURIComponent(attachmentId)}`),

  planeLaunch: (
    integrationId: string,
    key: string,
    projectId: string,
    transitionId?: string,
    images?: ImageInput[],
    native?: NativeHarness,
  ): Promise<{ session: Session; transitionError?: string }> =>
    post<{ session: Session; transitionError?: string }>(
      `/plane/issues/${integrationId}/${encodeURIComponent(key)}/launch`,
      native ? { projectId, transitionId, images, native } : { projectId, transitionId, images },
    ),

  // ── Slack. Tokens are per workspace (one Slack app per Kermanych workspace), so every
  // route is addressed by the workspace id rather than by a Slack team.
  slackTokenStatus: (workspaceId: string): Promise<SlackTokenStatus> =>
    get<SlackTokenStatus>(`/slack/token?workspace=${encodeURIComponent(workspaceId)}`),
  slackSetToken: (workspaceId: string, botToken: string, appToken: string): Promise<SlackTokenResult> =>
    put<SlackTokenResult>('/slack/token', { workspaceId, botToken, appToken }),
  slackDeleteToken: (workspaceId: string): Promise<void> =>
    del(`/slack/token?workspace=${encodeURIComponent(workspaceId)}`),

  slackChannels: (workspaceId: string): Promise<SlackChannelOption[]> =>
    get<SlackChannelOption[]>(`/slack/channels?workspace=${encodeURIComponent(workspaceId)}`),
  slackConnect: (workspaceId: string, channelId: string): Promise<SlackIntegration> =>
    post<SlackIntegration>('/slack/integrations', { workspaceId, channelId }),
  slackDisconnect: (workspaceId: string): Promise<void> => del(`/slack/integrations/${workspaceId}`),

  // This member's Slack account. Connecting is two calls around the desktop app's loopback:
  // `slackAccountAuthorize` hands back the URL to open (the PKCE verifier stays in the api),
  // and the code the loopback caught goes to `slackAccountComplete`.
  slackAccount: (workspaceId: string): Promise<SlackAccountStatus> =>
    get<SlackAccountStatus>(`/slack/account?workspace=${encodeURIComponent(workspaceId)}`),
  slackAccountAuthorize: (workspaceId: string, clientId?: string): Promise<{ url: string }> =>
    post<{ url: string }>('/slack/account/authorize', { workspaceId, clientId }),
  slackAccountComplete: (workspaceId: string, code: string): Promise<SlackAccountStatus> =>
    put<SlackAccountStatus>('/slack/account', { workspaceId, code }),
  slackAccountDisconnect: (workspaceId: string): Promise<void> =>
    del(`/slack/account?workspace=${encodeURIComponent(workspaceId)}`),
  slackAccountChannels: (workspaceId: string): Promise<SlackChannelOption[]> =>
    get<SlackChannelOption[]>(`/slack/account/channels?workspace=${encodeURIComponent(workspaceId)}`),
  // The workspace's release-notes channel (owner), and sending one note to it (any member).
  slackSetReleaseNotesChannel: (workspaceId: string, channelId: string): Promise<ReleaseNotesSlack> =>
    put<ReleaseNotesSlack>('/slack/release-notes', { workspaceId, channelId }),
  slackRemoveReleaseNotesChannel: (workspaceId: string): Promise<void> => del(`/slack/release-notes/${workspaceId}`),
  slackSendReleaseNote: (workspaceId: string, noteId: string): Promise<ReleaseNoteSent> =>
    post<ReleaseNoteSent>('/slack/release-notes/send', { workspaceId, noteId }),

  // How many status pushes THIS machine still owes the cloud. Only the local process can
  // see that, so the board polls it (see the api controller for why it is not an event).
  cloudOutbox: (): Promise<{ pending: number }> =>
    get<{ pending: number }>('/cloud/outbox'),

  // This machine's hardware, resource profile and the operator's decision about it. Local-only
  // like the outbox: the profile never goes to the cloud (one user, two machines).
  machineResources: (): Promise<MachineResources> =>
    get<MachineResources>('/machine/resources'),

  updateMachineResources: (u: ResourcesUpdate): Promise<MachineResources> =>
    put<MachineResources>('/machine/resources', u),

  // Re-reads the hardware and clears the decision, so `askConsent` comes back true.
  redetectMachineResources: (): Promise<MachineResources> =>
    post<MachineResources>('/machine/resources/redetect', {}),

  // «Посіпака» on this machine (docs/specs/2026-10-23-minion-auto-run.md, decisions 6 and 8).
  // Local-only like the resource profile: which projects it works for, its cap and its pause
  // never reach the cloud. Every write answers with the whole state, as `minion_update` does.
  minion: (): Promise<MinionState> => get<MinionState>('/minion'),

  // `paused: true` pauses it as the operator; `paused: false` resumes and clears the failures.
  setMinion: (body: { cap?: number; paused?: boolean }): Promise<MinionState> =>
    put<MinionState>('/minion', body),

  setMinionProject: (projectId: string, active: boolean): Promise<MinionState> =>
    put<MinionState>(`/minion/projects/${projectId}`, { active }),

  // «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md, decision 7): the phone remote of
  // this machine. Local-only like «Посіпака»: the switch, the Tailscale checks and the paired
  // phones live in this machine's api. Every write but pairing answers with the whole state, as
  // `remote_update` does.
  remote: (): Promise<RemoteState> => get<RemoteState>('/remote'),

  // On answers in phase `starting`; `tailscale serve` finishes in the background (remote_update).
  setRemote: (enabled: boolean): Promise<RemoteState> => put<RemoteState>('/remote', { enabled }),

  // Re-runs the Tailscale checks (and serve, while on) after the operator fixed something.
  recheckRemote: (): Promise<RemoteState> => post<RemoteState>('/remote/recheck', {}),

  // The AI hint (docs/specs/2026-12-14-remote-ai-hint.md): the checks again, then a short answer
  // in `locale` on what stands in the way and what to do. Waits on the model, ~10 s.
  remoteHint: (locale: Locale): Promise<RemoteHint> => post<RemoteHint>('/remote/hint', { locale }),

  // Linux: `pkexec tailscale set --operator=$USER` — the system password dialog appears.
  remoteOperator: (): Promise<RemoteState> => post<RemoteState>('/remote/operator', {}),

  // A fresh one-time code and its QR; replaces any earlier unused pairing.
  remotePairing: (): Promise<RemotePairing> => post<RemotePairing>('/remote/pairing', {}),

  // DELETE with an answer: the refreshed state, so the list drops the row without a second read.
  removeRemoteDevice: (id: string): Promise<RemoteState> => delJson<RemoteState>(`/remote/devices/${id}`),

  // «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md): the latest state of every PR
  // this machine watches; `pr_loop_update` carries each change after it.
  prLoop: (): Promise<PrLoopState[]> => get<PrLoopState[]>('/pr-loop'),

  // Hand the PR's feedback to the agent now, by hand: the unreported CI failure, the trusted
  // comments, and the untrusted comments whose `keys` are listed. Resets the round counter.
  // `repo`: a linked repository's PR of a cross-repo session (its project id); absent = own.
  prLoopSend: (id: string, keys?: string[], repo?: string): Promise<{ sent: true }> =>
    post<{ sent: true }>(`/sessions/${id}/pr-loop/send`, { ...(keys ? { keys } : {}), ...(repo ? { repo } : {}) }),

  // «Продовжити петлю»: resets the round counter and re-evaluates the session at once.
  prLoopResume: (id: string, repo?: string): Promise<PrLoopState> =>
    post<PrLoopState>(`/sessions/${id}/pr-loop/resume`, repo ? { repo } : {}),

  // The loop's mode and round limit for a project, on this machine only (decision 2).
  prLoopSettings: (projectId: string): Promise<PrLoopSettings> =>
    get<PrLoopSettings>(`/projects/${projectId}/pr-loop-settings`),

  setPrLoopSettings: (projectId: string, patch: Partial<PrLoopSettings>): Promise<PrLoopSettings> =>
    put<PrLoopSettings>(`/projects/${projectId}/pr-loop-settings`, patch),

  // How native TUIs launch on this machine — local-only, applied at a session's next start.
  nativeSettings: (): Promise<NativeSettings> => get<NativeSettings>('/native/settings'),

  setNativeSettings: (s: NativeSettings): Promise<NativeSettings> =>
    put<NativeSettings>('/native/settings', s),

  // «Анкета рішень» on this machine (docs/specs/2026-12-02-decision-questionnaire-switch.md) —
  // local-only, applied at a session's next start or resume.
  questionnaireSettings: (): Promise<QuestionnaireSettings> => get<QuestionnaireSettings>('/account/questionnaire'),

  setQuestionnaireSettings: (s: QuestionnaireSettings): Promise<QuestionnaireSettings> =>
    put<QuestionnaireSettings>('/account/questionnaire', s),

  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md, decision 7): whether a session
  // paused by the plan's usage limit is continued automatically; local-only, read when a turn pauses.
  limitPauseSettings: (): Promise<LimitPauseSettings> => get<LimitPauseSettings>('/account/limit-pause'),

  setLimitPauseSettings: (s: LimitPauseSettings): Promise<LimitPauseSettings> =>
    put<LimitPauseSettings>('/account/limit-pause', s),

  // The UI's language on this machine: the api names the sessions and cards it creates in it.
  setUiLocale: (locale: Locale): Promise<{ locale: Locale }> => put<{ locale: Locale }>('/account/ui-locale', { locale }),

  // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md, decision
  // 12): whether a turn the app's restart cut is continued after the start; local-only, read at start.
  restartResumeSettings: (): Promise<RestartResumeSettings> => get<RestartResumeSettings>('/account/restart-resume'),

  setRestartResumeSettings: (s: RestartResumeSettings): Promise<RestartResumeSettings> =>
    put<RestartResumeSettings>('/account/restart-resume', s),

  // «Тестувальник» settings of a project on this machine (docs/specs/2026-11-04-qa-tester-agent.md,
  // decisions 4 and 14). Local only and passwords included: the agent never gets them, the
  // operator's own settings form does. The PUT answers with what the api stored (trimmed, ids).
  getTesterSettings: (projectId: string): Promise<TesterSettings> =>
    get<TesterSettings>(`/tester/projects/${projectId}`),

  putTesterSettings: (projectId: string, settings: TesterSettings): Promise<TesterSettings> =>
    put<TesterSettings>(`/tester/projects/${projectId}`, settings),

  // The watchdog's «Зупинити команду»: the api kills only a subtree that session started
  // after it became ready, never the agent or its MCP servers.
  killAgentCommand: (sessionId: string, pid: number): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>('/machine/kill', { sessionId, pid }),

  // What the provider plan behind this machine's agents has left (percent of each rolling
  // rate-limit window). Local-only, like the outbox above: only this process can ask omp.
  subscriptionUsage: (): Promise<SubscriptionUsage> =>
    get<SubscriptionUsage>('/usage/subscription'),

  // One turn of the Менеджмент assistant, streamed (`postStream`). Local-only for the same
  // reason as the two calls above: the model is reached by spawning `omp` on THIS machine
  // (apps/api/src/management), and only this process has the binary, the provider credentials
  // and the local registry that turns project ids into repository paths. There is no cloud
  // route to fall back to.
  managementChat: (ask: ManagementChatAsk, onProgress: (p: AssistantProgress) => void): Promise<ManagementChatReply> =>
    postStream<ManagementChatReply>('/management/chat', ask, onProgress),

  // «Зупинити» / Esc: the running turn of that conversation ends with what it wrote.
  stopManagementChat: (conversationId: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>('/management/chat/stop', { conversationId }),

  // Drops the omp child behind a conversation, so «Новий чат» starts with no history rather
  // than a fresh transcript in front of a model that still remembers the old one.
  resetManagementChat: (conversationId: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>('/management/chat/reset', { conversationId }),

  // ЦУК (docs/specs/2026-11-04-cuk-control-console.md): one global conversation per signed-in
  // user — the api keys it by the guard's user id, so none of these calls names a conversation.
  cukChat: (ask: CukChatAsk, onProgress: (p: AssistantProgress) => void): Promise<CukChatReply> =>
    postStream<CukChatReply>('/cuk/chat', ask, onProgress),

  stopCukChat: (): Promise<{ ok: boolean }> => post<{ ok: boolean }>('/cuk/chat/stop', {}),

  resetCukChat: (): Promise<{ ok: boolean }> => post<{ ok: boolean }>('/cuk/chat/reset', {}),

  // «Задачі за розкладом» (docs/specs/2026-11-06-scheduled-tasks.md, decision 1): personal and
  // machine-local, so only this api has them. A refused draft or patch is a 400 with the core
  // rejection's `code`+`params`, which ApiError localizes. The list also arrives whole with every
  // `schedules_update`, slips one by one with `schedule_slip`.
  schedules: (): Promise<{ tasks: ScheduledTask[] }> => get<{ tasks: ScheduledTask[] }>('/schedules'),

  createSchedule: (draft: ScheduleDraft): Promise<ScheduledTask> => post<ScheduledTask>('/schedules', draft),

  patchSchedule: (id: string, p: SchedulePatch): Promise<ScheduledTask> =>
    patch<ScheduledTask>(`/schedules/${encodeURIComponent(id)}`, p),

  deleteSchedule: (id: string): Promise<void> => del(`/schedules/${encodeURIComponent(id)}`),

  runSchedule: (id: string): Promise<{ run: ScheduleRun }> =>
    post<{ run: ScheduleRun }>(`/schedules/${encodeURIComponent(id)}/run`, {}),

  // Newest first, at most SCHEDULE_RUNS_KEEP.
  scheduleRuns: (id: string): Promise<{ runs: ScheduleRun[] }> =>
    get<{ runs: ScheduleRun[] }>(`/schedules/${encodeURIComponent(id)}/runs`),

  // Run memory (docs/specs/2026-11-23-scheduled-task-run-memory.md): the operator's verdict on a
  // `done` run's result, `null` takes it back; the echo is `schedule_run_update`.
  reactScheduleRun: (id: string, runId: string, reaction: ScheduleRunReaction | null): Promise<{ run: ScheduleRun }> =>
    put<{ run: ScheduleRun }>(`/schedules/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/reaction`, { reaction }),

  // «Очистити нотатки»: earlier runs' notes stop reaching the next run; answers with the task.
  clearScheduleNotes: (id: string): Promise<ScheduledTask> =>
    post<ScheduledTask>(`/schedules/${encodeURIComponent(id)}/notes/clear`, {}),

  // Newest first; a snoozed slip is left out until its time, then re-sent as `schedule_slip`.
  scheduleSlips: (): Promise<{ slips: ScheduleSlip[] }> => get<{ slips: ScheduleSlip[] }>('/schedules/slips'),

  // `ids` absent marks every slip seen.
  markScheduleSlipsSeen: (ids?: readonly string[]): Promise<{ ok: true }> =>
    post<{ ok: true }>('/schedules/slips/seen', ids ? { ids } : {}),

  snoozeScheduleSlip: (id: string, minutes: 10 | 60): Promise<{ ok: true }> =>
    post<{ ok: true }>(`/schedules/slips/${encodeURIComponent(id)}/snooze`, { minutes }),

  // «Видалити сповіщення»: the slip only; its run stays in the task's history.
  deleteScheduleSlip: (id: string): Promise<void> => del(`/schedules/slips/${encodeURIComponent(id)}`),

  // «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): this machine's cards, newest
  // first. The list also arrives whole with every `advice_update`.
  advice: (): Promise<{ advice: Advice[] }> => get<{ advice: Advice[] }>('/advice'),

  markAdviceSeen: (ids: readonly string[]): Promise<{ ok: true }> => post<{ ok: true }>('/advice/seen', { ids }),

  adviceLater: (id: string): Promise<{ ok: true }> => post<{ ok: true }>(`/advice/${encodeURIComponent(id)}/later`, {}),

  dismissAdvice: (id: string): Promise<{ ok: true }> => post<{ ok: true }>(`/advice/${encodeURIComponent(id)}/dismiss`, {}),

  // The last check's answers; one project's, read now (it may fetch the base branch).
  adviceSetups: (): Promise<{ setups: ProjectSetup[] }> => get<{ setups: ProjectSetup[] }>('/advice/setup'),

  adviceSetup: (projectId: string): Promise<ProjectSetup> => get<ProjectSetup>(`/advice/setup/${encodeURIComponent(projectId)}`),

  // «Не цікаво» on an item, and «Повернути»; both answer with the project's new count.
  muteSetupItem: (projectId: string, key: SetupItemKey, muted: boolean): Promise<ProjectSetup> => {
    const path = `/advice/setup/${encodeURIComponent(projectId)}/items/${key}/mute`;
    return muted ? post<ProjectSetup>(path, {}) : delJson<ProjectSetup>(path);
  },

  adviceSettings: (): Promise<AdviceSettings> => get<AdviceSettings>('/advice/settings'),

  // Changes only the switches it names.
  setAdviceSettings: (s: Partial<AdviceSettings>): Promise<AdviceSettings> => put<AdviceSettings>('/advice/settings', s),

  // The local counter the feature tips rest on (lib/telemetry.ts `onFeatureUse`).
  featureUsed: (feature: string, client: 'desktop' | 'web'): Promise<{ ok: true }> => post<{ ok: true }>('/advice/features/used', { feature, client }),

  // «Тестування»: runs are started and stopped by this machine's api (it drives the agent and
  // the testing copy); the cloud row answers at once and `test_run_update` follows every change.
  // A refusal (the platform, no browser host, an unbound checkout, the session's state) throws
  // `TestRunRefusedError` with core's `refusal` code.
  testingStartRun: (input: TestRunStartInput): Promise<TestRun> =>
    post<TestRun>('/testing/runs', input).catch((e: unknown) => {
      const refusal = e instanceof ApiError ? e.body?.refusal : undefined;
      throw typeof refusal === 'string' ? new TestRunRefusedError(e as ApiError, refusal as TestRunRefusal) : e;
    }),

  testingStopRun: (id: string): Promise<{ ok: true }> =>
    post<{ ok: true }>(`/testing/runs/${encodeURIComponent(id)}/stop`, {}),

  // A deleted run's agent session on this machine — its log and omp conversation; none when
  // another machine drove the run.
  testingForgetRun: (id: string): Promise<void> => del(`/testing/runs/${encodeURIComponent(id)}/session`),

  // «Розбити на кроки»: a free-text description → steps and the warnings about them (one model
  // turn that reads the app's code and the tester's accounts).
  testingDraftSteps: (projectId: string, text: string): Promise<DraftedSteps> => post<DraftedSteps>('/testing/draft-steps', { projectId, text }),

  // «Уточнити кроки за запуском»: the scenario as the editor holds it → the changes the run suggests.
  testingRefineSteps: (input: { projectId: string; runId: string; scenarioId: string } & TestScenarioInput): Promise<RefinedSteps> =>
    post<RefinedSteps>('/testing/refine-steps', input),

  // «Обговорення» of a finished run (docs/specs/2026-12-14-testing-verdict-dispute.md): the
  // member's message, the tester agent's reply (one model turn) and the run as the reply left it.
  testingDiscuss: (runId: string, input: { text: string; stepId?: string | undefined }): Promise<{ message: TestRunMessage; reply: TestRunMessage; run: TestRun }> =>
    post<{ message: TestRunMessage; reply: TestRunMessage; run: TestRun }>(`/testing/runs/${encodeURIComponent(runId)}/messages`, input),

  testingCopies: (projectId: string): Promise<TestingCopy[]> =>
    get<TestingCopy[]>(`/testing/projects/${encodeURIComponent(projectId)}/copies`),

  // «Очистити»: the copy's preview, worktree and row; refused while a run uses it.
  testingRemoveCopy: (id: string): Promise<void> => del(`/testing/copies/${encodeURIComponent(id)}`),

  // «Аналітика» (docs/specs/2026-11-07-developer-analytics.md): personal and machine-local
  // (decision 1), aggregated in the api from this machine's ledger (decision 9). `projectIds`
  // absent = every project on this machine; `tz` sets the day boundaries and the heat map's
  // weekday/hour, so the browser's zone is the one the operator reads in.
  analytics: (params: { period: AnalyticsPeriod; projectIds?: readonly string[] | undefined; tz: string }): Promise<AnalyticsReport> => {
    const q = new URLSearchParams({ period: params.period, tz: params.tz });
    if (params.projectIds) q.set('projectIds', params.projectIds.join(','));
    return get<AnalyticsReport>(`/analytics?${q.toString()}`);
  },

  // Write release notes from the bound repo's git history — local-only for the same
  // reason as the chat above. Generation only: the document comes back to the browser,
  // and stores/release-notes.ts saves it to the cloud under the user's own JWT.
  generateReleaseNotes: (ask: ReleaseNotesAsk): Promise<ReleaseNotesReply> =>
    post<ReleaseNotesReply>('/management/release-notes', ask),

  // The commit authors of those projects, branches and period — the people the per-person
  // form lets the operator pick. Git only, no model turn.
  releaseNotesAuthors: (ask: ReleaseNotesAuthorsAsk): Promise<ReleaseNotesAuthorsReply> =>
    post<ReleaseNotesAuthorsReply>('/management/release-notes/authors', ask),

  // The chat is promoted onto a card the UI has already minted: `taskId` is that card, and
  // the guard reads who may run it from its own token, never from this body.
  promoteChat: (id: string, taskId: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/promote`, { taskId }),

  // «Розслідування» (docs/specs/2026-12-14-investigation-card.md, decisions 9 and 10): «Виправити»
  // turns the same session into an agent on a `fix/…` branch; «Знахідка» asks it to file its
  // conclusion as a finding.
  fixInvestigation: (id: string): Promise<Session> => post<Session>(`/sessions/${id}/investigation/fix`, {}),
  investigationFinding: (id: string): Promise<{ ok: true }> => post<{ ok: true }>(`/sessions/${id}/investigation/finding`, {}),

  // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decisions 4–7): the guide's
  // versions with their checks, ascending; «Ще раз» restarts a version's model review (its result
  // arrives as `port_guide_update`); «Попросити прибрати» sends the agent the hits and notes.
  portGuides: (id: string): Promise<PortGuideVersion[]> => get<PortGuideVersion[]>(`/sessions/${id}/port-guides`),
  reviewPortGuide: (id: string, version: number): Promise<PortGuideVersion> =>
    post<PortGuideVersion>(`/sessions/${id}/port-guides/${version}/review`, {}),
  askPortGuideFix: (id: string, version: number): Promise<{ ok: true }> => post<{ ok: true }>(`/sessions/${id}/port-guides/${version}/ask-fix`, {}),

  // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): the tasks a session's agent handed
  // over, oldest first, and the operator's decision on one. The board card is created first, by the
  // board store; `delegationFiled` records it, and the launch is `createSessionFromTask` after it.
  delegations: (id: string): Promise<Delegation[]> => get<Delegation[]>(`/sessions/${id}/delegations`),
  delegationFiled: (
    id: string,
    card: { taskId: string; title: string; description: string; projectIds: string[]; model?: string; effort?: ThinkingLevel },
  ): Promise<Delegation> => post<Delegation>(`/delegations/${id}/filed`, card),
  rejectDelegation: (id: string): Promise<Delegation> => post<Delegation>(`/delegations/${id}/reject`, {}),

  // `voice`: the text is a transcript from a voice conversation (docs/specs/2026-11-02-voice-conversation.md).
  sendMessage: (id: string, text: string, mode: MessageMode, images?: ImageInput[], voice?: boolean): Promise<unknown> =>
    post(`/sessions/${id}/message`, { text, mode, images, ...(voice ? { voice: true } : {}) }),

  setEffort: (id: string, level: ThinkingLevel): Promise<Session> =>
    post<Session>(`/sessions/${id}/effort`, { level }),

  // Composer word completion (docs/specs/2026-12-14-composer-history-and-word-completion.md): the
  // rest of the word at `cursor` from the session's running omp child, or null. Never wakes a
  // dormant session. The feedback says whether the suggestion shown there was taken.
  predictWord: (id: string, text: string, cursor: number): Promise<{ suffix: string | null }> =>
    post<{ suffix: string | null }>(`/sessions/${id}/predict-word`, { text, cursor }),
  predictWordFeedback: (id: string, text: string, cursor: number, suggestion: string, accepted: boolean): Promise<{ ok: true }> =>
    post<{ ok: true }>(`/sessions/${id}/predict-word/feedback`, { text, cursor, suggestion, accepted }),

  // The local omp catalog for this machine — GET /models. Empty when omp is unreadable, and
  // the pickers degrade to «за замовчуванням» on their own.
  models: (): Promise<ModelOption[]> => get<ModelOption[]>('/models'),

  // «Гвіздки»'s AI opponents (docs/specs/2026-11-19-nail-game-ai-opponents.md): a fresh omp
  // child per opponent model for the round, one move per call, and the children stopped after.
  // Every move is a real call to that model on the operator's own plan.
  nailGameWarm: (models: string[]): Promise<{ ok: true }> => post<{ ok: true }>('/nail-game/ai/warm', { models }),
  nailGameMove: (model: string, board: NailGameBoard): Promise<NailGameMove> =>
    post<NailGameMove>('/nail-game/ai/move', { model, board }),
  nailGameRelease: (models: string[]): Promise<{ ok: true }> => post<{ ok: true }>('/nail-game/ai/release', { models }),

  // Change a running (or dormant) session's model and/or effort. `provider` rides along so
  // omp's set_model can address the model; the api answers with the updated session.
  setSessionModel: (
    id: string,
    patch: { model?: string; provider?: string; effort?: ThinkingLevel },
  ): Promise<Session> => post<Session>(`/sessions/${id}/model`, patch),

  answerUi: (id: string, res: RpcExtensionUIResponse): Promise<unknown> =>
    post(`/sessions/${id}/answer`, { res }),

  // «Анкета рішень» as it stands on screen, kept by the api so a reloaded window, «Пульт» and a
  // restart open the form where it was (docs/specs/2026-12-16-persist-decision-questionnaire.md).
  saveDecisionDraft: (id: string, requestId: string, answers: DecisionAnswer[]): Promise<{ saved: boolean }> =>
    put<{ saved: boolean }>(`/sessions/${id}/decision-draft`, { requestId, answers }),

  stopSession: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/stop`, {}),

  // Was Promise<Response> with no r.ok check; now it throws like every sibling.
  deleteSession: (id: string): Promise<void> => del(`/sessions/${id}`),

  loadTranscript: (id: string): Promise<TranscriptEntry[]> =>
    get<TranscriptEntry[]>(`/sessions/${id}/transcript`),

  getToolDetail: (sessionId: string, callId: string): Promise<{ lines: ToolLine[]; totalLines: number }> =>
    get<{ lines: ToolLine[]; totalLines: number }>(`/sessions/${sessionId}/tools/${encodeURIComponent(callId)}`),

  // «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md): a screenshot a tool row names,
  // as a Blob — the route is behind the bearer guard, so an <img> cannot load it directly.
  sessionShot: (sessionId: string, name: string): Promise<Blob> =>
    getBlob(`/sessions/${sessionId}/shots/${encodeURIComponent(name)}`),
  // The screenshots the session's agent marked as the pull request's evidence, in marking order.
  sessionEvidence: (sessionId: string): Promise<{ items: EvidenceItem[] }> =>
    get<{ items: EvidenceItem[] }>(`/sessions/${sessionId}/evidence`),

  // «Знахідки»: what the session's agent reported outside its task, in creation order. The
  // writes only move the finding's local state — the card or issue itself is created
  // first, by the board store or the Jira route, and the target is reported here afterwards.
  sessionFindings: (id: string): Promise<AgentFinding[]> =>
    get<AgentFinding[]>(`/sessions/${id}/findings`),
  fileFinding: (id: string, findingId: string, target: FindingTarget): Promise<AgentFinding> =>
    post<AgentFinding>(`/sessions/${id}/findings/${encodeURIComponent(findingId)}/filed`, target),
  dismissFinding: (id: string, findingId: string): Promise<AgentFinding> =>
    post<AgentFinding>(`/sessions/${id}/findings/${encodeURIComponent(findingId)}/dismiss`, {}),
  reopenFinding: (id: string, findingId: string): Promise<AgentFinding> =>
    post<AgentFinding>(`/sessions/${id}/findings/${encodeURIComponent(findingId)}/reopen`, {}),

  // «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): «Розібрати» files a card over the
  // chosen open findings of one project and launches it; the operator's decision on what a triage
  // found solved answers the ids it moved.
  startFindingsTriage: (projectId: string, findingIds: readonly string[]): Promise<Session> =>
    post<Session>(`/projects/${projectId}/findings-triage`, { findingIds }),
  decideTriage: (ids: readonly string[], decision: TriageDecision): Promise<{ ids: string[] }> =>
    post<{ ids: string[] }>(`/findings/triage/${decision}`, { ids }),

  // The project-wide «Знахідки» inbox (docs/specs/2026-12-08-findings-inbox.md): every session's
  // findings in those projects, newest first. `projectIds` absent = every project on this machine,
  // present-but-empty = none (as `analytics`); `all` adds the filed and dismissed ones. Decisions
  // go through each finding's own session (`fileFinding` / `dismissFinding` / `reopenFinding`).
  findings: (params: { projectIds?: readonly string[] | undefined; status: 'open' | 'all' }): Promise<ProjectFinding[]> => {
    const q = new URLSearchParams({ status: params.status });
    if (params.projectIds) q.set('projectIds', params.projectIds.join(','));
    return get<ProjectFinding[]>(`/findings?${q.toString()}`);
  },

  getSubagentTranscript: (id: string, subagentId: string): Promise<TranscriptEntry[]> =>
    get<TranscriptEntry[]>(`/sessions/${id}/subagents/${encodeURIComponent(subagentId)}/transcript`),

  // `hidden` is the skill import picker's mode: dot-folders listed, skill folders marked.
  // `files` is the «@ Файл» picker's «Комп'ютер» scope: files listed too, nothing hidden.
  listDirs: (path?: string, opts?: { hidden?: boolean; files?: boolean }): Promise<DirListing> => {
    const q = new URLSearchParams();
    if (path) q.set('path', path);
    if (opts?.hidden) q.set('hidden', '1');
    if (opts?.files) q.set('files', '1');
    const qs = q.toString();
    return get<DirListing>(`/fs/list${qs ? `?${qs}` : ''}`);
  },

  // The project wizard (docs/specs/2026-11-18-first-run-and-project-wizard.md). A token only
  // ever travels in a request BODY, never in a URL, so it cannot end up in an access log.
  gitInspect: (path: string): Promise<GitInspect> => post<GitInspect>('/git/inspect', { path }),
  // `provider` picks the username git presents the token under (docs/specs/2026-12-07-git-providers.md,
  // decision 10): a self-managed GitLab's host does not say it.
  // `auth` is a token, or this machine's account for the provider (docs/specs/2026-12-22-git-account-sign-in.md).
  gitRemoteHead: (url: string, auth?: GitAuth): Promise<{ defaultBranch: string | null }> =>
    post<{ defaultBranch: string | null }>('/git/remote-head', { url, ...(auth ?? {}) }),
  // Answers the job in `cloning`; every later state arrives as the `git_clone` server event.
  gitClone: (body: { url: string; parentDir: string; dirName: string } & Partial<GitAuth>): Promise<GitCloneState> =>
    post<GitCloneState>('/git/clone', body),
  gitCloneState: (jobId: string): Promise<GitCloneState> =>
    get<GitCloneState>(`/git/clone/${encodeURIComponent(jobId)}`),
  gitCloneCancel: (jobId: string): Promise<GitCloneState> =>
    post<GitCloneState>(`/git/clone/${encodeURIComponent(jobId)}/cancel`, {}),
  // The wizard's «Перевірити» and step 2's repository list, on the chosen provider. `server` is a
  // GitLab host (gitlab.com when absent); the api ignores it for the other two.
  gitHostTokenCheck: (body: GitHostTarget): Promise<{ login: string }> =>
    post<{ login: string }>('/git-host/token-check', body),
  gitHostRepos: (body: GitHostTarget): Promise<GitRepo[]> =>
    post<GitRepo[]>('/git-host/repos', body),

  // «Git-акаунти»: this machine's sign-ins to GitHub / gitlab.com / Bitbucket Cloud.
  gitAccounts: (): Promise<GitAccount[]> => get<GitAccount[]>('/git-accounts'),
  gitAccountDeviceStart: (): Promise<GitDeviceCode> => post<GitDeviceCode>('/git-accounts/github/device', {}),
  gitAccountDevicePoll: (): Promise<GitDevicePoll> => post<GitDevicePoll>('/git-accounts/github/device/poll', {}),
  gitAccountAuthorize: (provider: 'gitlab' | 'bitbucket'): Promise<{ url: string }> =>
    post<{ url: string }>(`/git-accounts/${provider}/authorize`, {}),
  gitAccountComplete: (provider: 'gitlab' | 'bitbucket', code: string): Promise<GitAccount> =>
    put<GitAccount>(`/git-accounts/${provider}`, { code }),
  gitAccountDisconnect: (provider: GitProvider): Promise<void> => del(`/git-accounts/${provider}`),
  // What the project's git calls use now: GIT_TOKEN, the account, or nothing. Asks the host.
  projectGitSource: (id: string): Promise<GitCredentialSource> =>
    get<GitCredentialSource>(`/projects/${encodeURIComponent(id)}/git-source`),

  // The «Навички» import picker: this machine's skill folders, read by the local api.
  skillImportRoots: (): Promise<SkillImportRoot[]> => get<SkillImportRoot[]>('/skills/import/roots'),
  skillImportScan: (path: string): Promise<SkillImportScan> =>
    get<SkillImportScan>(`/skills/import/scan?path=${encodeURIComponent(path)}`),
  skillImportRead: (dir: string): Promise<SkillImportRead> =>
    get<SkillImportRead>(`/skills/import/read?dir=${encodeURIComponent(dir)}`),

  // «ШІ-команда → MCP-сервери» (docs/specs/2026-11-14-project-mcp-servers.md): the checkout's MCP
  // files, read and written by the local api. A write answers the fresh view, or the codex table
  // it stopped at.
  mcpView: (id: string): Promise<McpProjectView> => get<McpProjectView>(`/projects/${id}/mcp`),
  // The sidebar's MCP mark (docs/specs/2026-12-02-sidebar-mcp-mark.md): every bound project at once.
  mcpSummary: (): Promise<McpSummary> => get<McpSummary>('/mcp/summary'),
  mcpCreate: (id: string, name: string, body: McpSaveBody): Promise<McpWriteResult> =>
    post<McpWriteResult>(`/projects/${id}/mcp`, { ...body, name }),
  mcpUpdate: (id: string, name: string, body: McpSaveBody): Promise<McpWriteResult> =>
    put<McpWriteResult>(`/projects/${id}/mcp/${encodeURIComponent(name)}`, body),
  mcpRemove: (id: string, name: string, location: McpServerRow['location'] = 'root'): Promise<McpProjectView> =>
    delJson<McpProjectView>(`/projects/${id}/mcp/${encodeURIComponent(name)}?location=${location}`),
  mcpCopy: (id: string, name: string, replaceCodex = false): Promise<McpWriteResult> =>
    post<McpWriteResult>(`/projects/${id}/mcp/${encodeURIComponent(name)}/copy`, { replaceCodex }),
  mcpMoveToRoot: (id: string, name: string, replaceCodex = false): Promise<McpWriteResult> =>
    post<McpWriteResult>(`/projects/${id}/mcp/${encodeURIComponent(name)}/move-to-root`, { replaceCodex }),
  mcpCheck: (id: string, name: string, location: McpServerRow['location']): Promise<McpCheckResult> =>
    post<McpCheckResult>(`/projects/${id}/mcp/${encodeURIComponent(name)}/check?location=${location}`, {}),

  listBranches: (id: string): Promise<{ branches: string[]; current: string; default: string | null }> =>
    get<{ branches: string[]; current: string; default: string | null }>(`/projects/${id}/branches`),

  // Where the checkout stands against the base its environment runs, for a «Розслідування» card's
  // form (decision 3). Local git, no fetch.
  projectCheckout: (id: string): Promise<CheckoutState> => get<CheckoutState>(`/projects/${id}/checkout`),

  pullProject: (id: string): Promise<{ ok: boolean; out: string }> =>
    post<{ ok: boolean; out: string }>(`/projects/${id}/pull`, {}),

  // The sidebar row menu (docs/specs/2026-12-12-sidebar-item-menu.md): the bound repo in the
  // editor, or in the system file manager.
  openProjectFolder: (id: string, target: 'editor' | 'reveal'): Promise<{ ok: true }> =>
    post<{ ok: true }>(`/projects/${id}/${target}`, {}),

  projectIncoming: (id: string, fetch: boolean): Promise<{ behind: number; branch: string }> =>
    get<{ behind: number; branch: string }>(`/projects/${id}/incoming${fetch ? '?fetch=1' : ''}`),

  getEnv: (id: string, file?: string): Promise<EnvFileView> =>
    get<EnvFileView>(`/projects/${id}/env${file ? `?file=${encodeURIComponent(file)}` : ''}`),

  saveEnv: (
    id: string,
    edits: { file?: string; set?: Record<string, string>; remove?: string[] },
  ): Promise<EnvFileView> => put<EnvFileView>(`/projects/${id}/env`, edits),

  // The live preview (docs/specs/2026-11-03-session-browser-preview.md). The config is read
  // from the session directory on every `previewInfo`; a start answers at once (normally
  // `starting`) and reports its progress through `preview_update`.
  previewInfo: (id: string): Promise<PreviewInfo> => get<PreviewInfo>(`/sessions/${id}/preview`),

  // `platform` / `base` (a Mobile project, docs/specs/2026-11-03-mobile-device-preview.md,
  // decision 6): the device to start on; a base other than the session's clone re-clones it.
  startPreview: (
    id: string,
    opts: { restart?: boolean; platform?: DevicePlatform; base?: string } = {},
  ): Promise<PreviewState> => post<PreviewState>(`/sessions/${id}/preview`, opts),

  // The app of a Mobile preview (decision 11): «Запустити застосунок» after it exited.
  previewApp: (id: string, action: 'launch' | 'terminate' | 'restart'): Promise<PreviewState> =>
    post<PreviewState>(`/sessions/${id}/preview/app`, { action }),

  stopPreview: (id: string): Promise<void> => del(`/sessions/${id}/preview`),

  // Lines of `step` with `seq > since` (the cursor of the previous answer's `next`).
  previewLogs: (id: string, step: string, since: number): Promise<PreviewLogs> =>
    get<PreviewLogs>(`/sessions/${id}/preview/logs?step=${encodeURIComponent(step)}&since=${since}`),

  // «Доручити агенту»: Kermanych asks the session's agent to write `.kermanych/preview.json`.
  configurePreview: (id: string): Promise<{ sent: true }> =>
    post<{ sent: true }>(`/sessions/${id}/preview/configure`, {}),

  // «Репозиторій» of the preview row: the repository of a multi-repo session its preview runs
  // from (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7). The running preview stops.
  setPreviewRepo: (id: string, projectId: string): Promise<Session> =>
    put<Session>(`/sessions/${id}/preview/repo`, { projectId }),

  // «Додати репозиторій» (decision 8): one more project of the workspace joins a running session
  // between its agent's turns. Refused with a coded reason.
  addSessionRepo: (id: string, projectId: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/repos`, { projectId }),

  // Worktree setup (docs/specs/2026-12-02-worktree-setup.md): the worktree's `.kermanych/worktree.json`
  // and the latest run, read fresh; the run's log after the cursor `since` (a changed `run` means
  // a new run: clear); a rerun (refused with `worktree_setup_turn_running` during a turn); and
  // «Налаштувати», which asks the agent to write the file with the `worktree-config` skill.
  worktreeSetup: (id: string): Promise<WorktreeSetupInfo> => get<WorktreeSetupInfo>(`/sessions/${id}/worktree-setup`),
  worktreeSetupLogs: (id: string, since: number): Promise<WorktreeSetupLogs> =>
    get<WorktreeSetupLogs>(`/sessions/${id}/worktree-setup/logs?since=${since}`),
  rerunWorktreeSetup: (id: string): Promise<{ ok: true }> => post<{ ok: true }>(`/sessions/${id}/worktree-setup`, {}),
  configureWorktreeSetup: (id: string): Promise<{ sent: true }> =>
    post<{ sent: true }>(`/sessions/${id}/worktree-setup/configure`, {}),

  // Per project (docs/specs/2026-12-03-project-worktree-setup.md): what `origin/<base>` holds and
  // the open setup card (fetches origin first, so it can take a few seconds); and the project's
  // «Налаштувати», which files the `worktree-setup` card and launches it — answers with the
  // session (refused with `worktree_setup_card_open` while a card is open).
  projectWorktreeSetup: (projectId: string): Promise<ProjectWorktreeSetup> =>
    get<ProjectWorktreeSetup>(`/projects/${projectId}/worktree-setup`),
  configureProjectWorktreeSetup: (projectId: string): Promise<Session> =>
    post<Session>(`/projects/${projectId}/worktree-setup/configure`, {}),

  // «Змінні»: the `.env` of the directory the session's preview runs from (its worktree).
  getSessionEnv: (id: string): Promise<EnvFileView> => get<EnvFileView>(`/sessions/${id}/env`),
  saveSessionEnv: (id: string, edits: { set?: Record<string, string>; remove?: string[] }): Promise<EnvFileView> =>
    put<EnvFileView>(`/sessions/${id}/env`, edits),

  // The session's device (docs/specs/2026-11-03-mobile-device-preview.md): the tooling, the
  // base devices of this machine, the project's choice, the session's clone and the pause.
  deviceInfo: (id: string): Promise<DeviceInfo> => get<DeviceInfo>(`/sessions/${id}/device`),

  // The project's base device on this machine (local registry only, decision 6).
  setDeviceChoice: (projectId: string, choice: DeviceChoice): Promise<DeviceChoice> =>
    put<DeviceChoice>(`/projects/${projectId}/device-choice`, choice),

  // The «Агент» pause: `device_*` and preview start/stop refuse the agent while it is on.
  setDevicePaused: (id: string, paused: boolean): Promise<{ paused: boolean }> =>
    put<{ paused: boolean }>(`/sessions/${id}/device/pause`, { paused }),

  // «◎ Вказати»: the element under a point given as fractions of the screen.
  devicePick: (id: string, point: { x: number; y: number }): Promise<DevicePick> =>
    post<DevicePick>(`/sessions/${id}/device/pick`, point),

  deviceScreenshot: (id: string): Promise<Blob> => getBlob(`/sessions/${id}/device/screenshot`),

  finishInfo: (
    id: string,
  ): Promise<{
    branch: string;
    target: string;
    ahead: number;
    // Commits of origin/<target> the branch lacks, against the last-known origin ref (0 without one).
    behind: number;
    dirty: boolean;
    conflicts: string[];
    files: { path: string; added: number; removed: number }[];
    docsGate: DocsGate;
    // What «Створити ПР» does first (docs/specs/2026-12-22-agent-team-workflow.md): `run` —
    // «Ревізор» checks the branch; `reused` — a check already read these very changes, and its
    // result goes into the PR; `none` — no check (switched off, a native session, documents only).
    reviewCheck: 'run' | 'reused' | 'none';
    // A cross-repo session's linked repositories (docs/specs/2026-12-02-cross-repo-cards.md,
    // decision 9); the fields above stay the session's own repository.
    repos?: RepoChanges[];
  }> => get(`/sessions/${id}/finish`),

  // `repo`: a linked repository of a cross-repo session (its project id); absent = own.
  fileDiff: (id: string, path: string, repo?: string): Promise<FileDiff> =>
    get<FileDiff>(`/sessions/${id}/diff?path=${encodeURIComponent(path)}${repoQuery(repo)}`),

  sessionTree: (id: string, path: string): Promise<TreeEntry[]> =>
    get<TreeEntry[]>(`/sessions/${id}/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`),

  // `repo`: one repository of a multi-repo session, by project id; absent = a «Файли» path.
  sessionFile: (id: string, path: string, repo?: string): Promise<FileContent> =>
    get<FileContent>(`/sessions/${id}/file?path=${encodeURIComponent(path)}${repoQuery(repo)}`),

  // «Задача →»: the document with its repository's project and the commit it is at; read from the
  // session's branch once its worktree is retired. Without `repo`, a multi-repo session's path
  // starts with the repository's folder, as its card lists it.
  sessionDoc: (id: string, path: string, repo?: string): Promise<SessionDoc> =>
    get<SessionDoc>(`/sessions/${id}/doc?path=${encodeURIComponent(path)}${repoQuery(repo)}`),

  // The task form's «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md, decision 1): the
  // documents of the workspace's repositories bound here and of this machine's sessions in them.
  handoverDocs: (workspaceId: string): Promise<HandoverDoc[]> =>
    get<HandoverDoc[]>(`/projects/handover-docs?workspace=${encodeURIComponent(workspaceId)}`),

  // One of them from its project's default branch, with the commit that last touched it.
  baseDoc: (projectId: string, path: string): Promise<BaseDoc> =>
    get<BaseDoc>(`/projects/${projectId}/base-doc?path=${encodeURIComponent(path)}`),

  // Raw bytes for the viewer's preview mode — a PDF has no text body for sessionFile to carry.
  sessionRaw: (id: string, path: string, repo?: string): Promise<Blob> =>
    getBlob(`/sessions/${id}/raw?path=${encodeURIComponent(path)}${repoQuery(repo)}`),

  // A design folder's screenshot for a card: refused when the file is really a symlink out of the
  // repository or to something that is not an image. `path` is a «Файли» one.
  sessionImage: (id: string, path: string): Promise<Blob> =>
    getBlob(`/sessions/${id}/image?path=${encodeURIComponent(path)}`),

  projectTree: (id: string, path: string): Promise<TreeEntry[]> =>
    get<TreeEntry[]>(`/projects/${id}/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`),

  projectFile: (id: string, path: string): Promise<FileContent> =>
    get<FileContent>(`/projects/${id}/file?path=${encodeURIComponent(path)}`),

  projectRaw: (id: string, path: string): Promise<Blob> =>
    getBlob(`/projects/${id}/raw?path=${encodeURIComponent(path)}`),

  projectDocsTree: (id: string, folder: string, path: string): Promise<TreeEntry[]> =>
    get<TreeEntry[]>(`/projects/${id}/docs/tree?folder=${encodeURIComponent(folder)}${path ? `&path=${encodeURIComponent(path)}` : ''}`),

  projectDocsFile: (id: string, folder: string, path: string): Promise<FileContent> =>
    get<FileContent>(`/projects/${id}/docs/file?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent(path)}`),

  projectDocsRaw: (id: string, folder: string, path: string): Promise<Blob> =>
    getBlob(`/projects/${id}/docs/raw?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent(path)}`),

  // Whether a documentation link's page allows being framed (the api reads its
  // X-Frame-Options / CSP frame-ancestors once; nothing is cached server-side).
  docsEmbedCheck: (url: string): Promise<DocLinkEmbedCheck> =>
    get<DocLinkEmbedCheck>(`/docs/embed-check?url=${encodeURIComponent(url)}`),

  // Manual "reindex everything" for the Проєктна документація tab. The api walks the bound
  // checkout's published doc folders, chunks changed files and hands them to the docs-rag
  // Edge Function to embed and write; blocks until done so the tab can refresh its state.
  reindexDocs: (
    id: string,
  ): Promise<{ indexedFiles: number; deletedFiles: number; unchangedFiles: number; chunkCount: number; embeddingModel: string; failed: DocIndexFailure[] }> =>
    post(`/projects/${id}/docs/reindex`, {}),

  // Sent with every documentation search: how far the index is from the checkout. The refresh the
  // api may start goes on after the answer.
  refreshDocs: (id: string): Promise<DocSearchRefresh> => post(`/projects/${id}/docs/refresh`, {}),

  docsIndex: (id: string): Promise<DocIndexStatus> => get<DocIndexStatus>(`/projects/${id}/docs/index`),

  // The three finish-sheet actions; the api refuses them while the documentation gate fails.
  finish: (id: string): Promise<{ finished: boolean; branch: string }> =>
    post(`/sessions/${id}/finish`, {}),

  // `skipCheck`: «Без перевірки» — the PR turn goes out without «Ревізор» first
  // (docs/specs/2026-12-22-agent-team-workflow.md, decision 13).
  createPr: (id: string, skipCheck = false): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/pr`, skipCheck ? { skipCheck } : {}),

  // «Перевірка перед ПР»: end a running check («Пропустити перевірку» / «Зупинити перевірку»),
  // hand a settled one's open findings to the agent, and the project's switch on this machine.
  skipCheck: (id: string): Promise<{ ok: boolean }> => post<{ ok: boolean }>(`/sessions/${id}/check/skip`, {}),

  handCheckFindings: (id: string): Promise<{ ok: boolean }> => post<{ ok: boolean }>(`/sessions/${id}/check/hand`, {}),
  // «У Знахідки» on a minor finding the agent did not fix; the same call twice makes one «Знахідка».
  fileCheckFinding: (id: string, finding: number): Promise<{ findingId: string }> =>
    post<{ findingId: string }>(`/sessions/${id}/check/findings/${finding}/file`, {}),

  reviewCheckSettings: (projectId: string): Promise<ReviewCheckSettings> =>
    get<ReviewCheckSettings>(`/projects/${projectId}/review-check`),

  setReviewCheckSettings: (projectId: string, settings: ReviewCheckSettings): Promise<ReviewCheckSettings> =>
    put<ReviewCheckSettings>(`/projects/${projectId}/review-check`, settings),

  // Whether this session's pull request is merged on its git host. Never fails for a host problem:
  // the api maps it to a state (no access, rate limit, offline …) the «Сесія» tab can show.
  prCheck: (id: string): Promise<PrCheck> => get<PrCheck>(`/sessions/${id}/pr`),

  // «Закрити задачу» after a merged PR: the api re-checks the merge, then finishes the session
  // without the documentation gate; it refuses (400) anything not merged.
  closeMerged: (id: string): Promise<{ finished: boolean; branch: string }> =>
    post(`/sessions/${id}/close-merged`, {}),

  commitChanges: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/commit`, {}),

  // «Доповнити документацію»: one Kermanych prompt asking the agent for exactly the missing
  // documents. `sent: false` means the gate already passed and nothing was sent.
  completeDocs: (id: string): Promise<{ sent: boolean; failures: DocsGateFailure[] }> =>
    post(`/sessions/${id}/docs`, {}),

  // «Написати запит на API» / «Написати хендоф»: the agent writes that one document now, mid-task.
  writeDoc: (id: string, kind: DocsWriteKind): Promise<{ sent: true }> => post(`/sessions/${id}/docs/write`, { kind }),


  // «Синергія» (docs/specs/2026-11-06-synergy.md). A launch with no card (decision 5): the api
  // creates the `synergy/<slug>` worktree, starts the preview on `page` and spawns the child idle.
  createSynergy: (body: {
    projectId: string;
    topic?: string;
    page?: string;
    base?: string;
    model?: string;
    effort?: ThinkingLevel;
  }): Promise<Session> => post<Session>('/sessions/synergy', body),

  // The checkpoint strip, read from `git log <base>..HEAD` (decision 4).
  synergySteps: (id: string): Promise<SynergyStepsView> => get<SynergyStepsView>(`/sessions/${id}/synergy/steps`),

  // «Повернутися сюди»: a restore commit of `sha`'s tree; refused while a turn runs.
  restoreSynergy: (id: string, sha: string): Promise<SynergyStepsView> =>
    post<SynergyStepsView>(`/sessions/${id}/synergy/restore`, { sha }),

  // «Імплементувати» (decision 6): the card the UI filed becomes the session's task and a fresh
  // agent starts on the brief in the same worktree.
  implementSynergy: (id: string, taskId: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/synergy/implement`, { taskId }),

  // «Задача →» (docs/specs/2026-11-09-merge-design-into-synergy.md): the screenshots of the pages
  // the prototype touched, shot by the session browser ([] without one), and the push of its
  // branch that «Створити» makes before filing the card.
  synergyScreens: (id: string): Promise<{ page: string; data: string; mimeType: 'image/png' }[]> =>
    get<{ page: string; data: string; mimeType: 'image/png' }[]>(`/sessions/${id}/synergy/screens`),

  pushSynergy: (id: string): Promise<{ branch: string; base: string }> =>
    post<{ branch: string; base: string }>(`/sessions/${id}/synergy/push`, {}),

  archiveSession: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/archive`, {}),

  unarchiveSession: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/unarchive`, {}),

  // A chat's operator-set display name. The api answers with the updated session; the socket
  // also broadcasts session_update, so the list follows either way.
  renameSession: (id: string, name: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/rename`, { name }),

  openEditor: (id: string): Promise<{ ok: boolean }> =>
    post(`/sessions/${id}/editor`, {}),

  resolveConflict: (id: string): Promise<{ ok: boolean }> =>
    post(`/sessions/${id}/resolve`, {}),

  // «Виправити» on a PR conflict (docs/specs/2026-12-02-status-line-conflict-fix.md): `agent` — the
  // merge conflicts went to «Вирішувач конфліктів»; `pushed` / `push_failed` — a clean merge, the
  // api pushed it itself (a `conflict_fix` event toasts the outcome).
  fixPrConflict: (id: string): Promise<{ outcome: 'agent' | 'pushed' | 'push_failed' }> =>
    post(`/sessions/${id}/fix-pr-conflict`, {}),

  restartSession: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/restart`, {}),

  resumeSession: (id: string): Promise<{ ok: boolean }> =>
    post<{ ok: boolean }>(`/sessions/${id}/resume`, {}),

  // «Продовжити» of a `stopped` session: wakes it and tells the agent to go on (a native one only
  // starts its harness). Returns the row, which also arrives as `session_update`.
  continueSession: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/continue`, {}),

  // A message that waited for a slot and was not delivered: send it again (an answer that still
  // carries `undelivered` failed again), or put it away.
  resendUndelivered: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/undelivered/resend`, {}),

  discardUndelivered: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/undelivered/discard`, {}),

  // Starts a session waiting for an agent slot past the limit, for that one session only.
  runSessionNow: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/run-now`, {}),

  // A session paused on the plan's usage limit: «Продовжити зараз» sends the continue at once,
  // «Скасувати автопродовження» keeps the pause and drops its timer.
  resumeAfterLimit: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/limit/resume`, {}),

  cancelLimitResume: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/limit/cancel`, {}),

  dismissReply: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/reply/dismiss`, {}),

  reopenSession: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/reopen`, {}),

  branchSession: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/branch`, {}),

  reviewSession: (id: string): Promise<Session> =>
    post<Session>(`/sessions/${id}/review`, {}),

  // «Виконати тестування»: starts a tester child of a doer session; answers with the child.
  runTester: (id: string, scope: QaRunScope): Promise<Session> =>
    post<Session>(`/sessions/${id}/qa-run`, { scope }),

  mergeBranch: (id: string, summary?: string): Promise<{ merged: boolean }> =>
    post<{ merged: boolean }>(`/sessions/${id}/merge`, { summary }),

  // Token handoff to the local api, and its end. Both are @Public() on the server (the api may
  // not know the bearer: none yet, or one it has forgotten) but carry the ui's proof
  // (`UI_KEY` above).
  authSession: async (accessToken: string): Promise<{ userId: string; githubUsername?: string }> =>
    (await (await send('POST', AUTH_SESSION, { json: { accessToken } }, UI_KEY)).json()) as {
      userId: string;
      githubUsername?: string;
    },

  clearAuthSession: async (): Promise<void> => {
    await send('DELETE', AUTH_SESSION, undefined, UI_KEY);
  },

  // Is omp usable on THIS machine (installed and signed in)? omp runs «Керманич» and every
  // headless AI function, whatever the provider. `code` is a NoticeCode the caller localizes;
  // `reason` is raw prose for a failure we could not classify. `tools` says which of git, omp,
  // claude and codex are on PATH. `fresh` looks for a missing one on a re-read PATH.
  checkAccountRuntime: (fresh = false): Promise<RuntimeReport> =>
    get<RuntimeReport>(`/account/runtime/check${fresh ? '?fresh=1' : ''}`),

  // Account-level communication language. GET reads the cached choice; POST refreshes it
  // (stores/auth.ts writes to the cloud, then pings this to keep the cache current).
  getAccountLanguage: (): Promise<{ language: AgentLanguage | null }> =>
    get<{ language: AgentLanguage | null }>('/account/language'),

  setAccountLanguage: (language: AgentLanguage): Promise<void> =>
    post<void>('/account/language', { language }),

  // «Вдосконалювати навички» (docs/specs/2026-11-06-skill-improvement-reflection.md). Same
  // pattern: the cloud profile is written first, then the api's cache, which decides whether
  // sessions get the `improve_skill` tool and Kermanych's turns the reflection step.
  setAccountSkillImprovementLevel: (level: SkillImprovementLevel): Promise<void> =>
    post<void>('/account/skill-improvement', { level }),

  // ── Voice conversation (docs/specs/2026-11-02-voice-conversation.md) ──────────────────
  // The OpenAI key stays in the api: the window only learns where it comes from and its last
  // four characters, and hands its WebRTC offer to the api for GPT-Live's answer.
  voiceKey: (): Promise<VoiceKeyStatus> => get<VoiceKeyStatus>('/voice/key'),
  // An empty key deletes the stored one.
  setVoiceKey: (key: string): Promise<VoiceKeyStatus> => put<VoiceKeyStatus>('/voice/key', { key }),
  checkVoiceKey: (): Promise<{ ok: true }> => post<{ ok: true }>('/voice/check', {}),
  voiceSession: (body: { sdp: string; voice: string; language: string }): Promise<{ id: string; sdp: string }> =>
    post<{ id: string; sdp: string }>('/voice/session', body),
  // Local dictation (docs/specs/2026-11-14-local-voice-dictation.md): the recogniser's model on
  // this machine (decision 5), warming it up when 🎤 is pressed (decision 9), and one phrase's
  // 16 kHz mono WAV, base64, → its text (decision 10; an invented phrase comes back as "").
  sttModel: (): Promise<SttModelStatus> => get<SttModelStatus>('/voice/model'),
  sttDownload: (): Promise<SttModelStatus> => post<SttModelStatus>('/voice/model/download', {}),
  sttCancelDownload: (): Promise<SttModelStatus> => delJson<SttModelStatus>('/voice/model/download'),
  sttRemove: (): Promise<SttModelStatus> => delJson<SttModelStatus>('/voice/model'),
  sttWarm: (): Promise<{ ok: true }> => post<{ ok: true }>('/voice/stt/warm', {}),
  transcribe: (body: { audio: string; language: string }): Promise<{ text: string }> =>
    post<{ text: string }>('/voice/transcribe', body),
};

export type VoiceKeyStatus = { source: 'env' | 'stored' | null; hint?: string };
