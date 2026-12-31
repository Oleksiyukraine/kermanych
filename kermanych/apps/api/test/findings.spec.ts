// apps/api/test/findings.spec.ts
// «Знахідки» (docs/specs/2026-10-13-agent-findings.md): the agent reports over the session's MCP
// server (no desktop app needed), the registry keeps the findings with their session, the
// session row carries the open count to the UI, and the operator's decision is recorded once.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HttpAdapterHost } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@kermanych/core";
import { RegistryService } from "../src/registry/registry.service";
import type { PreviewService } from "../src/preview/preview.service";
import type { ModelsService } from "../src/models/models.service";
import { BrowserMcpService } from "../src/browser/browser-mcp.service";
import type { DeviceApi } from "../src/device/device.contract";
import { SupervisorService } from "../src/supervisor/supervisor.service";
import { WorktreeService } from "../src/worktree/worktree.service";
import { SessionsController } from "../src/http/sessions.controller";
import { FindingsController } from "../src/findings/findings.controller";
import { findingBaseCheck } from "../src/findings/finding-base-check";
import { runGit } from "../src/git/run-git";
import { offlineAuth } from "./offline-auth";
import { stubSkills } from "./skills-stub";

const http = { httpAdapter: { getHttpServer: () => ({ address: () => ({ port: 4317 }) }) } } as unknown as HttpAdapterHost;
type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

const report = {
  title: "Preview port stays bound after session deletion",
  kind: "bug",
  context: "Deleting a session leaves its preview running.",
  evidence: ["apps/api/src/supervisor/supervisor.service.ts:1869"],
  acceptanceCriteria: ["Deleting a session frees its preview port"],
};

function make() {
  const registry = new RegistryService(":memory:");
  registry.upsertProject({ id: "p1", name: "p", localRepoPath: "/tmp/p1" });
  const s = registry.createSession({ projectId: "p1", name: "n", task: "t", worktreePath: "", branch: "b" });
  const other = registry.createSession({ projectId: "p1", name: "o", task: "t", worktreePath: "", branch: "o" });
  // The findings tools never reach the device.
  const mcp = new BrowserMcpService(registry, { urlOf: () => undefined } as unknown as PreviewService, {} as DeviceApi, http);
  const sup = new SupervisorService(registry, new WorktreeService(), offlineAuth(), stubSkills(), undefined as unknown as ModelsService, undefined, mcp);
  const events: ServerEvent[] = [];
  sup.events$.subscribe((e) => events.push(e));
  const call = async (name: string, args: Record<string, unknown> = {}, sessionId = s.id): Promise<CallResult> => {
    const reply = (await mcp.handle(sessionId, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: CallResult };
    return reply.result;
  };
  const updates = () => events.flatMap((e) => (e.type === "session_update" ? [e.session] : []));
  return { registry, s, other, sup, call, updates, ctl: new SessionsController(sup, registry, {} as PreviewService, {} as never) };
}

describe("report_finding / list_findings", () => {
  it("stores a report for the calling session only and pushes its open count", async () => {
    const { registry, s, other, call, updates } = make();
    const r = await call("report_finding", report);
    expect(r.isError).toBeUndefined();
    expect(r.content[0]!.text).toMatch(/^Recorded finding /);
    expect(registry.listFindings(s.id)).toEqual([
      expect.objectContaining({ ...report, sessionId: s.id, status: "open" }),
    ]);
    expect(registry.listFindings(other.id)).toEqual([]);
    expect(updates().at(-1)).toMatchObject({ id: s.id, openFindings: 1 });
    expect(registry.listSessions().find((x) => x.id === other.id)).not.toHaveProperty("openFindings");
  });

  it("refuses a malformed report with the field to fix, and stores nothing", async () => {
    const { registry, s, call, updates } = make();
    const r = await call("report_finding", { ...report, kind: "style" });
    expect(r).toEqual({ content: [{ type: "text", text: expect.stringMatching(/^Not recorded: `kind` must be one of/) }], isError: true });
    expect(registry.listFindings(s.id)).toEqual([]);
    expect(updates()).toEqual([]);
  });

  it("records and lists every problem, however many already wait, and still refuses a repeat", async () => {
    const { registry, s, call, updates } = make();
    const titles = Array.from({ length: 60 }, (_, i) => `Finding ${i}`);
    for (const title of titles) expect((await call("report_finding", { ...report, title, distinct: true })).isError).toBeUndefined();
    expect(updates().at(-1)).toMatchObject({ id: s.id, openFindings: 60 });
    const listed = (await call("list_findings")).content[0]!.text;
    for (const title of titles) expect(listed).toContain(`(bug) ${title}  id=`);
    // What stops an agent that repeats itself: the same report again is not a new finding.
    expect((await call("report_finding", { ...report, title: "Finding 7" })).isError).toBe(true);
    expect(registry.listFindings(s.id)).toHaveLength(60);
  });

  it("lists every state with the filed target", async () => {
    const { registry, s, call } = make();
    expect((await call("list_findings")).content[0]!.text).toMatch(/No findings/);
    await call("report_finding", { ...report, title: "A" });
    await call("report_finding", { ...report, title: "B", kind: "docs" });
    await call("report_finding", { ...report, title: "C" });
    await call("report_finding", { ...report, title: "D", kind: "security" });
    const [a, b, , d] = registry.listFindings(s.id);
    registry.resolveFinding(s.id, a!.id, { status: "filed", target: { kind: "jira", key: "KRM-7", url: "https://x.atlassian.net/browse/KRM-7" } });
    registry.resolveFinding(s.id, b!.id, { status: "dismissed" });
    registry.resolveFinding(s.id, d!.id, { status: "filed", target: { kind: "plane", key: "WEB-12", url: "https://app.plane.so/team/browse/WEB-12/" } });
    const text = (await call("list_findings")).content[0]!.text.split("\n");
    expect(text).toEqual([
      "Reported by this session:",
      expect.stringMatching(/^- \[filed → Jira KRM-7\] \(bug\) A {2}id=\S+ {2}reported \d{4}-\d\d-\d\d$/),
      expect.stringMatching(/^- \[dismissed\] \(docs\) B {2}id=/),
      expect.stringMatching(/^- \[open\] \(bug\) C {2}id=/),
      expect.stringMatching(/^- \[filed → Plane WEB-12\] \(security\) D {2}id=/),
    ]);
  });

  it("lists the other sessions of the project too, never another project's, and searches them", async () => {
    const { registry, s, other, call } = make();
    registry.upsertProject({ id: "p2", name: "q", localRepoPath: "/tmp/p2" });
    const stranger = registry.createSession({ projectId: "p2", name: "x", task: "t", worktreePath: "", branch: "x" });
    await call("report_finding", report, other.id);
    await call("report_finding", { ...report, title: "Login form loses the typed email", evidence: ["src/login.ts:4"] }, other.id);
    await call("report_finding", { ...report, title: "Foreign project secret" }, stranger.id);
    const text = (await call("list_findings")).content[0]!.text;
    expect(text).toMatch(/^Reported by other sessions of this project, newest first:\n- \[open\] \(bug\) Login form/);
    expect(text).toContain(report.title);
    expect(text).not.toContain("Foreign");
    const found = (await call("list_findings", { search: "login.ts" })).content[0]!.text.split("\n");
    expect(found).toEqual(["Reported by other sessions of this project, newest first:", expect.stringMatching(/Login form/)]);
    expect((await call("list_findings", { search: "kubernetes" })).content[0]!.text).toBe("No finding of this project matches «kubernetes».");
  });

  it("names a similar finding instead of recording; duplicateOf joins it, distinct records anew", async () => {
    const { registry, s, other, call, updates } = make();
    await call("report_finding", report, other.id);
    const [first] = registry.listFindings(other.id);
    const again = { ...report, title: "Preview port stays bound once a session is deleted", evidence: ["apps/api/src/supervisor/supervisor.service.ts:1900"] };

    const refused = await call("report_finding", again);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(`id=${first!.id}`);
    expect(refused.content[0]!.text).toMatch(/`duplicateOf`.*`distinct: true`/s);
    expect(registry.listFindings(s.id)).toEqual([]);
    expect(updates()).toHaveLength(1);

    const joined = await call("report_finding", { ...again, duplicateOf: first!.id });
    expect(joined.isError).toBeUndefined();
    expect(joined.content[0]!.text).toMatch(/2 sessions have seen it now/);
    expect(registry.listFindings(s.id)).toEqual([]);
    expect(registry.listFindings(other.id)[0]!.sightings).toEqual([
      { sessionId: s.id, evidence: again.evidence, createdAt: expect.any(String) },
    ]);
    expect((await call("list_findings")).content[0]!.text).toMatch(/seen by 2 sessions/);
    // Nothing new waits for the operator, so no counter moved.
    expect(updates()).toHaveLength(1);

    expect((await call("report_finding", { ...again, distinct: true })).isError).toBeUndefined();
    expect(registry.listFindings(s.id)).toHaveLength(1);
  });

  it("refuses duplicateOf of another project's finding or a bad flag, and ignores its own", async () => {
    const { registry, s, call } = make();
    registry.upsertProject({ id: "p2", name: "q", localRepoPath: "/tmp/p2" });
    const stranger = registry.createSession({ projectId: "p2", name: "x", task: "t", worktreePath: "", branch: "x" });
    await call("report_finding", report, stranger.id);
    const [foreign] = registry.listFindings(stranger.id);
    expect(await call("report_finding", { ...report, duplicateOf: foreign!.id })).toEqual({
      content: [{ type: "text", text: `Not recorded: this project has no finding ${foreign!.id}.` }],
      isError: true,
    });
    expect((await call("report_finding", { ...report, distinct: "yes" })).content[0]!.text).toMatch(/`distinct` must be true or false/);
    await call("report_finding", report);
    const [mine] = registry.listFindings(s.id);
    expect((await call("report_finding", { ...report, duplicateOf: mine!.id })).content[0]!.text).toMatch(/reported by this session already/);
    expect(registry.listFindings(s.id)[0]!.sightings).toBeUndefined();
  });

  it("opens a resolved finding again when another session sees it, saying what had closed it", async () => {
    const { registry, s, other, call, updates } = make();
    const add = (title: string) => registry.addFinding(other.id, { ...report, kind: "bug", title }).id;
    const [merged, obsolete] = [add("Merged one"), add("Obsolete one")];
    registry.resolveFinding(other.id, merged, { status: "filed", target: { kind: "board", taskId: "t1" } });
    registry.resolveFinding(other.id, obsolete, { status: "filed", target: { kind: "board", taskId: "t2" } });
    registry.resolveFindingsOfTask("t1", { prs: ["https://github.com/o/r/pull/7"] });
    registry.resolveFindingsOfTask("t2", { notNeeded: "The file is gone." });
    let listed = (await call("list_findings")).content[0]!.text;
    expect(listed).toContain("- [resolved → https://github.com/o/r/pull/7] (bug) Merged one");
    expect(listed).toContain("- [resolved, no longer relevant] (bug) Obsolete one");
    expect((await call("read_findings", { ids: [obsolete] })).content[0]!.text).toContain("Resolved: closed as no longer relevant: The file is gone.");

    // The refusal warns that an older branch still has the problem.
    const refused = await call("report_finding", { ...report, title: "Merged one" });
    expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/already contains its fix/) }] });
    expect(registry.getFinding(merged)!.status).toBe("resolved");

    const joined = await call("report_finding", { ...report, title: "Merged one", evidence: ["src/again.ts:3"], duplicateOf: merged });
    expect(joined.content[0]!.text).toMatch(/2 sessions have seen it now\. It was resolved and is open again/);
    await call("report_finding", { ...report, title: "Obsolete one", duplicateOf: obsolete });
    const back = registry.getFinding(merged)!;
    expect(back).toMatchObject({ status: "open", recurrence: { at: expect.any(String), prs: ["https://github.com/o/r/pull/7"] }, sightings: [{ sessionId: s.id, evidence: ["src/again.ts:3"] }] });
    expect(back).not.toHaveProperty("target");
    expect(back).not.toHaveProperty("prs");
    expect(registry.getFinding(obsolete)).toMatchObject({ status: "open", recurrence: { prs: [], notNeeded: "The file is gone." } });
    expect(registry.getFinding(obsolete)).not.toHaveProperty("notNeeded");
    // The counter of the session that reported it moves, not the caller's.
    expect(updates().at(-1)).toMatchObject({ id: other.id, openFindings: 2 });

    listed = (await call("list_findings")).content[0]!.text;
    expect(listed).toContain("- [open, came back after https://github.com/o/r/pull/7] (bug) Merged one");
    expect(listed).toContain("- [open, came back after it was closed as no longer relevant] (bug) Obsolete one");
    expect((await call("read_findings", { ids: [merged] })).content[0]!.text).toMatch(/Came back \d{4}-\d\d-\d\d\. Before that it was fixed by the merged https:\/\/github.com\/o\/r\/pull\/7/);

    // Filed anew it is still the one that came back; resolved anew, the new pull request speaks for it.
    registry.resolveFinding(other.id, merged, { status: "filed", target: { kind: "board", taskId: "t3" } });
    expect((await call("list_findings")).content[0]!.text).toContain("[filed → board card, came back after https://github.com/o/r/pull/7]");
    registry.resolveFindingsOfTask("t3", { prs: ["https://github.com/o/r/pull/9"] });
    expect((await call("list_findings")).content[0]!.text).toContain("[resolved → https://github.com/o/r/pull/9]");
  });

  it("keeps a dismissed finding dismissed when another session sees it, and only adds the evidence", async () => {
    const { registry, s, other, call, updates } = make();
    const f = registry.addFinding(other.id, { ...report, kind: "bug" });
    registry.resolveFinding(other.id, f.id, { status: "dismissed" });
    expect((await call("report_finding", { ...report, duplicateOf: f.id })).content[0]!.text).toMatch(/\[dismissed\].*No new finding was recorded/);
    expect(registry.getFinding(f.id)).toMatchObject({ status: "dismissed", sightings: [{ sessionId: s.id }] });
    expect(registry.getFinding(f.id)).not.toHaveProperty("recurrence");
    expect(updates()).toEqual([]);
  });

  it("answers a deleted session with a tool error", async () => {
    const { registry, s, call } = make();
    registry.removeSession(s.id);
    const r = await call("report_finding", report);
    expect(r).toEqual({ content: [{ type: "text", text: "This session no longer exists." }], isError: true });
  });
});

describe("registry ownership", () => {
  it("findings go with their session and with their project", async () => {
    const { registry, s, other, call } = make();
    await call("report_finding", report);
    await call("report_finding", { ...report, distinct: true }, other.id);
    registry.removeSession(s.id);
    expect(registry.listFindings(s.id)).toEqual([]);
    expect(registry.listFindings(other.id)).toHaveLength(1);
    registry.removeProject("p1");
    expect(registry.listFindings(other.id)).toEqual([]);
  });

  it("a sighting goes with the session that added it and with the finding it joined", async () => {
    const { registry, s, other, call } = make();
    const third = registry.createSession({ projectId: "p1", name: "3", task: "t", worktreePath: "", branch: "c" });
    await call("report_finding", report);
    const [f] = registry.listFindings(s.id);
    await call("report_finding", { ...report, duplicateOf: f!.id }, other.id);
    await call("report_finding", { ...report, duplicateOf: f!.id }, third.id);
    registry.removeSession(other.id);
    expect(registry.listFindings(s.id)[0]!.sightings?.map((x) => x.sessionId)).toEqual([third.id]);
    registry.removeSession(s.id);
    // The finding is gone; so is the third session's sighting of it, and nothing else broke.
    expect(registry.listProjectFindings(["p1"], "all")).toEqual([]);
    await call("report_finding", report, third.id);
    expect(registry.listFindings(third.id)[0]!.sightings).toBeUndefined();
  });
});

describe("a card's merged work", () => {
  it("resolves every finding still filed as that card, and none the operator moved on", () => {
    const { registry, s } = make();
    const add = (title: string) => registry.addFinding(s.id, { ...report, kind: "bug", title }).id;
    const ids = { one: add("one"), two: add("two"), dismissed: add("dismissed"), elsewhere: add("elsewhere"), jira: add("jira"), open: add("open") };
    // Three went to the card first; the operator took them back and decided otherwise.
    registry.fileFindingsTo([ids.one, ids.two, ids.dismissed, ids.elsewhere, ids.jira], "card");
    registry.reopenFindingsOf([ids.dismissed, ids.elsewhere, ids.jira], "card");
    registry.resolveFinding(s.id, ids.dismissed, { status: "dismissed" });
    registry.resolveFinding(s.id, ids.elsewhere, { status: "filed", target: { kind: "board", taskId: "other-card" } });
    registry.resolveFinding(s.id, ids.jira, { status: "filed", target: { kind: "jira", key: "K-1", url: "https://x.atlassian.net/browse/K-1" } });

    expect(registry.resolveFindingsOfTask("card", { prs: ["https://github.com/o/r/pull/7"] }).sort()).toEqual([ids.one, ids.two].sort());
    const status = Object.fromEntries(registry.listFindings(s.id).map((f) => [f.title, f.status]));
    expect(status).toEqual({ one: "resolved", two: "resolved", dismissed: "dismissed", elsewhere: "filed", jira: "filed", open: "open" });
    // Once more changes nothing: a finding already resolved keeps what resolved it.
    expect(registry.resolveFindingsOfTask("card", { notNeeded: "x" })).toEqual([]);
    expect(registry.getFinding(ids.one)).toMatchObject({ target: { kind: "board", taskId: "card" }, prs: ["https://github.com/o/r/pull/7"] });
  });
});

describe("GET /findings", () => {
  it("lists the scope's findings newest first with their session, open only unless asked", async () => {
    const { registry, s, other, sup, call } = make();
    registry.upsertProject({ id: "p2", name: "q", localRepoPath: "/tmp/p2" });
    const stranger = registry.createSession({ projectId: "p2", name: "x", task: "t", worktreePath: "", branch: "x" });
    registry.updateSession(other.id, { status: "merged", archived: true });
    await call("report_finding", report);
    await call("report_finding", { ...report, title: "Archived session report", distinct: true }, other.id);
    await call("report_finding", { ...report, title: "Other project", distinct: true }, stranger.id);
    const ctl = new FindingsController(registry, sup);
    const [first] = registry.listFindings(s.id);
    registry.resolveFinding(s.id, first!.id, { status: "dismissed" });

    expect(ctl.list("p1")).toEqual([
      expect.objectContaining({ title: "Archived session report", projectId: "p1", sessionId: other.id, sessionName: "o", sessionBranch: "o", status: "open" }),
    ]);
    expect(ctl.list("p1", "all").map((f) => f.title)).toEqual(["Archived session report", report.title]);
    expect(ctl.list(undefined, "all")).toHaveLength(3);
    expect(ctl.list("")).toEqual([]);
    expect(() => ctl.list("p1", "closed")).toThrow(expect.objectContaining({ status: 400 }));
  });

  it("marks a finding of a «Посіпака» or «Розклад» run", async () => {
    const { registry, sup, call } = make();
    const minion = registry.createSession({ projectId: "p1", name: "m", task: "t", worktreePath: "", branch: "m", minion: true });
    await call("report_finding", report, minion.id);
    expect(new FindingsController(registry, sup).list("p1")[0]).toMatchObject({ sessionOrigin: "minion" });
  });
});

describe("findings routes", () => {
  it("records a filing once, drops the open count, and refuses a second decision", async () => {
    const { s, call, ctl, updates } = make();
    await call("report_finding", report);
    const [f] = ctl.listFindings(s.id);
    const filed = ctl.findingFiled(s.id, f!.id, { kind: "board", taskId: "t-1" });
    expect(filed).toMatchObject({ id: f!.id, status: "filed", target: { kind: "board", taskId: "t-1" } });
    expect(updates().at(-1)).toMatchObject({ id: s.id });
    expect(updates().at(-1)).not.toHaveProperty("openFindings");
    expect(() => ctl.dismissFinding(s.id, f!.id)).toThrow(expect.objectContaining({ status: 400, message: "finding is not open" }));
  });

  it("takes a dismissed or resolved finding back among the open ones, and no other", () => {
    const { registry, s, ctl, updates } = make();
    const add = (title: string) => registry.addFinding(s.id, { ...report, kind: "bug", title }).id;
    const [dismissed, merged, obsolete, filed] = [add("dismissed"), add("merged"), add("obsolete"), add("filed")];
    ctl.dismissFinding(s.id, dismissed);
    ctl.findingFiled(s.id, merged, { kind: "board", taskId: "t1" });
    ctl.findingFiled(s.id, obsolete, { kind: "board", taskId: "t2" });
    ctl.findingFiled(s.id, filed, { kind: "board", taskId: "t3" });
    registry.resolveFindingsOfTask("t1", { prs: ["https://github.com/o/r/pull/7"] });
    registry.resolveFindingsOfTask("t2", { notNeeded: "gone" });

    for (const id of [dismissed, merged, obsolete]) {
      const f = ctl.reopenFinding(s.id, id);
      expect(f).toEqual(registry.listFindings(s.id).find((x) => x.id === id));
      expect(f.status).toBe("open");
      // The operator's own click is no recurrence, and nothing of the closing stays.
      for (const key of ["target", "prs", "notNeeded", "recurrence"]) expect(f).not.toHaveProperty(key);
    }
    expect(updates().at(-1)).toMatchObject({ id: s.id, openFindings: 3 });
    for (const id of [filed, merged]) expect(() => ctl.reopenFinding(s.id, id)).toThrow(expect.objectContaining({ status: 400, message: "finding is not closed" }));
    expect(() => ctl.reopenFinding(s.id, "nope")).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("404s an unknown session or finding, 400s a malformed target", async () => {
    const { s, call, ctl } = make();
    await call("report_finding", report);
    const [f] = ctl.listFindings(s.id);
    expect(() => ctl.listFindings("nope")).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => ctl.dismissFinding(s.id, "nope")).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => ctl.findingFiled(s.id, f!.id, { kind: "jira", key: "K-1", url: "javascript:alert(1)" })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => ctl.findingFiled(s.id, f!.id, { kind: "plane", key: "WEB-1", url: "javascript:alert(1)" })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => ctl.findingFiled(s.id, f!.id, { kind: "board" })).toThrow(expect.objectContaining({ status: 400 }));
    expect(ctl.listFindings(s.id)[0]!.status).toBe("open");
  });
});

describe("findingBaseCheck", () => {
  // A commit of `files` dated `at`, so `--since` has something on either side of the report.
  async function commit(dir: string, files: Record<string, string>, subject: string, at: string): Promise<void> {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    await runGit(dir, ["add", "-A"], { env });
    await runGit(dir, ["commit", "-q", "-m", subject], { env });
  }

  it("names the base commits that changed the evidence's files after the report, sightings included", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kmq-base-check-"));
    try {
      await runGit(dir, ["init", "-q"]);
      await commit(dir, { "src/login.ts": "a", "src/other.ts": "a" }, "start", "2026-01-01T00:00:00Z");
      await commit(dir, { "src/login.ts": "b" }, "login before the report", "2026-01-15T00:00:00Z");
      await commit(dir, { "src/login.ts": "c" }, "fix: keep the typed email", "2026-03-01T00:00:00Z");
      await commit(dir, { "src/other.ts": "b" }, "unrelated", "2026-03-02T00:00:00Z");
      await commit(dir, { "lib/session.ts": "a" }, "touch the sighting's file", "2026-03-03T00:00:00Z");
      const check = await findingBaseCheck(dir, {
        evidence: ["src/login.ts:4 — the email is cleared", "pnpm test"],
        sightings: [{ sessionId: "x", evidence: ["lib/session.ts:9", "src/gone.ts:1"], createdAt: "2026-02-02T00:00:00.000Z" }],
        createdAt: "2026-02-01T00:00:00.000Z",
      });
      expect(check).toEqual({
        at: expect.any(String),
        paths: ["src/login.ts", "lib/session.ts", "src/gone.ts"],
        commits: [
          { sha: expect.stringMatching(/^[0-9a-f]{40}$/), at: expect.stringMatching(/^2026-03-03T/), subject: "touch the sighting's file" },
          { sha: expect.stringMatching(/^[0-9a-f]{40}$/), at: expect.stringMatching(/^2026-03-01T/), subject: "fix: keep the typed email" },
        ],
      });
      // Nothing changed since: the check holds no commits. No file named: no check at all.
      expect((await findingBaseCheck(dir, { evidence: ["src/other.ts:1"], createdAt: "2026-04-01T00:00:00.000Z" }))?.commits).toEqual([]);
      expect(await findingBaseCheck(dir, { evidence: ["pnpm test"], createdAt: "2026-02-01T00:00:00.000Z" })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
