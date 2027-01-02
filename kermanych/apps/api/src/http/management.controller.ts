// apps/api/src/http/management.controller.ts
import { Body, Controller, Post, Req, Res } from "@nestjs/common";
import {
  chatHistory,
  isReleaseDate,
  isReleaseGrouping,
  RELEASE_GROUPINGS,
  isRiskCategory,
  isRiskKind,
  isRiskResponse,
  isRiskStatus,
  type ManagementBoard,
  type ManagementBoardRow,
  type ManagementCapacity,
  type ManagementCapacityPerson,
  type ManagementCapacityWeek,
  type ManagementChatAsk,
  type ManagementChatReply,
  type ManagementContext,
  type ManagementDocFragment,
  type ManagementDocs,
  type ManagementJiraBoard,
  type ManagementPlaneBoard,
  type ManagementHome,
  type ManagementHomeRelease,
  type ManagementHomeTask,
  type ManagementHomeTaskGroup,
  type ManagementHomeTile,
  type ManagementMember,
  type ManagementRiskRow,
  type ReleaseNotesAsk,
  type ReleaseNotesAuthorsAsk,
  type ReleaseNotesAuthorsReply,
  type ReleaseNotesReply,
  type ReleaseSource,
  type SessionStatus,
} from "@kermanych/core";
import { ManagementChatService } from "../management/management-chat.service";
import { ReleaseNotesService } from "../management/release-notes.service";
import { badRequest, relay } from "../management/coded-error";
import { attachmentRows, todoRows } from "./chat-input";
import { streamTurn, type StreamResponse } from "./assistant-stream";

// The register as the browser sent it, kept only where every field is one this build knows.
// `project_risks` is behind RLS and the api has no credentials for it, so this list cannot be
// re-derived here — but a row with an invented category would be printed into the prompt as
// fact, and the assistant would then file more of them.
function riskRows(v: unknown): ManagementRiskRow[] {
  if (!Array.isArray(v)) return [];
  const rows: ManagementRiskRow[] = [];
  for (const r of v) {
    if (typeof r !== "object" || r === null) continue;
    const x = r as Record<string, unknown>;
    if (typeof x.code !== "string" || x.code === "") continue;
    if (!isRiskKind(x.kind) || !isRiskCategory(x.category) || !isRiskResponse(x.response) || !isRiskStatus(x.status))
      continue;
    if (typeof x.probability !== "number" || typeof x.impact !== "number") continue;
    rows.push({
      code: x.code,
      kind: x.kind,
      category: x.category,
      event: typeof x.event === "string" ? x.event : "",
      probability: x.probability,
      impact: x.impact,
      response: x.response,
      status: x.status,
    });
  }
  return rows;
}

// The projects and the period of a release-notes ask, shared by the note and by the people
// picker that precedes it: both must read the same history, so both refuse the same input.
// One or more projects, each with its own branch. Every source is checked before any git
// work starts, so a half-filled form is refused as a whole and never generates a note about
// only the projects that happened to be complete.
function releaseRange(b: Partial<ReleaseNotesAuthorsAsk> | undefined): ReleaseNotesAuthorsAsk {
  const raw: unknown[] = Array.isArray(b?.sources) ? b.sources : [];
  if (raw.length === 0) throw badRequest("project_missing", "не вказано проєкт");
  const sources: ReleaseSource[] = [];
  for (const s of raw) {
    const src = (s ?? {}) as Partial<ReleaseSource>;
    const projectId = typeof src.projectId === "string" ? src.projectId.trim() : "";
    if (!projectId) throw badRequest("project_missing", "не вказано проєкт");
    const branch = typeof src.branch === "string" ? src.branch.trim() : "";
    if (!branch) throw badRequest("branch_missing", "не вказано гілку");
    // One project twice would print its commits twice under two identical headings — the
    // form cannot produce it, so anything that does is a bug worth refusing.
    if (sources.some((x) => x.projectId === projectId)) throw badRequest("project_duplicate", "проєкт вказано двічі");
    sources.push({ projectId, branch });
  }
  const rangeFrom = typeof b?.rangeFrom === "string" ? b.rangeFrom.trim() : "";
  const rangeTo = typeof b?.rangeTo === "string" ? b.rangeTo.trim() : "";
  if (!isReleaseDate(rangeFrom) || !isReleaseDate(rangeTo))
    throw badRequest("period_format_invalid", "період має бути парою дат у форматі YYYY-MM-DD");
  // Lexicographic IS chronological for YYYY-MM-DD — no Date parsing to disagree with git.
  if (rangeFrom > rangeTo) throw badRequest("period_start_after_end", "початок періоду пізніший за його кінець");
  return { sources, rangeFrom, rangeTo };
}

// The roster as the browser sent it. Same reasoning as `riskRows`: `workspace_members` is
// behind RLS and the api has no credentials for it, so the list cannot be re-derived here —
// but it is printed into the prompt as the set of people a ticket may be assigned to, and a
// blank name there is an assignee the browser could never resolve back to a uuid.
function memberRows(v: unknown): ManagementMember[] {
  if (!Array.isArray(v)) return [];
  const rows: ManagementMember[] = [];
  for (const m of v) {
    if (typeof m !== "object" || m === null) continue;
    const x = m as Record<string, unknown>;
    if (typeof x.name !== "string" || x.name.trim() === "") continue;
    rows.push({ name: x.name.trim(), role: typeof x.role === "string" ? x.role : "" });
  }
  return rows;
}

// The own board as the browser sent it, rebuilt row by row for `riskRows`' reason: `tasks` is
// behind RLS, and every line is printed as a card `ticket.assign` may name. The caps hold a
// pathological body, and what they cut joins `omitted`, so «їх більше» stays honest. `undefined`
// means the board was not read, which the prompt says; an empty list is an empty board.
const MAX_BOARD = 60;
const MAX_BOARD_REF = 40;
const MAX_BOARD_TEXT = 200;

// Complete by construction: a status added to core fails to compile here until it is listed.
const CARD_STATUS: Record<SessionStatus, true> = {
  backlog: true,
  queued: true,
  thinking: true,
  tool: true,
  waiting_input: true,
  done: true,
  in_review: true,
  error: true,
  stopped: true,
  merged: true,
  conflict: true,
  paused_limit: true,
};

// One line of text: a line break inside a title would start a row of its own in the prompt.
function oneLine(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function boardRow(v: unknown): ManagementBoardRow | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  const ref = oneLine(x.ref, MAX_BOARD_REF);
  const title = oneLine(x.title, MAX_BOARD_TEXT);
  const status = x.status;
  if (!ref || !title || typeof status !== "string" || !Object.hasOwn(CARD_STATUS, status)) return undefined;
  return {
    ref,
    title,
    project: oneLine(x.project, MAX_BOARD_TEXT),
    status: status as SessionStatus,
    assignee: oneLine(x.assignee, MAX_BOARD_TEXT),
  };
}

function ownBoard(v: unknown): ManagementBoard | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  if (!Array.isArray(x.rows)) return undefined;
  return {
    rows: x.rows.slice(0, MAX_BOARD).flatMap((r) => boardRow(r) ?? []),
    omitted: countNum(x.omitted) + Math.max(0, x.rows.length - MAX_BOARD),
    ...(x.older === true ? { older: true as const } : {}),
  };
}

// The workspace's Jira boards, or an empty list. `undefined`/absent per board is a
// meaningful drop — a board with no project key cannot be described to the model in any way
// it could act on, so a half-filled row is dropped rather than repaired. The whole list is
// capped at the same ten the db enforces: a client claiming more is not describing reality.
function jiraBoards(v: unknown): ManagementJiraBoard[] {
  if (!Array.isArray(v)) return [];
  const out: ManagementJiraBoard[] = [];
  for (const item of v) {
    const board = jiraBoard(item);
    if (board) out.push(board);
    if (out.length >= 10) break;
  }
  return out;
}

function jiraBoard(v: unknown): ManagementJiraBoard | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  if (typeof x.projectKey !== "string" || x.projectKey.trim() === "") return undefined;
  return {
    projectKey: x.projectKey.trim(),
    boardName: typeof x.boardName === "string" ? x.boardName : "",
    // Write capability is never assumed: absent means «не можу створити», which is the safe
    // way round — the assistant says so instead of promising a ticket the api cannot sign.
    // Tickets and assignees are NOT taken from the browser: the assistant reads them live
    // through its Jira tools (jira/jira-tools.service.ts).
    canWrite: x.canWrite === true,
  };
}

// The workspace's Plane projects, by jiraBoards' rules: a row without an identifier names
// nothing the model could act on and is dropped, the list is capped at the ten the db
// enforces, and write capability is never assumed.
function planeBoards(v: unknown): ManagementPlaneBoard[] {
  if (!Array.isArray(v)) return [];
  const out: ManagementPlaneBoard[] = [];
  for (const item of v) {
    const board = planeBoard(item);
    if (board) out.push(board);
    if (out.length >= 10) break;
  }
  return out;
}

function planeBoard(v: unknown): ManagementPlaneBoard | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  if (typeof x.projectIdentifier !== "string" || x.projectIdentifier.trim() === "") return undefined;
  const text = (k: string): string => {
    const s = x[k];
    return typeof s === "string" ? s : "";
  };
  return {
    projectIdentifier: x.projectIdentifier.trim(),
    projectName: text("projectName"),
    siteUrl: text("siteUrl"),
    workspaceSlug: text("workspaceSlug"),
    canWrite: x.canWrite === true,
  };
}

// The documentation fragments the browser retrieved for this turn, rebuilt field by field
// for `riskRows`' reason: they are printed into the prompt as the passages the answer must
// come from, and a half-built fragment would be quoted — citation and all — as fact. The
// cap is the browser's own match count with headroom: a client asking for eighty passages
// is not a question, it is a way to fill the turn with text nobody retrieved.
const MAX_DOC_FRAGMENTS = 24;

const DOC_STATUSES = ["ok", "fulltext", "not-indexed", "indexing"] as const;

function docFragment(v: unknown): ManagementDocFragment | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  const str = (k: string): string | undefined => (typeof x[k] === "string" && x[k].trim() !== "" ? (x[k] as string) : undefined);
  const folder = str("folder");
  const path = str("path");
  const content = str("content");
  // Without any one of these the fragment cannot be cited back to a file the operator can
  // open, which is the whole contract of the kdoc citation.
  if (folder === undefined || path === undefined || content === undefined) return undefined;
  return {
    folder,
    path,
    headingPath: typeof x.headingPath === "string" ? x.headingPath : "",
    startLine: countNum(x.startLine),
    endLine: countNum(x.endLine),
    content,
  };
}

// `undefined` means «no documentation block this turn», which the prompt handles by simply
// omitting it — the same shape a section that never retrieves produces.
function docsBlock(v: unknown): ManagementDocs | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  const status = DOC_STATUSES.find((s) => s === x.status);
  if (!status) return undefined;
  const fragments: ManagementDocFragment[] = [];
  if (Array.isArray(x.fragments)) {
    for (const f of x.fragments) {
      if (fragments.length >= MAX_DOC_FRAGMENTS) break;
      const row = docFragment(f);
      if (row) fragments.push(row);
    }
  }
  const behind = typeof x.behind === "object" && x.behind !== null ? (x.behind as Record<string, unknown>) : {};
  const files = countNum(behind.files);
  return {
    status,
    projectName: typeof x.projectName === "string" ? x.projectName : "",
    fragments,
    ...(files ? { behind: { files, updating: behind.updating === true } } : {}),
  };
}

// The Team Capacity digest as the browser sent it, rebuilt field by field for `riskRows`'
// reason: it is printed into the prompt as fact. Caps keep a pathological board from
// turning every turn into a page of numbers; negatives and NaN become 0, never a lie.
const MAX_CAPACITY_PERSONS = 60;
const MAX_CAPACITY_WEEKS = 12;

function hoursNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : 0;
}

function countNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function capacityWeeks(v: unknown): ManagementCapacityWeek[] {
  if (!Array.isArray(v)) return [];
  const out: ManagementCapacityWeek[] = [];
  for (const w of v.slice(0, MAX_CAPACITY_WEEKS)) {
    if (!w || typeof w !== "object") continue;
    const x = w as Record<string, unknown>;
    if (typeof x.week !== "string" || !isReleaseDate(x.week)) continue;
    out.push({ week: x.week, capacityH: hoursNum(x.capacityH), plannedH: hoursNum(x.plannedH), loggedH: hoursNum(x.loggedH) });
  }
  return out;
}

function capacityDigest(v: unknown): ManagementCapacity | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  if (typeof x.from !== "string" || !isReleaseDate(x.from) || typeof x.to !== "string" || !isReleaseDate(x.to)) return undefined;
  const persons: ManagementCapacityPerson[] = [];
  if (Array.isArray(x.persons)) {
    for (const p of x.persons.slice(0, MAX_CAPACITY_PERSONS)) {
      if (!p || typeof p !== "object") continue;
      const y = p as Record<string, unknown>;
      persons.push({
        name: typeof y.name === "string" ? y.name.trim() : "",
        weeks: capacityWeeks(y.weeks),
        openIssues: countNum(y.openIssues),
        unscheduled: countNum(y.unscheduled),
        overdue: countNum(y.overdue),
      });
    }
  }
  return {
    from: x.from,
    to: x.to,
    hoursPerDay: hoursNum(x.hoursPerDay) || 8,
    team: capacityWeeks(x.team),
    persons,
    unscheduled: countNum(x.unscheduled),
    overdue: countNum(x.overdue),
  };
}

// The Home overview digest as the browser sent it, rebuilt field by field for `riskRows`'
// reason: it is printed into the prompt as the operator's own dashboard. Caps keep a
// pathological blob from turning every turn into pages of text; junk rows are dropped,
// never repaired into something the screen does not show.
const MAX_HOME_TILES = 10;
const MAX_HOME_TASK_GROUPS = 30;
const MAX_HOME_TASKS = 30;
const MAX_HOME_RELEASES = 5;

function homeOverview(v: unknown): ManagementHome | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const x = v as Record<string, unknown>;
  const tiles: ManagementHomeTile[] = [];
  if (Array.isArray(x.tiles)) {
    for (const t of x.tiles.slice(0, MAX_HOME_TILES)) {
      if (!t || typeof t !== "object") continue;
      const y = t as Record<string, unknown>;
      if (typeof y.id !== "string" || y.id.trim() === "") continue;
      tiles.push({ id: y.id.trim(), w: countNum(y.w) || 1, h: countNum(y.h) || 1 });
    }
  }
  const todo = todoRows(x.todo);
  const tasksToday: ManagementHomeTaskGroup[] = [];
  if (Array.isArray(x.tasksToday)) {
    for (const g of x.tasksToday.slice(0, MAX_HOME_TASK_GROUPS)) {
      if (!g || typeof g !== "object") continue;
      const y = g as Record<string, unknown>;
      const tasks: ManagementHomeTask[] = [];
      if (Array.isArray(y.tasks)) {
        for (const w of y.tasks.slice(0, MAX_HOME_TASKS)) {
          if (!w || typeof w !== "object") continue;
          const z = w as Record<string, unknown>;
          if (typeof z.key !== "string" || z.key.trim() === "") continue;
          tasks.push({
            key: z.key.trim(),
            summary: typeof z.summary === "string" ? z.summary : "",
            overdue: z.overdue === true,
          });
        }
      }
      // A group with no valid tasks is a person with nothing to say about — dropped, so the
      // prompt never prints a name followed by an empty list.
      if (!tasks.length) continue;
      tasksToday.push({ name: typeof y.name === "string" ? y.name.trim() : "", tasks });
    }
  }
  const releases: ManagementHomeRelease[] = [];
  if (Array.isArray(x.releases)) {
    for (const r of x.releases.slice(0, MAX_HOME_RELEASES)) {
      if (!r || typeof r !== "object") continue;
      const y = r as Record<string, unknown>;
      if (typeof y.title !== "string" || y.title.trim() === "") continue;
      releases.push({
        title: y.title.trim(),
        projectName: typeof y.projectName === "string" ? y.projectName : "",
        createdAt: typeof y.createdAt === "string" ? y.createdAt : "",
      });
    }
  }
  return { tiles, todo, tasksToday, releases };
}

// The Менеджмент assistant, over REST rather than the sessions WebSocket: one question, one
// streamed answer (NDJSON, http/assistant-stream.ts), no board row behind it. Auto-guarded by
// the global SupabaseAuthGuard (app.module.ts), so there is no @Public() here — the chat spends
// the operator's own provider plan and must not be drivable by anything else on the machine.
@Controller("management")
export class ManagementController {
  constructor(
    private chat: ManagementChatService,
    private releases: ReleaseNotesService,
  ) {}

  // The body is a stream of `AssistantStreamFrame<ManagementChatReply>` (core/assistant-stream.ts).
  @Post("chat")
  async ask(@Body() b: ManagementChatAsk, @Req() req: { user: { id: string } }, @Res() res: StreamResponse): Promise<void> {
    const conversationId = typeof b?.conversationId === "string" ? b.conversationId.trim() : "";
    if (!conversationId) throw badRequest("conversation_id_missing", "не вказано розмову (conversationId)");
    const text = typeof b?.text === "string" ? b.text.trim() : "";
    const attachments = attachmentRows(b?.attachments);
    // A blank turn would still spawn omp and still cost a provider call, for a question
    // nobody asked. Files without words ARE a turn — «ось документ» often has none.
    if (!text && attachments.length === 0) throw badRequest("message_empty", "повідомлення порожнє");
    // The one scope check this endpoint makes, and it replaced a registry-binding refusal
    // that turned away a workspace none of whose repositories are bound on this machine.
    // The honest scope question at this level is «is a workspace named»: a named workspace
    // always has a subject — its risk register and the section table — even with nothing
    // bound here, and `managementCwd` documents that fallback to the home directory.
    // `ManagementChatService` reads the registry itself to resolve the repos it can name,
    // so dropping the old check lost nothing but a working chat it used to refuse.
    const workspaceId = typeof b?.workspaceId === "string" ? b.workspaceId.trim() : "";
    if (!workspaceId) throw badRequest("workspace_missing", "не вказано воркспейс");
    // Only the two fields the browser is the authority on survive: the id, and the cloud
    // row's git remote. Anything else a client sent about a repository is ignored — the
    // paths come from this machine's registry and nowhere else.
    const workspaceProjects = Array.isArray(b?.workspaceProjects)
      ? b.workspaceProjects
          .filter((x): x is { id: string; gitRemoteUrl?: string } => !!x && typeof x.id === "string" && x.id !== "")
          .map((x) => ({ id: x.id, ...(typeof x.gitRemoteUrl === "string" && x.gitRemoteUrl !== "" ? { gitRemoteUrl: x.gitRemoteUrl } : {}) }))
      : [];
    if (!b?.context) throw badRequest("section_context_missing", "не передано контекст розділу");
    // Rebuilt rather than forwarded: `risks` is printed into the prompt as the state the
    // write actions operate on, and the rest of the block is prose the model reads as fact.
    const board = ownBoard(b.context.board);
    const jira = jiraBoards(b.context.jira);
    const plane = planeBoards(b.context.plane);
    const capacity = capacityDigest(b.context.capacity);
    const home = homeOverview(b.context.home);
    const docs = docsBlock(b.context.docs);
    const context: ManagementContext = {
      workspaceName: typeof b.context.workspaceName === "string" ? b.context.workspaceName : "",
      section: typeof b.context.section === "string" ? b.context.section : "",
      risks: riskRows(b.context.risks),
      members: memberRows(b.context.members),
      ...(board ? { board } : {}),
      ...(jira.length ? { jira } : {}),
      ...(plane.length ? { plane } : {}),
      ...(capacity ? { capacity } : {}),
      ...(home ? { home } : {}),
      ...(docs ? { docs } : {}),
    };
    await streamTurn<ManagementChatReply>(res, (sink) =>
      this.chat.ask(
        { ...b, conversationId, text, workspaceId, workspaceProjects, context, attachments, history: chatHistory(b.history) },
        req.user.id,
        sink,
      ),
    );
  }

  // «Зупинити» / Esc (docs/specs/2026-11-15-faster-assistant-answers.md, decision 8).
  @Post("chat/stop")
  stop(@Body() b: { conversationId?: string }): { ok: true } {
    const conversationId = typeof b?.conversationId === "string" ? b.conversationId.trim() : "";
    if (!conversationId) throw badRequest("conversation_id_missing", "не вказано розмову (conversationId)");
    return this.chat.stop(conversationId);
  }

  @Post("chat/reset")
  async reset(@Body() b: { conversationId?: string }): Promise<{ ok: true }> {
    const conversationId = typeof b?.conversationId === "string" ? b.conversationId.trim() : "";
    if (!conversationId) throw badRequest("conversation_id_missing", "не вказано розмову (conversationId)");
    try {
      return await this.chat.reset(conversationId);
    } catch (err) {
      relay(err);
    }
  }

  // Generate — NOT store: the reply is a document the browser then saves into
  // `workspace_release_notes` under the operator's own JWT. Guarded like the chat, and for
  // the same reason: a generation spends the operator's provider plan.
  //
  // One browser caller — stores/release-notes.ts `generate` — reached two ways: the section
  // screen's form and the management assistant's `release.notes` action. The bounds below are
  // re-checked whoever asked: `isReleaseDate` is the same predicate @kermanych/core validates
  // that action with, so the chat refuses a bad range without a round trip and this endpoint
  // still refuses it if anything else asks.
  @Post("release-notes")
  async releaseNotes(@Body() b: ReleaseNotesAsk): Promise<ReleaseNotesReply> {
    const { sources, rangeFrom, rangeTo } = releaseRange(b);
    const workspaceName = typeof b?.workspaceName === "string" ? b.workspaceName.trim() : "";
    // Absent is the original by-topic note; anything present must be a layout this build
    // writes — a typo silently falling back to «topic» would hand back the wrong document.
    const groupBy = b?.groupBy ?? "topic";
    if (!isReleaseGrouping(groupBy))
      throw badRequest("group_by_invalid", `невідоме групування реліз-нот (${RELEASE_GROUPINGS.join(" | ")})`, {
        allowed: RELEASE_GROUPINGS.join(" | "),
      });
    // Absent is the whole team. Present, it is a non-empty list of names and only means
    // something per person: a by-topic note names nobody, so quietly dropping the list would
    // hand back a document about everyone to someone who asked about two people.
    let authors: string[] | undefined;
    if (b?.authors !== undefined) {
      const raw: unknown = b.authors;
      const names = Array.isArray(raw) && raw.every((a) => typeof a === "string") ? raw.map((a) => a.trim()) : [];
      if (names.length === 0 || names.some((a) => !a))
        throw badRequest("authors_invalid", "authors має бути непорожнім списком імен авторів комітів");
      if (groupBy !== "person") throw badRequest("authors_need_person", "вибір людей можливий лише у звіті по людях");
      authors = [...new Set(names)];
    }
    try {
      return await this.releases.generate({
        sources,
        workspaceName,
        rangeFrom,
        rangeTo,
        groupBy,
        ...(authors ? { authors } : {}),
      });
    } catch (err) {
      relay(err);
    }
  }

  // The people the per-person form offers for the projects, branches and period it is about
  // to generate from — the commit authors, read from THIS machine's clones exactly the way
  // the note will read them. Git only, no model turn, so nothing is spent.
  @Post("release-notes/authors")
  async releaseNotesAuthors(@Body() b: ReleaseNotesAuthorsAsk): Promise<ReleaseNotesAuthorsReply> {
    const ask = releaseRange(b);
    try {
      return await this.releases.authors(ask);
    } catch (err) {
      relay(err);
    }
  }
}
