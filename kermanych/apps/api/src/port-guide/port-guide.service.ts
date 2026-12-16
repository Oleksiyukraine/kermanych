// apps/api/src/port-guide/port-guide.service.ts
// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decisions 4–7): the versions of
// a feature-port session's guide and their two checks. The agent hands a version over with
// `submit_port_guide` (port-guide-tools.ts, on the session's `kermanych` MCP server); the version
// is stored at once with the word check (decision 5), and the model review (decision 6) runs
// after it on the provider's fast model. Every change goes out on `changes$`, which the
// supervisor relays to the UI as `port_guide_update`.
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { Subject } from "rxjs";
import {
  envHosts,
  findLeaks,
  identifyingTerms,
  manifestName,
  parsePortGuideReview,
  portGuideReviewPrompt,
  portGuideTitle,
  type IdentifyingFacts,
  type IdentifyingTerm,
  type PortGuideVersion,
  type Project,
} from "@kermanych/core";
import { listMembers, listProjects, listWorkspaces } from "@kermanych/cloud";
import { RegistryService } from "../registry/registry.service";
import { AuthService } from "../auth/auth.service";
import { WorktreeService } from "../worktree/worktree.service";
import { runOneShot } from "../runtime/one-shot";
import { FAST_MODEL } from "../supervisor/branch-name.service";

// The manifests whose `name` identifies a repository (decision 5).
const MANIFESTS = ["package.json", "composer.json", "pyproject.toml", "Cargo.toml", "go.mod"];
// The words of a workspace change rarely; a guide revised a few times in a row asks the cloud once.
const FACTS_TTL_MS = 5 * 60_000;
// A guide of 50k characters is ~15k tokens; the fast model reads and answers well within this.
const REVIEW_START_MS = 30_000;
const REVIEW_TURN_MS = 180_000;

/** Raised for a call the tool answers as an error the agent can act on. */
export class PortGuideRefusal extends Error {}

@Injectable()
export class PortGuideService {
  private readonly log = new Logger(PortGuideService.name);
  readonly changes$ = new Subject<{ sessionId: string; guide: PortGuideVersion }>();
  private facts = new Map<string, { at: number; terms: IdentifyingTerm[] }>();
  // The model review. Replaceable so specs answer it without an omp child.
  review: (prompt: string) => Promise<string> = defaultReview;

  constructor(
    private registry: RegistryService,
    private worktree: WorktreeService,
    // The cloud's workspace name, its projects and members. Optional so specs construct the
    // service without it — then the words come from this machine's rows and checkouts only.
    @Optional() private auth?: AuthService,
  ) {}

  list(sessionId: string): PortGuideVersion[] {
    return this.registry.listPortGuides(sessionId);
  }

  /**
   * A new version from the agent (decision 4): stored with its word check, then reviewed in the
   * background. Refused for any session but a feature port's, and for an empty or oversized text.
   */
  async submit(sessionId: string, markdown: string, max: number): Promise<PortGuideVersion> {
    const session = this.registry.listSessions().find((s) => s.id === sessionId);
    if (!session) throw new PortGuideRefusal("This session no longer exists.");
    if (!session.featurePort) throw new PortGuideRefusal("submit_port_guide is only for «Перенесення фічі» sessions.");
    const text = markdown.trim();
    if (!text) throw new PortGuideRefusal("The guide is empty: pass the whole Markdown text in `markdown`.");
    if (text.length > max) throw new PortGuideRefusal(`The guide is ${text.length} characters; at most ${max} fit a card. Shorten it.`);
    const terms = await this.termsFor(session.projectId);
    const guide = this.registry.addPortGuide(sessionId, { title: portGuideTitle(text), markdown: text, hits: findLeaks(text, terms), review: { state: "running" } });
    this.changes$.next({ sessionId, guide });
    void this.runReview(sessionId, guide.version, terms);
    return guide;
  }

  /** «Ще раз» (decision 6): the review of a version again. */
  async rereview(sessionId: string, version: number): Promise<PortGuideVersion> {
    const session = this.registry.listSessions().find((s) => s.id === sessionId);
    if (!session?.featurePort) throw new Error("not a feature-port session");
    const guide = this.registry.setPortGuideReview(sessionId, version, { state: "running" });
    if (!guide) throw new Error("no such guide version");
    this.changes$.next({ sessionId, guide });
    void this.runReview(sessionId, version, await this.termsFor(session.projectId));
    return guide;
  }

  private async runReview(sessionId: string, version: number, terms: IdentifyingTerm[]): Promise<void> {
    const markdown = this.registry.listPortGuides(sessionId).find((g) => g.version === version)?.markdown;
    if (markdown === undefined) return;
    let next: PortGuideVersion | undefined;
    try {
      const notes = parsePortGuideReview(await this.review(portGuideReviewPrompt(markdown, terms)), markdown);
      next = this.registry.setPortGuideReview(sessionId, version, { state: "done", notes });
    } catch (err) {
      this.log.warn(`port guide review failed for session ${sessionId} v${version}: ${(err as Error).message}`);
      next = this.registry.setPortGuideReview(sessionId, version, { state: "failed", error: (err as Error).message });
    }
    // The session was deleted meanwhile: its versions went with it.
    if (next) this.changes$.next({ sessionId, guide: next });
  }

  // The identifying words of the session's workspace (decision 5), kept a few minutes.
  private async termsFor(projectId: string): Promise<IdentifyingTerm[]> {
    const projects = this.registry.listProjects();
    const own = projects.find((p) => p.id === projectId);
    const key = own?.workspaceId ?? projectId;
    const cached = this.facts.get(key);
    if (cached && Date.now() - cached.at < FACTS_TTL_MS) return cached.terms;
    const bound = own?.workspaceId ? projects.filter((p) => p.workspaceId === own.workspaceId && p.localRepoPath) : own ? [own] : [];
    const terms = identifyingTerms(await this.gather(own, bound));
    this.facts.set(key, { at: Date.now(), terms });
    return terms;
  }

  private async gather(own: Project | undefined, bound: Project[]): Promise<IdentifyingFacts> {
    const facts: IdentifyingFacts = { projects: bound.map((p) => p.name), remotes: [], folders: [], manifests: [], hosts: [], members: [] };
    const workspaceId = own?.workspaceId;
    // Signed out (offline): the words come from this machine alone.
    const auth = this.auth;
    const client = workspaceId && auth ? tryOr(() => auth.cloudClient()) : undefined;
    if (workspaceId && client) {
      // Each read on its own: a member list the role may not read must not cost the project names.
      const [workspaces, cloudProjects, members] = await Promise.all([
        listWorkspaces(client).catch(() => []),
        listProjects(client).catch(() => []),
        listMembers(client, workspaceId).catch(() => []),
      ]);
      facts.workspace = workspaces.find((w) => w.id === workspaceId)?.name;
      for (const p of cloudProjects) {
        if (p.workspaceId !== workspaceId) continue;
        facts.projects.push(p.name);
        if (p.gitRemoteUrl) facts.remotes.push(p.gitRemoteUrl);
      }
      for (const m of members) facts.members.push({ name: m.profile?.displayName }, { name: m.profile?.githubUsername });
    }
    for (const p of bound) {
      const dir = p.localRepoPath;
      facts.folders.push(basename(dir));
      const origin = await this.worktree.originUrl(dir).catch(() => "");
      if (origin) facts.remotes.push(origin);
      for (const file of MANIFESTS) {
        const content = await readFile(join(dir, file), "utf8").catch(() => undefined);
        if (content === undefined) continue;
        const name = manifestName(file, content);
        if (name) facts.manifests.push(name);
        if (file === "package.json") facts.hosts.push(...packageHosts(content));
      }
      const envs = (await readdir(dir).catch(() => [] as string[])).filter((f) => f === ".env" || f.startsWith(".env."));
      for (const f of envs) facts.hosts.push(...envHosts(await readFile(join(dir, f), "utf8").catch(() => "")));
    }
    return facts;
  }
}

function tryOr<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch {
    return undefined;
  }
}

// The hosts of package.json's `homepage` and `repository` fields.
function packageHosts(content: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const homepage: unknown = Reflect.get(parsed, "homepage");
  const repository: unknown = Reflect.get(parsed, "repository");
  const repoUrl: unknown = repository && typeof repository === "object" ? Reflect.get(repository, "url") : repository;
  const hosts: string[] = [];
  for (const v of [homepage, repoUrl]) {
    if (typeof v !== "string") continue;
    try {
      hosts.push(new URL(v.replace(/^git\+/, "")).hostname);
    } catch {
      /* not a URL */
    }
  }
  return hosts;
}

// The review on the provider's fast model, no tools, from the home directory so no repository's
// rules reach a prompt that needs none (as the branch namer does).
async function defaultReview(prompt: string): Promise<string> {
  const startedAt = Date.now();
  const { text, spend } = await runOneShot({
    cwd: homedir(),
    prompt,
    noTools: true,
    model: FAST_MODEL,
    startedAt,
    startTimeoutMs: REVIEW_START_MS,
    turnTimeoutMs: REVIEW_TURN_MS,
  });
  const u = spend.usage;
  new Logger(PortGuideService.name).log(
    `port guide review: ${Date.now() - startedAt} ms, model ${spend.model ?? "?"}, input ${u?.input ?? "?"}, output ${u?.output ?? "?"} tokens`,
  );
  return text;
}
