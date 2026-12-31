// «Знахідки» (docs/specs/2026-10-13-agent-findings.md): a problem a session's agent noticed
// outside its own task, reported through the `report_finding` MCP tool and kept on this machine
// until the operator files it as a board card, a Jira issue or a Plane work item, or dismisses it.
//
// The agent proposes, the operator files: nothing here writes to the board, Jira or Plane. This
// module owns the shape both sides agree on — the tool's arguments, the stored row, and the one
// description a finding becomes wherever it is filed.

import { renderTicketDescription } from "./management-actions";

export const FINDING_KINDS = ["bug", "security", "tech-debt", "docs"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

// `resolved`: the work the finding was filed or handed over with is merged (`prs` names the pull
// requests), «Посіпака» found nothing left to do (`notNeeded`), or the operator confirmed a triage's
// «already fixed» (docs/specs/2026-12-31-findings-resolve-on-merge.md).
export const FINDING_STATUSES = ["open", "filed", "resolved", "dismissed"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

// The kanban card's title limit the Менеджмент tickets keep too.
export const FINDING_TITLE_MAX = 120;
// Every Jira issue or Plane work item filed from a finding carries this label, plus the finding's kind.
export const FINDING_JIRA_LABEL = "kermanych-finding";

export function isFindingKind(v: unknown): v is FindingKind {
  return typeof v === "string" && (FINDING_KINDS as readonly string[]).includes(v);
}

/** What the agent states — `report_finding`'s arguments after validation. */
export type FindingReport = {
  title: string;
  kind: FindingKind;
  // What is wrong and why it matters.
  context: string;
  // `path:line` references and/or reproduction commands — what was actually seen.
  evidence: string[];
  // What must be true once it is fixed.
  acceptanceCriteria: string[];
  suggestedFix?: string;
};

/** Where a filed finding went. */
export type FindingTarget =
  | { kind: "board"; taskId: string }
  | { kind: "jira"; key: string; url: string }
  | { kind: "plane"; key: string; url: string };

/**
 * An untrusted value (a request body, a stored JSON blob) → the target it names, or undefined.
 * A Jira or Plane target must carry an http(s) URL: the UI opens it as a link.
 */
export function parseFindingTarget(v: unknown): FindingTarget | undefined {
  if (typeof v !== "object" || v === null || !("kind" in v)) return undefined;
  if (v.kind === "board" && "taskId" in v && typeof v.taskId === "string" && v.taskId) return { kind: "board", taskId: v.taskId };
  if ((v.kind === "jira" || v.kind === "plane") && "key" in v && typeof v.key === "string" && v.key && "url" in v && typeof v.url === "string" && /^https?:\/\//.test(v.url))
    return { kind: v.kind, key: v.key, url: v.url };
  return undefined;
}

/**
 * Another session's agent saw the same problem and added its evidence here instead of reporting
 * it again (docs/specs/2026-12-08-findings-inbox.md, decision 4).
 */
export type FindingSighting = { sessionId: string; evidence: string[]; createdAt: string };

/**
 * A resolved finding whose problem another session saw again, so it is open once more
 * (docs/specs/2026-12-31-findings-resolve-on-merge.md, decision 4): when, and what had closed it — the
 * merged pull requests, «Посіпака»'s reason, or neither: a triage the operator confirmed.
 */
export type FindingRecurrence = { at: string; prs: string[]; notNeeded?: string };

/** One commit of the base branch that touched a file the finding's evidence names. */
export type FindingBaseCommit = { sha: string; subject: string; at: string };

/**
 * What Kermanych saw on the base branch right before «Посіпака» took the finding's card
 * (docs/specs/2026-12-08-findings-inbox.md, decision 6): the files the evidence names, and the
 * commits that changed them since the finding was reported. No commits means those files stayed
 * as the agent saw them; it does not prove the problem is still there, nor do commits prove it gone.
 */
export type FindingBaseCheck = { at: string; paths: string[]; commits: FindingBaseCommit[] };

// ── «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md) ─────────────────────────────

/**
 * What a triage saw on the base branch: the problem is still there whole (`present`) or in part
 * (`partial`), it is `fixed`, what it was about is gone (`obsolete`), or the code cannot tell.
 */
export const TRIAGE_VERDICTS = ["present", "partial", "fixed", "obsolete", "unverifiable"] as const;
export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number];

/** How much harm a problem that is still there does, worst first. */
export const TRIAGE_HARMS = ["critical", "high", "medium", "low"] as const;
export type TriageHarm = (typeof TRIAGE_HARMS)[number];

/** The latest triage of a finding. */
export type FindingTriage = {
  /** When an agent last looked at the code: a verdict carried over to a later triage keeps it. */
  at: string;
  /** The triage session that holds the verdict now. */
  sessionId: string;
  /** The base commit the verdict is true of. */
  sha: string;
  verdict: TriageVerdict;
  /** `path:line` on that commit, each with what it shows. */
  evidence: string[];
  /** Only for `present` and `partial`. */
  harm?: TriageHarm;
  /** `partial`: what is left. `unverifiable`: why the code cannot tell. */
  note?: string;
  /** What the operator has to decide before anyone can work on it. */
  question?: string;
  /** `fixed` and `obsolete`: what the second agent found, not knowing the first verdict. */
  recheck?: string;
  /** The operator did not accept `fixed` / `obsolete`; the next triage looks again. */
  rejected?: true;
};

/** A finding the triage found solved, waiting for the operator to confirm it. */
export function triageClosable(f: Pick<AgentFinding, "status" | "triage">): boolean {
  return f.status === "open" && (f.triage?.verdict === "fixed" || f.triage?.verdict === "obsolete") && !f.triage.rejected;
}

/**
 * One stored finding. `target` is present when `status` is `filed`, and when it is `resolved` by its
 * card: with `prs` (the merged pull requests' addresses), or with `notNeeded` («Посіпака»'s reason why
 * nothing was left to do). `resolved` without a target: the operator confirmed a triage's «already
 * fixed» (`triage`). `recurrence` stays from the last time the problem came back (`findingRecurred`).
 */
export type AgentFinding = FindingReport & {
  id: string;
  sessionId: string;
  status: FindingStatus;
  target?: FindingTarget;
  prs?: string[];
  notNeeded?: string;
  recurrence?: FindingRecurrence;
  // Other sightings of the same problem, oldest first; absent when there are none.
  sightings?: FindingSighting[];
  baseCheck?: FindingBaseCheck;
  triage?: FindingTriage;
  createdAt: string;
  updatedAt: string;
};

/** How a session that reported a finding was run: the inbox names autonomous runs. */
export type FindingSessionOrigin = "minion" | "schedule";

/**
 * A finding as the project-wide «Знахідки» list reads it: with the session that reported it,
 * which the operator may never open again (docs/specs/2026-12-08-findings-inbox.md).
 */
export type ProjectFinding = AgentFinding & {
  projectId: string;
  sessionName: string;
  sessionBranch: string;
  sessionOrigin?: FindingSessionOrigin;
};

/** How many sessions saw the problem: the reporter and every session that added a sighting. */
export function findingSeenBy(f: Pick<AgentFinding, "sessionId" | "sightings">): number {
  return new Set([f.sessionId, ...(f.sightings ?? []).map((s) => s.sessionId)]).size;
}

/** The finding came back after it was closed and is not closed again yet: «повторилось». */
export function findingRecurred(f: Pick<AgentFinding, "status" | "recurrence">): boolean {
  return !!f.recurrence && (f.status === "open" || f.status === "filed");
}

/** The finding's evidence followed by what its sightings added, without repeats. */
export function findingEvidence(f: Pick<AgentFinding, "evidence" | "sightings">): string[] {
  return [...new Set([...f.evidence, ...(f.sightings ?? []).flatMap((s) => s.evidence)])];
}

export type FindingValidation = { ok: true; report: FindingReport } | { ok: false; error: string };

function text(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

// Trimmed, non-empty, de-duplicated. `undefined` when the value is not an array of strings at
// all — a wrong type is the agent's mistake to fix, not something to repair silently.
function lines(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return undefined;
  return [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))];
}

/**
 * `report_finding`'s arguments → a report, or the first problem in words the agent can act on.
 * Strict, unlike the fence parsers: the agent gets this answer inside its turn and can retry.
 */
export function validateFindingReport(v: unknown): FindingValidation {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, error: "arguments must be an object" };
  const a = v as Record<string, unknown>;
  const title = text(a.title);
  if (!title) return { ok: false, error: "`title` is required" };
  if (title.includes("\n")) return { ok: false, error: "`title` must be one line" };
  if (title.length > FINDING_TITLE_MAX) return { ok: false, error: `\`title\` must be at most ${FINDING_TITLE_MAX} characters` };
  if (!isFindingKind(a.kind)) return { ok: false, error: `\`kind\` must be one of: ${FINDING_KINDS.join(", ")}` };
  const context = text(a.context);
  if (!context) return { ok: false, error: "`context` is required" };
  const evidence = lines(a.evidence);
  if (!evidence?.length)
    return { ok: false, error: "`evidence` must be a non-empty array of `path:line` references or reproduction commands" };
  const acceptanceCriteria = lines(a.acceptanceCriteria);
  if (!acceptanceCriteria?.length) return { ok: false, error: "`acceptanceCriteria` must be a non-empty array of strings" };
  if (a.suggestedFix !== undefined && a.suggestedFix !== null && typeof a.suggestedFix !== "string")
    return { ok: false, error: "`suggestedFix` must be a string" };
  const suggestedFix = text(a.suggestedFix);
  return {
    ok: true,
    report: { title, kind: a.kind, context, evidence, acceptanceCriteria, ...(suggestedFix ? { suggestedFix } : {}) },
  };
}

/** Where the finding came from, named in the description's last line. */
export type FindingOrigin = { project: string; branch: string; session: string };

/**
 * The card / issue body: the Менеджмент ticket markdown (Context, Acceptance criteria) plus
 * Evidence and Suggested fix, then the origin. English like the fields themselves; the
 * operator edits it in the filing dialog before anything is created.
 */
export function renderFindingDescription(f: FindingReport & Pick<AgentFinding, "sightings">, origin: FindingOrigin): string {
  const out = [renderTicketDescription({ title: f.title, context: f.context, acceptanceCriteria: f.acceptanceCriteria })];
  out.push("", "## Evidence");
  for (const e of findingEvidence(f)) out.push(`- \`${e.replace(/`/g, "'")}\``);
  if (f.suggestedFix) out.push("", "## Suggested fix", f.suggestedFix);
  const more = new Set((f.sightings ?? []).map((s) => s.sessionId)).size;
  out.push("", "---", `Reported by a Kermanych agent: project «${origin.project}», branch \`${origin.branch}\`, session «${origin.session}».`);
  if (more) out.push(`Seen again in ${more} more session${more === 1 ? "" : "s"}.`);
  return out.join("\n");
}

/** The Jira issue type a finding asks for by default; the dialog falls back when the site lacks it. */
export function findingIssueTypeName(kind: FindingKind): "Bug" | "Task" {
  return kind === "bug" || kind === "security" ? "Bug" : "Task";
}

// ── Similar findings (docs/specs/2026-12-08-findings-inbox.md, decision 4) ───────────────────
// A cheap, deterministic match: shared words of the title, and shared files named in the title
// and the evidence. It only ever proposes — the reporting agent decides whether the problem is
// the same — so a false match costs one more call, and a missed one a duplicate the operator
// can dismiss. Tuned on this machine's 489 findings of 2026-12-08: the thresholds catch the
// repeated reports (a flaky spec reported five times in a day, a locale issue eleven times)
// and leave distinct problems in the same file apart.

// Function words of the two languages findings are written in, and the words every failing-test
// report shares. Words shorter than three letters are dropped before this.
const STOP_WORDS = new Set(
  (
    "the and for are not but with from into that this when while its was has have does doesn than then also only after before over under via per out any all one two can cannot " +
    "fails fail failing test tests для при або але без після перед через коли тому також лише його її їх щоб який яка яке які що як"
  ).split(" "),
);
// A word's first letters stand in for its stem: «локаллю» and «локалі», «locale» and «locales» meet.
const STEM = 5;

function titleWords(title: string): Set<string> {
  const out = new Set<string>();
  for (const m of title.toLowerCase().matchAll(/[\p{L}\p{N}_]+/gu)) {
    const w = m[0];
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.add(w.length > STEM ? w.slice(0, STEM) : w);
  }
  return out;
}

// A relative file path with an extension, anywhere in a line: `apps/api/x.ts:12`, `x.spec.ts`.
const FILE_PATH = /(?<![\w@/~.-])(?:[\w@.-]+\/)*[\w@-]+(?:\.[\w-]+)*\.[A-Za-z]\w{0,5}(?=$|[^\w/.])/g;
// Basenames too common to tell two problems apart on their own; their parent folder joins them.
const GENERIC_FILES = new Set(["index.ts", "index.js", "index.vue", "package.json", "readme.md", "claude.md", "agents.md"]);

function fileKeys(lines: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const line of lines)
    for (const m of line.matchAll(FILE_PATH)) {
      const segs = m[0].toLowerCase().split("/");
      const base = segs[segs.length - 1]!;
      if (/^\d/.test(base)) continue;
      // The same file is cited from different roots (`kermanych/apps/…`, `apps/…`): the basename
      // is the key, with the parent folder for a generic one.
      if (GENERIC_FILES.has(base)) {
        if (segs.length > 1) out.add(segs.slice(-2).join("/"));
      } else out.add(base);
    }
  return out;
}

function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
}

type Comparable = Pick<FindingReport, "title" | "evidence">;

/** What two findings are compared by: the stemmed words of the title, and the files named. */
export type FindingKeys = { words: ReadonlySet<string>; files: ReadonlySet<string> };

/**
 * A finding's comparison keys. Computed once per finding when one finding meets many (the
 * inbox matches every open finding against every filed one), instead of once per pair.
 */
export function findingKeys(f: Comparable): FindingKeys {
  return { words: titleWords(f.title), files: fileKeys([f.title, ...f.evidence]) };
}

/**
 * How alike two findings are, 0 when they are not: titles sharing at least 40 % of their words,
 * or at least 25 % when at least half of the files the smaller one names are the same.
 */
export function findingKeysSimilarity(a: FindingKeys, b: FindingKeys): number {
  const common = shared(a.words, b.words);
  const words = common ? common / (a.words.size + b.words.size - common) : 0;
  const smaller = Math.min(a.files.size, b.files.size);
  const files = smaller ? shared(a.files, b.files) / smaller : 0;
  if (words >= 0.4 || (words >= 0.25 && files >= 0.5)) return words + files / 2;
  return 0;
}

/** `findingKeysSimilarity` of two findings compared once. */
export function findingSimilarity(a: Comparable, b: Comparable): number {
  return findingKeysSimilarity(findingKeys(a), findingKeys(b));
}

/** The findings among `candidates` most like `report`, best first, at most `max`. */
export function similarFindings<T extends Comparable>(report: Comparable, candidates: readonly T[], max = 3): T[] {
  return candidates
    .map((c) => ({ c, score: findingSimilarity(report, c) }))
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, max)
    .map((x) => x.c);
}

/**
 * Whether a finding answers `query`: every word of the query (stemmed like titles) appears in its
 * title, context or evidence. An empty query matches everything.
 */
export function findingMatches(f: Pick<FindingReport, "title" | "context" | "evidence">, query: string): boolean {
  const q = titleWords(query);
  if (!q.size) return true;
  const words = titleWords([f.title, f.context, ...f.evidence].join(" "));
  return shared(q, words) === q.size;
}

/**
 * The repository files a finding's evidence names, as `git log -- <paths>` takes them: relative,
 * without the `:line` suffix, never leaving the repository. A line that names none adds nothing.
 */
export function findingEvidencePaths(evidence: readonly string[]): string[] {
  const out = new Set<string>();
  for (const line of evidence)
    for (const m of line.matchAll(FILE_PATH)) {
      const p = m[0].replace(/^\.\//, "");
      if (p.startsWith("/") || p.split("/").includes("..") || /^\d/.test(p)) continue;
      out.add(p);
    }
  return [...out];
}
