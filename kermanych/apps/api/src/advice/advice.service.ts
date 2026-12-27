// apps/api/src/advice/advice.service.ts
// «Поради» on this machine (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the daily check of
// how fully each project is set up and which features stay unused, the cards it raises in «Центр
// сповіщень», the fresh list the setup view shows, and the local counter of feature use. The rules
// are core's (advice.ts); this gathers the facts — one project at a time, each through the service
// that owns it — and keeps what was said and answered in the registry. A fact that cannot be read is
// left out, and core reads it as `unknown`: never missing, and never a reason for a tip.
//
// Dependency direction: AdviceService → { RegistryService, SupervisorService (its socket stream
// only), AuthService, WorktreeService, GitCredentialService, McpService }. Nothing depends back.
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
  ADVICE_CHECK_EVERY_MS,
  ADVICE_SNOOZE_MS,
  ADVICE_START_DELAY_MS,
  ADVICE_TICK_MS,
  adviceActive,
  dueAdvice,
  FEATURE_LONG_WAIT_MS,
  FEATURE_TIPS,
  FEATURE_USE_KEEP_MS,
  FEATURE_WINDOW_MS,
  featureTips,
  parsePreviewConfig,
  PREVIEW_CONFIG_PATH,
  setupItems,
  setupMissing,
  setupScore,
  WORKTREE_CONFIG_PATH,
  type Advice,
  type AdviceSettings,
  type FeatureAdvice,
  type FeatureFacts,
  type FeatureProjectFacts,
  type FeatureTip,
  type FeatureTipCode,
  type McpSummary,
  type Project,
  type ProjectSetup,
  type Session,
  type SetupAdvice,
  type SetupCandidate,
  type SetupFacts,
  type SetupItem,
  type SetupItemKey,
} from "@kermanych/core";
import { countBacklogCards, getLinearIntegration, getSlackIntegration, listAiSkills, listAiTriggers, listJiraIntegrations, listMembers, listPlaneIntegrations } from "@kermanych/cloud";
import { PREVIEW_USER } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { GitCredentialService } from "../git-account/git-credential.service";
import { McpService } from "../mcp/mcp.service";
import { RegistryService } from "../registry/registry.service";
import { repoSkillNames } from "../skills/skills.service";
import { SupervisorService } from "../supervisor/supervisor.service";
import { projectWorktreeConfig } from "../worktree/worktree-config";
import { WorktreeService } from "../worktree/worktree.service";

// A cloud or git host call that has not answered in this long has failed: a request a sleep cut can
// hang for good, and the daily check would wait for it forever.
const READ_TIMEOUT_MS = 20_000;

// The counter's row that says a desktop client reported that day: the api cannot see which client it
// serves, and the screen capture exists in the desktop app only. No feature can have this name
// (AdviceController checks it).
const DESKTOP_CLIENT = "client:desktop";

// The tips whose feature leaves its trace in the sessions.
const USED_IN_SESSION: Partial<Record<FeatureTipCode, (s: Session) => boolean>> = {
  minion: (s) => !!s.minion,
  tester: (s) => !!s.tester,
  "deep-analysis": (s) => !!s.deepAnalysis,
  schedule: (s) => !!s.schedule,
  synergy: (s) => !!s.synergy,
  testing: (s) => !!s.testRun,
  research: (s) => s.kind === "chat",
  investigation: (s) => !!s.investigation,
  marketer: (s) => !!s.marketer,
  native: (s) => !!s.native,
};

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export class AdviceNotFound extends Error {
  constructor(what: "advice" | "project") {
    super(`${what} not found`);
    this.name = "AdviceNotFound";
  }
}

// What a check's projects share. `foreign`: the cloud answered, and this user is not in the project's
// workspace — a row another account of this machine left.
type WorkspaceFacts = NonNullable<SetupFacts["workspace"]> & { foreign?: boolean };
type Shared = { workspaces: Map<string, Promise<WorkspaceFacts>>; mcp?: Promise<McpSummary | undefined> };

// `call`'s answer, or undefined when it fails or does not answer in time.
async function attempt<T>(what: string, call: () => Promise<T>): Promise<T | undefined> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error("timed out")), READ_TIMEOUT_MS);
  timer.unref();
  try {
    return await Promise.race([call(), timeout]);
  } catch (err) {
    console.warn(`[advice] ${what} not read: ${(err as Error).message}`);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

const isDirectory = (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);

@Injectable()
export class AdviceService implements OnModuleInit, OnModuleDestroy {
  private startTimer?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    private registry: RegistryService,
    private supervisor: SupervisorService,
    private auth: AuthService,
    private worktree: WorktreeService,
    private credentials: GitCredentialService,
    private mcp: McpService,
  ) {}

  onModuleInit(): void {
    this.startTimer = setTimeout(() => void this.tick(), ADVICE_START_DELAY_MS);
    this.startTimer.unref();
    this.timer = setInterval(() => void this.tick(), ADVICE_TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearTimeout(this.startTimer);
    clearInterval(this.timer);
  }

  // ── The daily check (decision 4) ───────────────────────────────────────────

  // Runs a check when the last one is a day old. The time is stored, so a restart does not repeat it.
  async tick(): Promise<void> {
    const userId = this.signedIn();
    if (!userId || this.checking) return;
    const last = this.registry.adviceCheckedAt(userId);
    if (last && Date.now() - Date.parse(last) < ADVICE_CHECK_EVERY_MS) return;
    this.checking = true;
    try {
      await this.check(userId);
    } catch (err) {
      console.warn(`[advice] the daily check failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  // A project in use is read to raise a card, one with a live card to keep it true.
  private async check(userId: string): Promise<void> {
    const now = Date.now();
    const shared: Shared = { workspaces: new Map() };
    const projects = this.registry.listProjects().filter((p) => p.localRepoPath);
    const sessions = this.registry.listSessions();
    const activity = latestActivity(sessions);
    const backlog = await this.backlog(userId, projects);
    const setups = new Map<string, ProjectSetup>();
    const foreign = new Set<string>();
    const cards = new Map(this.setupCards(userId).map((c) => [c.projectId, c]));
    const checked: SetupCandidate[] = [];
    for (const project of projects) {
      const activityAt = activity.get(project.id);
      if (!cards.has(project.id) && !adviceActive(activityAt, now)) continue;
      if ((await this.workspaceFacts(project, userId, shared))?.foreign) {
        foreign.add(project.id);
        continue;
      }
      const setup = await this.readSetup(project, userId, shared);
      setups.set(project.id, setup);
      this.settle(userId, setup);
      const { raisedAt, snoozedUntil, dismissed } = this.registry.getSetupState(userId, project.id);
      checked.push({ projectId: project.id, missing: setupMissing(setup.items).length, activityAt, raisedAt, snoozedUntil, dismissed });
      cards.delete(project.id);
    }
    // Left over: the project is no longer this user's on this machine.
    for (const card of cards.values()) this.registry.deleteAdvice(userId, card.id);
    const raisedAt = this.registry
      .listSetupStates(userId)
      .flatMap((s) => s.raisedAt ?? [])
      .sort()
      .at(-1);
    const mine = <T>(of: (x: T) => string) => (x: T) => !foreign.has(of(x));
    const tips = featureTips(
      this.featureFacts(userId, now, {
        projects: projects.filter(mine((p) => p.id)),
        sessions: sessions.filter(mine((s) => s.projectId)),
        setups,
        foreign,
        backlog,
      }),
    );
    this.settleTips(userId, tips);
    const states = this.registry.featureTipStates(userId);
    const tipRaisedAt = Object.values(states)
      .flatMap((s) => s.raisedAt ?? [])
      .sort()
      .at(-1);
    const due = dueAdvice(
      {
        settings: this.registry.getAdviceSettings(userId),
        ...(raisedAt ? { raisedAt } : {}),
        setup: checked,
        feature: { ...(tipRaisedAt ? { raisedAt: tipRaisedAt } : {}), tips, states },
      },
      now,
    );
    const at = new Date(now).toISOString();
    if (due?.kind === "setup") this.raise(userId, due.projectId, at);
    else if (due) this.raiseTip(userId, due.tip, at);
    this.registry.pruneFeatureUse(utcDay(now - FEATURE_USE_KEEP_MS));
    this.registry.setAdviceCheckedAt(userId, new Date(now).toISOString());
    this.changed(userId);
  }

  // Raising again updates the project's one live card and marks it new.
  private raise(userId: string, projectId: string, at: string): void {
    const { setup } = this.registry.getSetupState(userId, projectId);
    if (!setup) return;
    const id = this.setupCards(userId).find((c) => c.projectId === projectId)?.id ?? randomUUID();
    this.registry.putAdvice(userId, { id, kind: "setup", code: "setup", projectId, params: cardParams(setup), at, seen: false });
    this.registry.patchSetupState(userId, projectId, { raisedAt: at });
  }

  private raiseTip(userId: string, tip: FeatureTip, at: string): void {
    const id = this.tipCards(userId).find((c) => c.code === tip.code)?.id ?? randomUUID();
    this.registry.putAdvice(userId, { id, ...tipCard(tip), at, seen: false });
    this.registry.patchFeatureTipState(userId, tip.code, { raisedAt: at });
  }

  // The live tips against what is true now: a new number or project, or gone with the reason or once
  // the feature is used. What could not be read takes no card away.
  private settleTips(userId: string, tips: readonly FeatureTip[]): void {
    for (const card of this.tipCards(userId)) {
      const tip = tips.find((t) => t.code === card.code);
      if (tip?.state === "due") this.registry.putAdvice(userId, { id: card.id, ...tipCard(tip), at: card.at, seen: card.seen });
      else if (tip?.state !== "unknown") this.registry.deleteAdvice(userId, card.id);
    }
  }

  // Keep a fresh answer, and the project's card true to it: its numbers, or gone when nothing it
  // named is missing any more. An item that could not be read now does not take the card away.
  private settle(userId: string, setup: ProjectSetup): void {
    this.registry.patchSetupState(userId, setup.projectId, { setup });
    // The tip about this project's worktree setup is answered by the same item.
    const worktree = setup.items.find((i) => i.key === "worktree");
    if (worktree?.muted || worktree?.state === "done")
      for (const tip of this.tipCards(userId)) if (tip.code === "worktree-setup" && tip.projectId === setup.projectId) this.registry.deleteAdvice(userId, tip.id);
    const card = this.setupCards(userId).find((c) => c.projectId === setup.projectId);
    if (!card) return;
    const params = cardParams(setup);
    if (params.missing.length) this.registry.putAdvice(userId, { ...card, params });
    else if (!setup.items.some((i) => i.state === "unknown" && !i.muted && card.params.missing.includes(i.key))) this.registry.deleteAdvice(userId, card.id);
  }

  // ── Cards ──────────────────────────────────────────────────────────────────

  list(userId: string): Advice[] {
    return this.registry.listAdvice(userId);
  }

  markSeen(userId: string, ids: readonly string[]): void {
    this.registry.markAdviceSeen(userId, ids);
    this.changed(userId);
  }

  later(userId: string, id: string): void {
    this.answer(userId, id, { snoozedUntil: new Date(Date.now() + ADVICE_SNOOZE_MS).toISOString() });
  }

  dismiss(userId: string, id: string): void {
    this.answer(userId, id, { dismissed: true });
  }

  private answer(userId: string, id: string, answer: { snoozedUntil: string } | { dismissed: true }): void {
    const card = this.registry.listAdvice(userId).find((c) => c.id === id);
    if (!card) throw new AdviceNotFound("advice");
    if (card.kind === "setup") this.registry.patchSetupState(userId, card.projectId, answer);
    else this.registry.patchFeatureTipState(userId, card.code, answer);
    this.registry.deleteAdvice(userId, id);
    this.changed(userId);
  }

  settings(userId: string): AdviceSettings {
    return this.registry.getAdviceSettings(userId);
  }

  // Decision 13: an off switch also removes its cards from the feed. The check goes on for ЦУК.
  setSettings(userId: string, patch: Partial<AdviceSettings>): AdviceSettings {
    const settings = { ...this.registry.getAdviceSettings(userId), ...patch };
    this.registry.setAdviceSettings(userId, settings);
    for (const card of this.registry.listAdvice(userId)) if (!settings[card.kind]) this.registry.deleteAdvice(userId, card.id);
    this.changed(userId);
    return settings;
  }

  // ── The local counter (decision 8) ─────────────────────────────────────────

  // The ui used a feature. Its tip has done its work.
  used(userId: string, feature: string, client: "desktop" | "web"): void {
    const today = utcDay(Date.now());
    this.registry.countFeatureUse(userId, feature, today);
    if (client === "desktop") this.registry.countFeatureUse(userId, DESKTOP_CLIENT, today);
    const codes = FEATURE_TIPS.filter((t) => (t.uses as readonly string[]).includes(feature)).map((t) => t.code);
    const done = codes.length ? this.tipCards(userId).filter((c) => codes.includes(c.code)) : [];
    if (!done.length) return;
    for (const card of done) this.registry.deleteAdvice(userId, card.id);
    this.changed(userId);
  }

  // Everything the tips rest on but the backlog is on this machine.
  private featureFacts(
    userId: string,
    now: number,
    read: { projects: readonly Project[]; sessions: readonly Session[]; setups: ReadonlyMap<string, ProjectSetup>; foreign: ReadonlySet<string>; backlog: number | undefined },
  ): FeatureFacts {
    const since = new Date(now - FEATURE_WINDOW_MS).toISOString();
    const lately = read.sessions.filter((s) => s.createdAt >= since);
    const projects = read.projects.map((p): FeatureProjectFacts => {
      const item = (key: SetupItemKey) => read.setups.get(p.id)?.items.find((i) => i.key === key);
      const agents = read.sessions.filter((s) => s.projectId === p.id && s.kind === "agent");
      const recent = agents.filter((s) => s.createdAt >= since);
      return {
        projectId: p.id,
        platform: p.platform,
        sessions: recent.length,
        taskSessions: recent.filter((s) => s.taskId).length,
        // Rows from before the date was kept fall back to when the session began.
        pullRequests: agents.filter((s) => s.prOpened && (s.prOpenedAt ?? s.createdAt) >= since).length,
        selfInstalls: recent.filter((s) => s.selfInstall).length,
        worktree: item("worktree"),
        preview: item("preview"),
      };
    });
    const counted = this.registry.featureUse(userId, since.slice(0, 10));
    const testRuns = this.registry.listLocalTestRuns().some((r) => !read.foreign.has(r.projectId));
    const used: FeatureFacts["used"] = {};
    for (const { code, uses } of FEATURE_TIPS) {
      const inSession = USED_IN_SESSION[code];
      if (uses.some((u) => counted.get(u)) || (inSession && lately.some(inSession))) used[code] = "lately";
      else if (uses.some((u) => counted.has(u)) || (inSession && read.sessions.some(inSession)) || (code === "testing" && testRuns)) used[code] = "before";
    }
    const own = (counts: ReadonlyMap<string, number>): number => [...counts].reduce((n, [id, c]) => (read.foreign.has(id) ? n : n + c), 0);
    return {
      projects,
      backlog: read.backlog,
      minion: this.minionActive(read.projects),
      longWaits: own(this.registry.longWaits(since, new Date(now).toISOString(), FEATURE_LONG_WAIT_MS)),
      remote: this.registry.getRemoteSettings().enabled,
      prompts: counted.get("prompt_sent") ?? 0,
      openFindings: own(this.registry.openFindingsByProject()),
      scheduled: this.registry.listSchedules().length > 0,
      desktop: !!counted.get(DESKTOP_CLIENT),
      used,
    };
  }

  // The one count that lives in the cloud, asked only when the «Посіпака» tip could need it.
  private backlog(userId: string, projects: readonly Project[]): Promise<number | undefined> {
    if (!this.registry.getAdviceSettings(userId).feature || this.minionActive(projects)) return Promise.resolve(undefined);
    return attempt("the backlog", async () => countBacklogCards(this.auth.cloudClient(), projects.map((p) => p.id)));
  }

  private minionActive(projects: readonly Project[]): boolean {
    const active = this.registry.listMinionProjects();
    return projects.some((p) => active.includes(p.id));
  }

  // ── The setup list ─────────────────────────────────────────────────────────

  // The last check's answers, for ЦУК's context.
  setups(userId: string): ProjectSetup[] {
    return this.registry.listSetupStates(userId).flatMap((s) => s.setup ?? []);
  }

  // Read now, for the open view.
  async setup(userId: string, projectId: string): Promise<ProjectSetup> {
    const setup = await this.readSetup(this.project(projectId), userId, { workspaces: new Map() });
    this.settle(userId, setup);
    this.changed(userId);
    return setup;
  }

  // «Не цікаво» on an item and «Повернути»: the count changes, the facts are the last read ones.
  async mute(userId: string, projectId: string, key: SetupItemKey, muted: boolean): Promise<ProjectSetup> {
    this.project(projectId);
    const state = this.registry.getSetupState(userId, projectId);
    const mutedItems = muted ? [...new Set([...state.mutedItems, key])] : state.mutedItems.filter((k) => k !== key);
    this.registry.patchSetupState(userId, projectId, { mutedItems });
    if (!state.setup) return this.setup(userId, projectId);
    const items = state.setup.items.map((i) => (i.key === key ? { ...i, muted } : i));
    const setup = { ...state.setup, items, ...setupScore(items) };
    this.settle(userId, setup);
    this.changed(userId);
    return setup;
  }

  // ── Facts (decision 5) ─────────────────────────────────────────────────────

  private async readSetup(project: Project, userId: string, shared: Shared): Promise<ProjectSetup> {
    const facts = await this.facts(project, userId, shared);
    // Read after the facts: the operator may have muted an item while they were gathered.
    const items: SetupItem[] = setupItems(facts, this.registry.getSetupState(userId, project.id).mutedItems);
    return { projectId: project.id, items, ...setupScore(items), checkedAt: new Date().toISOString() };
  }

  private async facts(project: Project, userId: string, shared: Shared): Promise<SetupFacts> {
    const folder = project.localRepoPath && (await isDirectory(project.localRepoPath)) ? project.localRepoPath : undefined;
    const local = {
      platform: project.platform,
      testAccounts: this.registry.getTesterSettings(project.id).accounts.length,
      docsRequired: !!project.docsRequired,
      minion: this.registry.listMinionProjects().includes(project.id),
      remote: this.registry.getRemoteSettings().enabled && this.registry.listRemoteDevices().length > 0,
    };
    // Without the folder everything else waits for it; the workspace still says which rows are this
    // person's to see.
    if (!folder) return { ...local, workspace: await this.workspaceFacts(project, userId, shared) };
    const [workspace, git, files, mcp, projectSkills] = await Promise.all([
      this.workspaceFacts(project, userId, shared),
      attempt(`git access of ${project.name}`, () => this.credentials.source(project)),
      this.forkFiles(folder, project.defaultBranch),
      this.mcpServers(project.id, shared),
      this.hasProjectSkills(project.id, folder),
    ]);
    return { ...local, folder, workspace, git, ...files, mcp, projectSkills };
  }

  // Both files at the commit a session launched now would fork from, as Settings reads them
  // (SupervisorService.projectWorktreeSetup) — never the checkout's own copies. Origin that cannot be
  // asked leaves the last fetch's ref; no ref at all leaves both unknown.
  private async forkFiles(repo: string, defaultBranch: string | undefined): Promise<Pick<SetupFacts, "worktree" | "preview">> {
    try {
      const base = defaultBranch || (await this.worktree.currentBranch(repo)) || "HEAD";
      const { ref } = await this.worktree.forkStart(repo, base);
      if (!(await this.worktree.revParse(repo, ref))) return {};
      const [worktree, preview] = await Promise.all([WORKTREE_CONFIG_PATH, PREVIEW_CONFIG_PATH].map((path) => this.worktree.showFile(repo, ref, path)));
      const parsed = preview === undefined ? undefined : parsePreviewConfig(preview);
      return {
        worktree: projectWorktreeConfig(worktree),
        preview: !parsed ? { kind: "missing" } : parsed.ok ? { kind: "ok" } : { kind: "invalid", error: parsed.error },
      };
    } catch (err) {
      console.warn(`[advice] ${repo}: the base branch's files not read: ${(err as Error).message}`);
      return {};
    }
  }

  private async mcpServers(projectId: string, shared: Shared): Promise<string[] | undefined> {
    const summary = await (shared.mcp ??= attempt("the MCP servers", () => this.mcp.summary()));
    const entry = summary?.[projectId];
    if (!entry || (!entry.servers.length && entry.errors.length)) return undefined;
    return entry.servers.map((s) => s.name);
  }

  private async hasProjectSkills(projectId: string, repo: string): Promise<boolean | undefined> {
    const own = await attempt("the repository's skills", () => repoSkillNames(repo));
    if (own?.size) return true;
    const owner = { scope: "project" as const, id: projectId };
    const rows = await attempt("the project's skills and triggers", async () => {
      const client = this.auth.cloudClient();
      return Promise.all([listAiSkills(client, owner), listAiTriggers(client, owner)]);
    });
    if (rows?.some((r) => r.length)) return true;
    return own && rows ? false : undefined;
  }

  private workspaceFacts(project: Project, userId: string, shared: Shared): Promise<WorkspaceFacts | null> {
    const id = project.workspaceId;
    if (!id) return Promise.resolve(null);
    let facts = shared.workspaces.get(id);
    if (!facts) shared.workspaces.set(id, (facts = this.readWorkspace(id, userId)));
    return facts;
  }

  private async readWorkspace(id: string, userId: string): Promise<WorkspaceFacts> {
    const [members, jira, linear, plane, slack] = await Promise.all([
      attempt("the workspace's members", async () => listMembers(this.auth.cloudClient(), id)),
      attempt("the Jira integrations", async () => (await listJiraIntegrations(this.auth.cloudClient(), id)).map((i) => !!this.registry.getJiraToken(i.siteUrl, userId))),
      attempt("the Linear integration", async () => {
        const i = await getLinearIntegration(this.auth.cloudClient(), id);
        return i ? [!!this.registry.getLinearToken(i.orgUrlKey, userId)] : [];
      }),
      attempt("the Plane integrations", async () =>
        (await listPlaneIntegrations(this.auth.cloudClient(), id)).map((i) => !!this.registry.getPlaneToken(i.siteUrl, i.workspaceSlug, userId)),
      ),
      attempt("the Slack integration", async () => !!(await getSlackIntegration(this.auth.cloudClient(), id))),
    ]);
    // One entry per integration that exists: whether this machine has its token.
    const read = [jira, linear, plane];
    const tokens = read.flatMap((r) => r ?? []);
    const tracker = tokens.includes(true) ? "ready" : read.includes(undefined) ? undefined : tokens.length ? "no_token" : "none";
    const me = members?.find((m) => m.userId === userId);
    return {
      ...(members ? { owner: me?.role === "owner", foreign: !me } : {}),
      ...(tracker ? { tracker } : {}),
      ...(slack !== undefined ? { slack } : {}),
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private setupCards(userId: string): SetupAdvice[] {
    return this.registry.listAdvice(userId).filter((a) => a.kind === "setup");
  }

  private tipCards(userId: string): FeatureAdvice[] {
    return this.registry.listAdvice(userId).filter((a) => a.kind === "feature");
  }

  private project(id: string): Project {
    const project = this.registry.listProjects().find((p) => p.id === id);
    if (!project) throw new AdviceNotFound("project");
    return project;
  }

  // The user the check runs for. A preview api has no sign-in; its requests come from PREVIEW_USER.
  private signedIn(): string | undefined {
    return this.auth.current()?.userId ?? (process.env.KERMANYCH_PREVIEW === "1" ? PREVIEW_USER : undefined);
  }

  // The socket serves the signed-in user only.
  private changed(userId: string): void {
    if (userId === this.signedIn()) this.supervisor.publish({ type: "advice_update", advice: this.list(userId) });
  }
}

// Each project's latest session activity.
function latestActivity(sessions: readonly Session[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of sessions) {
    const at = s.lastActivityAt ?? s.createdAt;
    if (at > (out.get(s.projectId) ?? "")) out.set(s.projectId, at);
  }
  return out;
}

function tipCard({ code, projectId, params }: FeatureTip): Omit<FeatureAdvice, "id" | "at" | "seen"> {
  return { kind: "feature", code, ...(projectId ? { projectId } : {}), params };
}

function cardParams(setup: ProjectSetup): SetupAdvice["params"] {
  return { done: setup.done, total: setup.total, missing: setupMissing(setup.items) };
}
