// What the phone of «Пульт» hears (docs/specs/2026-11-24-mobile-remote-control.md → Whitelist, «live
// updates»): only the sessions the sidebar's mark counts, only their status and transcript events,
// in the phone's projection.
import { describe, expect, it } from "vitest";
import { toRemoteSession, type ServerEvent, type Session } from "@kermanych/core";
import { listedSessions, RemoteFeed } from "../src/remote/remote-feed";
import { RegistryService } from "../src/registry/registry.service";

function session(over: Partial<Session> & { id: string }): Session {
  return {
    projectId: "p1",
    name: over.id,
    task: "",
    worktreePath: "/secret",
    branch: "b",
    worktree: true,
    kind: "agent",
    status: "thinking",
    createdAt: "2026-11-24T09:00:00.000Z",
    lastActivityAt: "2026-11-24T10:00:00.000Z",
    ...over,
  } as Session;
}

function feedOver(rows: { current: Session[] }) {
  return new RemoteFeed({
    sessions: () => rows.current,
    session: (id) => rows.current.find((s) => s.id === id),
    projects: () => [
      { id: "p1", name: "Shop", color: "#f00" },
      { id: "p2", name: "Empty" },
    ],
  });
}

describe("listedSessions", () => {
  it("lists tracked work, «needs you» first, then the latest activity", () => {
    const rows = [
      session({ id: "a", lastActivityAt: "2026-11-24T10:00:00.000Z" }),
      session({ id: "b", status: "error", lastActivityAt: "2026-11-24T08:00:00.000Z" }),
      session({ id: "c", lastActivityAt: "2026-11-24T11:00:00.000Z" }),
      session({ id: "chat", kind: "chat" }),
      session({ id: "merged", status: "merged" }),
      session({ id: "fork", kind: "discussion", parentSessionId: "merged" }),
      session({ id: "card", kind: "task", status: "backlog" }),
    ];
    expect(listedSessions(rows).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("puts a turn that awaits the operator above working agents, but not an unattended run's", () => {
    const rows = [
      session({ id: "working", lastActivityAt: "2026-11-24T11:00:00.000Z" }),
      session({ id: "minion", status: "done", minion: true, lastActivityAt: "2026-11-24T10:30:00.000Z" }),
      session({ id: "yours", status: "done", lastActivityAt: "2026-11-24T08:00:00.000Z" }),
    ];
    expect(listedSessions(rows).map((s) => s.id)).toEqual(["yours", "working", "minion"]);
    expect(new RemoteFeed({ sessions: () => rows, session: () => undefined, projects: () => [] }).list().sessions.map((s) => [s.id, s.awaitsOperator ?? false])).toEqual([
      ["yours", true],
      ["working", false],
      ["minion", false],
    ]);
  });
});

// docs/specs/2027-01-02-surface-pending-delegations.md
describe("tasks proposed by an agent", () => {
  it("lift their author and travel as a number, until none waits", () => {
    const rows = {
      current: [
        session({ id: "working", lastActivityAt: "2026-11-24T11:00:00.000Z" }),
        session({ id: "author", status: "stopped", lastActivityAt: "2026-11-24T08:00:00.000Z", delegations: { total: 3, proposed: 2 } }),
        session({ id: "decided", status: "stopped", lastActivityAt: "2026-11-24T09:00:00.000Z", delegations: { total: 3, proposed: 0 } }),
        session({ id: "archived", status: "done", archived: true, delegations: { total: 1, proposed: 1 } }),
      ],
    };
    const feed = feedOver(rows);
    expect(feed.list().sessions.map((s) => [s.id, s.waitingDelegations])).toEqual([
      ["author", 2],
      ["working", undefined],
      ["decided", undefined],
    ]);
    const next = { ...rows.current[1]!, delegations: { total: 3, proposed: 1 } };
    expect(feed.map({ type: "session_update", session: next })).toEqual([{ type: "session", session: expect.objectContaining({ id: "author", waitingDelegations: 1 }) }]);
    expect(toRemoteSession({ ...next, delegations: { total: 3, proposed: 0 } })).not.toHaveProperty("waitingDelegations");
  });
});

describe("RemoteFeed", () => {
  it("lists the projects that have listed sessions, without paths", () => {
    const rows = { current: [session({ id: "a" })] };
    const list = feedOver(rows).list();
    expect(list.projects).toEqual([{ id: "p1", name: "Shop", color: "#f00" }]);
    expect(list.sessions[0]).not.toHaveProperty("worktreePath");
  });

  it("forwards a listed session's update, and drops what is not the phone's", () => {
    const rows = { current: [session({ id: "a" }), session({ id: "chat", kind: "chat" })] };
    const feed = feedOver(rows);
    feed.list();
    const next = session({ id: "a", status: "waiting_input" });
    rows.current = [next, rows.current[1]!];
    expect(feed.map({ type: "session_update", session: next })).toEqual([{ type: "session", session: expect.objectContaining({ id: "a", status: "waiting_input" }) }]);
    expect(feed.map({ type: "session_update", session: rows.current[1]! })).toEqual([]);
    for (const e of [
      { type: "preview_update", sessionId: "a", state: null },
      { type: "subagents_update", sessionId: "a", subagents: [] },
      { type: "minion_update", state: {} },
      { type: "git_clone", state: {} },
    ] as unknown as ServerEvent[])
      expect(feed.map(e)).toEqual([]);
  });

  it("carries transcript events of listed sessions only", () => {
    const rows = { current: [session({ id: "a" }), session({ id: "chat", kind: "chat" })] };
    const feed = feedOver(rows);
    feed.list();
    const entry = { kind: "assistant_text", id: "t", at: 1, text: "hi" } as const;
    expect(feed.map({ type: "transcript_append", sessionId: "a", entry })).toEqual([{ type: "transcript_append", sessionId: "a", entry }]);
    expect(feed.map({ type: "transcript_append", sessionId: "chat", entry })).toEqual([]);
    expect(feed.map({ type: "transcript_reset", sessionId: "chat", entries: [] })).toEqual([]);
    expect(feed.map({ type: "transcript_update", sessionId: "a", id: "t", status: "ok" })).toEqual([{ type: "transcript_update", sessionId: "a", id: "t", status: "ok" }]);
  });

  it("says a session left when it is archived, and takes its forks with a merged parent", () => {
    const parent = session({ id: "p" });
    const fork = session({ id: "f", kind: "discussion", parentSessionId: "p" });
    const rows = { current: [parent, fork] };
    const feed = feedOver(rows);
    expect(feed.list().sessions.map((s) => s.id).sort()).toEqual(["f", "p"]);
    const merged = { ...parent, status: "merged" as const };
    rows.current = [merged, fork];
    expect(feed.map({ type: "session_update", session: merged })).toEqual([
      { type: "session_removed", sessionId: "p" },
      { type: "session_removed", sessionId: "f" },
    ]);
    expect(feed.isListed("f")).toBe(false);
    // Transcript events of a session that left are not the phone's any more.
    expect(feed.map({ type: "transcript_reset", sessionId: "f", entries: [] })).toEqual([]);
  });

  it("announces a session entering the list, and its removal once", () => {
    const rows = { current: [] as Session[] };
    const feed = feedOver(rows);
    feed.list();
    const fresh = session({ id: "n", status: "queued" });
    rows.current = [fresh];
    expect(feed.map({ type: "session_update", session: fresh })).toEqual([{ type: "session", session: expect.objectContaining({ id: "n" }) }]);
    expect(feed.map({ type: "session_removed", sessionId: "n" })).toEqual([{ type: "session_removed", sessionId: "n" }]);
    expect(feed.map({ type: "session_removed", sessionId: "n" })).toEqual([]);
  });

  it("re-sends the list when a project changes", () => {
    const rows = { current: [session({ id: "a" })] };
    const feed = feedOver(rows);
    const out = feed.map({ type: "project_removed", projectId: "p2" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "list", sessions: [expect.objectContaining({ id: "a" })] });
  });
});

// The feed reads the rows still in play (registry.listActiveSessions), not the whole history
// (docs/specs/2026-12-17-performance-16gb.md, decision 6): it must list what it listed over all rows.
describe("RemoteFeed over the registry's rows in play", () => {
  function registryFeed() {
    const r = new RegistryService(":memory:");
    const g = r.upsertProject({ id: "p1", name: "Shop", localRepoPath: "/tmp/kmq-feed" });
    const make = (name: string, over: { kind?: Session["kind"]; parentSessionId?: string } = {}) =>
      r.createSession({ projectId: g.id, name, task: name, worktreePath: "/wt", branch: name, ...over });
    const feed = new RemoteFeed({ sessions: () => r.listActiveSessions(), session: (id) => r.getSession(id), projects: () => r.listProjects() });
    return { r, make, feed };
  }

  it("keeps a fork of a merged parent out, and a fork of a live one in whatever its own row says", () => {
    const { r, make, feed } = registryFeed();
    const done = make("done");
    r.updateSession(done.id, { status: "merged" });
    const orphanFork = make("orphan-fork", { kind: "discussion", parentSessionId: done.id });
    r.updateSession(orphanFork.id, { status: "thinking" });
    const live = make("live");
    r.updateSession(live.id, { status: "thinking" });
    const closedFork = make("closed-fork", { kind: "discussion", parentSessionId: live.id });
    r.updateSession(closedFork.id, { status: "merged" });
    const listed = feed.list().sessions.map((s) => s.id);
    expect(listed.sort()).toEqual([live.id, closedFork.id].sort());
    expect(listed).not.toContain(orphanFork.id);
    expect(listedSessions(r.listActiveSessions()).map((s) => s.id)).toEqual(listedSessions(r.listSessions()).map((s) => s.id));
  });

  it("sends a listed session again on its heartbeat, and nothing for one it does not list", () => {
    const { r, make, feed } = registryFeed();
    const live = make("live");
    r.updateSession(live.id, { status: "thinking" });
    const chat = make("chat", { kind: "chat" });
    feed.list();
    expect(feed.map({ type: "session_heartbeat", sessionId: live.id, lastEventAt: 1 })).toEqual([{ type: "session", session: expect.objectContaining({ id: live.id }) }]);
    expect(feed.map({ type: "session_heartbeat", sessionId: chat.id, lastEventAt: 1 })).toEqual([]);
  });
});
