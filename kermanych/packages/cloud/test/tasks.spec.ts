import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  claimMinionTask,
  claimTaskForLaunch,
  createTask,
  deleteTask,
  findOpenTaskOfKind,
  forceStopTask,
  getTask,
  listDocReferences,
  countBacklogCards,
  listMinionCandidates,
  listTaskPage,
  listTasksByIds,
  listTaskVersions,
  listTaskVersionsSince,
  patchTask,
  patchTaskAt,
  pushTaskStatus,
  REALTIME_IN_FILTER_MAX,
  releaseLaunchClaim,
  subscribeTasks,
  tasksFilter,
  toTask,
} from "../src/tasks";

type Op = [string, ...unknown[]];
type Query = { table: string; ops: Op[] };
type Result = { data: unknown; error: { message: string } | null; count?: number | null };

// A PostgrestBuilder is a thenable that collects chained calls; this fake has the same
// shape, so `await client.from(t).update(v).eq(k, v).select(c).maybeSingle()` resolves to
// the n-th queued result while recording every op for assertions.
function fakeClient(...results: Result[]) {
  const queries: Query[] = [];
  const client = {
    from(table: string) {
      const q: Query = { table, ops: [] };
      queries.push(q);
      const result = results[queries.length - 1] ?? { data: null, error: null };
      const builder: Record<string, unknown> = {
        then: (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve),
      };
      for (const op of ["select", "insert", "update", "delete", "eq", "in", "is", "not", "or", "gt", "order", "limit", "single", "maybeSingle"]) {
        builder[op] = (...args: unknown[]) => {
          q.ops.push([op, ...args]);
          return builder;
        };
      }
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, queries };
}

const taskRow = {
  id: "t1",
  project_id: "p1",
  title: "Ship the board",
  description: "columns first",
  status: "backlog" as const,
  assignee_id: null,
  created_by: "u1",
  model: "opus-5",
  prefix: "feature",
  kind: null,
  branch: "main",
  worktree: true,
  hidden: false,
  deep_analysis: false,
  auto_run: false,
  finding_kind: null,
  created_at: "2026-08-21T00:00:00.000Z",
  updated_at: "2026-08-21T00:10:00.000Z",
};

describe("listTaskPage", () => {
  it("asks for the newest page of the project set with its total and maps rows to camelCase", async () => {
    const { client, queries } = fakeClient({ data: [taskRow], error: null, count: 454 });

    const page = await listTaskPage(client, ["p1", "p2"]);
    expect(page.total).toBe(454);
    expect(page.tasks[0]).toEqual({
      id: "t1",
      projectId: "p1",
      title: "Ship the board",
      description: "columns first",
      status: "backlog",
      createdBy: "u1",
      model: "opus-5",
      prefix: "feature",
      branch: "main",
      worktree: true,
      hidden: false,
      deepAnalysis: false,
      marketer: false,
      autoRun: false,
      createdAt: "2026-08-21T00:00:00.000Z",
      updatedAt: "2026-08-21T00:10:00.000Z",
    });
    expect(queries[0]!.table).toBe("tasks");
    expect(queries[0]!.ops.slice(1)).toEqual([
      ["in", "project_id", ["p1", "p2"]],
      ["order", "created_at", { ascending: false }],
      ["order", "id", { ascending: false }],
      ["limit", 100],
    ]);
    expect(queries[0]!.ops[0]![2]).toEqual({ count: "exact" });
  });

  it("asks for the cards older than the cursor, the id breaking a created_at tie", async () => {
    const { client, queries } = fakeClient({ data: [], error: null, count: 454 });
    await listTaskPage(client, ["p1"], { before: { createdAt: "2026-12-02T07:43:50.916567+00:00", id: "t9" }, limit: 50 });
    expect(queries[0]!.ops).toContainEqual([
      "or",
      'created_at.lt."2026-12-02T07:43:50.916567+00:00",and(created_at.eq."2026-12-02T07:43:50.916567+00:00",id.lt.t9)',
    ]);
    expect(queries[0]!.ops).toContainEqual(["limit", 50]);
  });

  it("returns an empty page without a query for an empty project set", async () => {
    const { client, queries } = fakeClient();
    await expect(listTaskPage(client, [])).resolves.toEqual({ tasks: [], total: 0 });
    expect(queries).toHaveLength(0);
  });

  it("maps a non-empty image_paths array to imagePaths and omits it when empty", async () => {
    const withImages = { ...taskRow, image_paths: ["p1/a.png", "p1/b.png"] };
    const { client } = fakeClient({ data: [withImages], error: null });
    const [t] = (await listTaskPage(client, ["p1"])).tasks;
    expect(t!.imagePaths).toEqual(["p1/a.png", "p1/b.png"]);

    const noImages = fakeClient({ data: [{ ...taskRow, image_paths: [] }], error: null });
    const [t2] = (await listTaskPage(noImages.client, ["p1"])).tasks;
    expect(t2!.imagePaths).toBeUndefined();
  });

  it("throws the postgrest message so the UI can toast an RLS refusal", async () => {
    const { client } = fakeClient({ data: null, error: { message: "permission denied for table tasks" } });
    await expect(listTaskPage(client, ["p1"])).rejects.toThrow(/permission denied/);
  });
});

describe("listTaskVersions", () => {
  it("reads only id and updated_at of the given cards, at most 100 ids a request", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `t${i}`);
    const { client, queries } = fakeClient(
      { data: [{ id: "t1", updated_at: "2026-08-21T00:10:00.000Z" }], error: null },
      { data: [{ id: "t100", updated_at: "2026-08-21T00:11:00.000Z" }], error: null },
    );
    await expect(listTaskVersions(client, ids)).resolves.toEqual([
      { id: "t1", updatedAt: "2026-08-21T00:10:00.000Z" },
      { id: "t100", updatedAt: "2026-08-21T00:11:00.000Z" },
    ]);
    expect(queries[0]!.ops).toEqual([
      ["select", "id, updated_at"],
      ["in", "id", ids.slice(0, 100)],
    ]);
    expect(queries[1]!.ops[1]).toEqual(["in", "id", ["t100"]]);
  });

  it("asks nothing for no cards", async () => {
    const { client, queries } = fakeClient();
    await expect(listTaskVersions(client, [])).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe("listDocReferences", () => {
  it("reads the cards' documents without their descriptions, and tells a mention from a source", async () => {
    const { client, queries } = fakeClient({
      data: [
        {
          id: "t1",
          project_id: "p1",
          title: "Card",
          status: "backlog",
          task_assets: [
            { origin: "mention", project_id: null, path: "docs/a.md" },
            { origin: "source", project_id: "p2", path: "docs/b.md" },
          ],
        },
      ],
      error: null,
    });
    await expect(listDocReferences(client, ["p1"])).resolves.toEqual([
      { id: "t1", projectId: "p1", title: "Card", status: "backlog", mentions: ["docs/a.md"], sources: [{ projectId: "p2", doc: "docs/b.md" }] },
    ]);
    const columns = queries[0]!.ops.find(([op]) => op === "select")![1] as string;
    expect(columns).not.toContain("description");
  });

  it("asks nothing for no projects", async () => {
    const { client, queries } = fakeClient();
    await expect(listDocReferences(client, [])).resolves.toEqual([]);
    expect(queries).toEqual([]);
  });
});

describe("listTaskVersionsSince", () => {
  it("reads the versions of the project set's cards created after the given time", async () => {
    const { client, queries } = fakeClient({ data: [{ id: "t5", updated_at: "2026-08-21T00:10:00.000Z" }], error: null });
    await expect(listTaskVersionsSince(client, ["p1"], "2026-08-21T00:00:00.000Z")).resolves.toEqual([
      { id: "t5", updatedAt: "2026-08-21T00:10:00.000Z" },
    ]);
    expect(queries[0]!.ops).toEqual([
      ["select", "id, updated_at"],
      ["in", "project_id", ["p1"]],
      ["gt", "created_at", "2026-08-21T00:00:00.000Z"],
    ]);
  });

  it("asks nothing for an empty project set", async () => {
    const { client, queries } = fakeClient();
    await expect(listTaskVersionsSince(client, [], "2026-08-21T00:00:00.000Z")).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe("listTasksByIds", () => {
  it("splits the ids into requests of at most 100 and returns every row", async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `t${i}`);
    const { client, queries } = fakeClient(
      { data: [taskRow], error: null },
      { data: [{ ...taskRow, id: "t100" }], error: null },
      { data: [{ ...taskRow, id: "t200" }], error: null },
    );
    const rows = await listTasksByIds(client, ids);
    expect(rows.map((t) => t.id)).toEqual(["t1", "t100", "t200"]);
    const asked = queries.map((q) => (q.ops.find((o) => o[0] === "in") as [string, string, string[]])[2]);
    expect(asked.map((a) => a.length)).toEqual([100, 100, 1]);
    expect(asked.flat()).toEqual(ids);
  });

  it("asks nothing for no ids, and throws the postgrest message", async () => {
    const none = fakeClient();
    await expect(listTasksByIds(none.client, [])).resolves.toEqual([]);
    expect(none.queries).toHaveLength(0);
    const refused = fakeClient({ data: null, error: { message: "permission denied for table tasks" } });
    await expect(listTasksByIds(refused.client, ["t1"])).rejects.toThrow(/permission denied/);
  });
});

describe("getTask", () => {
  it("reads one row by id and maps it", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    const t = await getTask(client, "t1");
    expect(t!.projectId).toBe("p1");
    expect(queries[0]!.ops[1]).toEqual(["eq", "id", "t1"]);
    expect(queries[0]!.ops.at(-1)).toEqual(["maybeSingle"]);
  });

  it("resolves undefined for an id the caller cannot see", async () => {
    const { client } = fakeClient({ data: null, error: null });
    await expect(getTask(client, "nope")).resolves.toBeUndefined();
  });
});

describe("createTask", () => {
  it("inserts created_by, trims the title, and omits absent launch params", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    await createTask(client, { projectId: "p1", title: "  Ship the board  ", model: "opus-5", createdBy: "u1" });

    expect(queries[0]!.table).toBe("tasks");
    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "Ship the board", model: "opus-5" },
    ]);
    expect(queries[0]!.ops.at(-1)).toEqual(["single"]);
  });

  it("sends blank optional strings as null and never sends status", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    await createTask(client, { projectId: "p1", title: "T", description: "   ", branch: "", createdBy: "u1" });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "T", description: null, branch: null },
    ]);
  });

  it("refuses a blank title before touching the network", async () => {
    const { client, queries } = fakeClient();
    await expect(createTask(client, { projectId: "p1", title: "   ", createdBy: "u1" })).rejects.toThrow(
      /task title is required/,
    );
    expect(queries).toHaveLength(0);
  });

  it("sends assignee_id and image_paths when supplied at creation", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    await createTask(client, {
      projectId: "p1",
      title: "T",
      assigneeId: "u2",
      imagePaths: ["p1/shot.png"],
      createdBy: "u1",
    });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "T", assignee_id: "u2", image_paths: ["p1/shot.png"] },
    ]);
  });
});

describe("worktree on a task", () => {
  it("maps the column even when false, unlike the optional text columns", async () => {
    const { client } = fakeClient({ data: { ...taskRow, worktree: false }, error: null });
    const t = await getTask(client, "t1");
    expect(t!.worktree).toBe(false);
  });

  it("sends worktree:false on create — an in-place card is not a blank field", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, worktree: false }, error: null });

    await createTask(client, { projectId: "p1", title: "T", worktree: false, createdBy: "u1" });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "T", worktree: false },
    ]);
  });

  it("patches worktree without touching anything else", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await patchTask(client, "t1", { worktree: true });
    expect(queries[0]!.ops[0]).toEqual(["update", { worktree: true }]);
  });
});

// «Приховати з дошки»: a NOT NULL boolean like `worktree`, and read at exactly one place —
// BoardPage's `visibleTasks`. Everything here is about the column surviving the round trip
// intact, because a `hidden` that arrives as `undefined` reads as «visible» and would put a
// card the author hid back onto the team's board.
describe("hidden on a task", () => {
  it("is selected, so a listTaskPage snapshot agrees with the realtime echo", async () => {
    const { client, queries } = fakeClient({ data: [taskRow], error: null });
    await listTaskPage(client, ["p1"]);
    const [, columns] = queries[0]!.ops[0] as [string, string];
    expect(columns.split(", ")).toContain("hidden");
  });

  it("maps the column even when true, like every non-nullable flag", async () => {
    const { client } = fakeClient({ data: { ...taskRow, hidden: true }, error: null });
    const t = await getTask(client, "t1");
    expect(t!.hidden).toBe(true);
  });

  it("sends hidden:true on create — the card is off the board from birth", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, hidden: true }, error: null });

    await createTask(client, { projectId: "p1", title: "T", hidden: true, createdBy: "u1" });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "T", hidden: true },
    ]);
  });

  it("patches hidden:false without touching anything else — the way back onto the board", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await patchTask(client, "t1", { hidden: false });
    expect(queries[0]!.ops[0]).toEqual(["update", { hidden: false }]);
  });
});

// «Глибокий аналіз»: a NOT NULL boolean like `hidden`, read when a card is launched. A flag
// that arrives as `undefined` would launch the card as an ordinary task.
describe("deepAnalysis on a task", () => {
  it("is selected", async () => {
    const { client, queries } = fakeClient({ data: [taskRow], error: null });
    await listTaskPage(client, ["p1"]);
    const [, columns] = queries[0]!.ops[0] as [string, string];
    expect(columns.split(", ")).toContain("deep_analysis");
  });

  it("maps the column when true", async () => {
    const { client } = fakeClient({ data: { ...taskRow, deep_analysis: true }, error: null });
    const t = await getTask(client, "t1");
    expect(t!.deepAnalysis).toBe(true);
  });

  it("sends deep_analysis:true on create", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, deep_analysis: true }, error: null });

    await createTask(client, { projectId: "p1", title: "T", deepAnalysis: true, createdBy: "u1" });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { project_id: "p1", created_by: "u1", title: "T", deep_analysis: true },
    ]);
  });

  it("patches deep_analysis without touching anything else", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await patchTask(client, "t1", { deepAnalysis: true });
    expect(queries[0]!.ops[0]).toEqual(["update", { deep_analysis: true }]);
  });
});

// «Задача →» from a document (docs/specs/2026-12-05-multi-repo-tasks.md, decision 14): where the
// card came from, written by the insert alone. Lost on the way back, the launch could not tell the
// agent which branch holds the document and the code it describes.
describe("source on a task", () => {
  const source = { projectId: "p2", branch: "feature/orders", doc: "docs/handoffs/2026-12-05-orders.md", taskId: "t0", sha: "abc1234" };

  const second = { projectId: "p2", branch: "dev", doc: "docs/handoffs/2026-12-06-payouts.md", sha: "def5678" };

  // An older client wrote one object; several documents are an array
  // (docs/specs/2026-12-15-task-from-doc-picker.md, decision 8). Either reads as a list.
  it("is selected, read as a list from an object or an array, and absent otherwise", async () => {
    const rows = [
      { ...taskRow, source },
      { ...taskRow, id: "t2", source: null },
      { ...taskRow, id: "t3", source: { branch: "feature/orders" } },
      { ...taskRow, id: "t4", source: [source, { doc: "x" }, second] },
    ];
    const { client, queries } = fakeClient({ data: rows, error: null });
    const [filed, plain, broken, several] = (await listTaskPage(client, ["p1"])).tasks;
    const [, columns] = queries[0]!.ops[0] as [string, string];
    expect(columns.split(", ")).toContain("source");
    expect(filed!.source).toEqual([source]);
    expect(plain).not.toHaveProperty("source");
    expect(broken).not.toHaveProperty("source");
    expect(several!.source).toEqual([source, second]);
  });

  // One document stays an object, so a teammate's older client still reads it (decision 12).
  it("is sent on create — one document as an object, several as an array — and never by a patch", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", source: [source], createdBy: "u1" });
    expect(queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", source }]);
    const many = fakeClient({ data: taskRow, error: null });
    await createTask(many.client, { projectId: "p1", title: "T", source: [source, second], createdBy: "u1" });
    expect(many.queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", source: [source, second] }]);
    const patched = fakeClient({ data: taskRow, error: null });
    await patchTask(patched.client, "t1", { title: "T2", ...{ source: [source] } });
    expect(patched.queries[0]!.ops[0]).toEqual(["update", { title: "T2" }]);
  });
});

// «Задача →» from «Синергія»: the prototype's branch, set on insert only. A card read back without
// it would relaunch as an ordinary agent forking a fresh branch, without the prototype's code.
describe("synergyBranch on a task", () => {
  it("maps the column when set and omits it otherwise", async () => {
    const { client } = fakeClient({ data: { ...taskRow, synergy_branch: "synergy/orders" }, error: null });
    expect((await getTask(client, "t1"))!.synergyBranch).toBe("synergy/orders");
    const plain = fakeClient({ data: { ...taskRow, synergy_branch: null }, error: null });
    expect(await getTask(plain.client, "t1")).not.toHaveProperty("synergyBranch");
  });

  it("sends synergy_branch on create and nothing for an ordinary card", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", branch: "dev", synergyBranch: "synergy/orders", createdBy: "u1" });
    expect(queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", branch: "dev", synergy_branch: "synergy/orders" }]);
    const plain = fakeClient({ data: taskRow, error: null });
    await createTask(plain.client, { projectId: "p1", title: "T", createdBy: "u1" });
    expect(plain.queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T" }]);
  });
});

// The card's own branch name: what a backlog card, a teammate's ▶ and «Посіпака» launch under.
// Lost on the way to the row, the card silently falls back to a model-named branch; a blank
// edit must clear it, or the operator could never hand the naming back to the model.
describe("branchSlug on a task", () => {
  it("is selected and mapped, and absent while the column is null", async () => {
    const { client, queries } = fakeClient({ data: [{ ...taskRow, branch_slug: "my-login" }, { ...taskRow, id: "t2", branch_slug: null }], error: null });
    const [named, generated] = (await listTaskPage(client, ["p1"])).tasks;
    const [, columns] = queries[0]!.ops[0] as [string, string];
    expect(columns.split(", ")).toContain("branch_slug");
    expect(named!.branchSlug).toBe("my-login");
    expect(generated).not.toHaveProperty("branchSlug");
  });

  it("sends a trimmed name on create and patches a blank one as null", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null }, { data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", branchSlug: "  my-login ", createdBy: "u1" });
    expect(queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", branch_slug: "my-login" }]);
    await patchTask(client, "t1", { branchSlug: "  " });
    expect(queries[1]!.ops[0]).toEqual(["update", { branch_slug: null }]);
  });
});

// «Оцінка vs факт» reads the estimate the launch stamps from the card, so the card must carry
// it both ways, and an editor that blanks the field must be able to clear it.
describe("estimateMinutes on a task", () => {
  it("is selected and mapped, and absent while the column is null", async () => {
    const { client, queries } = fakeClient({ data: [{ ...taskRow, estimate_minutes: 90 }, { ...taskRow, id: "t2", estimate_minutes: null }], error: null });
    const [estimated, unestimated] = (await listTaskPage(client, ["p1"])).tasks;
    const [, columns] = queries[0]!.ops[0] as [string, string];
    expect(columns.split(", ")).toContain("estimate_minutes");
    expect(estimated!.estimateMinutes).toBe(90);
    expect(unestimated).not.toHaveProperty("estimateMinutes");
  });

  it("sends the minutes on create and patches null to clear them", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null }, { data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", estimateMinutes: 120, createdBy: "u1" });
    expect(queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", estimate_minutes: 120 }]);
    await patchTask(client, "t1", { estimateMinutes: null });
    expect(queries[1]!.ops[0]).toEqual(["update", { estimate_minutes: null }]);
  });
});

// The reports the api leaves on the card for the «Документація» and «Сесія» tabs. jsonb with a
// `{}` default: a card no session has reported on yet must read as «no report», not as an empty
// one, and a write must touch nothing but the two columns.
describe("session reports on a task", () => {
  const docs = { sessionId: "s1", generatedAt: "2026-10-12T10:00:00.000Z", read: ["README.md"], changed: [{ path: "docs/a.md", added: 3, removed: 1 }] };
  const session = { sessionId: "s1", generatedAt: "2026-10-12T10:00:00.000Z", runtime: "omp", native: false, branch: "feature/x", worktree: true, skills: ["task-spec"] };

  it("the list leaves the two report blobs to getTask and keeps session_report", async () => {
    const list = fakeClient({ data: [taskRow], error: null });
    await listTaskPage(list.client, ["p1"]);
    const [, listed] = list.queries[0]!.ops[0] as [string, string];
    expect(listed.split(", ")).toContain("session_report");
    expect(listed.split(", ")).not.toContain("qa_checklist");
    expect(listed.split(", ")).not.toContain("docs_report");

    const one = fakeClient({ data: taskRow, error: null });
    await getTask(one.client, "t1");
    const [, full] = one.queries[0]!.ops[0] as [string, string];
    expect(full.split(", ")).toEqual(expect.arrayContaining(["qa_checklist", "docs_report", "session_report"]));
  });

  it("maps stored reports and leaves the empty default absent", () => {
    const t = toTask({ ...taskRow, docs_report: docs, session_report: session } as Parameters<typeof toTask>[0]);
    const t2 = toTask({ ...taskRow, id: "t2", docs_report: {}, session_report: {} } as Parameters<typeof toTask>[0]);
    expect(t.docsReport).toEqual(docs);
    expect(t.sessionReport).toEqual(session);
    expect(t2).not.toHaveProperty("docsReport");
    expect(t2).not.toHaveProperty("sessionReport");
  });

  it("patches the two columns without touching anything else", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await patchTask(client, "t1", { docsReport: docs, sessionReport: { ...session, runtime: "omp" } });
    expect(queries[0]!.ops[0]).toEqual(["update", { docs_report: docs, session_report: session }]);
  });
});

describe("createTask with an explicit id", () => {
  // The one-time publication of local backlog rows reuses the local session id, so a second
  // pass collides on the primary key instead of minting a duplicate card.
  it("sends the id when the caller supplies one", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    await createTask(client, { id: "s-1", projectId: "p1", title: "T", createdBy: "u1" });

    expect(queries[0]!.ops[0]).toEqual([
      "insert",
      { id: "s-1", project_id: "p1", created_by: "u1", title: "T" },
    ]);
  });

  it("omits the id key entirely when absent", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", createdBy: "u1" });
    expect(Object.keys((queries[0]!.ops[0] as [string, Record<string, unknown>])[1])).not.toContain("id");
  });
});

describe("patchTask", () => {
  it("sends only the provided columns, snake-cased", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    await patchTask(client, "t1", { title: " New ", description: "  ", prefix: "fix" });

    expect(queries[0]!.ops[0]).toEqual(["update", { title: "New", description: null, prefix: "fix" }]);
    expect(queries[0]!.ops[1]).toEqual(["eq", "id", "t1"]);
  });

  it("keeps an explicit null assignee as a real null (clear the assignment)", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, assignee_id: null }, error: null });
    await patchTask(client, "t1", { assigneeId: null });
    expect(queries[0]!.ops[0]).toEqual(["update", { assignee_id: null }]);
  });

  // docs/specs/2026-12-05-multi-repo-tasks.md, decision 1: the repositories of a card that has
  // not started yet can be replaced whole, its first one included.
  it("moves the card to another project and replaces its other repositories", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, project_id: "p2", linked_project_ids: ["p3"] }, error: null });
    const t = await patchTask(client, "t1", { projectId: "p2", linkedProjectIds: ["p3"] });
    expect(queries[0]!.ops[0]).toEqual(["update", { project_id: "p2", linked_project_ids: ["p3"] }]);
    expect(t).toMatchObject({ projectId: "p2", linkedProjectIds: ["p3"] });
  });

  it("surfaces the tasks_guard refusal verbatim", async () => {
    const { client } = fakeClient({ data: null, error: { message: "task is active" } });
    await expect(patchTask(client, "t1", { assigneeId: "u2" })).rejects.toThrow(/task is active/);
  });
});

// docs/specs/2026-12-31-concurrent-card-edits.md: the version is the UPDATE's own condition.
describe("patchTaskAt", () => {
  const version = "2026-08-21T00:10:00.123456+00:00";

  it("writes only onto the version the caller read, sent back unchanged", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, title: "New" }, error: null });
    const answer = await patchTaskAt(client, "t1", { title: "New" }, version);
    expect(queries[0]!.ops.slice(0, 3)).toEqual([
      ["update", { title: "New" }],
      ["eq", "id", "t1"],
      ["eq", "updated_at", version],
    ]);
    expect(answer).toMatchObject({ saved: true, task: { title: "New" } });
  });

  it("answers with the card as it is now when the version moved", async () => {
    const { client, queries } = fakeClient({ data: null, error: null }, { data: { ...taskRow, title: "Theirs" }, error: null });
    await expect(patchTaskAt(client, "t1", { title: "New" }, version)).resolves.toMatchObject({ saved: false, current: { title: "Theirs" } });
    expect(queries).toHaveLength(2);
    expect(queries[1]!.ops.map((o) => o[0])).not.toContain("update");
  });

  it("says a deleted card is gone, and throws a refusal", async () => {
    await expect(patchTaskAt(fakeClient().client, "t1", { title: "New" }, version)).resolves.toEqual({ saved: false, current: undefined });
    const { client } = fakeClient({ data: null, error: { message: "only the author can allow auto-run" } });
    await expect(patchTaskAt(client, "t1", { autoRun: true }, version)).rejects.toThrow(/only the author/);
  });
});

// The launch claim carries the status, so two machines that read the same idle card cannot both
// start it (docs/specs/2026-10-23-minion-auto-run.md, decision 7).
describe("claimTaskForLaunch", () => {
  it("moves the card to queued only while it still has the status the launcher read", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, status: "queued", assignee_id: "u2" }, error: null });

    const t = await claimTaskForLaunch(client, "t1", "u2", "error");

    expect(queries[0]!.ops).toContainEqual(["update", { status: "queued", assignee_id: "u2" }]);
    expect(queries[0]!.ops).toContainEqual(["eq", "status", "error"]);
    // Unassigned or already the caller's: a colleague's card is never taken over.
    expect(queries[0]!.ops).toContainEqual(["or", "assignee_id.is.null,assignee_id.eq.u2"]);
    expect(t!.status).toBe("queued");
  });

  it("treats zero matched rows as a lost race, not an error", async () => {
    // The exact PostgREST answer for a guarded UPDATE matching nothing: no data, NO error.
    // Anything else would make the losing machine report a failure instead of «already started».
    const { client } = fakeClient({ data: null, error: null });
    await expect(claimTaskForLaunch(client, "t1", "u2", "backlog")).resolves.toBeUndefined();
  });

  it("still throws a genuine postgrest error", async () => {
    const { client } = fakeClient({ data: null, error: { message: "permission denied for table tasks" } });
    await expect(claimTaskForLaunch(client, "t1", "u2", "backlog")).rejects.toThrow(/permission denied/);
  });
});

describe("releaseLaunchClaim", () => {
  it("restores the status before freeing the assignee, which the guard refuses while active", async () => {
    const { client, queries } = fakeClient({ data: null, error: null }, { data: null, error: null });
    await releaseLaunchClaim(client, "t1", { status: "backlog" });
    expect(queries.map((q) => q.ops[0])).toEqual([
      ["update", { status: "backlog" }],
      ["update", { assignee_id: null }],
    ]);
  });

  it("keeps an assignee the card already had", async () => {
    const { client, queries } = fakeClient({ data: null, error: null });
    await releaseLaunchClaim(client, "t1", { status: "error", assigneeId: "u2" });
    expect(queries.map((q) => q.ops[0])).toEqual([["update", { status: "error" }]]);
  });

  it("stops at a refused status write instead of freeing a card that is still queued", async () => {
    const { client, queries } = fakeClient({ data: null, error: { message: "only the assignee can change status" } });
    await expect(releaseLaunchClaim(client, "t1", { status: "backlog" })).rejects.toThrow(/assignee/);
    expect(queries).toHaveLength(1);
  });
});

describe("minion candidates and claim", () => {
  // Every condition is part of the trust rule: only the caller's own backlog cards that allow
  // auto-run, never a deep analysis, a «Маркетолог», the project's worktree setup card, a
  // «Розслідування», a «Синергія» prototype, a Jira/Linear/Plane shadow card, or a colleague's assignment.
  const predicate = (ops: Op[]) => [
    ["eq", "status", "backlog"],
    ["eq", "auto_run", true],
    ["eq", "created_by", "u1"],
    ["eq", "deep_analysis", false],
    ["eq", "marketer", false],
    ["or", "kind.is.null,kind.not.in.(worktree-setup,investigation,feature-port,findings-triage)"],
    ["is", "synergy_branch", null],
    ["is", "jira_key", null],
    ["is", "linear_key", null],
    ["is", "plane_key", null],
    ["or", "assignee_id.is.null,assignee_id.eq.u1"],
  ].every((op) => ops.some((o) => JSON.stringify(o) === JSON.stringify(op)));

  it("lists the caller's eligible cards oldest first", async () => {
    const { client, queries } = fakeClient({ data: [{ ...taskRow, auto_run: true }], error: null });
    const [t] = await listMinionCandidates(client, ["p1", "p2"], "u1");
    expect(predicate(queries[0]!.ops)).toBe(true);
    expect(queries[0]!.ops).toContainEqual(["in", "project_id", ["p1", "p2"]]);
    expect(queries[0]!.ops).toContainEqual(["order", "created_at", { ascending: true }]);
    expect(t!.autoRun).toBe(true);
  });

  it("asks nothing for no active project", async () => {
    const { client, queries } = fakeClient();
    await expect(listMinionCandidates(client, [], "u1")).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it("claims under the same predicate and reads a lost race as undefined", async () => {
    const won = fakeClient({ data: { ...taskRow, status: "queued", assignee_id: "u1", auto_run: true }, error: null });
    expect((await claimMinionTask(won.client, "t1", "u1"))!.status).toBe("queued");
    expect(predicate(won.queries[0]!.ops)).toBe(true);
    expect(won.queries[0]!.ops).toContainEqual(["update", { status: "queued", assignee_id: "u1" }]);

    const lost = fakeClient({ data: null, error: null });
    await expect(claimMinionTask(lost.client, "t1", "u1")).resolves.toBeUndefined();
  });
});

describe("countBacklogCards", () => {
  it("counts the projects' visible backlog without reading a row, and asks nothing for no project", async () => {
    const { client, queries } = fakeClient({ data: null, count: 7, error: null });
    expect(await countBacklogCards(client, ["p1", "p2"])).toBe(7);
    expect(queries[0]!.ops).toEqual([
      ["select", "id", { count: "exact", head: true }],
      ["in", "project_id", ["p1", "p2"]],
      ["eq", "status", "backlog"],
      ["eq", "hidden", false],
    ]);
    expect(await countBacklogCards(client, [])).toBe(0);
    expect(queries).toHaveLength(1);
  });
});

describe("findOpenTaskOfKind", () => {
  it("asks for the project's newest card of the kind that is neither merged nor stopped", async () => {
    const { client, queries } = fakeClient({ data: { ...taskRow, kind: "worktree-setup", status: "in_review" }, error: null });
    expect(await findOpenTaskOfKind(client, "p1", "worktree-setup")).toMatchObject({ id: "t1", kind: "worktree-setup", status: "in_review" });
    expect(queries[0]!.ops).toEqual(
      expect.arrayContaining([
        ["eq", "project_id", "p1"],
        ["eq", "kind", "worktree-setup"],
        ["not", "status", "in", "(merged,stopped)"],
        ["order", "created_at", { ascending: false }],
        ["limit", 1],
      ]),
    );
  });
});

describe("auto-run and finding origin on a task", () => {
  it("maps both columns, and an unknown finding kind as no finding", async () => {
    const { client } = fakeClient(
      { data: { ...taskRow, auto_run: true, finding_kind: "security" }, error: null },
      { data: { ...taskRow, finding_kind: "rumour" }, error: null },
    );
    const t = await getTask(client, "t1");
    expect(t).toMatchObject({ autoRun: true, findingKind: "security" });
    expect(await getTask(client, "t1")).not.toHaveProperty("findingKind");
  });

  it("inserts the finding kind and patches auto_run alone", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null }, { data: taskRow, error: null });
    await createTask(client, { projectId: "p1", title: "T", autoRun: true, findingKind: "bug", createdBy: "u1" });
    expect(queries[0]!.ops[0]).toEqual(["insert", { project_id: "p1", created_by: "u1", title: "T", auto_run: true, finding_kind: "bug" }]);
    await patchTask(client, "t1", { autoRun: false });
    expect(queries[1]!.ops[0]).toEqual(["update", { auto_run: false }]);
  });
});

describe("pushTaskStatus", () => {
  it("writes status plus updated_at for one id", async () => {
    const { client, queries } = fakeClient({ data: null, error: null });

    await pushTaskStatus(client, "t1", "thinking", "2026-08-21T01:00:00.000Z");

    expect(queries[0]!.ops[0]).toEqual([
      "update",
      { status: "thinking", updated_at: "2026-08-21T01:00:00.000Z" },
    ]);
    expect(queries[0]!.ops[1]).toEqual(["eq", "id", "t1"]);
  });

  it("throws so the outbox can keep the row and retry", async () => {
    const { client } = fakeClient({ data: null, error: { message: "only the assignee can change status" } });
    await expect(pushTaskStatus(client, "t1", "done", "2026-08-21T01:00:00.000Z")).rejects.toThrow(
      /only the assignee/,
    );
  });
});

describe("forceStopTask", () => {
  it("sends status alone — no updated_at — and maps the row back", async () => {
    const { client, queries } = fakeClient({ data: taskRow, error: null });

    const t = await forceStopTask(client, "t1");

    expect(queries[0]!.table).toBe("tasks");
    expect(queries[0]!.ops[0]).toEqual(["update", { status: "stopped" }]);
    expect(queries[0]!.ops[1]).toEqual(["eq", "id", "t1"]);
    expect(queries[0]!.ops[3]).toEqual(["single"]);
    expect(t.id).toBe(taskRow.id);
  });

  it("surfaces the guard refusal when the caller is neither assignee nor owner", async () => {
    const { client } = fakeClient({
      data: null,
      error: { message: "only the assignee can change status" },
    });
    await expect(forceStopTask(client, "t1")).rejects.toThrow(/only the assignee/);
  });
});

describe("deleteTask", () => {
  it("deletes by id and surfaces the guard refusal", async () => {
    const ok = fakeClient({ data: null, error: null });
    await deleteTask(ok.client, "t1");
    expect(ok.queries[0]!.ops).toEqual([["delete"], ["eq", "id", "t1"]]);

    const refused = fakeClient({ data: null, error: { message: "task is active" } });
    await expect(deleteTask(refused.client, "t1")).rejects.toThrow(/task is active/);
  });
});

type Binding = { event: string; config: Record<string, unknown> };

// A RealtimeChannel fake that enforces the two upstream rules this design depends on:
// .on() throws after subscribe(), and removeChannel is the only teardown.
function fakeRealtime() {
  const bindings: Binding[] = [];
  const handlers: { event: string; cb: (payload: unknown) => void }[] = [];
  const states: string[] = [];
  const removed: unknown[] = [];
  const channels: string[] = [];
  let subscribed = false;
  let stateCb: ((s: string) => void) | undefined;

  const channel = {
    on(event: string, config: Record<string, unknown>, cb: (payload: unknown) => void) {
      if (subscribed) throw new Error("cannot .on() after subscribe()");
      bindings.push({ event, config });
      handlers.push({ event, cb });
      return channel;
    },
    subscribe(cb?: (s: string) => void) {
      subscribed = true;
      stateCb = cb;
      return channel;
    },
  };

  const client = {
    channel(name: string) {
      channels.push(name);
      return channel;
    },
    removeChannel(c: unknown) {
      removed.push(c);
      return Promise.resolve("ok");
    },
  } as unknown as SupabaseClient;

  return {
    client,
    bindings,
    channels,
    removed,
    states,
    emit: (payload: unknown) => handlers.filter((h) => h.event === "postgres_changes").forEach((h) => h.cb(payload)),
    emitSystem: (payload: unknown) => handlers.filter((h) => h.event === "system").forEach((h) => h.cb(payload)),
    setState: (s: string) => stateCb?.(s),
  };
}

describe("tasksFilter", () => {
  it("builds one `in` filter for the whole project set", () => {
    expect(tasksFilter(["a"])).toBe("project_id=in.(a)");
    expect(tasksFilter(["a", "b", "c"])).toBe("project_id=in.(a,b,c)");
  });

  it("keeps the filter at exactly the server cap and drops it past it", () => {
    const at = Array.from({ length: REALTIME_IN_FILTER_MAX }, (_, i) => `p${i}`);
    expect(tasksFilter(at)).toContain("project_id=in.(p0,");
    expect(tasksFilter([...at, "p100"])).toBeUndefined();
  });
});

describe("subscribeTasks", () => {
  // Every column the binding selects, as the server sends them.
  const listRow = {
    ...taskRow,
    effort: null,
    branch_slug: null,
    synergy_branch: null,
    estimate_minutes: null,
    linked_project_ids: [],
    source: null,
    marketer: false,
    image_paths: [],
    jira_key: null,
    linear_key: null,
    plane_key: null,
    session_report: {},
  };

  it("registers exactly one filtered postgres_changes binding, light columns only, before subscribing", () => {
    const rt = fakeRealtime();

    subscribeTasks(rt.client, ["p1", "p2"], () => {});

    expect(rt.channels).toHaveLength(1);
    const changes = rt.bindings.filter((b) => b.event === "postgres_changes");
    expect(changes).toHaveLength(1);
    const { select, ...config } = changes[0]!.config as { select: string[] };
    expect(config).toEqual({
      event: "*",
      schema: "public",
      table: "tasks",
      filter: "project_id=in.(p1,p2)",
    });
    // The payload is the list's row: the same columns listTaskPage reads, never the two blobs.
    expect(select).toEqual(expect.arrayContaining(["id", "status", "updated_at", "session_report"]));
    expect(select).not.toContain("qa_checklist");
    expect(select).not.toContain("docs_report");
  });

  it("omits the filter key entirely past the 100-project cap", () => {
    const rt = fakeRealtime();
    const many = Array.from({ length: 101 }, (_, i) => `p${i}`);

    subscribeTasks(rt.client, many, () => {});

    expect(rt.bindings.find((b) => b.event === "postgres_changes")!.config).not.toHaveProperty("filter");
  });

  it("reports a binding the server refused after SUBSCRIBED as CHANNEL_ERROR", () => {
    // The server answers the join first and refuses the postgres_changes binding in a system
    // message; the channel then delivers nothing. A board that believed SUBSCRIBED would go
    // quietly stale.
    const rt = fakeRealtime();
    const states: string[] = [];
    subscribeTasks(rt.client, ["p1"], () => {}, (s) => states.push(s));

    rt.setState("SUBSCRIBED");
    rt.emitSystem({ extension: "postgres_changes", status: "ok", message: "Subscribed to PostgreSQL" });
    rt.emitSystem({ extension: "postgres_changes", status: "error", message: "invalid column for select id" });

    expect(states).toEqual(["SUBSCRIBED", "CHANNEL_ERROR"]);
  });

  it("opens no channel for an empty project set and returns a usable no-op", () => {
    const rt = fakeRealtime();
    const off = subscribeTasks(rt.client, [], () => {});
    expect(rt.channels).toHaveLength(0);
    expect(() => off()).not.toThrow();
    expect(rt.removed).toHaveLength(0);
  });

  it("maps INSERT and UPDATE payloads into upserts", () => {
    const rt = fakeRealtime();
    const seen: unknown[] = [];
    subscribeTasks(rt.client, ["p1"], (c) => seen.push(c));

    rt.emit({ eventType: "INSERT", new: listRow, old: {} });
    rt.emit({ eventType: "UPDATE", new: { ...listRow, status: "thinking" }, old: {} });

    expect(seen).toEqual([
      { kind: "upsert", task: expect.objectContaining({ id: "t1", status: "backlog" }) },
      { kind: "upsert", task: expect.objectContaining({ id: "t1", status: "thinking" }) },
    ]);
  });

  it("names the fields an UPDATE left out, so the board does not read them as empty", () => {
    const rt = fakeRealtime();
    const seen: unknown[] = [];
    subscribeTasks(rt.client, ["p1"], (c) => seen.push(c));

    const { description: _description, session_report: _report, ...light } = listRow;
    rt.emit({ eventType: "UPDATE", new: light, old: {} });

    expect(seen).toEqual([{ kind: "upsert", task: expect.objectContaining({ id: "t1" }), unsent: ["description", "sessionReport"] }]);
  });

  it("tolerates a DELETE payload carrying only the primary key", () => {
    // RLS is not applied to DELETE events and this schema uses the default replica
    // identity, so `old` is `{ id }` and nothing else — mapping it as a task would crash.
    const rt = fakeRealtime();
    const seen: unknown[] = [];
    subscribeTasks(rt.client, ["p1"], (c) => seen.push(c));

    rt.emit({ eventType: "DELETE", new: {}, old: { id: "t1" } });
    rt.emit({ eventType: "DELETE", new: {}, old: {} });

    expect(seen).toEqual([{ kind: "delete", taskId: "t1" }]);
  });

  it("reports every channel state to the optional state callback", () => {
    const rt = fakeRealtime();
    const states: string[] = [];
    subscribeTasks(rt.client, ["p1"], () => {}, (s) => states.push(s));

    rt.setState("SUBSCRIBED");
    rt.setState("CHANNEL_ERROR");
    rt.setState("TIMED_OUT");
    rt.setState("CLOSED");

    expect(states).toEqual(["SUBSCRIBED", "CHANNEL_ERROR", "TIMED_OUT", "CLOSED"]);
  });

  it("tears down through removeChannel exactly once per unsubscribe", () => {
    const rt = fakeRealtime();
    const off = subscribeTasks(rt.client, ["p1"], () => {});
    off();
    expect(rt.removed).toHaveLength(1);
  });
});
