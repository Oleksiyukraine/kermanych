// The shared task board's data access. This file owns the snake_case <-> camelCase boundary
// for `tasks`: nothing outside @kermanych/cloud ever sees a Postgres column name. Every
// call runs under the caller's JWT, so the RLS policies and tasks_guard() — not this code —
// are the authorization surface; refusals surface as thrown postgrest messages.
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { Task, TaskInsert, TaskPatch, TaskSource, TaskStatus } from "./types";
import { FEATURE_PORT_CARD_KIND, FINDINGS_TRIAGE_CARD_KIND, INVESTIGATION_CARD_KIND, WORKTREE_SETUP_CARD_KIND, isFindingKind, readDocsReport, readSessionReport, type QaChecklist } from "@kermanych/core";

// The board's list shape: every column except the two report blobs. `qa_checklist` and
// `docs_report` are most of a row's bytes (hundreds of kB per workspace) and only an opened
// card shows them, so the list, the reconcile and the Realtime binding leave them out and a
// screen that shows them reads the full row (getTask). `session_report` stays: the minion marks
// on every card read it. Literal strings, so supabase-js can type the selects; Realtime's
// `select` takes the same list as an array.
const TASK_LIST_COLUMNS =
  "id, project_id, title, description, status, assignee_id, created_by, model, effort, prefix, kind, branch, branch_slug, synergy_branch, estimate_minutes, linked_project_ids, source, worktree, hidden, deep_analysis, marketer, auto_run, finding_kind, image_paths, jira_key, linear_key, plane_key, session_report, created_at, updated_at";
const TASK_COLUMNS = `${TASK_LIST_COLUMNS}, qa_checklist, docs_report` as const;
const TASK_LIST_COLUMN_NAMES = TASK_LIST_COLUMNS.split(", ");

type TaskRow = {
  id: string;
  project_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  assignee_id: string | null;
  // `on delete set null`: a task outlives the account that filed it.
  created_by: string | null;
  model: string | null;
  effort: string | null;
  prefix: string | null;
  worktree: boolean;
  hidden: boolean;
  deep_analysis: boolean;
  marketer: boolean;
  auto_run: boolean;
  finding_kind: string | null;
  kind: string | null;
  branch: string | null;
  branch_slug: string | null;
  synergy_branch: string | null;
  estimate_minutes: number | null;
  // `not null default '{}'` (20261202100000); optional for a hand-built row from before it.
  linked_project_ids?: string[] | null;
  // jsonb, nullable (20261205090000); absent on a hand-built row from before it.
  source?: unknown;
  image_paths: string[] | null;
  jira_key: string | null;
  linear_key: string | null;
  plane_key: string | null;
  qa_checklist: unknown;
  docs_report: unknown;
  session_report: unknown;
  created_at: string;
  updated_at: string;
};

// One document of `tasks.source`. Anything else — a value of another shape — reads as «not this
// document», never as a half-known origin.
function readSourceEntry(value: unknown): TaskSource | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { projectId, branch, doc, taskId, sha } = value as Record<string, unknown>;
  if (typeof projectId !== "string" || typeof branch !== "string" || typeof doc !== "string" || !projectId || !branch || !doc) return undefined;
  return { projectId, branch, doc, ...(typeof taskId === "string" && taskId ? { taskId } : {}), ...(typeof sha === "string" && sha ? { sha } : {}) };
}

// `tasks.source` in either of its shapes (docs/specs/2026-12-15-task-from-doc-picker.md, decisions
// 8 and 12): one document as an object — the shape clients before 1.8 write and read — several as
// an array. Read as a list either way; a row from before the column, or with nothing readable,
// reads as «not filed from a document».
function readTaskSource(value: unknown): TaskSource[] | undefined {
  const entries = (Array.isArray(value) ? value : [value]).flatMap((v) => readSourceEntry(v) ?? []);
  return entries.length ? entries : undefined;
}

export function toTask(row: TaskRow): Task {
  const t: Task = {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    worktree: row.worktree,
    hidden: row.hidden,
    deepAnalysis: row.deep_analysis,
    // `not null default false`; `=== true` keeps a row from a pre-migration select an ordinary card.
    marketer: row.marketer === true,
    // `not null default false`; `=== true` keeps a row from a pre-migration select an ordinary card.
    autoRun: row.auto_run === true,
  };
  // Optional keys are omitted rather than set to undefined, so a mapped task deep-equals a
  // hand-written literal in tests and carries no null noise into Vue's reactivity.
  if (row.description !== null) t.description = row.description;
  if (row.assignee_id !== null) t.assigneeId = row.assignee_id;
  if (row.created_by !== null) t.createdBy = row.created_by;
  if (row.model !== null) t.model = row.model;
  if (row.effort !== null) t.effort = row.effort as Task["effort"];
  if (row.prefix !== null) t.prefix = row.prefix;
  if (row.kind !== null) t.kind = row.kind;
  if (row.branch !== null) t.branch = row.branch;
  // `!= null`, not `!== null`: a hand-built row from before the column (test fixtures) omits it.
  if (row.branch_slug != null) t.branchSlug = row.branch_slug;
  if (row.synergy_branch != null) t.synergyBranch = row.synergy_branch;
  // `!= null` for the same reason as branch_slug.
  if (row.estimate_minutes != null) t.estimateMinutes = row.estimate_minutes;
  if (Array.isArray(row.linked_project_ids) && row.linked_project_ids.length) t.linkedProjectIds = row.linked_project_ids;
  const source = readTaskSource(row.source);
  if (source) t.source = source;
  // The column's check constraint names the same four kinds; anything else reads as «not from a
  // finding» rather than a value the UI cannot word.
  if (isFindingKind(row.finding_kind)) t.findingKind = row.finding_kind;
  // Present only on a shadow task minted by a Jira-ticket launch; the native board
  // filters these rows out and the Jira view joins them for its agent chip.
  if (row.jira_key !== null) t.jiraKey = row.jira_key;
  // The Linear twin of jira_key: a shadow task minted by launching a Linear ticket.
  if (row.linear_key !== null) t.linearKey = row.linear_key;
  // The Plane twin: a shadow task minted by launching a Plane work item.
  if (row.plane_key !== null) t.planeKey = row.plane_key;
  // `not null default '{}'`, so this is an array in practice; the Array check keeps an
  // image-less task an ABSENT key (like every other optional field) and tolerates a row
  // that omitted the column entirely.
  if (Array.isArray(row.image_paths) && row.image_paths.length) t.imagePaths = row.image_paths;
  // `not null default '{}'`, so an object in practice. A checklist WITH items is carried; the
  // empty-object default (no «Створити ПР» run yet) and any malformed value both map to an
  // ABSENT key, like every other optional field.
  const qa = row.qa_checklist;
  if (qa && typeof qa === "object" && !Array.isArray(qa) && Array.isArray((qa as QaChecklist).items) && (qa as QaChecklist).items.length)
    t.qaChecklist = qa as QaChecklist;
  // `not null default '{}'` too. The empty default (no turn reported yet) and an unusable value
  // both map to an ABSENT key; core's readers keep only the well-formed rows of a stored value.
  const docsReport = readDocsReport(row.docs_report);
  if (docsReport) t.docsReport = docsReport;
  const sessionReport = readSessionReport(row.session_report);
  if (sessionReport) t.sessionReport = sessionReport;
  return t;
}

// Only the keys actually present in the patch are sent, so a partial edit never nulls a
// column the user did not touch. An empty text value means "clear it" -> NULL; an explicit
// `assigneeId: null` is the "unassign" signal and must survive as a real null.
export function toTaskRow(patch: TaskPatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (patch.projectId !== undefined) row.project_id = patch.projectId;
  if (patch.title !== undefined) row.title = patch.title.trim();
  if (patch.description !== undefined) row.description = patch.description.trim() || null;
  if (patch.assigneeId !== undefined) row.assignee_id = patch.assigneeId;
  if (patch.model !== undefined) row.model = patch.model.trim() || null;
  if (patch.effort !== undefined) row.effort = patch.effort.trim() || null;
  if (patch.prefix !== undefined) row.prefix = patch.prefix.trim() || null;
  // A boolean, so no trim/blank-to-null step: `false` is a value, not an empty field.
  if (patch.worktree !== undefined) row.worktree = patch.worktree;
  if (patch.hidden !== undefined) row.hidden = patch.hidden;
  if (patch.deepAnalysis !== undefined) row.deep_analysis = patch.deepAnalysis;
  if (patch.marketer !== undefined) row.marketer = patch.marketer;
  if (patch.autoRun !== undefined) row.auto_run = patch.autoRun;
  if (patch.kind !== undefined) row.kind = patch.kind.trim() || null;
  if (patch.branch !== undefined) row.branch = patch.branch.trim() || null;
  if (patch.branchSlug !== undefined) row.branch_slug = patch.branchSlug.trim() || null;
  // A number, so no trim step: `null` is the explicit «не оцінено».
  if (patch.estimateMinutes !== undefined) row.estimate_minutes = patch.estimateMinutes;
  // Sent verbatim like image_paths: `[]` is «no other repositories», never a clear-to-null.
  if (patch.linkedProjectIds !== undefined) row.linked_project_ids = patch.linkedProjectIds;
  if (patch.jiraKey !== undefined) row.jira_key = patch.jiraKey.trim() || null;
  if (patch.linearKey !== undefined) row.linear_key = patch.linearKey.trim() || null;
  if (patch.planeKey !== undefined) row.plane_key = patch.planeKey.trim() || null;
  // Arrays are sent verbatim: an empty array is the "no images" value, not a clear-to-null,
  // because the column is `not null`.
  if (patch.imagePaths !== undefined) row.image_paths = patch.imagePaths;
  // jsonb, sent verbatim: generation replaces the whole object, a human tick replaces it with
  // one item flipped. `not null`, so there is no clear-to-null path — an absent key is «leave it».
  if (patch.qaChecklist !== undefined) row.qa_checklist = patch.qaChecklist;
  // The api's report writer sends the merged value whole (core mergeTaskReports), like the QA
  // generation does; nothing clears a report.
  if (patch.docsReport !== undefined) row.docs_report = patch.docsReport;
  if (patch.sessionReport !== undefined) row.session_report = patch.sessionReport;
  return row;
}

// How many cards one read of the board brings: the newest first, «Завантажити ще» asks for the
// next as many (docs/specs/2026-12-02-board-window-and-slip-task-context.md, decision 3).
export const TASK_PAGE_SIZE = 100;

// Where the previous page ended: the oldest card it held. `id` breaks a `created_at` tie, so a
// page boundary never skips or repeats a card.
export type TaskCursor = { createdAt: string; id: string };

// `total` counts every card of the project set, whatever the page holds.
export type TaskPage = { tasks: Task[]; total: number };

// One page of the board: LIGHT rows (TASK_LIST_COLUMNS, so no `qaChecklist` / `docsReport` —
// read those with getTask), newest first, older than `before` when given. Supabase answers at
// most 1000 rows to any read, so the board never asks for the whole table.
export async function listTaskPage(
  client: SupabaseClient,
  projectIds: string[],
  opts: { limit?: number; before?: TaskCursor } = {},
): Promise<TaskPage> {
  // `in.()` with an empty list is not valid postgrest syntax, and there is nothing to ask
  // for anyway: a scope of no project holds no tasks.
  if (projectIds.length === 0) return { tasks: [], total: 0 };
  let query = client
    .from("tasks")
    .select(TASK_LIST_COLUMNS, { count: "exact" })
    .in("project_id", projectIds);
  const before = opts.before;
  // Quoted: a timestamp carries `:` and `.`, which the logic-tree syntax reserves.
  if (before) query = query.or(`created_at.lt."${before.createdAt}",and(created_at.eq."${before.createdAt}",id.lt.${before.id})`);
  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(opts.limit ?? TASK_PAGE_SIZE);
  if (error) throw new Error(error.message);
  const tasks = (data as TaskRow[]).map(toTask);
  return { tasks, total: count ?? tasks.length };
}

export type TaskVersion = { id: string; updatedAt: string };

// The reconcile's question about the cards a board holds: which still exist and when each last
// changed. ~60 bytes a row instead of a whole row, and `updated_at` is server-owned
// (tasks_guard sets now() on every update), so a changed card always shows a changed value
// whatever its writer's clock says. An id this caller can no longer see is simply absent.
export async function listTaskVersions(client: SupabaseClient, ids: readonly string[]): Promise<TaskVersion[]> {
  const out: TaskVersion[] = [];
  for (let i = 0; i < ids.length; i += BY_ID_CHUNK) {
    const { data, error } = await client.from("tasks").select("id, updated_at").in("id", ids.slice(i, i + BY_ID_CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data as { id: string; updated_at: string }[]).map((r) => ({ id: r.id, updatedAt: r.updated_at })));
  }
  return out;
}

// …and the cards created after the newest one it holds, which Realtime may have missed while
// the channel was down.
export async function listTaskVersionsSince(client: SupabaseClient, projectIds: string[], after: string): Promise<TaskVersion[]> {
  if (projectIds.length === 0) return [];
  const { data, error } = await client
    .from("tasks")
    .select("id, updated_at")
    .in("project_id", projectIds)
    .gt("created_at", after);
  if (error) throw new Error(error.message);
  return (data as { id: string; updated_at: string }[]).map((r) => ({ id: r.id, updatedAt: r.updated_at }));
}

// Ids ride the query string (`id=in.(…)`), 37 characters each; this keeps a request well
// under the gateway's URL limit when a long sleep left many cards to catch up on.
const BY_ID_CHUNK = 100;

// LIGHT rows by id, for the reconcile's changed and new cards. Order is not kept: the store
// sorts. An id this caller can no longer see is simply absent.
export async function listTasksByIds(client: SupabaseClient, ids: readonly string[]): Promise<Task[]> {
  const out: Task[] = [];
  for (let i = 0; i < ids.length; i += BY_ID_CHUNK) {
    const { data, error } = await client
      .from("tasks")
      .select(TASK_LIST_COLUMNS)
      .in("id", ids.slice(i, i + BY_ID_CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data as TaskRow[]).map(toTask));
  }
  return out;
}

/** A card that names a document: what «вже в картці» needs of it, and nothing more. */
export type DocReference = {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  /** Paths under `docs/` its description names; in which repository is not known. */
  mentions: string[];
  /** The documents it was filed from. */
  sources: Pick<TaskSource, "projectId" | "doc">[];
};

type DocReferenceRow = Pick<TaskRow, "id" | "project_id" | "title" | "status"> & {
  task_assets: { origin: "mention" | "source"; project_id: string | null; path: string }[];
};

// The newest cards are enough: a document handed over long ago has long been worked on.
const DOC_REFERENCE_LIMIT = 1000;

// The cards of these projects that took a document (docs/specs/2026-12-15-task-from-doc-picker.md,
// decision 9): filed from one, or naming a path under `docs/` in their description, as the cards
// written by hand do. The database keeps both in `task_assets`
// (docs/specs/2026-12-23-task-assets.md), so no description is read; newest first.
export async function listDocReferences(client: SupabaseClient, projectIds: readonly string[]): Promise<DocReference[]> {
  if (projectIds.length === 0) return [];
  const { data, error } = await client
    .from("tasks")
    .select("id, project_id, title, status, task_assets!inner(origin, project_id, path)")
    .in("project_id", [...projectIds])
    .eq("task_assets.type", "doc")
    .order("created_at", { ascending: false })
    .limit(DOC_REFERENCE_LIMIT);
  if (error) throw new Error(error.message);
  return (data as DocReferenceRow[]).map((r) => ({
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    status: r.status,
    mentions: r.task_assets.flatMap((a) => (a.origin === "mention" ? a.path : [])),
    sources: r.task_assets.flatMap((a) => (a.origin === "source" && a.project_id ? { projectId: a.project_id, doc: a.path } : [])),
  }));
}

// `undefined` means "no row this caller may see" — either the id does not exist or the
// tasks SELECT policy filtered it out. Both are the same thing to a client.
export async function getTask(client: SupabaseClient, id: string): Promise<Task | undefined> {
  const { data, error } = await client.from("tasks").select(TASK_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toTask(data as TaskRow) : undefined;
}

// The project's newest card of `kind` still open — any status but `merged` and `stopped`
// (docs/specs/2026-12-03-project-worktree-setup.md, «Settled»: the setup card blocks a second
// one until it merges or is closed). `undefined` when there is none.
export async function findOpenTaskOfKind(client: SupabaseClient, projectId: string, kind: string): Promise<Task | undefined> {
  const { data, error } = await client
    .from("tasks")
    .select(TASK_LIST_COLUMNS)
    .eq("project_id", projectId)
    .eq("kind", kind)
    .not("status", "in", "(merged,stopped)")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toTask(data as TaskRow) : undefined;
}

export async function createTask(
  client: SupabaseClient,
  input: TaskInsert & { createdBy: string },
): Promise<Task> {
  const title = input.title.trim();
  if (!title) throw new Error("task title is required");
  // `created_by` must equal auth.uid() or the tasks INSERT policy refuses the row. The
  // caller passes the signed-in user's id instead of this file reading a session, because
  // apps/api builds a per-request client with `persistSession: false` and has no session.
  // `status` is deliberately absent: the column defaults to 'backlog'.
  const row: Record<string, unknown> = {
    ...(input.id ? { id: input.id } : {}),
    project_id: input.projectId,
    created_by: input.createdBy,
    title,
    ...toTaskRow({
      description: input.description,
      assigneeId: input.assigneeId,
      model: input.model,
      effort: input.effort,
      prefix: input.prefix,
      kind: input.kind,
      branch: input.branch,
      branchSlug: input.branchSlug,
      estimateMinutes: input.estimateMinutes,
      linkedProjectIds: input.linkedProjectIds,
      worktree: input.worktree,
      hidden: input.hidden,
      deepAnalysis: input.deepAnalysis,
      marketer: input.marketer,
      autoRun: input.autoRun,
      imagePaths: input.imagePaths,
      jiraKey: input.jiraKey,
      linearKey: input.linearKey,
      planeKey: input.planeKey,
    }),
    // Insert-only, so not part of toTaskRow: tasks_guard() keeps it frozen on every update.
    ...(input.findingKind ? { finding_kind: input.findingKind } : {}),
    // Insert-only too: «Задача →» names the prototype's branch once (no patch carries it).
    ...(input.synergyBranch ? { synergy_branch: input.synergyBranch } : {}),
    // Insert-only as well: where the card came from is frozen by tasks_guard(). One document stays
    // an object, so a teammate's older client still shows its «Джерело» and tells its agent where
    // the branch is (docs/specs/2026-12-15-task-from-doc-picker.md, decision 12).
    ...(input.source?.length ? { source: input.source.length === 1 ? input.source[0] : input.source } : {}),
  };
  const { data, error } = await client.from("tasks").insert(row).select(TASK_COLUMNS).single();
  if (error) throw new Error(error.message);
  return toTask(data as TaskRow);
}

export async function patchTask(client: SupabaseClient, id: string, patch: TaskPatch): Promise<Task> {
  const { data, error } = await client
    .from("tasks")
    .update(toTaskRow(patch))
    .eq("id", id)
    .select(TASK_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toTask(data as TaskRow);
}

/**
 * What a conditional save came back with: the row as written, or — nothing was written, the card
 * had changed since — the row as it is now (`undefined`: deleted, or no longer visible).
 */
export type TaskSave = { saved: true; task: Task } | { saved: false; current: Task | undefined };

/**
 * `patchTask` only while the card is still the version the caller read (`updatedAt`, the row's
 * `updated_at`, sent back exactly as it came: it carries microseconds a Date would drop). The
 * check is the UPDATE's own WHERE, so a write that lands in between makes this one match no row
 * (docs/specs/2026-12-31-concurrent-card-edits.md, decision 1).
 */
export async function patchTaskAt(client: SupabaseClient, id: string, patch: TaskPatch, updatedAt: string): Promise<TaskSave> {
  const { data, error } = await client
    .from("tasks")
    .update(toTaskRow(patch))
    .eq("id", id)
    .eq("updated_at", updatedAt)
    .select(TASK_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return { saved: true, task: toTask(data as TaskRow) };
  return { saved: false, current: await getTask(client, id) };
}

// ── QA checklist, item by item (docs/specs/2026-11-04-qa-tester-agent.md, decision 3) ─────────
// A person's tick and the tester's verdict land on the same column concurrently; these go through
// SQL functions that change it inside one UPDATE (20261104090000), never a whole-column rewrite
// from a possibly stale copy. Same JWT, same RLS and tasks_guard() as patchTask.

/**
 * Merge `patch` into the items named by `itemIds` and drop the `drop` keys from them. Returns the
 * checklist as written; throws when the card is not visible or holds none of the items.
 */
export async function patchQaItems(
  client: SupabaseClient,
  taskId: string,
  itemIds: readonly string[],
  patch: Record<string, unknown>,
  drop: readonly string[] = [],
): Promise<QaChecklist> {
  const { data, error } = await client.rpc("qa_checklist_patch_items", {
    p_task: taskId,
    p_items: [...itemIds],
    p_patch: patch,
    p_drop: [...drop],
  });
  if (error) throw new Error(error.message);
  return data as QaChecklist;
}

/** Write `checklist` only onto a card that has none. True when it wrote. */
export async function setQaChecklistIfEmpty(client: SupabaseClient, taskId: string, checklist: QaChecklist): Promise<boolean> {
  const { data, error } = await client.rpc("qa_checklist_set_if_empty", { p_task: taskId, p_checklist: checklist });
  if (error) throw new Error(error.message);
  return data === true;
}

// ── Images ──────────────────────────────────────────────────────────────────
// Task images live in a PRIVATE Storage bucket; the task row carries only these paths.
// Both helpers run under the caller's JWT, so the storage RLS in 20260830160000 — project
// membership on the `{project_id}/…` prefix — is the authorization surface, exactly as for
// the table.
export const TASK_IMAGE_BUCKET = "task-images";

// Slug a filename down to what a storage key tolerates, so the extension survives (the
// signed URL and the browser both read it) while spaces and other characters cannot break
// the path the RLS policy parses. Shared with the feedback bucket (feedback.ts).
export function safeName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
  return cleaned.replace(/^[.-]+/, "") || "image";
}

// Upload files under `{projectId}/{uuid}-{name}` and return the stored paths in order. One
// failed upload aborts the batch and removes whatever already landed, so a caller never
// records a path with no object behind it (createTask writes these into the row next).
export async function uploadTaskImages(
  client: SupabaseClient,
  projectId: string,
  files: File[],
): Promise<string[]> {
  const paths: string[] = [];
  try {
    for (const file of files) {
      const path = `${projectId}/${crypto.randomUUID()}-${safeName(file.name)}`;
      const { error } = await client.storage
        .from(TASK_IMAGE_BUCKET)
        .upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
      if (error) throw new Error(error.message);
      paths.push(path);
    }
    return paths;
  } catch (e) {
    if (paths.length) await client.storage.from(TASK_IMAGE_BUCKET).remove(paths).catch(() => {});
    throw e;
  }
}

// Mint short-lived signed URLs for private objects, one per path in order. The bucket is
// private, so this is the only way the board can render an image the row merely names.
export async function signedTaskImageUrls(
  client: SupabaseClient,
  paths: string[],
  expiresIn = 3600,
): Promise<string[]> {
  if (!paths.length) return [];
  const { data, error } = await client.storage
    .from(TASK_IMAGE_BUCKET)
    .createSignedUrls(paths, expiresIn);
  if (error) throw new Error(error.message);
  // A per-path sign can fail (signedUrl: null); drop those rather than render a broken img.
  return (data ?? []).map((d) => d.signedUrl).filter((u): u is string => u !== null);
}

// The launch claim (docs/specs/2026-10-23-minion-auto-run.md, decision 7): one UPDATE that takes
// the card AND moves it to `queued`, guarded by the status the launcher just read. Until the claim
// carried the status, a second machine could read the same idle card in the seconds before the
// first one's status push landed, and start it too. Zero matched rows come back as `{ data: null,
// error: null }` — that is what maybeSingle means — and it is the «someone else started it first»
// signal, NOT an error. tasks_guard() rule 1 admits the status change because the caller becomes
// the assignee in the same statement.
export async function claimTaskForLaunch(
  client: SupabaseClient,
  id: string,
  userId: string,
  from: TaskStatus,
): Promise<Task | undefined> {
  const { data, error } = await client
    .from("tasks")
    .update({ status: "queued", assignee_id: userId })
    .eq("id", id)
    .eq("status", from)
    .or(`assignee_id.is.null,assignee_id.eq.${userId}`)
    .select(TASK_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toTask(data as TaskRow) : undefined;
}

// Undo a launch claim after the launch failed: the status first, then — only when the card had no
// assignee before — the assignee. Two statements, because tasks_guard() rule 2 refuses an assignee
// change while the card is still active (`queued`).
export async function releaseLaunchClaim(
  client: SupabaseClient,
  id: string,
  previous: { status: TaskStatus; assigneeId?: string },
): Promise<void> {
  const back = await client.from("tasks").update({ status: previous.status }).eq("id", id);
  if (back.error) throw new Error(back.error.message);
  if (previous.assigneeId) return;
  const free = await client.from("tasks").update({ assignee_id: null }).eq("id", id);
  if (free.error) throw new Error(free.error.message);
}

// The card kinds «Посіпака» never takes: a plain card has no kind; the worktree setup card, a
// «Розслідування», a «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md) and a «Розбір
// знахідок» (docs/specs/2026-12-30-findings-triage.md) need their operator at hand. PostgREST's
// `not.in` drops NULLs, hence the `or`.
const UNATTENDED_KIND = `kind.is.null,kind.not.in.(${WORKTREE_SETUP_CARD_KIND},${INVESTIGATION_CARD_KIND},${FEATURE_PORT_CARD_KIND},${FINDINGS_TRIAGE_CARD_KIND})`;

// The cards «Посіпака» may take on this machine, oldest first across the given projects: the
// caller's own (`created_by`), allowed to run by themselves, waiting in the backlog, unassigned or
// already the caller's, and neither a deep analysis (it interviews a person) nor a Jira/Linear/
// Plane shadow card (those launch through their own flow).
export async function listMinionCandidates(
  client: SupabaseClient,
  projectIds: string[],
  userId: string,
  limit = 50,
): Promise<Task[]> {
  if (projectIds.length === 0) return [];
  const { data, error } = await client
    .from("tasks")
    .select(TASK_COLUMNS)
    .in("project_id", projectIds)
    .eq("status", "backlog")
    .eq("auto_run", true)
    .eq("created_by", userId)
    .eq("deep_analysis", false)
    // A marketer card may need a person (docs/specs/2026-12-02-marketer-agent.md, decision 10).
    .eq("marketer", false)
    // The project's worktree setup card is the operator's to watch (docs/specs/2026-12-03-project-worktree-setup.md),
    // and a «Розслідування» starts behind its access gate (docs/specs/2026-12-14-investigation-card.md, decision 12).
    .or(UNATTENDED_KIND)
    // A prototype is continued with a person at hand; nobody watches a minion run.
    .is("synergy_branch", null)
    .is("jira_key", null)
    .is("linear_key", null)
    .is("plane_key", null)
    .or(`assignee_id.is.null,assignee_id.eq.${userId}`)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data as TaskRow[]).map(toTask);
}

// How many cards wait in the backlog of these projects, as the board shows them: a count alone, no
// rows («Поради», docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 9).
export async function countBacklogCards(client: SupabaseClient, projectIds: string[]): Promise<number> {
  if (projectIds.length === 0) return 0;
  const { count, error } = await client
    .from("tasks")
    .select("id", { count: "exact", head: true })
    .in("project_id", projectIds)
    .eq("status", "backlog")
    .eq("hidden", false);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// The minion's claim: claimTaskForLaunch's UPDATE, guarded by the whole candidate predicate again,
// so a card its author switched off, edited into a deep analysis or handed to someone else between
// the listing and the claim is not taken.
export async function claimMinionTask(client: SupabaseClient, id: string, userId: string): Promise<Task | undefined> {
  const { data, error } = await client
    .from("tasks")
    .update({ status: "queued", assignee_id: userId })
    .eq("id", id)
    .eq("status", "backlog")
    .eq("auto_run", true)
    .eq("created_by", userId)
    .eq("deep_analysis", false)
    // A marketer card may need a person (docs/specs/2026-12-02-marketer-agent.md, decision 10).
    .eq("marketer", false)
    .or(UNATTENDED_KIND)
    .is("synergy_branch", null)
    .is("jira_key", null)
    .is("linear_key", null)
    .is("plane_key", null)
    .or(`assignee_id.is.null,assignee_id.eq.${userId}`)
    .select(TASK_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toTask(data as TaskRow) : undefined;
}

// Local -> cloud status mirror, called by apps/api's CloudSyncService under the user's JWT
// (Plan D). `updated_at` travels with the push even though tasks_guard overwrites it with
// now() on every UPDATE: the outbox row carries the moment the LOCAL session actually
// changed, so the payload stays self-describing and the retry is idempotent.
export async function pushTaskStatus(
  client: SupabaseClient,
  id: string,
  status: TaskStatus,
  updatedAt: string,
): Promise<void> {
  const { error } = await client.from("tasks").update({ status, updated_at: updatedAt }).eq("id", id);
  if (error) throw new Error(error.message);
}

// The stuck-card escape hatch. There is no heartbeat (spec Non-goals), so a status written
// by a machine that then crashes never changes again — and tasks_guard() refuses to reassign
// or delete an active task, which leaves the card unusable. tasks_guard() lets exactly two
// callers through here: the assignee, from any machine, and the project's owner. Everyone
// else gets `only the assignee can change status`.
//
// Deliberately NOT pushTaskStatus: no `updated_at` travels with this write. The outbox's
// timestamp means "the moment the local session actually changed"; this is a human
// correcting the board, so the server's now() is the honest answer, and letting the guard
// stamp it keeps the stale hint measuring time since the last real signal.
export async function forceStopTask(client: SupabaseClient, id: string): Promise<Task> {
  const { data, error } = await client
    .from("tasks")
    .update({ status: "stopped" })
    .eq("id", id)
    .select(TASK_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toTask(data as TaskRow);
}

// tasks_guard refuses a delete while old.status is active (`task is active`), which is the
// other half of Requirement 8.
export async function deleteTask(client: SupabaseClient, id: string): Promise<void> {
  const { error } = await client.from("tasks").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Realtime ──────────────────────────────────────────────────────────────────
// The board engine. One channel per client, one binding on it; a status push from any
// machine's local Nest and an assignment from any UI both arrive here.

// `kind: 'delete'` is ONLY ever observed on the unfiltered fallback path below. On the
// normal filtered binding the Realtime server drops DELETE events outright: with the
// default replica identity a DELETE payload's `old` is `{ id }` and nothing else, so the
// `project_id=in.(…)` filter has no column to match and the event never leaves the server.
// Verified live against a local stack — one member on a filtered binding saw INSERT and
// UPDATE only, the same member on an unfiltered one saw the DELETE too. This is Postgres's
// replica identity, NOT a bug in this file: do not "fix" it with `replica identity full`,
// because RLS is not applied to DELETE events and a full old-image would hand the whole
// deleted row — title and description — to any non-member subscribed without a filter. The
// board reconciles instead: on (re)subscribe, on visibilitychange and on a slow timer it
// compares listTaskVersions with what it holds (see the board store).
//
// `unsent` names the fields an UPDATE left out: Postgres does not log a large value it did not
// change (TOAST), so a status push on a card with a long description arrives without the
// description. Verified live against a local stack. Such a field is «as it was», never «empty».
export type TaskChange = { kind: "upsert"; task: Task; unsent?: (keyof Task)[] } | { kind: "delete"; taskId: string };

// The four states realtime-js hands to a subscribe() callback.
export type TaskChannelState = "SUBSCRIBED" | "TIMED_OUT" | "CLOSED" | "CHANNEL_ERROR";

// The Realtime server caps an `in` filter at 100 values. Past that the filter is dropped
// and the `tasks` SELECT policy scopes the stream instead — RLS IS enforced per subscriber
// for postgres_changes INSERT/UPDATE (the table is in the supabase_realtime publication and
// `authenticated` has SELECT), so a filterless binding is safe for row data, just chattier:
// it also carries bare DELETE ids for projects the subscriber cannot read.
export const REALTIME_IN_FILTER_MAX = 100;

// A column's key on `Task`: every list column is its camelCase twin (toTask).
function taskKey(column: string): keyof Task {
  return column.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()) as keyof Task;
}

export function tasksFilter(projectIds: string[]): string | undefined {
  if (projectIds.length > REALTIME_IN_FILTER_MAX) return undefined;
  return `project_id=in.(${projectIds.join(",")})`;
}

export function subscribeTasks(
  client: SupabaseClient,
  projectIds: string[],
  onChange: (change: TaskChange) => void,
  onState?: (state: TaskChannelState) => void,
): () => void {
  // Nothing to watch, and `project_id=in.()` is not valid filter syntax.
  if (projectIds.length === 0) return () => {};

  const filter = tasksFilter(projectIds);
  const channel: RealtimeChannel = client.channel("kermanych-tasks");

  // ONE binding, registered BEFORE subscribe(): .on() throws once the channel is
  // subscribed, and a second identical postgres_changes binding on the same channel is
  // silently dropped. Never call realtime.setAuth here — supabase-js refreshes the socket
  // token itself from onAuthStateChange, and pinning it would disable that.
  //
  // `select` restricts every payload to the list columns, the same light row listTaskPage returns:
  // the report blobs would otherwise ride each status push to every subscriber.
  channel.on(
    "postgres_changes",
    { event: "*", schema: "public", table: "tasks", select: TASK_LIST_COLUMN_NAMES, ...(filter ? { filter } : {}) },
    (payload) => {
      if (payload.eventType === "DELETE") {
        // `old` carries the primary key ONLY (default replica identity), and DELETE events
        // are not RLS-filtered, so an id from a project we do not track can arrive. The
        // consumer removes by id, which is a no-op for an unknown one.
        const id = (payload.old as { id?: string }).id;
        if (id) onChange({ kind: "delete", taskId: id });
        return;
      }
      const row = payload.new as TaskRow;
      const unsent = TASK_LIST_COLUMN_NAMES.filter((c) => row[c as keyof TaskRow] === undefined);
      onChange({ kind: "upsert", task: toTask(row), ...(unsent.length ? { unsent: unsent.map(taskKey) } : {}) });
    },
  );
  // A binding the server refuses (a `select` column the role cannot read, a table not in the
  // publication) still answers SUBSCRIBED; the refusal arrives as a system message and the
  // channel then delivers nothing. Reported as CHANNEL_ERROR so the board says it is offline
  // instead of going quietly stale.
  channel.on("system", {}, (p: { extension?: string; status?: string }) => {
    if (p.extension === "postgres_changes" && p.status === "error") onState?.("CHANNEL_ERROR");
  });

  channel.subscribe((status) => onState?.(status as TaskChannelState));

  // removeChannel unsubscribes AND drops the channel from the client, so a later
  // subscribeTasks() can rebuild the binding with a different project set. A
  // postgres_changes filter cannot be edited in place.
  return () => {
    void client.removeChannel(channel);
  };
}
