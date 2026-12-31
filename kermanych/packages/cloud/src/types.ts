// Cloud coordination rows in camelCase. Postgres columns are snake_case; the
// mapping lives inside this package (see projects.ts / tasks.ts) and nothing
// outside @kermanych/cloud ever sees a snake_case key.
import type { AgentLanguage, DocsPolicy, DocsReport, FindingKind, GitProvider, Platform, QaChecklist, RiskCategory, RiskKind, RiskResponse, RiskStatus, SessionReport, SessionStatus, ThinkingLevel } from "@kermanych/core";

// Re-exported from core so the cloud enum and the local session enum cannot drift.
// The Postgres type `task_status` carries the same eleven labels.
export type TaskStatus = SessionStatus;

export type Profile = {
  id: string;
  githubUsername?: string;
  displayName?: string;
  avatarUrl?: string;
  agentLanguage?: AgentLanguage;
};

export type Workspace = {
  id: string;
  name: string;
  color?: string;
  // Optional emoji shown in the sidebar in place of the colour dot. Owner-set and
  // team-visible, exactly like `color`. Absent = the colour dot is drawn.
  icon?: string;
  ownerId: string;
  createdAt: string;
};

export type CloudProject = {
  id: string;
  name: string;
  gitRemoteUrl?: string;
  conventions?: string;
  // What the project ships (core Platform). Absent = «Не визначено»: the session browser and
  // the live preview stay on; back-end and mobile turn both off.
  platform?: Platform;
  defaultBranch?: string;
  // The git host set on the project (docs/specs/2026-12-07-git-providers.md, decision 2).
  // Absent = the one `gitRemoteUrl` says (core gitProviderOf); set only when that says nothing
  // or says something else.
  gitProvider?: GitProvider;
  // The «за замовчуванням» a new task/agent in this project pre-selects: `defaultModel` is an
  // omp model id. Absent = leave the choice to omp, which is what an empty picker already means.
  defaultModel?: string;
  // `defaultEffort` an omp thinking level, the reasoning half of the same launch default.
  defaultEffort?: ThinkingLevel;
  carryFiles: string[];
  envKeys: string[]; // key NAMES only — values never leave the bound repo's .env
  // Repo-relative POSIX directory paths whose files the Project Documentation screen
  // renders. Team-shared selection; the content is read from each machine's local
  // checkout, never stored in the cloud.
  docFolders: string[];
  // The documentation policy's master switch: when on, every session gets the policy in its
  // system prompt and PR / commit / finish are refused while a demanded document is
  // missing. Defaults to false.
  docsRequired: boolean;
  // Its per-kind rules (core DocsPolicy), always normalised: `{}` in Postgres reads as
  // DEFAULT_DOCS_POLICY.
  docsPolicy: DocsPolicy;
  color?: string;
  // The group that owns this project AND supplies its member list. `not null` in
  // Postgres: there are no workspace-less projects in the cloud.
  workspaceId: string;
  createdAt: string;
};

export type WorkspaceRole = "owner" | "manager" | "developer";

// The roles the owner may assign through set_workspace_member_role. 'owner' is
// excluded: it is the creator's seat (workspaces.owner_id) and transfer is out of scope.
export type AssignableRole = Exclude<WorkspaceRole, "owner">;

export type WorkspaceMember = {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  addedAt: string;
  profile?: Profile; // joined when the caller asks for it
};

export type Task = {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assigneeId?: string;
  // Nullable: tasks.created_by is `on delete set null`, so a task outlives the
  // account that filed it.
  createdBy?: string;
  // Launch params the assignee's machine feeds into registry.createSession().
  model?: string;
  // omp reasoning effort, stored beside `model` and fed to the launch the same way. Free
  // text in Postgres (omp owns the vocabulary), taken at its word here — see toTask().
  effort?: ThinkingLevel;
  prefix?: string;
  // `tasks.worktree` is `not null default true`, so unlike every other launch param this
  // key is always present. `false` means the launcher's «Ізолювати у worktree» was cleared:
  // run in the project folder itself. createSessionFromTask honours that only for the
  // card's author (a shared card must never commandeer another developer's checkout).
  worktree: boolean;
  // `tasks.hidden` is `not null default false`, so like `worktree` this key is always
  // present. `true` means the launcher's «Приховати з дошки» was checked: the card stays a
  // full task — its assignee sees it in «Задачі», it launches and pushes status like any
  // other — but the kanban columns skip it. Visibility only, never permission.
  hidden: boolean;
  // `tasks.deep_analysis` is `not null default false`, so like `hidden` this key is always
  // present. `true` means the card was filed as «Глибокий аналіз»: whoever launches it, the
  // agent interviews the operator and writes the task document before any code.
  deepAnalysis: boolean;
  // `tasks.marketer` is `not null default false`, so like `deepAnalysis` this key is always present.
  // `true` means the card was filed as «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md): its
  // launch opens with the marketer's instruction. Never together with `deepAnalysis` or `autoRun`.
  marketer: boolean;
  // `tasks.auto_run` is `not null default false`, so like `hidden` this key is always present.
  // `true` means «Дозволити автовиконання»: «Посіпака» on its author's machine may take the card
  // by itself (docs/specs/2026-10-23-minion-auto-run.md). Only the author can switch it on, and
  // anyone else's edit of the card's content switches it off — both enforced by tasks_guard().
  autoRun: boolean;
  // The kind of the «Знахідка» the card was filed from; absent for every other card. Set once by
  // the filing dialog and frozen by tasks_guard(), so finding-born cards can be counted.
  findingKind?: FindingKind;
  kind?: string;
  // `tasks.branch` is the BASE branch the agent forks from, not the agent's own branch.
  branch?: string;
  // The agent's own branch, after the prefix (`feature/<branchSlug>`), when the launcher's
  // «Гілка» box was filled in. Absent means the launch names it from the task with a model
  // (docs/specs/2026-11-04-custom-branch-name.md). Taken as typed; the launch slugifies it.
  branchSlug?: string;
  // A card «Задача →» filed from «Синергія» (docs/specs/2026-11-09-merge-design-into-synergy.md):
  // the prototype's pushed `synergy/<slug>` branch, which the launch continues instead of forking
  // a new one; `branch` stays the base the pull request targets. Set on insert only.
  synergyBranch?: string;
  // A person's estimate of the work, in minutes (docs/specs/2026-11-09-task-estimate.md):
  // «Оцінка, год» in the forms, or a Jira/Plane time estimate on a shadow card. Absent means
  // «не оцінено». The launch stamps it on the local session for «Оцінка vs факт».
  estimateMinutes?: number;
  // The card's other repositories (docs/specs/2026-12-05-multi-repo-tasks.md, decision 1):
  // projects of the same workspace. `projectId` and these together are the card's repositories,
  // all equal; the launch makes a worktree of each on the same branch. Absent means a card of
  // one repository.
  linkedProjectIds?: string[];
  // The documents the card was filed from (docs/specs/2026-12-05-multi-repo-tasks.md, decision 14;
  // several since docs/specs/2026-12-15-task-from-doc-picker.md, decision 8); absent for every
  // other card. Set once on insert and frozen by tasks_guard(): the launch fetches each branch and
  // tells the agent where the documents and their code are.
  source?: TaskSource[];
  // Storage object paths in the `task-images` bucket (private). The board mints signed
  // URLs from these on demand; the row never carries a URL. Absent when the task has none.
  imagePaths?: string[];
  // The Jira ticket key («KAN-42») when this row is a shadow task minted by launching a
  // mirrored ticket. The native board filters these out; the Jira view joins on them.
  jiraKey?: string;
  // The Linear identifier («ENG-42») when this row is a shadow task minted by launching a
  // mirrored Linear ticket. Its Jira twin above; the two boards each filter their own.
  linearKey?: string;
  // The Plane work-item key («WEB-42») when this row is a shadow task minted by launching a
  // mirrored Plane work item. The Jira/Linear twins above; each board filters its own.
  planeKey?: string;
  // The QA checklist the pull-request agent generated for this card and a human ticks off on
  // the board. Absent until a «Створити ПР» run produced one; survives the session's archive
  // because it lives on the card, not the session. See @kermanych/core's QaChecklist.
  qaChecklist?: QaChecklist;
  // What the card's latest session left for its «Документація» and «Сесія» tabs, written by
  // the api after every turn and on «Завершити» (docs/specs/2026-10-12-docs-tab-survives-restart.md).
  // Absent until a session of this card ran a turn. Each names the session it describes.
  docsReport?: DocsReport;
  sessionReport?: SessionReport;
  createdAt: string;
  updatedAt: string;
};

/** Where a card filed from a document came from: the session's project, its branch, the document. */
export type TaskSource = {
  projectId: string;
  /** The session's branch the document was written on. */
  branch: string;
  /** The document's path in that project's repository. */
  doc: string;
  /** The card of the session that wrote it, when it had one. */
  taskId?: string;
  /** The commit the document was at, abbreviated; absent when it was filed uncommitted. */
  sha?: string;
};

export type TaskInsert = {
  projectId: string;
  title: string;
  description?: string;
  assigneeId?: string;
  model?: string;
  effort?: ThinkingLevel | ""; // "" from the board's shared create/edit form; toTaskRow nulls it
  prefix?: string;
  // Supplied ONLY by the one-time publication of pre-cutover local backlog rows, which
  // reuses the local session id so a repeated pass collides instead of duplicating. Same
  // trick as CloudProjectInsert.id (projects.ts:95).
  id?: string;
  worktree?: boolean;
  hidden?: boolean;
  deepAnalysis?: boolean;
  marketer?: boolean;
  autoRun?: boolean;
  findingKind?: FindingKind;
  kind?: string;
  branch?: string;
  branchSlug?: string;
  synergyBranch?: string;
  estimateMinutes?: number;
  linkedProjectIds?: string[];
  source?: TaskSource[];
  imagePaths?: string[];
  jiraKey?: string;
  linearKey?: string;
  planeKey?: string;
};

export type TaskPatch = {
  // Another project of the same workspace (docs/specs/2026-12-05-multi-repo-tasks.md, decision 1):
  // the card's repositories are `projectId` plus `linkedProjectIds`, and editing the set may
  // replace the first one. RLS wants membership of both projects, which one workspace gives.
  projectId?: string;
  title?: string;
  description?: string;
  assigneeId?: string | null; // null clears the assignee
  model?: string;
  effort?: ThinkingLevel | ""; // "" clears the column (toTaskRow turns a blank into null)
  prefix?: string;
  worktree?: boolean;
  hidden?: boolean;
  deepAnalysis?: boolean;
  marketer?: boolean;
  // No `findingKind`: it is a fact of the insert, and tasks_guard() would ignore a change anyway.
  autoRun?: boolean;
  kind?: string;
  branch?: string;
  branchSlug?: string; // "" clears the column: the launch names the branch again
  estimateMinutes?: number | null; // null clears the column: «не оцінено»
  linkedProjectIds?: string[]; // the card's other repositories; [] clears them (the column is `not null default '{}'`)
  imagePaths?: string[];
  jiraKey?: string;
  linearKey?: string;
  planeKey?: string;
  qaChecklist?: QaChecklist;
  docsReport?: DocsReport;
  sessionReport?: SessionReport;
};

// ── «ШІ-команда» ────────────────────────────────────────────────────────────
// Every ШІ-команда row belongs to exactly ONE owner: a workspace (shared group defaults), a
// project (this project's specifics) or a user (the signed-in operator's private overlay).
// The owner is carried as a discriminated { scope, id } instead of three nullable columns —
// the DB triad is the storage shape, this is the domain shape.
export type AiScope = "workspace" | "project" | "user";
export type AiOwner = { scope: AiScope; id: string };

// A skill in the library. `enabled: false` on a row whose name matches one of Kermanych's
// DEFAULT_SKILLS turns that default off — at this owner's scope.
export type AiSkill = {
  id: string;
  owner: AiOwner;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
};

export type AiSkillInsert = {
  owner: AiOwner;
  name: string;
  description: string;
  body: string;
  enabled?: boolean;
};

/** One skill assigned to one Kermanych agent, at one owner's scope, in delivery order. */
export type AiAgentSkill = {
  owner: AiOwner;
  agentId: string;
  skillName: string;
  position: number;
};

/**
 * An override of an agent's compile-time instruction. A MISSING row at every scope means «use
 * the default from core's AGENTS registry»; deleting the row is how an owner resets.
 */
export type AiAgent = {
  id: string;
  owner: AiOwner;
  agentId: string;
  instruction: string;
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
};

export type AiAgentInsert = { owner: AiOwner; agentId: string; instruction: string };

export type TriggerSource = "operator" | "assistant" | "thinking" | "tool";

// 'prompt' delivers text and/or a skill sequence into the session; 'agent' launches one of
// Kermanych's agents and is therefore operator-sourced only (a child cannot call back).
export type TriggerAction = "prompt" | "agent";

/** A rule that injects an instruction with its skills, or runs an agent, unprompted. */
export type AiTrigger = {
  // Surrogate key: the slug is unique only within an owner, and the skill sequence hangs off
  // this id rather than a composite (owner, slug).
  id: string;
  owner: AiOwner;
  slug: string;
  label: string;
  enabled: boolean;
  source: TriggerSource;
  pattern: string;
  pathGlobs: string[];
  action: TriggerAction;
  /** Free-form text injected when the trigger fires. '' when it delivers only skills. */
  instruction: string;
  /** Agent id for action:'agent'; '' for 'prompt'. */
  agentId: string;
  /** Ordered skill names for action:'prompt'; [] for 'agent'. */
  skills: string[];
  mode: "remind" | "interrupt";
  repeat: "once" | "after-gap";
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
};

export type AiTriggerInsert = Omit<
  AiTrigger,
  | "id"
  | "pathGlobs"
  | "enabled"
  | "instruction"
  | "agentId"
  | "skills"
  | "createdAt"
  | "createdBy"
  | "updatedAt"
  | "updatedBy"
> & {
  pathGlobs?: string[];
  enabled?: boolean;
  instruction?: string;
  agentId?: string;
  // Carried on the insert type so a caller can state «no skills» without a second call;
  // the sequence itself lives in its own table and is written by setAiTriggerSkills.
  skills?: string[];
};

// ── Risk register ───────────────────────────────────────────────────────────────
// The four enums are OWNED by @kermanych/core (packages/core/src/risks.ts) and re-exported
// here, because the management assistant validates a `risk.create` against them in core,
// where this package cannot be imported from. They mirror the Postgres types created in
// 20260830140000_workspace_risks.sql one label for one label. The register is scoped to the
// WORKSPACE — the group that carries the membership — and not to a single project, so one
// register covers everything the group is accountable for. The UI's labels and scoring
// policy live in apps/ui/src/lib/risk.ts, because they are copy and risk-method policy, not
// storage.
export type { RiskKind, RiskCategory, RiskResponse, RiskStatus } from "@kermanych/core";

// One row of the register. `code`, `exposure`, `emv`, `residualExposure`, `closedAt` and
// every audit field are SERVER-owned (generated columns and workspace_risks_touch()), which
// is why none of them appear on the insert or patch types.
export type WorkspaceRisk = {
  id: string;
  workspaceId: string;
  code: string;
  kind: RiskKind;
  category: RiskCategory;
  // The statement, in the three parts that make it scoreable.
  cause: string;
  event: string;
  consequence: string;
  probability: number;
  impact: number;
  exposure: number;
  costImpact?: number;
  probabilityPct?: number;
  emv?: number;
  // ISO date (YYYY-MM-DD), not a timestamp: proximity is a calendar answer.
  proximity?: string;
  response: RiskResponse;
  responseActions: string;
  actionOwner?: string;
  actionDue?: string;
  riskOwner?: string;
  residualProbability?: number;
  residualImpact?: number;
  residualExposure?: number;
  earlyWarning: string;
  status: RiskStatus;
  closureNote: string;
  closedAt?: string;
  raisedAt: string;
  raisedBy?: string;
  lastReviewedAt: string;
  updatedAt: string;
  updatedBy?: string;
};

export type WorkspaceRiskInsert = {
  workspaceId: string;
  kind: RiskKind;
  category: RiskCategory;
  cause: string;
  event: string;
  consequence: string;
  probability: number;
  impact: number;
  costImpact?: number;
  probabilityPct?: number;
  proximity?: string;
  response: RiskResponse;
  responseActions?: string;
  actionOwner?: string;
  actionDue?: string;
  riskOwner?: string;
  residualProbability?: number;
  residualImpact?: number;
  earlyWarning?: string;
  status?: RiskStatus;
  closureNote?: string;
};

// `null` clears an optional column; an absent key leaves it alone. `lastReviewedAt` is the
// only audit field a client may write, and only to the current instant — that write IS the
// «reviewed at the cadence» record the event log picks up.
export type WorkspaceRiskPatch = {
  kind?: RiskKind;
  category?: RiskCategory;
  cause?: string;
  event?: string;
  consequence?: string;
  probability?: number;
  impact?: number;
  costImpact?: number | null;
  probabilityPct?: number | null;
  proximity?: string | null;
  response?: RiskResponse;
  responseActions?: string;
  actionOwner?: string | null;
  actionDue?: string | null;
  riskOwner?: string | null;
  residualProbability?: number | null;
  residualImpact?: number | null;
  earlyWarning?: string;
  status?: RiskStatus;
  closureNote?: string;
  lastReviewedAt?: string;
};

export type RiskEventKind = "created" | "scored" | "response" | "status" | "reviewed" | "edited";

// An append-only line of a risk's history. `fromValue`/`toValue` carry machine tokens —
// enum labels for `status`/`response`, `3x4 / 2x2` for `scored` — so the UI phrases them
// with the same label tables it renders the row itself with.
export type WorkspaceRiskEvent = {
  id: number;
  riskId: string;
  at: string;
  actor?: string;
  kind: RiskEventKind;
  fromValue: string;
  toValue: string;
};

// No `platform` column beside these: a release note covers one or more projects, and a
// project is already one shipping shape (core/release-notes.ts says why).

// One project a note was generated from, and the branch that was read for it. A snapshot
// taken at generation: `projectId` is absent for a note stored before the list existed
// whose project row has since been deleted, and `projectName` keeps the label readable then.
export type ReleaseNoteSource = {
  projectId?: string;
  projectName: string;
  branch: string;
};

// One generated release note. Everything except `title` and `bodyMd` is fixed at
// generation time — the trigger workspace_release_notes_touch() freezes the provenance
// columns on update — which is why the patch type below carries only those two.
export type WorkspaceReleaseNote = {
  id: string;
  workspaceId: string;
  // The projects and their branches, in the order the note writes its sections — what a
  // screen shows as the note's provenance. Always at least one: a note stored before the
  // list existed is read as the one project its summary columns below name.
  sources: ReleaseNoteSource[];
  // A SUMMARY of `sources`, kept for readers that only need a label (and for builds that
  // predate the list). `projectId` is set only for a single-project note — and absent when
  // that project row was deleted after the note was generated; `projectName` and `branch`
  // are the names and the branches joined with « + ».
  projectId?: string;
  projectName: string;
  branch: string;
  // Inclusive ISO dates (YYYY-MM-DD): the range is a calendar answer, like `proximity`.
  rangeFrom: string;
  rangeTo: string;
  title: string;
  bodyMd: string;
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
};

// The summary columns are derived from `sources` by createWorkspaceReleaseNote, so a caller
// cannot store a label that disagrees with the list.
export type WorkspaceReleaseNoteInsert = {
  workspaceId: string;
  sources: ReleaseNoteSource[];
  rangeFrom: string;
  rangeTo: string;
  title: string;
  bodyMd: string;
};

export type WorkspaceReleaseNotePatch = {
  title?: string;
  bodyMd?: string;
};

// A documentation link on the Project Documentation screen: a page that lives outside every
// repository (Google Doc, Figma, a published artifact), shared by the whole WORKSPACE. Only the
// pointer is stored — the page is loaded by each member's app from its own host. `workspaceId`
// and the created_* provenance are frozen by workspace_doc_links_touch(), so the patch carries
// title and url only.
export type WorkspaceDocLink = {
  id: string;
  workspaceId: string;
  title: string;
  url: string;
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
};

export type WorkspaceDocLinkInsert = {
  workspaceId: string;
  title: string;
  url: string;
};

export type WorkspaceDocLinkPatch = {
  title?: string;
  url?: string;
};

// ── Jira mirror ───────────────────────────────────────────────────────────────
// One Jira board mirrored per workspace (spec 2026-09-02). These are the camelCase
// shapes of the jira_* tables; jira.ts owns the snake_case boundary. Jira is the
// source of truth — every row here is a cache overwritten from Jira, never merged.

// Jira's own three-way status categorisation. The launch flow's «already in
// progress — don't move it» rule reads THIS, never the free-form status name.
export type JiraStatusCategory = "new" | "indeterminate" | "done";

export type JiraIntegration = {
  id: string;
  workspaceId: string;
  siteUrl: string;
  projectKey: string;
  boardId: number;
  boardName: string;
  connectedBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type JiraIntegrationInsert = {
  workspaceId: string;
  siteUrl: string;
  projectKey: string;
  boardId: number;
  boardName: string;
};

export type JiraSyncState = {
  integrationId: string;
  workspaceId: string;
  lastSyncedAt?: string;
  // High-water Jira `updated` timestamp; absent forces a full sweep.
  syncCursor?: string;
};

export type JiraColumn = {
  integrationId: string;
  workspaceId: string;
  position: number;
  name: string;
  // One Jira board column maps a SET of statuses — Jira's model, kept verbatim.
  statusIds: string[];
};

export type JiraIssue = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  key: string;
  summary: string;
  // Jira's renderedFields HTML. Stored as Jira said it; the UI sanitizes on display.
  descriptionHtml: string;
  typeName: string;
  typeIcon: string;
  priorityName: string;
  priorityIcon: string;
  labels: string[];
  // Jira's time tracking, all three in Jira's own duration spelling («2w 3d 4h»); blank =
  // Jira holds none. `originalEstimate` is planned, `timeSpent` is the sum of the issue's
  // worklogs, and `remainingEstimate` is what logging work adjusts.
  originalEstimate: string;
  timeSpent: string;
  remainingEstimate: string;
  // The same three counters in SECONDS, straight from Jira's `timetracking.*Seconds` —
  // the only form Team Capacity can add up. 0 = Jira holds none.
  originalEstimateSeconds: number;
  timeSpentSeconds: number;
  remainingEstimateSeconds: number;
  // Jira's planning dates in Jira's own spelling (YYYY-MM-DD); blank = not set.
  // `dueDate` is the system `duedate`; `startDate` is the site's «Start date» field,
  // which a site may not have at all — then it stays blank and is not editable.
  startDate: string;
  dueDate: string;
  assigneeAccountId?: string;
  assigneeName?: string;
  assigneeAvatar?: string;
  reporterName?: string;
  statusId: string;
  statusName: string;
  statusCategory: JiraStatusCategory;
  parentKey?: string;
  jiraUpdatedAt: string;
  // Launch binding: the Kermanych repo a launch chose (remembered for relaunches)
  // and the shadow tasks row the session pipeline runs on.
  kermanychProjectId?: string;
  taskId?: string;
  updatedAt: string;
};

export type JiraComment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  commentId: string;
  authorName: string;
  authorAvatar: string;
  bodyHtml: string;
  jiraCreatedAt: string;
  jiraUpdatedAt: string;
};

export type JiraWorklog = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  worklogId: string;
  // Jira's accountId for the author. What «may I edit this entry?» is decided from: Jira
  // gates a worklog write on own-versus-all permissions, and a display name cannot answer
  // that. Blank for rows mirrored before it was recorded — read as «not mine».
  authorAccountId: string;
  authorName: string;
  authorAvatar: string;
  timeSpent: string;
  seconds: number;
  startedAt: string;
  commentHtml: string;
};

export type JiraAttachment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  attachmentId: string;
  filename: string;
  mime: string;
  size: number;
  authorName: string;
  jiraCreatedAt: string;
};

// ── Linear mirror ─────────────────────────────────────────────────────────────
// One Linear team's board mirrored per workspace. Structural twin of the Jira mirror
// above, kept entirely separate so a workspace may connect both at once. These are the
// camelCase shapes of the linear_* tables; linear.ts owns the snake_case boundary.
// Linear is the source of truth — every row here is a cache overwritten from Linear,
// never merged.

// Linear's workflow-state type mapped onto Jira's three-way categorisation. The launch
// flow's «already in progress — don't move it» rule reads THIS, never the free-form
// state name: started -> indeterminate; completed/canceled -> done; everything else -> new.
export type LinearStatusCategory = "new" | "indeterminate" | "done";

export type LinearIntegration = {
  id: string;
  workspaceId: string;
  orgUrlKey: string;
  teamKey: string;
  // Linear ids are UUID strings, not numbers.
  teamId: string;
  teamName: string;
  connectedBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type LinearIntegrationInsert = {
  workspaceId: string;
  orgUrlKey: string;
  teamKey: string;
  teamId: string;
  teamName: string;
};

export type LinearSyncState = {
  integrationId: string;
  workspaceId: string;
  lastSyncedAt?: string;
  // High-water Linear `updatedAt` timestamp; absent forces a full sweep.
  syncCursor?: string;
};

export type LinearColumn = {
  integrationId: string;
  workspaceId: string;
  position: number;
  name: string;
  // One Linear column maps a SINGLE workflow state; the array keeps parity with the
  // Jira mirror (which maps a set) and holds exactly one id in practice.
  stateIds: string[];
};

export type LinearIssue = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  key: string;
  title: string;
  // Linear's markdown description. Stored as Linear said it; the UI renders on display.
  descriptionMd: string;
  // Linear priority: 0 None, 1 Urgent, 2 High, 3 Medium, 4 Low.
  priority: number;
  priorityName: string;
  // Linear's story-point estimate; 0 = none.
  estimate: number;
  labels: string[];
  assigneeId?: string;
  assigneeName?: string;
  assigneeAvatar?: string;
  stateId: string;
  stateName: string;
  stateCategory: LinearStatusCategory;
  parentKey?: string;
  url: string;
  // Linear's planning dates in its own spelling (YYYY-MM-DD); blank = not set.
  // `startDate` mirrors the date part of `startedAt` and is read-only (Linear has no
  // user-editable start date); `dueDate` is the TimelessDate `dueDate`.
  startDate: string;
  dueDate: string;
  linearUpdatedAt: string;
  // Launch binding: the Kermanych repo a launch chose (remembered for relaunches)
  // and the shadow tasks row the session pipeline runs on.
  kermanychProjectId?: string;
  taskId?: string;
  updatedAt: string;
};

export type LinearComment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  commentId: string;
  authorName: string;
  authorAvatar: string;
  bodyMd: string;
  createdAt: string;
  updatedAt: string;
};

export type LinearAttachment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  attachmentId: string;
  title: string;
  subtitle: string;
  url: string;
  createdAt: string;
};

// ── Plane mirror ──────────────────────────────────────────────────────────────
// Up to ten Plane projects mirrored per workspace (spec 2026-11-04), the Jira multi-board
// rule. Structural twin of the Jira mirror above, kept entirely separate so a workspace may
// connect Jira, Linear and Plane at once. These are the camelCase shapes of the plane_*
// tables; plane.ts owns the snake_case boundary. Plane is the source of truth — every row
// here is a cache overwritten from Plane, never merged. Field names that mean the same as
// Jira's (`assigneeAccountId`, `statusCategory`, `originalEstimateSeconds`, …) are spelled
// the same, so capacity and the Home widgets read either tracker through one shape.

// Plane's state group mapped onto Jira's three-way categorisation. The launch flow's
// «already in progress — don't move it» rule reads THIS, never the free-form state name:
// backlog/unstarted -> new; started -> indeterminate; completed/cancelled -> done.
export type PlaneStatusCategory = "new" | "indeterminate" | "done";

export type PlaneIntegration = {
  id: string;
  workspaceId: string;
  // The Plane WEB origin («https://app.plane.so» for Cloud, the instance origin when
  // self-hosted) — the api derives the REST base from it.
  siteUrl: string;
  workspaceSlug: string;
  // Plane ids are UUID strings.
  projectId: string;
  // The project's key prefix («WEB»): a work item's key is `${identifier}-${sequence_id}`.
  projectIdentifier: string;
  projectName: string;
  connectedBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type PlaneIntegrationInsert = {
  workspaceId: string;
  siteUrl: string;
  workspaceSlug: string;
  projectId: string;
  projectIdentifier: string;
  projectName: string;
};

export type PlaneSyncState = {
  integrationId: string;
  workspaceId: string;
  lastSyncedAt?: string;
  // High-water Plane `updated_at` timestamp; absent forces a full sweep.
  syncCursor?: string;
};

export type PlaneColumn = {
  integrationId: string;
  workspaceId: string;
  position: number;
  name: string;
  // One Plane column maps a SINGLE state; the array keeps parity with the Jira mirror
  // (which maps a set) and holds exactly one id in practice.
  stateIds: string[];
  // The state's group (backlog | unstarted | started | completed | cancelled) and colour,
  // as Plane said them. Columns are ordered by group first, then by Plane's sequence.
  stateGroup: string;
  color: string;
};

export type PlaneIssue = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  // `${projectIdentifier}-${sequence_id}`, Plane's human key («WEB-42»).
  key: string;
  summary: string;
  // Plane's editor HTML (`description_html`). Stored as Plane said it; the UI sanitizes on
  // display.
  descriptionHtml: string;
  // The work-item type's name (Plane Pro); blank when the project has no types.
  typeName: string;
  // Plane's fixed enum: urgent | high | medium | low | none.
  priority: string;
  labels: string[];
  // The estimate point the item carries, and its display value («3», «M», «90»); blank =
  // none.
  estimatePointId?: string;
  estimate: string;
  // Filled only for a `time`-type estimate (its value read as minutes); 0 otherwise, so
  // capacity reports Plane items as unestimated rather than inventing hours.
  originalEstimateSeconds: number;
  // The item's worklog total, in Jira's display spelling («1h 30m») and in seconds; blank
  // and 0 when time tracking is off or nothing is logged.
  timeSpent: string;
  timeSpentSeconds: number;
  // Plane's planning dates (`start_date`, `target_date`) in its own spelling
  // (YYYY-MM-DD); blank = not set.
  startDate: string;
  dueDate: string;
  // The FIRST assignee: Kermanych shows one person per ticket (spec Decision 6).
  assigneeAccountId?: string;
  assigneeName?: string;
  assigneeAvatar?: string;
  reporterName?: string;
  statusId: string;
  statusName: string;
  statusCategory: PlaneStatusCategory;
  parentKey?: string;
  planeUpdatedAt: string;
  // When this item's comments/attachments/worklogs were last mirrored. Absent or older
  // than `planeUpdatedAt` = due for a child refresh (the sync drains a few per tick).
  childrenSyncedAt?: string;
  // Launch binding: the Kermanych repo a launch chose (remembered for relaunches)
  // and the shadow tasks row the session pipeline runs on.
  kermanychProjectId?: string;
  taskId?: string;
  updatedAt: string;
};

export type PlaneComment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  commentId: string;
  authorName: string;
  authorAvatar: string;
  bodyHtml: string;
  planeCreatedAt: string;
  planeUpdatedAt: string;
};

export type PlaneWorklog = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  worklogId: string;
  // Plane's user id for the author: what «may I edit this entry?» is decided from (own
  // entries, or any entry for a project admin).
  authorAccountId: string;
  authorName: string;
  authorAvatar: string;
  // Plane keeps minutes; the mirror keeps Jira's display spelling («1h 30m») and seconds.
  timeSpent: string;
  seconds: number;
  // Plane has no work-date field: this is the entry's `created_at`.
  startedAt: string;
  description: string;
};

export type PlaneAttachment = {
  integrationId: string;
  workspaceId: string;
  issueId: string;
  attachmentId: string;
  filename: string;
  mime: string;
  size: number;
  authorName: string;
  planeCreatedAt: string;
};

// ── Slack integration ─────────────────────────────────────────────────────────
// One Slack channel bound per workspace; its messages that @-mention the bot are questions
// answered from the workspace's indexed documentation. The camelCase shape of
// workspace_slack_integrations; slack.ts owns the snake_case boundary. Addresses only —
// the bot/app tokens never leave each machine's registry SQLite.
export type SlackIntegration = {
  id: string;
  workspaceId: string;
  // Slack ids are opaque strings (T…, C…/G…, U…).
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  // The bot's own user id: recognises a follow-up's @-mention and the bot's own messages.
  botUserId: string;
  connectedBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type SlackIntegrationInsert = {
  workspaceId: string;
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  botUserId: string;
};

// ── Release notes → Slack ─────────────────────────────────────────────────────
// The channel a workspace's release notes are sent to, and the Slack app every member
// authorizes to post there under their own name. The camelCase shape of
// workspace_release_notes_slack; slack.ts owns the snake_case boundary. Addresses only —
// each member's user token never leaves their machine's registry SQLite.
export type ReleaseNotesSlack = {
  id: string;
  workspaceId: string;
  // The Slack app's Client ID — public, part of every authorize URL.
  clientId: string;
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  configuredBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type ReleaseNotesSlackInsert = {
  workspaceId: string;
  clientId: string;
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
};

// ── Password vault ────────────────────────────────────────────────────────────
// The workspace "Storage" section. A password is split across two rows in Postgres — the
// TITLE every member may read (`workspace_passwords`) and the SECRET only a manager/owner or
// an approved developer may read (`workspace_password_secrets`) — because RLS is row-level,
// so hiding the secret from a title-reader needs a second table, not a second column. See
// 20260907120000_workspace_passwords.sql. The three types below mirror that split; a
// developer's client simply never receives a `WorkspacePasswordSecret` it is not entitled to.
export type WorkspacePassword = {
  id: string;
  workspaceId: string;
  title: string;
  createdBy?: string;
  createdAt: string;
  updatedBy?: string;
  updatedAt: string;
};

// One additional field on a password: a label, a value, and whether the value is itself a
// secret (masked on screen) or descriptive text (shown as-is). Lives with the secret, so it
// has exactly the secret's readers.
export type WorkspacePasswordField = {
  label: string;
  value: string;
  secret: boolean;
};

// The contents, read only when `can_read_password_secret` permits. `secret` may be an empty
// string — a file-only credential is valid — but the row always exists for a password.
// `filePath` is the object path in the private `password-files` bucket (never a URL; the
// screen mints a signed URL on demand); `fileName` is the original name for the download.
// `twoFactorOwner` is free text naming who holds the second factor; Postgres refuses it
// unless `requiresTwoFactor` is set.
export type WorkspacePasswordSecret = {
  passwordId: string;
  secret: string;
  fields: WorkspacePasswordField[];
  requiresTwoFactor: boolean;
  twoFactorOwner?: string;
  filePath?: string;
  fileName?: string;
  updatedBy?: string;
  updatedAt: string;
};

// Everything inside a password except its file, which has its own upload/clear calls. The
// editor always sends the whole set on create; a patch sends only the keys that changed.
export type WorkspacePasswordContents = {
  secret: string;
  fields: WorkspacePasswordField[];
  requiresTwoFactor: boolean;
  twoFactorOwner?: string;
};

// Create carries both halves in one call from the editor; the cloud module writes the title
// row, then the secret row, then (if a file was picked) uploads it. Manager/owner only, by RLS.
export type WorkspacePasswordInsert = WorkspacePasswordContents & {
  workspaceId: string;
  title: string;
};

// A rename touches only the title row. The secret row has its own patch
// (`WorkspacePasswordSecretPatch`), so a rename never rewrites the secret, and vice versa.
export type WorkspacePasswordPatch = {
  title: string;
};

// An absent key leaves that column alone. `twoFactorOwner: null` clears it — unticking 2FA
// sends `requiresTwoFactor: false` together with it, since Postgres refuses an owner without
// the flag.
export type WorkspacePasswordSecretPatch = {
  secret?: string;
  fields?: WorkspacePasswordField[];
  requiresTwoFactor?: boolean;
  twoFactorOwner?: string | null;
};

// The seat a holder reads a password through: the workspace owner, a seated manager, or an
// approved grant (a share, or an approved request). Only a grant can be revoked.
export type PasswordHolderVia = "owner" | "manager" | "grant";

// One person who may read a password's secret, as `list_password_holders` reports it: the
// owner, a seated manager, or an approved requester. Profile fields come with the row, so a
// face can be drawn before the workspace roster has loaded.
export type PasswordHolder = {
  passwordId: string;
  userId: string;
  via: PasswordHolderVia;
  githubUsername?: string;
  displayName?: string;
  avatarUrl?: string;
};

// What was opened: the contents (secret, fields, 2FA note) or the attached file.
export type PasswordViewKind = "secret" | "file";

// One entry of a password's view log, as `list_password_views` reports it to the workspace
// owner and managers. `viewerId` is absent once the viewer's account is deleted; a viewer who
// only left the workspace is still named by the profile fields.
export type PasswordView = {
  id: number;
  kind: PasswordViewKind;
  viewedAt: string;
  viewerId?: string;
  githubUsername?: string;
  displayName?: string;
  avatarUrl?: string;
};

export type PasswordAccessStatus = "pending" | "approved" | "declined";

// One row of the request -> approve/decline ledger, one per (password, requester). Written
// only by the `request_password_access` / `decide_password_access` / `share_password(_with_members)`
// rpcs, removed by `revoke_password_access` and when its requester leaves the workspace; a shared row is born approved, with
// `requesterId` the recipient and `decidedBy` the sharer. A developer sees their own rows; a
// manager/owner sees every row in the workspace.
export type WorkspacePasswordAccess = {
  id: string;
  passwordId: string;
  workspaceId: string;
  requesterId: string;
  status: PasswordAccessStatus;
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
};
