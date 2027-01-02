// apps/api/src/docs/docs-tools.ts
// `search_documentation` (docs/specs/2027-01-02-agent-docs-search-tool.md): the cloud documentation
// index for a session's agent, on the session's `kermanych` MCP server
// (browser/browser-mcp.service.ts). Like the findings tools, the description is the agent's whole
// instruction; what a call does is DocSearchService's (DocsToolsPort).
import type { Session } from "@kermanych/core";

export type DocsToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export type DocsToolDef = { name: string; description: string; inputSchema: object };

/** DocSearchService's side of the tool (set by it, as the PR tools' port is). */
export type DocsToolsPort = {
  /** The tool as `session` is listed it: none when it has nothing to search. Asks no cloud. */
  tools(session: Session): DocsToolDef[];
  /** One call from `session`; a refusal is a tool error naming what to do instead. */
  call(session: Session, args: Record<string, unknown>): Promise<DocsToolResult>;
};

// Not `search_project_docs` (docs-harness) nor `search_docs` (Supabase): a session can have all three.
export const SEARCH_DOCS_TOOL = "search_documentation";

export const DOCS_QUERY_MAX = 1000;
export const DOCS_RESULTS_DEFAULT = 6;
export const DOCS_RESULTS_MAX = 12;

/** `repositories`: the projects to choose from, by name; `own`: the session's own, when it is one of them. */
export function searchDocsTool(repositories: readonly string[], own: string | undefined): DocsToolDef {
  return {
    name: SEARCH_DOCS_TOOL,
    description:
      "Search the documentation of this project, or of another project of its workspace: specs, plans, runbooks, design notes. " +
      "It searches the team's shared cloud index of the documentation folders a project publishes, not the whole repository and not its code. " +
      "Use it before you assume how a feature is meant to behave, and to find the right document when you do not know where it is. " +
      "The query goes to a cloud service: ask a question in words, and never put code, secrets or personal data into it. " +
      "The result is excerpts, each with its file and lines; read the file itself for the whole text. " +
      "The lines are those of the indexed version of the default branch, so on a working branch they may have moved.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: DOCS_QUERY_MAX, description: `What you want to know, in words, at most ${DOCS_QUERY_MAX} characters.` },
        repository: {
          type: "string",
          enum: [...repositories],
          description: `The project whose documentation to search, by name. ${own === undefined ? "Name one: this session's own project publishes no documentation." : `Default: this session's own («${own}»).`}`,
        },
        limit: { type: "integer", minimum: 1, maximum: DOCS_RESULTS_MAX, description: `How many excerpts to return. Default ${DOCS_RESULTS_DEFAULT}.` },
      },
      required: ["query"],
      additionalProperties: false,
    },
  };
}
