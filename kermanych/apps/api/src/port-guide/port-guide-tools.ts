// apps/api/src/port-guide/port-guide-tools.ts
// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decision 4): the tool a
// feature-port session's agent hands every version of its guide over with. It rides the session's
// `kermanych` MCP server beside `report_finding` and is listed to feature-port sessions only.
// «Лог» renders a successful call as the guide itself with the hand-over section under it.
import { PORT_GUIDE_MAX, PORT_GUIDE_TOOL } from "@kermanych/core";
import { PortGuideRefusal, type PortGuideService } from "./port-guide.service";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export const PORT_GUIDE_TOOL_DEF = {
  name: PORT_GUIDE_TOOL,
  description:
    "Hand over a version of the feature-port guide: the whole Markdown text, every time (after the operator's remarks too, the whole new version, not a diff). " +
    "This is how the guide reaches the operator: never paste the guide as a plain answer. " +
    "Kermanych shows it in the conversation, checks it for names of this workspace (its projects, repositories, domains, people) and has a model review it for anything else that identifies the source; the operator sees what was found and files the guide as a card in another project. " +
    "The answer tells you what the word check found at once; fix those before the operator has to ask.",
  inputSchema: {
    type: "object",
    properties: {
      markdown: { type: "string", maxLength: PORT_GUIDE_MAX, description: "The whole guide in Markdown, its first heading the title." },
    },
    required: ["markdown"],
    additionalProperties: false,
  },
};

export async function callPortGuideTool(service: PortGuideService, sessionId: string, args: Record<string, unknown>): Promise<ToolResult> {
  const markdown = typeof args.markdown === "string" ? args.markdown : "";
  try {
    const g = await service.submit(sessionId, markdown, PORT_GUIDE_MAX);
    const hits = g.hits.length
      ? `The word check found names of this workspace: ${g.hits.map((h) => `«${h.term}» ×${h.count}`).join(", ")}. Remove them and hand over a new version.`
      : "The word check found no names of this workspace.";
    return { content: [{ type: "text", text: `Version ${g.version} handed over («${g.title}»). ${hits} The model review runs now; the operator sees its notes.` }] };
  } catch (err) {
    if (err instanceof PortGuideRefusal) return { content: [{ type: "text", text: err.message }], isError: true };
    throw err;
  }
}
