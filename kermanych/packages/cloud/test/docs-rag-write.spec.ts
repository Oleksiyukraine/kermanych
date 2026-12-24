// How the docs-rag Edge Function writes one file (supabase/functions/docs-rag/write-file.ts),
// against an in-memory stand-in for the two tables: what stays searchable when a statement fails.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { WRITE_BATCH, writeFile, type ChunkRow } from "../../../supabase/functions/docs-rag/write-file";

type Row = Record<string, unknown>;
const KEYS = { project_doc_chunks: ["path", "chunk_ix"], project_doc_index_state: ["path"] } as const;
const TIMEOUT = "canceling statement due to statement timeout";

// One upsert of more than `maxRows` rows times out, and so does the chunk upsert number `failAt`.
function fakeDb(opts: { maxRows?: number; failAt?: number } = {}) {
  const tables: Record<keyof typeof KEYS, Row[]> = { project_doc_chunks: [], project_doc_index_state: [] };
  let chunkUpserts = 0;
  const client = {
    from: (name: keyof typeof KEYS) => ({
      upsert: async (input: Row | Row[]) => {
        const rows = Array.isArray(input) ? input : [input];
        if (name === "project_doc_chunks" && (++chunkUpserts === opts.failAt || rows.length > (opts.maxRows ?? Infinity))) {
          return { error: { message: TIMEOUT } };
        }
        for (const row of rows) {
          const old = tables[name].find((r) => KEYS[name].every((k) => r[k] === row[k]));
          if (old) Object.assign(old, row);
          else tables[name].push({ ...row });
        }
        return { error: null };
      },
      delete: () => ({
        match: (key: Row) => ({
          gte: async (column: string, min: number) => {
            tables[name] = tables[name].filter(
              (r) => !(Object.entries(key).every(([k, v]) => r[k] === v) && (r[column] as number) >= min),
            );
            return { error: null };
          },
        }),
      }),
    }),
  };
  return { tables, client: client as unknown as SupabaseClient };
}

const file = { projectId: "p1", folder: "docs", path: "big.md" };
const rows = (n: number, content: string): ChunkRow[] =>
  Array.from({ length: n }, (_, i) => ({
    chunk_ix: i,
    heading_path: "",
    start_line: i,
    end_line: i,
    content,
    embedding: "[0]",
    embedding_model: "m",
  }));

describe("writeFile", () => {
  it("writes a file of 200+ chunks in statements of at most WRITE_BATCH rows", async () => {
    const db = fakeDb({ maxRows: WRITE_BATCH });
    await writeFile(db.client, file, rows(215, "new"), "h1", "u1");
    expect(db.tables.project_doc_chunks).toHaveLength(215);
    expect(db.tables.project_doc_index_state).toMatchObject([{ file_hash: "h1", chunk_count: 215, indexed_by: "u1" }]);
  });

  it("removes the chunks a shorter version of the file no longer has", async () => {
    const db = fakeDb();
    await writeFile(db.client, file, rows(50, "old"), "h1", null);
    await writeFile(db.client, file, rows(3, "new"), "h2", null);
    expect(db.tables.project_doc_chunks.map((r) => [r.chunk_ix, r.content])).toEqual([[0, "new"], [1, "new"], [2, "new"]]);
    expect(db.tables.project_doc_index_state).toMatchObject([{ file_hash: "h2", chunk_count: 3 }]);
  });

  it("keeps the old chunks when a write fails, and leaves the file to be retried", async () => {
    // Chunk upserts 1–3 are the first version, 4–6 the second: its second one fails.
    const db = fakeDb({ failAt: 5 });
    await writeFile(db.client, file, rows(50, "old"), "h1", null);
    await expect(writeFile(db.client, file, rows(50, "new"), "h2", null)).rejects.toThrow(TIMEOUT);
    expect(db.tables.project_doc_chunks).toHaveLength(50);
    expect(db.tables.project_doc_chunks.filter((r) => r.content === "old")).toHaveLength(50 - WRITE_BATCH);
    expect(db.tables.project_doc_index_state).toMatchObject([{ file_hash: "" }]);
  });
});
