// Writes one documentation file's chunks and its index-state row, under the caller's JWT.
//
// `authenticated` has an 8 s statement_timeout, and every inserted row also updates the HNSW
// index, so a file is written in small statements that each get their own 8 s. Old chunks are
// overwritten in place and only the leftover tail is deleted, at the end: a write that fails
// half-way leaves the file searchable.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

// Rows per statement.
export const WRITE_BATCH = 20;

export type FileKey = { projectId: string; folder: string; path: string };

export type ChunkRow = {
  chunk_ix: number;
  heading_path: string;
  start_line: number;
  end_line: number;
  content: string;
  embedding: string;
  embedding_model: string;
};

// `rows` must be numbered 0..n-1 (chunkMarkdown does), so everything from n on is a leftover.
export async function writeFile(
  client: SupabaseClient,
  file: FileKey,
  rows: ChunkRow[],
  fileHash: string,
  userId: string | null,
): Promise<void> {
  const key = { project_id: file.projectId, folder: file.folder, path: file.path };

  // An empty hash matches no file, so a write interrupted anywhere below is retried by the next
  // incremental index, and its rows have a state row to be deleted by if the file goes away.
  check(
    await client
      .from("project_doc_index_state")
      .upsert({ ...key, file_hash: "", chunk_count: 0 }, { onConflict: "project_id,folder,path" }),
  );

  const indexedAt = new Date().toISOString();
  for (let i = 0; i < rows.length; i += WRITE_BATCH) {
    const batch = rows.slice(i, i + WRITE_BATCH).map((r) => ({ ...key, ...r, indexed_at: indexedAt }));
    check(await client.from("project_doc_chunks").upsert(batch, { onConflict: "project_id,folder,path,chunk_ix" }));
  }
  check(await client.from("project_doc_chunks").delete().match(key).gte("chunk_ix", rows.length));

  check(
    await client
      .from("project_doc_index_state")
      .upsert(
        { ...key, file_hash: fileHash, chunk_count: rows.length, indexed_at: indexedAt, indexed_by: userId },
        { onConflict: "project_id,folder,path" },
      ),
  );
}

// A file gone from the checkout.
export async function removeFile(client: SupabaseClient, file: FileKey): Promise<void> {
  const key = { project_id: file.projectId, folder: file.folder, path: file.path };
  check(await client.from("project_doc_chunks").delete().match(key));
  check(await client.from("project_doc_index_state").delete().match(key));
}

function check(res: { error: { message: string } | null }): void {
  if (res.error) throw new Error(res.error.message);
}
