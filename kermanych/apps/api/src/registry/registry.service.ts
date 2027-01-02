// apps/api/src/registry/registry.service.ts
import { Injectable, Optional } from "@nestjs/common";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { Subject } from "rxjs";
import { prepareDatabase, secureDatabase } from "./private-paths";
import { RegistryBackups } from "./registry-backups";
import { FINDING_STATUSES, TRIAGE_VERDICTS, isDelegationStatus, type FindingTriage, type Delegation, type DelegationDocument, type DelegationReport, type RepoPull } from "@kermanych/core";
import { REVIEW_CHECK_DEFAULTS, isReviewCheckReason, isReviewCheckState, isReviewCheckTrigger, minorAnswerCounts, readReviewFindings, reviewCounts, type AnalyticsCheckRow, type ReviewCheck, type ReviewCheckSettings } from "@kermanych/core";
import { ADVICE_KEEP, isSetupItemKey, type Advice, type AdviceSettings, type FeatureTipCode, type FeatureTipState, type ProjectSetup, type SetupItemKey } from "@kermanych/core";
import { isThinkingLevel, isNativeHarness, isAgentLanguage, isSkillImprovementLevel, DEFAULT_SKILL_IMPROVEMENT_LEVEL, isFindingKind, isGitProvider, isPlatform, parseFindingTarget, docsPolicy, combineReportWrites, readMinionResult, isMinionPauseCode, API_ERROR_CODES, clampMinionCap, MINION_CAP_DEFAULT, isDevicePlatform, ACTIVE_STATUSES, validateScheduleSpec, isScheduleRunReaction, SCHEDULE_RUNS_KEEP, SCHEDULE_SLIPS_KEEP, ACTIVITY_SPAN_KINDS, analyticsSessionClass, normalizePrLoopSettings, PR_LOOP_DEFAULTS, isRestartHold } from "@kermanych/core";
import type { Locale, AgentFinding, AwaitingReply, UndeliveredMessage, LeakHit, PortGuideReview, PortGuideVersion, FindingBaseCheck, FindingBaseCommit, FindingRecurrence, FindingSighting, ProjectFinding, DeviceChoice, DocsPolicy, FindingReport, FindingTarget, GitProvider, LimitPause, LimitPauseSettings, MinionPause, MinionResult, NativeSettings, Platform, Project, QuestionnaireSettings, ResourceDecision, RestartHold, RestartResumeSettings, SelfInstall, Session, SessionDevice, SessionRepo, SessionStatus, ThinkingLevel, Usage, AgentLanguage, SkillImprovementLevel, TaskReportsWrite, TesterSettings, ScheduledTask, ScheduleRun, ScheduleRunReason, ScheduleRunStatus, ScheduleRunTrigger, ScheduleSlip, ActivitySpanKind, ActivitySpanRow, AnalyticsFindingRow, AnalyticsImportState, AnalyticsInput, AnalyticsSessionClass, AnalyticsSessionRow, UsageHourRow, PrLoopSettings, RemotePushSubscription, TestRunStatus, WorktreeSetupRun } from "@kermanych/core";

// A `session_checks` row (docs/specs/2026-12-22-agent-team-workflow.md, decision 22).
type CheckDbRow = {
  id: string;
  session_id: string;
  run_trigger: string;
  state: string;
  started_at: string;
  ended_at: string | null;
  reviewer_session_id: string | null;
  verdict: string | null;
  findings: string;
  not_checked: string | null;
  reason: string | null;
  detail: string | null;
  fingerprint: string | null;
};

// What «Поради» remembers about one project for one user
// (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decisions 4 and 6).
export type SetupStateRow = {
  projectId: string;
  raisedAt?: string;
  snoozedUntil?: string;
  // «Не цікаво» on the card: the project gets no more of them.
  dismissed: boolean;
  mutedItems: SetupItemKey[];
  // The last check's answer.
  setup?: ProjectSetup;
};
type SetupStateDbRow = { scope: string; raised_at: string | null; snoozed_until: string | null; dismissed: number; muted_items: string; setup: string | null };

// `advice_state.scope`: a project's row, a feature tip's, or the user's own ('').
const SETUP_SCOPE = "setup:";
const TIP_SCOPE = "feature:";

function readSetupState(r: SetupStateDbRow): SetupStateRow {
  const muted = parseJson(r.muted_items);
  return {
    projectId: r.scope.slice(SETUP_SCOPE.length),
    ...(r.raised_at ? { raisedAt: r.raised_at } : {}),
    ...(r.snoozed_until ? { snoozedUntil: r.snoozed_until } : {}),
    dismissed: r.dismissed === 1,
    mutedItems: Array.isArray(muted) ? muted.filter(isSetupItemKey) : [],
    ...(r.setup ? { setup: JSON.parse(r.setup) as ProjectSetup } : {}),
  };
}

// A stored JSON column as a value to check, or undefined when it does not parse.
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

// A watched session's loop bookkeeping (docs/specs/2026-11-23-pr-feedback-loop.md).
export type PrLoopRow = {
  sessionId: string;
  prNumber?: number;
  headSha?: string;
  ciReportedSha?: string;
  round: number;
  lastSentAt?: string;
  baselined: boolean;
  // How the PR stood when last read; a merge is news only after `open`
  // (docs/specs/2026-12-31-auto-close-merged-sessions.md). Absent: never read, or the session was
  // finished since.
  prState?: "open" | "merged" | "closed";
};

// «Аналітика» (docs/specs/2026-11-07-developer-analytics.md): one UTC hour of one session's spend
// on one model, as a writer hands it over — the registry stamps the session's project and class.
export type UsageHourEntry = Pick<UsageHourRow, "hour" | "model" | "calls" | "modelMs" | "input" | "output" | "cacheRead" | "cacheWrite" | "cost">;
// Who wrote a ledger row: live recording, or the one-time history import (decision 6).
export type LedgerSource = "live" | "import";
export type AnalyticsMeta = {
  ledgerStartedAt: string;
  import: AnalyticsImportState;
  // What the finished import read, for the measurement decision 6 asks for.
  importStats?: { ms: number; files: number; bytes: number };
};
type AnalyticsMetaDbRow = {
  ledger_started_at: string;
  import_state: string;
  import_done: number;
  import_total: number;
  import_ms: number | null;
  import_files: number | null;
  import_bytes: number | null;
};
type UsageHourDbRow = {
  hour: string;
  session_id: string;
  model: string;
  project_id: string;
  session_class: string;
  cost_known: number;
  calls: number;
  model_ms: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
};
type LedgerOwnerDbRow = { project_id: string; kind: string; tester: number; test_run: string | null; minion: number; design_dir: string | null; synergy: number; schedule_id: string | null };

// The flags of a `sessions` row → core's «тип сесії». A row of the retired «Дизайн» tab still
// carries `design_dir` and is counted as one (docs/specs/2026-11-09-merge-design-into-synergy.md).
function ledgerClass(r: LedgerOwnerDbRow): AnalyticsSessionClass {
  if (r.design_dir) return "design";
  return analyticsSessionClass({
    kind: r.kind as Session["kind"],
    ...(r.tester ? { tester: true } : {}),
    ...(r.test_run ? { testRun: r.test_run } : {}),
    ...(r.minion ? { minion: true } : {}),
    ...(r.synergy ? { synergy: {} } : {}),
    ...(r.schedule_id ? { schedule: { id: r.schedule_id, name: "" } } : {}),
  });
}

// A «Тестування» testing copy (docs/specs/2026-12-02-testing-scenarios.md, decision 7): one
// detached worktree of `origin/<branch>` per project and branch on THIS machine. Its id stands in
// for a session id wherever a preview, a device or a worktree is resolved; `lastUsedAt` is the
// start of its latest run, which the idle housekeeping reads.
export type TestingCopyRow = { id: string; projectId: string; branch: string; worktreePath: string; createdAt: string; lastUsedAt: string };
type TestingCopyDbRow = { id: string; project_id: string; branch: string; worktree_path: string; created_at: string; last_used_at: string };
const TESTING_COPY_COLUMNS = "id, project_id, branch, worktree_path, created_at, last_used_at";
function readTestingCopy(r: TestingCopyDbRow): TestingCopyRow {
  return { id: r.id, projectId: r.project_id, branch: r.branch, worktreePath: r.worktree_path, createdAt: r.created_at, lastUsedAt: r.last_used_at };
}

// A «Тестування» run this machine drives, while it is active: what an api restart turns into an
// `error` run (the cloud row would otherwise stay `running` forever) and whose session it retires.
export type LocalTestRunRow = { runId: string; projectId: string; sessionId?: string; status: TestRunStatus };

// The cached Supabase session. Lives in SQLite so a restarted api still knows who
// its user is without a cloud round trip.
export type AuthSessionRow = {
  userId: string;
  accessToken: string;
  expiresAt?: string;
  githubUsername?: string;
  agentLanguage?: AgentLanguage;
  // The operator's skill improvement level (profiles.skill_improvement_level), cached so the
  // improve_skill gate and the reflection step need no cloud read. Unknown (never hydrated) =
  // undefined, which counts as DEFAULT_SKILL_IMPROVEMENT_LEVEL.
  skillImprovementLevel?: SkillImprovementLevel;
};

// This machine's resource-profile row. `overrides` stays JSON text here; the profile service
// owns its shape (and tolerates a row written by another version).
export type MachineResourcesRow = { fingerprint: string; decision: ResourceDecision | null; overrides: string };

// «Посіпака» on this machine, as stored: the cap, the pause (absent while it works) and the
// consecutive failures (docs/specs/2026-10-23-minion-auto-run.md, decisions 8-9).
export type MinionSettingsRow = { cap: number; pause?: MinionPause; failures: number };

// «Пульт» on this machine (docs/specs/2026-11-24-mobile-remote-control.md), as stored: whether the
// operator turned it on (decision 6, off by default), the tailnet HTTPS port `tailscale serve`
// was given once (kept for good, so a paired phone's URL does not move), and the Web Push VAPID
// key pair, generated once (spec → Notifications and presence).
export type RemoteSettingsRow = { enabled: boolean; httpsPort?: number; vapidPublic?: string; vapidPrivate?: string };

// One paired phone (decision 5). Only the SHA-256 of its key is kept, never the key; `push` is the
// phone's Web Push subscription once it accepted notifications.
export type RemoteDeviceRow = { id: string; name: string; keyHash: string; createdAt: string; lastSeenAt: string; push?: RemotePushSubscription };

type RemoteDeviceDbRow = { id: string; name: string; key_hash: string; created_at: string; last_seen_at: string; push_subscription: string | null };
const REMOTE_DEVICE_COLUMNS = "id, name, key_hash, created_at, last_seen_at, push_subscription";

// A subscription column another version (or a hand edit) left unreadable reads as none: the phone
// subscribes again on its next visit, and a broken row must not take the device list down.
function readRemoteDeviceRow(r: RemoteDeviceDbRow): RemoteDeviceRow {
  let push: RemotePushSubscription | undefined;
  if (r.push_subscription) {
    try {
      const v = JSON.parse(r.push_subscription) as RemotePushSubscription;
      if (typeof v?.endpoint === "string" && typeof v.keys?.p256dh === "string" && typeof v.keys?.auth === "string") push = v;
    } catch {
      /* unreadable → no subscription */
    }
  }
  return { id: r.id, name: r.name, keyHash: r.key_hash, createdAt: r.created_at, lastSeenAt: r.last_seen_at, ...(push ? { push } : {}) };
}

// A queued cloud status push. One row per task — the outbox is a latest-wins mailbox, not a
// log: if a session goes thinking → tool → thinking while offline, only the newest status is
// worth sending, and the cloud board has no use for the intermediate ones.
export type OutboxRow = { taskId: string; status: SessionStatus; updatedAt: string; attempts: number; lastError?: string };

// A queued write of a session's «Документація» / «Сесія» reports onto its cloud card
// (docs/specs/2026-10-12-docs-tab-survives-restart.md). One row per card, like status_outbox,
// but coalesced rather than latest-wins: a later write may carry no transcript (a dormant
// «Завершити»), and replacing the row with it would lose the reads still waiting to be sent.
// `queuedAt` is the row's version — what a delivery retires and a failure is charged to.
export type ReportOutboxRow = { taskId: string; write: TaskReportsWrite; queuedAt: string; attempts: number; lastError?: string };

// One stored Slack bot (for a Kermanych workspace, for the user who owns the row). Both
// tokens are secrets that never leave this machine; team and bot identity are what
// `auth.test` reported when the bot token was validated.
export type SlackTokenRow = {
  workspaceId: string;
  botToken: string;
  appToken: string;
  teamId: string;
  teamName: string;
  botUserId: string;
};
const SLACK_TOKEN_COLUMNS =
  "workspace_id as workspaceId, bot_token as botToken, app_token as appToken, team_id as teamId, team_name as teamName, bot_user_id as botUserId";

// One member's Slack USER token (`xoxp-`) for a Kermanych workspace: what posts that
// workspace's release notes under the member's own name. A secret that never leaves this
// machine. `clientId` is the Slack app the token was granted by; the identity is what
// `auth.test` reported when the token was obtained.
//
// A ROTATING token (`xoxe.xoxp-`, docs.slack.dev/authentication/using-token-rotation) lives 12
// hours: Slack issues one whenever the app has token rotation on — which cannot be turned off
// once on — and `refreshToken` / `expiresAt` (epoch ms) are what renews it. Both are null for a
// token that never expires, and for a row written before they were kept.
export type SlackUserTokenRow = {
  workspaceId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  clientId: string;
  teamId: string;
  teamName: string;
  slackUserId: string;
  slackUserName: string;
};
const SLACK_USER_TOKEN_COLUMNS =
  "workspace_id as workspaceId, access_token as accessToken, refresh_token as refreshToken, expires_at as expiresAt, client_id as clientId, team_id as teamId, team_name as teamName, slack_user_id as slackUserId, slack_user_name as slackUserName";

// A git host account connected on this machine (docs/specs/2026-12-22-git-account-sign-in.md,
// decision 5): one per Kermanych user and provider. `expiresAt` / `refreshExpiresAt` are epoch ms,
// null when the host did not say. `state` `relogin`: the host refused the refresh token.
export type GitAccountRow = {
  provider: GitProvider;
  login: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
  state: "ok" | "relogin";
};
const GIT_ACCOUNT_COLUMNS =
  "provider, login, access_token as accessToken, refresh_token as refreshToken, expires_at as expiresAt, refresh_expires_at as refreshExpiresAt, state";

// The `usage` column, back into a shape. Tolerant on purpose: a row written before the
// column existed reads `null`, and a hand-edited or half-written blob must degrade to
// "no figure" rather than crash the board. Absent stays absent — zeros would be a claim.
function readUsage(raw: string | null): Usage | undefined {
  if (!raw) return undefined;
  try {
    const u = JSON.parse(raw) as Partial<Usage>;
    if (typeof u?.cost !== "number") return undefined;
    return { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, cost: u.cost };
  } catch {
    return undefined;
  }
}

// The `minion_result` column, back into a shape — tolerant like readUsage.
function readMinionColumn(raw: string | null): MinionResult | undefined {
  if (!raw) return undefined;
  try {
    return readMinionResult(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

// The `worktree_setup` column (docs/specs/2026-12-02-worktree-setup.md): the session's latest
// setup run, tolerant like readUsage — a row another version wrote degrades to "none ran".
function readWorktreeSetupColumn(raw: string | null): WorktreeSetupRun | undefined {
  if (!raw) return undefined;
  try {
    const r = JSON.parse(raw) as Partial<WorktreeSetupRun> | null;
    if (!r || (r.state !== "running" && r.state !== "done" && r.state !== "failed") || typeof r.command !== "string" || typeof r.startedAt !== "string") return undefined;
    return r as WorktreeSetupRun;
  } catch {
    return undefined;
  }
}

// The `self_install` column (docs/specs/2026-12-03-project-worktree-setup.md): what the agent did
// instead of a setup, tolerant like readWorktreeSetupColumn.
function readSelfInstallColumn(raw: string | null): SelfInstall | undefined {
  if (!raw) return undefined;
  try {
    const r = JSON.parse(raw) as Partial<SelfInstall> | null;
    if (!r || (r.kind !== "install" && r.kind !== "borrow") || typeof r.command !== "string" || typeof r.nth !== "number" || typeof r.at !== "string") return undefined;
    return r as SelfInstall;
  } catch {
    return undefined;
  }
}

// The `limit_pause` column (docs/specs/2026-12-03-usage-limit-pause.md): the session's pause on
// the plan's usage limit, tolerant like readUsage — an unreadable one is no pause.
function readLimitPauseColumn(raw: string | null): LimitPause | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw) as Partial<LimitPause> | null;
    if (!p || typeof p.resumeAt !== "string" || typeof p.pausedAt !== "string") return undefined;
    const hold = p.hold === "setting" || p.hold === "cap" || p.hold === "cancelled" ? p.hold : undefined;
    return { resumeAt: p.resumeAt, pausedAt: p.pausedAt, ...(hold ? { hold } : {}) };
  } catch {
    return undefined;
  }
}

// The `awaiting_reply` column (docs/specs/2026-12-29-awaiting-reply.md): what the agent asked for in
// plain text, tolerant like readLimitPauseColumn — an unreadable one is no question.
function readAwaitingReplyColumn(raw: string | null): AwaitingReply | undefined {
  if (!raw) return undefined;
  try {
    const a = JSON.parse(raw) as Partial<AwaitingReply> | null;
    return a && typeof a.text === "string" && a.text && typeof a.since === "string" ? { text: a.text, since: a.since } : undefined;
  } catch {
    return undefined;
  }
}

// The `undelivered` column (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md), tolerant
// like readAwaitingReplyColumn.
function readUndeliveredColumn(raw: string | null): UndeliveredMessage | undefined {
  if (!raw) return undefined;
  try {
    const u = JSON.parse(raw) as Partial<UndeliveredMessage> | null;
    if (!u || typeof u.text !== "string" || typeof u.reason !== "string" || typeof u.at !== "string" || Number.isNaN(Date.parse(u.at))) return undefined;
    return { text: u.text, at: u.at, reason: u.reason, ...(typeof u.images === "number" ? { images: u.images } : {}), ...(u.launch === true ? { launch: true as const } : {}) };
  } catch {
    return undefined;
  }
}

// The `extra_repos` column (docs/specs/2026-12-02-cross-repo-cards.md, decision 5): the JSON
// SessionRepo list of a cross-repo session, tolerant like readUsage — a row whose entries lost
// their project id keeps the rest.
function readExtraRepos(raw: string | null): SessionRepo[] | undefined {
  if (!raw) return undefined;
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return undefined;
    const repos: SessionRepo[] = [];
    for (const x of list as Partial<SessionRepo>[]) {
      if (!x || typeof x.projectId !== "string" || !x.projectId) continue;
      repos.push({
        projectId: x.projectId,
        worktreePath: typeof x.worktreePath === "string" ? x.worktreePath : "",
        ...(typeof x.baseBranch === "string" && x.baseBranch ? { baseBranch: x.baseBranch } : {}),
        ...(typeof x.prUrl === "string" && x.prUrl ? { prUrl: x.prUrl } : {}),
        ...(x.preview === true ? { preview: true } : {}),
      });
    }
    return repos.length ? repos : undefined;
  } catch {
    return undefined;
  }
}

// The `minion_settings.pause` column: a MinionPause, or nothing for a row another version wrote.
function readMinionPause(raw: string | null): MinionPause | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw) as Partial<MinionPause> | null;
    if (!p || !isMinionPauseCode(p.code) || typeof p.at !== "string") return undefined;
    const result = readMinionResult(p.result);
    const error = p.error && typeof p.error === "object" && (API_ERROR_CODES as readonly string[]).includes(p.error.code) ? p.error : undefined;
    return {
      code: p.code,
      at: p.at,
      ...(typeof p.detail === "string" && p.detail ? { detail: p.detail } : {}),
      ...(typeof p.title === "string" && p.title ? { title: p.title } : {}),
      ...(result ? { result } : {}),
      ...(error ? { error: { code: error.code, ...(error.params && typeof error.params === "object" ? { params: error.params } : {}) } } : {}),
    };
  } catch {
    return undefined;
  }
}

// A stored scheduled task: everything of ScheduledTask but what the service computes on each
// read (`nextAt`, `running`, `lastRun`).
export type ScheduleRow = Omit<ScheduledTask, "nextAt" | "running" | "lastRun">;

type ScheduleDbRow = {
  id: string;
  name: string;
  kind: string;
  prompt: string;
  project_id: string | null;
  project_ids: string | null;
  skills: string;
  model: string | null;
  spec: string;
  time_zone: string;
  enabled: number;
  armed_at: string;
  created_at: string;
  updated_at: string;
  prompt_changed_at: string | null;
  notes_cleared_at: string | null;
};

function readScheduleRow(r: ScheduleDbRow): ScheduleRow | undefined {
  if (r.kind !== "reminder" && r.kind !== "agent") return undefined;
  let spec: unknown;
  let skills: unknown;
  let projectIds: unknown;
  try {
    spec = JSON.parse(r.spec);
    skills = JSON.parse(r.skills);
    projectIds = r.project_ids ? JSON.parse(r.project_ids) : r.project_id ? [r.project_id] : [];
  } catch {
    return undefined;
  }
  const schedule = validateScheduleSpec(spec);
  if ("error" in schedule) return undefined;
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    prompt: r.prompt,
    projectIds: Array.isArray(projectIds) ? projectIds.filter((s): s is string => typeof s === "string" && !!s) : [],
    skills: Array.isArray(skills) ? skills.filter((s): s is string => typeof s === "string") : [],
    ...(r.model ? { model: r.model } : {}),
    schedule,
    timeZone: r.time_zone,
    enabled: r.enabled !== 0,
    armedAt: r.armed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    // A row from before the column reads as unchanged since its creation.
    promptChangedAt: r.prompt_changed_at ?? r.created_at,
    ...(r.notes_cleared_at ? { notesClearedAt: r.notes_cleared_at } : {}),
  };
}

const SCHEDULE_COLUMNS = "id, name, kind, prompt, project_id, project_ids, skills, model, spec, time_zone, enabled, armed_at, created_at, updated_at, prompt_changed_at, notes_cleared_at";

const RUN_COLUMNS = "id, schedule_id, scheduled_for, run_trigger, status, reason, detail, started_at, ended_at, session_id, summary, notes, reaction";
type RunDbRow = {
  id: string;
  schedule_id: string;
  scheduled_for: string | null;
  run_trigger: string;
  status: string;
  reason: string | null;
  detail: string | null;
  started_at: string;
  ended_at: string | null;
  session_id: string | null;
  summary: string | null;
  notes: string | null;
  reaction: string | null;
};

function readRunRow(r: RunDbRow): ScheduleRun {
  return {
    id: r.id,
    scheduleId: r.schedule_id,
    ...(r.scheduled_for ? { scheduledFor: r.scheduled_for } : {}),
    trigger: r.run_trigger as ScheduleRunTrigger,
    status: r.status as ScheduleRunStatus,
    ...(r.reason ? { reason: r.reason as ScheduleRunReason } : {}),
    ...(r.detail ? { detail: r.detail } : {}),
    startedAt: r.started_at,
    ...(r.ended_at ? { endedAt: r.ended_at } : {}),
    ...(r.session_id ? { sessionId: r.session_id } : {}),
    ...(r.summary !== null ? { summary: r.summary } : {}),
    ...(r.notes ? { notes: r.notes } : {}),
    ...(isScheduleRunReaction(r.reaction) ? { reaction: r.reaction } : {}),
  };
}

const SLIP_COLUMNS = "id, kind, schedule_id, schedule_name, at, scheduled_for, text, body, run_id, session_id, project_id, status, reason, late, seen, snoozed_until";
type SlipDbRow = {
  id: string;
  kind: string;
  schedule_id: string;
  schedule_name: string;
  at: string;
  scheduled_for: string | null;
  text: string;
  body: string | null;
  run_id: string | null;
  session_id: string | null;
  project_id: string | null;
  status: string | null;
  reason: string | null;
  late: number;
  seen: number;
  snoozed_until: string | null;
};

function readSlipRow(r: SlipDbRow): ScheduleSlip {
  return {
    id: r.id,
    kind: r.kind === "run" ? "run" : "reminder",
    scheduleId: r.schedule_id,
    scheduleName: r.schedule_name,
    at: r.at,
    ...(r.scheduled_for ? { scheduledFor: r.scheduled_for } : {}),
    text: r.text,
    ...(r.body !== null ? { body: r.body } : {}),
    ...(r.run_id ? { runId: r.run_id } : {}),
    ...(r.session_id ? { sessionId: r.session_id } : {}),
    ...(r.project_id ? { projectId: r.project_id } : {}),
    ...(r.status ? { status: r.status as ScheduleRunStatus } : {}),
    ...(r.reason ? { reason: r.reason as ScheduleRunReason } : {}),
    late: r.late !== 0,
    seen: r.seen !== 0,
    ...(r.snoozed_until ? { snoozedUntil: r.snoozed_until } : {}),
  };
}

// The `projects.device_choice` column: only the keys of a DeviceChoice with the right types, so a
// row another version wrote reads as the defaults rather than as a bad choice.
function readDeviceChoice(raw: string | null): DeviceChoice {
  if (!raw) return {};
  try {
    const c = JSON.parse(raw) as Record<string, unknown> | null;
    if (!c || typeof c !== "object") return {};
    return {
      ...(isDevicePlatform(c.platform) ? { platform: c.platform } : {}),
      ...(typeof c.ios === "string" && c.ios ? { ios: c.ios } : {}),
      ...(typeof c.android === "string" && c.android ? { android: c.android } : {}),
    };
  } catch {
    return {};
  }
}

// The `sessions.device` column: a SessionDevice, or null for none or a malformed blob.
function readSessionDevice(raw: string | null): SessionDevice | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown> | null;
    if (!d || !isDevicePlatform(d.platform) || typeof d.base !== "string" || typeof d.id !== "string" || !d.id) return null;
    return { platform: d.platform, base: d.base, baseName: typeof d.baseName === "string" ? d.baseName : d.base, id: d.id };
  } catch {
    return null;
  }
}

// A queued report write, back into a shape. Only this process writes the column, so the
// check is a guard against a hand-edited or half-written blob, not a full validation — the
// cloud's readers validate the merged report again on the way out.
function parseReportWrite(raw: string): TaskReportsWrite | undefined {
  try {
    const w = JSON.parse(raw) as Partial<TaskReportsWrite> | null;
    if (typeof w?.sessionId !== "string" || typeof w.generatedAt !== "string" || typeof w.session !== "object" || !w.session)
      return undefined;
    return w as TaskReportsWrite;
  } catch {
    return undefined;
  }
}

// A `session_findings` row as SQLite hands it back.
type FindingRow = {
  id: string;
  sessionId: string;
  status: string;
  kind: string;
  title: string;
  context: string;
  evidence: string;
  acceptanceCriteria: string;
  suggestedFix: string | null;
  target: string | null;
  prs: string | null;
  notNeeded: string | null;
  recurrence: string | null;
  baseCheck: string | null;
  triage: string | null;
  createdAt: string;
  updatedAt: string;
};
// The columns of a finding, qualified by `t` when a query joins another table that has an
// `id`, `status` or `created_at` of its own.
function findingColumns(t = ""): string {
  const c = t ? `${t}.` : "";
  return `${c}id as id, ${c}session_id as sessionId, ${c}status as status, ${c}kind as kind, ${c}title as title, ${c}context as context, ${c}evidence as evidence, ${c}acceptance_criteria as acceptanceCriteria, ${c}suggested_fix as suggestedFix, ${c}target as target, ${c}prs as prs, ${c}not_needed as notNeeded, ${c}recurrence as recurrence, ${c}base_check as baseCheck, ${c}triage as triage, ${c}created_at as createdAt, ${c}updated_at as updatedAt`;
}
const FINDING_COLUMNS = findingColumns();

// The JSON blobs back into shapes, tolerant like readUsage: a hand-edited row degrades to an
// empty list or no target rather than breaking the session's pane.
function readLines(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function readTarget(raw: string | null): FindingTarget | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return parseFindingTarget(v);
}

function readBaseCheck(raw: string | null): FindingBaseCheck | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<FindingBaseCheck>;
    if (typeof v.at !== "string" || !Array.isArray(v.paths) || !Array.isArray(v.commits)) return undefined;
    return {
      at: v.at,
      paths: v.paths.filter((p): p is string => typeof p === "string"),
      commits: v.commits.filter((c): c is FindingBaseCommit => typeof c?.sha === "string" && typeof c.subject === "string" && typeof c.at === "string"),
    };
  } catch {
    return undefined;
  }
}

// Written whole by setFindingTriage; a blob this build cannot read is a finding not triaged yet.
function readTriage(raw: string | null): FindingTriage | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as FindingTriage;
    return typeof v.at === "string" && typeof v.sha === "string" && TRIAGE_VERDICTS.includes(v.verdict) && Array.isArray(v.evidence) ? v : undefined;
  } catch {
    return undefined;
  }
}

// Written whole by addFindingSighting.
function readRecurrence(raw: string | null): FindingRecurrence | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { at?: unknown; prs?: unknown; notNeeded?: unknown };
    if (typeof v.at !== "string" || !Array.isArray(v.prs)) return undefined;
    return {
      at: v.at,
      prs: v.prs.filter((p): p is string => typeof p === "string"),
      ...(typeof v.notNeeded === "string" ? { notNeeded: v.notNeeded } : {}),
    };
  } catch {
    return undefined;
  }
}

// An unknown word from a hand-edited row reads as `open`: the operator decides again.
function findingStatus(raw: string): AgentFinding["status"] {
  return FINDING_STATUSES.find((s) => s === raw) ?? "open";
}

function toFinding(r: FindingRow): AgentFinding {
  const target = readTarget(r.target);
  const prs = r.prs ? readLines(r.prs) : [];
  const recurrence = readRecurrence(r.recurrence);
  const baseCheck = readBaseCheck(r.baseCheck);
  const triage = readTriage(r.triage);
  return {
    id: r.id,
    sessionId: r.sessionId,
    status: findingStatus(r.status),
    // An unknown word from an older or hand-edited row reads as the most generic kind.
    kind: isFindingKind(r.kind) ? r.kind : "tech-debt",
    title: r.title,
    context: r.context,
    evidence: readLines(r.evidence),
    acceptanceCriteria: readLines(r.acceptanceCriteria),
    ...(r.suggestedFix ? { suggestedFix: r.suggestedFix } : {}),
    ...(target ? { target } : {}),
    ...(prs.length ? { prs } : {}),
    ...(r.notNeeded ? { notNeeded: r.notNeeded } : {}),
    ...(recurrence ? { recurrence } : {}),
    ...(baseCheck ? { baseCheck } : {}),
    ...(triage ? { triage } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

// A `delegations` row (docs/specs/2026-12-24-agent-task-delegation.md).
type DelegationRow = {
  id: string;
  sessionId: string;
  status: string;
  title: string;
  text: string;
  edited: number;
  projectIds: string;
  findingIds: string;
  documents: string | null;
  model: string | null;
  effort: string | null;
  taskId: string | null;
  executorId: string | null;
  report: string | null;
  pulls: string | null;
  filedBy: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  deliveredAt: string | null;
};
const DELEGATION_SELECT = `SELECT id, session_id as sessionId, status, title, text, edited, project_ids as projectIds, finding_ids as findingIds, documents, model, effort, task_id as taskId, executor_id as executorId, report, pulls, filed_by as filedBy, created_at as createdAt, updated_at as updatedAt, ended_at as endedAt, delivered_at as deliveredAt FROM delegations`;

/** A delegation with what only the api needs: who filed its card, so another account's cloud is not asked about it. */
export type StoredDelegation = Delegation & { filedBy?: string };

function toDelegation(r: DelegationRow): StoredDelegation {
  return {
    id: r.id,
    sessionId: r.sessionId,
    // Only this service writes the column; an unknown word must not become a launchable proposal.
    status: isDelegationStatus(r.status) ? r.status : "rejected",
    title: r.title,
    text: r.text,
    ...(r.edited ? { edited: true as const } : {}),
    projectIds: readLines(r.projectIds),
    findingIds: readLines(r.findingIds),
    ...(r.documents ? { documents: JSON.parse(r.documents) as DelegationDocument[] } : {}),
    ...(r.model ? { model: r.model } : {}),
    ...(isThinkingLevel(r.effort) ? { effort: r.effort } : {}),
    ...(r.taskId ? { taskId: r.taskId } : {}),
    ...(r.executorId ? { executorId: r.executorId } : {}),
    ...(r.report ? { report: JSON.parse(r.report) as DelegationReport } : {}),
    ...(r.pulls ? { pulls: JSON.parse(r.pulls) as RepoPull[] } : {}),
    ...(r.filedBy ? { filedBy: r.filedBy } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    ...(r.deliveredAt ? { deliveredAt: r.deliveredAt } : {}),
  };
}

// A finding of the project-wide list: the row plus the reporting session's name, branch and
// whether it ran unattended.
type ProjectFindingRow = FindingRow & { projectId: string; sessionName: string; sessionBranch: string; minion: number; scheduleId: string | null };

// The columns every session read selects (listSessions, getSession, listActiveSessions).
const SESSION_SELECT = `SELECT id, project_id as projectId, task_id as taskId, name, task, worktree_path as worktreePath, branch, worktree, base_branch as baseBranch, omp_session_id as ompSessionId, omp_session_file as ompSessionFile, parent_session_id as parentSessionId, kind, model, prefix, runtime, native, deep_analysis, marketer, investigation, feature_port, worktree_config, findings_triage, synergy, synergy_page, minion, minion_result, finding_kind, tester, test_run, schedule_id, schedule_name, effort, status, pr_opened as prOpened, pr_url, pr_opened_at, extra_repos, archived, usage, pending_prompt, worktree_setup, self_install, limit_pause, limit_resumes, turn_open_at, restart_resumes, restart_hold, awaiting_reply, undelivered, created_at as createdAt, last_activity_at as lastActivityAt, (SELECT COUNT(*) FROM session_findings f WHERE f.session_id = sessions.id AND f.status = 'open') as open_findings, (SELECT COUNT(*) FROM delegations d WHERE d.session_id = sessions.id) as delegations_total, (SELECT COUNT(*) FROM delegations d WHERE d.session_id = sessions.id AND d.status = 'proposed') as delegations_proposed, (SELECT d.session_id FROM delegations d WHERE d.task_id = sessions.task_id) as delegated_by FROM sessions`;

type SessionRow = { findings_triage: number; delegations_total: number; delegations_proposed: number; delegated_by: string | null } & Omit<Session, "delegations" | "delegatedBy" | "archived" | "worktree" | "usage" | "effort" | "runtime" | "prOpened" | "prUrl" | "prOpenedAt" | "extraRepos" | "native" | "deepAnalysis" | "marketer" | "investigation" | "featurePort" | "worktreeConfig" | "findingsTriage" | "synergy" | "minion" | "minionResult" | "findingKind" | "tester" | "testRun" | "schedule" | "openFindings" | "pendingPrompt" | "worktreeSetup" | "selfInstall" | "limitPause" | "limitResumes" | "turnOpenAt" | "restartResumes" | "restartHold" | "awaitingReply" | "undelivered"> & { undelivered: string | null; archived: number; worktree: number; usage: string | null; effort: string | null; runtime: string | null; prOpened: number; pr_url: string | null; pr_opened_at: string | null; extra_repos: string | null; native: number; deep_analysis: number; marketer: number; investigation: number; feature_port: number; worktree_config: number; synergy: number; synergy_page: string | null; minion: number; minion_result: string | null; finding_kind: string | null; tester: number; test_run: string | null; schedule_id: string | null; schedule_name: string | null; open_findings: number; pending_prompt: string | null; worktree_setup: string | null; self_install: string | null; limit_pause: string | null; limit_resumes: number | null; turn_open_at: string | null; restart_resumes: number | null; restart_hold: string | null; awaiting_reply: string | null };

// SQLite stores the flag as 0/1; hand callers a real boolean. `effort` is validated rather
// than cast: a row written by an older build (or by hand) must degrade to "not known" —
// typing an unknown word as a ThinkingLevel would send it straight back into omp's argv.
// Same for `runtime`: guard with isNativeHarness (the superset — a native `codex` row is
// valid) so invalid values degrade to undefined.
// `native` and `deep_analysis` are 0/1 flags too, surfaced only when set so an ordinary row
// stays as it was; `open_findings` likewise appears only when something waits.
// `pending_prompt` likewise appears only while a message waits for a slot; `pr_url` only once
// a PR URL was stored.
// `minion` likewise; `minion_result` and `finding_kind` are validated like `effort`, so a
// hand-edited row degrades.
// `tester` likewise appears only on a tester run,
// `synergy` (with its start path, when there is one) only on a «Синергія» session,
// `schedule` only on a scheduled run's session (docs/specs/2026-11-06-scheduled-tasks.md), and
// `extraRepos` only on a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md), and
// `limitPause` / `limitResumes` only while there is one (docs/specs/2026-12-03-usage-limit-pause.md),
// and `turnOpenAt` / `restartResumes` / `restartHold` only while set
// (docs/specs/2026-12-05-resume-agents-after-restart.md), and `awaitingReply` only while the agent
// waits for a reply (docs/specs/2026-12-29-awaiting-reply.md), and `undelivered` only while a message
// that waited for a slot was not delivered.
function sessionOfRow({ native, deep_analysis, marketer, investigation, feature_port, worktree_config, findings_triage, synergy, synergy_page, minion, minion_result, finding_kind, tester, test_run, schedule_id, schedule_name, open_findings, delegations_total, delegations_proposed, delegated_by, pending_prompt, worktree_setup, self_install, limit_pause, limit_resumes, turn_open_at, restart_resumes, restart_hold, awaiting_reply, undelivered: undelivered_, pr_url, pr_opened_at, extra_repos, ...r }: SessionRow): Session {
  const minionResult = readMinionColumn(minion_result);
  const extraRepos = readExtraRepos(extra_repos);
  const worktreeSetup = readWorktreeSetupColumn(worktree_setup);
  const selfInstall = readSelfInstallColumn(self_install);
  const limitPause = readLimitPauseColumn(limit_pause);
  const awaitingReply = readAwaitingReplyColumn(awaiting_reply);
  const undelivered = readUndeliveredColumn(undelivered_);
  return { ...r, ...(native ? { native: true } : {}), ...(deep_analysis ? { deepAnalysis: true } : {}), ...(marketer ? { marketer: true } : {}), ...(investigation ? { investigation: true } : {}), ...(feature_port ? { featurePort: true } : {}), ...(worktree_config ? { worktreeConfig: true } : {}), ...(findings_triage ? { findingsTriage: true } : {}), ...(synergy ? { synergy: synergy_page ? { page: synergy_page } : {} } : {}), ...(minion ? { minion: true } : {}), ...(minionResult ? { minionResult } : {}), ...(isFindingKind(finding_kind) ? { findingKind: finding_kind } : {}), ...(tester ? { tester: true } : {}), ...(test_run ? { testRun: test_run } : {}), ...(schedule_id ? { schedule: { id: schedule_id, name: schedule_name ?? "" } } : {}), ...(open_findings ? { openFindings: open_findings } : {}), ...(delegations_total ? { delegations: { total: delegations_total, proposed: delegations_proposed } } : {}), ...(delegated_by ? { delegatedBy: delegated_by } : {}), ...(pending_prompt !== null ? { pendingPrompt: pending_prompt } : {}), ...(worktreeSetup ? { worktreeSetup } : {}), ...(selfInstall ? { selfInstall } : {}), ...(limitPause ? { limitPause } : {}), ...(limit_resumes ? { limitResumes: limit_resumes } : {}), ...(turn_open_at ? { turnOpenAt: turn_open_at } : {}), ...(restart_resumes ? { restartResumes: restart_resumes } : {}), ...(isRestartHold(restart_hold) ? { restartHold: restart_hold } : {}), ...(awaitingReply ? { awaitingReply } : {}), ...(undelivered ? { undelivered } : {}), ...(pr_url ? { prUrl: pr_url } : {}), ...(pr_opened_at ? { prOpenedAt: pr_opened_at } : {}), ...(extraRepos ? { extraRepos } : {}), archived: r.archived !== 0, worktree: r.worktree !== 0, prOpened: r.prOpened !== 0, taskId: r.taskId ?? undefined, model: r.model ?? undefined, prefix: r.prefix ?? undefined, runtime: isNativeHarness(r.runtime) ? r.runtime : undefined, effort: isThinkingLevel(r.effort) ? r.effort : undefined, usage: readUsage(r.usage) };
}

@Injectable()
export class RegistryService {
  private db: Database.Database;
  // Statements of the hot reads and writes, prepared once (stmt): a session read by id runs per
  // agent event, and preparing its statement costs more than running it.
  private stmts = new Map<string, Database.Statement>();
  // Fires once per enqueued card report, so the cloud drain wakes without the supervisor
  // knowing it exists (CloudSyncService already depends on the supervisor — the reverse
  // would be circular) and without a new `events$` type, which would reach the UI socket.
  private reportQueued = new Subject<void>();
  reportQueued$ = this.reportQueued.asObservable();
  // The copies of this database; undefined for a temporary one.
  readonly backups?: RegistryBackups;

  constructor(@Optional() path: string = process.env.KERMANYCH_DB ?? join(homedir(), ".kermanych", "kermanych.sqlite")) {
    // An empty path is SQLite's own temporary database.
    const onDisk = path !== ":memory:" && path !== "";
    if (onDisk) prepareDatabase(path);
    this.db = new Database(path);
    if (onDisk) secureDatabase(path);
    // WAL + busy timeout so a preview instance that shares this file (Kermanych previewing
    // itself) can't crash the main api on concurrent access.
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    // With WAL, NORMAL syncs at checkpoints rather than on every commit: a crash of the machine
    // (not of the app) can lose the last commits, never corrupt the file. The per-event activity
    // writes would otherwise each wait for an fsync.
    this.db.pragma("synchronous = NORMAL");
    // Before the first schema change below: the first start of another version keeps a copy.
    if (onDisk) {
      this.backups = new RegistryBackups(path);
      this.backups.beforeUpdate();
    }
    // Versioned migration FIRST: on a legacy DB, `CREATE TABLE IF NOT EXISTS projects`
    // below would create an empty table and make the RENAME impossible forever.
    this.migrateToV1();
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT, local_repo_path TEXT, created_at TEXT)`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project_id TEXT, name TEXT, task TEXT, worktree_path TEXT, branch TEXT, omp_session_id TEXT, omp_session_file TEXT, status TEXT, created_at TEXT)`,
    );
    // The one cached Supabase session for this machine. Single-row by construction
    // (CHECK id = 1): one developer per Kermanych install. The guard compares the
    // presented bearer against access_token; expires_at is informational for the
    // UI, because an expired token must still control the LOCAL machine (spec D4).
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS auth_session (id INTEGER PRIMARY KEY CHECK (id = 1), user_id TEXT NOT NULL, access_token TEXT NOT NULL, expires_at TEXT, github_username TEXT)`,
    );
    // Additive migration: the cloud workspace id (for the «ШІ-команда» workspace scope), then the
    // project platform (docs/specs/2026-11-03-session-browser-preview.md, decision 9; NULL = «Не
    // визначено»), arrived after the initial schema. An older DB also carries `preview_command` /
    // `api_command`: unused since the preview config moved into the repository (decision 10), and
    // left in place — the registry has no DROP precedent.
    for (const col of ["workspace_id", "platform"]) {
      try {
        this.db.exec(`ALTER TABLE projects ADD COLUMN ${col} TEXT`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: archiving arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: last-activity tracking arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN last_activity_at TEXT`);
    } catch {
      /* column already exists */
    }
    // Backfill pre-existing rows so the column is never null for old sessions.
    this.db.exec(`UPDATE sessions SET last_activity_at = created_at WHERE last_activity_at IS NULL`);
    // Additive migration: worktree isolation toggle + in-place base branch.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN worktree INTEGER NOT NULL DEFAULT 1`);
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN base_branch TEXT`);
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN parent_session_id TEXT`);
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'agent'`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-project carry-files list arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN carry_files TEXT NOT NULL DEFAULT '[".env"]'`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-project documentation folders arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN doc_folders TEXT NOT NULL DEFAULT '[]'`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-project accent color arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN color TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-project default fork branch arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN default_branch TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the project's git provider override (docs/specs/2026-12-07-git-providers.md).
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN git_provider TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-project PR/commit convention fallback arrived after the initial schema.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN conventions TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a per-project default launch model arrived after the initial
    // schema (mirrors cloud projects.default_model).
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN default_model TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the reasoning half of default_model arrived after the initial
    // schema (mirrors cloud projects.default_effort).
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN default_effort TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: «Обовʼязкова документація» arrived after the initial schema
    // (mirrors cloud projects.docs_required). 0/1, default off like the cloud column.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN docs_required INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the documentation policy's per-kind rules (mirrors cloud
    // projects.docs_policy). JSON text; '{}' reads as core's DEFAULT_DOCS_POLICY.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN docs_policy TEXT NOT NULL DEFAULT '{}'`);
    } catch {
      /* column already exists */
    }
    // Data migration (2026-10-05): the `ask` rule — a finish-sheet checkbox — is gone; a kind
    // stored with it is written where it applies (`optional`), like the cloud migration
    // 20261005100000. Policy values are the only strings that can read `"ask"`.
    this.db.exec(`UPDATE projects SET docs_policy = replace(docs_policy, '"ask"', '"optional"') WHERE docs_policy LIKE '%"ask"%'`);
    // Additive migration: backlog tasks persist their launch config (branch prefix + model)
    // so "Start" can spawn them later with the same settings the operator chose. An older DB
    // also has `sessions.platform`, unused since the platform moved to the project.
    for (const col of ["model", "prefix"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col} TEXT`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: a session launched from a cloud task remembers which task it is.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN task_id TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the session's lifetime token/money total. One JSON blob rather
    // than five columns — it is read whole, written whole, and never aggregated in SQL.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN usage TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the reasoning effort omp runs the session at. Launch config for a
    // backlog row (`omp --thinking`) and live state for a running one (`set_thinking_level`),
    // which is why it is one column rather than a field of the task draft only.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN effort TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration, now unused: the per-user runtime preference once cached here. The
    // column stays so an older api can still open this database.
    try {
      this.db.exec(`ALTER TABLE auth_session ADD COLUMN agent_runtime TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: per-user agent communication language, cached alongside the
    // Supabase session so the launch path can inject the language directive without a cloud
    // round trip.
    try {
      this.db.exec(`ALTER TABLE auth_session ADD COLUMN agent_language TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the cached skill improvement level
    // (docs/specs/2026-11-06-skill-improvement-reflection.md); NULL = not yet known. It replaced
    // the on/off `skill_improvement` column: a cached «off» carries over, then the old column goes.
    try {
      this.db.exec(`ALTER TABLE auth_session ADD COLUMN skill_improvement_level TEXT`);
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec(`UPDATE auth_session SET skill_improvement_level = 'off' WHERE skill_improvement = 0 AND skill_improvement_level IS NULL`);
      this.db.exec(`ALTER TABLE auth_session DROP COLUMN skill_improvement`);
    } catch {
      /* the old column is already gone, or never existed */
    }
    // Additive migration: the runtime an agent session was launched with. Persisted so the
    // board can display it and resume knows which backend to use.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN runtime TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a durable flag that this session's branch already has an open pull
    // request. Distinct from `status = in_review`, which a follow-up turn clobbers; this
    // remembers that a PR EXISTS so the finish sheet keeps offering «Закоміти» and later turns
    // settle the card back on review rather than `done`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN pr_opened INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the pull request's URL, stored with `pr_opened`, so the merged-PR check
    // (docs/specs/2026-10-26-pr-merged-close-prompt.md) asks GitHub about exactly that PR.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN pr_url TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: when `pr_opened` was first set, for «Аналітика»'s «PR відкрито»
    // (docs/specs/2026-11-07-developer-analytics.md, decision 5). NULL on older rows until the
    // history import dates them from the harness file (decision 6).
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN pr_opened_at TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the card's estimate as the launch read it, for «Оцінка vs факт»
    // (docs/specs/2026-11-09-task-estimate.md, decision 3). Fixed at creation; NULL = not estimated.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN estimate_minutes INTEGER`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a native session (docs/specs/2026-10-05-native-sessions.md) runs its
    // harness as its own TUI in a pty and Kermanych only observes it. Fixed at creation.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN native INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Глибокий аналіз» session (docs/specs/2026-10-08-deep-analysis-task.md)
    // opened with the deep-analysis prompt. Set at creation, or by the updateSession write that
    // promotes a research into a deep-analysis agent (docs/specs/2026-11-16-research-mode.md).
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN deep_analysis INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Маркетолог» session (docs/specs/2026-12-02-marketer-agent.md) opened
    // with the marketer's instruction. Set at creation only.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN marketer INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Розслідування» session (docs/specs/2026-12-14-investigation-card.md):
    // read-only, no branch, until «Виправити» clears the flag and promotes the row.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN investigation INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Перенесення фічі» session (docs/specs/2026-12-15-feature-port-guide.md):
    // read-only, no branch. Set at creation only.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN feature_port INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Дизайн» session (docs/specs/2026-10-29-design-tab.md) carried the
    // folder it wrote its design into. The tab is gone (docs/specs/2026-11-09-merge-design-into-
    // synergy.md) and nothing writes the column; its old rows still count as designs in «Аналітика».
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN design_dir TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Синергія» session (docs/specs/2026-11-06-synergy.md) carries its
    // marker and the start path of «Змінити сторінку». The marker is cleared
    // again by «Імплементувати» (updateSession writes both columns).
    for (const col of ["synergy INTEGER NOT NULL DEFAULT 0", "synergy_page TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: an agent waiting for a slot (docs/specs/2026-10-21-machine-resource-profile.md,
    // decision 5). `pending_prompt` is the message it will be sent (text only); `slot_queued_at`
    // the enqueue time in ms, so a restart re-enqueues in the original FIFO order.
    for (const col of ["pending_prompt TEXT", "slot_queued_at INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: a «Посіпака» run (docs/specs/2026-10-23-minion-auto-run.md). `minion`
    // is set at creation, or later by `/minion` (docs/specs/2026-11-09-minion-takeover.md), and
    // never cleared; `minion_result` is the JSON MinionResult of the run so
    // far, rewritten whenever a turn of it ends differently; `finding_kind` is the card's finding
    // kind for a run of a finding card (decision 14), fixed at creation too.
    for (const col of ["minion INTEGER NOT NULL DEFAULT 0", "minion_result TEXT", "finding_kind TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: the mobile device preview (docs/specs/2026-11-03-mobile-device-preview.md,
    // decisions 4 and 6). `projects.device_choice` is this machine's JSON DeviceChoice (base device
    // and platform), `sessions.device` the JSON SessionDevice of the session's clone. Both are local
    // only: device ids mean nothing on another machine, so no cloud path reads or writes them, and
    // upsertProject's ON CONFLICT list leaves `device_choice` alone.
    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN device_choice TEXT`);
    } catch {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN device TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Тестувальник» run (docs/specs/2026-11-04-qa-tester-agent.md,
    // decision 1), a `review` child fixed as such at creation, like `minion`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN tester INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a scheduled run's session (docs/specs/2026-11-06-scheduled-tasks.md,
    // decision 5) carries its task's id and name for the «Розклад · <назва>» badge, fixed at
    // creation like `minion`. The name is a copy: the session outlives a renamed or deleted task.
    for (const col of ["schedule_id TEXT", "schedule_name TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: worktree setup (docs/specs/2026-12-02-worktree-setup.md, decision 4).
    // `worktree_setup` is the JSON WorktreeSetupRun of the session's latest setup run; written
    // only by setWorktreeSetup, so a whole-row updateSession never rolls a run back.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN worktree_setup TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migrations: worktree setup per project (docs/specs/2026-12-03-project-worktree-setup.md).
    // `worktree_config` marks the project's setup session, set at creation only; `self_install` is
    // the JSON SelfInstall, written once by setSelfInstall — updateSession touches neither.
    // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): `limit_pause` is the JSON
    // LimitPause while the session rests at `paused_limit`; `limit_resumes` the automatic continues
    // in a row. Written only by setLimitPause / setLimitResumes, like `pending_prompt`.
    // `findings_triage` marks a «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md), set at creation only.
    for (const col of ["worktree_config INTEGER NOT NULL DEFAULT 0", "findings_triage INTEGER NOT NULL DEFAULT 0", "self_install TEXT", "limit_pause TEXT", "limit_resumes INTEGER NOT NULL DEFAULT 0"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md).
    // `turn_open_at`: a turn runs, since when (ISO) — still set at start, it is a turn the restart
    // cut. `restart_resumes`: the automatic continues in a row. `restart_hold`: why a cut turn was
    // not continued. `run_state`: the durable half of what the supervisor keeps in memory for an
    // unattended run (a «Посіпака» run's phase and clocks, a scheduled run's time cap) — its own
    // JSON, opaque here. All written only by their targeted setters, like `pending_prompt`.
    for (const col of ["turn_open_at TEXT", "restart_resumes INTEGER NOT NULL DEFAULT 0", "restart_hold TEXT", "run_state TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Additive migration: the «Анкета рішень» or «Крок для людини» a session waits on
    // (docs/specs/2026-12-16-persist-decision-questionnaire.md), the supervisor's own JSON
    // (supervisor/kept-call.ts), opaque here except for its `callId`. Written only by its targeted
    // setters, like `run_state`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN pending_host_call TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the reply an agent waits for after asking in plain text
    // (docs/specs/2026-12-29-awaiting-reply.md), the JSON AwaitingReply; NULL while it waits for
    // none. Written only by setAwaitingReply, like `limit_pause`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN awaiting_reply TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a message that waited for a slot and could not be delivered
    // (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md), the JSON UndeliveredMessage;
    // NULL for none. Written only by setUndelivered, like `pending_prompt`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN undelivered TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: the linked repositories of a cross-repo session
    // (docs/specs/2026-12-02-cross-repo-cards.md, decision 5), a JSON SessionRepo list; NULL for
    // every single-repository session.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN extra_repos TEXT`);
    } catch {
      /* column already exists */
    }
    // Additive migration: a «Тестування» run's session (docs/specs/2026-12-02-testing-scenarios.md)
    // carries its cloud run id, fixed at creation like `tester`.
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN test_run TEXT`);
    } catch {
      /* column already exists */
    }
    // «Тестування» on this machine (docs/specs/2026-12-02-testing-scenarios.md, decision 7 and the
    // restart rule): the testing copies, one per project and branch, with their device clone like a
    // session's `device`; and the runs this machine drives while they are active.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS testing_copies (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch TEXT NOT NULL, worktree_path TEXT NOT NULL, device TEXT, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL, UNIQUE (project_id, branch))`,
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS test_runs_local (run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL)`);
    this.retireManagedClaude();
    this.archiveNativeChats();
    // The first index in this schema: listSessions(projectId) filters on project_id on
    // every board render and every supervisor lookup.
    this.db.exec(`CREATE INDEX IF NOT EXISTS sessions_project_idx ON sessions (project_id)`);
    // listActiveSessions: the rows not `merged` in creation order, and the forks hanging off them,
    // without walking the history (most rows are merged, and a row's long `task` text sits in
    // overflow pages a scan has to read past to reach `status`).
    this.db.exec(`CREATE INDEX IF NOT EXISTS sessions_unmerged_idx ON sessions (created_at) WHERE status != 'merged'`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS sessions_parent_idx ON sessions (parent_session_id)`);
    // Durable queue of cloud status pushes. `task_id` is the PRIMARY KEY, so an UPSERT
    // collapses a burst of changes into the newest one. No FK: the tasks live in Postgres.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS status_outbox (task_id TEXT PRIMARY KEY, status TEXT NOT NULL, updated_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
    );
    // Durable queue of card report writes (ReportOutboxRow). `write` is a JSON
    // TaskReportsWrite; one row per card, coalesced on enqueue.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS report_outbox (task_id TEXT PRIMARY KEY, write TEXT NOT NULL, queued_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
    );
    // Per-user Jira API tokens, THIS machine only — the localRepoPath rule for secrets:
    // the cloud carries the integration's address, never a credential. Keyed by (site,
    // user) so one machine shared across sites or accounts keeps them apart.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS jira_tokens (site_url TEXT NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL, api_token TEXT NOT NULL, PRIMARY KEY (site_url, user_id))`,
    );
    // Additive migration: the token's own Jira identity, learned from /myself when the
    // token is validated. Kept beside it because «is this worklog mine?» is a question
    // about the STORED token, and asking Jira again on every dialog open would be a
    // round trip for an answer that cannot change while the token does not.
    try {
      this.db.exec(`ALTER TABLE jira_tokens ADD COLUMN account_id TEXT`);
    } catch {
      /* column already exists */
    }
    // Per-user Linear API keys, THIS machine only — the Jira-token precedent. Keyed by
    // (org, user) so one machine shared across orgs or accounts keeps them apart. The
    // account_id column holds the token's own Linear viewer id, learned on validation.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS linear_tokens (org_url_key TEXT NOT NULL, user_id TEXT NOT NULL, api_key TEXT NOT NULL, account_id TEXT, PRIMARY KEY (org_url_key, user_id))`,
    );
    // Per-user Plane API keys, THIS machine only — the Jira/Linear custody rule. Keyed by
    // (site, Plane workspace, user): some Plane editions scope a key to one workspace, so a
    // machine whose member works in two Plane workspaces on one site keeps both apart. The
    // key's own Plane identity (/users/me/) rides along, learned on validation.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS plane_tokens (site_url TEXT NOT NULL, workspace_slug TEXT NOT NULL, user_id TEXT NOT NULL, api_token TEXT NOT NULL, plane_user_id TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '', PRIMARY KEY (site_url, workspace_slug, user_id))`,
    );
    // Per-user OpenAI API keys for the voice conversation (docs/specs/2026-11-02-voice-conversation.md),
    // THIS machine only — the Jira/Linear custody rule.
    this.db.exec(`CREATE TABLE IF NOT EXISTS voice_keys (user_id TEXT PRIMARY KEY, api_key TEXT NOT NULL)`);
    // Per-user Slack bot + app-level tokens, THIS machine only — the Jira/Linear custody
    // rule. Keyed by the KERMANYCH workspace (not the Slack team) because one Slack app is
    // bound to exactly one workspace; the team/bot identity rides along, learned from
    // `auth.test` on validation, so event routing never needs a Slack round trip.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS slack_tokens (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, bot_token TEXT NOT NULL, app_token TEXT NOT NULL, team_id TEXT NOT NULL, team_name TEXT NOT NULL, bot_user_id TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))`,
    );
    // Per-user Slack USER tokens (release notes posted as the member), THIS machine only —
    // the same custody rule, keyed the same way: one Slack app per Kermanych workspace.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS slack_user_tokens (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, access_token TEXT NOT NULL, client_id TEXT NOT NULL, team_id TEXT NOT NULL, team_name TEXT NOT NULL, slack_user_id TEXT NOT NULL, slack_user_name TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))`,
    );
    // Additive migration: the rotating token's refresh token and expiry (SlackUserTokenRow).
    for (const col of ["refresh_token TEXT", "expires_at INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE slack_user_tokens ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Git accounts (docs/specs/2026-12-22-git-account-sign-in.md, decision 5): the tokens of
    // Kermanych's own registrations on GitHub, gitlab.com and Bitbucket, THIS machine only.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS git_accounts (user_id TEXT NOT NULL, provider TEXT NOT NULL, login TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT, expires_at INTEGER, refresh_expires_at INTEGER, state TEXT NOT NULL DEFAULT 'ok', PRIMARY KEY (user_id, provider))`,
    );
    // «Знахідки» (docs/specs/2026-10-13-agent-findings.md): problems a session's agent reported
    // outside its task, waiting here — on the machine whose operator will sign whatever they
    // become — until that operator files or dismisses them. Owned by the session: removed with
    // it and with its project. `evidence` / `acceptance_criteria` are JSON string arrays,
    // `target` the JSON FindingTarget of a filed finding.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS session_findings (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', kind TEXT NOT NULL, title TEXT NOT NULL, context TEXT NOT NULL, evidence TEXT NOT NULL, acceptance_criteria TEXT NOT NULL, suggested_fix TEXT, target TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS session_findings_session_idx ON session_findings (session_id)`);
    // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decision 4): every version of
    // a session's guide with its checks — `hits` the JSON LeakHit[] of the word check, `review` the
    // JSON PortGuideReview. Local only; owned by the session, removed with it and its project.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS port_guides (session_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, hits TEXT NOT NULL, review TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, version))`,
    );
    // «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md): `base_check` is the JSON
    // FindingBaseCheck Kermanych wrote right before «Посіпака» took the finding's card (decision 6).
    try {
      this.db.exec(`ALTER TABLE session_findings ADD COLUMN base_check TEXT`);
    } catch {
      /* column already exists */
    }
    // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md, decision 10): the merged pull
    // requests of a `resolved` finding, a JSON list of addresses.
    try {
      this.db.exec(`ALTER TABLE session_findings ADD COLUMN prs TEXT`);
    } catch {
      /* column already exists */
    }
    // docs/specs/2026-12-31-findings-resolve-on-merge.md: `not_needed` is why «Посіпака» closed the card
    // of a `resolved` finding, `recurrence` the JSON FindingRecurrence of one that came back.
    for (const col of ["not_needed TEXT", "recurrence TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE session_findings ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): `triage` is the JSON FindingTriage
    // of the finding's latest triage; `finding_triage_runs` holds what the operator chose for one, by its
    // board card, so a relaunched card works the same selection. `finding_ids` is a JSON string array.
    try {
      this.db.exec(`ALTER TABLE session_findings ADD COLUMN triage TEXT`);
    } catch {
      /* column already exists */
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS finding_triage_runs (task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, finding_ids TEXT NOT NULL, created_at TEXT NOT NULL)`);
    // The tasks agents hand over (decision 6). Local only, like the findings. `session_id` is the
    // author, `task_id` the board card once filed, `executor_id` the newest session that ran it;
    // `project_ids` / `finding_ids` are JSON string arrays, `report` a JSON DelegationReport,
    // `pulls` a JSON RepoPull[]. `delivered_at` NULL on a result: the author has not been told yet.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS delegations (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, edited INTEGER NOT NULL DEFAULT 0, project_ids TEXT NOT NULL, finding_ids TEXT NOT NULL, documents TEXT, model TEXT, effort TEXT, task_id TEXT UNIQUE, executor_id TEXT, report TEXT, pulls TEXT, filed_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT, delivered_at TEXT)`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS delegations_session_idx ON delegations (session_id)`);
    // What the operator last launched a delegation on, per project (decision 4).
    this.db.exec(`CREATE TABLE IF NOT EXISTS delegation_models (project_id TEXT PRIMARY KEY, model TEXT, effort TEXT)`);
    // Another session's agent saw a finding's problem again and added its evidence instead of a
    // new report (decision 4). Removed with the finding, and with the session that added it.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS finding_sightings (id TEXT PRIMARY KEY, finding_id TEXT NOT NULL, session_id TEXT NOT NULL, evidence TEXT NOT NULL, created_at TEXT NOT NULL)`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS finding_sightings_finding_idx ON finding_sightings (finding_id)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS finding_sightings_session_idx ON finding_sightings (session_id)`);
    // The machine resource profile's consent and operator overrides
    // (docs/specs/2026-10-21-machine-resource-profile.md, decision 3). Single-row like
    // auth_session, and never synced: the same user's second machine has its own hardware.
    // `overrides` is a JSON Partial<ResourceLimits> holding only the keys the operator changed.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS machine_resources (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL, decision TEXT, overrides TEXT NOT NULL DEFAULT '{}')`,
    );
    // «Посіпака» on this machine (docs/specs/2026-10-23-minion-auto-run.md, decisions 6 and 8):
    // never synced, like machine_resources — whether a machine may work alone depends on that
    // machine. `minion_settings` is single-row: the cap, the pause (JSON MinionPause, NULL while
    // it works) and the consecutive failures. `minion_projects` lists the projects activated here.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS minion_settings (id INTEGER PRIMARY KEY CHECK (id = 1), cap INTEGER NOT NULL, pause TEXT, failures INTEGER NOT NULL DEFAULT 0)`,
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS minion_projects (project_id TEXT PRIMARY KEY, activated_at TEXT NOT NULL)`);
    // Native sessions' launch preferences (core NativeSettings), single-row and machine-local
    // like the two above: how a TUI is drawn is this machine's operator's choice.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS native_settings (id INTEGER PRIMARY KEY CHECK (id = 1), claude_full_screen INTEGER NOT NULL DEFAULT 0)`,
    );
    // «Анкета рішень» on this machine (core QuestionnaireSettings,
    // docs/specs/2026-12-02-decision-questionnaire-switch.md), single-row and machine-local like
    // native_settings; no row reads as on.
    this.db.exec(`CREATE TABLE IF NOT EXISTS questionnaire_settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 1)`);
    // «Пауза на ліміті» on this machine (core LimitPauseSettings,
    // docs/specs/2026-12-03-usage-limit-pause.md), single-row and machine-local like
    // questionnaire_settings; no row reads as on.
    this.db.exec(`CREATE TABLE IF NOT EXISTS limit_pause_settings (id INTEGER PRIMARY KEY CHECK (id = 1), auto_resume INTEGER NOT NULL DEFAULT 1)`);
    // «Продовжити після перезапуску» on this machine (core RestartResumeSettings,
    // docs/specs/2026-12-05-resume-agents-after-restart.md), single-row and machine-local like
    // limit_pause_settings; no row reads as on.
    this.db.exec(`CREATE TABLE IF NOT EXISTS restart_resume_settings (id INTEGER PRIMARY KEY CHECK (id = 1), auto_resume INTEGER NOT NULL DEFAULT 1)`);
    // The operator's UI language on this machine (the header's UK/EN switch), single-row and
    // machine-local like the settings above. The UI writes it on every socket connect and on
    // every switch; the api names what it creates in it (session names, card titles, helper
    // text). No row reads as `uk`, the UI's own default.
    this.db.exec(`CREATE TABLE IF NOT EXISTS ui_locale_settings (id INTEGER PRIMARY KEY CHECK (id = 1), locale TEXT NOT NULL DEFAULT 'uk')`);
    // «Тестувальник» settings (docs/specs/2026-11-04-qa-tester-agent.md, decision 4): per project,
    // THIS machine only and never synced — the Jira/Linear custody rule, passwords in plaintext.
    this.db.exec(`CREATE TABLE IF NOT EXISTS tester_settings (project_id TEXT PRIMARY KEY, login_path TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '')`);
    // Additive: the model and effort a run starts on (docs/specs/2026-11-18-faster-tester-runs.md,
    // decision 2); empty means Kermanych's fast default.
    for (const col of ["model", "effort"]) {
      try {
        this.db.exec(`ALTER TABLE tester_settings ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
      } catch {
        /* column already exists */
      }
    }
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS tester_accounts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, login TEXT NOT NULL, password TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL)`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS tester_accounts_project_idx ON tester_accounts (project_id)`);
    // «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md), machine-local and never synced
    // (decisions 2 and 11). `pr_loop_projects`: the mode and the round limit per project, a missing
    // row reads as PR_LOOP_DEFAULTS. `pr_loop`: one row per watched session — the PR it watches,
    // the head whose CI failure was last handed over, the automatic rounds since the operator last
    // spoke, and whether the first sight of the PR was recorded (the baseline). `pr_loop_seen`: the
    // comment keys (core commentKey) already handed over or baselined. A linked repository's PR of
    // a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md, decision 11) is its own
    // row in both, under `<session id>#<project id>`.
    this.db.exec(`CREATE TABLE IF NOT EXISTS pr_loop_projects (project_id TEXT PRIMARY KEY, mode TEXT NOT NULL, max_rounds INTEGER NOT NULL)`);
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS pr_loop (session_id TEXT PRIMARY KEY, pr_number INTEGER, head_sha TEXT, ci_reported_sha TEXT, round INTEGER NOT NULL DEFAULT 0, last_sent_at TEXT, baselined INTEGER NOT NULL DEFAULT 0)`,
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS pr_loop_seen (session_id TEXT NOT NULL, comment_key TEXT NOT NULL, PRIMARY KEY (session_id, comment_key))`);
    // Closing a session after the merge (docs/specs/2026-12-31-auto-close-merged-sessions.md): the
    // project's choice (NULL reads as the default) and the PR's state as last read.
    for (const [table, col] of [["pr_loop_projects", "auto_close"], ["pr_loop", "pr_state"]]) {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
      } catch {
        /* column already exists */
      }
    }
    // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decisions 10 and 22),
    // machine-local and never synced like the loop above. `review_check_projects`: whether this
    // machine checks the project's pull requests, a missing row reads as REVIEW_CHECK_DEFAULTS.
    // `session_checks`: one row per check of a session's branch — what started it, where it stands,
    // the reviewer's verdict and findings (JSON, with each serious one's resolution) and a hash of
    // the changes it read. No FK to `sessions`: like the «Аналітика» ledger, a check outlives a
    // deleted session (removeProject takes it), and its project is copied in for the same reason.
    this.db.exec(`CREATE TABLE IF NOT EXISTS review_check_projects (project_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL)`);
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS session_checks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL, run_trigger TEXT NOT NULL, state TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, reviewer_session_id TEXT, verdict TEXT, findings TEXT NOT NULL DEFAULT '[]', not_checked TEXT, reason TEXT, detail TEXT, fingerprint TEXT)`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS session_checks_session_idx ON session_checks (session_id, started_at)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS session_checks_started_idx ON session_checks (started_at)`);
    // Scheduled tasks (docs/specs/2026-11-06-scheduled-tasks.md, decision 1): personal and
    // machine-local, never synced. `spec` is the JSON ScheduleSpec, `skills` a JSON name list.
    // A run is claimed by its insert: UNIQUE (schedule_id, scheduled_for) is what makes an
    // occurrence fire exactly once across ticks and restarts; a manual run has no
    // `scheduled_for`, and SQLite lets NULLs repeat under a UNIQUE key. `run_trigger`, not
    // `trigger`, which is an SQL keyword.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, prompt TEXT NOT NULL, project_id TEXT, skills TEXT NOT NULL DEFAULT '[]', model TEXT, spec TEXT NOT NULL, time_zone TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, armed_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS schedule_runs (id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, scheduled_for TEXT, run_trigger TEXT NOT NULL, status TEXT NOT NULL, reason TEXT, detail TEXT, started_at TEXT NOT NULL, ended_at TEXT, session_id TEXT, summary TEXT, UNIQUE (schedule_id, scheduled_for))`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS schedule_slips (id TEXT PRIMARY KEY, kind TEXT NOT NULL, schedule_id TEXT NOT NULL, schedule_name TEXT NOT NULL, at TEXT NOT NULL, scheduled_for TEXT, text TEXT NOT NULL, body TEXT, run_id TEXT, session_id TEXT, project_id TEXT, status TEXT, reason TEXT, late INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0, snoozed_until TEXT)`,
    );
    // «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): machine-local and per
    // signed-in user, never synced. `advice` holds the cards of «Центр сповіщень», one live per
    // project and per tip (`params` is JSON). `advice_state`: the row with scope '' is the user's last daily
    // check, `setup:<project>` what is remembered of one project — `setup` is the last check's JSON
    // ProjectSetup, `muted_items` a JSON list of item keys — and `feature:<code>` what is remembered
    // of one feature tip. No `advice_settings` row reads as on.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS advice (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, project_id TEXT, params TEXT NOT NULL, at TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS advice_state (user_id TEXT NOT NULL, scope TEXT NOT NULL, checked_at TEXT, raised_at TEXT, snoozed_until TEXT, dismissed INTEGER NOT NULL DEFAULT 0, muted_items TEXT NOT NULL DEFAULT '[]', setup TEXT, PRIMARY KEY (user_id, scope))`,
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS advice_settings (user_id TEXT PRIMARY KEY, setup INTEGER NOT NULL DEFAULT 1)`);
    try {
      this.db.exec(`ALTER TABLE advice_settings ADD COLUMN feature INTEGER NOT NULL DEFAULT 1`);
    } catch {
      /* column already exists */
    }
    // How often each feature was used on each UTC day (decision 8): counted by the ui where it sends
    // `feature_used` to the product analytics, but whatever that switch says, and never sent anywhere.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS feature_use (user_id TEXT NOT NULL, feature TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (user_id, feature, day))`,
    );
    // Additive: memory between runs (docs/specs/2026-11-23-scheduled-task-run-memory.md). A run's
    // notes and the operator's reaction; when the task's prompt last changed (backfilled from its
    // creation) and when its notes were cleared.
    for (const [table, col] of [
      ["schedule_runs", "notes TEXT"],
      ["schedule_runs", "reaction TEXT"],
      ["schedules", "prompt_changed_at TEXT"],
      ["schedules", "notes_cleared_at TEXT"],
    ] as const) {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    this.db.exec(`UPDATE schedules SET prompt_changed_at = created_at WHERE prompt_changed_at IS NULL`);
    // Additive: how many times an app restart cut a run without a project and it was run again
    // (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 10).
    try {
      this.db.exec(`ALTER TABLE schedule_runs ADD COLUMN restarts INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Additive: a task's projects, a JSON list (docs/specs/2026-12-22-schedule-projects-and-form.md,
    // decision 6). A row from before it reads its `project_id` as its one project; `project_id`
    // keeps the first project, so an older build still reads the task as that project's.
    try {
      this.db.exec(`ALTER TABLE schedules ADD COLUMN project_ids TEXT`);
    } catch {
      /* column already exists */
    }
    // «Аналітика»'s local ledger (docs/specs/2026-11-07-developer-analytics.md, decision 5):
    // personal, machine-local, never synced. No FK to `sessions` on purpose — the money was spent,
    // so the rows outlive a deleted session (removeSession leaves them); removeProject takes them.
    // `usage_hours` is spend per UTC hour; the session's project and class are copied in at write
    // time for the same reason. `source` keeps the live rows apart from the history import's: the
    // import replaces its own rows per session (a crash mid-import then re-runs without double
    // counting), a native session's live rows are rebuilt from its file after every turn, and the
    // two never overlap in time (live ≥ ledger_started_at > import).
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS usage_hours (hour TEXT NOT NULL, session_id TEXT NOT NULL, model TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'live', project_id TEXT NOT NULL, session_class TEXT NOT NULL, cost_known INTEGER NOT NULL, calls INTEGER NOT NULL DEFAULT 0, model_ms INTEGER NOT NULL DEFAULT 0, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, PRIMARY KEY (hour, session_id, model, source))`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS usage_hours_hour_idx ON usage_hours (hour)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS usage_hours_session_idx ON usage_hours (session_id)`);
    // A span opens when a session's coarse status enters its kind and closes when it leaves;
    // `ended_at` NULL = still open (closed at start after a crash, see closeDanglingSpans).
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS activity_spans (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, source TEXT NOT NULL DEFAULT 'live')`,
    );
    this.db.exec(`CREATE INDEX IF NOT EXISTS activity_spans_started_idx ON activity_spans (started_at)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS activity_spans_session_idx ON activity_spans (session_id)`);
    // Single-row like machine_resources. `ledger_started_at` is written once, by the first start
    // with this schema — before any live write can happen — and never moved: it is the line
    // between what the history import may count and what live recording already does.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS analytics_meta (id INTEGER PRIMARY KEY CHECK (id = 1), ledger_started_at TEXT NOT NULL, import_state TEXT NOT NULL DEFAULT 'pending', import_done INTEGER NOT NULL DEFAULT 0, import_total INTEGER NOT NULL DEFAULT 0, import_ms INTEGER, import_files INTEGER, import_bytes INTEGER)`,
    );
    this.db.prepare(`INSERT OR IGNORE INTO analytics_meta (id, ledger_started_at) VALUES (1, ?)`).run(new Date().toISOString());
    // «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md), machine-local and never synced: a
    // phone pairs with THIS computer. `remote_settings` is single-row like minion_settings (the
    // switch, the tailnet HTTPS port, the VAPID keys). `remote_devices` holds the paired phones;
    // `key_hash` is the SHA-256 of the device key (decision 5), UNIQUE because a request is
    // looked up by it, and `push_subscription` the JSON RemotePushSubscription, NULL until the
    // phone accepts notifications.
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS remote_settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 0, https_port INTEGER, vapid_public TEXT, vapid_private TEXT)`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS remote_devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, push_subscription TEXT)`,
    );
  }

  // Managed claude-code sessions are gone (docs/specs/2026-11-05-remove-managed-claude-code.md,
  // decision 9). A managed row stamped `claude-code` loses its slot-queue entry and stops if it
  // was running; a plain agent row becomes a native claude session (its claude session id
  // resumes in the TUI); any other such row (chat, design, «Посіпака», «Тестувальник», review, …)
  // is archived — native chats are gone too (docs/specs/2026-11-16-research-mode.md, decision 9).
  // Runs on every start; a second run changes nothing.
  private retireManagedClaude(): void {
    const active = ACTIVE_STATUSES.map(() => "?").join(",");
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE sessions SET pending_prompt = NULL, slot_queued_at = NULL, status = CASE WHEN status IN (${active}) THEN 'stopped' ELSE status END
           WHERE runtime = 'claude-code' AND native = 0`,
        )
        .run(...ACTIVE_STATUSES);
      this.db
        .prepare(
          `UPDATE sessions SET native = 1
           WHERE runtime = 'claude-code' AND native = 0 AND kind = 'agent' AND design_dir IS NULL AND minion = 0 AND tester = 0`,
        )
        .run();
      this.db.prepare(`UPDATE sessions SET archived = 1 WHERE runtime = 'claude-code' AND native = 0`).run();
    })();
  }

  // Native chats are gone (docs/specs/2026-11-16-research-mode.md, decision 9): a research is
  // always «Керманич» (omp). A native chat row left from before is archived — its harness is
  // never started again, so one that was mid-turn when the api stopped reads as stopped. Runs
  // on every start; a second run changes nothing.
  private archiveNativeChats(): void {
    const active = ACTIVE_STATUSES.map(() => "?").join(",");
    this.db
      .prepare(
        `UPDATE sessions SET archived = 1, status = CASE WHEN status IN (${active}) THEN 'stopped' ELSE status END
         WHERE kind = 'chat' AND native = 1`,
      )
      .run(...ACTIVE_STATUSES);
  }

  // v1 (2026-08-21, team cloud): `groups` becomes `projects`, its id becomes the CLOUD
  // project UUID, `project_dir` becomes `local_repo_path` (this machine's binding) and
  // `sessions.group_id` becomes `sessions.project_id`. Guarded by pragma user_version so
  // it runs exactly once; the shape checks make a second run on a half-migrated DB safe.
  private migrateToV1(): void {
    if (Number(this.db.pragma("user_version", { simple: true })) >= 1) return;
    const tables = new Set(
      (this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    if (tables.has("groups") && !tables.has("projects")) this.db.exec(`ALTER TABLE groups RENAME TO projects`);
    if (this.hasColumn("projects", "project_dir"))
      this.db.exec(`ALTER TABLE projects RENAME COLUMN project_dir TO local_repo_path`);
    if (this.hasColumn("sessions", "group_id"))
      this.db.exec(`ALTER TABLE sessions RENAME COLUMN group_id TO project_id`);
    this.db.pragma("user_version = 1");
  }

  // Exception-swallowing is not enough for RENAME COLUMN: "no such table" (fresh DB) and
  // "no such column" (already migrated) are indistinguishable, and one must not silence
  // the other. `pragma table_info` on a missing table returns no rows.
  private hasColumn(table: string, column: string): boolean {
    return (this.db.pragma(`table_info(${table})`) as { name: string }[]).some((c) => c.name === column);
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, local_repo_path as localRepoPath, workspace_id as workspaceId, color, platform, carry_files as carryFiles, doc_folders as docFolders, docs_required as docsRequired, docs_policy as docsPolicy, git_provider as gitProvider, default_branch as defaultBranch, default_model as defaultModel, default_effort as defaultEffort, conventions, created_at as createdAt FROM projects ORDER BY created_at`,
      )
      .all() as (Omit<Project, "carryFiles" | "docFolders" | "docsRequired" | "docsPolicy" | "platform" | "gitProvider"> & { carryFiles: string; docFolders: string; docsRequired: number; docsPolicy: string; platform: string | null; gitProvider: string | null })[];
    // An unbound project stores NULL/"" for its path; hand callers a plain "" so a
    // `!project.localRepoPath` check is all the launch path ever needs. An unknown platform (a
    // newer build's value) reads as «Не визначено», like NULL.
    return rows.map(({ platform, gitProvider, ...r }) => ({ ...r, ...(isPlatform(platform) ? { platform } : {}), ...(isGitProvider(gitProvider) ? { gitProvider } : {}), localRepoPath: r.localRepoPath ?? "", workspaceId: r.workspaceId ?? undefined, carryFiles: JSON.parse(r.carryFiles) as string[], docFolders: JSON.parse(r.docFolders) as string[], docsRequired: r.docsRequired === 1, docsPolicy: docsPolicy(JSON.parse(r.docsPolicy)), color: r.color ?? undefined, defaultBranch: r.defaultBranch ?? undefined, defaultModel: r.defaultModel ?? undefined, defaultEffort: r.defaultEffort ?? undefined, conventions: r.conventions ?? undefined }));
  }

  // Local project rows MIRROR cloud projects, so the id always comes from the caller —
  // never randomUUID. A cloud refresh omits localRepoPath, and the CASE below keeps this
  // machine's existing binding instead of wiping it (design D1).
  upsertProject(p: Omit<Project, "createdAt" | "localRepoPath"> & { localRepoPath?: string; createdAt?: string }): Project {
    const row: Project = {
      ...p,
      localRepoPath: p.localRepoPath ?? "",
      carryFiles: p.carryFiles ?? [".env"],
      docFolders: p.docFolders ?? [],
      docsRequired: p.docsRequired ?? false,
      docsPolicy: docsPolicy(p.docsPolicy),
      createdAt: p.createdAt ?? new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO projects (id, name, local_repo_path, workspace_id, color, platform, carry_files, doc_folders, docs_required, docs_policy, git_provider, default_branch, default_model, default_effort, conventions, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           local_repo_path = CASE WHEN excluded.local_repo_path = '' THEN projects.local_repo_path ELSE excluded.local_repo_path END,
           workspace_id = CASE WHEN excluded.workspace_id IS NULL THEN projects.workspace_id ELSE excluded.workspace_id END,
           color = excluded.color,
           platform = excluded.platform,
           carry_files = excluded.carry_files,
           doc_folders = excluded.doc_folders,
           docs_required = excluded.docs_required,
           docs_policy = excluded.docs_policy,
           git_provider = excluded.git_provider,
           default_branch = excluded.default_branch,
           default_model = excluded.default_model,
           default_effort = excluded.default_effort,
           conventions = excluded.conventions`,
      )
      .run(row.id, row.name, row.localRepoPath, row.workspaceId || null, row.color || null, row.platform ?? null, JSON.stringify(row.carryFiles), JSON.stringify(row.docFolders), row.docsRequired ? 1 : 0, JSON.stringify(row.docsPolicy), isGitProvider(row.gitProvider) ? row.gitProvider : null, row.defaultBranch || null, row.defaultModel || null, row.defaultEffort || null, row.conventions || null, row.createdAt);
    // Re-read: the CASE may have kept a binding (and the original created_at) the caller
    // never sent, so the in-memory `row` is not the truth.
    return this.listProjects().find((x) => x.id === row.id)!;
  }

  // `platform: null` / `gitProvider: null` clears it (the cloud row has none); absent keeps it.
  patchProject(id: string, patch: { name?: string; localRepoPath?: string; color?: string; platform?: Platform | null; gitProvider?: GitProvider | null; carryFiles?: string[]; docFolders?: string[]; docsRequired?: boolean; docsPolicy?: DocsPolicy; defaultBranch?: string; defaultModel?: string; defaultEffort?: ThinkingLevel | ""; conventions?: string }): Project {
    const cur = this.listProjects().find((p) => p.id === id);
    if (!cur) throw new Error("project not found");
    const next: Project = { ...cur, ...patch, platform: patch.platform === undefined ? cur.platform : (patch.platform ?? undefined), gitProvider: patch.gitProvider === undefined ? cur.gitProvider : isGitProvider(patch.gitProvider) ? patch.gitProvider : undefined, color: (patch.color ?? cur.color) || undefined, docsRequired: patch.docsRequired ?? cur.docsRequired, docsPolicy: docsPolicy(patch.docsPolicy ?? cur.docsPolicy), defaultBranch: (patch.defaultBranch ?? cur.defaultBranch) || undefined, defaultModel: (patch.defaultModel ?? cur.defaultModel) || undefined, defaultEffort: (patch.defaultEffort ?? cur.defaultEffort) || undefined, conventions: (patch.conventions ?? cur.conventions) || undefined };
    this.db
      .prepare(`UPDATE projects SET name=?, local_repo_path=?, color=?, platform=?, carry_files=?, doc_folders=?, docs_required=?, docs_policy=?, git_provider=?, default_branch=?, default_model=?, default_effort=?, conventions=? WHERE id=?`)
      .run(next.name, next.localRepoPath, next.color || null, next.platform ?? null, JSON.stringify(next.carryFiles ?? [".env"]), JSON.stringify(next.docFolders ?? []), next.docsRequired ? 1 : 0, JSON.stringify(next.docsPolicy), next.gitProvider ?? null, next.defaultBranch || null, next.defaultModel || null, next.defaultEffort || null, next.conventions || null, id);
    return next;
  }

  // ── Jira tokens ──────────────────────────────────────────────────────────────

  // `accountId` is absent for a token stored before it was recorded; JiraService
  // backfills it from /myself rather than treating the gap as «not me».
  getJiraToken(
    siteUrl: string,
    userId: string,
  ): { email: string; apiToken: string; accountId?: string } | undefined {
    const row = this.db
      .prepare(`SELECT email, api_token as apiToken, account_id as accountId FROM jira_tokens WHERE site_url = ? AND user_id = ?`)
      .get(siteUrl, userId) as { email: string; apiToken: string; accountId: string | null } | undefined;
    if (!row) return undefined;
    const out: { email: string; apiToken: string; accountId?: string } = {
      email: row.email,
      apiToken: row.apiToken,
    };
    if (row.accountId) out.accountId = row.accountId;
    return out;
  }

  setJiraToken(siteUrl: string, userId: string, email: string, apiToken: string, accountId?: string): void {
    this.db
      .prepare(
        `INSERT INTO jira_tokens (site_url, user_id, email, api_token, account_id) VALUES (?,?,?,?,?)
         ON CONFLICT(site_url, user_id) DO UPDATE SET email = excluded.email, api_token = excluded.api_token, account_id = excluded.account_id`,
      )
      .run(siteUrl, userId, email, apiToken, accountId ?? null);
  }

  // The backfill path: a token stored before account_id existed keeps its row and gains
  // the identity on the first call that needs it.
  setJiraAccountId(siteUrl: string, userId: string, accountId: string): void {
    this.db
      .prepare(`UPDATE jira_tokens SET account_id = ? WHERE site_url = ? AND user_id = ?`)
      .run(accountId, siteUrl, userId);
  }

  deleteJiraToken(siteUrl: string, userId: string): void {
    this.db.prepare(`DELETE FROM jira_tokens WHERE site_url = ? AND user_id = ?`).run(siteUrl, userId);
  }

  // ── Linear tokens ─────────────────────────────────────────────────────────────

  // `accountId` is absent for a token stored before it was recorded; LinearService
  // backfills it from `viewer` rather than treating the gap as «not me».
  getLinearToken(orgUrlKey: string, userId: string): { apiKey: string; accountId?: string } | undefined {
    const row = this.db
      .prepare(`SELECT api_key as apiKey, account_id as accountId FROM linear_tokens WHERE org_url_key = ? AND user_id = ?`)
      .get(orgUrlKey, userId) as { apiKey: string; accountId: string | null } | undefined;
    if (!row) return undefined;
    const out: { apiKey: string; accountId?: string } = { apiKey: row.apiKey };
    if (row.accountId) out.accountId = row.accountId;
    return out;
  }

  setLinearToken(orgUrlKey: string, userId: string, apiKey: string, accountId?: string): void {
    this.db
      .prepare(
        `INSERT INTO linear_tokens (org_url_key, user_id, api_key, account_id) VALUES (?,?,?,?)
         ON CONFLICT(org_url_key, user_id) DO UPDATE SET api_key = excluded.api_key, account_id = excluded.account_id`,
      )
      .run(orgUrlKey, userId, apiKey, accountId ?? null);
  }

  // The backfill path: a token stored before account_id existed keeps its row and gains
  // the identity on the first call that needs it.
  setLinearAccountId(orgUrlKey: string, userId: string, accountId: string): void {
    this.db
      .prepare(`UPDATE linear_tokens SET account_id = ? WHERE org_url_key = ? AND user_id = ?`)
      .run(accountId, orgUrlKey, userId);
  }

  deleteLinearToken(orgUrlKey: string, userId: string): void {
    this.db.prepare(`DELETE FROM linear_tokens WHERE org_url_key = ? AND user_id = ?`).run(orgUrlKey, userId);
  }

  // ── Plane tokens ──────────────────────────────────────────────────────────────

  // The identity is recorded at validation (PlaneService checks /users/me/ before storing),
  // so unlike Jira/Linear there is no pre-identity row to backfill.
  getPlaneToken(
    siteUrl: string,
    workspaceSlug: string,
    userId: string,
  ): { apiToken: string; planeUserId: string; displayName: string } | undefined {
    return this.db
      .prepare(
        `SELECT api_token as apiToken, plane_user_id as planeUserId, display_name as displayName FROM plane_tokens WHERE site_url = ? AND workspace_slug = ? AND user_id = ?`,
      )
      .get(siteUrl, workspaceSlug, userId) as { apiToken: string; planeUserId: string; displayName: string } | undefined;
  }

  setPlaneToken(
    siteUrl: string,
    workspaceSlug: string,
    userId: string,
    apiToken: string,
    planeUserId: string,
    displayName: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO plane_tokens (site_url, workspace_slug, user_id, api_token, plane_user_id, display_name) VALUES (?,?,?,?,?,?)
         ON CONFLICT(site_url, workspace_slug, user_id) DO UPDATE SET api_token = excluded.api_token, plane_user_id = excluded.plane_user_id, display_name = excluded.display_name`,
      )
      .run(siteUrl, workspaceSlug, userId, apiToken, planeUserId, displayName);
  }

  deletePlaneToken(siteUrl: string, workspaceSlug: string, userId: string): void {
    this.db
      .prepare(`DELETE FROM plane_tokens WHERE site_url = ? AND workspace_slug = ? AND user_id = ?`)
      .run(siteUrl, workspaceSlug, userId);
  }

  // ── Voice (OpenAI) keys ──────────────────────────────────────────────────────

  getVoiceKey(userId: string): string | undefined {
    const row = this.db.prepare(`SELECT api_key as apiKey FROM voice_keys WHERE user_id = ?`).get(userId) as { apiKey: string } | undefined;
    return row?.apiKey;
  }

  setVoiceKey(userId: string, apiKey: string): void {
    this.db
      .prepare(`INSERT INTO voice_keys (user_id, api_key) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET api_key = excluded.api_key`)
      .run(userId, apiKey);
  }

  deleteVoiceKey(userId: string): void {
    this.db.prepare(`DELETE FROM voice_keys WHERE user_id = ?`).run(userId);
  }

  // ── Slack tokens ──────────────────────────────────────────────────────────────

  getSlackToken(workspaceId: string, userId: string): SlackTokenRow | undefined {
    return this.db
      .prepare(`SELECT ${SLACK_TOKEN_COLUMNS} FROM slack_tokens WHERE workspace_id = ? AND user_id = ?`)
      .get(workspaceId, userId) as SlackTokenRow | undefined;
  }

  setSlackToken(userId: string, row: SlackTokenRow): void {
    this.db
      .prepare(
        `INSERT INTO slack_tokens (workspace_id, user_id, bot_token, app_token, team_id, team_name, bot_user_id) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(workspace_id, user_id) DO UPDATE SET bot_token = excluded.bot_token, app_token = excluded.app_token,
           team_id = excluded.team_id, team_name = excluded.team_name, bot_user_id = excluded.bot_user_id`,
      )
      .run(row.workspaceId, userId, row.botToken, row.appToken, row.teamId, row.teamName, row.botUserId);
  }

  deleteSlackToken(workspaceId: string, userId: string): void {
    this.db.prepare(`DELETE FROM slack_tokens WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  }

  // Every workspace this user hosts the bot for on this machine — SlackService opens one
  // Socket Mode connection per distinct app token among them.
  listSlackTokens(userId: string): SlackTokenRow[] {
    return this.db
      .prepare(`SELECT ${SLACK_TOKEN_COLUMNS} FROM slack_tokens WHERE user_id = ? ORDER BY workspace_id`)
      .all(userId) as SlackTokenRow[];
  }

  getSlackUserToken(workspaceId: string, userId: string): SlackUserTokenRow | undefined {
    return this.db
      .prepare(`SELECT ${SLACK_USER_TOKEN_COLUMNS} FROM slack_user_tokens WHERE workspace_id = ? AND user_id = ?`)
      .get(workspaceId, userId) as SlackUserTokenRow | undefined;
  }

  setSlackUserToken(userId: string, row: SlackUserTokenRow): void {
    this.db
      .prepare(
        `INSERT INTO slack_user_tokens (workspace_id, user_id, access_token, refresh_token, expires_at, client_id, team_id, team_name, slack_user_id, slack_user_name) VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(workspace_id, user_id) DO UPDATE SET access_token = excluded.access_token, refresh_token = excluded.refresh_token,
           expires_at = excluded.expires_at, client_id = excluded.client_id,
           team_id = excluded.team_id, team_name = excluded.team_name, slack_user_id = excluded.slack_user_id,
           slack_user_name = excluded.slack_user_name`,
      )
      .run(
        row.workspaceId,
        userId,
        row.accessToken,
        row.refreshToken,
        row.expiresAt,
        row.clientId,
        row.teamId,
        row.teamName,
        row.slackUserId,
        row.slackUserName,
      );
  }

  deleteSlackUserToken(workspaceId: string, userId: string): void {
    this.db.prepare(`DELETE FROM slack_user_tokens WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  }

  listGitAccounts(userId: string): GitAccountRow[] {
    return this.db.prepare(`SELECT ${GIT_ACCOUNT_COLUMNS} FROM git_accounts WHERE user_id = ? ORDER BY provider`).all(userId) as GitAccountRow[];
  }

  getGitAccount(userId: string, provider: GitProvider): GitAccountRow | undefined {
    return this.db.prepare(`SELECT ${GIT_ACCOUNT_COLUMNS} FROM git_accounts WHERE user_id = ? AND provider = ?`).get(userId, provider) as GitAccountRow | undefined;
  }

  setGitAccount(userId: string, row: GitAccountRow): void {
    this.db
      .prepare(
        `INSERT INTO git_accounts (user_id, provider, login, access_token, refresh_token, expires_at, refresh_expires_at, state) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(user_id, provider) DO UPDATE SET login = excluded.login, access_token = excluded.access_token,
           refresh_token = excluded.refresh_token, expires_at = excluded.expires_at,
           refresh_expires_at = excluded.refresh_expires_at, state = excluded.state`,
      )
      .run(userId, row.provider, row.login, row.accessToken, row.refreshToken, row.expiresAt, row.refreshExpiresAt, row.state);
  }

  deleteGitAccount(userId: string, provider: GitProvider): void {
    this.db.prepare(`DELETE FROM git_accounts WHERE user_id = ? AND provider = ?`).run(userId, provider);
  }

  removeProject(id: string): void {
    // A sighting goes with the finding it joined and with the session that added it.
    this.db
      .prepare(
        `DELETE FROM finding_sightings WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?) OR finding_id IN (SELECT f.id FROM session_findings f JOIN sessions s ON s.id = f.session_id WHERE s.project_id = ?)`,
      )
      .run(id, id);
    this.db.prepare(`DELETE FROM session_findings WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?)`).run(id);
    this.db.prepare(`DELETE FROM port_guides WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?)`).run(id);
    this.db.prepare(`DELETE FROM delegations WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?)`).run(id);
    this.db.prepare(`DELETE FROM delegation_models WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM finding_triage_runs WHERE project_id = ?`).run(id);
    // A session's own loop rows, and those of its linked repositories (`<session id>#…`).
    for (const table of ["pr_loop", "pr_loop_seen"])
      this.db
        .prepare(
          `DELETE FROM ${table} WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?) OR (instr(session_id, '#') > 0 AND substr(session_id, 1, instr(session_id, '#') - 1) IN (SELECT id FROM sessions WHERE project_id = ?))`,
        )
        .run(id, id);
    // The «Аналітика» ledger goes with a removed project (decision 5), unlike a deleted session.
    this.db.prepare(`DELETE FROM usage_hours WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM activity_spans WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM sessions WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM minion_projects WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM tester_settings WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM pr_loop_projects WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM review_check_projects WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_checks WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM tester_accounts WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM testing_copies WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM test_runs_local WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM advice WHERE project_id = ?`).run(id);
    this.db.prepare(`DELETE FROM advice_state WHERE scope = ?`).run(SETUP_SCOPE + id);
    this.db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
  }

  listSessions(projectId?: string): Session[] {
    const rows = (
      projectId
        ? this.stmt(`${SESSION_SELECT} WHERE project_id = ? ORDER BY created_at`).all(projectId)
        : this.stmt(`${SESSION_SELECT} ORDER BY created_at`).all()
    ) as SessionRow[];
    return rows.map(sessionOfRow);
  }

  // The statement for `sql`, prepared on first use and kept for the life of the registry.
  private stmt(sql: string): Database.Statement {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** One session by id — the read every «which session is this» lookup takes (primary key). */
  getSession(id: string): Session | undefined {
    const row = this.stmt(`${SESSION_SELECT} WHERE id = ?`).get(id) as SessionRow | undefined;
    return row && sessionOfRow(row);
  }

  // The sessions still in play, in creation order — what the counters, the PR loop and «Пульт»
  // read instead of the whole history: every row not `merged`. Archived rows stay in: an archived
  // session can rest on `paused_limit` or keep an open PR, and the readers that filter archived
  // ones out (core `isTracked`) do so themselves. Core `bucketOf` files a fork by its parent, so a
  // fork goes with its parent both ways: one hanging off a parent in play is here whatever its own
  // row says, and the parent of a fork returned is here too, even a merged one, so
  // `bucketOf`/`isTracked` judge every row returned as they would over listSessions().
  listActiveSessions(): Session[] {
    // Two indexed reads (sessions_unmerged_idx, sessions_parent_idx) rather than one OR, which
    // SQLite can only answer by scanning every row.
    const open = this.stmt(`${SESSION_SELECT} WHERE status != 'merged' ORDER BY created_at`).all() as SessionRow[];
    const closedForks = this.stmt(
      `${SESSION_SELECT} WHERE status = 'merged' AND parent_session_id IN (SELECT id FROM sessions WHERE status != 'merged')`,
    ).all() as SessionRow[];
    const rows = closedForks.length ? [...open, ...closedForks].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)) : open;
    const out = rows.map(sessionOfRow);
    const have = new Set(out.map((s) => s.id));
    for (const s of out.slice()) {
      const pid = s.parentSessionId;
      if (!pid || have.has(pid)) continue;
      const parent = this.getSession(pid);
      if (!parent) continue;
      have.add(pid);
      out.push(parent);
    }
    return out;
  }

  createSession(
    s: Omit<Session, "id" | "createdAt" | "status" | "worktree" | "baseBranch" | "lastActivityAt" | "kind" | "parentSessionId" | "usage"> & {
      status?: SessionStatus; worktree?: boolean; baseBranch?: string;
      kind?: Session["kind"]; parentSessionId?: string;
      // Written to the row for «Аналітика» only; not part of Session (nothing else reads it).
      estimateMinutes?: number;
    },
  ): Session {
    const { estimateMinutes, ...fields } = s;
    const createdAt = new Date().toISOString();
    const row: Session = {
      ...fields,
      worktree: s.worktree ?? true,
      baseBranch: s.baseBranch,
      kind: s.kind ?? "agent",
      parentSessionId: s.parentSessionId,
      id: randomUUID(),
      createdAt,
      status: s.status ?? "queued",
      lastActivityAt: createdAt,
    };
    this.db
      .prepare(
        `INSERT INTO sessions (id, project_id, task_id, name, task, worktree_path, branch, worktree, base_branch, omp_session_id, omp_session_file, parent_session_id, kind, model, prefix, runtime, native, deep_analysis, marketer, investigation, feature_port, worktree_config, findings_triage, synergy, synergy_page, minion, finding_kind, tester, test_run, schedule_id, schedule_name, effort, status, created_at, last_activity_at, estimate_minutes, extra_repos) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.id,
        row.projectId,
        row.taskId ?? null,
        row.name,
        row.task,
        row.worktreePath,
        row.branch,
        row.worktree ? 1 : 0,
        row.baseBranch ?? null,
        row.ompSessionId ?? null,
        row.ompSessionFile ?? null,
        row.parentSessionId ?? null,
        row.kind,
        row.model ?? null,
        row.prefix ?? null,
        row.runtime ?? null,
        row.native ? 1 : 0,
        row.deepAnalysis ? 1 : 0,
        row.marketer ? 1 : 0,
        row.investigation ? 1 : 0,
        row.featurePort ? 1 : 0,
        row.worktreeConfig ? 1 : 0,
        row.findingsTriage ? 1 : 0,
        row.synergy ? 1 : 0,
        row.synergy?.page ?? null,
        row.minion ? 1 : 0,
        row.findingKind ?? null,
        row.tester ? 1 : 0,
        row.testRun ?? null,
        row.schedule?.id ?? null,
        row.schedule?.name ?? null,
        row.effort ?? null,
        row.status,
        row.createdAt,
        row.lastActivityAt,
        estimateMinutes ?? null,
        row.extraRepos?.length ? JSON.stringify(row.extraRepos) : null,
      );
    return row;
  }

  // `usage` is deliberately absent from the patch type: `addUsage` is its only writer, so a
  // whole-row UPDATE built from a stale read can never roll a session's spend backwards.
  updateSession(id: string, patch: Partial<Omit<Session, "usage">>): Session {
    const cur = this.getSession(id);
    if (!cur) throw new Error("session not found");
    const next = { ...cur, ...patch };
    this
      .stmt(
        `UPDATE sessions SET project_id=?, task_id=?, name=?, task=?, worktree_path=?, branch=?, worktree=?, base_branch=?, omp_session_id=?, omp_session_file=?, kind=?, model=?, prefix=?, runtime=?, effort=?, status=?, pr_opened=?, pr_url=?, pr_opened_at=?, extra_repos=?, archived=?, minion=?, minion_result=?, synergy=?, synergy_page=?, deep_analysis=?, investigation=? WHERE id=?`,
      )
      .run(
        next.projectId,
        next.taskId ?? null,
        next.name,
        next.task,
        next.worktreePath,
        next.branch,
        next.worktree ? 1 : 0,
        next.baseBranch ?? null,
        next.ompSessionId ?? null,
        next.ompSessionFile ?? null,
        next.kind,
        next.model ?? null,
        next.prefix ?? null,
        next.runtime ?? null,
        next.effort ?? null,
        next.status,
        next.prOpened ? 1 : 0,
        next.prUrl || null,
        next.prOpenedAt ?? null,
        next.extraRepos?.length ? JSON.stringify(next.extraRepos) : null,
        next.archived ? 1 : 0,
        next.minion ? 1 : 0,
        next.minionResult ? JSON.stringify(next.minionResult) : null,
        next.synergy ? 1 : 0,
        next.synergy?.page ?? null,
        next.deepAnalysis ? 1 : 0,
        next.investigation ? 1 : 0,
        id,
      );
    return next;
  }

  // ── «Перенесення фічі» guides (docs/specs/2026-12-15-feature-port-guide.md, decision 4) ──────

  /** The session's guide versions, oldest first. */
  listPortGuides(sessionId: string): PortGuideVersion[] {
    const rows = this.db
      .prepare(`SELECT version, title, markdown, hits, review, created_at as createdAt FROM port_guides WHERE session_id = ? ORDER BY version`)
      .all(sessionId) as { version: number; title: string; markdown: string; hits: string; review: string; createdAt: string }[];
    return rows.map((r) => ({ version: r.version, title: r.title, markdown: r.markdown, createdAt: r.createdAt, hits: JSON.parse(r.hits) as LeakHit[], review: JSON.parse(r.review) as PortGuideReview }));
  }

  /** A new version, numbered after the session's last one. */
  addPortGuide(sessionId: string, g: Pick<PortGuideVersion, "title" | "markdown" | "hits" | "review">): PortGuideVersion {
    const last = this.db.prepare(`SELECT MAX(version) as v FROM port_guides WHERE session_id = ?`).get(sessionId) as { v: number | null };
    const version = (last.v ?? 0) + 1;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO port_guides (session_id, version, title, markdown, hits, review, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(sessionId, version, g.title, g.markdown, JSON.stringify(g.hits), JSON.stringify(g.review), createdAt);
    return { version, createdAt, ...g };
  }

  /** The version with its review replaced, or undefined when there is no such version. */
  setPortGuideReview(sessionId: string, version: number, review: PortGuideReview): PortGuideVersion | undefined {
    const res = this.db.prepare(`UPDATE port_guides SET review = ? WHERE session_id = ? AND version = ?`).run(JSON.stringify(review), sessionId, version);
    if (!res.changes) return undefined;
    return this.listPortGuides(sessionId).find((g) => g.version === version);
  }

  // Bump the session's activity clock. A targeted write (no read-modify-write)
  // because it runs on the high-frequency agent-event path.
  touchSession(id: string): void {
    this.stmt(`UPDATE sessions SET last_activity_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
  }

  // The slot queue's durable half (docs/specs/2026-10-21-machine-resource-profile.md, decision 5).
  // Targeted writes, like touchSession: updateSession never touches these columns, so a whole-row
  // update from a stale read cannot drop a waiting message. `undefined` clears both.
  setPendingPrompt(id: string, text: string | undefined, queuedAt?: number): void {
    this.db
      .prepare(`UPDATE sessions SET pending_prompt = ?, slot_queued_at = ? WHERE id = ?`)
      .run(text ?? null, text === undefined ? null : (queuedAt ?? Date.now()), id);
  }

  // The waiting message that could not be delivered
  // (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md). Targeted like setPendingPrompt.
  setUndelivered(id: string, message: UndeliveredMessage | undefined): void {
    this.db.prepare(`UPDATE sessions SET undelivered = ? WHERE id = ?`).run(message ? JSON.stringify(message) : null, id);
  }

  // The session's latest worktree setup run (docs/specs/2026-12-02-worktree-setup.md). Targeted
  // like setPendingPrompt: updateSession never touches the column. `undefined` clears it.
  setWorktreeSetup(id: string, run: WorktreeSetupRun | undefined): void {
    this.db.prepare(`UPDATE sessions SET worktree_setup = ? WHERE id = ?`).run(run ? JSON.stringify(run) : null, id);
  }

  // What the agent did instead of a setup (docs/specs/2026-12-03-project-worktree-setup.md). Targeted
  // like setWorktreeSetup, and written once: a row that holds one keeps it.
  setSelfInstall(id: string, v: SelfInstall): boolean {
    return this.db.prepare(`UPDATE sessions SET self_install = ? WHERE id = ? AND self_install IS NULL`).run(JSON.stringify(v), id).changes > 0;
  }

  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md). Targeted like setPendingPrompt:
  // updateSession never touches these columns. `undefined` clears the pause.
  setLimitPause(id: string, pause: LimitPause | undefined): void {
    this.db.prepare(`UPDATE sessions SET limit_pause = ? WHERE id = ?`).run(pause ? JSON.stringify(pause) : null, id);
  }

  setLimitResumes(id: string, n: number): void {
    this.db.prepare(`UPDATE sessions SET limit_resumes = ? WHERE id = ?`).run(n, id);
  }

  // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md).
  // Targeted like setPendingPrompt: updateSession never touches these columns. `undefined` says
  // the turn has ended.
  setTurnOpen(id: string, at: string | undefined): void {
    this.db.prepare(`UPDATE sessions SET turn_open_at = ? WHERE id = ?`).run(at ?? null, id);
  }

  setRestartResumes(id: string, n: number): void {
    this.db.prepare(`UPDATE sessions SET restart_resumes = ? WHERE id = ?`).run(n, id);
  }

  setRestartHold(id: string, hold: RestartHold | undefined): void {
    this.db.prepare(`UPDATE sessions SET restart_hold = ? WHERE id = ?`).run(hold ?? null, id);
  }

  // The reply the agent waits for (docs/specs/2026-12-29-awaiting-reply.md). Targeted like
  // setPendingPrompt: updateSession never touches the column. `undefined` clears it.
  setAwaitingReply(id: string, reply: AwaitingReply | undefined): void {
    this.db.prepare(`UPDATE sessions SET awaiting_reply = ? WHERE id = ?`).run(reply ? JSON.stringify(reply) : null, id);
  }

  // The supervisor's own JSON for an unattended run (see the `run_state` column). `undefined`
  // clears it.
  setRunState(id: string, state: string | undefined): void {
    this.db.prepare(`UPDATE sessions SET run_state = ? WHERE id = ?`).run(state ?? null, id);
  }

  // The open form or step a session waits on (see the `pending_host_call` column). `undefined`
  // clears it.
  setPendingHostCall(id: string, call: string | undefined): void {
    this.db.prepare(`UPDATE sessions SET pending_host_call = ? WHERE id = ?`).run(call ?? null, id);
  }

  // Clears the stored call only when it is `callId`: a form and a step the agent opened together
  // close one by one, and the one stored may be the other.
  clearPendingHostCall(id: string, callId: string): void {
    this.db.prepare(`UPDATE sessions SET pending_host_call = NULL WHERE id = ? AND json_extract(pending_host_call, '$.callId') = ?`).run(id, callId);
  }

  // Every stored open call, by session, for the supervisor to show again at start.
  pendingHostCalls(): Map<string, string> {
    const rows = this.db.prepare(`SELECT id, pending_host_call FROM sessions WHERE pending_host_call IS NOT NULL`).all() as { id: string; pending_host_call: string }[];
    return new Map(rows.map((r) => [r.id, r.pending_host_call]));
  }

  // Every stored run state, by session, for the supervisor to rebuild its runs from at start.
  runStates(): Map<string, string> {
    const rows = this.db.prepare(`SELECT id, run_state FROM sessions WHERE run_state IS NOT NULL`).all() as { id: string; run_state: string }[];
    return new Map(rows.map((r) => [r.id, r.run_state]));
  }

  // When each session holding a pending prompt was queued (ms), for re-enqueueing in order.
  slotQueuedAt(): Map<string, number> {
    const rows = this.db
      .prepare(`SELECT id, slot_queued_at FROM sessions WHERE slot_queued_at IS NOT NULL`)
      .all() as { id: string; slot_queued_at: number }[];
    return new Map(rows.map((r) => [r.id, r.slot_queued_at]));
  }

  // Fold one turn's accounting into the session's lifetime total and hand back the new total.
  // A targeted read-modify-write on the one column (like touchSession, this runs on the
  // agent-event path), and the ONLY writer of `usage` — see updateSession.
  addUsage(id: string, u: Usage): Usage {
    const row = this.db.prepare(`SELECT usage FROM sessions WHERE id = ?`).get(id) as { usage: string | null } | undefined;
    if (!row) throw new Error("session not found");
    const cur = readUsage(row.usage);
    const next: Usage = {
      input: (cur?.input ?? 0) + u.input,
      output: (cur?.output ?? 0) + u.output,
      cacheRead: (cur?.cacheRead ?? 0) + u.cacheRead,
      cacheWrite: (cur?.cacheWrite ?? 0) + u.cacheWrite,
      cost: (cur?.cost ?? 0) + u.cost,
    };
    this.db.prepare(`UPDATE sessions SET usage = ? WHERE id = ?`).run(JSON.stringify(next), id);
    return next;
  }

  // A native session's lifetime total, read whole from the harness's own session file after
  // every turn. Absolute, not a delta: the file is the source of truth, so re-reading it
  // never double counts. The second writer of `usage`, and like addUsage a targeted write.
  setUsage(id: string, u: Usage): Usage {
    const res = this.db.prepare(`UPDATE sessions SET usage = ? WHERE id = ?`).run(JSON.stringify(u), id);
    if (!res.changes) throw new Error("session not found");
    return u;
  }

  // The «Аналітика» ledger (usage_hours, activity_spans) stays: the money was spent
  // (docs/specs/2026-11-07-developer-analytics.md, decision 5).
  removeSession(id: string): void {
    this.db.prepare(`DELETE FROM finding_sightings WHERE session_id = ? OR finding_id IN (SELECT id FROM session_findings WHERE session_id = ?)`).run(id, id);
    this.db.prepare(`DELETE FROM session_findings WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM port_guides WHERE session_id = ?`).run(id);
    // An author's delegations go with it, but one a session runs stays while that session does: it
    // is what keeps the executor an executor, and what resolves the findings at the merge.
    this.db.prepare(`DELETE FROM delegations WHERE session_id = ? AND executor_id IS NULL`).run(id);
    this.db.prepare(`DELETE FROM delegations WHERE executor_id = ? AND session_id NOT IN (SELECT id FROM sessions WHERE id != ?)`).run(id, id);
    this.deleteSessionPrLoops(id);
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  // ── «Аналітика» ledger (docs/specs/2026-11-07-developer-analytics.md, decision 5) ──────

  // The session's project and «тип сесії», copied onto each ledger row at write time so the
  // row still reads right after the session is deleted. Undefined for a row already gone.
  private ledgerOwner(sessionId: string): { projectId: string; sessionClass: AnalyticsSessionClass } | undefined {
    const r = this.db
      .prepare(`SELECT project_id, kind, tester, test_run, minion, design_dir, synergy, schedule_id FROM sessions WHERE id = ?`)
      .get(sessionId) as LedgerOwnerDbRow | undefined;
    return r ? { projectId: r.project_id, sessionClass: ledgerClass(r) } : undefined;
  }

  // One live turn of a managed session, folded into its UTC hour (upsert +=). Like addUsage a
  // targeted write on the agent-event path.
  addUsageHour(sessionId: string, e: UsageHourEntry, costKnown: boolean): void {
    const owner = this.ledgerOwner(sessionId);
    if (!owner) return;
    this.db
      .prepare(
        `INSERT INTO usage_hours (hour, session_id, model, source, project_id, session_class, cost_known, calls, model_ms, input, output, cache_read, cache_write, cost)
         VALUES (?, ?, ?, 'live', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (hour, session_id, model, source) DO UPDATE SET calls = calls + excluded.calls, model_ms = model_ms + excluded.model_ms,
           input = input + excluded.input, output = output + excluded.output, cache_read = cache_read + excluded.cache_read,
           cache_write = cache_write + excluded.cache_write, cost = cost + excluded.cost`,
      )
      .run(e.hour, sessionId, e.model, owner.projectId, owner.sessionClass, costKnown ? 1 : 0, e.calls, e.modelMs, e.input, e.output, e.cacheRead, e.cacheWrite, e.cost);
  }

  // Every `source` row of one session, replaced whole: a native session's live rows rebuilt from
  // its file after a turn (absolute, like setUsage, so a re-read never double counts).
  replaceUsageHours(sessionId: string, source: LedgerSource, entries: UsageHourEntry[], costKnown: boolean): void {
    const owner = this.ledgerOwner(sessionId);
    if (!owner) return;
    this.db.transaction(() => this.writeUsageHours(sessionId, owner, source, entries, costKnown))();
  }

  private writeUsageHours(
    sessionId: string,
    owner: { projectId: string; sessionClass: AnalyticsSessionClass },
    source: LedgerSource,
    entries: UsageHourEntry[],
    costKnown: boolean,
  ): void {
    this.db.prepare(`DELETE FROM usage_hours WHERE session_id = ? AND source = ?`).run(sessionId, source);
    const insert = this.db.prepare(
      `INSERT INTO usage_hours (hour, session_id, model, source, project_id, session_class, cost_known, calls, model_ms, input, output, cache_read, cache_write, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of entries)
      insert.run(e.hour, sessionId, e.model, source, owner.projectId, owner.sessionClass, costKnown ? 1 : 0, e.calls, e.modelMs, e.input, e.output, e.cacheRead, e.cacheWrite, e.cost);
  }

  openSpan(sessionId: string, projectId: string, kind: ActivitySpanKind, startedAt: string): string {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO activity_spans (id, session_id, project_id, kind, started_at, ended_at, source) VALUES (?, ?, ?, ?, ?, NULL, 'live')`)
      .run(id, sessionId, projectId, kind, startedAt);
    return id;
  }

  closeSpan(id: string, endedAt: string): void {
    this.db.prepare(`UPDATE activity_spans SET ended_at = ? WHERE id = ? AND ended_at IS NULL`).run(endedAt, id);
  }

  // At start, after a crash: a span still open was left by the previous process. It closes at its
  // session's last activity — the last moment anything was known to happen — or at `now` when the
  // row is gone; never before it began. Returns how many were closed.
  closeDanglingSpans(now: string): number {
    return this.db
      .prepare(
        `UPDATE activity_spans SET ended_at = MAX(started_at, COALESCE((SELECT last_activity_at FROM sessions s WHERE s.id = activity_spans.session_id), ?)) WHERE ended_at IS NULL`,
      )
      .run(now).changes;
  }

  // Decision 5: ledger rows older than `before` (400 days, the caller's clock) go at start.
  pruneAnalytics(before: string): void {
    this.db.prepare(`DELETE FROM usage_hours WHERE hour < ?`).run(before);
    this.db.prepare(`DELETE FROM activity_spans WHERE COALESCE(ended_at, started_at) < ?`).run(before);
  }

  analyticsMeta(): AnalyticsMeta {
    const r = this.db
      .prepare(`SELECT ledger_started_at, import_state, import_done, import_total, import_ms, import_files, import_bytes FROM analytics_meta WHERE id = 1`)
      .get() as AnalyticsMetaDbRow;
    const state = r.import_state === "running" || r.import_state === "done" ? r.import_state : "pending";
    return {
      ledgerStartedAt: r.ledger_started_at,
      import: { state, done: r.import_done, total: r.import_total },
      ...(r.import_ms !== null ? { importStats: { ms: r.import_ms, files: r.import_files ?? 0, bytes: r.import_bytes ?? 0 } } : {}),
    };
  }

  setAnalyticsImport(state: AnalyticsImportState, stats?: { ms: number; files: number; bytes: number }): void {
    this.db
      .prepare(`UPDATE analytics_meta SET import_state = ?, import_done = ?, import_total = ?, import_ms = COALESCE(?, import_ms), import_files = COALESCE(?, import_files), import_bytes = COALESCE(?, import_bytes) WHERE id = 1`)
      .run(state.state, state.done, state.total, stats?.ms ?? null, stats?.files ?? null, stats?.bytes ?? null);
  }

  // One session of the history import (decision 6), atomically: its imported usage and spans
  // replace whatever an interrupted earlier run wrote, `pr_opened_at` is filled only where still
  // unknown, and the progress counter moves in the same transaction — a crash leaves either all
  // of it or none, so the re-run never double counts.
  applyImport(sessionId: string, data: { usage: UsageHourEntry[]; working: { startedAt: string; endedAt: string }[]; prOpenedAt?: string }, costKnown: boolean, progress: AnalyticsImportState): void {
    const owner = this.ledgerOwner(sessionId);
    this.db.transaction(() => {
      if (owner) {
        this.writeUsageHours(sessionId, owner, "import", data.usage, costKnown);
        this.db.prepare(`DELETE FROM activity_spans WHERE session_id = ? AND source = 'import'`).run(sessionId);
        const insert = this.db.prepare(
          `INSERT INTO activity_spans (id, session_id, project_id, kind, started_at, ended_at, source) VALUES (?, ?, ?, 'working', ?, ?, 'import')`,
        );
        for (const s of data.working) insert.run(randomUUID(), sessionId, owner.projectId, s.startedAt, s.endedAt);
        if (data.prOpenedAt) this.db.prepare(`UPDATE sessions SET pr_opened_at = ? WHERE id = ? AND pr_opened_at IS NULL`).run(data.prOpenedAt, sessionId);
      }
      this.setAnalyticsImport(progress);
    })();
  }

  // What `analyticsReport` aggregates, for the projects in scope (undefined = every project on
  // this machine). Usage and spans from `since` on (the caller passes a bound safely before the
  // previous period's start; the aggregation clips); a span still open reads as ending `now`.
  // Sessions and findings of the scope whole: the session figures look at any age, and
  // `lifetimeCost` sums every known-cost row of the session for «вартість PR».
  analyticsRows(projectIds: string[] | undefined, since: string, now: string): Pick<AnalyticsInput, "usage" | "spans" | "sessions" | "findings" | "checks"> {
    const scope = (col: string) => (projectIds ? ` AND ${col} IN (SELECT value FROM json_each(?))` : "");
    const args = projectIds ? [JSON.stringify(projectIds)] : [];
    const usage = (
      this.db
        .prepare(
          `SELECT hour, session_id, model, MAX(project_id) AS project_id, MAX(session_class) AS session_class, MAX(cost_known) AS cost_known, SUM(calls) AS calls, SUM(model_ms) AS model_ms, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write, SUM(cost) AS cost
           FROM usage_hours WHERE hour >= ?${scope("project_id")} GROUP BY hour, session_id, model`,
        )
        .all(since, ...args) as UsageHourDbRow[]
    ).map(
      (r): UsageHourRow => ({
        hour: r.hour,
        sessionId: r.session_id,
        projectId: r.project_id,
        model: r.model,
        sessionClass: r.session_class as AnalyticsSessionClass,
        costKnown: r.cost_known !== 0,
        calls: r.calls,
        modelMs: r.model_ms,
        input: r.input,
        output: r.output,
        cacheRead: r.cache_read,
        cacheWrite: r.cache_write,
        cost: r.cost,
      }),
    );
    const spans = (
      this.db
        .prepare(
          `SELECT session_id, project_id, kind, started_at, COALESCE(ended_at, ?) AS ended_at FROM activity_spans
           WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)${scope("project_id")}`,
        )
        .all(now, now, since, ...args) as { session_id: string; project_id: string; kind: string; started_at: string; ended_at: string }[]
    )
      .filter((r) => (ACTIVITY_SPAN_KINDS as readonly string[]).includes(r.kind))
      .map((r): ActivitySpanRow => ({ sessionId: r.session_id, projectId: r.project_id, kind: r.kind as ActivitySpanKind, startedAt: r.started_at, endedAt: r.ended_at }));
    const sessions = (
      this.db
        .prepare(
          `SELECT id, project_id, name, kind, tester, test_run, minion, design_dir, synergy, schedule_id, status, created_at, pr_opened, pr_opened_at, minion_result, parent_session_id, estimate_minutes,
             EXISTS (SELECT 1 FROM usage_hours u WHERE u.session_id = sessions.id) AS has_usage,
             (SELECT COALESCE(SUM(cost), 0) FROM usage_hours u WHERE u.session_id = sessions.id AND u.cost_known = 1) AS lifetime_cost
           FROM sessions WHERE 1 = 1${scope("project_id")}`,
        )
        .all(...args) as (LedgerOwnerDbRow & { id: string; name: string; status: SessionStatus; created_at: string; pr_opened: number; pr_opened_at: string | null; minion_result: string | null; parent_session_id: string | null; estimate_minutes: number | null; has_usage: number; lifetime_cost: number })[]
    ).map((r): AnalyticsSessionRow => {
      const minionOutcome = readMinionColumn(r.minion_result)?.outcome;
      return {
        id: r.id,
        projectId: r.project_id,
        name: r.name,
        kind: r.kind as Session["kind"],
        sessionClass: ledgerClass(r),
        status: r.status,
        createdAt: r.created_at,
        prOpened: r.pr_opened !== 0,
        ...(r.pr_opened_at ? { prOpenedAt: r.pr_opened_at } : {}),
        ...(minionOutcome ? { minionOutcome } : {}),
        ...(r.parent_session_id ? { parentSessionId: r.parent_session_id } : {}),
        ...(r.estimate_minutes ? { estimateMinutes: r.estimate_minutes } : {}),
        noHistory: r.has_usage === 0,
        lifetimeCost: r.lifetime_cost,
      };
    });
    const findings = (
      this.db
        .prepare(`SELECT f.kind, f.status, f.created_at FROM session_findings f JOIN sessions s ON s.id = f.session_id WHERE f.created_at >= ?${scope("s.project_id")}`)
        .all(since, ...args) as { kind: string; status: string; created_at: string }[]
    ).map(
      (r): AnalyticsFindingRow => ({
        kind: isFindingKind(r.kind) ? r.kind : "tech-debt",
        status: findingStatus(r.status),
        createdAt: r.created_at,
      }),
    );
    // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decision 24).
    const checks = (
      this.db
        .prepare(`SELECT session_id, state, started_at, findings FROM session_checks WHERE started_at >= ?${scope("project_id")}`)
        .all(since, ...args) as { session_id: string; state: string; started_at: string; findings: string }[]
    ).flatMap((r): AnalyticsCheckRow[] => {
      if (!isReviewCheckState(r.state)) return [];
      const list = readReviewFindings(parseJson(r.findings));
      const { findings: by, fixed, disputeAccepted, unresolved } = reviewCounts(list);
      return [{ sessionId: r.session_id, state: r.state, startedAt: r.started_at, findings: by, fixed, disputeAccepted, unresolved, minor: minorAnswerCounts(list) }];
    });
    return { usage, spans, sessions, findings, checks };
  }

  // ── Findings (docs/specs/2026-10-13-agent-findings.md) ───────────────────────────

  addFinding(sessionId: string, report: FindingReport): AgentFinding {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO session_findings (id, session_id, status, kind, title, context, evidence, acceptance_criteria, suggested_fix, target, created_at, updated_at) VALUES (?,?,'open',?,?,?,?,?,?,NULL,?,?)`,
      )
      .run(
        id,
        sessionId,
        report.kind,
        report.title,
        report.context,
        JSON.stringify(report.evidence),
        JSON.stringify(report.acceptanceCriteria),
        report.suggestedFix ?? null,
        now,
        now,
      );
    return { ...report, id, sessionId, status: "open", createdAt: now, updatedAt: now };
  }

  // Creation order — the order the agent reported them in. `rowid` breaks ties within one
  // millisecond, which a burst of parallel tool calls produces.
  listFindings(sessionId: string): AgentFinding[] {
    const rows = this.db
      .prepare(`SELECT ${FINDING_COLUMNS} FROM session_findings WHERE session_id = ? ORDER BY created_at, rowid`)
      .all(sessionId) as FindingRow[];
    return this.withSightings(rows.map(toFinding));
  }

  // Each finding with the sightings other sessions added to it, oldest first.
  private withSightings<T extends AgentFinding>(list: T[]): T[] {
    if (!list.length) return list;
    const rows = this.db
      .prepare(
        `SELECT finding_id as findingId, session_id as sessionId, evidence, created_at as createdAt FROM finding_sightings WHERE finding_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`,
      )
      .all(JSON.stringify(list.map((f) => f.id))) as { findingId: string; sessionId: string; evidence: string; createdAt: string }[];
    if (!rows.length) return list;
    const by = new Map<string, FindingSighting[]>();
    for (const r of rows) {
      const seen = by.get(r.findingId) ?? [];
      seen.push({ sessionId: r.sessionId, evidence: readLines(r.evidence), createdAt: r.createdAt });
      by.set(r.findingId, seen);
    }
    return list.map((f) => {
      const sightings = by.get(f.id);
      return sightings ? { ...f, sightings } : f;
    });
  }

  // «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md): the findings of every session of
  // the given projects — merged, archived, «Посіпака» and «Розклад» runs included — newest first.
  // `projectIds` undefined = every project on this machine; empty = none. `open` keeps only the
  // findings still waiting for the operator.
  listProjectFindings(projectIds: readonly string[] | undefined, status: "open" | "all"): ProjectFinding[] {
    if (projectIds && !projectIds.length) return [];
    const where = [
      ...(status === "open" ? ["f.status = 'open'"] : []),
      ...(projectIds ? ["s.project_id IN (SELECT value FROM json_each(?))"] : []),
    ];
    const rows = this.db
      .prepare(
        `SELECT ${findingColumns("f")}, s.project_id as projectId, s.name as sessionName, s.branch as sessionBranch, s.minion as minion, s.schedule_id as scheduleId FROM session_findings f JOIN sessions s ON s.id = f.session_id${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY f.created_at DESC, f.rowid DESC`,
      )
      .all(...(projectIds ? [JSON.stringify(projectIds)] : [])) as ProjectFindingRow[];
    return this.withSightings(
      rows.map((r) => ({
        ...toFinding(r),
        projectId: r.projectId,
        sessionName: r.sessionName,
        sessionBranch: r.sessionBranch,
        ...(r.minion ? { sessionOrigin: "minion" as const } : r.scheduleId ? { sessionOrigin: "schedule" as const } : {}),
      })),
    );
  }

  // One finding by id, with the project of the session that reported it.
  getFinding(id: string): (AgentFinding & { projectId: string }) | undefined {
    const row = this.db
      .prepare(`SELECT ${findingColumns("f")}, s.project_id as projectId FROM session_findings f JOIN sessions s ON s.id = f.session_id WHERE f.id = ?`)
      .get(id) as (FindingRow & { projectId: string }) | undefined;
    return row ? this.withSightings([{ ...toFinding(row), projectId: row.projectId }])[0] : undefined;
  }

  // The project of a session, without reading the whole session list.
  sessionProjectId(sessionId: string): string | undefined {
    return (this.db.prepare(`SELECT project_id as projectId FROM sessions WHERE id = ?`).get(sessionId) as { projectId: string } | undefined)?.projectId;
  }

  // Another session saw the finding's problem again (decision 4): its evidence joins the finding. A
  // resolved one is open again and keeps what had closed it (docs/specs/2026-12-31-findings-resolve-on-merge.md,
  // decision 4) — answered as `true`; its triage goes, for every verdict was given before the
  // problem came back. A dismissed one stays dismissed: that was the operator's word.
  addFindingSighting(findingId: string, sessionId: string, evidence: readonly string[]): boolean {
    const now = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO finding_sightings (id, finding_id, session_id, evidence, created_at) VALUES (?,?,?,?,?)`)
      .run(randomUUID(), findingId, sessionId, JSON.stringify(evidence), now);
    return (
      this.db
        .prepare(
          `UPDATE session_findings SET recurrence = json_object('at', ?, 'prs', json(COALESCE(prs, '[]')), 'notNeeded', not_needed), status = 'open', target = NULL, prs = NULL, not_needed = NULL, triage = NULL, updated_at = ? WHERE id = ? AND status = 'resolved'`,
        )
        .run(now, now, findingId).changes > 0
    );
  }

  // The finding a board card was filed from, if this machine holds it (decision 6).
  findingForTask(taskId: string): AgentFinding | undefined {
    const row = this.db
      .prepare(
        `SELECT ${FINDING_COLUMNS} FROM session_findings WHERE status = 'filed' AND json_extract(target, '$.kind') = 'board' AND json_extract(target, '$.taskId') = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(taskId) as FindingRow | undefined;
    return row ? this.withSightings([toFinding(row)])[0] : undefined;
  }

  setFindingBaseCheck(id: string, check: FindingBaseCheck): void {
    this.db.prepare(`UPDATE session_findings SET base_check = ? WHERE id = ?`).run(JSON.stringify(check), id);
  }

  // ── «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) ─────────────────────────────

  /** The findings the operator chose for the triage a board card runs; undefined when this machine has none. */
  triageRun(taskId: string): string[] | undefined {
    const row = this.stmt(`SELECT finding_ids as ids FROM finding_triage_runs WHERE task_id = ?`).get(taskId) as { ids: string } | undefined;
    return row && readLines(row.ids);
  }

  saveTriageRun(taskId: string, projectId: string, findingIds: readonly string[]): void {
    this.db
      .prepare(`INSERT INTO finding_triage_runs (task_id, project_id, finding_ids, created_at) VALUES (?,?,?,?)`)
      .run(taskId, projectId, JSON.stringify(findingIds), new Date().toISOString());
  }

  removeTriageRun(taskId: string): void {
    this.db.prepare(`DELETE FROM finding_triage_runs WHERE task_id = ?`).run(taskId);
  }

  /** The findings of a project among `ids`, in the order of `ids`; one deleted since is left out. */
  findingsOf(projectId: string, ids: readonly string[]): AgentFinding[] {
    const rows = this.db
      .prepare(
        `SELECT ${findingColumns("f")} FROM json_each(?) j JOIN session_findings f ON f.id = j.value JOIN sessions s ON s.id = f.session_id WHERE s.project_id = ? ORDER BY j.key`,
      )
      .all(JSON.stringify(ids), projectId) as FindingRow[];
    return this.withSightings(rows.map(toFinding));
  }

  /** A verdict on a finding that is still open. */
  setFindingTriage(id: string, triage: FindingTriage): void {
    this.stmt(`UPDATE session_findings SET triage = ? WHERE id = ? AND status = 'open'`).run(JSON.stringify(triage), id);
  }

  /**
   * The operator's decision on triaged findings: `confirm` closes the ones found solved, `undo` opens
   * those again, `reject` keeps them open and marks the verdict as not accepted. A finding the
   * decision does not fit (decided elsewhere meanwhile) stays as it is and out of the answer.
   */
  decideTriage(decision: "confirm" | "undo" | "reject", ids: readonly string[]): { id: string; sessionId: string }[] {
    const solved = `status = 'open' AND json_extract(triage, '$.verdict') IN ('fixed', 'obsolete') AND json_extract(triage, '$.rejected') IS NULL`;
    const [set, where] = {
      confirm: [`status = 'resolved'`, solved],
      // Resolved by merged work has its card as the target, and is not the triage's to reopen.
      undo: [`status = 'open'`, `status = 'resolved' AND target IS NULL`],
      reject: [`triage = json_set(triage, '$.rejected', json('true'))`, solved],
    }[decision];
    return this.db
      .prepare(`UPDATE session_findings SET ${set}, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND ${where} RETURNING id, session_id as sessionId`)
      .all(new Date().toISOString(), JSON.stringify(ids)) as { id: string; sessionId: string }[];
  }

  // The operator's decision on an open finding. Only `open` moves: a filed finding already
  // points at its card or issue, and a closed one opens through `reopenFinding` first.
  // A filed finding needs its target; a dismissed one carries none.
  resolveFinding(
    sessionId: string,
    id: string,
    next: { status: "filed"; target: FindingTarget } | { status: "dismissed" },
  ): AgentFinding {
    const row = this.findingRow(sessionId, id);
    if (row.status !== "open") throw new Error("finding is not open");
    const now = new Date().toISOString();
    const target = next.status === "filed" ? JSON.stringify(next.target) : null;
    this.db
      .prepare(`UPDATE session_findings SET status = ?, target = ?, updated_at = ? WHERE id = ?`)
      .run(next.status, target, now, id);
    return this.withSightings([toFinding({ ...row, status: next.status, target, updatedAt: now })])[0]!;
  }

  // «Повернути до відкритих»: a resolved or dismissed finding waits for a decision again, whatever
  // closed it. Its triage stays: one the operator had confirmed is back where it can be answered.
  reopenFinding(sessionId: string, id: string): AgentFinding {
    const row = this.findingRow(sessionId, id);
    if (row.status !== "resolved" && row.status !== "dismissed") throw new Error("finding is not closed");
    const now = new Date().toISOString();
    this.db.prepare(`UPDATE session_findings SET status = 'open', target = NULL, prs = NULL, not_needed = NULL, updated_at = ? WHERE id = ?`).run(now, id);
    return this.withSightings([toFinding({ ...row, status: "open", target: null, prs: null, notNeeded: null, updatedAt: now })])[0]!;
  }

  private findingRow(sessionId: string, id: string): FindingRow {
    const row = this.db
      .prepare(`SELECT ${FINDING_COLUMNS} FROM session_findings WHERE id = ? AND session_id = ?`)
      .get(id, sessionId) as FindingRow | undefined;
    if (!row) throw new Error("finding not found");
    return row;
  }

  // ── «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md) ─────────────────────────────

  addDelegation(sessionId: string, d: Pick<Delegation, "title" | "text" | "projectIds" | "findingIds" | "documents">): StoredDelegation {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO delegations (id, session_id, status, title, text, project_ids, finding_ids, documents, created_at, updated_at) VALUES (?,?,'proposed',?,?,?,?,?,?,?)`)
      .run(id, sessionId, d.title, d.text, JSON.stringify(d.projectIds), JSON.stringify(d.findingIds), d.documents ? JSON.stringify(d.documents) : null, now, now);
    return { id, sessionId, status: "proposed", ...d, createdAt: now, updatedAt: now };
  }

  getDelegation(id: string): StoredDelegation | undefined {
    const row = this.stmt(`${DELEGATION_SELECT} WHERE id = ?`).get(id) as DelegationRow | undefined;
    return row && toDelegation(row);
  }

  /** The delegation a board card was filed from. */
  delegationOfTask(taskId: string): StoredDelegation | undefined {
    const row = this.stmt(`${DELEGATION_SELECT} WHERE task_id = ?`).get(taskId) as DelegationRow | undefined;
    return row && toDelegation(row);
  }

  /** A session's delegations in the order its agent proposed them. */
  listDelegations(sessionId: string): StoredDelegation[] {
    return (this.stmt(`${DELEGATION_SELECT} WHERE session_id = ? ORDER BY created_at, rowid`).all(sessionId) as DelegationRow[]).map(toDelegation);
  }

  /** Every launched delegation that is not merged: its result can still come, or change. */
  unsettledDelegations(): StoredDelegation[] {
    return (this.stmt(`${DELEGATION_SELECT} WHERE status IN ('filed','running','closed','finished','stopped','removed') ORDER BY created_at, rowid`).all() as DelegationRow[]).map(toDelegation);
  }

  /** The results, and the rejections, their authors have not been told of, oldest result first. */
  undeliveredDelegations(): StoredDelegation[] {
    return (
      this.stmt(
        `${DELEGATION_SELECT} WHERE delivered_at IS NULL AND status IN ('merged','closed','finished','stopped','removed','rejected') ORDER BY COALESCE(ended_at, updated_at), rowid`,
      ).all() as DelegationRow[]
    ).map(toDelegation);
  }

  /** Write a delegation whole; `updatedAt` is stamped here. */
  saveDelegation(d: StoredDelegation): StoredDelegation {
    const updatedAt = new Date().toISOString();
    this.stmt(
      `UPDATE delegations SET status = ?, title = ?, text = ?, edited = ?, project_ids = ?, model = ?, effort = ?, task_id = ?, executor_id = ?, report = ?, pulls = ?, filed_by = ?, updated_at = ?, ended_at = ?, delivered_at = ? WHERE id = ?`,
    ).run(
      d.status,
      d.title,
      d.text,
      d.edited ? 1 : 0,
      JSON.stringify(d.projectIds),
      d.model ?? null,
      d.effort ?? null,
      d.taskId ?? null,
      d.executorId ?? null,
      d.report ? JSON.stringify(d.report) : null,
      d.pulls ? JSON.stringify(d.pulls) : null,
      d.filedBy ?? null,
      updatedAt,
      d.endedAt ?? null,
      d.deliveredAt ?? null,
      d.id,
    );
    return { ...d, updatedAt };
  }

  /** What the last delegation in the project was launched on; undefined before the first one. */
  delegationModel(projectId: string): { model?: string; effort?: ThinkingLevel } | undefined {
    const row = this.db.prepare(`SELECT model, effort FROM delegation_models WHERE project_id = ?`).get(projectId) as { model: string | null; effort: string | null } | undefined;
    return row && { ...(row.model ? { model: row.model } : {}), ...(isThinkingLevel(row.effort) ? { effort: row.effort } : {}) };
  }

  setDelegationModel(projectId: string, choice: { model?: string; effort?: ThinkingLevel }): void {
    this.db.prepare(`INSERT OR REPLACE INTO delegation_models (project_id, model, effort) VALUES (?,?,?)`).run(projectId, choice.model ?? null, choice.effort ?? null);
  }

  /** The newest agent session that runs a board card. */
  sessionOfTask(taskId: string): Session | undefined {
    const row = this.stmt(`${SESSION_SELECT} WHERE task_id = ? AND kind = 'agent' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(taskId) as SessionRow | undefined;
    return row && sessionOfRow(row);
  }

  // Decision 10: the findings a delegation closes follow its card. Each answers the sessions whose
  // open count or rows changed. Only the findings that point at the card move: one the operator
  // filed or dismissed on their own keeps that decision.
  fileFindingsTo(ids: readonly string[], taskId: string): string[] {
    return this.moveFindings(ids, `status = 'open'`, [], { status: "filed", target: JSON.stringify({ kind: "board", taskId }), prs: null });
  }

  resolveFindingsOf(ids: readonly string[], taskId: string, prs: readonly string[]): string[] {
    return this.moveFindings(ids, `status = 'filed' AND json_extract(target, '$.taskId') = ?`, [taskId], { status: "resolved", target: JSON.stringify({ kind: "board", taskId }), prs: JSON.stringify(prs) });
  }

  // The card's own work is over (docs/specs/2026-12-31-findings-resolve-on-merge.md): every finding still
  // filed as it — one, or a scheduled run's several — is resolved by the merged `prs`, or because
  // «Посіпака» found nothing left to do.
  resolveFindingsOfTask(taskId: string, by: { prs: readonly string[] } | { notNeeded: string }): string[] {
    const rows = this.db
      .prepare(
        `UPDATE session_findings SET status = 'resolved', prs = ?, not_needed = ?, updated_at = ? WHERE status = 'filed' AND json_extract(target, '$.kind') = 'board' AND json_extract(target, '$.taskId') = ? RETURNING id`,
      )
      .all("prs" in by ? JSON.stringify(by.prs) : null, "notNeeded" in by ? by.notNeeded : null, new Date().toISOString(), taskId) as { id: string }[];
    return rows.map((r) => r.id);
  }

  reopenFindingsOf(ids: readonly string[], taskId: string): string[] {
    return this.moveFindings(ids, `status = 'filed' AND json_extract(target, '$.taskId') = ?`, [taskId], { status: "open", target: null, prs: null });
  }

  private moveFindings(ids: readonly string[], where: string, args: string[], to: { status: AgentFinding["status"]; target: string | null; prs: string | null }): string[] {
    if (!ids.length) return [];
    const rows = this.db
      .prepare(`UPDATE session_findings SET status = ?, target = ?, prs = ?, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND ${where} RETURNING session_id as sessionId`)
      .all(to.status, to.target, to.prs, new Date().toISOString(), JSON.stringify(ids), ...args) as { sessionId: string }[];
    return [...new Set(rows.map((r) => r.sessionId))];
  }

  // Queue (or replace) the pending cloud status for a task. Resetting `attempts` is
  // deliberate: a NEW status is a new delivery, so it must not inherit the previous
  // status's backoff and wait a minute before its first try.
  enqueueTaskStatus(taskId: string, status: SessionStatus, updatedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO status_outbox (task_id, status, updated_at, attempts, last_error) VALUES (?,?,?,0,NULL)
         ON CONFLICT(task_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, attempts = 0, last_error = NULL`,
      )
      .run(taskId, status, updatedAt);
  }

  listOutbox(): OutboxRow[] {
    const rows = this.db
      .prepare(
        `SELECT task_id as taskId, status, updated_at as updatedAt, attempts, last_error as lastError FROM status_outbox ORDER BY updated_at`,
      )
      .all() as (Omit<OutboxRow, "lastError"> & { lastError: string | null })[];
    return rows.map((r) => ({ ...r, lastError: r.lastError ?? undefined }));
  }

  // Retire ONE version of a task's queued status: the row the caller has just delivered,
  // identified by its `status`/`updated_at`. A push is awaited, and a `session_update`
  // landing during that await UPSERTs a newer status onto the same `task_id`; a delete by
  // id alone would drop that newer status unpushed — and the pusher's edge filter, which
  // already recorded it as sent, would never enqueue it again. Scoped this way, the
  // superseded row simply survives and the next pass ships it.
  dropOutbox(taskId: string, status: SessionStatus, updatedAt: string): void {
    this.db
      .prepare(`DELETE FROM status_outbox WHERE task_id = ? AND status = ? AND updated_at = ?`)
      .run(taskId, status, updatedAt);
  }

  // Charge a failed delivery to the exact version that failed, for the mirror of the reason
  // `dropOutbox` is scoped: a newer status may have UPSERTed onto this `task_id` mid-push,
  // and `enqueueTaskStatus` deliberately reset its `attempts` to 0. Bumping by id alone
  // would hand that fresh status a backoff it never earned, delaying a status the user is
  // waiting on. Scoped this way, a superseded row keeps its own counter.
  bumpOutboxAttempt(taskId: string, status: SessionStatus, updatedAt: string, error: string): void {
    this.db
      .prepare(
        `UPDATE status_outbox SET attempts = attempts + 1, last_error = ? WHERE task_id = ? AND status = ? AND updated_at = ?`,
      )
      .run(error, taskId, status, updatedAt);
  }

  // Queue a card report write, folded into whatever is still pending for that card
  // (combineReportWrites: the same session's reads and skills accumulate, another session's
  // newer write replaces the row). A fresh `queued_at` and zeroed `attempts`: the merged row
  // is a new delivery, for the same reason enqueueTaskStatus resets its counter. The version
  // must also strictly grow, or two enqueues in one millisecond would share it and a drop of
  // the first would retire the second unsent.
  enqueueTaskReport(taskId: string, write: TaskReportsWrite): void {
    const prev = this.db.prepare(`SELECT write, queued_at as queuedAt FROM report_outbox WHERE task_id = ?`).get(taskId) as
      | { write: string; queuedAt: string }
      | undefined;
    const older = prev ? parseReportWrite(prev.write) : undefined;
    const merged = older ? combineReportWrites(older, write) : write;
    let queuedAt = new Date().toISOString();
    if (prev && queuedAt <= prev.queuedAt) queuedAt = new Date(Date.parse(prev.queuedAt) + 1).toISOString();
    this.db
      .prepare(
        `INSERT INTO report_outbox (task_id, write, queued_at, attempts, last_error) VALUES (?,?,?,0,NULL)
         ON CONFLICT(task_id) DO UPDATE SET write = excluded.write, queued_at = excluded.queued_at, attempts = 0, last_error = NULL`,
      )
      .run(taskId, JSON.stringify(merged), queuedAt);
    this.reportQueued.next();
  }

  // Oldest first, like listOutbox. A row whose JSON no longer parses can never be delivered,
  // and kept it would hold the retry timer at its backoff forever — so it is dropped here.
  listReportOutbox(): ReportOutboxRow[] {
    const rows = this.db
      .prepare(
        `SELECT task_id as taskId, write, queued_at as queuedAt, attempts, last_error as lastError FROM report_outbox ORDER BY queued_at`,
      )
      .all() as { taskId: string; write: string; queuedAt: string; attempts: number; lastError: string | null }[];
    const out: ReportOutboxRow[] = [];
    for (const r of rows) {
      const write = parseReportWrite(r.write);
      if (!write) {
        this.dropReportOutbox(r.taskId, r.queuedAt);
        continue;
      }
      out.push({ taskId: r.taskId, write, queuedAt: r.queuedAt, attempts: r.attempts, lastError: r.lastError ?? undefined });
    }
    return out;
  }

  // Retire the version just delivered — scoped like dropOutbox, so a write enqueued (and
  // coalesced onto this card's row) while the delivery was in flight survives for the next pass.
  dropReportOutbox(taskId: string, queuedAt: string): void {
    this.db.prepare(`DELETE FROM report_outbox WHERE task_id = ? AND queued_at = ?`).run(taskId, queuedAt);
  }

  // Charge a failure to the version that failed, as bumpOutboxAttempt does.
  bumpReportOutboxAttempt(taskId: string, queuedAt: string, error: string): void {
    this.db
      .prepare(`UPDATE report_outbox SET attempts = attempts + 1, last_error = ? WHERE task_id = ? AND queued_at = ?`)
      .run(error, taskId, queuedAt);
  }

  getAuthSession(): AuthSessionRow | undefined {
    const row = this.db
      .prepare(
        `SELECT user_id as userId, access_token as accessToken, expires_at as expiresAt, github_username as githubUsername, agent_language as agentLanguage, skill_improvement_level as skillImprovementLevel FROM auth_session WHERE id = 1`,
      )
      .get() as (Omit<AuthSessionRow, "skillImprovementLevel"> & { agentLanguage: string | null; skillImprovementLevel: string | null }) | undefined;
    if (!row) return undefined;
    const { skillImprovementLevel, ...rest } = row;
    return {
      ...rest,
      ...(isSkillImprovementLevel(skillImprovementLevel) ? { skillImprovementLevel } : {}),
      expiresAt: row.expiresAt ?? undefined,
      githubUsername: row.githubUsername ?? undefined,
      agentLanguage: isAgentLanguage(row.agentLanguage) ? row.agentLanguage : undefined,
    };
  }

  setAuthSession(row: AuthSessionRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO auth_session (id, user_id, access_token, expires_at, github_username, agent_language, skill_improvement_level) VALUES (1,?,?,?,?,?,?)`,
      )
      .run(row.userId, row.accessToken, row.expiresAt ?? null, row.githubUsername ?? null, row.agentLanguage ?? null, row.skillImprovementLevel ?? null);
  }

  /** The operator's skill improvement level as the gates read it: unknown counts as the cloud default. */
  skillImprovementLevel(): SkillImprovementLevel {
    return this.getAuthSession()?.skillImprovementLevel ?? DEFAULT_SKILL_IMPROVEMENT_LEVEL;
  }

  clearAuthSession(): void {
    this.db.prepare(`DELETE FROM auth_session WHERE id = 1`).run();
  }

  getMachineResources(): MachineResourcesRow | undefined {
    const row = this.db.prepare(`SELECT fingerprint, decision, overrides FROM machine_resources WHERE id = 1`).get() as
      | { fingerprint: string; decision: string | null; overrides: string }
      | undefined;
    if (!row) return undefined;
    return {
      fingerprint: row.fingerprint,
      decision: row.decision === "applied" || row.decision === "declined" ? row.decision : null,
      overrides: row.overrides,
    };
  }

  setMachineResources(row: MachineResourcesRow): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO machine_resources (id, fingerprint, decision, overrides) VALUES (1,?,?,?)`)
      .run(row.fingerprint, row.decision, row.overrides);
  }

  // No row yet reads as the defaults: cap 1, working, no failures.
  getMinionSettings(): MinionSettingsRow {
    const row = this.db.prepare(`SELECT cap, pause, failures FROM minion_settings WHERE id = 1`).get() as
      | { cap: number; pause: string | null; failures: number }
      | undefined;
    const pause = readMinionPause(row?.pause ?? null);
    return { cap: clampMinionCap(row?.cap) ?? MINION_CAP_DEFAULT, ...(pause ? { pause } : {}), failures: row?.failures ?? 0 };
  }

  setMinionSettings(row: MinionSettingsRow): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO minion_settings (id, cap, pause, failures) VALUES (1,?,?,?)`)
      .run(row.cap, row.pause ? JSON.stringify(row.pause) : null, row.failures);
  }

  // No row yet reads as the defaults: claude inline, its history searchable.
  getNativeSettings(): NativeSettings {
    const row = this.db.prepare(`SELECT claude_full_screen FROM native_settings WHERE id = 1`).get() as
      | { claude_full_screen: number }
      | undefined;
    return { claudeFullScreen: row?.claude_full_screen === 1 };
  }

  setNativeSettings(s: NativeSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO native_settings (id, claude_full_screen) VALUES (1,?)`).run(s.claudeFullScreen ? 1 : 0);
  }

  // No row yet reads as on: the questionnaire is the default way to ask.
  getQuestionnaireSettings(): QuestionnaireSettings {
    const row = this.db.prepare(`SELECT enabled FROM questionnaire_settings WHERE id = 1`).get() as { enabled: number } | undefined;
    return { enabled: row?.enabled !== 0 };
  }

  setQuestionnaireSettings(s: QuestionnaireSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO questionnaire_settings (id, enabled) VALUES (1,?)`).run(s.enabled ? 1 : 0);
  }

  // No row yet reads as on: a session the plan's limit stopped continues on its own.
  getLimitPauseSettings(): LimitPauseSettings {
    const row = this.db.prepare(`SELECT auto_resume FROM limit_pause_settings WHERE id = 1`).get() as { auto_resume: number } | undefined;
    return { autoResume: row?.auto_resume !== 0 };
  }

  setLimitPauseSettings(s: LimitPauseSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO limit_pause_settings (id, auto_resume) VALUES (1,?)`).run(s.autoResume ? 1 : 0);
  }

  // The language the api words what it creates in; `uk` until the UI has said otherwise.
  getUiLocale(): Locale {
    const row = this.db.prepare(`SELECT locale FROM ui_locale_settings WHERE id = 1`).get() as { locale: string } | undefined;
    return row?.locale === "en" ? "en" : "uk";
  }

  setUiLocale(locale: Locale): void {
    this.db.prepare(`INSERT OR REPLACE INTO ui_locale_settings (id, locale) VALUES (1,?)`).run(locale);
  }

  // No row yet reads as on: a turn the app's restart cut is continued after the start.
  getRestartResumeSettings(): RestartResumeSettings {
    const row = this.db.prepare(`SELECT auto_resume FROM restart_resume_settings WHERE id = 1`).get() as { auto_resume: number } | undefined;
    return { autoResume: row?.auto_resume !== 0 };
  }

  setRestartResumeSettings(s: RestartResumeSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO restart_resume_settings (id, auto_resume) VALUES (1,?)`).run(s.autoResume ? 1 : 0);
  }

  // The projects «Посіпака» is activated for on this machine, in activation order.
  listMinionProjects(): string[] {
    const rows = this.db.prepare(`SELECT project_id FROM minion_projects ORDER BY activated_at, project_id`).all() as { project_id: string }[];
    return rows.map((r) => r.project_id);
  }

  setMinionProject(projectId: string, active: boolean): void {
    if (active) this.db.prepare(`INSERT OR IGNORE INTO minion_projects (project_id, activated_at) VALUES (?,?)`).run(projectId, new Date().toISOString());
    else this.db.prepare(`DELETE FROM minion_projects WHERE project_id = ?`).run(projectId);
  }

  // ── «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md) ─────────────────────────────────

  // No row yet reads as the default: off (decision 6), no port chosen, no keys.
  getRemoteSettings(): RemoteSettingsRow {
    const row = this.db.prepare(`SELECT enabled, https_port, vapid_public, vapid_private FROM remote_settings WHERE id = 1`).get() as
      | { enabled: number; https_port: number | null; vapid_public: string | null; vapid_private: string | null }
      | undefined;
    return {
      enabled: row?.enabled === 1,
      ...(row?.https_port ? { httpsPort: row.https_port } : {}),
      ...(row?.vapid_public && row.vapid_private ? { vapidPublic: row.vapid_public, vapidPrivate: row.vapid_private } : {}),
    };
  }

  setRemoteSettings(row: RemoteSettingsRow): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO remote_settings (id, enabled, https_port, vapid_public, vapid_private) VALUES (1,?,?,?,?)`)
      .run(row.enabled ? 1 : 0, row.httpsPort ?? null, row.vapidPublic ?? null, row.vapidPrivate ?? null);
  }

  // Oldest pairing first: the order the desktop's «Підключені телефони» lists them in.
  listRemoteDevices(): RemoteDeviceRow[] {
    const rows = this.db.prepare(`SELECT ${REMOTE_DEVICE_COLUMNS} FROM remote_devices ORDER BY created_at, id`).all() as RemoteDeviceDbRow[];
    return rows.map(readRemoteDeviceRow);
  }

  addRemoteDevice(name: string, keyHash: string, now: string = new Date().toISOString()): RemoteDeviceRow {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO remote_devices (id, name, key_hash, created_at, last_seen_at, push_subscription) VALUES (?,?,?,?,?,NULL)`)
      .run(id, name, keyHash, now, now);
    return { id, name, keyHash, createdAt: now, lastSeenAt: now };
  }

  findRemoteDeviceByHash(keyHash: string): RemoteDeviceRow | undefined {
    const row = this.db.prepare(`SELECT ${REMOTE_DEVICE_COLUMNS} FROM remote_devices WHERE key_hash = ?`).get(keyHash) as RemoteDeviceDbRow | undefined;
    return row ? readRemoteDeviceRow(row) : undefined;
  }

  touchRemoteDevice(id: string, at: string): void {
    this.db.prepare(`UPDATE remote_devices SET last_seen_at = ? WHERE id = ?`).run(at, id);
  }

  // `undefined` clears it: the phone unsubscribed, or the push service answered 404/410.
  setRemoteDevicePush(id: string, push: RemotePushSubscription | undefined): void {
    this.db.prepare(`UPDATE remote_devices SET push_subscription = ? WHERE id = ?`).run(push ? JSON.stringify(push) : null, id);
  }

  // Whether a row was there to remove.
  removeRemoteDevice(id: string): boolean {
    return this.db.prepare(`DELETE FROM remote_devices WHERE id = ?`).run(id).changes > 0;
  }

  // The sweep of decision 5: every device last seen before `before` goes. Returns their ids, so
  // the caller can close what those devices still hold open.
  pruneRemoteDevices(before: string): string[] {
    const rows = this.db.prepare(`SELECT id FROM remote_devices WHERE last_seen_at < ?`).all(before) as { id: string }[];
    if (rows.length) this.db.prepare(`DELETE FROM remote_devices WHERE last_seen_at < ?`).run(before);
    return rows.map((r) => r.id);
  }

  // ── «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md) ──────────────────────

  // No row reads as the defaults (decision 3: checked unless this machine switched it off).
  getReviewCheckSettings(projectId: string): ReviewCheckSettings {
    const row = this.db.prepare(`SELECT enabled FROM review_check_projects WHERE project_id = ?`).get(projectId) as { enabled: number } | undefined;
    return row ? { enabled: row.enabled !== 0 } : { ...REVIEW_CHECK_DEFAULTS };
  }

  setReviewCheckSettings(projectId: string, s: ReviewCheckSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO review_check_projects (project_id, enabled) VALUES (?,?)`).run(projectId, s.enabled ? 1 : 0);
  }

  /** Write a check whole: its insert, and every later move of it. */
  saveCheck(c: ReviewCheck): void {
    const projectId = (this.db.prepare(`SELECT project_id FROM sessions WHERE id = ?`).get(c.sessionId) as { project_id: string } | undefined)?.project_id;
    // The checked session is gone: nothing reads the row by it any more.
    if (!projectId) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_checks (id, session_id, project_id, run_trigger, state, started_at, ended_at, reviewer_session_id, verdict, findings, not_checked, reason, detail, fingerprint) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        c.id,
        c.sessionId,
        projectId,
        c.trigger,
        c.state,
        c.startedAt,
        c.endedAt ?? null,
        c.reviewerSessionId ?? null,
        c.verdict ?? null,
        JSON.stringify(c.findings),
        c.notChecked ?? null,
        c.reason ?? null,
        c.detail ?? null,
        c.fingerprint ?? null,
      );
  }

  /** The latest check of every session that has one, by session id — what `Session.check` carries. */
  latestChecks(): Map<string, ReviewCheck> {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.session_id, c.run_trigger, c.state, c.started_at, c.ended_at, c.reviewer_session_id, c.verdict, c.findings, c.not_checked, c.reason, c.detail, c.fingerprint
         FROM session_checks c JOIN sessions s ON s.id = c.session_id
         WHERE c.started_at = (SELECT MAX(started_at) FROM session_checks WHERE session_id = c.session_id)`,
      )
      .all() as CheckDbRow[];
    const out = new Map<string, ReviewCheck>();
    for (const r of rows) {
      if (!isReviewCheckState(r.state) || !isReviewCheckTrigger(r.run_trigger)) continue;
      out.set(r.session_id, {
        id: r.id,
        sessionId: r.session_id,
        trigger: r.run_trigger,
        state: r.state,
        startedAt: r.started_at,
        ...(r.ended_at ? { endedAt: r.ended_at } : {}),
        ...(r.reviewer_session_id ? { reviewerSessionId: r.reviewer_session_id } : {}),
        ...(r.verdict === "approve" || r.verdict === "needs_changes" ? { verdict: r.verdict } : {}),
        findings: readReviewFindings(parseJson(r.findings)),
        ...(r.not_checked ? { notChecked: r.not_checked } : {}),
        ...(isReviewCheckReason(r.reason) ? { reason: r.reason } : {}),
        ...(r.detail ? { detail: r.detail } : {}),
        ...(r.fingerprint ? { fingerprint: r.fingerprint } : {}),
      });
    }
    return out;
  }

  // ── «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md) ─────────────────────────────

  // No row reads as the defaults.
  getPrLoopSettings(projectId: string): PrLoopSettings {
    const row = this.db.prepare(`SELECT mode, max_rounds, auto_close FROM pr_loop_projects WHERE project_id = ?`).get(projectId) as
      | { mode: string; max_rounds: number; auto_close: string | null }
      | undefined;
    return (row && normalizePrLoopSettings({ mode: row.mode, maxRounds: row.max_rounds, autoClose: row.auto_close ?? undefined })) || { ...PR_LOOP_DEFAULTS };
  }

  setPrLoopSettings(projectId: string, s: PrLoopSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO pr_loop_projects (project_id, mode, max_rounds, auto_close) VALUES (?,?,?,?)`).run(projectId, s.mode, s.maxRounds, s.autoClose);
  }

  getPrLoop(sessionId: string): PrLoopRow | undefined {
    const r = this.db
      .prepare(`SELECT pr_number, head_sha, ci_reported_sha, round, last_sent_at, baselined, pr_state FROM pr_loop WHERE session_id = ?`)
      .get(sessionId) as
      | { pr_number: number | null; head_sha: string | null; ci_reported_sha: string | null; round: number; last_sent_at: string | null; baselined: number; pr_state: NonNullable<PrLoopRow["prState"]> | null }
      | undefined;
    if (!r) return undefined;
    return {
      sessionId,
      ...(r.pr_number !== null ? { prNumber: r.pr_number } : {}),
      ...(r.head_sha ? { headSha: r.head_sha } : {}),
      ...(r.ci_reported_sha ? { ciReportedSha: r.ci_reported_sha } : {}),
      round: r.round,
      ...(r.last_sent_at ? { lastSentAt: r.last_sent_at } : {}),
      baselined: r.baselined === 1,
      ...(r.pr_state ? { prState: r.pr_state } : {}),
    };
  }

  // Writes the whole row; fields left out are stored empty.
  setPrLoop(row: PrLoopRow): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO pr_loop (session_id, pr_number, head_sha, ci_reported_sha, round, last_sent_at, baselined, pr_state) VALUES (?,?,?,?,?,?,?,?)`)
      .run(row.sessionId, row.prNumber ?? null, row.headSha ?? null, row.ciReportedSha ?? null, row.round, row.lastSentAt ?? null, row.baselined ? 1 : 0, row.prState ?? null);
  }

  // A finished session's pull requests are no news any more, its linked repositories' included:
  // reopened after the merge, the session is not closed again.
  forgetPrStates(sessionId: string): void {
    this.stmt(`UPDATE pr_loop SET pr_state = NULL WHERE session_id = ? OR substr(session_id, 1, ?) = ?`).run(sessionId, sessionId.length + 1, `${sessionId}#`);
  }

  // The round counter back to 0 (an operator message, a manual pass, «Продовжити петлю»); a
  // session without a row has nothing to reset.
  resetPrLoopRound(sessionId: string): void {
    this.db.prepare(`UPDATE pr_loop SET round = 0 WHERE session_id = ?`).run(sessionId);
  }

  listPrLoopSeen(sessionId: string): Set<string> {
    const rows = this.db.prepare(`SELECT comment_key FROM pr_loop_seen WHERE session_id = ?`).all(sessionId) as { comment_key: string }[];
    return new Set(rows.map((r) => r.comment_key));
  }

  addPrLoopSeen(sessionId: string, keys: Iterable<string>): void {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO pr_loop_seen (session_id, comment_key) VALUES (?,?)`);
    this.db.transaction(() => {
      for (const k of keys) insert.run(sessionId, k);
    })();
  }

  // Forget a session's loop: its row and its seen comments (a new PR number starts over).
  deletePrLoop(sessionId: string): void {
    this.db.prepare(`DELETE FROM pr_loop WHERE session_id = ?`).run(sessionId);
    this.db.prepare(`DELETE FROM pr_loop_seen WHERE session_id = ?`).run(sessionId);
  }

  // Forget every loop of a session: its own PR's and its linked repositories' (`<id>#…`).
  deleteSessionPrLoops(sessionId: string): void {
    this.deletePrLoop(sessionId);
    for (const table of ["pr_loop", "pr_loop_seen"])
      this.db.prepare(`DELETE FROM ${table} WHERE substr(session_id, 1, ?) = ?`).run(sessionId.length + 1, `${sessionId}#`);
  }

  // ── The mobile device preview (local only, decisions 4 and 6) ────────────────

  // An unknown project or a row without a choice reads as {} (the defaults).
  getDeviceChoice(projectId: string): DeviceChoice {
    const row = this.db.prepare(`SELECT device_choice FROM projects WHERE id = ?`).get(projectId) as { device_choice: string | null } | undefined;
    return readDeviceChoice(row?.device_choice ?? null);
  }

  setDeviceChoice(projectId: string, choice: DeviceChoice): void {
    this.db.prepare(`UPDATE projects SET device_choice = ? WHERE id = ?`).run(JSON.stringify(choice), projectId);
  }

  // A testing copy (docs/specs/2026-12-02-testing-scenarios.md) owns a preview and so a device
  // clone like a session: its id reads and writes the copy's own column.
  getSessionDevice(sessionId: string): SessionDevice | null {
    const row =
      (this.db.prepare(`SELECT device FROM sessions WHERE id = ?`).get(sessionId) as { device: string | null } | undefined) ??
      (this.db.prepare(`SELECT device FROM testing_copies WHERE id = ?`).get(sessionId) as { device: string | null } | undefined);
    return readSessionDevice(row?.device ?? null);
  }

  // `null` forgets the clone (it was deleted).
  setSessionDevice(sessionId: string, device: SessionDevice | null): void {
    const value = device ? JSON.stringify(device) : null;
    if (!this.db.prepare(`UPDATE sessions SET device = ? WHERE id = ?`).run(value, sessionId).changes)
      this.db.prepare(`UPDATE testing_copies SET device = ? WHERE id = ?`).run(value, sessionId);
  }

  // ── «Тестування» (docs/specs/2026-12-02-testing-scenarios.md) ──────────────────────────────

  listTestingCopies(projectId?: string): TestingCopyRow[] {
    const rows = (
      projectId
        ? this.db.prepare(`SELECT ${TESTING_COPY_COLUMNS} FROM testing_copies WHERE project_id = ? ORDER BY branch`).all(projectId)
        : this.db.prepare(`SELECT ${TESTING_COPY_COLUMNS} FROM testing_copies ORDER BY project_id, branch`).all()
    ) as TestingCopyDbRow[];
    return rows.map(readTestingCopy);
  }

  getTestingCopy(id: string): TestingCopyRow | undefined {
    const row = this.db.prepare(`SELECT ${TESTING_COPY_COLUMNS} FROM testing_copies WHERE id = ?`).get(id) as TestingCopyDbRow | undefined;
    return row ? readTestingCopy(row) : undefined;
  }

  testingCopyFor(projectId: string, branch: string): TestingCopyRow | undefined {
    const row = this.db.prepare(`SELECT ${TESTING_COPY_COLUMNS} FROM testing_copies WHERE project_id = ? AND branch = ?`).get(projectId, branch) as
      | TestingCopyDbRow
      | undefined;
    return row ? readTestingCopy(row) : undefined;
  }

  createTestingCopy(c: Pick<TestingCopyRow, "projectId" | "branch" | "worktreePath">): TestingCopyRow {
    const at = new Date().toISOString();
    const row: TestingCopyRow = { id: randomUUID(), ...c, createdAt: at, lastUsedAt: at };
    this.db
      .prepare(`INSERT INTO testing_copies (${TESTING_COPY_COLUMNS}) VALUES (?,?,?,?,?,?)`)
      .run(row.id, row.projectId, row.branch, row.worktreePath, row.createdAt, row.lastUsedAt);
    return row;
  }

  touchTestingCopy(id: string, at = new Date().toISOString()): void {
    this.db.prepare(`UPDATE testing_copies SET last_used_at = ? WHERE id = ?`).run(at, id);
  }

  removeTestingCopy(id: string): void {
    this.db.prepare(`DELETE FROM testing_copies WHERE id = ?`).run(id);
  }

  listLocalTestRuns(): LocalTestRunRow[] {
    const rows = this.db.prepare(`SELECT run_id, project_id, session_id, status FROM test_runs_local`).all() as {
      run_id: string;
      project_id: string;
      session_id: string | null;
      status: TestRunStatus;
    }[];
    return rows.map((r) => ({ runId: r.run_id, projectId: r.project_id, status: r.status, ...(r.session_id ? { sessionId: r.session_id } : {}) }));
  }

  putLocalTestRun(r: LocalTestRunRow): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO test_runs_local (run_id, project_id, session_id, status) VALUES (?,?,?,?)`)
      .run(r.runId, r.projectId, r.sessionId ?? null, r.status);
  }

  removeLocalTestRun(runId: string): void {
    this.db.prepare(`DELETE FROM test_runs_local WHERE run_id = ?`).run(runId);
  }

  // ── «Тестувальник» settings (docs/specs/2026-11-04-qa-tester-agent.md, decision 4) ──────────

  // No row yet reads as empty settings.
  getTesterSettings(projectId: string): TesterSettings {
    const s = this.db.prepare(`SELECT login_path, notes, model, effort FROM tester_settings WHERE project_id = ?`).get(projectId) as
      | { login_path: string; notes: string; model: string; effort: string }
      | undefined;
    const accounts = this.db
      .prepare(`SELECT id, name, login, password, note FROM tester_accounts WHERE project_id = ? ORDER BY position, rowid`)
      .all(projectId) as TesterSettings["accounts"];
    const effort = s?.effort;
    return { loginPath: s?.login_path ?? "", notes: s?.notes ?? "", accounts, model: s?.model ?? "", effort: isThinkingLevel(effort) ? effort : "" };
  }

  // Replaces the settings and the whole account list in one transaction; accounts keep the
  // given order. Ids must be assigned by the caller.
  setTesterSettings(projectId: string, settings: TesterSettings): void {
    this.db.transaction(() => {
      this.db
        .prepare(`INSERT OR REPLACE INTO tester_settings (project_id, login_path, notes, model, effort) VALUES (?,?,?,?,?)`)
        .run(projectId, settings.loginPath, settings.notes, settings.model, settings.effort);
      this.db.prepare(`DELETE FROM tester_accounts WHERE project_id = ?`).run(projectId);
      const insert = this.db.prepare(`INSERT INTO tester_accounts (id, project_id, name, login, password, note, position) VALUES (?,?,?,?,?,?,?)`);
      settings.accounts.forEach((a, i) => insert.run(a.id, projectId, a.name, a.login, a.password, a.note, i));
    })();
  }

  // ── Scheduled tasks (docs/specs/2026-11-06-scheduled-tasks.md) ──────────────────────────────

  // Every stored task, oldest first. A row whose spec this build cannot read is left out rather
  // than fired on a guess.
  listSchedules(): ScheduleRow[] {
    const rows = this.db.prepare(`SELECT ${SCHEDULE_COLUMNS} FROM schedules ORDER BY created_at, id`).all() as ScheduleDbRow[];
    return rows.map(readScheduleRow).filter((r): r is ScheduleRow => r !== undefined);
  }

  getSchedule(id: string): ScheduleRow | undefined {
    const row = this.db.prepare(`SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE id = ?`).get(id) as ScheduleDbRow | undefined;
    return row ? readScheduleRow(row) : undefined;
  }

  // Insert or replace the whole row: the service always writes a task it has just built.
  putSchedule(t: ScheduleRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO schedules (${SCHEDULE_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        t.id,
        t.name,
        t.kind,
        t.prompt,
        t.projectIds[0] ?? null,
        JSON.stringify(t.projectIds),
        JSON.stringify(t.skills),
        t.model ?? null,
        JSON.stringify(t.schedule),
        t.timeZone,
        t.enabled ? 1 : 0,
        t.armedAt,
        t.createdAt,
        t.updatedAt,
        t.promptChangedAt,
        t.notesClearedAt ?? null,
      );
  }

  // The task goes with its run history (decision 7: «its history goes with it»). Its slips stay:
  // they are notifications already delivered, and each one carries the task's name.
  deleteSchedule(id: string): void {
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM schedule_runs WHERE schedule_id = ?`).run(id);
      this.db.prepare(`DELETE FROM schedules WHERE id = ?`).run(id);
    })();
  }

  // The switch alone, for a «once» that has fired: the rest of the row may have been edited since
  // the caller read it, and a deleted task must stay deleted.
  disableSchedule(id: string, updatedAt: string): void {
    this.db.prepare(`UPDATE schedules SET enabled = 0, updated_at = ? WHERE id = ?`).run(updatedAt, id);
  }

  // The claim: `false` when this (schedule_id, scheduled_for) is already taken — by an earlier
  // tick, or by the same occurrence before a restart.
  claimScheduleRun(run: ScheduleRun): boolean {
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO schedule_runs (${RUN_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        run.id,
        run.scheduleId,
        run.scheduledFor ?? null,
        run.trigger,
        run.status,
        run.reason ?? null,
        run.detail ?? null,
        run.startedAt,
        run.endedAt ?? null,
        run.sessionId ?? null,
        run.summary ?? null,
        run.notes ?? null,
        run.reaction ?? null,
      );
    if (r.changes === 1) this.pruneScheduleRuns(run.scheduleId);
    return r.changes === 1;
  }

  updateScheduleRun(id: string, patch: Partial<Omit<ScheduleRun, "id" | "scheduleId">>): ScheduleRun | undefined {
    const cur = this.getScheduleRun(id);
    if (!cur) return undefined;
    const next: ScheduleRun = { ...cur, ...patch };
    this.db
      .prepare(`UPDATE schedule_runs SET status=?, reason=?, detail=?, ended_at=?, session_id=?, summary=?, notes=?, reaction=? WHERE id=?`)
      .run(next.status, next.reason ?? null, next.detail ?? null, next.endedAt ?? null, next.sessionId ?? null, next.summary ?? null, next.notes ?? null, next.reaction ?? null, id);
    return next;
  }

  getScheduleRun(id: string): ScheduleRun | undefined {
    const row = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM schedule_runs WHERE id = ?`).get(id) as RunDbRow | undefined;
    return row ? readRunRow(row) : undefined;
  }

  // Newest first.
  listScheduleRuns(scheduleId: string): ScheduleRun[] {
    const rows = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC, rowid DESC`).all(scheduleId) as RunDbRow[];
    return rows.map(readRunRow);
  }

  // Each task's latest run, in the order its history lists them, in one read for the whole list.
  lastScheduleRuns(): ScheduleRun[] {
    const rows = this.db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY schedule_id ORDER BY started_at DESC, rowid DESC) AS newest FROM schedule_runs) WHERE newest = 1`,
      )
      .all() as RunDbRow[];
    return rows.map(readRunRow);
  }

  // Every run still in flight, on any task.
  listRunningScheduleRuns(): ScheduleRun[] {
    const rows = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM schedule_runs WHERE status = 'running' ORDER BY started_at`).all() as RunDbRow[];
    return rows.map(readRunRow);
  }

  // What the task's earlier runs reported through `report_finding`, newest first: the findings of
  // every session launched for the task (run memory, decision 3). A deleted session took its own.
  listScheduleFindings(scheduleId: string, limit: number): AgentFinding[] {
    const rows = this.db
      .prepare(
        `SELECT ${FINDING_COLUMNS} FROM session_findings WHERE session_id IN (SELECT id FROM sessions WHERE schedule_id = ?) ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(scheduleId, limit) as FindingRow[];
    return rows.map(toFinding);
  }

  // The latest occurrence already claimed for the task, whatever became of it (decision 8's
  // `lastFor`). ISO instants from toISOString sort as text.
  lastScheduledFor(scheduleId: string): string | undefined {
    const row = this.db.prepare(`SELECT MAX(scheduled_for) AS last FROM schedule_runs WHERE schedule_id = ?`).get(scheduleId) as { last: string | null } | undefined;
    return row?.last ?? undefined;
  }

  // A run without a project that an app restart cut is run again: how many times that happened
  // to this run, counting this one (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 10).
  bumpScheduleRunRestarts(id: string): number {
    this.db.prepare(`UPDATE schedule_runs SET restarts = restarts + 1 WHERE id = ?`).run(id);
    const row = this.db.prepare(`SELECT restarts FROM schedule_runs WHERE id = ?`).get(id) as { restarts: number } | undefined;
    return row?.restarts ?? 0;
  }

  // Retention: the newest SCHEDULE_RUNS_KEEP runs of a task. A run in flight is never dropped,
  // nor the run holding the latest `scheduled_for`: it is the claim lastScheduledFor dedupes
  // against, and manual runs alone can push it out of the newest by start time.
  private pruneScheduleRuns(scheduleId: string): void {
    this.db
      .prepare(
        `DELETE FROM schedule_runs WHERE schedule_id = ? AND status != 'running'
           AND id NOT IN (SELECT id FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?)
           AND (scheduled_for IS NULL OR scheduled_for != (SELECT MAX(scheduled_for) FROM schedule_runs WHERE schedule_id = ?))`,
      )
      .run(scheduleId, scheduleId, SCHEDULE_RUNS_KEEP, scheduleId);
  }

  // A new slip, then retention: the newest SCHEDULE_SLIPS_KEEP.
  putScheduleSlip(s: ScheduleSlip): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO schedule_slips (id, kind, schedule_id, schedule_name, at, scheduled_for, text, body, run_id, session_id, project_id, status, reason, late, seen, snoozed_until) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        s.id,
        s.kind,
        s.scheduleId,
        s.scheduleName,
        s.at,
        s.scheduledFor ?? null,
        s.text,
        s.body ?? null,
        s.runId ?? null,
        s.sessionId ?? null,
        s.projectId ?? null,
        s.status ?? null,
        s.reason ?? null,
        s.late ? 1 : 0,
        s.seen ? 1 : 0,
        s.snoozedUntil ?? null,
      );
    this.db
      .prepare(`DELETE FROM schedule_slips WHERE id NOT IN (SELECT id FROM schedule_slips ORDER BY at DESC, rowid DESC LIMIT ?)`)
      .run(SCHEDULE_SLIPS_KEEP);
  }

  getScheduleSlip(id: string): ScheduleSlip | undefined {
    const row = this.db.prepare(`SELECT ${SLIP_COLUMNS} FROM schedule_slips WHERE id = ?`).get(id) as SlipDbRow | undefined;
    return row ? readSlipRow(row) : undefined;
  }

  // Newest first, snoozed ones included: the service decides what a reader sees.
  listScheduleSlips(): ScheduleSlip[] {
    const rows = this.db.prepare(`SELECT ${SLIP_COLUMNS} FROM schedule_slips ORDER BY at DESC, rowid DESC`).all() as SlipDbRow[];
    return rows.map(readSlipRow);
  }

  // `ids` absent = every slip.
  markScheduleSlipsSeen(ids?: readonly string[]): void {
    if (!ids) {
      this.db.prepare(`UPDATE schedule_slips SET seen = 1`).run();
      return;
    }
    const mark = this.db.prepare(`UPDATE schedule_slips SET seen = 1 WHERE id = ?`);
    this.db.transaction(() => ids.forEach((id) => mark.run(id)))();
  }

  // A snooze hides the slip until `until`; the re-fire clears it with a new `at`, unseen.
  snoozeScheduleSlip(id: string, until: string): boolean {
    return this.db.prepare(`UPDATE schedule_slips SET snoozed_until = ? WHERE id = ?`).run(until, id).changes === 1;
  }

  // «Видалити сповіщення» (docs/specs/2026-11-24-notification-panel-actions.md, decision 6): the
  // slip only; its run keeps its record in the task's history.
  deleteScheduleSlip(id: string): boolean {
    return this.db.prepare(`DELETE FROM schedule_slips WHERE id = ?`).run(id).changes === 1;
  }

  refireScheduleSlip(id: string, at: string): ScheduleSlip | undefined {
    this.db.prepare(`UPDATE schedule_slips SET snoozed_until = NULL, at = ?, seen = 0 WHERE id = ?`).run(at, id);
    return this.getScheduleSlip(id);
  }

  // Snoozed slips whose time has come.
  dueSnoozedScheduleSlips(now: string): ScheduleSlip[] {
    const rows = this.db.prepare(`SELECT ${SLIP_COLUMNS} FROM schedule_slips WHERE snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY snoozed_until`).all(now) as SlipDbRow[];
    return rows.map(readSlipRow);
  }

  // ── «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md) ─────────────────────────

  // Newest first.
  listAdvice(userId: string): Advice[] {
    const rows = this.db.prepare(`SELECT id, kind, code, project_id, params, at, seen FROM advice WHERE user_id = ? ORDER BY at DESC, rowid DESC`).all(userId) as {
      id: string;
      kind: string;
      code: string;
      project_id: string | null;
      params: string;
      at: string;
      seen: number;
    }[];
    return rows.map(
      (r) =>
        ({ id: r.id, kind: r.kind, code: r.code, ...(r.project_id ? { projectId: r.project_id } : {}), params: parseJson(r.params), at: r.at, seen: r.seen === 1 }) as Advice,
    );
  }

  // A new or changed card, then retention: the user's newest ADVICE_KEEP.
  putAdvice(userId: string, a: Advice): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO advice (id, user_id, kind, code, project_id, params, at, seen) VALUES (?,?,?,?,?,?,?,?)`)
      .run(a.id, userId, a.kind, a.code, a.projectId ?? null, JSON.stringify(a.params), a.at, a.seen ? 1 : 0);
    this.db
      .prepare(`DELETE FROM advice WHERE user_id = ? AND id NOT IN (SELECT id FROM advice WHERE user_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)`)
      .run(userId, userId, ADVICE_KEEP);
  }

  deleteAdvice(userId: string, id: string): void {
    this.db.prepare(`DELETE FROM advice WHERE user_id = ? AND id = ?`).run(userId, id);
  }

  markAdviceSeen(userId: string, ids: readonly string[]): void {
    const mark = this.db.prepare(`UPDATE advice SET seen = 1 WHERE user_id = ? AND id = ?`);
    this.db.transaction(() => ids.forEach((id) => mark.run(userId, id)))();
  }

  adviceCheckedAt(userId: string): string | undefined {
    const row = this.db.prepare(`SELECT checked_at FROM advice_state WHERE user_id = ? AND scope = ''`).get(userId) as { checked_at: string | null } | undefined;
    return row?.checked_at ?? undefined;
  }

  setAdviceCheckedAt(userId: string, at: string): void {
    this.db.prepare(`INSERT INTO advice_state (user_id, scope, checked_at) VALUES (?,'',?) ON CONFLICT(user_id, scope) DO UPDATE SET checked_at = excluded.checked_at`).run(userId, at);
  }

  listSetupStates(userId: string): SetupStateRow[] {
    const rows = this.db
      .prepare(`SELECT scope, raised_at, snoozed_until, dismissed, muted_items, setup FROM advice_state WHERE user_id = ? AND scope LIKE '${SETUP_SCOPE}%'`)
      .all(userId) as SetupStateDbRow[];
    return rows.map(readSetupState);
  }

  // No row yet reads as a project nothing was ever said about.
  getSetupState(userId: string, projectId: string): SetupStateRow {
    const row = this.db
      .prepare(`SELECT scope, raised_at, snoozed_until, dismissed, muted_items, setup FROM advice_state WHERE user_id = ? AND scope = ?`)
      .get(userId, SETUP_SCOPE + projectId) as SetupStateDbRow | undefined;
    return row ? readSetupState(row) : { projectId, dismissed: false, mutedItems: [] };
  }

  patchSetupState(userId: string, projectId: string, patch: Partial<Omit<SetupStateRow, "projectId">>): void {
    const next = { ...this.getSetupState(userId, projectId), ...patch };
    this.db
      .prepare(`INSERT OR REPLACE INTO advice_state (user_id, scope, raised_at, snoozed_until, dismissed, muted_items, setup) VALUES (?,?,?,?,?,?,?)`)
      .run(
        userId,
        SETUP_SCOPE + projectId,
        next.raisedAt ?? null,
        next.snoozedUntil ?? null,
        next.dismissed ? 1 : 0,
        JSON.stringify(next.mutedItems),
        next.setup ? JSON.stringify(next.setup) : null,
      );
  }

  getAdviceSettings(userId: string): AdviceSettings {
    const row = this.db.prepare(`SELECT setup, feature FROM advice_settings WHERE user_id = ?`).get(userId) as { setup: number; feature: number } | undefined;
    return { setup: row?.setup !== 0, feature: row?.feature !== 0 };
  }

  setAdviceSettings(userId: string, s: AdviceSettings): void {
    this.db.prepare(`INSERT OR REPLACE INTO advice_settings (user_id, setup, feature) VALUES (?,?,?)`).run(userId, s.setup ? 1 : 0, s.feature ? 1 : 0);
  }

  // What was said about each feature tip and answered to it; a tip never raised is absent.
  featureTipStates(userId: string): Partial<Record<FeatureTipCode, FeatureTipState>> {
    const rows = this.db
      .prepare(`SELECT scope, raised_at, snoozed_until, dismissed FROM advice_state WHERE user_id = ? AND scope LIKE '${TIP_SCOPE}%'`)
      .all(userId) as Pick<SetupStateDbRow, "scope" | "raised_at" | "snoozed_until" | "dismissed">[];
    return Object.fromEntries(
      rows.map((r) => [
        r.scope.slice(TIP_SCOPE.length),
        { ...(r.raised_at ? { raisedAt: r.raised_at } : {}), ...(r.snoozed_until ? { snoozedUntil: r.snoozed_until } : {}), dismissed: r.dismissed === 1 },
      ]),
    );
  }

  patchFeatureTipState(userId: string, code: FeatureTipCode, patch: FeatureTipState): void {
    const next = { ...this.featureTipStates(userId)[code], ...patch };
    this.db
      .prepare(`INSERT OR REPLACE INTO advice_state (user_id, scope, raised_at, snoozed_until, dismissed) VALUES (?,?,?,?,?)`)
      .run(userId, TIP_SCOPE + code, next.raisedAt ?? null, next.snoozedUntil ?? null, next.dismissed ? 1 : 0);
  }

  // `day`: a UTC day, `2026-12-27`.
  countFeatureUse(userId: string, feature: string, day: string): void {
    this.db
      .prepare(`INSERT INTO feature_use (user_id, feature, day, count) VALUES (?,?,?,1) ON CONFLICT(user_id, feature, day) DO UPDATE SET count = count + 1`)
      .run(userId, feature, day);
  }

  // Every feature the user ever used here, with how often since `day`: 0 means only before it.
  featureUse(userId: string, day: string): Map<string, number> {
    const rows = this.db
      .prepare(`SELECT feature, SUM(CASE WHEN day >= ? THEN count ELSE 0 END) AS n FROM feature_use WHERE user_id = ? GROUP BY feature`)
      .all(day, userId) as { feature: string; n: number }[];
    return new Map(rows.map((r) => [r.feature, r.n]));
  }

  pruneFeatureUse(before: string): void {
    this.db.prepare(`DELETE FROM feature_use WHERE day < ?`).run(before);
  }

  // Per project: how many times since `since` an agent waited for the operator longer than `ms`. A
  // wait still open lasts until `now`.
  longWaits(since: string, now: string, ms: number): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT project_id, COUNT(*) AS n FROM activity_spans WHERE kind = 'waiting' AND started_at >= ? AND strftime('%s', COALESCE(ended_at, ?)) - strftime('%s', started_at) > ? GROUP BY project_id`,
      )
      .all(since, now, ms / 1000) as { project_id: string; n: number }[];
    return new Map(rows.map((r) => [r.project_id, r.n]));
  }

  // Per project: the findings waiting for a decision, as the inbox lists them.
  openFindingsByProject(): Map<string, number> {
    const rows = this.db
      .prepare(`SELECT s.project_id, COUNT(*) AS n FROM session_findings f JOIN sessions s ON s.id = f.session_id WHERE f.status = 'open' GROUP BY s.project_id`)
      .all() as { project_id: string; n: number }[];
    return new Map(rows.map((r) => [r.project_id, r.n]));
  }
}
