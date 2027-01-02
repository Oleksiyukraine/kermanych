// Explicit re-exports, NOT `export *`. TypeScript compiles `export *` to a runtime
// `__exportStar` loop, and esbuild's cjs-module-lexer — which is what Vite uses to give a
// CommonJS dependency named ESM bindings — cannot see through it: the prebundle then carries
// a lone `export default`, and every `import { listProjects } from "@kermanych/cloud"` in the
// ui is `undefined` at runtime. The named form below compiles to
// `Object.defineProperty(exports, "listProjects", { get … })`, which the lexer does detect.
export type {
  TaskStatus,
  Profile,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
  AssignableRole,
  CloudProject,
  Task,
  TaskInsert,
  TaskPatch,
  TaskSource,
  AiScope,
  AiOwner,
  AiSkill,
  AiSkillInsert,
  AiAgentSkill,
  AiAgent,
  AiAgentInsert,
  TriggerSource,
  TriggerAction,
  AiTrigger,
  AiTriggerInsert,
  RiskKind,
  RiskCategory,
  RiskResponse,
  RiskStatus,
  RiskEventKind,
  WorkspaceRisk,
  WorkspaceRiskInsert,
  WorkspaceRiskPatch,
  WorkspaceRiskEvent,
  ReleaseNoteSource,
  WorkspaceReleaseNote,
  WorkspaceReleaseNoteInsert,
  WorkspaceReleaseNotePatch,
  WorkspaceDocLink,
  WorkspaceDocLinkInsert,
  WorkspaceDocLinkPatch,
  JiraStatusCategory,
  JiraIntegration,
  JiraIntegrationInsert,
  JiraSyncState,
  JiraColumn,
  JiraIssue,
  JiraComment,
  JiraWorklog,
  JiraAttachment,
  LinearStatusCategory,
  LinearIntegration,
  LinearIntegrationInsert,
  LinearSyncState,
  LinearColumn,
  LinearIssue,
  LinearComment,
  LinearAttachment,
  PlaneStatusCategory,
  PlaneIntegration,
  PlaneIntegrationInsert,
  PlaneSyncState,
  PlaneColumn,
  PlaneIssue,
  PlaneComment,
  PlaneWorklog,
  PlaneAttachment,
  SlackIntegration,
  SlackIntegrationInsert,
  ReleaseNotesSlack,
  ReleaseNotesSlackInsert,
  WorkspacePassword,
  WorkspacePasswordField,
  WorkspacePasswordSecret,
  WorkspacePasswordContents,
  WorkspacePasswordInsert,
  WorkspacePasswordPatch,
  WorkspacePasswordSecretPatch,
  PasswordHolder,
  PasswordHolderVia,
  PasswordView,
  PasswordViewKind,
  WorkspacePasswordAccess,
  PasswordAccessStatus,
} from "./types";

export type { SupabaseClient, CloudEnv, CloudClientOptions } from "./client";
export { cloudEnv, createCloudClient } from "./client";

export {
  TERMINAL_TASK_STATUSES,
  SELF_DRIVING_TASK_STATUSES,
  TASK_STATUS_KEEPALIVE_MS,
  taskStatusFromSession,
  isTerminalTaskStatus,
} from "./status";

export {
  getMyAgentProvider,
  setMyAgentProvider,
  getMyAgentLanguage,
  setMyAgentLanguage,
  getMySkillImprovementLevel,
  setMySkillImprovementLevel,
} from "./account";
export { getMinAppVersion } from "./app-release";
export type { FeedbackKind, FeedbackInput } from "./feedback";
export {
  FEEDBACK_KINDS,
  FEEDBACK_MAX_LENGTH,
  FEEDBACK_MAX_IMAGES,
  FEEDBACK_MAX_IMAGE_BYTES,
  FEEDBACK_IMAGE_BUCKET,
  FeedbackRateLimitedError,
  sendFeedback,
} from "./feedback";
export type { NailGameLeaderRow } from "./nail-game";
export {
  NAIL_GAME_MAX_SCORE,
  NailGameTooSoonError,
  submitNailGameScore,
  nailGameLeaderboard,
} from "./nail-game";
export type { LoungeChannelState, LoungeIdentity, LoungeRoomInfo, LoungeWindow, LoungeMember, LoungeLobby, LoungeRoom } from "./lounge";
export { loungeTopic, loungeRoomTopic, joinLoungeLobby, joinLoungeRoom } from "./lounge";

export type { CloudProjectPatch, CloudProjectInsert } from "./projects";
export {
  toCloudProject,
  toProjectRow,
  listProjects,
  createProject,
  patchProject,
  deleteProject,
} from "./projects";

export type {
  DocIndexFile,
  DocIndexState,
  DocSearchStatus,
  DocSearchResult,
  DocSearchUsage,
  DocIndexUpsert,
  DocIndexDelete,
  DocIndexRequest,
  DocIndexResult,
} from "./doc-rag";
export { getDocIndexState, getDocSearchUsage, searchProjectDocs, indexProjectDocs } from "./doc-rag";

export {
  toWorkspaceDocLink,
  listWorkspaceDocLinks,
  createWorkspaceDocLink,
  patchWorkspaceDocLink,
  deleteWorkspaceDocLink,
} from "./doc-links";

export type { CloudWorkspacePatch, CloudWorkspaceInsert } from "./workspaces";
export {
  toWorkspace,
  toWorkspaceRow,
  listWorkspaces,
  createWorkspace,
  patchWorkspace,
  deleteWorkspace,
  listMembers,
  inviteMember,
  removeMember,
  leaveWorkspace,
  setMemberRole,
} from "./workspaces";

export type { DocReference, TaskChange, TaskChannelState, TaskCursor, TaskPage, TaskSave, TaskVersion } from "./tasks";
export {
  toTask,
  toTaskRow,
  listTaskPage,
  TASK_PAGE_SIZE,
  listTaskVersions,
  listTaskVersionsSince,
  listTasksByIds,
  listDocReferences,
  getTask,
  findOpenTaskOfKind,
  createTask,
  patchTask,
  patchTaskAt,
  patchQaItems,
  setQaChecklistIfEmpty,
  claimTaskForLaunch,
  releaseLaunchClaim,
  countBacklogCards,
  listMinionCandidates,
  claimMinionTask,
  pushTaskStatus,
  forceStopTask,
  deleteTask,
  uploadTaskImages,
  signedTaskImageUrls,
  TASK_IMAGE_BUCKET,
  REALTIME_IN_FILTER_MAX,
  tasksFilter,
  subscribeTasks,
} from "./tasks";

export type { ArchiveCursor, ArchivedTask } from "./task-archive";
export { ARCHIVE_PAGE_SIZE, deleteArchivedTask, discardTask, listArchivedTasks, restoreTask } from "./task-archive";

export {
  toAiSkill,
  listAiSkills,
  getAiSkill,
  upsertAiSkill,
  deleteAiSkill,
} from "./skills";

export type { SkillImprovementChange, SkillImprovementChannelState } from "./skill-improvements";
export {
  toSkillImprovementEntry,
  toSkillImprovement,
  insertSkillImprovement,
  countSessionSkillImprovements,
  listSkillImprovementEntries,
  getSkillImprovement,
  listAppliedSkillImprovements,
  setSkillImprovementState,
  markSkillImprovementsSeen,
  subscribeSkillImprovements,
} from "./skill-improvements";

export { toAiAgentSkill, listAiAgentSkills, setAiAgentSkills } from "./agent-skills";

export {
  toAiAgent,
  listAiAgents,
  upsertAiAgent,
  deleteAiAgent,
} from "./ai-agents";

export {
  toAiTrigger,
  listAiTriggers,
  upsertAiTrigger,
  setAiTriggerSkills,
  deleteAiTrigger,
} from "./triggers";

export {
  toWorkspaceRisk,
  toWorkspaceRiskEvent,
  toRiskRow,
  listWorkspaceRisks,
  createWorkspaceRisk,
  patchWorkspaceRisk,
  deleteWorkspaceRisk,
  listRiskEvents,
} from "./risks";

export {
  toWorkspaceReleaseNote,
  listWorkspaceReleaseNotes,
  getWorkspaceReleaseNote,
  createWorkspaceReleaseNote,
  patchWorkspaceReleaseNote,
} from "./release-notes";

export {
  PASSWORD_FILE_BUCKET,
  toWorkspacePassword,
  toWorkspacePasswordSecret,
  toWorkspacePasswordAccess,
  listWorkspacePasswords,
  openPasswordSecret,
  createWorkspacePassword,
  patchWorkspacePassword,
  patchPasswordSecret,
  setPasswordFile,
  clearPasswordFile,
  openPasswordFile,
  deleteWorkspacePassword,
  listPasswordAccess,
  requestPasswordAccess,
  decidePasswordAccess,
  sharePassword,
  revokePasswordAccess,
  toPasswordHolder,
  listPasswordHolders,
  toPasswordView,
  listPasswordViews,
} from "./passwords";

export type { JiraIssueChange, JiraIssueChildren } from "./jira";
export {
  toJiraIntegration,
  toJiraIssue,
  toJiraIssueRow,
  listJiraIntegrations,
  getJiraIntegrationById,
  upsertJiraIntegration,
  deleteJiraIntegration,
  getJiraSyncState,
  ensureJiraSyncState,
  takeJiraSyncLease,
  advanceJiraSyncCursor,
  listJiraColumns,
  replaceJiraColumns,
  listJiraIssues,
  upsertJiraIssues,
  deleteJiraIssues,
  patchJiraIssueBinding,
  listJiraIssueChildren,
  listJiraWorklogsBetween,
  replaceJiraIssueChildren,
  subscribeJiraIssues,
} from "./jira";

export type { LinearIssueChange, LinearIssueChildren } from "./linear";
export {
  toLinearIntegration,
  toLinearIssue,
  toLinearIssueRow,
  getLinearIntegration,
  upsertLinearIntegration,
  deleteLinearIntegration,
  getLinearSyncState,
  ensureLinearSyncState,
  takeLinearSyncLease,
  advanceLinearSyncCursor,
  listLinearColumns,
  replaceLinearColumns,
  listLinearIssues,
  upsertLinearIssues,
  deleteLinearIssues,
  patchLinearIssueBinding,
  listLinearIssueChildren,
  replaceLinearIssueChildren,
  subscribeLinearIssues,
} from "./linear";

export type { PlaneIssueChange, PlaneIssueChildren } from "./plane";
export {
  toPlaneIntegration,
  toPlaneIssue,
  toPlaneIssueRow,
  listPlaneIntegrations,
  getPlaneIntegrationById,
  upsertPlaneIntegration,
  deletePlaneIntegration,
  getPlaneSyncState,
  ensurePlaneSyncState,
  takePlaneSyncLease,
  advancePlaneSyncCursor,
  listPlaneColumns,
  replacePlaneColumns,
  listPlaneIssues,
  upsertPlaneIssues,
  deletePlaneIssues,
  patchPlaneIssueBinding,
  markPlaneChildrenSynced,
  listPlaneIssueChildren,
  listPlaneWorklogsBetween,
  replacePlaneIssueChildren,
  subscribePlaneIssues,
} from "./plane";

export {
  toSlackIntegration,
  getSlackIntegration,
  upsertSlackIntegration,
  deleteSlackIntegration,
  toReleaseNotesSlack,
  getReleaseNotesSlack,
  upsertReleaseNotesSlack,
  deleteReleaseNotesSlack,
} from "./slack";

export type { TestRunPatch } from "./testing";
export {
  TestScenarioInUseError,
  toTestScenario,
  toTestRun,
  toTestRunRow,
  listTestScenarios,
  createTestScenario,
  updateTestScenario,
  deleteTestScenario,
  listTestRuns,
  getTestRun,
  insertTestRun,
  updateTestRun,
  deleteTestRun,
  deletedTestRuns,
  fileTestRunIssues,
  uploadTestRunImage,
  testRunImageUrls,
  downloadTestRunImage,
  listTestRunMessages,
  insertTestRunMessage,
  recordTestRunReply,
} from "./testing";
export type { GitOAuthGrant } from "./git-apps";
export { GIT_APPS, GITHUB_APP_INSTALL_URL, GIT_OAUTH_REDIRECT, GitOAuthRefused, bitbucketGrant } from "./git-apps";
