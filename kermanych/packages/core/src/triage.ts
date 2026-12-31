// «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): a session checks the open findings
// the operator chose against the base branch and records what it saw. This module owns the card's
// mark, the arguments and texts of its tools, and the rule that says when an earlier verdict still
// holds. Pure: no fs, no git.

import { DELEGATE_TOOL, OPEN_DELEGATIONS_LIMIT } from "./delegation";
import {
  TRIAGE_HARMS,
  TRIAGE_VERDICTS,
  findingEvidence,
  findingEvidencePaths,
  triageClosable,
  type AgentFinding,
  type FindingTriage,
  type TriageHarm,
  type TriageVerdict,
} from "./findings";

/** The card «Розібрати» files: `tasks.kind` marks it, like the worktree setup card. */
export const FINDINGS_TRIAGE_CARD_KIND = "findings-triage";
/** The default skill with the method, resolved by name. */
export const FINDINGS_TRIAGE_SKILL = "findings-triage";
export const TRIAGE_NEXT_TOOL = "triage_next";
export const TRIAGE_RECORD_TOOL = "record_triage";
/** How many findings one `triage_next` hands out in full. */
export const TRIAGE_BATCH = 8;
/** How many findings one delegation of a triage may close (decision 7). */
export const TRIAGE_GROUP_MAX = 5;

export function isFindingsTriageCard(task: { kind?: string } | undefined): boolean {
  return task?.kind === FINDINGS_TRIAGE_CARD_KIND;
}

// Vulnerabilities, then bugs: a triage that stops halfway has done the harmful half.
const KIND_ORDER: Record<AgentFinding["kind"], number> = { security: 0, bug: 1, "tech-debt": 2, docs: 3 };

/** The order a triage works in: by kind, each kind as it was given. */
export function triageOrder<F extends Pick<AgentFinding, "kind">>(list: readonly F[]): F[] {
  return [...list].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

// ── `record_triage` ──────────────────────────────────────────────────────────────────────────

/** One verdict as the agent states it. */
export type TriageResult = { id: string } & Pick<FindingTriage, "verdict" | "evidence" | "harm" | "note" | "question" | "recheck">;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The `path:line` an evidence line opens with; undefined when it opens with none inside the repository. */
export function evidenceRef(line: string): { path: string; line: number } | undefined {
  const m = /^`?([^\s`:]+):(\d+)/.exec(line.trim());
  const path = m?.[1]?.replace(/^\.\//, "");
  if (!m || !path || path.startsWith("/") || path.split("/").includes("..") || Number(m[2]) < 1) return undefined;
  return { path, line: Number(m[2]) };
}

/** One item of `record_triage` → a verdict, or what to fix. Whether the lines exist is the api's to check. */
export function validateTriageResult(v: unknown): { ok: true; value: TriageResult } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (typeof v !== "object" || v === null || Array.isArray(v)) return bad("each result must be an object");
  const a = v as Record<string, unknown>;
  const id = text(a.id);
  if (!id) return bad("`id` is required");
  const verdict = TRIAGE_VERDICTS.find((x) => x === a.verdict);
  if (!verdict) return bad(`\`verdict\` must be one of: ${TRIAGE_VERDICTS.join(", ")}`);
  if (a.evidence !== undefined && !(Array.isArray(a.evidence) && a.evidence.every((e) => typeof e === "string"))) return bad("`evidence` must be an array of strings");
  const evidence = [...new Set(((a.evidence as string[] | undefined) ?? []).map((e) => e.trim()).filter(Boolean))];
  const harm = TRIAGE_HARMS.find((x) => x === a.harm);
  const [note, question, recheck] = [text(a.note), text(a.question), text(a.recheck)];
  if (verdict === "fixed" || verdict === "obsolete") {
    const loose = evidence.find((e) => !evidenceRef(e));
    if (!evidence.length || loose !== undefined)
      return bad(`\`${verdict}\` needs \`evidence\` whose every line opens with a \`path:line\` of the base branch${loose === undefined ? "" : `; this one does not: ${loose}`}`);
    if (!recheck) return bad(`\`${verdict}\` needs \`recheck\`: what a second agent, not told your verdict, concluded`);
    if (question) return bad(`\`question\` does not go with \`${verdict}\`: a problem that is gone needs no decision`);
  }
  if ((verdict === "present" || verdict === "partial") && !harm) return bad(`\`${verdict}\` needs \`harm\`: one of ${TRIAGE_HARMS.join(", ")}`);
  if (verdict === "partial" && !note) return bad("`partial` needs `note`: what exactly is left");
  if (verdict === "unverifiable" && !note) return bad("`unverifiable` needs `note`: why the code cannot tell, and what would");
  return {
    ok: true,
    value: {
      id,
      verdict,
      evidence,
      ...(harm && (verdict === "present" || verdict === "partial") ? { harm } : {}),
      ...(note ? { note } : {}),
      ...(question ? { question } : {}),
      ...(recheck ? { recheck } : {}),
    },
  };
}

// ── When an earlier verdict still holds (decision 5) ─────────────────────────────────────────

/** Repository paths by their file name, so that a path cited from another root is found at once. */
export type PathIndex = ReadonlyMap<string, readonly string[]>;

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function pathIndex(paths: readonly string[]): PathIndex {
  const out = new Map<string, string[]>();
  for (const p of paths) {
    const same = out.get(baseName(p));
    if (same) same.push(p);
    else out.set(baseName(p), [p]);
  }
  return out;
}

// The same file cited from different roots: `kermanych/apps/x.ts` and `apps/x.ts`.
function holds(index: PathIndex, path: string): boolean {
  return (index.get(baseName(path)) ?? []).some((p) => p === path || p.endsWith(`/${path}`) || path.endsWith(`/${p}`));
}

// `path:line` anywhere in a line. Unlike findingEvidencePaths it takes any file name (`Dockerfile`,
// `app/[id]/page.tsx`); a word that is no path is in neither index, so it changes nothing.
const CITED = /([^\s`'"«»,;:(]+(?:\([^\s():]*\)[^\s`'"«»,;:(]*)*):\d+/g;

function citedPaths(evidence: readonly string[]): string[] {
  const cited = evidence.flatMap((line) => [...line.matchAll(CITED)].map((m) => m[1]!.replace(/^\.\//, "")));
  return [...new Set([...findingEvidencePaths(evidence), ...cited])];
}

/**
 * Whether the finding's earlier verdict holds on a later base: the evidence names at least one file
 * of that base, none of the files it names is among the changed ones, nobody saw the problem
 * again since, and the operator did not take the verdict back. `changed`: what differs between the
 * verdict's commit and the base, deleted files included.
 */
export function triageUnchanged(f: Pick<AgentFinding, "evidence" | "sightings" | "triage">, files: PathIndex, changed: PathIndex): boolean {
  const t = f.triage;
  if (!t || t.rejected || f.sightings?.some((s) => s.createdAt > t.at)) return false;
  const paths = citedPaths([...findingEvidence(f), ...t.evidence]);
  return paths.some((p) => holds(files, p)) && !paths.some((p) => holds(changed, p));
}

// ── Texts ────────────────────────────────────────────────────────────────────────────────────

const VERDICT_WORDS: Record<TriageVerdict, string> = {
  present: "still in the code",
  partial: "fixed in part",
  fixed: "fixed",
  obsolete: "obsolete",
  unverifiable: "cannot be told from the code",
};

// What closed a finding, as an agent reads it.
function closedBy(c: { prs?: readonly string[]; notNeeded?: string }): string {
  if (c.prs?.length) return `fixed by the merged ${c.prs.join(", ")}`;
  return c.notNeeded ? `closed as no longer relevant: ${c.notNeeded}` : "confirmed by the operator as fixed, after a triage";
}

/** A finding whole, as an agent reads it. */
export function findingText(f: AgentFinding): string {
  const list = (items: readonly string[]) => items.map((x) => `- ${x}`);
  const out = [`## ${f.title}`, `id=${f.id}  kind=${f.kind}  status=${f.status}  reported ${f.createdAt.slice(0, 10)}`];
  if (f.status === "resolved") out.push(`Resolved: ${closedBy(f)}`);
  if (f.recurrence) out.push(`Came back ${f.recurrence.at.slice(0, 10)}. Before that it was ${closedBy(f.recurrence)}`);
  out.push("", f.context, "", "Evidence:", ...list(f.evidence));
  for (const s of f.sightings ?? []) out.push(`Seen again ${s.createdAt.slice(0, 10)}:`, ...list(s.evidence));
  out.push("Acceptance criteria:", ...list(f.acceptanceCriteria));
  if (f.suggestedFix) out.push(`Suggested fix: ${f.suggestedFix}`);
  const t = f.triage;
  if (t) {
    out.push(`Last triage ${t.at.slice(0, 10)} at ${t.sha.slice(0, 10)}: ${VERDICT_WORDS[t.verdict]}${t.rejected ? "; the operator did NOT accept this verdict" : ""}.${t.note ? ` ${t.note}` : ""}`);
    if (t.evidence.length) out.push(...list(t.evidence));
  }
  return out.join("\n");
}

/** A triaged finding with what became of it in this session's delegations. */
export type TriageOverviewItem = { finding: AgentFinding; proposal?: "waiting" | "rejected" };

const HARM_ORDER: Record<TriageHarm, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** What `triage_next` answers once every finding of the selection has a verdict. */
export function triageOverview(items: readonly TriageOverviewItem[], total: number): string {
  const line = ({ finding: f }: TriageOverviewItem) => {
    const t = f.triage!;
    return `- ${t.harm ? `[${t.harm}] ` : ""}(${f.kind}) ${f.title}  id=${f.id}  ${VERDICT_WORDS[t.verdict]}${t.note ? `: ${t.note}` : ""}`;
  };
  const open = items.filter((i) => i.finding.status === "open" && i.finding.triage);
  const work = open.filter((i) => i.finding.triage!.verdict === "present" || i.finding.triage!.verdict === "partial");
  const asks = open.filter((i) => i.finding.triage!.question && !i.proposal);
  const toPropose = work
    .filter((i) => !i.finding.triage!.question && !i.proposal)
    .sort((a, b) => HARM_ORDER[a.finding.triage!.harm ?? "low"] - HARM_ORDER[b.finding.triage!.harm ?? "low"]);
  const section = (title: string, rows: readonly TriageOverviewItem[], of = line) => (rows.length ? [`${title} (${rows.length}):\n${rows.map(of).join("\n")}`] : []);
  return [
    `Every open finding of this triage has a verdict. ${open.length} of the ${total} chosen are still open.`,
    ...section(`Still to propose with \`${DELEGATE_TOOL}\`, most harmful first`, toPropose),
    ...section("For the operator to decide", asks, (i) => `${line(i)}\n  Question: ${i.finding.triage!.question}`),
    ...section("Already in a proposal that waits for the operator", open.filter((i) => i.proposal === "waiting")),
    ...section("The operator rejected a proposal with these; propose them again only when asked", open.filter((i) => i.proposal === "rejected")),
    ...section("Solved already; the operator confirms them in «Знахідки»", open.filter((i) => triageClosable(i.finding))),
    ...section("Cannot be told from the code", open.filter((i) => i.finding.triage!.verdict === "unverifiable" && !i.finding.triage!.question)),
  ].join("\n\n");
}

/** The opening of a triage session; the resolved `findings-triage` skill follows it. */
export function findingsTriagePrompt(count: number, base: string | undefined): string {
  return [
    `The operator chose ${count} open finding${count === 1 ? "" : "s"} of this project for you to triage («Розбір знахідок»). Your worktree was just forked from ${base ? `the base branch \`${base}\`` : "the base branch"}: what you read here is the code as it is now.`,
    [
      "The operator needs three things from you:",
      `1. Tasks for other agents, made with \`${DELEGATE_TOOL}\`: 1 to ${TRIAGE_GROUP_MAX} related findings each, the most harmful first.`,
      "2. The findings that are solved already, each with its proof on the base branch.",
      "3. The questions only a person can answer.",
    ].join("\n"),
    `Take the findings with \`${TRIAGE_NEXT_TOOL}\` and record a verdict for each with \`${TRIAGE_RECORD_TOOL}\`, until \`${TRIAGE_NEXT_TOOL}\` says that all have one. You change no files, close no finding and start no work: the operator does that with a click. At most ${OPEN_DELEGATIONS_LIMIT} proposals wait at once; the next ones follow the operator's decision.`,
    `The \`${FINDINGS_TRIAGE_SKILL}\` skill describes each step.`,
  ].join("\n\n");
}
