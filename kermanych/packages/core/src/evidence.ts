// «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md): the screenshots an agent took are
// files in its session's folder, named by their content, and the ones it marks as evidence go to
// the pull request through the Git host. What both the api and the UI need of that lives here.

// A shot's name: the first 16 hex digits of its bytes' SHA-256 and the image's extension. The
// same bytes get the same name on the live stream, on every rehydration and in the MCP server.
export const SHOT_NAME_RE = /^[0-9a-f]{16}\.(?:png|jpg|webp|gif)$/;

// The image types a shot may be, by extension; anything else in a tool result is not shown.
export const SHOT_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export function shotMimeType(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1);
  return Object.entries(SHOT_EXTENSIONS).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
}

// How many screenshots one session may mark: a pull request is read, not scrolled.
export const EVIDENCE_LIMIT = 20;

// One marked screenshot: its shot name and the agent's caption («До: …», «Варіант A: …»).
export type EvidenceItem = { shot: string; caption: string; at: string };

// The name of the GitHub artifact, and the heading of the GitLab/Bitbucket comment.
export const EVIDENCE_TITLE = "Screenshots";

// Alt text that cannot close the image early: `]`, `[` and `\` escaped, line breaks flattened.
function alt(caption: string): string {
  return caption.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, " ");
}

/**
 * The Markdown of a pull request's evidence: one `### caption` and its image each, in marking
 * order. `heading` puts `## Screenshots` on top — for a comment, which has no title of its own
 * (a GitHub artifact is named instead).
 */
export function evidenceMarkdown(items: readonly { caption: string; url: string }[], heading: boolean): string {
  const lead = "Screenshots the agent took while working on this change, marked as evidence in Kermanych.";
  const body = items.map((i) => `### ${i.caption.replace(/[\r\n]+/g, " ")}\n\n![${alt(i.caption)}](${i.url})`);
  return [...(heading ? [`## ${EVIDENCE_TITLE}`] : []), lead, ...body].join("\n\n");
}
