// apps/api/src/docs/doc-search.service.ts
// A session agent's search of the cloud documentation index
// (docs/specs/2027-01-02-agent-docs-search-tool.md). It refreshes an index that exists by the rules
// of the assistant's search (DocIndexService.refreshForSearch) but never builds the first one: that
// is a person's decision. The search runs under the operator's own access, so the cloud decides
// what may be read, and searchProjectDocs counts it like any other.
//
// Dependency direction: DocSearchService → { RegistryService, WorktreeService, DocIndexService,
// AuthService, BrowserMcpService }; nothing depends back.
import { Injectable, Logger, Optional } from "@nestjs/common";
import { posix } from "node:path";
import { searchProjectDocs, type DocSearchResult } from "@kermanych/cloud";
import type { DocSearchRefresh, ManagementDocFragment, Project, Session } from "@kermanych/core";
import { AuthService } from "../auth/auth.service";
import { BrowserMcpService } from "../browser/browser-mcp.service";
import { RegistryService } from "../registry/registry.service";
import { isReviewerSession } from "../review/review-tools";
import { workspaceCheckouts } from "../supervisor/chat-tools";
import { WorktreeService } from "../worktree/worktree.service";
import { DocIndexService } from "./doc-index.service";
import { DOCS_QUERY_MAX, DOCS_RESULTS_DEFAULT, DOCS_RESULTS_MAX, SEARCH_DOCS_TOOL, searchDocsTool, type DocsToolDef, type DocsToolResult, type DocsToolsPort } from "./docs-tools";

// A whole chunk is up to 4000 characters; the agent reads the rest from the file.
const EXCERPT_MAX = 1500;

const answer = (text: string, isError?: true): DocsToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
const names = (projects: readonly Project[]): string => projects.map((p) => `«${p.name}»`).join(", ");

@Injectable()
export class DocSearchService implements DocsToolsPort {
  private readonly log = new Logger(DocSearchService.name);

  constructor(
    private registry: RegistryService,
    private worktree: WorktreeService,
    private index: DocIndexService,
    private auth: AuthService,
    // Optional so specs construct the service without it — then no agent gets the tool.
    @Optional() browser?: BrowserMcpService,
  ) {
    browser?.useDocsTools(this);
  }

  tools(session: Session): DocsToolDef[] {
    const projects = this.projects(session);
    if (!projects.length) return [];
    return [searchDocsTool([...new Set(projects.map((p) => p.name))], projects.find((p) => p.id === session.projectId)?.name)];
  }

  async call(session: Session, args: Record<string, unknown>): Promise<DocsToolResult> {
    const projects = this.projects(session);
    if (!projects.length) return answer(`${SEARCH_DOCS_TOOL} is not available in this session.`, true);

    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query || query.length > DOCS_QUERY_MAX) return answer(`\`query\` must be a question of 1 to ${DOCS_QUERY_MAX} characters.`, true);
    const limit = args.limit ?? DOCS_RESULTS_DEFAULT;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > DOCS_RESULTS_MAX)
      return answer(`\`limit\` must be a whole number from 1 to ${DOCS_RESULTS_MAX}.`, true);

    const name = args.repository ?? undefined;
    const project = projects.find((p) => (name === undefined ? p.id === session.projectId : p.name === name));
    if (!project)
      return answer(
        name === undefined
          ? `This session's own project publishes no documentation here. Pass \`repository\`, one of: ${names(projects)}.`
          : `No documentation of «${String(name)}» to search: it is not a project of this workspace that is bound on this machine and publishes documentation folders. Pass one of: ${names(projects)}, or read the files directly.`,
        true,
      );

    try {
      if (!this.auth.current()) throw new Error("Kermanych is not signed in to the cloud");
      const client = this.auth.cloudClient();
      const prefix = await this.worktree.repoPrefix(project.localRepoPath);
      const refresh = await this.index.refreshForSearch(project.id, { buildFirst: false }).catch((err: unknown) => {
        this.log.debug(`docs index of ${project.id} not compared before a search: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      });
      if (refresh && !refresh.indexed) return answer(notIndexed(project, prefix, refresh));
      return answer(rendered(project, prefix, refresh, await searchProjectDocs(client, { projectId: project.id, query, matchCount: limit })));
    } catch (err) {
      return answer(`The documentation of «${project.name}» was not searched: ${this.reason(err)}. Read its files directly.`, true);
    }
  }

  // The projects a session may search, its own first: those of its workspace bound on this machine
  // with published folders. Not for a prototype, a «Тестування» run or a «Ревізор», whose toolsets
  // are closed.
  private projects(session: Session): Project[] {
    if (session.synergy || session.testRun || isReviewerSession(session)) return [];
    const all = this.registry.listProjects();
    const own = all.find((p) => p.id === session.projectId);
    if (!own?.workspaceId) return [];
    return [own, ...workspaceCheckouts(own, all)].filter((p) => p.localRepoPath && p.docFolders?.length);
  }

  // One line, without the access token, whatever the error quotes.
  private reason(err: unknown): string {
    const message = (err instanceof Error ? err.message : String(err)).split("\n")[0]!.trim().replace(/\.$/, "");
    const token = this.auth.current()?.accessToken;
    return token ? message.replaceAll(token, "•••") : message;
  }
}

function notIndexed(project: Project, prefix: string, refresh: DocSearchRefresh): string {
  return [
    `The documentation of «${project.name}» is not indexed${refresh.updating ? " yet: its first index is being built now" : ""}, so nothing was searched. Read the files directly.`,
    `Its folders, from the root of its git repository: ${(project.docFolders ?? []).map((f) => `\`${posix.join(prefix, f)}\``).join(", ")}.`,
  ].join("\n");
}

function rendered(project: Project, prefix: string, refresh: DocSearchRefresh | undefined, found: DocSearchResult): string {
  const head = [`Documentation of «${project.name}».`];
  if (found.status === "fulltext") head.push("The embedding service did not answer, so only the words of the query were searched, not its meaning.");
  if (!refresh) head.push("Whether the index is current could not be checked.");
  // A checkout that is itself old or on another branch says nothing about the index.
  else if (refresh.behind > 0 && !refresh.hold)
    head.push(`The index is ${refresh.behind} ${refresh.behind === 1 ? "file" : "files"} behind the repository; ${refresh.updating ? "an update is already running" : "the newest changes may be missing"}.`);
  if (!found.fragments.length) return [...head, "Nothing matches this query."].join(" ");
  // A session that works in the checkout itself starts in the project's folder, not at the root.
  const where = `Paths start at the root of its git repository${prefix ? `, where the project is the folder \`${prefix}\`` : ""}.`;
  return [`${head.join(" ")}\n${where}`, ...found.fragments.map((f) => excerpt(prefix, f))].join("\n\n");
}

function excerpt(prefix: string, f: ManagementDocFragment): string {
  // A cut between the halves of a surrogate pair would leave a broken character.
  const cut = f.content.length > EXCERPT_MAX ? f.content.slice(0, EXCERPT_MAX).replace(/[\uD800-\uDBFF]$/, "") : undefined;
  return [
    `${posix.join(prefix, f.folder, f.path)}:${f.startLine}-${f.endLine}`,
    ...(f.headingPath ? [f.headingPath] : []),
    cut === undefined ? f.content : `${cut}\n[… cut: ${f.content.length - cut.length} more characters in the file]`,
  ].join("\n");
}
