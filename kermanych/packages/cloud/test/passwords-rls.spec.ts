// packages/cloud/test/passwords-rls.spec.ts
// Integration suite for the vault's view log (supabase/migrations/20261231100000_workspace_password_views.sql
// and 20261231110000_workspace_password_secret_columns.sql) against a LOCAL Supabase stack
// (`supabase start`). Skipped unless the three SUPABASE_TEST_* variables are set, exactly like
// rls.spec.ts, so `pnpm -r test` stays green without Docker.
//
// The service-role key mints test users and NOTHING else — every assertion runs through a
// public-key client carrying a real user JWT, so RLS, the grants and the trigger are under test.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PASSWORD_FILE_BUCKET,
  clearPasswordFile,
  createWorkspacePassword,
  deleteWorkspacePassword,
  listPasswordAccess,
  listPasswordHolders,
  listPasswordViews,
  openPasswordFile,
  openPasswordSecret,
  patchPasswordSecret,
  requestPasswordAccess,
  setPasswordFile,
  sharePassword,
} from "../src/passwords";
import { inviteMember, leaveWorkspace, removeMember, setMemberRole } from "../src/workspaces";

const URL = process.env.SUPABASE_TEST_URL;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY;

type TestUser = { id: string; email: string; handle: string; client: SupabaseClient };

const SECRET = "hunter2-not-a-number";
const FIELDS = [{ label: "login", value: "root", secret: false }];
const pem = (body = "key") => new File([body], "server key.pem", { type: "application/x-pem-file" });

describe.skipIf(!URL || !ANON || !SERVICE)("password vault — the view log and who may read", () => {
  let admin: SupabaseClient;
  let owner: TestUser;
  let manager: TestUser;
  let developer: TestUser; // granted access in beforeEach
  let bystander: TestUser; // a member without a grant
  let outsider: TestUser;
  let workspaceId: string;
  let passwordId: string; // a fresh password with a file, shared with `developer`

  async function makeUser(tag: string): Promise<TestUser> {
    const handle = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `${handle}@kermanych.test`;
    const password = "kermanych-test-password";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { user_name: handle } });
    if (created.error) throw created.error;
    const client = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id: created.data.user.id, email, handle, client };
  }

  const filePathOf = async (id: string): Promise<string | null> => {
    const row = await owner.client.from("workspace_password_secrets").select("file_path").eq("password_id", id).single();
    if (row.error) throw row.error;
    return row.data.file_path as string | null;
  };
  const log = async (id = passwordId) =>
    (await listPasswordViews(owner.client, id)).map((v) => `${v.kind}:${v.githubUsername}`);

  beforeAll(async () => {
    admin = createClient(URL ?? "", SERVICE ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
    owner = await makeUser("vaultowner");
    manager = await makeUser("vaultmanager");
    developer = await makeUser("vaultdev");
    bystander = await makeUser("vaultbystander");
    outsider = await makeUser("vaultoutsider");
    const ws = await owner.client.from("workspaces").insert({ name: "vault-ws", owner_id: owner.id }).select("id").single();
    if (ws.error) throw ws.error;
    workspaceId = ws.data.id as string;
    for (const u of [manager, bystander]) await inviteMember(owner.client, workspaceId, u.email);
    await setMemberRole(owner.client, workspaceId, manager.id, "manager");
  }, 30_000);

  beforeEach(async () => {
    const seated = await owner.client.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("user_id", developer.id);
    if (!seated.data?.length) await inviteMember(owner.client, workspaceId, developer.email);
    const created = await createWorkspacePassword(
      manager.client,
      { workspaceId, title: "Prod DB", secret: SECRET, fields: FIELDS, requiresTwoFactor: true, twoFactorOwner: "Olena" },
      pem(),
    );
    passwordId = created.id;
    await sharePassword(owner.client, passwordId, [developer.id]);
  }, 30_000);

  it("every opening is recorded, a manager's own included, newest first", async () => {
    const opened = await openPasswordSecret(developer.client, passwordId);
    expect(opened).toMatchObject({ passwordId, secret: SECRET, fields: FIELDS, requiresTwoFactor: true, twoFactorOwner: "Olena", fileName: "server key.pem" });
    await openPasswordSecret(manager.client, passwordId);
    await openPasswordSecret(developer.client, passwordId);

    expect(await log()).toEqual([`secret:${developer.handle}`, `secret:${manager.handle}`, `secret:${developer.handle}`]);
    expect((await listPasswordViews(manager.client, passwordId)).map((v) => v.viewerId)).toEqual([developer.id, manager.id, developer.id]);
  });

  it("the log is for the owner and managers; nobody reads or writes its table", async () => {
    await openPasswordSecret(developer.client, passwordId);
    for (const u of [developer, bystander, outsider]) expect(await listPasswordViews(u.client, passwordId)).toEqual([]);

    for (const u of [owner, developer]) {
      const table = u.client.from("workspace_password_views");
      expect((await table.select("id")).error?.code).toBe("42501");
      expect((await table.insert({ password_id: passwordId, viewer_id: owner.id, kind: "secret" })).error?.code).toBe("42501");
      expect((await table.delete().eq("password_id", passwordId)).error?.code).toBe("42501");
    }
    expect(await log()).toEqual([`secret:${developer.handle}`]);
  });

  it("a refused opening returns nothing and leaves no entry", async () => {
    for (const u of [bystander, outsider]) {
      expect(await openPasswordSecret(u.client, passwordId)).toBeNull();
      expect(await openPasswordFile(u.client, passwordId)).toBeNull();
    }
    expect(await log()).toEqual([]);
  });

  it("the contents cannot be read around the function, not even by the owner", async () => {
    const secrets = () => owner.client.from("workspace_password_secrets");
    for (const columns of ["secret", "fields", "*"]) expect((await secrets().select(columns)).error?.code).toBe("42501");
    // Not by filtering on them, by a write's returned row, or by embedding from the title row.
    expect((await secrets().select("password_id").like("secret", "h%")).error?.code).toBe("42501");
    const written = await secrets().update({ secret: SECRET }).eq("password_id", passwordId).select("secret");
    expect(written.error?.code).toBe("42501");
    const embedded = await owner.client.from("workspace_passwords").select("id, workspace_password_secrets(secret)").eq("id", passwordId);
    expect(embedded.error?.code).toBe("42501");
    expect(await log()).toEqual([]);
  });

  it("an error the caller provokes does not print the secret", async () => {
    // A row-returning function would answer «invalid input syntax for type integer: "<secret>"» here
    // and roll its log entry back.
    const cast = await developer.client.rpc("open_password_secret", { p_password_id: passwordId }).select("secret::int");
    expect(cast.error).not.toBeNull();
    expect(JSON.stringify(cast)).not.toContain(SECRET);
    // A failed CHECK on a write describes the whole row to whoever may select it.
    const broken = await manager.client.from("workspace_password_secrets").update({ fields: [{}] }).eq("password_id", passwordId);
    expect(broken.error?.code).toBe("23514");
    expect(JSON.stringify(broken)).not.toContain(SECRET);
  });

  it("a password is created, edited and given another file without reading it back", async () => {
    await patchPasswordSecret(manager.client, passwordId, { secret: "rotated", requiresTwoFactor: false });
    const before = await filePathOf(passwordId);
    await setPasswordFile(manager.client, passwordId, pem("second"), before ?? undefined);
    expect(await log()).toEqual([]);

    const opened = await openPasswordSecret(owner.client, passwordId);
    expect(opened).toMatchObject({ secret: "rotated", fields: FIELDS, requiresTwoFactor: false });
    expect(opened?.filePath).not.toBe(before);

    await clearPasswordFile(manager.client, passwordId, opened?.filePath ?? "");
    expect(await filePathOf(passwordId)).toBeNull();
    expect(await openPasswordFile(owner.client, passwordId)).toBeNull();
    // A write RLS turns away is an error, not a silent no-op.
    await expect(patchPasswordSecret(developer.client, passwordId, { secret: "x" })).rejects.toThrow();
  });

  it("asking for the file is recorded, and the link serves it", async () => {
    const url = await openPasswordFile(developer.client, passwordId);
    expect(await (await fetch(url ?? "")).text()).toBe("key");
    expect(await log()).toEqual([`file:${developer.handle}`]);
  });

  it("the log shows the latest 50", async () => {
    await openPasswordSecret(manager.client, passwordId);
    for (let i = 0; i < 50; i++) await openPasswordSecret(developer.client, passwordId);
    const views = await log();
    expect(views).toHaveLength(50);
    expect(views).not.toContain(`secret:${manager.handle}`);
  });

  it.each([
    ["removed by the owner", () => removeMember(owner.client, workspaceId, developer.id)],
    ["who left", () => leaveWorkspace(developer.client, workspaceId)],
  ])("a member %s loses the secret, the file and the grant, and does not get it back on return", async (_how, unseat) => {
    const path = (await filePathOf(passwordId)) ?? "";
    await openPasswordSecret(developer.client, passwordId);
    const other = await createWorkspacePassword(owner.client, { workspaceId, title: "Asked for", secret: "s", fields: [], requiresTwoFactor: false });
    await requestPasswordAccess(developer.client, other.id);

    await unseat();

    expect(await openPasswordSecret(developer.client, passwordId)).toBeNull();
    expect(await openPasswordFile(developer.client, passwordId)).toBeNull();
    const signed = await developer.client.storage.from(PASSWORD_FILE_BUCKET).createSignedUrl(path, 60);
    expect(signed.error).not.toBeNull();
    const mine = (await listPasswordAccess(owner.client, workspaceId)).filter((a) => a.requesterId === developer.id);
    expect(mine).toEqual([]);
    expect((await listPasswordHolders(owner.client, workspaceId)).map((h) => h.userId)).not.toContain(developer.id);
    // What they did while a member stays, with their name.
    expect(await log()).toEqual([`secret:${developer.handle}`]);

    await inviteMember(owner.client, workspaceId, developer.email);
    expect(await openPasswordSecret(developer.client, passwordId)).toBeNull();
  });

  it("deleting a password takes its file and its log", async () => {
    const path = (await filePathOf(passwordId)) ?? "";
    await openPasswordSecret(owner.client, passwordId);
    await deleteWorkspacePassword(manager.client, passwordId);
    expect(await log()).toEqual([]);
    const gone = await admin.storage.from(PASSWORD_FILE_BUCKET).download(path);
    expect(gone.error).not.toBeNull();
  });
});
