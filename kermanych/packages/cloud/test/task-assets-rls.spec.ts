// packages/cloud/test/task-assets-rls.spec.ts
// Integration suite for `task_assets` (supabase/migrations/20261223090000_task_assets.sql) against
// a LOCAL Supabase stack (`supabase start`). Skipped unless the three SUPABASE_TEST_* variables are
// set, exactly like rls.spec.ts, so `pnpm -r test` stays green without Docker.
//
// The service-role key mints test users and NOTHING else — every assertion runs through a
// public-key client carrying a real user JWT, so RLS and the trigger are under test.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { createTask, deleteTask, listDocReferences, patchTask } from "../src/tasks";

const URL = process.env.SUPABASE_TEST_URL;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY;

type TestUser = { id: string; client: SupabaseClient };

describe.skipIf(!URL || !ANON || !SERVICE)("task_assets — the documents of a card", () => {
  let admin: SupabaseClient;
  let owner: TestUser;
  let outsider: TestUser;
  let projectId: string;

  async function makeUser(tag: string): Promise<TestUser> {
    const email = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@kermanych.test`;
    const password = "kermanych-test-password";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { user_name: email.split("@")[0] } });
    if (created.error) throw created.error;
    const client = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id: created.data.user.id, client };
  }

  const card = (description: string, extra: Partial<Parameters<typeof createTask>[1]> = {}) =>
    createTask(owner.client, { projectId, title: "card", description, createdBy: owner.id, ...extra });
  const refOf = async (id: string) => (await listDocReferences(owner.client, [projectId])).find((r) => r.id === id);

  beforeAll(async () => {
    admin = createClient(URL ?? "", SERVICE ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    owner = await makeUser("owner");
    outsider = await makeUser("outsider");
    const workspace = await owner.client.from("workspaces").insert({ name: "assets-ws", owner_id: owner.id }).select().single();
    if (workspace.error) throw workspace.error;
    const project = await owner.client.from("projects").insert({ name: "assets", workspace_id: workspace.data.id }).select().single();
    if (project.error) throw project.error;
    projectId = project.data.id as string;
  }, 30_000);

  it("finds the paths a description names, whatever stands around them", async () => {
    const t = await card(
      [
        "docs/plain.md — новий хендоф, див. ../plat-back-end/docs/handoffs/a.md.",
        "`docs/code.md`, **docs/bold.md**, [docs/label.md](docs/link.md), «docs/quoted.md», docs/line.md:12-40",
        "docs/one.md,docs/two.mdx; docs/plain.md again; docs/огляд.md—і далі",
        "docs/[todo]sign-in.md, (docs/app/(group)/[slug].md) [docs/same.md](docs/same.md)",
        "not a document: docs/screens/a.png, docs/, README.md",
      ].join("\n"),
    );
    expect([...(await refOf(t.id))!.mentions].sort()).toEqual(
      ["docs/[todo]sign-in.md", "docs/app/(group)/[slug].md", "docs/same.md", "docs/bold.md", "docs/code.md", "docs/handoffs/a.md", "docs/label.md", "docs/line.md", "docs/link.md", "docs/one.md", "docs/plain.md", "docs/quoted.md", "docs/two.mdx", "docs/огляд.md"].sort(),
    );
  });

  it("follows an edited description, and drops the card once it names nothing", async () => {
    const t = await card("docs/old.md docs/kept.md");
    await patchTask(owner.client, t.id, { description: "docs/kept.md docs/new.md" });
    expect([...(await refOf(t.id))!.mentions].sort()).toEqual(["docs/kept.md", "docs/new.md"]);
    await patchTask(owner.client, t.id, { title: "renamed" });
    expect((await refOf(t.id))!.mentions).toHaveLength(2);
    await patchTask(owner.client, t.id, { description: "" });
    expect(await refOf(t.id)).toBeUndefined();
  });

  it("keeps the documents a card was filed from when its description changes", async () => {
    const one = { projectId, branch: "dev", doc: "docs/handoffs/one.md" };
    const two = { projectId, branch: "dev", doc: "docs/handoffs/two.md" };
    const single = await card("text", { source: [one] });
    const several = await card("text", { source: [one, two] });
    await patchTask(owner.client, several.id, { description: "other text" });
    expect((await refOf(single.id))!.sources).toEqual([{ projectId, doc: one.doc }]);
    expect((await refOf(several.id))!.sources.map((s) => s.doc).sort()).toEqual([one.doc, two.doc]);
  });

  it("saves a card whose source or path is unusable, without the row", async () => {
    const bad = await owner.client
      .from("tasks")
      .insert([
        { project_id: projectId, title: "bad", created_by: owner.id, source: [{ projectId: "nope", doc: "docs/a.md" }, "x", 1, null, { projectId }] },
        { project_id: projectId, title: "scalar", created_by: owner.id, source: "docs/a.md" },
        { project_id: projectId, title: "long", created_by: owner.id, description: `docs/${"я".repeat(5000)}.md` },
      ])
      .select("id");
    expect(bad.error).toBeNull();
    for (const row of bad.data!) expect(await refOf(row.id as string)).toBeUndefined();
  });

  it("is read by whoever sees the card, written by nobody, and does not hold the card back", async () => {
    const t = await card("docs/secret.md");
    const rows = (c: SupabaseClient) => c.from("task_assets").select("id").eq("task_id", t.id);
    expect((await rows(owner.client)).data).toHaveLength(1);
    expect((await rows(outsider.client)).data).toEqual([]);
    expect(await listDocReferences(outsider.client, [projectId])).toEqual([]);
    const anon = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    expect((await rows(anon)).error).not.toBeNull();

    const row = { task_id: t.id, type: "doc", origin: "mention", path: "docs/forged.md" };
    expect((await owner.client.from("task_assets").insert(row)).error?.code).toBe("42501");
    expect((await owner.client.from("task_assets").update({ path: "docs/x.md" }).eq("task_id", t.id)).error?.code).toBe("42501");
    expect((await owner.client.from("task_assets").delete().eq("task_id", t.id)).error?.code).toBe("42501");
    expect((await owner.client.rpc("task_doc_assets", { p_description: "docs/a.md", p_source: null })).error).not.toBeNull();

    await deleteTask(owner.client, t.id);
    expect((await rows(owner.client)).data).toEqual([]);
  });
});
