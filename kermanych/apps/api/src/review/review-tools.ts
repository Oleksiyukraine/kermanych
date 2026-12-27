// apps/api/src/review/review-tools.ts
// «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md, decision 17): the tools a
// «Ревізор» child reports with, on the session's `kermanych` MCP server
// (browser/browser-mcp.service.ts). They are listed only for a `review` child that is not a
// tester run, beside the findings tools and nothing else: a reviewer reads the code and reports.
// Like the minion's `report_outcome`, the descriptions are the agent's instruction for the call;
// `reviewVerdictContract` in its prompt says the same in prose. What a call means for the check
// — which one it belongs to, whether it is expected now — is the supervisor's (ReviewToolsPort).
import {
  REVIEW_CONFIDENCES,
  REVIEW_FINDINGS_MAX,
  REVIEW_RECHECK_TOOL,
  REVIEW_REPORT_TOOL,
  REVIEW_RESOLUTIONS,
  REVIEW_SEVERITIES,
  REVIEW_TEXT_MAX,
  REVIEW_VERDICTS,
  agentLanguageEnglishName,
  validateReviewReport,
  type AgentLanguage,
  type ReviewReport,
  type Session,
} from "@kermanych/core";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** What the supervisor answers a report: the refusal's reason, or what the reviewer does next. */
export type ReviewToolAnswer = { ok: true; next: string } | { ok: false; error: string };

/** The supervisor's side of the tools: it owns the checks (set by it, as the PR tools' port is). */
export type ReviewToolsPort = {
  /** `report_review` from `sessionId`, already validated. */
  reviewReported(sessionId: string, report: ReviewReport): ReviewToolAnswer;
  /** `report_recheck` from `sessionId`: validated there, against the findings that were handed over. */
  recheckReported(sessionId: string, args: Record<string, unknown>): ReviewToolAnswer;
};

/** A «Ревізор» child: a `review` session that is not a «Тестувальник» run. */
export function isReviewerSession(s: Session | undefined): s is Session & { kind: "review" } {
  return s?.kind === "review" && s.tester !== true;
}

export const REVIEW_TOOL_NAMES: ReadonlySet<string> = new Set([REVIEW_REPORT_TOOL, REVIEW_RECHECK_TOOL]);

/** The reviewer's two tools as `tools/list` hands them out, their prose asked for in `language`. */
export function reviewTools(language: AgentLanguage | undefined) {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  const prose = `In ${lang}; code, identifiers, file paths and commands stay as they are.`;
  return [
    {
      name: REVIEW_REPORT_TOOL,
      description:
        "Report the result of this review: your verdict and the defects you verified in the code. Nobody reads your prose: this call is the only way Kermanych learns the result. " +
        "`approve`: no blocker and no major finding. `needs_changes`: at least one. " +
        "Blocker and major findings go at once to the agent that did the work, which fixes each or disputes it with evidence; you are then asked to check exactly those. Minor findings go to it too, to fix or to leave with a reason, and nobody checks that again. " +
        `Report at most ${REVIEW_FINDINGS_MAX} findings, the most severe first, and only what you opened the code for and confirmed: no style advice, nothing speculative. ` +
        "Call it once, as the last action of your turn, then end the turn. A turn that ends without it counts as no review.",
      inputSchema: {
        type: "object",
        properties: {
          verdict: { type: "string", enum: [...REVIEW_VERDICTS] },
          findings: {
            type: "array",
            maxItems: REVIEW_FINDINGS_MAX,
            description: "The defects, most severe first; an empty array when there are none.",
            items: {
              type: "object",
              properties: {
                severity: {
                  type: "string",
                  enum: [...REVIEW_SEVERITIES],
                  description: "`blocker`: a requirement of the task does not work, or data or security is at risk. `major`: a real bug or a cost a user will meet. `minor`: anything else worth fixing.",
                },
                path: { type: "string", description: "The file the defect is in, relative to the directory you work in." },
                line: { type: "integer", minimum: 1, description: "The line in that file, as it is in the worktree now." },
                title: { type: "string", maxLength: REVIEW_TEXT_MAX, description: `The defect in one sentence. ${prose}` },
                why: { type: "string", maxLength: REVIEW_TEXT_MAX, description: `What goes wrong for the user or the system, concretely. ${prose}` },
                evidence: { type: "string", maxLength: REVIEW_TEXT_MAX, description: `The code facts you checked, each with \`path:line\`. ${prose}` },
                confidence: { type: "string", enum: [...REVIEW_CONFIDENCES] },
              },
              required: ["severity", "path", "title", "why", "evidence", "confidence"],
              additionalProperties: false,
            },
          },
          notChecked: { type: "string", maxLength: REVIEW_TEXT_MAX, description: `What you could not verify and why, in a line. ${prose}` },
        },
        required: ["verdict", "findings"],
        additionalProperties: false,
      },
    },
    {
      name: REVIEW_RECHECK_TOOL,
      description:
        "After the agent that did the work answered your blocker and major findings: say how each one stands now, one result per finding you were asked to check. " +
        "`fixed`: you re-read the code and the defect is gone. `not_fixed`: it is still there, or the fix is wrong. " +
        "`dispute_accepted`: the agent's evidence shows your finding was wrong. `dispute_rejected`: the evidence does not hold. " +
        "Settle a dispute by what the code shows. Call it once, then end your turn.",
      inputSchema: {
        type: "object",
        properties: {
          results: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                finding: { type: "integer", minimum: 1, description: "The finding's number, as listed in the message that asked for this check." },
                resolution: { type: "string", enum: [...REVIEW_RESOLUTIONS] },
                note: { type: "string", maxLength: REVIEW_TEXT_MAX, description: `A sentence or two with \`path:line\`: what you saw in the code now. ${prose}` },
              },
              required: ["finding", "resolution", "note"],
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

/** One `report_review` or `report_recheck` call from `sessionId`. A refusal is a tool error naming what to fix. */
export function callReviewTool(port: ReviewToolsPort, session: Session | undefined, name: string, args: Record<string, unknown>): ToolResult {
  const fail = (text: string): ToolResult => ({ content: [{ type: "text", text: `Not recorded: ${text}.` }], isError: true });
  if (!isReviewerSession(session)) return fail(`${name} is only for a «Ревізор» session, and this session is not one`);
  let answer: ReviewToolAnswer;
  if (name === REVIEW_REPORT_TOOL) {
    const v = validateReviewReport(args);
    if (!v.ok) return fail(v.error);
    answer = port.reviewReported(session.id, v.report);
  } else answer = port.recheckReported(session.id, args);
  return answer.ok ? { content: [{ type: "text", text: `Recorded. ${answer.next}` }] } : fail(answer.error);
}
