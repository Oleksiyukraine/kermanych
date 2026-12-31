// The archive of deleted cards (docs/specs/2026-12-31-task-archive.md). A trigger writes it on every
// delete of a `tasks` row (20261231105000), so nothing here adds to it: this file lists it, brings a
// card back and deletes one for good. Same JWT rule as tasks.ts — RLS and restore_archived_task(),
// not this code, decide who may.
import type { SupabaseClient } from "@supabase/supabase-js";
import { TASK_IMAGE_BUCKET, deleteTask, toTask } from "./tasks";
import type { Task } from "./types";

/** A row of «Архів»: what the list shows, never the snapshot itself. */
export type ArchivedTask = {
  id: string;
  projectId: string;
  title: string;
  /** The card's author; absent when the account was already gone at the delete. */
  createdBy?: string;
  /** The name of whoever deleted it; absent when nobody signed in did, or the account is gone. */
  deletedBy?: string;
  deletedAt: string;
};

export type ArchiveCursor = Pick<ArchivedTask, "id" | "deletedAt">;

type ArchiveRow = {
  task_id: string;
  project_id: string;
  title: string;
  created_by: string | null;
  deleted_at: string;
  deleter: { id: string; github_username: string | null; display_name: string | null } | null;
};

export const ARCHIVE_PAGE_SIZE = 100;

// One page, the last deleted first, older than `before` when given. The title and the author are
// read out of the snapshot by the database: a snapshot carries both report blobs of its card.
export async function listArchivedTasks(
  client: SupabaseClient,
  projectIds: readonly string[],
  opts: { limit?: number; before?: ArchiveCursor } = {},
): Promise<ArchivedTask[]> {
  if (projectIds.length === 0) return [];
  let query = client
    .from("task_archive")
    .select(
      "task_id, project_id, title:snapshot->>title, created_by:snapshot->>created_by, deleted_at, deleter:profiles(id, github_username, display_name)",
    )
    .in("project_id", [...projectIds]);
  const before = opts.before;
  // Quoted: a timestamp carries `:` and `.`, which the logic-tree syntax reserves.
  if (before) query = query.or(`deleted_at.lt."${before.deletedAt}",and(deleted_at.eq."${before.deletedAt}",task_id.lt.${before.id})`);
  const { data, error } = await query
    .order("deleted_at", { ascending: false })
    .order("task_id", { ascending: false })
    .limit(opts.limit ?? ARCHIVE_PAGE_SIZE);
  if (error) throw new Error(error.message);
  return (data as unknown as ArchiveRow[]).map((r) => ({
    id: r.task_id,
    projectId: r.project_id,
    title: r.title,
    deletedAt: r.deleted_at,
    ...(r.created_by ? { createdBy: r.created_by } : {}),
    ...(r.deleter ? { deletedBy: r.deleter.github_username ?? r.deleter.display_name ?? r.deleter.id } : {}),
  }));
}

// `undefined` is «not in the archive any more»: somebody restored it or deleted it for good first.
export async function restoreTask(client: SupabaseClient, id: string): Promise<Task | undefined> {
  const { data, error } = await client.rpc("restore_archived_task", { p_task: id });
  if (error) throw new Error(error.message);
  return data ? toTask(data as Parameters<typeof toTask>[0]) : undefined;
}

/**
 * Deletes an archived card for good, then the images it names: they live as long as the card can
 * still come back. `false` when no row was deleted — it is not in the archive any more, or the
 * caller is neither its author nor the workspace owner.
 *
 * The row goes first, since only its policy knows who may do this. The images named nowhere after
 * that are garbage: failing to remove them does not undo the delete.
 */
export async function deleteArchivedTask(client: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await client
    .from("task_archive")
    .delete()
    .eq("task_id", id)
    .select("image_paths:snapshot->image_paths")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;
  const paths: unknown = data.image_paths;
  if (Array.isArray(paths) && paths.length) {
    const removed = await client.storage.from(TASK_IMAGE_BUCKET).remove(paths);
    if (removed.error) console.warn(`[cloud] images of the deleted card ${id} are left in storage: ${removed.error.message}`);
  }
  return true;
}

// Takes back a card Kermanych filed itself a moment ago and could not launch. Nobody worked on it,
// so it does not stay in the archive either.
export async function discardTask(client: SupabaseClient, id: string): Promise<void> {
  await deleteTask(client, id);
  await deleteArchivedTask(client, id);
}
