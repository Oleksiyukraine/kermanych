// apps/api/src/supervisor/supervisor.service.ts
import { GoneException, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, rm, rmdir, unlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { basename, dirname, extname, join, posix } from "node:path";
import { Observable, Subject } from "rxjs";
import { RegistryService } from "../registry/registry.service";
import { DocOutsideError, orderedPatches, READ_COPY_FOLDER, WorktreeService, type BranchFetch, type ChangedFile, type DocsRoot, type WorkMark } from "../worktree/worktree.service";
import { StartupGcService } from "../gc/startup-gc.service";
import type { SplitDiff } from "../worktree/split-diff";
import { createRuntime, type AgentRuntime, type HostToolContent, type RuntimeLaunchOpts } from "../runtime/agent-runtime";
import { BrowserMcpService } from "../browser/browser-mcp.service";
import { isReviewerSession, type ReviewToolAnswer, type ReviewToolsPort } from "../review/review-tools";
import { browserHost } from "../browser/browser-host";
import { languageAppendFor, resolveLanguage } from "../runtime/resolve-language";
import { TerminalRefusal, TerminalService, type StepEnd } from "../terminal/terminal.service";
import { messagesToTranscript } from "./messages-to-transcript";
import { reduceRpcEvents, toolRowMatches, type SkillLabel, type SkillSource } from "./transcript-reducer";
import { ToolDetailCache } from "./tool-detail-cache";
import { putShots, removeShots, type ShotBytes } from "../shots/shot-store";
import { clockLeft, readRunState, type FrozenClocks, type MinionPhase, type MinionRunState, type ScheduledRunState } from "./run-state";
import { keptRequest, readKeptCall, type KeptCall } from "./kept-call";
import { openFolder, type OpenFolderTarget } from "./open-folder";
import { HandedSkills, SkillsService, libraryDir, type AiScopeSet } from "../skills/skills.service";
import { copyCarryFiles } from "../env/carry-files";
import { UsageService } from "../usage/usage.service";
import {
  PR_CONVENTIONS_FALLBACK,
  COAUTHOR_DIRECTIVE,
  DOC_MAINTAIN_DIRECTIVE,
  withOpeningAddendum,
  docsCompletionPrompt,
  docsFailureSkills,
  docsWritePrompt,
  DOCS_WRITE_FAILURE,
  DOCS_GATE_FAILURES,
  type DocsWriteKind,
  docsGateFailures,
  docsLayoutKind,
  docsPolicy,
  docsPolicyAppend,
  isDocImagePath,
  isDocPath,
  isMarkupPath,
  type DocsGate,
  type DocsGateFailure,
  type DocsGateRepo,
  type DocsPolicy,
  QA_CHECKLIST_DIRECTIVE,
  buildQaChecklist,
  parseTaskActions,
  type TaskAction,
  agentById,
  awaitsOperator,
  baseSyncBlock,
  gitPushBlock,
  openPrBlock,
  prSizeBlock,
  renderInstruction,
  expandHelpers,
  helperNotice,
  parseCommand,
  type ParsedCommand,
  INITIAL_STATUS,
  reduceStatus,
  ACTIVE_STATUSES,
  UNFINISHED_STATUSES,
  delegationContract,
  delegationDocumentsBlock,
  mayDelegate,
  finalReply,
  limitStopOf,
  turnErrorOf,
  TURN_ERROR_UNKNOWN,
  turnFailed,
  silentMs,
  STALL_NOTIFY_MS,
  type UndeliveredMessage,
  type TurnError,
  type LimitStopMessage,
  limitClock,
  LIMIT_AUTO_RESUME_MAX,
  LIMIT_RESUME_GRACE_MS,
  LIMIT_RESUME_FALLBACK_MS,
  LIMIT_RESUME_PROMPT,
  type LimitHold,
  type LimitPause,
  type LimitStop,
  RESTART_RESUME_MAX,
  RESTART_RESUME_PROMPT,
  keptCallPrompt,
  STOPPED_RESUME_PROMPT,
  cutByAppRestart,
  type RestartHold,
  slugify,
  taskNameFromText,
  branchName,
  uniqueSlug,
  worktreeDir,
  isGitBranchName,
  deepAnalysisPrompt,
  DEEP_ANALYSIS_SKILL,
  MARKETER_AGENT_ID,
  MARKETER_SKILLS,
  marketerHoles,
  INVESTIGATOR_AGENT_ID,
  INVESTIGATION_CARD_KIND,
  INVESTIGATION_SKILL,
  INVESTIGATION_FINDING_ASK,
  FINDINGS_TRIAGE_CARD_KIND,
  FINDINGS_TRIAGE_SKILL,
  findingsTriagePrompt,
  isFindingsTriageCard,
  triageOrder,
  FEATURE_PORT_SKILL,
  PORT_GUIDE_AGENT_ID,
  featurePortHoles,
  isFeaturePortCard,
  portGuideFixAsk,
  portGuideOpenCount,
  investigationHoles,
  isInvestigationCard,
  gateRefusals,
  type GateRefusal,
  type CheckoutState,
  type InvestigationServer,
  BRANCH_PREFIXES,
  platformHasDevice,
  platformHasBrowser,
  platformHasPreview,
  KERMANYCH_COAUTHOR,
  SYNERGY_AGENT_ID,
  SYNERGY_IMPLEMENT_AGENT_ID,
  SYNERGY_DEFAULT_MODEL,
  SYNERGY_DEFAULT_EFFORT,
  TESTER_DEFAULT_MODEL,
  TESTER_DEFAULT_EFFORT,
  synergyRequestOf,
  synergyCheckpointMessage,
  synergyRestoreMessage,
  synergySteps,
  synergyChronology,
  synergyBrief,
  synergyHandoffPages,
  type SynergyStepsView,
  type BranchPrefix,
  type StatusState,
  type DelegationDocument,
  type HandedDocument,
  type Project,
  type ImageInput,
  type RpcEvent,
  type RpcExtensionUIResponse,
  type ServerEvent,
  type Session,
  type SessionStatus,
  type TreeEntry,
  type FileContent,
  type SessionDoc,
  type HandoverDoc,
  type BaseDoc,
  taskSourceBlock,
  type ThinkingLevel,
  type ToolLine,
  type TranscriptEntry,
  type NativeHarness,
  type Notice,
  type SubagentInfo,
  type SubagentNode,
  taskReportsWrite,
  type AgentFinding,
  type FindingTarget,
  type MachineAlert,
  MINION_AGENT_ID,
  MINION_OUTCOME_CONTRACT,
  MINION_TIME_CAP_PROMPT,
  MINION_FINDINGS_SKILL,
  minionFindingLine,
  minionBaseCheckLine,
  minionTakeoverAllowed,
  minionTakeoverPrompt,
  minionTakebackAllowed,
  minionTakebackPrompt,
  MINION_TIME_CAP_MS,
  MINION_TURN_CAP_MS,
  MINION_GRACE_MS,
  type MinionReasonCode,
  type MinionResult,
  type MinionVerdictReport,
  awaitsReply,
  type PrMergeKept,
  type PrMergeOutcome,
  type PrCheck,
  type PrCheckState,
  DEFAULT_SKILLS,
  type SkillView,
  voiceMessagePrompt,
  kermanychMessagePrompt,
  TESTER_AGENT_ID,
  testerRefusal,
  PREVIEW_CONFIG_PATH,
  type PreviewConfigStatus,
  qaItemsInScope,
  qaHandoffText,
  qaScreenshotDir,
  testerContract,
  testerItemsBlock,
  testerAccountsBlock,
  testerLoginPathLine,
  sessionAccountsAppend,
  testerNotesBlock,
  type QaChecklist,
  type QaRunScope,
  type TesterRefusal,
  ASK_DECISIONS_TOOL,
  ONE_QUESTION_APPEND,
  QUESTIONNAIRE_METHOD,
  askDecisionsTool,
  AWAIT_REPLY_RESULT,
  AWAIT_REPLY_TOOL,
  awaitReplyTool,
  closingQuestion,
  readAwaitReply,
  decisionAnswersValid,
  decisionMessageResultText,
  readDecisionDraft,
  decisionResultText,
  readDecisionQuestions,
  type DecisionAnswer,
  type DecisionQuestion,
  HAND_TO_OPERATOR_TOOL,
  HUMAN_STEP_METHOD,
  handToOperatorTool,
  humanStepExitCode,
  humanStepMessageResultText,
  humanStepPlace,
  humanStepResultText,
  humanStepTail,
  readHumanStep,
  type HumanStep,
  type HumanStepPlace,
  reposBlock,
  readReposBlock,
  type ReadRepoEntry,
  type TaskSourceEntry,
  repoScopeNote,
  docsWriteRepo,
  sessionFolderOf,
  repoFolderNames,
  repoAddedNotice,
  crossRepoPrBlock,
  crossRepoCommitBlock,
  prRepoKey,
  remoteRepoKey,
  crossRepoPrState,
  type CrossRepoEntry,
  type SessionRepo,
  type RepoChanges,
  type RepoPull,
  SCENARIO_TESTER_AGENT_ID,
  scenarioTesterContract,
  EXPLORATORY_TESTER_AGENT_ID,
  EXPLORATION_DEFAULT_EFFORT,
  explorationFocusBlock,
  explorationFlowsBlock,
  exploratoryTesterContract,
  testDataMark,
  testRunStepsBlock,
  testRunTargetLine,
  type TestRunPlan,
  type TestRunTarget,
  type TestScenario,
  type WorktreeSetupInfo,
  type WorktreeSetupLogs,
  WORKTREE_CONFIG_PATH,
  WORKTREE_SETUP_BRANCH_SLUG,
  WORKTREE_SETUP_CARD_KIND,
  detectSelfInstall,
  type ProjectWorktreeSetup,
  GIT_PROVIDER_DEFAULT_HOST,
  gitProviderOf,
  parsePullUrl,
  parseRemote,
  type GitProvider,
  type PullRef,
  type RepoRef,
  type ToolStat,
  type ApiErrorBody,
  researchSessionName,
  prefixedSessionName,
  explorationTaskName,
  synergySessionName,
} from "@kermanych/core";
import { claimTaskForLaunch, createTask, discardTask, findOpenTaskOfKind, getTask, listProjects, patchQaItems, patchTask, releaseLaunchClaim, setQaChecklistIfEmpty, type CloudProject, type AiTrigger, type Task, type TaskSource } from "@kermanych/cloud";
import {
  REVIEW_TEXT_MAX,
  REVIEW_TURN_CAP_MS,
  applyMinorAnswers,
  applyReviewRecheck,
  changedDiffSections,
  isLeftMinor,
  leftMinorReport,
  reviewCheckActive,
  reviewFirstText,
  reviewHandoffText,
  reviewPrBlock,
  reviewRecheckPrompt,
  reviewSkipsFiles,
  reviewVerdictContract,
  seriousFindings,
  settledCheckState,
  unresolvedFindings,
  validateReviewRecheck,
  type ReviewCheck,
  type ReviewCheckReason,
  type ReviewCheckState,
  type ReviewCheckTrigger,
  type ReviewReport,
} from "@kermanych/core";
import { AuthService } from "../auth/auth.service";
import { ModelsService } from "../models/models.service";
import { NativeSessionService, nativeUnsupported, ompFileMessages, type NativePrHost } from "../native/native-session.service";
import { idleChats, onChatResident } from "../assistant/rpc-chat-pool";
import { CodedError } from "../management/coded-error";
import { sessionFailure } from "../http/session-failure";
import { limit } from "../runtime/limit";
import { removeMcpConfig } from "../native/native-hooks";
import { analyticsServersIn, mcpLaunchEnv } from "../mcp/mcp-files";
import { McpService } from "../mcp/mcp.service";
import { PortGuideService } from "../port-guide/port-guide.service";
import { GitCredentialService } from "../git-account/git-credential.service";
import { todayIso } from "../management/management-prompt";
import { allPrUrls, firstPrUrl } from "./pr-url";
import { launchAppendFor, launchToolsFor, readsCheckoutOnly, readsWorkspace, researchProjects, workspaceCheckouts } from "./chat-tools";
import { MachineResourcesService } from "../machine/machine-resources.service";
import { WatchdogService } from "../machine/watchdog.service";
import { BranchNameService, type BranchContext } from "./branch-name.service";
import { noAskOverlay } from "../minion/ask-overlay";
import { rememberSecrets } from "../secrets/known-secrets";
import { carriedSecrets, screenSecrets, secretsOverlay, writeSessionSecrets, type SecretRepo, type SessionSecret, type SkippedSecret } from "../secrets/session-secrets";
import { EARLIER_FINDINGS_MAX, runMemoryBlock, scheduledRunPrompt } from "../schedules/schedule-prompt";
import { findingBaseCheck } from "../findings/finding-base-check";
import { EnvFileService } from "../env/env-file.service";
import { mapLimit } from "../git/map-limit";
import { createGitHost, hostFailure, type GitHost, type GitHostEtagCache, type HostPull } from "../git-host";
import { ghAuthToken } from "../git-host/pr-tools";
import { originCredentialEnv, scrubToken, type OriginCredential } from "../git/git-credentials";
import { PreviewService } from "../preview/preview.service";
import { PREVIEW_CONFIG_SKILL, previewConfigPrompt } from "../preview/preview-prompt";
import { previewProject } from "../preview/preview-project";
import { WorktreeSetupService } from "../worktree/worktree-setup.service";
import { sessionLayout } from "../worktree/session-folder";
import { previewSetupOf, projectWorktreeConfig, readProjectSetupFiles, readWorktreeConfig } from "../worktree/worktree-config";
import { recordSelfInstall, selfInstallEligible } from "../worktree/self-install";
import {
  SETUP_TAIL_FOR_MODEL,
  SETUP_TAIL_FOR_NOTICE,
  WORKTREE_CONFIG_SKILL,
  projectWorktreeConfigPrompt,
  setupFailurePrompt,
  setupFailureReason,
  worktreeConfigPrompt,
} from "../worktree/worktree-prompt";
import { activeTesterOf } from "../tester/tester-tools";

// Why «Виконати тестування» cannot start (core testerRefusal), in the words the api answers with.
const TESTER_REFUSALS: Record<TesterRefusal, string> = {
  running: "a tester of this session is already running",
  "not-agent": "only agent sessions can be tested",
  finished: "the session is finished — its worktree is gone",
  "no-card": "testing works only for sessions started from a task card",
  busy: "wait for the agent to finish its turn before testing",
  "no-browser": "the session browser is not available: Kermanych is running without its desktop app",
  platform: "this project's platform has neither a browser nor a device to test on",
  "no-preview": `set up the live preview first: ${PREVIEW_CONFIG_PATH} is missing in the session directory`,
};

// A session's omp conversation: the `<stamp>_<id>.jsonl` file, and beside it the folder of the
// same name that holds its subagents' conversations. omp keeps one folder per working
// directory, so the folder goes too once this was its last conversation (a retired worktree's
// folder has nothing else). Best effort: a file already gone is the goal, not an error — and then
// nothing beside it is touched, since a path no omp wrote says nothing about its neighbours.
async function removeOmpSessionFiles(file: string): Promise<void> {
  if (!(await unlink(file).then(() => true, () => false))) return;
  if (file.endsWith(".jsonl")) await rm(file.slice(0, -".jsonl".length), { recursive: true, force: true }).catch(() => {});
  await rmdir(dirname(file)).catch(() => {});
}

// A session as a `session_update` carries it, minus the clocks that tick on their own: the
// silence clock (`lastEventAt`, which `session_heartbeat` carries) and the activity stamp the 2 s
// poll writes beside it. Equal signatures: nothing the operator sees moved but those.
function updateSignature(s: Session): string {
  const { lastEventAt: _event, lastActivityAt: _activity, ...rest } = s;
  return JSON.stringify(rest);
}

type Live = {
  rpc: AgentRuntime;
  // The card the session was born from (the row's `taskId`), read when the Live is wired: the
  // event path needs it for every frame and must not read the row for it. Only
  // promoteChatToAgent changes a row's taskId, and it stops the old child first.
  taskId?: string;
  state: StatusState;
  transcript: TranscriptEntry[];
  live: Partial<Session>;
  textBuf: string;
  thinkBuf: string;
  // Tool start stamps and call args live across events: the wall time and the `$ <command>`
  // header of a call are only reducible once its end frame arrives, several calls later.
  toolStarted: Map<string, number>;
  toolArgs: Map<string, Record<string, unknown>>;
  // The operator asked for a pull request (via «Створити ПР» or the pull-request agent) and
  // this session now owes one. `prOpened` flips once a PR URL surfaces in the session's
  // output; the turn that ends with BOTH set settles at `in_review` instead of the generic
  // `done`. Sticky across turns on purpose — a PR flow interrupted to ask the operator for a
  // token spans several turns, and only the one that actually opens the PR should move the
  // card. Live-only: an api restart mid-flow loses it, the same tradeoff a lost `agent_end`
  // already carries.
  prRequested?: boolean;
  prOpened?: boolean;
  // The task artifacts this session has already attached to its card, by kind. An agent emits
  // each via the shared kermanych-action mechanism (a QA checklist at «Створити ПР»);
  // onRpcEvent captures the FIRST valid block of each kind and applyTaskArtifact writes it.
  // Live-only, so an api restart mid-flow simply re-captures.
  captured?: Set<string>;
  // The operator asked, from a session already «На ревʼю», to land more work onto the open PR
  // (via «Закоміти»). Unlike `prRequested`, there is no URL to wait for — the PR exists — so
  // this flag alone makes the turn that ends while it is armed settle back at `in_review`
  // rather than fall to `done`. Sticky and cleared on that settle, same as the PR flags, so a
  // commit flow interrupted to ask the operator for a token still lands back on review.
  reviewPending?: boolean;
  // «Створити ПР» / «Закоміти» appended the base sync: the first turn that settles on review
  // afterwards checks that the PR head has origin's base (checkTurnEnd). Sticky across turns
  // like `prRequested`, and left armed while the tree is mid-merge.
  baseCheck?: boolean;
  // A cross-repo session's repositories by `origin` (core remoteRepoKey → project id), read when
  // «Створити ПР» / «Закоміти» arms the flags above: the turn's PR URLs are matched to their
  // repository synchronously (docs/specs/2026-12-02-cross-repo-cards.md, decision 8).
  repoKeys?: Map<string, string>;
  // Whether the "which model is this child actually running" question has been settled for
  // this child (refreshState). One lookup per omp process, not one per two-second poll.
  modelResolved?: boolean;
  // The subagent tree this session has spawned, keyed by omp subagent id. Merged from the
  // `get_subagents` registry (status/index/agent/model) and the parent `task` tool's result
  // details (tokens/duration/description). Live-only: a resumed child rebuilds it from frames.
  subagents?: Map<string, SubagentNode>;
  // Signature of the last `subagents_update` fanned out, so a burst of progress frames that
  // moves no field does not refan an identical list to every socket.
  subagentsSig?: string;
  // The child's pid (RuntimeLaunchOpts.onSpawn), for the memory watchdog's process tree.
  pid?: number;
  // A message just went to this idle child and its turn has not reported yet: the child holds
  // an agent slot from the write, not from its first event, or a second waiting session could
  // slip into the same slot in between. Cleared by the first status change (onRpcEvent).
  turnPending?: boolean;
  poll?: NodeJS.Timeout;
  // «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md): the `ask_decisions` host
  // call this child waits on. omp sends the call before the tool's `tool_execution_start`, and the
  // form opens on that start (`started`), so the tool row is in the log above it.
  // `draft`: the answers as the operator left them on screen (saveDecisionDraft).
  questionnaire?: { callId: string; toolCallId: string; questions: DecisionQuestion[]; started: boolean; draft?: DecisionAnswer[] };
  // «Крок для людини» (docs/specs/2026-12-07-human-step.md): the `hand_to_operator` host call this
  // child waits on, shown on its tool's start like the questionnaire. `terminalId`: the pty the
  // operator started its command in; `ran`: that command as run.
  humanStep?: { callId: string; toolCallId: string; step: HumanStep; started: boolean; terminalId?: string; ran?: string };
  // «Чекає відповіді» (docs/specs/2026-12-29-awaiting-reply.md): what the agent said, with
  // `await_reply`, that its turn ends waiting for. Taken by the terminal `agent_end`.
  replyAsk?: string;
  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): the plan's usage limit cut the
  // turn's last assistant message. Read and cleared by the terminal `agent_end`.
  limitStop?: LimitStop;
  // An error of the model's provider ended the turn's last assistant message
  // (docs/specs/2026-12-31-stop-session-on-provider-error.md). Read and cleared like `limitStop`.
  turnError?: TurnError;
  // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md): the
  // row's `turnOpenAt` is written for the turn this child runs. Set by its first frame, cleared
  // by its terminal `agent_end`.
  turnOpen?: boolean;
  // The child was stopped because it sat idle (reapIdleChildren, capResident): its exit is no
  // failure, and an open form or step outlives it (keepOnIdleStop).
  idleStop?: boolean;
  // The operator stopped the child (stopSession). omp closes an aborted tool call on its way down,
  // and that frame puts `live.status` back to `thinking`: the exit is told by this instead.
  operatorStop?: boolean;
  // omp waits before it repeats a failed model request, until then (ms): its silence is on purpose.
  retryAt?: number;
};

// The longest message an operator trigger's pattern is run against. Operator patterns arrive
// from the CLOUD, so a project owner's regex executes synchronously on a MEMBER's api event
// loop — one person's pattern can cost another person's process. Backtracking gets expensive
// with subject length, so the subject is bounded rather than the pattern analysed. 16 KiB is
// ~2500 words: far longer than any message phrased AT Kermanych, which is what a trigger
// matches, and short of the pasted logs and files that make a message big. Same idiom and the
// same reasoning as CONFIG_MAX_BYTES in skills.service.ts.
const MATCH_MAX_CHARS = 1 << 14;

// How many uncommitted paths an in-place refusal names: enough to recognise the work in the
// way, short enough for the launcher's one-line error slot.
const DIRTY_FILES_SHOWN = 5;

// Sessions handoverDocs reads at once. Each spawns up to four git processes at a time (more for
// a multi-repo one), so a few keep the main process's event loop free between spawns while the
// list still arrives in a second or two for hundreds of sessions.
const HANDOVER_SESSIONS_AT_ONCE = 4;

// `fn` called once per key, its promise shared by every later call with the same key.
function oncePerKey<R>(fn: (key: string) => Promise<R>): (key: string) => Promise<R> {
  const known = new Map<string, Promise<R>>();
  return (key) => {
    let p = known.get(key);
    if (!p) known.set(key, (p = fn(key)));
    return p;
  };
}

// The task a research promoted as «Глибокий аналіз» opens with (docs/specs/2026-11-16-research-mode.md,
// decision 7), inside the deep-analysis wrapper: the conversation it continues holds the feature.
const DEEP_ANALYSIS_PROMOTE_ASK =
  "Run a deep analysis of the feature researched in the conversation above. Treat that conversation as context, not as decisions: every decision still goes through the interview.";

// How a message is delivered (deliver / deliverNow). `voice`: said in a voice conversation.
// `notice`: a row the log shows under the message. `kept`: the operator wrote instead of
// answering a form or step the restart cut (docs/specs/2026-12-16-persist-decision-questionnaire.md).
// `dropped`: see ParkedMessage.
// `own`: Kermanych sends it of its own accord, with no operator action behind it (SupervisorService.ownTurns).
type DeliverOpts = { voice?: boolean; notice?: Notice; kept?: KeptCall; dropped?: () => void; own?: boolean };

// A form or step answered after it closed: the agent no longer waits on it.
const questionnaireClosed = () => new CodedError("questionnaire_closed", "Ця анкета вже закрита: агент більше на неї не чекає.");
const questionnaireInvalid = () =>
  new CodedError("questionnaire_invalid", "Анкета заповнена не до кінця: у кожному питанні оберіть варіант або напишіть свій.");
const humanStepClosed = () => new CodedError("human_step_closed", "Цей крок уже закритий: агент більше на нього не чекає, або команда вже запущена.");

// A message parked with its call: what the log shows while it waits. `kermanych`: one of
// Kermanych's own, folded like the row it becomes (docs/specs/2026-12-22-collapse-kermanych-instructions.md).
// `dropped`: the sender keeps the text itself and sends it again after a restart, so the row does
// not hold it; called when the wait ends without the message being sent (a stop, a finish, a delete).
// `launch`: the opening prompt of an agent that has not started yet.
type ParkedMessage = { text: string; images?: ImageInput[]; kermanych?: boolean; dropped?: () => void; launch?: true };

// A parked call. `run` replays the WHOLE original one — a launch spawns with its fork handle, images
// and opening prompt, «Створити ПР» re-arms its flags after the send — not just the text.
type ParkedJob = { run: () => Promise<unknown>; message?: ParkedMessage };

// What the operator loses if the call fails: a message of theirs, or the prompt an agent starts with.
const carriesOperatorsText = ({ message }: ParkedJob): boolean => !!message && (!!message.launch || !message.kermanych);

// One agent waiting for a slot (docs/specs/2026-10-21-machine-resource-profile.md, decision 5).
type SlotWaiter = {
  // Enqueue time (ms), persisted as `slot_queued_at`: the FIFO order, across restarts too.
  at: number;
  // The parked calls, replayed in order once a slot is granted. Images ride only here (memory):
  // base64 does not belong in the registry, so after a restart the text goes alone.
  jobs: ParkedJob[];
  // What the log shows meanwhile (the messages, «чекає на слот»). Never in a Live's transcript:
  // appendEntry needs a Live, and the real rows are appended when the delivery runs.
  entries: TranscriptEntry[];
  // A scheduled run's launch (docs/specs/2026-11-06-scheduled-tasks.md, «Slots»): it waits behind
  // every operator session, whatever their enqueue times.
  background: boolean;
  // A turn the app's restart cut, waiting to be continued
  // (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 5): it held a slot before the
  // restart, so among the sessions of its kind it goes first. Nothing of it is written to
  // `pending_prompt`: the row's `turnOpenAt` is what the next start reads.
  cut: boolean;
};

// The persisted `pending_prompt` of a wait: the texts it is to send. Undefined for a cut turn with
// no message; an image-only message leaves an empty one, which still says that the session waits.
function waitingText({ jobs, cut }: Pick<SlotWaiter, "jobs" | "cut">): string | undefined {
  const texts = jobs.flatMap(({ message }) => (message && !message.dropped && message.text.trim() ? [message.text] : []));
  return !cut || texts.length ? texts.join("\n\n") : undefined;
}

// «Перевірка перед ПР» in flight (docs/specs/2026-12-22-agent-team-workflow.md), by the checked
// session. Memory only (decision 20): the check's row is saved on every move, but the pipeline
// itself — which turn it waits for, what follows it — does not survive a restart.
type CheckRun = {
  check: ReviewCheck;
  // What its end leads to: the PR turn («Створити ПР»), the minion run's next step, or nothing
  // (the operator's own ⚖, a trigger).
  then: "pr" | "minion" | "none";
  // The diff the reviewer read: the recheck names the sections that moved since.
  diff: string;
  // The reviewer's turn in flight called its report tool: an end without one is no review.
  reported?: boolean;
  // The cap of the reviewer's turn in flight (REVIEW_TURN_CAP_MS).
  timer?: NodeJS.Timeout;
};

// What a check is run on: the branch's changes, where the reviewer works, and the base it is told.
type CheckInput = { diff: string; fingerprint: string; cwd: string; base: string };

// The repositories of a session as a check reads them: its own and every linked one on disk,
// each with the fork point it is diffed from.
type CheckBases = { own: { dir: string; target: string; from: string }; linked: { project: Project; dir: string; target: string; from: string }[] };

// Whether a branch on its way to a pull request is checked: on `input`, or not at all — then with
// the earlier check that already read these changes (`reused`), and the log line that says why.
type CheckDue = { input?: CheckInput; reused?: ReviewCheck; notice?: Notice };

// The line a check's end leaves in the checked session's log.
function checkEndNotice(c: ReviewCheck): Notice {
  switch (c.state) {
    case "passed":
      return { text: "перевірку пройдено: серйозних зауважень не лишилося", code: "check_passed" };
    case "unresolved": {
      const count = unresolvedFindings(c.findings).length;
      return { text: `перевірка лишила незакриті зауваження: ${count}`, code: "check_unresolved", params: { count } };
    }
    case "skipped":
      return { text: "ПР відкривається без перевірки", code: "check_skipped" };
    case "cancelled":
      return { text: "перевірку скасовано", code: "check_cancelled" };
    default: {
      const reason = c.reason ?? "reviewer_error";
      return { text: `перевірка не відбулася (${reason})`, code: "check_failed", params: { reason } };
    }
  }
}

// A «Посіпака» run's place in the protocol of docs/specs/2026-10-23-minion-auto-run.md
// (decisions 9-10). Kept beside the Live map, not on a Live: a run outlives its child (the reaper,
// the time cap's stop, a wake for the operator's answer) and its phase must survive the respawn.
// Its durable half (run-state.ts) is written to the row on every change and rebuilt at start
// (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 9); a row without one — a run of
// an older build — starts over at `work`, attended, with no clock.
type MinionRun = {
  // `work`: the card's own work, ended by a verdict. `review`: «Перевірка перед ПР» after `ready`
  // — the reviewer's turns, and the run's own turn on its findings. `docs`: the one «Доповнити
  // документацію» turn. `pr`: the «Створити ПР» turn. `idle`: the run waits on a person (its own
  // needs_decision, a failure, a stop) until the operator writes to it.
  phase: MinionPhase;
  // The last verdict report_outcome recorded; the turn's end consumes it.
  verdict?: MinionVerdictReport;
  // The operator wrote to the run: no time caps from then on, and a turn they started that ends
  // without a verdict is an ordinary turn, not a failed run.
  attended?: boolean;
  // The docs turn went out: a gate still failing afterwards hands the run to a person.
  docsSent?: boolean;
  // The run's branch went through «Перевірка перед ПР» — checked, or found to need none — and
  // `checkId` is the check whose result its pull request carries.
  reviewed?: boolean;
  checkId?: string;
  // The time cap of the work was reached with no verdict: the run counts as failed, whatever verdict
  // follows. A cap after the verdict leaves no mark here: its grace clock says it (onMinionTurnEnd).
  capped?: boolean;
  // Between a turn's end and the send of the docs or PR turn it leads to: still running.
  advancing?: boolean;
  // The launch has not returned yet: a child that dies now is the launch's failure, which
  // launchTask undoes and MinionService counts — not a run to fail a second time.
  starting?: boolean;
  // The operator handed the session over with `/minion` (docs/specs/2026-11-09-minion-takeover.md):
  // the poll did not start this run, so its result counts toward neither the failures nor the pause.
  takeover?: boolean;
  capTimer?: NodeJS.Timeout;
  graceTimer?: NodeJS.Timeout;
  // When each timer fires (ms), and — while the plan's usage limit pauses the run — what was left
  // of them (docs/specs/2026-12-03-usage-limit-pause.md, decision 10).
  capDeadline?: number;
  graceDeadline?: number;
  frozen?: FrozenClocks;
  // What the row's `run_state` holds, so a change that moved nothing durable writes nothing.
  saved?: string;
};

// What a run stopped at its time cap was doing, as its result names it.
const TIME_CAP_CODES: Record<Exclude<MinionPhase, "idle">, MinionReasonCode> = {
  work: "time_cap",
  review: "review_time_cap",
  docs: "docs_time_cap",
  pr: "pr_time_cap",
};

// A minion run's result as MinionService counts it toward the pause (decision 9).
export type MinionRunResult = {
  sessionId: string;
  // The card's title, for the pause's detail.
  title: string;
  result: MinionResult;
  // `success` resets the consecutive failures, `failure` adds one, `neutral` (an operator's
  // stop, delete or finish) neither.
  effect: "success" | "failure" | "neutral";
  // The child died signed out of its provider: the minion pauses at once.
  signedOut?: boolean;
};

// A scheduled run in a project (docs/specs/2026-11-06-scheduled-tasks.md), kept like MinionRun
// beside the Live map. Its time cap is written to the row and the run rebuilt at start while
// ScheduleService still holds it `running` (docs/specs/2026-12-05-resume-agents-after-restart.md,
// decision 10).
type ScheduledRun = {
  scheduleId: string;
  // The launch has not returned yet: a child that dies now is the launch's failure, which
  // ScheduleService records from the launch's own throw.
  starting?: boolean;
  capTimer?: NodeJS.Timeout;
  // When the cap fires (ms), and what was left of it while the plan's usage limit pauses the run.
  capDeadline?: number;
  capLeft?: number;
  // What the row's `run_state` holds (see MinionRun.saved).
  saved?: string;
};

// How a scheduled run ended, told once on scheduleRunEnd$. `done`: its first turn settled, and
// `answer` is the last assistant text of that turn. `failed`: the child died, the launch failed
// after waiting for a slot, or the operator stopped, finished or deleted the session (`detail`
// says which; `byOperator` then, and the session is left as the operator made it). `timeout`:
// «Посіпака»'s time cap ran out.
export type ScheduleRunEnd = {
  sessionId: string;
  scheduleId: string;
  outcome: "done" | "failed" | "timeout";
  answer?: string;
  detail?: string;
  byOperator?: boolean;
};

// A scheduled run's turn paused on the plan's usage limit (docs/specs/2026-12-03-usage-limit-pause.md,
// decision 9), told on scheduleRunPause$ once its reset time is known. `auto`: Kermanych continues
// it at `resumeAt`; false when nothing will.
export type ScheduleRunPause = { sessionId: string; scheduleId: string; resumeAt: string; auto: boolean };

// Where a session's pull request lives (prSource, docs/specs/2026-12-07-git-providers.md): the
// project's provider (set on it, else said by `origin`, else by the stored PR URL), the bound repo's
// `GIT_TOKEN` ("" without one), the stored PR, the repository `origin` names (else the stored PR's),
// and the host to ask. No `provider`: nothing says which host it is, so nothing can be asked.
export type PrSource = { provider?: GitProvider; token: string; stored: PullRef | null; remote: RepoRef | null; host?: GitHost };

// What PATCH /api/projects/:id may change. The table names every key for updateProject's filter;
// its type makes a field added to one and forgotten in the other a compile error.
export type ProjectPatch = { name?: string; color?: string; carryFiles?: string[]; docFolders?: string[]; docsRequired?: boolean; docsPolicy?: DocsPolicy; defaultBranch?: string; defaultModel?: string; defaultEffort?: ThinkingLevel | ""; conventions?: string; gitProvider?: GitProvider | null };
const PROJECT_PATCH_FIELDS: Record<keyof ProjectPatch, true> = {
  name: true,
  color: true,
  carryFiles: true,
  docFolders: true,
  docsRequired: true,
  docsPolicy: true,
  defaultBranch: true,
  defaultModel: true,
  defaultEffort: true,
  conventions: true,
  gitProvider: true,
};

// One repository a session's pull request lives in (prRepos): its own, or another one of a
// multi-repo session (docs/specs/2026-12-05-multi-repo-tasks.md). `repoPath` is the bound checkout
// (its origin and `GIT_TOKEN`), `dir` the session's worktree in it, `base` its PR's base ("" unknown).
// `linked` is only how the loop keys it: the session's own repository under the session id, any
// other under `<session id>#<project id>`. `apart`: the agent does not start in `dir` (a
// multi-repo session starts in its session folder), so a prompt about this repository names it.
export type SessionPrRepo = { projectId: string; name: string; repoPath: string; dir: string; base: string; prUrl?: string; linked: boolean; apart: boolean };

// One repository of a multi-repo session as the prompts name it (core CrossRepoEntry), with the
// project it is a checkout of: its documentation policy, its platform, its settings.
type RepoEntry = CrossRepoEntry & { project: Project };

// The transcript badge for a library skill: where the text the agent read comes from. A
// library row names its owner scope, and one that replaces a Kermanych default says so too —
// that is the row to delete to get the default back, and without the scope the operator has
// to go looking for it in the cloud tables. An i18n key (`chat.toolStat.skill.*`) the UI words.
const SKILL_SOURCE_STAT: Record<SkillView["source"], string> = {
  default: "library",
  user: "user",
  project: "project",
  workspace: "workspace",
};

function skillStat(v: Pick<SkillView, "name" | "source">): ToolStat {
  const stat = SKILL_SOURCE_STAT[v.source];
  if (v.source === "default" || !DEFAULT_SKILLS.some((d) => d.name === v.name)) return { key: `chat.toolStat.skill.${stat}` };
  return { key: `chat.toolStat.skill.${stat}Override` };
}

// Why a merged-PR check's answer does not let a session be closed unattended: another repository's
// PR is not merged, or the worktrees hold work the merged ones do not. Undefined also for a host
// that did not answer: closeMerged refuses that itself.
function notInMerged(pr: PrCheck): PrMergeKept | undefined {
  if (pr.pulls?.some((p) => p.state === "open" || p.state === "closed" || p.state === "not_found")) return "pulls";
  if (pr.leftover?.dirty) return "uncommitted";
  return pr.leftover?.unpushed ? "unpushed" : undefined;
}

// A path with its symlinks resolved, so a step's directory and the session's roots compare alike
// (`/tmp` is `/private/tmp` on macOS); as given when it does not exist.
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// The start path of «Змінити сторінку» (docs/specs/2026-11-06-synergy.md, decision 5), as the
// preview opens it: a path from the app's root with its query and hash. A full URL is accepted
// (an operator pastes one from the address bar) and keeps only that part, because the preview
// runs on its own port. Garbage is refused rather than opened: whitespace, control characters,
// a protocol-relative `//host`, or another scheme.
export function synergyPagePath(raw: string): string {
  const value = raw.trim();
  let path = value.startsWith("/") ? value : `/${value}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`invalid start page ${JSON.stringify(raw)}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`invalid start page ${JSON.stringify(raw)}: only a path or an http(s) URL`);
    path = `${url.pathname}${url.search}${url.hash}`;
  }
  if (path.startsWith("//") || path.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(path)) throw new Error(`invalid start page ${JSON.stringify(raw)}`);
  return path;
}

@Injectable()
export class SupervisorService implements OnModuleInit, OnModuleDestroy, ReviewToolsPort {
  private map = new Map<string, Live>();
  private resuming = new Map<string, Promise<Live>>();
  // One cache for every session, live or dormant: GET /sessions/:id/tools/:callId must
  // still serve a session whose omp child has already been torn down.
  private toolDetails = new ToolDetailCache();
  // name -> the badge a skill row shows. Written at launch from the materialised view,
  // read by the transcript reducers; dropped with the session.
  private skillLabels = new Map<string, Map<string, SkillLabel>>();
  // Coalesce subagent registry refreshes: at most one `getSubagents` round-trip in flight per
  // session with a single trailing refresh, so a burst of progress frames costs one snapshot.
  private subagentRefreshing = new Set<string>();
  private subagentPending = new Set<string>();
  private lastStamp = 0;
  private events = new Subject<ServerEvent>();
  events$: Observable<ServerEvent> = this.events.asObservable();
  // The session each id's last `session_update` carried (emitUpdate): the 2 s poll sends a full
  // update only when something besides the silence clock moved since (refreshState). Forgotten
  // with the session.
  private lastUpdate = new Map<string, Session>();
  // Agent slots (docs/specs/2026-10-21-machine-resource-profile.md, decisions 4-5). `waiting`:
  // the sessions parked for a slot. `slotHolds`: the sessions whose start is in flight — a
  // granted slot is held from the gate to the moment the child's own status says it runs, so
  // the await in between cannot hand the same slot out twice. A count, because a replayed call
  // passes the gate again inside the hold that started it.
  private waiting = new Map<string, SlotWaiter>();
  private slotHolds = new Map<string, number>();
  // The failed calls behind each row's `undelivered`, as they were parked — images and all — so
  // sending again repeats them whole. Memory only: after a restart the row's text is what is left.
  private undelivered = new Map<string, ParkedJob[]>();
  // The sessions whose undelivered message is on its way again (resendUndelivered).
  private resending = new Set<string>();
  // Why a session whose waiting call failed rests at `error`, for a row with no Live to say it (merge).
  private startErrors = new Map<string, string>();
  // The pid each session is tracked under by the memory watchdog.
  private tracked = new Map<string, number>();
  // The pid of each native harness whose spawn was seen but which has not reported since.
  private nativeSpawned = new Map<string, number>();
  // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md). `checks`: each session's
  // latest check, as its row carries it (merge). `checkRuns`: the ones in flight, by the checked
  // session. `checkOf`: the checked session of each reviewer child at work.
  private checks = new Map<string, ReviewCheck>();
  private checkRuns = new Map<string, CheckRun>();
  private checkOf = new Map<string, string>();
  // A pull request the agent opens by itself (docs/specs/2026-12-24-self-opened-pr-review.md).
  // `prAsked`: the sessions whose agent called `open_pull_request` on an unchecked branch — the end
  // of the turn goes on as «Створити ПР» (openAskedPr); `docsSent`: its one docs turn went out.
  // `prTurns`: the sessions whose PR turn was sent, so the tool opens, each with its repositories'
  // work at the operator's first message since (undefined: none): an answer to a question of
  // that turn still opens the PR, new work after it goes through the check. Set before the send, unlike
  // the Live's `prRequested`: the turn may call the tool before the send returns. Memory only: after
  // a restart the tool asks for the check again, which an unchanged branch reuses.
  private prAsked = new Map<string, { docsSent?: boolean }>();
  private prTurns = new Map<string, WorkMark[] | undefined>();
  // The machine's `gh` login; a test seam.
  ghToken = ghAuthToken;
  // «Посіпака» runs on this machine, by session id, and the results MinionService counts. The
  // supervisor never knows MinionService (it depends on this service, not the other way round).
  private minionRuns = new Map<string, MinionRun>();
  private minionResults = new Subject<MinionRunResult>();
  readonly minionResult$: Observable<MinionRunResult> = this.minionResults.asObservable();
  // «Синергія» (docs/specs/2026-11-06-synergy.md, decision 4). `synergyAsks`: the operator's
  // requests of the turn now running, by session, for its checkpoint's message (a steer adds a
  // second). `synergyGit`: the tail of each session's checkpoint/restore chain, so two git
  // writes of one worktree never interleave.
  private synergyAsks = new Map<string, { request: string; page?: string }[]>();
  private synergyGit = new Map<string, Promise<unknown>>();
  // The MCP servers a «Розслідування» launch ticked and checked, with their tools, until its
  // opening prompt is built (docs/specs/2026-12-14-investigation-card.md, decision 11). Memory only:
  // a launch replayed after a restart names the repository's servers without their tools.
  private investigationServers = new Map<string, InvestigationServer[]>();
  // Scheduled runs in a project on this machine, by session id (docs/specs/2026-11-06-scheduled-
  // tasks.md): in flight from the launch until their end is told on scheduleRunEnd$, which
  // ScheduleService records. The supervisor never knows ScheduleService either.
  private scheduleRuns = new Map<string, ScheduledRun>();
  private scheduleEnds = new Subject<ScheduleRunEnd>();
  readonly scheduleRunEnd$: Observable<ScheduleRunEnd> = this.scheduleEnds.asObservable();
  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md). `scheduleRunPause$`: a
  // scheduled run paused, for ScheduleService to keep or skip. `limitResuming`: the sessions whose
  // continue is being delivered, so the tick does not send a second. `limitTimer`: the tick.
  private scheduleRunPauses = new Subject<ScheduleRunPause>();
  readonly scheduleRunPause$: Observable<ScheduleRunPause> = this.scheduleRunPauses.asObservable();
  private limitResuming = new Set<string>();
  private limitTimer?: NodeJS.Timeout;
  // The sessions being retired — a scheduled run's retirement, or finishSession's. Their rows stay
  // as they were until the worktree is gone, and nothing may start them meanwhile (refuseRetiring).
  private retiring = new Set<string>();
  // The forms and steps a restart of the app cut, shown again from the row
  // (docs/specs/2026-12-16-persist-decision-questionnaire.md): the session waits on the operator
  // with no call open in any child, and the answer goes to the agent as a message (answerKept).
  // `terminalId` / `ran`: a kept step's command the operator started after the restart.
  // `idle`: kept by the idle stop of the child (keepOnIdleStop), not by a restart.
  private kept = new Map<string, KeptCall & { terminalId?: string; ran?: string; idle?: true }>();
  // «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md, decisions 8 and 10). `loopTurns`:
  // the sessions whose running or last settled turn the loop started — `Session.loopTurn` on the
  // merged row, managed and native alike; live-only. `operatorPrompt$`: the id of every session the
  // operator sent a message, which resets the loop's round counter. The supervisor never knows
  // PrLoopService; it sends through sendLoopFeedback and reads what it needs off public methods.
  private loopTurns = new Set<string>();
  // The sessions whose running or last settled turn Kermanych started of its own accord —
  // «Ревізор»'s findings, a delegated task's result, a command the watchdog killed. Such a turn is
  // no answer to the operator, so its end never reads as «чекає відповіді»
  // (docs/specs/2026-12-29-awaiting-reply.md, decision 5). A turn behind the operator's button is
  // theirs, and one that continues a cut turn keeps whose it was. Memory only, like `loopTurns`.
  private ownTurns = new Set<string>();
  private operatorPrompts = new Subject<string>();
  readonly operatorPrompt$: Observable<string> = this.operatorPrompts.asObservable();
  // «Виправити» on a PR conflict handed the merge to the agent: the turn that ends with it complete
  // pushes the branch (checkTurnEnd; docs/specs/2026-12-02-status-line-conflict-fix.md, decision 5).
  // Sticky across turns, managed and native alike; live-only, like the PR flags.
  private conflictPush = new Set<string>();

  // A finished session's omp child stays resident so a follow-up resumes instantly — but a
  // live `omp --mode rpc` process is by far the largest thing this service keeps alive (a big
  // run's child holds gigabytes), so a board of done agents nobody has touched is what runs a
  // machine out of application memory. `reapIdleChildren` stops the child of any session that
  // is not running a turn and has been silent past this TTL; the Live — and with it the
  // rendered transcript — stays, and the next send respawns through `liveOrResume` exactly as a
  // dormant session does. The child is a pure latency cache over the session file omp already
  // persisted, so nothing is lost. Same TTL as the chat pools (RpcChatPool's IDLE_TTL_MS).
  private static readonly CHILD_IDLE_TTL_MS = 15 * 60_000;
  // The same for a native session's TUI: longer, because starting it again is the operator's own
  // click, and what was typed into it but not sent does not come back.
  private static readonly NATIVE_IDLE_TTL_MS = 60 * 60_000;
  // The TUIs the last tick found past NATIVE_IDLE_TTL_MS (reapIdleNative).
  private idleNative = new Set<string>();
  // The statuses a child may be stopped at: every one a session rests at between turns, and
  // `waiting_input`, whose open form or step is kept the way a restart keeps it (keepOnIdleStop;
  // docs/specs/2026-12-17-performance-16gb.md, decision 3).
  private static readonly IDLE_STOP_STATUSES: readonly SessionStatus[] = ["done", "in_review", "paused_limit", "stopped", "waiting_input", "conflict", "error"];
  private reaper?: NodeJS.Timeout;
  // The watchdog of silent turns (stallTick), and when it last looked.
  private static readonly STALL_TICK_MS = 15_000;
  private stallTimer?: NodeJS.Timeout;
  private stallTickAt = 0;
  // The chat pools' children count toward the resident cap too (capResident).
  private unwatchChats?: () => void;
  // How long a managed child may take to greet (`ready`). omp loads its config, skill library,
  // triggers and provider client first — seconds on a laptop. Past a minute it is wedged or
  // missing, and without a bound it held its agent slot and its `resuming` entry forever. The
  // chat pool's bound is half this: an agent's launch carries more overlays than a chat's.
  private static readonly START_TIMEOUT_MS = 60_000;
  // Set by onModuleDestroy. From then on a child's exit is the app quitting, not the run failing,
  // and nothing new starts: a slot freed by a stopping child would otherwise launch the next
  // waiting session into an api that is going away, and that child would outlive it.
  private destroyed = false;

  // Why a row holds an unfinished turn, in words, for the note under its log: what a child said as it
  // died mid-turn (`died`), what the model's provider answered (`failed`). Memory only: after a
  // restart of the app a `died` note says that the process exited, without its words; a `failed`
  // one reads them again in omp's history (recallTurnError).
  private holdReasons = new Map<string, string>();

  // The sessions whose card launch is under way (taskLaunching).
  private taskLaunches = new Set<string>();

  constructor(
    private registry: RegistryService,
    private worktree: WorktreeService,
    private auth: AuthService,
    private skills: SkillsService,
    private models: ModelsService,
    // Native sessions (docs/specs/2026-10-05-native-sessions.md) are driven there; this
    // service routes native rows to it and relays its changes as ServerEvents.
    @Optional() private native?: NativeSessionService,
    // The session browser's tools (docs/specs/2026-10-05-embedded-browser.md): agent and chat
    // launches and resumes get its MCP binding; discussion/review forks do not. Optional so
    // specs construct the supervisor without it — then no session gets the tools.
    @Optional() private browser?: BrowserMcpService,
    // The machine resource profile (docs/specs/2026-10-21-machine-resource-profile.md): agent
    // slots, in-agent limits, priority and the prompt paragraph come from it, and the memory
    // watchdog's kills are told to the agent here. Optional so specs construct the supervisor
    // without them — then nothing is limited.
    @Optional() private resources?: MachineResourcesService,
    @Optional() private watchdog?: WatchdogService,
    // A restart's waiting sessions start once the api listens: a native harness needs its port.
    @Optional() private http?: HttpAdapterHost,
    // Names a new branch from what its task is about (docs/specs/2026-10-26-branch-name-from-task.md).
    // Optional so specs construct the supervisor without it — then the branch is the
    // transliterated title and no model is asked.
    @Optional() private branchNames?: BranchNameService,
    // The merged-PR check reads the bound repo's `GIT_TOKEN` from its `.env`
    // (docs/specs/2026-10-26-pr-merged-close-prompt.md, decision 5). Optional so specs construct
    // the supervisor without it — then GitHub is asked anonymously.
    @Optional() private envFile?: EnvFileService,
    // The live preview (docs/specs/2026-11-03-session-browser-preview.md, decision 7): its state
    // rides the snapshot and `events$`, and the session lifecycle stops it. Optional so specs
    // construct the supervisor without it — then no session has a preview.
    @Optional() private preview?: PreviewService,
    // What each launch handed the agent of the library, for improve_skill's staleness check
    // (docs/specs/2026-11-07-skill-improvement-review.md, decision 3). Optional so specs construct
    // the supervisor without it — then nothing is remembered and no call is refused as stale.
    @Optional() private handedSkills?: HandedSkills,
    // The startup GC gives an interrupted launch its worktree back before the slot queue is
    // restored from the rows. Optional so specs construct the supervisor without it.
    @Optional() private gc?: StartupGcService,
    // Worktree setup (docs/specs/2026-12-02-worktree-setup.md): a new worktree's `setup` runs
    // before the agent's first prompt, and messages wait for a run in flight. Optional so specs
    // construct the supervisor without it — then no worktree is prepared.
    @Optional() private setup?: WorktreeSetupService,
    // The plan windows' reset times, for a usage-limit pause whose error named no wait
    // (docs/specs/2026-12-03-usage-limit-pause.md, decision 3). Optional so specs construct the
    // supervisor without it — then such a pause waits LIMIT_RESUME_FALLBACK_MS.
    @Optional() private usage?: UsageService,
    // «Крок для людини» (docs/specs/2026-12-07-human-step.md): the step's command runs in a pty of
    // the integrated terminal. Optional so specs construct the supervisor without it — then a step
    // is shown and can be answered by a message, but not run.
    @Optional() private terminals?: TerminalService,
    // The «Розслідування» access gate (docs/specs/2026-12-14-investigation-card.md, decision 6):
    // the ticked MCP servers are checked before the agent starts. Optional so specs construct the
    // supervisor without it — then an investigation card cannot be launched.
    @Optional() private mcp?: McpService,
    // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decisions 4–7): the guide
    // versions whose changes reach the UI as `port_guide_update`, and «Попросити прибрати». Optional so
    // specs construct the supervisor without it — then nothing is relayed and the ask is refused.
    @Optional() private portGuides?: PortGuideService,
    // «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md, decision 15): a project's token is
    // its `GIT_TOKEN`, else the connected account's. Optional so specs construct the supervisor
    // without it — then only `GIT_TOKEN` is read.
    @Optional() private gitCredentials?: GitCredentialService,
  ) {
    this.events$.subscribe((e) => {
      if (e.type === "session_removed") this.lastUpdate.delete(e.sessionId);
    });
    this.portGuides?.changes$.subscribe(({ sessionId, guide }) => this.events.next({ type: "port_guide_update", sessionId, guide }));
    this.native?.events$.subscribe((e) => {
      if (e.type === "changed") {
        // A native agent holds its slot while its turn runs, so a turn's end and the TUI's death
        // both move the queue; the watchdog follows the same process.
        this.onNativeChange(e.sessionId);
        this.pushUpdate(e.sessionId);
        this.drainSlots();
        // A native turn's tool calls surface only as these changes.
        void this.syncBranch(e.sessionId).catch(() => {});
        return;
      }
      if (e.type === "settled") {
        this.onNativeChange(e.sessionId);
        // A native turn that ended by itself: the continues after a restart count from zero again.
        if (this.registry.getSession(e.sessionId)?.restartResumes) this.registry.setRestartResumes(e.sessionId, 0);
        void this.checkTurnEnd(e.sessionId, e.status, false).catch((err: unknown) =>
          console.warn(`[supervisor] turn-end check skipped for session ${e.sessionId}: ${(err as Error).message}`),
        );
        return;
      }
      this.keepShots(e.sessionId, e.transcript.shots);
      for (const [callId, lines] of e.transcript.full) this.toolDetails.put(e.sessionId, callId, lines);
      this.events.next({ type: "transcript_reset", sessionId: e.sessionId, entries: this.withUndelivered(e.sessionId, e.transcript.entries) });
      // A native turn's end is this re-read of the harness's own history — the native
      // counterpart of a managed terminal `agent_end`, and the whole transcript besides.
      void this.queueTaskReport(e.sessionId, e.transcript.entries);
      // One more process outside a turn. Not at the settle: the harness still writes its file then.
      this.capResident();
    });
    // «Знахідки»: a report changes the session's open counter, which the UI reads off the row.
    this.browser?.findingReported$.subscribe((id) => this.pushUpdate(id));
    this.browser?.findingsTriaged$.subscribe(() => this.events.next({ type: "findings_changed" }));
    // «Посіпака»: a run's verdict waits for the end of its turn (onMinionTurnEnd).
    this.browser?.outcomeReported$.subscribe(({ sessionId, report }) => this.onMinionVerdict(sessionId, report));
    // The pull-request tools (docs/specs/2026-12-07-git-providers.md, decision 3) read and record
    // through this service: the browser server cannot inject it, since this one depends on it.
    this.browser?.usePrTools(this);
    // «Ревізор»'s verdict and recheck (docs/specs/2026-12-22-agent-team-workflow.md, decision 17).
    this.browser?.useReviewTools(this);
    // A native session's PR opened by the agent itself is found on its branch's host.
    this.native?.usePrLookup((s) => this.nativePrHost(s));
    // «Тестувальник»: a verdict or a composed checklist reaches every open card view.
    this.browser?.qaChecklistChanged$.subscribe(({ taskId, checklist }) => this.events.next({ type: "qa_checklist_update", taskId, checklist }));
    // A raised limit starts waiting sessions at once, a lowered one stops nothing (decision 5);
    // switching priority on renices what already runs (decision 9).
    this.resources?.onChange(() => {
      this.drainSlots();
      if (this.resources?.active()?.lowerPriority) this.watchdog?.reniceTracked();
    });
    this.watchdog?.events$.subscribe((alert) => this.onMachineAlert(alert));
    this.preview?.changes$.subscribe(({ sessionId, state }) => this.events.next({ type: "preview_update", sessionId, state }));
    // The stage follows every change; a run that ended lets what waited for it go (decision 5),
    // and a rerun that failed under an open log says so there at once (decision 6).
    this.setup?.changes$.subscribe(({ sessionId, ended }) => {
      this.pushUpdate(sessionId);
      if (!ended) return;
      void this.showSetupFailure(sessionId).catch((err: unknown) =>
        console.warn(`[supervisor] worktree setup notice skipped for session ${sessionId}: ${(err as Error).message}`),
      );
      this.drainSlots();
    });
  }

  private requireNative(): NativeSessionService {
    if (!this.native) throw new Error("native sessions are unavailable");
    return this.native;
  }

  // Lay out the project's skill library for one child and remember how to label its rows.
  // Never throws: a library failure must degrade to "no library", never to a failed launch.
  // `of`: the session the child serves (aiScope), or a project's id for one with no row yet.
  // `transcriptOf`: the child reloads that session's transcript — its own on a resume, its parent's
  // on a fork — which still shows the skill texts it read, so what it was handed stays
  // (HandedSkills.resumed).
  private async ompSkills(of: string | Session, cwd: string, sessionId: string, transcriptOf?: string): Promise<string | undefined> {
    try {
      const scope = this.aiScope(of);
      const { configPath, view, stale, handed } = await this.skills.materialize(scope, cwd);
      if (transcriptOf) this.handedSkills?.resumed(sessionId, handed, transcriptOf);
      else this.handedSkills?.launched(sessionId, handed);
      const labels = new Map<string, SkillLabel>();
      for (const v of view) {
        // A shadowed name means the agent will read the REPOSITORY's file, so the badge
        // says so and points at it.
        if (v.shadowedByRepo) labels.set(v.name, { stat: { key: "chat.toolStat.skill.repo" }, intent: v.shadowedByRepo });
        else {
          const stat = skillStat(v);
          // A degraded materialise may not have written this name's SKILL.md, and a link to a
          // file that is not there is worse than no link. The shadowed rows above keep theirs:
          // a repository path came from a scan that found the file.
          labels.set(v.name, stale ? { stat } : { stat, intent: join(libraryDir(scope), v.name, "SKILL.md") });
        }
      }
      this.skillLabels.set(sessionId, labels);
      return configPath;
    } catch (err) {
      // The launch goes ahead without a library either way, but silence here would hide a
      // programming error (a missing dependency) as readily as an expected degradation
      // (offline cloud, invalid project id, EACCES on the skills root).
      console.warn(`[supervisor] no skill library for session ${sessionId}: ${(err as Error).message}`);
      if (transcriptOf) this.handedSkills?.resumed(sessionId, undefined, transcriptOf);
      else this.handedSkills?.launched(sessionId, undefined);
      return undefined;
    }
  }

  // The session's TTSR trigger package, laid out for `-e`. Its own wrapper rather than a
  // second return value from ompSkills: the two degrade independently — a project can have a
  // library and no triggers, or triggers and an unreadable library — and neither may cost a
  // launch. `undefined` means "this child gets no rules".
  private async ompTriggers(of: string | Session, cwd: string, sessionId: string): Promise<string | undefined> {
    try {
      return (await this.skills.materializeTriggers(this.aiScope(of), sessionId, cwd)).packagePath;
    } catch (err) {
      console.warn(`[supervisor] no triggers for session ${sessionId}: ${(err as Error).message}`);
      return undefined;
    }
  }

  // Everything the PROJECT contributes to one agent's prompt: the template to render — its
  // own edited text, or `undefined` for the compile-time default — and the block its assigned
  // skills append. The ONE way any of the four instruction sites gets either, and the two
  // reads are issued together because they are independent and the launch waits for both.
  // Never throws, for the same reason as ompSkills: the service degrades on its own for a
  // project reason (offline cloud, unreadable repository file, an override gone stale) and
  // throws for a caller error (an invalid project id), and neither may cost an agent its run.
  // No template and an empty block is "this project customised nothing". `extra` are skills
  // Kermanych adds to this one launch, after the assigned sequence (SkillsService.assignedFor).
  private async agentPrompt(
    of: string | Session,
    agentId: string,
    cwd: string,
    extra: readonly string[] = [],
  ): Promise<{ template?: string; block: string }> {
    try {
      const scope = this.aiScope(of);
      const [assigned, template] = await Promise.all([
        this.skills.assignedFor(scope, agentId, cwd, extra),
        this.skills.instructionFor(scope, agentId),
      ]);
      return { ...(template !== undefined ? { template } : {}), block: assigned.block };
    } catch (err) {
      console.warn(`[supervisor] no project instruction or skills for ${agentId}: ${(err as Error).message}`);
      return { block: "" };
    }
  }

  // The owners one session reads for the «ШІ-команда»: its project always, its workspace when
  // the cloud sync recorded one, and the signed-in operator (this api runs as one user). The
  // resolver applies precedence user > project > workspace. Given a session of a multi-repo task
  // (or a child of one), the projects of its other repositories and the worktree of every
  // repository ride along (docs/specs/2026-12-05-multi-repo-tasks.md, decision 6): the libraries
  // merge, and the repositories' own skills are found from the folder above them.
  private aiScope(of: string | Session): AiScopeSet {
    const projectId = typeof of === "string" ? of : of.projectId;
    const scope: AiScopeSet = { projectId };
    const workspaceId = this.registry.listProjects().find((p) => p.id === projectId)?.workspaceId;
    if (workspaceId) scope.workspaceId = workspaceId;
    const userId = this.auth.current()?.userId;
    if (userId) scope.userId = userId;
    if (typeof of === "string") return scope;
    const { owner, repos } = this.linkedRepos(of);
    const repoDirs = [owner.worktreePath, ...repos.map((r) => r.repo.worktreePath)].filter(Boolean);
    return repos.length && repoDirs.length ? { ...scope, otherProjectIds: repos.map((r) => r.project.id), repoDirs } : scope;
  }

  private skillSource = (sessionId: string): SkillSource => (name) => this.skillLabels.get(sessionId)?.get(name);

  async onModuleInit(): Promise<void> {
    // A minute is far finer than the 15-minute TTL, so a child is reaped within a minute of
    // crossing it, and an idle preview within a minute of its limit. Unref'd: the janitor must
    // never hold the app open — a clean quit runs onModuleDestroy, which stops the children
    // anyway. The chat pools run their own timer (RpcChatPool.sweep).
    this.reaper = setInterval(() => {
      this.reapIdleChildren();
      this.reapIdleNative();
      this.stopIdlePreviews();
    }, 60_000);
    this.reaper.unref();
    this.unwatchChats = onChatResident(() => this.capResident());
    // «Пауза на ліміті»: due paused sessions are continued within half a minute of their time.
    this.limitTimer = setInterval(() => this.limitTick(), 30_000);
    this.limitTimer.unref();
    this.stallTickAt = Date.now();
    this.stallTimer = setInterval(() => this.stallTick(), SupervisorService.STALL_TICK_MS);
    this.stallTimer.unref();
    // From rows the GC has repaired: a `queued` launch is replayed only once its row names its
    // worktree again (restoreSlotQueue skips one without), so restoring first would leave it
    // waiting until the next start.
    if (this.gc) await this.gc.ready();
    // A setup the previous api left running runs again first (decision 11): the restored queue
    // then waits for it like any launch.
    if (this.setup) await this.setup.restartInterrupted();
    // The unattended runs of the previous process first: a restored launch or a continued turn of
    // theirs then starts as the run it was.
    this.restoreRuns();
    // Before the queue too: a reviewer whose check the restart ended is not continued.
    this.restoreChecks();
    // Before the queue: a row whose parked message goes in drops its kept form there.
    this.restoreKeptCalls();
    this.restoreSlotQueue();
  }

  // Waits for every child: Electron quits as soon as this resolves, and a stop() still waiting on
  // its SIGTERM/SIGKILL timers would die with the process, leaving a child that ignored the EOF
  // (mid-way through a long command, say) running with nobody to stop it.
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    clearInterval(this.reaper);
    this.unwatchChats?.();
    clearInterval(this.limitTimer);
    clearInterval(this.stallTimer);
    for (const run of this.minionRuns.values()) this.clearMinionClock(run);
    for (const run of this.scheduleRuns.values()) clearTimeout(run.capTimer);
    await Promise.allSettled(
      [...this.map.values()].map((live) => {
        this.stopPoll(live);
        return live.rpc.stop();
      }),
    );
  }

  // Stop the resident omp child of every session at one of IDLE_STOP_STATUSES that has been
  // silent past CHILD_IDLE_TTL_MS. The Live stays, so getTranscript still serves the rendered
  // history with no rehydrate; the next send respawns through liveOrResume, exactly as a dormant
  // session does. "done" is the state a big finished run rests at and "in_review" is where a
  // pushed PR rests; a session waiting on a human reviewer, on the operator's answer, on a
  // conflict or after an error is idle for as long as the person takes — as is one waiting hours
  // for the plan's usage limit to reset. Never a step whose command runs: its result is still to
  // come. The stop is marked (idleStop), so wireLive's onExit keeps the row's status instead of
  // reading the exit as a crash. Idempotent (a reaped child reads !isAlive) and never mid-resume.
  private reapIdleChildren(now = Date.now()): void {
    const cutoff = now - SupervisorService.CHILD_IDLE_TTL_MS;
    for (const [id, l] of this.map) {
      if (!l.rpc.isAlive()) continue;
      if (!SupervisorService.IDLE_STOP_STATUSES.includes(l.live.status ?? "queued")) continue;
      if (this.resuming.has(id) || l.humanStep?.terminalId) continue;
      if ((l.live.lastEventAt ?? now) > cutoff) continue;
      this.idleStop(id, l);
    }
  }

  // Mark every turn silent past STALL_NOTIFY_MS (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md):
  // the update that carries the mark is what the desktop and the phone notify on, once per stall —
  // only the turn's next event takes the mark off (onRpcEvent), or its end. Nothing is restarted.
  // While the machine sleeps nothing can come from the provider, so a gap between two ticks is not
  // the turn's silence: its clock starts over. Native sessions have no clock: a harness's hooks are
  // silent for as long as the model thinks.
  private stallTick(now = Date.now()): void {
    const slept = now - this.stallTickAt > 4 * SupervisorService.STALL_TICK_MS;
    this.stallTickAt = now;
    if (this.destroyed) return;
    for (const [id, l] of this.map) {
      if (l.live.stalled || !l.rpc.isAlive()) continue;
      const silence = silentMs(l.live, now);
      if (slept && silence) l.live.lastEventAt = now;
      else if (silence >= STALL_NOTIFY_MS) {
        l.live.stalled = true;
        this.pushUpdate(id);
      }
    }
  }

  // Stop every native TUI at rest with no input or output for NATIVE_IDLE_TTL_MS
  // (docs/specs/2026-12-31-native-slot-by-turn.md, decision 4): the row keeps its status and the log
  // offers «Продовжити». Never one whose terminal a window shows. It must be past the limit on two
  // ticks in a row: after the machine sleeps, the first tick can come before the window's socket is
  // back, and an open terminal then looks closed.
  private reapIdleNative(now = Date.now()): void {
    const cutoff = now - SupervisorService.NATIVE_IDLE_TTL_MS;
    const idle = new Set<string>();
    for (const t of this.native?.residents() ?? []) {
      if (t.inTurn || t.viewed || t.at > cutoff || this.slotHolds.has(t.id)) continue;
      if (this.idleNative.has(t.id)) void this.native?.stop(t.id, { keepStatus: true });
      else idle.add(t.id);
    }
    this.idleNative = idle;
  }

  // «Ресурси машини» (docs/specs/2026-12-17-performance-16gb.md, decision 4): a settled session's
  // preview nobody views stops after `previewIdleMin`. Busy: a turn runs (thinking, tool) or waits
  // for a slot (queued) — `waiting_input` is settled, the agent waits on a person. Asked every
  // tick, profile or not, so the idle time counts from the last use, not from when it was applied.
  private stopIdlePreviews(now = Date.now()): void {
    const min = this.resources?.active()?.previewIdleMin;
    this.preview?.stopIdle(min == null ? Infinity : min * 60_000, (id) => {
      // Not a session's (a «Тестування» copy's): TestingService runs it, and stops it.
      const s = this.registry.getSession(id);
      if (!s) return true;
      const status = this.merge(s).status;
      return status === "thinking" || status === "tool" || status === "queued";
    }, now);
  }

  // Stop a child on purpose because it is idle — the reaper, the resident cap. Not a failure:
  // onExit keeps the row's status. An open form or step is kept before the stop begins, so an
  // answer given while the child is still exiting already goes the kept way (answerKept).
  private idleStop(id: string, l: Live): void {
    l.idleStop = true;
    this.keepOnIdleStop(id, l);
    this.stopPoll(l);
    void l.rpc.stop().catch(() => {});
  }

  // «Ресурси машини» (docs/specs/2026-12-17-performance-16gb.md, decision 4): while the profile is
  // applied, at most `residentChildren` processes live outside a running turn — this service's omp
  // children, the native TUIs and the chat pools' children (RpcChatPool idleChats). Past it, the
  // least recently active is stopped, an agent's before a chat's: an agent's child resumes from its
  // session file with nothing lost (a native one on «Продовжити» or the next prompt), a chat's
  // conversation does not survive its child. Never a child whose turn runs (which
  // is also every one holding an open form or step: they wait at `waiting_input`), one waking,
  // or the most recently active of all; nor a TUI a window shows, which may hold text typed and not
  // sent: those do not count, so the cap may be exceeded by as many. Run when a child or a TUI
  // starts and when a turn settles.
  private capResident(now = Date.now()): void {
    const cap = this.resources?.active()?.residentChildren;
    if (cap == null || this.destroyed) return;
    const agents: { at: number; stop: () => void }[] = [];
    // When the most recently active child of all was active: it stays, busy or not.
    let newest = 0;
    for (const [id, l] of this.map) {
      if (!l.rpc.isAlive() || l.idleStop) continue;
      const at = l.live.lastEventAt ?? now;
      newest = Math.max(newest, at);
      const s = this.registry.getSession(id);
      if (!this.resuming.has(id) && !(s && this.turnRunning(s)) && !l.humanStep && !l.questionnaire) agents.push({ at, stop: () => this.idleStop(id, l) });
    }
    for (const t of this.native?.residents() ?? []) {
      newest = Math.max(newest, t.at);
      // A slot held at rest: a prompt is on its way into the TUI.
      if (!t.inTurn && !t.viewed && !this.slotHolds.has(t.id)) agents.push({ at: t.at, stop: () => void this.native?.stop(t.id, { keepStatus: true }) });
    }
    const chats = idleChats().map((c) => ({ at: c.lastAt, stop: c.stop }));
    let over = agents.length + chats.length - cap;
    if (over <= 0) return;
    for (const c of chats) newest = Math.max(newest, c.at);
    for (const pool of [agents, chats]) {
      for (const c of pool.sort((a, b) => a.at - b.at)) {
        if (over <= 0) return;
        if (c.at >= newest) continue;
        c.stop();
        over--;
      }
    }
  }

  snapshot() {
    const subagents: Record<string, SubagentNode[]> = {};
    for (const [id, l] of this.map) {
      if (l.subagents?.size) subagents[id] = this.subagentList(l);
    }
    return {
      projects: this.registry.listProjects(),
      sessions: this.registry.listSessions().map((s) => this.merge(s)),
      subagents,
      previews: this.preview?.states() ?? {},
    };
  }

  private merge(s: Session): Session {
    let merged: Session;
    // A native row's live state (status, current tool, its pty) comes from its harness's hooks.
    if (s.native) merged = { ...s, ...this.native?.live(s.id) };
    else {
      const l: Partial<Session> = this.map.get(s.id)?.live ?? {};
      merged = { ...s, ...l, status: l.status ?? s.status };
      const reason = turnFailed(merged) ? this.holdReasons.get(s.id) : undefined;
      if (reason) merged.error = reason;
    }
    if (merged.status === "error" && !merged.error) {
      const reason = this.startErrors.get(s.id) ?? s.undelivered?.reason;
      if (reason) merged.error = reason;
    }
    // A form or step kept through a restart: the session waits on the operator until it is
    // answered, whatever a child woken to read the log says (doResume rests it at `done`).
    const kept = this.kept.get(s.id);
    if (kept && !s.archived && s.status !== "merged" && !ACTIVE_STATUSES.includes(merged.status))
      merged = {
        ...merged,
        status: "waiting_input",
        pendingUiRequest: keptRequest(kept, kept.kind === "human_step" && kept.terminalId ? { terminalId: kept.terminalId, ran: kept.ran ?? kept.step.command } : undefined),
      };
    if (this.loopTurns.has(s.id)) merged.loopTurn = true;
    const check = this.checks.get(s.id);
    if (check) merged.check = check;
    if (this.prAsked.has(s.id)) merged.prPending = true;
    // A session waiting for a slot reads `queued` (decision 5: no status of its own) and says
    // where it stands; the field is simply absent once it starts.
    return this.waiting.has(s.id) ? { ...merged, status: "queued", slotWait: this.slotWait(s.id) } : merged;
  }
  private pushUpdate(id: string) {
    const s = this.registry.getSession(id);
    if (s) this.emitUpdate(this.merge(s));
  }

  // A full `session_update`, remembered by its signature so the 2 s poll (refreshState) can tell
  // whether anything but the silence clock moved since.
  private emitUpdate(session: Session): void {
    this.lastUpdate.set(session.id, session);
    this.events.next({ type: "session_update", session });
  }

  // The rows that can hold an agent slot (holdsSlot): a slot held, a managed child, a native TUI.
  // Read by id, so a counter never reads the session history.
  private slotCandidates(): Session[] {
    const ids = new Set<string>([...this.slotHolds.keys(), ...this.map.keys(), ...(this.native?.runningIds() ?? [])]);
    const out: Session[] = [];
    for (const id of ids) {
      const s = this.registry.getSession(id);
      if (s) out.push(s);
    }
    return out;
  }

  // The rows a reader of work in progress needs: every row still in play (registry
  // listActiveSessions — not `merged`, archived or not), plus any other row this process still
  // holds something for (a child, a TUI, a slot, a minion run), whatever its row says — with its
  // parent, so a fork is judged by it (core bucketOf) as over the whole history.
  private rowsInPlay(): Session[] {
    const rows = this.registry.listActiveSessions();
    const have = new Set(rows.map((s) => s.id));
    const add = (id: string | undefined): Session | undefined => {
      if (!id || have.has(id)) return undefined;
      have.add(id);
      const s = this.registry.getSession(id);
      if (s) rows.push(s);
      return s;
    };
    for (const id of [...this.map.keys(), ...this.slotHolds.keys(), ...this.waiting.keys(), ...this.minionRuns.keys(), ...(this.native?.runningIds() ?? [])])
      add(add(id)?.parentSessionId);
    return rows;
  }

  // ── Agent slots (docs/specs/2026-10-21-machine-resource-profile.md, decisions 4-5) ──────────

  // The agents whose turn runs, and how many wait. Counted: `kind: "agent"`, managed or native,
  // holding a slot, and a «Тестувальник» run (docs/specs/2026-11-04-qa-tester-agent.md, decision
  // 12: it drives a browser and a preview like an agent). Not counted: chats, other reviews,
  // discussions — their tools cannot run a test suite, and making them queue behind agents would
  // stall a conversation for nothing — and a «Синергія» prototype (countsForSlot).
  // A native session counts while it waits too: Kermanych cannot queue a turn the operator starts by
  // hand in the TUI, so one beside its waiting message, or past the limit, runs and takes its slot.
  slotCounts(): { running: number; waiting: number } {
    let running = 0;
    for (const s of this.slotCandidates()) if (this.countsForSlot(s) && (s.native || !this.waiting.has(s.id)) && this.holdsSlot(s)) running++;
    return { running, waiting: this.waiting.size };
  }

  // Whether a session takes an agent slot. A «Синергія» session is an agent that neither counts
  // nor waits (docs/specs/2026-11-06-synergy.md, decision 9): the operator is watching it change
  // the app request by request, and a busy machine must not make each request wait minutes. Its
  // narrow toolset runs no test suites. «Імплементувати» clears the marker, and it counts again.
  // A «Тестування» run neither (docs/specs/2026-12-02-testing-scenarios.md, decision 9): it starts
  // at once like «Синергія», so it never parks and restoreSlotQueue never replays it.
  private countsForSlot(s: Session): boolean {
    return (s.kind === "agent" && !s.synergy) || (s.tester === true && !s.testRun);
  }

  // «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md, decision 8): a minion run starts only
  // in a free agent slot and only while no session waits for one, so it never gets ahead of the
  // operator's own launches. With no limit (the profile declined) there are no slots at all.
  minionSlotFree(): boolean {
    const limit = this.resources?.active()?.agents;
    if (limit === undefined) return true;
    const { running, waiting } = this.slotCounts();
    return waiting === 0 && running < limit;
  }

  // A scheduled run in flight (docs/specs/2026-11-06-scheduled-tasks.md, «Slots»): nobody watches
  // it, so in the slot queue it yields to the operator. Once the operator steps in (stop, finish)
  // the run is over and the session is his.
  private background(id: string): boolean {
    return this.scheduleRuns.has(id);
  }

  // The slots background runs hold now.
  private backgroundRunning(): number {
    let n = 0;
    for (const id of this.scheduleRuns.keys()) {
      if (!this.background(id) || this.waiting.has(id)) continue;
      const s = this.registry.getSession(id);
      if (s && this.countsForSlot(s) && this.holdsSlot(s)) n++;
    }
    return n;
  }

  // How many slots background runs may hold at once: with a limit of 2 or more one slot is kept
  // for the operator, so his message never waits behind runs nobody watches.
  private backgroundCap(limit: number): number {
    return limit >= 2 ? limit - 1 : limit;
  }

  // The queue in the order slots are granted: operator sessions first, then background runs; in
  // each, the turns the restart cut and then the rest, FIFO by enqueue time.
  private slotQueue(): string[] {
    return [...this.waiting]
      .sort(([, a], [, b]) => Number(a.background) - Number(b.background) || Number(b.cut) - Number(a.cut) || a.at - b.at)
      .map(([id]) => id);
  }

  // The minion runs whose turn runs now — starting, mid-turn, or just sent a message the child
  // has not answered yet — or which are between a turn and the docs or PR turn it leads to, or
  // paused on the plan's usage limit: the count the minion's cap is measured against.
  minionRunning(): number {
    let n = 0;
    for (const s of this.rowsInPlay())
      if (s.minion && (UNFINISHED_STATUSES.includes(this.merge(s).status) || this.holdsSlot(s) || this.minionRuns.get(s.id)?.advancing)) n++;
    return n;
  }

  // Whether a session of THIS machine runs the card now — a paused one included. The cloud status
  // says the same for the other machines, but this machine's own push may not have landed yet.
  runsTask(taskId: string): boolean {
    return this.rowsInPlay().some((s) => s.taskId === taskId && UNFINISHED_STATUSES.includes(this.merge(s).status));
  }

  // Send a session to the UI again: another service changed what its row counts (a delegation, a
  // finding it resolved).
  refresh(id: string): void {
    this.pushUpdate(id);
  }

  // An event of another service on the same stream the socket forwards (MinionService's state).
  publish(e: ServerEvent): void {
    this.events.next(e);
  }

  // A turn runs: a live child mid-turn (`queued` while starting, thinking, tool, waiting_input —
  // the last is mid-turn too, blocked on the operator), or a native TUI whose hooks say the same. A
  // `done` child or a resting TUI the reaper has not reached yet holds nothing.
  private turnRunning(s: Session): boolean {
    if (s.native) return this.native?.inTurn(s.id) === true;
    // A plain wake (opening an old agent) respawns the child but starts no turn; its rebuilt
    // reducer briefly reads `queued`. A wake for a message holds a slot through slotHolds instead.
    if (this.resuming.has(s.id)) return false;
    const l = this.map.get(s.id);
    return !!l && l.rpc.isAlive() && (l.turnPending === true || ACTIVE_STATUSES.includes(l.live.status ?? "done"));
  }

  private holdsSlot(s: Session): boolean {
    return this.slotHolds.has(s.id) || this.turnRunning(s);
  }

  private slotWait(id: string): NonNullable<Session["slotWait"]> {
    return { position: this.slotQueue().indexOf(id) + 1, running: this.slotCounts().running, limit: this.resources?.active()?.agents ?? 0 };
  }

  // Run `op` — what starts an agent's turn or its native TUI — in an agent slot, or park
  // `replay` until one frees up; false when parked. A session that already holds a slot (its turn
  // runs, or this is the replay that was granted one) keeps it across `op`. Sessions that take no
  // slot (countsForSlot) are never counted, and with no limit (decision `declined`) nothing waits.
  // A background run starts only behind an empty queue and within backgroundCap. While the
  // worktree's setup runs, every session waits for it the same way, slot or not
  // (docs/specs/2026-12-02-worktree-setup.md, decision 5): drainSlots skips it until the run ends.
  private async withSlot(
    s: Session,
    op: () => Promise<unknown>,
    replay: () => Promise<unknown>,
    message?: ParkedMessage,
  ): Promise<boolean> {
    if (this.setup?.running(s.id)) {
      this.park(s.id, replay, message);
      return false;
    }
    if (!this.countsForSlot(s)) {
      await op();
      return true;
    }
    if (!this.slotFree(s)) {
      this.park(s.id, replay, message);
      return false;
    }
    await this.inSlot(s.id, op);
    return true;
  }

  // Whether a session that takes a slot may start a turn now: it holds one, or one is free for it.
  private slotFree(s: Session): boolean {
    const limit = this.resources?.active()?.agents;
    return (
      !this.waiting.has(s.id) &&
      (this.holdsSlot(s) ||
        limit === undefined ||
        (this.slotCounts().running < limit &&
          (!this.background(s.id) || (this.waiting.size === 0 && this.backgroundRunning() < this.backgroundCap(limit)))))
    );
  }

  // Hold an agent slot for the session across `op`: the granted half of withSlot, and a minion
  // launch's start, which never waits (MinionService checked the slot before claiming the card).
  private async inSlot(id: string, op: () => Promise<unknown>): Promise<void> {
    this.slotHolds.set(id, (this.slotHolds.get(id) ?? 0) + 1);
    try {
      await op();
    } finally {
      this.release(id);
    }
  }

  // The start is over: from here the child's own status says whether it holds the slot (a
  // turn that started) or not (`/compact`, a launch with no opening prompt), so the queue moves.
  private release(id: string): void {
    const n = (this.slotHolds.get(id) ?? 1) - 1;
    if (n > 0) this.slotHolds.set(id, n);
    else this.slotHolds.delete(id);
    this.drainSlots();
  }

  // Put a call on the session's wait. Its message shows in the log at once, «надіслано, чекає
  // на слот» (the entries are served by getTranscript, never appended to a Live), and its text is
  // written to the row so a restart does not lose it. The notice names the slots background runs
  // hold, the ones «Запустити зараз» is worth skipping. `cut`: see SlotWaiter.
  private park(
    id: string,
    run: () => Promise<unknown>,
    message?: ParkedMessage,
    at = Date.now(),
    background = this.background(id),
    cut = false,
  ): void {
    const first = !this.waiting.has(id);
    const w: SlotWaiter = this.waiting.get(id) ?? { at, jobs: [], entries: [], background, cut };
    this.waiting.set(id, w);
    w.jobs.push({ run, ...(message ? { message } : {}) });
    const added: TranscriptEntry[] = [];
    if (message && (message.text.trim() || message.images?.length)) added.push(this.userEntry(message.text, message.images, { kermanych: message.kermanych }));
    if (first) {
      const { running } = this.slotCounts();
      const limit = this.resources?.active()?.agents ?? 0;
      const busy = this.backgroundRunning();
      added.push(
        this.setup?.running(id)
          ? this.noticeEntry({ text: "Повідомлення чекає, доки завершиться підготовка worktree.", code: "worktree_setup_wait" })
          : busy
            ? this.noticeEntry({
                text: `Повідомлення чекає на вільний слот: працюють ${running} з ${limit}, з них ${busy} — фонові запуски «Розкладу». «Запустити зараз» запустить його без черги.`,
                code: "slot_wait_background",
                params: { running, limit, background: busy },
              })
            : this.noticeEntry({ text: `Повідомлення чекає на вільний слот: працюють ${running} з ${limit}.`, code: "slot_wait", params: { running, limit } }),
      );
    }
    w.entries.push(...added);
    for (const entry of added) this.events.next({ type: "transcript_append", sessionId: id, entry });
    const text = waitingText(w);
    if (text !== undefined) this.registry.setPendingPrompt(id, text, w.at);
    this.pushUpdate(id);
  }

  // Take a session off the wait — it starts, stops or goes away: the client's log loses the «чекає
  // на слот» rows (the real ones follow if it runs), and unless it `runs` its pending message leaves
  // the row; a run takes it off once it is delivered (runJobs).
  private unpark(id: string, runs = false): SlotWaiter | undefined {
    const w = this.waiting.get(id);
    if (!w) return undefined;
    this.waiting.delete(id);
    if (!runs) {
      for (const { message } of w.jobs) message?.dropped?.();
      this.registry.setPendingPrompt(id, undefined);
    }
    this.resetLog(id);
    return w;
  }

  // Send the clients the session's log anew, as opening it would read it.
  private resetLog(id: string): void {
    const s = this.registry.getSession(id);
    if (!s) return;
    if (s.native)
      void this.sessionTranscript(id)
        .then((entries) => this.events.next({ type: "transcript_reset", sessionId: id, entries }))
        .catch(() => {});
    // A parked launch has no conversation yet: an empty log, not the dormant notice whose
    // «send a message» does not apply to an agent that is about to start.
    else if (!this.map.has(id) && s.status === "queued") this.events.next({ type: "transcript_reset", sessionId: id, entries: this.undeliveredEntries(s) });
    else if (this.map.has(id)) this.events.next({ type: "transcript_reset", sessionId: id, entries: this.getTranscript(id) });
    // No child: the log is the session file's, as opening the session read it.
    else
      void this.sessionTranscript(id)
        .then((entries) => this.events.next({ type: "transcript_reset", sessionId: id, entries }))
        .catch(() => {});
  }

  // Start waiting sessions, operators' first, while slots are free; background runs only up to
  // backgroundCap. Called wherever a slot can free up — a settled turn, a dead child or TUI, a
  // stop, a delete, a finish, a start that ran no turn, a worktree setup that ended — and when the
  // limit changes. A session whose setup still runs waits on; one that takes no slot goes at once.
  private drainSlots(): void {
    if (this.destroyed || !this.waiting.size) return;
    const limit = this.resources?.active()?.agents;
    let { running } = this.slotCounts();
    let background = this.backgroundRunning();
    for (const id of this.slotQueue()) {
      if (this.setup?.running(id)) continue;
      const s = this.registry.getSession(id);
      if (s && !this.countsForSlot(s)) {
        void this.runWaiter(id);
        continue;
      }
      if (limit !== undefined && running >= limit) continue;
      if (this.waiting.get(id)?.background) {
        // Every one after it is a background run too.
        if (limit !== undefined && background >= this.backgroundCap(limit)) continue;
        background++;
      }
      running++;
      void this.runWaiter(id);
    }
    // Whoever still waits moved up the queue, or sees another running count.
    for (const id of this.waiting.keys()) this.pushUpdate(id);
  }

  // Grant the session its slot and replay its parked calls in order.
  private async runWaiter(id: string): Promise<void> {
    const w = this.unpark(id, true);
    if (w) await this.runJobs(id, w);
  }

  // The calls of a wait that is over, in a slot. Nobody awaits them any more (the HTTP request that
  // parked them returned long ago), so a failure settles the session itself (replayFailed). A text
  // stays on the row until its call is through: an app that quits or crashes in between replays it
  // at the next start. After a failure the operator's later messages are held back with the failed
  // one: the agent must not read them without it, nor start on them without its task.
  // `resend`: they are the row's undelivered message, which stays there until they are through, so
  // the operator sees it all the way, and a quit in between leaves it to him.
  private async runJobs(id: string, w: Pick<SlotWaiter, "at" | "jobs" | "cut">, resend = false): Promise<void> {
    this.slotHolds.set(id, (this.slotHolds.get(id) ?? 0) + 1);
    this.startErrors.delete(id);
    this.pushUpdate(id);
    const lost: ParkedJob[] = [];
    let failure: string | undefined;
    try {
      for (const [i, job] of w.jobs.entries()) {
        if (failure !== undefined && carriesOperatorsText(job)) {
          lost.push(job);
          continue;
        }
        try {
          await job.run();
        } catch (err) {
          // Cut short by the app quitting: not a failure, and the row still waits.
          if (this.destroyed) return;
          failure ??= (err as Error).message;
          console.warn(`[supervisor] a call that waited for a slot failed for session ${id}: ${(err as Error).message}`);
          if (carriesOperatorsText(job)) lost.push(job);
        }
        // Not over a wait the session has begun meanwhile (a new worktree setup): that one wrote its own.
        const left = [...lost, ...w.jobs.slice(i + 1)];
        if (!resend && !this.waiting.has(id)) this.registry.setPendingPrompt(id, left.length ? waitingText({ jobs: left, cut: w.cut }) : undefined, w.at);
      }
      if (failure !== undefined) this.replayFailed(id, lost, failure, w.at, resend);
      else if (resend) this.discardUndelivered(id);
    } finally {
      this.release(id);
    }
  }

  // A call that waited has failed (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md):
  // the operator's text it carried stays with the session as `undelivered`, and a session with no
  // process rests at `error` with the reason, whatever its row said while it waited. An unattended run
  // it belonged to has failed; a scheduled one is retired with its worktree, so its prompt is not kept.
  private replayFailed(id: string, lost: ParkedJob[], reason: string, at: number, resend: boolean): void {
    if (!this.waiting.has(id)) this.registry.setPendingPrompt(id, undefined);
    const s = this.registry.getSession(id);
    if (!s || s.status === "merged" || this.retiring.has(id)) return;
    if (lost.length && !this.scheduleRuns.has(id)) this.keepUndelivered(s, lost, reason, at, resend);
    if (!this.map.get(id)?.rpc.isAlive() && !this.native?.isRunning(id)) {
      this.startErrors.set(id, reason);
      this.restAtError(id, s);
      this.onMinionDeath(id, reason, false);
      this.endScheduleRun(id, { outcome: "failed", detail: reason });
    } else this.pushUpdate(id);
    this.resetLog(id);
  }

  // A session that would not start rests at `error`. That takes the place of the `stopped` or
  // `paused_limit` that said its work is unfinished, so the row keeps saying it (`restartHold`).
  // `s`: the row as it was before the attempt.
  private restAtError(id: string, s: Session): void {
    this.closeTurn(id);
    if ((s.status === "stopped" || s.status === "paused_limit" || s.turnOpenAt !== undefined) && !s.restartHold) this.holdTurn(id, "unfinished");
    this.registry.updateSession(id, { status: "error" });
    this.pushUpdate(id);
  }

  // ── Undelivered messages ────────────────────────────────────────────────────────────────────

  // Added to what an earlier failure left, so one action sends everything in order — unless this is
  // what is left of that very message (`resend`).
  private keepUndelivered(s: Session, jobs: ParkedJob[], reason: string, at: number, resend: boolean): void {
    const before = s.undelivered;
    const kept = before ? this.undeliveredJobs(s, before) : [];
    const all = resend ? jobs : [...kept, ...jobs];
    const imagesOf = (list: ParkedJob[]) => list.reduce((n, j) => n + (j.message?.images?.length ?? 0), 0);
    // The ones a restart has already cost stay counted.
    const images = (before?.images ?? 0) - imagesOf(kept) + imagesOf(all);
    this.undelivered.set(s.id, all);
    this.registry.setUndelivered(s.id, {
      text: waitingText({ jobs: all, cut: false }) ?? "",
      at: before?.at ?? new Date(at).toISOString(),
      reason,
      ...(images ? { images } : {}),
      ...(all.some((j) => j.message?.launch) ? { launch: true as const } : {}),
    });
  }

  private dropUndelivered(id: string): void {
    this.undelivered.delete(id);
    this.registry.setUndelivered(id, undefined);
  }

  // The calls that send it again: the original ones, or after a restart one made of the row's text.
  private undeliveredJobs(s: Session, u: UndeliveredMessage): ParkedJob[] {
    return this.undelivered.get(s.id) ?? [this.replayOf(s, u.text, u.launch === true)];
  }

  // A parked call rebuilt from the row, whose images did not survive the restart: a launch that never
  // started, or a message to the agent — the operator's: that is what nearly every one is, and its
  // triggers and helpers never ran.
  private replayOf(s: Session, text: string, launch: boolean): ParkedJob {
    const id = s.id;
    if (!launch) return { run: () => this.deliver(id, text, this.turnRunning(s) ? "follow_up" : "prompt", undefined, true), message: { text } };
    return {
      run: s.tester === true ? () => this.startTester(s, this.testerCwd(s), text, true) : () => this.relaunch(id, text),
      message: { text, kermanych: s.tester === true, launch: true },
    };
  }

  // «Надіслати ще раз»: the undelivered message goes the way it went before, waiting for a slot when
  // none is free. Another failure leaves it undelivered again, on the session this returns.
  async resendUndelivered(id: string): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    this.refuseRetiring(id);
    const u = s.undelivered;
    if (!u || this.resending.has(id) || s.archived || s.status === "merged") throw new Error("there is no undelivered message to send");
    const w = { at: Date.parse(u.at), jobs: this.undeliveredJobs(s, u), cut: false };
    this.attendMinionRun(id);
    if (this.setup?.running(id) || (this.countsForSlot(s) && !this.slotFree(s))) {
      // It waits like any message from here; a launch's row says so, so a restart launches it.
      this.dropUndelivered(id);
      if (u.launch) this.registry.updateSession(id, { status: "queued" });
      for (const j of w.jobs) this.park(id, j.run, j.message, w.at);
      this.resetLog(id);
    } else {
      this.resending.add(id);
      try {
        await this.runJobs(id, w, true);
      } finally {
        this.resending.delete(id);
      }
    }
    const after = this.registry.getSession(id);
    if (!after) throw new Error("session not found");
    return this.merge(after);
  }

  // «Прибрати»: the operator does not need the message sent any more. Or it is through.
  discardUndelivered(id: string): Session {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    this.dropUndelivered(id);
    this.resetLog(id);
    this.pushUpdate(id);
    return this.merge(this.registry.getSession(id) ?? s);
  }

  // The undelivered message as the log shows it: the operator's own row, marked, and why it did not
  // go. Synthesised where the log is built, so fixed ids are enough.
  private undeliveredEntries(s: Session): TranscriptEntry[] {
    const u = s.undelivered;
    if (!u) return [];
    const at = Date.parse(u.at);
    const images = this.undelivered.get(s.id)?.flatMap((j) => j.message?.images ?? []) ?? [];
    const gone = (u.images ?? 0) - images.length;
    const notice: Notice =
      gone > 0
        ? { text: `Повідомлення не доставлено: ${u.reason}. Зображення (${gone}) не пережили перезапуск — ще раз піде лише текст.`, code: "message_undelivered_images", params: { reason: u.reason, count: gone } }
        : { text: `Повідомлення не доставлено: ${u.reason}`, code: "message_undelivered", params: { reason: u.reason } };
    const row: TranscriptEntry = {
      kind: "user_text", id: "undelivered", at, text: u.text, undelivered: true,
      ...(images.length ? { images: images.map((i) => `data:${i.mimeType};base64,${i.data}`) } : {}),
      ...(s.tester ? { from: "kermanych" as const } : {}),
    };
    return [
      // A launch with no opening prompt (a chat promoted as it is) has nothing to show but the reason.
      ...(u.text.trim() || u.images ? [row] : []),
      { kind: "notice", id: "undelivered-reason", at, level: "error", text: notice.text, code: notice.code, params: notice.params },
    ];
  }

  // …at its own time in the conversation, so what came later stays below it.
  private withUndelivered(id: string, entries: TranscriptEntry[]): TranscriptEntry[] {
    const s = this.registry.getSession(id);
    if (!s?.undelivered) return entries;
    const rows = this.undeliveredEntries(s);
    const i = entries.findLastIndex((e) => e.at <= rows[0]!.at) + 1;
    return [...entries.slice(0, i), ...rows, ...entries.slice(i)];
  }

  // «Запустити зараз»: start a waiting session past the limit, this once.
  async runNow(id: string): Promise<Session> {
    if (!this.registry.getSession(id)) throw new Error("session not found");
    if (!this.waiting.has(id)) throw new Error("session is not waiting for a slot");
    if (this.setup?.running(id)) throw new Error("the worktree setup is still running — the agent starts once it ends");
    await this.runWaiter(id);
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.merge(s);
  }

  // App restart: the previous process's waiting sessions wait again, in their original order —
  // every agent row holding a pending prompt, plus a managed launch left `queued` that never got
  // a child (no session handle: one that had a child crashed mid-turn, and is not a launch to
  // repeat). A `queued` row is a parked launch, any other a parked message. A parked launch with
  // `schedule` is a scheduled run's and waits behind the operator again. An undelivered message
  // stays where it is: only the operator sends it — unless images were all it had.
  private restoreSlotQueue(): void {
    const queuedAt = this.registry.slotQueuedAt();
    const at = (s: Session) => queuedAt.get(s.id) ?? Date.parse(s.createdAt);
    const rows = this.registry.listSessions().filter((s) => {
      if (s.undelivered && !s.undelivered.text.trim() && !s.undelivered.launch) this.dropUndelivered(s.id);
      // A «Синергія» launch takes no slot, but waits here for a setup run again (decision 11).
      if ((!this.countsForSlot(s) && s.worktreeSetup?.state !== "running") || this.waiting.has(s.id) || this.managedClaude(s) || this.retiring.has(s.id)) return false;
      // A «Тестувальник» run waits with its whole opening prompt on the row (runTester parks it
      // with it); without one there is nothing to start it with.
      if (s.tester === true) return s.status === "queued" && !!s.pendingPrompt?.trim();
      // A managed message with no text (its images did not survive) has nothing to send; a
      // native one is its «Продовжити», a resume with no prompt.
      if (s.pendingPrompt !== undefined && !s.pendingPrompt.trim() && !s.native && s.status !== "queued") {
        this.registry.setPendingPrompt(s.id, undefined);
        return false;
      }
      if (s.pendingPrompt !== undefined) return true;
      return !s.native && s.status === "queued" && !s.ompSessionFile && (!s.worktree || !!s.worktreePath);
    });
    for (const s of rows.sort((a, b) => at(a) - at(b))) {
      const { run, message } = this.replayOf(s, s.pendingPrompt ?? s.task, s.tester === true || s.status === "queued");
      this.park(s.id, run, message, at(s), !!s.schedule && s.status === "queued");
    }
    // Started once the api listens, not here: a native harness is handed the api's port, and a
    // managed child its `kermanych` MCP server. The turns the restart cut join the queue then, when
    // every service has had its say about the run each belonged to.
    const start = () => {
      this.resumeCutTurns();
      this.drainSlots();
    };
    const server = this.http?.httpAdapter?.getHttpServer() as { listening?: boolean; once(e: "listening", cb: () => void): void } | undefined;
    if (server && !server.listening) server.once("listening", start);
    else start();
  }

  // ── Machine resource profile at spawn (decision 6) and the memory watchdog (decision 7) ──────

  // The profile's part of one managed spawn, spread into createRuntime opts at every site like
  // systemAppendOpts: the omp overlays (the project's skill library, then the machine limits —
  // later wins), and right after the spawn the renice plus the pid the watchdog will follow.
  // Every kind gets it, chats included; only agents count for slots. A «Посіпака» run also loses
  // its ask tool here through a third overlay, on its first spawn and on every wake alike
  // (docs/specs/2026-10-23-minion-auto-run.md, decision 9), and so does a scheduled run while it
  // is in flight (docs/specs/2026-11-06-scheduled-tasks.md, «Unattended») — once it ended and the
  // operator reopened it, it is an ordinary conversation again — and a «Тестування» run, which
  // never asks (docs/specs/2026-12-02-testing-scenarios.md, decision 10). The same rule withholds
  // `ask_decisions` («Анкета рішень», docs/specs/2026-12-02-decision-questionnaire.md, decision 3),
  // and so does a discussion branch: it runs with no tools at all, and its append says so. The
  // operator's machine-local switch withholds it from every session
  // (docs/specs/2026-12-02-decision-questionnaire-switch.md); systemAppendOpts then asks one
  // question per message. `hand_to_operator` («Крок для людини», docs/specs/2026-12-07-human-step.md,
  // decision 8) goes to the same sessions, whatever that switch says; `await_reply`
  // (docs/specs/2026-12-29-awaiting-reply.md) only to those whose question is marked (asksOperator).
  //
  // Every spawn also locks the session's secrets (docs/specs/2026-12-16-session-secrets.md): omp
  // runs with `secrets.enabled: "on"` and reads them from the session folder's `.omp/secrets.yml`
  // (lockSecrets), and the child's environment lets git push as the project's account.
  private async spawnOpts(id: string, cwd: string, skillsConfig: string | undefined): Promise<Pick<RuntimeLaunchOpts, "configPaths" | "onSpawn" | "hostTools" | "env">> {
    const row = this.registry.getSession(id);
    const unattended = this.unattended(id);
    const [overlay, secretsOn, locked] = await Promise.all([this.resources?.ompOverlay(cwd), secretsOverlay(), this.lockSecrets(row, cwd)]);
    const noAsk = unattended ? await noAskOverlay() : undefined;
    const configPaths = [skillsConfig, overlay, secretsOn, noAsk].filter((p): p is string => !!p);
    const operated = !unattended && row?.kind !== "discussion";
    const language = resolveLanguage(process.env.KERMANYCH_LANGUAGE, this.registry.getAuthSession()?.agentLanguage);
    const hostTools = operated
      ? [...(this.registry.getQuestionnaireSettings().enabled ? [askDecisionsTool(language)] : []), handToOperatorTool(language), ...(row && this.asksOperator(row) ? [awaitReplyTool(language)] : [])]
      : [];
    return {
      ...(configPaths.length ? { configPaths } : {}),
      ...(hostTools.length ? { hostTools } : {}),
      ...(Object.keys(locked.env).length ? { env: locked.env } : {}),
      onSpawn: (pid) => {
        this.resources?.renice(pid);
        // wireLive ran before start(), so this is the Live of the child just spawned.
        const l = this.map.get(id);
        if (!l) return;
        l.pid = pid;
        if (locked.labels?.length) l.live.hiddenSecrets = locked.labels;
        else delete l.live.hiddenSecrets;
        if (locked.skipped?.length) l.live.skippedSecrets = locked.skipped;
        else delete l.live.skippedSecrets;
      },
    };
  }

  // The repositories one spawn's secrets come from, each with the folder it is checked out in: a
  // multi-repo session's worktrees (its children's too), else the session's project in `cwd`.
  private secretRepos(row: Session, cwd: string): { project: Project; dir: string }[] {
    const cross = this.crossRepoEntries(row).entries;
    if (cross.length) return cross.map((e) => ({ project: e.project, dir: e.path }));
    const project = this.registry.listProjects().find((p) => p.id === row.projectId);
    return project ? [{ project, dir: cwd }] : [];
  }

  // The other workspace checkouts a session's system prompt lets it read (researchProjects): a
  // research chat's, a «Розслідування»'s, a «Перенесення фічі»'s. Their carried files' secrets are
  // within the agent's reach as much as its own project's; their push credentials and test
  // accounts are not, so only those files count.
  private readCheckouts(row: Session): Project[] {
    if (!readsWorkspace(row)) return [];
    const projects = this.registry.listProjects();
    const own = projects.find((p) => p.id === row.projectId);
    return own ? workspaceCheckouts(own, projects) : [];
  }

  // «Секрети під замком» for one spawn (docs/specs/2026-12-16-session-secrets.md): every secret
  // Kermanych put within the agent's reach goes into `<cwd>/.omp/secrets.yml` — the secret values
  // of each repository's carried files (and the variables its MCP servers take), its project's
  // `GIT_TOKEN`, its test accounts' passwords, the current token of the connected Git account it
  // works through — and each https `origin` whose project has a token or an account gets a
  // credential helper in the child's environment, so the agent never needs to read the token.
  // omp reads the list once, at its start: an account token renewed while the child runs is hidden
  // from its next start on (docs/specs/2026-12-31-mask-git-account-token.md, decision 2).
  // A value the repositories' tracked files already have, or a short word or number, is
  // left out (`screenSecrets`): a placeholder there would only garble the code the agent reads.
  // `labels`: what the card names, undefined when the file was not Kermanych's to write;
  // `skipped`: the values left out and why, only alongside `labels`.
  // Never throws: the agent starts either way.
  private async lockSecrets(row: Session | undefined, cwd: string): Promise<{ env: Record<string, string>; labels?: string[]; skipped?: SkippedSecret[] }> {
    if (!row || !cwd) return { env: {} };
    try {
      const secrets: SessionSecret[] = [];
      const repos: SecretRepo[] = [];
      const creds: OriginCredential[] = [];
      const own = this.secretRepos(row, cwd);
      for (const { project, dir } of own) {
        const carryFiles = project.carryFiles ?? [".env"];
        repos.push({ dir, carryFiles });
        const carried = carriedSecrets(dir, carryFiles, new Set(Object.keys(mcpLaunchEnv(dir))));
        // The bound checkout's token is the project's current one; the worktree's copy may be older.
        const token = (project.localRepoPath && (await this.projectGitToken(project.localRepoPath))) || carried.find((s) => s.label === "GIT_TOKEN")?.value.trim() || "";
        if (token) secrets.push({ label: "GIT_TOKEN", value: token });
        secrets.push(...carried);
        for (const a of this.registry.getTesterSettings(project.id).accounts) secrets.push({ label: `tester:${a.name}`, value: a.password });
        if (token) {
          const url = await this.worktree.originUrl(dir).catch(() => "");
          if (url) creds.push({ url, token, ...(project.gitProvider ? { provider: project.gitProvider } : {}) });
        }
      }
      for (const project of this.readCheckouts(row)) {
        const dir = project.localRepoPath;
        const carryFiles = project.carryFiles ?? [".env"];
        repos.push({ dir, carryFiles });
        secrets.push(...carriedSecrets(dir, carryFiles, new Set(Object.keys(mcpLaunchEnv(dir)))));
      }
      if (this.gitCredentials) secrets.push(...(await this.gitCredentials.accountSecrets(own)));
      rememberSecrets(secrets);
      const binding = this.browser?.bindingFor(row.id);
      if (this.gitCredentials && binding) creds.push(...(await this.gitCredentials.askCredentials(own, binding.url)));
      const { hidden, skipped } = await screenSecrets(secrets, repos);
      const labels = await writeSessionSecrets(cwd, hidden);
      return { env: originCredentialEnv(creds, process.env, binding?.token), ...(labels ? { labels, skipped } : {}) };
    } catch (err) {
      console.warn(`[supervisor] secrets of session ${row.id} not locked: ${(err as Error).message}`);
      return { env: {} };
    }
  }

  // The bound checkout of `projectId` when it is one of the session's repositories: its own
  // project, or another repository of a multi-repo task. The credential route's whole scope check.
  credentialRepo(s: Session, projectId: string): { repoPath: string } | undefined {
    const project = this.registry.listProjects().find((p) => p.id === projectId);
    if (!project?.localRepoPath) return undefined;
    const mine = s.projectId === projectId || this.crossRepoEntries(s).entries.some((e) => e.project.id === projectId);
    return mine ? { repoPath: project.localRepoPath } : undefined;
  }

  // A run no operator answers while it is in flight: «Посіпака», «Тестування», a scheduled run,
  // and «Ревізор» (docs/specs/2026-12-22-agent-team-workflow.md, decision 19).
  private unattended(id: string): boolean {
    const row = this.registry.getSession(id);
    return row?.minion === true || !!row?.testRun || this.scheduleRuns.has(id) || isReviewerSession(row);
  }

  // Whether a turn of this session that ends on a question waits for the operator's reply
  // («чекає відповіді», docs/specs/2026-12-29-awaiting-reply.md, decision 5): a managed session a
  // person drives and the operator tracks. Not an unattended run, a «Тестувальник», a research or
  // «Керманич» chat, a «Синергія» prototype — nor a native session, which Kermanych only watches.
  private asksOperator(s: Session): boolean {
    return !s.native && s.kind !== "chat" && !s.synergy && !s.tester && !this.unattended(s.id);
  }

  // The turn has settled: what it ends on waits for the operator — the agent's own `await_reply`,
  // else a closing question mark. Written before anything pushes the settled row, so the update
  // that says «done» already says what for. The turn a quitting app cuts asks nothing: it goes on.
  private settleReply(id: string, l: Live, row: Session | undefined): void {
    const asked = l.replyAsk;
    l.replyAsk = undefined;
    if (!row || this.destroyed || !this.asksOperator(row) || this.loopTurns.has(id) || this.ownTurns.has(id) || this.prAsked.has(id)) return;
    const text = asked ?? closingQuestion(finalReply(l.transcript)?.text ?? "");
    if (text) this.registry.setAwaitingReply(id, { text, since: new Date().toISOString() });
  }

  // The session waits for no reply any more: the operator answered, a new turn runs, or it was
  // stopped. True when it did.
  private clearReply(id: string): boolean {
    if (!this.registry.getSession(id)?.awaitingReply) return false;
    this.registry.setAwaitingReply(id, undefined);
    return true;
  }

  // «Відповідь не потрібна»: the operator has nothing to answer. The session stays as it is.
  dismissReply(id: string): Session {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (this.clearReply(id)) this.pushUpdate(id);
    return this.merge(this.registry.getSession(id)!);
  }

  // A row the removed managed claude-code backend ran: it cannot be continued in «Керманич».
  private managedClaude(s: Session): boolean {
    return !s.native && s.runtime !== undefined && s.runtime !== "omp";
  }

  // Called first in every managed spawn of an existing row, before any side effect.
  private refuseManagedClaude(s: Session): void {
    if (this.managedClaude(s))
      throw new CodedError("managed_claude_removed", "керований claude-code прибрано з Керманича — цю сесію не можна продовжити в режимі «Керманич»");
  }

  // start() plus the watchdog's baseline: what the child runs once it is ready (MCP servers,
  // workers, the Python kernel) is never a victim; what it starts later is a candidate. Bounded
  // like the chat pool's start: `limit` only abandons the promise, so every caller's catch stops
  // the child — the same catch that handles a failed start.
  private async startChild(id: string, rpc: AgentRuntime): Promise<void> {
    if (this.destroyed) throw new Error("Kermanych is quitting");
    const seconds = SupervisorService.START_TIMEOUT_MS / 1000;
    await limit(
      rpc.start(),
      SupervisorService.START_TIMEOUT_MS,
      new CodedError("omp_launch_timeout", `не вдалося запустити omp за ${seconds} с — перевірте, що команда omp доступна в PATH`, { seconds }),
    );
    const pid = this.map.get(id)?.pid;
    if (pid !== undefined) this.trackChild(id, pid);
    // One more resident child: the resident cap may stop an idle one.
    this.capResident();
  }

  private trackChild(id: string, pid: number): void {
    if (!this.watchdog || this.tracked.get(id) === pid) return;
    this.tracked.set(id, pid);
    this.watchdog.track(id, this.registry.getSession(id)?.name ?? id, pid);
  }

  // A native harness is tracked once it is up, not at its spawn: the first `changed` is the pty
  // spawn itself, before the harness started its MCP servers, and one before the harness is ready
  // says that a dialog of its start holds it. Any later one comes from its own hooks, so by then
  // the servers run and land in the baseline.
  private onNativeChange(id: string): void {
    const pid = this.native?.pid(id);
    if (pid === undefined) {
      this.nativeSpawned.delete(id);
      this.untrackChild(id);
    } else if (this.nativeSpawned.get(id) !== pid) {
      this.nativeSpawned.set(id, pid);
      // One more resident process, as in startChild.
      this.capResident();
    } else if (this.native?.isReady(id)) this.trackChild(id, pid);
  }

  // `pid`: untrack only if that process is still the tracked one — a restarted session's old
  // child reports its exit after the new one was already tracked.
  private untrackChild(id: string, pid?: number): void {
    if (!this.tracked.has(id) || (pid !== undefined && this.tracked.get(id) !== pid)) return;
    this.tracked.delete(id);
    this.watchdog?.untrack(id);
  }

  // Every watchdog finding goes to the UI; a killed command is also told to its agent, so it
  // knows why the command died and runs it smaller (the agent itself stays alive).
  private onMachineAlert(alert: MachineAlert): void {
    this.events.next({ type: "machine_alert", alert });
    if (!alert.killed || !alert.sessionId) return;
    const id = alert.sessionId;
    const command = alert.command ?? "";
    const rss = alert.rssBytes ?? 0;
    const size = rss >= 1024 ** 3 ? `${(rss / 1024 ** 3).toFixed(1)} GB` : `${Math.round(rss / 1024 ** 2)} MB`;
    void this.tellKilled(id, command, size).catch((err: unknown) =>
      console.warn(`[supervisor] could not tell session ${id} about the killed command: ${(err as Error).message}`),
    );
  }

  // Model-facing, so it is plain prose the agent acts on. Managed: a steer while the turn runs,
  // the next prompt otherwise (which takes a slot like any). Native: typed into the TUI, which
  // queues it behind a running turn.
  private async tellKilled(id: string, command: string, size: string): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) return;
    const text = `Команду \`${command}\` зупинено: на машині закінчилась пам'ять. Повтори її з меншою кількістю воркерів або частинами.`;
    if (s.native) {
      this.native?.typeRaw(id, text);
      return;
    }
    if (this.map.has(id))
      this.appendEntry(
        id,
        this.noticeEntry(
          { text: `Керманич зупинив команду \`${command}\` (${size}): на машині закінчилась пам'ять.`, code: "watchdog_killed", params: { command, size } },
          "warn",
        ),
      );
    await this.sendAsKermanych(id, text, this.turnRunning(s) ? "steer" : "prompt", { own: true });
  }

  // Every project lookup used to be an inline registry find plus a hand-rolled
  // throw (13 sites). These two helpers are that pair, and `boundProject` additionally
  // enforces Requirement 3: no local execution without a local binding.
  private project(projectId: string): Project {
    const project = this.registry.listProjects().find((p) => p.id === projectId);
    if (!project) throw new Error("project not found");
    return project;
  }

  private boundProject(projectId: string): Project {
    const project = this.project(projectId);
    if (!project.localRepoPath) throw new Error("project not bound");
    return project;
  }

  // ── Multi-repo sessions (docs/specs/2026-12-05-multi-repo-tasks.md) ──────────────────────────

  // The other repositories a session works in, each with its project: the session's own, or for
  // a discussion, review or tester the agent it forked from (`owner`). A repository whose project
  // is no longer bound here is left out: nothing on this machine can reach it.
  private linkedRepos(s: Session): { owner: Session; repos: { repo: SessionRepo; project: Project }[] } {
    const owner = s.extraRepos || !s.parentSessionId ? s : (this.registry.getSession(s.parentSessionId) ?? s);
    const projects = this.registry.listProjects();
    const repos = (owner.extraRepos ?? []).flatMap((repo) => {
      const project = projects.find((p) => p.id === repo.projectId);
      return project?.localRepoPath ? [{ repo, project }] : [];
    });
    return { owner, repos };
  }

  // The session folder of a multi-repo session, or of the agent a child forked from (decision 5):
  // where its agent starts and its «Файли» are rooted. Undefined for a single-repository session.
  private sessionFolder(s: Session): string | undefined {
    return sessionFolderOf(this.linkedRepos(s).owner);
  }

  // The repositories as the prompts name them (decision 6), all equal, each under its folder in
  // the session folder, with its project. Empty for a single-repository session, and for a
  // finished one (its worktrees are gone).
  private crossRepoEntries(s: Session): { branch: string; folder: string; entries: RepoEntry[] } {
    const { owner, repos } = this.linkedRepos(s);
    const folder = sessionFolderOf(owner);
    if (!folder) return { branch: owner.branch, folder: "", entries: [] };
    const g = this.registry.listProjects().find((p) => p.id === owner.projectId);
    const all = [
      ...(g && owner.worktreePath ? [{ project: g, path: owner.worktreePath, base: owner.baseBranch || g.defaultBranch }] : []),
      ...repos.filter((r) => r.repo.worktreePath).map(({ repo, project }) => ({ project, path: repo.worktreePath, base: repo.baseBranch })),
    ];
    return {
      branch: owner.branch,
      folder,
      entries: all.map(({ project, path, base }) => ({
        project,
        name: project.name,
        path,
        folder: basename(path),
        base: this.syncBaseOf(base),
        platform: project.platform,
        conventions: (project.conventions || "").trim() || PR_CONVENTIONS_FALLBACK,
      })),
    };
  }

  // What every spawn of a multi-repo session (and of its children) adds (decisions 5 and 6):
  // `--add-dir` for each repository's worktree, so omp loads that repository's own rules beside
  // the session folder's; `block`, the repositories' folders and roles, which also ends the
  // opening prompt; and `append` for the system prompt — the block, then the documentation policy
  // of every repository whose project has the switch on, each naming its repository's folder.
  // And what a session of any number of repositories gets of the rest of its workspace (decisions
  // 10–12): `copies`, the read-only copies, their directories added too, and `read`, the
  // paragraph that ends the system prompt. `kind`: what is being spawned, when it is not `s`
  // itself (a discussion forked from it).
  private async crossRepoSpawn(s: Session, kind: Session["kind"] = s.kind): Promise<{ addDirs?: string[]; block: string; append: string; read: string; copies: (ReadRepoEntry & { stale: boolean })[] }> {
    const { branch, folder, entries } = this.crossRepoEntries(s);
    const copies = await this.readCopies(s, kind);
    const block = entries.length ? reposBlock(branch, folder, entries) : "";
    const docs = entries.flatMap((e) => (e.project.docsRequired ? [docsPolicyAppend(docsPolicy(e.project.docsPolicy), e)] : []));
    const addDirs = [...entries.map((e) => e.path), ...copies.map((c) => c.path)];
    return { ...(addDirs.length ? { addDirs } : {}), block, append: [block, ...docs].filter(Boolean).join("\n\n"), read: readReposBlock(copies), copies };
  }

  // The rest of the workspace, for reading (decisions 10 and 11): the read-only copy of every
  // other project of the session's workspace bound on this machine — not of a repository the
  // session works in, and one per checkout. For every session Kermanych's own harness runs with
  // tools that can use it: not a native one, not a «Синергія» prototype, not a tool-less
  // discussion, and not a research chat, which reads the workspace its own way (researchProjects).
  // Each copy is refreshed first (WorktreeService.readCopy); one that cannot be made is left out,
  // and the spawn goes on without it.
  private async readCopies(s: Session, kind: Session["kind"]): Promise<(ReadRepoEntry & { stale: boolean })[]> {
    const { owner, repos } = this.linkedRepos(s);
    if (owner.native || owner.synergy || kind === "chat" || kind === "discussion") return [];
    const projects = this.registry.listProjects();
    const own = projects.find((p) => p.id === owner.projectId);
    if (!own?.workspaceId) return [];
    const seen = new Set([own.localRepoPath, ...repos.map((r) => r.project.localRepoPath)]);
    const others = projects.filter((p) => {
      if (p.workspaceId !== own.workspaceId || !p.localRepoPath || seen.has(p.localRepoPath)) return false;
      seen.add(p.localRepoPath);
      return true;
    });
    const copies = await Promise.all(
      others.map(async (p) => {
        try {
          const branch = p.defaultBranch || (await this.worktree.currentBranch(p.localRepoPath));
          const copy = await this.worktree.readCopy(p.localRepoPath, branch);
          return [{ name: p.name, ...(p.platform ? { platform: p.platform } : {}), branch, ...copy }];
        } catch (err) {
          console.warn(`[supervisor] no read-only copy of ${p.name} for session ${s.id}: ${(err as Error).message}`);
          return [];
        }
      }),
    );
    return copies.flat();
  }

  // The repository of a multi-repo session that is a checkout of `projectId`, as the prompts name
  // it; undefined for a single-repository session, whose prompts need no repository named.
  private repoEntry(s: Session, projectId: string): RepoEntry | undefined {
    return this.crossRepoEntries(s).entries.find((e) => e.project.id === projectId);
  }

  // The local row of a cloud project, refreshed from the cloud while we are demonstrably online
  // (D1: the local row is the binding AND the offline config cache).
  private cacheCloudConfig(localId: string, c: CloudProject): Project {
    return this.registry.patchProject(localId, {
      name: c.name,
      color: c.color,
      platform: c.platform ?? null,
      gitProvider: c.gitProvider ?? null,
      carryFiles: c.carryFiles,
      docsRequired: c.docsRequired,
      docsPolicy: c.docsPolicy,
      defaultBranch: c.defaultBranch,
      defaultModel: c.defaultModel,
      defaultEffort: c.defaultEffort,
      conventions: c.conventions,
    });
  }

  // The other repositories a multi-repo card names (decisions 1–3), checked before any git: each
  // is a project of the card's own workspace that the cloud still has, bound on this machine. Its
  // local row is refreshed like the card's own project's, and its base is its own default branch,
  // else the branch its checkout is on — the card's `branch` is the base of a single repository.
  private async taskRepos(task: Task, own: CloudProject | undefined, cloud: CloudProject[]): Promise<{ project: Project; repo: SessionRepo }[]> {
    const out: { project: Project; repo: SessionRepo }[] = [];
    for (const id of new Set(task.linkedProjectIds ?? [])) {
      if (id === task.projectId) continue;
      const row = cloud.find((p) => p.id === id);
      const local = this.registry.listProjects().find((p) => p.id === id);
      const name = row?.name ?? local?.name ?? id;
      if (!row || !own || row.workspaceId !== own.workspaceId)
        throw new CodedError("repo_other_workspace", `Проєкт «${name}» не належить воркспейсу цієї задачі — приберіть його з поля «Репозиторії».`, { project: name });
      if (!local?.localRepoPath)
        throw new CodedError("repo_not_bound", `Репозиторій «${name}» не прив'язано на цій машині — прив'яжіть його теку або приберіть його із задачі.`, { project: name });
      const project = this.cacheCloudConfig(local.id, row);
      const baseBranch = project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath)) || undefined;
      out.push({ project, repo: { projectId: id, worktreePath: "", ...(baseBranch ? { baseBranch } : {}) } });
    }
    return out;
  }

  async removeProject(id: string): Promise<void> {
    for (const s of this.registry.listSessions(id)) await this.deleteSession(s.id);
    // «Тестування»'s testing copies go with their previews (docs/specs/2026-12-02-testing-scenarios.md);
    // their run sessions went above with the rest.
    const repo = this.registry.listProjects().find((p) => p.id === id)?.localRepoPath;
    for (const c of this.registry.listTestingCopies(id)) {
      await this.preview?.forget(c.id);
      if (repo) await this.worktree.removeWorktree(repo, c.worktreePath);
    }
    // Its read-only copy goes too (docs/specs/2026-12-05-multi-repo-tasks.md, decision 11),
    // unless another project is bound to the same checkout.
    if (repo && !this.registry.listProjects().some((p) => p.id !== id && p.localRepoPath === repo))
      await this.worktree.removeReadCopy(repo).catch((err: unknown) => console.warn(`[supervisor] could not remove the read-only copy of ${repo}: ${(err as Error).message}`));
    this.registry.removeProject(id);
    this.events.next({ type: "project_removed", projectId: id });
  }

  // `body` is a raw request body: only the fields of ProjectPatch reach the registry, which would
  // take any other too — above all `localRepoPath`, which only bindProject may set, after its check.
  async updateProject(id: string, body: ProjectPatch): Promise<Project> {
    let patch: ProjectPatch = Object.fromEntries(Object.entries(body).filter(([k]) => Object.hasOwn(PROJECT_PATCH_FIELDS, k)));
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Error("project name cannot be empty");
      patch = { ...patch, name };
    }
    const project = this.registry.patchProject(id, patch);
    this.events.next({ type: "project_update", project });
    return project;
  }

  // This machine's manual binding (Requirement 3). Kermanych never clones: the path must
  // already be a git repo, and each developer binds their own checkout.
  async bindProject(id: string, localRepoPath: string): Promise<Project> {
    const path = localRepoPath.trim();
    if (!path) throw new Error("local repo path cannot be empty");
    if (!(await this.worktree.isGitRepo(path))) throw new Error("local repo path is not a git repo");
    const project = this.registry.patchProject(id, { localRepoPath: path });
    this.events.next({ type: "project_update", project });
    return project;
  }

  // Refresh the offline config cache from cloud reads (design D1). `prune` is opt-in and
  // only the UI's full-list refresh passes it; even then a row that still owns local
  // sessions survives as an orphan, because dropping it would cascade-delete a
  // developer's worktrees over a transient RLS/network hiccup.
  async syncProjects(cloud: CloudProject[], prune = false): Promise<Project[]> {
    for (const c of cloud) {
      const project = this.registry.upsertProject({
        id: c.id,
        workspaceId: c.workspaceId,
        name: c.name,
        color: c.color,
        platform: c.platform,
        gitProvider: c.gitProvider,
        carryFiles: c.carryFiles,
        docFolders: c.docFolders,
        docsRequired: c.docsRequired,
        docsPolicy: c.docsPolicy,
        defaultBranch: c.defaultBranch,
        defaultModel: c.defaultModel,
        defaultEffort: c.defaultEffort,
        conventions: c.conventions,
      });
      this.events.next({ type: "project_update", project });
      // A platform switch stops the previews whose kind no longer fits (decision 9; mobile
      // decision 8): a web preview on a back-end or Mobile project, a device on any other.
      await this.preview?.stopUnfit(project.id, project.platform);
    }
    if (prune) {
      const known = new Set(cloud.map((c) => c.id));
      for (const p of this.registry.listProjects()) {
        if (known.has(p.id) || this.registry.listSessions(p.id).length) continue;
        this.registry.removeProject(p.id);
        this.events.next({ type: "project_removed", projectId: p.id });
      }
    }
    return this.registry.listProjects();
  }

  // Branch list for the bound repo, used by the project-settings default-branch picker and
  // the worktree fork-base picker in the UI.
  async projectBranches(projectId: string): Promise<{ branches: string[]; current: string; default: string | null }> {
    const project = this.boundProject(projectId);
    const [branches, current] = await Promise.all([
      this.worktree.listBranches(project.localRepoPath),
      this.worktree.currentBranch(project.localRepoPath),
    ]);
    return { branches, current, default: project.defaultBranch ?? null };
  }

  // Footer git pull for the bound project's current branch. Returns git's { ok, out } as-is
  // (a failed pull is not an exception — the UI shows the output either way); an unbound
  // project throws via boundProject and surfaces as a 400.
  async projectPull(projectId: string): Promise<{ ok: boolean; out: string }> {
    return this.worktree.pull(this.boundProject(projectId).localRepoPath);
  }

  // The sidebar row menu's «Відкрити в редакторі» / «Показати теку» for the bound repo
  // (docs/specs/2026-12-12-sidebar-item-menu.md). Unbound throws like projectPull; a missing
  // binary rejects with a sentence the UI toasts.
  async openProjectFolder(projectId: string, target: OpenFolderTarget): Promise<{ ok: true }> {
    await openFolder(this.boundProject(projectId).localRepoPath, target);
    return { ok: true };
  }

  // The footer's git read-out for the bound repo: the branch it is on (`""` on a detached
  // HEAD) and how many upstream commits the footer Pull would bring into it; `fetch`
  // refreshes the remote-tracking ref first. Unbound throws like projectPull.
  async projectIncoming(projectId: string, fetch: boolean): Promise<{ behind: number; branch: string }> {
    const repo = this.boundProject(projectId).localRepoPath;
    const [behind, branch] = await Promise.all([this.worktree.incoming(repo, fetch), this.worktree.currentBranch(repo)]);
    return { behind, branch };
  }

  // The docs preview reads files from a folder the project PUBLISHED (project.docFolders)
  // inside its bound local checkout. Two guards before any disk access: the project must be
  // bound (boundProject throws otherwise), and `folder` must be one the project actually
  // published — a client may not read an arbitrary directory by naming it here. `folder` is
  // also checked for a `..`/absolute escape; `path`, and a symlink out of the folder or the
  // repository, are guarded by the WorktreeService docs readers this root is for. Public because
  // the doc indexer takes its folders from here, so it never opens a second path into the checkout.
  docsRoot(projectId: string, folder: string): DocsRoot {
    const project = this.boundProject(projectId);
    const f = folder.trim();
    if (f.startsWith("/") || /^[a-zA-Z]:/.test(f) || f.split(/[\\/]/).includes("..")) {
      throw new Error("invalid doc folder");
    }
    if (!(project.docFolders ?? []).includes(f)) throw new Error("unknown doc folder");
    return { repo: project.localRepoPath, dir: join(project.localRepoPath, f) };
  }

  async docsTree(projectId: string, folder: string, path: string): Promise<TreeEntry[]> {
    try {
      return await this.worktree.listDocs(this.docsRoot(projectId, folder), path);
    } catch (err) {
      // A configured folder absent from THIS checkout, or one a symlink takes out of the
      // repository, is an empty listing, not an error; the validation errors above still propagate.
      if (err instanceof Error && /unknown doc folder|invalid doc folder|project not bound|invalid path/.test(err.message)) throw err;
      return [];
    }
  }

  async docsFile(projectId: string, folder: string, path: string): Promise<FileContent> {
    return this.worktree.readDoc(this.docsRoot(projectId, folder), path);
  }

  async docsRaw(projectId: string, folder: string, path: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    return this.worktree.readDocBytes(this.docsRoot(projectId, folder), path);
  }

  // Launch a CLOUD task on this machine. The cloud decides who may run a task (assignee +
  // atomic claim) and owns the project config; SQLite owns where the repo lives locally.
  // From `registry.createSession` onward this is byte-for-byte the ordinary launch path, so
  // a task-born session behaves exactly like a locally created one — including offline.
  // `native` launches the card as a native session of that harness: the task text alone is its
  // first prompt, and model, effort and images stay with the harness's own UI.
  // `servers`: a «Розслідування» card's MCP servers the operator ticked in «Доступ до даних»
  // (docs/specs/2026-12-14-investigation-card.md, decisions 6 and 13); absent means every server
  // of the repository. Ignored for any other card.
  async createSessionFromTask(taskId: string, userId: string, images?: ImageInput[], native?: NativeHarness, servers?: readonly string[]): Promise<Session> {
    if (native && images?.length) throw nativeUnsupported();
    if (native) this.requireNative();
    const client = this.auth.cloudClient();

    const task = await getTask(client, taskId);
    if (!task) throw new Error("task not found");
    if (task.assigneeId && task.assigneeId !== userId) throw new Error("task assigned to someone else");
    // A card that continues a «Синергія» prototype runs only in «Керманич»: its opening prompt is
    // the «Імплементувати Синергію» instruction (docs/specs/2026-11-09-merge-design-into-synergy.md).
    if (native && task.synergyBranch) throw nativeUnsupported();
    // A «Розслідування» relies on omp's tool restriction (decision 5), and starts only when every
    // ticked server answers on this machine (decision 6) — checked before the claim, so a refusal
    // leaves the card as it was.
    const investigation = isInvestigationCard(task) ? await this.investigationGate(task, native, servers) : undefined;
    // A «Перенесення фічі» relies on omp's tool restriction and Kermanych's guide tool
    // (docs/specs/2026-12-15-feature-port-guide.md): refused before the claim, like the investigation.
    if (native && isFeaturePortCard(task)) throw new CodedError("feature_port_native", "Перенесення фічі працює лише в режимі «Керманич».");
    // A «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) works through Kermanych's tools on
    // the findings chosen on this machine; another one has neither.
    if (isFindingsTriageCard(task)) {
      if (native) throw new CodedError("findings_triage_native", "Розбір знахідок працює лише в режимі «Керманич».");
      if (!this.registry.triageRun(taskId)) throw new CodedError("findings_triage_elsewhere", "Знахідки для цього розбору вибрано на іншій машині — запустіть новий розбір у «Знахідках».");
    }

    // A second launch of a running card mints a second worktree and a second omp child
    // bound to the same taskId; both would then mirror status for it and the board would
    // flap between them. Two checks, because neither alone is enough: the cloud status
    // covers a session running on ANOTHER machine, the local scan covers THIS one, whose
    // status push may not have landed yet. Terminal and backlog cards stay launchable —
    // retrying an errored or stopped task is the point of the board. A card paused on the plan's
    // usage limit is still being worked on (docs/specs/2026-12-03-usage-limit-pause.md).
    if (UNFINISHED_STATUSES.includes(task.status)) throw new Error("task is already running");
    if (this.runsTask(taskId)) throw new Error("task is already running");
    // The launch claim (docs/specs/2026-10-23-minion-auto-run.md, decision 7): `queued` and the
    // assignee in one UPDATE guarded by the status just read, so a ▶ here and «Посіпака» on
    // another machine cannot both start the card. A lost race is not a DB error, it is zero
    // updated rows — hence `undefined` rather than a throw — and the card as it is now says why.
    const won = await claimTaskForLaunch(client, taskId, userId, task.status);
    if (!won) {
      const now = await getTask(client, taskId).catch(() => undefined);
      throw new Error(now && UNFINISHED_STATUSES.includes(now.status) ? "task is already running" : "task already claimed");
    }
    try {
      return await this.launchTask(task, userId, { images, native, ...(investigation ? { investigation } : {}) });
    } catch (err) {
      // A launch that never started must not leave the card `queued`, nor pinned to whoever
      // failed to start it. The previous status comes back first; the assignee is cleared only
      // when this launch took it — a pre-existing assignment is somebody's deliberate state.
      await releaseLaunchClaim(client, taskId, { status: task.status, assigneeId: task.assigneeId }).catch((e: unknown) =>
        console.warn(`[supervisor] could not release the claim on task ${taskId}: ${(e as Error).message}`),
      );
      throw err;
    }
  }

  // The «Розслідування» gate (docs/specs/2026-12-14-investigation-card.md, decisions 5–7): omp only,
  // a repository with MCP servers, and every ticked server answering its check on this machine —
  // reusing the form's checks of a moment ago (McpService.gate). Coded refusals, so the form shows
  // them in the operator's locale. Answers the servers with the tools each check listed, for the
  // investigator's instruction.
  private async investigationGate(task: Task, native: NativeHarness | undefined, ticked: readonly string[] | undefined): Promise<{ servers: InvestigationServer[] }> {
    if (native) throw new CodedError("investigation_native", "Розслідування працює лише в режимі «Керманич».");
    const project = this.boundProject(task.projectId);
    const all = this.mcp ? await this.mcp.rootServerNames(project.id) : [];
    const names = (ticked ?? all).filter((n) => all.includes(n));
    if (!names.length)
      throw new CodedError(
        "investigation_no_servers",
        `У «${project.name}» немає відмічених MCP-серверів — розслідуванню нема звідки брати дані. Додайте сервер у «ШІ-команда → MCP-сервери» або виберіть інший репозиторій.`,
        { project: project.name },
      );
    const results = await this.mcp!.gate(project.id, names);
    const refused = gateRefusals(names, results);
    if (refused.length) {
      const reason = (r: GateRefusal) => {
        if (r.auth) return "потрібен вхід (OAuth)";
        if (!r.token) return r.error;
        return r.token.var
          ? `сервер відхилив токен із ${r.token.var}, замініть його значення в .env`
          : "сервер відхилив токен у заголовку Authorization, замініть його в описі сервера або в .env, якщо заголовок бере значення зі змінних";
      };
      const all = refused.map((r) => `${r.name}: ${reason(r)}`).join("; ");
      // The ones waiting for a sign-in or a new token go without prose: the UI words both in its locale.
      const servers = refused.filter((r) => !r.auth && !r.token).map((r) => `${r.name}: ${r.error}`).join("; ");
      const oauth = refused.filter((r) => r.auth).map((r) => r.name).join(", ");
      const tokens = refused.flatMap((r) => (r.token ? [`${r.name}=${r.token.var ?? ""}`] : [])).join(", ");
      throw new CodedError("investigation_access", `Не всі відмічені MCP-сервери відповідають: ${all}.`, {
        servers,
        ...(oauth ? { oauth } : {}),
        ...(tokens ? { tokens } : {}),
      });
    }
    return {
      servers: names.map((name) => {
        const r = results[name];
        return { name, tools: r?.ok ? r.tools.map((t) => t.name) : [] };
      }),
    };
  }

  // Where a project's checkout stands against the base its environment runs (decision 3): the
  // project's default branch, else the branch the checkout is on (then the drift is against its
  // own origin). For the form's warning line and the investigator's opening.
  async checkoutState(projectId: string): Promise<CheckoutState> {
    const project = this.boundProject(projectId);
    const base = project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath)) || undefined;
    return this.worktree.checkoutState(project.localRepoPath, base);
  }

  // «Посіпака» starts a card it has just claimed (MinionService, which also checked the cap and
  // the slot, and releases the claim when this throws). The ordinary task launch with four
  // differences (docs/specs/2026-10-23-minion-auto-run.md, decision 9): the row is a minion run,
  // it always gets a worktree, it is never native, and it starts at once instead of queueing for
  // a slot. Its opening prompt is the minion's instruction (openingPrompt).
  launchMinion(task: Task, userId: string): Promise<Session> {
    return this.launchTask(task, userId, { minion: true });
  }

  // A scheduled agent run in a project (docs/specs/2026-11-06-scheduled-tasks.md): ScheduleService
  // filed and claimed the hidden card and deletes it when this throws. The ordinary task launch
  // with these differences: the row is stamped with its task, it always gets a worktree, it is
  // never native, deep analysis or a «Синергія» continuation, its opening prompt is the scheduled-run instruction
  // (openingPrompt), and it runs without the ask tool under the minion's time cap. Unlike the
  // minion it takes a slot like any launch and waits in the queue when none is free.
  launchScheduled(task: Task, userId: string, schedule: { id: string; name: string }): Promise<Session> {
    return this.launchTask(task, userId, { schedule });
  }

  // The one launch of a claimed card, shared by the operator's ▶, the minion and the scheduler:
  // the binding, the project refresh, the launch parameters, the row, and its removal when the
  // launch fails.
  private async launchTask(
    task: Task,
    userId: string,
    opts: { images?: ImageInput[]; native?: NativeHarness; minion?: boolean; schedule?: { id: string; name: string }; investigation?: { servers: InvestigationServer[] } },
  ): Promise<Session> {
    const { images, schedule } = opts;
    const native = schedule ? undefined : opts.native;
    // Everything a minion run leaves out, a scheduled run leaves out too.
    const minion = opts.minion === true;
    const unattended = minion || !!schedule;
    // A «Розслідування» (docs/specs/2026-12-14-investigation-card.md): no worktree, no branch, one
    // repository; the gate already passed in createSessionFromTask. Never unattended.
    const investigation = unattended ? undefined : opts.investigation;
    // A «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decision 2) reads the checkout the
    // same way: no worktree, no branch, one repository. Never unattended: «Посіпака» skips the kind.
    const featurePort = !unattended && isFeaturePortCard(task);
    const readOnly = !!investigation || featurePort;
    const client = this.auth.cloudClient();
    const local = this.registry.listProjects().find((p) => p.id === task.projectId);
    if (!local?.localRepoPath) throw new Error("project not bound");

    // D1: the local row is the binding AND the offline config cache. Refresh it while we
    // are demonstrably online, so the next launch of this project needs no network at all.
    const cloudProjects = await listProjects(client);
    const cloudProject = cloudProjects.find((p) => p.id === task.projectId);
    const project = cloudProject ? this.cacheCloudConfig(local.id, cloudProject) : local;
    // The refresh may be the first to see a platform switch (decision 9; mobile decision 8).
    await this.preview?.stopUnfit(project.id, project.platform);

    // The board stores launch params as free text; validate them against the local
    // vocabularies instead of casting, so a bad card cannot produce a bogus branch prefix.
    // A card «Задача →» filed from «Синергія» (docs/specs/2026-11-09-merge-design-into-synergy.md,
    // decision 5) continues the prototype's pushed branch: always in a worktree, no new branch and
    // no naming call, the base the card names for the pull request. Never unattended: «Посіпака»
    // skips such cards, and an unattended run of one would be an ordinary launch.
    const synergyBranch = unattended ? undefined : task.synergyBranch?.trim() || undefined;
    if (synergyBranch && (!synergyBranch.startsWith("synergy/") || !isGitBranchName(synergyBranch)))
      throw new Error(`the card names an invalid «Синергія» branch: ${synergyBranch}`);
    if (synergyBranch && this.registry.listSessions(project.id).some((x) => x.branch === synergyBranch))
      throw new Error(`branch ${synergyBranch} is already open in another session on this machine`);
    // A multi-repo card (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 1–3): its other
    // repositories, checked now so a refused launch leaves no git behind — a scheduled run's too,
    // when its task names several projects (docs/specs/2026-12-22-schedule-projects-and-form.md,
    // decision 2). Never for a «Синергія» continuation, and never native: the session folder is an
    // omp launch.
    const linked = synergyBranch || readOnly ? [] : await this.taskRepos(task, cloudProject, cloudProjects);
    if (linked.length && native) throw nativeUnsupported();
    const prefix: BranchPrefix = synergyBranch
      ? "synergy"
      : (BRANCH_PREFIXES as readonly string[]).includes(task.prefix ?? "")
        ? (task.prefix as BranchPrefix)
        : "feature";

    // A shared card must never commandeer another developer's checkout, which is what the
    // hardcoded `true` here used to guarantee. The in-place option is personal, so it
    // survives exactly for the person who filed the card — for anybody else the card is
    // isolated, whatever it says. A minion or scheduled run is always isolated: the operator
    // works in that checkout.
    // A multi-repo card always gets worktrees: its session folder holds one per repository.
    const inPlace = !linked.length && !synergyBranch && !unattended && task.worktree === false && task.createdBy === userId;
    // An investigation or a feature port reads the checkout as it is (decision 2): no branch, so none
    // of the in-place guards — it neither switches the checkout's branch nor commits.
    const worktree = !inPlace && !readOnly;

    const { branch, baseBranch } = readOnly
      ? { branch: "", baseBranch: undefined }
      : synergyBranch
        ? {
            branch: synergyBranch,
            baseBranch: task.branch || project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath)) || undefined,
          }
        : await this.resolveLaunchParams(
            project,
            { title: task.title, description: task.description, branchSlug: task.branchSlug },
            prefix,
            worktree,
            undefined,
            // The card's `branch` is the base of ONE repository: each repository of a multi-repo
            // card forks from its own default branch (decision 3).
            linked.length ? project.defaultBranch : (task.branch ?? project.defaultBranch),
            linked.map((l) => l.project),
          );
    const runtime = native ?? "omp";
    // A model the omp catalog no longer offers is dropped so omp uses its own default; an
    // unreadable catalog keeps the id untouched. A native session carries neither model nor
    // effort: the harness's own `/model` owns them.
    const model = native ? undefined : await this.models.validModel(task.model);
    // The «Імплементувати Синергію» instruction around the card's text (the brief «Задача →»
    // wrote, perhaps edited), rendered here and sent as the whole first prompt, so a launch parked
    // for a slot replays it as is. Skills resolve from the operator's checkout: the worktree does
    // not exist yet.
    let firstPrompt: string | undefined;
    if (synergyBranch) {
      const { template, block } = await this.agentPrompt(project.id, SYNERGY_IMPLEMENT_AGENT_ID, project.localRepoPath);
      const brief = task.description?.trim() || task.title;
      firstPrompt = renderInstruction(agentById(SYNERGY_IMPLEMENT_AGENT_ID)!, { branch, base: baseBranch ?? "HEAD", brief }, template).trimEnd() + block;
    }
    // A card filed from a document (docs/specs/2026-12-05-multi-repo-tasks.md, decision 14): where
    // that document and the code it describes are now ends the opening prompt. Part of the
    // prompt itself, so a launch parked for a slot replays it. Not for a native harness, which
    // gets no read-only copies to look in.
    else if (task.source?.length && !native)
      firstPrompt = `${task.description ?? task.title}\n\n${await this.taskSourceNote(task.source, [project, ...linked.map((l) => l.project)])}`;
    const session = this.registry.createSession({
      projectId: project.id,
      taskId: task.id,
      name: task.title,
      task: task.description ?? task.title,
      worktreePath: "",
      branch,
      worktree,
      baseBranch,
      model,
      // Unvalidated free-text, exactly like `effort`: omp clamps what it accepts.
      effort: native ? undefined : task.effort,
      ...(readOnly ? {} : { prefix }),
      runtime,
      ...(native ? { native: true } : {}),
      // A «Глибокий аналіз» card opens with the wrapped prompt (launch → openingPrompt). The
      // minion never takes one: that agent interviews a person.
      ...(task.deepAnalysis && !unattended && !readOnly ? { deepAnalysis: true } : {}),
      // A «Маркетолог» card opens with the marketer's instruction (docs/specs/2026-12-02-marketer-
      // agent.md). Neither the minion nor a scheduled run takes one: it may interview a person.
      ...(task.marketer && !unattended && !readOnly ? { marketer: true } : {}),
      // A «Розслідування» opens with the investigator's instruction and reads only (decision 4).
      ...(investigation ? { investigation: true } : {}),
      // A «Перенесення фічі» opens with the `port-guide` instruction and reads only.
      ...(featurePort ? { featurePort: true } : {}),
      // The project's worktree setup card (docs/specs/2026-12-03-project-worktree-setup.md, decision
      // 2) opens with its own instruction. Never unattended: «Посіпака» does not take it.
      ...(task.kind === WORKTREE_SETUP_CARD_KIND && !unattended ? { worktreeConfig: true } : {}),
      // A «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) reads its worktree, the base as
      // it is now, and opens with its own instruction. «Посіпака» does not take it.
      ...(isFindingsTriageCard(task) && !unattended ? { findingsTriage: true } : {}),
      ...(minion ? { minion: true } : {}),
      // A minion run of a finding card carries the kind for its opening prompt (decision 14).
      ...(minion && task.findingKind ? { findingKind: task.findingKind } : {}),
      ...(schedule ? { schedule } : {}),
      // «Оцінка vs факт» compares the estimate that stood before the agent started
      // (docs/specs/2026-11-09-task-estimate.md, decision 3), so it is taken from the card now.
      ...(task.estimateMinutes ? { estimateMinutes: task.estimateMinutes } : {}),
      ...(linked.length ? { extraRepos: linked.map((l) => l.repo) } : {}),
    });
    if (minion) this.minionRuns.set(session.id, { phase: "work", starting: true });
    if (schedule) this.scheduleRuns.set(session.id, { scheduleId: schedule.id, starting: true });
    if (investigation) this.investigationServers.set(session.id, investigation.servers);
    this.taskLaunches.add(session.id);
    try {
      const launched = await this.launch(session, project, {
        images,
        ...(minion ? { direct: true } : {}),
        ...(synergyBranch ? { continueBranch: true } : {}),
        ...(firstPrompt ? { firstPrompt } : {}),
      });
      const run = this.minionRuns.get(session.id);
      if (run) run.starting = false;
      const scheduled = this.scheduleRuns.get(session.id);
      if (scheduled) scheduled.starting = false;
      this.saveMinionRun(session.id);
      this.saveScheduleRun(session.id);
      this.taskLaunches.delete(session.id);
      this.pushUpdate(session.id);
      return launched;
    } catch (err) {
      this.taskLaunches.delete(session.id);
      this.forgetMinionRun(session.id);
      this.forgetScheduleRun(session.id);
      this.browser?.revoke(session.id);
      this.registry.removeSession(session.id);
      this.investigationServers.delete(session.id);
      this.events.next({ type: "session_removed", sessionId: session.id });
      throw err;
    }
  }


  // A research session («Дослідження», docs/specs/2026-11-16-research-mode.md): an instant,
  // git-free omp conversation in the project dir that reads the code of the workspace's projects
  // and searches the web, never writes. No branch, no worktree, no opening prompt, and no child
  // yet: the operator's first message starts it, the way a message wakes any dormant session
  // (liveOrResume → doResume, which spawns a chat with its tools and finds no file to reload) —
  // a research opened and left costs no omp process (docs/specs/2026-12-17-performance-16gb.md,
  // decision 2). It can later be promoted (forked) into a real agent, so a research becomes real
  // work without losing context.
  async createChat(projectId: string): Promise<Session> {
    this.boundProject(projectId);
    const n = this.registry.listSessions(projectId).filter((s) => s.kind === "chat").length + 1;
    const session = this.registry.createSession({
      projectId, name: researchSessionName(this.registry.getUiLocale(), n), task: "", worktreePath: "", branch: "",
      worktree: false, kind: "chat", status: "done", runtime: "omp",
    });
    this.pushUpdate(session.id);
    return this.merge(session);
  }

  // Mature a chat into a real agent IN PLACE: the same row — same id, same conversation, same
  // board entry — grows a branch and a worktree, forks its omp conversation into that worktree
  // with the full toolset, and is immediately told to build what was just discussed. One thing
  // that goes from "we're talking about it" to "it's being built"; there is no second row and
  // nothing to fill in, so the operator's click is the whole ceremony. The card decides the rest
  // (docs/specs/2026-11-16-research-mode.md, decision 7): its project is where the agent works —
  // a research may hand its work to another bound project of the workspace — and a «Глибокий
  // аналіз» card opens with the deep-analysis wrapper instead of the `promote` instruction.
  async promoteChatToAgent(chatId: string, taskId: string): Promise<Session> {
    const chat = this.registry.getSession(chatId);
    if (!chat) throw new Error("session not found");
    if (chat.kind !== "chat") throw new Error("not a chat session");
    // Promotion forks the conversation into a new worktree; a native harness has no fork.
    if (chat.native) throw nativeUnsupported();
    this.refuseManagedClaude(chat);

    // The fork reads the chat's omp session FILE, the same handle branchSession reads.
    let forkHandle = chat.ompSessionFile;
    if (!forkHandle) {
      await this.refreshState(chatId);
      forkHandle = this.registry.getSession(chatId)?.ompSessionFile;
    }
    if (!forkHandle)
      throw new Error("chat has no omp session yet — send a message before starting implementation");

    const live = this.map.get(chatId);
    if (live && (live.state.status === "thinking" || live.state.status === "tool"))
      throw new Error("wait for the chat to finish its turn before starting implementation");

    const card = await getTask(this.auth.cloudClient(), taskId);
    if (!card) throw new Error("task not found");
    const project = this.boundProject(card.projectId);
    const deepAnalysis = card.deepAnalysis;

    // Everything the launcher used to ask for is derived: the chat's opening message is the
    // task, its first line the name, and the rest are the target project's defaults.
    const name = taskNameFromText(chat.task) || chat.name;
    const { branch, baseBranch } = await this.resolveLaunchParams(project, { title: name, description: chat.task }, "feature", true, chatId);
    // A deep-analysis row gets this ask wrapped by openingPrompt (the wrapper plus the resolved
    // skill), exactly like a deep-analysis card launched from the board.
    let prompt = DEEP_ANALYSIS_PROMOTE_ASK;
    if (!deepAnalysis) {
      const { template, block } = await this.agentPrompt(project.id, "promote", project.localRepoPath);
      prompt = renderInstruction(agentById("promote")!, { branch }, template) + block;
    }

    // The read-only child must die before the worktree one takes over this row's event stream.
    if (live) {
      this.stopPoll(live);
      await live.rpc.stop().catch(() => {});
      this.map.delete(chatId);
      this.toolDetails.dropSession(chatId);
      this.skillLabels.delete(chatId);
    }
    // The cloud identity arrives with the promotion: the caller mints the card — the UI on
    // the human path, the supervisor itself for a trigger-driven promotion — and hands the id
    // over here. It is stamped by the SAME write that turns the row into an agent, and still
    // BEFORE the launch, so a running agent always carries it and the board can see it. Not
    // earlier: CloudSyncService mirrors any session that carries a taskId, so a row that is
    // (or becomes) a chat again must not hold the link — otherwise every later chat turn
    // would flip an orphaned card to done/thinking on the shared board. A throw before this
    // point therefore never links the chat at all, and the catch below unlinks it again.
    // The project moves (and the deep-analysis flag lands) in that same write, so the row never
    // sits in one project while its worktree is in another.
    const session = this.registry.updateSession(chatId, {
      taskId, projectId: project.id, name, kind: "agent", worktree: true, branch, baseBranch, worktreePath: "", prefix: "feature", status: "queued",
      ...(deepAnalysis ? { deepAnalysis: true } : {}),
    });
    try {
      return await this.launch(session, project, { fork: forkHandle, firstPrompt: prompt });
    } catch (err) {
      // Back to being a chat of its own project, and back to being unlinked: the row keeps its
      // conversation, and the next message resumes its read-only omp child through doResume.
      this.registry.updateSession(chatId, {
        taskId: undefined, projectId: chat.projectId, name: chat.name, kind: "chat", worktree: false, branch: "", baseBranch: undefined,
        worktreePath: "", prefix: undefined, status: "done", deepAnalysis: undefined,
      });
      // A child the failed launch left behind must not attach artifacts to the card any more.
      const left = this.map.get(chatId);
      if (left) left.taskId = undefined;
      this.pushUpdate(chatId);
      throw err;
    }
  }

  // In-place guards + a de-duplicated branch name, shared by every birth path of an agent
  // (createSessionFromTask, promoteChatToAgent) and by attaching a worktree to an existing
  // session. excludeId keeps a session from colliding with or blocking itself. The name is the
  // card's own when the launcher's «Гілка» box was filled in (slugified, so a typed value is
  // always a valid ref; docs/specs/2026-11-04-custom-branch-name.md), else it comes from the task
  // (BranchNameService), else from its transliterated title.
  private async resolveLaunchParams(
    project: Project,
    task: BranchContext & { branchSlug?: string },
    prefix: BranchPrefix,
    worktree: boolean,
    excludeId?: string,
    requestedBase?: string,
    linked: Project[] = [],
  ): Promise<{ branch: string; baseBranch?: string }> {
    // Belt and braces: every caller already went through boundProject, but this is the last
    // point before git side effects, and an unbound path ("") would resolve to the api's cwd.
    if (!project.localRepoPath) throw new Error("project not bound");
    let baseBranch: string | undefined;
    if (!worktree) {
      // Coded refusals: the launcher shows them in the operator's locale, and the dirty-tree one
      // names the paths in the way — the agent works in this very checkout, and finishing or
      // deleting it would commit or discard whatever else is lying there.
      if (await this.worktree.hasUncommitted(project.localRepoPath)) {
        const dirty = await this.worktree.uncommittedFiles(project.localRepoPath);
        const files = dirty.slice(0, DIRTY_FILES_SHOWN).join(", ") + (dirty.length > DIRTY_FILES_SHOWN ? ", …" : "");
        throw new CodedError(
          "inplace_tree_dirty",
          `У теці проєкту є незакомічені зміни (${dirty.length}): ${files}. Закомітьте або сховайте їх (git stash) — або увімкніть «Ізолювати у worktree».`,
          { count: dirty.length, files },
        );
      }
      // Only an agent occupies the in-place slot: chats are read-only, discussions and reviews
      // never switch the checkout's branch, and a pre-cutover backlog leftover never launched.
      const activeInPlace = this.registry
        .listSessions(project.id)
        .some((s) => s.id !== excludeId && !s.worktree && s.kind === "agent" && !readsCheckoutOnly(s) && s.status !== "merged" && s.status !== "backlog");
      if (activeInPlace)
        throw new CodedError(
          "inplace_already_active",
          "У цьому проєкті вже працює агент без worktree — завершіть або видаліть його, або увімкніть «Ізолювати у worktree».",
        );
      baseBranch = await this.worktree.currentBranch(project.localRepoPath);
      if (!baseBranch)
        throw new CodedError(
          "inplace_detached_head",
          "Репозиторій проєкту у стані detached HEAD — перейдіть на гілку або увімкніть «Ізолювати у worktree».",
        );
    } else {
      // Worktree agents fork from the chosen base: explicit pick > project default > the branch
      // the project checkout is on. The last one is recorded too, so the PR prompt, the base sync
      // and «Зміни» always know the base; only a detached HEAD leaves none (fork from HEAD).
      baseBranch = requestedBase || project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath)) || undefined;
    }
    // Named after the guards, so a refused launch spends no model call; the taken set is read
    // after the answer, so it includes whatever launched while the model was thinking. A name the
    // operator typed spends none either.
    const typed = task.branchSlug?.trim();
    const slug = typed ? slugify(typed) : ((await this.branchNames?.suggest(task)) ?? slugify(task.title));
    // Taken: the branches of every session with a worktree in any of these repositories — its own
    // project's, or a cross-repo session's linked one — and, for a linked repository, its local
    // branches too: `git worktree add -b` refuses a name that exists there.
    const ids = new Set([project.id, ...linked.map((p) => p.id)]);
    const existing = new Set(
      this.registry
        .listSessions()
        .filter((s) => s.id !== excludeId && (ids.has(s.projectId) || s.extraRepos?.some((r) => ids.has(r.projectId))))
        .map((s) => s.branch)
        .filter(Boolean),
    );
    for (const p of linked) for (const b of await this.worktree.listBranches(p.localRepoPath)) existing.add(b);
    const branch = uniqueSlug(branchName(slug, prefix), existing);
    return { branch, baseBranch };
  }

  // The system-prompt append for one spawn, shaped for a spread into any createRuntime() opts:
  // the user's agent communication language, then — when the project's documentation switch is
  // on — the policy built from its per-kind rules (docsPolicyAppend), then what the session
  // kind's tool restriction means for the model (launchAppendFor) — for a research session its
  // role and the workspace's bound projects it may read (researchProjects). Every createRuntime
  // site passes it, so the policy reaches chats, agents, discussions, reviews and resumes alike.
  // Empty object when nothing applies, so the agent keeps its own default. Read
  // fresh per spawn: a preference or setting change takes on the next spawn without a restart.
  // `synergy`: a «Синергія» child's rendered instruction (synergyInstruction), which takes the
  // docs-policy line's place (docs/specs/2026-11-06-synergy.md, decision 7): the prototype writes
  // no docs, and the child starts with no opening prompt, so its role must live here to survive
  // resumes and `/compact`. With «Анкета рішень» switched off on this machine, an operator's
  // session (not an unattended run, not a tool-less discussion branch) is told to ask one
  // question per message over the skills and helpers that say «in waves»
  // (docs/specs/2026-12-02-decision-questionnaire-switch.md). `crossRepo`: a multi-repo session's
  // repositories and the documentation policy of each (crossRepoSpawn's `append`), which takes
  // the single project's policy's place. `readRepos`: the rest of the workspace as read-only
  // copies (crossRepoSpawn's `read`).
  private systemAppendOpts(id: string, projectId: string, kind: Session["kind"], synergy?: string, crossRepo?: string, readRepos?: string): { appendSystemPrompt?: string } {
    const language = languageAppendFor(this.registry.getAuthSession()?.agentLanguage);
    const projects = this.registry.listProjects();
    const project = projects.find((p) => p.id === projectId);
    const session = kind === "agent" ? this.registry.getSession(id) : undefined;
    // A «Розбір знахідок» writes nothing, documents included.
    const docs = synergy || crossRepo || session?.findingsTriage ? undefined : project?.docsRequired ? docsPolicyAppend(docsPolicy(project.docsPolicy)) : undefined;
    const research = (kind === "chat" || (session && readsCheckoutOnly(session))) && project ? researchProjects(project, projects) : undefined;
    const oneQuestion =
      kind !== "discussion" && !this.registry.getQuestionnaireSettings().enabled && !this.unattended(id) ? ONE_QUESTION_APPEND : undefined;
    // The machine resource paragraph (test workers, no watch mode) while limits apply; the
    // project's test accounts for a session that reaches the live preview; a multi-repo session's
    // repositories, roles and documentation policies, then the repositories it may only read, last.
    const append = [language, docs, oneQuestion, this.resources?.promptParagraph(), launchAppendFor(kind, research, session?.investigation ? "investigation" : session?.featurePort ? "featurePort" : undefined), this.accountsAppend(id, kind), synergy, crossRepo, readRepos].filter(Boolean).join("\n\n");
    return append ? { appendSystemPrompt: append } : {};
  }

  // The project's test accounts (docs/specs/2026-12-07-test-accounts-for-session-agent.md) for an
  // operator's session handed the `kermanych` server: an agent or research chat with the session
  // browser, or an agent with a Mobile project's device — the surfaces whose credential tool it
  // gets. A tester run carries the accounts in its own prompt. Read per spawn, like the rest.
  private accountsAppend(id: string, kind: Session["kind"]): string | undefined {
    if (kind !== "agent" && kind !== "chat") return undefined;
    const session = this.registry.getSession(id);
    if (!session || !this.browser?.bindingFor(id)) return undefined;
    const project = previewProject(this.registry, session);
    const surface = platformHasBrowser(project?.platform) ? (browserHost() ? "browser" : undefined) : kind === "agent" && platformHasDevice(project?.platform) ? "device" : undefined;
    return surface && sessionAccountsAppend(this.registry.getTesterSettings(project?.id ?? session.projectId), surface);
  }

  // The «Синергія» instruction for the system append: the «ШІ-команда» override when the team
  // edited it, else the default. Read without the skills block — this child runs no skills — and
  // never throws, like agentPrompt: an unreadable library degrades to the default text.
  private async synergyInstruction(projectId: string): Promise<string> {
    let template: string | undefined;
    try {
      template = await this.skills.instructionFor(this.aiScope(projectId), SYNERGY_AGENT_ID);
    } catch (err) {
      console.warn(`[supervisor] no project instruction for ${SYNERGY_AGENT_ID}: ${(err as Error).message}`);
    }
    return renderInstruction(agentById(SYNERGY_AGENT_ID)!, {}, template).trimEnd();
  }

  // Create the git isolation (worktree or in-place branch), spawn the omp child, and kick off
  // the first turn. `fork` seeds the child from a prior omp conversation (chat → agent) and
  // rehydrates its history; `firstPrompt` overrides the opening message sent (defaults to the
  // task), and an empty one lands the session idle — a forked agent that just continues the
  // chat. On failure it undoes any git side effects and rethrows; the caller owns the
  // registry-row rollback (remove vs return-to-backlog). The spawn takes an agent slot
  // (docs/specs/2026-10-21-machine-resource-profile.md, decision 5): with none free the worktree
  // and branch still exist at once, the row stays `queued`, and this returns normally — the
  // caller's rollback is for a launch that failed, not one that waits. `direct` (a minion run)
  // starts in a slot at once and never waits: its caller already found one free.
  private async launch(
    session: Session,
    project: Project,
    opts: { images?: ImageInput[]; fork?: string; firstPrompt?: string; direct?: boolean; continueBranch?: boolean } = {},
  ): Promise<Session> {
    const { id, branch, worktree, baseBranch, task } = session;
    if (!project.localRepoPath) throw new Error("project not bound");
    this.refuseManagedClaude(session);
    const { images, fork } = opts;
    const firstPrompt = opts.firstPrompt ?? task;
    let wtDir = "";
    let branchCreated = false;
    // Origin could not be asked before the fork: the transcript says the base may be stale.
    let staleFrom = "";
    const staleRepos: { repo: string; base: string; ref: string }[] = [];
    // A multi-repo session's other worktrees, as they get made (docs/specs/2026-12-05-multi-repo-tasks.md,
    // decision 5): the same branch in each repository, forked from that repository's base.
    const made: SessionRepo[] = [];
    try {
      if (worktree && opts.continueBranch) {
        // A «Синергія» card (launchTask): the prototype's branch from origin. Whatever the local
        // branch held is on origin too (attachRemoteBranch), so a failed launch may delete it.
        wtDir = worktreeDir(project.localRepoPath, branch);
        await this.worktree.attachRemoteBranch(project.localRepoPath, wtDir, branch);
        branchCreated = true;
        await copyCarryFiles(project.localRepoPath, wtDir, project.carryFiles ?? [".env"]);
      } else if (worktree) {
        // A multi-repo session's worktrees sit side by side in its session folder, each under the
        // name of its repository's own folder (worktree/session-folder.ts); a single-repository
        // one stays inside its repository.
        const others = (session.extraRepos ?? []).map((r) => ({ r, linked: this.boundProject(r.projectId) }));
        const layout = others.length ? sessionLayout([project, ...others.map((o) => o.linked)], branch) : undefined;
        if (layout && (await readdir(layout.folder).catch(() => [])).length)
          throw new CodedError("session_folder_taken", `Тека сесії ${layout.folder} уже зайнята — приберіть її або змініть назву гілки.`, { path: layout.folder });
        wtDir = layout?.dirs[0] ?? worktreeDir(project.localRepoPath, branch);
        // docs/specs/2026-10-14-create-pr-base-sync.md, decision 4: the fresher of `<base>` and
        // `origin/<base>`, after asking origin.
        const start = baseBranch ? await this.worktree.forkStart(project.localRepoPath, baseBranch) : undefined;
        if (start?.stale) staleFrom = start.ref.replace(/^refs\/remotes\//, "");
        await this.worktree.addWorktree(project.localRepoPath, wtDir, branch, start?.ref);
        branchCreated = true;
        await copyCarryFiles(project.localRepoPath, wtDir, project.carryFiles ?? [".env"]);
        for (const [i, { r, linked }] of others.entries()) {
          const dir = layout!.dirs[i + 1]!;
          const from = r.baseBranch ? await this.worktree.forkStart(linked.localRepoPath, r.baseBranch) : undefined;
          if (from?.stale && r.baseBranch) staleRepos.push({ repo: linked.name, base: r.baseBranch, ref: from.ref.replace(/^refs\/remotes\//, "") });
          await this.worktree.addWorktree(linked.localRepoPath, dir, branch, from?.ref);
          made.push({ ...r, worktreePath: dir });
          await copyCarryFiles(linked.localRepoPath, dir, linked.carryFiles ?? [".env"]);
        }
      } else if (!readsCheckoutOnly(session)) {
        // An investigation or a feature port has no git of its own: it reads the checkout as it is
        // (decision 2 of docs/specs/2026-12-14-investigation-card.md and of 2026-12-15-feature-port-guide.md).
        await this.worktree.createBranchHere(project.localRepoPath, branch);
        branchCreated = true;
      }
    } catch (err) {
      if (wtDir) await this.worktree.removeWorktree(project.localRepoPath, wtDir).catch(() => {});
      if (branchCreated) await this.worktree.removeBranch(project.localRepoPath, branch).catch(() => {});
      await this.removeLinkedGit(made, branch);
      throw err;
    }
    const saved = worktree ? this.registry.updateSession(id, { worktreePath: wtDir, ...(made.length ? { extraRepos: made } : {}) }) : session;
    const plan = { images, fork, firstPrompt, staleFrom, staleRepos };
    // docs/specs/2026-12-02-worktree-setup.md, decision 2: the worktree's setup starts now and
    // takes no slot; the spawn waits for it parked, like a slot wait (drainSlots starts it once
    // the run ended and a slot is free), so the launch request does not wait minutes for it.
    // A «Розбір знахідок» only reads the code: it needs no dependencies.
    if (worktree && !session.findingsTriage && (await this.setup?.start(id)))
      this.park(id, () => this.spawnLaunched(this.registry.getSession(id) ?? saved, project, plan, false), { text: firstPrompt, images, launch: true });
    else if (opts.direct) await this.inSlot(id, () => this.spawnLaunched(saved, project, plan, true));
    else
      await this.withSlot(
        saved,
        () => this.spawnLaunched(saved, project, plan, true),
        // Replayed with everything this call had (fork handle, images, opening prompt) but not its
        // git: that is done. A row restored after a restart takes the relaunch path instead.
        // A failure then lands on the row (replayFailed), with the worktree kept.
        () => this.spawnLaunched(this.registry.getSession(id) ?? saved, project, plan, false),
        { text: firstPrompt, images, launch: true },
      );
    return this.merge(this.registry.getSession(id) ?? saved);
  }

  // The spawn half of launch: start the child (or the native harness) in the prepared tree and
  // send the opening prompt. `rollback`: a failure undoes the git too — only while the launch
  // request still waits for it; a launch replayed after waiting for a slot keeps its tree.
  private async spawnLaunched(
    saved: Session,
    project: Project,
    opts: { images?: ImageInput[]; fork?: string; firstPrompt: string; staleFrom: string; staleRepos?: { repo: string; base: string; ref: string }[] },
    rollback: boolean,
  ): Promise<Session> {
    const { id, worktree, baseBranch, model, effort } = saved;
    const { images, fork, firstPrompt, staleFrom, staleRepos = [] } = opts;
    // A multi-repo session's agent starts in its session folder (decision 5).
    const cwd = this.sessionFolder(saved) ?? (worktree ? saved.worktreePath : project.localRepoPath);
    const delegation = saved.taskId ? this.registry.delegationOfTask(saved.taskId) : undefined;
    const documents = delegationDocumentsBlock(await this.handDocuments(saved, project, delegation?.documents ?? []));
    // The executor of a «Доручення» learns whom it works for and how to report back
    // (docs/specs/2026-12-24-agent-task-delegation.md, decision 7).
    const author = delegation && this.registry.getSession(delegation.sessionId);
    const contract = author ? delegationContract(author.name) : "";

    // A native session gets nothing of Kermanych's: no skills, triggers, system append or
    // directives — its harness starts in the worktree with the task text as its first prompt.
    // The exceptions are part of the task the operator chose, not Kermanych's scaffolding: a
    // deep-analysis card's wrapped prompt, and a delegated task's documents and terms — its harness
    // has `report_delegation` from the same MCP server as a managed child.
    if (saved.native) {
      try {
        const opening = [await this.openingPrompt(saved, firstPrompt, cwd), documents, contract].filter(Boolean).join("\n\n");
        // Decision 7: a failed setup's paragraph is the one more thing a native TUI receives.
        const failure = opening.trim() ? await this.setupFailureParagraph(id) : "";
        const prompt = failure ? `${failure}\n\n${opening}` : opening;
        await this.requireNative().start(saved, { prompt, resume: false });
      } catch (err) {
        if (rollback) await this.rollbackLaunchGit(project, saved, saved.worktreePath);
        throw err;
      }
      this.pushUpdate(id);
      return this.merge(this.registry.getSession(id) ?? saved);
    }

    // A «Синергія» child (docs/specs/2026-11-06-synergy.md, decision 7) gets no skills overlay
    // and no triggers, its narrow toolset without LSP, and its instruction in the append.
    const synergy = saved.synergy ? await this.synergyInstruction(project.id) : undefined;
    // A fork here is the row's own conversation: a chat promoted in place keeps its id.
    const configPath = saved.synergy ? undefined : await this.ompSkills(saved, cwd, id, fork ? id : undefined);
    const extensionPath = saved.synergy ? undefined : await this.ompTriggers(saved, cwd, id);
    const browserMcp = this.browser?.bindingFor(id);
    const cross = await this.crossRepoSpawn(saved);
    const rpc = createRuntime({ cwd, addDirs: cross.addDirs, model, ...(effort ? { thinking: effort } : {}), ...(fork ? { fork } : {}), ...launchToolsFor(saved), ...(await this.spawnOpts(id, cwd, configPath)), ...(extensionPath ? { extensionPath } : {}), ...(browserMcp ? { mcp: browserMcp } : {}), ...this.systemAppendOpts(id, project.id, saved.kind, synergy, cross.append, cross.read) });
    const live = this.wireLive(id, rpc, "queued");
    try {
      await this.startChild(id, rpc);
      // A forked child inherits the source conversation — surface its history before the turn.
      if (fork) {
        this.rehydrate(live, id, await rpc.getAllMessages());
        this.events.next({ type: "transcript_reset", sessionId: id, entries: live.transcript });
      }
      // Decision 12: one row for what the agent may read of the rest of the workspace, and a
      // warning for the copies origin could not be asked about.
      const named = (copies: typeof cross.copies) => copies.map((c) => `${c.name} (${c.branch ? `${c.branch} @ ` : ""}${c.sha})`).join(", ");
      const behind = cross.copies.filter((c) => c.stale);
      if (cross.copies.length)
        this.appendEntry(id, this.noticeEntry({ text: `Для читання агент має копії інших репозиторіїв воркспейсу: ${named(cross.copies)}.`, code: "read_repos", params: { repos: named(cross.copies) } }));
      if (behind.length)
        this.appendEntry(id, this.noticeEntry({ text: `Не вдалося оновити з origin: ${named(behind)} — копії на стані останнього вдалого fetch.`, code: "read_repos_stale", params: { repos: named(behind) } }, "warn"));
      if (staleFrom && baseBranch)
        this.appendEntry(
          id,
          this.noticeEntry(
            {
              text: `Не вдалося оновити origin/${baseBranch} — гілку створено від ${staleFrom} станом на останній вдалий fetch, тож база може бути не найсвіжішою.`,
              code: "base_fetch_failed",
              params: { base: baseBranch, ref: staleFrom },
            },
            "warn",
          ),
        );
      for (const s of staleRepos)
        this.appendEntry(
          id,
          this.noticeEntry(
            {
              text: `${s.repo}: не вдалося оновити origin/${s.base} — гілку створено від ${s.ref} станом на останній вдалий fetch, тож база може бути не найсвіжішою.`,
              code: "base_fetch_failed_repo",
              params: { repo: s.repo, base: s.base, ref: s.ref },
            },
            "warn",
          ),
        );
      // Decision 6: a failed setup is the first thing the log says and the model reads.
      const failure = firstPrompt.trim() ? await this.setupFailureParagraph(id) : "";
      if (!firstPrompt.trim()) await this.showSetupFailure(id);
      if (firstPrompt.trim()) {
        // The transcript shows the operator's own ask; the directives ride only on what the
        // model receives (like a matched trigger's body). The co-author trailer credits every
        // commit to Kermanych; the doc-maintain line is added for a TASK-born session so keeping
        // documentation current is deterministic, not left to the model reading the librarian
        // skill. A locally-created session with no card carries the trailer alone.
        this.appendEntry(id, this.userEntry(firstPrompt, images));
        // A task's text is the operator's ask, so a leading Хелпер (`/el10`, picked in the
        // launcher or the board editor) expands here exactly as in a chat message: the row
        // keeps the slash, a notice says what was added, the model reads the instruction.
        const helped = expandHelpers(firstPrompt, this.registry.getUiLocale());
        if (helped.used.length) this.appendEntry(id, this.noticeEntry(helperNotice(helped.used)));
        // A scheduled run commits nothing (docs/specs/2026-11-06-scheduled-tasks.md, decision 2),
        // so neither the co-author trailer nor the doc-maintain line applies to it.
        const scheduled = this.scheduleRuns.has(id);
        // A «Розслідування», a «Перенесення фічі» or a «Розбір знахідок» commits nothing either: no tools that write.
        const directives = scheduled || readsCheckoutOnly(saved) || saved.findingsTriage ? "" : saved.taskId ? `${COAUTHOR_DIRECTIVE}\n\n${DOC_MAINTAIN_DIRECTIVE}` : COAUTHOR_DIRECTIVE;
        const modelPrompt = await this.openingPrompt(saved, helped.text, cwd);
        // A failed worktree setup goes first (docs/specs/2026-12-02-worktree-setup.md, decision 6).
        const opening = failure ? `${failure}\n\n${modelPrompt}` : modelPrompt;
        // A cross-repo session's opening names its repositories, their paths and roles (decision 6).
        // It and the directives go behind OPENING_ADDENDUM_NOTE, and so does where the row's own text
        // is when the opening differs from it, so a log rebuilt from omp's history shows the live row.
        rpc.prompt(withOpeningAddendum(opening, [cross.block, documents, contract, directives].filter(Boolean).join("\n\n"), firstPrompt, id), images);
        // A minion run's time cap counts from this spawn to its first verdict (decision 9); a
        // scheduled run's from this spawn to its end.
        if (saved.minion) this.startMinionClock(id);
        if (scheduled) this.startScheduleClock(id);
      } else {
        // No opening message (a forked agent continuing the chat) — sit idle, ready for input.
        live.live.status = "done";
        this.registry.updateSession(id, { status: "done" });
      }
    } catch (err) {
      this.stopPoll(live);
      await rpc.stop().catch(() => {});
      if (rollback) await this.rollbackLaunchGit(project, saved, saved.worktreePath);
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
      throw err;
    }
    this.pushUpdate(id);
    return this.merge(this.registry.getSession(id) ?? saved);
  }

  // The documents of a «Доручення» go onto its executor's branch, each in the repository it is from
  // (docs/specs/2026-12-24-agent-task-delegation.md, decision 13). Repeating it changes nothing: a
  // launch replayed after a slot finds them in place. A document that cannot be placed goes into the
  // prompt as text, so no failure here stops the launch; so do all of them for a session that only
  // reads the checkout and has no branch.
  private async handDocuments(s: Session, project: Project, documents: readonly DelegationDocument[]): Promise<HandedDocument[]> {
    const out: HandedDocument[] = [];
    const written = new Map<string, string[]>();
    for (const doc of documents) {
      let state: HandedDocument["state"] = "elsewhere";
      if (!readsCheckoutOnly(s) && (doc.projectId === s.projectId || s.extraRepos?.some((r) => r.projectId === doc.projectId))) {
        try {
          const dir = this.sessionDir(s, project, doc.projectId);
          const placed = await this.worktree.placeDoc(dir, doc.path, doc.content);
          state = placed === "differs" ? "differs" : "placed";
          if (placed === "placed") written.set(dir, [...(written.get(dir) ?? []), doc.path]);
        } catch (err) {
          console.warn(`[supervisor] ${doc.path} not placed for session ${s.id}: ${(err as Error).message}`);
        }
      }
      out.push({ ...doc, state });
    }
    for (const [dir, paths] of written)
      await this.worktree
        .commitPaths(dir, paths, `docs: add the task document${paths.length > 1 ? "s" : ""}\n\nCo-Authored-By: ${KERMANYCH_COAUTHOR}`)
        // Left uncommitted, they are still in the tree the agent commits from.
        .catch((err: unknown) => console.warn(`[supervisor] task documents not committed for session ${s.id}: ${(err as Error).message}`));
    return out;
  }

  // A parked launch restored after an api restart: its git is done, only the spawn is left. The
  // fork handle is the row's own — a promoted chat keeps its conversation there until the
  // agent's first child records one; images did not survive the restart.
  private async relaunch(id: string, firstPrompt: string): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) return;
    this.refuseManagedClaude(s);
    const project = this.boundProject(s.projectId);
    const fork = s.native ? undefined : s.ompSessionFile;
    await this.spawnLaunched(s, project, { firstPrompt, staleFrom: "", ...(fork ? { fork } : {}) }, false);
  }

  // The opening text the MODEL receives (docs/specs/2026-10-08-deep-analysis-task.md). An
  // ordinary session gets `firstPrompt` unchanged; a deep-analysis one gets it wrapped in the
  // deep-analysis instruction plus the resolved `deep-analysis` skill, so a project, workspace
  // or repository override wins. Degrades like completeDocs: the wrapper alone is a complete ask.
  // A «Посіпака» run gets the minion's instruction around the card — the «ШІ-команда» override
  // and assigned skills like every agent — and Kermanych's outcome contract after it, which no
  // override can drop (docs/specs/2026-10-23-minion-auto-run.md, decision 11). A card filed from
  // a «Знахідка» also gets, right after the card, Kermanych's line naming the kind, and the
  // `minion-findings` skill after the assigned ones (decision 14): a repository, project,
  // workspace or user skill of that name wins, and a team that switched it off gets the line alone.
  private async openingPrompt(session: Session, firstPrompt: string, cwd: string): Promise<string> {
    // A scheduled run (docs/specs/2026-11-06-scheduled-tasks.md, «Unattended»): the run's rules,
    // the task's skills — resolved here, in the worktree, so a repository skill wins — its memory
    // (docs/specs/2026-11-23-scheduled-task-run-memory.md: earlier results, the previous run's
    // notes, earlier findings), and the task's prompt, which is the card's description. No
    // «ШІ-команда» role around it: the operator's prompt is the whole assignment.
    if (session.schedule && this.scheduleRuns.has(session.id) && firstPrompt.trim()) {
      const schedule = this.registry.getSchedule(session.schedule.id);
      const names = schedule?.skills ?? [];
      let block = "";
      if (names.length)
        try {
          block = (await this.skills.assignedForNames(this.aiScope(session), names, cwd)).block;
        } catch (err) {
          console.warn(`[supervisor] no skills for scheduled run ${session.id}: ${(err as Error).message}`);
        }
      const memoryBlock = schedule
        ? runMemoryBlock(schedule, this.registry.listScheduleRuns(schedule.id), this.registry.listScheduleFindings(schedule.id, EARLIER_FINDINGS_MAX))
        : "";
      return scheduledRunPrompt({ name: session.schedule.name, prompt: firstPrompt, skillsBlock: block, memoryBlock, project: true });
    }
    if (session.minion && firstPrompt.trim()) {
      const kind = session.findingKind;
      const { template, block } = await this.agentPrompt(session, MINION_AGENT_ID, cwd, kind ? [MINION_FINDINGS_SKILL] : []);
      const card = firstPrompt.trim() === session.name.trim() ? session.name : `${session.name}\n\n${firstPrompt}`;
      const about = kind ? `\n\n${minionFindingLine(kind)}${await this.minionBaseCheck(session, cwd)}` : "";
      return `${renderInstruction(agentById(MINION_AGENT_ID)!, { task: card }, template)}${about}${block}\n\n${MINION_OUTCOME_CONTRACT}`;
    }
    // A «Розслідування» card (docs/specs/2026-12-14-investigation-card.md, decision 11): the
    // investigator's instruction around the card — the «ШІ-команда» override and assigned skills —
    // then the `investigation` skill, resolved by name. `{{servers}}` are the ones the gate passed;
    // `{{checkout}}` is read now, from the checkout the session works in.
    if (session.investigation && firstPrompt.trim()) {
      const { template, block } = await this.agentPrompt(session, INVESTIGATOR_AGENT_ID, cwd, [INVESTIGATION_SKILL]);
      const card = firstPrompt.trim() === session.name.trim() ? session.name : `${session.name}\n\n${firstPrompt}`;
      const servers =
        this.investigationServers.get(session.id) ??
        (await this.mcp?.rootServerNames(session.projectId).catch(() => [] as string[]))?.map((name) => ({ name, tools: [] })) ??
        [];
      this.investigationServers.delete(session.id);
      const checkout = await this.checkoutState(session.projectId).catch(() => undefined);
      return renderInstruction(agentById(INVESTIGATOR_AGENT_ID)!, investigationHoles(card, servers, checkout), template) + block;
    }
    // A «Перенесення фічі» card (docs/specs/2026-12-15-feature-port-guide.md): the `port-guide`
    // instruction around the card — the «ШІ-команда» override and assigned skills — then the
    // `feature-port-guide` skill, resolved by name; `{{checkout}}` read now, as the investigator's.
    if (session.featurePort && firstPrompt.trim()) {
      const { template, block } = await this.agentPrompt(session, PORT_GUIDE_AGENT_ID, cwd, [FEATURE_PORT_SKILL]);
      const card = firstPrompt.trim() === session.name.trim() ? session.name : `${session.name}\n\n${firstPrompt}`;
      const checkout = await this.checkoutState(session.projectId).catch(() => undefined);
      return renderInstruction(agentById(PORT_GUIDE_AGENT_ID)!, featurePortHoles(card, checkout), template) + block;
    }
    // A «Маркетолог» card (docs/specs/2026-12-02-marketer-agent.md, decision 12): the marketer's
    // instruction around the card — the «ШІ-команда» override and assigned skills like every
    // agent — then `product-analytics` and `analytics-setup`, resolved by name so a repository,
    // project or workspace skill of that name wins. The analytics servers are read from the
    // worktree's MCP files, the ones this session's harness gets.
    if (session.marketer && firstPrompt.trim()) {
      const { template, block } = await this.agentPrompt(session, MARKETER_AGENT_ID, cwd, MARKETER_SKILLS);
      const card = firstPrompt.trim() === session.name.trim() ? session.name : `${session.name}\n\n${firstPrompt}`;
      const platform = this.registry.listProjects().find((p) => p.id === session.projectId)?.platform;
      const holes = marketerHoles(card, platform, analyticsServersIn(cwd));
      return renderInstruction(agentById(MARKETER_AGENT_ID)!, holes, template) + block;
    }
    // The project's worktree setup card (docs/specs/2026-12-03-project-worktree-setup.md, decisions
    // 2 and 5): its instruction instead of the card's summary, built from the files the worktree —
    // forked from the base — holds, then the resolved `worktree-config` skill (a repository's own
    // skill of that name wins).
    if (session.worktreeConfig && firstPrompt.trim()) {
      let block = "";
      try {
        block = (await this.skills.assignedForNames(this.aiScope(session), [WORKTREE_CONFIG_SKILL], cwd)).block;
      } catch (err) {
        console.warn(`[supervisor] no worktree-config skill for ${session.id}: ${(err as Error).message}`);
      }
      return projectWorktreeConfigPrompt(await readProjectSetupFiles(cwd)) + block;
    }
    // A «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): its instruction instead of the
    // card's summary, then the resolved `findings-triage` skill. The findings come through
    // `triage_next`, so a long selection does not fill the opening.
    if (session.findingsTriage && firstPrompt.trim()) {
      let block = "";
      try {
        block = (await this.skills.assignedForNames(this.aiScope(session), [FINDINGS_TRIAGE_SKILL], cwd)).block;
      } catch (err) {
        console.warn(`[supervisor] no findings-triage skill for ${session.id}: ${(err as Error).message}`);
      }
      const chosen = session.taskId ? (this.registry.triageRun(session.taskId)?.length ?? 0) : 0;
      return findingsTriagePrompt(chosen, session.baseBranch) + block;
    }
    if (!session.deepAnalysis || !firstPrompt.trim()) return firstPrompt;
    return this.deepAnalysisOpening(session, firstPrompt, cwd);
  }

  // `task` wrapped in the deep-analysis instruction plus the resolved `deep-analysis` skill. The
  // wrapper alone is a complete ask when the skill cannot be resolved.
  private async deepAnalysisOpening(session: Session, task: string, cwd: string): Promise<string> {
    let block = "";
    try {
      block = (await this.skills.assignedForNames(this.aiScope(session), [DEEP_ANALYSIS_SKILL], cwd)).block;
    } catch (err) {
      console.warn(`[supervisor] no deep-analysis skill for ${session.id}: ${(err as Error).message}`);
    }
    const delegate = mayDelegate(session) && !session.delegatedBy;
    return deepAnalysisPrompt(task, { questionnaire: this.registry.getQuestionnaireSettings().enabled, delegate }) + block;
  }

  // Undo launch's git side effects: the worktree (or the in-place checkout) and the branch, in
  // the session's own repository and in each linked one.
  private async rollbackLaunchGit(project: Project, session: Session, wtDir: string): Promise<void> {
    if (session.worktree) {
      await this.worktree.removeWorktree(project.localRepoPath, wtDir).catch(() => {});
    } else if (session.baseBranch) {
      await this.worktree.checkout(project.localRepoPath, session.baseBranch, { force: true }).catch(() => {});
    }
    await this.worktree.removeBranch(project.localRepoPath, session.branch).catch(() => {});
    await this.removeLinkedGit(session.extraRepos ?? [], session.branch);
  }

  // A cross-repo session's linked worktrees and their branch go (a rolled-back launch, a deleted
  // session). Best effort, like the rest of the undo: a project unbound since keeps its tree.
  private async removeLinkedGit(repos: readonly SessionRepo[], branch: string): Promise<void> {
    for (const r of repos) {
      const repo = this.registry.listProjects().find((p) => p.id === r.projectId)?.localRepoPath;
      if (!repo) continue;
      if (r.worktreePath) await this.worktree.removeWorktree(repo, r.worktreePath).catch(() => {});
      if (branch) await this.worktree.removeBranch(repo, branch).catch(() => {});
    }
  }

  // Fork a discussion child off a parent's omp conversation (tip-level). The child
  // runs in the parent's directory with no git and no editing tools, so the parent's
  // context is never touched and both run in parallel.
  async branchSession(parentId: string): Promise<Session> {
    const s = this.registry.getSession(parentId);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.kind !== "agent") throw new Error("can only branch an agent session");
    if (s.native) throw nativeUnsupported();
    this.refuseManagedClaude(s);

    // The fork resumes from the parent's omp session FILE.
    let forkHandle = s.ompSessionFile;
    if (!forkHandle) {
      await this.refreshState(parentId);
      forkHandle = this.registry.getSession(parentId)?.ompSessionFile;
    }
    if (!forkHandle) throw new Error("agent has no omp session yet — send a first message before branching");

    this.assertTurnEnded(parentId, "branching");

    const cwd = this.sessionFolder(s) ?? (s.worktreePath || g.localRepoPath);
    const child = this.registry.createSession({
      projectId: s.projectId,
      name: prefixedSessionName(this.registry.getUiLocale(), "fork", s.name),
      task: "",
      worktreePath: "",
      branch: "",
      worktree: false,
      kind: "discussion",
      parentSessionId: parentId,
      runtime: "omp",
    });

    const configPath = await this.ompSkills(s, cwd, child.id, parentId);
    const extensionPath = await this.ompTriggers(s, cwd, child.id);
    // A multi-repo parent's repositories, roles and policies reach the fork too.
    const cross = await this.crossRepoSpawn(s, "discussion");
    const rpc = createRuntime({ cwd, addDirs: cross.addDirs, fork: forkHandle, ...launchToolsFor({ kind: "discussion" }), ...(await this.spawnOpts(child.id, cwd, configPath)), ...(extensionPath ? { extensionPath } : {}), ...this.systemAppendOpts(child.id, s.projectId, "discussion", undefined, cross.append, cross.read) });
    const childLive = this.wireLive(child.id, rpc, "queued");
    try {
      await this.startChild(child.id, rpc);
      // The fork re-renders the parent transcript: getAllMessages() reads the forked file back.
      this.rehydrate(childLive, child.id, await rpc.getAllMessages());
      this.events.next({ type: "transcript_reset", sessionId: child.id, entries: childLive.transcript });
      await this.refreshState(child.id);
      childLive.live.status = "done";
      this.registry.updateSession(child.id, { status: "done" });
    } catch (err) {
      this.stopPoll(childLive);
      await rpc.stop().catch(() => {});
      this.map.delete(child.id);
      this.toolDetails.dropSession(child.id);
      this.skillLabels.delete(child.id);
      this.registry.removeSession(child.id);
      this.events.next({ type: "session_removed", sessionId: child.id });
      throw err;
    }
    this.pushUpdate(child.id);
    return this.merge(child);
  }

  // A fork copies the parent's conversation as it stands, so it must not be taken mid-turn:
  // the copy would carry half a turn (a tool call with no result yet).
  private assertTurnEnded(parentId: string, action: string): void {
    const live = this.map.get(parentId);
    if (live && (live.state.status === "thinking" || live.state.status === "tool"))
      throw new Error(`wait for the agent to finish its turn before ${action}`);
  }

  // ── «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md) ─────────────────────
  //
  // «Ревізор» checks a session's branch before its pull request opens: a FRESH omp child (no
  // --fork, so no shared context) with a read-only tool subset in the doer's worktree, seeded with
  // the task and the branch diff, which reports through `report_review`. Its findings go to the doer
  // for one round: a blocker or major one it fixes or disputes with evidence, and the same reviewer
  // checks exactly those (`report_recheck`); a minor one it fixes or leaves with a reason, and its
  // word is taken (docs/specs/2026-12-26-minor-review-findings.md). The PR turn carries the result into
  // the description. The check never holds a pull request back: a reviewer that fails, a skip —
  // the PR turn goes out all the same. Only the operator stepping in (a message, a stop) ends it
  // with nothing after it.

  // The operator's own ⚖ (and a trigger that names «Ревізор»): the same check, with no PR after it.
  async reviewSession(parentId: string): Promise<Session> {
    const s = this.registry.getSession(parentId);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.kind !== "agent") throw new Error("only agent sessions can be reviewed");
    if (s.native) throw nativeUnsupported();
    if (this.checkRuns.has(parentId)) throw new CodedError("check_running", "перевірка цієї сесії вже триває");

    const live = this.map.get(parentId);
    if (live && (live.state.status === "thinking" || live.state.status === "tool"))
      throw new Error("wait for the agent to finish its turn before requesting a review");

    const input = await this.checkInput(s, g);
    if (!input.diff.trim()) throw new CodedError("check_nothing", "nothing to review — the branch has no changes yet");
    return this.merge(await this.startCheck(s, input, "manual"));
  }

  private async checkBases(s: Session, g: Project): Promise<CheckBases> {
    return { own: await this.branchBase(s, g), linked: await this.linkedBases(s) };
  }

  // The branch's changes as a reviewer reads them: against the session's own base and fork point,
  // the same as «Зміни» — not whatever branch the project checkout happens to be on. A multi-repo
  // session's repositories each go under their own heading, and the reviewer starts in the session
  // folder (docs/specs/2026-12-05-multi-repo-tasks.md). `fingerprint` names these changes: a check
  // that read them is not run twice (decision 16).
  private async checkInput(s: Session, g: Project, bases?: CheckBases): Promise<CheckInput> {
    const { own, linked } = bases ?? (await this.checkBases(s, g));
    const { dir, target: base, from } = own;
    const folder = this.sessionFolder(s);
    let diff = await this.worktree.diff(dir, from);
    if (folder && diff.trim()) diff = `# ${g.name} (${dir})\n\n${diff}`;
    for (const r of linked) {
      const more = await this.worktree.diff(r.dir, r.from);
      if (more.trim()) diff += `${diff.trim() ? "\n\n" : ""}# ${r.project.name} (${r.dir})\n\n${more}`;
    }
    return { diff, fingerprint: createHash("sha256").update(orderedPatches(diff)).digest("hex"), cwd: folder ?? dir, base };
  }

  // Whether a branch on its way to a pull request is checked first. Not a native session's
  // (decision 15), not with this machine's switch for the project off (decision 3), not a branch
  // that changed no code (decision 7), and not one whose changes the last check already read
  // (`reused`, decision 16). `notice`: the line the session's log gets when the operator should
  // know why nothing ran. `known`: the bases and the changed paths a caller has already read
  // (finishInfo), so git is not asked for them twice.
  private async checkDue(s: Session, g: Project, known?: CheckBases & { files: string[] }): Promise<CheckDue> {
    if (s.native || !this.registry.getReviewCheckSettings(g.id).enabled) return {};
    const bases = known ?? (await this.checkBases(s, g));
    let files = known?.files;
    if (!files) {
      files = (await this.worktree.changedFiles(bases.own.dir, bases.own.from)).map((f) => f.path);
      for (const r of bases.linked) files.push(...(await this.worktree.changedFiles(r.dir, r.from)).map((f) => f.path));
    }
    if (!files.length) return {};
    if (reviewSkipsFiles(files)) return { notice: { text: "перевірку перед ПР пропущено: гілка змінює лише документи", code: "check_docs_only" } };
    const input = await this.checkInput(s, g, bases);
    if (!input.diff.trim()) return {};
    const last = this.checks.get(s.id);
    if (last?.fingerprint === input.fingerprint && (last.state === "passed" || last.state === "unresolved"))
      return { reused: last, notice: { text: "ці зміни вже перевірено: перевірку не повторено", code: "check_reused" } };
    return { input };
  }

  // «Створити ПР» and a minion run's `ready` come through here. "started": a check runs, and its
  // end goes on with what it was started for (endCheck). Else nothing runs and the caller goes on
  // now — with the check whose result belongs in the PR, when there is one (the reused one, the
  // operator's skip — `skip`, the finish sheet's «без перевірки» — or the one whose reviewer never
  // started), and the line the log gets with the PR turn. Never throws: a check that cannot
  // start does not hold a pull request back (decision 20).
  private async checkBefore(s: Session, trigger: "pr" | "minion", skip = false): Promise<"started" | { check?: ReviewCheck; notice?: Notice }> {
    let due: CheckDue;
    try {
      due = await this.checkDue(s, this.boundProject(s.projectId));
    } catch (err) {
      console.warn(`[supervisor] no check before the pull request of session ${s.id}: ${(err as Error).message}`);
      return {};
    }
    if (!due.input) return { ...(due.reused ? { check: due.reused } : {}), ...(due.notice ? { notice: due.notice } : {}) };
    if (skip) {
      const at = new Date().toISOString();
      const skipped: ReviewCheck = { id: randomUUID(), sessionId: s.id, trigger, state: "skipped", reason: "operator_skip", startedAt: at, endedAt: at, findings: [], fingerprint: due.input.fingerprint };
      this.saveCheck(skipped);
      return { check: skipped, notice: checkEndNotice(skipped) };
    }
    try {
      await this.startCheck(s, due.input, trigger);
      return "started";
    } catch (err) {
      console.warn(`[supervisor] the check of session ${s.id} did not start: ${(err as Error).message}`);
      const failed = this.checks.get(s.id);
      return failed ? { check: failed, notice: checkEndNotice(failed) } : {};
    }
  }

  // Start a check: its row, then its reviewer — a `review` child on the doer's own model and
  // effort (decision 6), which holds no agent slot and waits for nobody (decision 19). A reviewer
  // that cannot start leaves the check `failed` and the error with the caller. A check that ends
  // while its reviewer starts (a skip, a cancel) has its own result, and endCheck went on with it.
  private async startCheck(s: Session, input: CheckInput, trigger: ReviewCheckTrigger): Promise<Session> {
    const doer = this.merge(s);
    const child = this.registry.createSession({
      projectId: s.projectId,
      name: prefixedSessionName(this.registry.getUiLocale(), "review", s.name),
      task: s.task,
      worktreePath: "",
      branch: "",
      worktree: false,
      kind: "review",
      parentSessionId: s.id,
      runtime: "omp",
      ...(doer.model ? { model: doer.model } : {}),
      ...(doer.effort ? { effort: doer.effort } : {}),
    });
    const run: CheckRun = {
      check: { id: randomUUID(), sessionId: s.id, trigger, state: "reviewing", startedAt: new Date().toISOString(), reviewerSessionId: child.id, findings: [], fingerprint: input.fingerprint },
      then: trigger === "manual" ? "none" : trigger,
      diff: input.diff,
    };
    this.checkRuns.set(s.id, run);
    this.saveCheck(run.check);
    try {
      await this.spawnReviewer(s, child, input, () => this.checkRuns.get(s.id) !== run);
    } catch (err) {
      // The reviewer never started: its row goes, and the check names no reviewer.
      const over = this.checkRuns.get(s.id) !== run;
      if (!over) this.checkRuns.delete(s.id);
      const live = this.map.get(child.id);
      if (live) {
        live.live.status = "stopped";
        this.stopPoll(live);
        await live.rpc.stop().catch(() => {});
        this.map.delete(child.id);
        this.toolDetails.dropSession(child.id);
        this.skillLabels.delete(child.id);
      }
      this.browser?.revoke(child.id);
      this.registry.removeSession(child.id);
      this.events.next({ type: "session_removed", sessionId: child.id });
      if (over) {
        const ended = this.checks.get(s.id);
        if (ended?.id === run.check.id && this.registry.getSession(s.id)) {
          const { reviewerSessionId: _gone, ...kept } = ended;
          this.saveCheck(kept);
        }
        return child;
      }
      const { reviewerSessionId: _removed, ...rest } = run.check;
      const failed: ReviewCheck = { ...rest, state: "failed", reason: "reviewer_error", detail: (err as Error).message.slice(0, REVIEW_TEXT_MAX), endedAt: new Date().toISOString() };
      this.saveCheck(failed);
      throw err;
    }
    // From here the reviewer's turns and its death are the check's (onCheckTurnEnd, wireLive): a
    // child that died while starting was the start's failure, handled above.
    this.checkOf.set(child.id, s.id);
    this.armCheckTimer(s.id, run);
    this.checkNotice(s.id, { text: "«Ревізор» перевіряє зміни перед ПР", code: "check_started" });
    this.pushUpdate(child.id);
    return child;
  }

  // Spawn the reviewer with its opening prompt: the «Ревізор» instruction over the task and the
  // diff, then how it reports (reviewVerdictContract — after the instruction, so an edited one
  // still reports), then the project's skills. Throws when the child does not start, or when the
  // check is `over` before it is prompted (startCheck removes its row).
  private async spawnReviewer(s: Session, child: Session, input: CheckInput, over: () => boolean): Promise<void> {
    const assertWanted = () => {
      if (over()) throw new Error("the check ended before its reviewer started");
    };
    const cwd = input.cwd;
    const { template, block } = await this.agentPrompt(s, "review", cwd);
    const language = resolveLanguage(process.env.KERMANYCH_LANGUAGE, this.registry.getAuthSession()?.agentLanguage);
    const prompt =
      renderInstruction(agentById("review")!, { task: s.task, base: input.base, branch: s.branch, diff: input.diff }, template) + `\n\n${reviewVerdictContract(language)}` + block;

    const configPath = await this.ompSkills(s, cwd, child.id);
    const extensionPath = await this.ompTriggers(s, cwd, child.id);
    const mcp = this.browser?.bindingFor(child.id);
    const cross = await this.crossRepoSpawn(s, "review");
    const opts = await this.spawnOpts(child.id, cwd, configPath);
    assertWanted();
    const rpc = createRuntime({ cwd, addDirs: cross.addDirs, ...(child.model ? { model: child.model } : {}), ...(child.effort ? { thinking: child.effort } : {}), ...launchToolsFor({ kind: "review" }), ...opts, ...(extensionPath ? { extensionPath } : {}), ...(mcp ? { mcp } : {}), ...this.systemAppendOpts(child.id, s.projectId, "review", undefined, cross.append, cross.read) });
    this.wireLive(child.id, rpc, "queued");
    await this.startChild(child.id, rpc);
    assertWanted();
    this.appendEntry(child.id, this.userEntry(prompt, undefined, { kermanych: true }));
    rpc.prompt(kermanychMessagePrompt(prompt));
  }

  // The session's agent is inside a turn right now, so a message of Kermanych's follows that turn
  // instead of starting one. A minion run held `queued` between its turns is not.
  private midTurn(id: string): boolean {
    const status = this.map.get(id)?.state.status;
    return status === "thinking" || status === "tool";
  }

  // A check moved: its row, and the checked session's (merge carries the latest one).
  private saveCheck(check: ReviewCheck): void {
    this.checks.set(check.sessionId, check);
    this.registry.saveCheck(check);
    this.pushUpdate(check.sessionId);
  }

  // A line about the check in the checked session's log; a session with no child up shows the
  // stage alone (a wake rebuilds the log from omp's history, which never held the line).
  private checkNotice(id: string, notice: Notice, level: "info" | "warn" = "info"): void {
    if (this.map.has(id)) this.appendEntry(id, this.noticeEntry(notice, level));
  }

  // One reviewer turn's cap (decision 20): past it the reviewer stops and the check ends `failed`.
  private armCheckTimer(doerId: string, run: CheckRun): void {
    clearTimeout(run.timer);
    run.timer = setTimeout(() => void this.endCheck(doerId, "failed", { reason: "timeout" }), REVIEW_TURN_CAP_MS);
    run.timer.unref();
  }

  // `report_review` (ReviewToolsPort): the verdict waits for the end of the reviewer's turn.
  reviewReported(sessionId: string, report: ReviewReport): ReviewToolAnswer {
    const run = this.checkRuns.get(this.checkOf.get(sessionId) ?? "");
    if (run?.check.state !== "reviewing") return { ok: false, error: "no review of this session is waiting for a verdict" };
    run.check = { ...run.check, verdict: report.verdict, findings: report.findings, ...(report.notChecked ? { notChecked: report.notChecked } : {}) };
    run.reported = true;
    this.saveCheck(run.check);
    return {
      ok: true,
      next: seriousFindings(report.findings).length
        ? "End your turn now. The agent that did the work gets the findings, and you will then be asked to check its answers to the blocker and major ones."
        : "End your turn now.",
    };
  }

  // `report_recheck` (ReviewToolsPort): how each finding the doer answered stands now.
  recheckReported(sessionId: string, args: Record<string, unknown>): ReviewToolAnswer {
    const run = this.checkRuns.get(this.checkOf.get(sessionId) ?? "");
    if (run?.check.state !== "rechecking") return { ok: false, error: "no finding of this review is waiting to be checked again" };
    const v = validateReviewRecheck(args, seriousFindings(run.check.findings).map((f) => f.id));
    if (!v.ok) return v;
    run.check = { ...run.check, findings: applyReviewRecheck(run.check.findings, v.results) };
    run.reported = true;
    this.saveCheck(run.check);
    return { ok: true, next: "End your turn now." };
  }

  // A turn ended (onRpcEvent): a reviewer's, or the checked session's while it answers the
  // findings. A step that fails ends the check; what it was started for goes on (endCheck).
  private onCheckTurnEnd(id: string): void {
    const doerId = this.checkOf.get(id) ?? id;
    const run = this.checkRuns.get(doerId);
    if (!run) return;
    const step = doerId !== id ? this.afterReviewerTurn(doerId, run) : run.check.state === "fixing" ? this.afterFixTurn(doerId, run) : undefined;
    step?.catch((err: unknown) => this.endCheck(doerId, "failed", { reason: "reviewer_error", detail: (err as Error).message }));
  }

  // The reviewer's turn is over. No report: no review (decision 20). A recheck: the check is
  // settled. A first verdict: with no findings the check has passed, else they all go to the doer as
  // Kermanych's message (decision 4), and its turn's end comes back through onCheckTurnEnd. With
  // only minor ones the reviewer has nothing left to do, so it retires at once.
  private async afterReviewerTurn(doerId: string, run: CheckRun): Promise<void> {
    clearTimeout(run.timer);
    const reviewerId = run.check.reviewerSessionId;
    // The row names the reviewer's conversation file before its child stops: the stage's details open it.
    if (reviewerId) await this.refreshState(reviewerId).catch(() => {});
    if (this.checkRuns.get(doerId) !== run) return;
    if (!run.reported) return this.endCheck(doerId, "failed", { reason: "no_verdict" });
    run.reported = false;
    if (run.check.state === "rechecking") return this.endCheck(doerId, settledCheckState(run.check.findings));
    const { findings } = run.check;
    if (!findings.length) return this.endCheck(doerId, "passed");
    run.check = { ...run.check, state: "fixing" };
    this.saveCheck(run.check);
    const reviewer = reviewerId ? this.registry.getSession(reviewerId) : undefined;
    if (!seriousFindings(findings).length) {
      await this.retireReviewer(run.check);
      if (this.checkRuns.get(doerId) !== run) return;
    }
    await this.sendAsKermanych(doerId, reviewHandoffText(reviewer?.name ?? "", findings, { pr: run.then !== "none" }), this.midTurn(doerId) ? "follow_up" : "prompt", { own: true });
  }

  // The doer answered the findings. Its word on the minor ones goes on the check. The serious ones
  // go back to the reviewer; with none the check has passed, over the changes as the doer left them
  // — else the next «Створити ПР» would review its own fixes again.
  private async afterFixTurn(doerId: string, run: CheckRun): Promise<void> {
    const said: string[] = [];
    for (const e of (this.map.get(doerId)?.transcript ?? []).toReversed()) {
      if (e.kind === "user_text") break;
      if (e.kind === "assistant_text") said.push(e.text);
    }
    run.check = { ...run.check, findings: applyMinorAnswers(run.check.findings, said.toReversed().join("\n")) };
    if (seriousFindings(run.check.findings).length) return this.recheck(doerId, run, said[0] ?? "");
    try {
      const s = this.registry.getSession(doerId);
      if (s) run.check = { ...run.check, fingerprint: (await this.checkInput(s, this.boundProject(s.projectId))).fingerprint };
    } catch (err) {
      console.warn(`[supervisor] the changes of session ${doerId} could not be read after its fixes: ${(err as Error).message}`);
    }
    if (this.checkRuns.get(doerId) === run) await this.endCheck(doerId, "passed");
  }

  // The same reviewer checks the doer's answers to the serious findings (decision 8), told the
  // doer's last words of that turn (`answer`) and the files that moved since it read the diff.
  private async recheck(doerId: string, run: CheckRun, answer: string): Promise<void> {
    const s = this.registry.getSession(doerId);
    const reviewerId = run.check.reviewerSessionId;
    if (!s || !reviewerId) return this.endCheck(doerId, "failed", { reason: "reviewer_error" });
    const input = await this.checkInput(s, this.boundProject(s.projectId));
    if (this.checkRuns.get(doerId) !== run) return;
    const prompt = reviewRecheckPrompt(seriousFindings(run.check.findings), answer, changedDiffSections(run.diff, input.diff));
    run.check = { ...run.check, state: "rechecking", fingerprint: input.fingerprint };
    run.diff = input.diff;
    this.saveCheck(run.check);
    await this.sendAsKermanych(reviewerId, prompt, "prompt");
    this.armCheckTimer(doerId, run);
  }

  // The reviewer's part is over: its child stops, and a pause on the plan's limit is not continued.
  // One still starting only has its process stopped: that fails its start, and startCheck removes
  // it. One already retired has no process left.
  private async retireReviewer(check: ReviewCheck): Promise<void> {
    const id = check.reviewerSessionId;
    if (!id) return;
    if (!this.checkOf.delete(id)) {
      const live = this.map.get(id);
      if (!live) return;
      live.live.status = "stopped";
      await live.rpc.stop().catch((err: unknown) => console.warn(`[supervisor] the starting reviewer of session ${check.sessionId} did not stop: ${(err as Error).message}`));
      return;
    }
    this.dropLimitPause(id);
    if (this.registry.getSession(id))
      await this.retireReviewChild(id).catch((err: unknown) => console.warn(`[supervisor] the reviewer of session ${check.sessionId} did not stop: ${(err as Error).message}`));
  }

  // A check ends. Its row says how, its reviewer retires (the conversation stays readable on its
  // row), the checked session's log gets a line and its card the result — and what the check was
  // started for goes on: the PR turn, or the minion run's next step. Not after a cancel: the
  // operator stepped in, and the next move is theirs. A second call for the same check is a no-op.
  private async endCheck(doerId: string, state: Exclude<ReviewCheckState, "reviewing" | "fixing" | "rechecking">, why: { reason?: ReviewCheckReason; detail?: string } = {}): Promise<void> {
    const run = this.checkRuns.get(doerId);
    if (!run) return;
    this.checkRuns.delete(doerId);
    clearTimeout(run.timer);
    const check: ReviewCheck = {
      ...run.check,
      // Ended before the doer's turn on the findings did: the minor ones got no answer.
      ...(run.check.state === "fixing" ? { findings: applyMinorAnswers(run.check.findings, "") } : {}),
      state,
      endedAt: new Date().toISOString(),
      ...(why.reason ? { reason: why.reason } : {}),
      ...(why.detail ? { detail: why.detail.slice(0, REVIEW_TEXT_MAX) } : {}),
    };
    this.saveCheck(check);
    await this.retireReviewer(check);
    void this.queueTaskReport(doerId, this.map.get(doerId)?.transcript);
    // Before a pull request the line rides the PR turn (a session woken for it rebuilds its log
    // from omp's history, which would lose a row appended now); else it goes into the log as it is.
    const follows = run.then === "pr" && state !== "cancelled" && !!this.registry.getSession(doerId);
    if (!follows) this.checkNotice(doerId, checkEndNotice(check), state === "unresolved" || state === "failed" ? "warn" : "info");
    if (state === "cancelled" || !this.registry.getSession(doerId)) return;
    try {
      if (run.then === "pr") await this.openPullRequest(doerId, check, checkEndNotice(check));
      else if (run.then === "minion") await this.afterMinionCheck(doerId, check);
      // The operator's own ⚖ opens no PR — unless the agent asked for one while it answered.
      else await this.openAskedPr(doerId);
    } catch (err) {
      console.warn(`[supervisor] nothing followed the check of session ${doerId}: ${(err as Error).message}`);
      this.checkNotice(doerId, { text: `після перевірки ПР не запущено: ${(err as Error).message}`, code: "check_pr_failed", params: { reason: (err as Error).message } }, "warn");
    }
  }

  // The operator stepped into a check from either side of it: the checked session's or its
  // reviewer's (decision 21). Stepping in on the reviewer's side touches nothing of the checked
  // session, so a minion run held `queued` for that check would wait forever: it ends `stopped`
  // and rests on review, where the operator takes it on.
  private async cancelCheck(id: string, reason: ReviewCheckReason): Promise<void> {
    const doerId = this.checkOf.get(id);
    const heldRun = doerId !== undefined && this.checkRuns.get(doerId)?.then === "minion";
    // Nothing opens a PR behind the operator: the agent asks again when it is done.
    this.prAsked.delete(doerId ?? id);
    if (reason === "stopped") this.prTurns.delete(doerId ?? id);
    await this.endCheck(doerId ?? id, "cancelled", { reason });
    if (reason === "operator_message") await this.notePrTurnMessage(doerId ?? id);
    if (!heldRun) return;
    await this.endMinionRun(doerId);
    this.settleMinionRest(doerId, "in_review");
  }

  // «Пропустити» on a running check (decision 13): before a pull request, the PR turn goes out
  // without it; the operator's own ⚖ just stops. Not a minion run's: nobody skips that one. While
  // the doer answers minor findings alone the review is done and has passed: skipping ends the wait.
  async skipCheck(id: string): Promise<{ ok: true }> {
    const run = this.checkRuns.get(id);
    if (!run) throw new CodedError("check_not_running", "перевірка цієї сесії зараз не триває");
    if (run.then === "minion") throw new Error("a «Посіпака» run's check cannot be skipped");
    if (run.then === "pr" && run.check.state === "fixing" && !seriousFindings(run.check.findings).length) await this.endCheck(id, "passed");
    else if (run.then === "pr") await this.endCheck(id, "skipped", { reason: "operator_skip" });
    else {
      // The agent may have asked for its pull request while it answered this ⚖: that ends too.
      this.prAsked.delete(id);
      await this.endCheck(id, "cancelled", { reason: "stopped" });
    }
    return { ok: true };
  }

  // «Передати незакрите виконавцю» on a settled check (decision 12): the findings still open go
  // to the session as Kermanych's message — an ordinary turn, with no recheck after it.
  async handCheckFindings(id: string): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const check = this.checks.get(id);
    const open = check && !reviewCheckActive(check) ? unresolvedFindings(check.findings) : [];
    if (!check || !open.length) throw new Error("the check left no open findings");
    const reviewer = check.reviewerSessionId ? this.registry.getSession(check.reviewerSessionId) : undefined;
    await this.sendAsKermanych(id, reviewHandoffText(reviewer?.name ?? "", open, { pr: false }), this.midTurn(id) ? "follow_up" : "prompt");
    return { ok: true };
  }

  // «У Знахідки» on a minor finding the agent did not fix: it waits for the operator there, with a
  // link to the session's pull requests. A second call answers with the same one.
  fileCheckFinding(id: string, n: number): { findingId: string } {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const check = this.checks.get(id);
    const f = check && !reviewCheckActive(check) ? check.findings.find((x) => x.id === n) : undefined;
    if (!check || !f || !isLeftMinor(f)) throw new Error("the check left no such minor finding");
    if (f.findingId) return { findingId: f.findingId };
    const prs = [s.prUrl, ...(s.extraRepos ?? []).map((r) => r.prUrl)].filter((url): url is string => !!url);
    const findingId = this.registry.addFinding(id, leftMinorReport(f, prs, this.registry.getUiLocale())).id;
    this.saveCheck({ ...check, findings: check.findings.map((x) => (x.id === n ? { ...x, findingId } : x)) });
    return { findingId };
  }

  // ── A pull request the agent opens by itself (docs/specs/2026-12-24-self-opened-pr-review.md) ──

  // The PR turn Kermanych sent is what may open the pull request: the branch went through the check
  // (or its skip, or its failure) on the way to it. Not once the branch got commits of its own after
  // the operator wrote: that is new work nobody reviewed. The turn's own base merge, with the
  // operator's answer about its conflicts, is not. A minion run's phase says it across a restart.
  private async prTurnSent(s: Session): Promise<boolean> {
    if (s.minion === true && this.minionRun(s.id)?.phase === "pr") return true;
    if (!this.prTurns.has(s.id)) return false;
    const marks = this.prTurns.get(s.id);
    if (!marks) return true;
    try {
      const { own, linked } = await this.checkBases(s, this.boundProject(s.projectId));
      // A repository linked since has no mark: its changes are new.
      if ([own, ...linked].some((r) => !marks.some((m) => m.dir === r.dir))) return false;
      return !(await Promise.all(marks.map((m) => this.worktree.hasNewWork(m)))).includes(true);
    } catch {
      // checkDue meets the same failure, and says it.
      return false;
    }
  }

  // The operator writes to a session whose PR turn was sent: the branch as it stands now is what
  // that turn may still open (prTurnSent). A branch git cannot read keeps no mark.
  private async notePrTurnMessage(id: string): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s || !this.prTurns.has(id) || this.prTurns.get(id) !== undefined) return;
    try {
      const { own, linked } = await this.checkBases(s, this.boundProject(s.projectId));
      const marks = await Promise.all([own, ...linked].map((r) => this.worktree.workMark(r.dir, r.target, r.from)));
      if (this.prTurns.has(id)) this.prTurns.set(id, marks);
    } catch {
      this.prTurns.delete(id);
    }
  }

  // `open_pull_request` is about to open one (PrToolsPort). Undefined: it may — the PR turn, a
  // session that already has a PR, or a branch no check is due for (checkDue: the switch is off,
  // only documents, native, already checked). Else the answer for the agent, and its call counts as
  // «Створити ПР» once the turn ends (openAskedPr) — except on a way that leads to a PR turn by
  // itself. A scheduled run is retired with its turn, so nothing could follow it. Never throws: a
  // branch git cannot read does not hold its pull request back (decision 20 of the check's spec).
  async prGate(id: string): Promise<string | undefined> {
    const s = this.registry.getSession(id);
    if (!s || s.prOpened || this.scheduleRuns.has(id) || (await this.prTurnSent(s))) return undefined;
    if (!this.registry.getReviewCheckSettings(s.projectId).enabled) return undefined;
    const minion = s.minion === true;
    const phase = minion ? this.minionRun(id)?.phase : undefined;
    const running = this.checkRuns.get(id);
    if ((running && running.then !== "none") || phase === "review" || phase === "docs") return reviewFirstText({ underWay: true, minion });
    if (!running) {
      try {
        if (!(await this.checkDue(s, this.boundProject(s.projectId))).input) return undefined;
      } catch (err) {
        console.warn(`[supervisor] no check before the pull request session ${id} opens itself: ${(err as Error).message}`);
        return undefined;
      }
    }
    // A turn stopped while git ran asks for nothing any more.
    if (this.midTurn(id) && !this.prAsked.has(id)) {
      this.prAsked.set(id, {});
      this.checkNotice(id, { text: "агент просить відкрити ПР: після цього ходу Kermanych спершу перевірить гілку", code: "check_pr_asked" });
      this.pushUpdate(id);
    }
    return reviewFirstText({ underWay: false, minion: phase === "work" });
  }

  // The turn whose agent asked for its pull request is over (onRpcEvent), or the operator's own ⚖
  // it asked during (endCheck): on as «Створити ПР». Documentation the project requires and the
  // branch lacks gets one turn first, like a minion run's; its end comes back here. A check still in
  // flight comes back through endCheck. Never throws: what did not start is said in the log, and
  // announced (`pr_ask_failed`) — the turn's end was not, and the session waits on the operator now.
  private async openAskedPr(id: string): Promise<void> {
    const ask = this.prAsked.get(id);
    if (!ask || this.checkRuns.has(id) || this.midTurn(id)) return;
    let failed: Notice | undefined;
    try {
      if (!ask.docsSent) {
        ask.docsSent = true;
        if ((await this.completeDocs(id)).sent) return;
        // The operator stepped in meanwhile.
        if (this.prAsked.get(id) !== ask) return;
      }
      await this.createPullRequest(id);
    } catch (err) {
      const reason = (err as Error).message;
      console.warn(`[supervisor] the pull request session ${id} asked for was not started: ${reason}`);
      failed = { text: `агент просив відкрити ПР, але його не запущено: ${reason}`, code: "check_pr_ask_failed", params: { reason } };
      this.checkNotice(id, failed, "warn");
    }
    if (this.prAsked.get(id) === ask) this.prAsked.delete(id);
    this.pushUpdate(id);
    const s = failed && this.registry.getSession(id);
    if (failed && s && awaitsOperator(this.merge(s))) this.events.next({ type: "pr_ask_failed", sessionId: id, notice: failed });
  }

  // A pull request was recorded outside the PR turn: when its branch was due a check, the
  // «Перевірка» stage says there was none and offers ⚖. Also when git cannot say whether it was due.
  private async markUnchecked(s: Session): Promise<void> {
    let input: CheckInput | undefined;
    let detail: string | undefined;
    try {
      input = (await this.checkDue(s, this.boundProject(s.projectId))).input;
      if (!input) return;
    } catch (err) {
      detail = (err as Error).message.slice(0, REVIEW_TEXT_MAX);
    }
    if (this.checkRuns.has(s.id) || !this.registry.getSession(s.id)) return;
    const at = new Date().toISOString();
    this.saveCheck({ id: randomUUID(), sessionId: s.id, trigger: "pr", state: "failed", reason: "pr_unchecked", startedAt: at, endedAt: at, findings: [], ...(detail ? { detail } : {}), ...(input ? { fingerprint: input.fingerprint } : {}) });
    this.checkNotice(s.id, { text: "ПР відкрито без перевірки", code: "check_pr_unchecked" }, "warn");
  }

  // The checks as the previous process left them. One it left in flight ended with it (decision
  // 20): its row says so, and its reviewer is history — a cut turn of its is never continued.
  private restoreChecks(): void {
    this.checks = this.registry.latestChecks();
    for (const [id, check] of this.checks) {
      if (!reviewCheckActive(check)) continue;
      const findings = check.state === "fixing" ? applyMinorAnswers(check.findings, "") : check.findings;
      const ended: ReviewCheck = { ...check, findings, state: "failed", reason: "restart", endedAt: new Date().toISOString() };
      this.checks.set(id, ended);
      this.registry.saveCheck(ended);
      if (check.reviewerSessionId && this.registry.getSession(check.reviewerSessionId)) this.registry.updateSession(check.reviewerSessionId, { status: "merged" });
    }
  }

  // «Виконати тестування» (docs/specs/2026-11-04-qa-tester-agent.md, decisions 1, 9, 11, 12): a
  // FRESH `review` child stamped `tester` in the doer's worktree, read-only like «Ревізор» but
  // handed the session browser, the doer's preview and the QA tools. The in-scope verdicts of the
  // card are cleared first (they describe old code). It takes an agent slot and waits for one in
  // the queue like any agent launch.
  async runTester(parentId: string, scope: QaRunScope): Promise<Session> {
    const s = this.registry.getSession(parentId);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    // The app under test is the repository the session's preview runs from (multi-repo decision 7):
    // its project's platform and its «Тестувальник» settings.
    const app = previewProject(this.registry, s) ?? g;
    const live = this.map.get(parentId);
    const midTurn = live && (live.state.status === "thinking" || live.state.status === "tool") ? live.state.status : undefined;
    // The doer's preview config (docs/specs/2026-11-04-session-env-and-tester-preview-gate.md,
    // decision 3). A session the preview refuses (finished, not an agent, no browser) is refused
    // by an earlier reason, so an unreadable one stays unknown here.
    let previewConfig: PreviewConfigStatus | undefined;
    try {
      previewConfig = this.preview?.info(parentId).config;
    } catch {
      previewConfig = undefined;
    }
    const refusal = testerRefusal({
      kind: s.kind,
      status: midTurn ?? s.status,
      worktree: s.worktree,
      worktreePath: s.worktreePath,
      taskId: s.taskId,
      runningTester: !!activeTesterOf(this.registry.listActiveSessions(), parentId),
      browserHost: !!browserHost(),
      platform: app.platform,
      previewConfig: previewConfig?.kind,
    });
    if (refusal === "no-preview" && previewConfig?.kind === "invalid") throw new Error(`set up the live preview first: ${PREVIEW_CONFIG_PATH} is invalid: ${previewConfig.error}`);
    if (refusal) throw new Error(TESTER_REFUSALS[refusal]);
    const taskId = s.taskId!;

    const client = this.auth.cloudClient();
    const card = await getTask(client, taskId);
    if (!card) throw new Error("the task card is not visible");
    const items = card.qaChecklist?.items ?? [];
    const inScope = qaItemsInScope(items, scope);
    if (items.length && !inScope.length) throw new Error("nothing to test: every checklist item passed — run all items instead");
    if (inScope.length) {
      const checklist = await patchQaItems(client, taskId, inScope.map((i) => i.id), {}, ["agent"]);
      this.events.next({ type: "qa_checklist_update", taskId, checklist });
    }

    const cwd = this.sessionFolder(s) ?? (s.worktreePath || g.localRepoPath);
    const settings = this.registry.getTesterSettings(app.id);
    // A card with no checklist yet: the tester composes one by the `qa-tester` skill first.
    const { template, block } = await this.agentPrompt(s, TESTER_AGENT_ID, cwd, items.length ? [] : ["qa-tester"]);
    // Screenshots go under the tested repository's `docs/`: in a multi-repo session its folder leads the path.
    const folder = this.repoEntry(s, app.id)?.folder;
    const shots = `${folder ? `${folder}/` : ""}${qaScreenshotDir(new Date(), s.branch)}`;
    const prompt =
      renderInstruction(
        agentById(TESTER_AGENT_ID)!,
        {
          task: s.task,
          loginPath: testerLoginPathLine(settings.loginPath, app.platform),
          accounts: testerAccountsBlock(settings.accounts),
          notes: testerNotesBlock(settings.notes),
          items: testerItemsBlock(inScope),
        },
        template,
      ) +
      `\n\n${testerContract(shots, app.platform)}` +
      block;

    // The model and effort ride the row (docs/specs/2026-11-18-faster-tester-runs.md, decisions 1
    // and 2): the operator's choice, else the fast default; a model this machine's catalogue lacks
    // falls back to the project's default (and with neither, omp's own). On the row, a run the slot
    // queue replays after a restart starts on the same pair, and the session header shows it.
    const model = (await this.models.validModel(settings.model || TESTER_DEFAULT_MODEL)) ?? (await this.models.validModel(g.defaultModel));
    const child = this.registry.createSession({
      projectId: s.projectId,
      name: prefixedSessionName(this.registry.getUiLocale(), "tester", s.name),
      task: s.task,
      worktreePath: "",
      branch: "",
      worktree: false,
      kind: "review",
      parentSessionId: parentId,
      runtime: "omp",
      tester: true,
      model,
      effort: settings.effort || TESTER_DEFAULT_EFFORT,
    });
    // Run now in a free slot, or replayed by the queue when one frees up. The prompt rides the wait
    // so an api restart can start the run (restoreSlotQueue).
    await this.withSlot(child, () => this.startTester(child, cwd, prompt), () => this.startTester(child, cwd, prompt, true), { text: prompt, kermanych: true, launch: true });
    this.pushUpdate(child.id);
    return this.merge(child);
  }

  // Where a tester run works: its parent's session folder or worktree, the project checkout of an
  // in-place parent, or — a «Тестування» run on a branch — its testing copy's worktree.
  private testerCwd(child: Session): string {
    const parent = child.parentSessionId ? this.registry.getSession(child.parentSessionId) : undefined;
    const copy = parent || !child.parentSessionId ? undefined : this.registry.getTestingCopy(child.parentSessionId);
    return (parent && sessionFolderOf(parent)) || parent?.worktreePath || copy?.worktreePath || this.boundProject(child.projectId).localRepoPath;
  }

  // Spawn a tester child with its opening prompt; a failed spawn removes the row like «Ревізор».
  // `waited`: nobody awaits this start any more, so the row stays to say that it failed (replayFailed).
  private async startTester(child: Session, cwd: string, prompt: string, waited = false): Promise<void> {
    if (!this.registry.getSession(child.id)) return; // discarded while it waited
    const configPath = await this.ompSkills(child, cwd, child.id);
    const extensionPath = await this.ompTriggers(child, cwd, child.id);
    const browserMcp = this.browser?.bindingFor(child.id);
    const cross = await this.crossRepoSpawn(child);
    const rpc = createRuntime({ cwd, addDirs: cross.addDirs, ...(child.model ? { model: child.model } : {}), ...(child.effort ? { thinking: child.effort } : {}), ...launchToolsFor({ kind: "review" }), ...(await this.spawnOpts(child.id, cwd, configPath)), ...(extensionPath ? { extensionPath } : {}), ...(browserMcp ? { mcp: browserMcp } : {}), ...this.systemAppendOpts(child.id, child.projectId, "review", undefined, cross.append, cross.read) });
    const childLive = this.wireLive(child.id, rpc, "queued");
    try {
      await this.startChild(child.id, rpc);
      this.appendEntry(child.id, this.userEntry(prompt, undefined, { kermanych: true }));
      rpc.prompt(kermanychMessagePrompt(prompt));
    } catch (err) {
      this.stopPoll(childLive);
      await rpc.stop().catch(() => {});
      this.map.delete(child.id);
      this.toolDetails.dropSession(child.id);
      this.skillLabels.delete(child.id);
      this.browser?.revoke(child.id);
      if (!waited) {
        this.registry.removeSession(child.id);
        this.events.next({ type: "session_removed", sessionId: child.id });
      }
      throw err;
    }
  }

  // A tester run ends: its child stops, its row is history (`merged`), and its browser view goes
  // with its in-memory partition (decision 7). ⤴ on a tester, and the parent's finish, end here —
  // and so does the reviewer of a check that is over (endCheck), which has no view to close.
  private async retireReviewChild(id: string): Promise<void> {
    this.unpark(id);
    const live = this.map.get(id);
    if (live) {
      live.live.status = "stopped";
      this.stopPoll(live);
      await live.rpc.stop();
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    browserHost()?.close(id);
    this.browser?.revoke(id);
    this.registry.updateSession(id, { status: "merged" });
    this.pushUpdate(id);
    this.drainSlots();
  }

  // «Тестування» (docs/specs/2026-12-02-testing-scenarios.md, decisions 1, 9, 13): the agent that
  // walks a saved scenario. The parent is the tested session or a testing copy, `cwd` its worktree;
  // TestingService has resolved both and owns the run's life.
  async runTestScenario(input: {
    projectId: string;
    parentId: string;
    cwd: string;
    runId: string;
    scenario: Pick<TestScenario, "title" | "description">;
    target: TestRunTarget;
    plan: TestRunPlan;
  }): Promise<Session> {
    const g = this.boundProject(input.projectId);
    const settings = this.registry.getTesterSettings(input.projectId);
    const { template, block } = await this.agentPrompt(input.projectId, SCENARIO_TESTER_AGENT_ID, input.cwd);
    const description = input.scenario.description.trim();
    const prompt =
      renderInstruction(
        agentById(SCENARIO_TESTER_AGENT_ID)!,
        {
          loginPath: testerLoginPathLine(settings.loginPath, g.platform),
          scenario: description ? `«${input.scenario.title}»\n\n${description}` : `«${input.scenario.title}»`,
          target: testRunTargetLine(input.target),
          accounts: testerAccountsBlock(settings.accounts),
          notes: testerNotesBlock(settings.notes),
          steps: testRunStepsBlock(input.plan),
        },
        template,
      ) +
      `\n\n${scenarioTesterContract(g.platform, testDataMark(new Date()))}` +
      block;
    return this.launchTestRun(g, input, { name: prefixedSessionName(this.registry.getUiLocale(), "scenario", input.scenario.title), task: input.scenario.title, prompt, model: settings.model, effort: settings.effort || TESTER_DEFAULT_EFFORT });
  }

  // «Дослідницьке тестування» (docs/specs/2026-12-06-exploratory-testing.md): the agent of a run
  // that walks no scenario — it explores the app as a new user and records the flow it builds.
  // `scenarios` and `explored` are what the project's scenarios and earlier explorations already
  // cover, so it builds something new. The effort the tester settings leave unset is a notch above
  // a scenario run's: here the agent decides where to go (decision 10).
  async runTestExploration(input: {
    projectId: string;
    parentId: string;
    cwd: string;
    runId: string;
    target: TestRunTarget;
    hint: string;
    scenarios: readonly Pick<TestScenario, "title" | "description" | "steps">[];
    explored: readonly string[];
  }): Promise<Session> {
    const g = this.boundProject(input.projectId);
    const settings = this.registry.getTesterSettings(input.projectId);
    const { template, block } = await this.agentPrompt(input.projectId, EXPLORATORY_TESTER_AGENT_ID, input.cwd);
    const prompt =
      renderInstruction(
        agentById(EXPLORATORY_TESTER_AGENT_ID)!,
        {
          loginPath: testerLoginPathLine(settings.loginPath, g.platform),
          target: testRunTargetLine(input.target),
          focus: explorationFocusBlock(input.hint),
          accounts: testerAccountsBlock(settings.accounts),
          notes: testerNotesBlock(settings.notes),
          flows: explorationFlowsBlock(input.scenarios, input.explored),
        },
        template,
      ) +
      `\n\n${exploratoryTesterContract(g.platform, testDataMark(new Date()))}` +
      block;
    const locale = this.registry.getUiLocale();
    return this.launchTestRun(g, input, { name: prefixedSessionName(locale, "exploration", input.target.branch), task: explorationTaskName(locale), prompt, model: settings.model, effort: settings.effort || EXPLORATION_DEFAULT_EFFORT });
  }

  // The agent of a «Тестування» run, of a scenario or exploratory: a FRESH `review` child stamped
  // `tester` — the QA tester's temporary browser, credential tools, the parent's preview, the
  // Mobile clean start — and `testRun`, which swaps the QA tools for the run's and takes it off the
  // agent slots: it starts at once. `as.model` is the tester settings' choice (decision 13), with
  // the same fallbacks as runTester.
  private async launchTestRun(
    g: Project,
    at: { parentId: string; cwd: string; runId: string },
    as: { name: string; task: string; prompt: string; model: string; effort: ThinkingLevel },
  ): Promise<Session> {
    const model = (await this.models.validModel(as.model || TESTER_DEFAULT_MODEL)) ?? (await this.models.validModel(g.defaultModel));
    const child = this.registry.createSession({
      projectId: g.id,
      name: as.name,
      task: as.task,
      worktreePath: "",
      branch: "",
      worktree: false,
      kind: "review",
      parentSessionId: at.parentId,
      runtime: "omp",
      tester: true,
      testRun: at.runId,
      model,
      effort: as.effort,
    });
    await this.startTester(child, at.cwd, as.prompt);
    this.pushUpdate(child.id);
    return this.merge(child);
  }

  // A «Тестування» run ended (or an api restart left it behind): retired like a QA run, the row kept
  // for the run's log. A row already gone (its parent was deleted) has nothing left to retire.
  async retireTestRun(id: string): Promise<void> {
    if (!this.registry.getSession(id)) return;
    await this.retireReviewChild(id);
  }

  // One session as the UI sees it (the live status over the row's), for a guard outside this service.
  sessionView(id: string): Session | undefined {
    const s = this.registry.getSession(id);
    return s ? this.merge(s) : undefined;
  }

  // Pour a discussion branch back into its parent: inject a (reviewed) summary as a message into
  // the parent's live conversation, then retire the child as merged.
  // A tester's message is built from its verdicts on the card, not its last words
  // (docs/specs/2026-11-04-qa-tester-agent.md, decision 13); when every item passed, nothing is sent.
  // «Ревізор» is not merged: its findings go to the agent by themselves
  // (docs/specs/2026-12-22-agent-team-workflow.md, decision 16).
  async mergeDiscussion(childId: string, summary?: string): Promise<{ merged: true }> {
    const c = this.registry.getSession(childId);
    if (!c) throw new Error("session not found");
    if ((c.kind !== "discussion" && c.kind !== "review") || !c.parentSessionId)
      throw new Error("not a discussion or review branch");
    const parentId = c.parentSessionId;
    // A «Тестування» run ends by itself and hands nothing to a parent: its verdicts are the run's
    // (docs/specs/2026-12-02-testing-scenarios.md).
    if (c.testRun) throw new Error("a «Тестування» run is not merged: stop it on the «Тестування» page");
    if (isReviewerSession(c)) throw new Error("a review is not merged: «Ревізор» hands its findings to the agent itself");

    if (c.tester === true) {
      const taskId = this.registry.getSession(parentId)?.taskId;
      // A card that cannot be read throws here and leaves the child intact.
      const card = taskId ? await getTask(this.auth.cloudClient(), taskId) : undefined;
      const handoff = qaHandoffText(c.name, c.id, card?.qaChecklist?.items ?? []);
      // Retired first: the doer's first turn on the failures may need the device the run held
      // (docs/specs/2026-11-04-tester-mobile-device.md, decision 2). The verdicts stay on the card.
      await this.retireReviewChild(childId);
      if (handoff) {
        const parentLive = this.map.get(parentId);
        const busy = parentLive && (parentLive.state.status === "thinking" || parentLive.state.status === "tool");
        await this.sendAsKermanych(parentId, handoff, busy ? "follow_up" : "prompt");
      }
      return { merged: true };
    }
    const live = this.map.get(childId);
    const last = [...(live?.transcript ?? [])]
      .reverse()
      .find((e) => e.kind === "assistant_text") as { kind: "assistant_text"; text: string } | undefined;
    const text = (summary?.trim() || last?.text || "").trim();
    if (!text) throw new Error("nothing to merge — the branch has no conclusion yet");
    const wrapped = `[Висновок гілки «${c.name}»]: ${text}`;

    const parentLive = this.map.get(parentId);
    const mode: "prompt" | "follow_up" =
      parentLive && (parentLive.state.status === "thinking" || parentLive.state.status === "tool")
        ? "follow_up"
        : "prompt";
    // sendMessage resumes a dormant parent; if it throws, the child is left intact.
    await this.sendAsKermanych(parentId, wrapped, mode);

    if (live) {
      live.live.status = "stopped";
      this.stopPoll(live);
      await live.rpc.stop();
      this.map.delete(childId);
      this.toolDetails.dropSession(childId);
      this.skillLabels.delete(childId);
    }
    this.registry.updateSession(childId, { status: "merged" });
    this.pushUpdate(childId);
    return { merged: true };
  }

  private appendEntry(id: string, entry: TranscriptEntry) {
    const l = this.map.get(id)!;
    l.transcript.push(entry);
    this.events.next({ type: "transcript_append", sessionId: id, entry });
  }

  // A session's log out of omp's history. An opening may name the session whose task its row shows
  // (withOpeningAddendum): a fork's history names the session it was forked from.
  private historyTranscript(id: string, messages: unknown[]) {
    return messagesToTranscript(messages, { skillSource: this.skillSource(id), taskOf: (sessionId) => this.registry.getSession(sessionId)?.task });
  }

  // Rebuild a transcript from omp's converted history and file the full tool output that
  // came with it, so a row opened after a reload can still expand through
  // GET /sessions/:id/tools/:callId instead of 410-ing.
  private rehydrate(l: Live, id: string, messages: unknown[]) {
    this.recallTurnError(id, messages);
    const { entries, full, shots } = this.historyTranscript(id, messages);
    this.keepShots(id, shots);
    l.transcript = entries;
    for (const [callId, lines] of full) this.toolDetails.put(id, callId, lines);
  }

  // The images the session's tool rows name, written into its shot folder before the rows reach
  // the UI (docs/specs/2026-12-18-agent-screenshots.md, decision 2). A failed write costs the
  // thumbnail, never the transcript.
  private keepShots(id: string, shots: readonly ShotBytes[]): void {
    try {
      putShots(id, shots);
    } catch (err) {
      console.warn(`[supervisor] could not keep the screenshots of session ${id}: ${(err as Error).message}`);
    }
  }

  // Complete a pending tool row in place from the reduced patch and notify clients.
  // Match by exact toolCallId when omp provides one, else the oldest pending
  // entry of the same tool name (FIFO — correct for interchangeable parallel calls).
  // `toolRowMatches` is the shared rule: the patch's tool name comes off the wire, where a
  // skill row still reads `read`, and for a frame with no toolCallId the id clause cannot
  // match at all — the reducer minted the patch id from the end stamp, the row from the start.
  private finishTool(id: string, patch: Extract<TranscriptEntry, { kind: "tool" }>, lines?: ToolLine[]) {
    const l = this.map.get(id);
    if (!l) return;
    const entry =
      l.transcript.find((x) => x.kind === "tool" && x.id === patch.id) ??
      l.transcript.find((x) => x.kind === "tool" && x.status === "pending" && toolRowMatches(x.tool, patch.tool));
    // The call is over either way: release its streaming state under both ids, since a frame
    // with no toolCallId makes the reducer mint one that differs from the row's.
    l.toolStarted.delete(patch.id);
    l.toolArgs.delete(patch.id);
    if (!entry || entry.kind !== "tool") return;
    // An unlabelled call makes the reducer mint an id it cannot correlate, so it returns no
    // wall time — but the row's own start stamp is right here, and `patch.at` is the end stamp.
    const started = l.toolStarted.get(entry.id);
    l.toolStarted.delete(entry.id);
    l.toolArgs.delete(entry.id);
    // Filed under the row's own id, not the frame's, or the expand endpoint would look in the
    // wrong slot for exactly the calls omp did not label.
    if (lines?.length) this.toolDetails.put(id, entry.id, lines);
    entry.status = patch.status;
    entry.stat = patch.stat;
    entry.count = patch.count;
    entry.ms = patch.ms ?? (started === undefined ? undefined : patch.at - started);
    entry.detail = patch.detail;
    if (patch.images) entry.images = patch.images;
    // The patch only carries a target when the result improved on the one derived at call time.
    if (patch.target) entry.target = patch.target;
    // `target` rides along too: it is the one display field the result can improve on, so
    // omitting it left the client's copy of the row disagreeing with GET /sessions/:id/transcript.
    this.events.next({
      type: "transcript_update", sessionId: id, id: entry.id, status: entry.status as "ok" | "error",
      target: entry.target, stat: entry.stat, count: entry.count, ms: entry.ms, detail: entry.detail,
      ...(entry.images ? { images: entry.images } : {}),
    });
  }

  // Strictly increasing so every entry gets a distinct id, even when two frames land in
  // the same millisecond.
  private stamp(): number {
    this.lastStamp = Math.max(Date.now(), this.lastStamp + 1);
    return this.lastStamp;
  }

  // Echo the user's own message (initial task or follow-up) into the transcript so
  // the log reads as a full conversation. Images ride along as data URLs for render.
  // `kermanych`: one of Kermanych's own messages, which the log folds to one line
  // (docs/specs/2026-12-22-collapse-kermanych-instructions.md); the child gets it under
  // kermanychMessagePrompt's mark, so a log rebuilt from history folds it too.
  private userEntry(text: string, images?: ImageInput[], opts: { voice?: boolean; kermanych?: boolean } = {}): TranscriptEntry {
    const at = this.stamp();
    return {
      kind: "user_text", id: `u${at}`, at, text,
      ...(images?.length ? { images: images.map((i) => `data:${i.mimeType};base64,${i.data}`) } : {}),
      ...(opts.voice ? { via: "voice" as const } : {}),
      ...(opts.kermanych ? { from: "kermanych" as const } : {}),
    };
  }

  // A Kermanych-authored row in the conversation. A fired trigger changed what the child was
  // asked, so the transcript has to say so: an invisible trigger is a session that behaves
  // differently for no reason the operator can read back.
  private noticeEntry(notice: string | Notice, level: "info" | "warn" | "error" = "info"): TranscriptEntry {
    const at = this.stamp();
    const n: Notice = typeof notice === "string" ? { text: notice } : notice;
    return {
      kind: "notice",
      id: `n${at}`,
      at,
      level,
      text: n.text,
      ...(n.code ? { code: n.code } : {}),
      ...(n.params ? { params: n.params } : {}),
    };
  }

  private onRpcEvent(id: string, e: RpcEvent) {
    const l = this.map.get(id);
    if (!l) return;
    // omp's host tool frames carry no agent output: handled here, never reduced.
    if (e.type === "host_tool_call" || e.type === "host_tool_cancel") return this.onHostToolFrame(id, l, e);
    // Subagent map: lifecycle/progress/event frames are change signals (re-snapshot the
    // registry); a finished `task` tool carries rich per-subagent details in its result.
    if (e.type === "subagent_lifecycle" || e.type === "subagent_progress" || e.type === "subagent_event") {
      this.refreshSubagents(id);
    } else if (e.type === "tool_execution_end" && (e as Extract<RpcEvent, { type: "tool_execution_end" }>).toolName === "task") {
      this.mergeTaskDetails(l, (e as Extract<RpcEvent, { type: "tool_execution_end" }>).result?.details);
      this.emitSubagents(id, l);
    }
    if (e.type === "tool_execution_end") void this.syncBranch(id).catch(() => {});
    // Progress heartbeat (in-memory) — distinct from last_activity_at, which user sends also
    // bump. The UI uses this to spot a wedged turn. `response` frames are replies to the
    // supervisor's OWN commands (chiefly the 2s get_state poll below), not agent progress:
    // counting them is what made a wedged turn invisible — the poll kept answering, so
    // lastEventAt never aged and the stall banner never fired. Only genuine agent events count
    // here; refreshState moves the clock while omp is busy with what gives no events.
    const stalled = l.live.stalled === true;
    if (e.type !== "response") {
      l.live.lastEventAt = Date.now();
      l.live.stalled = undefined;
      l.retryAt = e.type === "auto_retry_start" && "delayMs" in e && typeof e.delayMs === "number" ? Date.now() + e.delayMs : undefined;
      // Any agent event counts as activity, except per-token streaming deltas
      // (message_update) and subagent telemetry (subagent_*) — both arrive in bursts, and a
      // DB write per frame would amplify one long subagent run into sustained writes. The
      // in-memory heartbeat above still bumps, so a busy subagent never trips a false stall.
      if (e.type !== "message_update" && e.type !== "subagent_lifecycle" && e.type !== "subagent_progress" && e.type !== "subagent_event") {
        try {
          this.registry.touchSession(id);
        } catch {
          /* never let a bookkeeping write break the event stream */
        }
      }
    }
    const before = l.state.status;
    l.state = reduceStatus(l.state, e);
    // A tool the agent ran in parallel with `ask_decisions` (one assistant message, several
    // calls) ends while the form still waits: its frames must not take the session off
    // `waiting_input`, or `pendingUiRequest` is cleared and the form vanishes behind «Думаю…»
    // while the call blocks forever. Only the form's own end frame or the turn's end close it.
    const open = l.questionnaire;
    if (
      open?.started &&
      l.state.status !== "waiting_input" &&
      e.type !== "agent_end" &&
      !(e.type === "tool_execution_end" && "toolCallId" in e && e.toolCallId === open.toolCallId)
    )
      l.state = { status: "waiting_input", prior: l.state.status };
    // The child reported on the turn it was sent: its status alone says whether it holds a slot.
    if (l.state.status !== before) l.turnPending = false;
    // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md): the
    // row says a turn runs from the child's first frame of it to its terminal `agent_end`, so a
    // start that still finds the mark knows the restart cut that turn.
    if (!l.turnOpen && (l.state.status === "thinking" || l.state.status === "tool")) {
      l.turnOpen = true;
      this.registry.setTurnOpen(id, new Date().toISOString());
      this.clearReply(id);
      this.releaseHold(id);
    }
    // Whether the plan's usage limit («Пауза на ліміті») or another error of the provider ended the
    // turn is told by its last assistant message.
    if (e.type === "message_end") {
      const m = (e as Extract<RpcEvent, { type: "message_end" }>).message;
      if (m?.role === "assistant") {
        l.limitStop = limitStopOf(m);
        l.turnError = turnErrorOf(m);
      }
    }
    // One reducer for the live stream and for rehydrated history, so a session that
    // streamed and the same session after a reload produce identical entries.
    const reduced = reduceRpcEvents([e], {
      now: () => this.stamp(),
      textBuf: l.textBuf,
      thinkBuf: l.thinkBuf,
      startedAt: l.toolStarted,
      pendingArgs: l.toolArgs,
      skillSource: this.skillSource(id),
    });
    l.textBuf = reduced.textBuf;
    l.thinkBuf = reduced.thinkBuf;
    this.keepShots(id, reduced.shots);
    let spent = false;
    for (const entry of reduced.entries) {
      // A completion carries no new entry — it patches the pending one in place, and files its
      // full output under the id of the row it actually patched.
      if (entry.kind === "tool" && entry.status !== "pending") this.finishTool(id, entry, reduced.full.get(entry.id));
      else this.appendEntry(id, entry);
      // docs/specs/2026-12-03-project-worktree-setup.md, decision 8: each finished shell command of
      // a session whose worktree ran no setup is checked for a self-made install.
      if (entry.kind === "tool" && entry.status !== "pending" && entry.tool === "bash" && entry.target) this.noteSelfInstall(id, l, entry.target, entry.at);
      // A finished turn is the only frame carrying accounting; fold it into the session's
      // lifetime total. LIVE turns only — rehydrate() replays omp's history into the
      // transcript on every resume AND on every fork, so counting there would both double
      // count a resumed agent and bill a discussion branch for its parent's turns. The
      // price of that rule: agents whose turns predate this counter stay blank rather than
      // guess, which is the same contract every other figure in the app keeps.
      if (entry.kind === "turn" && entry.usage) {
        try {
          this.registry.addUsage(id, entry.usage);
          spent = true;
        } catch {
          /* never let a bookkeeping write break the event stream */
        }
        // The same turn into «Аналітика»'s hourly ledger (docs/specs/2026-11-07-developer-analytics.md,
        // decision 5), by the hour it ended in. Managed omp prices every turn.
        try {
          const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
          const model = entry.model ?? l.live.model ?? this.registry.getSession(id)?.model ?? "unknown";
          this.registry.addUsageHour(id, { hour, model, calls: 1, modelMs: entry.ms ?? 0, ...entry.usage }, true);
        } catch {
          /* same rule as above */
        }
      }
    }
    // A PR-requested session records the moment its branch actually gets a pull request: a
    // GitHub/GitLab/Bitbucket PR URL surfacing in the agent's reply or in a tool result (a PR
    // opened by hand; `open_pull_request` records its own at once, recordPullRequest). `agent_end`
    // reads this to choose `in_review` over `done`; scanning here (not there) catches the URL even
    // when the PR turn is followed by more turns.
    // A cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md, decision 8) opens one per
    // repository: every URL of a «Створити ПР» or «Закоміти» turn is matched to its repository.
    if (l.repoKeys && (l.prRequested === true || l.reviewPending === true)) this.capturePrUrls(id, l, l.repoKeys, allPrUrls(reduced.entries, reduced.full));
    else if (l.prRequested === true && l.prOpened !== true) {
      const prUrl = firstPrUrl(reduced.entries, reduced.full);
      // Once the URL surfaces, remember it durably on the row. The `in_review` status a later
      // follow-up turn overwrites is transient; the FACT that a PR exists must outlive it, so
      // the finish sheet keeps offering «Закоміти» and every later turn settles back on review.
      // The URL itself is what the merged-PR check later asks GitHub about.
      if (prUrl) {
        l.prOpened = true;
        l.live.prOpened = true;
        l.live.prUrl = prUrl;
        this.registry.updateSession(id, { prOpened: true, prUrl, prOpenedAt: new Date().toISOString() });
      }
    }
    // Task artifacts an agent attaches to its card via the shared kermanych-action mechanism —
    // a QA checklist from a «Створити ПР» run.
    // Captured off the assistant text of any task-born session (not just a PR flow), the FIRST
    // valid block of each kind winning, and written by applyTaskArtifact. Same tolerance as the
    // PR-URL scan above: the block may land in a later turn than the one that asked for it.
    const taskId = l.taskId;
    if (taskId) {
      for (const entry of reduced.entries) {
        if (entry.kind !== "assistant_text") continue;
        for (const action of parseTaskActions(entry.text)) {
          if (!l.captured) l.captured = new Set();
          if (l.captured.has(action.kind)) continue;
          l.captured.add(action.kind);
          void this.applyTaskArtifact(taskId, id, action);
        }
      }
    }
    // RpcEvent carries an index-signature fallback member; Extract recovers the concrete typed member.
    if (e.type === "extension_ui_request" && l.state.status === "waiting_input")
      l.live.pendingUiRequest = e as Extract<RpcEvent, { type: "extension_ui_request" }>;
    l.live.status = l.state.status;
    l.live.currentTool = l.state.currentTool;
    if (l.state.status !== "waiting_input") l.live.pendingUiRequest = undefined;
    if (e.type === "agent_end" && (e as Extract<RpcEvent, { type: "agent_end" }>).isTerminal !== false) {
      // The turn's reads, skills and doc changes go to the card while the transcript that
      // proves them is still in memory (docs/specs/2026-10-12-docs-tab-survives-restart.md).
      void this.queueTaskReport(id, l.transcript);
      const row = this.registry.getSession(id);
      // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): a turn the plan's usage limit
      // cut is not over. It rests at `paused_limit` — no `done`, no minion verdict consumed, no
      // scheduled run's answer — and the PR flags stay armed for the turn that continues it.
      const limit = l.limitStop;
      l.limitStop = undefined;
      const paused = limit !== undefined && row !== undefined;
      // …nor is one an error of the provider ended: it rests at `stopped`, for the operator to
      // continue (failTurn). A stop of the operator's or the app's quit that omp words as an error
      // stays what it is.
      const failure = l.turnError;
      l.turnError = undefined;
      const failed = !paused && failure !== undefined && row !== undefined && !l.operatorStop && !this.destroyed;
      let settled: Session["status"] = "paused_limit";
      let review = false;
      // A «Посіпака» run goes on with its docs or PR turn: its work is not over (onMinionTurnEnd).
      let held = false;
      if (paused) {
        l.replyAsk = undefined;
        this.pauseOnLimit(id, l, row, limit);
        // A reviewer the plan's limit stopped does not hold its pull request for hours (decision 20
        // of docs/specs/2026-12-22-agent-team-workflow.md): the check ends, the PR turn goes out.
        const checked = this.checkOf.get(id);
        if (checked) void this.endCheck(checked, "failed", { reason: "reviewer_error", detail: "the plan's usage limit stopped the reviewer" });
      } else if (failed) {
        this.failTurn(id, l, failure);
      } else {
        // A turn the operator opened with «Створити ПР» settles at `in_review` once the branch
        // actually has a pull request — a PR URL has surfaced in this session's output. The
        // request stays armed across turns until then, so an interrupted PR flow (the agent
        // stops to ask for a token, the operator answers, the agent resumes and opens the PR)
        // still lands the session on review rather than on the intermediate turn's `done`.
        // Written over the reducer's verdict rather than taught to `reduceStatus` on purpose —
        // the reducer sees only the event stream, and «why this turn was started» is Kermanych's
        // own knowledge. Both the live entry and the row are set, or `merge()` would keep
        // shadowing the row with `done`.
        // A turn settles on review instead of `done` whenever this branch already has a pull
        // request — the durable `prOpened` row flag set the moment the URL surfaced, which the
        // scan above has just persisted for a PR-opening turn — or a «Закоміти» flow is landing
        // more work onto that PR (reviewPending). Reading the durable flag (not the transient
        // live one, cleared on the previous settle) is what keeps EVERY follow-up turn on review
        // rather than dropping the card to `done` after the first PR turn.
        const hasPr = row?.prOpened === true;
        // A «Посіпака» run decides from its verdict whether this turn waits on a person (decided
        // before the settle, so the row, the session_update and the card all read `in_review`).
        const minionStep = row?.minion ? this.onMinionTurnEnd(id, hasPr) : undefined;
        if (minionStep) this.saveMinionRun(id);
        review = hasPr || l.reviewPending === true || minionStep?.review === true;
        held = !review && minionStep?.hold === true;
        // A minion run that goes on with its docs or PR turn holds `queued` instead (onMinionTurnEnd).
        settled = review ? "in_review" : held ? "queued" : "done";
        if (review) {
          l.prRequested = false;
          l.prOpened = false;
          l.reviewPending = false;
          this.prTurns.delete(id);
        }
        l.state = { status: settled };
        l.live.status = settled;
        this.registry.updateSession(id, { status: settled });
        this.settleReply(id, l, row);
        // …and then records the result, or sends the docs or PR turn the verdict leads to.
        minionStep?.after();
        // «Перевірка перед ПР»: a reviewer's turn, or the turn that answered its findings.
        this.onCheckTurnEnd(id);
        // …or the turn whose agent asked for its pull request before any check.
        void this.openAskedPr(id);
        // A scheduled run ends with its turn: what it answered is the run's result.
        if (row?.schedule) this.onScheduleTurnEnd(id, l.transcript);
      }
      // «Продовжити після перезапуску»: the turn is over, so no restart can cut it, and the
      // continues in a row count from zero again. Not a held minion run's: a restart between its
      // turns cuts the run just the same. Nor an end the quit itself made (omp closing the turn
      // as it goes down): that turn is the one to continue.
      if (!held && !this.destroyed) {
        this.closeTurn(id);
        if (row?.restartResumes) this.registry.setRestartResumes(id, 0);
      }
      this.refreshState(id);
      this.stopPoll(l);
      // A turn cannot end with a tool still running, so anything left here belongs to a call
      // that was aborted and will never send its end frame. Without this the maps only shrink.
      l.toolStarted.clear();
      l.toolArgs.clear();
      // A paused or failed turn only follows a renamed branch: the conflict and base checks belong to
      // the turn that ends the work, and a `conflict` written now would lose the pause or the stop.
      if (paused || failed) void this.syncBranch(id).catch(() => {});
      else
        void this.checkTurnEnd(id, settled, review).catch((err: unknown) =>
          console.warn(`[supervisor] turn-end check skipped for session ${id}: ${(err as Error).message}`),
        );
      // «Синергія»: what the turn changed becomes one checkpoint (docs/specs/2026-11-06-synergy.md,
      // decision 4). Its requests are taken now, so a message that starts the next turn while
      // git runs lands in the next checkpoint. A paused or failed turn keeps its requests for the
      // turn that continues it.
      if (row?.synergy && !paused && !failed) {
        const asks = this.synergyAsks.get(id) ?? [];
        this.synergyAsks.delete(id);
        void this.synergySerial(id, () => this.checkpointSynergy(id, asks)).catch((err: unknown) => this.synergyCheckpointFailed(id, asks, err));
      }
      // A settled turn frees its agent slot.
      this.drainSlots();
      // A turn cannot end waiting on a tool: a form or a step still held here belongs to an
      // aborted call, and a step's command still running is stopped with it.
      this.dropQuestionnaire(id, l);
      this.dropHumanStep(id, l);
    }
    if ((l.state.status === "thinking" || l.state.status === "tool") && !l.poll)
      l.poll = setInterval(() => this.refreshState(id), 2000);
    if (before !== l.state.status || e.type === "tool_execution_start" || spent || (stalled && !l.live.stalled)) this.pushUpdate(id);
    // A settled turn adds a child outside a running turn: the resident cap may stop another.
    if (ACTIVE_STATUSES.includes(before) && !ACTIVE_STATUSES.includes(l.state.status)) this.capResident();
    // The questionnaire and the step open once their tool row is in the log, and close with that tool.
    const q = l.questionnaire;
    if (q && (e.type === "tool_execution_start" || e.type === "tool_execution_end") && "toolCallId" in e && e.toolCallId === q.toolCallId) {
      if (e.type === "tool_execution_end") this.dropQuestionnaire(id, l);
      else if (!q.started) {
        q.started = true;
        this.showQuestionnaire(id, q);
      }
    }
    const step = l.humanStep;
    if (step && (e.type === "tool_execution_start" || e.type === "tool_execution_end") && "toolCallId" in e && e.toolCallId === step.toolCallId) {
      if (e.type === "tool_execution_end") this.dropHumanStep(id, l);
      else if (!step.started) {
        step.started = true;
        this.showHumanStep(id, step);
      }
    }
  }

  // What the tree says once a turn has settled (docs/specs/2026-10-14-create-pr-base-sync.md,
  // decision 6). A turn that ended mid-merge — the agent stopped to ask about a conflict, or a
  // merge was left half done — rests at `conflict` instead: the finish sheet's conflict view,
  // the red dot and the notification all key off it. A turn that has started meanwhile wins.
  // Otherwise the first review settle after «Створити ПР» / «Закоміти» checks that the PR head
  // — the pushed branch, freshly fetched — has origin's base. A failed fetch leaves the refs the
  // agent's own fetch wrote, so the check still compares against something recent.
  private async checkTurnEnd(id: string, settled: Session["status"], review: boolean): Promise<void> {
    // Best effort: a branch it could not read must not cost the conflict check below.
    await this.syncBranch(id).catch(() => {});
    const s = this.registry.getSession(id);
    const g = s && this.registry.listProjects().find((p) => p.id === s.projectId);
    // A «Розслідування» has no branch of its own: a merge in the operator's checkout is not its.
    if (!s || !g || s.kind !== "agent" || readsCheckoutOnly(s)) return;
    const dir = s.worktreePath || (s.worktree ? "" : g.localRepoPath);
    if (!dir) return;
    const l = this.map.get(id);
    const linked = this.linkedRepos(s).repos.filter((r) => r.repo.worktreePath);
    if (await this.midMerge(s, dir)) {
      if (s.native) return this.native?.markConflict(id, settled);
      if (l?.state.status !== settled) return;
      l.state = { status: "conflict" };
      l.live.status = "conflict";
      this.registry.updateSession(id, { status: "conflict" });
      this.pushUpdate(id);
      return;
    }
    if (this.conflictPush.has(id)) await this.afterConflictTurn(s, g, dir);
    if (!review || !l?.baseCheck) return;
    l.baseCheck = false;
    // Each linked repository whose branch was pushed is checked against its own base; one with
    // nothing pushed had nothing to open a PR with.
    for (const { repo, project } of linked) {
      const base = this.syncBaseOf(repo.baseBranch);
      if (!base) continue;
      await this.worktree.fetchBranch(project.localRepoPath, base);
      if ((await this.worktree.fetchBranch(project.localRepoPath, s.branch)) !== "fetched") continue;
      const count = await this.worktree.behindCount(repo.worktreePath, base, `refs/remotes/origin/${s.branch}`);
      if (count > 0 && this.map.has(id))
        this.appendEntry(
          id,
          this.noticeEntry(
            {
              text: `${project.name}: ПР бракує комітів з origin/${base}: ${count}. Агент не підтягнув базу або не запушив злиття — натисни «Закоміти» у вікні «Завершити сесію».`,
              code: "pr_behind_base_repo",
              params: { repo: project.name, base, count },
            },
            "warn",
          ),
        );
    }
    const base = this.syncBase(s, g);
    if (!base) return;
    await this.worktree.fetchBranch(g.localRepoPath, base);
    await this.worktree.fetchBranch(g.localRepoPath, s.branch);
    const pushed = `refs/remotes/origin/${s.branch}`;
    const head = (await this.worktree.refExists(g.localRepoPath, pushed)) ? pushed : "HEAD";
    const count = await this.worktree.behindCount(dir, base, head);
    if (count > 0 && this.map.has(id))
      this.appendEntry(
        id,
        this.noticeEntry(
          {
            text: `ПР бракує комітів з origin/${base}: ${count}. Агент не підтягнув базу або не запушив злиття — натисни «Закоміти» у вікні «Завершити сесію».`,
            code: "pr_behind_base",
            params: { base, count },
          },
          "warn",
        ),
      );
  }

  // Any repository mid-merge holds the session at `conflict`: a cross-repo session's linked
  // worktrees too (docs/specs/2026-12-02-cross-repo-cards.md, decision 9). `dir`: its own tree.
  private async midMerge(s: Session, dir: string): Promise<boolean> {
    for (const tree of [dir, ...this.linkedRepos(s).repos.map((r) => r.repo.worktreePath)])
      if (tree && (await this.worktree.unmergedFiles(tree)).length) return true;
    return false;
  }

  // The agent may rename its branch (`git branch -m`, asked to match the ticket). Its own
  // worktree is the truth, so the record follows it — the panels show it, and merge, PR and
  // delete name it. Run after every tool call (a rename is one) and at turn end, so a long
  // turn does not leave the panels stale. Only a session's own worktree: an agent on the
  // project checkout has no worktreePath, and a branch there may be the operator's own switch.
  private async syncBranch(id: string): Promise<void> {
    const path = this.registry.getSession(id)?.worktreePath;
    if (!path) return;
    const head = await this.worktree.workingBranch(path);
    // Re-read: the row may have moved (finished, merged) while git ran.
    const s = this.registry.getSession(id);
    if (!head || !s || s.worktreePath !== path || head === s.branch) return;
    this.registry.updateSession(id, { branch: head });
    this.pushUpdate(id);
  }

  private stopPoll(l: Live) {
    if (l.poll) {
      clearInterval(l.poll);
      l.poll = undefined;
    }
  }
  private async refreshState(id: string) {
    const l = this.map.get(id);
    if (!l) return;
    try {
      const st = await l.rpc.getState();
      l.live.contextPercent = st.contextUsage?.percent;
      l.live.todoPhases = st.todoPhases;
      // `isStreaming` says that a run is active, not that it moves: omp reports it for as long as it
      // awaits a provider that went silent (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md,
      // «What omp does»). So it stamps the row's activity and leaves the silence clock alone.
      if (st.isStreaming)
        try {
          this.registry.touchSession(id);
        } catch {
          /* bookkeeping only */
        }
      // The clock moves only while omp is busy with what gives no events by nature: a tool that runs
      // (minutes of a test suite, a subagent), a compaction, a wait before a retry, and a background
      // job the agent has ended its run to wait for — a `bash` past a minute goes there by itself.
      const quiet = st.isStreaming ? l.toolStarted.size > 0 || st.isCompacting === true : st.hasPendingAsyncWork === true;
      if (quiet || Date.now() < (l.retryAt ?? 0)) {
        l.live.lastEventAt = Date.now();
        l.live.stalled = undefined;
      }
      let row = this.registry.getSession(id);
      if (!row) return;
      // One read of the row, and a write only of what moved: the poll runs every 2 s per child.
      const patch: Partial<Session> = {};
      if ((st.sessionId || st.sessionFile) && (row.ompSessionId ?? undefined) !== (st.sessionId ?? undefined)) patch.ompSessionId = st.sessionId;
      if ((st.sessionId || st.sessionFile) && (row.ompSessionFile ?? undefined) !== (st.sessionFile ?? undefined)) patch.ompSessionFile = st.sessionFile;
      // omp picks the model itself when the launch left it unset — a discussion branch, a
      // review, a chat — and the board has to be able to name what is actually running.
      // Settled once per child: omp is spawned with a fixed `--model`, so there is nothing
      // to re-read on later polls. An operator's explicit choice is never overwritten; that
      // value is the launch parameter a relaunch reuses, not a reading of the current run.
      if (!l.modelResolved && st.model?.id) {
        l.modelResolved = true;
        if (!row.model) patch.model = st.model.id;
      }
      // Reasoning effort, unlike the model, is LIVE state: omp accepts `set_thinking_level`
      // mid-session (from the composer here, or from omp's own UI in a shared session file),
      // so every poll reconciles rather than settling once.
      if (st.thinkingLevel && row.effort !== st.thinkingLevel) patch.effort = st.thinkingLevel;
      if (Object.keys(patch).length) row = this.registry.updateSession(id, patch);
      // A full update only when something besides the silence clock moved since the last one
      // (context, todos, model, effort, status, …); otherwise the clock alone, which the UI
      // patches in place (docs/specs/2026-12-17-performance-16gb.md, decision 8).
      const next = this.merge(row);
      const prev = this.lastUpdate.get(id);
      if (prev && updateSignature(prev) === updateSignature(next))
        this.events.next({ type: "session_heartbeat", sessionId: id, lastEventAt: next.lastEventAt ?? Date.now() });
      else this.emitUpdate(next);
    } catch {}
  }

  // The Live to write to, respawning when there is none to write to. A dormant session (no
  // Live) resumes; a *dead* Live — the omp child exited, e.g. a provider outage killed it
  // after the turn ended — must ALSO resume, not be written to. A write to a dead child's
  // stdin raises EPIPE, which RpcSession swallows, so the message would vanish with no error
  // and the agent would look "hung". Drop the corpse and respawn.
  private async liveOrResume(id: string): Promise<Live> {
    const l = this.map.get(id);
    if (l?.rpc.isAlive()) {
      // A send or wake is activity: stamp it now so the idle reaper never stops a child we are
      // about to write to — the child's own events only stamp lastEventAt once the turn starts. Not
      // while a turn works: the reaper leaves it alone, and a message steered into a silent one is
      // no sign of life.
      if (!silentMs(l.live, Date.now())) l.live.lastEventAt = Date.now();
      return l;
    }
    if (l) {
      this.stopPoll(l);
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    return this.resumeSession(id);
  }

  // A session whose retirement is under way: its child is stopped and its worktree is going.
  // Removing a tree with its dependencies installed takes long, and the row only says `merged`
  // once it is gone: a wake or a message meanwhile would start a fresh child in the tree being
  // deleted, and the wake's settle would put the row back on `in_review` with no worktree under it.
  private refuseRetiring(id: string): void {
    if (this.retiring.has(id)) throw new Error("session is being finished — wait for it to end");
  }

  // Wake a session without prompting it: the omp child respawns, switch_session reloads its
  // saved transcript and doResume broadcasts `transcript_reset`. Opening a session no longer
  // needs it — its log is read from the session file (sessionTranscript) — so this is the
  // explicit «Продовжити» of a native harness and a wake asked for by hand. Deliberately NOT
  // restartSession: this must never kill a live child, so pressing it mid-turn cannot destroy
  // the running turn.
  async resume(id: string): Promise<{ ok: true }> {
    this.refuseRetiring(id);
    const s = this.registry.getSession(id);
    if (s?.native) {
      // Starts the harness on its saved conversation; a running one is left alone. «Продовжити»
      // of a native agent starts its TUI, so it takes an agent slot. The operator goes on by hand:
      // the note about a turn the restart cut has been read.
      if (s.restartHold) this.releaseHold(id);
      const native = this.requireNative();
      if (!native.isRunning(id)) await this.withSlot(s, () => native.start(s, { resume: true }), () => this.resume(id));
      return { ok: true };
    }
    if (s) this.refuseManagedClaude(s);
    await this.liveOrResume(id);
    return { ok: true };
  }

  // «Продовжити» of a `stopped` session (the status line): the operator wants the work to go on,
  // not only its log back — a wake alone (resume) leaves a stopped session as it was. A native
  // harness starts on its saved conversation, as resume does; a managed one gets Kermanych's own
  // continue: RESTART_RESUME_PROMPT for a turn the app's restart cut (`restartHold`), else
  // STOPPED_RESUME_PROMPT. A human's action, so the automatic continues count from zero.
  async continueStopped(id: string): Promise<Session> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    // The row says `stopped` until the turn ends, so a turn that runs is asked for apart.
    if (row.status !== "stopped" || row.archived || this.turnRunning(row)) throw new Error("session is not stopped");
    if (row.native) await this.resume(id);
    else {
      this.refuseManagedClaude(row);
      if (row.restartResumes) this.registry.setRestartResumes(id, 0);
      if (row.limitResumes) this.registry.setLimitResumes(id, 0);
      this.attendMinionRun(id);
      const notice: Notice = { text: "Продовжено на твою команду.", code: "session_continued" };
      await this.sendAsKermanych(id, cutByAppRestart(row.restartHold) ? RESTART_RESUME_PROMPT : STOPPED_RESUME_PROMPT, "prompt", { notice });
    }
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.merge(s);
  }

  // The OPERATOR's own message. Everything Kermanych sends itself goes through
  // `sendAsKermanych`, which is the same delivery with the operator's own affordances off.
  // `voice`: said in a voice conversation (docs/specs/2026-11-02-voice-conversation.md, decision 6).
  async sendMessage(id: string, text: string, mode: "prompt" | "follow_up" | "steer", images?: ImageInput[], opts: { voice?: boolean } = {}) {
    // A human wrote: the automatic continues after the plan's usage limit count from zero again
    // (docs/specs/2026-12-03-usage-limit-pause.md, decision 5), and so do the ones after a restart
    // (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 6).
    const written = this.registry.getSession(id);
    if (written?.limitResumes) this.registry.setLimitResumes(id, 0);
    if (written?.restartResumes) this.registry.setRestartResumes(id, 0);
    // `/minion` hands the session to «Посіпака» instead of taking it back: it must not attend the
    // run first. A voice transcript is never a command (deliverNow).
    const cmd = opts.voice ? null : parseCommand(text, { minion: written?.minion });
    const status = this.map.get(id)?.state.status;
    if (cmd?.name === "minion") await this.handToMinion(id, text, cmd.args);
    // `/compact` between turns changes no code and starts no turn: a check goes on, and so does a
    // minion run held for it — taken over here, nothing would move it again. Mid-turn omp aborts
    // the turn first, so there it steps in like a message.
    else if (cmd?.name === "compact" && !this.midTurn(id) && status !== "waiting_input") await this.deliver(id, text, mode, images, true, undefined, opts);
    else {
      // A check this session is part of is the operator's to run again: nothing opens a PR behind
      // their message, and a reviewer they write to no longer reports to Kermanych.
      await this.cancelCheck(id, "operator_message");
      if (cmd?.name === "take" || cmd?.name === "deep") await this.takeBackFromMinion(id, text, cmd.args, cmd.name === "deep");
      else {
        // What a run reported before the provider's error cut its turn (failTurn) is kept for
        // «Продовжити» alone: the operator's own message may ask for something else.
        const run = written?.restartHold === "failed" ? this.minionRun(id) : undefined;
        if (run) run.verdict = undefined;
        // The operator took over a «Посіпака» run: it works again, with no clock from here on.
        this.attendMinionRun(id);
        await this.deliver(id, text, mode, images, true, undefined, opts);
      }
    }
    // The operator's turn from here: not the loop's, and the loop's rounds count from zero again.
    if (this.loopTurns.delete(id)) this.pushUpdate(id);
    this.operatorPrompts.next(id);
  }

  // «Петля після ПР»'s round (docs/specs/2026-11-23-pr-feedback-loop.md): delivered like any of
  // Kermanych's own prompts — a managed child through sendAsKermanych (it may park for a slot), a
  // native harness through NativeSessionService.send, which throws `native_busy` unless idle and
  // `native_starting` while a dialog of its start holds it.
  // `loopTurn` marks the turn as the loop's before it starts, so its settle at `in_review` rides
  // with the flag (no «your turn» notification); a manual pass by the operator is not one.
  async sendLoopFeedback(id: string, text: string, opts: { loopTurn: boolean }): Promise<void> {
    if (!this.registry.getSession(id)) throw new Error("session not found");
    const had = this.loopTurns.has(id);
    if (opts.loopTurn) this.loopTurns.add(id);
    else this.loopTurns.delete(id);
    try {
      // deliver, not sendAsKermanych: that one ends a loop turn (any other prompt of Kermanych's —
      // «Закоміти», a docs turn, a watchdog notice — is not the loop's).
      await this.deliver(id, text, "prompt", undefined, false);
    } catch (err) {
      if (had) this.loopTurns.add(id);
      else this.loopTurns.delete(id);
      throw err;
    }
    this.pushUpdate(id);
  }

  // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md, decision 9): the results that waited
  // for the author, as one message. DelegationService has checked that no turn of it runs. The
  // message may wait for an agent slot, so what became of it comes through `settled`, once: `sent`
  // when the agent has it, `failed` when it could not be given to the agent, `dropped` when the
  // operator stopped or finished the author while it waited.
  async sendDelegationResults(id: string, text: string, settled: (how: "sent" | "failed" | "dropped") => void): Promise<void> {
    const send = async (): Promise<void> => {
      let sent: boolean;
      try {
        sent = await this.sendAsKermanych(id, text, "prompt", { replay: send, dropped: () => settled("dropped"), own: true });
      } catch (err) {
        settled("failed");
        throw err;
      }
      if (sent) settled("sent");
    };
    await send();
  }

  // The agent's last answer, from the live log or the harness's own file: what a session that
  // reported nothing itself is quoted by. Works for a finished session too, whose log the UI no
  // longer reads.
  async lastReply(id: string): Promise<string | undefined> {
    const s = this.registry.getSession(id);
    if (s?.native) return this.native && finalReply((await this.native.transcript(s)).entries)?.text;
    const live = this.map.get(id)?.transcript;
    if (live?.length) return finalReply(live)?.text;
    const messages = await this.fileMessages(s?.ompSessionFile);
    return messages && finalReply(messagesToTranscript(messages, { skillSource: this.skillSource(id) }).entries)?.text;
  }

  // A card's launch has not succeeded or failed yet: a failure takes the session's row away again.
  taskLaunching(id: string): boolean {
    return this.taskLaunches.has(id);
  }

  // Every session as the UI sees it (live status, slot wait, loopTurn), the whole history.
  mergedSessions(): Session[] {
    return this.registry.listSessions().map((s) => this.merge(s));
  }

  // The sessions still in play as the UI sees them (rowsInPlay): what PrLoopService polls and
  // «Пульт» lists by. A merged session is in it only while this process still holds it.
  activeSessions(): Session[] {
    return this.rowsInPlay().map((s) => this.merge(s));
  }

  // One session as the UI sees it.
  mergedSession(id: string): Session | undefined {
    const s = this.registry.getSession(id);
    return s && this.merge(s);
  }

  // `/minion` (docs/specs/2026-11-09-minion-takeover.md): the operator hands a session to
  // «Посіпака» and leaves. From here it is a minion run at `work`, like one the poll started: no
  // ask tool, a `report_outcome` verdict, then the docs and PR turns (onMinionTurnEnd). omp reads
  // the ask overlay (spawnOpts) and the MCP tool list only when it starts, so a live child is
  // stopped — a turn in progress is cut, like ■ — and woken on the same conversation before the
  // hand-over prompt goes in. A refusal is thrown, so the composer gets the text back.
  private async handToMinion(id: string, text: string, note: string): Promise<void> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    if (row.native) throw nativeUnsupported();
    this.refuseManagedClaude(row);
    if (!minionTakeoverAllowed(row))
      throw new CodedError(
        "minion_takeover_unsupported",
        "Посіпаці можна передати лише відкриту сесію агента з гілкою — не чат, обговорення, ревізію, «Синергію» чи запуск за розкладом.",
      );
    const current = this.minionRuns.get(id);
    if (row.minion && current && !current.attended && current.phase !== "idle")
      throw new CodedError("minion_takeover_running", "Посіпака вже веде цю сесію сам.");

    // Only once accepted: a refused `/minion` leaves the check, and the run held for it, going.
    await this.cancelCheck(id, "operator_message");
    this.forgetMinionRun(id);
    await this.stopForRespawn(id);
    // A result of an earlier run (its «потрібне рішення») is over: this run has none yet.
    this.registry.updateSession(id, { minion: true, minionResult: undefined });
    const run: MinionRun = { phase: "work", takeover: true };
    this.minionRuns.set(id, run);
    try {
      await this.liveOrResume(id);
      this.appendEntry(id, this.userEntry(text));
      this.appendEntry(id, this.noticeEntry({ text: "сесію передано Посіпаці: агент сам ухвалить рішення, що лишились, і відкриє ПР", code: "minion_takeover_started" }));
      this.pushUpdate(id);
      await this.sendAsKermanych(id, `${minionTakeoverPrompt(note)}\n\n${MINION_OUTCOME_CONTRACT}`, "prompt");
    } catch (err) {
      // Nothing went in: the session goes back to what it was, and a child woken in the minion's
      // mode is dropped, so the operator's next message respawns it as before.
      this.registry.updateSession(id, { minion: row.minion, minionResult: row.minionResult });
      if (row.minion) {
        Object.assign(run, { phase: "idle", attended: true });
        this.saveMinionRun(id);
      } else this.forgetMinionRun(id);
      await this.stopForRespawn(id);
      this.pushUpdate(id);
      throw err;
    }
    this.startMinionClock(id);
  }

  // `/take` and `/deep` (docs/specs/2026-12-14-minion-needs-decision-handoff.md): the reverse of
  // `/minion`. The operator takes a «Посіпака» session back — mostly one that stopped on
  // «потрібне рішення» — and goes on with the agent on the same conversation and branch, as an
  // ordinary session or, with `deep`, as a «Глибокий аналіз». The row stops being a minion run,
  // so the respawned child has its ask tools again and no `report_outcome`; its prompt says the
  // card's rules are gone and the analysis above is the starting point. Nothing is told to
  // MinionService: the run counts toward neither the failures nor the pause. A refusal is
  // thrown, so the composer gets the text back.
  private async takeBackFromMinion(id: string, text: string, note: string, deep: boolean): Promise<void> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    this.refuseManagedClaude(row);
    if (!minionTakebackAllowed(row))
      throw new CodedError("minion_takeback_unsupported", "Забрати в Посіпаки можна лише відкриту сесію, яку він веде.");

    this.forgetMinionRun(id);
    await this.stopForRespawn(id);
    this.registry.updateSession(id, { minion: false, minionResult: undefined, ...(deep ? { deepAnalysis: true } : {}) });
    try {
      await this.liveOrResume(id);
      this.appendEntry(id, this.userEntry(text));
      this.appendEntry(
        id,
        this.noticeEntry(
          deep
            ? { text: "сесію забрано в Посіпаки як глибокий аналіз: агент спершу обговорить рішення з вами", code: "minion_takeback_deep_started" }
            : { text: "сесію забрано в Посіпаки: агент продовжить від свого аналізу з вами", code: "minion_takeback_started" },
        ),
      );
      this.pushUpdate(id);
      // The card loses «потрібне рішення» now, not at the next settle: the facts carry no verdict.
      void this.queueTaskReport(id, this.map.get(id)?.transcript);
      const body = minionTakebackPrompt(note, { deep });
      const s = this.registry.getSession(id)!;
      const prompt = deep ? await this.deepAnalysisOpening(s, body, this.sessionDir(s, this.boundProject(s.projectId))) : body;
      await this.sendAsKermanych(id, prompt, "prompt");
    } catch (err) {
      // Nothing went in: the session is the stopped minion run it was, waiting on the operator, and
      // a child woken without the minion's mode is dropped, so the next message respawns it as one.
      this.registry.updateSession(id, { minion: true, minionResult: row.minionResult, deepAnalysis: row.deepAnalysis });
      this.minionRuns.set(id, { phase: "idle", attended: true });
      this.saveMinionRun(id);
      await this.stopForRespawn(id);
      this.pushUpdate(id);
      throw err;
    }
  }

  // A child stopped on purpose so the next wake respawns it in another mode (`/minion`, `/take`):
  // its exit is neither an `error` nor a failed run.
  private async stopForRespawn(id: string): Promise<void> {
    const l = this.map.get(id);
    if (!l) return;
    l.live.status = "stopped";
    this.stopPoll(l);
    await l.rpc.stop().catch(() => {});
    this.map.delete(id);
    this.toolDetails.dropSession(id);
    this.skillLabels.delete(id);
  }

  // Kermanych's own prompt into a session: a fired trigger's agent, a PR request, a merged
  // discussion's conclusion. Trigger matching and helper expansion both exist for text a
  // HUMAN wrote, so these are exempt — which is also what stops a fired `agent` action from
  // looping through the very agent it ran, and what keeps a machine-authored prompt that
  // happens to open with a slash from being rewritten. The exemption is an ARGUMENT, not a
  // flag on the session: a genuine operator message arriving while this send is still in
  // flight is treated as normal, because a trigger that silently does not fire is the failure
  // this feature exists to remove.
  // `replay`: see deliver. `notice`: a row the log shows right above the message. `dropped`: see
  // ParkedMessage. `own`: see DeliverOpts.
  private async sendAsKermanych(
    id: string,
    text: string,
    mode: "prompt" | "follow_up" | "steer",
    { replay, ...opts }: { replay?: () => Promise<unknown> } & Pick<DeliverOpts, "notice" | "dropped" | "own"> = {},
  ): Promise<boolean> {
    // A turn Kermanych starts on its own (or on an operator's button) is not the PR loop's: its
    // settle notifies as usual (docs/specs/2026-11-23-pr-feedback-loop.md, decision 10).
    if (this.loopTurns.delete(id)) this.pushUpdate(id);
    return this.deliver(id, text, mode, undefined, false, replay, opts);
  }

  // False when the message waits for an agent slot (docs/specs/2026-10-21-machine-resource-profile.md,
  // decision 5): an agent whose turn is not running starts one only in a free slot; a steer or
  // follow-up into a running turn always goes through. The parked call is `replay` when the
  // caller has more to do after the send (createPullRequest arms its flags then), else this very
  // delivery — sent as a follow-up if an earlier parked call started a turn meanwhile.
  // `opts.notice`: a row the log shows right above the message, once the child is up (a wake
  // rebuilds the log from omp's history, so a row appended before it would be lost).
  private async deliver(
    id: string,
    text: string,
    mode: "prompt" | "follow_up" | "steer",
    images: ImageInput[] | undefined,
    fromOperator: boolean,
    replay?: () => Promise<unknown>,
    opts: DeliverOpts = {},
  ): Promise<boolean> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    this.refuseRetiring(id);
    // Refused now, not after a wait: a parked message the harness cannot take would vanish on
    // replay with nobody left to tell (deliverNative's own check).
    if (row.native && (images?.length || (fromOperator && parseCommand(text, { minion: row.minion })))) throw nativeUnsupported();
    // Refused before it could park: a removed managed claude-code row never spawns again.
    this.refuseManagedClaude(row);
    // A form or step kept through a restart closes with the message that goes in, now rather than
    // when a slot frees up: the operator's message replaces it and goes to the agent saying so,
    // Kermanych's own leaves it behind (docs/specs/2026-12-16-persist-decision-questionnaire.md).
    // A harness command (`/compact`) is not a reply: the form stays.
    const kept = fromOperator && !opts.voice && parseCommand(text, { minion: row.minion }) ? undefined : this.takeKept(id);
    const sent = kept && fromOperator ? { ...opts, kept } : opts;
    if (kept) this.pushUpdate(id);
    // The session looked as if a turn waited on the operator (a composer then steers), but no turn
    // runs behind a kept call — nor behind a kept step whose command runs: the message starts one.
    const how = (kept || this.kept.has(id)) && !this.turnRunning(row) ? "prompt" : mode;
    const again = replay ?? (() => this.deliver(id, text, how === "prompt" && this.turnRunning(row) ? "follow_up" : how, images, fromOperator, undefined, sent));
    // The operator may have started a turn in the TUI while the message waited. A TUI takes no
    // follow-up, so the message goes in after that turn; the session holds one slot meanwhile.
    const native = row.native ? this.native : undefined;
    const parked = native ? () => native.atRest(id).then(again) : again;
    return this.withSlot(row, () => this.deliverNow(row, text, how, images, fromOperator, sent), parked, { text, images, kermanych: !fromOperator, ...(opts.dropped ? { dropped: opts.dropped } : {}) });
  }

  private async deliverNow(
    row: Session,
    text: string,
    mode: "prompt" | "follow_up" | "steer",
    images: ImageInput[] | undefined,
    fromOperator: boolean,
    opts: DeliverOpts = {},
  ): Promise<void> {
    const id = row.id;
    // A message goes in: what was left unfinished is behind it, and the note about it has done its
    // work (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 8). Only once the child
    // is up: a wake that fails takes no message, and the turn is still unfinished.
    if (row.native) {
      if (row.restartHold) this.releaseHold(id);
      return this.deliverNative(id, text, images, fromOperator);
    }
    const l = await this.liveOrResume(id);
    if (row.restartHold) this.releaseHold(id);
    try {
      this.registry.touchSession(id);
    } catch {
      /* never let a bookkeeping write break message delivery */
    }
    const s = this.registry.getSession(id);
    // A harness command (operator-only) drives an RPC action instead of the model. It is
    // intercepted BEFORE the task-name capture and the trigger/helper passes: `/compact` is not
    // the ask, so it must neither name a fresh chat nor match an operator trigger. The typed
    // command line stays in the transcript, the way a helper's slash does.
    // A voice transcript is never a command: speech that happens to start with a slash is speech.
    if (fromOperator && !opts.voice) {
      const cmd = parseCommand(text, { minion: s?.minion });
      if (cmd) {
        this.appendEntry(id, this.userEntry(text));
        await this.runCommand(id, l.rpc, cmd);
        return;
      }
    }
    // A message goes in, the operator's answer or a turn of Kermanych's: nothing waits for a reply
    // any more. The operator's also takes the turn over, an `await_reply` it was called with included.
    if (fromOperator) {
      this.ownTurns.delete(id);
      l.replyAsk = undefined;
    }
    if (this.clearReply(id)) this.pushUpdate(id);
    // A chat's opening message IS the ask. Record it once, so promoting the chat can name the
    // agent and its branch after the thing being built, and so review/PR prompts have a task.
    if (text.trim() && s?.kind === "chat" && !s.task.trim()) this.registry.updateSession(id, { task: text.trim() });
    if (text.trim() || images?.length) this.appendEntry(id, this.userEntry(text, images, { voice: opts.voice, kermanych: !fromOperator }));
    // After the message it explains, not before: the log folds every turn but the last, and a
    // notice above the message would sit at the end of the folded one.
    if (opts.notice) this.appendEntry(id, this.noticeEntry(opts.notice));
    // «Синергія» (docs/specs/2026-11-06-synergy.md, decision 4): the operator's words — without
    // the page/picks block the UI appends — name the checkpoint this turn will end with.
    if (s?.synergy && fromOperator) {
      const ask = synergyRequestOf(text);
      if (ask.request || ask.page) this.synergyAsks.set(id, [...(this.synergyAsks.get(id) ?? []), ask]);
    }

    // Operator-sourced triggers run BEFORE the message reaches the child: Kermanych is the
    // only party that sees the operator's text, and an `agent` action has to be Kermanych's
    // to perform — a child cannot call back into us.
    // A «Синергія» prototype runs no triggers (decision 7), the operator's own included.
    const fired = fromOperator && s && !s.synergy ? await this.matchOperatorTriggers(s, id, text) : undefined;
    if (fired?.trigger.action === "agent" && (await this.runTriggerAgent(id, fired.trigger))) return;
    // Хелпери are expanded AFTER the trigger match, and the match runs on the operator's raw
    // text on purpose: a pattern that happens to appear inside a helper's instruction must not
    // fire a trigger the operator never wrote for.
    const helped = fromOperator ? expandHelpers(text, this.registry.getUiLocale()) : { text, used: [] };
    if (helped.used.length) this.appendEntry(id, this.noticeEntry(helperNotice(helped.used)));
    // `prompt`: the trigger's body — its instruction, then its skills — goes in FRONT of what
    // the operator wrote, so the guidance is read before the request it applies to. The
    // transcript keeps the operator's own text as the visible row and the notices above say
    // what was prepended to it.
    const operatorText = fired?.body ? `${fired.body}\n\n${helped.text}` : helped.text;
    // A failed worktree setup the model has not been told of goes in front (docs/specs/2026-12-02-worktree-setup.md, decision 6).
    const failure = await this.setupFailureParagraph(id);
    const prompted = failure ? `${failure}\n\n${operatorText}` : operatorText;
    // The voice note goes in front of everything, so the history re-read after a restart can
    // recognise the message by its first line and show the operator's words again
    // (messages-to-transcript.ts).
    // Kermanych's own message goes under its mark the same way, so the log rebuilt from that
    // history folds it again (docs/specs/2026-12-22-collapse-kermanych-instructions.md).
    const said = opts.voice ? voiceMessagePrompt(prompted) : fromOperator ? prompted : kermanychMessagePrompt(prompted);
    // The operator wrote instead of answering a form or step the restart cut: the agent hears what
    // the call would have returned (decision 7 of the questionnaire spec) as this message.
    const body = opts.kept
      ? opts.kept.kind === "questionnaire"
        ? keptCallPrompt(ASK_DECISIONS_TOOL, decisionMessageResultText(said))
        : keptCallPrompt(HAND_TO_OPERATOR_TOOL, humanStepMessageResultText(said))
      : said;
    // The operator wrote while the questionnaire waits: the message replaces the form and reaches
    // the agent as the tool's result (docs/specs/2026-12-02-decision-questionnaire.md, decision 7).
    // A steer would sit in omp's queue until the form is answered.
    const q = fromOperator ? l.questionnaire : undefined;
    if (q) {
      this.dropQuestionnaire(id, l);
      const pictures: HostToolContent[] = (images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
      l.rpc.hostToolResult(q.callId, [{ type: "text", text: decisionMessageResultText(body) }, ...pictures], { details: { message: true } });
      return;
    }
    // …and so does a «Крок для людини» the operator has not run (docs/specs/2026-12-07-human-step.md,
    // decision 7). Once its command runs, the message goes on as usual: omp holds the steer until
    // the step's result is in, so the agent reads the result first.
    const step = fromOperator && !l.humanStep?.terminalId ? l.humanStep : undefined;
    if (step) {
      this.dropHumanStep(id, l);
      const pictures: HostToolContent[] = (images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
      l.rpc.hostToolResult(step.callId, [{ type: "text", text: humanStepMessageResultText(body) }, ...pictures], { details: { message: true } });
      return;
    }
    // A turn goes in, so a pause on the plan's usage limit is over: the clocks it froze run again
    // (docs/specs/2026-12-03-usage-limit-pause.md).
    if (s?.limitPause) this.registry.setLimitPause(id, undefined);
    this.thawClocks(id);
    this.startMinionTurnClock(id);
    // An idle child starts a turn from this write; it holds its agent slot from now (Live.turnPending).
    if (!ACTIVE_STATUSES.includes(l.live.status ?? "done")) {
      l.turnPending = true;
      // A pause on the plan's limit cut a turn that goes on now: it stays whose it was.
      if (opts.own) this.ownTurns.add(id);
      else if (row.status !== "paused_limit") this.ownTurns.delete(id);
    }
    if (mode === "steer") l.rpc.steer(body, images);
    else if (mode === "follow_up") l.rpc.followUp(body, images);
    else l.rpc.prompt(body, images);
  }

  // A native session takes text only, pasted into its TUI as-is (or resumed with it): images
  // and harness commands belong in the terminal, and nothing of Kermanych's is added.
  private async deliverNative(id: string, text: string, images: ImageInput[] | undefined, fromOperator: boolean) {
    if (images?.length || (fromOperator && parseCommand(text))) throw nativeUnsupported();
    await this.requireNative().send(id, text);
    try {
      this.registry.touchSession(id);
    } catch {
      /* never let a bookkeeping write break message delivery */
    }
  }

  // Dispatch an operator's harness command against the live child and report the outcome as a
  // transcript notice. `/compact` is the only command today; the switch is where the next one's
  // action lands. Never throws: a failed compaction is a notice, not a broken message send.
  private async runCommand(id: string, rpc: AgentRuntime, cmd: ParsedCommand) {
    if (cmd.name === "compact") {
      try {
        await rpc.compact(cmd.args || undefined);
        this.appendEntry(id, this.noticeEntry({ text: "контекст ущільнено", code: "context_compacted" }));
      } catch (err) {
        const reason = (err as Error).message;
        this.appendEntry(
          id,
          this.noticeEntry(
            { text: `не вдалося ущільнити контекст: ${reason}`, code: "context_compact_failed", params: { reason } },
            "error",
          ),
        );
      }
      // The composer's context chip reads from get_state; refresh it (and push to the UI) so the
      // freed budget shows without waiting for the next poll.
      await this.refreshState(id);
    }
  }

  // The first enabled `operator` trigger whose pattern matches, with a `prompt` action's body
  // already composed. Never throws and never blocks a message: a trigger is an addition to a
  // session.
  private async matchOperatorTriggers(
    s: Session,
    id: string,
    text: string,
  ): Promise<{ trigger: AiTrigger; body: string } | undefined> {
    // Past the cap no trigger fires. That is the degradation everything else on this path
    // uses: never an exception, never a blocked message.
    if (!text.trim() || text.length > MATCH_MAX_CHARS) return undefined;
    try {
      const triggers = await this.skills.operatorTriggers(this.aiScope(s));
      if (!triggers.length) return undefined;
      const cwd = this.sessionFolder(s) ?? (s.worktreePath || this.registry.listProjects().find((p) => p.id === s.projectId)?.localRepoPath || "");
      for (const trigger of triggers) {
        // Case-insensitive: the pattern is matched against prose an operator typed, where the
        // capitalisation of a sentence is not a decision they made. An unparseable pattern
        // costs its own trigger and nothing else.
        let re: RegExp;
        try {
          re = new RegExp(trigger.pattern, "i");
        } catch {
          continue;
        }
        if (!re.test(text)) continue;
        if (trigger.action === "agent") {
          this.appendEntry(
            id,
            this.noticeEntry({
              // The fallback text names the raw agent id — the api has no vue-i18n to render
              // its label. A UI that knows the code renders `t('agents.role.<agent>')` for it.
              text: `тригер «${trigger.label}» запускає «${trigger.agentId}»`,
              code: "trigger_launches_agent",
              params: { trigger: trigger.label, agent: trigger.agentId },
            }),
          );
          return { trigger, body: "" };
        }
        // One resolver for every skill body in Kermanych, assignments and triggers alike, and
        // the same composition the rule-file path uses: the instruction, then the skills it
        // names, in the operator's order.
        const { block, view, missing } = await this.skills.assignedForNames(this.aiScope(s), trigger.skills, cwd);
        const body = [trigger.instruction.trim(), block.trim()].filter(Boolean).join("\n\n");
        if (missing.length) {
          // Reported, not dropped: a trigger the operator believes is armed and which resolves
          // to nothing is exactly the state the dangling-reference UI exists to surface. Said
          // even when the rest of the body still fires — a sequence delivered short is a
          // trigger that no longer does what its author wrote.
          this.appendEntry(
            id,
            this.noticeEntry(
              {
                text: `тригер «${trigger.label}»: навички не знайдено: ${missing.join(", ")}`,
                code: "trigger_skill_missing",
                params: { trigger: trigger.label, skills: missing.join(", ") },
              },
              "warn",
            ),
          );
        }
        if (!body) return undefined;
        // Only what was actually delivered, and only when there is something: a trigger that
        // carries an instruction alone adds no skill, so there is no skill to name.
        if (view.length) {
          this.appendEntry(
            id,
            this.noticeEntry({
              text: `тригер «${trigger.label}» додав навички: ${view.map((v) => v.name).join(", ")}`,
              code: "skill_added_by_trigger",
              params: { trigger: trigger.label, skills: view.map((v) => v.name).join(", ") },
            }),
          );
        }
        return { trigger, body };
      }
      return undefined;
    } catch (err) {
      console.warn(`[supervisor] operator triggers skipped for session ${id}: ${(err as Error).message}`);
      return undefined;
    }
  }

  // Run the agent an operator trigger names, REPLACING the message: the agent's own
  // instruction says what the operator asked for, so forwarding both would say it twice.
  // `false` means the agent never ran, and then the replacement is not earned — the caller
  // forwards the operator's text rather than swallowing it.
  private async runTriggerAgent(id: string, trigger: AiTrigger): Promise<boolean> {
    try {
      // The five agents a trigger can run. `finish` and `summary` are automations with no
      // model and no session of their own, so they are not reachable from here.
      if (trigger.agentId === "review") await this.reviewSession(id);
      else if (trigger.agentId === "promote") await this.promoteChatToAgent(id, await this.promotionCard(id));
      else if (trigger.agentId === "pull-request") await this.createPullRequest(id);
      else if (trigger.agentId === "commit") await this.commitChanges(id);
      else if (trigger.agentId === "resolve-conflict") await this.resolveConflict(id);
      // «Посіпака» (MINION_AGENT_ID) is not runnable from here: it needs a card, not a message,
      // so a trigger naming it is refused like an unknown agent.
      else throw new CodedError("trigger_agent_unknown", `агента «${trigger.agentId}» не існує`, { agent: trigger.agentId });
      return true;
    } catch (err) {
      // The failure's own code rides along, so the UI words the reason too, not only the frame.
      const body = sessionFailure(err).getResponse();
      const inner = typeof body === "object" && body && "code" in body ? (body as ApiErrorBody) : undefined;
      this.appendEntry(
        id,
        this.noticeEntry(
          {
            text: `тригер «${trigger.label}» не запустив агента: ${(err as Error).message}`,
            code: "trigger_agent_launch_failed",
            params: {
              trigger: trigger.label,
              reason: (err as Error).message,
              ...(inner ? { reasonCode: inner.code, ...(inner.params ? { reasonParams: JSON.stringify(inner.params) } : {}) } : {}),
            },
          },
          "error",
        ),
      );
      return false;
    }
  }

  // A trigger promotes with no human in the loop, so there is no UI to mint the card:
  // this is the ONE place apps/api creates a `tasks` row (it already claims, patches and
  // pushes status on them). Same fields the ChatPage promotion writes, and the same owner
  // — the machine's signed-in user, whose worktree is about to run it.
  private async promotionCard(id: string): Promise<string> {
    const chat = this.registry.getSession(id);
    if (!chat) throw new Error("session not found");
    if (chat.taskId) return chat.taskId;
    const userId = this.auth.current()?.userId;
    if (!userId) throw new Error("not signed in");
    const card = await createTask(this.auth.cloudClient(), {
      projectId: chat.projectId,
      title: taskNameFromText(chat.task) || chat.name,
      description: chat.task,
      ...(chat.model ? { model: chat.model } : {}),
      prefix: "feature",
      worktree: true,
      assigneeId: userId,
      createdBy: userId,
    });
    return card.id;
  }

  // Retune how hard the agent thinks, from the composer's effort chip. omp treats the level as
  // session state, so a LIVE child is told first and only then is the row written: a refused or
  // timed-out command must not leave the UI showing a level the agent is not running at. A
  // dormant or backlog row is persisted without waking anything — `doResume`/`launch` re-assert
  // it on the next spawn, and the state poll reconciles from omp either way.
  async setEffort(id: string, level: ThinkingLevel): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.native) throw nativeUnsupported();
    const l = this.map.get(id);
    if (l?.rpc.isAlive()) await l.rpc.setThinkingLevel(level);
    const saved = this.registry.updateSession(id, { effort: level });
    this.pushUpdate(id);
    return this.merge(saved);
  }

  // Composer word completion (docs/specs/2026-12-14-composer-history-and-word-completion.md,
  // decision 4): asked of the session's RUNNING child only. A hint is never worth a respawn, so
  // a dormant session, a dead child or a native session (no RPC child here) answers null.
  async predictWord(id: string, text: string, cursor: number): Promise<string | null> {
    const l = this.map.get(id);
    return l?.rpc.isAlive() ? l.rpc.predictWord(text, cursor) : null;
  }

  predictWordFeedback(id: string, text: string, cursor: number, suggestion: string, accepted: boolean): void {
    const l = this.map.get(id);
    if (l?.rpc.isAlive()) l.rpc.predictWordFeedback(text, cursor, suggestion, accepted);
  }

  // The composer's model/effort picker on a RUNNING session. omp addresses a model by
  // provider + id (`set_model`), so a bare model needs the catalogue to resolve its provider;
  // effort is a level in its own right. The live child is told first, then the row is written,
  // so a refused command never leaves the UI naming a model the agent is not on. A dormant row
  // is just persisted — launch/doResume apply it on the next spawn, and the poll reconciles.
  async setSessionModel(id: string, patch: { model?: string; provider?: string; effort?: ThinkingLevel }): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.native) throw nativeUnsupported();
    const l = this.map.get(id);
    if (l?.rpc.isAlive()) {
      if (patch.model) {
        const provider = patch.provider ?? (await this.models.provider(patch.model));
        if (!provider) throw new Error(`провайдера для моделі «${patch.model}» не знайдено`);
        await l.rpc.setModel(provider, patch.model);
      }
      if (patch.effort) await l.rpc.setThinkingLevel(patch.effort);
    }
    const saved = this.registry.updateSession(id, {
      ...(patch.model ? { model: patch.model } : {}),
      ...(patch.effort ? { effort: patch.effort } : {}),
    });
    this.pushUpdate(id);
    return this.merge(saved);
  }

  // AI conflict resolution: resume the session's agent in its mid-merge worktree and
  // task it with resolving the conflicts + committing the merge, so the branch becomes
  // mergeable. Progress streams on the session's normal event feed.
  async resolveConflict(id: string): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    const dir = s.worktreePath || g.localRepoPath;
    const files = await this.worktree.unmergedFiles(dir);
    // A multi-repo session's other worktrees (docs/specs/2026-12-05-multi-repo-tasks.md): their
    // files by absolute path, so the agent knows which repository's merge it is.
    const linked: { path: string; files: string[] }[] = [];
    for (const { repo } of this.linkedRepos(s).repos) {
      if (!repo.worktreePath) continue;
      const more = await this.worktree.unmergedFiles(repo.worktreePath);
      if (more.length) linked.push({ path: repo.worktreePath, files: more.map((f) => join(repo.worktreePath, f)) });
    }
    if (!files.length && !linked.length) throw new Error("no merge conflict to resolve");
    await this.sendResolve(s, dir, files, linked);
    return { ok: true };
  }

  private async sendResolve(
    s: Session,
    dir: string,
    files: readonly string[],
    linked: readonly { path: string; files: string[] }[] = [],
  ): Promise<void> {
    const { template, block } = await this.agentPrompt(s, "resolve-conflict", dir);
    // A multi-repo session's agent works from its session folder, so the files of `dir` go by
    // absolute path like every other repository's.
    const multi = !!sessionFolderOf(s);
    const repos = multi && files.length ? [{ path: dir, files: files.map((f) => join(dir, f)) }, ...linked] : linked;
    const all = [...(multi ? [] : files), ...repos.flatMap((r) => r.files)];
    const where = repos.length
      ? `\n\nThe absolute paths above are in repositories of this task: resolve and commit each repository's merge in its own worktree (${repos.map((r) => `\`git -C ${r.path} …\``).join(", ")}).`
      : "";
    const prompt =
      renderInstruction(agentById("resolve-conflict")!, { files: all.map((f) => `- ${f}`).join("\n") }, template) +
      where +
      block;
    await this.sendAsKermanych(s.id, prompt, "prompt");
  }

  // «Виправити» on a PR that conflicts with its base (docs/specs/2026-12-02-status-line-conflict-
  // fix.md): the api fetches `origin/<base>` with the project's token and merges it into the
  // session's branch. Conflicts go to «Вирішувач конфліктів» exactly as «Розвʼязати» sends them,
  // and the push waits for the turn that completes the merge (checkTurnEnd, across turns). A merge
  // with no conflicts is committed and pushed here, with no agent. Refused before git is touched:
  // a running turn, uncommitted changes (decision 3), no base, a failed fetch.
  async fixPrConflict(id: string): Promise<{ outcome: "agent" | "pushed" | "push_failed" }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    // checkTurnEnd's rule: a retired worktree session has no tree to merge in, and the project
    // folder is not its tree.
    const dir = s.worktreePath || (s.worktree ? "" : g.localRepoPath);
    if (s.kind !== "agent" || !s.branch || !dir)
      throw new CodedError("pr_conflict_not_agent", "виправити конфлікт можна лише у відкритій сесії агента з гілкою");
    const merged = this.merge(s);
    if (this.turnRunning(s) || merged.slotWait || ACTIVE_STATUSES.includes(merged.status))
      throw new CodedError("pr_conflict_busy", "агент зараз працює — натисни «Виправити», коли він завершить хід");
    const base = this.syncBase(s, g);
    if (!base) {
      const named = (s.baseBranch || g.defaultBranch || "").trim() || "—";
      throw new CodedError("pr_conflict_no_base", `нема з чим зливати: базова гілка ${named} не задана або її немає на origin`, { base: named });
    }

    // A merge already waiting (the agent stopped mid-way) is carried on, not started over.
    if (!(await this.worktree.mergeInProgress(dir))) {
      const dirty = await this.worktree.uncommittedFiles(dir);
      if (dirty.length) {
        const files = dirty.slice(0, DIRTY_FILES_SHOWN).join(", ") + (dirty.length > DIRTY_FILES_SHOWN ? ", …" : "");
        throw new CodedError(
          "pr_conflict_dirty",
          `У гілці є незакомічені зміни (${dirty.length}): ${files}. Спершу натисни «Закоміти» у вікні «Завершити сесію».`,
          { count: dirty.length, files },
        );
      }
      const fetched = await this.worktree.fetchBranch(g.localRepoPath, base, await this.gitToken(g.localRepoPath), g.gitProvider);
      if (fetched === "absent" || fetched === "skipped")
        throw new CodedError("pr_conflict_no_base", `на origin немає гілки ${base}`, { base });
      if (fetched === "failed")
        throw new CodedError("pr_conflict_fetch_failed", `не вдалося отримати origin/${base} — перевір мережу й GIT_TOKEN проєкту`, { base });
      const r = await this.worktree.mergeBase(dir, base);
      if (!r.ok && !(await this.worktree.unmergedFiles(dir)).length) {
        const reason = r.out.trim();
        throw new CodedError("pr_conflict_merge_failed", `git merge origin/${base} не вдався: ${reason}`, { base, reason });
      }
    }
    // The operator's act: the loop's rounds count from zero again (PrLoopService).
    this.operatorPrompts.next(id);
    const files = await this.worktree.unmergedFiles(dir);
    if (files.length) {
      this.conflictPush.add(id);
      await this.sendResolve(s, dir, files);
      return { outcome: "agent" };
    }
    return { outcome: (await this.pushFixedMerge(s, g, dir, base, true)) ? "pushed" : "push_failed" };
  }

  // The end of «Виправити»: the merge committed if it still waits for its commit, the branch
  // pushed with the project's token. Either outcome is a notice in a managed transcript and a
  // `conflict_fix` event every window toasts (decision 6); the flag is spent both ways.
  private async pushFixedMerge(s: Session, g: Project, dir: string, base: string, clean: boolean): Promise<boolean> {
    this.conflictPush.delete(s.id);
    const token = await this.gitToken(g.localRepoPath);
    let notice: Notice;
    let ok = true;
    try {
      if (await this.worktree.mergeInProgress(dir)) await this.worktree.commitMerge(dir, KERMANYCH_COAUTHOR);
      await this.worktree.pushBranch(g.localRepoPath, s.branch, token, g.gitProvider);
      notice = clean
        ? { text: `Базу origin/${base} злито без конфліктів, гілку ${s.branch} запушено.`, code: "conflict_fix_merged_clean", params: { base, branch: s.branch } }
        : { text: `Конфлікти з origin/${base} розвʼязано, гілку ${s.branch} запушено.`, code: "conflict_fix_pushed", params: { base, branch: s.branch } };
    } catch (err) {
      ok = false;
      const reason = scrubToken((err as Error).message, token);
      notice = {
        text: `Не вдалося запушити ${s.branch}: ${reason}. Натисни «Виправити» ще раз або «Закоміти» у вікні «Завершити сесію».`,
        code: "conflict_fix_push_failed",
        params: { branch: s.branch, reason },
      };
    }
    if (!s.native && this.map.has(s.id)) this.appendEntry(s.id, this.noticeEntry(notice, ok ? "info" : "warn"));
    this.events.next({ type: "conflict_fix", sessionId: s.id, ok, notice });
    return ok;
  }

  // A settled turn of a session «Виправити» armed, with no unmerged files left: the merge the
  // agent finished (or left staged) is pushed. One that brought nothing of origin's base in was
  // aborted — the flag goes without a push (decision 5).
  private async afterConflictTurn(s: Session, g: Project, dir: string): Promise<void> {
    const base = this.syncBase(s, g);
    const done =
      !!base &&
      ((await this.worktree.mergeInProgress(dir)) || (await this.worktree.isAncestor(dir, `refs/remotes/origin/${base}`, "HEAD")));
    if (done) await this.pushFixedMerge(s, g, dir, base, false);
    else this.conflictPush.delete(s.id);
  }

  // The base the PR prompt names — the session's own, else the project's default — when git
  // takes it as a branch name: it goes into the agent's commands and into the api's own fetch.
  // "" means no base sync and no check.
  syncBase(s: Session, g: Project): string {
    return this.syncBaseOf(s.baseBranch || g.defaultBranch);
  }

  // A base name as the agent's commands and the api's own fetch may use it: a name git takes as
  // a branch, else "" (no base sync, no check).
  syncBaseOf(base: string | undefined): string {
    const b = (base ?? "").trim();
    return isGitBranchName(b) ? b : "";
  }

  // Open a pull request for the session's branch by delegating to its own omp agent: it already
  // has the repo's CLAUDE.md/AGENTS.md (auto-loaded) in context, so it honours the repo's own
  // ### PR/Commit Conventions when present and Kermanych's fallback otherwise, then commits,
  // pushes, and opens the PR with the `open_pull_request` tool. Async — progress streams on the session's normal feed,
  // mirroring resolveConflict; the branch/worktree are left intact (the PR lives on the remote).
  //
  // The card's status is NOT moved here. Committing and pushing is real work and has to read
  // as active on the board; what the request buys is the OUTCOME — `prRequested` arms the
  // session so that, once a PR URL surfaces in its output, its next `agent_end` settles it at
  // `in_review` instead of `done` (onRpcEvent). The flag survives across turns, so a PR flow
  // that stops to ask the operator for a token still lands on review when it finally opens.
  //
  // «Перевірка перед ПР» comes first (docs/specs/2026-12-22-agent-team-workflow.md): when the
  // branch is checked, this call returns once the reviewer started, and the check's end sends the
  // PR turn (endCheck). `skipCheck`: the finish sheet's «без перевірки».
  async createPullRequest(id: string, opts: { skipCheck?: boolean } = {}): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent") throw new Error(`only agent sessions can open a pull request (this is a ${s.kind})`);
    if (this.checkRuns.has(id)) throw new CodedError("check_running", "перевірка цієї сесії вже триває");
    await this.assertDocsGate(id);
    const before = await this.checkBefore(s, "pr", opts.skipCheck === true);
    return before === "started" ? { ok: true } : this.openPullRequest(id, before.check, before.notice);
  }

  // The PR turn itself. `check`: the check of these changes, whose result the description carries
  // word for word (reviewPrBlock; decision 23) — absent when the branch was not checked.
  // `notice`: what the log says about the check, beside the turn's message.
  private async openPullRequest(id: string, check?: ReviewCheck, notice?: Notice): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.project(s.projectId);

    const baseHint = (s.baseBranch || g.defaultBranch || "").trim();
    const baseLine = baseHint
      ? `Target the PR at \`${baseHint}\`, unless the repo's PR conventions dictate a different base.`
      : `Target the PR at the repository's default branch, unless the repo's PR conventions dictate otherwise.`;

    const { template, block } = await this.agentPrompt(s, "pull-request", s.worktreePath || g.localRepoPath);
    // The QA checklist rides the PR prompt, but only for a task-born session: it is stored on
    // the cloud card, so a locally-created session with no `taskId` has nowhere to put it and is
    // not asked to produce one. The pull-request agent is the same running child that did the
    // work, so it knows what to test. onRpcEvent captures whichever block it emits.
    // A native session has no event stream to capture the block from, so it is not asked.
    // The directive goes only to a card with no checklist yet (docs/specs/2026-11-04-qa-tester-agent.md,
    // decision 10): a second «Створити ПР» must not regenerate one over the ticks and verdicts. A
    // card that cannot be read is not asked either — never risk the overwrite.
    let artifacts = "";
    if (s.taskId && !s.native) {
      try {
        const card = await getTask(this.auth.cloudClient(), s.taskId);
        if (card && !card.qaChecklist?.items.length) artifacts = `\n\n${QA_CHECKLIST_DIRECTIVE}`;
      } catch (err) {
        console.warn(`[supervisor] could not read task ${s.taskId} for its QA checklist: ${(err as Error).message}`);
      }
    }
    // Kermanych's base sync (docs/specs/2026-10-14-create-pr-base-sync.md, decision 8) goes right
    // after the instruction, whatever its source, so an overridden PR agent still brings the base in.
    // Then how the branch is pushed and the PR opened (docs/specs/2026-12-07-git-providers.md,
    // decision 6): the shared git-auth rule and the `open_pull_request` tool on the project's provider, which
    // also prefixes a «Посіпака» session's title (decision 14).
    const base = this.syncBase(s, g);
    const provider = await this.repoProvider(g, s.prUrl);
    const sync = (base ? `\n\n${baseSyncBlock(base)}` : "") + `\n\n${openPrBlock(provider)}`;
    // The size warning (docs/specs/2026-11-26-agentic-maturity-quick-wins.md) is measured here over
    // the same listing the «Завершити» sheet shows. A listing that fails only loses the warning:
    // it must never stop the pull request.
    const size = await this.prSizeRule(s, g);
    // A cross-repo session opens one PR per repository with changes, cross-linked
    // (docs/specs/2026-12-02-cross-repo-cards.md, decision 8); its URLs are matched to their
    // repositories by `origin`, read before the send so the turn's first URL already matches.
    const cross = this.crossRepoEntries(s).entries;
    const repos = cross.length ? `\n\n${crossRepoPrBlock(cross)}` : "";
    const repoKeys = cross.length ? await this.repoKeys(s) : undefined;
    // The reflection step (docs/specs/2026-11-06-skill-improvement-reflection.md) goes last, after
    // every other Kermanych block, so it still applies whatever the instruction says.
    const reflect = this.browser?.skillReflection(id) ?? "";
    // What «Ревізор» found (docs/specs/2026-12-22-agent-team-workflow.md, decision 23): the
    // `## Review` section, which goes into the description as Kermanych wrote it.
    const reviewed = reviewPrBlock(check);
    const prompt =
      renderInstruction(
        agentById("pull-request")!,
        {
          branch: s.branch,
          conventions: (g.conventions || "").trim() || PR_CONVENTIONS_FALLBACK,
          baseLine,
        },
        template,
      ) + sync + repos + size + (reviewed ? `\n\n${reviewed}` : "") + block + artifacts + reflect;

    // A send parked for an agent slot replays this whole call later, so the flags below are armed
    // for the turn that call starts, not now on a child that is not running it. A check the
    // operator skipped mid-fix finds the agent's turn still running: the PR turn follows it.
    if (!s.native) this.prTurns.set(id, undefined);
    // This turn is what the agent asked for, whoever started it: its end must not start another.
    this.prAsked.delete(id);
    try {
      if (!(await this.sendAsKermanych(id, prompt, this.midTurn(id) ? "follow_up" : "prompt", { replay: () => this.openPullRequest(id, check, notice), ...(notice ? { notice } : {}) }))) return { ok: true };
    } catch (err) {
      this.prTurns.delete(id);
      throw err;
    }
    // After the send, never before: the flag must belong to the turn this call just started,
    // and `deliver` awaits a respawn for a dormant session — a stale `agent_end` arriving
    // during that await must not consume it. `deliver` ends in a synchronous `rpc.prompt`,
    // so no event can be processed between it and this line.
    if (s.native) await this.requireNative().arm(id, "pr");
    const l = this.map.get(id);
    if (l) {
      l.prRequested = true;
      l.baseCheck = base !== "" || cross.some((e) => !!e.base);
      l.repoKeys = repoKeys;
    }
    return { ok: true };
  }

  // The shared «task-update» method: write one parsed artifact onto the session's cloud card,
  // mapping its kind to the task field it owns. Fire-and-forget from onRpcEvent, like every
  // bookkeeping write on that path — a cloud hiccup must never break the event stream, and an
  // artifact is best-effort, not a lifecycle signal. Provenance (session, timestamp) is stamped
  // here so the emitting skill never has to.
  // Through qa_checklist_set_if_empty (docs/specs/2026-11-04-qa-tester-agent.md, decision 10): a
  // block that races in after the card got a checklist can never wipe its ticks and verdicts.
  private async applyTaskArtifact(taskId: string, sessionId: string, action: TaskAction): Promise<void> {
    const checklist = buildQaChecklist(action.items, { generatedAt: new Date().toISOString(), sessionId });
    try {
      if (await setQaChecklistIfEmpty(this.auth.cloudClient(), taskId, checklist))
        this.events.next({ type: "qa_checklist_update", taskId, checklist });
    } catch (err) {
      console.warn(`[supervisor] could not attach ${action.kind} to task ${taskId}: ${(err as Error).message}`);
    }
  }

  // Land follow-up work onto an already-open PR: commit anything uncommitted and push the
  // branch, WITHOUT opening a second PR. The «Закоміти» button on an `in_review` session's
  // finish sheet drives this — the operator kept talking to the agent after «Створити ПР»,
  // and this is how that extra work reaches the pull request reliably instead of relying on
  // the agent remembering to push. Mirrors createPullRequest: async, progress streams on the
  // session's feed, the branch/worktree stay intact. Unlike it, this arms `reviewPending` so
  // the turn settles back at `in_review` (the PR is still the outcome), and there is no PR URL
  // to wait for.
  async commitChanges(id: string): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent") throw new Error(`only agent sessions can commit and push (this is a ${s.kind})`);
    await this.assertDocsGate(id);
    const g = this.project(s.projectId);

    const { template, block } = await this.agentPrompt(s, "commit", s.worktreePath || g.localRepoPath);
    // The same base sync as createPullRequest: «Закоміти» is the one-click update for an open PR
    // whose base moved.
    const base = this.syncBase(s, g);
    // Every repository of a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md, decision 8).
    const cross = this.crossRepoEntries(s).entries;
    const repoKeys = cross.length ? await this.repoKeys(s) : undefined;
    const prompt =
      renderInstruction(
        agentById("commit")!,
        {
          branch: s.branch,
          conventions: (g.conventions || "").trim() || PR_CONVENTIONS_FALLBACK,
        },
        template,
      ) +
      (base ? `\n\n${baseSyncBlock(base)}` : "") +
      `\n\n${gitPushBlock()}` +
      (cross.length ? `\n\n${crossRepoCommitBlock(cross)}` : "") +
      block +
      (this.browser?.skillReflection(id) ?? "");

    // Parked for an agent slot: replayed whole later, flags included (see createPullRequest).
    if (!(await this.sendAsKermanych(id, prompt, "prompt", { replay: () => this.commitChanges(id) }))) return { ok: true };
    // After the send, for the same reason createPullRequest arms its flag there: the flag must
    // belong to the turn this call just started, and a stale `agent_end` arriving during a
    // dormant-session respawn must not consume it.
    if (s.native) await this.requireNative().arm(id, "review");
    const l = this.map.get(id);
    if (l) {
      l.reviewPending = true;
      l.baseCheck = base !== "" || cross.some((e) => !!e.base);
      l.repoKeys = repoKeys;
    }
    return { ok: true };
  }

  // A cross-repo session's repositories by `origin` (core remoteRepoKey → project id), its own
  // included, for matching its pull request URLs (decision 8). A repository whose origin cannot be
  // read is left out: its PR is still found by branch (prCheck, «Петля після ПР»).
  private async repoKeys(s: Session): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    const g = this.registry.listProjects().find((p) => p.id === s.projectId);
    const repos = [...(g?.localRepoPath ? [{ id: s.projectId, path: g.localRepoPath }] : []), ...this.linkedRepos(s).repos.map((r) => ({ id: r.project.id, path: r.project.localRepoPath }))];
    for (const r of repos) {
      const key = remoteRepoKey(await this.worktree.originUrl(r.path).catch(() => ""));
      if (key) keys.set(key, r.id);
    }
    return keys;
  }

  // The PR URLs a cross-repo turn printed, each stored on its repository: `prUrl` for the
  // session's own, the `extraRepos` row for a linked one. A repository keeps the first URL it got.
  // A URL of no known repository still marks the session as having a PR, as for a single-repo
  // session; it is never stored.
  private capturePrUrls(id: string, l: Live, keys: Map<string, string>, urls: string[]): void {
    const stored = this.storePrUrls(
      id,
      l,
      urls.map((url) => {
        const key = prRepoKey(url);
        return { owner: key ? keys.get(key) : undefined, url };
      }),
      false,
    );
    // A linked repository's PR is news to «Петля після ПР» even when the session already had one.
    if (stored === "stored") this.pushUpdate(id);
  }

  // A pull request `open_pull_request` opened (or found open) for the session's repository of
  // `projectId` (docs/specs/2026-12-07-git-providers.md, decision 15): recorded at once, the same
  // way a URL in the transcript is, and replacing the repository's earlier URL — the host just
  // answered with this one. The regex capture of the turn then finds nothing new.
  recordPullRequest(sessionId: string, projectId: string, url: string): void {
    const before = this.registry.getSession(sessionId);
    const written = this.storePrUrls(sessionId, this.map.get(sessionId), [{ owner: projectId, url }], true);
    if (written) this.pushUpdate(sessionId);
    if (before && !before.prOpened) void this.prTurnSent(before).then((sent) => (sent ? undefined : this.markUnchecked(before)));
  }

  // «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 6): what publishing the
  // marked screenshots came to, said in the session's conversation — the operator reads the
  // transcript, not the tool's answer. A native session has no live transcript to append to; its
  // tool row says the same.
  evidenceNotice(sessionId: string, outcome: { ok: true; count: number; url: string } | { ok: false; reason: string }): void {
    if (!this.map.has(sessionId)) return;
    const notice: Notice = outcome.ok
      ? { text: `Знімки додано до ПР (${outcome.count}): ${outcome.url}`, code: "evidence_published", params: { count: outcome.count, url: outcome.url } }
      : { text: `Знімки не додано до ПР: ${outcome.reason}`, code: "evidence_failed", params: { reason: outcome.reason } };
    this.appendEntry(sessionId, this.noticeEntry(notice, outcome.ok ? "info" : "warn"));
  }

  // Store PR URLs on the session row and its live state: each on its owner repository, the
  // session's own (`prUrl`) or a linked one (its `extraRepos` row); `replace` overwrites a
  // repository's URL instead of keeping its first. Marks the session `prOpened`. Answers
  // "stored" when a repository's URL changed, "opened" when only the flag did, "" for nothing.
  private storePrUrls(id: string, l: Live | undefined, urls: { owner: string | undefined; url: string }[], replace: boolean): "stored" | "opened" | "" {
    if (!urls.length) return "";
    const row = this.registry.getSession(id);
    if (!row) return "";
    let prUrl = row.prUrl;
    const extraRepos = (row.extraRepos ?? []).map((r) => ({ ...r }));
    for (const { owner, url } of urls) {
      if (owner === row.projectId) prUrl = replace ? url : prUrl || url;
      else {
        const r = extraRepos.find((x) => x.projectId === owner);
        if (r && (replace || !r.prUrl)) r.prUrl = url;
      }
    }
    const stored = prUrl !== row.prUrl || extraRepos.some((r, i) => r.prUrl !== row.extraRepos?.[i]?.prUrl);
    if (row.prOpened && !stored) return "";
    if (l) {
      l.prOpened = true;
      l.live.prOpened = true;
      if (prUrl) l.live.prUrl = prUrl;
    }
    this.registry.updateSession(id, {
      prOpened: true,
      ...(prUrl ? { prUrl } : {}),
      ...(extraRepos.length ? { extraRepos } : {}),
      ...(row.prOpened ? {} : { prOpenedAt: new Date().toISOString() }),
    });
    return stored ? "stored" : "opened";
  }

  // ── «Синергія» (docs/specs/2026-11-06-synergy.md) ─────────────────────────────────────────────

  // «Нова фіча» / «Змінити сторінку» (decision 5): an agent session with no card, on a
  // `synergy/<slug>` branch in its own worktree, whose child spawns idle — the operator's first
  // request is its first turn. The slug is typed-in (topic, else path, else the time), so no
  // model call is spent naming the branch; the launch takes no slot (decision 9). A failed
  // launch leaves no row, like launchTask.
  async createSynergy(input: { projectId: string; topic?: string; page?: string; base?: string; model?: string; effort?: ThinkingLevel }): Promise<Session> {
    const project = this.boundProject(input.projectId);
    if (!platformHasBrowser(project.platform))
      throw new Error(`«Синергія» needs an app that runs in a browser; this project's platform is ${project.platform}`);
    const topic = input.topic?.trim() ?? "";
    const page = input.page?.trim() ? synergyPagePath(input.page) : undefined;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${pad(now.getDate())}.${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const name = topic || synergySessionName(this.registry.getUiLocale(), page ? { page } : { day });
    const slug = topic || (page && page !== "/" ? page : "") || `synergy-${stamp}`;
    const { branch, baseBranch } = await this.resolveLaunchParams(project, { title: name, branchSlug: slug }, "synergy", true, undefined, input.base?.trim() || undefined);
    // Decision 3: the chosen model, else the fast default; one the catalogue lacks falls back to
    // the project's default (and with neither, omp's own).
    const model = (await this.models.validModel(input.model?.trim() || SYNERGY_DEFAULT_MODEL)) ?? (await this.models.validModel(project.defaultModel));
    const session = this.registry.createSession({
      projectId: project.id,
      name,
      task: topic || name,
      worktreePath: "",
      branch,
      worktree: true,
      baseBranch,
      model,
      effort: input.effort ?? SYNERGY_DEFAULT_EFFORT,
      prefix: "synergy",
      runtime: "omp",
      synergy: page ? { page } : {},
    });
    try {
      return await this.launch(session, project, { firstPrompt: "", direct: true });
    } catch (err) {
      this.browser?.revoke(session.id);
      this.registry.removeSession(session.id);
      this.events.next({ type: "session_removed", sessionId: session.id });
      throw err;
    }
  }

  // The row of a «Синергія» session and its worktree, or the refusal every Синергія action shares.
  private synergyRow(id: string): { s: Session & { synergy: NonNullable<Session["synergy"]> }; dir: string } {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (!s.synergy) throw new Error("not a «Синергія» session");
    if (!s.worktreePath) throw new Error("the «Синергія» session has no worktree");
    return { s: { ...s, synergy: s.synergy }, dir: s.worktreePath };
  }

  // One git write of a session's worktree at a time: a turn's checkpoint, a restore and the
  // handoff's last checkpoint queue behind each other (the same chain as WorktreeService's
  // serialRemote). A failed write does not stop the next.
  private synergySerial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (this.synergyGit.get(id) ?? Promise.resolve()).then(run, run);
    this.synergyGit.set(id, next);
    const release = () => {
      if (this.synergyGit.get(id) === next) this.synergyGit.delete(id);
    };
    next.then(release, release);
    return next;
  }

  // Decision 4: commit everything the worktree holds as one checkpoint named after `asks`, with
  // the co-author trailer every Kermanych commit carries. No changes, no checkpoint. False when
  // nothing was committed — the row is gone or no longer a Синергія, or the tree is clean.
  // Throws git's failure; run it inside synergySerial.
  private async checkpointSynergy(id: string, asks: readonly { request: string; page?: string }[]): Promise<boolean> {
    const s = this.registry.getSession(id);
    if (!s?.synergy || !s.worktreePath) return false;
    if (!(await this.worktree.hasUncommitted(s.worktreePath))) return false;
    await this.worktree.checkpointAll(s.worktreePath, `${synergyCheckpointMessage(asks)}\n\nCo-Authored-By: ${KERMANYCH_COAUTHOR}`);
    this.events.next({ type: "synergy_steps", sessionId: id });
    return true;
  }

  // A turn's checkpoint failed: the turn itself stands, the operator reads why in the log, and
  // its requests ride on to the next checkpoint, which commits these changes too.
  private synergyCheckpointFailed(id: string, asks: readonly { request: string; page?: string }[], err: unknown): void {
    const reason = (err as Error)?.message ?? String(err);
    console.warn(`[supervisor] «Синергія» checkpoint of session ${id} failed: ${reason}`);
    if (!this.registry.getSession(id)) return;
    this.synergyAsks.set(id, [...asks, ...(this.synergyAsks.get(id) ?? [])]);
    if (this.map.has(id))
      this.appendEntry(id, this.noticeEntry({ text: `Не вдалося зберегти крок «Синергії»: ${reason}`, code: "synergy_checkpoint_failed", params: { reason } }, "warn"));
  }

  // Before a restore or the handoff: whatever is still uncommitted becomes a normal checkpoint,
  // so nothing the agent wrote is lost. Inside synergySerial; a failure refuses the action.
  private async flushSynergy(id: string): Promise<void> {
    const asks = this.synergyAsks.get(id) ?? [];
    this.synergyAsks.delete(id);
    try {
      await this.checkpointSynergy(id, asks);
    } catch (err) {
      this.synergyAsks.set(id, [...asks, ...(this.synergyAsks.get(id) ?? [])]);
      throw err;
    }
  }

  // The strip, read from git alone (decision 4). Step 0 is where the branch left its base —
  // the merge-base with `<base>` / `origin/<base>`; with no base (or one gone) the parent of the
  // oldest checkpoint, and with no checkpoint yet HEAD itself.
  private async readSynergySteps(s: Session, dir: string): Promise<SynergyStepsView> {
    const base = s.baseBranch ?? "";
    // core synergy.ts's subject prefix: every checkpoint and restore starts with it.
    const startSha = (await this.worktree.forkPoint(dir, base)) || (await this.worktree.parentOfOldest(dir, "synergy: ")) || (await this.worktree.revParse(dir, "HEAD"));
    return { base, startSha, steps: synergySteps(await this.worktree.commitsSince(dir, startSha)) };
  }

  // `GET /sessions/:id/synergy/steps`.
  async synergyStepsView(id: string): Promise<SynergyStepsView> {
    const { s, dir } = this.synergyRow(id);
    return this.readSynergySteps(s, dir);
  }

  // «Повернутися сюди» (decision 4): bring back the tree of the start or of a step as a NEW
  // commit — history is never rewritten, so a restore can itself be undone from the strip.
  // Refused while a turn runs: the agent would be editing the tree under the checkout.
  async restoreSynergy(id: string, sha: string): Promise<SynergyStepsView> {
    const { s, dir } = this.synergyRow(id);
    if (this.turnRunning(s)) throw new Error("wait for the agent to finish its turn before going back to a step");
    return this.synergySerial(id, async () => {
      await this.flushSynergy(id);
      const view = await this.readSynergySteps(s, dir);
      const n = sha === view.startSha ? 0 : view.steps.find((x) => x.sha === sha)?.n;
      if (n === undefined) throw new Error(`${sha} is not a step of this «Синергія» session`);
      await this.worktree.restoreTreeCommit(dir, sha, `${synergyRestoreMessage(n, sha)}\n\nCo-Authored-By: ${KERMANYCH_COAUTHOR}`);
      this.events.next({ type: "synergy_steps", sessionId: id });
      return this.readSynergySteps(s, dir);
    });
  }

  // «Імплементувати» (decision 6): the same row, branch and worktree become an ordinary agent
  // with a FRESH conversation — the prototyping one is full of tries and rollbacks the
  // implementer must not resurrect. The UI has filed the card (`taskId`) with the same brief.
  // The marker, the conversation handles, the fast model and effort go in the SAME write that
  // stamps the card (CloudSyncService mirrors a row once it carries a taskId, as in
  // promoteChatToAgent); the child spawns in the existing worktree through the slot queue like
  // any agent (no worktree add, no setup; the preview keeps running). A spawn that fails puts
  // the row back as it was.
  async implementSynergy(id: string, taskId: string): Promise<Session> {
    const { s, dir } = this.synergyRow(id);
    const card = taskId.trim();
    if (!card) throw new Error("taskId is required");
    this.refuseManagedClaude(s);
    if (this.turnRunning(s)) throw new Error("wait for the agent to finish its turn before «Імплементувати»");
    const project = this.boundProject(s.projectId);
    const view = await this.synergySerial(id, async () => {
      await this.flushSynergy(id);
      return this.readSynergySteps(s, dir);
    });
    if (!view.steps.some((x) => x.kind === "change")) throw new Error("nothing to implement yet: the prototype has no checkpoint");
    const brief = synergyBrief({ startPage: s.synergy.page, requests: synergyChronology(view.steps, view.startSha) });
    const { template, block } = await this.agentPrompt(s.projectId, SYNERGY_IMPLEMENT_AGENT_ID, dir);
    const prompt = renderInstruction(agentById(SYNERGY_IMPLEMENT_AGENT_ID)!, { branch: s.branch, base: view.base || view.startSha, brief }, template).trimEnd() + block;

    // The prototyping child must die before the implementer takes over this row's event stream.
    const live = this.map.get(id);
    if (live) {
      this.stopPoll(live);
      await live.rpc.stop().catch(() => {});
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    this.synergyAsks.delete(id);
    const session = this.registry.updateSession(id, {
      synergy: undefined,
      taskId: card,
      ompSessionFile: undefined,
      ompSessionId: undefined,
      model: await this.models.validModel(project.defaultModel),
      effort: project.defaultEffort,
      status: "queued",
    });
    // The log starts over with the implementer's own conversation.
    this.events.next({ type: "transcript_reset", sessionId: id, entries: [] });
    const plan = { firstPrompt: prompt, staleFrom: "" };
    try {
      await this.withSlot(
        session,
        () => this.spawnLaunched(session, project, plan, false),
        () => this.spawnLaunched(this.registry.getSession(id) ?? session, project, plan, false),
        { text: prompt, launch: true },
      );
    } catch (err) {
      // Back to the prototype, unlinked: the next request resumes its conversation.
      this.registry.updateSession(id, {
        synergy: s.synergy, taskId: s.taskId, ompSessionFile: s.ompSessionFile, ompSessionId: s.ompSessionId, model: s.model, effort: s.effort, status: "done",
      });
      this.pushUpdate(id);
      throw err;
    }
    // The prototyping conversation is never resumed again.
    if (s.ompSessionFile) await rm(s.ompSessionFile, { force: true }).catch(() => {});
    this.pushUpdate(id);
    return this.merge(this.registry.getSession(id) ?? session);
  }

  // «Задача →» (docs/specs/2026-11-09-merge-design-into-synergy.md, decision 2): the prototype's
  // branch goes to origin, so whoever launches the card, on any machine, continues it. Refused
  // while a turn runs and before the first checkpoint, like «Імплементувати»; what the agent left
  // uncommitted becomes a checkpoint first. Pushing again is harmless: origin is then up to date.
  // `base` is what the card stores as its base, the pull request's target.
  async pushSynergy(id: string): Promise<{ branch: string; base: string }> {
    const { s, dir } = this.synergyRow(id);
    if (this.turnRunning(s)) throw new Error("wait for the agent to finish its turn before «Задача →»");
    const project = this.boundProject(s.projectId);
    const view = await this.synergySerial(id, async () => {
      await this.flushSynergy(id);
      return this.readSynergySteps(s, dir);
    });
    if (!view.steps.some((x) => x.kind === "change")) throw new Error("nothing to hand over yet: the prototype has no checkpoint");
    await this.worktree.pushBranch(project.localRepoPath, s.branch, await this.gitToken(project.localRepoPath), project.gitProvider);
    return { branch: s.branch, base: view.base };
  }

  // The card's screenshots (decision 3): the start page and every page a surviving request was
  // made on (core synergyHandoffPages), each loaded in the session browser on the running
  // preview and shot at the pane's width. No model is involved. The pane visibly walks the pages
  // and goes back to where it was. A page that fails to load or shoot is left out; with no
  // session browser (web build, standalone api) or no running preview there are none.
  async synergyScreens(id: string): Promise<{ page: string; data: string; mimeType: "image/png" }[]> {
    const { s, dir } = this.synergyRow(id);
    const host = browserHost();
    const origin = this.preview?.urlOf(id)?.replace(/\/+$/, "");
    if (!host || !origin) return [];
    const view = await this.readSynergySteps(s, dir);
    const pages = synergyHandoffPages(s.synergy.page, synergyChronology(view.steps, view.startSha));
    const target = { sessionId: id, projectId: s.projectId };
    let back: string | undefined;
    try {
      const href: unknown = JSON.parse(await host.evaluate(target, "location.href"));
      if (typeof href === "string" && href.startsWith("http")) back = href;
    } catch {
      // No page open yet, or the agent's control is paused: nothing to go back to.
    }
    // Nothing recorded where the requests were made: the page on screen is the prototype.
    if (!pages.length) pages.push(back ? synergyHandoffPages(back, [])[0]! : "/");
    const shots: { page: string; data: string; mimeType: "image/png" }[] = [];
    for (const page of pages) {
      try {
        await host.navigate(target, `${origin}${page}`);
        const shot = await host.screenshot(target, { fullPage: false });
        shots.push({ page, ...shot });
      } catch (err) {
        console.warn(`[supervisor] «Задача →» skipped ${page} of session ${id}: ${(err as Error).message}`);
      }
    }
    if (back) await host.navigate(target, back).catch(() => {});
    return shots;
  }

  // Sync for a call a child waits on, so its refusals throw at once; a promise for a form or step
  // kept through a restart, whose answer is delivered as a message.
  answerUi(id: string, res: RpcExtensionUIResponse): void | Promise<void> {
    if (this.registry.getSession(id)?.native) throw nativeUnsupported();
    // The operator answers in this turn, so it is theirs from here, whoever started it.
    this.ownTurns.delete(id);
    const kept = this.kept.get(id);
    if (kept?.callId === res.id) return this.answerKept(id, kept, res);
    const l = this.map.get(id);
    if ("decisions" in res) return this.answerQuestionnaire(id, l, res.id, res.decisions);
    if (!l) return;
    if ("run" in res) return this.runHumanStep(id, l, res.id, res.run);
    l.rpc.answerUi(res);
  }

  // «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md): the form's answers become
  // the `ask_decisions` call's result; the tool's end frame then clears the pending request.
  private answerQuestionnaire(id: string, l: Live | undefined, requestId: string, decisions: DecisionAnswer[]) {
    const q = l?.questionnaire;
    if (!l || !q || q.callId !== requestId) throw questionnaireClosed();
    if (!decisionAnswersValid(q.questions, decisions)) throw questionnaireInvalid();
    this.dropQuestionnaire(id, l);
    l.rpc.hostToolResult(q.callId, [{ type: "text", text: decisionResultText(q.questions, decisions) }], {
      details: { answers: q.questions.map((question, i) => ({ id: question.id, ...decisions[i], recommended: decisions[i]!.option === question.recommended })) },
    });
  }

  // The answers as the operator left them on screen (docs/specs/2026-12-16-persist-decision-questionnaire.md):
  // kept on the form, so a reloaded window and a restart open it where it was. Not pushed to the
  // clients: the window that typed it has it, and a draft is not worth a broadcast per keystroke.
  // False when no form `requestId` waits any more, or the draft does not fit its questions.
  saveDecisionDraft(id: string, requestId: string, raw: unknown): boolean {
    const kept = this.kept.get(id);
    if (kept?.kind === "questionnaire" && kept.callId === requestId) {
      const draft = readDecisionDraft(kept.questions, raw);
      if (!draft) return false;
      kept.draft = draft;
      this.registry.setPendingHostCall(id, JSON.stringify(kept));
      return true;
    }
    const l = this.map.get(id);
    const q = l?.questionnaire;
    if (!l || !q?.started || q.callId !== requestId) return false;
    const draft = readDecisionDraft(q.questions, raw);
    if (!draft) return false;
    q.draft = draft;
    if (l.live.pendingUiRequest?.id === requestId) l.live.pendingUiRequest = { ...l.live.pendingUiRequest, draft };
    this.storeQuestionnaire(id, q);
    return true;
  }

  // ── A form or step kept through a restart (docs/specs/2026-12-16-persist-decision-questionnaire.md) ──
  //
  // The open `ask_decisions` / `hand_to_operator` call is written to the row when it shows and
  // cleared when it closes — except while the app quits, whose stop of the child ends every call.
  // A start that finds one shows it again with no child (`kept`); the turn it cut is not continued.
  // The operator's answer, the step's result or the message written instead goes to the agent as
  // Kermanych's message, keptCallPrompt: omp ended the call with an error when its child stopped.

  // Shown again at start, before the slot queue is restored.
  private restoreKeptCalls(): void {
    const rows = new Map(this.registry.listSessions().map((s) => [s.id, s]));
    for (const [id, raw] of this.registry.pendingHostCalls()) {
      const s = rows.get(id);
      const call = readKeptCall(raw);
      // Nowhere to show it, nothing to deliver the answer to, or a parked message goes in instead
      // (restoreSlotQueue replays it): the call is forgotten, and a cut turn goes its usual way.
      if (!s || !call || s.archived || s.status === "merged" || s.native || this.managedClaude(s) || !s.ompSessionFile || s.pendingPrompt !== undefined) {
        this.registry.setPendingHostCall(id, undefined);
        continue;
      }
      this.kept.set(id, call);
      // The turn waited on the operator, so nothing continues it; the row rests as a wake rests it.
      this.registry.setTurnOpen(id, undefined);
      if (s.status === "queued") this.registry.updateSession(id, { status: "done" });
    }
  }

  // The kept call of `id`, taken off the session — not a step whose command runs: its result is
  // still to come.
  private takeKept(id: string): KeptCall | undefined {
    const kept = this.kept.get(id);
    if (!kept || (kept.kind === "human_step" && kept.terminalId)) return undefined;
    this.kept.delete(id);
    this.registry.clearPendingHostCall(id, kept.callId);
    return kept;
  }

  // ■, finishing or deleting the session: the kept call goes, a step's running command with it.
  // True when there was one.
  private dropKept(id: string): boolean {
    const kept = this.kept.get(id);
    if (!kept) return false;
    this.kept.delete(id);
    this.registry.clearPendingHostCall(id, kept.callId);
    if (kept.kind === "human_step" && kept.terminalId) {
      this.terminals?.kill(kept.terminalId);
      // Its result would have gone on with the turn: nothing goes on now.
      this.closeTurn(id);
    }
    return true;
  }

  private async answerKept(id: string, kept: KeptCall & { terminalId?: string }, res: RpcExtensionUIResponse): Promise<void> {
    if (kept.kind === "human_step") {
      if (!("run" in res)) throw humanStepClosed();
      return this.runKeptStep(id, kept, res.run);
    }
    if (!("decisions" in res)) throw questionnaireClosed();
    if (!decisionAnswersValid(kept.questions, res.decisions)) throw questionnaireInvalid();
    this.kept.delete(id);
    this.registry.clearPendingHostCall(id, kept.callId);
    // The operator's answer: the automatic continues count from zero, as after their message.
    const row = this.registry.getSession(id);
    if (row?.restartResumes) this.registry.setRestartResumes(id, 0);
    if (row?.limitResumes) this.registry.setLimitResumes(id, 0);
    try {
      await this.deliver(id, keptCallPrompt(ASK_DECISIONS_TOOL, decisionResultText(kept.questions, res.decisions)), "prompt", undefined, false);
    } catch (err) {
      // Nothing went in (the session would not wake): the form is there to answer again.
      this.kept.set(id, kept);
      this.registry.setPendingHostCall(id, JSON.stringify(kept));
      this.pushUpdate(id);
      throw err;
    }
    this.pushUpdate(id);
  }

  // «Запустити в терміналі» on a kept step: the command runs as on a live one, and its result goes
  // to the agent once it ends. From here a restart cuts a command, not a form: the row is marked
  // like a running turn (resumeCutTurns continues it) and the call is no longer kept on it.
  private runKeptStep(id: string, kept: KeptCall & { kind: "human_step"; terminalId?: string; ran?: string }, run: { command: string; cols?: number; rows?: number }): void {
    if (kept.terminalId) throw humanStepClosed();
    const started = this.openStepTerminal(id, kept.callId, kept.step.cwd, run, (end) => this.endKeptStep(id, kept.callId, end));
    kept.terminalId = started.terminalId;
    kept.ran = started.ran;
    this.registry.clearPendingHostCall(id, kept.callId);
    this.registry.setTurnOpen(id, new Date().toISOString());
    this.pushUpdate(id);
  }

  private endKeptStep(id: string, callId: string, end: StepEnd): void {
    const kept = this.kept.get(id);
    if (kept?.kind !== "human_step" || kept.callId !== callId) return;
    this.kept.delete(id);
    const text = keptCallPrompt(HAND_TO_OPERATOR_TOOL, this.stepResult(kept.step, kept.ran ?? kept.step.command, end).text);
    const row = this.registry.getSession(id);
    void this.deliver(id, text, row && this.turnRunning(row) ? "follow_up" : "prompt", undefined, false).catch((err: unknown) => {
      console.warn(`[supervisor] the kept step's result of session ${id} was not delivered: ${(err as Error).message}`);
    });
    this.pushUpdate(id);
  }

  // What the log says of a kept call, where the log is built: after a wake's rehydrate, under the
  // dormant log, and under a Live's log when the idle stop kept it. Synthesised, so a fixed id is
  // enough.
  private keptNotice(kept: KeptCall & { idle?: true }): TranscriptEntry {
    const notice: Notice = kept.idle
      ? kept.kind === "questionnaire"
        ? { text: "Агента зупинено після 15 хв тиші, поки анкета чекала відповіді · анкета та сама — відповідь піде агенту новим повідомленням", code: "idle_questionnaire_kept" }
        : { text: "Агента зупинено після 15 хв тиші, поки крок для людини чекав на вас · крок той самий — результат піде агенту новим повідомленням", code: "idle_human_step_kept" }
      : kept.kind === "questionnaire"
        ? { text: "Керманич перезапустився, поки анкета чекала відповіді · анкета та сама — відповідь піде агенту новим повідомленням", code: "restart_questionnaire_kept" }
        : { text: "Керманич перезапустився, поки крок для людини чекав на вас · крок той самий — результат піде агенту новим повідомленням", code: "restart_human_step_kept" };
    return { kind: "notice", id: "restart-kept", at: this.stamp(), level: "info", text: notice.text, code: notice.code };
  }

  // The idle stop of a child that waits on the operator (docs/specs/2026-12-17-performance-16gb.md,
  // decision 3) takes a restart's path (restoreKeptCalls): an open form or a step whose command
  // has not run is kept with no child — still on screen, `restored`, its answer going to the agent
  // as a message (answerKept) — and the session keeps waiting on it, so `merge` still reads
  // `waiting_input`. The Live rests the way a wake rests it, the turn closed, and its log says
  // why. A dialog of omp's own cannot be kept: that turn ends `stopped`, as a restart leaves it.
  // Runs before the stop, so onExit's drops find nothing to clear off the row.
  private keepOnIdleStop(id: string, l: Live): void {
    if (l.live.status !== "waiting_input") return;
    const q = l.questionnaire;
    const step = l.humanStep;
    const call: KeptCall | undefined = q?.started
      ? { kind: "questionnaire", callId: q.callId, toolCallId: q.toolCallId, questions: q.questions, ...(q.draft ? { draft: q.draft } : {}) }
      : step?.started && !step.terminalId
        ? { kind: "human_step", callId: step.callId, toolCallId: step.toolCallId, step: step.step }
        : undefined;
    l.questionnaire = undefined;
    l.humanStep = undefined;
    const rested: SessionStatus = call ? "done" : "stopped";
    l.state = { status: rested };
    l.live.status = rested;
    l.live.pendingUiRequest = undefined;
    // The row never holds `waiting_input` (the Live does); one still at a launch's or a turn's
    // status would read as running once the Live is gone.
    const row = this.registry.getSession(id);
    if (!call || (row && ACTIVE_STATUSES.includes(row.status))) this.registry.updateSession(id, { status: rested });
    if (call) {
      const kept = { ...call, idle: true as const };
      this.kept.set(id, kept);
      this.registry.setPendingHostCall(id, JSON.stringify(call));
      this.appendEntry(id, this.keptNotice(kept));
    }
    this.pushUpdate(id);
  }

  // The open form on the row, so a restart can show it again. Not while the app quits: its stop
  // of the child ends every call, and those are the ones to keep.
  private storeQuestionnaire(id: string, q: NonNullable<Live["questionnaire"]>): void {
    const call: KeptCall = { kind: "questionnaire", callId: q.callId, toolCallId: q.toolCallId, questions: q.questions, ...(q.draft ? { draft: q.draft } : {}) };
    this.registry.setPendingHostCall(id, JSON.stringify(call));
  }

  // The call `callId` closed: off the row, unless the app is quitting (storeQuestionnaire).
  private forgetStoredCall(id: string, callId: string): void {
    if (!this.destroyed) this.registry.clearPendingHostCall(id, callId);
  }

  // The form is over: answered, replaced by a message, withdrawn, or its turn ended.
  private dropQuestionnaire(id: string, l: Live): void {
    const q = l.questionnaire;
    l.questionnaire = undefined;
    if (q) this.forgetStoredCall(id, q.callId);
  }

  // omp's host tool frames: `ask_decisions`, `hand_to_operator` and `await_reply` are the host tools
  // Kermanych registers. A call it cannot show is answered at once with the reason, so the agent fixes it
  // instead of waiting.
  private onHostToolFrame(id: string, l: Live, e: RpcEvent) {
    if (e.type === "host_tool_cancel") {
      // The turn was aborted: the tool's end frame (or agent_end) clears the request. A step's
      // command still running is stopped now: nobody waits for its result any more.
      if ("targetId" in e && l.questionnaire?.callId === e.targetId) this.dropQuestionnaire(id, l);
      if ("targetId" in e && l.humanStep?.callId === e.targetId) this.dropHumanStep(id, l);
      return;
    }
    const call = e as Extract<RpcEvent, { type: "host_tool_call" }>;
    if (call.toolName === HAND_TO_OPERATOR_TOOL) return this.onHumanStepCall(id, l, call);
    if (call.toolName === AWAIT_REPLY_TOOL) {
      const read = readAwaitReply(call.arguments);
      if ("error" in read) l.rpc.hostToolResult(call.id, [{ type: "text", text: read.error }], { isError: true });
      else {
        l.replyAsk = read.text;
        l.rpc.hostToolResult(call.id, [{ type: "text", text: AWAIT_REPLY_RESULT }]);
      }
      return;
    }
    if (call.toolName !== ASK_DECISIONS_TOOL) {
      l.rpc.hostToolResult(call.id, [{ type: "text", text: `Kermanych has no host tool «${call.toolName}».` }], { isError: true });
      return;
    }
    const read = readDecisionQuestions(call.arguments);
    if ("error" in read) {
      l.rpc.hostToolResult(call.id, [{ type: "text", text: `The form was not shown to the operator: ${read.error} Fix the call and ask again.` }], { isError: true });
      return;
    }
    const q = { callId: call.id, toolCallId: call.toolCallId, questions: read.questions, started: l.toolStarted.has(call.toolCallId) };
    l.questionnaire = q;
    if (q.started) this.showQuestionnaire(id, q);
  }

  // The form enters the status reducer as an interactive UI request, so the session waits on the
  // operator (`waiting_input` + `pendingUiRequest`) the way every other surface already reads.
  // Shown, it is also kept on the row (storeQuestionnaire).
  private showQuestionnaire(id: string, q: NonNullable<Live["questionnaire"]>) {
    this.storeQuestionnaire(id, q);
    this.onRpcEvent(id, { type: "extension_ui_request", id: q.callId, method: QUESTIONNAIRE_METHOD, questions: q.questions, ...(q.draft ? { draft: q.draft } : {}) });
  }

  // ── «Крок для людини» (docs/specs/2026-12-07-human-step.md) ───────────────────────────────

  // A `hand_to_operator` call: its directory must lie in one of the session's roots (decision 5),
  // else the agent hears which ones it may use and the operator sees nothing.
  private onHumanStepCall(id: string, l: Live, call: Extract<RpcEvent, { type: "host_tool_call" }>) {
    const read = readHumanStep(call.arguments);
    const refuse = (reason: string) =>
      l.rpc.hostToolResult(call.id, [{ type: "text", text: `The step was not shown to the operator: ${reason} Fix the call and hand the step over again.` }], { isError: true });
    if ("error" in read) return refuse(read.error);
    const s = this.registry.getSession(id);
    const roots = s ? this.humanStepRoots(s) : [];
    const place = humanStepPlace(realPath(read.step.cwd), roots.map((r) => ({ path: realPath(r.path), place: r.place })));
    if (!place) {
      const allowed = roots.map((r) => `${r.path} (${r.place === "checkout" ? "main checkout" : "worktree"})`).join(", ");
      return refuse(`\`cwd\` ${read.step.cwd} is outside the session's directories; use one of ${allowed || "none: this session has no directory on this machine"}, or a folder inside one.`);
    }
    const step = { callId: call.id, toolCallId: call.toolCallId, step: { ...read.step, place }, started: l.toolStarted.has(call.toolCallId) };
    l.humanStep = step;
    if (step.started) this.showHumanStep(id, step);
  }

  // Where a step may run: the session's worktrees (its own, its repositories', the session folder
  // of a multi-repo session, and for a fork the agent's it forked from) and those projects' main
  // checkouts.
  private humanStepRoots(s: Session): { path: string; place: HumanStepPlace }[] {
    const { owner, repos } = this.linkedRepos(s);
    const projects = this.registry.listProjects();
    const checkouts = [s.projectId, owner.projectId, ...repos.map((r) => r.project.id)].map((pid) => projects.find((p) => p.id === pid)?.localRepoPath ?? "");
    const worktrees = [s.worktreePath, owner.worktreePath, sessionFolderOf(owner) ?? "", ...repos.map((r) => r.repo.worktreePath)];
    const roots = [...worktrees.map((path) => ({ path, place: "worktree" as const })), ...checkouts.map((path) => ({ path, place: "checkout" as const }))];
    return roots.filter((r, i) => r.path && roots.findIndex((x) => x.path === r.path) === i);
  }

  // The step as the card reads it: `terminalId` set once its command runs. Kept on the row until
  // then; a restart that cuts its running command is a cut turn.
  private showHumanStep(id: string, step: NonNullable<Live["humanStep"]>) {
    if (step.terminalId) this.forgetStoredCall(id, step.callId);
    else {
      const call: KeptCall = { kind: "human_step", callId: step.callId, toolCallId: step.toolCallId, step: step.step };
      this.registry.setPendingHostCall(id, JSON.stringify(call));
    }
    this.onRpcEvent(id, {
      type: "extension_ui_request",
      id: step.callId,
      method: HUMAN_STEP_METHOD,
      step: { ...step.step, ...(step.terminalId ? { terminalId: step.terminalId, ran: step.ran ?? step.step.command } : {}) },
    });
  }

  // «Запустити в терміналі»: the command as the operator left it, in its own pty (decision 2). The
  // card attaches to the pty through the `/terminal` socket once the step carries its id.
  private runHumanStep(id: string, l: Live, requestId: string, run: { command: string; cols?: number; rows?: number }) {
    const step = l.humanStep;
    if (!step || step.callId !== requestId || step.terminalId) throw humanStepClosed();
    const started = this.openStepTerminal(id, step.callId, step.step.cwd, run, (end) => this.endHumanStep(id, l, step.callId, end));
    step.terminalId = started.terminalId;
    step.ran = started.ran;
    this.showHumanStep(id, step);
    this.pushUpdate(id);
  }

  // The command as the operator left it, in its own pty (decision 2), for a step a child waits on
  // or one kept through a restart.
  private openStepTerminal(
    id: string,
    callId: string,
    cwd: string,
    run: { command: string; cols?: number; rows?: number },
    onEnd: (end: StepEnd) => void,
  ): { terminalId: string; ran: string } {
    const command = typeof run.command === "string" ? run.command.trim() : "";
    if (!command) throw new CodedError("human_step_empty", "Команда порожня: впишіть, що запустити.");
    const s = this.registry.getSession(id);
    if (!this.terminals || !s) throw new CodedError("human_step_failed", "no terminal on this machine", { reason: "no terminal on this machine" });
    try {
      const info = this.terminals.openStep({
        sessionId: id,
        projectId: s.projectId,
        stepOf: callId,
        cwd,
        command,
        ...(typeof run.cols === "number" ? { cols: run.cols } : {}),
        ...(typeof run.rows === "number" ? { rows: run.rows } : {}),
        onEnd,
      });
      return { terminalId: info.id, ran: command };
    } catch (err) {
      const reason = err instanceof TerminalRefusal ? err.message : (err as Error).message;
      throw new CodedError("human_step_failed", reason, { reason });
    }
  }

  // What the agent reads of a step's command that ended (decision 4).
  private stepResult(step: HumanStep, ran: string, end: StepEnd): { text: string; details: Record<string, unknown> } {
    const tail = humanStepTail(end.lines);
    return {
      text: humanStepResultText(step, ran, { exitCode: end.exitCode, ...(end.signal ? { signal: end.signal } : {}), tail }),
      details: { exitCode: humanStepExitCode(end), ...(end.signal ? { signal: end.signal } : {}), edited: ran !== step.command, cwd: step.cwd },
    };
  }

  // The command ended: its result goes to the agent at once (decision 4). Nothing when the step
  // was dropped meanwhile (the turn aborted, the child gone) — its pty was killed for that.
  private endHumanStep(id: string, l: Live, callId: string, end: StepEnd) {
    const step = l.humanStep;
    if (!step || step.callId !== callId) return;
    l.humanStep = undefined;
    const result = this.stepResult(step.step, step.ran ?? step.step.command, end);
    l.rpc.hostToolResult(callId, [{ type: "text", text: result.text }], { details: result.details });
    this.forgetStoredCall(id, callId);
  }

  // The step is over without a result: its pty, if the command runs, is hung up.
  private dropHumanStep(id: string, l: Live) {
    const step = l.humanStep;
    l.humanStep = undefined;
    if (!step) return;
    if (step.terminalId) this.terminals?.kill(step.terminalId);
    this.forgetStoredCall(id, step.callId);
  }

  async stopSession(id: string) {
    // The operator's stop ends a check of this session, or the check this reviewer runs.
    await this.cancelCheck(id, "stopped");
    // The operator's stop ends a «Посіпака» run; the result is written while the turn still runs.
    await this.endMinionRun(id);
    // …and a scheduled run in flight ends failed; the session is the operator's from here.
    this.endScheduleRun(id, { outcome: "failed", detail: "stopped by the operator", byOperator: true });
    // …and so does a pause on the plan's usage limit: nothing continues it any more.
    const paused = this.dropLimitPause(id);
    // …and a turn the app's restart cut, whose continue waits for a slot, is not continued either.
    const cut = this.registry.getSession(id)?.turnOpenAt !== undefined;
    // A session waiting for a slot has nothing running: stopping it takes it off the queue and
    // drops its pending message. A parked launch never got a child, so its row rests `stopped`,
    // like a paused session whose continue was waiting, and like a cut turn's.
    if (this.unpark(id)) {
      if (cut) this.closeTurn(id);
      const row = this.registry.getSession(id);
      if (paused || cut || (row?.status === "queued" && !this.map.has(id) && !this.native?.isRunning(id))) this.settleStopped(id);
      this.pushUpdate(id);
      this.drainSlots();
      return;
    }
    if (this.registry.getSession(id)?.native) {
      // Resolves once the harness exited; its exit already wrote `stopped`.
      await this.requireNative().stop(id);
      this.pushUpdate(id);
      return;
    }
    // A form or step kept through a restart is withdrawn: the session stops waiting on the operator.
    const kept = this.dropKept(id);
    const l = this.map.get(id);
    if (!l) {
      // A paused session woken by nothing since a restart has no child: the stop only settles it,
      // and so does one whose kept form had no child to stop.
      if (paused || kept) {
        this.settleStopped(id);
        this.pushUpdate(id);
      }
      return;
    }
    l.operatorStop = true;
    l.live.status = "stopped";
    this.stopPoll(l);
    await l.rpc.stop();
    l.state = { status: "stopped" };
    l.live.status = "stopped";
    this.registry.updateSession(id, { status: "stopped" });
    // Nor does it wait for a reply: what it asked went with the stop.
    this.clearReply(id);
    this.pushUpdate(id);
  }

  // The row and its Live (when there is one) rest `stopped`.
  private settleStopped(id: string): void {
    const l = this.map.get(id);
    if (l) {
      l.state = { status: "stopped" };
      l.live.status = "stopped";
    }
    this.registry.updateSession(id, { status: "stopped" });
    this.clearReply(id);
  }

  // Recover a wedged/stuck agent: kill the (possibly unresponsive) omp child and respawn it,
  // rehydrating the conversation from its saved session file. No prompt: a turn it cut rests the
  // session at `stopped`, where «Продовжити» goes on — a turn that hangs every time would hang
  // again if Kermanych continued it (docs/specs/2026-12-31-keep-interrupted-status-on-resume.md).
  async restartSession(id: string): Promise<{ ok: true }> {
    const s = this.registry.getSession(id);
    if (s?.native) {
      // A TUI respawn: an agent mid-turn keeps its slot across it, one at rest or stopped waits for one.
      const native = this.requireNative();
      await this.withSlot(s, () => native.restart(s), () => this.restartSession(id));
      return { ok: true };
    }
    // A restart is the operator stepping in: the old child's exit is not the run failing.
    this.attendMinionRun(id, "idle");
    // The turn it ends asks for no pull request any more, and is no PR turn.
    this.prAsked.delete(id);
    this.prTurns.delete(id);
    const l = this.map.get(id);
    if (l) {
      // A message omp has not taken yet is a turn too: it goes with the child.
      const cut = l.turnOpen === true || l.turnPending === true;
      this.stopPoll(l);
      await l.rpc.stop().catch(() => {});
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
      // Over what the child's exit wrote: the operator ended this turn, it did not die.
      if (cut) this.holdTurn(id, "restarted");
    }
    await this.resumeSession(id);
    return { ok: true };
  }
  async deleteSession(id: string) {
    // A check in flight ends with either side of it. Before the cascade: deleting the reviewer
    // first would put this session on review, and its card would stay there with the session gone.
    await this.cancelCheck(id, "stopped");
    // Cascade: discussion branches hang off this session — discard them first.
    for (const child of this.registry.listSessions().filter((x) => x.parentSessionId === id))
      await this.deleteSession(child.id);

    // Off the slot queue first, so nothing starts it while it is being torn down.
    this.unpark(id);
    this.undelivered.delete(id);
    this.startErrors.delete(id);
    this.dropKept(id);
    this.checks.delete(id);
    await this.endMinionRun(id);
    this.endScheduleRun(id, { outcome: "failed", detail: "deleted by the operator", byOperator: true });
    // Before the worktree goes: the preview runs in it. PREVIEW_DIR goes too (decision 3), and
    // the device's clone (mobile decision 4).
    await this.preview?.forget(id);
    const s = this.registry.getSession(id);
    if (s?.native) await this.native?.stop(id);
    const l = this.map.get(id);
    if (l) {
      l.live.status = "stopped";
      this.stopPoll(l);
      await l.rpc.stop();
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    // Its screenshots and evidence marks go with it (docs/specs/2026-12-18-agent-screenshots.md, decision 8).
    await removeShots(id).catch((err: unknown) => console.warn(`[supervisor] could not remove the screenshots of session ${id}: ${(err as Error).message}`));
    // The conversation file goes with the row: nothing reads it once the row is gone, and a big
    // run's file (with its subagents' beside it) is tens of megabytes. Not a native agent's: its
    // file is the harness's own transcript (claude's, codex's), which the operator can still
    // resume outside Kermanych. A native chat's has always gone with it.
    if (s?.ompSessionFile && !(s.native && s.kind === "agent")) await removeOmpSessionFiles(s.ompSessionFile);
    // A native session's MCP config holds its bearer, which dies with the session.
    if (s?.native) await removeMcpConfig(id);
    // A setup in flight stops before its tree goes, and its log goes with the row.
    await this.setup?.forget(id);
    // Only an agent has git to undo: any other kind owns no branch/worktree (its cwd is the parent's).
    if (s?.kind === "agent") {
      const g = this.registry.listProjects().find((x) => x.id === s.projectId);
      if (g?.localRepoPath) {
        if (s.worktree) {
          if (s.worktreePath) await this.worktree.removeWorktree(g.localRepoPath, s.worktreePath);
        } else if (s.baseBranch && (await this.worktree.currentBranch(g.localRepoPath)) === s.branch) {
          // Restore the project to its base branch (delete discards the session's in-progress work).
          await this.worktree
            .checkout(g.localRepoPath, s.baseBranch)
            .catch(() => this.worktree.checkout(g.localRepoPath, s.baseBranch!, { force: true }));
        }
        if (s.branch) await this.worktree.removeBranch(g.localRepoPath, s.branch);
      }
      // A cross-repo session's linked worktrees and branch go too (docs/specs/2026-12-02-cross-repo-cards.md).
      await this.removeLinkedGit(s.extraRepos ?? [], s.branch);
    }
    // The session's browser view and its bearer go with it (no-ops when it never had either).
    browserHost()?.close(id);
    this.browser?.revoke(id);
    this.registry.removeSession(id);
    this.holdReasons.delete(id);
    this.forgetMinionRun(id);
    this.synergyAsks.delete(id);
    this.events.next({ type: "session_removed", sessionId: id });
    this.untrackChild(id);
    this.drainSlots();
  }

  // Archive/unarchive is a pure hide flag: it never touches the worktree. Archiving an active
  // agent is refused (the UI also pre-checks and toasts). The process does go: an archived thread
  // leaves the board, and a managed session's Live — its whole rendered transcript and tool
  // output, kept in memory for the life of the api — would be held for a session nobody looks
  // at. Opening it again wakes it like any dormant session after a restart: the history is
  // re-read from omp's own file.
  async setArchived(id: string, archived: boolean): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (archived && ACTIVE_STATUSES.includes(this.merge(s).status)) {
      throw new Error("cannot archive an active agent");
    }
    // An archived session leaves the board: a pause on the plan's usage limit waits for the
    // operator from here instead of continuing out of sight.
    if (archived && s.limitPause && !s.limitPause.hold) this.holdLimitPause(id, s.limitPause);
    const l = archived ? this.map.get(id) : undefined;
    if (l) {
      // Off the map first, so nothing hands this child out while it stops; its exit reads as a
      // clean end because the row is not active (checked above).
      this.map.delete(id);
      this.stopPoll(l);
      await l.rpc.stop().catch(() => {});
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    if (archived && s.native) await this.native?.stop(id, { keepStatus: true });
    // An archived session leaves the board, and its preview with it (decision 7): the device
    // shuts down and keeps its clone (mobile decision 11).
    if (archived) await this.preview?.stop(id);
    // …and its session-browser view, keeping the last address so a restored session can open it
    // again (docs/specs/2026-12-17-performance-16gb.md, decision 14).
    if (archived) browserHost()?.closeView(id);
    this.registry.updateSession(id, { archived });
    this.pushUpdate(id);
  }

  // A chat's display name is operator-editable. Renaming is a pure label change on the
  // registry row — it never touches the omp session, worktree or transcript — so it is
  // allowed in any state. An empty name is refused: a row must keep a handle in the list.
  renameSession(id: string, name: string): Session {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const trimmed = name.trim();
    if (!trimmed) throw new Error("name is empty");
    const saved = this.registry.updateSession(id, { name: trimmed });
    this.pushUpdate(id);
    return this.merge(saved);
  }

  // The base a session's branch is measured against, and the commit its changes count from
  // (docs/specs/2026-10-14-create-pr-base-sync.md, decision 5). `target` is the base its PR
  // targets — only a row from before `baseBranch` was recorded falls back to whatever the project
  // repo is on. `from` is the newer fork point over `<base>` and `origin/<base>`, so a branch that
  // merged origin's newer base does not list the teammates' files as its own.
  private async branchBase(s: Session, g: Project): Promise<{ dir: string; target: string; from: string }> {
    const dir = s.worktreePath || g.localRepoPath;
    const target = s.baseBranch || (s.worktree ? await this.worktree.currentBranch(g.localRepoPath) : "");
    return { dir, target, from: (await this.worktree.forkPoint(dir, target)) || target };
  }

  // branchBase for each linked repository of a cross-repo session whose worktree is on disk
  // (docs/specs/2026-12-02-cross-repo-cards.md, decision 9): its own base, else the branch its
  // checkout is on.
  private async linkedBases(s: Session): Promise<{ repo: SessionRepo; project: Project; dir: string; target: string; from: string }[]> {
    const out: { repo: SessionRepo; project: Project; dir: string; target: string; from: string }[] = [];
    for (const { repo, project } of this.linkedRepos(s).repos) {
      if (!repo.worktreePath) continue;
      const dir = repo.worktreePath;
      const target = repo.baseBranch || (await this.worktree.currentBranch(project.localRepoPath));
      out.push({ repo, project, dir, target, from: (await this.worktree.forkPoint(dir, target)) || target });
    }
    return out;
  }

  // The worktree of one repository of a session: its own (`repo` absent) or a linked one's
  // (decision 9), with the same base and fork point «Зміни» lists it from.
  private async repoBase(s: Session, g: Project, repo: string | undefined): Promise<{ dir: string; from: string }> {
    if (!repo || repo === s.projectId) return this.branchBase(s, g);
    const r = (await this.linkedBases(s)).find((x) => x.repo.projectId === repo);
    if (!r) throw new Error("the session has no worktree in that repository");
    return r;
  }

  // The PR agent's size rule (core prSizeBlock), "\n\n"-prefixed, or "" when the branch is small,
  // has no base to measure from, or cannot be listed — the warning is advice, never a gate.
  private async prSizeRule(s: Session, g: Project): Promise<string> {
    if (s.worktree && !s.worktreePath) return "";
    try {
      const { dir, from } = await this.branchBase(s, g);
      if (!from) return "";
      const rule = prSizeBlock(await this.worktree.changedFiles(dir, from));
      return rule ? `\n\n${rule}` : "";
    } catch (err) {
      console.warn(`[supervisor] could not measure the pull request of ${s.id}: ${(err as Error).message}`);
      return "";
    }
  }

  // A session left at `conflict` whose tree is no longer mid-merge — resolved in an editor, with
  // no agent turn to notice — goes back to its rest state: on review when its branch has a PR.
  private clearConflict(s: Session): void {
    if (this.merge(s).status !== "conflict") return;
    if (s.native) return this.native?.resettle(s.id);
    const settled: Session["status"] = s.prOpened ? "in_review" : "done";
    const l = this.map.get(s.id);
    if (l) {
      l.state = { status: settled };
      l.live.status = settled;
    }
    this.registry.updateSession(s.id, { status: settled });
    this.pushUpdate(s.id);
  }

  // Preview of what "finish" will do: the base the branch will be PR'd against, how many
  // commits the branch carries and how many of origin's base it still lacks, whether the
  // worktree has uncommitted work that would be auto-committed before it is retired, and the
  // documentation gate over the same file list.
  // A multi-repo session's other repositories come in `repos`, each with the same figures
  // (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7), and the gate covers every repository.
  async finishInfo(id: string): Promise<{ branch: string; target: string; ahead: number; behind: number; dirty: boolean; conflicts: string[]; files: ChangedFile[]; docsGate: DocsGate; reviewCheck: "run" | "reused" | "none"; repos?: RepoChanges[] }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.worktree && !s.worktreePath) throw new Error("session has no worktree — reopen it to continue");
    // The branch the session forked from is the base its PR targets; counts and diffs start at
    // the newer fork point over it and origin's copy (branchBase).
    const { dir, target, from } = await this.branchBase(s, g);
    const ahead = target ? await this.worktree.aheadCount(g.localRepoPath, target, s.branch) : 0;
    const behind = target ? await this.worktree.behindCount(dir, target) : 0;
    const dirty = await this.worktree.hasUncommitted(dir);
    const conflicts = await this.worktree.unmergedFiles(dir);
    const files = await this.worktree.changedFiles(dir, from);
    const gates = [{ project: g, dir, gate: await this.evaluateDocsGate(g, dir, files) }];
    const repos: RepoChanges[] = [];
    const linked = await this.linkedBases(s);
    for (const r of linked) {
      const changed = await this.worktree.changedFiles(r.dir, r.from);
      gates.push({ project: r.project, dir: r.dir, gate: await this.evaluateDocsGate(r.project, r.dir, changed) });
      repos.push({
        projectId: r.project.id,
        name: r.project.name,
        path: r.dir,
        branch: s.branch,
        target: r.target,
        ahead: r.target ? await this.worktree.aheadCount(r.project.localRepoPath, r.target, s.branch) : 0,
        behind: r.target ? await this.worktree.behindCount(r.dir, r.target) : 0,
        dirty: await this.worktree.hasUncommitted(r.dir),
        conflicts: await this.worktree.unmergedFiles(r.dir),
        files: changed,
      });
    }
    if (!conflicts.length && repos.every((r) => !r.conflicts.length)) this.clearConflict(s);
    const docsGate = repos.length ? this.joinGates(gates) : gates[0]!.gate;
    // What «Створити ПР» would do first, by the rule it follows itself (checkDue): run «Ревізор»,
    // carry the check that already read these changes, or neither. The sheet says which.
    const changed = [files, ...repos.map((r) => r.files)].flat().map((f) => f.path);
    const due = await this.checkDue(s, g, { own: { dir, target, from }, linked, files: changed }).catch((): CheckDue => ({}));
    const reviewCheck = due.input ? "run" : due.reused ? "reused" : "none";
    return { branch: s.branch, target, ahead, behind, dirty, conflicts, files, docsGate, reviewCheck, ...(repos.length ? { repos } : {}) };
  }

  // Queue this session's «Документація» / «Сесія» reports for its cloud card
  // (docs/specs/2026-10-12-docs-tab-survives-restart.md, decisions 7–8). Only a task-born
  // agent has a card to write to. `entries` is the FULL transcript, or absent when none is at
  // hand — the write then leaves the card's reads and skills as they are. The doc changes come
  // from the same listing finishInfo shows, at the same fork point; with no tree to list (a
  // retired worktree, or an in-place session whose checkout has moved off its branch) the write
  // leaves the card's list alone instead of diffing the wrong tree. Never throws: it runs on
  // the event path and inside «Завершити», neither of which a report may break.
  private async queueTaskReport(id: string, entries?: readonly TranscriptEntry[]): Promise<void> {
    try {
      const row = this.registry.getSession(id);
      if (!row?.taskId || row.kind !== "agent") return;
      const repo = this.registry.listProjects().find((p) => p.id === row.projectId)?.localRepoPath;
      let changedFiles: ChangedFile[] | undefined;
      if (repo) {
        const dir = row.worktree
          ? row.worktreePath
          : (await this.worktree.currentBranch(repo)) === row.branch
            ? repo
            : "";
        if (dir) {
          const target = row.baseBranch || (row.worktree ? await this.worktree.currentBranch(repo) : "");
          changedFiles = await this.worktree.changedFiles(dir, target).catch((err: unknown) => {
            console.warn(`[supervisor] no doc changes in the report of ${id}: ${(err as Error).message}`);
            return undefined;
          });
        }
      }
      // A multi-repo session reports every repository's documents, each path under its
      // repository's folder — the path «Файли» and the agent use (decision 7).
      if (changedFiles && row.extraRepos?.length && row.worktreePath) {
        const parts = [{ dir: row.worktreePath, files: changedFiles }];
        for (const r of await this.linkedBases(row)) parts.push({ dir: r.dir, files: await this.worktree.changedFiles(r.dir, r.from).catch(() => []) });
        changedFiles = parts.flatMap((p) => p.files.map((f) => ({ ...f, path: `${basename(p.dir)}/${f.path}` })));
      }
      // The facts are read again after the diff: two writes queued close together (a turn's end,
      // then the minion result it produced) can finish their diffs in either order, and the one
      // that enqueues last must carry the session as it is now — not as it was when it started.
      const now = this.registry.getSession(id) ?? row;
      const write = taskReportsWrite({ session: this.merge(now), at: new Date().toISOString(), entries, changedFiles });
      this.registry.enqueueTaskReport(row.taskId, write);
    } catch (err) {
      console.warn(`[supervisor] could not queue the card report of ${id}: ${(err as Error).message}`);
    }
  }

  // «Обовʼязкова документація» (docs/specs/2026-09-28-mandatory-documentation-design.md §3.5):
  // whether this session's branch carries the documentation its project requires. Same
  // directory and fork point as finishInfo, so the sheet's file list and its gate agree.
  // With the project's documentation switch off nothing is read and the gate is `enabled: false`.
  // A multi-repo session is gated per repository, by that repository's own project (decision 7).
  async docsGate(id: string): Promise<DocsGate> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const others = this.linkedRepos(s).repos;
    if (!this.project(s.projectId).docsRequired && !others.some((r) => r.project.docsRequired)) return { enabled: false, failures: [] };
    const g = this.boundProject(s.projectId);
    if (s.worktree && !s.worktreePath) throw new Error("session has no worktree — reopen it to continue");
    const { dir, from } = await this.branchBase(s, g);
    const gates = [{ project: g, dir, gate: await this.evaluateDocsGate(g, dir, g.docsRequired ? await this.worktree.changedFiles(dir, from) : []) }];
    if (!others.length) return gates[0]!.gate;
    for (const r of await this.linkedBases(s))
      gates.push({ project: r.project, dir: r.dir, gate: await this.evaluateDocsGate(r.project, r.dir, r.project.docsRequired ? await this.worktree.changedFiles(r.dir, r.from) : []) });
    return this.joinGates(gates);
  }

  // The pure gate (core docsGateFailures) over an already-listed change set. Only the changed
  // task documents are read — for their `## Documentation impact` declaration; a deleted or
  // unreadable one reads as empty, so it can never declare `None`.
  private async evaluateDocsGate(project: Project, dir: string, files: readonly ChangedFile[]): Promise<DocsGate> {
    if (!project.docsRequired) return { enabled: false, failures: [] };
    const policy = docsPolicy(project.docsPolicy);
    const paths = files.map((f) => f.path);
    const specBodies = await Promise.all(
      paths
        .filter((p) => docsLayoutKind(p) === "spec" && isMarkupPath(p))
        .map((p) => this.worktree.readFileContent(dir, p).then((f) => f.content, () => "")),
    );
    return { enabled: true, failures: docsGateFailures({ policy, paths, specBodies }) };
  }

  // A multi-repo session's gate: each repository's own, joined. `repos` names the repositories
  // that fail, under their folders in the session folder; `failures` is the union of theirs.
  private joinGates(gates: readonly { project: Project; dir: string; gate: DocsGate }[]): DocsGate {
    const repos: DocsGateRepo[] = gates
      .filter((x) => x.gate.failures.length)
      .map((x) => ({ projectId: x.project.id, name: x.project.name, folder: basename(x.dir), failures: x.gate.failures }));
    const failing = new Set(repos.flatMap((r) => r.failures));
    return { enabled: gates.some((x) => x.gate.enabled), failures: DOCS_GATE_FAILURES.filter((f) => failing.has(f)), ...(repos.length ? { repos } : {}) };
  }

  // PR, commit-to-PR and finish refuse while the gate fails — right after each action's own
  // kind checks, before any side effect. The message prefix is the contract the ui matches; a
  // multi-repo session's names each failing repository.
  private async assertDocsGate(id: string): Promise<void> {
    const { failures, repos } = await this.docsGate(id);
    if (!failures.length) return;
    const missing = repos ? repos.map((r) => `${r.name}: ${r.failures.join(", ")}`).join("; ") : failures.join(", ");
    throw new Error(`documentation required: ${missing} — use «Доповнити документацію»`);
  }

  // «Доповнити документацію»: one Kermanych prompt asking the session's own agent for exactly
  // the missing documents, with the resolved skill bodies for them (docsFailureSkills:
  // task-spec, task-plan, frontend-handoff, api-request) inlined, so a project or repository
  // override wins. sendAsKermanych revives a dormant
  // session. `sent: false` means nothing was missing and no prompt went out.
  async completeDocs(id: string): Promise<{ sent: boolean; failures: DocsGateFailure[] }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent") throw new Error(`only agent sessions can complete documentation (this is a ${s.kind})`);
    const { failures, repos } = await this.docsGate(id);
    if (!failures.length) return { sent: false, failures: [] };
    const names = docsFailureSkills(failures);
    let block = "";
    if (names.length) {
      // Degrades like agentPrompt: the failing items alone are still a complete ask.
      try {
        block = (await this.skills.assignedForNames(this.aiScope(s), names, s.worktreePath || this.project(s.projectId).localRepoPath)).block;
      } catch (err) {
        console.warn(`[supervisor] no documentation skills for ${id}: ${(err as Error).message}`);
      }
    }
    await this.sendAsKermanych(id, docsCompletionPrompt(failures, repos) + block, "prompt");
    return { sent: true, failures };
  }

  // «Доручити агенту» (docs/specs/2026-11-03-session-browser-preview.md, decision 4): the same
  // path as writeDoc, for `.kermanych/preview.json`, with the `preview-config` skill inlined and
  // the file's current validation error, if any, in the prompt.
  async configurePreview(id: string): Promise<{ sent: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent") throw new Error(`only agent sessions can configure the live preview (this is a ${s.kind})`);
    const config = this.preview?.info(id).config;
    let block = "";
    try {
      block = (await this.skills.assignedForNames(this.aiScope(s), [PREVIEW_CONFIG_SKILL], s.worktreePath || this.project(s.projectId).localRepoPath)).block;
    } catch (err) {
      console.warn(`[supervisor] no preview-config skill for ${id}: ${(err as Error).message}`);
    }
    // The file is the previewed repository's: a multi-repo session's prompt names it.
    const app = previewProject(this.registry, s) ?? this.project(s.projectId);
    const repo = this.repoEntry(s, app.id);
    const prompt = previewConfigPrompt(config?.kind === "invalid" ? config.error : undefined, platformHasDevice(app.platform));
    await this.sendAsKermanych(id, (repo ? `${repoScopeNote(repo)}\n\n` : "") + prompt + block, "prompt");
    return { sent: true };
  }

  // «Репозиторій» of the preview row (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7): the
  // repository of a multi-repo session its preview — and its browser, device and tester — runs
  // from (core previewProjectId). The running preview stops first: a session has one at a time.
  // The first repository that has a preview is the default and carries no mark.
  async setPreviewRepo(id: string, projectId: string): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const repos = s.extraRepos ?? [];
    if (s.kind !== "agent" || !repos.length) throw new Error("only a session of several repositories picks the repository of its preview");
    if (projectId !== s.projectId && !repos.some((r) => r.projectId === projectId)) throw new Error("the session has no worktree in that repository");
    const platform = this.project(projectId).platform;
    if (!platformHasPreview(platform)) throw new Error(`a ${platform} project has no live preview`);
    await this.preview?.stop(id);
    const saved = this.registry.updateSession(id, {
      extraRepos: repos.map(({ preview: _was, ...r }) => (r.projectId === projectId ? { ...r, preview: true } : r)),
    });
    this.pushUpdate(id);
    return this.merge(saved);
  }

  // «Додати репозиторій» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 8): one more project
  // of the workspace joins a running session, between its agent's turns. The new worktree gets
  // the session's branch off that repository's own base, its `carryFiles` and its setup. A
  // multi-repo session takes it into its session folder; a single-repository one becomes a
  // multi-repo one — its worktree moves into a session folder (`git worktree move`), and its
  // agent starts again there on a fork of the same conversation, the preview stopped first. The
  // agent is then told the repositories as they are now (repoAddedNotice), and the card names the
  // new set, so a relaunch takes the same repositories. Refused with a reason: a native session,
  // one without a worktree of its own, a turn or a setup in flight, a project of another
  // workspace or not bound here, a repository that already has the branch.
  async addSessionRepo(id: string, projectId: string): Promise<Session> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    if (row.kind !== "agent" || row.synergy || row.worktreeConfig || row.findingsTriage) throw new Error("only a task's agent session takes another repository");
    if (row.native) throw new CodedError("repo_add_native", "Нативна сесія працює в одному репозиторії: кілька репозиторіїв потребують режиму «Керманич».");
    if (!row.worktree || !row.worktreePath) throw new CodedError("repo_add_no_worktree", "Додати репозиторій можна лише до сесії, яка працює у власному worktree.");
    if (this.turnRunning(row) || this.waiting.has(id) || this.resuming.has(id) || this.setup?.running(id) || activeTesterOf(this.registry.listActiveSessions(), id))
      throw new CodedError("repo_add_busy", "Агент зараз працює — додайте репозиторій, коли хід завершиться.");
    const g = this.boundProject(row.projectId);
    const added = this.project(projectId);
    const others = row.extraRepos ?? [];
    if (projectId === row.projectId || others.some((r) => r.projectId === projectId))
      throw new CodedError("repo_already_added", `Репозиторій «${added.name}» уже є в цій задачі.`, { project: added.name });
    if (!g.workspaceId || added.workspaceId !== g.workspaceId)
      throw new CodedError("repo_other_workspace", `Проєкт «${added.name}» не належить воркспейсу цієї задачі — приберіть його з поля «Репозиторії».`, { project: added.name });
    if (!added.localRepoPath)
      throw new CodedError("repo_not_bound", `Репозиторій «${added.name}» не прив'язано на цій машині — прив'яжіть його теку або приберіть його із задачі.`, { project: added.name });
    if ((await this.worktree.listBranches(added.localRepoPath)).includes(row.branch))
      throw new CodedError("repo_branch_taken", `У репозиторії «${added.name}» вже є гілка ${row.branch} — видаліть її або додайте репозиторій до іншої задачі.`, { project: added.name, branch: row.branch });

    // Where the trees go: a multi-repo session's folder is the one it has; a single-repository
    // session gets one now, laid out as a launch of the two repositories would have it.
    const move = others.length ? undefined : sessionLayout([g, added], row.branch);
    if (move && (await readdir(move.folder).catch(() => [])).length)
      throw new CodedError("session_folder_taken", `Тека сесії ${move.folder} уже зайнята — приберіть її або змініть назву гілки.`, { path: move.folder });
    const taken = [row.worktreePath, ...others.map((r) => r.worktreePath)].filter(Boolean).map((p) => basename(p));
    const dir = move?.dirs[1] ?? join(sessionFolderOf(row)!, repoFolderNames([added.localRepoPath], taken)[0]!);
    const baseBranch = added.defaultBranch || (await this.worktree.currentBranch(added.localRepoPath)) || undefined;
    const from = baseBranch ? await this.worktree.forkStart(added.localRepoPath, baseBranch) : undefined;

    // The new worktree first: until it stands, nothing of the session has changed.
    await this.worktree.addWorktree(added.localRepoPath, dir, row.branch, from?.ref);
    const old = row.ompSessionFile;
    let moved = false;
    try {
      await copyCarryFiles(added.localRepoPath, dir, added.carryFiles ?? [".env"]);
      // The agent rests: its child goes, and the next start reads the repositories anew — the
      // roots it may work in, their rules and skills, the system prompt.
      await this.dropChild(id);
      if (move) {
        await this.preview?.stop(id);
        await this.worktree.moveWorktree(g.localRepoPath, row.worktreePath, move.dirs[0]!);
        moved = true;
      }
      this.registry.updateSession(id, {
        ...(move ? { worktreePath: move.dirs[0]! } : {}),
        extraRepos: [...others, { projectId, worktreePath: dir, ...(baseBranch ? { baseBranch } : {}) }],
      });
      // Its directory changed under it: the conversation continues as a fork of the saved one in
      // the session folder (like a chat promoted to an agent).
      if (move && old) await this.resumeSession(id, true);
    } catch (err) {
      // Back as it was: the worktree in its repository, the row of one repository, the new
      // worktree and its branch gone. The saved conversation was never touched, and a start
      // that failed has already taken its child down (doResume).
      if (moved)
        moved = await this.worktree.moveWorktree(g.localRepoPath, move!.dirs[0]!, row.worktreePath).then(
          () => false,
          (e: unknown) => (console.warn(`[supervisor] could not move the worktree of ${id} back: ${(e as Error).message}`), true),
        );
      this.registry.updateSession(id, { worktreePath: moved ? move!.dirs[0]! : row.worktreePath, extraRepos: others, status: row.status });
      if (!row.restartHold) this.releaseHold(id);
      await this.removeLinkedGit([{ projectId, worktreePath: dir }], row.branch);
      this.pushUpdate(id);
      throw err;
    }
    const saved = this.registry.getSession(id)!;
    if (old && saved.ompSessionFile !== old) await removeOmpSessionFiles(old);
    // The card names the new set, so a relaunch takes the same repositories.
    if (row.taskId)
      await patchTask(this.auth.cloudClient(), row.taskId, { linkedProjectIds: saved.extraRepos!.map((r) => r.projectId) }).catch((err: unknown) =>
        console.warn(`[supervisor] could not add the repository to card ${row.taskId}: ${(err as Error).message}`),
      );
    await this.setup?.start(id, projectId);
    this.pushUpdate(id);
    const ref = from?.stale ? from.ref.replace(/^refs\/remotes\//, "") : "";
    const stale: Notice | undefined =
      ref && baseBranch
        ? { text: `${added.name}: не вдалося оновити origin/${baseBranch} — гілку створено від ${ref} станом на останній вдалий fetch, тож база може бути не найсвіжішою.`, code: "base_fetch_failed_repo", params: { repo: added.name, base: baseBranch, ref } }
        : undefined;
    const { branch, folder, entries } = this.crossRepoEntries(saved);
    await this.sendAsKermanych(id, repoAddedNotice(branch, folder, entries, added.name, !!move), "prompt", stale ? { notice: stale } : {});
    return this.merge(this.registry.getSession(id) ?? saved);
  }

  // A resting session's child goes, so that its next start is a fresh spawn: another directory,
  // other roots, another system prompt. The row keeps its status (`stopped` here only tells the
  // exit handler the stop is ours), and the log is rebuilt from omp's history on the wake.
  private async dropChild(id: string): Promise<void> {
    const l = this.map.get(id);
    if (!l) return;
    l.live.status = "stopped";
    this.stopPoll(l);
    await l.rpc.stop().catch(() => {});
    this.map.delete(id);
    this.toolDetails.dropSession(id);
    this.skillLabels.delete(id);
  }

  // GET /sessions/:id/worktree-setup (docs/specs/2026-12-02-worktree-setup.md, decision 13).
  async worktreeSetupInfo(id: string): Promise<WorktreeSetupInfo> {
    if (!this.setup) throw new Error("worktree setup is not available");
    return this.setup.info(id);
  }

  // GET /sessions/:id/worktree-setup/logs?since= (decision 4).
  async worktreeSetupLogs(id: string, since: number): Promise<WorktreeSetupLogs> {
    if (!this.setup) throw new Error("worktree setup is not available");
    if (!this.registry.getSession(id)) throw new Error("session not found");
    return this.setup.logLines(id, since);
  }

  // «Запустити ще раз» / «Запустити» (decision 5): only while the agent is not in a turn — a run
  // rewrites `node_modules` under the turn's commands. A message sent meanwhile waits for it.
  async rerunWorktreeSetup(id: string): Promise<{ ok: true }> {
    if (!this.setup) throw new Error("worktree setup is not available");
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent" || !s.worktree || !s.worktreePath) throw new Error("only an agent session with a worktree has a worktree setup");
    const status = this.merge(s).status;
    if (status === "thinking" || status === "tool")
      throw new CodedError("worktree_setup_turn_running", "Агент зараз працює — запустіть підготовку worktree, коли хід завершиться.");
    await this.setup.start(id);
    this.pushUpdate(id);
    return { ok: true };
  }

  // «Налаштувати» (decision 12): like «Доручити агенту», for `.kermanych/worktree.json`, with the
  // `worktree-config` skill inlined and the file's current validation error, if any.
  async configureWorktreeSetup(id: string): Promise<{ sent: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent" || !s.worktreePath) throw new Error("only an agent session with a worktree has a worktree setup");
    const { status } = await readWorktreeConfig(s.worktreePath);
    let block = "";
    try {
      block = (await this.skills.assignedForNames(this.aiScope(s), [WORKTREE_CONFIG_SKILL], s.worktreePath)).block;
    } catch (err) {
      console.warn(`[supervisor] no worktree-config skill for ${id}: ${(err as Error).message}`);
    }
    // The file read above is the first repository's: a multi-repo session's prompt names it.
    const repo = this.repoEntry(s, s.projectId);
    await this.sendAsKermanych(id, (repo ? `${repoScopeNote(repo)}\n\n` : "") + worktreeConfigPrompt(status.kind === "invalid" ? status.error : undefined) + block, "prompt");
    return { sent: true };
  }

  // Decision 6: a failed run's notice in the session's open log, once. A native transcript is the
  // harness's own and takes none — the stage says it there.
  private async showSetupFailure(id: string): Promise<void> {
    if (!this.setup || !this.map.has(id)) return;
    const before = this.registry.getSession(id);
    if (!before || before.native || before.worktreeSetup?.state !== "failed" || before.worktreeSetup.noticeShown) return;
    const tail = await this.setup.tail(id, SETUP_TAIL_FOR_NOTICE);
    // Read again after the await: a rerun may have started meanwhile.
    const run = this.registry.getSession(id)?.worktreeSetup;
    if (run?.state !== "failed" || run.noticeShown || !this.map.has(id)) return;
    this.registry.setWorktreeSetup(id, { ...run, noticeShown: true });
    const reason = setupFailureReason(run);
    const text = tail.length ? `Підготовка worktree впала: ${reason}\n${tail.join("\n")}` : `Підготовка worktree впала: ${reason}`;
    this.appendEntry(id, this.noticeEntry({ text, code: "worktree_setup_failed", params: { reason, tail: tail.join("\n") } }, "warn"));
  }

  // Decision 6: the paragraph the model's next prompt opens with, once per failed run; "" when
  // there is nothing to tell. Shows the notice first when the log has not had it.
  private async setupFailureParagraph(id: string): Promise<string> {
    if (!this.setup) return "";
    const before = this.registry.getSession(id)?.worktreeSetup;
    if (before?.state !== "failed" || before.modelTold) return "";
    await this.showSetupFailure(id);
    const tail = await this.setup.tail(id, SETUP_TAIL_FOR_MODEL);
    // Read again after the awaits: the notice marked the row, and a rerun may have started.
    const run = this.registry.getSession(id)?.worktreeSetup;
    if (run?.state !== "failed" || run.modelTold) return "";
    this.registry.setWorktreeSetup(id, { ...run, modelTold: true });
    return setupFailurePrompt(run, tail);
  }

  // «Написати запит на API» / «Написати хендоф» (Документація tab): one Kermanych prompt for
  // that one document, mid-task, with its resolved skill inlined like completeDocs. Not gated
  // on the project's rules — the operator asked for it by name. A multi-repo session writes it in
  // the repository whose side of the contract it describes (core docsWriteRepo), named in the prompt.
  async writeDoc(id: string, kind: DocsWriteKind): Promise<{ sent: true }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent") throw new Error(`only agent sessions can write documentation (this is a ${s.kind})`);
    let block = "";
    try {
      block = (await this.skills.assignedForNames(this.aiScope(s), docsFailureSkills([DOCS_WRITE_FAILURE[kind]]), s.worktreePath || this.project(s.projectId).localRepoPath)).block;
    } catch (err) {
      console.warn(`[supervisor] no documentation skill for ${id}: ${(err as Error).message}`);
    }
    const repo = docsWriteRepo(kind, this.crossRepoEntries(s).entries);
    await this.sendAsKermanych(id, (repo ? `${repoScopeNote(repo)}\n\n` : "") + docsWritePrompt(kind) + block, "prompt");
    return { sent: true };
  }

  // «Знахідки» (docs/specs/2026-10-13-agent-findings.md): the session's findings, and the
  // operator's decision on one. The card or Jira issue itself is created by the UI under the
  // operator's own credentials; this only records where the finding went.
  listFindings(id: string): AgentFinding[] {
    if (!this.registry.getSession(id)) throw new Error("session not found");
    return this.registry.listFindings(id);
  }

  resolveFinding(id: string, findingId: string, next: { status: "filed"; target: FindingTarget } | { status: "dismissed" }): AgentFinding {
    if (!this.registry.getSession(id)) throw new Error("session not found");
    const f = this.registry.resolveFinding(id, findingId, next);
    this.pushUpdate(id);
    return f;
  }

  reopenFinding(id: string, findingId: string): AgentFinding {
    if (!this.registry.getSession(id)) throw new Error("session not found");
    const f = this.registry.reopenFinding(id, findingId);
    this.pushUpdate(id);
    return f;
  }

  // The session's card is done: the findings filed as it are resolved
  // (docs/specs/2026-12-31-findings-resolve-on-merge.md). No open count moves, so the lists are told.
  private resolveCardFindings(id: string, by: { prs: readonly string[] } | { notNeeded: string }): void {
    const taskId = this.registry.getSession(id)?.taskId;
    if (taskId && this.registry.resolveFindingsOfTask(taskId, by).length) this.events.next({ type: "findings_changed" });
  }

  // «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md, decision 6): a minion run of a
  // card filed from a finding this machine holds — what the base branch did to the evidence's
  // files since the report. Stored on the finding for the operator, and returned as the run's line
  // after the kind line; empty when the finding is elsewhere or its evidence names no file.
  private async minionBaseCheck(session: Session, cwd: string): Promise<string> {
    const finding = session.taskId ? this.registry.findingForTask(session.taskId) : undefined;
    if (!finding) return "";
    const check = await findingBaseCheck(cwd, finding);
    if (!check) return "";
    this.registry.setFindingBaseCheck(finding.id, check);
    return `\n\n${minionBaseCheckLine(check, finding.createdAt)}`;
  }

  // A «Файли» path of a multi-repo session is relative to its session folder
  // (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7): its first segment is a repository's
  // folder. The repository and the path inside it; undefined when the path names no repository.
  // A finished session's worktrees are gone, and its card still lists its documents by those
  // folders: they are told from the layout a launch of the same repositories gives (sessionLayout).
  private folderPath(s: Session, path: string): { repo: string; path: string } | undefined {
    const [head, ...rest] = path.trim().split("/");
    const repos = [{ project: this.boundProject(s.projectId), dir: s.worktreePath }, ...this.linkedRepos(s).repos.map((r) => ({ project: r.project, dir: r.repo.worktreePath }))];
    const dirs = repos.every((r) => r.dir) ? repos.map((r) => r.dir) : sessionLayout(repos.map((r) => r.project), s.branch).dirs;
    const hit = repos[dirs.findIndex((dir) => basename(dir) === head)];
    return hit && { repo: hit.project.id, path: rest.join("/") };
  }

  // Where the paths of a session's files start. `repo` names one repository's worktree: the
  // session's own project id or another repository's. Without it: the session folder of a
  // multi-repo session, else the worktree, else the project checkout of an in-place session.
  private sessionDir(s: Session, g: Project, repo?: string): string {
    if (s.worktree && !s.worktreePath) throw new Error("session has no worktree — reopen it to continue");
    if (repo && repo !== s.projectId) {
      const linked = this.linkedRepos(s).repos.find((r) => r.repo.projectId === repo)?.repo.worktreePath;
      if (!linked) throw new Error("the session has no worktree in that repository");
      return linked;
    }
    return (repo ? undefined : sessionFolderOf(s)) ?? (s.worktreePath || g.localRepoPath);
  }

  // The Зміни tab opens one of the files `finishInfo` listed. Same worktree and same fork
  // point, so the summary and the diff can never disagree about what the session changed.
  // `repo`: the repository's project id. Without it the path is a «Файли» one: relative to the
  // worktree, or for a multi-repo session to its session folder.
  async fileDiff(id: string, path: string, repo?: string): Promise<SplitDiff> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.worktree && !s.worktreePath) throw new Error("session has no worktree — reopen it to continue");
    const at = !repo && sessionFolderOf(s) ? this.folderPath(s, path) : undefined;
    if (!repo && sessionFolderOf(s) && !at) throw new Error("the path names no repository of the session");
    const { dir, from } = await this.repoBase(s, g, at?.repo ?? repo);
    return this.worktree.fileDiff(dir, from, at?.path ?? path);
  }

  // The Файли tab's reads: the path guard lives in the worktree service.
  async sessionTree(id: string, path: string): Promise<TreeEntry[]> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.worktree.listTree(this.sessionDir(s, this.boundProject(s.projectId)), path);
  }

  // `repo`: one repository's file by its path in that repository («Зміни», «Документація»).
  async sessionFile(id: string, path: string, repo?: string): Promise<FileContent> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.worktree.readFileContent(this.sessionDir(s, this.boundProject(s.projectId), repo), path);
  }

  // «Задача →» (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13): a document of the session
  // as its card will carry it, the repository it is in and the commit it is at. Read from the
  // worktree while there is one — an uncommitted document can be handed over too, without a
  // commit — and from the session's branch once «Завершити» retired the worktree. `repo`: the
  // repository's project id, for a multi-repo session; without it such a session's path starts
  // with the repository's folder, as its card lists it. The text leaves this machine (a card, a
  // delegated task's branch), so a symlink to something else is refused in the worktree; git
  // itself gives a link's own text, not its target's
  // (docs/specs/2026-12-31-session-doc-symlink-escape.md).
  async sessionDoc(id: string, path: string, repo?: string): Promise<SessionDoc> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    const at = !repo && s.extraRepos?.length ? this.folderPath(s, path) : undefined;
    if (!repo && s.extraRepos?.length && !at) throw new Error("the path names no repository of the session");
    const projectId = at?.repo ?? repo ?? s.projectId;
    const rel = (at?.path ?? path).trim();
    if (!s.worktree || s.worktreePath) {
      const dir = this.sessionDir(s, g, s.extraRepos?.length ? projectId : repo);
      await this.refuseNonDoc(dir, rel);
      const file = await this.worktree.readFileContent(dir, rel);
      const sha = await this.worktree.fileCommit(dir, file.path);
      return { ...file, projectId, ...(sha ? { sha } : {}) };
    }
    const project = projectId === s.projectId ? g : this.linkedRepos(s).repos.find((r) => r.repo.projectId === projectId)?.project;
    if (!project) throw new Error("the session has no branch in that repository");
    // A merged session whose branch was deleted here: its documents are on the default branch now
    // (docs/specs/2026-12-15-task-from-doc-picker.md, decision 14).
    if (!(await this.worktree.refExists(project.localRepoPath, `refs/heads/${s.branch}`))) return this.baseDoc(project.id, rel);
    const content = await this.worktree.showFile(project.localRepoPath, s.branch, rel);
    if (content === undefined) throw new Error(`the branch ${s.branch} has no ${rel}`);
    const sha = await this.worktree.fileCommit(project.localRepoPath, rel, s.branch);
    return { path: rel, content, binary: false, truncated: false, projectId, ...(sha ? { sha } : {}) };
  }

  // Throws `session_doc_refused` unless the file really read is documentation of the checkout. For
  // a link the file's own name must say so: under `docs/` isDocPath takes any file, `docs/.env` too.
  private async refuseNonDoc(dir: string, rel: string): Promise<void> {
    const real = await this.realRepoPath(dir, rel);
    if (real !== undefined && isDocPath(real) && (real === posix.normalize(rel) || isDocPath(basename(real)))) return;
    throw new CodedError("session_doc_refused", `«${rel}» не можна передати: справжній файл лежить поза репозиторієм або не є документом.`, { path: rel });
  }

  // Where a file of the checkout `dir` really is, relative to it; undefined when that is outside.
  private async realRepoPath(dir: string, rel: string): Promise<string | undefined> {
    return this.worktree.realDocPath({ repo: dir, dir }, rel).catch((err: unknown) => {
      if (err instanceof DocOutsideError) return undefined;
      throw err;
    });
  }

  // «Задача →» on a design's README: a screenshot of the design folder as the card will carry it.
  // Its bytes leave this machine, so — unlike sessionRaw, which «Файли» reads — a link out of the
  // repository or to a file that is not an image is refused
  // (docs/specs/2027-01-02-design-screens-symlink-escape.md). `path` is a «Файли» one: a
  // multi-repo session's starts with the repository's folder, and that repository is the limit.
  async sessionImage(id: string, path: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const at = s.extraRepos?.length ? this.folderPath(s, path) : undefined;
    if (s.extraRepos?.length && !at) throw new Error("the path names no repository of the session");
    const dir = this.sessionDir(s, this.boundProject(s.projectId), at?.repo);
    const rel = at?.path ?? path;
    const real = await this.realRepoPath(dir, rel);
    // The extension alone: isDocImagePath cuts a name at `#`, `?` and `:`, which a file's may have.
    if (real === undefined || !isDocImagePath(extname(real)))
      throw new CodedError("session_image_refused", "Справжній файл лежить поза репозиторієм або не є зображенням.");
    return this.worktree.readFileBytes(dir, rel);
  }

  // What a card filed from documents is told about their origin (decision 14; several since
  // docs/specs/2026-12-15-task-from-doc-picker.md, decision 13): each source branch is asked of
  // origin now, once per repository and branch, in the source project's repository (a bounded
  // fetch that answers «failed» rather than throwing) — but not a document taken from the
  // project's default branch, which is on the base already. The answer names where to read it:
  // the task's own worktree when the task works in that repository (`repos`), else that
  // repository's read-only copy.
  private async taskSourceNote(sources: readonly TaskSource[], repos: readonly Project[]): Promise<string> {
    const projects = this.registry.listProjects();
    const fetches = new Map<string, Promise<BranchFetch>>();
    const entries = await Promise.all(
      sources.map(async (source): Promise<TaskSourceEntry> => {
        const from = projects.find((p) => p.id === source.projectId);
        const about = { project: from?.name ?? "another project of the workspace", branch: source.branch, doc: source.doc, sha: source.sha };
        if (!from?.localRepoPath) return { ...about, dir: undefined, state: "unknown" };
        const dir = repos.some((p) => p.localRepoPath === from.localRepoPath) ? "" : worktreeDir(from.localRepoPath, READ_COPY_FOLDER);
        if (from.defaultBranch && source.branch === from.defaultBranch) return { ...about, dir, state: "base" };
        const key = `${from.localRepoPath}\n${source.branch}`;
        if (!fetches.has(key)) fetches.set(key, this.worktree.fetchBranch(from.localRepoPath, source.branch));
        const fetched = await fetches.get(key)!;
        return { ...about, dir, state: fetched === "fetched" || fetched === "absent" ? fetched : "unknown" };
      }),
    );
    return taskSourceBlock(entries);
  }

  // The task form's «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md, decision 1): the
  // Markdown under `docs/` of every project of the workspace bound on this machine, as its default
  // branch holds it now (one read per checkout, cached two minutes), and the documents the agent
  // sessions of this machine created or changed in those repositories — from the worktree while it
  // stands, else from the session's branch, while that branch is still here. A repository or a
  // session that cannot be read is left out; the list is never refused for it.
  //
  // The api runs in Electron's main process, where every git spawn holds the event loop — and the
  // app's input with it — for a millisecond or more. A workspace keeps hundreds of finished
  // sessions, so the sessions are read a few at a time, and what is the same for all of them (a
  // checkout's branch, its local branches) once per checkout: spawned all at once, they froze the
  // task form for seconds as it opened.
  async handoverDocs(workspaceId: string): Promise<HandoverDoc[]> {
    const projects = this.registry.listProjects().filter((p) => p.workspaceId === workspaceId && p.localRepoPath);
    const currentBranch = oncePerKey((dir: string) => this.worktree.currentBranch(dir));
    const localBranches = oncePerKey((dir: string) => this.worktree.localBranches(dir));
    const seen = new Set<string>();
    const base = projects.map(async (p): Promise<HandoverDoc[]> => {
      if (seen.has(p.localRepoPath)) return [];
      seen.add(p.localRepoPath);
      try {
        const branch = p.defaultBranch || (await currentBranch(p.localRepoPath));
        const list = await this.worktree.baseDocs(p.localRepoPath, branch);
        return list.paths.map((path) => ({ projectId: p.id, path, from: { kind: "base", branch, sha: list.sha } }));
      } catch (err) {
        console.warn(`[supervisor] no documents of ${p.name} for the task form: ${(err as Error).message}`);
        return [];
      }
    });
    const ids = new Set(projects.map((p) => p.id));
    const listed = this.registry
      .listSessions()
      .filter((s) => s.kind === "agent" && !s.parentSessionId && !s.native && !s.synergy && s.worktree && s.branch && ids.has(s.projectId));
    const sessions = mapLimit(listed, HANDOVER_SESSIONS_AT_ONCE, async (s): Promise<HandoverDoc[]> => {
      try {
        const finished = !s.worktreePath || s.status === "merged";
        const from = { kind: "session" as const, sessionId: s.id, branch: s.branch, title: s.name, finished };
        const repos = [{ project: this.boundProject(s.projectId), dir: s.worktreePath, base: s.baseBranch }, ...this.linkedRepos(s).repos.map((r) => ({ project: r.project, dir: r.repo.worktreePath, base: r.repo.baseBranch }))];
        const found = await Promise.all(
          repos.map(async (r) => {
            const target = r.base || (await currentBranch(r.project.localRepoPath));
            if (r.dir) return (await this.worktree.changedDocs(r.dir, (await this.worktree.forkPoint(r.dir, target)) || target)).map((path) => ({ projectId: r.project.id, path, from }));
            if (!target || !(await localBranches(r.project.localRepoPath)).has(s.branch)) return [];
            return (await this.worktree.changedDocs(r.project.localRepoPath, target, s.branch)).map((path) => ({ projectId: r.project.id, path, from }));
          }),
        );
        return found.flat();
      } catch (err) {
        console.warn(`[supervisor] no documents of session ${s.id} for the task form: ${(err as Error).message}`);
        return [];
      }
    });
    return [...(await Promise.all(base)), ...(await sessions)].flat();
  }

  // One document of «Документ» from a project's default branch (decision 1): as baseDocs listed
  // it — the same commit — with the commit that last touched it.
  async baseDoc(projectId: string, path: string): Promise<BaseDoc> {
    const project = this.boundProject(projectId);
    const rel = path.trim();
    const branch = project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath));
    const { ref } = await this.worktree.baseDocs(project.localRepoPath, branch);
    const content = await this.worktree.showFile(project.localRepoPath, ref, rel);
    if (content === undefined) throw new Error(`${branch || "HEAD"} has no ${rel}`);
    const sha = await this.worktree.fileCommit(project.localRepoPath, rel, ref);
    return { path: rel, content, binary: false, truncated: false, projectId, branch, ...(sha ? { sha } : {}) };
  }

  // Same resolution as sessionFile; the bytes back the viewer's preview mode (PDF).
  async sessionRaw(id: string, path: string, repo?: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.worktree.readFileBytes(this.sessionDir(s, this.boundProject(s.projectId), repo), path);
  }

  // Decisions 7–8: the first install the agent made itself, or `node_modules` it borrowed, on
  // the row. `nth`: its place among the session's shell commands in the transcript.
  private noteSelfInstall(id: string, l: Live, command: string, at: number): void {
    const s = this.registry.getSession(id);
    if (!s || !selfInstallEligible(s)) return;
    const nth = l.transcript.filter((x) => x.kind === "tool" && x.tool === "bash").length;
    if (recordSelfInstall(this.registry, s, [{ command, at, nth }])) this.pushUpdate(id);
  }

  // Project settings → «Файли сесії» (docs/specs/2026-12-03-project-worktree-setup.md, decision 4):
  // `.kermanych/worktree.json` as a new worktree would get it — read from the ref a launch forks
  // from, after the same bounded fetch — with the preview's `setup` beside it and the open setup
  // card. A cloud that does not answer leaves the card unknown, never the file.
  async projectWorktreeSetup(projectId: string): Promise<ProjectWorktreeSetup> {
    const project = this.boundProject(projectId);
    const base = project.defaultBranch || (await this.worktree.currentBranch(project.localRepoPath)) || "HEAD";
    const { ref, stale } = await this.worktree.forkStart(project.localRepoPath, base);
    const [text, preview] = await Promise.all([WORKTREE_CONFIG_PATH, PREVIEW_CONFIG_PATH].map((path) => this.worktree.showFile(project.localRepoPath, ref, path)));
    const previewSetup = previewSetupOf(preview);
    let card: Task | undefined;
    let cloud = true;
    try {
      card = await findOpenTaskOfKind(this.auth.cloudClient(), projectId, WORKTREE_SETUP_CARD_KIND);
    } catch (err) {
      cloud = false;
      console.warn(`[supervisor] no worktree setup card lookup for ${projectId}: ${(err as Error).message}`);
    }
    const here = card ? this.registry.listSessions(projectId).findLast((s) => s.taskId === card.id) : undefined;
    return {
      base,
      ref: ref.replace(/^refs\/(remotes|heads)\//, ""),
      stale,
      config: projectWorktreeConfig(text),
      ...(previewSetup ? { previewSetup } : {}),
      ...(card ? { card: { taskId: card.id, status: card.status, ...(here ? { sessionId: here.id, branch: here.branch, ...(here.prUrl ? { prUrl: here.prUrl } : {}) } : {}) } } : {}),
      cloud,
    };
  }

  // «Налаштувати» there (decisions 2–3): a visible `chore` card of its own, claimed and launched at
  // once like a ▶. Refused while the project's setup card is open; a launch that fails deletes the
  // card again, so a failed start leaves nothing that blocks the next one.
  async configureProjectWorktreeSetup(projectId: string, userId: string): Promise<Session> {
    const project = this.boundProject(projectId);
    const client = this.auth.cloudClient();
    if (await findOpenTaskOfKind(client, projectId, WORKTREE_SETUP_CARD_KIND))
      throw new CodedError("worktree_setup_card_open", "Налаштування підготовки worktree для цього проєкту вже йде — відкрийте його картку.");
    // The card is the operator's to read on the board, so it is worded in the UI language; the
    // agent reads the same description, which either language states fully.
    const en = this.registry.getUiLocale() === "en";
    const card = await createTask(client, {
      projectId,
      title: en ? "Set up worktree preparation" : "Налаштувати підготовку worktree",
      description: en
        ? "Write `.kermanych/worktree.json`: the command that prepares every new worktree of the project (dependencies, code generation) before the agent's first prompt. The PR holds only this file and the documentation the project's documentation policy requires. Started from Project settings → Session files."
        : "Записати `.kermanych/worktree.json`: команду, яка готує кожен новий worktree проєкту (залежності, генерація) до першого промпту агента. PR — лише з цим файлом і документацією, якої вимагає політика документації проєкту. Запущено з Налаштування проєкту → «Файли сесії».",
      kind: WORKTREE_SETUP_CARD_KIND,
      prefix: "chore",
      branchSlug: WORKTREE_SETUP_BRANCH_SLUG,
      worktree: true,
      autoRun: false,
      assigneeId: userId,
      createdBy: userId,
      ...(project.defaultModel ? { model: project.defaultModel } : {}),
      ...(project.defaultEffort ? { effort: project.defaultEffort } : {}),
    });
    try {
      return await this.createSessionFromTask(card.id, userId);
    } catch (err) {
      await discardTask(client, card.id).catch((e: unknown) => console.warn(`[supervisor] could not delete the setup card ${card.id}: ${(e as Error).message}`));
      throw err;
    }
  }

  // «Розібрати» in «Знахідки» (docs/specs/2026-12-30-findings-triage.md, decisions 1, 3 and 9): a
  // visible card of its own over the open findings the operator chose, claimed and launched at once.
  // Refused while another triage of the project is at work: it would check the same code twice. A
  // launch that fails deletes the card with its selection.
  async startFindingsTriage(projectId: string, userId: string, findingIds: readonly string[]): Promise<Session> {
    const project = this.boundProject(projectId);
    const chosen = triageOrder(this.registry.findingsOf(projectId, [...new Set(findingIds)]).filter((f) => f.status === "open"));
    if (!chosen.length) throw new Error("none of these findings is open in this project");
    if (this.registry.listSessions(projectId).some((s) => s.findingsTriage && UNFINISHED_STATUSES.includes(this.merge(s).status)))
      throw new CodedError("findings_triage_running", "Розбір знахідок цього проєкту вже триває — дочекайтеся, поки він закінчить.");
    const client = this.auth.cloudClient();
    const en = this.registry.getUiLocale() === "en";
    const n = chosen.length;
    const card = await createTask(client, {
      projectId,
      title: en ? `Findings triage · ${n}` : `Розбір знахідок · ${n}`,
      description: en
        ? `Check the chosen open findings (${n}) against the base branch: tasks for other agents, the ones already fixed with proof, and questions for a person. Changes no code. Started from Board → Findings.`
        : `Звірити вибрані відкриті знахідки (${n}) з базовою гілкою: доручення для інших агентів, уже виправлені з доказом і питання до людини. Код не змінюється. Запущено з «Дошка → Знахідки».`,
      kind: FINDINGS_TRIAGE_CARD_KIND,
      prefix: "chore",
      branchSlug: FINDINGS_TRIAGE_CARD_KIND,
      worktree: true,
      autoRun: false,
      assigneeId: userId,
      createdBy: userId,
      ...(project.defaultModel ? { model: project.defaultModel } : {}),
      ...(project.defaultEffort ? { effort: project.defaultEffort } : {}),
    });
    this.registry.saveTriageRun(card.id, projectId, chosen.map((f) => f.id));
    try {
      return await this.createSessionFromTask(card.id, userId);
    } catch (err) {
      this.registry.removeTriageRun(card.id);
      await discardTask(client, card.id).catch((e: unknown) => console.warn(`[supervisor] could not delete the triage card ${card.id}: ${(e as Error).message}`));
      throw err;
    }
  }

  // The file-manager dock with no session selected: the project's own checkout on this
  // machine. Same readers (and so the same path guard) as the session reads above.
  async projectTree(projectId: string, path: string): Promise<TreeEntry[]> {
    return this.worktree.listTree(this.boundProject(projectId).localRepoPath, path);
  }

  async projectFile(projectId: string, path: string): Promise<FileContent> {
    return this.worktree.readFileContent(this.boundProject(projectId).localRepoPath, path);
  }

  async projectRaw(projectId: string, path: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    return this.worktree.readFileBytes(this.boundProject(projectId).localRepoPath, path);
  }

  // Retire the session: commit whatever is loose so nothing is lost, stop the omp child and
  // drop the worktree (in-place: hand the project repo back to its base branch). Nothing is
  // merged anywhere — code leaves Kermanych through a pull request only, so the BRANCH is
  // kept: it is what the PR points at, and reopening the session continues on it. The row
  // stays as `merged` history.
  // `skipDocsGate` is internal: only closeMerged passes it, after GitHub confirmed the merge —
  // documentation commits would land on a branch that is already merged. The public finish
  // route keeps the gate.
  // From the checks on, the session is `retiring`: nothing wakes or prompts it until the row
  // rests at `merged` (refuseRetiring). A wake already under way is let finish, so its child is
  // the one stopped below.
  // A worktree session whose tree is gone but whose row never came to rest at `merged` (a wake
  // raced its retirement before `retiring` guarded it) finishes too: there is nothing left to
  // commit, check or remove, so only the rest runs — and no gate, which guards commits this
  // branch can no longer get from Kermanych.
  async finishSession(id: string, opts: { skipDocsGate?: boolean } = {}): Promise<{ finished: true; branch: string }> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.kind !== "agent")
      throw new Error(`${s.kind} branches can't be finished — merge or discard instead`);
    if (readsCheckoutOnly(s)) return this.finishReadOnly(s);
    const treeGone = s.worktree && !s.worktreePath;
    if (treeGone && s.status === "merged") throw new Error("session is already finished");
    // A «Розбір знахідок» has nothing to document: it wrote nothing.
    if (!opts.skipDocsGate && !treeGone && !s.findingsTriage) await this.assertDocsGate(id);

    const dir = s.worktreePath || g.localRepoPath;
    const base = s.worktree ? "" : (s.baseBranch ?? "");
    if (!s.worktree) {
      if (!base) throw new Error("in-place session has no base branch");
      const cur = await this.worktree.currentBranch(g.localRepoPath);
      if (cur !== s.branch)
        throw new Error(`project is not on ${s.branch} (on ${cur || "detached HEAD"}) - switch to it first`);
    }
    // A cross-repo session's linked worktrees retire with it (docs/specs/2026-12-02-cross-repo-cards.md,
    // decision 12): the same checks and the same safety commit in each.
    const linked = this.linkedRepos(s).repos.filter((r) => r.repo.worktreePath);
    const dirs = [...(treeGone ? [] : [dir]), ...linked.map((r) => r.repo.worktreePath)];
    // A tree mid-merge (the agent folded the base in and hit conflicts) has no committable
    // state: retiring it would strand the half-done resolution. Resolve first, then finish.
    for (const d of dirs)
      if ((await this.worktree.unmergedFiles(d)).length) throw new Error("unresolved merge conflicts - resolve them before finishing");

    this.refuseRetiring(id);
    this.retiring.add(id);
    try {
      await this.resuming.get(id)?.catch(() => {});
      for (const d of dirs)
        if (await this.worktree.hasUncommitted(d)) await this.worktree.commitAll(d, `session work: ${s.name}\n\nCo-Authored-By: ${KERMANYCH_COAUTHOR}`);

      // The card's reports take their last listing NOW: below, the worktree is removed (or the
      // in-place checkout handed back to its base) and the Live with its transcript dropped. A
      // session dormant after a restart has no Live; its write carries no reads or skills and
      // the card keeps the ones earlier turns sent.
      // A «Посіпака» run still in flight ends `stopped`; one that already ended keeps its result.
      await this.endMinionRun(id);
      this.endScheduleRun(id, { outcome: "failed", detail: "finished by the operator", byOperator: true });
      this.dropLimitPause(id);
      this.dropKept(id);
      // A check in flight ends, and one the agent asked for does not start: the worktree a
      // reviewer reads is about to go.
      await this.cancelCheck(id, "stopped");
      // A «Тестувальник» run of this session stops before the worktree it tests in goes
      // (docs/specs/2026-11-04-qa-tester-agent.md, decision 13). closeMerged finishes through here.
      for (const t of this.registry.listActiveSessions().filter((x) => x.parentSessionId === id && x.tester === true && x.status !== "merged"))
        await this.retireReviewChild(t.id);
      await this.queueTaskReport(id, this.map.get(id)?.transcript);

      // A finished session waits for nothing: its parked calls and pending message go.
      this.unpark(id);
      // Before the worktree goes: the preview runs in it (decision 7). The device's clone goes
      // with it (mobile decision 4). So does a worktree setup still running there.
      await this.preview?.retire(id);
      // Its session-browser view goes too (docs/specs/2026-12-17-performance-16gb.md, decision 14).
      browserHost()?.close(id);
      await this.setup?.stop(id);
      if (s.native) await this.native?.stop(id);
      const l = this.map.get(id);
      if (l) { l.live.status = "stopped"; this.stopPoll(l); await l.rpc.stop(); this.map.delete(id); this.toolDetails.dropSession(id); this.skillLabels.delete(id); }
      for (const { repo, project } of linked) await this.worktree.removeWorktree(project.localRepoPath, repo.worktreePath);
      const extraRepos = s.extraRepos?.map((r) => ({ ...r, worktreePath: "" }));
      if (s.worktree) {
        await this.worktree.removeWorktree(g.localRepoPath, s.worktreePath);
        this.registry.updateSession(id, { status: "merged", worktreePath: "", ...(extraRepos ? { extraRepos } : {}) });
      } else {
        await this.worktree.checkout(g.localRepoPath, base);
        this.registry.updateSession(id, { status: "merged" });
      }
    } finally {
      this.retiring.delete(id);
    }
    this.pushUpdate(id);
    this.drainSlots();
    return { finished: true, branch: s.branch };
  }

  // «Завершити розслідування» (docs/specs/2026-12-14-investigation-card.md, decision 14) and
  // «Завершити перенесення» (docs/specs/2026-12-15-feature-port-guide.md): no commit,
  // no documentation gate, no git — the session worked in the operator's checkout and wrote
  // nothing. The child stops, the card's reports take their last listing, and the row rests at
  // `merged`, which moves the card to «Завершені».
  private async finishReadOnly(s: Session): Promise<{ finished: true; branch: string }> {
    const id = s.id;
    if (s.status === "merged") throw new Error("session is already finished");
    this.refuseRetiring(id);
    this.retiring.add(id);
    try {
      await this.resuming.get(id)?.catch(() => {});
      this.dropLimitPause(id);
      this.dropKept(id);
      await this.queueTaskReport(id, this.map.get(id)?.transcript);
      this.unpark(id);
      browserHost()?.close(id);
      const l = this.map.get(id);
      if (l) { l.live.status = "stopped"; this.stopPoll(l); await l.rpc.stop(); this.map.delete(id); this.toolDetails.dropSession(id); this.skillLabels.delete(id); }
      this.registry.updateSession(id, { status: "merged" });
    } finally {
      this.retiring.delete(id);
    }
    this.pushUpdate(id);
    this.drainSlots();
    return { finished: true, branch: "" };
  }

  // «Виправити» (decision 10): the same row and the same card go on as an ordinary task. The card
  // loses its mode (`kind` → null), and the row grows a worktree on a `fix/…` branch named from the
  // card, forks its omp conversation into it with the full toolset, and is told by the `promote`
  // instruction to build what the investigation found — promoteChatToAgent's path for a row that
  // already carries its card. A failed launch puts the row and the card's mode back.
  async fixInvestigation(id: string): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent" || !s.investigation) throw new Error("not an investigation session");
    if (!s.taskId) throw new Error("the investigation has no card");
    if (s.status === "merged") throw new Error("the investigation is finished — reopen it first");
    this.refuseRetiring(id);
    if (this.turnRunning(s)) throw new Error("wait for the agent to finish its turn before fixing");
    let forkHandle = s.ompSessionFile;
    if (!forkHandle) {
      await this.refreshState(id);
      forkHandle = this.registry.getSession(id)?.ompSessionFile;
    }
    if (!forkHandle) throw new Error("the investigation has no conversation yet");

    const client = this.auth.cloudClient();
    const card = await getTask(client, s.taskId);
    if (!card) throw new Error("task not found");
    const project = this.boundProject(s.projectId);
    const { branch, baseBranch } = await this.resolveLaunchParams(
      project,
      { title: s.name, description: s.task, branchSlug: card.branchSlug },
      "fix",
      true,
      id,
      card.branch ?? project.defaultBranch,
    );
    const { template, block } = await this.agentPrompt(project.id, "promote", project.localRepoPath);
    const prompt = renderInstruction(agentById("promote")!, { branch }, template) + block;

    // The card first: a refused write leaves the investigation as it was.
    await patchTask(client, s.taskId, { kind: "" });
    // The read-only child must die before the worktree one takes over this row's event stream.
    const live = this.map.get(id);
    if (live) {
      this.stopPoll(live);
      await live.rpc.stop().catch(() => {});
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
    }
    const session = this.registry.updateSession(id, {
      investigation: undefined, worktree: true, branch, baseBranch, worktreePath: "", prefix: "fix", status: "queued",
    });
    try {
      return await this.launch(session, project, { fork: forkHandle, firstPrompt: prompt });
    } catch (err) {
      this.registry.updateSession(id, {
        investigation: true, worktree: false, branch: "", baseBranch: undefined, worktreePath: "", prefix: undefined, status: "done",
      });
      await patchTask(client, s.taskId, { kind: INVESTIGATION_CARD_KIND }).catch((e: unknown) =>
        console.warn(`[supervisor] could not restore the investigation mode of task ${s.taskId}: ${(e as Error).message}`),
      );
      this.pushUpdate(id);
      throw err;
    }
  }

  // «Попросити прибрати» (docs/specs/2026-12-15-feature-port-guide.md, decision 7): the agent gets the
  // version's word hits and the reviewer's notes, and is asked for a whole new version.
  async askPortGuideFix(id: string, version: number): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent" || !s.featurePort) throw new Error("not a feature-port session");
    if (s.status === "merged") throw new Error("the feature port is finished — reopen it first");
    const guide = this.portGuides?.list(id).find((g) => g.version === version);
    if (!guide) throw new Error("no such guide version");
    if (!portGuideOpenCount(guide)) throw new Error("the checks found nothing to remove");
    await this.sendAsKermanych(id, portGuideFixAsk(guide), this.turnRunning(s) ? "steer" : "prompt");
  }

  // «Знахідка» (decision 9): the agent files its conclusion through `report_finding`. Kermanych's
  // own prompt, like «Закоміти»: it only routes what the conversation already holds.
  async fileInvestigationFinding(id: string): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    if (s.kind !== "agent" || !s.investigation) throw new Error("not an investigation session");
    if (s.status === "merged") throw new Error("the investigation is finished — reopen it first");
    if (this.turnRunning(s)) throw new Error("wait for the agent to finish its turn");
    await this.sendAsKermanych(id, INVESTIGATION_FINDING_ASK, "prompt");
  }

  // Is the session's pull request merged on GitHub? (docs/specs/2026-10-26-pr-merged-close-prompt.md)
  // Asked when the operator selects the session in «Агенти»; a `merged` answer offers
  // «Закрити задачу». Only an agent session that opened a PR, is not retired, still has its
  // tree and is not working right now is checked (decision 9); anything else is `unsupported`.
  // The PR is the stored GitHub URL's, else (or when that one is not merged — closed and
  // replaced) the latest merged PR of the session's branch on its base, opened no earlier than
  // the session (decision 4). GitHub failures become states, never exceptions: the UI only
  // shows them. The token is the bound repo's `GIT_TOKEN` (decision 5) and leaves no trace.
  // A cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md, decision 10) is checked in
  // every repository that needs a PR — one with a stored URL, or whose branch carries work past
  // its base — and is `merged` only when all of them are; `pulls` says which are not yet.
  async prCheck(id: string): Promise<PrCheck> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    const s = this.merge(row);
    const g = this.registry.listProjects().find((p) => p.id === s.projectId);
    if (
      s.kind !== "agent" || !s.prOpened || s.status === "merged" || ACTIVE_STATUSES.includes(s.status) ||
      (s.worktree && !s.worktreePath) || !g?.localRepoPath
    )
      return { state: "unsupported" };
    return this.checkPulls(s, this.prRepos(s));
  }

  // How a session's pull requests stand, whatever state the session is in — a finished one's
  // included, whose worktrees are gone and whose repositories are then read in their checkouts
  // («Доручення», docs/specs/2026-12-24-agent-task-delegation.md, decision 8). Asked again and again
  // while the pull request is open: through the caller's `etags`, and with a token — the machine's
  // `gh` login when that is what the project's PRs are opened with — or not at all (`unsupported`),
  // instead of spending the anonymous API limit.
  async prOutcome(id: string, etags: GitHostEtagCache): Promise<PrCheck> {
    const s = this.registry.getSession(id);
    return s?.prOpened ? this.checkPulls(s, this.prRepos(s, { retired: true }), etags) : { state: "unsupported" };
  }

  // `etags`: set for a check that repeats by itself (prOutcome).
  private async checkPulls(s: Session, repos: SessionPrRepo[], etags?: GitHostEtagCache): Promise<PrCheck> {
    if (repos.length === 1) return this.repoPrCheck(s, repos[0]!, etags);
    const pulls: RepoPull[] = [];
    const leftover = { dirty: false, unpushed: false };
    let own: PrCheck | undefined;
    for (const r of repos) {
      const c = await this.repoPrCheck(s, r, etags);
      if (!r.linked) own = c;
      if ((c.state === "not_found" || c.state === "unsupported") && !r.prUrl && !(await this.hasBranchWork(r, s.branch))) continue;
      pulls.push({ projectId: r.projectId, state: c.state, ...(c.url ? { url: c.url } : {}), ...(c.number ? { number: c.number } : {}) });
      leftover.dirty ||= c.leftover?.dirty === true;
      leftover.unpushed ||= c.leftover?.unpushed === true;
    }
    const state = crossRepoPrState(pulls);
    return { state, ...(own?.url ? { url: own.url } : {}), ...(own?.number ? { number: own.number } : {}), ...(state === "merged" ? { leftover } : {}), pulls };
  }

  // The repositories a session's pull requests live in: its own, then every other one whose
  // worktree is on disk (docs/specs/2026-12-05-multi-repo-tasks.md) — or, with `retired`, whose
  // worktree the finished session gave back. Shared with «Петля після ПР».
  prRepos(s: Session, opts: { retired?: boolean } = {}): SessionPrRepo[] {
    const g = this.registry.listProjects().find((p) => p.id === s.projectId);
    if (!g?.localRepoPath) return [];
    const apart = !!sessionFolderOf(s);
    return [
      { projectId: g.id, name: g.name, repoPath: g.localRepoPath, dir: s.worktreePath || g.localRepoPath, base: s.baseBranch || g.defaultBranch || "", ...(s.prUrl ? { prUrl: s.prUrl } : {}), linked: false, apart },
      ...this.linkedRepos(s)
        .repos.filter((r) => r.repo.worktreePath || opts.retired)
        .map(({ repo, project }) => ({
          projectId: project.id,
          name: project.name,
          repoPath: project.localRepoPath,
          dir: repo.worktreePath || project.localRepoPath,
          base: repo.baseBranch || project.defaultBranch || "",
          ...(repo.prUrl ? { prUrl: repo.prUrl } : {}),
          linked: true,
          apart: true,
        })),
    ];
  }

  // One repository's merged-PR check (the single-repo answer, decision 4 above).
  private async repoPrCheck(s: Session, r: SessionPrRepo, etags?: GitHostEtagCache): Promise<PrCheck> {
    let src = await this.prSource(r, etags);
    if (etags && !src.token && src.provider === "github") src = await this.prSource(r, etags, await this.ghToken());
    const gh = src.host;
    if (!gh) return { state: "unsupported" };
    const provider = src.provider;
    if (etags && !src.token) return { state: "unsupported", provider };
    const report = (p: HostPull, state: PrCheckState): PrCheck => ({ state, url: p.url, number: p.number, provider });
    const merged = async (p: HostPull): Promise<PrCheck> => ({ ...report(p, "merged"), leftover: await this.prLeftover(r.dir, s.branch, p.headSha) });
    try {
      let storedPull: HostPull | undefined;
      if (src.stored) {
        storedPull = await gh.pull(src.stored);
        if (storedPull.state === "merged") return await merged(storedPull);
      }
      const remote = src.remote;
      if (!remote || !s.branch) return storedPull ? report(storedPull, storedPull.state) : { state: "unsupported", provider };
      let closed: HostPull[];
      try {
        closed = await gh.pullsByBranch(remote, s.branch, "closed");
      } catch (err) {
        // The stored PR's own answer stands when only the fallback failed.
        if (storedPull) return report(storedPull, storedPull.state);
        throw err;
      }
      const ours = this.sessionPulls(s, r.base, closed).sort(
        (a, b) => Date.parse(b.mergedAt ?? b.createdAt) - Date.parse(a.mergedAt ?? a.createdAt),
      );
      const replacement = ours.find((p) => p.state === "merged");
      if (replacement) return await merged(replacement);
      if (storedPull) return report(storedPull, storedPull.state);
      // No closed PR: an open one (the listing above holds closed ones only) is the stored URL's,
      // or — a cross-repo repository whose URL was never matched — found by its branch.
      if (!ours[0] && r.linked) {
        const open = this.sessionPulls(s, r.base, await gh.pullsByBranch(remote, s.branch, "open"));
        if (open[0]) return report(open[0], "open");
      }
      return ours[0] ? report(ours[0], "closed") : { state: "not_found", provider };
    } catch (err) {
      return { state: hostFailure(err), provider };
    }
  }

  // Whether a repository's branch carries anything its base lacks: commits, or uncommitted work.
  private async hasBranchWork(r: SessionPrRepo, branch: string): Promise<boolean> {
    if (r.base && (await this.worktree.aheadCount(r.repoPath, r.base, branch)) > 0) return true;
    // A finished session's repository is read in the operator's checkout: its changes are not the branch's.
    return r.dir !== r.repoPath && this.worktree.hasUncommitted(r.dir);
  }

  // The host side of a pull request, shared by the merged-PR check, «Петля після ПР»
  // (docs/specs/2026-11-23-pr-feedback-loop.md, decision 11) and the session's PR tools
  // (docs/specs/2026-12-07-git-providers.md). `etags`: the conditional-request cache of a check
  // that repeats, the loop's or a delegation's (GitHub only). `fallback`: the token of a project with none.
  async prSource(r: { prUrl?: string; repoPath: string; projectId: string }, etags?: GitHostEtagCache, fallback = ""): Promise<PrSource> {
    const override = this.registry.listProjects().find((p) => p.id === r.projectId)?.gitProvider;
    const origin = await this.worktree.originUrl(r.repoPath).catch(() => "");
    const provider = gitProviderOf(override, origin) ?? parsePullUrl(r.prUrl)?.provider;
    const token = (await this.gitToken(r.repoPath)) || fallback;
    if (!provider) return { token, stored: null, remote: null };
    const stored = parsePullUrl(r.prUrl, provider);
    const remote = parseRemote(origin, provider) ?? (stored ? { provider, host: stored.host, path: stored.path } : null);
    const host = remote?.host ?? stored?.host ?? GIT_PROVIDER_DEFAULT_HOST[provider];
    return { provider, token, stored, remote, host: createGitHost(provider, host, token, { etags }) };
  }

  // Where a native session's own branch would have its pull request (NativePrLookup): a branch
  // that is not its base and already reached `origin` — no host request before the push.
  private async nativePrHost(s: Session): Promise<NativePrHost | undefined> {
    const r = this.prRepos(s)[0];
    if (!r || !s.branch || s.branch === r.base || !(await this.branchPushed(r.dir, s.branch))) return undefined;
    const src = await this.prSource(r);
    return src.host && src.remote ? { host: src.host, remote: src.remote } : undefined;
  }

  // The session's own PRs of a branch listing: into the repository's base (when one is known),
  // opened since the session — an old PR from a reused branch name is somebody else's history.
  sessionPulls(s: Session, base: string, pulls: HostPull[]): HostPull[] {
    const since = Date.parse(s.createdAt);
    return pulls.filter((p) => (!base || p.base === base) && Date.parse(p.createdAt) >= since);
  }

  // Whether `branch` reached `origin`: the remote-tracking ref a push leaves in the worktree
  // (`open_pull_request` refuses before it, docs/specs/2026-12-07-git-providers.md).
  async branchPushed(dir: string, branch: string): Promise<boolean> {
    return !!(await this.worktree.revParse(dir, `refs/remotes/origin/${branch}`).catch(() => ""));
  }

  // The provider a repository's PR and commit turns are written for: the project's, else the one
  // its origin says, else the one its stored PR URL says (as prSource). Undefined: the prompts name
  // no host and use GitHub's token username.
  private async repoProvider(g: Project, prUrl?: string): Promise<GitProvider | undefined> {
    let origin = "";
    try {
      origin = await this.worktree.originUrl(g.localRepoPath);
    } catch {
      /* no readable origin: the override or the stored URL decides */
    }
    return gitProviderOf(g.gitProvider, origin) ?? parsePullUrl(prUrl)?.provider;
  }

  // Local mergeability (prMergeable) by `<base commit>:<head commit>`: merge-tree runs once per
  // change of either side, not on every loop tick. Bounded; the oldest answer goes first.
  private localMergeable = new Map<string, "clean" | "conflict">();

  // Whether a PR's head merges into its base, for a host that does not say (Bitbucket,
  // docs/specs/2026-12-07-git-providers.md, decision 12): both branches fetched into the bound
  // repo with its `GIT_TOKEN`, as «Виправити» fetches the base, then merged in the object store
  // (WorktreeService.mergeTreeConflict). A failed fetch or an old git: unknown.
  async prMergeable(r: { repoPath: string }, base: string, head: string, provider: GitProvider): Promise<"clean" | "conflict" | "unknown"> {
    const token = await this.gitToken(r.repoPath);
    for (const branch of [base, head]) if ((await this.worktree.fetchBranch(r.repoPath, branch, token, provider)) !== "fetched") return "unknown";
    const [b, h] = await Promise.all([this.worktree.revParse(r.repoPath, `refs/remotes/origin/${base}`), this.worktree.revParse(r.repoPath, `refs/remotes/origin/${head}`)]);
    if (!b || !h) return "unknown";
    const key = `${b}:${h}`;
    const known = this.localMergeable.get(key);
    if (known) return known;
    const answer = await this.worktree.mergeTreeConflict(r.repoPath, base, head);
    if (answer === "unknown") return answer;
    if (this.localMergeable.size >= 500) this.localMergeable.delete(this.localMergeable.keys().next().value!);
    this.localMergeable.set(key, answer);
    return answer;
  }

  // «Закрити задачу»: the server re-checks the merge itself, so the UI cannot use this route to
  // finish around the documentation gate (decision 3). Everything else is finishSession's. The
  // merge is confirmed here, so here the card's findings become «вирішено», with its PRs.
  // `refuse`: a caller's own look at the check's answer before anything is done; it throws to stop.
  async closeMerged(id: string, refuse?: (pr: PrCheck) => void): Promise<{ finished: true; branch: string }> {
    const pr = await this.prCheck(id);
    refuse?.(pr);
    if (pr.state !== "merged") throw new Error("pr is not merged");
    const finished = await this.finishSession(id, { skipDocsGate: true });
    this.resolveCardFindings(id, { prs: (pr.pulls ?? [pr]).flatMap((p) => p.url ?? []) });
    return finished;
  }

  // closeMerged with nobody watching (docs/specs/2026-12-31-auto-close-merged-sessions.md): «Петля
  // після ПР» saw the merge and the project's setting takes the session. What the popup only warns
  // about stops it here. Never throws: whatever stopped it is the answer.
  async autoCloseMerged(id: string): Promise<Exclude<PrMergeOutcome, "off">> {
    // A finished author gets no results (DelegationService.deliver). An executor's own are read
    // after it is finished too (docs/specs/2027-01-02-auto-close-delegated-sessions.md).
    if (this.registry.getSession(id)?.delegations) return "delegation";
    let kept = this.autoCloseHold(id);
    if (kept) return kept;
    try {
      await this.closeMerged(id, (pr) => {
        // Asked again: the check waited for the host, and a turn may have started meanwhile.
        kept = this.autoCloseHold(id) ?? notInMerged(pr);
        if (kept) throw new Error(`session kept after the merge: ${kept}`);
      });
      return "closed";
    } catch (err) {
      if (kept) return kept;
      // «Закрити задачу» or «Завершити» was pressed in the same moment: theirs is the close.
      if (this.retiring.has(id) || this.registry.getSession(id)?.status === "merged") return "closed";
      console.warn(`[supervisor] session ${id} not closed after its merge: ${(err as Error).message}`);
      return "failed";
    }
  }

  // Why a session cannot be closed behind the operator's back right now: a message on its way to the
  // agent, a question or a decision left to the operator, or work under way — its own turn, the check
  // or the pull request Kermanych goes on with, a fork that works (a «Тестувальник» run included).
  private autoCloseHold(id: string): PrMergeKept | undefined {
    const row = this.registry.getSession(id);
    if (!row) return undefined;
    const s = this.merge(row);
    if (s.pendingPrompt !== undefined || s.slotWait) return "queued";
    if (s.status === "waiting_input" || awaitsReply(s) || s.undelivered) return "waiting";
    // A blocker «Ревізор» left open went into the pull request itself: who merged it has decided.
    if (s.minionResult?.outcome === "needs_decision" && s.minionResult.code !== "review_blocker") return "waiting";
    // `turnOpenAt` on a session at rest: a turn a restart cut, not continued yet.
    const works =
      UNFINISHED_STATUSES.includes(s.status) || s.turnOpenAt !== undefined || this.holdsSlot(row) || this.resuming.has(id) || this.setup?.running(id) === true ||
      s.prPending || reviewCheckActive(s.check) || this.minionRuns.get(id)?.advancing ||
      this.activeSessions().some((x) => x.parentSessionId === id && UNFINISHED_STATUSES.includes(x.status));
    return works ? "busy" : undefined;
  }

  // Work the merged PR does not carry (decision 8): uncommitted changes, or a local branch head
  // that is neither the PR's head nor behind it. A head GitHub knows but this clone does not
  // fails isAncestor and so counts as unpushed. A branch that no longer resolves holds nothing.
  private async prLeftover(dir: string, branch: string, prHead: string): Promise<{ dirty: boolean; unpushed: boolean }> {
    const dirty = await this.worktree.hasUncommitted(dir);
    const local = await this.worktree.revParse(dir, `refs/heads/${branch}`);
    const unpushed = !!local && local !== prHead && !(await this.worktree.isAncestor(dir, local, prHead));
    return { dirty, unpushed };
  }

  // The token for the bound repo (docs/specs/2026-12-22-git-account-sign-in.md, decision 15): its
  // `GIT_TOKEN`, else the connected Git account's current one, "" with neither.
  private async gitToken(repoPath: string): Promise<string> {
    if (this.gitCredentials) return this.gitCredentials.token(repoPath);
    return this.projectGitToken(repoPath);
  }

  // The bound repo's `GIT_TOKEN`, "" without one (or without the env service, as in specs).
  private async projectGitToken(repoPath: string): Promise<string> {
    if (this.gitCredentials) return this.gitCredentials.projectToken(repoPath);
    try {
      const env = await this.envFile?.read(repoPath);
      return env?.entries.find((e) => e.key === "GIT_TOKEN")?.value.trim() ?? "";
    } catch {
      return "";
    }
  }

  // Reopen a retired worktree agent: bring the worktree back ON THE SESSION'S OWN BRANCH,
  // which finish keeps — the pull request points at it, so continuing here updates that PR.
  // A row retired before branches were kept has none left; that one forks a fresh branch off
  // the base instead. The omp child resumes lazily on the next message, rehydrating its
  // saved conversation.
  async reopenSession(id: string): Promise<Session> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.kind !== "agent") throw new Error(`${s.kind} sessions can't be reopened`);
    // A finished «Розслідування» has no git to bring back: it is open again as it was, and the
    // next message wakes it in the checkout (docs/specs/2026-12-14-investigation-card.md).
    if (readsCheckoutOnly(s)) {
      if (s.status !== "merged") throw new Error("session is not finished");
      this.registry.updateSession(id, { status: "done" });
      this.clearReply(id);
      this.releaseHold(id);
      this.pushUpdate(id);
      return this.merge(this.registry.getSession(id)!);
    }
    if (!s.worktree) throw new Error("in-place sessions can't be reopened — create a new task");
    if (s.worktreePath) throw new Error("session already has a worktree");
    const kept = !!s.branch && (await this.worktree.refExists(g.localRepoPath, `refs/heads/${s.branch}`));
    const { branch, baseBranch } = kept
      ? { branch: s.branch, baseBranch: s.baseBranch }
      : await this.resolveLaunchParams(g, { title: s.name, description: s.task }, s.prefix ?? "feature", true, id, s.baseBranch);
    // A multi-repo session's worktrees come back into its session folder, on the same branch
    // (docs/specs/2026-12-05-multi-repo-tasks.md, decision 9); a project unbound since stays out.
    const others = this.linkedRepos(s).repos;
    const layout = s.extraRepos?.length ? sessionLayout([g, ...others.map((o) => o.project)], branch) : undefined;
    const wtDir = layout?.dirs[0] ?? worktreeDir(g.localRepoPath, branch);
    // The row owns no worktree, so anything at its path is what the retirement left behind — a
    // tree from before removeWorktree cleaned up after itself, or one a stray process (a dev
    // server the agent started) wrote back into. `git worktree add` refuses an existing path.
    await this.worktree.removeWorktree(g.localRepoPath, wtDir);
    const made: { repo: SessionRepo; repoPath: string; created: boolean }[] = [];
    try {
      if (kept) await this.worktree.attachWorktree(g.localRepoPath, wtDir, branch);
      else await this.worktree.addWorktree(g.localRepoPath, wtDir, branch, baseBranch ? (await this.worktree.forkStart(g.localRepoPath, baseBranch)).ref : undefined);
      await copyCarryFiles(g.localRepoPath, wtDir, g.carryFiles ?? [".env"]);
      for (const [i, { repo, project }] of others.entries()) {
        const dir = layout!.dirs[i + 1]!;
        await this.worktree.removeWorktree(project.localRepoPath, dir);
        const has = await this.worktree.refExists(project.localRepoPath, `refs/heads/${branch}`);
        if (has) await this.worktree.attachWorktree(project.localRepoPath, dir, branch);
        else await this.worktree.addWorktree(project.localRepoPath, dir, branch, repo.baseBranch ? (await this.worktree.forkStart(project.localRepoPath, repo.baseBranch)).ref : undefined);
        made.push({ repo: { ...repo, worktreePath: dir }, repoPath: project.localRepoPath, created: !has });
        await copyCarryFiles(project.localRepoPath, dir, project.carryFiles ?? [".env"]);
      }
    } catch (err) {
      await this.worktree.removeWorktree(g.localRepoPath, wtDir).catch(() => {});
      if (!kept) await this.worktree.removeBranch(g.localRepoPath, branch).catch(() => {});
      for (const m of made) {
        await this.worktree.removeWorktree(m.repoPath, m.repo.worktreePath).catch(() => {});
        if (m.created) await this.worktree.removeBranch(m.repoPath, branch).catch(() => {});
      }
      throw err;
    }
    const extraRepos = s.extraRepos?.map((r) => made.find((m) => m.repo.projectId === r.projectId)?.repo ?? r);
    const next = this.registry.updateSession(id, { status: "done", branch, baseBranch, worktreePath: wtDir, ...(extraRepos ? { extraRepos } : {}) });
    // What it asked, or left unfinished, before it was finished is long over.
    this.clearReply(id);
    this.releaseHold(id);
    // The new tree is prepared like a launch's (docs/specs/2026-12-02-worktree-setup.md): the next
    // message waits for the run.
    if (!s.findingsTriage) await this.setup?.start(id);
    this.pushUpdate(id);
    return this.merge(this.registry.getSession(id) ?? next);
  }

  // Open the session's worktree in the user's editor ($KERMANYCH_EDITOR or `code`).
  openInEditor(id: string): { ok: true } {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.registry.listProjects().find((x) => x.id === s.projectId);
    const dir = sessionFolderOf(s) ?? (s.worktreePath || g?.localRepoPath);
    if (!dir) throw new Error("project not bound");
    const editor = process.env.KERMANYCH_EDITOR || "code";
    const child = spawn(editor, [dir], { detached: true, stdio: "ignore" });
    child.on("error", () => {}); // editor binary missing — swallow, don't crash the api
    child.unref();
    return { ok: true };
  }
  // GET /sessions/:id/transcript. A native session's history is read from its harness's own
  // session file on demand, and so is a managed session's with no child
  // (docs/specs/2026-12-17-performance-16gb.md, decision 2): opening a settled session to read
  // it starts no omp — the next message does (liveOrResume). Every other session serves
  // getTranscript.
  async sessionTranscript(id: string): Promise<TranscriptEntry[]> {
    const s = this.registry.getSession(id);
    if (s?.native && this.native) {
      const { entries, full, shots } = await this.native.transcript(s);
      this.keepShots(id, shots);
      for (const [callId, lines] of full) this.toolDetails.put(id, callId, lines);
      // A turn the restart cut and nothing continued says so after the history, and a native
      // agent waiting for a slot shows what it waits to send.
      return this.withUndelivered(id, [...entries, ...(s.restartHold ? [this.restartCutNotice(id, s.restartHold)] : []), ...(this.waiting.get(id)?.entries ?? [])]);
    }
    // A finished agent's worktree is gone and a backlog card never ran: their notices stay. A
    // finished branch, review or tester run never had a worktree of its own, and its conversation
    // is what the operator opens it for — «Відкрити сесію Ревізора» from a check's details
    // (docs/specs/2026-12-22-agent-team-workflow.md, decision 26).
    // A managed row of another harness has no omp file and cannot wake (refuseManagedClaude).
    if (!s || this.map.has(id) || (s.status === "merged" && s.kind === "agent") || s.status === "backlog" || this.managedClaude(s)) return this.getTranscript(id);
    const messages = await this.fileMessages(s.ompSessionFile);
    // A child started while the file was read: its log is the current one.
    if (!messages || this.map.has(id)) return this.getTranscript(id);
    // The row carries the reason too (merge): the status line shows it with no wake to push it.
    if (this.recallTurnError(id, messages)) this.pushUpdate(id);
    const { entries, full, shots } = this.historyTranscript(id, messages);
    this.keepShots(id, shots);
    for (const [callId, lines] of full) this.toolDetails.put(id, callId, lines);
    // What a wake adds under the history (doResume), and the message a slot is awaited for.
    const kept = this.kept.get(id);
    return this.withUndelivered(id, [
      ...entries,
      ...(s.restartHold ? [this.restartCutNotice(id, s.restartHold)] : []),
      ...(kept ? [this.keptNotice(kept)] : []),
      ...(this.waiting.get(id)?.entries ?? []),
    ]);
  }

  // The conversation omp saved for a managed session, along its current branch — what a wake's
  // `switch_session` reloads. Undefined with no file, or one that cannot be read.
  private async fileMessages(file: string | undefined): Promise<unknown[] | undefined> {
    if (!file) return undefined;
    try {
      return ompFileMessages(await readFile(file, "utf8"));
    } catch {
      return undefined;
    }
  }

  getTranscript(id: string): TranscriptEntry[] {
    const l = this.map.get(id);
    // Waiting for a slot: the history it has, then the message(s) it waits to send and the
    // «чекає на слот» notice. Without a Live there is no history yet — not the dormant notice,
    // whose «send a message» the operator has just done.
    const w = this.waiting.get(id);
    if (w) return this.withUndelivered(id, [...(l?.transcript ?? []), ...w.entries]);
    if (l) return this.withUndelivered(id, l.transcript);
    // Dormant: in the registry but no live process (e.g. after an api restart).
    const s = this.registry.getSession(id);
    // A form kept through the restart: the log says why it is there, not «send a message».
    const kept = this.kept.get(id);
    if (s && kept) return this.withUndelivered(id, [this.keptNotice(kept)]);
    // Nor when a message was sent and did not go.
    if (s?.undelivered && s.status !== "merged") return this.undeliveredEntries(s);
    // A research starts its child with its first message (createChat): before it, an empty log.
    if (s?.kind === "chat" && !s.ompSessionFile && s.status !== "merged") return [];
    if (s) {
      // Synthesised on every read, never appended to a transcript, so a fixed id is enough.
      const dormant: Notice =
        s.status === "merged"
          ? {
              text: "Сесію завершено — worktree прибрано, гілка лишилась. Натисни «↻ Відновити» вгорі, щоб підняти worktree і продовжити.",
              code: "session_dormant_merged",
            }
          : {
              text: "Сесія неактивна. Надішли повідомлення, щоб відновити її та підтягнути історію.",
              code: "session_dormant_inactive",
            };
      return [{ kind: "notice", id: "dormant", at: Date.now(), level: "info", text: dormant.text, code: dormant.code }];
    }
    return [];
  }

  // Full tool output on demand. A miss means the FIFO cache dropped it (or the API
  // restarted) — the UI says so rather than pretending the output was empty.
  getToolDetail(id: string, callId: string): { lines: ToolLine[]; totalLines: number } {
    const lines = this.toolDetails.get(id, callId);
    if (!lines) throw new GoneException({ code: "tool_output_gone", message: "вивід більше недоступний" } satisfies ApiErrorBody);
    return { lines, totalLines: lines.length };
  }

  // One subagent's transcript, rendered through the SAME reducer as the main one. The full
  // tool output is filed under the PARENT session id — the subagent has no socket of its own,
  // and its call ids don't collide with the parent's — so KToolRow's on-demand detail fetch
  // (GET /sessions/:id/tools/:callId) resolves.
  async getSubagentTranscript(sessionId: string, subagentId: string): Promise<TranscriptEntry[]> {
    const l = this.map.get(sessionId);
    if (!l) throw new GoneException("сесія неактивна — підагентів не видно");
    const page = await l.rpc.getSubagentMessages({ subagentId });
    const { entries, full, shots } = messagesToTranscript(page.messages ?? []);
    // Filed under the parent too, for the same reason as the tool output.
    this.keepShots(sessionId, shots);
    for (const [callId, lines] of full) this.toolDetails.put(sessionId, callId, lines);
    return entries;
  }

  private subagentList(l: Live): SubagentNode[] {
    const rows = [...(l.subagents?.values() ?? [])];
    return rows.sort((a, b) => (a.index ?? 0) - (b.index ?? 0) || a.id.localeCompare(b.id));
  }

  // Re-fan the tree only when it actually changed: a progress-frame burst that moves no field
  // must not push an identical list to every socket.
  private emitSubagents(id: string, l: Live): void {
    const list = this.subagentList(l);
    const sig = JSON.stringify(list);
    if (sig === l.subagentsSig) return;
    l.subagentsSig = sig;
    this.events.next({ type: "subagents_update", sessionId: id, subagents: list });
  }

  // Fire-and-forget registry snapshot, coalesced to one in-flight round-trip per session with a
  // single trailing refresh, so streamed progress frames cost at most one `getSubagents` each.
  private refreshSubagents(id: string): void {
    const l = this.map.get(id);
    if (!l) return;
    if (this.subagentRefreshing.has(id)) { this.subagentPending.add(id); return; }
    this.subagentRefreshing.add(id);
    void l.rpc
      .getSubagents()
      .then((rows) => { this.mergeRegistry(l, rows); this.emitSubagents(id, l); })
      .catch(() => {})
      .finally(() => {
        this.subagentRefreshing.delete(id);
        if (this.subagentPending.delete(id)) this.refreshSubagents(id);
      });
  }

  // Merge the omp registry's subagent snapshot (id/index/status/agent, and whatever else a row
  // carries) into the tree; tokens/duration/tool count arrive later from the `task` tool
  // details. `parentId` comes from a dotted id (`Parent.Child`).
  private mergeRegistry(l: Live, rows: SubagentInfo[]): void {
    const map = l.subagents ?? (l.subagents = new Map());
    for (const r of rows) {
      if (typeof r?.id !== "string") continue;
      const node = map.get(r.id) ?? { id: r.id };
      if (typeof r.index === "number") node.index = r.index;
      if (typeof r.status === "string") node.status = r.status;
      const agent = r["agent"]; if (typeof agent === "string") node.agent = agent;
      const model = r["model"]; if (typeof model === "string") node.model = model;
      const tokens = r["tokens"]; if (typeof tokens === "number") node.tokens = tokens;
      const durationMs = r["durationMs"]; if (typeof durationMs === "number") node.durationMs = durationMs;
      const toolCalls = r["toolCalls"]; if (typeof toolCalls === "number") node.toolCalls = toolCalls;
      const description = r["description"]; if (typeof description === "string") node.description = description;
      const task = r["task"]; if (typeof task === "string") node.task = task;
      if (node.parentId === undefined && r.id.includes(".")) node.parentId = r.id.slice(0, r.id.lastIndexOf("."));
      map.set(r.id, node);
    }
  }

  // Merge a finished `task` tool's per-subagent SingleResult[] (result.details.results): the
  // documented shape carrying tokens, duration, resolved model and the one-line label.
  private mergeTaskDetails(l: Live, details: Record<string, unknown> | undefined): void {
    const results = details?.["results"];
    if (!Array.isArray(results)) return;
    const map = l.subagents ?? (l.subagents = new Map());
    for (const raw of results) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== "string") continue;
      const node = map.get(r.id) ?? { id: r.id };
      if (typeof r.agent === "string") node.agent = r.agent;
      if (typeof r.resolvedModel === "string") node.model = r.resolvedModel;
      if (typeof r.description === "string") node.description = r.description;
      if (typeof r.task === "string") node.task = r.task;
      if (typeof r.tokens === "number") node.tokens = r.tokens;
      if (typeof r.durationMs === "number") node.durationMs = r.durationMs;
      if (node.parentId === undefined && r.id.includes(".")) node.parentId = r.id.slice(0, r.id.lastIndexOf("."));
      if (typeof r.exitCode === "number") node.status = r.exitCode === 0 ? (r.aborted === true ? "aborted" : "done") : "error";
      map.set(r.id, node);
    }
  }

  // ── «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md) ───────────────────────────
  //
  // A turn the plan's usage limit cut rests at `paused_limit`: it holds no slot, ends no minion or
  // scheduled run, and keeps its PR flags. limitTick continues every due session with
  // LIMIT_RESUME_PROMPT through deliver, in the order they paused, so the slot queue grants them in
  // that order; any delivery into the session ends its pause (deliverNow).

  // The terminal turn of `row` stopped on the limit: settle it paused, freeze its clocks, and say
  // when it goes on. `hold` (decisions 5 and 7): the switch is off, or LIMIT_AUTO_RESUME_MAX
  // automatic continues ran in a row.
  private pauseOnLimit(id: string, l: Live, row: Session, stop: LimitStop): void {
    const now = Date.now();
    const hold: LimitHold | undefined = !this.registry.getLimitPauseSettings().autoResume
      ? "setting"
      : (row.limitResumes ?? 0) >= LIMIT_AUTO_RESUME_MAX
        ? "cap"
        : undefined;
    const resumeAt = stop.retryAfterMs === undefined ? now + LIMIT_RESUME_FALLBACK_MS : Math.max(now, stop.at + stop.retryAfterMs);
    const pause: LimitPause = { resumeAt: new Date(resumeAt).toISOString(), pausedAt: new Date(now).toISOString(), ...(hold ? { hold } : {}) };
    l.state = { status: "paused_limit" };
    l.live.status = "paused_limit";
    this.registry.updateSession(id, { status: "paused_limit" });
    this.registry.setLimitPause(id, pause);
    this.freezeClocks(id);
    void this.announceLimitPause(id, pause, stop.retryAfterMs === undefined).catch((err: unknown) =>
      console.warn(`[supervisor] usage-limit pause of session ${id} not announced: ${(err as Error).message}`),
    );
  }

  // Without the provider's own wait, the plan's windows say when the limit resets (decision 3).
  // Then the log and a scheduled run hear the time — once, when it is final.
  private async announceLimitPause(id: string, first: LimitPause, refine: boolean): Promise<void> {
    let pause = first;
    if (refine) {
      const at = await this.planResetAt();
      const row = this.registry.getSession(id);
      // A message or a stop meanwhile ended this pause.
      if (!row?.limitPause || row.limitPause.pausedAt !== first.pausedAt) return;
      pause = row.limitPause;
      if (at !== undefined) {
        pause = { ...pause, resumeAt: new Date(at).toISOString() };
        this.registry.setLimitPause(id, pause);
        this.pushUpdate(id);
      }
    }
    if (this.map.has(id)) this.appendEntry(id, this.limitNotice(pause));
    const run = this.scheduleRuns.get(id);
    if (run && !run.starting) this.scheduleRunPauses.next({ sessionId: id, scheduleId: run.scheduleId, resumeAt: pause.resumeAt, auto: !pause.hold });
  }

  // The latest reset among the plan windows `omp usage` reports as used up (≥ 99 %): the limit
  // lifts only once all of them have reset.
  private async planResetAt(): Promise<number | undefined> {
    const plan = await this.usage?.subscription();
    const now = Date.now();
    let latest: number | undefined;
    for (const p of plan?.providers ?? [])
      for (const w of p.windows) {
        const at = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
        if (w.usedPercent >= 99 && at > now && (latest === undefined || at > latest)) latest = at;
      }
    return latest;
  }

  private limitNotice(pause: LimitPause): TranscriptEntry {
    const time = limitClock(new Date(pause.resumeAt));
    if (pause.hold === "cap")
      return this.noticeEntry(
        {
          text: `Хід зупинив ліміт плану (скидання о ${time}). Автопродовжень уже було ${LIMIT_AUTO_RESUME_MAX} поспіль — далі продовж сам: напиши агенту або натисни «Продовжити зараз».`,
          code: "usage_limit_paused_cap",
          params: { time, max: LIMIT_AUTO_RESUME_MAX },
        },
        "warn",
      );
    if (pause.hold === "setting")
      return this.noticeEntry(
        { text: `Хід зупинив ліміт плану (скидання о ${time}). Автопродовження вимкнено в налаштуваннях — напиши агенту, щоб продовжити.`, code: "usage_limit_paused_off", params: { time } },
        "warn",
      );
    return this.noticeEntry({ text: `Хід зупинив ліміт плану. Агент сам продовжить роботу о ${time}.`, code: "usage_limit_paused", params: { time } }, "warn");
  }

  // Continue a paused session: limitTick's (`auto`) or the operator's «Продовжити зараз», a human's
  // action, after which the automatic continues count from zero (decisions 4-6). Kermanych's own
  // prompt through deliver, not sendAsKermanych: a «Петля після ПР» turn the limit cut stays the
  // loop's, and a «Посіпака» run stays unattended.
  async continueAfterLimit(id: string, by: "auto" | "operator"): Promise<Session> {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    if (row.status !== "paused_limit" || !row.limitPause || this.waiting.has(id) || this.limitResuming.has(id))
      throw new Error("session is not paused on the usage limit");
    this.limitResuming.add(id);
    try {
      const n = by === "auto" ? (row.limitResumes ?? 0) + 1 : 0;
      this.registry.setLimitResumes(id, n);
      const notice: Notice =
        by === "auto"
          ? { text: `Ліміт плану скинувся — Керманич продовжує роботу (${n} з ${LIMIT_AUTO_RESUME_MAX} автопродовжень поспіль).`, code: "usage_limit_resumed", params: { n, max: LIMIT_AUTO_RESUME_MAX } }
          : { text: "Продовжено на твою команду.", code: "usage_limit_resumed_now" };
      await this.deliver(id, LIMIT_RESUME_PROMPT, "prompt", undefined, false, undefined, { notice });
    } finally {
      this.limitResuming.delete(id);
    }
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.merge(s);
  }

  // «Скасувати автопродовження» (decision 6): the session stays paused and waits for the operator;
  // a continue already waiting for a slot is taken off the queue.
  cancelLimitResume(id: string): Session {
    const row = this.registry.getSession(id);
    if (!row) throw new Error("session not found");
    if (row.status !== "paused_limit" || !row.limitPause) throw new Error("session is not paused on the usage limit");
    this.unpark(id);
    if (!row.limitPause.hold) this.holdLimitPause(id, row.limitPause);
    this.drainSlots();
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    return this.merge(s);
  }

  private holdLimitPause(id: string, pause: LimitPause): void {
    this.registry.setLimitPause(id, { ...pause, hold: "cancelled" });
    if (this.map.has(id))
      this.appendEntry(id, this.noticeEntry({ text: "Автопродовження скасовано — напиши агенту, коли захочеш продовжити.", code: "usage_limit_cancelled" }));
    // A scheduled run nothing will continue is skipped now (decision 9).
    const run = this.scheduleRuns.get(id);
    if (run && !run.starting) this.scheduleRunPauses.next({ sessionId: id, scheduleId: run.scheduleId, resumeAt: pause.resumeAt, auto: false });
    this.pushUpdate(id);
  }

  // Every paused session whose limit has reset, continued in the order they paused (decision 4).
  // Each continue claims its slot synchronously, so the queue keeps that order.
  private limitTick(now = Date.now()): void {
    if (this.destroyed) return;
    const due = this.registry.listActiveSessions().flatMap((s) =>
      s.status === "paused_limit" &&
      s.limitPause &&
      !s.limitPause.hold &&
      Date.parse(s.limitPause.resumeAt) + LIMIT_RESUME_GRACE_MS <= now &&
      !this.waiting.has(s.id) &&
      !this.limitResuming.has(s.id)
        ? [{ id: s.id, pausedAt: s.limitPause.pausedAt }]
        : [],
    );
    for (const { id } of due.sort((a, b) => a.pausedAt.localeCompare(b.pausedAt)))
      void this.continueAfterLimit(id, "auto").catch((err: unknown) =>
        console.warn(`[supervisor] could not continue session ${id} after the usage limit: ${(err as Error).message}`),
      );
  }

  // The session ends while paused (stop, finish, retirement): nothing continues it, and the clocks
  // it froze are gone with it. True when it was paused.
  private dropLimitPause(id: string): boolean {
    const row = this.registry.getSession(id);
    if (row?.limitPause) this.registry.setLimitPause(id, undefined);
    const minion = this.minionRuns.get(id);
    if (minion) {
      minion.frozen = undefined;
      this.saveMinionRun(id);
    }
    const scheduled = this.scheduleRuns.get(id);
    if (scheduled) {
      scheduled.capLeft = undefined;
      this.saveScheduleRun(id);
    }
    return row?.status === "paused_limit";
  }

  // The time caps of a minion or scheduled run stand still while the plan's limit holds the turn
  // (decisions 9-10): what is left of them is kept, and thawClocks arms it again.
  private freezeClocks(id: string): void {
    const now = Date.now();
    const minion = this.minionRuns.get(id);
    if (minion && (minion.capTimer || minion.graceTimer)) {
      const frozen = {
        ...(minion.capTimer && minion.capDeadline !== undefined ? { cap: Math.max(0, minion.capDeadline - now) } : {}),
        ...(minion.graceTimer && minion.graceDeadline !== undefined ? { grace: Math.max(0, minion.graceDeadline - now) } : {}),
      };
      this.clearMinionClock(minion);
      minion.frozen = frozen;
      this.saveMinionRun(id);
    }
    const scheduled = this.scheduleRuns.get(id);
    if (scheduled?.capTimer && scheduled.capDeadline !== undefined) {
      scheduled.capLeft = Math.max(0, scheduled.capDeadline - now);
      clearTimeout(scheduled.capTimer);
      scheduled.capTimer = undefined;
      this.saveScheduleRun(id);
    }
  }

  private thawClocks(id: string): void {
    const minion = this.minionRuns.get(id);
    if (minion?.frozen) {
      const { cap, grace } = minion.frozen;
      minion.frozen = undefined;
      if (cap !== undefined) this.startMinionClock(id, cap);
      if (grace !== undefined && !minion.attended) this.startMinionGrace(id, minion, grace);
      this.saveMinionRun(id);
    }
    const scheduled = this.scheduleRuns.get(id);
    if (scheduled?.capLeft !== undefined) {
      const left = scheduled.capLeft;
      scheduled.capLeft = undefined;
      this.startScheduleClock(id, left);
    }
  }

  // ── «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md) ─────
  //
  // A row's `turnOpenAt` is set while a turn runs (onRpcEvent; a native row's by
  // NativeSessionService as the app goes down). Still set when the api starts, it marks a turn the
  // restart cut. resumeCutTurns puts each one on the slot queue ahead of the restored waiters, and
  // continueCutTurn wakes the session and sends it RESTART_RESUME_PROMPT — at most
  // RESTART_RESUME_MAX times in a row. One that is not continued rests at `stopped` with the reason
  // on the row (`restartHold`), which the log shows when the session is opened.

  // The turn of this session has ended, or will never be continued: the row's mark goes.
  private closeTurn(id: string): void {
    const l = this.map.get(id);
    if (l) l.turnOpen = false;
    this.registry.setTurnOpen(id, undefined);
  }

  // The session's last turn is unfinished: why, on the row, so every wake rests it at `stopped`
  // (restAfterWake) and its log says so (restartCutNotice). `reason`: what a child that died, or the
  // provider that failed, said.
  private holdTurn(id: string, hold: RestartHold, reason?: string): void {
    this.registry.setRestartHold(id, hold);
    if (reason) this.holdReasons.set(id, reason);
    else this.holdReasons.delete(id);
  }

  // …until a message goes in or a turn runs.
  private releaseHold(id: string): void {
    this.holdReasons.delete(id);
    if (this.registry.getSession(id)?.restartHold) this.registry.setRestartHold(id, undefined);
  }

  // An error of the model's provider ended the turn (docs/specs/2026-12-31-stop-session-on-provider-error.md):
  // omp has retried as often as it saw fit, so the session rests at `stopped` until the operator goes
  // on, its PR flags armed for that turn. The unattended work behind it ends the way a death ends it:
  // the minion or scheduled run has failed, and a reviewer's check goes on without a review.
  private failTurn(id: string, l: Live, error: TurnError): void {
    l.replyAsk = undefined;
    this.holdTurn(id, "failed", error.reason);
    this.settleStopped(id);
    this.appendEntry(id, this.noticeEntry(this.holdNotice(id, "failed"), "warn"));
    const reason = error.reason ?? TURN_ERROR_UNKNOWN;
    this.onMinionDeath(id, reason, false, true);
    this.endScheduleRun(id, { outcome: "failed", detail: reason });
    const checked = this.checkOf.get(id);
    if (checked) void this.endCheck(checked, "failed", { reason: "reviewer_error", detail: reason });
  }

  // The provider's words outlive the app in omp's own history: a `failed` row whose reason this
  // process does not know takes it from the history its log is built of. True when it did.
  private recallTurnError(id: string, messages: readonly unknown[]): boolean {
    if (this.holdReasons.has(id) || this.registry.getSession(id)?.restartHold !== "failed") return false;
    const reason = turnErrorOf((messages as readonly LimitStopMessage[]).findLast((m) => m.role === "assistant"))?.reason;
    if (reason) this.holdReasons.set(id, reason);
    return reason !== undefined;
  }

  // What becomes of a turn the restart cut. `resume`: Kermanych continues it. A hold: it is not
  // continued, and the session waits for the operator. `drop`: there is nothing to continue — the
  // session is finished or hidden, its conversation was never saved, its backend is gone, or it is
  // a «Тестування» run, which TestingService ends itself. Undefined when the row holds no cut turn.
  // Pure in the row and the switch: ScheduleService asks before the cut turns are collected, and
  // must hear what they are then collected by.
  private cutTurnOf(s: Session, autoResume = this.registry.getRestartResumeSettings().autoResume): "resume" | "drop" | RestartHold | undefined {
    if (!s.turnOpenAt) return undefined;
    if (s.archived || s.status === "merged" || s.status === "backlog" || s.testRun || this.managedClaude(s)) return "drop";
    // The conversation a wake reloads: omp's session file, a native claude's or codex's session id.
    const harness: NativeHarness = s.native ? (s.runtime ?? "omp") : "omp";
    if (!(harness === "omp" ? s.ompSessionFile : s.ompSessionId)) return "drop";
    if (!autoResume) return "setting";
    return (s.restartResumes ?? 0) >= RESTART_RESUME_MAX ? "cap" : "resume";
  }

  // Whether a scheduled run's session goes on by itself after this start, so ScheduleService keeps
  // the run instead of failing it (decision 10): its launch still waits for a slot
  // (restoreSlotQueue replays it), the plan's usage limit paused it and its continue is due
  // (limitTick), or the restart cut its turn and Kermanych continues that.
  scheduledRunGoesOn(id: string): boolean {
    const s = this.registry.getSession(id);
    if (!s?.schedule || this.retiring.has(id)) return false;
    if (s.status === "queued" && (s.pendingPrompt !== undefined || (!s.ompSessionFile && (!s.worktree || !!s.worktreePath)))) return true;
    if (s.status === "paused_limit" && s.limitPause && !s.limitPause.hold) return true;
    return this.cutTurnOf(s) === "resume";
  }

  // The api listens: every turn the restart cut joins the slot queue in the order the turns
  // started, ahead of the sessions restoreSlotQueue put there — they held their slots before the
  // restart — or is settled for good.
  private resumeCutTurns(): void {
    const autoResume = this.registry.getRestartResumeSettings().autoResume;
    // A turn that waited on a kept form or step is not continued: the operator's answer goes on with it.
    const cut = this.registry.listSessions().flatMap((s) => (s.turnOpenAt && !this.retiring.has(s.id) && !this.kept.has(s.id) ? [{ s, at: Date.parse(s.turnOpenAt) }] : []));
    for (const { s, at } of cut.sort((a, b) => a.at - b.at)) {
      // A message already waits on the row, and restoreSlotQueue replays it: that is what the
      // turn goes on with. A waiting message is a human's, so the continues count from zero.
      if (this.waiting.has(s.id)) {
        if (s.restartResumes) this.registry.setRestartResumes(s.id, 0);
        continue;
      }
      const fate = this.cutTurnOf(s, autoResume);
      if (fate === "resume") this.park(s.id, () => this.continueCutTurn(s.id), undefined, at, this.background(s.id), true);
      else if (fate === "drop") this.closeTurn(s.id);
      else if (fate) this.holdCutTurn(s, fate);
    }
  }

  // A cut turn nothing continues (decision 8): the session rests at `stopped` — never `done`, the
  // work is not finished — with the reason on the row for the log (restartCutNotice). A «Посіпака»
  // run in flight ends the way the operator's stop ends it.
  private holdCutTurn(s: Session, hold: RestartHold): void {
    void this.endMinionRun(s.id).catch((err: unknown) => console.warn(`[supervisor] minion run of session ${s.id} not ended: ${(err as Error).message}`));
    this.closeTurn(s.id);
    this.holdTurn(s.id, hold);
    if (s.status !== "stopped") this.registry.updateSession(s.id, { status: "stopped" });
    this.pushUpdate(s.id);
  }

  // The slot is granted: wake the session and tell it to go on (decision 4). Kermanych's own prompt
  // through deliverNow, not the operator's message: no trigger or helper runs, and a «Посіпака» or
  // scheduled run stays unattended. A native harness is started on its saved conversation with it.
  private async continueCutTurn(id: string): Promise<void> {
    const row = this.registry.getSession(id);
    // Stopped, finished or deleted while it waited.
    if (!row?.turnOpenAt) return;
    const n = (row.restartResumes ?? 0) + 1;
    // A session that would not wake is settled by replayFailed: nothing tries again. Cut short by the
    // app quitting again, the mark stays and the next start tries once more.
    await this.deliverNow(row, RESTART_RESUME_PROMPT, "prompt", undefined, false, {
      notice: {
        text: `Керманич перезапустився посеред ходу — агент продовжує роботу (${n} з ${RESTART_RESUME_MAX} автопродовжень поспіль).`,
        code: "restart_resumed",
        params: { n, max: RESTART_RESUME_MAX },
      },
    });
    this.registry.setRestartResumes(id, n);
    // A native harness reports its own turns, and its row is marked only as the app goes down:
    // the continue is in, so that mark has done its work.
    if (row.native) this.closeTurn(id);
  }

  // What the log says of an unfinished turn (decision 8): one the restart cut and nothing continued,
  // one whose child died, one the operator restarted, one the provider's error ended. Synthesised
  // where the log is built — after a wake's rehydrate, after a native session's history — so a fixed
  // id is enough; the live log of a failed turn gets its own row at once (failTurn).
  private restartCutNotice(id: string, hold: RestartHold): TranscriptEntry {
    const notice = this.holdNotice(id, hold);
    return { kind: "notice", id: "restart-cut", at: this.stamp(), level: "warn", text: notice.text, code: notice.code, ...(notice.params ? { params: notice.params } : {}) };
  }

  private holdNotice(id: string, hold: RestartHold): Notice {
    const next = "напиши агенту або натисни «Продовжити».";
    switch (hold) {
      case "cap":
        return {
          text: `Перезапуск Керманича обірвав цей хід. Автопродовжень після перезапуску вже було ${RESTART_RESUME_MAX} поспіль — ${next}`,
          code: "restart_cut_cap",
          params: { max: RESTART_RESUME_MAX },
        };
      case "setting":
        return { text: `Перезапуск Керманича обірвав цей хід. Автопродовження вимкнено в налаштуваннях — ${next}`, code: "restart_cut_off" };
      case "died": {
        const reason = this.holdReasons.get(id);
        const text = `Процес агента завершився посеред ходу й обірвав його — ${next}`;
        return reason ? { text: `${text} Причина: ${reason}`, code: "turn_died_reason", params: { reason } } : { text, code: "turn_died" };
      }
      case "failed": {
        const reason = this.holdReasons.get(id);
        const text = `Хід обірвала помилка провайдера моделі — ${next}`;
        return reason ? { text: `${text} Помилка: ${reason}`, code: "turn_failed_reason", params: { reason } } : { text, code: "turn_failed" };
      }
      case "restarted":
        return { text: `Агента перезапущено посеред ходу, хід не закінчено — ${next}`, code: "turn_restarted" };
      case "unfinished":
        return { text: `Останній хід обірвався й не закінчений — ${next}`, code: "turn_unfinished" };
    }
  }

  // The unattended runs the previous process left on their rows (run-state.ts; decisions 9-10): a
  // «Посіпака» run is back where it was in its protocol, and a scheduled run ScheduleService still
  // holds `running` is in flight again — unattended, behind the operator in the slot queue, under
  // its time cap. What a clock had left when the app went down is kept frozen, the way a pause on
  // the plan's usage limit keeps it: the delivery that goes on with the run arms it (thawClocks).
  private restoreRuns(): void {
    const states = this.registry.runStates();
    const rows = new Map(this.registry.listSessions().map((s) => [s.id, s]));
    const cutAt = (s: Session) => {
      const at = Date.parse(s.lastActivityAt ?? "");
      return Number.isFinite(at) ? at : Date.now();
    };
    for (const [id, raw] of states) {
      const s = rows.get(id);
      const state = readRunState(raw);
      if (!s?.minion || s.status === "merged" || state?.kind !== "minion" || this.minionRuns.has(id)) continue;
      const { kind: _kind, capDeadline, graceDeadline, frozen, ...run } = state;
      const cap = frozen ? frozen.cap : clockLeft(capDeadline, cutAt(s));
      const grace = frozen ? frozen.grace : clockLeft(graceDeadline, cutAt(s));
      this.minionRuns.set(id, {
        ...run,
        ...(cap !== undefined || grace !== undefined ? { frozen: { ...(cap !== undefined ? { cap } : {}), ...(grace !== undefined ? { grace } : {}) } } : {}),
      });
    }
    for (const run of this.registry.listRunningScheduleRuns()) {
      const s = run.sessionId ? rows.get(run.sessionId) : undefined;
      if (!s?.schedule || s.status === "merged" || this.scheduleRuns.has(s.id)) continue;
      const state = readRunState(states.get(s.id));
      const capLeft = state?.kind === "schedule" ? (state.capLeft ?? clockLeft(state.capDeadline, cutAt(s))) : undefined;
      this.scheduleRuns.set(s.id, { scheduleId: run.scheduleId, ...(capLeft !== undefined ? { capLeft } : {}) });
    }
  }

  // The durable half of an unattended run goes to its row whenever it moves. Not for a launch
  // that has not returned (it may still be undone with its row), and not while the app quits: the
  // timers are cleared on the way out, and the row must keep what the run looked like until then.
  private saveRunState(id: string, run: MinionRun | ScheduledRun, state: MinionRunState | ScheduledRunState): void {
    if (run.starting || this.destroyed) return;
    const json = JSON.stringify(state);
    if (json === run.saved) return;
    run.saved = json;
    this.registry.setRunState(id, json);
  }

  private saveMinionRun(id: string): void {
    const run = this.minionRuns.get(id);
    if (!run) return;
    this.saveRunState(id, run, {
      kind: "minion",
      phase: run.phase,
      ...(run.verdict ? { verdict: run.verdict } : {}),
      ...(run.attended ? { attended: true } : {}),
      ...(run.docsSent ? { docsSent: true } : {}),
      ...(run.reviewed ? { reviewed: true } : {}),
      ...(run.checkId ? { checkId: run.checkId } : {}),
      ...(run.capped ? { capped: true } : {}),
      ...(run.takeover ? { takeover: true } : {}),
      ...(run.capTimer && run.capDeadline !== undefined ? { capDeadline: run.capDeadline } : {}),
      ...(run.graceTimer && run.graceDeadline !== undefined ? { graceDeadline: run.graceDeadline } : {}),
      ...(run.frozen ? { frozen: run.frozen } : {}),
    });
  }

  private saveScheduleRun(id: string): void {
    const run = this.scheduleRuns.get(id);
    if (!run) return;
    this.saveRunState(id, run, {
      kind: "schedule",
      ...(run.capTimer && run.capDeadline !== undefined ? { capDeadline: run.capDeadline } : {}),
      ...(run.capLeft !== undefined ? { capLeft: run.capLeft } : {}),
    });
  }

  // ── Scheduled runs (docs/specs/2026-11-06-scheduled-tasks.md) ───────────────────────────────
  //
  // A scheduled run in a project analyses and answers in one turn (decision 2). Its end — the
  // turn settling, the child dying, the time cap, the operator stepping in — is told once on
  // scheduleRunEnd$; ScheduleService records it and calls retireScheduledRun (decision 10).

  private forgetScheduleRun(id: string): void {
    const run = this.scheduleRuns.get(id);
    if (!run) return;
    clearTimeout(run.capTimer);
    this.scheduleRuns.delete(id);
    // A run forgotten because the app is quitting is still the row's: the next start rebuilds it.
    if (!this.destroyed) this.registry.setRunState(id, undefined);
  }

  // Once per run: whatever comes second (the child's exit after the cap, a stop after the end)
  // finds nothing. A run whose launch has not returned yet ends through the launch's throw.
  private endScheduleRun(id: string, end: Omit<ScheduleRunEnd, "sessionId" | "scheduleId">): void {
    const run = this.scheduleRuns.get(id);
    if (!run || run.starting) return;
    this.forgetScheduleRun(id);
    this.scheduleEnds.next({ sessionId: id, scheduleId: run.scheduleId, ...end });
  }

  // The turn settled: its final reply is the answer, whose first line is the summary.
  private onScheduleTurnEnd(id: string, transcript: readonly TranscriptEntry[]): void {
    const answer = finalReply(transcript);
    this.endScheduleRun(id, { outcome: "done", ...(answer ? { answer: answer.text } : {}) });
  }

  // «Посіпака»'s time cap, from the spawn: past it the run has failed, and its retirement stops
  // the child. `ms`: what is left of it after a pause on the plan's usage limit.
  private startScheduleClock(id: string, ms = MINION_TIME_CAP_MS): void {
    const run = this.scheduleRuns.get(id);
    if (!run) return;
    clearTimeout(run.capTimer);
    run.capDeadline = Date.now() + ms;
    run.capTimer = setTimeout(() => this.endScheduleRun(id, { outcome: "timeout" }), ms);
    run.capTimer.unref();
    this.saveScheduleRun(id);
  }

  // Decision 10: the run committed nothing, so its worktree and temporary branch go, and the
  // session keeps its row and transcript, retired as after «Завершити» — reopenSession forks a
  // fresh worktree off the base for a follow-up. No commit and no documentation gate: there is
  // nothing to keep. Never throws; a tree git refuses to remove is logged and left. From its first
  // line nothing starts the session again: its turn, if the app's restart cut one, is not
  // continued, and a launch of it still on the row is not replayed (`retiring`).
  async retireScheduledRun(id: string): Promise<void> {
    const s = this.registry.getSession(id);
    if (!s) return;
    this.retiring.add(id);
    try {
      this.forgetScheduleRun(id);
      this.dropLimitPause(id);
      this.closeTurn(id);
      this.unpark(id);
      await this.queueTaskReport(id, this.map.get(id)?.transcript);
      await this.preview?.retire(id).catch(() => {});
      await this.setup?.stop(id);
      const l = this.map.get(id);
      if (l) {
        l.live.status = "stopped";
        this.stopPoll(l);
        await l.rpc.stop().catch(() => {});
        this.map.delete(id);
        this.toolDetails.dropSession(id);
        this.skillLabels.delete(id);
      }
      // Every repository's tree and temporary branch: a run over several projects worked in each.
      const g = this.registry.listProjects().find((p) => p.id === s.projectId);
      const trees = [...(g?.localRepoPath ? [{ repoPath: g.localRepoPath, worktreePath: s.worktreePath }] : []), ...this.linkedRepos(s).repos.map(({ repo, project }) => ({ repoPath: project.localRepoPath, worktreePath: repo.worktreePath }))];
      if (s.worktree) {
        const warn = (err: unknown) => console.warn(`[supervisor] retiring scheduled run ${id}: ${(err as Error).message}`);
        for (const tree of trees) {
          if (tree.worktreePath) await this.worktree.removeWorktree(tree.repoPath, tree.worktreePath).catch(warn);
          if (s.branch) await this.worktree.removeBranch(tree.repoPath, s.branch).catch(warn);
        }
      }
      const extraRepos = s.extraRepos?.map((r) => ({ ...r, worktreePath: "" }));
      if (this.registry.getSession(id)) this.registry.updateSession(id, { status: "merged", worktreePath: "", ...(extraRepos ? { extraRepos } : {}) });
    } finally {
      this.retiring.delete(id);
    }
    this.pushUpdate(id);
    this.drainSlots();
  }

  // ── «Посіпака» runs (docs/specs/2026-10-23-minion-auto-run.md, decisions 9-10) ─────────────
  //
  // A minion run works its card, reports a verdict through `report_outcome`, and Kermanych acts
  // on that verdict when the turn ends: `ready` → one «Доповнити документацію» turn when the
  // gate fails → «Створити ПР» → `in_review` with the PR; `needs_decision`, no verdict, a PR turn
  // without a PR, the time cap, a dead child → `in_review` (or `error`) with the reason. Every
  // result is persisted on the row, sent to the card's session report and told to MinionService
  // (minionResult$), which counts the failures and pauses.

  // The run of a minion session. One whose row carries no state — a run of an older build — starts
  // over at `work`, attended: nobody knows when it was spawned, and the operator is the one to act.
  // The others were rebuilt at start (restoreRuns).
  private minionRun(id: string): MinionRun | undefined {
    let run = this.minionRuns.get(id);
    if (!run && this.registry.getSession(id)?.minion) {
      run = { phase: "work", attended: true };
      this.minionRuns.set(id, run);
    }
    return run;
  }

  private forgetMinionRun(id: string): void {
    const run = this.minionRuns.get(id);
    if (!run) return;
    // A branch check or a docs or PR turn on its way holds this object: it must not go ahead.
    run.advancing = false;
    this.clearMinionClock(run);
    this.minionRuns.delete(id);
    if (!this.destroyed) this.registry.setRunState(id, undefined);
  }

  private clearMinionClock(run: MinionRun): void {
    clearTimeout(run.capTimer);
    clearTimeout(run.graceTimer);
    run.capTimer = undefined;
    run.graceTimer = undefined;
    run.frozen = undefined;
  }

  // report_outcome accepted a verdict: it waits for the end of the turn. The first one ends the
  // clock of the work, and the rest of that turn gets the cap of a turn after the verdict
  // (docs/specs/2026-12-31-post-verdict-time-caps.md). Any other report moves no clock.
  private onMinionVerdict(id: string, report: MinionVerdictReport): void {
    const run = this.minionRun(id);
    if (!run) return;
    const first = run.phase === "work" && !run.verdict;
    run.verdict = report;
    if (first) this.startMinionClock(id, MINION_TURN_CAP_MS);
    this.saveMinionRun(id);
  }

  // `ms`: what is left of the cap after a pause on the plan's usage limit.
  private startMinionClock(id: string, ms = MINION_TIME_CAP_MS): void {
    const run = this.minionRuns.get(id);
    if (!run || run.attended) return;
    this.clearMinionClock(run);
    run.capDeadline = Date.now() + ms;
    run.capTimer = setTimeout(() => void this.minionTimeCap(id), ms);
    run.capTimer.unref();
    this.saveMinionRun(id);
  }

  // Every turn Kermanych starts after the verdict — the answer to «Ревізор»'s findings, the docs,
  // the PR — has a cap of its own (docs/specs/2026-12-31-post-verdict-time-caps.md), from the message
  // that starts it (deliverNow) to its end. A message into a turn whose clock runs moves nothing. The
  // work has one here only once its verdict is in: a run an older build saved has the verdict and no clock.
  private startMinionTurnClock(id: string): void {
    const run = this.minionRuns.get(id);
    if (!run || (run.phase === "work" && !run.verdict) || run.phase === "idle" || run.capTimer || run.graceTimer) return;
    this.startMinionClock(id, MINION_TURN_CAP_MS);
  }

  private startMinionGrace(id: string, run: MinionRun, ms = MINION_GRACE_MS): void {
    run.graceDeadline = Date.now() + ms;
    run.graceTimer = setTimeout(() => void this.minionAbort(id), ms);
    run.graceTimer.unref();
    this.saveMinionRun(id);
  }

  // The cap: tell the run to stop and report where it stands, the way the watchdog tells a
  // session — a steer into a running turn, a prompt otherwise — and stop the turn after the grace.
  private async minionTimeCap(id: string): Promise<void> {
    const run = this.minionRuns.get(id);
    if (!run) return;
    run.capTimer = undefined;
    this.saveMinionRun(id);
    const s = this.registry.getSession(id);
    if (!s || run.attended || run.phase === "idle") return;
    if (run.phase === "work" && !run.verdict) run.capped = true;
    this.startMinionGrace(id, run);
    await this.sendAsKermanych(id, MINION_TIME_CAP_PROMPT, this.turnRunning(s) ? "steer" : "prompt").catch((err: unknown) =>
      console.warn(`[supervisor] could not tell minion session ${id} its time is up: ${(err as Error).message}`),
    );
  }

  // Still working after the grace: the turn is stopped the way the reaper stops a settled
  // child — the row rests on review first, so the child's exit reads as a clean end, and the Live
  // stays for the operator, whose next message respawns it on the same conversation.
  private async minionAbort(id: string): Promise<void> {
    const run = this.minionRuns.get(id);
    if (!run) return;
    run.graceTimer = undefined;
    this.saveMinionRun(id);
    const { phase, verdict } = run;
    const row = this.registry.getSession(id);
    if (!row || run.attended || phase === "idle") return;
    const { result, effect } = phase === "pr" ? this.minionPrResult(id, run, row.prOpened === true, true, verdict) : this.minionCapResult(phase, verdict);
    run.phase = "idle";
    run.verdict = undefined;
    // The run goes to a person, so nothing follows the check whose findings it was answering.
    if (phase === "review") void this.endCheck(id, "cancelled", { reason: "stopped" });
    this.prAsked.delete(id);
    this.prTurns.delete(id);
    const l = this.map.get(id);
    if (l) {
      this.stopPoll(l);
      l.state = { status: "in_review" };
      l.live.status = "in_review";
      l.turnPending = false;
    }
    this.registry.updateSession(id, { status: "in_review" });
    const recorded = this.recordMinionResult(id, result, effect);
    if (l) await l.rpc.stop().catch(() => {});
    this.drainSlots();
    await recorded;
  }

  // The result of a run its time cap ended: a person decides, and the code names what it was doing.
  // In the work turn a verdict means the cap that follows it: the work's own ends at the first one.
  private minionCapResult(phase: Exclude<MinionPhase, "idle">, verdict?: MinionVerdictReport): Pick<MinionRunResult, "result" | "effect"> {
    const code = phase === "work" && verdict ? "verdict_time_cap" : TIME_CAP_CODES[phase];
    return { result: { outcome: "needs_decision", code, ...(verdict ? { reason: verdict.summary } : {}) }, effect: "failure" };
  }

  // The result of the PR turn, `late` when it reached its cap. A run that reached a time cap counts
  // as failed even when its PR opened (decision 9), and that PR is still its result.
  private minionPrResult(id: string, run: MinionRun, hasPr: boolean, late: boolean, verdict?: MinionVerdictReport): Pick<MinionRunResult, "result" | "effect"> {
    if (!hasPr) {
      if (late) return this.minionCapResult("pr", verdict);
      // The agent's own words, when it reported why the PR did not open, are the reason.
      return { result: { outcome: "needs_decision", code: "no_pr", ...(verdict ? { reason: verdict.summary } : {}) }, effect: "failure" };
    }
    const effect = run.capped || late ? "failure" : "success";
    // A blocker «Ревізор» left open hands the opened PR to a person (decision 9 of
    // docs/specs/2026-12-22-agent-team-workflow.md): the run did its work, so it is no failure.
    const check = run.checkId === this.checks.get(id)?.id ? this.checks.get(id) : undefined;
    const blockers = check ? unresolvedFindings(check.findings).filter((f) => f.severity === "blocker") : [];
    if (blockers.length) return { result: { outcome: "needs_decision", code: "review_blocker", reason: blockers.map((f) => f.title).join("; ") }, effect };
    return { result: { outcome: "pr" }, effect };
  }

  // The operator wrote to the run (`work`: its next verdict drives the same flow) or restarted
  // it (`idle`: the old child's exit is theirs, not a failed run). Either way no clock any more,
  // and nothing Kermanych was about to do after the last verdict (`advancing`) goes ahead.
  private attendMinionRun(id: string, phase: "work" | "idle" = "work"): void {
    const run = this.minionRun(id);
    if (!run) return;
    run.attended = true;
    run.phase = phase;
    run.advancing = false;
    this.clearMinionClock(run);
    this.saveMinionRun(id);
  }

  // At a minion turn's end, before the settle: whether the turn waits on a person (`review`),
  // whether the run goes on (`hold`: it settles `queued`, not `done`, so the card never flashes to
  // the closed lane and stays active for every machine while Kermanych checks the branch and
  // sends the docs or PR turn), and what to do once it has settled (`after`). Consumes the turn's
  // verdict.
  private onMinionTurnEnd(id: string, hasPr: boolean): { review: boolean; hold?: boolean; after: () => void } {
    const run = this.minionRun(id);
    if (!run) return { review: false, after: () => {} };
    const verdict = run.verdict;
    run.verdict = undefined;
    // The turn takes its clock along. A grace still running after the verdict: the turn reached its cap.
    const late = run.graceTimer !== undefined;
    this.clearMinionClock(run);
    const record = (result: MinionResult, effect: MinionRunResult["effect"]) => () => void this.recordMinionResult(id, result, effect);
    const hold = (next: () => Promise<void>) => {
      run.advancing = true;
      return { review: false, hold: true, after: () => void next() };
    };
    switch (run.phase) {
      // Waiting on a person already (a stopped or capped turn's late end): stay on review. A PR
      // the operator opened from here («Створити ПР» on the finish sheet) is still the card's
      // result; it was the operator's doing, so it counts neither way.
      case "idle":
        if (hasPr && this.registry.getSession(id)?.minionResult?.outcome !== "pr")
          return { review: true, after: record({ outcome: "pr" }, "neutral") };
        return { review: true, after: () => {} };
      case "docs": {
        if (!late) return hold(() => this.advanceMinion(id, run));
        run.phase = "idle";
        const { result, effect } = this.minionCapResult("docs", verdict);
        return { review: true, after: record(result, effect) };
      }
      // The run's turn on «Ревізор»'s findings: the check goes on by itself (onCheckTurnEnd).
      // With no check in flight a restart caught the run here, and its branch is checked again.
      // A run that says it needs a person mid-way is believed: the check ends with it, and so it
      // does with a turn that reached its cap.
      case "review":
        if (late || verdict?.outcome === "needs_decision") {
          run.phase = "idle";
          const { result, effect } = late ? this.minionCapResult("review", verdict) : { result: { outcome: "needs_decision" as const, reason: verdict!.summary }, effect: "success" as const };
          return {
            review: true,
            after: () => {
              void this.endCheck(id, "cancelled", { reason: "stopped" });
              void this.recordMinionResult(id, result, effect);
            },
          };
        }
        return hold(async () => {
          if (this.checkRuns.has(id)) run.advancing = false;
          else await this.advanceMinion(id, run);
        });
      case "pr": {
        run.phase = "idle";
        const { result, effect } = this.minionPrResult(id, run, hasPr, late, verdict);
        return { review: true, after: record(result, effect) };
      }
      case "work": {
        // A run that asked for its pull request and reported nothing is as good as `ready`.
        const asked = this.prAsked.delete(id);
        // It reported, and only the time cap's request ended the turn: the run goes no further.
        if (late && verdict) {
          run.phase = "idle";
          const { result, effect } = this.minionCapResult("work", verdict);
          return { review: true, after: record(result, effect) };
        }
        if (verdict ? verdict.outcome === "ready" : asked) return hold(() => this.advanceMinion(id, run, verdict?.summary));
        if (verdict?.outcome === "not_needed") return hold(() => this.closeNotNeeded(id, run, verdict.summary));
        if (verdict) {
          run.phase = "idle";
          // The agent's own call resets the failures — unless the time cap made it.
          return {
            review: true,
            after: record({ outcome: "needs_decision", ...(run.capped ? { code: "time_cap" as const } : {}), reason: verdict.summary }, run.capped ? "failure" : "success"),
          };
        }
        // A PR this turn opened is the run's result even without a verdict — the operator may
        // have pressed «Створити ПР» themselves.
        if (hasPr && this.registry.getSession(id)?.minionResult?.outcome !== "pr") {
          run.phase = "idle";
          return { review: true, after: record({ outcome: "pr" }, "success") };
        }
        // A turn the operator started that ends without a verdict is theirs: an ordinary settle.
        if (run.attended) return { review: false, after: () => {} };
        run.phase = "idle";
        return { review: true, after: record({ outcome: "needs_decision", code: run.capped ? "time_cap" : "no_outcome" }, "failure") };
      }
    }
  }

  // After a `ready` (or the check, or the docs turn): a branch with nothing on it goes to a person
  // (decision 14), then «Перевірка перед ПР» once per run, then one docs turn while the gate
  // fails, then the PR. Called once the turn has settled, so every send starts a fresh turn.
  // `summary` is the `ready`'s, for the no-changes reason.
  private async advanceMinion(id: string, run: MinionRun, summary?: string): Promise<void> {
    try {
      // Only right after the `ready`: once the docs turn ran, the branch holds at least the docs.
      if (run.phase === "work") {
        const changes = await this.minionChanges(id);
        if (!run.advancing) return;
        if (!changes.length) {
          run.phase = "idle";
          this.settleMinionRest(id, "in_review");
          await this.recordMinionResult(id, { outcome: "needs_decision", code: "no_changes", ...(summary ? { reason: summary } : {}) }, "failure");
          return;
        }
      }
      // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decision 2): before
      // the docs turn, so the documents describe the code as the check left it. A check that
      // started comes back here when it ends (afterMinionCheck); nobody skips a minion's.
      if (!run.reviewed) {
        run.phase = "review";
        this.saveMinionRun(id);
        const s = this.registry.getSession(id);
        const before = s ? await this.checkBefore(s, "minion") : {};
        if (before === "started" || !run.advancing) return;
        run.reviewed = true;
        if (before.notice) this.checkNotice(id, before.notice);
        if (before.check) run.checkId = before.check.id;
      }
      let { failures } = await this.docsGate(id);
      if (!run.advancing) return;
      if (failures.length && !run.docsSent) {
        run.docsSent = true;
        run.phase = "docs";
        const docs = await this.completeDocs(id);
        if (docs.sent) return;
        // The gate passed meanwhile: nothing was missing any more.
        failures = docs.failures;
      }
      if (failures.length) {
        run.phase = "idle";
        this.settleMinionRest(id, "in_review");
        await this.recordMinionResult(id, { outcome: "needs_decision", code: "docs_gate", reason: failures.join(", ") }, "failure");
        return;
      }
      run.phase = "pr";
      await this.openPullRequest(id, run.checkId === this.checks.get(id)?.id ? this.checks.get(id) : undefined);
    } catch (err) {
      run.phase = "idle";
      this.settleMinionRest(id, "in_review");
      await this.recordMinionResult(id, { outcome: "failed", code: "session_error", reason: (err as Error).message }, "failure");
    } finally {
      run.advancing = false;
      this.saveMinionRun(id);
      this.pushUpdate(id);
    }
  }

  // A minion run's check ended (endCheck): the run goes on to its docs and its PR, unless the
  // operator took it over meanwhile — that moves the phase (attendMinionRun). `attended` says
  // nothing here: it stays set on a run the operator answered once, whose `ready` started this check.
  private async afterMinionCheck(id: string, check: ReviewCheck): Promise<void> {
    const run = this.minionRun(id);
    if (!run || run.phase !== "review") return;
    run.reviewed = true;
    run.checkId = check.id;
    run.advancing = true;
    await this.advanceMinion(id, run);
  }

  // After a `not_needed` (decision 14): the card closes at `done` only when the branch holds
  // nothing. Changes left on it hand the run to a person, as a failure: the agent said there was
  // nothing to change, and did change something.
  private async closeNotNeeded(id: string, run: MinionRun, summary: string): Promise<void> {
    try {
      const changes = await this.minionChanges(id);
      if (!run.advancing) return;
      run.phase = "idle";
      if (changes.length) {
        this.settleMinionRest(id, "in_review");
        await this.recordMinionResult(id, { outcome: "needs_decision", code: "has_changes", reason: summary }, "failure");
        return;
      }
      this.settleMinionRest(id, "done");
      // A run that reached the time cap counts as failed, whatever it reported (decision 9).
      await this.recordMinionResult(id, { outcome: "not_needed", reason: summary }, run.capped ? "failure" : "success");
      this.resolveCardFindings(id, { notNeeded: summary });
    } catch (err) {
      run.phase = "idle";
      this.settleMinionRest(id, "in_review");
      await this.recordMinionResult(id, { outcome: "failed", code: "session_error", reason: (err as Error).message }, "failure");
    } finally {
      run.advancing = false;
      this.saveMinionRun(id);
      this.pushUpdate(id);
    }
  }

  // What a minion run has left on its branch (decision 14): what finishInfo lists, against the
  // same base, without the project's carry files — Kermanych copied those into the worktree
  // itself, and one the repository does not ignore would read as the agent's change. A carry
  // entry names a repository-relative file the way git lists it once normalised (`./.env`).
  private async minionChanges(id: string): Promise<ChangedFile[]> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    const g = this.boundProject(s.projectId);
    if (s.worktree && !s.worktreePath) throw new Error("session has no worktree — reopen it to continue");
    const { dir, from } = await this.branchBase(s, g);
    const carried = new Set((g.carryFiles ?? [".env"]).map((f) => posix.normalize(f.replaceAll("\\", "/"))));
    return (await this.worktree.changedFiles(dir, from)).filter((f) => !carried.has(f.path));
  }

  // A run that rests between turns (`queued` while Kermanych checks its branch or sends its next
  // turn) settles where it ended: on review when it waits on a person, at `done` when a
  // `not_needed` closed it — unless a turn has started meanwhile. `turnRunning` cannot tell: the
  // `queued` hold itself reads as a running turn. The hold held an agent slot, which is free now,
  // and the mark its last turn left on the row (onRpcEvent) goes: nothing is left to cut.
  private settleMinionRest(id: string, to: "in_review" | "done"): void {
    const s = this.registry.getSession(id);
    if (!s) return;
    const status = this.merge(s).status;
    if (status !== "queued" && status !== "done") return;
    const l = this.map.get(id);
    if (l && (l.turnPending || l.state.status === "thinking" || l.state.status === "tool" || l.state.status === "waiting_input")) return;
    if (l) {
      l.state = { status: to };
      l.live.status = to;
    }
    this.registry.updateSession(id, { status: to });
    this.closeTurn(id);
    this.pushUpdate(id);
    this.drainSlots();
  }

  // Persist a run's result, show it, send it to the card, and tell MinionService how it counts —
  // a run the operator handed over with `/minion` counts neither way: the pause guards the poll.
  private async recordMinionResult(id: string, result: MinionResult, effect: MinionRunResult["effect"], signedOut = false): Promise<void> {
    const row = this.registry.getSession(id);
    if (!row?.minion) return;
    const run = this.minionRuns.get(id);
    if (run) {
      this.clearMinionClock(run);
      this.saveMinionRun(id);
    }
    this.registry.updateSession(id, { minionResult: result });
    this.pushUpdate(id);
    const counted = run?.takeover ? { effect: "neutral" as const } : { effect, ...(signedOut ? { signedOut } : {}) };
    this.minionResults.next({ sessionId: id, title: row.name, result, ...counted });
    await this.queueTaskReport(id, this.map.get(id)?.transcript);
  }

  // The child died (wireLive's onExit flipped the row to `error`). A run that already waits on
  // a person, or that the operator is restarting, does not fail by it. Also a turn the provider's
  // error ended (failTurn): its conversation goes on in the same child, so `keepVerdict` leaves what
  // the run had reported for «Продовжити»; a message of the operator's drops it (sendMessage).
  private onMinionDeath(id: string, reason: string, signedOut: boolean, keepVerdict = false): void {
    const run = this.minionRun(id);
    if (!run || run.phase === "idle") return;
    run.phase = "idle";
    // A verdict the dead turn reported never reached its end: the operator's next turn starts clean.
    if (!keepVerdict) run.verdict = undefined;
    void this.recordMinionResult(id, { outcome: "failed", code: "session_error", ...(reason ? { reason } : {}) }, "failure", signedOut);
  }

  // The operator stops, deletes or finishes a minion session. A run still in flight — a turn
  // running, a branch check or a docs or PR turn on its way, or no result yet — ends `stopped`,
  // which counts for nothing, and what was on its way does not go ahead; a run that already ended
  // keeps its result.
  private async endMinionRun(id: string): Promise<void> {
    const row = this.registry.getSession(id);
    const run = row?.minion ? this.minionRun(id) : undefined;
    if (!row || !run) return;
    const inFlight = !row.minionResult || run.advancing === true || ACTIVE_STATUSES.includes(this.merge(row).status) || this.turnRunning(row);
    run.phase = "idle";
    run.attended = true;
    run.advancing = false;
    run.verdict = undefined;
    this.clearMinionClock(run);
    this.saveMinionRun(id);
    if (inFlight) await this.recordMinionResult(id, { outcome: "stopped" }, "neutral");
  }

  // Shared live-session wiring (fresh create + resume): build the Live, register it,
  // and route exit + events. onExit marks error unless the session ended cleanly.
  private wireLive(sessionId: string, rpc: AgentRuntime, status: Session["status"]): Live {
    const taskId = this.registry.getSession(sessionId)?.taskId;
    const live: Live = { rpc, ...(taskId ? { taskId } : {}), state: INITIAL_STATUS, transcript: [], live: { status, lastEventAt: Date.now() }, textBuf: "", thinkBuf: "", toolStarted: new Map(), toolArgs: new Map(), subagents: new Map() };
    this.map.set(sessionId, live);
    rpc.onExit((_code, reason, cause) => {
      this.stopPoll(live);
      live.live.stalled = undefined;
      // Stopped for sitting idle (idleStop): the row keeps its status.
      const idle = live.idleStop === true && !this.destroyed;
      // A step's command dies with the child that waits for it: nobody would read its result. A
      // form or step it waited on is over, and off the row — unless the app is quitting: those
      // are kept for the next start (forgetStoredCall).
      this.dropHumanStep(sessionId, live);
      this.dropQuestionnaire(sessionId, live);
      // The app is quitting and stopped this child itself: not a failure, and the row keeps the
      // status it had — the next start wakes a session caught mid-turn the way it wakes one after
      // a crash (doResume settles it). No slot is handed on either: nothing may start now.
      if (this.destroyed) {
        this.untrackChild(sessionId, live.pid);
        return;
      }
      // The child is gone while the app goes on: whatever turn it ran ended with it — the
      // operator's stop, the reaper, a crash — and no restart cut it. Not when a newer child of
      // the session has already taken its place (a reaped one exits late).
      const current = this.map.get(sessionId);
      const own = !current || current === live;
      // A message omp has not taken yet is a turn too, as in restartSession.
      const cut = own && (live.turnOpen === true || live.turnPending === true);
      if (own) this.closeTurn(sessionId);
      // A sign-out is never a clean end, whatever the row said a moment ago: a chat sits at
      // `done` between turns, so its first turn on a signed-out CLI died «done» and the operator
      // saw nothing. Only `stopped` outranks it, and not while a message is on its way: that is a
      // stopped session the operator wrote to, not their own stop (stopSession).
      const signedOut = cause === "omp_not_authenticated";
      // A minion child that dies before its launch returned is that launch's failure: launchTask
      // removes the row and MinionService puts the card back in the backlog. An `error` pushed
      // from here would race that release to the card (and lose to tasks_guard once the card is
      // unassigned again), so the row is left for the launch to remove.
      const launchFailure = this.minionRuns.get(sessionId)?.starting === true || this.scheduleRuns.get(sessionId)?.starting === true;
      // `in_review` counts as ended cleanly: the PR turn finished, and the reaper stops that
      // child on purpose (a review takes as long as a human takes). Without it here, every
      // reaped review session would flip to `error` on its own child's exit. `paused_limit` too:
      // a session waiting hours for the plan's usage limit is reaped the same way.
      // A child the idle stop ended (reapIdleChildren, capResident) — `conflict` and `error`
      // included — keeps the status it rested at, like these four.
      const settled = idle || live.live.status === "stopped" || live.live.status === "done" || live.live.status === "in_review" || live.live.status === "paused_limit";
      const stopped = live.operatorStop === true || (live.live.status === "stopped" && !(signedOut && live.turnPending === true));
      if (!launchFailure && !stopped && (signedOut || !settled)) {
        live.live.status = "error";
        live.live.error = reason;
        if (cause) live.live.errorCode = cause;
        this.registry.updateSession(sessionId, { status: "error" });
        // The turn it ran is unfinished: the wake that brings the session back must not read it as done.
        if (cut) this.holdTurn(sessionId, "died", reason);
        this.pushUpdate(sessionId);
        this.prAsked.delete(sessionId);
        // A minion run that dies is a failed run; a signed-out one also pauses the minion.
        this.onMinionDeath(sessionId, reason, signedOut);
        // A scheduled run that dies has ended, failed.
        this.endScheduleRun(sessionId, { outcome: "failed", detail: reason });
        // A reviewer that dies ends its check: the pull request goes on without it.
        const checked = this.checkOf.get(sessionId);
        if (checked) void this.endCheck(checked, "failed", { reason: "reviewer_error", detail: reason });
      }
      live.turnPending = false;
      this.untrackChild(sessionId, live.pid);
      // A dead child frees its agent slot, whatever it died of.
      this.drainSlots();
    });
    rpc.onEvent((e) => this.onRpcEvent(sessionId, e));
    return live;
  }

  // Bring a session's omp process back after an api restart or crash: respawn in its
  // worktree, reload the saved omp session, rehydrate the transcript. Deduped so
  // concurrent sends resume once.
  // `fork`: the conversation continues as a NEW omp session seeded from the saved one — the
  // session's directory changed under it (addSessionRepo), and the saved one belongs to the old.
  private resumeSession(id: string, fork = false): Promise<Live> {
    const inflight = this.resuming.get(id);
    if (inflight) return inflight;
    // A wake holds no slot, but while it ran a waiting session may have been passed over.
    const p = this.doResume(id, fork).finally(() => {
      this.resuming.delete(id);
      this.drainSlots();
    });
    this.resuming.set(id, p);
    return p;
  }

  // Where a wake rests the session. It settles transient in-flight states (a run that crashed
  // mid-turn must not stay «thinking» forever), and brings a session back from an `error` no turn
  // was cut by; it does not finish anything (docs/specs/2026-12-31-keep-interrupted-status-on-resume.md):
  // - an unfinished turn rests `stopped`: the operator's ■, one the app's restart cut — for the
  //   moment before its continue goes in, or until the operator writes
  //   (docs/specs/2026-12-05-resume-agents-after-restart.md, decision 8) — or any other reason on
  //   the row (`restartHold`);
  // - a session at rest on review keeps that: resuming to read its transcript or hand it a
  //   follow-up must not demote a pushed PR back to `done`. A pause on the plan's usage limit
  //   keeps too: opening the session must not end it;
  // - a session left mid-merge stays at `conflict` while its trees still are (checkTurnEnd), a
  //   failed wake in between included.
  private async restAfterWake(s: Session, dir: string): Promise<SessionStatus> {
    if (s.status === "stopped" || s.turnOpenAt !== undefined || s.restartHold !== undefined) return "stopped";
    if (s.status === "in_review" || s.status === "paused_limit") return s.status;
    if ((s.status === "conflict" || s.status === "error") && s.kind === "agent" && !readsCheckoutOnly(s) && (await this.midMerge(s, dir))) return "conflict";
    return "done";
  }

  private async doResume(id: string, fork: boolean): Promise<Live> {
    const s = this.registry.getSession(id);
    if (!s) throw new Error("session not found");
    this.refuseRetiring(id);
    this.refuseManagedClaude(s);
    const g = this.boundProject(s.projectId);
    if (s.kind === "agent" && s.worktree && !s.worktreePath)
      throw new Error("session was merged and its worktree retired — reopen it to continue");
    // Discussion/review branches have no directory of their own: they were spawned in the
    // parent's (its worktree, or the project root for an in-place agent) and wake there too.
    // Deleting a parent deletes its branches, so the parent is there; a retired parent
    // worktree (merged) falls back to the project root.
    const parent =
      (s.kind === "discussion" || s.kind === "review") && s.parentSessionId
        ? this.registry.getSession(s.parentSessionId)
        : undefined;
    const dir = this.sessionFolder(s) ?? (s.worktreePath || (s.tester === true ? this.testerCwd(s) : parent?.worktreePath || g.localRepoPath));
    if (s.kind === "agent" && !s.worktree && !readsCheckoutOnly(s) && (await this.worktree.currentBranch(g.localRepoPath)) !== s.branch)
      throw new Error(`project is not on ${s.branch} — switch to it or delete the agent`);
    const rested = await this.restAfterWake(s, s.worktreePath || g.localRepoPath);
    // omp reloads the saved session FILE through switch_session, re-rendering its transcript.
    const resumeHandle = s.ompSessionFile;
    // A «Синергія» child wakes as it was born (spawnLaunched): no skills, no triggers.
    const synergy = s.synergy ? await this.synergyInstruction(s.projectId) : undefined;
    const configPath = s.synergy ? undefined : await this.ompSkills(s, dir, id, resumeHandle ? id : undefined);
    const extensionPath = s.synergy ? undefined : await this.ompTriggers(s, dir, id);
    // A discussion branch never gets the `kermanych` server; agents, chats and a «Тестувальник»
    // run (docs/specs/2026-11-04-qa-tester-agent.md, decision 8) do, and «Ревізор» for its report
    // tools alone (docs/specs/2026-12-22-agent-team-workflow.md, decision 17).
    const browserMcp = s.kind === "discussion" ? undefined : this.browser?.bindingFor(id);
    // A multi-repo session (or a fork of one) wakes with its repositories, roles and policies again.
    const cross = await this.crossRepoSpawn(s);
    const seed = fork && resumeHandle ? { fork: resumeHandle, ...(s.model ? { model: s.model } : {}) } : {};
    const rpc = createRuntime({ cwd: dir, addDirs: cross.addDirs, ...seed, ...launchToolsFor(s), ...(await this.spawnOpts(id, dir, configPath)), ...(extensionPath ? { extensionPath } : {}), ...(browserMcp ? { mcp: browserMcp } : {}), ...this.systemAppendOpts(id, s.projectId, s.kind, synergy, cross.append, cross.read) });
    const live = this.wireLive(id, rpc, s.status);
    try {
      await this.startChild(id, rpc);
      if (resumeHandle) {
        if (!fork) await rpc.switchSession(resumeHandle);
        // The log a wake shows is the one opening the session showed (sessionTranscript): read
        // from the file omp just reloaded, its compacted part included. A fork's is a new file.
        this.rehydrate(live, id, (!fork && (await this.fileMessages(resumeHandle))) || (await rpc.getAllMessages()));
        // The fork is a new omp session: the row names its file at once, not on the next poll.
        if (fork) await this.refreshState(id);
      }
      // Re-assert the chosen model and effort AFTER switch_session: the reloaded session file
      // carries its own model and thinking level, so a pick made while the session was dormant
      // (only the row was written) would be undone here — the agent would run the old model
      // under the new label. Setting them at spawn (`--model`/`--thinking`) would be overwritten
      // the same way. Best-effort — an agent that woke on the wrong model or effort is a
      // nuisance, a resume that failed because of it would cost the operator the whole session.
      if (s.model) await this.restoreModel(id, rpc, s.model);
      if (s.effort)
        await rpc
          .setThinkingLevel(s.effort)
          .catch((e: unknown) => console.warn(`[supervisor] could not restore effort ${s.effort} on ${id}: ${(e as Error).message}`));
    } catch (err) {
      this.stopPoll(live);
      await rpc.stop().catch(() => {});
      this.map.delete(id);
      this.toolDetails.dropSession(id);
      this.skillLabels.delete(id);
      // A wake cut short by the app quitting leaves the row as it was, for the next start. One
      // that failed is not tried again: a turn the restart cut ends here.
      if (!this.destroyed) this.restAtError(id, s);
      throw err;
    }
    // The reducer state rests too, not just the displayed status: onRpcEvent copies
    // `state.status` over `live.status` on every frame, and omp sends one (a `setWidget` UI
    // request) while shutting down. Left at wireLive's INITIAL `queued`, a reaped resumed child
    // would flip to `queued` mid-stop and onExit would mark the finished session `error`.
    live.state = { status: rested };
    live.live.status = rested;
    this.registry.updateSession(id, { status: rested });
    if (s.restartHold) live.transcript.push(this.restartCutNotice(id, s.restartHold));
    const kept = this.kept.get(id);
    if (kept) live.transcript.push(this.keptNotice(kept));
    this.events.next({ type: "transcript_reset", sessionId: id, entries: this.getTranscript(id) });
    this.pushUpdate(id);
    return live;
  }

  // The row's model onto a freshly woken child. The row keeps the id alone, so the provider
  // `set_model` is addressed by comes from the catalogue; a row id it does not list (an
  // operator alias from launch) keeps whatever the session file restored. A child already on
  // the model is left alone, so a plain wake does not append a model change to its file.
  private async restoreModel(id: string, rpc: AgentRuntime, model: string): Promise<void> {
    try {
      if ((await rpc.getState()).model?.id === model) return;
      const provider = await this.models.provider(model);
      if (!provider) throw new Error("its provider is not in the model catalogue");
      await rpc.setModel(provider, model);
    } catch (e) {
      console.warn(`[supervisor] could not restore model ${model} on ${id}: ${(e as Error).message}`);
    }
  }
}
