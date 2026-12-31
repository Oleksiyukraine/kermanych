// apps/api/src/delegation/delegation.service.ts
// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): the tasks one agent hands to
// another. The author proposes with `delegate_task`; the operator's launch files an ordinary board
// card (the UI does, under the operator's account) and starts it like any card; this service
// follows the card's newest session until its pull requests are merged or the work ended some
// other way, moves the findings with it, and tells the author once it is free. How a delegation
// stands is core's rule (delegationNext); here are the facts for it, the bookkeeping and the send.
//
// Dependency direction: DelegationService → { RegistryService, SupervisorService, AuthService,
// BrowserMcpService }. The supervisor never knows this service: it reads the registry for the
// executor's contract, and this service's events reach the socket through supervisor.publish, like
// PrLoopService's.
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { listTaskVersions } from "@kermanych/cloud";
import {
  ACTIVE_STATUSES,
  DELEGATE_TOOL,
  DELEGATION_DOCUMENT_MAX,
  DELEGATION_RESULTS,
  DELEGATION_STOP_GRACE_MS,
  DELEGATION_SUMMARY_MAX,
  OPEN_DELEGATIONS_LIMIT,
  PR_LOOP_TICK_MS,
  TRIAGE_GROUP_MAX,
  TRIAGE_NEXT_TOOL,
  UNFINISHED_STATUSES,
  delegationNext,
  delegationResultsPrompt,
  delegationTextOf,
  isThinkingLevel,
  mayDelegate,
  proposedDelegationText,
  reviewCheckActive,
  validateDelegation,
  validateDelegationReport,
  type AgentLanguage,
  type Delegation,
  type DelegationDocument,
  type DelegationStatus,
  type PrCheck,
  type Project,
  type Session,
  type ThinkingLevel,
} from "@kermanych/core";
import { AuthService } from "../auth/auth.service";
import { BrowserMcpService } from "../browser/browser-mcp.service";
import { GitHostEtagCache } from "../git-host";
import { CodedError } from "../management/coded-error";
import { RegistryService, type StoredDelegation } from "../registry/registry.service";
import { SupervisorService } from "../supervisor/supervisor.service";
import { delegateTool, delegationReportTool, type DelegationToolDef, type DelegationToolsPort } from "./delegation-tools";

/** The first tick waits for the api to listen: the author's agent gets its tools from it. */
export const DELEGATION_START_DELAY_MS = 5_000;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** The card the operator filed a proposal as, as the UI created it. */
export type FiledCard = { taskId: string; title: string; description: string; projectIds: string[]; model?: string; effort?: ThinkingLevel };

// Launched, with a result still to come or one that a merge can still follow.
const FOLLOWED: readonly DelegationStatus[] = ["filed", "running", "stopped"];

const answer = (text: string, isError?: true): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

// Whether the author can take a message now (decision 9): its turn is over, and nothing else is
// about to happen in it. A stopped or failed session is the operator's to continue.
function takesResults(s: Session): boolean {
  return (s.status === "done" || s.status === "in_review") && !s.archived && !s.minion && !s.native && !s.slotWait && !s.pendingPrompt && !s.pendingUiRequest && !s.prPending && !reviewCheckActive(s.check);
}

@Injectable()
export class DelegationService implements OnModuleInit, OnModuleDestroy, DelegationToolsPort {
  private timer?: NodeJS.Timeout;
  private startTimer?: NodeJS.Timeout;
  // Single flight: a tick in progress absorbs every kick into one more pass after it, so results
  // that come together go to their author together and never twice.
  private ticking?: Promise<void>;
  private again = false;
  private destroyed = false;
  // Since when a followed executor rests at `stopped` or `error`, by delegation id. Memory only:
  // after a restart the grace runs anew.
  private restingSince = new Map<string, number>();
  // Authors with a results message on its way: being sent, or waiting for an agent slot.
  private sending = new Set<string>();
  // Authors the operator stopped or finished while that message waited: like any stopped author,
  // they get the results after their next turn, not right back. Memory only: a restart sends them.
  private held = new Set<string>();
  // What of a session's state matters here, as last seen: an agent's every tool call is a
  // `session_update`, and only a change of this is worth a pass.
  private seen = new Map<string, string>();
  private etags = new GitHostEtagCache();
  // The clock; a test seam.
  now = (): number => Date.now();

  constructor(
    private registry: RegistryService,
    private supervisor: SupervisorService,
    private auth: AuthService,
    // Optional so specs construct the service without it — then no agent gets the tools.
    @Optional() private browser?: BrowserMcpService,
  ) {
    this.browser?.useDelegationTools(this);
    this.supervisor.events$.subscribe((e) => {
      if (e.type === "session_update") this.onSession(e.session);
      else if (e.type === "session_removed" && this.seen.delete(e.sessionId)) this.kick();
      else if (e.type === "pr_loop_update" && this.seen.has(e.sessionId) && e.state?.pr && e.state.pr.state !== "open") this.kick();
    });
  }

  onModuleInit(): void {
    for (const s of this.supervisor.mergedSessions()) if (s.delegatedBy || s.delegations) this.seen.set(s.id, this.signature(s));
    this.timer = setInterval(() => this.kick(), PR_LOOP_TICK_MS);
    this.timer.unref();
    this.startTimer = setTimeout(() => this.kick(), DELEGATION_START_DELAY_MS);
    this.startTimer.unref();
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    clearInterval(this.timer);
    clearTimeout(this.startTimer);
  }

  private signature(s: Session): string {
    return [UNFINISHED_STATUSES.includes(s.status), s.status === "merged", s.prOpened === true, takesResults(s), this.supervisor.taskLaunching(s.id)].join();
  }

  private onSession(s: Session): void {
    if (!s.delegatedBy && !s.delegations) return;
    if (ACTIVE_STATUSES.includes(s.status)) this.held.delete(s.id);
    const sig = this.signature(s);
    if (this.seen.get(s.id) === sig) return;
    this.seen.set(s.id, sig);
    this.kick();
  }

  // ── The tools ──────────────────────────────────────────────────────────────────────────────

  tools(session: Session, language: AgentLanguage | undefined): DelegationToolDef[] {
    if (session.delegatedBy) return [delegationReportTool(language)];
    return mayDelegate(session) ? [delegateTool(language, this.repositories(session).map((p) => p.name))] : [];
  }

  async call(session: Session, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return name === DELEGATE_TOOL ? this.propose(session, args) : this.report(session, args);
  }

  // The projects of the session's workspace bound on this machine, its own first.
  private repositories(session: Session): Project[] {
    const all = this.registry.listProjects();
    const own = all.find((p) => p.id === session.projectId);
    if (!own) return [];
    return [own, ...all.filter((p) => p.id !== own.id && !!own.workspaceId && p.workspaceId === own.workspaceId && p.localRepoPath)];
  }

  // The documents as they are now (decision 13), or why one of them cannot go.
  private async documents(session: Session, paths: readonly string[]): Promise<DelegationDocument[] | string> {
    const out: DelegationDocument[] = [];
    for (const path of paths) {
      const doc = await this.supervisor.sessionDoc(session.id, path).catch((err: unknown) => (err instanceof CodedError && err.code === "session_doc_refused" ? "refused" : undefined));
      if (doc === "refused") return `${path} cannot go with a task: the file it leads to is outside the repository or is not a document`;
      if (!doc) return `there is no document ${path} in your working directory; give its path from there`;
      if (doc.binary || !doc.content.trim()) return `${path} has no text`;
      if (doc.truncated || doc.content.length > DELEGATION_DOCUMENT_MAX) return `${path} is longer than ${DELEGATION_DOCUMENT_MAX} characters`;
      out.push({ projectId: doc.projectId, path: doc.path, content: doc.content });
    }
    return out;
  }

  private async propose(session: Session, args: Record<string, unknown>): Promise<ToolResult> {
    if (session.delegatedBy) return answer("Not proposed: this session is itself a delegated task, and a delegated task is not delegated further.", true);
    if (!mayDelegate(session)) return answer("Not proposed: this session cannot delegate tasks.", true);
    const v = validateDelegation(args);
    if (!v.ok) return answer(`Not proposed: ${v.error}.`, true);
    const p = v.value;

    // Read before anything is checked against the registry: from there on nothing awaits, so two
    // calls at once cannot both pass the limit.
    const documents = await this.documents(session, p.documents);
    if (typeof documents === "string") return answer(`Not proposed: ${documents}.`, true);

    const repos = this.repositories(session);
    const projectIds: string[] = [];
    for (const name of p.repositories) {
      const repo = repos.find((r) => r.name === name);
      if (!repo) return answer(`Not proposed: no repository «${name}» here. The repositories are: ${repos.map((r) => `«${r.name}»`).join(", ")}.`, true);
      projectIds.push(repo.id);
    }
    if (!projectIds.length) projectIds.push(session.projectId);

    for (const id of p.findings) {
      const f = this.registry.getFinding(id);
      if (!f || !repos.some((r) => r.id === f.projectId)) return answer(`Not proposed: there is no finding ${id} here.`, true);
      if (f.status !== "open") return answer(`Not proposed: finding ${id} is already ${f.status}. Name only open findings.`, true);
    }

    const mine = this.registry.listDelegations(session.id);
    const old = p.replaces ? mine.find((d) => d.id === p.replaces) : undefined;
    if (p.replaces && old?.status !== "proposed")
      return answer(old ? `Not proposed: delegation ${old.id} no longer waits for the operator (${old.status}).` : `Not proposed: this session has no delegation ${p.replaces}.`, true);
    // A «Розбір знахідок» hands over what it checked itself, a few related findings at a time
    // (docs/specs/2026-12-30-findings-triage.md, decision 7).
    if (session.findingsTriage) {
      if (!p.findings.length || p.findings.length > TRIAGE_GROUP_MAX) return answer(`Not proposed: a task of this triage closes 1 to ${TRIAGE_GROUP_MAX} related findings; name them in \`findings\`.`, true);
      const checked = this.registry
        .findingsOf(session.projectId, p.findings)
        .filter((f) => f.triage?.sessionId === session.id && (f.triage.verdict === "present" || f.triage.verdict === "partial"));
      const unchecked = p.findings.find((id) => !checked.some((f) => f.id === id));
      if (unchecked) return answer(`Not proposed: finding ${unchecked} has no verdict \`present\` or \`partial\` of this triage.`, true);
      const taken = mine.find((d) => d.status === "proposed" && d !== old && d.findingIds.some((id) => p.findings.includes(id)));
      if (taken) return answer(`Not proposed: «${taken.title}» (${taken.id}) already waits with one of these findings. Pass its id as \`replaces\` for a new version, and call ${TRIAGE_NEXT_TOOL} for what is left.`, true);
    }
    if (mine.filter((d) => d.status === "proposed" && d !== old).length >= OPEN_DELEGATIONS_LIMIT)
      return answer(`Not proposed: ${OPEN_DELEGATIONS_LIMIT} proposals of this session already wait for the operator. Go on once they are decided.`, true);

    if (old) this.save({ ...old, status: "replaced" });
    const d = this.registry.addDelegation(session.id, { title: p.title, text: p.text, projectIds, findingIds: p.findings, ...(documents.length ? { documents } : {}) });
    this.emit(d);
    return answer(proposedDelegationText(d.id));
  }

  private report(session: Session, args: Record<string, unknown>): ToolResult {
    const d = session.taskId ? this.registry.delegationOfTask(session.taskId) : undefined;
    if (!d) return answer("Not recorded: this session does not run a delegated task.", true);
    const v = validateDelegationReport(args);
    if (!v.ok) return answer(`Not recorded: ${v.error}.`, true);
    this.save({ ...d, report: v.value });
    return answer("Recorded. The author gets it when the pull request is merged; call again only if a later change makes it wrong.");
  }

  // ── The operator's side ────────────────────────────────────────────────────────────────────

  /** A session's delegations, a waiting one with the model its card offers (decision 4). */
  list(sessionId: string): Delegation[] {
    if (!this.registry.getSession(sessionId)) throw new Error("session not found");
    return this.registry.listDelegations(sessionId).map((d) => this.shown(d));
  }

  /**
   * The operator filed the proposal as a board card: launched from the conversation, or created in
   * the task form, perhaps edited there. Repeating the call for the same card changes nothing.
   */
  filed(id: string, card: FiledCard): Delegation {
    const d = this.registry.getDelegation(id);
    if (!d) throw new Error("delegation not found");
    if (d.taskId === card.taskId) return this.shown(d);
    if (d.status !== "proposed") throw new Error("delegation is not waiting for a decision");
    const text = delegationTextOf(card.description);
    const { model: _model, effort: _effort, ...rest } = d;
    const choice = { ...(card.model ? { model: card.model } : {}), ...(card.effort ? { effort: card.effort } : {}) };
    const filedBy = this.auth.current()?.userId;
    const next = this.save({
      ...rest,
      ...choice,
      status: "filed",
      taskId: card.taskId,
      title: card.title,
      text,
      projectIds: card.projectIds,
      ...(text !== d.text ? { edited: true as const } : {}),
      ...(filedBy ? { filedBy } : {}),
    });
    this.registry.setDelegationModel(card.projectIds[0]!, choice);
    for (const s of this.registry.fileFindingsTo(d.findingIds, card.taskId)) this.supervisor.refresh(s);
    // A session may run the card already: the form launches right after this call.
    this.kick();
    return this.shown(next);
  }

  reject(id: string): Delegation {
    const d = this.registry.getDelegation(id);
    if (!d) throw new Error("delegation not found");
    if (d.status !== "proposed") throw new Error("delegation is not waiting for a decision");
    return this.shown(this.save({ ...d, status: "rejected" }));
  }

  private shown(d: StoredDelegation): Delegation {
    const { filedBy: _, ...rest } = d;
    if (d.status !== "proposed") return rest;
    const project = this.registry.listProjects().find((p) => p.id === d.projectIds[0]);
    const last = project && this.registry.delegationModel(project.id);
    const offer = last ?? { ...(project?.defaultModel ? { model: project.defaultModel } : {}), ...(project?.defaultEffort ? { effort: project.defaultEffort } : {}) };
    return { ...rest, ...offer };
  }

  private save(d: StoredDelegation): StoredDelegation {
    const saved = this.registry.saveDelegation(d);
    this.emit(saved);
    return saved;
  }

  private emit(d: StoredDelegation): void {
    this.supervisor.publish({ type: "delegation_update", sessionId: d.sessionId, delegation: this.shown(d) });
    // The author's counters; the executor's row names its author once the card is filed.
    this.supervisor.refresh(d.sessionId);
    if (d.executorId) this.supervisor.refresh(d.executorId);
  }

  // ── The tick ───────────────────────────────────────────────────────────────────────────────

  kick(): void {
    void this.tick();
  }

  tick(): Promise<void> {
    this.again = true;
    this.ticking ??= (async () => {
      try {
        while (this.again && !this.destroyed) {
          this.again = false;
          await this.pass().catch((err: unknown) => console.warn(`[delegation] pass failed: ${(err as Error).message}`));
        }
      } finally {
        this.ticking = undefined;
      }
    })();
    return this.ticking;
  }

  private async pass(): Promise<void> {
    const open = this.registry.unsettledDelegations();
    const gone = await this.goneCards(open);
    for (const d of open) {
      if (this.destroyed) return;
      await this.follow(d, gone).catch((err: unknown) => console.warn(`[delegation] ${d.id}: ${(err as Error).message}`));
    }
    await this.deliver();
  }

  // The followed cards the cloud no longer has. Only the account that filed a card is asked about
  // it: another one may simply not see it, which reads the same. No answer: nothing is gone.
  private async goneCards(open: readonly StoredDelegation[]): Promise<ReadonlySet<string>> {
    const userId = this.auth.current()?.userId;
    const ids = open.flatMap((d) => (userId && d.filedBy === userId && d.taskId && FOLLOWED.includes(d.status) ? [d.taskId] : []));
    if (!ids.length) return new Set();
    try {
      const there = new Set((await listTaskVersions(this.auth.cloudClient(), ids)).map((t) => t.id));
      return new Set(ids.filter((id) => !there.has(id)));
    } catch {
      return new Set();
    }
  }

  // One launched delegation: its card's newest session, the pull requests, and what follows.
  private async follow(d: StoredDelegation, gone: ReadonlySet<string>): Promise<void> {
    const row = d.taskId ? this.registry.sessionOfTask(d.taskId) : undefined;
    // A launch that fails takes its row back, and that is no deleted session: the card stays where
    // it was, for the operator to press «Запустити» again.
    if (row && this.supervisor.taskLaunching(row.id)) return;
    const s = row && this.supervisor.mergedSession(row.id);
    const working = !!s && UNFINISHED_STATUSES.includes(s.status);
    // A result other than a stop stands until the executor works again — after a deleted card, until
    // another session does.
    if (!FOLLOWED.includes(d.status) && (!working || (d.status === "removed" && s?.id === d.executorId))) return;

    const pull = s?.prOpened && !working ? await this.supervisor.prOutcome(s.id, this.etags) : undefined;
    const next = delegationNext(d, { session: s, cardGone: !!d.taskId && gone.has(d.taskId), pull: pull?.state, rested: this.rested(d.id, s) });
    if (next === d.status && s?.id === d.executorId) return;
    const result = DELEGATION_RESULTS.includes(next);
    // A report of the executor's own stands; an earlier quote of its last answer is taken anew.
    const reply = result && d.report?.from !== "report" && s ? await this.supervisor.lastReply(s.id).catch(() => undefined) : undefined;

    // The awaits above took a while: the executor may have reported, or its card moved on.
    const now = this.registry.getDelegation(d.id);
    if (!now || now.status !== d.status) return;
    this.move(now, next, s, pull, reply);
  }

  private rested(id: string, s: Session | undefined): boolean {
    if (s?.status !== "stopped" && s?.status !== "error") {
      this.restingSince.delete(id);
      return false;
    }
    const since = this.restingSince.get(id) ?? this.now();
    this.restingSince.set(id, since);
    return this.now() - since >= DELEGATION_STOP_GRACE_MS;
  }

  private move(d: StoredDelegation, next: DelegationStatus, s: Session | undefined, pull: PrCheck | undefined, reply: string | undefined): void {
    const result = DELEGATION_RESULTS.includes(next);
    const { endedAt: _ended, deliveredAt, ...rest } = d;
    // A stop the author heard about that turns into «finished» or «deleted» is no news; how its pull
    // request ended is.
    const known = deliveredAt && next !== "merged" && next !== "closed" && DELEGATION_RESULTS.includes(d.status) ? { deliveredAt } : {};
    const pulls = pull?.pulls ?? (pull?.url && s ? [{ projectId: s.projectId, state: pull.state, url: pull.url, ...(pull.number ? { number: pull.number } : {}) }] : undefined);
    const at = new Date(this.now()).toISOString();
    if (result) this.restingSince.delete(d.id);
    this.save({
      ...rest,
      status: next,
      ...(s ? { executorId: s.id } : {}),
      ...(pulls ? { pulls } : {}),
      ...(reply && d.report?.from !== "report" ? { report: { summary: reply.slice(-DELEGATION_SUMMARY_MAX), from: "reply" as const } } : {}),
      ...(result ? { endedAt: at, ...known } : {}),
    });
    if (!d.taskId) return;
    const touched =
      next === "merged"
        ? this.registry.resolveFindingsOf(d.findingIds, d.taskId, (pulls ?? []).flatMap((p) => p.url ?? []))
        : next === "closed" || next === "removed"
          ? this.registry.reopenFindingsOf(d.findingIds, d.taskId)
          : next === "running" && (d.status === "closed" || d.status === "removed")
            ? this.registry.fileFindingsTo(d.findingIds, d.taskId)
            : [];
    for (const id of touched) this.supervisor.refresh(id);
    // «Filed» → «resolved» moves no open count, so the lists of findings are told.
    if (touched.length) this.supervisor.publish({ type: "findings_changed" });
  }

  // Decision 9: everything an author has not heard yet, in one message, once it is free. A
  // rejection alone does not wake it. An author that is gone or finished keeps the results on its
  // cards; reopened, it gets them after its next turn.
  private async deliver(): Promise<void> {
    const waiting = new Map<string, StoredDelegation[]>();
    for (const d of this.registry.undeliveredDelegations()) waiting.set(d.sessionId, [...(waiting.get(d.sessionId) ?? []), d]);
    for (const [authorId, list] of waiting) {
      if (this.destroyed) return;
      const author = this.supervisor.mergedSession(authorId);
      if (!author || !takesResults(author) || this.sending.has(authorId) || this.held.has(authorId) || list.every((d) => d.status === "rejected")) continue;
      this.sending.add(authorId);
      await this.supervisor
        .sendDelegationResults(authorId, delegationResultsPrompt(list), (how) => {
          this.sending.delete(authorId);
          if (how === "dropped") this.held.add(authorId);
          else if (how === "sent") this.delivered(list);
        })
        // A later pass tries again.
        .catch((err: unknown) => console.warn(`[delegation] results not sent to session ${authorId}: ${(err as Error).message}`));
    }
  }

  private delivered(list: readonly StoredDelegation[]): void {
    const deliveredAt = new Date(this.now()).toISOString();
    for (const d of list) {
      // What moved on while the message went out is news again.
      const now = this.registry.getDelegation(d.id);
      if (now?.status === d.status) this.save({ ...now, deliveredAt });
    }
  }
}

/** `POST /delegations/:id/filed`'s body → the card, or the reason it is refused. */
export function readFiledCard(b: unknown): FiledCard | string {
  const { taskId, title, description, projectIds, model, effort } = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  if (typeof taskId !== "string" || !taskId) return "taskId is required";
  if (typeof title !== "string" || !title.trim()) return "title is required";
  if (typeof description !== "string") return "description must be a string";
  if (!Array.isArray(projectIds) || !projectIds.length || !projectIds.every((p): p is string => typeof p === "string" && !!p)) return "projectIds must be a non-empty list of project ids";
  if (model !== undefined && typeof model !== "string") return "model must be a string";
  if (effort !== undefined && !isThinkingLevel(effort)) return `unknown effort level ${JSON.stringify(effort)}`;
  return { taskId, title: title.trim(), description, projectIds, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}
