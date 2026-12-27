// apps/api/src/advice/advice.service.ts
// «Поради» on this machine (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the daily check of
// how fully each project is set up, the cards it raises in «Центр сповіщень», and the fresh list the
// setup view shows. The rules are core's (advice.ts); this gathers the facts — one project at a
// time, each through the service that owns it — and keeps what was said and answered in the
// registry. A fact that cannot be read is left out, and core reads it as `unknown`, never missing.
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
  parsePreviewConfig,
  PREVIEW_CONFIG_PATH,
  setupItems,
  setupMissing,
  setupScore,
  WORKTREE_CONFIG_PATH,
  type Advice,
  type AdviceSettings,
  type McpSummary,
  type Project,
  type ProjectSetup,
  type SetupAdvice,
  type SetupCandidate,
  type SetupFacts,
  type SetupItem,
  type SetupItemKey,
} from "@kermanych/core";
import { getLinearIntegration, getSlackIntegration, listAiSkills, listAiTriggers, listJiraIntegrations, listMembers, listPlaneIntegrations } from "@kermanych/cloud";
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
    const activity = this.activity();
    const cards = new Map(this.setupCards(userId).map((c) => [c.projectId, c]));
    const checked: SetupCandidate[] = [];
    for (const project of this.registry.listProjects()) {
      const activityAt = activity.get(project.id);
      if (!project.localRepoPath || (!cards.has(project.id) && !adviceActive(activityAt, now))) continue;
      if ((await this.workspaceFacts(project, userId, shared))?.foreign) continue;
      const setup = await this.readSetup(project, userId, shared);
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
    const due = dueAdvice({ settings: this.registry.getAdviceSettings(userId), ...(raisedAt ? { raisedAt } : {}), setup: checked }, now);
    if (due) this.raise(userId, due.projectId, new Date(now).toISOString());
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

  // Keep a fresh answer, and the project's card true to it: its numbers, or gone when nothing it
  // named is missing any more. An item that could not be read now does not take the card away.
  private settle(userId: string, setup: ProjectSetup): void {
    this.registry.patchSetupState(userId, setup.projectId, { setup });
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
    const card = this.card(userId, id);
    this.registry.patchSetupState(userId, card.projectId, { snoozedUntil: new Date(Date.now() + ADVICE_SNOOZE_MS).toISOString() });
    this.registry.deleteAdvice(userId, id);
    this.changed(userId);
  }

  dismiss(userId: string, id: string): void {
    const card = this.card(userId, id);
    this.registry.patchSetupState(userId, card.projectId, { dismissed: true });
    this.registry.deleteAdvice(userId, id);
    this.changed(userId);
  }

  settings(userId: string): AdviceSettings {
    return this.registry.getAdviceSettings(userId);
  }

  // Decision 13: an off switch also removes the cards in the feed. The check goes on for ЦУК.
  setSettings(userId: string, settings: AdviceSettings): AdviceSettings {
    this.registry.setAdviceSettings(userId, settings);
    if (!settings.setup) for (const card of this.setupCards(userId)) this.registry.deleteAdvice(userId, card.id);
    this.changed(userId);
    return this.registry.getAdviceSettings(userId);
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

  // Each project's latest session activity.
  private activity(): Map<string, string> {
    const out = new Map<string, string>();
    for (const s of this.registry.listSessions()) {
      const at = s.lastActivityAt ?? s.createdAt;
      if (at > (out.get(s.projectId) ?? "")) out.set(s.projectId, at);
    }
    return out;
  }

  private setupCards(userId: string): SetupAdvice[] {
    return this.registry.listAdvice(userId).filter((a) => a.kind === "setup");
  }

  private card(userId: string, id: string): SetupAdvice {
    const card = this.setupCards(userId).find((c) => c.id === id);
    if (!card) throw new AdviceNotFound("advice");
    return card;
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

function cardParams(setup: ProjectSetup): SetupAdvice["params"] {
  return { done: setup.done, total: setup.total, missing: setupMissing(setup.items) };
}
