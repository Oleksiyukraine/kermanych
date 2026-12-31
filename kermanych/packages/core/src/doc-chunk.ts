// Markdown chunking for the documentation RAG index. Pure and fs-free, so it is unit
// tested without a repo, a database or a network — the same discipline as skillsUsed and
// docsRead.
//
// The split is on HEADINGS, never on a fixed character count: a heading is where a document
// changes subject, so a heading-bounded chunk is a coherent passage to embed and a
// meaningful thing to cite. `headingPath` (e.g. "# Title > ## Setup > ### Prerequisites")
// is the ancestor chain that makes a citation legible, and `startLine`/`endLine` (1-based,
// inclusive) are what let a citation open the file at the right place through
// useProjectDocs.openFile().
//
// A section over the limit is split further: at blank lines, and a paragraph that is itself over
// the limit (a table, a code block, a list) between its lines. No chunk is longer than the limit,
// every piece keeps the section's heading path, and the pieces' line spans do not overlap. Only a
// single line over the limit is cut inside, and its pieces share that line's number.
//
// A heading with no text of its own gives no chunk: it is in the `headingPath` of the sections
// under it, and as a chunk it would match a search and answer nothing.

export type DocChunk = {
  // Sequential index within the file, from 0, in document order. Part of the chunk row's
  // natural key (project_id, folder, path, chunk_ix).
  chunkIx: number;
  // The ancestor heading chain, "# A > ## B > ### C". Empty for content before the first
  // heading.
  headingPath: string;
  // 1-based inclusive line span in the source file.
  startLine: number;
  endLine: number;
  content: string;
};

// Goes into the hash the indexer compares a file by (apps/api, doc-index.service.ts). Raise it with
// every change here that gives other chunks for the same text: files already in the index are then
// chunked again on the next index, though their content did not change.
export const DOC_CHUNKER_VERSION = 2;

// The limit of one chunk's content, in characters. voyage-4-lite accepts far more than this per
// input; the limit keeps a chunk about one thing, so that it can be found by it. Roughly 1000
// tokens of English.
const DEFAULT_MAX_CHARS = 4000;

// ATX heading, up to three leading spaces (CommonMark), 1–6 hashes, at least one space, a
// non-empty title. Setext (=== / ---) headings are intentionally not recognised: they are
// rare in engineering docs and ambiguous with horizontal rules and table separators.
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
// A fenced code block opens/closes on ``` or ~~~ (three or more), possibly indented. A `#`
// inside a fence is a comment or shell prompt, never a heading.
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

type RawSection = { headingPath: string; startLine: number; lines: string[] };

// Split the document into heading-bounded sections. Content before the first heading is its
// own section with an empty heading path.
function sections(text: string): RawSection[] {
  const lines = text.split("\n");
  const out: RawSection[] = [];
  // The heading stack: one entry per open ancestor level, each "### Title" as printed.
  const stack: { level: number; label: string }[] = [];
  let cur: RawSection = { headingPath: "", startLine: 1, lines: [] };
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) inFence = !inFence;
    const m = inFence ? null : HEADING_RE.exec(line);
    if (m) {
      // A heading starts a new section. Close the previous one first.
      out.push(cur);
      const level = m[1]!.length;
      const label = `${m[1]} ${m[2]!.trim()}`;
      // Pop deeper-or-equal levels, then push this one, to form the ancestor chain.
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
      stack.push({ level, label });
      cur = {
        headingPath: stack.map((s) => s.label).join(" > "),
        startLine: i + 1,
        lines: [line],
      };
    } else {
      cur.lines.push(line);
    }
  }
  out.push(cur);
  return out;
}

type Piece = Pick<DocChunk, "startLine" | "endLine" | "content">;

const isBlank = (line: string): boolean => line.trim() === "";

// One section's pieces, none longer than maxChars. Blank lines at the edges of a piece belong to
// no piece, so a citation opens on the passage itself.
function splitSection({ headingPath, startLine, lines }: RawSection, maxChars: number): Piece[] {
  const pieces: Piece[] = [];
  // offsets[i] is where line i starts in the section's text.
  const offsets = [0];
  for (const line of lines) offsets.push(offsets[offsets.length - 1]! + line.length + 1);
  const size = (from: number, to: number) => offsets[to]! - offsets[from]! - 1;

  // The open piece is lines[start, end); start is -1 when there is none.
  let start = -1;
  let end = 0;
  const close = () => {
    // Line 0 of a section with a heading path is the heading; alone it is not a passage.
    if (start >= 0 && !(headingPath !== "" && end === 1)) {
      const content = lines.slice(start, end).join("\n").trimEnd();
      pieces.push({ startLine: startLine + start, endLine: startLine + end - 1, content });
    }
    start = -1;
  };
  const add = (from: number, to: number) => {
    if (start >= 0 && size(start, to) > maxChars) close();
    if (start < 0) start = from;
    end = to;
  };

  for (let i = 0; i < lines.length; ) {
    if (isBlank(lines[i]!)) {
      i++;
      continue;
    }
    let paraEnd = i + 1;
    while (paraEnd < lines.length && !isBlank(lines[paraEnd]!)) paraEnd++;
    if (size(i, paraEnd) <= maxChars) {
      add(i, paraEnd);
    } else {
      for (let k = i; k < paraEnd; k++) {
        if (lines[k]!.length <= maxChars) {
          add(k, k + 1);
          continue;
        }
        close();
        for (const content of cutLine(lines[k]!, maxChars)) {
          pieces.push({ startLine: startLine + k, endLine: startLine + k, content });
        }
      }
    }
    i = paraEnd;
  }
  close();
  return pieces;
}

// Cut one line every maxChars characters, or one earlier where the cut would tear a surrogate pair:
// Postgres refuses half of a pair, and the whole file would fail to index.
function cutLine(line: string, maxChars: number): string[] {
  const out: string[] = [];
  for (let from = 0; from < line.length; ) {
    let to = Math.min(from + maxChars, line.length);
    if (to < line.length && line.codePointAt(to - 1)! > 0xffff) to--;
    const part = line.slice(from, to);
    if (!isBlank(part)) out.push(part);
    from = to;
  }
  return out;
}

// Chunk a markdown/plain-text document. Returns [] for input without text: empty, whitespace, or
// headings alone.
export function chunkMarkdown(text: string, opts: { maxChars?: number } = {}): DocChunk[] {
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const chunks: DocChunk[] = [];
  for (const sec of sections(text)) {
    for (const piece of splitSection(sec, maxChars)) {
      chunks.push({ chunkIx: chunks.length, headingPath: sec.headingPath, ...piece });
    }
  }
  return chunks;
}
