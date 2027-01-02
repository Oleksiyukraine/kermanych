// apps/api/src/http/cuk.controller.ts
// ЦУК («Центр управління Керманича») over REST: one question, one streamed answer (NDJSON,
// http/assistant-stream.ts). Auto-guarded by the global SupabaseAuthGuard (app.module.ts) like
// the Менеджмент chat, for its reason — the console spends the operator's own provider plan.
// One global conversation per user, so the body names none: the key is the guard's user id
// (spec decision 5).
import { Body, Controller, Post, Req, Res } from "@nestjs/common";
import { chatHistory, FINDING_KINDS, formatZonedWall, isFindingKind, isTimeZone } from "@kermanych/core";
import type {
  CukBoardRow,
  CukChatAsk,
  CukChatReply,
  CukContext,
  CukFindingRow,
  CukFindings,
  CukPlace,
  CukPlanRow,
  CukPrCi,
  CukPrRow,
  CukProjectRow,
  CukScheduleLast,
  CukScheduleRow,
  CukSessionRow,
  CukSetupRow,
  CukTipRow,
  CukWorkspaceRow,
  FindingKind,
  PrLoopReviewDecision,
  ScheduleRunStatus,
  SessionStatus,
} from "@kermanych/core";
import { CukChatService } from "../cuk/cuk-chat.service";
import { badRequest, relay } from "../management/coded-error";
import { streamTurn, type StreamResponse } from "./assistant-stream";
import { attachmentRows, todoRows } from "./chat-input";

// The digest is rebuilt field by field, never forwarded: every line of it is printed into the
// prompt as the state of the app, and the names in it are what the model's actions address.
// The caps keep a machine with hundreds of sessions from turning each turn into pages of
// text; the browser reports what it cut in `sessionsOmitted` / `boardOmitted`, and what the
// caps here cut on top is added to those counts, so «їх більше» stays honest.
const MAX_SESSIONS = 80;
const MAX_BOARD = 60;
const MAX_PROJECTS = 100;
const MAX_WORKSPACES = 50;
const MAX_PLACES = 80;
// The operator's scheduled tasks and the skill names a scheduled agent may use
// (docs/specs/2026-11-06-scheduled-tasks.md). Neither has an «omitted» count: a person with more
// than fifty tasks names the one they mean, and an unknown skill is refused at creation anyway.
const MAX_SCHEDULES = 50;
const MAX_SKILLS = 100;
// More than the setup list has items («Поради», core SETUP_ITEMS).
const MAX_SETUP_ITEMS = 20;
// More than the tips' catalogue holds (core FEATURE_TIPS).
const MAX_TIPS = 20;
const MAX_TIP_TEXT = 600;
// The work state (docs/specs/2027-01-02-cuk-work-state-digest.md, decision 8). The findings beyond
// the cap are told by their counts.
const MAX_FINDINGS = 20;
const MAX_MEMBERS = 100;
// One per repository of a session; a card names a handful.
const MAX_PRS = 10;
// Providers with a metered plan, and the windows of one.
const MAX_PLANS = 10;
const MAX_NAME = 200;
const MAX_REF = 40;

// Complete by construction: a status added to core fails to compile here until it is listed.
const SESSION_STATUS: Record<SessionStatus, true> = {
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

// Complete by construction, as SESSION_STATUS.
const PR_STATE: Record<NonNullable<CukPrRow["state"]>, true> = { open: true, merged: true, closed: true };
const PR_CI: Record<CukPrCi, true> = { none: true, pending: true, success: true, failure: true, stuck: true, unknown: true };
const PR_REVIEW: Record<PrLoopReviewDecision, true> = { none: true, approved: true, changes_requested: true };
const RUN_STATUS: Record<ScheduleRunStatus, true> = { running: true, done: true, skipped: true, failed: true };

function oneOf<K extends string>(known: Record<K, true>, v: unknown): K | undefined {
  return typeof v === "string" && Object.hasOwn(known, v) ? (v as K) : undefined;
}

function isStatus(v: unknown): v is SessionStatus {
  return typeof v === "string" && Object.hasOwn(SESSION_STATUS, v);
}

function text(v: unknown, max = MAX_NAME): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

// Rows of one list, capped, each rebuilt by `row` (undefined = dropped). Returns how many
// rows the cap cut, so the caller can add them to the omitted count.
function rows<T>(v: unknown, max: number, row: (x: Record<string, unknown>) => T | undefined): { rows: T[]; cut: number } {
  if (!Array.isArray(v)) return { rows: [], cut: 0 };
  const out: T[] = [];
  for (const item of v.slice(0, max)) {
    if (!item || typeof item !== "object") continue;
    const r = row(item as Record<string, unknown>);
    if (r !== undefined) out.push(r);
  }
  return { rows: out, cut: Math.max(0, v.length - max) };
}

function workspaceRow(x: Record<string, unknown>): CukWorkspaceRow | undefined {
  const name = text(x.name);
  return name ? { name, role: text(x.role, 40), selected: x.selected === true } : undefined;
}

function projectRow(x: Record<string, unknown>): CukProjectRow | undefined {
  const name = text(x.name);
  return name ? { name, workspace: text(x.workspace), bound: x.bound === true, selected: x.selected === true } : undefined;
}

function prRow(x: Record<string, unknown>): CukPrRow | undefined {
  const number = count(x.number);
  if (!number) return undefined;
  const repo = text(x.repo);
  const state = oneOf(PR_STATE, x.state);
  const ci = oneOf(PR_CI, x.ci);
  const review = oneOf(PR_REVIEW, x.review);
  const comments = count(x.comments);
  return {
    number,
    ...(repo ? { repo } : {}),
    ...(state ? { state } : {}),
    ...(ci ? { ci } : {}),
    ...(review ? { review } : {}),
    ...(comments ? { comments } : {}),
    ...(x.conflict === true ? { conflict: true } : {}),
    ...(x.waits === true ? { waits: true } : {}),
  };
}

function sessionRow(x: Record<string, unknown>): CukSessionRow | undefined {
  const ref = text(x.ref, MAX_REF);
  // A row without a ref cannot be addressed by any action; one with a status this build
  // does not know would be printed as a state the app has no meaning for.
  if (!ref || !isStatus(x.status)) return undefined;
  const pr = rows(x.pr, MAX_PRS, prRow).rows;
  return {
    ref,
    project: text(x.project),
    name: text(x.name),
    kind: text(x.kind, 40),
    status: x.status,
    waiting: x.waiting === true,
    archived: x.archived === true,
    ...(x.preview === true ? { preview: true } : {}),
    ...(pr.length ? { pr } : {}),
  };
}

function boardRow(x: Record<string, unknown>): CukBoardRow | undefined {
  const title = text(x.title);
  return title ? { title, project: text(x.project), status: text(x.status, 40), assignee: text(x.assignee) } : undefined;
}

function placeRow(x: Record<string, unknown>): CukPlace | undefined {
  const id = text(x.id, 80);
  return id ? { id, label: text(x.label) } : undefined;
}

function scheduleLast(v: unknown): CukScheduleLast | undefined {
  if (!v || typeof v !== "object") return undefined;
  const x = v as Record<string, unknown>;
  const at = text(x.at, 40);
  const status = oneOf(RUN_STATUS, x.status);
  if (!at || !status) return undefined;
  const reason = text(x.reason);
  const summary = text(x.summary, MAX_TIP_TEXT);
  return { at, status, ...(reason ? { reason } : {}), ...(summary ? { summary } : {}) };
}

function scheduleRow(x: Record<string, unknown>): CukScheduleRow | undefined {
  const ref = text(x.ref, MAX_REF);
  // A row the model cannot address, or of a kind this build does not know, is dropped.
  if (!ref || (x.type !== "reminder" && x.type !== "agent")) return undefined;
  const projects = Array.isArray(x.projects) ? x.projects.map((p) => text(p)).filter(Boolean) : [];
  const next = text(x.next, 40);
  const last = scheduleLast(x.last);
  return {
    ref,
    name: text(x.name),
    type: x.type,
    projects,
    when: text(x.when),
    ...(next ? { next } : {}),
    ...(last ? { last } : {}),
    enabled: x.enabled === true,
  };
}

function setupRow(x: Record<string, unknown>): CukSetupRow | undefined {
  const project = text(x.project);
  if (!project) return undefined;
  const missing = rows(x.missing, MAX_SETUP_ITEMS, (m) => {
    const label = text(m.label);
    const place = text(m.place, 80);
    return label ? { label, ...(place ? { place } : {}), ...(m.optional === true ? { optional: true as const } : {}) } : undefined;
  }).rows;
  return { project, done: count(x.done), total: count(x.total), checkedAt: text(x.checkedAt, 40), missing };
}

function tipRow(x: Record<string, unknown>): CukTipRow | undefined {
  const code = text(x.code, 40);
  const words = text(x.text, MAX_TIP_TEXT);
  const place = text(x.place, 80);
  return code && words ? { code, text: words, ...(place ? { place } : {}) } : undefined;
}

function findingRow(x: Record<string, unknown>): CukFindingRow | undefined {
  const title = text(x.title);
  return title && isFindingKind(x.kind) ? { kind: x.kind, title, project: text(x.project), date: text(x.date, 40) } : undefined;
}

// Undefined when the body carries none, which the prompt says in words. A kind counts at least
// the rows it is seen in, so the total never contradicts the list.
function findings(v: unknown): CukFindings | undefined {
  if (!v || typeof v !== "object") return undefined;
  const x = v as Record<string, unknown>;
  if (!Array.isArray(x.rows)) return undefined;
  const list = rows(x.rows, MAX_FINDINGS, findingRow).rows;
  const told = (x.counts && typeof x.counts === "object" ? x.counts : {}) as Record<string, unknown>;
  const counts = Object.fromEntries(
    FINDING_KINDS.map((k) => [k, Math.max(count(told[k]), list.filter((f) => f.kind === k).length)]),
  ) as Record<FindingKind, number>;
  return { rows: list, counts };
}

// A window without a readable percent says nothing, and a provider without windows neither.
function planRow(x: Record<string, unknown>): CukPlanRow | undefined {
  const provider = text(x.provider, 40);
  const windows = rows(x.windows, MAX_PLANS, (w) => {
    const label = text(w.label, 40);
    const used = w.usedPercent;
    if (!label || typeof used !== "number" || !Number.isFinite(used) || used < 0) return undefined;
    const resets = text(w.resets, 40);
    return { label, usedPercent: Math.min(used, 100), ...(resets ? { resets } : {}) };
  }).rows;
  return provider && windows.length ? { provider, windows } : undefined;
}

function cukContext(v: unknown): CukContext {
  const x = v as Record<string, unknown>;
  const sessions = rows(x.sessions, MAX_SESSIONS, sessionRow);
  const board = rows(x.board, MAX_BOARD, boardRow);
  const workspace = text(x.workspace);
  const project = text(x.project);
  const timeZone = isTimeZone(x.timeZone) ? x.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const found = findings(x.findings);
  const plan = rows(x.plan, MAX_PLANS, planRow).rows;
  const members = Array.isArray(x.members) ? x.members.slice(0, MAX_MEMBERS).map((m) => text(m)).filter(Boolean) : [];
  return {
    view: text(x.view, 80),
    ...(workspace ? { workspace } : {}),
    ...(project ? { project } : {}),
    workspaces: rows(x.workspaces, MAX_WORKSPACES, workspaceRow).rows,
    projects: rows(x.projects, MAX_PROJECTS, projectRow).rows,
    sessions: sessions.rows,
    sessionsOmitted: count(x.sessionsOmitted) + sessions.cut,
    board: board.rows,
    boardOmitted: count(x.boardOmitted) + board.cut,
    places: rows(x.places, MAX_PLACES, placeRow).rows,
    // Absent means «no workspace selected», which the prompt says in words; an empty list
    // is a selected workspace with an empty notepad.
    ...(Array.isArray(x.notes) ? { notes: todoRows(x.notes) } : {}),
    // The browser's clock and zone resolve «сьогодні о 19:00»; a body without them (an older
    // window) gets this machine's, which is the same machine.
    timeZone,
    now: text(x.now, 40) || formatZonedWall(new Date(), timeZone, true),
    schedules: rows(x.schedules, MAX_SCHEDULES, scheduleRow).rows,
    skills: Array.isArray(x.skills) ? [...new Set(x.skills.slice(0, MAX_SKILLS).map((s) => text(s)).filter(Boolean))] : [],
    setup: rows(x.setup, MAX_PROJECTS, setupRow).rows,
    advice: rows(x.advice, MAX_TIPS, tipRow).rows,
    ...(found ? { findings: found } : {}),
    ...(plan.length ? { plan } : {}),
    ...(members.length ? { members } : {}),
  };
}

@Controller("cuk")
export class CukController {
  constructor(private chat: CukChatService) {}

  // The body is a stream of `AssistantStreamFrame<CukChatReply>` (core/assistant-stream.ts).
  @Post("chat")
  async ask(@Body() b: CukChatAsk, @Req() req: { user: { id: string } }, @Res() res: StreamResponse): Promise<void> {
    const text = typeof b?.text === "string" ? b.text.trim() : "";
    // Images only: ЦУК has no file tools, so a document could not be read (decision 11).
    // The size and count caps are the Менеджмент chat's, checked on the whole list first.
    const attachments = attachmentRows(b?.attachments).filter((a) => a.mimeType.startsWith("image/"));
    // A blank turn would still spawn a child and still cost a provider call.
    if (!text && attachments.length === 0) throw badRequest("message_empty", "повідомлення порожнє");
    if (!b?.context || typeof b.context !== "object") throw badRequest("section_context_missing", "не передано контекст розділу");
    const context = cukContext(b.context);
    await streamTurn<CukChatReply>(res, (sink) =>
      this.chat.ask(
        {
          text,
          context,
          attachments,
          history: chatHistory(b.history),
          ...(b.locale === "uk" || b.locale === "en" ? { locale: b.locale } : {}),
        },
        req.user.id,
        sink,
      ),
    );
  }

  // «Зупинити» / Esc (docs/specs/2026-11-15-faster-assistant-answers.md, decision 8): the
  // running turn ends with what it wrote; its stream closes with a `stopped` reply.
  @Post("chat/stop")
  stop(@Req() req: { user: { id: string } }): { ok: true } {
    return this.chat.stop(req.user.id);
  }

  @Post("chat/reset")
  async reset(@Req() req: { user: { id: string } }): Promise<{ ok: true }> {
    try {
      return await this.chat.reset(req.user.id);
    } catch (err) {
      relay(err);
    }
  }
}
