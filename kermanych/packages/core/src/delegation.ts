// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): a session's agent hands a task to
// another agent. It proposes with `delegate_task`; the operator launches it as an ordinary card on
// a model of their choice; once the executor's pull requests are merged — or the work ended some
// other way — Kermanych tells the author itself. This module owns the shape both sides agree on,
// the tools' arguments, the rule that says how a delegation stands, and the texts agents read.

import { isMarkupPath } from "./docs";
import { FINDING_TITLE_MAX } from "./findings";
import { cutByAppRestart } from "./restart-resume";
import { UNFINISHED_STATUSES } from "./status";
import type { ThinkingLevel } from "./thinking";
import type { PrCheckState, RepoPull, Session } from "./types";

/** The author's tool. */
export const DELEGATE_TOOL = "delegate_task";
/** The executor's tool. */
export const DELEGATION_REPORT_TOOL = "report_delegation";

export const DELEGATION_TEXT_MAX = 30_000;
export const DELEGATION_SUMMARY_MAX = 4_000;
/** How many documents go with one task, and how long each may be: a task document, not a folder of them. */
export const DELEGATION_DOCUMENTS_LIMIT = 5;
export const DELEGATION_DOCUMENT_MAX = 100_000;
/** How many proposals of one session may wait for the operator (decision 11). */
export const OPEN_DELEGATIONS_LIMIT = 5;
/** How long an executor rests at `stopped` or `error` before that is its result (decision 8). */
export const DELEGATION_STOP_GRACE_MS = 2 * 60_000;

/**
 * - `proposed`: waits for the operator. `rejected`, `replaced`: never launched.
 * - `filed`: its board card exists, no session has run it yet. `running`: a session has it.
 * - The rest are results (DELEGATION_RESULTS): `merged`; `closed` — a pull request closed without
 *   merging; `finished` — the session was finished with no merge Kermanych could confirm;
 *   `stopped` — stopped or failed; `removed` — the card or the session was deleted.
 */
export const DELEGATION_STATUSES = ["proposed", "rejected", "replaced", "filed", "running", "merged", "closed", "finished", "stopped", "removed"] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];

/** The statuses that are a result the author hears about. */
export const DELEGATION_RESULTS: readonly DelegationStatus[] = ["merged", "closed", "finished", "stopped", "removed"];

export function isDelegationStatus(v: unknown): v is DelegationStatus {
  return typeof v === "string" && (DELEGATION_STATUSES as readonly string[]).includes(v);
}

/** What the executor did. `reply`: it never called the tool, so this is its last answer. */
export type DelegationReport = { summary: string; deviations?: string; from: "report" | "reply" };

/**
 * A document that goes with the task (decision 13), as it was when the task was proposed: what the
 * operator approves is what the executor gets, whatever becomes of the author's worktree.
 */
export type DelegationDocument = {
  /** The repository it is in. */
  projectId: string;
  /** Its path there. */
  path: string;
  content: string;
};

export type Delegation = {
  id: string;
  /** The author's session. */
  sessionId: string;
  status: DelegationStatus;
  title: string;
  /** The task text as it runs; the operator may have edited it (`edited`). */
  text: string;
  edited?: true;
  /** The projects it works in, the first the card's own. */
  projectIds: string[];
  /** The findings it closes. */
  findingIds: string[];
  /** Absent when it goes without any. */
  documents?: DelegationDocument[];
  /**
   * What the executor runs on. While `proposed`: what the card offers — the last launch's choice in
   * that project on this machine, else the project's default (decision 4). Absent: omp's default.
   */
  model?: string;
  effort?: ThinkingLevel;
  /** The board card; set once filed. */
  taskId?: string;
  /** The newest session that ran the card. */
  executorId?: string;
  report?: DelegationReport;
  /** The executor's pull requests as of the result. */
  pulls?: RepoPull[];
  createdAt: string;
  updatedAt: string;
  /** When the result came; absent before it. */
  endedAt?: string;
  /** When the author was told; absent while the result waits for it. */
  deliveredAt?: string;
};

// ── The tools' arguments ─────────────────────────────────────────────────────────────────────

export type DelegationProposal = { title: string; text: string; repositories: string[]; findings: string[]; documents: string[]; replaces?: string };

type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const trimmed = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// Trimmed and without repeats; undefined when the value is not an array of non-empty strings.
function names(v: unknown): string[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim())) return undefined;
  return [...new Set(v.map((x: string) => x.trim()))];
}

/** `delegate_task`'s arguments → a proposal, or the first problem in words the agent can act on. */
export function validateDelegation(v: unknown): Validated<DelegationProposal> {
  if (!isObject(v)) return { ok: false, error: "arguments must be an object" };
  const title = trimmed(v.title);
  if (!title) return { ok: false, error: "`title` is required" };
  if (title.length > FINDING_TITLE_MAX || title.includes("\n")) return { ok: false, error: `\`title\` must be one line of at most ${FINDING_TITLE_MAX} characters` };
  const text = trimmed(v.task);
  if (!text) return { ok: false, error: "`task` is required: the whole text the executor gets" };
  if (text.length > DELEGATION_TEXT_MAX) return { ok: false, error: `\`task\` is ${text.length} characters; at most ${DELEGATION_TEXT_MAX} fit` };
  const repositories = names(v.repositories);
  if (!repositories) return { ok: false, error: "`repositories` must be an array of repository names" };
  const findings = names(v.findings);
  if (!findings) return { ok: false, error: "`findings` must be an array of finding ids" };
  const documents = names(v.documents)?.map((p) => p.replace(/^(?:\.\/)+/, ""));
  if (!documents) return { ok: false, error: "`documents` must be an array of file paths" };
  if (documents.length > DELEGATION_DOCUMENTS_LIMIT) return { ok: false, error: `\`documents\` names ${documents.length} files; at most ${DELEGATION_DOCUMENTS_LIMIT} go with a task` };
  const code = documents.find((p) => !isMarkupPath(p));
  if (code) return { ok: false, error: `\`documents\` takes Markdown and other prose files only, not ${code}` };
  if (v.replaces !== undefined && !trimmed(v.replaces)) return { ok: false, error: "`replaces` must be the id of a delegation" };
  const replaces = trimmed(v.replaces);
  return { ok: true, value: { title, text, repositories, findings, documents, ...(replaces ? { replaces } : {}) } };
}

/** `report_delegation`'s arguments → the report, or the reason the call is refused. */
export function validateDelegationReport(v: unknown): Validated<DelegationReport> {
  if (!isObject(v)) return { ok: false, error: "arguments must be an object" };
  const summary = trimmed(v.summary);
  if (!summary) return { ok: false, error: "`summary` is required" };
  if (v.deviations !== undefined && typeof v.deviations !== "string") return { ok: false, error: "`deviations` must be a string" };
  const deviations = trimmed(v.deviations);
  for (const [name, text] of [["summary", summary], ["deviations", deviations]] as const)
    if (text.length > DELEGATION_SUMMARY_MAX) return { ok: false, error: `\`${name}\` is ${text.length} characters; at most ${DELEGATION_SUMMARY_MAX} fit` };
  return { ok: true, value: { summary, ...(deviations ? { deviations } : {}), from: "report" } };
}

// ── How a delegation stands ──────────────────────────────────────────────────────────────────

export type DelegationFacts = {
  /** The newest session of the card, as the UI sees it. */
  session?: Pick<Session, "status" | "restartHold"> | undefined;
  /** The cloud answered that the card does not exist. */
  cardGone: boolean;
  /** The state of the session's pull requests together, when they were asked about. */
  pull?: PrCheckState | undefined;
  /** The session has rested at `stopped` or `error` for DELEGATION_STOP_GRACE_MS. */
  rested: boolean;
};

// A finished session whose pull request is still open, or whose host did not answer now: the
// merge can still come, so there is no result yet.
const PULL_UNDECIDED: readonly PrCheckState[] = ["open", "offline", "rate_limited", "error"];

/** Where a launched delegation stands now (decision 8). Pure: the service gathers the facts. */
export function delegationNext(d: Pick<Delegation, "status" | "executorId">, f: DelegationFacts): DelegationStatus {
  const s = f.session;
  const working = !!s && UNFINISHED_STATUSES.includes(s.status);
  // Merged, and the executor is done talking: its report is in.
  if (s && !working && f.pull === "merged") return "merged";
  if (f.cardGone) return "removed";
  if (!s) return d.executorId ? "removed" : "filed";
  if (working) return "running";
  if (f.pull === "closed") return "closed";
  if (s.status === "merged") return f.pull && PULL_UNDECIDED.includes(f.pull) ? "running" : "finished";
  if ((s.status === "stopped" && !cutByAppRestart(s.restartHold)) || s.status === "error") return f.rested || d.status === "stopped" ? "stopped" : "running";
  return "running";
}

/** Whether a session may hand tasks over (decision 2). An executor is refused apart: only the registry knows it. */
export function mayDelegate(s: Pick<Session, "kind" | "native" | "minion" | "schedule" | "synergy" | "featurePort" | "tester" | "worktreeConfig">): boolean {
  return (s.kind === "agent" || s.kind === "chat") && !s.native && !s.minion && !s.schedule && !s.synergy && !s.featurePort && !s.tester && !s.worktreeConfig;
}

// ── Texts ────────────────────────────────────────────────────────────────────────────────────

const ORIGIN_HEAD = "\n\n---\nDelegated by a Kermanych agent: ";

/** The card's description: the task text, then where it and its documents came from (decision 6). */
export function renderDelegationDescription(text: string, origin: { project: string; branch: string; session: string }, documents: readonly DelegationDocument[] = []): string {
  const docs = documents.length ? ` Documents: ${documents.map((d) => `\`${d.path}\``).join(", ")}.` : "";
  return `${text.trim()}${ORIGIN_HEAD}project «${origin.project}»${origin.branch ? `, branch \`${origin.branch}\`` : ""}, session «${origin.session}».${docs}`;
}

/** The task text of a card's description, as the operator left it: without the origin line. */
export function delegationTextOf(description: string): string {
  const at = description.lastIndexOf(ORIGIN_HEAD.trimStart());
  return (at < 0 ? description : description.slice(0, at)).trim();
}

/** What ends the executor's opening prompt. */
export function delegationContract(authorName: string): string {
  return [
    `This task was delegated by another agent, from the Kermanych session «${authorName}». That agent plans the next tasks from what you report, and hears from you only through \`${DELEGATION_REPORT_TOOL}\`.`,
    `- When the work is done, before the pull request, call \`${DELEGATION_REPORT_TOOL}\` with a short summary and every place where you did something other than the task text says, with the reason. Call it again if later changes make that report wrong; the last call counts.`,
    "- Kermanych passes the report on once the pull request is merged. You cannot delegate this task further.",
  ].join("\n");
}

/**
 * A document as the executor's launch left it. `placed`: it is in the executor's worktree. Else its
 * text goes into the prompt: `differs` — the branch has another version of it, which is never
 * overwritten (an earlier task of the same plan may have amended it); `elsewhere` — its repository
 * is not one the executor works in, or the file could not be written.
 */
export type HandedDocument = DelegationDocument & { state: "placed" | "differs" | "elsewhere" };

/** The task's documents in the executor's opening prompt (decision 13); "" when it has none. */
export function delegationDocumentsBlock(documents: readonly HandedDocument[]): string {
  if (!documents.length) return "";
  const one = documents.length === 1;
  const paths = (state: HandedDocument["state"]) => documents.filter((d) => d.state === state).map((d) => `\`${d.path}\``).join(", ");
  const [placed, differs, elsewhere] = [paths("placed"), paths("differs"), paths("elsewhere")];
  const lines = [`The task comes with ${one ? "a document" : `${documents.length} documents`} the operator approved by launching it. Read ${one ? "it" : "them"} first: the decisions there are settled, so follow them and do not reopen them.`];
  if (placed) lines.push(`- In your working tree already: ${placed}. Keep ${documents.filter((d) => d.state === "placed").length === 1 ? "it" : "them"} in the pull request and record there how the work was verified and what turned out different. Do not write another task document for this work.`);
  if (differs) lines.push(`- Your branch already has another version of ${differs}; the approved text is below. Where the two disagree on what to do, the text below holds. Bring the file in line with it, and keep what only the file has, such as notes on work already done.`);
  if (elsewhere) lines.push(`- Not in your working tree, given below in full: ${elsewhere}.`);
  const texts = documents.filter((d) => d.state !== "placed").map((d) => `<document path="${d.path}">\n${d.content.trim()}\n</document>`);
  return [lines.join("\n"), ...texts].join("\n\n");
}

/** What `delegate_task` answers. The log finds the call's delegation by the id in it (proposedDelegationId). */
export function proposedDelegationText(id: string): string {
  return `Proposed delegation ${id}. The operator sees it in this conversation and decides. Its result will come to you as a message; do not wait for it. If nothing else is left to do now, end your turn.`;
}

/** The delegation a `delegate_task` result names. */
export function proposedDelegationId(result: string): string | undefined {
  return /^Proposed delegation ([0-9a-f-]{36})\./.exec(result)?.[1];
}

const RESULT_LINE: Record<string, string> = {
  merged: "merged",
  closed: "NOT merged: a pull request was closed without merging",
  finished: "finished by the operator; Kermanych could not confirm a merged pull request",
  stopped: "NOT finished: the executor was stopped or failed, and nothing has moved since",
  removed: "NOT finished: the card or its session was deleted",
};

function resultBlock(d: Delegation, n: number): string {
  const pulls = (d.pulls ?? []).filter((p) => p.url);
  const lines = [`## ${n}. ${d.title}`, `Delegation ${d.id}: ${RESULT_LINE[d.status] ?? d.status}.`];
  if (pulls.length) lines.push(`Pull requests: ${pulls.map((p) => `${p.number ? `#${p.number} ` : ""}${p.url} (${p.state})`).join(", ")}`);
  if (d.findingIds.length && d.status === "merged") lines.push(`Findings marked resolved: ${d.findingIds.join(", ")}`);
  const docs = (d.documents ?? []).filter((x) => d.projectIds.includes(x.projectId)).map((x) => `\`${x.path}\``);
  if (docs.length && d.status === "merged") lines.push(`Merged with it, perhaps amended by the executor: ${docs.join(", ")}. Take the version on \`origin\` into your branch before you change it or pass it on again.`);
  if (d.findingIds.length && (d.status === "closed" || d.status === "removed")) lines.push(`Findings open again: ${d.findingIds.join(", ")}`);
  if (d.report) {
    lines.push("", d.report.from === "report" ? "The executor's summary:" : `The executor did not call \`${DELEGATION_REPORT_TOOL}\`; its last reply:`, d.report.summary);
    if (d.report.from === "report") lines.push("", "Deviations from the task text:", d.report.deviations ?? "none reported");
  } else lines.push("The executor left no report.");
  if (d.edited) lines.push("", "The operator edited the task before the launch. It ran as:", d.text);
  return lines.join("\n");
}

/**
 * One message to the author with every result that waits for it (decision 9). `delegations`: the
 * results, and the proposals the operator rejected since the last message.
 */
export function delegationResultsPrompt(delegations: readonly Delegation[]): string {
  const results = delegations.filter((d) => DELEGATION_RESULTS.includes(d.status));
  const rejected = delegations.filter((d) => d.status === "rejected");
  return [
    results.length === 1 ? "The result of a task you delegated:" : `The results of ${results.length} tasks you delegated:`,
    ...results.map((d, i) => resultBlock(d, i + 1)),
    ...(rejected.length ? [`The operator rejected these proposals; do not propose them again unchanged: ${rejected.map((d) => `«${d.title}» (${d.id})`).join(", ")}.`] : []),
    [
      "What to do now:",
      "- Record the results where you keep track of this work. Merged code is on `origin`, not in your worktree: fetch before you read it.",
      `- If something is left and the next task is clear, propose it with \`${DELEGATE_TOOL}\`. If a result changes the plan or needs a decision, tell the operator.`,
      "- Do not redo or re-check the executors' work unless a result gives a reason to.",
    ].join("\n"),
  ].join("\n\n");
}
