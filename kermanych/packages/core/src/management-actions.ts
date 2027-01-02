// packages/core/src/management-actions.ts
// The wire protocol between the Менеджмент assistant and the app.
//
// omp's RPC has no structured-output mode and no way to register a custom tool
// (apps/api/src/rpc/rpc-session.ts: the only outbound verbs are prompt/follow_up/steer),
// so the model's one channel back is prose. It therefore emits an action as a fenced block
// inside its answer and the app parses it out:
//
//     ```kermanych-action
//     { "kind": "unsupported", "section": "management-capacity", "request": "додай людину" }
//     ```
//
// Two rules make that safe rather than merely convenient:
//
//   * the app NEVER executes what it cannot validate — `parseManagementReply` returns only
//     actions that already type-check, and reports the rest as rejections the chat shows;
//   * an action that WRITES runs in the browser under the user's own JWT, so RLS decides
//     what a given member may actually change. A hallucinated action is refused by
//     Postgres, not by trust in the model.
//
// There are four action kinds. `unsupported` writes nothing and is the whole of the
// requirement «if the assistant cannot act on a page, it must say why» — every section
// whose ./management row is not `read_write` can only be answered with it. `risk.create`
// and `risk.update` are the write path into the Risk Registry (`workspace_risks`); they
// carry that schema's vocabulary, validated here against ./risks, so a category Postgres
// never heard of is refused in the browser with a sentence naming it rather than as a 400
// from PostgREST. `release.notes` is the write path into Release Notes, and the one action
// that is not a row insert: it asks the LOCAL api to write a document from a branch's git
// history and the browser then stores it, so what is validated here is the ask — a project,
// a branch and an inclusive calendar range.
import {
  isRiskCategory,
  isRiskKind,
  isRiskResponse,
  isRiskStatus,
  isTerminalRiskStatus,
  RISK_CATEGORY_VALUES,
  RISK_RESPONSES_BY_KIND,
  RISK_SCORE_MAX,
  RISK_SCORE_MIN,
  RISK_STATUS_VALUES,
  type RiskCategory,
  type RiskKind,
  type RiskResponse,
  type RiskStatus,
} from "./risks";
import { isReleaseDate, RELEASE_GROUPINGS, type ReleaseGrouping } from "./release-notes";
import type { SessionStatus, Usage } from "./types";
import type { ChatHistoryTurn } from "./chat-history";
import type { Locale, ManagementRejection, Notice } from "./i18n-codes";
import { BRANCH_PREFIXES, type BranchPrefix } from "./worktree-names";

// The fence info string. Distinct from `json` on purpose: a model quoting example JSON in
// its prose must not be mistaken for an instruction to act.
export const MANAGEMENT_ACTION_FENCE = "kermanych-action";

// One risk as the assistant may state it. Deliberately NOT the whole of `WorkspaceRiskInsert`:
//
//   * `code`, `exposure`, `emv`, `residualExposure` and every audit column are minted by
//     Postgres (workspace_risks_touch), so nothing here can name them;
//   * `riskOwner` and `actionOwner` are profile uuids. A model cannot know one, and a
//     guessed uuid is either a foreign-key error or — worse — somebody else. Owners are
//     assigned on the screen, and the prompt says so.
export type ManagementRiskFields = {
  kind: RiskKind;
  category: RiskCategory;
  // cause -> event -> consequence, all three required and non-blank: the difference between
  // a register that can be scored and a list of worries.
  cause: string;
  event: string;
  consequence: string;
  probability: number;
  impact: number;
  response: RiskResponse;
  // Required unless the strategy is `accept` — «monitor» is not a response.
  responseActions: string;
  earlyWarning?: string;
  // ISO calendar date, YYYY-MM-DD.
  proximity?: string;
  actionDue?: string;
  // The quantitative lane: both halves or neither, or the EMV is a made-up number.
  costImpact?: number;
  probabilityPct?: number;
  // The score after the response lands: both halves or neither.
  residualProbability?: number;
  residualImpact?: number;
  status?: RiskStatus;
  // Required by `status`, not by this type: a terminal status without a reason is refused.
  closureNote?: string;
};

// Every field optional, because an update names only what changes. `null` is not accepted:
// clearing a column is a screen operation, and a model that means «unchanged» writes null
// far more often than it means «erase this».
export type ManagementRiskPatch = Partial<ManagementRiskFields>;

// The two files the Risk Registry's Export dialog writes: a PDF to read, an Excel sheet to
// work in. The executor hands `risk.export` to the same save path that dialog uses, so this
// list is the dialog's list and nothing else.
export const RISK_EXPORT_FORMATS = ["pdf", "xlsx"] as const;
export type RiskExportFormat = (typeof RISK_EXPORT_FORMATS)[number];

// ── Tickets ───────────────────────────────────────────────────────────────────

// One ticket, in the five slots a project manager's ticket actually has.
//
// The fields are NAMED rather than handed over as one `description` blob, and that split is
// the whole mechanism behind the requirement that a ticket filed from this chat reads like a
// senior manager wrote it:
//
//   * a blob satisfies «business context, user flow, acceptance criteria» on the turn it is
//     asked for and forgets it on the next one, while a record with these slots cannot be
//     filed at all without `context` and at least one acceptance criterion;
//   * `renderTicketDescription` is the ONLY thing that turns them into prose, so the
//     headings, their order and their language belong to the app — every ticket on the board
//     therefore has the same shape whichever turn produced it. They are English for the
//     reason the slots they head are (`ticketProtocol`, «МОВА ТІКЕТА»): a card whose body is
//     English under Ukrainian headings is one ticket written in two languages;
//   * every slot is business-facing by construction. There is no field for a design, a
//     schema, a library or a migration, which is how «a ticket states no technical
//     decisions» stops being an instruction the model may drift from and becomes a shape it
//     cannot express.
//
// Voice is the one part of that requirement no type can hold, so it is stated in the prompt
// (`ticketProtocol`) — and `openQuestion` below refuses the failure voice alone would let
// through: a ticket that ships the assistant's own uncertainty to whoever picks it up.
export type ManagementTicketFields = {
  // One line. Not a summary of the body — the string that has to be recognisable in a
  // kanban column.
  title: string;
  // WHY this work exists and for whom, in business terms. Required: a ticket without it is
  // an instruction, and an instruction is what a manager's ticket is specifically not.
  context: string;
  // The user-visible flow, one step per entry. Optional, because not every ticket is a
  // journey — «зібрати пакет рахунків за вересень» has no screens — and an invented flow is
  // worse than an absent one.
  userFlow?: string[];
  // What must be observably true before the ticket may be closed. At least one, and each a
  // statement somebody can check without reading code.
  acceptanceCriteria: string[];
  // What this ticket deliberately does NOT cover, so its scope is stated rather than
  // assumed. Optional.
  outOfScope?: string[];
};

// The body of a ticket, rendered once and identically wherever it is filed.
//
// Markdown, because `tasks.description` is rendered as markdown on «Дошка»; the api's
// `jira_create_issue` tool feeds the same string to Jira, split into ADF paragraphs, so the
// headings survive as lines there too. One renderer rather than two: a ticket that reads
// differently depending on which board it landed on is the same defect as two section tables.
export function renderTicketDescription(t: ManagementTicketFields): string {
  const out: string[] = ["## Context", t.context];
  if (t.userFlow?.length) {
    out.push("", "## User flow");
    t.userFlow.forEach((step, i) => out.push(`${i + 1}. ${step}`));
  }
  out.push("", "## Acceptance criteria");
  for (const c of t.acceptanceCriteria) out.push(`- [ ] ${c}`);
  if (t.outOfScope?.length) {
    out.push("", "## Out of scope");
    for (const s of t.outOfScope) out.push(`- ${s}`);
  }
  return out.join("\n");
}

// The fields a `todo.update` may state, each optional — an update names only what changes.
// `kind` is the ITEM's marker (checkbox or numbered run), not the action's discriminator;
// nesting it here is why `todo.update` carries a `patch` rather than flat fields, the same
// collision `risk.create` avoids by nesting under `risk`.
export type ManagementTodoPatch = { text?: string; kind?: "check" | "number"; done?: boolean };

export type ManagementAction =
  // The model was asked to change a section that cannot be changed. It reports WHICH
  // section and WHAT was asked; the reason shown to the user is read from the section
  // table (./management `limitation`), never from the model. That is what keeps the
  // refusal honest when the model would rather be agreeable.
  | { kind: "unsupported"; section: string; request: string }
  // Add one row to the project's risk register.
  | { kind: "risk.create"; risk: ManagementRiskFields }
  // Change one, named by the register code the operator sees (`R-003`) — never by uuid,
  // which the model has no honest way to know and every way to invent.
  | { kind: "risk.update"; code: string; patch: ManagementRiskPatch }
  // Remove one from the register entirely, named by the same register code `risk.update`
  // names. This is a HARD delete: the row goes, and `workspace_risk_events` follows it
  // through `on delete cascade`, so the risk's audit trail goes with it.
  //
  // It carries no other field on purpose. A delete has nothing to shape — there is no
  // patch to validate and no body to state — and a `reason` here would be a string written
  // into nothing, since the row that would have held it is the row being removed. The
  // operator's reason lives in the chat transcript, which survives the risk.
  //
  // Note this is the one risk action whose RLS gate is narrower than the register's own:
  // insert and update are workspace-member, delete is workspace-OWNER. A member who asks
  // the assistant to delete gets a postgrest refusal printed verbatim into the transcript
  // rather than a silent no-op — see the executor in stores/management-chat.ts.
  | { kind: "risk.delete"; code: string }
  // Hand the register to the operator as a file — the Risk Registry's Export button, asked
  // for in words. Writes nothing: the browser builds the file from the register it already
  // holds (apps/ui/src/lib/risk-export.ts) and saves it through the same path the dialog
  // does, so a file from the chat is byte-for-byte the file from the button.
  //
  // `codes` narrows it to named rows, by the register code for `risk.update`'s reason.
  // Absent means the whole register. A subset the operator described rather than listed
  // («відкриті загрози», «все, що вище 12») is resolved by the MODEL into codes off the
  // register in the context block — the executor never interprets a filter it could get
  // subtly wrong, it only looks up the rows it was named.
  | { kind: "risk.export"; format: RiskExportFormat; codes?: string[] }
  // Write a new release note for one project of the workspace and store it. The project is
  // named the way the model was shown it — by NAME, in the prompt's repository list — for
  // the reason `risk.update` names a register code: a uuid is something the model has no
  // honest way to know and every way to invent, and the browser holds the list to resolve
  // it against. The branch and the inclusive range are the operator's own words, so this
  // action carries nothing the chat could not have been told. `groupBy` is present only when
  // the operator asked for a per-person report; absent is the original by-topic document.
  | {
      kind: "release.notes";
      project: string;
      branch: string;
      rangeFrom: string;
      rangeTo: string;
      groupBy?: ReleaseGrouping;
    }
  // File one card on the workspace's own board — «Дошка» → «Задачі», which is `tasks` rows
  // and therefore the DEFAULT board: it is the one that always exists, needs no integration
  // and no personal token, and every member of the workspace can already see it. A request
  // that does not name a board lands here; a tracker issue is filed only when the operator
  // named Jira or Plane, and then not through an action block at all but live, through the
  // api's tracker tools during the turn (the reply reports it in `trackerChanges`).
  //
  // `project` is a NAME from the prompt's repository list, for the reason `release.notes`
  // names one: a card belongs to exactly one `projects` row, a uuid is something the model
  // has no honest way to know and every way to invent, and the browser holds the list to
  // resolve it against. `assignee` is likewise a name off the roster printed in the context
  // block — `tasks.assignee_id` is a profile uuid, and a guessed one is either a
  // foreign-key error or, worse, somebody else's queue.
  //
  // `prefix` is the one launch hint a manager legitimately knows (this is a fix). Everything
  // else the board's own form offers — model, effort, base branch, worktree — is a launch
  // decision, which is exactly the kind of technical decision a ticket from this surface must
  // not carry. The platform belongs to the project, not to a card.
  | {
      kind: "ticket.create";
      project: string;
      ticket: ManagementTicketFields;
      assignee?: string;
      prefix?: BranchPrefix;
      // NAMES of the operator's attached files, accepted here and honoured NOWHERE: `tasks`
      // has no attachment storage, so a card on this board cannot carry a file. It is parsed
      // rather than dropped because dropping it is silent — the operator asked for a ticket
      // WITH a file, and «тікет створено» beside a file nobody mentioned again is the
      // failure this field exists to make visible. The executor files the card and says the
      // files stayed in the chat.
      attachments?: string[];
    }
  // The ticket was NOT written, because writing it would have required the assistant to
  // decide something only the operator can. Writes nothing — its whole job is to make the
  // app state that, in the app's own voice, exactly as `unsupported` does for a section that
  // cannot be changed.
  //
  // It exists because the requirement has two halves and prose only covers the first: an
  // assistant with open questions must ASK them, and until they are answered the ticket must
  // not be created. A question buried in a paragraph is easy to read past, and the operator
  // then waits for a card that was never filed. This way the transcript carries one
  // unmistakable line — «тікет не створено, очікую відповіді» — beside the numbered
  // questions, and the next turn either answers them or the ticket stays unfiled.
  | { kind: "ticket.questions"; forTicket: string; questions: string[] }
  // Hand one card of the workspace's OWN board to somebody, or to nobody — never a tracker's
  // ticket: Jira and Plane are changed live by the api's tools. The one field of an existing card
  // this surface writes: its status is the state of the agent's session, which no person moves.
  //
  // `ticket` is the `ref` the context block prints beside the card (ManagementBoardRow).
  // `assignee` is a name off the roster, as in `ticket.create`; "" takes the assignee off. It is
  // required, because a block that forgot the field must not read as «unassign».
  | { kind: "ticket.assign"; ticket: string; assignee: string }
  // The operator's personal Action List on the Home overview — the section management-home
  // is writable through. Full CRUD: `todo.create` appends, `todo.update` changes one and
  // `todo.delete` removes one, each addressed by the 1-based position the digest prints as
  // `#N` — the list's ids are browser-minted uuids the prompt never shows and the model has
  // no honest way to name, so position is the only handle it can hold. Reading is the digest
  // itself: the list travels on every ask as `context.home.todo`, so the model already sees
  // what it edits.
  //
  // `text` is PLAIN text: the tile's inline formatting (bold/italic) is the operator's own
  // presentation, and the executor escapes what it stores, so the model can never inject
  // markup into the list. `kind` picks the tile's marker — a checkbox or a numbered run.
  | { kind: "todo.create"; items: { text: string; kind: "check" | "number" }[] }
  // Change one item, named by its `#N` position. The patch states only what moves — new
  // text, a different marker, or the done-mark — the `risk.update` shape.
  | { kind: "todo.update"; index: number; patch: ManagementTodoPatch }
  // Remove one item, named by the same `#N` position. A hard delete of a scratch row; it
  // carries nothing else, because a delete has nothing to shape.
  | { kind: "todo.delete"; index: number };

export type ManagementActionKind = ManagementAction["kind"];
export type ManagementUnsupported = Extract<ManagementAction, { kind: "unsupported" }>;
export type ManagementRiskCreate = Extract<ManagementAction, { kind: "risk.create" }>;
export type ManagementRiskUpdate = Extract<ManagementAction, { kind: "risk.update" }>;
export type ManagementRiskDelete = Extract<ManagementAction, { kind: "risk.delete" }>;
export type ManagementRiskExport = Extract<ManagementAction, { kind: "risk.export" }>;
export type ManagementReleaseNotes = Extract<ManagementAction, { kind: "release.notes" }>;
export type ManagementTicketCreate = Extract<ManagementAction, { kind: "ticket.create" }>;
export type ManagementTicketQuestions = Extract<ManagementAction, { kind: "ticket.questions" }>;
export type ManagementTicketAssign = Extract<ManagementAction, { kind: "ticket.assign" }>;
export type ManagementTodoCreate = Extract<ManagementAction, { kind: "todo.create" }>;
export type ManagementTodoUpdate = Extract<ManagementAction, { kind: "todo.update" }>;
export type ManagementTodoDelete = Extract<ManagementAction, { kind: "todo.delete" }>;

// ── Ask / reply ───────────────────────────────────────────────────────────────

// One project of the scoped workspace, as the BROWSER knows it. The split is deliberate and
// it is the whole reason this type exists instead of a bare `string[]`: `gitRemoteUrl` lives
// only on the cloud row (`CloudProject`) and is never mirrored into the local registry, while
// the on-disk path lives only in that registry and must never be taken from a client. So each
// side sends what only it can know, and the api joins them by id.
export type ManagementWorkspaceProject = {
  id: string;
  gitRemoteUrl?: string;
};

// One file the operator attached to a chat turn: the display name, the mime type and the raw
// base64 payload. Images reach the model natively through omp's image slots; everything else
// the api writes to disk so the read tool can open it.
export type ManagementAttachment = {
  name: string;
  mimeType: string;
  data: string;
};

// One repository of the scoped workspace, as the api resolved it from its LOCAL registry.
// Paths are never taken from the client: the browser sends project ids, the api joins them
// against `~/.kermanych/kermanych.sqlite`, so the prompt cannot be talked into naming a
// directory the operator never bound.
export type ManagementRepo = {
  projectId: string;
  name: string;
  // Absolute path on this machine, empty when the project is not bound here. The assistant
  // gets read-only tools (read/grep/glob) and one --cwd, so it reaches the other repos of
  // the workspace by absolute path.
  localRepoPath: string;
  gitRemoteUrl?: string;
  defaultBranch?: string;
  conventions?: string;
};

// One row of the register as the assistant is shown it: enough to say «this is already
// filed as R-004» and to name a row it wants to update, and no more. The full statement,
// the owners and the audit trail stay on the screen — a prompt that carried the whole
// register would spend the operator's plan re-reading columns the model cannot write.
//
// It travels on the ASK rather than being read by the api, because `workspace_risks` is
// behind RLS and the browser holds the user's JWT. The api has no cloud credentials for it
// and must not grow any: what the assistant may see is exactly what the operator may see.
export type ManagementRiskRow = {
  code: string;
  kind: RiskKind;
  category: RiskCategory;
  // The middle part of the statement — the uncertain event itself, which is what makes a
  // row recognisable in one line.
  event: string;
  probability: number;
  impact: number;
  response: RiskResponse;
  status: RiskStatus;
};

// One teammate of the scoped workspace, as the assistant is shown them: the name the app
// itself renders (`lib/members.ts handleOf` — github handle, then display name, then the raw
// id) and their role.
//
// It exists so a ticket can be ASSIGNED. `tasks.assignee_id` is a profile uuid and the model
// has no honest way to know one, so the operator's «на Олю» has to be matched against a list
// the assistant can actually see, and the browser resolves the name it picked back to the id
// it never sent. The role travels because a manager assigns by it («віддай розробнику»), and
// because it is one word.
//
// Like the register, it travels on the ASK rather than being read by the api:
// `workspace_members` is behind RLS and the browser holds the JWT, so what the assistant may
// see is exactly what the operator may see.
export type ManagementMember = {
  name: string;
  // `owner | manager | developer` as the cloud spells it. A plain string here rather than
  // the union, because that union lives in @kermanych/cloud, which depends on THIS package.
  role: string;
};

// One card of the workspace's own board, on one line: enough to answer «хто чим зайнятий» and
// to name the card in `ticket.assign`. The description stays on the screen.
export type ManagementBoardRow = {
  // The head of the card's id, the handle ЦУК names sessions by. Never the whole uuid: eight
  // characters are what a model copies without a slip.
  ref: string;
  title: string;
  project: string;
  status: SessionStatus;
  // The name the roster prints; blank = nobody.
  assignee: string;
};

// The own board as the browser holds it. Cards that live on a tracker's view and the ones
// hidden from the board are not in it, exactly as on the screen; deleted cards («Архів») are not
// board rows at all.
export type ManagementBoard = {
  // Latest change first.
  rows: ManagementBoardRow[];
  // How many more cards the browser holds beyond `rows`.
  omitted: number;
  // The browser holds the newest cards only and has not loaded the older ones, so neither
  // `rows` nor `omitted` counts them.
  older?: true;
};

// One of the workspace's connected Jira boards, as the assistant is shown it.
//
// The list tells the assistant which boards (and so which Jira projects) exist in this
// workspace, and whether this machine holds the operator's personal Jira token for them
// (`canWrite`). Nothing else: the tickets themselves are read and written LIVE through the
// api's Jira tools during the turn, so no snapshot of issues, assignees or options rides on
// the ask — a copy taken before the turn would be stale by the first write the turn makes.
//
// Both facts matter and they fail differently. No board at all: there is no Jira in this
// workspace and the assistant must say so rather than quietly filing on the native board. A
// board but no token on THIS machine: the board is visible and unwritable, because every Jira
// write is signed with the acting user's own token from the local registry — and «I created
// it» would be a lie one round trip later.
export type ManagementJiraBoard = {
  // Jira's project key (`KRM`) — the prefix of every key on that board, so the assistant can
  // recognise a key the operator quotes at it and knows which project its tools address.
  projectKey: string;
  boardName: string;
  // Whether this operator has a Jira token on this machine.
  canWrite: boolean;
};

// One connected Plane project, the Plane twin of ManagementJiraBoard and for its reasons:
// which projects exist (the identifier is the prefix of every key there, so a quoted
// `WEB-42` names its project) and whether this machine may write to them. A Plane token is
// personal and keyed by the Plane address AND the Plane workspace slug, so the two travel
// with the row — two connected projects may live in different Plane workspaces, and only
// one of them may have a token here. Items, members and labels are read LIVE through the
// api's Plane tools, never shipped from the mirror.
export type ManagementPlaneBoard = {
  projectIdentifier: string;
  projectName: string;
  siteUrl: string;
  workspaceSlug: string;
  // Whether this operator has a Plane token for the project's site and workspace here.
  canWrite: boolean;
};

// One week of somebody's (or everybody's) capacity, in hours with one decimal. `week` is
// the Monday, YYYY-MM-DD. Past weeks carry `loggedH` (worklogs), future weeks `plannedH`
// (remaining estimates spread to their due dates); the current week carries both.
export type ManagementCapacityWeek = { week: string; capacityH: number; plannedH: number; loggedH: number };

// One Jira assignee. `name` blank = the unassigned bucket. Not a `ManagementMember`: the
// estimates belong to Jira accounts, and the two rosters only overlap.
export type ManagementCapacityPerson = {
  name: string;
  weeks: ManagementCapacityWeek[];
  openIssues: number;
  unscheduled: number;
  overdue: number;
};

// The Team Capacity digest: a fixed window of weeks around today, computed in the browser by
// the same function the screen renders (apps/ui/src/lib/capacity.ts), so the assistant's
// numbers are the screen's. Travels on the ask like the register: the mirror is behind RLS.
export type ManagementCapacity = {
  from: string;
  to: string;
  hoursPerDay: number;
  team: ManagementCapacityWeek[];
  persons: ManagementCapacityPerson[];
  unscheduled: number;
  overdue: number;
};

// ── The Home overview digest ──────────────────────────────────────────────────
// What the management-home dashboard shows that the rest of the context does not already
// carry. The capacity and risks tiles mirror `capacity` and `risks` above, so they are NOT
// duplicated here; these four fields are the tiles whose data lives nowhere else in the ask.
// Computed in the browser from the same stores the tiles render
// (apps/ui/src/lib/home-digest.ts), so the assistant's overview is the screen's.

// One tile, in the operator's own reading order, with the spans it occupies on the
// four-column grid — the honest answer to «як виглядає моя головна».
export type ManagementHomeTile = { id: string; w: number; h: number };

// One row of the Action List tile, as plain text: the tile's inline formatting is presentation,
// and a model handed HTML quotes the tags back.
export type ManagementHomeTodoItem = { text: string; kind: "check" | "number"; done: boolean };

export type ManagementHomeTask = { key: string; summary: string; overdue: boolean };

// One person's tickets landing today — the tasks tile's grouping. A blank `name` is the
// unassigned bucket, the same convention ManagementCapacityPerson uses.
export type ManagementHomeTaskGroup = { name: string; tasks: ManagementHomeTask[] };

// A stored release note as the releases tile lists it, newest first.
export type ManagementHomeRelease = { title: string; projectName: string; createdAt: string };

export type ManagementHome = {
  tiles: ManagementHomeTile[];
  todo: ManagementHomeTodoItem[];
  tasksToday: ManagementHomeTaskGroup[];
  releases: ManagementHomeRelease[];
};

// ── Documentation retrieval (RAG) ───────────────────────────────────────────────
// One retrieved documentation fragment: a chunk of a published doc folder, with the
// heading chain and line span that let the citation open the file at the right place
// through useProjectDocs.openFile(). Retrieval happens in the browser BEFORE the turn (a
// single Edge Function round trip that embeds the question and searches), so the agent is
// handed the passages instead of tools to go find them — the agent loop is what the RAG
// feature removes.
export type ManagementDocFragment = {
  folder: string;
  path: string;
  headingPath: string;
  startLine: number;
  endLine: number;
  content: string;
};

// The documentation retrieval result for one turn, spread into the context like capacity
// and home. `status` tells the prompt how to answer:
//   • "ok"          — hybrid (vector + full-text) search ran; answer from `fragments`.
//   • "fulltext"    — Voyage was unreachable, so search degraded to full-text only; the
//                     answer must say retrieval was degraded.
//   • "not-indexed" — the project has no index; the assistant must say so plainly and must
//                     NOT fall back to grepping the repository.
//   • "indexing"    — the project had no index and one is being built now; the assistant says
//                     so and suggests asking again in a few minutes.
// `behind` is set when the search ran over an index older than the checkout: how many files
// differ, and whether they are being indexed now.
export type ManagementDocs = {
  status: "ok" | "fulltext" | "not-indexed" | "indexing";
  projectName: string;
  fragments: ManagementDocFragment[];
  behind?: { files: number; updating: boolean };
};

export type ManagementContext = {
  workspaceName: string;
  // Deliberately NO project name. Nothing on this surface states a «current project» any
  // more: a transcript outlives the selection that opened it, so a line naming one project
  // would be lying about its own scope the moment the operator moved on — while
  // `ManagementRepo[]` already names every project of the group, which is the honest
  // answer to «which of our repos does this affect».
  //
  // Active section, by route name — the assistant answers "about this screen" first.
  section: string;
  // The project's risk register as it stands THIS turn. Re-sent every turn rather than once
  // with the contract: the register changes between turns — not least because the assistant
  // itself just wrote to it — and a stale copy is how it files a duplicate of R-004 or
  // updates a code that no longer means what it did.
  risks: ManagementRiskRow[];
  // The workspace roster, for assigning a ticket on the NATIVE board — and only there.
  // `tasks.assignee_id` is a profile uuid, so this is the set of people that board can name;
  // a Jira issue's assignee is looked up live through the api's Jira tools instead. Re-sent
  // every turn for the register's reason: membership changes, and a name the assistant
  // remembers from turn one is a foreign-key error on turn nine.
  members: ManagementMember[];
  // The workspace's own board («Дошка» → «Задачі»). Re-sent every turn like the register: cards
  // move between turns. Optional: absent when the client predates it or could not read the board,
  // and the prompt then says the board is unavailable — never that it is empty.
  board?: ManagementBoard;
  // The connected Jira boards, empty/absent when the workspace has none. A workspace may
  // connect up to ten. Absent means the assistant may not offer Jira at all — which is also
  // why this is context and not contract: a board connected mid-conversation must reach the
  // model on the next turn.
  jira?: ManagementJiraBoard[];
  // The connected Plane projects (up to ten), absent when the workspace has none — the
  // `jira` field's twin, and context rather than contract for the same reason.
  plane?: ManagementPlaneBoard[];
  // Team Capacity, present only when the workspace has a Jira board. Re-sent every turn:
  // estimates move between turns.
  capacity?: ManagementCapacity;
  // The Home overview digest — the tile layout, the Action List, today's tasks and the
  // recent release notes. Re-sent every turn like the register: the operator edits the Action
  // List between turns, and tiles move. Optional: an old client that omits it keeps the
  // previous behaviour, and the prompt says the overview is unavailable.
  home?: ManagementHome;
  // Retrieved documentation fragments for THIS turn, present only in the Проєктна
  // документація section once a project is selected. Retrieval is a browser-side Edge
  // Function round trip that happens before the ask is built, so the fragments (or the
  // "not-indexed"/"fulltext" status) reach the model as context rather than as tools it
  // would grep with. Optional: every other section, and an old client, omits it.
  docs?: ManagementDocs;
};

export type ManagementChatAsk = {
  // One conversation per scoped WORKSPACE (`management:<workspaceId>`): switching workspace
  // in the sidebar switches conversation, which is also what the user sees happen on screen.
  // The level matches the subject — the register, the membership and the repositories the
  // assistant reads all belong to the group, not to one of its projects.
  conversationId: string;
  workspaceId: string;
  // Every project of the scoped workspace. The api turns these into `ManagementRepo[]`;
  // ids the local registry does not know are dropped, not guessed.
  workspaceProjects: ManagementWorkspaceProject[];
  text: string;
  context: ManagementContext;
  // Files the operator attached to THIS turn. Images reach the model through omp's own
  // image slots; documents are written to disk by the api and named in the turn so the
  // read tool can open them. Optional: an old client that omits it keeps the previous
  // behaviour.
  attachments?: ManagementAttachment[];
  // The operator's active UI locale, threaded into the model prompt so the answer is
  // written in it (management-prompt.ts rule ґ). Optional and defaulting to uk: an old
  // client that omits it keeps the previous behaviour.
  locale?: Locale;
  // The conversation's last turns before this message (chat-history.ts `chatHistory`), for the
  // child that has to answer without having heard them: the api uses them only when it has just
  // started a new one. Empty or absent = a conversation that begins here.
  history?: ChatHistoryTurn[];
};

export type ManagementChatReply = {
  // The model's prose, with the action blocks removed.
  text: string;
  actions: ManagementAction[];
  // One entry per action block that did not validate. Shown in the chat: a silently dropped
  // instruction is how an operator ends up believing something was recorded. Each carries a
  // localizable `code`+`params` and the Ukrainian `text` as the fallback the UI degrades to.
  rejected: ManagementRejection[];
  // omp notices raised during the turn (dropped frames, provider warnings, a cancelled
  // interactive prompt).
  notices: Notice[];
  // One line per tracker write the assistant made through the api's Jira and Plane tools
  // during the turn, in the order it made them (created KRM-12, moved WEB-9 to Done, …). The
  // writes already happened server-side, so the browser executes nothing here: it prints each
  // line into the transcript and refreshes the board of each tracker the turn wrote to (the
  // line's code says which — `jira_*` or `plane_*`). Required, and empty when the turn wrote
  // nothing.
  trackerChanges: Notice[];
  // What the turn cost on the connected plan. This chat runs through the same `omp` binary,
  // the same provider account and the same subscription as every agent, so a turn here is a
  // turn debited there — and the composer says so.
  usage?: Usage;
  model?: string;
  ms: number;
  // The operator stopped the turn («■» / Esc): `text` is what was written until then, and
  // `actions` / `rejected` are empty — nothing from a stopped turn runs.
  stopped?: true;
  // A new child answered in the middle of a conversation: it was given `history`, and knows
  // nothing else of what was said or done before. The browser marks the place.
  restarted?: true;
};

// ── Parsing ───────────────────────────────────────────────────────────────────

export type ParsedManagementReply = {
  text: string;
  actions: ManagementAction[];
  rejected: ManagementRejection[];
};

// Fenced blocks whose info string is exactly our fence. `[^\S\n]*` rather than `\s*` so a
// blank line cannot be eaten as part of the info string.
const BLOCK_RE = new RegExp(
  "^[^\\S\\n]*```" + MANAGEMENT_ACTION_FENCE + "[^\\S\\n]*\\n([\\s\\S]*?)\\n?[^\\S\\n]*```[^\\S\\n]*$",
  "gm",
);

function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t === "" ? undefined : t;
}

// A calendar date, which is what `proximity` and `action_due` are in Postgres. A timestamp
// or «наступного місяця» is refused here rather than becoming a date PostgREST guessed at.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// JSON numbers, and the quoted ones a model writes about as often. Coercing "4" is not
// leniency about a wrong value — it is the same value, and the alternative is refusing a
// well-formed risk over its quotation marks.
function num(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

// A validation failure. `error` is a full `ManagementRejection`: the Ukrainian sentence as
// `text` (byte-identical to what the chat showed before codes existed, so it stays the
// fallback), plus the `code`+`params` the UI localizes.
type Fail = { error: ManagementRejection };

function isFail(v: unknown): v is Fail {
  return typeof v === "object" && v !== null && "error" in v;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Present means «the model said something about this field». `null` is treated as absent:
// a model writes `null` for «I have no value» far more often than for «erase the column»,
// and clearing a column is a screen operation.
function has(o: Record<string, unknown>, key: string): boolean {
  return o[key] !== undefined && o[key] !== null;
}

// A 1-based row position, the way the digest prints it as `#N`. Refused unless it is a whole
// number ≥ 1: a fractional or zero index names no row, and a model that wrote one meant a row
// it could not see. Coerces a quoted "2" for num()'s reason.
function todoIndex(v: unknown): number | Fail {
  const n = num(v);
  if (n === undefined || !Number.isInteger(n) || n < 1)
    return {
      error: {
        text: `todo: index має бути цілим числом від 1 (позиція пункта #N), а не ${JSON.stringify(v)}`,
        code: "todo_index_range",
        params: { value: JSON.stringify(v) },
      },
    };
  return n;
}

// A JSON boolean, and the quoted forms a model writes about as often (num()'s reason for
// strings). Anything else is «not a boolean», refused with the value quoted.
function todoBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

// Every field the model may state about a risk, validated one by one against ./risks and
// against the CHECK constraints the register table carries (written in
// 20260830120000_project_risks.sql, renamed with the table by 20260830140000_workspace_risks.sql).
// Shared by create and update: an update states a subset of exactly the same vocabulary.
//
// The cross-field rules that need two values are checked only when both are present — a
// patch that changes `response` alone cannot be matched against a `kind` it did not send,
// and Postgres still owns the final word.
function riskPatch(o: Record<string, unknown>): ManagementRiskPatch | Fail {
  const p: ManagementRiskPatch = {};

  if (has(o, "kind")) {
    if (!isRiskKind(o.kind))
      return {
        error: {
          text: `невідомий тип ризику ${JSON.stringify(o.kind)} (threat або opportunity)`,
          code: "risk_kind_unknown",
          params: { value: JSON.stringify(o.kind) },
        },
      };
    p.kind = o.kind;
  }
  if (has(o, "category")) {
    if (!isRiskCategory(o.category))
      return {
        error: {
          text: `невідома категорія ризику ${JSON.stringify(o.category)} — допустимі: ${RISK_CATEGORY_VALUES.join(", ")}`,
          code: "risk_category_unknown",
          params: { value: JSON.stringify(o.category), allowed: RISK_CATEGORY_VALUES.join(", ") },
        },
      };
    p.category = o.category;
  }
  if (has(o, "response")) {
    if (!isRiskResponse(o.response))
      return {
        error: {
          text: `невідома стратегія реагування ${JSON.stringify(o.response)}`,
          code: "risk_response_unknown",
          params: { value: JSON.stringify(o.response) },
        },
      };
    p.response = o.response;
  }
  if (has(o, "status")) {
    if (!isRiskStatus(o.status))
      return {
        error: {
          text: `невідомий статус ризику ${JSON.stringify(o.status)} — допустимі: ${RISK_STATUS_VALUES.join(", ")}`,
          code: "risk_status_unknown",
          params: { value: JSON.stringify(o.status), allowed: RISK_STATUS_VALUES.join(", ") },
        },
      };
    p.status = o.status;
  }

  // The statement's three parts. Blank is not «unset» here: the schema refuses a blank
  // cause, event or consequence, because that is what separates a scoreable risk from a worry.
  for (const key of ["cause", "event", "consequence"] as const) {
    if (!has(o, key)) continue;
    const t = str(o[key]);
    if (t === undefined)
      return { error: { text: `поле ${key} не може бути порожнім`, code: "risk_field_blank", params: { field: key } } };
    p[key] = t;
  }

  // Free text that MAY legitimately be emptied by an update (a cleared trigger note), so a
  // blank string is kept rather than refused.
  for (const key of ["responseActions", "earlyWarning", "closureNote"] as const) {
    if (!has(o, key)) continue;
    if (typeof o[key] !== "string")
      return { error: { text: `поле ${key} має бути текстом`, code: "risk_field_not_text", params: { field: key } } };
    p[key] = (o[key] as string).trim();
  }

  for (const key of ["probability", "impact", "residualProbability", "residualImpact"] as const) {
    if (!has(o, key)) continue;
    const n = num(o[key]);
    if (n === undefined || !Number.isInteger(n) || n < RISK_SCORE_MIN || n > RISK_SCORE_MAX)
      return {
        error: {
          text: `поле ${key} має бути цілим числом ${RISK_SCORE_MIN}–${RISK_SCORE_MAX}, а не ${JSON.stringify(o[key])}`,
          code: "risk_score_range",
          params: { field: key, min: RISK_SCORE_MIN, max: RISK_SCORE_MAX, value: JSON.stringify(o[key]) },
        },
      };
    p[key] = n;
  }

  if (has(o, "probabilityPct")) {
    const n = num(o.probabilityPct);
    if (n === undefined || !Number.isInteger(n) || n < 0 || n > 100)
      return {
        error: {
          text: `probabilityPct має бути цілим числом 0–100, а не ${JSON.stringify(o.probabilityPct)}`,
          code: "probability_pct_range",
          params: { value: JSON.stringify(o.probabilityPct) },
        },
      };
    p.probabilityPct = n;
  }
  if (has(o, "costImpact")) {
    const n = num(o.costImpact);
    if (n === undefined || n < 0)
      return {
        error: {
          text: `costImpact має бути невідʼємним числом, а не ${JSON.stringify(o.costImpact)}`,
          code: "cost_impact_negative",
          params: { value: JSON.stringify(o.costImpact) },
        },
      };
    p.costImpact = n;
  }

  for (const key of ["proximity", "actionDue"] as const) {
    if (!has(o, key)) continue;
    const t = str(o[key]);
    if (t === undefined || !DATE_RE.test(t))
      return {
        error: {
          text: `поле ${key} має бути датою РРРР-ММ-ДД, а не ${JSON.stringify(o[key])}`,
          code: "risk_date_format",
          params: { field: key, value: JSON.stringify(o[key]) },
        },
      };
    p[key] = t;
  }

  // workspace_risks_response_matches_kind, checked here so the operator reads «reduce не
  // застосовується до можливості» instead of a Postgres constraint name.
  if (p.kind !== undefined && p.response !== undefined && !RISK_RESPONSES_BY_KIND[p.kind].includes(p.response))
    return {
      error: {
        text: `стратегія ${p.response} не застосовується до ${p.kind} — допустимі: ${RISK_RESPONSES_BY_KIND[p.kind].join(", ")}`,
        code: "risk_response_kind_mismatch",
        params: { response: p.response, kind: p.kind, allowed: RISK_RESPONSES_BY_KIND[p.kind].join(", ") },
      },
    };
  // workspace_risks_closure_note_required. Demanded from the SAME action that closes the risk:
  // a terminal status is the one write that must arrive with its reason attached.
  if (p.status !== undefined && isTerminalRiskStatus(p.status) && !(p.closureNote ?? ""))
    return {
      error: {
        text: `статус ${p.status} потребує closureNote — причини закриття або плану по інциденту`,
        code: "risk_closure_note_required",
        params: { status: p.status },
      },
    };
  // workspace_risks_emv_pair and workspace_risks_residual_pair: both halves or neither.
  if ((p.costImpact === undefined) !== (p.probabilityPct === undefined))
    return {
      error: {
        text: "costImpact і probabilityPct вказуються разом — EMV з половини пари є вигаданим числом",
        code: "emv_pair_required",
      },
    };
  if ((p.residualProbability === undefined) !== (p.residualImpact === undefined))
    return {
      error: { text: "residualProbability і residualImpact вказуються разом", code: "residual_pair_required" },
    };

  return p;
}

// The fields a register row cannot exist without. Everything else has a schema default or is
// genuinely optional; owners are not here because a model cannot know a profile uuid.
const RISK_REQUIRED = ["kind", "category", "cause", "event", "consequence", "probability", "impact", "response"] as const;

// ── Ticket validation ─────────────────────────────────────────────────────────

// A title has to fit a kanban card and be recognisable in a column. The number is not a
// database limit (`tasks.title` is `text`) — it is the line between a title and a paragraph,
// and a model handed a slot called `title` will happily put the whole ticket in it.
const TICKET_TITLE_MAX = 120;

// A list field, as the model may state it. Blank entries are dropped rather than refused —
// a trailing empty string in a JSON array is a formatting slip, not a wrong ticket — but the
// key having the wrong TYPE is refused, because a `string` where a list belongs means the
// model packed several criteria into one line and the ticket would lose their separation.
function strList(v: unknown, field: string): string[] | Fail {
  if (!Array.isArray(v))
    return { error: { text: `поле ${field} має бути списком рядків`, code: "field_not_string_list", params: { field } } };
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string")
      return {
        error: {
          text: `поле ${field} має містити лише рядки, а не ${JSON.stringify(item)}`,
          code: "field_list_not_all_strings",
          params: { field, value: JSON.stringify(item) },
        },
      };
    const t = item.trim();
    if (t !== "") out.push(t);
  }
  return out;
}

// The markers of an unanswered question, and the reason this is a hard refusal rather than a
// line in the prompt: the rule is that a ticket which reaches a board contains NO open
// questions. A model told that follows it most of the time, and the exception is exactly the
// case that costs the most — a card whose acceptance criterion says «TBD» is unusable by
// whoever picks it up, and nobody re-reads a ticket they were told was written for them.
//
// Each entry is a shape a model actually produces, in BOTH languages a ticket can reach here
// in: the ticket's own text is English by default (`ticketProtocol`, «МОВА ТІКЕТА») and
// Ukrainian when the operator asked for it, so a list tuned to one of them would quietly stop
// catching half the cases. Deliberately narrow on both sides: «уточнити» on its own is
// ordinary Ukrainian («користувач може уточнити фільтр») and «clarify» on its own is ordinary
// English, so only the forms that hand the decision to somebody else are listed. The refusal
// quotes the fragment that matched, so a false positive is visible and re-askable rather than
// mysterious.
const OPEN_QUESTION_MARKERS: readonly RegExp[] = [
  /\b(?:TBD|TBC|TODO|FIXME|XXX)\b/i,
  /\?{2,}/,
  /<\s*(?:\?|\.{2,}|тут|назва|значення|value|placeholder)\s*>/i,
  /\[\s*(?:\?|\.{2,}|—|-)\s*\]/,
  /(?:потрібно|потрібен|треба|потребує|варто|слід)\s+(?:буде\s+)?уточн/i,
  /незрозуміл|під питанням|питання до|на розсуд/i,
  /to be (?:defined|decided|determined|discussed|confirmed|clarified|specified|agreed)/i,
  /open question|\bunclear\b/i,
  /(?:needs?|need to be|needed|requires?|pending)\s+(?:further\s+)?clarif/i,
  /(?:at|left to)\s+(?:the\s+)?(?:\w+\s+)?discretion\b/i,
  // A code fence in a ticket is the assistant slipping out of the manager's voice: this
  // surface files business tickets, and a snippet is a technical decision in the only form a
  // string can hold one.
  /```/,
];

// The offending fragment, or `undefined` when the ticket is answerable as written. Every
// string the ticket carries is scanned — a question in a field nobody looked at is still a
// question the person who picks the card up cannot answer.
function openQuestion(t: ManagementTicketFields): string | undefined {
  for (const line of [t.title, t.context, ...(t.userFlow ?? []), ...t.acceptanceCriteria, ...(t.outOfScope ?? [])])
    for (const re of OPEN_QUESTION_MARKERS) {
      const m = re.exec(line);
      if (m) return m[0];
    }
  // No marker above catches «Чи має адміністратор бачити архів?» — a perfectly formed
  // sentence that simply cannot be checked off or walked through. A step or a criterion that
  // ends in a question mark IS the open question this whole rule is about.
  return [...t.acceptanceCriteria, ...(t.userFlow ?? [])].find((l) => l.endsWith("?"));
}

// One ticket, validated into the five slots. Shared by both boards: a Jira issue and a board
// card differ in where they go and in the vocabulary AROUND the ticket (issue type, branch
// prefix), never in what makes the ticket readable — so there is one shape, one set of
// refusals, and no board on which a worse ticket is acceptable. The open-question refusal is
// layered on top by `validateNewTicket`, the one entry point.
function ticketFields(v: unknown): ManagementTicketFields | Fail {
  if (!isObj(v)) return { error: { text: "дія без об'єкта ticket", code: "ticket_not_object" } };
  const title = str(v.title);
  if (title === undefined) return { error: { text: "тікет без назви (title)", code: "ticket_no_title" } };
  if (title.length > TICKET_TITLE_MAX)
    return {
      error: {
        text: `назва тікета довша за ${TICKET_TITLE_MAX} символів — це вже опис, а не назва`,
        code: "ticket_title_too_long",
        params: { max: TICKET_TITLE_MAX },
      },
    };
  const context = str(v.context);
  if (context === undefined)
    return {
      error: {
        text: `тікет «${title}» без бізнес-контексту (context) — навіщо ця робота і кому вона потрібна`,
        code: "ticket_no_context",
        params: { title },
      },
    };

  const acceptanceCriteria = strList(has(v, "acceptanceCriteria") ? v.acceptanceCriteria : [], "acceptanceCriteria");
  if (isFail(acceptanceCriteria))
    return {
      error: {
        text: `тікет «${title}»: ${acceptanceCriteria.error.text}`,
        code: "ticket_field_invalid",
        params: { title, detail: acceptanceCriteria.error.text },
      },
    };
  if (acceptanceCriteria.length === 0)
    return {
      error: {
        text: `тікет «${title}» без критеріїв приймання (acceptanceCriteria) — немає за чим його закривати`,
        code: "ticket_no_acceptance",
        params: { title },
      },
    };

  const t: ManagementTicketFields = { title, context, acceptanceCriteria };

  if (has(v, "userFlow")) {
    const flow = strList(v.userFlow, "userFlow");
    if (isFail(flow))
      return {
        error: {
          text: `тікет «${title}»: ${flow.error.text}`,
          code: "ticket_field_invalid",
          params: { title, detail: flow.error.text },
        },
      };
    if (flow.length) t.userFlow = flow;
  }
  if (has(v, "outOfScope")) {
    const out = strList(v.outOfScope, "outOfScope");
    if (isFail(out))
      return {
        error: {
          text: `тікет «${title}»: ${out.error.text}`,
          code: "ticket_field_invalid",
          params: { title, detail: out.error.text },
        },
      };
    if (out.length) t.outOfScope = out;
  }
  return t;
}

// A ticket about to be FILED: the five slots plus the open-question refusal. Exported because
// it is the gate for BOTH boards: `ticket.create` below, and the api's `jira_create_issue`
// tool (jira-tools.service.ts), which files a Jira issue live during the turn and must refuse
// exactly what the native board refuses. Only creation is gated, because only creation is
// what the gate protects — a question kept off the board; an existing issue already carries
// whatever it carries.
export function validateNewTicket(v: unknown): ManagementTicketFields | { error: ManagementRejection } {
  const t = ticketFields(v);
  if (isFail(t)) return t;
  const open = openQuestion(t);
  if (open !== undefined)
    return {
      error: {
        text:
          `тікет «${t.title}» містить відкрите питання (${JSON.stringify(open)}) — такий тікет не створюється. ` +
          "Постав питання через ticket.questions і дочекайся відповіді.",
        code: "ticket_open_question",
        params: { title: t.title, value: JSON.stringify(open) },
      },
    };
  return t;
}

// A name off the roster, or off nothing at all. Absent is a legitimate ticket — an unassigned
// card is the board's normal state — so this only refuses a value of the wrong TYPE.
function ticketName(v: unknown, field: string): string | undefined | Fail {
  if (!has(v as Record<string, unknown>, field)) return undefined;
  const raw = (v as Record<string, unknown>)[field];
  if (typeof raw !== "string")
    return {
      error: {
        text: `поле ${field} має бути іменем-рядком, а не ${JSON.stringify(raw)}`,
        code: "field_not_name_string",
        params: { field, value: JSON.stringify(raw) },
      },
    };
  return str(raw);
}

// One parsed block -> one action, or a sentence explaining why not. The sentence is user
// facing, so it names the offending value rather than a schema path.
export function validateManagementAction(raw: unknown): ManagementAction | { error: ManagementRejection } {
  if (!isObj(raw)) return { error: { text: "блок дії має бути JSON-об'єктом", code: "action_not_object" } };
  const o = raw;
  const kind = str(o.kind);
  if (kind === "unsupported") {
    const section = str(o.section);
    if (section === undefined) return { error: { text: "unsupported без поля section", code: "unsupported_no_section" } };
    return { kind: "unsupported", section, request: str(o.request) ?? "" };
  }
  if (kind === "risk.create") {
    // Nested under `risk` and not flat, because a risk has a `kind` of its own
    // (threat/opportunity) and a flat block would have two fields fighting over that name.
    if (!isObj(o.risk)) return { error: { text: "risk.create без об'єкта risk", code: "risk_create_no_risk" } };
    const p = riskPatch(o.risk);
    if (isFail(p)) return p;
    const missing = RISK_REQUIRED.filter((k) => p[k] === undefined);
    if (missing.length)
      return {
        error: {
          text: `risk.create без обов'язкових полів: ${missing.join(", ")}`,
          code: "risk_create_missing_fields",
          params: { missing: missing.join(", ") },
        },
      };
    // workspace_risks_actions_required — «спостерігати» is not a response.
    if (p.response !== "accept" && !(p.responseActions ?? ""))
      return {
        error: {
          text: `стратегія ${p.response} потребує responseActions — що саме буде зроблено`,
          code: "risk_response_actions_required",
          params: { response: String(p.response) },
        },
      };
    return { kind: "risk.create", risk: { responseActions: "", ...p } as ManagementRiskFields };
  }
  if (kind === "risk.update") {
    const code = str(o.code);
    if (code === undefined)
      return { error: { text: "risk.update без коду ризику (наприклад R-003)", code: "risk_update_no_code" } };
    if (!isObj(o.patch))
      return { error: { text: `risk.update ${code} без об'єкта patch`, code: "risk_update_no_patch", params: { code } } };
    const p = riskPatch(o.patch);
    if (isFail(p)) return p;
    if (Object.keys(p).length === 0)
      return { error: { text: `risk.update ${code} нічого не змінює`, code: "risk_update_empty", params: { code } } };
    return { kind: "risk.update", code, patch: p };
  }
  // Deliberately the shortest branch in this function. A delete has one input and therefore
  // one way to be wrong, and every extra field a model might attach is ignored rather than
  // refused: it has still named exactly one row, which is the only thing that decides what
  // happens. The destructive half of this action is gated by RLS (workspace owner) and by
  // the confirm on the screen — not by finding more here to validate.
  if (kind === "risk.delete") {
    const code = str(o.code);
    if (code === undefined)
      return { error: { text: "risk.delete без коду ризику (наприклад R-003)", code: "risk_delete_no_code" } };
    return { kind: "risk.delete", code };
  }
  // The format is required, not defaulted: the two files answer different needs (a PDF to
  // forward, a sheet to filter), and the prompt tells the model to ask when the operator did
  // not say. Case is the same value — «PDF» is pdf — so it is folded, num()'s reason.
  if (kind === "risk.export") {
    const allowed = RISK_EXPORT_FORMATS.join(" | ");
    const raw = str(o.format);
    if (raw === undefined)
      return { error: { text: `risk.export без формату (${allowed})`, code: "risk_export_no_format", params: { allowed } } };
    const format = RISK_EXPORT_FORMATS.find((f) => f === raw.toLowerCase());
    if (format === undefined)
      return {
        error: {
          text: `невідомий формат експорту ${JSON.stringify(o.format)} (${allowed})`,
          code: "risk_export_format_unknown",
          params: { value: JSON.stringify(o.format), allowed },
        },
      };
    if (!has(o, "codes")) return { kind: "risk.export", format };
    const codes = strList(o.codes, "codes");
    if (isFail(codes)) return codes;
    // An empty list is the same statement as no field: nothing was singled out.
    return codes.length ? { kind: "risk.export", format, codes } : { kind: "risk.export", format };
  }
  if (kind === "release.notes") {
    // Named, not guessed: a workspace of five repositories has five different release
    // histories, and a note generated against the wrong one spends a model turn to produce
    // a document about somebody else's work. The prompt tells the model to ask in prose
    // when the project is ambiguous, and this is the refusal if it did not.
    const project = str(o.project);
    if (project === undefined)
      return {
        error: {
          text: "release.notes без проєкту — назви його так, як він стоїть у списку репозиторіїв",
          code: "release_no_project",
        },
      };
    const branch = str(o.branch);
    if (branch === undefined)
      return { error: { text: `release.notes для «${project}» без гілки`, code: "release_no_branch", params: { project } } };
    const rangeFrom = str(o.rangeFrom);
    const rangeTo = str(o.rangeTo);
    if (rangeFrom === undefined || rangeTo === undefined)
      return {
        error: {
          text: `release.notes для «${project}» без періоду — потрібні rangeFrom і rangeTo`,
          code: "release_no_range",
          params: { project },
        },
      };
    // The offending value is named, because «за останній тиждень» left as prose in a date
    // field is the mistake a model actually makes here, and the operator can only re-ask if
    // they can see it.
    for (const [field, value] of [
      ["rangeFrom", rangeFrom],
      ["rangeTo", rangeTo],
    ] as const)
      if (!isReleaseDate(value))
        return {
          error: {
            text: `release.notes: ${field}=${JSON.stringify(value)} — це не дата у форматі РРРР-ММ-ДД`,
            code: "release_date_format",
            params: { field, value: JSON.stringify(value) },
          },
        };
    // Lexicographic IS chronological for YYYY-MM-DD, so no Date parsing that could disagree
    // with git. Refused here rather than at the endpoint: the same check exists there, but a
    // reversed range costs a round trip to hear about it.
    if (rangeFrom > rangeTo)
      return {
        error: {
          text: `release.notes: початок періоду (${rangeFrom}) пізніший за його кінець (${rangeTo})`,
          code: "release_range_reversed",
          params: { from: rangeFrom, to: rangeTo },
        },
      };
    if (!has(o, "groupBy")) return { kind: "release.notes", project, branch, rangeFrom, rangeTo };
    // Folded like risk.export's format: «Person» is the same request as «person».
    const rawGroupBy = str(o.groupBy);
    const groupBy = RELEASE_GROUPINGS.find((g) => g === rawGroupBy?.toLowerCase());
    if (groupBy === undefined) {
      const allowed = RELEASE_GROUPINGS.join(" | ");
      return {
        error: {
          text: `release.notes: невідоме групування ${JSON.stringify(o.groupBy)} (${allowed})`,
          code: "release_group_by_unknown",
          params: { value: JSON.stringify(o.groupBy), allowed },
        },
      };
    }
    // `topic` is the default spelled out; it is dropped so a by-topic action looks the same
    // whether or not the model wrote the field.
    return groupBy === "topic"
      ? { kind: "release.notes", project, branch, rangeFrom, rangeTo }
      : { kind: "release.notes", project, branch, rangeFrom, rangeTo, groupBy };
  }
  if (kind === "ticket.create") {
    const ticket = validateNewTicket(o.ticket);
    if (isFail(ticket)) return ticket;

    const assignee = ticketName(o, "assignee");
    if (isFail(assignee)) return assignee;

    // Named files: parsed so the executor can say they stayed in the chat (see the field's
    // comment), and the empty list is the same statement as no field at all.
    let attached: string[] | undefined;
    if (has(o, "attachments")) {
      const parsed = strList(o.attachments, "attachments");
      if (isFail(parsed)) return parsed;
      if (parsed.length > 0) attached = parsed;
    }

    // Named, not guessed — a card belongs to exactly one project, and the wrong one puts a
    // ticket in front of a team that does not own the work. The prompt tells the model to
    // ask in prose when the workspace has several and the operator named none; this is the
    // refusal if it did not.
    const project = str(o.project);
    if (project === undefined)
      return {
        error: {
          text: `тікет «${ticket.title}» без проєкту — назви його так, як він стоїть у списку репозиторіїв`,
          code: "ticket_no_project",
          params: { title: ticket.title },
        },
      };
    const a: ManagementTicketCreate = { kind: "ticket.create", project, ticket };
    if (assignee !== undefined) a.assignee = assignee;
    // The one launch hint a manager legitimately knows. Validated against the same core
    // constant the board's own form offers, so a value Postgres would happily store but no
    // screen can render is refused here with the list attached.
    if (has(o, "prefix")) {
      if (!BRANCH_PREFIXES.includes(o.prefix as BranchPrefix))
        return {
          error: {
            text: `невідомий тип задачі ${JSON.stringify(o.prefix)} (${BRANCH_PREFIXES.join(", ")})`,
            code: "ticket_prefix_unknown",
            params: { value: JSON.stringify(o.prefix), allowed: BRANCH_PREFIXES.join(", ") },
          },
        };
      a.prefix = o.prefix as BranchPrefix;
    }
    if (attached !== undefined) a.attachments = attached;
    return a;
  }
  if (kind === "ticket.questions") {
    const forTicket = str(o.forTicket);
    if (forTicket === undefined)
      return {
        error: {
          text: "ticket.questions без forTicket — назви тікет, який чекає на відповіді",
          code: "ticket_questions_no_target",
        },
      };
    const questions = strList(has(o, "questions") ? o.questions : [], "questions");
    if (isFail(questions)) return questions;
    // An empty list would render as «тікет не створено, питань немає», which is a state that
    // cannot be acted on: either there are questions, or there is a ticket.
    if (questions.length === 0)
      return {
        error: {
          text: `ticket.questions для «${forTicket}» без жодного питання — або питай, або створюй тікет`,
          code: "ticket_questions_empty",
          params: { forTicket },
        },
      };
    return { kind: "ticket.questions", forTicket, questions };
  }
  // Whether the ref names a card and the name a teammate is the browser's to answer: it holds the
  // board and the roster (stores/management-chat.ts), as with `ticket.create`.
  if (kind === "ticket.assign") {
    const ticket = str(o.ticket);
    if (ticket === undefined)
      return { error: { text: "ticket.assign без картки — назви її ref зі списку власної дошки", code: "ticket_assign_no_ref" } };
    if (!has(o, "assignee"))
      return {
        error: {
          text: `ticket.assign ${ticket} без виконавця — назви імʼя з команди або постав порожній рядок, щоб зняти виконавця`,
          code: "ticket_assign_no_assignee",
          params: { ticket },
        },
      };
    const assignee = ticketName(o, "assignee");
    if (isFail(assignee)) return assignee;
    return { kind: "ticket.assign", ticket, assignee: assignee ?? "" };
  }
  if (kind === "todo.create") {
    if (!Array.isArray(o.items) || o.items.length === 0)
      return {
        error: {
          text: "todo.create без пунктів — постав масив items, кожен із полем text",
          code: "todo_create_empty",
        },
      };
    const items: ManagementTodoCreate["items"] = [];
    for (const r of o.items) {
      if (!isObj(r))
        return { error: { text: "todo.create: кожен пункт — об'єкт із полем text", code: "todo_item_not_object" } };
      const text = str(r.text);
      if (text === undefined)
        return { error: { text: "todo.create: пункт без text — порожній пункт нема чого додавати", code: "todo_item_no_text" } };
      // Absent means checkbox — the tile's own default for a fresh row. A value outside the
      // vocabulary is refused with it quoted, never coerced: a model that wrote «bullet»
      // meant SOMETHING, and a silent checkbox would hide that it was not understood.
      const itemKind = has(r, "kind") ? r.kind : "check";
      if (itemKind !== "check" && itemKind !== "number")
        return {
          error: {
            text: `todo.create: невідомий kind пункту ${JSON.stringify(r.kind)} (check | number)`,
            code: "todo_item_kind_unknown",
            params: { value: JSON.stringify(r.kind) },
          },
        };
      items.push({ text, kind: itemKind });
    }
    return { kind: "todo.create", items };
  }
  if (kind === "todo.update") {
    const index = todoIndex(o.index);
    if (isFail(index)) return index;
    if (!isObj(o.patch))
      return { error: { text: "todo.update без patch — постав об'єкт patch із тим, що змінюється", code: "todo_update_empty" } };
    const patch: ManagementTodoPatch = {};
    if (has(o.patch, "text")) {
      const text = str(o.patch.text);
      if (text === undefined)
        return { error: { text: "todo: порожній text — пункт нема на що замінювати", code: "todo_item_no_text" } };
      patch.text = text;
    }
    if (has(o.patch, "kind")) {
      if (o.patch.kind !== "check" && o.patch.kind !== "number")
        return {
          error: {
            text: `todo: невідомий kind пункту ${JSON.stringify(o.patch.kind)} (check | number)`,
            code: "todo_item_kind_unknown",
            params: { value: JSON.stringify(o.patch.kind) },
          },
        };
      patch.kind = o.patch.kind;
    }
    if (has(o.patch, "done")) {
      const done = todoBool(o.patch.done);
      if (done === undefined)
        return {
          error: {
            text: `todo.update: done має бути true або false, а не ${JSON.stringify(o.patch.done)}`,
            code: "todo_done_type",
            params: { value: JSON.stringify(o.patch.done) },
          },
        };
      patch.done = done;
    }
    if (patch.text === undefined && patch.kind === undefined && patch.done === undefined)
      return { error: { text: "todo.update без змін — постав хоча б text, kind або done", code: "todo_update_empty" } };
    return { kind: "todo.update", index, patch };
  }
  if (kind === "todo.delete") {
    const index = todoIndex(o.index);
    if (isFail(index)) return index;
    return { kind: "todo.delete", index };
  }
  return { error: { text: `невідома дія ${JSON.stringify(o.kind)}`, code: "action_kind_unknown", params: { value: JSON.stringify(o.kind) } } };
}

// A validator's refusal, told apart from an action by shape: every action has a `kind` and
// no `error`, every refusal the reverse.
function isRejection(v: unknown): v is { error: ManagementRejection } {
  return isObj(v) && "error" in v && !("kind" in v);
}

// Split an assistant answer into the prose the user reads and the blocks the app runs, each
// block validated by `validate`. Pure and total: unparseable JSON and an unknown `kind` both
// land in `rejected` and NOTHING is executed on a guess. Shared by every assistant that speaks
// this fence (the Менеджмент chat here, ЦУК in ./cuk-actions), so the fence grammar is one.
export function parseActionBlocks<A extends { kind: string }>(
  raw: string,
  validate: (block: unknown) => A | { error: ManagementRejection },
): { text: string; actions: A[]; rejected: ManagementRejection[] } {
  const actions: A[] = [];
  const rejected: ManagementRejection[] = [];
  const text = raw
    .replace(BLOCK_RE, (_m, body: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch (err) {
        const message = (err as Error).message;
        rejected.push({
          text: `не вдалося прочитати блок дії: ${message}`,
          code: "block_unreadable",
          params: { message },
        });
        return "";
      }
      // A model that batches two refusals into one block is being helpful, not wrong.
      for (const one of Array.isArray(parsed) ? parsed : [parsed]) {
        const res = validate(one);
        if (isRejection(res)) rejected.push(res.error);
        else actions.push(res);
      }
      return "";
    })
    // Collapse the hole a removed block leaves, so the prose does not end in three
    // blank lines every time the assistant acts.
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, actions, rejected };
}

export function parseManagementReply(raw: string): ParsedManagementReply {
  return parseActionBlocks(raw, validateManagementAction);
}
