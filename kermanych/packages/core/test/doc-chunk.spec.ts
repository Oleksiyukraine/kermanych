import { expect, test } from "vitest";
import { chunkMarkdown } from "../src/doc-chunk";

test("empty or whitespace-only input yields no chunks", () => {
  expect(chunkMarkdown("")).toEqual([]);
  expect(chunkMarkdown("   \n\n\t\n")).toEqual([]);
});

test("content before the first heading is its own chunk with an empty heading path", () => {
  const chunks = chunkMarkdown("intro line one\nintro line two\n\n# Title\nbody\n");
  expect(chunks[0]).toMatchObject({
    chunkIx: 0,
    headingPath: "",
    startLine: 1,
    content: "intro line one\nintro line two",
  });
  expect(chunks[1]).toMatchObject({ chunkIx: 1, headingPath: "# Title", content: "# Title\nbody" });
});

test("headings build the ancestor chain and siblings pop it back", () => {
  const md = ["# A", "a body", "## B", "b body", "### C", "c body", "## D", "d body"].join("\n");
  const chunks = chunkMarkdown(md);
  expect(chunks.map((c) => c.headingPath)).toEqual([
    "# A",
    "# A > ## B",
    "# A > ## B > ### C",
    // D is a sibling of B: C is popped, B is popped, D pushed under A.
    "# A > ## D",
  ]);
});

test("1-based inclusive line spans track the source", () => {
  const md = ["# A", "line2", "line3", "## B", "line5"].join("\n");
  const chunks = chunkMarkdown(md);
  expect(chunks[0]).toMatchObject({ startLine: 1, endLine: 3, content: "# A\nline2\nline3" });
  expect(chunks[1]).toMatchObject({ startLine: 4, endLine: 5, content: "## B\nline5" });
});

test("a '#' inside a fenced code block is not treated as a heading", () => {
  const md = ["# Real", "before", "```sh", "# not a heading", "echo hi", "```", "after"].join("\n");
  const chunks = chunkMarkdown(md);
  expect(chunks).toHaveLength(1);
  expect(chunks[0]!.headingPath).toBe("# Real");
  expect(chunks[0]!.content).toContain("# not a heading");
});

test("a section larger than maxChars is sub-split at paragraph boundaries, keeping the heading path", () => {
  const para = (n: number) => `paragraph ${n} ${"x".repeat(40)}`;
  const md = ["## Big", para(1), "", para(2), "", para(3)].join("\n");
  const chunks = chunkMarkdown(md, { maxChars: 60 });
  expect(chunks.length).toBeGreaterThan(1);
  // Every sub-chunk carries the same heading path...
  for (const c of chunks) expect(c.headingPath).toBe("## Big");
  // ...chunk_ix is sequential...
  expect(chunks.map((c) => c.chunkIx)).toEqual(chunks.map((_, i) => i));
  // ...each piece holds whole, non-empty paragraph text...
  for (const c of chunks) expect(c.content.trim()).not.toBe("");
  // ...and line spans stay contiguous and ordered, never overlapping.
  for (let i = 1; i < chunks.length; i++) {
    expect(chunks[i]!.startLine).toBeGreaterThan(chunks[i - 1]!.endLine);
  }
});

// What every split must keep: the limit, the heading path, and spans that are exact (the lines of
// the span ARE the content), ordered and apart.
const LIMIT = 4000;
function expectSoundSplit(md: string, headingPath: string) {
  const lines = md.split("\n");
  const chunks = chunkMarkdown(md);
  expect(chunks.map((c) => c.chunkIx)).toEqual(chunks.map((_, i) => i));
  let prevEnd = 0;
  for (const c of chunks) {
    expect(c.content.length).toBeLessThanOrEqual(LIMIT);
    expect(c.headingPath).toBe(headingPath);
    expect(c.content).toBe(lines.slice(c.startLine - 1, c.endLine).join("\n"));
    expect(c.startLine).toBeGreaterThan(prevEnd);
    prevEnd = c.endLine;
  }
  return chunks;
}

test("a paragraph that would pass the limit starts the next chunk instead of ending this one", () => {
  // "## S", a blank line and `a` take 6 + 1000 characters; the blank line before `b` takes 2 more.
  const a = "a".repeat(1000);
  const fits = expectSoundSplit(["## S", "", a, "", "b".repeat(LIMIT - 1008)].join("\n"), "## S");
  expect(fits.map((c) => [c.startLine, c.endLine, c.content.length])).toEqual([[1, 5, LIMIT]]);

  const over = expectSoundSplit(["## S", "", a, "", "b".repeat(LIMIT - 1007)].join("\n"), "## S");
  expect(over.map((c) => [c.startLine, c.endLine])).toEqual([[1, 3], [5, 5]]);
});

test("a large table without blank lines is split between its rows", () => {
  const rows = Array.from({ length: 400 }, (_, i) => `| row ${i} | ${"x".repeat(40)} |`);
  const md = ["## Table", "", "| A | B |", "| --- | --- |", ...rows, "", "after the table"].join("\n");
  expect(md.length).toBeGreaterThan(20_000);
  const chunks = expectSoundSplit(md, "## Table");
  // The heading and the table's head stay with the first rows, and no row is lost.
  expect(chunks[0]!.content.startsWith("## Table\n\n| A | B |\n| --- | --- |\n| row 0 |")).toBe(true);
  expect(chunks.map((c) => c.content).join("\n").match(/^\| row \d+ \|/gm)).toHaveLength(400);
  expect(chunks.at(-1)!.content.endsWith("after the table")).toBe(true);
});

test("a large code block is split between its lines, a '#' comment in it included", () => {
  const code = Array.from({ length: 300 }, (_, i) => (i % 50 === 0 ? `# step ${i}` : `  run --number ${i} --verbose`));
  const chunks = expectSoundSplit(["# Script", "intro", "```sh", ...code, "```"].join("\n"), "# Script");
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.at(-1)!.endLine).toBe(304);
});

test("a single line longer than the limit is cut at the limit, on its own line number", () => {
  const long = "abcdefghij".repeat(950); // 9500 characters
  const chunks = chunkMarkdown(["# T", "before", long, "after"].join("\n"));
  expect(chunks.map((c) => [c.startLine, c.endLine, c.content.length])).toEqual([
    [1, 2, 10],
    [3, 3, LIMIT],
    [3, 3, LIMIT],
    [3, 3, 1500],
    [4, 4, 5],
  ]);
  expect(chunks.slice(1, 4).map((c) => c.content).join("")).toBe(long);
});

test("cutting a long line never tears a surrogate pair: Postgres refuses half of one", () => {
  const long = `x${"😀".repeat(3000)}`;
  const chunks = chunkMarkdown(long);
  expect(chunks.every((c) => c.content.isWellFormed() && c.content.length <= LIMIT)).toBe(true);
  expect(chunks.map((c) => c.content).join("")).toBe(long);
});

test("a heading with only a subheading under it gives no chunk of its own", () => {
  const chunks = chunkMarkdown("# Doc\n\n## Part\n\n### Leaf\ntext\n");
  expect(chunks).toEqual([
    { chunkIx: 0, headingPath: "# Doc > ## Part > ### Leaf", startLine: 5, endLine: 6, content: "### Leaf\ntext" },
  ]);
});

test("a heading with neither text nor subheadings gives no chunk", () => {
  expect(chunkMarkdown("## Lonely\n")).toEqual([]);
  expect(chunkMarkdown("# A\ntext\n## Empty\n\n## B\nmore").map((c) => c.content)).toEqual(["# A\ntext", "## B\nmore"]);
});

test("a heading whose first paragraph fills the limit does not become a chunk of one line", () => {
  const chunks = expectSoundSplit(["## Head", "", "p".repeat(LIMIT)].join("\n"), "## Head");
  expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([[3, 3]]);
});

test("blank lines around a passage are outside its span", () => {
  expect(chunkMarkdown("\n\nintro\n\n\n# T\n\ntext\n\n").map((c) => [c.startLine, c.endLine])).toEqual([[3, 3], [6, 8]]);
});
