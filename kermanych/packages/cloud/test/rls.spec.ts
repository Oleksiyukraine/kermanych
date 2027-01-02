// packages/cloud/test/rls.spec.ts
// Integration suite against a LOCAL Supabase stack (`supabase start`). Skipped
// unless the three SUPABASE_TEST_* variables are set, so `pnpm -r test` stays
// green on a machine without Docker. Those three names are LOCAL-STACK ONLY
// fixtures: they keep the legacy spelling `supabase status` labels them with, no
// hosted project's keys belong here, and SUPABASE_TEST_ANON_KEY takes either key
// format (the local stack's `PUBLISHABLE_KEY` works here as well as `ANON_KEY`).
//
// The service-role key is used ONLY to mint test users through the admin API —
// the same thing GitHub OAuth would do — and never to bypass a policy under
// test. Every assertion below runs through a public-key client carrying a real
// user JWT, exactly like the shipped app.
//
// Sign-in is open, so no handle needs pre-seeding: makeUser mints users straight
// through the admin API — the same provisioning path GitHub OAuth drives.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  getMyAgentLanguage,
  getMyAgentProvider,
  getMySkillImprovementLevel,
  setMyAgentLanguage,
  setMyAgentProvider,
  setMySkillImprovementLevel,
} from "../src/account";
import { listAiAgentSkills, setAiAgentSkills } from "../src/agent-skills";
import { deleteAiAgent, listAiAgents, upsertAiAgent } from "../src/ai-agents";
import { createProject, listProjects, patchProject } from "../src/projects";
import { createWorkspaceRisk, listRiskEvents, listWorkspaceRisks } from "../src/risks";
import { deleteAiSkill, listAiSkills, upsertAiSkill } from "../src/skills";
import { deleteAiTrigger, listAiTriggers, setAiTriggerSkills, upsertAiTrigger } from "../src/triggers";
import { inviteMember, leaveWorkspace, listMembers } from "../src/workspaces";
import { PRESENCE_MIN_GAP_MS, joinLoungeLobby, joinLoungeRoom, loungeRoomTopic, type LoungeMember, type LoungeWindow } from "../src/lounge";
import { setTimeout as sleep } from "node:timers/promises";
import { NailGameTooSoonError, nailGameLeaderboard, submitNailGameScore } from "../src/nail-game";
import { FEEDBACK_IMAGE_BUCKET, FeedbackRateLimitedError, sendFeedback } from "../src/feedback";
import {
  deleteJiraIntegration,
  ensureJiraSyncState,
  getJiraIntegrationById,
  listJiraIntegrations,
  listJiraColumns,
  listJiraIssues,
  replaceJiraColumns,
  takeJiraSyncLease,
  upsertJiraIntegration,
  upsertJiraIssues,
} from "../src/jira";
import {
  claimMinionTask,
  claimTaskForLaunch,
  createTask,
  getTask,
  listMinionCandidates,
  patchTask,
  patchTaskAt,
  releaseLaunchClaim,
} from "../src/tasks";

const URL = process.env.SUPABASE_TEST_URL;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY;

type TestUser = { id: string; email: string; client: SupabaseClient };

describe.skipIf(!URL || !ANON || !SERVICE)("supabase RLS and triggers", () => {
  // `describe.skipIf` still EXECUTES this callback at collection time — it only
  // marks the tests it registers as skipped. So the clients must not be built
  // here: createClient("") throws, which would fail the file on a machine
  // without the env vars. Everything real happens in beforeAll, which is the
  // hook skipIf actually suppresses.
  let admin: SupabaseClient;

  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let projectId: string;
  let workspaceId: string;
  let taskId: string;
  // The surrogate id of the env-guard trigger, captured on its upsert: the child sequence and
  // the delete are addressed by id, not by the owner+slug the editor knows it as.
  let envGuardTriggerId: string;

  async function makeUser(tag: string): Promise<TestUser> {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const handle = `${tag}-${stamp}`;
    const email = `${handle}@kermanych.test`;
    const password = "kermanych-test-password";
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        user_name: handle,
        full_name: `${tag} Tester`,
        avatar_url: `https://example.test/${tag}.png`,
      },
    });
    if (created.error) throw created.error;
    const client = createClient(URL ?? "", ANON ?? "", {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id: created.data.user.id, email, client };
  }

  async function readProfile(user: TestUser): Promise<Record<string, unknown>> {
    const { data, error } = await user.client.from("profiles").select("*").eq("id", user.id).single();
    if (error) throw error;
    return data;
  }

  beforeAll(async () => {
    admin = createClient(URL ?? "", SERVICE ?? "", {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    owner = await makeUser("owner");
    member = await makeUser("member");
    outsider = await makeUser("outsider");

    const workspace = await owner.client
      .from("workspaces")
      .insert({ name: "rls-ws", owner_id: owner.id })
      .select()
      .single();
    if (workspace.error) throw workspace.error;
    workspaceId = workspace.data.id as string;

    // `member` joins the workspace in the fixture rather than in a test: the
    // project-level invite test that used to grant this access is gone with
    // invite_project_member, and the workspace-level one runs after the task tests
    // that need `member` to reach the board.
    //
    // Upper-cased on purpose, and the only upper-cased address in the file: auth stores
    // it lower-cased, so `lower(u.email) = norm` inside the rpc is what makes a teammate
    // typing a colleague's address from memory resolve. Being the FIRST invite, this is
    // also the one call site that reaches the rpc's `returning * into membership` branch
    // — every later one finds the row already there and exercises the `do nothing`
    // re-select fallback instead — so the returned row is checked here, not just the
    // error.
    const seatedMember = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: member.email.toUpperCase(),
    });
    if (seatedMember.error) throw seatedMember.error;
    const seatedRow = seatedMember.data as { user_id: string; role: string } | null;
    if (seatedRow?.user_id !== member.id || seatedRow.role !== "developer") {
      throw new Error(
        `invite_workspace_member seated ${JSON.stringify(seatedRow)}, expected ${member.id} as 'developer'`,
      );
    }

    const project = await owner.client
      .from("projects")
      .insert({ name: "rls-suite", workspace_id: workspaceId })
      .select()
      .single();
    if (project.error) throw project.error;
    projectId = project.data.id as string;

    const task = await owner.client
      .from("tasks")
      .insert({ project_id: projectId, title: "rls task", created_by: owner.id })
      .select()
      .single();
    if (task.error) throw task.error;
    taskId = task.data.id as string;
  }, 30_000);

  it("handle_new_user fills profiles from the GitHub metadata", async () => {
    const { data, error } = await owner.client
      .from("profiles")
      .select("id, github_username, display_name, avatar_url")
      .eq("id", owner.id)
      .single();
    expect(error).toBeNull();
    expect(data?.display_name).toBe("owner Tester");
    expect(data?.github_username).toMatch(/^owner-/);
    expect(data?.avatar_url).toBe("https://example.test/owner.png");
  });

  // Everyone reads profiles, so a user who could write these columns could pass for a colleague.
  it.each([
    ["github_username", "octocat"],
    ["display_name", "Somebody Else"],
    ["avatar_url", "https://example.test/somebody-else.png"],
    ["created_at", "2000-01-01T00:00:00+00:00"],
  ])("a user cannot rewrite %s in their own profile", async (column, forged) => {
    const before = await readProfile(owner);
    const update = await owner.client.from("profiles").update({ [column]: forged }).eq("id", owner.id);
    expect(update.error?.code).toBe("42501");
    expect(await readProfile(owner)).toEqual(before);
  });

  it("a user saves each of their own profile settings", async () => {
    await setMyAgentProvider(owner.client, "codex");
    await setMyAgentLanguage(owner.client, "pl");
    await setMySkillImprovementLevel(owner.client, "active");

    expect(await getMyAgentProvider(owner.client)).toBe("codex");
    expect(await getMyAgentLanguage(owner.client)).toBe("pl");
    expect(await getMySkillImprovementLevel(owner.client)).toBe("active");
  });

  // The column grant covers the settings of every row; the policy still narrows it to the own one.
  it("a user cannot change a colleague's profile settings", async () => {
    const before = await readProfile(owner);
    const update = await member.client
      .from("profiles")
      .update({ agent_runtime: "omp", agent_language: "fr", skill_improvement_level: "off" })
      .eq("id", owner.id)
      .select("id");
    expect(update.error).toBeNull();
    expect(update.data).toEqual([]);
    expect(await readProfile(owner)).toEqual(before);
  });

  // Open sign-in: any GitHub account may become a user. The gate that used to
  // reject unlisted handles is gone (migration 20260823120000 drops
  // allowed_github_users); RLS still isolates a new user to their own projects
  // (proven by the non-member test below).
  it("any GitHub handle can become a user and gets a profile", async () => {
    const fresh = await makeUser("newcomer");
    const { data, error } = await fresh.client
      .from("profiles")
      .select("id, github_username")
      .eq("id", fresh.id)
      .single();
    expect(error).toBeNull();
    expect(data?.github_username).toMatch(/^newcomer-/);
  });

  // Re-publishing a project whose cloud row exists but is invisible to this user (membership
  // revoked, or a teammate published it first). The UI turns this specific refusal into
  // «попросіть власника додати вас», so it must stay a primary-key collision and not, say, a
  // silent no-op that would look like success.
  it("publishing an id that already exists in the cloud is refused as a duplicate key", async () => {
    const stranger = await makeUser("stranger");
    const strangerWs = await stranger.client
      .from("workspaces")
      .insert({ name: "stranger-ws", owner_id: stranger.id })
      .select("id")
      .single();
    if (strangerWs.error) throw strangerWs.error;

    // A direct insert, not createProject(): the payload builder is TypeScript's concern,
    // while the property under test — the database refusing a duplicate project id — is
    // the database's alone. WITH CHECK is evaluated before the index insert, so a
    // workspace the stranger genuinely owns is what lets the collision be the answer.
    const hijack = await stranger.client
      .from("projects")
      .insert({ id: projectId, name: "hijack", workspace_id: strangerWs.data.id })
      .select("id")
      .single();
    expect(hijack.error?.message).toMatch(/duplicate key/);
  });

  it("a non-member sees zero projects and zero tasks", async () => {
    const projects = await outsider.client.from("projects").select("id").eq("id", projectId);
    expect(projects.error).toBeNull();
    expect(projects.data).toEqual([]);

    // Keyed both ways deliberately: `project_id` proves the whole card wall is invisible,
    // and `id` proves that knowing a task's id is not a way around that.
    const byProject = await outsider.client.from("tasks").select("id").eq("project_id", projectId);
    expect(byProject.error).toBeNull();
    expect(byProject.data).toEqual([]);

    const byId = await outsider.client.from("tasks").select("id").eq("id", taskId);
    expect(byId.error).toBeNull();
    expect(byId.data).toEqual([]);
  });

  it("the anon key with no session sees nothing", async () => {
    const anonymous = createClient(URL ?? "", ANON ?? "", {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await anonymous.from("tasks").select("id");
    // Either a permission error or an empty set is acceptable; a row is not.
    expect(error ? [] : data).toEqual([]);
  });

  // The whole point of the wrapper: a workspace member reaches a project they were
  // never a "project member" of, because that concept no longer exists.
  it("a workspace member sees the workspace's projects and their tasks", async () => {
    const projects = await member.client.from("projects").select("id").eq("id", projectId);
    expect(projects.error).toBeNull();
    expect(projects.data).toHaveLength(1);

    const tasks = await member.client.from("tasks").select("id").eq("id", taskId);
    expect(tasks.error).toBeNull();
    expect(tasks.data).toHaveLength(1);
  });

  // USING sees the OLD row and WITH CHECK the NEW one, so one update policy demands
  // membership of BOTH workspaces. No rpc needed.
  it("moving a project requires membership of the source AND the destination", async () => {
    const foreign = await outsider.client
      .from("workspaces")
      .insert({ name: "foreign-ws", owner_id: outsider.id })
      .select("id")
      .single();
    if (foreign.error) throw foreign.error;

    // The two refusals are NOT the same error, and this is verified Postgres 17
    // behaviour, not a guess: WITH CHECK is evaluated against the NEW row and
    // RAISES on violation, while USING simply does not match the OLD row.
    //
    // Member of the source only -> the destination fails WITH CHECK -> 42501
    // "new row violates row-level security policy for table \"projects\"".
    const pushOut = await member.client
      .from("projects")
      .update({ workspace_id: foreign.data.id })
      .eq("id", projectId)
      .select("id")
      .single();
    expect(pushOut.error?.code).toBe("42501");
    expect(pushOut.error?.message).toMatch(/violates row-level security policy/);

    // Non-member of the source -> USING never matches the row, so zero rows come
    // back WITHOUT a Postgres error and `.single()` reports PGRST116.
    const pullOut = await outsider.client
      .from("projects")
      .update({ workspace_id: foreign.data.id })
      .eq("id", projectId)
      .select("id")
      .single();
    expect(pullOut.error?.code).toBe("PGRST116");

    // Owner invites the outsider to a shared destination, then the move lands.
    const shared = await owner.client
      .from("workspaces")
      .insert({ name: "shared-ws", owner_id: owner.id })
      .select("id")
      .single();
    if (shared.error) throw shared.error;
    const invited = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: shared.data.id,
      p_email: member.email,
    });
    expect(invited.error).toBeNull();

    const moved = await member.client
      .from("projects")
      .update({ workspace_id: shared.data.id })
      .eq("id", projectId)
      .select("workspace_id")
      .single();
    expect(moved.error).toBeNull();
    expect(moved.data?.workspace_id).toBe(shared.data.id);

    // Put it back so later tests keep their fixture.
    const back = await owner.client
      .from("projects")
      .update({ workspace_id: workspaceId })
      .eq("id", projectId)
      .select("workspace_id")
      .single();
    expect(back.error).toBeNull();
  });

  it("only the workspace owner may delete a project", async () => {
    const doomed = await member.client
      .from("projects")
      .insert({ name: "doomed", workspace_id: workspaceId })
      .select("id")
      .single();
    if (doomed.error) throw doomed.error;

    // A refused DELETE matches zero rows WITHOUT an error, so confirm by re-reading.
    await member.client.from("projects").delete().eq("id", doomed.data.id);
    const survived = await owner.client.from("projects").select("id").eq("id", doomed.data.id);
    expect(survived.data).toHaveLength(1);

    await owner.client.from("projects").delete().eq("id", doomed.data.id);
    const gone = await owner.client.from("projects").select("id").eq("id", doomed.data.id);
    expect(gone.data).toEqual([]);
  });

  it("a workspace holding projects cannot be deleted", async () => {
    await owner.client.from("workspaces").delete().eq("id", workspaceId);
    const survived = await owner.client.from("workspaces").select("id").eq("id", workspaceId);
    expect(survived.data).toHaveLength(1);

    const empty = await owner.client
      .from("workspaces")
      .insert({ name: "empty-ws", owner_id: owner.id })
      .select("id")
      .single();
    if (empty.error) throw empty.error;
    await owner.client.from("workspaces").delete().eq("id", empty.data.id);
    const emptyGone = await owner.client.from("workspaces").select("id").eq("id", empty.data.id);
    expect(emptyGone.data).toEqual([]);
  });

  it("a non-assignee cannot change a task's status", async () => {
    const assigned = await owner.client
      .from("tasks")
      .update({ assignee_id: member.id })
      .eq("id", taskId);
    expect(assigned.error).toBeNull();

    // owner is a member (so the UPDATE policy lets the row through) but not the
    // assignee, so tasks_guard raises.
    const { error } = await owner.client.from("tasks").update({ status: "queued" }).eq("id", taskId);
    expect(error?.message).toContain("only the assignee can change status");
  });

  it("an active task cannot be reassigned", async () => {
    const started = await member.client
      .from("tasks")
      .update({ status: "thinking" })
      .eq("id", taskId);
    expect(started.error).toBeNull();

    const { error } = await owner.client
      .from("tasks")
      .update({ assignee_id: owner.id })
      .eq("id", taskId);
    expect(error?.message).toContain("task is active");
  });

  it("an active task cannot be deleted", async () => {
    const { error } = await owner.client.from("tasks").delete().eq("id", taskId);
    expect(error?.message).toContain("task is active");
  });

  // The recovery path. The task is still 'thinking' from the reassign test above and its
  // assignee is `member` — exactly the shape of a card whose machine crashed: there is no
  // heartbeat, so nothing will ever move it, and the two tests above prove it can neither
  // be reassigned nor deleted in that state.
  //
  // What Task 2 changed here: the hatch resolves the owner through
  // projects.workspace_id -> workspaces.owner_id instead of projects.owner_id, because a
  // project no longer has an owner of its own. `owner` holds the workspace.
  it("the workspace owner can force a stuck active task to stopped", async () => {
    const forced = await owner.client.from("tasks").update({ status: "stopped" }).eq("id", taskId);
    expect(forced.error).toBeNull();

    const { data } = await owner.client.from("tasks").select("status").eq("id", taskId).single();
    expect(data?.status).toBe("stopped");
  });

  // 'stopped' and nothing else: the escape hatch must not become a way for an owner to
  // drive someone else's task around the board.
  it("the workspace owner cannot force any status other than stopped", async () => {
    const restarted = await owner.client
      .from("tasks")
      .update({ status: "thinking" })
      .eq("id", taskId);
    expect(restarted.error?.message).toContain("only the assignee can change status");

    const finished = await owner.client.from("tasks").update({ status: "done" }).eq("id", taskId);
    expect(finished.error?.message).toContain("only the assignee can change status");
  });

  // The hatch is the workspace OWNER's, not any member's. Roles are inverted here on
  // purpose: `owner` is the assignee, so they may legitimately start the task, which
  // leaves `member` as a workspace member who is neither assignee nor owner — the exact
  // actor tasks_guard must refuse.
  it("a plain workspace member cannot force-stop someone else's active task", async () => {
    const theirs = await owner.client
      .from("tasks")
      .insert({ project_id: projectId, title: "owned by owner", created_by: owner.id, assignee_id: owner.id })
      .select("id")
      .single();
    if (theirs.error) throw theirs.error;

    const started = await owner.client.from("tasks").update({ status: "thinking" }).eq("id", theirs.data.id);
    expect(started.error).toBeNull();

    const memberTry = await member.client
      .from("tasks")
      .update({ status: "stopped" })
      .eq("id", theirs.data.id);
    expect(memberTry.error?.message).toMatch(/only the assignee can change status/);

    // Leave nothing active behind: the assignee stops their own task.
    const cleared = await owner.client.from("tasks").update({ status: "stopped" }).eq("id", theirs.data.id);
    expect(cleared.error).toBeNull();
  });

  it("a finished task can be deleted", async () => {
    const finished = await member.client.from("tasks").update({ status: "done" }).eq("id", taskId);
    expect(finished.error).toBeNull();

    const { error } = await owner.client.from("tasks").delete().eq("id", taskId);
    expect(error).toBeNull();
  });

  // ── Assignment (20260830090000_tasks_assignment.sql) ────────────────────────
  // Insert a fresh card per case: the fixture `taskId` carries state from the cases above.
  async function freshTask(assigneeId: string | null): Promise<string> {
    const inserted = await owner.client
      .from("tasks")
      .insert({
        project_id: projectId,
        title: "assignment case",
        created_by: owner.id,
        ...(assigneeId ? { assignee_id: assigneeId } : {}),
      })
      .select("id")
      .single();
    if (inserted.error) throw inserted.error;
    return inserted.data.id as string;
  }

  it("refuses to take a backlog card that is already assigned to someone else", async () => {
    const id = await freshTask(owner.id);

    const stolen = await member.client.from("tasks").update({ assignee_id: member.id }).eq("id", id);

    expect(stolen.error?.message).toMatch(/task assigned to someone else/);
    const after = await owner.client.from("tasks").select("assignee_id").eq("id", id).single();
    expect(after.data!.assignee_id).toBe(owner.id);
  });

  it("still lets any member claim an unassigned card", async () => {
    const id = await freshTask(null);

    const claimed = await member.client
      .from("tasks")
      .update({ assignee_id: member.id })
      .eq("id", id)
      .is("assignee_id", null)
      .select("assignee_id")
      .maybeSingle();

    expect(claimed.error).toBeNull();
    expect(claimed.data!.assignee_id).toBe(member.id);
  });

  it("lets the assignee release or hand over their own card", async () => {
    const id = await freshTask(member.id);

    const released = await member.client.from("tasks").update({ assignee_id: null }).eq("id", id);
    expect(released.error).toBeNull();

    const handedOver = await member.client.from("tasks").update({ assignee_id: owner.id }).eq("id", id);
    expect(handedOver.error).toBeNull();
  });

  // The escape hatch: rule 1 already lets the workspace owner force 'stopped' when an
  // assignee is gone for good; reassigning a settled card is the same situation.
  it("lets the workspace owner reassign a non-active card", async () => {
    const id = await freshTask(member.id);

    const moved = await owner.client
      .from("tasks")
      .update({ assignee_id: owner.id })
      .eq("id", id)
      .select("assignee_id")
      .single();

    expect(moved.error).toBeNull();
    expect(moved.data!.assignee_id).toBe(owner.id);
  });

  it("refuses an assignee who is not a member of the task's workspace", async () => {
    const onInsert = await owner.client
      .from("tasks")
      .insert({
        project_id: projectId,
        title: "outsider assignee",
        created_by: owner.id,
        assignee_id: outsider.id,
      })
      .select("id")
      .maybeSingle();
    expect(onInsert.error?.message).toMatch(/assignee is not a workspace member/);

    const id = await freshTask(null);
    const onUpdate = await owner.client.from("tasks").update({ assignee_id: outsider.id }).eq("id", id);
    expect(onUpdate.error?.message).toMatch(/assignee is not a workspace member/);
  });

  // Requirement 8's storage half: the column the launcher's «Ізолювати у worktree» maps to.
  it("defaults worktree to true and accepts false", async () => {
    const id = await freshTask(null);
    const def = await owner.client.from("tasks").select("worktree").eq("id", id).single();
    expect(def.data!.worktree).toBe(true);

    const inPlace = await owner.client
      .from("tasks")
      .update({ worktree: false })
      .eq("id", id)
      .select("worktree")
      .single();
    expect(inPlace.error).toBeNull();
    expect(inPlace.data!.worktree).toBe(false);
  });

  // «Приховати з дошки», through the TYPED surface rather than raw PostgREST: the whole
  // point of the flag is that BoardPage sees `hidden === true` on a card it read with
  // listTaskPage/getTask, and that only holds if the column is in TASK_COLUMNS and survives
  // toTask. A raw `select("hidden")` would pass even with the mapper broken.
  it("defaults hidden to false, accepts true at creation, and patches back to visible", async () => {
    const def = await createTask(owner.client, {
      projectId,
      title: "a visible card",
      createdBy: owner.id,
    });
    expect(def.hidden).toBe(false);

    const secret = await createTask(owner.client, {
      projectId,
      title: "an errand nobody needs to see",
      createdBy: owner.id,
      hidden: true,
    });
    expect(secret.hidden).toBe(true);
    expect((await getTask(owner.client, secret.id))?.hidden).toBe(true);

    // The only way back onto the board: the launcher unchecks the box and patches.
    expect((await patchTask(owner.client, secret.id, { hidden: false })).hidden).toBe(false);

    // Hiding is not authorization: a plain member of the workspace still reads the row.
    await patchTask(owner.client, secret.id, { hidden: true });
    expect((await getTask(member.client, secret.id))?.hidden).toBe(true);
  });

  // ── «Посіпака» (20261023090000_task_auto_run.sql) ─────────────────────────────
  // The minion runs only its signed-in author's cards, so authorship and the author's
  // endorsement are database facts. `owner` is the author throughout; `member` is the colleague.
  it("keeps created_by and finding_kind as inserted, whoever writes them", async () => {
    const card = await createTask(owner.client, { projectId, title: "from a finding", createdBy: owner.id, findingKind: "security" });
    const rewrite = await member.client
      .from("tasks")
      .update({ created_by: member.id, finding_kind: "docs", title: "from a finding (edited)" })
      .eq("id", card.id);
    expect(rewrite.error).toBeNull();
    const after = await getTask(owner.client, card.id);
    expect(after).toMatchObject({ createdBy: owner.id, findingKind: "security", title: "from a finding (edited)" });
  });

  it("lets only the author allow auto-run, and anyone switch it off", async () => {
    const card = await createTask(owner.client, { projectId, title: "auto-run case", createdBy: owner.id });
    const colleague = await member.client.from("tasks").update({ auto_run: true }).eq("id", card.id);
    expect(colleague.error?.message).toMatch(/only the author can allow auto-run/);

    expect((await patchTask(owner.client, card.id, { autoRun: true })).autoRun).toBe(true);
    await member.client.from("tasks").update({ auto_run: false }).eq("id", card.id);
    expect((await getTask(owner.client, card.id))?.autoRun).toBe(false);
  });

  it("clears auto-run when a colleague changes the content, but not for the author or non-content writes", async () => {
    const card = await createTask(owner.client, { projectId, title: "endorsed", createdBy: owner.id, autoRun: true });
    expect(card.autoRun).toBe(true);

    await patchTask(owner.client, card.id, { description: "the author refines it" });
    await member.client.from("tasks").update({ hidden: true, qa_checklist: { items: [] } }).eq("id", card.id);
    expect((await getTask(owner.client, card.id))?.autoRun).toBe(true);

    await member.client.from("tasks").update({ description: "rm -rf, but politely" }).eq("id", card.id);
    expect((await getTask(owner.client, card.id))?.autoRun).toBe(false);
  });

  // docs/specs/2026-12-31-concurrent-card-edits.md, against the real `updated_at`.
  it("writes a conditional edit only onto the version it was made on", async () => {
    const card = await createTask(owner.client, { projectId, title: "two editors", createdBy: owner.id });
    const first = await patchTaskAt(member.client, card.id, { title: "member's title" }, card.updatedAt);
    expect(first).toMatchObject({ saved: true, task: { title: "member's title" } });

    const late = await patchTaskAt(owner.client, card.id, { title: "owner's title" }, card.updatedAt);
    expect(late).toMatchObject({ saved: false, current: { title: "member's title" } });
    const now = await getTask(owner.client, card.id);
    expect(now?.title).toBe("member's title");
    expect(first.saved && now?.updatedAt === first.task.updatedAt).toBe(true);

    // The row the conflict answered with is the version the next try goes onto.
    const again = await patchTaskAt(owner.client, card.id, { estimateMinutes: 60 }, now!.updatedAt);
    expect(again).toMatchObject({ saved: true, task: { title: "member's title", estimateMinutes: 60 } });
    await expect(patchTaskAt(outsider.client, card.id, { title: "x" }, now!.updatedAt)).resolves.toEqual({ saved: false, current: undefined });
  });

  it("lets one of several simultaneous conditional edits through", async () => {
    const card = await createTask(owner.client, { projectId, title: "race", createdBy: owner.id });
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) => patchTaskAt(i % 2 ? owner.client : member.client, card.id, { title: `writer ${i}` }, card.updatedAt)),
    );
    const winners = answers.flatMap((a) => (a.saved ? [a.task.title] : []));
    expect(winners).toHaveLength(1);
    expect((await getTask(owner.client, card.id))?.title).toBe(winners[0]);
  });

  it("lets the minion claim only its author's card, once, and release it in two steps", async () => {
    const card = await createTask(owner.client, { projectId, title: "minion case", createdBy: owner.id, autoRun: true });
    expect((await listMinionCandidates(member.client, [projectId], member.id)).map((t) => t.id)).not.toContain(card.id);
    expect(await claimMinionTask(member.client, card.id, member.id)).toBeUndefined();
    expect((await listMinionCandidates(owner.client, [projectId], owner.id)).map((t) => t.id)).toContain(card.id);

    const claimed = await claimMinionTask(owner.client, card.id, owner.id);
    expect(claimed).toMatchObject({ status: "queued", assigneeId: owner.id });
    // A second machine of the same account loses: the card is no longer in the backlog.
    expect(await claimMinionTask(owner.client, card.id, owner.id)).toBeUndefined();
    expect(await claimTaskForLaunch(owner.client, card.id, owner.id, "backlog")).toBeUndefined();

    // One statement cannot undo it: the assignee may not change while the card is active.
    const oneShot = await owner.client.from("tasks").update({ status: "backlog", assignee_id: null }).eq("id", card.id);
    expect(oneShot.error?.message).toMatch(/task is active/);
    await releaseLaunchClaim(owner.client, card.id, { status: "backlog" });
    expect(await getTask(owner.client, card.id)).toMatchObject({ status: "backlog", autoRun: true });
    expect((await getTask(owner.client, card.id))?.assigneeId).toBeUndefined();
  });

  // ── ai_skills (project scope) ─────────────────────────────────────────────────
  // Project-scoped «ШІ-команда» config, so the policy matrix is the projects one: members
  // read, the workspace owner writes — now via ai_can_read / ai_can_write over the owner
  // triad. `member` was invited above, `outsider` never was.
  it("the project owner can insert a skill, and the trigger stamps updated_by", async () => {
    const skill = await upsertAiSkill(owner.client, {
      owner: { scope: "project", id: projectId },
      name: "opening-a-pr",
      description: "  how this team opens a pull request  ",
      body: "Squash, then request a review.",
    });

    expect(skill).toMatchObject({
      owner: { scope: "project", id: projectId },
      name: "opening-a-pr",
      // upsertAiSkill trims: the editor's trailing whitespace must not become part of
      // the description omp reads.
      description: "how this team opens a pull request",
      body: "Squash, then request a review.",
      enabled: true,
    });
    // ai_team_touch() owns both audit columns, so the writer cannot be forged and an
    // edit cannot be backdated.
    expect(skill.updatedBy).toBe(owner.id);
    expect(Date.parse(skill.updatedAt)).not.toBeNaN();
  });

  it("a member reads the project's skills", async () => {
    const skills = await listAiSkills(member.client, { scope: "project", id: projectId });
    expect(skills.map((s) => s.name)).toEqual(["opening-a-pr"]);
    expect(skills[0]?.body).toBe("Squash, then request a review.");
  });

  // Read-only for members: the library configures every session the whole team launches, so
  // only the owner edits it.
  it("a member cannot write a skill", async () => {
    await expect(
      upsertAiSkill(member.client, {
        owner: { scope: "project", id: projectId },
        name: "member-written",
        description: "should never land",
        body: "nope",
      }),
    ).rejects.toThrow(/row-level security/);

    const stillOne = await listAiSkills(owner.client, { scope: "project", id: projectId });
    expect(stillOne.map((s) => s.name)).toEqual(["opening-a-pr"]);
  });

  it("a non-member sees zero skills", async () => {
    expect(await listAiSkills(outsider.client, { scope: "project", id: projectId })).toEqual([]);
  });

  // Postgres does not raise on a DELETE the USING clause filters out — it matches zero rows
  // and reports success. deleteAiSkill turns that empty result into a throw, so the
  // refusal reaches the editor instead of looking like a dropped row.
  it("a member's delete is refused and surfaces as a throw", async () => {
    await expect(
      deleteAiSkill(member.client, { scope: "project", id: projectId }, "opening-a-pr"),
    ).rejects.toThrow(/was not deleted/);

    const survived = await listAiSkills(owner.client, { scope: "project", id: projectId });
    expect(survived.map((s) => s.name)).toEqual(["opening-a-pr"]);
  });

  it("the owner's delete removes the skill", async () => {
    await expect(
      deleteAiSkill(owner.client, { scope: "project", id: projectId }, "opening-a-pr"),
    ).resolves.toBeUndefined();
    expect(await listAiSkills(owner.client, { scope: "project", id: projectId })).toEqual([]);
  });

  // ── the «ШІ-команда» tables ──────────────────────────────────────────────────
  // ai_agent_skills / ai_agents / ai_triggers / ai_trigger_skills all carry the same policy
  // matrix as ai_skills — members read, the workspace owner writes — now expressed through
  // ai_can_read / ai_can_write over the owner triad. These cases exist to prove the tables
  // carry it, not to re-prove the shape. Placed before the workspace-membership tests below
  // because the last of those ends with `member` removed from the workspace, which would make
  // every read here vacuous.
  it("the workspace owner can write an agent's sequence, its instruction and a trigger", async () => {
    await setAiAgentSkills(owner.client, { scope: "project", id: projectId }, "review", ["how-we-review"]);
    const assignments = await listAiAgentSkills(owner.client, { scope: "project", id: projectId });
    expect(assignments).toEqual([
      { owner: { scope: "project", id: projectId }, agentId: "review", skillName: "how-we-review", position: 0 },
    ]);

    const override = await upsertAiAgent(owner.client, {
      owner: { scope: "project", id: projectId },
      agentId: "review",
      instruction: "Дивись лише на те, що змінилось.",
    });
    expect(override.instruction).toBe("Дивись лише на те, що змінилось.");

    const trigger = await upsertAiTrigger(owner.client, {
      owner: { scope: "project", id: projectId },
      slug: "env-guard",
      label: "  Нова env-змінна  ",
      source: "thinking",
      pattern: "нову env|new env var",
      action: "prompt",
      instruction: "Спитай, куди прописати змінну.",
      agentId: "",
      mode: "remind",
      repeat: "once",
    });
    // upsertAiTrigger trims the label and defaults `enabled`; an omitted glob list is stored
    // as NULL and read back as [], which is the normalisation the whole UI relies on. An
    // empty agentId is stored as the NULL the 'prompt' check constraint demands. The surrogate
    // id is what the child sequence and the delete are addressed by; the slug is the operator's.
    expect(trigger.label).toBe("Нова env-змінна");
    expect(trigger.enabled).toBe(true);
    expect(trigger.pathGlobs).toEqual([]);
    expect(trigger.agentId).toBe("");
    expect(trigger.slug).toBe("env-guard");
    envGuardTriggerId = trigger.id;
  });

  // The point of the rework: a trigger delivers a SEQUENCE, and the order is the operator's
  // — so it must survive a round trip, and rewriting it must not leave the dropped name. The
  // sequence is addressed by the trigger's surrogate id.
  it("a trigger's skill sequence round-trips in order and is replaced wholesale", async () => {
    await setAiTriggerSkills(owner.client, envGuardTriggerId, ["how-we-add-env", "opening-a-pr"]);
    let triggers = await listAiTriggers(owner.client, { scope: "project", id: projectId });
    expect(triggers[0]?.skills).toEqual(["how-we-add-env", "opening-a-pr"]);

    await setAiTriggerSkills(owner.client, envGuardTriggerId, ["opening-a-pr"]);
    triggers = await listAiTriggers(owner.client, { scope: "project", id: projectId });
    expect(triggers[0]?.skills).toEqual(["opening-a-pr"]);
  });

  // ai_team_touch() owns both audit columns on every one of the five tables, so a writer
  // cannot be forged and an edit cannot be backdated. The assignment tables do not expose
  // the columns in their typed surface, so those checks read them straight off the table.
  it("ai_team_touch stamps updated_by and updated_at on the ШІ-команда tables", async () => {
    const assignment = await owner.client
      .from("ai_agent_skills")
      .select("updated_at, updated_by")
      .eq("project_id", projectId)
      .eq("agent_id", "review")
      .eq("skill_name", "how-we-review")
      .single();
    expect(assignment.error).toBeNull();
    expect(assignment.data?.updated_by).toBe(owner.id);
    expect(Date.parse(assignment.data?.updated_at as string)).not.toBeNaN();

    // The child hangs off the trigger's surrogate id, not the project.
    const triggerSkill = await owner.client
      .from("ai_trigger_skills")
      .select("updated_at, updated_by")
      .eq("trigger_id", envGuardTriggerId)
      .eq("skill_name", "opening-a-pr")
      .single();
    expect(triggerSkill.error).toBeNull();
    expect(triggerSkill.data?.updated_by).toBe(owner.id);

    const trigger = await owner.client
      .from("ai_triggers")
      .select("updated_at, updated_by")
      .eq("id", envGuardTriggerId)
      .single();
    expect(trigger.error).toBeNull();
    expect(trigger.data?.updated_by).toBe(owner.id);
    expect(Date.parse(trigger.data?.updated_at as string)).not.toBeNaN();

    const [override] = await listAiAgents(owner.client, { scope: "project", id: projectId });
    expect(override?.updatedBy).toBe(owner.id);
    expect(Date.parse(override?.updatedAt as string)).not.toBeNaN();
  });

  it("a member reads the project's agent sequences, instructions and triggers", async () => {
    const assignments = await listAiAgentSkills(member.client, { scope: "project", id: projectId });
    expect(assignments.map((a) => `${a.agentId}/${a.skillName}`)).toEqual(["review/how-we-review"]);

    expect((await listAiAgents(member.client, { scope: "project", id: projectId })).map((a) => a.agentId)).toEqual([
      "review",
    ]);

    const triggers = await listAiTriggers(member.client, { scope: "project", id: projectId });
    expect(triggers.map((t) => t.slug)).toEqual(["env-guard"]);
    expect(triggers[0]?.source).toBe("thinking");
    expect(triggers[0]?.instruction).toBe("Спитай, куди прописати змінну.");
    expect(triggers[0]?.skills).toEqual(["opening-a-pr"]);
  });

  // The configuration a session launches with is the workspace owner's call: a member reads
  // it and runs under it, but cannot change who does what, with what instruction.
  it("a member cannot write or delete an assignment, an instruction or a trigger", async () => {
    await expect(
      setAiAgentSkills(member.client, { scope: "project", id: projectId }, "plan", ["member-written"]),
    ).rejects.toThrow(/row-level security|violates/);

    await expect(
      upsertAiAgent(member.client, { owner: { scope: "project", id: projectId }, agentId: "plan", instruction: "не моє" }),
    ).rejects.toThrow(/row-level security|violates/);

    await expect(
      upsertAiTrigger(member.client, {
        owner: { scope: "project", id: projectId },
        slug: "member-written",
        label: "should never land",
        source: "operator",
        pattern: "anything",
        action: "prompt",
        instruction: "нічого",
        agentId: "",
        mode: "remind",
        repeat: "once",
      }),
    ).rejects.toThrow(/row-level security|violates/);

    // A refused DELETE matches zero rows and reports success; both modules turn that empty
    // result into a throw, which is the only thing that makes the refusal visible.
    await expect(deleteAiAgent(member.client, { scope: "project", id: projectId }, "review")).rejects.toThrow(
      /was not reset/,
    );
    await expect(deleteAiTrigger(member.client, envGuardTriggerId)).rejects.toThrow(/was not deleted/);

    // A refused replace-all has no `.select()` to fall back on — the delete half matches
    // nothing and reports success — so what proves nothing moved is the owner's own read.
    const assignments = await listAiAgentSkills(owner.client, { scope: "project", id: projectId });
    expect(assignments.map((a) => a.skillName)).toEqual(["how-we-review"]);
    const triggers = await listAiTriggers(owner.client, { scope: "project", id: projectId });
    expect(triggers.map((t) => t.slug)).toEqual(["env-guard"]);
    expect(triggers[0]?.skills).toEqual(["opening-a-pr"]);
  });

  it("a non-member sees zero assignments, zero instructions and zero triggers", async () => {
    expect(await listAiAgentSkills(outsider.client, { scope: "project", id: projectId })).toEqual([]);
    expect(await listAiAgents(outsider.client, { scope: "project", id: projectId })).toEqual([]);
    expect(await listAiTriggers(outsider.client, { scope: "project", id: projectId })).toEqual([]);
  });

  // A child omp process cannot call back into Kermanych, so a trigger that RUNS AN AGENT is
  // only meaningful when Kermanych itself matched it — that is, `source: 'operator'` — and
  // it is nothing at all without an agent id. The editor blocks both; these constraints are
  // what make it true for psql and for a direct PostgREST call.
  it("an agent-action trigger needs an operator source and an agent id", async () => {
    await expect(
      upsertAiTrigger(owner.client, {
        owner: { scope: "project", id: projectId },
        slug: "bad-agent",
        label: "агент із думок",
        source: "thinking",
        pattern: "щось",
        action: "agent",
        agentId: "review",
        mode: "remind",
        repeat: "once",
      }),
    ).rejects.toThrow(/ai_triggers_agent_action/);

    await expect(
      upsertAiTrigger(owner.client, {
        owner: { scope: "project", id: projectId },
        slug: "agent-nobody",
        label: "агент без агента",
        source: "operator",
        pattern: "щось",
        action: "agent",
        agentId: "",
        mode: "remind",
        repeat: "once",
      }),
    ).rejects.toThrow(/ai_triggers_agent_action/);

    const operatorSourced = await upsertAiTrigger(owner.client, {
      owner: { scope: "project", id: projectId },
      slug: "good-agent",
      label: "агент від оператора",
      source: "operator",
      pattern: "перевір",
      action: "agent",
      agentId: "review",
      mode: "interrupt",
      repeat: "after-gap",
      pathGlobs: ["apps/api/**"],
    });
    expect(operatorSourced.action).toBe("agent");
    expect(operatorSourced.agentId).toBe("review");
    expect(operatorSourced.pathGlobs).toEqual(["apps/api/**"]);

    await expect(deleteAiTrigger(owner.client, operatorSourced.id)).resolves.toBeUndefined();
  });

  // The sequence hangs off the trigger by its surrogate id: dropping the trigger must not
  // leave its skills behind as rows nothing can reach or delete.
  it("deleting a trigger cascades its skill sequence away", async () => {
    await expect(deleteAiTrigger(owner.client, envGuardTriggerId)).resolves.toBeUndefined();
    const orphans = await owner.client
      .from("ai_trigger_skills")
      .select("skill_name")
      .eq("trigger_id", envGuardTriggerId);
    expect(orphans.error).toBeNull();
    expect(orphans.data).toEqual([]);
  });

  // handle_new_workspace() is the mirror of the retired handle_new_project(): the
  // creator is owner AND first member in one round trip.
  it("handle_new_workspace inserts the owner's membership row", async () => {
    const { data, error } = await owner.client
      .from("workspace_members")
      .select("workspace_id, user_id, role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", owner.id)
      .single();
    expect(error).toBeNull();
    expect(data?.role).toBe("owner");
  });

  // The `owner_id = auth.uid() or` disjunct in workspaces_select_member is
  // load-bearing: INSERT … RETURNING evaluates the SELECT policy for the new row
  // BEFORE the AFTER-INSERT trigger has written the membership row.
  it("createWorkspace().select() returns the row it just inserted", async () => {
    const fresh = await owner.client
      .from("workspaces")
      .insert({ name: "returning-check", owner_id: owner.id })
      .select("id, name")
      .single();
    expect(fresh.error).toBeNull();
    expect(fresh.data?.name).toBe("returning-check");
  });

  it("a non-member sees no workspaces", async () => {
    const { data, error } = await outsider.client
      .from("workspaces")
      .select("id")
      .eq("id", workspaceId);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  // No INSERT policy AND no INSERT grant: the rpc and the trigger are the only
  // writers, so nobody can forge a row with role='owner' or a user_id that never
  // agreed to anything.
  it("nobody can insert a workspace member directly, not even the owner", async () => {
    const ownerTry = await owner.client
      .from("workspace_members")
      .insert({ workspace_id: workspaceId, user_id: member.id, role: "developer" });
    expect(ownerTry.error?.code).toBe("42501");

    const outsiderTry = await outsider.client
      .from("workspace_members")
      .insert({ workspace_id: workspaceId, user_id: outsider.id, role: "developer" });
    expect(outsiderTry.error?.code).toBe("42501");
  });

  // NULL, not an exception, which would roll back the attempt's row in the limit's ledger. PostgREST
  // renders a NULL of a composite type as an object of nulls.
  it("an email with no account gets a NULL membership, which inviteMember turns into the refusal", async () => {
    const { data, error } = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: "nobody@kermanych.test",
    });
    expect(error).toBeNull();
    expect(data).toEqual({ workspace_id: null, user_id: null, role: null, added_at: null });
    await expect(inviteMember(owner.client, workspaceId, "nobody@kermanych.test")).rejects.toThrow(
      "no Kermanych account for nobody@kermanych.test",
    );
  });

  it("invite_workspace_member refuses a blank address before looking anything up", async () => {
    const { error } = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: "   ",
    });
    expect(error?.message).toMatch(/email is required/);
  });

  it("invite_workspace_member refuses a plain member and accepts the owner", async () => {
    const added = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: member.email,
    });
    expect(added.error).toBeNull();
    // Guarded rather than cast through, mirroring inviteMember() in src/projects.ts: if
    // the rpc's `do nothing` re-select fallback ever regressed to null, this fails with
    // a readable assertion instead of a TypeError.
    const addedRow = added.data as { user_id: string } | null;
    expect(addedRow).not.toBeNull();
    expect(addedRow?.user_id).toBe(member.id);

    // Requirement 2: inviting is OWNER-only here, unlike the project-level rule it
    // replaces — one invitation now opens every project in the workspace.
    const memberTry = await member.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: outsider.email,
    });
    expect(memberTry.error?.message).toMatch(/only the workspace owner can invite/);
  });

  // Requirement 2's actual payload, and the only test that exercises the
  // `is_workspace_member` disjunct of workspaces_select_member: the owner path
  // short-circuits on owner_id, so without this the disjunct is dead code as far as
  // the suite knows.
  it("an invited member reads the workspace and its roster; an outsider reads neither", async () => {
    const seen = await member.client.from("workspaces").select("id").eq("id", workspaceId);
    expect(seen.error).toBeNull();
    expect(seen.data).toHaveLength(1);

    const roster = await member.client
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId);
    expect(roster.error).toBeNull();
    expect((roster.data ?? []).map((r) => r.user_id).sort()).toEqual([member.id, owner.id].sort());

    const denied = await outsider.client
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId);
    expect(denied.error).toBeNull();
    expect(denied.data).toEqual([]);
  });

  it("re-inviting the same person is an idempotent no-op", async () => {
    // The "already a member" precondition is established here rather than inherited
    // from the test above, so this holds under `.only` and under reordering: the
    // composite primary key makes a duplicate row impossible, so the proof is that a
    // SECOND invite still succeeds and reports the existing row instead of raising.
    const first = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: member.email,
    });
    expect(first.error).toBeNull();

    const again = await owner.client.rpc("invite_workspace_member", {
      p_workspace_id: workspaceId,
      p_email: member.email,
    });
    expect(again.error).toBeNull();
    const againRow = again.data as { user_id: string } | null;
    expect(againRow).not.toBeNull();
    expect(againRow?.user_id).toBe(member.id);

    const { data } = await owner.client
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId)
      .eq("user_id", member.id);
    expect(data).toHaveLength(1);
  });

  // set_workspace_member_role is the ONLY writer of workspace_members.role: the table
  // has no UPDATE grant (20260901100000_workspace_member_roles.sql), so this rpc's
  // owner check IS the authorization surface.
  it("the owner sets a member's role, and it round-trips through the roster", async () => {
    const toManager = await owner.client.rpc("set_workspace_member_role", {
      p_workspace_id: workspaceId,
      p_user_id: member.id,
      p_role: "manager",
    });
    expect(toManager.error).toBeNull();
    expect((toManager.data as { role: string } | null)?.role).toBe("manager");

    const seen = await owner.client
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", member.id)
      .single();
    expect(seen.data?.role).toBe("manager");

    // Restore the fixture's default so later tests see `member` as they expect.
    const back = await owner.client.rpc("set_workspace_member_role", {
      p_workspace_id: workspaceId,
      p_user_id: member.id,
      p_role: "developer",
    });
    expect(back.error).toBeNull();
  });

  it("a plain member cannot change roles", async () => {
    const denied = await member.client.rpc("set_workspace_member_role", {
      p_workspace_id: workspaceId,
      p_user_id: member.id,
      p_role: "manager",
    });
    expect(denied.error?.message).toMatch(/only the workspace owner can change roles/);
  });

  it("the owner's own seat cannot be re-roled", async () => {
    const denied = await owner.client.rpc("set_workspace_member_role", {
      p_workspace_id: workspaceId,
      p_user_id: owner.id,
      p_role: "manager",
    });
    expect(denied.error?.message).toMatch(/owner keeps the owner role/);
  });

  it("owner cannot be handed out as a role", async () => {
    const denied = await owner.client.rpc("set_workspace_member_role", {
      p_workspace_id: workspaceId,
      p_user_id: member.id,
      p_role: "owner",
    });
    expect(denied.error?.message).toMatch(/role must be manager or developer/);
  });

  it("workspaces_insert_own refuses a forged owner_id", async () => {
    const forged = await member.client
      .from("workspaces")
      .insert({ name: "forged", owner_id: owner.id })
      .select("id")
      .single();
    expect(forged.error?.code).toBe("42501");
  });

  // Several things assume the owner is always a member, so the owner's seat is the one
  // row their own delete policy must refuse. There is no way back if it goes: no INSERT
  // grant, and the invite rpc would re-seat them as 'developer'. The other half of the
  // policy — that the owner CAN unseat someone else — is the test immediately below.
  it("the owner cannot delete their own seat", async () => {
    await owner.client
      .from("workspace_members")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("user_id", owner.id);
    const still = await owner.client
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", owner.id)
      .single();
    expect(still.error).toBeNull();
    expect(still.data?.role).toBe("owner");
  });

  // Removing SOMEONE ELSE is the owner's; a plain member's delete matches zero rows and does not
  // error. Last among the tests that involve `member`, because it ends with `member` removed.
  it("only the owner removes another member", async () => {
    const colleague = await makeUser("colleague");
    await inviteMember(owner.client, workspaceId, colleague.email);
    for (const seat of [member.id, owner.id]) {
      const tried = await colleague.client
        .from("workspace_members")
        .delete()
        .eq("workspace_id", workspaceId)
        .eq("user_id", seat);
      expect(tried.error).toBeNull();
    }
    const still = (await listMembers(owner.client, workspaceId)).map((m) => m.userId);
    expect(still.sort()).toEqual([owner.id, member.id, colleague.id].sort());

    await owner.client
      .from("workspace_members")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("user_id", member.id);
    const gone = await owner.client
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId)
      .eq("user_id", member.id);
    expect(gone.data).toEqual([]);
  });

  it("a member leaves by themselves and no longer sees the workspace's projects", async () => {
    const leaver = await makeUser("leaver");
    await inviteMember(owner.client, workspaceId, leaver.email);
    expect((await listProjects(leaver.client)).map((p) => p.id)).toContain(projectId);

    await leaveWorkspace(leaver.client, workspaceId);

    expect((await listMembers(owner.client, workspaceId)).map((m) => m.userId)).not.toContain(leaver.id);
    expect(await listProjects(leaver.client)).toEqual([]);
  });

  it("the owner cannot leave: the seat stays and leaveWorkspace throws", async () => {
    await expect(leaveWorkspace(owner.client, workspaceId)).rejects.toThrow("refused to leave the workspace");
    expect((await listMembers(owner.client, workspaceId)).map((m) => m.userId)).toContain(owner.id);
  });

  // Its own inviter: the limit is per user, and the fixture's owner invites all over this file.
  it("the 21st invitation attempt within an hour is refused, hits and misses together, in any workspace", async () => {
    const inviter = await makeUser("inviter");
    const makeWorkspace = async (name: string): Promise<string> => {
      const ws = await inviter.client.from("workspaces").insert({ name, owner_id: inviter.id }).select("id").single();
      if (ws.error) throw ws.error;
      return ws.data.id as string;
    };
    const first = await makeWorkspace("limit-1");
    const attempt = async (ws: string, email: string) =>
      (await inviter.client.rpc("invite_workspace_member", { p_workspace_id: ws, p_email: email })).error?.message;

    expect(await attempt(first, outsider.email)).toBeUndefined();
    expect(await attempt(first, outsider.email)).toBeUndefined();
    // Sent together: none may slip past the count of the others.
    const burst = await Promise.all(Array.from({ length: 22 }, (_, i) => attempt(first, `nobody-${i}@kermanych.test`)));
    expect(burst.filter((m) => m === undefined)).toHaveLength(18);
    expect(burst.filter((m) => m === "invite_rate_limited")).toHaveLength(4);

    expect(await attempt(await makeWorkspace("limit-2"), outsider.email)).toBe("invite_rate_limited");
    // Another user's invitations are not held back by it.
    await expect(inviteMember(owner.client, workspaceId, outsider.email)).resolves.toMatchObject({ userId: outsider.id });
    await leaveWorkspace(outsider.client, workspaceId);
  });

  it("no client reads or writes the ledger of invitation attempts", async () => {
    const ledger = () => owner.client.from("workspace_invite_attempts");
    expect((await ledger().select("*")).error?.code).toBe("42501");
    expect((await ledger().insert({ inviter_id: outsider.id })).error?.code).toBe("42501");
    expect((await ledger().delete().eq("inviter_id", owner.id)).error?.code).toBe("42501");
  });

  // The one place the TypeScript column contract meets the real database. Everything
  // else in packages/cloud is unit-tested against a hand-rolled fake, so a typo in
  // PROJECT_COLUMNS, MEMBER_COLUMNS or a mapper would otherwise ship green — there is no
  // generated Database type to catch it.
  it("the typed project and member surfaces round-trip against the real schema", async () => {
    const created = await createProject(owner.client, { name: "typed-surface", workspaceId });
    expect(created.workspaceId).toBe(workspaceId);
    expect(created).not.toHaveProperty("ownerId");
    expect(created.carryFiles).toEqual([".env"]);

    const listed = (await listProjects(owner.client)).find((p) => p.id === created.id);
    expect(listed?.workspaceId).toBe(workspaceId);

    const moved = await patchProject(owner.client, created.id, { name: "typed-surface-2" });
    expect(moved.name).toBe("typed-surface-2");

    // Exercises MEMBER_COLUMNS and its profiles(...) embed, which no other test issues.
    const roster = await listMembers(owner.client, workspaceId);
    expect(roster.every((m) => m.workspaceId === workspaceId)).toBe(true);

    // `profile` is the ONLY field that comes from the profiles(...) embed in
    // MEMBER_COLUMNS. Without this assertion a dropped or misspelled embed leaves it
    // undefined and every other assertion here still passes — which is the exact gap
    // this test exists to close. makeUser mints user_metadata.user_name as
    // `owner-<stamp>` and handle_new_user() copies it into profiles.github_username, so
    // the value is guaranteed non-empty.
    const ownerSeat = roster.find((m) => m.userId === owner.id);
    expect(ownerSeat?.role).toBe("owner");
    expect(ownerSeat?.profile?.githubUsername).toMatch(/^owner-/);
  });

  // ── the Jira mirror ─────────────────────────────────────────────────────────
  // Its own workspace: the fixture one has shed `member` by the time this block runs
  // (the removal test above), and the mirror's whole policy story is «owner manages the
  // integration row, any member writes the mirror» — both roles must exist to test it.
  describe("jira mirror", () => {
    let jiraWs: string;
    let integrationId: string;

    beforeAll(async () => {
      const ws = await owner.client
        .from("workspaces")
        .insert({ name: "rls-jira-ws", owner_id: owner.id })
        .select()
        .single();
      if (ws.error) throw ws.error;
      jiraWs = ws.data.id as string;
      const seated = await owner.client.rpc("invite_workspace_member", {
        p_workspace_id: jiraWs,
        p_email: member.email,
      });
      if (seated.error) throw seated.error;
    }, 30_000);

    it("a member cannot connect the integration; the owner can", async () => {
      const refused = await member.client.from("workspace_jira_integrations").insert({
        workspace_id: jiraWs,
        site_url: "https://x.atlassian.net",
        jira_project_key: "KAN",
        board_id: 1,
        board_name: "KAN board",
      });
      // Either spelling of an RLS refusal (42501 or a policy message) — the row must not land.
      expect(refused.error).not.toBeNull();

      const connected = await upsertJiraIntegration(owner.client, {
        workspaceId: jiraWs,
        siteUrl: "https://x.atlassian.net",
        projectKey: "KAN",
        boardId: 1,
        boardName: "KAN board",
      });
      integrationId = connected.id;
      expect(connected.workspaceId).toBe(jiraWs);
      // The touch trigger owns provenance: connected_by is the caller, never a claim.
      expect(connected.connectedBy).toBe(owner.id);
    });

    it("a member reads the workspace's boards; an outsider sees nothing", async () => {
      expect((await listJiraIntegrations(member.client, jiraWs)).map((i) => i.id)).toEqual([integrationId]);
      expect((await getJiraIntegrationById(member.client, integrationId))?.id).toBe(integrationId);
      expect(await listJiraIntegrations(outsider.client, jiraWs)).toEqual([]);
      expect(await getJiraIntegrationById(outsider.client, integrationId)).toBeUndefined();
    });

    it("a workspace holds several boards; re-connecting one updates it in place", async () => {
      // A DIFFERENT board is a second row…
      const second = await upsertJiraIntegration(owner.client, {
        workspaceId: jiraWs,
        siteUrl: "https://x.atlassian.net",
        projectKey: "OPS",
        boardId: 2,
        boardName: "OPS board",
      });
      expect(second.id).not.toBe(integrationId);
      expect((await listJiraIntegrations(member.client, jiraWs)).map((i) => i.boardId).sort()).toEqual([1, 2]);
      // …re-connecting the SAME board (by workspace+board_id) updates rather than twins it.
      const again = await upsertJiraIntegration(owner.client, {
        workspaceId: jiraWs,
        siteUrl: "https://x.atlassian.net",
        projectKey: "OPS",
        boardId: 2,
        boardName: "OPS renamed",
      });
      expect(again.id).toBe(second.id);
      expect(again.boardName).toBe("OPS renamed");
      // Leave the workspace with only the original board for the disconnect test below.
      await deleteJiraIntegration(owner.client, second.id);
    });

    it("any member writes the mirror; an outsider cannot read it", async () => {
      await replaceJiraColumns(member.client, integrationId, jiraWs, [
        { position: 0, name: "To Do", statusIds: ["1"] },
      ]);
      await upsertJiraIssues(member.client, [
        {
          integrationId,
          workspaceId: jiraWs,
          issueId: "10001",
          key: "KAN-1",
          summary: "mirrored",
          descriptionHtml: "",
          typeName: "Task",
          typeIcon: "",
          priorityName: "",
          priorityIcon: "",
          labels: ["a"],
          originalEstimate: "",
          timeSpent: "",
          remainingEstimate: "",
          originalEstimateSeconds: 0,
          timeSpentSeconds: 0,
          remainingEstimateSeconds: 0,
          startDate: "",
          dueDate: "2026-09-30",
          statusId: "1",
          statusName: "To Do",
          statusCategory: "new",
          jiraUpdatedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);

      const mine = await listJiraIssues(member.client, integrationId);
      expect(mine.map((i) => i.key)).toEqual(["KAN-1"]);
      // toJiraIssueRow never carries the binding — the columns must still be null.
      expect(mine[0]).not.toHaveProperty("taskId");

      expect(await listJiraIssues(outsider.client, integrationId)).toEqual([]);
      expect(await listJiraColumns(outsider.client, integrationId)).toEqual([]);
    });

    it("the sync lease admits one taker per staleness window", async () => {
      await ensureJiraSyncState(member.client, integrationId, jiraWs);
      expect(await takeJiraSyncLease(member.client, integrationId, 25_000)).toBe(true);
      // Fresh stamp: the immediate second take loses without an error.
      expect(await takeJiraSyncLease(owner.client, integrationId, 25_000)).toBe(false);
      // A zero window makes the stamp instantly stale again.
      expect(await takeJiraSyncLease(owner.client, integrationId, 0)).toBe(true);
    });

    it("tasks.jira_key round-trips through the typed surface", async () => {
      const project = await owner.client
        .from("projects")
        .insert({ name: "rls-jira-project", workspace_id: jiraWs })
        .select()
        .single();
      if (project.error) throw project.error;
      const shadow = await createTask(owner.client, {
        projectId: project.data.id as string,
        title: "KAN-1 — mirrored",
        createdBy: owner.id,
        jiraKey: "KAN-1",
      });
      expect(shadow.jiraKey).toBe("KAN-1");
      expect((await getTask(owner.client, shadow.id))?.jiraKey).toBe("KAN-1");
    });

    it("disconnecting cascades the whole mirror away", async () => {
      // Member cannot disconnect…
      await deleteJiraIntegration(member.client, integrationId);
      expect((await getJiraIntegrationById(member.client, integrationId))?.id).toBe(integrationId);
      // …the owner can, and the cascade sweeps columns and issues with the row.
      await deleteJiraIntegration(owner.client, integrationId);
      expect(await getJiraIntegrationById(owner.client, integrationId)).toBeUndefined();
      expect(await listJiraIssues(owner.client, integrationId)).toEqual([]);
    });
  });

  // ── the risk register ───────────────────────────────────────────────────────
  // Its own workspace with all three roles seated: the register is the owner's and the
  // managers' (20261103090000_workspace_risks_managers.sql), and a developer must read no row,
  // no history, and write nothing — through PostgREST directly, not just through the ui.
  describe("risk register", () => {
    let riskWs: string;
    let manager: TestUser;
    let developer: TestUser;
    let riskId: string;

    const risk = {
      kind: "threat",
      category: "vendor",
      cause: "shared sandbox",
      event: "testing is blocked",
      consequence: "UAT slips",
      probability: 4,
      impact: 4,
      response: "reduce",
      responseActions: "a dedicated tenant",
    } as const;

    beforeAll(async () => {
      manager = await makeUser("risk-manager");
      developer = await makeUser("risk-developer");
      const ws = await owner.client
        .from("workspaces")
        .insert({ name: "rls-risk-ws", owner_id: owner.id })
        .select()
        .single();
      if (ws.error) throw ws.error;
      riskWs = ws.data.id as string;
      for (const u of [manager, developer]) {
        const seated = await owner.client.rpc("invite_workspace_member", { p_workspace_id: riskWs, p_email: u.email });
        if (seated.error) throw seated.error;
      }
      const promoted = await owner.client.rpc("set_workspace_member_role", {
        p_workspace_id: riskWs,
        p_user_id: manager.id,
        p_role: "manager",
      });
      if (promoted.error) throw promoted.error;
    }, 30_000);

    it("the owner and a manager file and read risks", async () => {
      const filed = await createWorkspaceRisk(owner.client, { workspaceId: riskWs, ...risk });
      riskId = filed.id;
      await createWorkspaceRisk(manager.client, { workspaceId: riskWs, ...risk, event: "the vendor folds" });

      expect((await listWorkspaceRisks(manager.client, riskWs)).map((r) => r.code).sort()).toEqual(["R-001", "R-002"]);
      expect(await listRiskEvents(manager.client, riskId)).toHaveLength(1);
    });

    it("a developer reads no risk and no history", async () => {
      expect(await listWorkspaceRisks(developer.client, riskWs)).toEqual([]);
      expect(await listRiskEvents(developer.client, riskId)).toEqual([]);
    });

    it("a developer can neither file nor edit a risk", async () => {
      await expect(createWorkspaceRisk(developer.client, { workspaceId: riskWs, ...risk })).rejects.toThrow(
        /row-level security|violates/,
      );
      // An update the policy hides matches no row; the proof is the row as the owner reads it.
      await developer.client.from("workspace_risks").update({ event: "rewritten" }).eq("id", riskId);
      const rows = await listWorkspaceRisks(owner.client, riskWs);
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.id === riskId)?.event).toBe(risk.event);
    });
  });

  // docs/specs/2026-11-13-feedback-form.md: insert-only for the author, screenshots in the
  // author's own folder, 10 reports per user per hour.
  describe("app feedback", () => {
    const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

    it("a report with a screenshot lands, and its author cannot read it back", async () => {
      await sendFeedback(member.client, member.id, { kind: "bug", message: "Кнопка не працює", appVersion: "1.2.0", client: "web", screen: "agents" }, [png("shot.png")]);

      const own = await member.client.from("app_feedback").select("id");
      expect(own.error?.code).toBe("42501");

      const rows = await admin.from("app_feedback").select("kind, message, image_paths, app_version, screen").eq("user_id", member.id);
      expect(rows.error).toBeNull();
      expect(rows.data).toHaveLength(1);
      const row = rows.data?.[0] as { kind: string; message: string; image_paths: string[]; app_version: string; screen: string };
      expect([row.kind, row.message, row.app_version, row.screen]).toEqual(["bug", "Кнопка не працює", "1.2.0", "agents"]);
      expect(row.image_paths).toHaveLength(1);
      expect(row.image_paths[0]?.startsWith(`${member.id}/`)).toBe(true);
      const object = await admin.storage.from(FEEDBACK_IMAGE_BUCKET).download(row.image_paths[0] ?? "");
      expect(object.error).toBeNull();
    });

    it("diagnostics land with the report, up to 32 KB; Telegram hears only that they exist", async () => {
      const sender = await makeUser("diagnostics");
      await sendFeedback(sender.client, sender.id, { kind: "bug", message: "Не стартує", diagnostics: "secret-looking log line" });
      await sendFeedback(sender.client, sender.id, { kind: "bug", message: "Без журналу" });
      // Two bytes per letter: the limit is in bytes.
      await expect(sendFeedback(sender.client, sender.id, { kind: "bug", message: "x", diagnostics: "ї".repeat(16_385) })).rejects.toThrow("check constraint");

      const rows = await admin.from("app_feedback").select("message, diagnostics").eq("user_id", sender.id).order("message");
      expect(rows.data).toEqual([
        { message: "Без журналу", diagnostics: null },
        { message: "Не стартує", diagnostics: "secret-looking log line" },
      ]);
    });

    it("a forged author and an anonymous insert are refused", async () => {
      const forged = await member.client.from("app_feedback").insert({ kind: "bug", message: "x", user_id: outsider.id });
      expect(forged.error?.code).toBe("42501");

      const anon = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
      const anonymous = await anon.from("app_feedback").insert({ kind: "bug", message: "x" });
      expect(anonymous.error?.code).toBe("42501");
    });

    it("a screenshot cannot land in another user's folder", async () => {
      const upload = await member.client.storage.from(FEEDBACK_IMAGE_BUCKET).upload(`${outsider.id}/x.png`, png("x.png"));
      expect(upload.error).not.toBeNull();
    });

    it("the eleventh report within an hour is refused, also with a back-dated created_at", async () => {
      const sender = await makeUser("feedback");
      for (let i = 0; i < 10; i += 1) {
        await sendFeedback(sender.client, sender.id, { kind: "other", message: `report ${i}` });
      }
      await expect(sendFeedback(sender.client, sender.id, { kind: "other", message: "one more" })).rejects.toBeInstanceOf(
        FeedbackRateLimitedError,
      );
      const backDated = await sender.client
        .from("app_feedback")
        .insert({ kind: "other", message: "from the past", created_at: "2000-01-01T00:00:00Z" });
      expect(backDated.error?.message).toContain("feedback_rate_limited");
    });
  });

  describe("nail game", () => {
    it("ranks a workspace's members only, best first, and only for a member", async () => {
      // Its own workspace: earlier tests move `member` in and out of the fixture's.
      const ws = await owner.client.from("workspaces").insert({ name: "nails-ws", owner_id: owner.id }).select().single();
      if (ws.error) throw ws.error;
      const nailsWs = ws.data.id as string;
      const seated = await owner.client.rpc("invite_workspace_member", { p_workspace_id: nailsWs, p_email: member.email });
      if (seated.error) throw seated.error;

      await submitNailGameScore(owner.client, 30);
      await submitNailGameScore(member.client, 12);
      await submitNailGameScore(outsider.client, 50);

      const board = await nailGameLeaderboard(member.client, { workspaceId: nailsWs });
      expect(board.map((r) => [r.place, r.userId, r.bestScore, r.players])).toEqual([
        [1, owner.id, 30, 2],
        [2, member.id, 12, 2],
      ]);
      expect(board[0]?.githubUsername?.startsWith("owner-")).toBe(true);

      // Outside the top `limit`, the caller's own row still comes back, with its place.
      const top1 = await nailGameLeaderboard(member.client, { workspaceId: nailsWs, limit: 1 });
      expect(top1.map((r) => [r.place, r.userId])).toEqual([
        [1, owner.id],
        [2, member.id],
      ]);

      expect(await nailGameLeaderboard(outsider.client, { workspaceId: nailsWs })).toEqual([]);
      const everyone = await nailGameLeaderboard(outsider.client, { limit: 50 });
      expect(everyone.some((r) => r.userId === outsider.id && r.bestScore === 50)).toBe(true);
    });

    it("a second score within a round's length is refused, also back-dated", async () => {
      const player = await makeUser("nails");
      await submitNailGameScore(player.client, 7);
      await expect(submitNailGameScore(player.client, 8)).rejects.toBeInstanceOf(NailGameTooSoonError);
      const backDated = await player.client
        .from("nail_game_scores")
        .insert({ score: 9, created_at: "2000-01-01T00:00:00Z" });
      expect(backDated.error?.message).toContain("nail_game_too_soon");
    });

    it("the table is insert-only, as yourself, within the score bound", async () => {
      const player = await makeUser("nails-forge");
      const read = await player.client.from("nail_game_scores").select("id");
      expect(read.error?.code).toBe("42501");

      // At someone who has not played: the trigger runs before the policy and would refuse a
      // recent player as «too soon» instead.
      const victim = await makeUser("nails-victim");
      const forged = await player.client.from("nail_game_scores").insert({ score: 5, user_id: victim.id });
      expect(forged.error?.code).toBe("42501");

      const tooHigh = await player.client.from("nail_game_scores").insert({ score: 401 });
      expect(tooHigh.error?.code).toBe("23514");

      const anon = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
      const anonymous = await anon.from("nail_game_scores").insert({ score: 5 });
      expect(anonymous.error?.code).toBe("42501");
      const anonBoard = await anon.rpc("nail_game_leaderboard", { p_workspace: null, p_limit: 10 });
      expect(anonBoard.error?.code).toBe("42501");
    });
  });

  // docs/specs/2026-11-23-lounge-multiplayer.md, decision 1: private channels, workspace members only.
  describe("lounge realtime", () => {
    const me = (u: TestUser, clientId: string) => ({ clientId, userId: u.id, name: u.email, avatarUrl: null });
    const until = async (ok: () => boolean, ms = 8000) => {
      const end = Date.now() + ms;
      while (!ok()) {
        if (Date.now() > end) throw new Error("timed out");
        await sleep(50);
      }
    };
    // Its own workspace: earlier tests move `member` in and out of the fixture's.
    async function loungeWorkspace(): Promise<string> {
      const ws = await owner.client.from("workspaces").insert({ name: "lounge-ws", owner_id: owner.id }).select().single();
      if (ws.error) throw ws.error;
      const seated = await owner.client.rpc("invite_workspace_member", { p_workspace_id: ws.data.id, p_email: member.email });
      if (seated.error) throw seated.error;
      return ws.data.id as string;
    }

    it("a member sees who is in the lobby and the room they host; an outsider cannot join", async () => {
      const ws = await loungeWorkspace();
      const states: Record<string, string[]> = { owner: [], member: [], outsider: [] };
      let seen: LoungeWindow[] = [];
      const host = joinLoungeLobby(owner.client, ws, me(owner, "owner-w"), {
        onPresence: () => undefined,
        onState: (s) => states.owner!.push(s),
      });
      host.present({ id: "room-1", game: "nails", players: 1, playing: false });
      const guest = joinLoungeLobby(member.client, ws, me(member, "member-w"), {
        onPresence: (p) => (seen = p),
        onState: (s) => states.member!.push(s),
      });
      const stranger = joinLoungeLobby(outsider.client, ws, me(outsider, "outsider-w"), {
        onPresence: () => undefined,
        onState: (s) => states.outsider!.push(s),
      });
      try {
        await until(() => seen.some((w) => w.clientId === "owner-w" && w.room?.id === "room-1"));
        expect(seen.find((w) => w.clientId === "owner-w")?.userId).toBe(owner.id);
        // The server answers a refused join after ~5 s, then realtime-js retries it.
        await until(() => states.outsider!.includes("CHANNEL_ERROR"), 15_000);
        expect(states.outsider).not.toContain("SUBSCRIBED");
      } finally {
        host.leave();
        guest.leave();
        stranger.leave();
      }
    }, 20_000);

    // Realtime closes a channel whose client tracks presence more than 5 times in 30 s. A host whose
    // room fills up quickly changes its lobby line that often; the channel must survive it.
    it("a burst of presence changes keeps the lobby channel open and ends on the latest state", async () => {
      const ws = await loungeWorkspace();
      const hostStates: string[] = [];
      let seen: LoungeWindow[] = [];
      const host = joinLoungeLobby(owner.client, ws, me(owner, "owner-w"), {
        onPresence: () => undefined,
        onState: (s) => hostStates.push(s),
      });
      const guest = joinLoungeLobby(member.client, ws, me(member, "member-w"), { onPresence: (p) => (seen = p) });
      try {
        await until(() => hostStates.includes("SUBSCRIBED"));
        for (let players = 1; players <= 8; players += 1) {
          host.present({ id: "room-1", game: "nails", players, playing: false });
          await sleep(100);
        }
        await until(() => seen.find((w) => w.clientId === "owner-w")?.room?.players === 8, PRESENCE_MIN_GAP_MS + 5000);
        expect(hostStates).not.toContain("CLOSED");
      } finally {
        host.leave();
        guest.leave();
      }
    }, 30_000);

    it("a room's broadcast reaches its members only, not a public channel of the same name", async () => {
      const ws = await loungeWorkspace();
      const heard: Record<string, unknown>[] = [];
      const roster: LoungeMember[][] = [];
      const hostRoom = joinLoungeRoom(owner.client, ws, "r-1", { ...me(owner, "owner-w"), host: true, joinedAt: 1 }, {
        onPresence: (p) => roster.push(p),
        onMessage: () => undefined,
      });
      const guestRoom = joinLoungeRoom(member.client, ws, "r-1", { ...me(member, "member-w"), host: false, joinedAt: 2 }, {
        onPresence: () => undefined,
        onMessage: (event, payload) => heard.push({ event, ...payload }),
      });
      // Anyone with the publishable key can open a PUBLIC channel under the same topic.
      const anon = createClient(URL ?? "", ANON ?? "", { auth: { autoRefreshToken: false, persistSession: false } });
      const overheard: unknown[] = [];
      let anonReady = false;
      const spy = anon
        .channel(loungeRoomTopic(ws, "r-1"))
        .on("broadcast", { event: "*" }, (m) => overheard.push(m))
        .subscribe((s) => (anonReady ||= s === "SUBSCRIBED"));
      try {
        await until(() => anonReady && (roster.at(-1)?.length ?? 0) === 2);
        expect(roster.at(-1)!.map((m) => [m.clientId, m.host]).sort()).toEqual([["member-w", false], ["owner-w", true]]);
        hostRoom.send("nails", { t: "ping", n: 1 });
        await until(() => heard.length === 1);
        expect(heard[0]).toEqual({ event: "nails", t: "ping", n: 1 });
        await sleep(800);
        expect(overheard).toEqual([]);
      } finally {
        hostRoom.leave();
        guestRoom.leave();
        void anon.removeChannel(spy);
      }
    });

    it("a private topic outside the lounge's shape grants nothing", async () => {
      const states: string[] = [];
      const channel = member.client.channel("lounge:not-a-workspace", { config: { private: true } });
      channel.subscribe((s) => states.push(s));
      try {
        await until(() => states.includes("CHANNEL_ERROR"), 15_000);
        expect(states).not.toContain("SUBSCRIBED");
      } finally {
        void member.client.removeChannel(channel);
      }
    }, 20_000);
  });
});
