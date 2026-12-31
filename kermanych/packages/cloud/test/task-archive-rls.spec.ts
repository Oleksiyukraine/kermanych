// packages/cloud/test/task-archive-rls.spec.ts
// Integration suite for the archive of deleted cards
// (supabase/migrations/20261231105000_task_archive.sql) against a LOCAL Supabase stack
// (`supabase start`). Skipped unless the three SUPABASE_TEST_* variables are set, exactly like
// rls.spec.ts, so `pnpm -r test` stays green without Docker.
//
// The service-role key mints test users, reads whole snapshots and ages one — a client can do
// neither. Every other assertion runs through a public-key client carrying a real user JWT.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { deleteArchivedTask, discardTask, listArchivedTasks, restoreTask } from "../src/task-archive";
import { TASK_IMAGE_BUCKET, createTask, deleteTask, getTask, listDocReferences, patchTask, uploadTaskImages } from "../src/tasks";
import { deleteProject } from "../src/projects";

const URL = process.env.SUPABASE_TEST_URL;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY;

type TestUser = { id: string; email: string; client: SupabaseClient };

describe.skipIf(!URL || !ANON || !SERVICE)("task_archive — deleted cards", () => {
  let admin: SupabaseClient;
  let owner: TestUser; // owns the workspace
  let author: TestUser; // files the cards
  let colleague: TestUser; // a member who is neither
  let outsider: TestUser;
  let workspaceId: string;
  let projectId: string;

  async function makeUser(tag: string): Promise<TestUser> {
    const handle = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `${handle}@kermanych.test`;
    const password = "kermanych-test-password";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { user_name: handle } });
    if (created.error) throw created.error;
    const client = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id: created.data.user.id, email, client };
  }

  async function seat(user: TestUser): Promise<void> {
    const seated = await owner.client.rpc("invite_workspace_member", { p_workspace_id: workspaceId, p_email: user.email });
    if (seated.error) throw seated.error;
  }

  async function makeProject(name: string): Promise<string> {
    const p = await owner.client.from("projects").insert({ name, workspace_id: workspaceId }).select("id").single();
    if (p.error) throw p.error;
    return p.data.id as string;
  }

  const card = (extra: Partial<Parameters<typeof createTask>[1]> = {}) =>
    createTask(author.client, { projectId, title: "card", createdBy: author.id, ...extra });
  // As the database has it: every column, whatever the client maps.
  async function rowOf(id: string): Promise<Record<string, unknown> | null> {
    const { data, error } = await owner.client.from("tasks").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function archived(id: string): Promise<{ project_id: string; snapshot: Record<string, unknown>; deleted_by: string | null } | null> {
    const { data, error } = await admin.from("task_archive").select("project_id, snapshot, deleted_by").eq("task_id", id).maybeSingle();
    if (error) throw error;
    return data;
  }
  const listed = async (user: TestUser, id: string) => (await listArchivedTasks(user.client, [projectId])).find((t) => t.id === id);

  beforeAll(async () => {
    admin = createClient(URL ?? "", SERVICE ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    owner = await makeUser("owner");
    author = await makeUser("author");
    colleague = await makeUser("colleague");
    outsider = await makeUser("outsider");
    const ws = await owner.client.from("workspaces").insert({ name: "archive-ws", owner_id: owner.id }).select("id").single();
    if (ws.error) throw ws.error;
    workspaceId = ws.data.id as string;
    await seat(author);
    await seat(colleague);
    projectId = await makeProject("archive");
  }, 30_000);

  it("keeps every column of a card a colleague deleted, reports included", async () => {
    const t = await card({ description: `long ${"x".repeat(20_000)}`, estimateMinutes: 90, branchSlug: "slug" });
    await patchTask(author.client, t.id, {
      qaChecklist: { generatedAt: "2026-12-31T00:00:00.000Z", items: [{ id: "1", text: "check", checked: true }] } as never,
      docsReport: { sessionId: "s1", docs: [{ path: "docs/a.md" }] } as never,
      sessionReport: { sessionId: "s1" } as never,
    });
    const before = await rowOf(t.id);

    await deleteTask(colleague.client, t.id);

    expect(await rowOf(t.id)).toBeNull();
    const kept = await archived(t.id);
    expect(kept).toMatchObject({ project_id: projectId, deleted_by: colleague.id });
    expect(kept?.snapshot).toEqual(before);
    const colleagueName = (await colleague.client.from("profiles").select("github_username").eq("id", colleague.id).single()).data?.github_username;
    expect(await listed(author, t.id)).toMatchObject({ title: "card", projectId, createdBy: author.id, deletedBy: colleagueName });
  });

  it("only the author and the workspace owner delete for good", async () => {
    const [one, two] = [await card(), await card()];
    await deleteTask(colleague.client, one.id);
    await deleteTask(colleague.client, two.id);

    expect(await deleteArchivedTask(colleague.client, one.id)).toBe(false);
    expect(await deleteArchivedTask(outsider.client, one.id)).toBe(false);
    expect(await archived(one.id)).not.toBeNull();

    expect(await deleteArchivedTask(author.client, one.id)).toBe(true);
    expect(await deleteArchivedTask(owner.client, two.id)).toBe(true);
    expect(await archived(one.id)).toBeNull();
    expect(await archived(two.id)).toBeNull();
    // Gone for good is gone for everybody.
    expect(await restoreTask(owner.client, one.id)).toBeUndefined();
  });

  it("any member restores a card: same row, auto-run off, documents rebuilt", async () => {
    const t = await card({ description: "see docs/plan.md", autoRun: true, source: [{ projectId, branch: "dev", doc: "docs/from.md" }] });
    await patchTask(author.client, t.id, { assigneeId: author.id });
    await author.client.from("tasks").update({ status: "in_review" }).eq("id", t.id);
    const before = await rowOf(t.id);
    expect(before).toMatchObject({ auto_run: true, status: "in_review" });
    await deleteTask(author.client, t.id);
    expect((await listDocReferences(owner.client, [projectId])).some((r) => r.id === t.id)).toBe(false);

    const back = await restoreTask(colleague.client, t.id);

    expect(back).toEqual(await getTask(owner.client, t.id));
    const after = await rowOf(t.id);
    expect(after).toEqual({ ...before, auto_run: false, updated_at: after?.updated_at });
    expect(Date.parse(String(after?.updated_at))).toBeGreaterThan(Date.parse(String(before?.updated_at)));
    expect((await listDocReferences(owner.client, [projectId])).find((r) => r.id === t.id)).toMatchObject({
      mentions: ["docs/plan.md"],
      sources: [{ projectId, doc: "docs/from.md" }],
    });
    expect(await archived(t.id)).toBeNull();
    // A second press, or a colleague's: there is nothing left to restore.
    expect(await restoreTask(owner.client, t.id)).toBeUndefined();
    // And the restored card is an ordinary one: it can be deleted and archived again.
    await deleteTask(owner.client, t.id);
    expect(await archived(t.id)).toMatchObject({ deleted_by: owner.id });
  });

  it("clears an assignee who left the workspace, and an author whose account is gone", async () => {
    const leaver = await makeUser("leaver");
    await seat(leaver);
    const assigned = await card({ assigneeId: leaver.id });
    const theirs = await createTask(leaver.client, { projectId, title: "theirs", createdBy: leaver.id });
    await deleteTask(author.client, assigned.id);
    await deleteTask(leaver.client, theirs.id);
    const left = await owner.client.from("workspace_members").delete().eq("workspace_id", workspaceId).eq("user_id", leaver.id);
    expect(left.error).toBeNull();
    // An author outside the workspace neither sees nor deletes.
    expect(await deleteArchivedTask(leaver.client, theirs.id)).toBe(false);
    expect(await restoreTask(leaver.client, theirs.id)).toBeUndefined();

    const back = await restoreTask(colleague.client, assigned.id);
    expect(back).toMatchObject({ id: assigned.id, createdBy: author.id });
    expect(back?.assigneeId).toBeUndefined();

    const removed = await admin.auth.admin.deleteUser(leaver.id);
    expect(removed.error).toBeNull();
    const orphan = await restoreTask(colleague.client, theirs.id);
    expect(orphan?.title).toBe("theirs");
    expect(orphan?.createdBy).toBeUndefined();
  });

  it("restores a snapshot older than today's columns with their defaults, and ignores a dropped one", async () => {
    const t = await card({ marketer: true, estimateMinutes: 30 });
    await deleteTask(author.client, t.id);
    const { marketer: _m, linked_project_ids: _l, qa_checklist: _q, worktree: _w, source: _s, ...older } = (await archived(t.id))!.snapshot;
    const aged = await admin.from("task_archive").update({ snapshot: { ...older, platform: "web" } }).eq("task_id", t.id);
    expect(aged.error).toBeNull();

    expect((await restoreTask(owner.client, t.id))?.estimateMinutes).toBe(30);
    expect(await rowOf(t.id)).toMatchObject({ marketer: false, linked_project_ids: [], qa_checklist: {}, worktree: true, source: null });
  });

  it("an active card is still refused, and leaves nothing in the archive", async () => {
    const t = await card({ assigneeId: author.id });
    const run = await author.client.from("tasks").update({ status: "thinking" }).eq("id", t.id);
    expect(run.error).toBeNull();
    await expect(deleteTask(author.client, t.id)).rejects.toThrow(/task is active/);
    expect(await archived(t.id)).toBeNull();
    expect(await rowOf(t.id)).not.toBeNull();
  });

  it("deleting a project leaves no archive, of its live cards or of the archived ones", async () => {
    const doomed = await makeProject("doomed");
    const live = await card({ projectId: doomed });
    const old = await card({ projectId: doomed });
    await deleteTask(author.client, old.id);
    expect(await archived(old.id)).not.toBeNull();

    await deleteProject(owner.client, doomed);

    expect(await rowOf(live.id)).toBeNull();
    expect(await archived(live.id)).toBeNull();
    expect(await archived(old.id)).toBeNull();
  });

  it("an outsider sees nothing and restores nothing; nobody writes the archive directly", async () => {
    const t = await card();
    await deleteTask(author.client, t.id);
    expect(await listed(outsider, t.id)).toBeUndefined();
    expect(await restoreTask(outsider.client, t.id)).toBeUndefined();
    expect(await archived(t.id)).not.toBeNull();

    const anon = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    expect((await anon.from("task_archive").select("task_id")).error?.code).toBe("42501");
    expect((await anon.rpc("restore_archived_task", { p_task: t.id })).error?.code).toBe("42501");

    const forged = { task_id: crypto.randomUUID(), project_id: projectId, snapshot: { created_by: colleague.id } };
    expect((await colleague.client.from("task_archive").insert(forged)).error?.code).toBe("42501");
    expect((await colleague.client.from("task_archive").update({ snapshot: {} }).eq("task_id", t.id)).error?.code).toBe("42501");
  });

  it("images live while the card can come back, and go when it cannot", async () => {
    const png = new File([Buffer.from("iVBORw0KGgo=", "base64")], "shot.png", { type: "image/png" });
    const imagePaths = await uploadTaskImages(author.client, projectId, [png]);
    const t = await card({ imagePaths });
    const stored = async () => (await admin.storage.from(TASK_IMAGE_BUCKET).download(imagePaths[0]!)).error === null;

    await deleteTask(colleague.client, t.id);
    expect(await stored()).toBe(true);
    expect((await restoreTask(colleague.client, t.id))?.imagePaths).toEqual(imagePaths);
    await deleteTask(colleague.client, t.id);
    // A refused delete keeps them too.
    expect(await deleteArchivedTask(colleague.client, t.id)).toBe(false);
    expect(await stored()).toBe(true);
    expect(await deleteArchivedTask(author.client, t.id)).toBe(true);
    expect(await stored()).toBe(false);
  });

  it("gives a tracker's ticket its card back, unless another card has taken the ticket", async () => {
    // One mirror of each tracker, with the columns its table insists on.
    const at = "2026-12-31T00:00:00.000Z";
    const mirrors = [
      {
        integrations: "workspace_jira_integrations",
        issues: "jira_issues",
        key: "jiraKey" as const,
        integration: { site_url: "https://x.atlassian.net", jira_project_key: "KAN", board_id: 1, board_name: "KAN" },
        issue: { summary: "s", status_id: "1", status_name: "To do", jira_updated_at: at },
      },
      {
        integrations: "workspace_linear_integrations",
        issues: "linear_issues",
        key: "linearKey" as const,
        integration: { org_url_key: "org", team_key: "ENG", team_id: "t", team_name: "Eng" },
        issue: { title: "s", state_id: "1", state_name: "Todo", linear_updated_at: at },
      },
      {
        integrations: "workspace_plane_integrations",
        issues: "plane_issues",
        key: "planeKey" as const,
        integration: { site_url: "https://app.plane.so", workspace_slug: "ws", project_id: "p", project_identifier: "WEB", project_name: "Web" },
        issue: { summary: "s", status_id: "1", status_name: "Todo", plane_updated_at: at },
      },
    ];
    for (const m of mirrors) {
      const integration = await owner.client.from(m.integrations).insert({ workspace_id: workspaceId, ...m.integration }).select("id").single();
      if (integration.error) throw integration.error;
      const t = await card({ [m.key]: "K-1" });
      const issue = await owner.client
        .from(m.issues)
        .insert({ integration_id: integration.data.id, workspace_id: workspaceId, issue_id: "10", key: "K-1", task_id: t.id, ...m.issue });
      if (issue.error) throw issue.error;
      const linked = async () => (await owner.client.from(m.issues).select("task_id").eq("integration_id", integration.data.id).single()).data?.task_id;

      await deleteTask(colleague.client, t.id);
      expect(await linked()).toBeNull();
      await restoreTask(colleague.client, t.id);
      expect(await linked()).toBe(t.id);

      await deleteTask(colleague.client, t.id);
      const next = await card({ [m.key]: "K-1" });
      await owner.client.from(m.issues).update({ task_id: next.id }).eq("integration_id", integration.data.id);
      expect(await restoreTask(colleague.client, t.id)).toMatchObject({ id: t.id });
      expect(await linked()).toBe(next.id);
    }
  });

  it("pages from the last deleted back", async () => {
    const paged = await makeProject("paged");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await card({ projectId: paged, title: `n${i}` });
      await deleteTask(author.client, t.id);
      ids.push(t.id);
    }
    const first = await listArchivedTasks(author.client, [paged], { limit: 2 });
    expect(first.map((t) => t.id)).toEqual([ids[2], ids[1]]);
    const rest = await listArchivedTasks(author.client, [paged], { limit: 2, before: first[1]! });
    expect(rest.map((t) => t.id)).toEqual([ids[0]]);
  });

  it("a card taken back after a failed launch is not archived", async () => {
    const t = await card({ hidden: true });
    await discardTask(author.client, t.id);
    expect(await rowOf(t.id)).toBeNull();
    expect(await archived(t.id)).toBeNull();
  });
});
