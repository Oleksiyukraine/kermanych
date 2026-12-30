// apps/api/src/http/projects.controller.ts
import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, Param, Patch, Post, Put, Query, Req, StreamableFile } from "@nestjs/common";
import type { CloudProject } from "@kermanych/cloud";
import { isGitProvider, type DocsPolicy, type GitProvider, type ThinkingLevel } from "@kermanych/core";
import { SupervisorService } from "../supervisor/supervisor.service";
import { RegistryService } from "../registry/registry.service";
import { EnvFileService } from "../env/env-file.service";
import { DocIndexService } from "../docs/doc-index.service";
import { sessionFailure } from "./session-failure";

// LOCAL project rows only: the cloud `projects` table is written by the UI under the
// user's JWT (RLS), and these routes cache it, bind it to a local repo, and serve the
// local-only concerns (branches, .env). There is deliberately no create/delete here.
@Controller("projects")
export class ProjectsController {
  private readonly log = new Logger(ProjectsController.name);
  constructor(
    private sup: SupervisorService,
    private reg: RegistryService,
    private env: EnvFileService,
    private docIndex: DocIndexService,
  ) {}

  @Get()
  list() {
    return this.reg.listProjects();
  }

  // Literal segment declared before the `:id` routes (route order matters, cf.
  // @Post("chat") above @Post(":id/start") in sessions.controller.ts).
  @Post("sync")
  async sync(@Body() b: { projects: CloudProject[]; prune?: boolean }) {
    try {
      return await this.sup.syncProjects(b.projects ?? [], b.prune ?? false);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // The task form's «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md, decision 1): the
  // documents of a workspace's repositories bound here and of this machine's sessions in them.
  @Get("handover-docs")
  async handoverDocs(@Query("workspace") workspace?: string) {
    if (!workspace) throw new BadRequestException("workspace required");
    return this.sup.handoverDocs(workspace);
  }

  @Patch(":id")
  async update(
    @Param("id") id: string,
    @Body() b: { name?: string; color?: string; carryFiles?: string[]; docFolders?: string[]; docsRequired?: boolean; docsPolicy?: DocsPolicy; defaultBranch?: string; defaultModel?: string; defaultEffort?: ThinkingLevel | ""; conventions?: string; gitProvider?: GitProvider | null },
  ) {
    // null clears the override (docs/specs/2026-12-07-git-providers.md, decision 2); anything else
    // must be one of the three ids.
    if (b.gitProvider != null && !isGitProvider(b.gitProvider)) throw new BadRequestException("unknown git provider");
    try {
      return await this.sup.updateProject(id, b);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Put(":id/binding")
  async bind(@Param("id") id: string, @Body() b: { localRepoPath: string }) {
    try {
      return await this.sup.bindProject(id, b.localRepoPath ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // One of those documents, from the project's default branch.
  @Get(":id/base-doc")
  async baseDoc(@Param("id") id: string, @Query("path") path?: string) {
    try {
      return await this.sup.baseDoc(id, path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get(":id/branches")
  async branches(@Param("id") id: string) {
    try {
      return await this.sup.projectBranches(id);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // Where the checkout stands against the base the environment runs, for a «Розслідування» card's
  // form (docs/specs/2026-12-14-investigation-card.md, decision 3). Local git, no fetch.
  @Get(":id/checkout")
  async checkout(@Param("id") id: string) {
    try {
      return await this.sup.checkoutState(id);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Post(":id/pull")
  async pull(@Param("id") id: string) {
    try {
      const res = await this.sup.projectPull(id);
      // Re-index the documentation after a successful pull, in the background: changed files
      // are re-embedded so a teammate's search reflects the new state. Fire-and-forget so the
      // footer pull does not block on embedding; what was not indexed is toasted, and the
      // operator can still trigger a manual reindex from the tab.
      if (res.ok) {
        void this.docIndex.reindex(id).then(
          ({ failed }) => {
            if (failed.length) this.sup.publish({ type: "docs_index_failed", projectId: id, failed });
          },
          (err: unknown) => {
            const error = err instanceof Error ? err.message : String(err);
            this.log.warn(`post-pull docs reindex failed for ${id}: ${error}`);
            this.sup.publish({ type: "docs_index_failed", projectId: id, failed: [], error });
          },
        );
      }
      return res;
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // The sidebar row menu (docs/specs/2026-12-12-sidebar-item-menu.md): the bound repo in the
  // editor, or in the system file manager. Both 400 with the reason — unbound, or no binary.
  @Post(":id/editor")
  async editor(@Param("id") id: string) {
    try {
      return await this.sup.openProjectFolder(id, "editor");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Post(":id/reveal")
  async reveal(@Param("id") id: string) {
    try {
      return await this.sup.openProjectFolder(id, "reveal");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // The footer git read-out: the project's current branch and the Pull badge — commits
  // waiting upstream for that branch. `?fetch=1` asks the remote first; without it the count
  // is against the last fetch (what the UI wants right after a pull, which fetched on its own).
  @Get(":id/incoming")
  async incoming(@Param("id") id: string, @Query("fetch") fetch?: string) {
    try {
      return await this.sup.projectIncoming(id, fetch === "1");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // Manual "reindex everything" for the Проєктна документація tab: re-embeds every published
  // doc file regardless of hash. Blocks until done so the tab can show the fresh state, the
  // files that failed, or an error (an unbound project) instead of failing silently.
  @Post(":id/docs/reindex")
  async docsReindex(@Param("id") id: string) {
    try {
      return await this.docIndex.reindex(id, { full: true });
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get(":id/docs/tree")
  async docsTree(@Param("id") id: string, @Query("folder") folder: string, @Query("path") path?: string) {
    try {
      return await this.sup.docsTree(id, folder ?? "", path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get(":id/docs/file")
  async docsFile(@Param("id") id: string, @Query("folder") folder: string, @Query("path") path?: string) {
    try {
      return await this.sup.docsFile(id, folder ?? "", path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  // StreamableFile, not a bare Buffer: Nest's Express adapter JSON-serializes any object
  // body, so a returned Buffer would reach the browser as {"type":"Buffer","data":[…]}
  // under an image Content-Type — a broken image in the docs preview.
  @Get(":id/docs/raw")
  async docsRaw(@Param("id") id: string, @Query("folder") folder: string, @Query("path") path: string) {
    let file: { bytes: Buffer; contentType: string } | null;
    try {
      file = await this.sup.docsRaw(id, folder ?? "", path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    if (!file) throw new NotFoundException("file not found");
    return new StreamableFile(file.bytes, { type: file.contentType, length: file.bytes.length });
  }

  // Worktree setup per project (docs/specs/2026-12-03-project-worktree-setup.md): the base
  // branch's `.kermanych/worktree.json`, the preview's `setup` and the open setup card; and
  // «Налаштувати», which files that card and launches it. Who runs it comes from the guard's token.
  @Get(":id/worktree-setup")
  async worktreeSetup(@Param("id") id: string) {
    try {
      return await this.sup.projectWorktreeSetup(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/worktree-setup/configure")
  async configureWorktreeSetup(@Param("id") id: string, @Req() req: { user: { id: string } }) {
    try {
      return await this.sup.configureProjectWorktreeSetup(id, req.user.id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Розібрати» in «Знахідки» (docs/specs/2026-12-30-findings-triage.md): files a card over the chosen
  // open findings and launches it. Who runs it comes from the guard's token.
  @Post(":id/findings-triage")
  async startFindingsTriage(@Param("id") id: string, @Body() b: { findingIds?: unknown }, @Req() req: { user: { id: string } }) {
    const ids = b?.findingIds;
    if (!Array.isArray(ids) || !ids.length || !ids.every((x): x is string => typeof x === "string")) throw new BadRequestException("findingIds must be a non-empty list of finding ids");
    try {
      return await this.sup.startFindingsTriage(id, req.user.id, ids);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // The file-manager dock with no session selected: one level of the bound checkout, and one
  // file read-only — the same shape as /sessions/:id/tree and /sessions/:id/file.
  @Get(":id/tree")
  async tree(@Param("id") id: string, @Query("path") path?: string) {
    try {
      return await this.sup.projectTree(id, path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get(":id/file")
  async file(@Param("id") id: string, @Query("path") path?: string) {
    try {
      return await this.sup.projectFile(id, path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Get(":id/raw")
  async raw(@Param("id") id: string, @Query("path") path?: string) {
    let file: { bytes: Buffer; contentType: string } | null;
    try {
      file = await this.sup.projectRaw(id, path ?? "");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    if (!file) throw new NotFoundException("file not found");
    return new StreamableFile(file.bytes, { type: file.contentType, length: file.bytes.length });
  }

  @Get(":id/env")
  async getEnv(@Param("id") id: string, @Query("file") file?: string) {
    const p = this.reg.listProjects().find((x) => x.id === id);
    if (!p) throw new BadRequestException("project not found");
    if (!p.localRepoPath) throw new BadRequestException("project not bound");
    try {
      return await this.env.read(p.localRepoPath, file || ".env");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  @Put(":id/env")
  async putEnv(
    @Param("id") id: string,
    @Body() b: { file?: string; set?: Record<string, string>; remove?: string[] },
  ) {
    const p = this.reg.listProjects().find((x) => x.id === id);
    if (!p) throw new BadRequestException("project not found");
    if (!p.localRepoPath) throw new BadRequestException("project not bound");
    try {
      return await this.env.write(p.localRepoPath, b.file || ".env", { set: b.set, remove: b.remove });
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }
}
