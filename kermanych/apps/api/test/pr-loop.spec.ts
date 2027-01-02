// apps/api/test/pr-loop.spec.ts
// «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md) over a real registry and a fake
// GitHost (docs/specs/2026-12-07-git-providers.md): the host's own reading — GitHub's check runs,
// Actions fallback, author associations — is the adapters' (git-host specs); here the host answers
// in the normalised shapes and the loop's rules are what is tested. The supervisor is a fake with
// the few public members PrLoopService reads: the sessions, the PR source, the send, the events.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Subject } from "rxjs";
import {
  commentKey,
  isReadyToMerge,
  PR_LOOP_MARKER,
  type GitProvider,
  type GitRepo,
  type PrLoopCheck,
  type PrLoopComment,
  type PrLoopState,
  type PullRef,
  type RepoRef,
  type ServerEvent,
  type Session,
} from "@kermanych/core";
import { RegistryService } from "../src/registry/registry.service";
import { PrLoopService } from "../src/pr-loop/pr-loop.service";
import { PrLoopController } from "../src/http/pr-loop.controller";
import { nativeStarting } from "../src/native/native-session.service";
import { GitHostHttpError, type GitHost, type HostChecks, type HostCiLog, type HostComments, type HostPull, type HostReview } from "../src/git-host/git-host";

const P = "66666666-6666-4666-8666-666666666666";
const T0 = Date.parse("2026-11-23T12:00:00Z");
const min = (n: number) => n * 60_000;
const at = (ms: number) => new Date(ms).toISOString();
const HEAD = "a".repeat(40);

// ── The fake host ────────────────────────────────────────────────────────────────────────────
// Every repository's PR answers with the same data: the session's own `o/r` #7 and a cross-repo
// session's linked `o/r2` #9 alike.
type Fake = {
  // undefined: nothing names the provider (an unknown host, no override).
  provider: GitProvider | undefined;
  pull: { state: HostPull["state"]; sha: string; mergeable?: HostPull["mergeable"] };
  checks: HostChecks;
  reviews: HostReview[];
  comments: HostComments;
  // A branch's PRs per repository path; none by default.
  listed: Record<string, HostPull[]>;
  // Thrown by every read.
  fail?: unknown;
};
let fake: Fake;
let calls: string[];

const hostPull = (ref: PullRef): HostPull => ({
  number: ref.number,
  url: `https://${ref.host}/${ref.path}/pull/${ref.number}`,
  state: fake.pull.state,
  title: "t",
  headSha: fake.pull.sha,
  headBranch: "kermanych/s1",
  base: "dev",
  createdAt: at(T0 - min(60)),
  ...(fake.pull.state === "merged" ? { mergedAt: at(T0) } : {}),
  ...(fake.pull.mergeable ? { mergeable: fake.pull.mergeable } : {}),
});

class FakeHost implements GitHost {
  readonly host = "git.example";
  constructor(readonly provider: GitProvider) {}
  private read(what: string): void {
    calls.push(what);
    if (fake.fail) throw fake.fail;
  }
  async pull(ref: PullRef): Promise<HostPull> {
    this.read(`pull ${ref.path}#${ref.number}`);
    return hostPull(ref);
  }
  async pullsByBranch(repo: RepoRef, branch: string, state: "open" | "closed" | "all"): Promise<HostPull[]> {
    this.read(`pulls ${repo.path} ${branch} ${state}`);
    return (fake.listed[repo.path] ?? []).filter((p) => state === "all" || (state === "open") === (p.state === "open"));
  }
  async checks(repo: RepoRef): Promise<HostChecks> {
    this.read(`checks ${repo.path}`);
    return fake.checks;
  }
  async reviews(repo: RepoRef): Promise<HostReview[]> {
    this.read(`reviews ${repo.path}`);
    return fake.reviews;
  }
  async comments(repo: RepoRef): Promise<HostComments> {
    this.read(`comments ${repo.path}`);
    return fake.comments;
  }
  user(): Promise<{ login: string }> {
    throw new Error("not read by the loop");
  }
  repos(): Promise<GitRepo[]> {
    throw new Error("not read by the loop");
  }
  openPull(): Promise<HostPull> {
    throw new Error("not read by the loop");
  }
  editPull(): Promise<HostPull> {
    throw new Error("not read by the loop");
  }
  reply(): Promise<{ url: string }> {
    throw new Error("not read by the loop");
  }
  ciLog(): Promise<HostCiLog> {
    throw new Error("not read by the loop");
  }
}

const check = (name: string, state: PrLoopCheck["state"], startedMinAgo = 10): PrLoopCheck => ({
  name,
  state,
  url: `https://ci.example/${name}`,
  startedAt: at(T0 - min(startedMinAgo)),
  id: `check:${name}`,
});
let nextId = 100;
const conv = (trusted: boolean, body: string, minAgo: number): PrLoopComment => {
  const id = nextId++;
  return {
    key: commentKey("conversation", id),
    kind: "conversation",
    id,
    author: trusted ? "owner" : `stranger-${id}`,
    trusted,
    body,
    url: `https://git.example/o/r/pull/7#comment-${id}`,
    createdAt: at(T0 - min(minAgo)),
  };
};
const say = (...comments: PrLoopComment[]) => {
  fake.comments = { ...fake.comments, comments };
};

// ── The fake supervisor ──────────────────────────────────────────────────────────────────────
let reg: RegistryService;
let dir: string;
let events: Subject<ServerEvent>;
let prompts: Subject<string>;
let sent: { id: string; text: string; loopTurn: boolean }[];
let published: ServerEvent[];
let live: Record<string, Partial<Session>>;
let token: string;
let now: number;
// What the supervisor's local merge check (prMergeable) answers, and what it was asked.
let localMerge: "clean" | "conflict" | "unknown";
let mergeAsked: { base: string; head: string; provider: GitProvider }[];

function service(r = reg): PrLoopService {
  const sup = {
    events$: events,
    operatorPrompt$: prompts,
    mergedSessions: () => r.listSessions().map((s) => ({ ...s, ...live[s.id] })),
    activeSessions: () => r.listActiveSessions().map((s) => ({ ...s, ...live[s.id] })),
    mergedSession: (id: string) => {
      const s = r.getSession(id);
      return s && { ...s, ...live[s.id] };
    },
    // As SupervisorService.prSource: the bound repo `/be` is `o/r2`, any other `o/r`.
    prSource: async (x: { prUrl?: string; repoPath: string }) => {
      const provider = fake.provider;
      if (!provider) return { token, stored: null, remote: null };
      const m = /\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(x.prUrl ?? "");
      const stored = m ? { provider, host: "git.example", path: m[1]!, number: Number(m[2]) } : null;
      const remote = { provider, host: "git.example", path: x.repoPath === "/be" ? "o/r2" : "o/r" };
      return { provider, token, stored, remote, host: new FakeHost(provider) };
    },
    prMergeable: async (_r: unknown, base: string, head: string, provider: GitProvider) => {
      mergeAsked.push({ base, head, provider });
      return localMerge;
    },
    // As SupervisorService.prRepos: in a multi-repo session no worktree is the agent's working
    // directory, so every repository is `apart` — a round names the worktree it works in.
    prRepos: (s: Session) => [
      { projectId: s.projectId, name: "g", repoPath: "/repo", dir: s.worktreePath, base: "dev", ...(s.prUrl ? { prUrl: s.prUrl } : {}), linked: false, apart: !!s.extraRepos?.length },
      ...(s.extraRepos ?? []).map((x) => ({ projectId: x.projectId, name: "be", repoPath: "/be", dir: x.worktreePath, base: "main", ...(x.prUrl ? { prUrl: x.prUrl } : {}), linked: true, apart: true })),
    ],
    sessionPulls: (_s: Session, _base: string, pulls: HostPull[]) => pulls,
    syncBaseOf: (b: string) => b,
    sendLoopFeedback: async (id: string, text: string, opts: { loopTurn: boolean }) => {
      sent.push({ id, text, loopTurn: opts.loopTurn });
      if (opts.loopTurn) live[id] = { ...live[id], loopTurn: true };
    },
    publish: (e: ServerEvent) => published.push(e),
  };
  const svc = new PrLoopService(r, sup as never);
  svc.now = () => now;
  return svc;
}

function seed(patch: Partial<Session> = {}): string {
  reg.upsertProject({ id: P, name: "g", localRepoPath: "/repo" });
  const s = reg.createSession({ projectId: P, name: "task", task: "t", worktreePath: "/wt", branch: "kermanych/s1", baseBranch: "dev" });
  reg.updateSession(s.id, { status: "in_review", prOpened: true, prUrl: "https://github.com/o/r/pull/7", ...patch });
  return s.id;
}

// The session's own PR's last state (a linked repository's when `repo` is given).
const lastState = (id: string, repo?: string): PrLoopState | null | undefined => {
  const e = published.filter((x): x is Extract<ServerEvent, { type: "pr_loop_update" }> => x.type === "pr_loop_update" && x.sessionId === id && x.repo === repo).at(-1);
  return e?.state;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kmq-pr-loop-"));
  reg = new RegistryService(join(dir, "k.sqlite"));
  events = new Subject();
  prompts = new Subject();
  sent = [];
  published = [];
  live = {};
  token = "ghp_secret";
  now = T0;
  calls = [];
  localMerge = "conflict";
  mergeAsked = [];
  fake = {
    provider: "github",
    pull: { state: "open", sha: HEAD, mergeable: "clean" },
    checks: { checks: [] },
    reviews: [],
    comments: { comments: [] },
    listed: {},
  };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("baseline", () => {
  it("a PR seen for the first time sends nothing, old comments and a finished CI included", async () => {
    const id = seed();
    say(conv(true, "please fix", 30));
    fake.checks = { checks: [check("test", "failure")] };
    const svc = service();
    await svc.tick();
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)).toMatchObject({ provider: "github", pr: { number: 7, state: "open" }, ci: { state: "failure" }, review: { pending: 0 }, loop: { phase: "idle", round: 0 } });
  });
});

describe("trust filter", () => {
  it("passes what the host trusts, holds the rest, skips the marker", async () => {
    const id = seed();
    const svc = service();
    await svc.tick();
    const trusted = [conv(true, "owner says", 10), conv(true, "bot says", 10)];
    const held = [conv(false, "contributor says", 10), conv(false, "stranger says", 10)];
    const mine = conv(true, `Fixed in abc\n${PR_LOOP_MARKER}`, 10);
    say(...trusted, ...held, mine);
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.loopTurn).toBe(true);
    for (const c of trusted) expect(sent[0]!.text).toContain(c.body);
    for (const c of [...held, mine]) expect(sent[0]!.text).not.toContain(c.body);
    expect(sent[0]!.text).toContain("origin/dev"); // the base-sync block
    const st = lastState(id)!;
    expect(st.review.untrusted.map((u) => u.key).sort()).toEqual(held.map((c) => c.key).sort());
    expect(st.review.trustUnknown).toBeUndefined();
    expect(st.loop).toMatchObject({ round: 1, phase: "fixing" });
  });

  // Decision 8: a Bitbucket token that cannot read the workspace's members trusts nobody, and the
  // state says why every comment waits for «Передати».
  it("a host that cannot tell whom to trust holds every comment and says so", async () => {
    const id = seed();
    fake.provider = "bitbucket";
    fake.pull.mergeable = "clean";
    const svc = service();
    await svc.tick();
    const c = conv(false, "please rename", 10);
    fake.comments = { comments: [c], trustUnknown: true };
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.review).toEqual({ decision: "none", pending: 0, untrusted: [{ key: c.key, author: c.author, url: c.url }], trustUnknown: true });
    // The manual pass sends it, and the flag stays on show.
    await svc.send(id, [c.key]);
    expect(sent[0]!.text).toContain("please rename");
    expect(lastState(id)!.review).toMatchObject({ untrusted: [], trustUnknown: true });
  });
});

describe("CI", () => {
  it("pending holds; a failure after all finished is sent once; neutral checks are not failures", async () => {
    const id = seed();
    fake.checks = { checks: [check("test", "pending")] };
    const svc = service();
    await svc.tick();
    fake.checks = { checks: [check("test", "failure"), check("lint", "neutral"), check("e2e", "neutral")] };
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("**test**");
    expect(sent[0]!.text).not.toContain("**lint**");
    live[id] = { loopTurn: true }; // the turn settled back at in_review
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(lastState(id)!.ci).toMatchObject({ state: "failure", total: 3, failed: [{ name: "test" }] });
  });

  it("a comment waits for a running CI, and a stuck one sends nothing", async () => {
    const id = seed();
    const svc = service();
    await svc.tick();
    fake.checks = { checks: [check("test", "pending")] };
    say(conv(true, "fix", 10));
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.loop.phase).toBe("waiting_ci");
    fake.checks = { checks: [check("test", "pending", 61)] };
    say();
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.ci.stuckMin).toBe(61);
  });

  // GitHub's refused check runs read as the head's GitHub Actions jobs (GithubHost.checks).
  it("CI read through GitHub Actions is marked, and a failed job reaches the agent", async () => {
    const id = seed();
    fake.checks = { checks: [check("build", "success"), check("test", "pending")], via: "actions" };
    const svc = service();
    await svc.tick();
    expect(lastState(id)!.ci).toEqual({ state: "pending", total: 2, done: 1, failed: [], checksVia: "actions" });
    fake.checks = { checks: [check("build", "success"), check("test", "failure")], via: "actions" };
    now = T0 + min(2);
    await svc.tick();
    expect(lastState(id)!.ci).toEqual({ state: "failure", total: 2, done: 2, failed: [{ name: "test", url: "https://ci.example/test" }], checksVia: "actions" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("**test**");
  });

  it("a CI the token may not read keeps the loop: comments and reviews are read, CI is marked denied", async () => {
    const id = seed();
    fake.checks = { checks: [check("ci/ext", "success")], denied: true };
    fake.reviews = [{ user: "owner", state: "APPROVED" }];
    const svc = service();
    await svc.tick();
    expect(lastState(id)).toMatchObject({ ci: { state: "success", total: 1, checksDenied: true }, review: { decision: "approved" } });
    expect(lastState(id)!.ci.checksVia).toBeUndefined();
    expect(lastState(id)!.unavailable).toBeUndefined();
    expect(isReadyToMerge(lastState(id)!)).toBe(false);
    say(conv(true, "please rename", 10));
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("please rename");
  });

  it("the latest verdict of each reviewer decides", async () => {
    const id = seed();
    fake.reviews = [
      { user: "a", state: "CHANGES_REQUESTED" },
      { user: "b", state: "APPROVED" },
      { user: "a", state: "APPROVED" },
    ];
    await service().tick();
    expect(lastState(id)!.review.decision).toBe("approved");
    expect(isReadyToMerge(lastState(id)!)).toBe(true);
  });
});

describe("quiet window", () => {
  it("a comment 4 min old holds, at 5 min the round goes with CI and comments together", async () => {
    const id = seed();
    fake.checks = { checks: [check("test", "pending")] };
    const svc = service();
    await svc.tick();
    fake.checks = { checks: [check("test", "failure")] };
    say(conv(true, "rename it", 4));
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.loop.phase).toBe("quiet");
    now = T0 + min(1);
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("rename it");
    expect(sent[0]!.text).toContain("**test**");
  });
});

describe("busy, round limit, resets", () => {
  it("a busy session holds", async () => {
    const id = seed();
    const svc = service();
    await svc.tick();
    say(conv(true, "fix", 10));
    live[id] = { status: "thinking" };
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.loop.phase).toBe("busy");
  });

  it("the limit pauses; an operator message and «Продовжити петлю» reset the counter", async () => {
    const id = seed();
    const svc = service();
    svc.setSettings(P, { mode: "auto", maxRounds: 1 });
    await svc.tick();
    const one = conv(true, "one", 10);
    say(one);
    await svc.tick();
    expect(sent).toHaveLength(1);
    const two = conv(true, "two", 10);
    say(one, two);
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(lastState(id)!.loop).toMatchObject({ phase: "paused", round: 1, maxRounds: 1 });

    prompts.next(id);
    await svc.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain("two");

    say(one, two, conv(true, "three", 10));
    await svc.tick();
    expect(lastState(id)!.loop.phase).toBe("paused");
    const st = await svc.resume(id);
    expect(sent).toHaveLength(3);
    expect(st.loop.round).toBe(1);
  });
});

describe("manual mode", () => {
  it("never sends by itself; a manual pass sends the picked untrusted comment and resets the counter", async () => {
    const id = seed();
    const svc = service();
    svc.setSettings(P, { mode: "manual", maxRounds: 3 });
    await svc.tick();
    const stranger = conv(false, "stranger idea", 10);
    say(conv(true, "owner ask", 10), stranger, conv(false, "spam", 10));
    reg.setPrLoop({ ...reg.getPrLoop(id)!, round: 2 });
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)!.loop.phase).toBe("manual_ready");

    await svc.send(id, [stranger.key]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ loopTurn: false });
    expect(sent[0]!.text).toContain("owner ask");
    expect(sent[0]!.text).toContain("stranger idea");
    expect(sent[0]!.text).not.toContain("spam");
    expect(reg.getPrLoop(id)!.round).toBe(0);
    expect(lastState(id)!.review.untrusted).toHaveLength(1);

    await expect(svc.send(id)).rejects.toThrow("nothing to send");
    live[id] = { status: "tool" };
    await expect(svc.send(id, [lastState(id)!.review.untrusted[0]!.key])).rejects.toThrow(/busy/);
  });
});

describe("the end of the loop", () => {
  it("a merged PR ends the loop, is not polled again, and leaves with a null once retired", async () => {
    const id = seed();
    const svc = service();
    await svc.tick();
    fake.pull = { ...fake.pull, state: "merged" };
    say(conv(true, "late", 10));
    await svc.tick();
    expect(sent).toEqual([]);
    expect(lastState(id)).toMatchObject({ pr: { state: "merged" }, loop: { phase: "ended" } });
    calls = [];
    await svc.tick();
    expect(calls).toEqual([]);
    reg.updateSession(id, { status: "merged" });
    await svc.tick();
    expect(lastState(id)).toBeNull();
    expect(svc.list()).toEqual([]);
  });

  it("a stored PR closed without merging gives way to the branch's open one", async () => {
    const id = seed();
    const svc = service();
    fake.pull = { ...fake.pull, state: "closed" };
    fake.listed = { "o/r": [{ ...hostPull({ provider: "github", host: "git.example", path: "o/r", number: 8 }), state: "open" }] };
    await svc.tick();
    expect(calls).toContain("pulls o/r kermanych/s1 open");
    expect(calls).toContain("pull o/r#8");
    // The fake answers every PR with one state; the one read is #8.
    expect(lastState(id)!.pr!.number).toBe(8);
  });

  it("without GIT_TOKEN says no_token and asks the host nothing", async () => {
    const id = seed();
    token = "";
    await service().tick();
    expect(calls).toEqual([]);
    expect(lastState(id)).toMatchObject({ unavailable: "no_token", provider: "github" });
  });

  it("a host nothing names is unsupported_host, and a linked repository there is not shown", async () => {
    const BE = "77777777-7777-4777-8777-777777777777";
    const id = seed({ extraRepos: [{ projectId: BE, worktreePath: "/be-wt", baseBranch: "main" }] });
    fake.provider = undefined;
    await service().tick();
    expect(calls).toEqual([]);
    expect(lastState(id)).toMatchObject({ unavailable: "unsupported_host" });
    expect(lastState(id)!.provider).toBeUndefined();
    expect(lastState(id, BE)).toBeUndefined();
  });

  it.each([
    [new GitHostHttpError(429, "rate limited", true), "rate_limited"],
    [new GitHostHttpError(404, "not found"), "no_access"],
    [new TypeError("fetch failed"), "offline"],
    [new GitHostHttpError(502, "bad gateway"), "error"],
  ] as const)("maps a host failure like the merged-PR check: %s → %s", async (err, why) => {
    const id = seed();
    fake.provider = "gitlab";
    fake.fail = err;
    await service().tick();
    expect(lastState(id)).toMatchObject({ unavailable: why, provider: "gitlab" });
  });

  it("a CI the token may not read still sees the PR merged", async () => {
    const id = seed();
    fake.checks = { checks: [], denied: true };
    fake.pull = { ...fake.pull, state: "merged" };
    await service().tick();
    expect(lastState(id)!.unavailable).toBeUndefined();
    expect(lastState(id)).toMatchObject({ pr: { state: "merged" }, ci: { state: "none", total: 0, checksDenied: true }, loop: { phase: "ended" } });
  });
});

describe("providers", () => {
  it("every state names the project's provider", async () => {
    const id = seed();
    fake.provider = "gitlab";
    fake.pull.mergeable = "conflict";
    await service().tick();
    expect(lastState(id)).toMatchObject({ provider: "gitlab", pr: { number: 7 }, mergeable: "conflict" });
    expect(mergeAsked).toEqual([]);
  });

  // Bitbucket says nothing of a conflict: the supervisor merges the PR's branches locally.
  it("a PR whose host says nothing of a conflict is checked locally while open", async () => {
    const id = seed();
    fake.provider = "bitbucket";
    delete fake.pull.mergeable;
    const svc = service();
    await svc.tick();
    expect(lastState(id)).toMatchObject({ provider: "bitbucket", mergeable: "conflict" });
    expect(mergeAsked).toEqual([{ base: "dev", head: "kermanych/s1", provider: "bitbucket" }]);
    localMerge = "clean";
    await svc.tick();
    expect(lastState(id)!.mergeable).toBe("clean");
    fake.pull = { ...fake.pull, state: "merged" };
    await svc.tick();
    expect(mergeAsked).toHaveLength(2);
    expect(lastState(id)).toMatchObject({ pr: { state: "merged" }, mergeable: "unknown" });
  });
});

describe("persistence", () => {
  it("the round and the seen comments survive a service re-create over the same SQLite", async () => {
    const id = seed();
    const first = service();
    await first.tick();
    say(conv(true, "fix", 10));
    await first.tick();
    expect(sent).toHaveLength(1);

    const again = service(new RegistryService(join(dir, "k.sqlite")));
    await again.tick();
    expect(sent).toHaveLength(1);
    expect(again.list()[0]).toMatchObject({ sessionId: id, loop: { round: 1 }, review: { pending: 0 } });
  });
});

// docs/specs/2026-12-05-multi-repo-tasks.md: one loop unit per repository's pull request.
describe("multi-repo session", () => {
  const BE = "77777777-7777-4777-8777-777777777777";
  const linked = (prUrl?: string) => ({ extraRepos: [{ projectId: BE, worktreePath: "/be-wt", baseBranch: "main", ...(prUrl ? { prUrl } : {}) }] });

  it("watches every repository's PR as its own unit, and each round names the worktree it works in", async () => {
    const id = seed(linked("https://github.com/o/r2/pull/9"));
    const svc = service();
    await svc.tick();
    expect(lastState(id)).toMatchObject({ pr: { number: 7 } });
    expect(lastState(id)!.repo).toBeUndefined();
    expect(lastState(id, BE)).toMatchObject({ repo: BE, provider: "github", pr: { number: 9, state: "open" }, loop: { phase: "idle" } });
    expect(reg.getPrLoop(`${id}#${BE}`)).toMatchObject({ baselined: true });

    const ask = conv(true, "please fix", 10);
    say(ask);
    await svc.tick();
    // Both PRs see the comment (the fake serves both); each round is its own.
    expect(sent).toHaveLength(2);
    const toLinked = sent.find((x) => x.text.includes("/be-wt"))!;
    expect(toLinked.text).toContain("repository **be** of this task");
    expect(toLinked.text).toContain("origin/main");
    // The session's own repository is no working directory either: its round names its worktree.
    expect(sent.find((x) => x !== toLinked)!.text).toContain("repository **g** of this task. Its worktree is `/wt`");
    expect(lastState(id, BE)!.loop.round).toBe(1);

    // A manual pass and a resume reach the linked PR by its repository.
    svc.setSettings(P, { mode: "manual", maxRounds: 3, autoClose: "minion" });
    say(ask, conv(true, "and this", 10));
    await svc.tick();
    expect(lastState(id, BE)!.loop.phase).toBe("manual_ready");
    await svc.send(id, [], BE);
    expect(sent.at(-1)!.text).toContain("/be-wt");
    expect(reg.getPrLoop(`${id}#${BE}`)!.round).toBe(0);
    await expect(svc.resume(id, "no-such-repo")).rejects.toThrow(/does not watch/);
  });

  it("an operator message resets every PR's round, and a retired session takes them all off the UI", async () => {
    const id = seed(linked("https://github.com/o/r2/pull/9"));
    const svc = service();
    await svc.tick();
    say(conv(true, "fix", 10));
    await svc.tick();
    expect(reg.getPrLoop(id)!.round).toBe(1);
    expect(reg.getPrLoop(`${id}#${BE}`)!.round).toBe(1);
    prompts.next(id);
    expect(reg.getPrLoop(id)!.round).toBe(0);
    expect(reg.getPrLoop(`${id}#${BE}`)!.round).toBe(0);

    reg.updateSession(id, { status: "merged" });
    await svc.tick();
    expect(lastState(id)).toBeNull();
    expect(lastState(id, BE)).toBeNull();
    expect(svc.list()).toEqual([]);
  });

  it("a linked repository whose branch has no PR is not shown", async () => {
    const id = seed(linked());
    await service().tick();
    expect(calls).toContain("pulls o/r2 kermanych/s1 all");
    expect(lastState(id)).toMatchObject({ pr: { number: 7 } });
    expect(lastState(id, BE)).toBeUndefined();
  });
});

// The window words a refusal by its code; without one it shows the api's Ukrainian text.
describe("the loop's endpoints", () => {
  it("pass on the code of a native session's refusal", async () => {
    const refusing = { send: async () => Promise.reject(nativeStarting()) } as unknown as PrLoopService;
    await expect(new PrLoopController(refusing).send("s1", {})).rejects.toMatchObject({ status: 400, response: { code: "native_starting" } });
  });
});
