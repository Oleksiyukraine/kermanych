// apps/api/src/findings/triage-tools.ts
// «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md, decisions 3–5): the two tools a triage
// session works with, on its `kermanych` MCP server. `triage_next` hands out the findings the operator
// chose, whole and in batches, and `record_triage` stores a verdict on each. The registry keeps count,
// not the agent, so a compacted or restarted session goes on where it was.
//
// The session's worktree was forked from the base and nothing commits in it, so its HEAD is the base
// the verdicts are about.
import {
  TRIAGE_BATCH,
  TRIAGE_HARMS,
  TRIAGE_NEXT_TOOL,
  TRIAGE_RECORD_TOOL,
  TRIAGE_VERDICTS,
  agentLanguageEnglishName,
  evidenceRef,
  findingText,
  pathIndex,
  triageOverview,
  triageUnchanged,
  validateTriageResult,
  type AgentFinding,
  type AgentLanguage,
  type PathIndex,
  type Session,
} from "@kermanych/core";
import { runGit } from "../git/run-git";
import type { RegistryService } from "../registry/registry.service";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const GIT_TIMEOUT_MS = 10_000;
// One record_triage call: a few batches from parallel subagents at most.
const RESULTS_MAX = 40;

export const TRIAGE_TOOL_NAMES: ReadonlySet<string> = new Set([TRIAGE_NEXT_TOOL, TRIAGE_RECORD_TOOL]);

/** The triage tools as `tools/list` hands them to a triage session. */
export function triageTools(language: AgentLanguage | undefined) {
  const prose = `In ${language ? agentLanguageEnglishName(language) : "English"}; code, identifiers and file paths stay as they are.`;
  return [
    {
      name: TRIAGE_NEXT_TOOL,
      description:
        `The next findings of this triage that have no verdict yet, whole, up to ${TRIAGE_BATCH} at a time: context, evidence, acceptance criteria, what other sessions saw, the last triage. ` +
        "The same ones come again until you record them. A finding whose files did not change since its last triage keeps that verdict and is not handed out. " +
        "Once every finding has a verdict, it answers with the overview: what is still to propose, most harmful first, what the operator must decide, what waits for them. Call it again after the operator decided on your proposals.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: TRIAGE_RECORD_TOOL,
      description:
        "Record what you saw on the base branch for findings of this triage. A new verdict on the same finding replaces the earlier one. Nothing is closed by it: the operator confirms `fixed` and `obsolete`. " +
        "Kermanych checks that every evidence line of `fixed` and `obsolete` exists on the base branch and refuses the result otherwise.",
      inputSchema: {
        type: "object",
        properties: {
          results: {
            type: "array",
            minItems: 1,
            maxItems: RESULTS_MAX,
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "The finding's id." },
                verdict: {
                  type: "string",
                  enum: [...TRIAGE_VERDICTS],
                  description: "present: still in the code. partial: fixed in part. fixed: solved. obsolete: what it is about is gone. unverifiable: the code cannot tell.",
                },
                evidence: {
                  type: "array",
                  items: { type: "string" },
                  description: `Each line opens with \`path:line\` from the repository root, as the code is now, then what it shows. Required for fixed and obsolete. ${prose}`,
                },
                harm: { type: "string", enum: [...TRIAGE_HARMS], description: "Required for present and partial: how much harm the problem does." },
                note: { type: "string", description: `Required for partial (what exactly is left) and unverifiable (why, and what would tell). ${prose}` },
                question: { type: "string", description: `Only when nobody can work on it before the operator decides something: the question, with the options you see. ${prose}` },
                recheck: { type: "string", description: `Required for fixed and obsolete: what a second agent, not told your verdict, concluded, with its \`path:line\`. ${prose}` },
              },
              required: ["id", "verdict"],
              additionalProperties: false,
            },
          },
        },
        required: ["results"],
        additionalProperties: false,
      },
    },
  ];
}

const answer = (text: string, isError?: true): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

// What git says in the worktree, or undefined when it could not answer.
async function git(cwd: string, args: string[]): Promise<string | undefined> {
  const r = await runGit(cwd, args, { timeoutMs: GIT_TIMEOUT_MS });
  return r.ok ? r.stdout : undefined;
}

// `-z`: a path with other than ASCII letters comes as it is, not quoted.
async function gitPaths(cwd: string, args: string[]): Promise<PathIndex | undefined> {
  const out = await git(cwd, args);
  return out === undefined ? undefined : pathIndex(out.split("\0").filter(Boolean));
}

/** One triage tool call for `session`. `changed` is told once a verdict is stored. */
export async function callTriageTool(registry: RegistryService, session: Session, name: string, args: Record<string, unknown>, changed: () => void): Promise<ToolResult> {
  const ids = session.findingsTriage && session.taskId ? registry.triageRun(session.taskId) : undefined;
  if (!ids) return answer(`${name} is only for a «Розбір знахідок» session with its findings on this machine.`, true);
  const sha = session.worktreePath ? (await git(session.worktreePath, ["rev-parse", "HEAD"]))?.trim() : undefined;
  if (!sha) return answer("This session's worktree cannot be read, so there is no base branch to check against.", true);
  return name === TRIAGE_NEXT_TOOL ? next(registry, session, ids, sha, changed) : record(registry, session, ids, sha, args, changed);
}

// The open findings of the selection this session still owes a verdict.
function pendingOf(findings: readonly AgentFinding[], sessionId: string): AgentFinding[] {
  return findings.filter((f) => f.status === "open" && (f.triage?.sessionId !== sessionId || f.triage.rejected));
}

async function next(registry: RegistryService, session: Session, ids: readonly string[], sha: string, changed: () => void): Promise<ToolResult> {
  if (await carryOver(registry, session, pendingOf(registry.findingsOf(session.projectId, ids), session.id), sha)) changed();
  const findings = registry.findingsOf(session.projectId, ids);
  const pending = pendingOf(findings, session.id);
  if (pending.length) {
    const batch = pending.slice(0, TRIAGE_BATCH);
    return answer([`${pending.length} of the ${ids.length} chosen findings still need a verdict; here ${batch.length === 1 ? "is one" : `are ${batch.length}`}.`, ...batch.map(findingText)].join("\n\n"));
  }
  const proposals = new Map<string, "waiting" | "rejected">();
  for (const d of registry.listDelegations(session.id))
    if (d.status === "proposed" || d.status === "rejected") for (const id of d.findingIds) proposals.set(id, d.status === "proposed" ? "waiting" : "rejected");
  return answer(
    triageOverview(
      findings.map((finding) => {
        const proposal = proposals.get(finding.id);
        return proposal ? { finding, proposal } : { finding };
      }),
      ids.length,
    ),
  );
}

// Decision 5: the verdicts of earlier triages that hold on this base move to this session, with the
// date they were made. One `git diff` per earlier base, whatever the number of findings. True when
// any moved.
async function carryOver(registry: RegistryService, session: Session, pending: readonly AgentFinding[], sha: string): Promise<boolean> {
  const bySha = new Map<string, AgentFinding[]>();
  for (const f of pending) if (f.triage && !f.triage.rejected) bySha.set(f.triage.sha, [...(bySha.get(f.triage.sha) ?? []), f]);
  if (!bySha.size) return false;
  const files = await gitPaths(session.worktreePath, ["ls-tree", "-r", "-z", "--name-only", sha]);
  if (!files) return false;
  let moved = false;
  for (const [from, list] of bySha) {
    // `--no-renames`: a renamed file counts as changed under its old name too. A commit this
    // repository no longer has fails the call, and its findings are checked again.
    const changed = await gitPaths(session.worktreePath, ["diff", "--name-only", "--no-renames", "-z", from, sha, "--"]);
    if (!changed) continue;
    for (const f of list)
      if (f.triage && triageUnchanged(f, files, changed)) {
        registry.setFindingTriage(f.id, { ...f.triage, sessionId: session.id, sha });
        moved = true;
      }
  }
  return moved;
}

async function record(registry: RegistryService, session: Session, ids: readonly string[], sha: string, args: Record<string, unknown>, changed: () => void): Promise<ToolResult> {
  const { results } = args;
  if (!Array.isArray(results) || !results.length) return answer("Not recorded: `results` must be a non-empty array.", true);
  if (results.length > RESULTS_MAX) return answer(`Not recorded: at most ${RESULTS_MAX} results fit one call.`, true);
  const chosen = new Map(registry.findingsOf(session.projectId, ids).map((f) => [f.id, f]));
  const refused: string[] = [];
  let recorded = 0;
  for (const [i, raw] of results.entries()) {
    const v = validateTriageResult(raw);
    if (!v.ok) {
      refused.push(`- result ${i + 1}: ${v.error}`);
      continue;
    }
    const { id, ...verdict } = v.value;
    const finding = chosen.get(id);
    const problem = !finding
      ? "this triage has no such finding"
      : finding.status !== "open"
        ? `the finding is already ${finding.status}`
        : verdict.verdict === "fixed" || verdict.verdict === "obsolete"
          ? await missingLine(session.worktreePath, sha, verdict.evidence)
          : undefined;
    if (problem) {
      refused.push(`- ${id}: ${problem}`);
      continue;
    }
    registry.setFindingTriage(id, { ...verdict, at: new Date().toISOString(), sessionId: session.id, sha });
    recorded++;
  }
  if (recorded) changed();
  const left = pendingOf(registry.findingsOf(session.projectId, ids), session.id).length;
  const out = [`Recorded ${recorded} of ${results.length}. ${left ? `${left} findings still need a verdict: call ${TRIAGE_NEXT_TOOL}.` : `Every finding has a verdict: ${TRIAGE_NEXT_TOOL} gives the overview.`}`];
  if (refused.length) out.push("Not recorded:", ...refused);
  return answer(out.join("\n"), recorded ? undefined : true);
}

// The first evidence line that is not on the base, in words the agent can act on.
async function missingLine(cwd: string, sha: string, evidence: readonly string[]): Promise<string | undefined> {
  for (const line of evidence) {
    const ref = evidenceRef(line);
    if (!ref) return `this evidence opens with no \`path:line\`: ${line}`;
    // `cat-file blob`, not `show`: a folder is no proof.
    const body = await git(cwd, ["cat-file", "blob", `${sha}:${ref.path}`]);
    if (body === undefined) return `the base branch has no file ${ref.path}; give the path from the repository root`;
    const lines = body.split("\n").length - (body.endsWith("\n") ? 1 : 0);
    if (ref.line > lines) return `${ref.path} has ${lines} lines on the base branch, there is no line ${ref.line}`;
  }
  return undefined;
}
