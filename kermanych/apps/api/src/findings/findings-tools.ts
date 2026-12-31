// apps/api/src/findings/findings-tools.ts
// «Знахідки» (docs/specs/2026-10-13-agent-findings.md): the tools a session's agent uses to
// hand the operator a problem it noticed outside its own task, and to read what the project's
// sessions reported. They ride on the session's existing `kermanych` MCP server
// (browser/browser-mcp.service.ts) — a child gets one server — and, unlike the browser tools, need
// no desktop app: they only touch this machine's registry.
//
// The descriptions are the agent's whole instruction. Every runtime reads MCP tool descriptions
// (omp, claude, native TUIs), so no system prompt grows and a native session still has nothing
// of Kermanych in its context beyond its tools.
//
// The fields are written in the operator's agent communication language («Мова спілкування
// агента», resolved like the system-prompt directive: KERMANYCH_LANGUAGE, then the cached
// profile preference). With none chosen they stay English; an ASD-STE100 level is English.
import {
  FINDING_KINDS,
  FINDING_TITLE_MAX,
  agentLanguageEnglishName,
  findingMatches,
  findingRecurred,
  findingSeenBy,
  findingText,
  similarFindings,
  validateFindingReport,
  type AgentFinding,
  type AgentLanguage,
} from "@kermanych/core";
import type { RegistryService } from "../registry/registry.service";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

// How many findings of the project's other sessions `list_findings` names without a `search`,
// newest first («Скринька знахідок», docs/specs/2026-12-08-findings-inbox.md, decision 3).
export const PROJECT_FINDINGS_LISTED = 50;
// How many findings one `read_findings` gives in full (docs/specs/2026-12-30-findings-triage.md, decision 8).
const READ_MAX = 10;
// How many similar findings a refused report names (decision 4).
const SIMILAR_NAMED = 3;

// Before a resolved finding is reported again: an older branch still has the problem the merge fixed.
const RESOLVED_AGAIN =
  "A resolved finding opens again when you name it in `duplicateOf`, so first make sure that the code you read already contains its fix: a branch older than the merge still has the problem.";

/**
 * One finding as an agent reads it: `[status → where] (kind) title`. What closed a resolved one tells
 * its three ends apart: the merged pull requests, «no longer relevant», or a confirmed triage.
 */
export function findingLine(f: AgentFinding): string {
  const t = f.target;
  const where = f.prs
    ? ` → ${f.prs.join(", ")}`
    : f.notNeeded
      ? ", no longer relevant"
      : f.status === "resolved" && !t
        ? ", confirmed after a triage"
        : t?.kind === "jira" ? ` → Jira ${t.key}` : t?.kind === "plane" ? ` → Plane ${t.key}` : t?.kind === "board" ? " → board card" : "";
  const r = findingRecurred(f) ? f.recurrence : undefined;
  const back = r ? `, came back after ${r.prs.length ? r.prs.join(", ") : r.notNeeded ? "it was closed as no longer relevant" : "it was confirmed as fixed"}` : "";
  return `[${f.status}${where}${back}] (${f.kind}) ${f.title}`;
}

// The line plus what an agent needs to point at it: its id, the day it was reported, and how
// many sessions saw it.
function findingRef(f: AgentFinding): string {
  const seen = findingSeenBy(f);
  return `- ${findingLine(f)}  id=${f.id}  reported ${f.createdAt.slice(0, 10)}${seen > 1 ? `  seen by ${seen} sessions` : ""}`;
}

/** The findings tools as `tools/list` hands them out, their fields asked for in `language`. */
export function findingTools(language: AgentLanguage | undefined) {
  const name = language ? agentLanguageEnglishName(language) : "English";
  return [
    {
      name: "report_finding",
      description:
        "Hand the operator a problem you noticed OUTSIDE your current task, so they can file it as a task on the Kermanych board, in Jira or in Plane. " +
        "Report a real problem: a bug, a vulnerability, broken or dead code, documentation that contradicts the code, or significant tech debt. " +
        "Something that is part of your current task is not a finding: fix it instead. " +
        "Do not get side-tracked: record the finding and continue your task. Do not fix it on this branch unless the operator asked. " +
        "Report right away; do not ask the operator whether to report: the finding is itself the proposal, and they can dismiss it. " +
        "This holds while planning or interviewing too, because reporting changes no code. " +
        "If the problem partly overlaps your task, report the part outside it and raise only the overlap. " +
        "Report only what you saw in code or output, with `path:line` references or a reproduction command — no guesses, no style advice. " +
        "Call list_findings first: it lists the findings of every session of this project, and you do not report anything already there, including dismissed findings. The one exception is a resolved finding whose problem is still there. " +
        "If the project already has a finding like yours, the call is refused and names it: call again with the same fields plus `duplicateOf` when it is the same problem (your evidence joins it), or plus `distinct: true` when it is not. " +
        `${RESOLVED_AGAIN} ` +
        `Write every field in ${name}; code, identifiers, file paths and commands stay as they are. ` +
        "Nothing is filed until the operator decides. " +
        "There is no limit on how many findings wait: each problem is its own finding, so do not merge different problems or leave a confirmed one out to keep the number down.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", maxLength: FINDING_TITLE_MAX, description: `One line, at most ${FINDING_TITLE_MAX} characters: the problem, recognisable on a kanban card.` },
          kind: { type: "string", enum: [...FINDING_KINDS], description: "bug, security (a vulnerability), tech-debt (broken, dead or fragile code), or docs (documentation that contradicts the code)." },
          context: { type: "string", description: "What is wrong and why it matters." },
          evidence: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "Where you saw it: `path:line` references and/or commands that reproduce it.",
          },
          acceptanceCriteria: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "What must be true once it is fixed, one checkable statement each.",
          },
          suggestedFix: { type: "string", description: "Optional: a short idea of the fix." },
          duplicateOf: {
            type: "string",
            description: "Only after a refusal named similar findings, or when list_findings shows the same problem: the id of that finding. Your evidence is added to it; no new finding is recorded, and a resolved one opens again.",
          },
          distinct: { type: "boolean", description: "Only after a refusal named similar findings and none of them is the same problem: record yours as a new finding." },
        },
        required: ["title", "kind", "context", "evidence", "acceptanceCriteria"],
        additionalProperties: false,
      },
    },
    {
      name: "list_findings",
      description:
        "The findings of this project, from every session, in every state: open (waiting for the operator), filed (with the board card, Jira key or Plane key it became), " +
        "resolved (with the pull requests that were merged for it, or `no longer relevant` when an agent took it and found nothing left to do, or `confirmed after a triage`) and dismissed. " +
        "`came back after …` marks one that was resolved until another session saw the problem again: the earlier fix did not hold. " +
        `This session's come first, then the other sessions' newest first (the latest ${PROJECT_FINDINGS_LISTED}); \`search\` finds older ones. ` +
        "Call it before report_finding so nobody reports the same problem twice.",
      inputSchema: {
        type: "object",
        properties: {
          search: { type: "string", description: "Optional: words that must all appear in a finding's title, context or evidence, e.g. a file name or an error." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "read_findings",
      description: `Findings of this project in full, by id: context, evidence, acceptance criteria, what other sessions saw, the last triage. Up to ${READ_MAX} at once; list_findings gives the ids.`,
      inputSchema: {
        type: "object",
        properties: { ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: READ_MAX, description: "The ids, as list_findings prints them." } },
        required: ["ids"],
        additionalProperties: false,
      },
    },
  ];
}

export const FINDING_TOOL_NAMES: ReadonlySet<string> = new Set(findingTools(undefined).map((t) => t.name));

const text = (t: string, isError?: true): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/**
 * One findings tool call for `sessionId`. `reported` is told the session that has one more open
 * finding — the caller after a new report, the first reporter when its resolved one came back — so
 * its counter reaches the operator at once. A refusal is a tool error the agent can act on within
 * its turn.
 */
export function callFindingTool(
  registry: RegistryService,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
  reported: (sessionId: string) => void,
): ToolResult {
  const projectId = registry.sessionProjectId(sessionId);
  if (!projectId) return text("This session no longer exists.", true);
  if (name === "list_findings") return listFindings(registry, sessionId, projectId, args);
  if (name === "read_findings") {
    const { ids } = args;
    if (!Array.isArray(ids) || !ids.length || ids.length > READ_MAX || !ids.every((x): x is string => typeof x === "string"))
      return text(`\`ids\` must be an array of 1 to ${READ_MAX} finding ids.`, true);
    const found = registry.findingsOf(projectId, [...new Set(ids)]);
    const missing = ids.filter((id) => !found.some((f) => f.id === id));
    return text([...found.map(findingText), ...(missing.length ? [`This project has no finding ${missing.join(", ")}.`] : [])].join("\n\n"), found.length ? undefined : true);
  }

  const v = validateFindingReport(args);
  if (!v.ok) return text(`Not recorded: ${v.error}.`, true);
  const { duplicateOf, distinct } = args;
  if (duplicateOf !== undefined && (typeof duplicateOf !== "string" || !duplicateOf.trim()))
    return text("Not recorded: `duplicateOf` must be the id of a finding.", true);
  if (distinct !== undefined && typeof distinct !== "boolean") return text("Not recorded: `distinct` must be true or false.", true);

  // The same problem, seen again (decision 4): the evidence joins the finding, and the operator
  // still has one finding to decide on.
  if (typeof duplicateOf === "string") {
    const same = registry.getFinding(duplicateOf.trim());
    if (!same || same.projectId !== projectId) return text(`Not recorded: this project has no finding ${duplicateOf.trim()}.`, true);
    if (same.sessionId === sessionId)
      return text(`Nothing recorded: finding ${same.id} was reported by this session already. Continue your current task.`);
    const back = registry.addFindingSighting(same.id, sessionId, v.report.evidence);
    if (back) reported(same.sessionId);
    const now = registry.getFinding(same.id)!;
    return text(
      `Added your evidence to finding ${now.id} (${findingLine(now)}); ${findingSeenBy(now)} sessions have seen it now. ${back ? "It was resolved and is open again: the operator sees that it came back." : "No new finding was recorded."} Continue your current task.`,
    );
  }

  if (distinct !== true) {
    const like = similarFindings(v.report, registry.listProjectFindings([projectId], "all"), SIMILAR_NAMED);
    if (like.length)
      return text(
        [
          "Not recorded yet: this project already has findings like yours.",
          ...like.map(findingRef),
          "If one of them is the same problem, call report_finding again with the same fields and `duplicateOf` set to its id: your evidence joins it, and the operator decides on one finding. " +
            "If yours is a different problem, call it again with `distinct: true`.",
          ...(like.some((f) => f.status === "resolved") ? [RESOLVED_AGAIN] : []),
        ].join("\n"),
        true,
      );
  }

  const f = registry.addFinding(sessionId, v.report);
  reported(sessionId);
  return text(
    `Recorded finding ${f.id}. The operator sees it in «Знахідки» (on the board and in this session) and decides whether it becomes a task. Continue your current task.`,
  );
}

function listFindings(registry: RegistryService, sessionId: string, projectId: string, args: Record<string, unknown>): ToolResult {
  const query = typeof args.search === "string" ? args.search.trim() : "";
  const all = registry.listProjectFindings([projectId], "all").filter((f) => !query || findingMatches(f, query));
  // Newest first from the registry; this session's own read in the order it reported them.
  const mine = all.filter((f) => f.sessionId === sessionId).reverse();
  const others = all.filter((f) => f.sessionId !== sessionId);
  if (!mine.length && !others.length)
    return text(query ? `No finding of this project matches «${query}».` : "No findings reported in this project yet.");
  const shown = query ? others : others.slice(0, PROJECT_FINDINGS_LISTED);
  const out: string[] = [];
  if (mine.length) out.push("Reported by this session:", ...mine.map(findingRef));
  if (shown.length)
    out.push(
      `Reported by other sessions of this project, newest first${shown.length < others.length ? ` (the latest ${shown.length} of ${others.length}; pass \`search\` to find older ones)` : ""}:`,
      ...shown.map(findingRef),
    );
  return text(out.join("\n"));
}
