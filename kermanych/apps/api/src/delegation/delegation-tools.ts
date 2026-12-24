// apps/api/src/delegation/delegation-tools.ts
// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md, decisions 1, 2 and 7): the author's
// `delegate_task` and the executor's `report_delegation`, on the session's `kermanych` MCP server
// (browser/browser-mcp.service.ts). A session is listed one of them or neither. Like the findings
// tools, the descriptions are the agent's whole instruction; what a call means is
// DelegationService's (DelegationToolsPort).
import {
  DELEGATE_TOOL,
  DELEGATION_DOCUMENTS_LIMIT,
  DELEGATION_REPORT_TOOL,
  DELEGATION_SUMMARY_MAX,
  DELEGATION_TEXT_MAX,
  FINDING_TITLE_MAX,
  OPEN_DELEGATIONS_LIMIT,
  agentLanguageEnglishName,
  type AgentLanguage,
  type Session,
} from "@kermanych/core";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export type DelegationToolDef = { name: string; description: string; inputSchema: object };

/** DelegationService's side of the tools (set by it, as the PR tools' port is). */
export type DelegationToolsPort = {
  /** The tools `session` is listed. */
  tools(session: Session, language: AgentLanguage | undefined): DelegationToolDef[];
  /** One call from `session`; a refusal is a tool error naming what to fix. */
  call(session: Session, name: string, args: Record<string, unknown>): Promise<ToolResult>;
};

export const DELEGATION_TOOL_NAMES: ReadonlySet<string> = new Set([DELEGATE_TOOL, DELEGATION_REPORT_TOOL]);

/** The author's tool; `repositories`: the names it may choose from, the session's own first. */
export function delegateTool(language: AgentLanguage | undefined, repositories: readonly string[]): DelegationToolDef {
  const lang = language ? agentLanguageEnglishName(language) : "English";
  return {
    name: DELEGATE_TOOL,
    description:
      "Propose handing a task to another agent, which works in its own session, on its own branch, usually on a cheaper model. " +
      "Use it when you have worked a task out and someone else can do it from a text: a step of a larger plan, a fix from an audit, the other side of a change in another repository. " +
      "The operator sees the proposal as a card in this conversation, may edit it, chooses the model and launches it, or rejects it: nothing starts by itself. " +
      "Once the pull request is merged, or the work ended some other way, Kermanych sends you the result as a message in this conversation: the pull requests, the executor's summary and where it departed from your text. " +
      "Do not wait or poll for it, do not ask the operator to carry the text or the result, and do not do the task yourself meanwhile. " +
      "The executor sees nothing of this conversation: `task`, with the `documents` it comes with, must stand on its own. " +
      `At most ${OPEN_DELEGATIONS_LIMIT} proposals can wait for the operator at once. Propose tasks that depend on each other one at a time, the next one after the result of the previous one.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: FINDING_TITLE_MAX, description: `One line, at most ${FINDING_TITLE_MAX} characters: what will be done, recognisable on a kanban card. In ${lang}.` },
        task: {
          type: "string",
          maxLength: DELEGATION_TEXT_MAX,
          description: `The whole task in Markdown: the goal, the context the executor needs with \`path:line\` references, what to change and what to leave alone, the decisions already made, and how to check the result. In ${lang}; code, identifiers, file paths and commands stay as they are.`,
        },
        repositories: {
          type: "array",
          items: { type: "string", enum: [...repositories] },
          description: `The repositories the executor works in, by name. Default: this session's own («${repositories[0] ?? ""}»).`,
        },
        findings: {
          type: "array",
          items: { type: "string" },
          description: "The ids of the open findings (list_findings) this task closes. They become its card at the launch, and resolved when it is merged.",
        },
        documents: {
          type: "array",
          items: { type: "string" },
          maxItems: DELEGATION_DOCUMENTS_LIMIT,
          description:
            "Task documents to hand over, as paths from your working directory: a spec, a plan. Kermanych puts them into the executor's branch as they are now, so they merge with its pull request, and shows them to the operator with the proposal. " +
            "Then `task` says which part of them to do and need not repeat them. Prose files only (Markdown and the like).",
        },
        replaces: { type: "string", description: "The id of an earlier proposal of yours that still waits for the operator and that this one replaces." },
      },
      required: ["title", "task"],
      additionalProperties: false,
    },
  };
}

/** The executor's tool; its opening prompt (core delegationContract) says when to call it. */
export function delegationReportTool(language: AgentLanguage | undefined): DelegationToolDef {
  const prose = `In ${language ? agentLanguageEnglishName(language) : "English"}; code, identifiers, file paths and commands stay as they are.`;
  return {
    name: DELEGATION_REPORT_TOOL,
    description:
      "Report on this delegated task to the agent that wrote it. Call it when the work is done, before the pull request, and again if a later change makes the report wrong: the last call counts. " +
      "Kermanych passes it on when the pull request is merged; the author reads nothing else of this session.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", maxLength: DELEGATION_SUMMARY_MAX, description: `What was done, and what the author needs for the tasks that follow: new names, contracts, decisions. ${prose}` },
        deviations: { type: "string", maxLength: DELEGATION_SUMMARY_MAX, description: `Every place where you did something other than the task text says, or left something out, with the reason. Omit when there is none. ${prose}` },
      },
      required: ["summary"],
      additionalProperties: false,
    },
  };
}
