// «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): Kermanych runs «Ревізор» on
// a session's branch before its pull request opens, hands the findings to the agent that did the
// work for one round of fixes, and has the same reviewer check the fixes of the serious ones. The
// agent's word on a minor one is taken as it is (docs/specs/2026-12-26-minor-review-findings.md). This module is
// the contract between the api (the pipeline, the MCP tools, the PR prompt), the UI (the status
// line's «Перевірка» stage, the finish sheet, «Аналітика») and the model (the appended contract and
// the texts of the two hand-overs). The reviewer's editable instruction lives in agents.ts.

import { isDocImagePath, isDocPath } from "./docs";
import { FINDING_TITLE_MAX, type FindingReport } from "./findings";
import type { Locale } from "./i18n-codes";
import { agentLanguageEnglishName, type AgentLanguage } from "./language";
import { PR_TOOL_OPEN } from "./agents";
import { MINION_OUTCOME_TOOL } from "./minion";

/** The MCP tool the reviewer reports its verdict and findings with. */
export const REVIEW_REPORT_TOOL = "report_review";
/** The MCP tool the reviewer reports the state of each handed-over finding with, after the fixes. */
export const REVIEW_RECHECK_TOOL = "report_recheck";
/** The most findings one review may report (decision 17). */
export const REVIEW_FINDINGS_MAX = 10;
/** The longest text one field of a finding keeps: a sentence or a paragraph, not a log dump. */
export const REVIEW_TEXT_MAX = 2000;
/** A reviewer's turn that has not reported by then counts as no review (decision 20). */
export const REVIEW_TURN_CAP_MS = 30 * 60_000;

export const REVIEW_SEVERITIES = ["blocker", "major", "minor"] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];
export const REVIEW_CONFIDENCES = ["high", "medium", "low"] as const;
export type ReviewConfidence = (typeof REVIEW_CONFIDENCES)[number];
export const REVIEW_VERDICTS = ["approve", "needs_changes"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
/** What the reviewer says of a handed-over finding once the agent has answered (decision 8). */
export const REVIEW_RESOLUTIONS = ["fixed", "not_fixed", "dispute_accepted", "dispute_rejected"] as const;
export type ReviewResolution = (typeof REVIEW_RESOLUTIONS)[number];
/** What the agent that did the work said of a minor finding; `unanswered`: its turn ended without a word on it. */
export const REVIEW_MINOR_ANSWERS = ["fixed", "left", "unanswered"] as const;
export type ReviewMinorAnswer = (typeof REVIEW_MINOR_ANSWERS)[number];

export type ReviewFinding = {
  /** 1-based, in the order of the report: what the hand-over and the recheck name it by. */
  id: number;
  severity: ReviewSeverity;
  /** Repository-relative; in a multi-repo session the repository's folder leads it. */
  path: string;
  line?: number;
  /** The defect in one sentence. */
  title: string;
  /** What goes wrong for the user or the system. */
  why: string;
  /** The code facts the reviewer checked, with `path:line`. */
  evidence: string;
  confidence: ReviewConfidence;
  /** Set by the recheck, for a blocker or major finding only. */
  resolution?: ReviewResolution;
  /** The reviewer's note beside the resolution. */
  note?: string;
  /** On a minor finding the agent was handed: its own word, which nobody checked. */
  answer?: ReviewMinorAnswer;
  /** What the agent changed, or why it left the finding. */
  answerNote?: string;
  /** The «Знахідка» the operator made of a minor finding that was not fixed. */
  findingId?: string;
};

export type ReviewReport = { verdict: ReviewVerdict; findings: ReviewFinding[]; notChecked?: string };
export type ReviewRecheck = { finding: number; resolution: ReviewResolution; note: string };

/** What started a check: «Створити ПР», the session menu's «⚖ Ревізор» (or a trigger), a «Посіпака» run. */
export const REVIEW_CHECK_TRIGGERS = ["pr", "manual", "minion"] as const;
export type ReviewCheckTrigger = (typeof REVIEW_CHECK_TRIGGERS)[number];

/**
 * `reviewing`: the reviewer's first turn. `fixing`: the agent answers the findings. `rechecking`:
 * the reviewer checks its answers to the serious ones. `passed`: no blocker or major finding is left
 * open. `unresolved`: one is. `skipped`: the operator opened the PR without it. `failed`: the
 * review did not happen. `cancelled`: the operator wrote to the agent or stopped it meanwhile.
 */
export const REVIEW_CHECK_STATES = ["reviewing", "fixing", "rechecking", "passed", "unresolved", "skipped", "failed", "cancelled"] as const;
export type ReviewCheckState = (typeof REVIEW_CHECK_STATES)[number];

/** Why a check is `skipped`, `failed` or `cancelled`. */
export const REVIEW_CHECK_REASONS = [
  "operator_skip", // «без перевірки» or «Пропустити»
  "operator_message", // the operator wrote to the agent while the check ran
  "stopped", // the reviewer or the agent was stopped
  "no_verdict", // the reviewer's turn ended without report_review
  "timeout", // no verdict within REVIEW_TURN_CAP_MS
  "reviewer_error", // the reviewer could not start, or its child died
  "restart", // Kermanych restarted while the check ran
  "pr_unchecked", // the pull request was opened with no check before it
] as const;
export type ReviewCheckReason = (typeof REVIEW_CHECK_REASONS)[number];

/** One check of a session's branch, as `session_checks` keeps it and `Session.check` carries it. */
export type ReviewCheck = {
  id: string;
  /** The session whose branch is checked. */
  sessionId: string;
  trigger: ReviewCheckTrigger;
  state: ReviewCheckState;
  startedAt: string;
  endedAt?: string;
  /** The «Ревізор» child that ran it; absent for a skipped check. */
  reviewerSessionId?: string;
  verdict?: ReviewVerdict;
  findings: ReviewFinding[];
  notChecked?: string;
  reason?: ReviewCheckReason;
  /** Free text beside `reason`: an error message. */
  detail?: string;
  /** A hash of the branch's changes the reviewer read: an unchanged branch reuses the check (decision 16). */
  fingerprint?: string;
};

function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

export const isReviewCheckState = (v: unknown): v is ReviewCheckState => isOneOf(REVIEW_CHECK_STATES, v);
export const isReviewCheckTrigger = (v: unknown): v is ReviewCheckTrigger => isOneOf(REVIEW_CHECK_TRIGGERS, v);
export const isReviewCheckReason = (v: unknown): v is ReviewCheckReason => isOneOf(REVIEW_CHECK_REASONS, v);

/** A check still in flight: the reviewer or the agent works on it. */
export function reviewCheckActive(c: Pick<ReviewCheck, "state"> | undefined): boolean {
  return c?.state === "reviewing" || c?.state === "fixing" || c?.state === "rechecking";
}

/** The findings the reviewer checks again after the agent's answer: blockers and majors (decision 4). */
export function seriousFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return findings.filter((f) => f.severity !== "minor");
}

/** Whether the operator can make a «Знахідка» of it: a minor finding nobody says is fixed. */
export function isLeftMinor(f: ReviewFinding): boolean {
  return f.severity === "minor" && f.answer !== "fixed";
}

/** The serious findings still open: neither fixed nor disputed with evidence the reviewer accepted. */
export function unresolvedFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return seriousFindings(findings).filter((f) => f.resolution !== "fixed" && f.resolution !== "dispute_accepted");
}

/** How a check whose review (and recheck, if any) is over ends. */
export function settledCheckState(findings: readonly ReviewFinding[]): "passed" | "unresolved" {
  return unresolvedFindings(findings).length ? "unresolved" : "passed";
}

/**
 * Whether a branch that changes only these files gets no check (decision 7): every one of them is
 * documentation or an image. A branch with no changes at all is not this case — there is nothing
 * to open a pull request for either.
 */
export function reviewSkipsFiles(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.every((p) => isDocPath(p) || isDocImagePath(p));
}

// ── settings (machine-local, per project; decision 10) ───────────────────────────

export type ReviewCheckSettings = { enabled: boolean };
/** A project nobody configured: checked (decision 3). */
export const REVIEW_CHECK_DEFAULTS: ReviewCheckSettings = { enabled: true };

// ── the tools' arguments ─────────────────────────────────────────────────────────

function text(v: unknown): string {
  return typeof v === "string" ? v.trim().slice(0, REVIEW_TEXT_MAX) : "";
}

/** `report_review`'s arguments → the report, or the reason the call is refused. */
export function validateReviewReport(v: unknown): { ok: true; report: ReviewReport } | { ok: false; error: string } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, error: "arguments must be an object" };
  const { verdict, findings, notChecked } = v as Record<string, unknown>;
  if (!isOneOf(REVIEW_VERDICTS, verdict)) return { ok: false, error: `verdict must be one of: ${REVIEW_VERDICTS.join(", ")}` };
  if (!Array.isArray(findings)) return { ok: false, error: "findings must be an array (empty when there are none)" };
  if (findings.length > REVIEW_FINDINGS_MAX) return { ok: false, error: `at most ${REVIEW_FINDINGS_MAX} findings: keep the most severe ones` };
  const out: ReviewFinding[] = [];
  for (const [i, raw] of findings.entries()) {
    const n = i + 1;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: `finding ${n} must be an object` };
    const f = raw as Record<string, unknown>;
    if (!isOneOf(REVIEW_SEVERITIES, f.severity)) return { ok: false, error: `finding ${n}: severity must be one of: ${REVIEW_SEVERITIES.join(", ")}` };
    const path = text(f.path);
    const title = text(f.title);
    const why = text(f.why);
    const evidence = text(f.evidence);
    if (!path) return { ok: false, error: `finding ${n}: path must name the file the defect is in` };
    if (!title) return { ok: false, error: `finding ${n}: title must say the defect in one sentence` };
    if (!why) return { ok: false, error: `finding ${n}: why must say what goes wrong` };
    if (!evidence) return { ok: false, error: `finding ${n}: evidence must name the code facts you checked` };
    const line = typeof f.line === "number" && Number.isInteger(f.line) && f.line > 0 ? f.line : undefined;
    out.push({
      id: n,
      severity: f.severity,
      path,
      ...(line === undefined ? {} : { line }),
      title,
      why,
      evidence,
      confidence: isOneOf(REVIEW_CONFIDENCES, f.confidence) ? f.confidence : "medium",
    });
  }
  const serious = out.some((f) => f.severity !== "minor");
  if (verdict === "approve" && serious) return { ok: false, error: "verdict `approve` cannot carry a blocker or major finding: use `needs_changes`, or lower the severity" };
  if (verdict === "needs_changes" && !serious) return { ok: false, error: "verdict `needs_changes` needs at least one blocker or major finding: use `approve` when only minor findings are left" };
  const rest = text(notChecked);
  return { ok: true, report: { verdict, findings: out, ...(rest ? { notChecked: rest } : {}) } };
}

/**
 * `report_recheck`'s arguments → one resolution per handed-over finding, or the reason the call is
 * refused. `handed` are the ids of the findings the agent answered: each needs exactly one result.
 */
export function validateReviewRecheck(v: unknown, handed: readonly number[]): { ok: true; results: ReviewRecheck[] } | { ok: false; error: string } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, error: "arguments must be an object" };
  const { results } = v as Record<string, unknown>;
  if (!Array.isArray(results)) return { ok: false, error: "results must be an array" };
  const out = new Map<number, ReviewRecheck>();
  for (const raw of results) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "each result must be an object" };
    const r = raw as Record<string, unknown>;
    if (typeof r.finding !== "number" || !handed.includes(r.finding)) return { ok: false, error: `finding must be one of: ${handed.join(", ")}` };
    if (!isOneOf(REVIEW_RESOLUTIONS, r.resolution)) return { ok: false, error: `finding ${r.finding}: resolution must be one of: ${REVIEW_RESOLUTIONS.join(", ")}` };
    const note = text(r.note);
    if (!note) return { ok: false, error: `finding ${r.finding}: note must say what you saw in the code` };
    out.set(r.finding, { finding: r.finding, resolution: r.resolution, note });
  }
  const missing = handed.filter((id) => !out.has(id));
  if (missing.length) return { ok: false, error: `a result is missing for finding ${missing.join(", ")}` };
  return { ok: true, results: handed.map((id) => out.get(id)!) };
}

/** The findings with the recheck's resolutions on them. */
export function applyReviewRecheck(findings: readonly ReviewFinding[], results: readonly ReviewRecheck[]): ReviewFinding[] {
  const by = new Map(results.map((r) => [r.finding, r]));
  return findings.map((f) => {
    const r = by.get(f.id);
    return r ? { ...f, resolution: r.resolution, note: r.note } : f;
  });
}

// One line of the agent's answer: `2. fixed — …`, with the list marks and emphasis a model may put
// around it. `disputed` is the serious findings' word; on a minor one it means it was left.
const ANSWER_LINE = /^[\s>*_`#-]*(\d+)[.):]?[\s*_`]+(?:\[\w+\][\s*_`]*)?(fixed|left|disputed)(?![\p{L}\p{N}])[\s*_`]*[—–:.-]*\s*(.*)$/iu;

/**
 * The minor findings with what the agent said of each in its turn. The last line about a finding
 * counts; one with no line is `unanswered`. An answer already recorded stays.
 */
export function applyMinorAnswers(findings: readonly ReviewFinding[], said: string): ReviewFinding[] {
  const by = new Map<number, Pick<ReviewFinding, "answer" | "answerNote">>();
  for (const line of said.split("\n")) {
    const m = ANSWER_LINE.exec(line);
    if (!m) continue;
    let answerNote = m[3]!.replace(/[\s*]+$/, "").slice(0, REVIEW_TEXT_MAX);
    // The whole line in backticks, as the form is shown: only its closing one is left here.
    if (answerNote.endsWith("`") && answerNote.split("`").length % 2 === 0) answerNote = answerNote.slice(0, -1);
    by.set(Number(m[1]), { answer: m[2]!.toLowerCase() === "fixed" ? "fixed" : "left", ...(answerNote ? { answerNote } : {}) });
  }
  return findings.map((f) => (f.severity !== "minor" || f.answer ? f : { ...f, ...(by.get(f.id) ?? { answer: "unanswered" as const }) }));
}

/** How the minor findings the agent was handed ended, by its own word. */
export function minorAnswerCounts(findings: readonly ReviewFinding[]): Record<ReviewMinorAnswer, number> {
  const by: Record<ReviewMinorAnswer, number> = { fixed: 0, left: 0, unanswered: 0 };
  for (const f of findings) if (f.answer) by[f.answer]++;
  return by;
}

// The operator's reading, so in the interface language, like the names of sessions.
const LEFT_MINOR: Record<Locale, { left: string; unanswered: string; pr: string; done: (where: string) => string }> = {
  uk: {
    left: "Виконавець лишив це зауваження «Ревізора»",
    unanswered: "«Ревізор» назвав це перед ПР, а виконавець не виправив.",
    pr: "ПР",
    done: (at) => `Дефект у \`${at}\` виправлено або закрито з письмовою причиною`,
  },
  en: {
    left: "The agent left this finding of the Reviewer",
    unanswered: "The Reviewer named this before the PR, and the agent did not fix it.",
    pr: "PR",
    done: (at) => `The defect in \`${at}\` is fixed, or closed with a written reason`,
  },
};

/** A minor finding that was not fixed → the «Знахідка» the operator makes of it, with the session's pull requests. */
export function leftMinorReport(f: ReviewFinding, prs: readonly string[], locale: Locale): FindingReport {
  const w = LEFT_MINOR[locale];
  const line = f.title.replace(/\s+/g, " ");
  const cut = line.length > FINDING_TITLE_MAX;
  const why = f.answer === "left" ? `${w.left}${f.answerNote ? `: ${f.answerNote}` : "."}` : w.unanswered;
  return {
    title: cut ? `${line.slice(0, FINDING_TITLE_MAX - 1).replace(/\s+\S*$/, "")}…` : line,
    kind: isDocPath(f.path) ? "docs" : "bug",
    context: [...(cut ? [f.title] : []), f.why, why, ...prs.map((url) => `${w.pr}: ${url}`)].join("\n\n"),
    evidence: [where(f), f.evidence],
    acceptanceCriteria: [w.done(where(f))],
  };
}

// ── a stored value back ──────────────────────────────────────────────────────────
// `session_checks.findings` and the card's `session_report.check` are JSON a client of any version
// may have written, so a value is checked rather than cast.

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function readReviewFindings(raw: unknown): ReviewFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v): ReviewFinding[] => {
    if (!isObj(v) || typeof v.id !== "number" || !isOneOf(REVIEW_SEVERITIES, v.severity) || typeof v.path !== "string" || typeof v.title !== "string") return [];
    return [
      {
        id: v.id,
        severity: v.severity,
        path: v.path,
        ...(typeof v.line === "number" ? { line: v.line } : {}),
        title: v.title,
        why: typeof v.why === "string" ? v.why : "",
        evidence: typeof v.evidence === "string" ? v.evidence : "",
        confidence: isOneOf(REVIEW_CONFIDENCES, v.confidence) ? v.confidence : "medium",
        ...(isOneOf(REVIEW_RESOLUTIONS, v.resolution) ? { resolution: v.resolution } : {}),
        ...(typeof v.note === "string" && v.note ? { note: v.note } : {}),
        ...(isOneOf(REVIEW_MINOR_ANSWERS, v.answer) ? { answer: v.answer } : {}),
        ...(typeof v.answerNote === "string" && v.answerNote ? { answerNote: v.answerNote } : {}),
        ...(typeof v.findingId === "string" && v.findingId ? { findingId: v.findingId } : {}),
      },
    ];
  });
}

/** What a card says of its session's check: the outcome and the counts, never the findings' text. */
export type ReviewCheckSummary = {
  state: "passed" | "unresolved" | "skipped" | "failed";
  at: string;
  trigger: ReviewCheckTrigger;
  verdict?: ReviewVerdict;
  findings: Record<ReviewSeverity, number>;
  /** Serious findings by how they ended. */
  fixed: number;
  disputeAccepted: number;
  unresolved: number;
  unresolvedBlockers: number;
  reason?: ReviewCheckReason;
};

type Counts = Pick<ReviewCheckSummary, "findings" | "fixed" | "disputeAccepted" | "unresolved" | "unresolvedBlockers">;

export function reviewCounts(findings: readonly ReviewFinding[]): Counts {
  const by: Record<ReviewSeverity, number> = { blocker: 0, major: 0, minor: 0 };
  for (const f of findings) by[f.severity]++;
  const open = unresolvedFindings(findings);
  return {
    findings: by,
    fixed: findings.filter((f) => f.resolution === "fixed").length,
    disputeAccepted: findings.filter((f) => f.resolution === "dispute_accepted").length,
    unresolved: open.length,
    unresolvedBlockers: open.filter((f) => f.severity === "blocker").length,
  };
}

/** The card's line for a check that has ended; undefined while it runs and for a cancelled one. */
export function reviewCheckSummary(c: ReviewCheck | undefined): ReviewCheckSummary | undefined {
  if (!c || (c.state !== "passed" && c.state !== "unresolved" && c.state !== "skipped" && c.state !== "failed")) return undefined;
  return {
    state: c.state,
    at: c.endedAt ?? c.startedAt,
    trigger: c.trigger,
    ...(c.verdict ? { verdict: c.verdict } : {}),
    ...reviewCounts(c.findings),
    ...(c.reason ? { reason: c.reason } : {}),
  };
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function readReviewCheckSummary(raw: unknown): ReviewCheckSummary | undefined {
  if (!isObj(raw)) return undefined;
  const { state, at } = raw;
  if ((state !== "passed" && state !== "unresolved" && state !== "skipped" && state !== "failed") || typeof at !== "string" || !at) return undefined;
  const f = isObj(raw.findings) ? raw.findings : {};
  return {
    state,
    at,
    trigger: isReviewCheckTrigger(raw.trigger) ? raw.trigger : "pr",
    ...(isOneOf(REVIEW_VERDICTS, raw.verdict) ? { verdict: raw.verdict } : {}),
    findings: { blocker: count(f.blocker), major: count(f.major), minor: count(f.minor) },
    fixed: count(raw.fixed),
    disputeAccepted: count(raw.disputeAccepted),
    unresolved: count(raw.unresolved),
    unresolvedBlockers: count(raw.unresolvedBlockers),
    ...(isReviewCheckReason(raw.reason) ? { reason: raw.reason } : {}),
  };
}

// ── the branch's diff, by file ───────────────────────────────────────────────────

/** A unified diff cut into its files, keyed by the `diff --git` header line. */
export function diffSections(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  let key: string | undefined;
  let lines: string[] = [];
  const flush = () => {
    if (key !== undefined) out.set(key, lines.join("\n"));
  };
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      key = line;
      lines = [line];
    } else if (key !== undefined) lines.push(line);
  }
  flush();
  return out;
}

/**
 * What the fixes changed, for the recheck: the files of `after` (the branch's diff now) whose diff
 * differs from `before` (the diff the reviewer read), each as it stands now against the base, and
 * the files whose changes were taken back. Empty when nothing moved.
 */
export function changedDiffSections(before: string, after: string): string {
  const was = diffSections(before);
  const now = diffSections(after);
  const parts: string[] = [];
  for (const [key, section] of now) if (was.get(key) !== section) parts.push(section);
  for (const key of was.keys()) if (!now.has(key)) parts.push(`${key}\n(the branch no longer changes this file)`);
  return parts.join("\n");
}

// ── prompt pieces (model-facing, so English) ─────────────────────────────────────

const where = (f: Pick<ReviewFinding, "path" | "line">): string => (f.line === undefined ? f.path : `${f.path}:${f.line}`);

/**
 * Appended after the reviewer's rendered instruction — the default or any override — the way the
 * minion gets MINION_OUTCOME_CONTRACT, so no rewrite can drop how a review reports (decision 17).
 * The findings' text is the operator's reading, so it is asked for in their agent language.
 */
export function reviewVerdictContract(language: AgentLanguage | undefined): string {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  return [
    "How this review reports — this step is Kermanych's own and applies whatever the instruction above says:\n",
    "- Nobody is watching this session and nobody answers questions: decide from the code. You are read-only: ",
    "`read`, `grep`, `glob`. Modify nothing and run nothing.\n",
    `- Report the result only with the \`${REVIEW_REPORT_TOOL}\` tool of the \`kermanych\` MCP server, once, as the last `,
    "action of your turn: a `verdict` and the `findings`. A turn that ends without it counts as no review.\n",
    `- A finding is a defect you opened the code for and confirmed. At most ${REVIEW_FINDINGS_MAX}, the most severe first. `,
    "`severity`: `blocker` — a requirement of the task does not work, or data or security is at risk; `major` — a real ",
    "bug or a cost a user will meet; `minor` — anything else worth fixing. `path` and `line` name the place in this ",
    "worktree, `title` says the defect in one sentence, `why` what goes wrong for the user or the system, `evidence` the ",
    "code facts you checked with `path:line`, `confidence` how sure you are.\n",
    "- No style advice, no praise, nothing you did not verify. `approve` means no blocker and no major finding is left; ",
    "`needs_changes` means at least one is. No findings at all is a valid result.\n",
    "- Blocker and major findings go straight to the agent that did the work: it fixes each one or disputes it with ",
    "evidence, and you are then asked to check exactly those. Minor findings go to it too: it fixes each or leaves it ",
    "with a reason, and nobody checks that again. Raise a minor one only when it is worth a change on this branch.\n",
    "- A problem you notice outside this branch's changes is not a finding of this review: report it with ",
    "`report_finding`.\n",
    `- Write \`title\`, \`why\`, \`evidence\` and \`notChecked\` in ${lang}; code, identifiers, file paths and commands stay as they are.`,
  ].join("");
}

/**
 * The message the agent that did the work gets: the findings, a blocker or major one to fix or to
 * dispute with evidence (decision 4), a minor one to fix or to leave with a reason. `pr`: the pull
 * request follows — once the reviewer has checked the answers to the serious ones, or right after
 * this turn when there are none; a manual review opens none (decision 16).
 */
export function reviewHandoffText(reviewerName: string, findings: readonly ReviewFinding[], opts: { pr: boolean }): string {
  const serious = seriousFindings(findings).length;
  const minor = findings.length - serious;
  const counts = [...(serious ? [`${serious} serious`] : []), ...(minor ? [`${minor} minor`] : [])].join(" and ");
  return [
    `[${reviewerName}]: an independent reviewer audited this branch${opts.pr ? " before its pull request" : ""} and reported ${counts} finding${findings.length === 1 ? "" : "s"}. `,
    serious
      ? `For each ${minor ? "blocker or major " : ""}one, either fix it on this branch or, when the finding is wrong, dispute it with evidence: a \`path:line\`, a test, a command's output. Do not argue without evidence. `
      : "",
    minor
      ? `For each ${serious ? "minor " : ""}one, fix it when it is about what this branch changes. Leave it, with the reason in one line, when it is wrong or when the fix would be bigger than the task itself. `
      : "",
    "Change nothing the list does not name.\n\n",
    findings
      .map((f) => [`${f.id}. [${f.severity}] ${where(f)} — ${f.title}`, `   Why: ${f.why}`, `   Evidence: ${f.evidence}`, `   Confidence: ${f.confidence}`].join("\n"))
      .join("\n"),
    "\n\nRun the project's checks for what you change and commit as usual. ",
    opts.pr ? `Do not push and do not open the pull request: Kermanych does that ${serious ? "once the reviewer has checked your answers" : "after this turn"}. ` : "",
    "End your turn with one line per finding, in exactly this form — Kermanych reads it, so keep the number and the English word whatever language you write in:\n",
    ["`<number>. fixed — <what you changed, path:line>`", ...(serious ? ["`<number>. disputed — <the evidence>`"] : []), ...(minor ? [`\`<number>. left — <the reason>\`${serious ? " (minor only)" : ""}`] : [])].join(" or "),
    ".",
  ].join("");
}

/**
 * The reviewer's second turn (decision 8): the answers of the agent, what its fixes changed, and
 * the ask for one resolution per handed-over finding. No new findings.
 */
export function reviewRecheckPrompt(findings: readonly ReviewFinding[], answer: string, changed: string): string {
  const serious = seriousFindings(findings);
  return [
    "The agent that did the work has answered your blocker and major findings. Check only these findings against the ",
    "worktree as it is now: re-read the code each one names. Do not start a new review and do not add findings.\n\n",
    "## Findings handed over\n",
    serious.map((f) => `${f.id}. [${f.severity}] ${where(f)} — ${f.title}`).join("\n"),
    "\n\n## The agent's answer\n",
    answer.trim() || "(the agent ended its turn without an answer: judge from the code alone)",
    "\n\n## What changed since your review\n",
    changed.trim() ? `Each file below as it differs from the base now.\n\n\`\`\`diff\n${changed}\n\`\`\`` : "Nothing: the branch's changes are the ones you reviewed.",
    `\n\nThen call \`${REVIEW_RECHECK_TOOL}\` once with \`results\`: one entry per finding above — its \`finding\` number, a `,
    "`resolution` and a `note` of a sentence or two with `path:line`. `fixed`: you re-read the code and the defect is gone. ",
    "`not_fixed`: it is still there, or the fix is wrong. `dispute_accepted`: the agent's evidence shows your finding was ",
    "wrong. `dispute_rejected`: the evidence does not hold. Settle a dispute by what the code shows, not by who said it. ",
    "End your turn after the call.",
  ].join("");
}

/**
 * What `open_pull_request` answers an agent that calls it before its branch was checked
 * (docs/specs/2026-12-24-self-opened-pr-review.md): the call counts as «Створити ПР», pressed at the
 * end of this turn. `underWay`: Kermanych is already on its way to the PR turn — a check or the
 * documentation runs. `minion`: the run still owes its verdict.
 */
export function reviewFirstText(opts: { underWay: boolean; minion: boolean }): string {
  return [
    "Not opened yet, and this is not an error: Kermanych has another agent review the branch before its pull request opens. ",
    opts.underWay
      ? "That is under way: finish what Kermanych's last message asks and end your turn. "
      : `Commit your work${opts.minion ? `, report \`ready\` with \`${MINION_OUTCOME_TOOL}\`` : ""} and end your turn now; say that the work is done and that the pull request follows the review. `,
    `Kermanych then sends you a message that asks for the pull request: call \`${PR_TOOL_OPEN}\` again in that turn, not before. `,
    "Never open it another way (`gh`, `glab`, curl). If the operator writes to you first, do what they ask and call the tool again when it is done.",
  ].join("");
}

// What the pull request says of a check that did not review anything.
const NO_REVIEW: Record<ReviewCheckReason, string> = {
  operator_skip: "The automatic review was skipped by the operator for this pull request.",
  operator_message: "The automatic review was cancelled: the operator wrote to the agent while it ran.",
  stopped: "The automatic review was cancelled: the reviewer or the agent was stopped.",
  no_verdict: "The automatic review did not happen: the reviewer ended its turn without a verdict.",
  timeout: "The automatic review did not happen: the reviewer gave no verdict in time.",
  reviewer_error: "The automatic review did not happen: the reviewer could not run.",
  restart: "The automatic review did not happen: Kermanych restarted while it ran.",
  pr_unchecked: "The automatic review did not happen: the pull request was opened before it could run.",
};

function sectionLine(f: ReviewFinding, withNote: boolean): string {
  const note = withNote && f.note ? ` Reviewer: ${f.note}` : "";
  return `- [${f.severity}] \`${where(f)}\` — ${f.title}${note}`;
}

// The minor findings by what the agent said of them: its word, which the headings say.
function minorGroups(findings: readonly ReviewFinding[]): string[] {
  const group = (title: string, answer: ReviewMinorAnswer | undefined): string[] => {
    const list = findings.filter((f) => f.severity === "minor" && f.answer === answer);
    return list.length ? [`**${title}**\n${list.map((f) => sectionLine(f, false) + (f.answerNote ? ` Agent: ${f.answerNote}` : "")).join("\n")}`] : [];
  };
  return [
    ...group("Minor, left by the agent", "left"),
    ...group("Minor, no answer from the agent", "unanswered"),
    ...group("Minor, fixed according to the agent (not checked again)", "fixed"),
    ...group("Minor, not handed to the agent", undefined),
  ];
}

/**
 * The `## Review` section of the pull request (decision 23): what «Ревізор» found and how each
 * finding ended, the serious ones still open first and the minor ones last, by the agent's word.
 * "" for a check that has not ended or was cancelled.
 */
export function reviewSection(c: ReviewCheck): string {
  const head = "## Review\n\n";
  if (c.state === "skipped" || c.state === "failed") {
    const why = NO_REVIEW[c.reason ?? (c.state === "skipped" ? "operator_skip" : "reviewer_error")];
    const serious = seriousFindings(c.findings);
    // The review reported, and its recheck did not happen: the findings are still the reviewer's.
    const unchecked = serious.length ? ` Its findings were not checked again after the agent's answer:\n\n${serious.map((f) => sectionLine(f, false)).join("\n")}` : "";
    return [`${head}${why}${unchecked}`, ...minorGroups(c.findings)].join("\n\n");
  }
  if (c.state !== "passed" && c.state !== "unresolved") return "";
  const serious = seriousFindings(c.findings);
  const open = unresolvedFindings(c.findings);
  const fixed = serious.filter((f) => f.resolution === "fixed");
  const accepted = serious.filter((f) => f.resolution === "dispute_accepted");
  const summary = !serious.length
    ? "Checked by Kermanych's reviewer agent before this pull request: no blocker or major finding."
    : `Checked by Kermanych's reviewer agent before this pull request: ${serious.length} serious finding${serious.length === 1 ? "" : "s"} — ` +
      `${fixed.length} fixed, ${accepted.length} disputed and accepted, ${open.length} not closed.`;
  const groups: string[] = [];
  if (open.length) groups.push(`**Not closed**\n${open.map((f) => sectionLine(f, true)).join("\n")}`);
  if (fixed.length) groups.push(`**Fixed**\n${fixed.map((f) => sectionLine(f, false)).join("\n")}`);
  if (accepted.length) groups.push(`**Disputed by the agent, accepted by the reviewer**\n${accepted.map((f) => sectionLine(f, true)).join("\n")}`);
  return [head + summary, ...groups, ...minorGroups(c.findings)].join("\n\n");
}

/**
 * Kermanych's block for «Створити ПР» (decision 23), appended after the rendered instruction like
 * the size warning, so an overridden PR agent still carries it: the section goes into the body as
 * it is. "" when the check has no section.
 */
export function reviewPrBlock(c: ReviewCheck | undefined): string {
  const section = c ? reviewSection(c) : "";
  if (!section) return "";
  return [
    "The review of this branch — this rule is Kermanych's own and applies whatever the instruction above says: put the ",
    "section below into the pull request body exactly as it is, after the other sections. Do not reword, shorten or drop it.\n\n",
    section,
  ].join("");
}
