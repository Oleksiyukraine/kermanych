// apps/api/src/findings/findings.controller.ts
// «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md, decision 2): the findings of every
// session of a scope in one list, for the board's «Знахідки» tab. A decision on one still goes
// through its session's routes (`POST /sessions/:id/findings/:findingId/filed|dismiss`), so the
// session's open counter moves as before.
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from "@nestjs/common";
import type { ProjectFinding } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { SupervisorService } from "../supervisor/supervisor.service";

@Controller("findings")
export class FindingsController {
  constructor(
    private registry: RegistryService,
    private sup: SupervisorService,
  ) {}

  // `projectIds` absent = every project on this machine; present but empty = none, like
  // GET /analytics. `status` absent = `open`.
  @Get()
  list(@Query("projectIds") projectIds?: string, @Query("status") status?: string): ProjectFinding[] {
    const s = status ?? "open";
    if (s !== "open" && s !== "all") throw new BadRequestException(`status must be open or all, got ${JSON.stringify(status)}`);
    const ids = projectIds === undefined ? undefined : projectIds.split(",").map((x) => x.trim()).filter(Boolean);
    return this.registry.listProjectFindings(ids, s);
  }

  // The operator's decision on what a «Розбір знахідок» found solved
  // (docs/specs/2026-12-30-findings-triage.md, decision 6): `confirm` closes the findings, `undo`
  // opens them again, `reject` keeps them open. Many at once and from many sessions, unlike the
  // decisions above. Answers the ids that moved: one decided elsewhere meanwhile is left alone.
  @Post("triage/:decision")
  decide(@Param("decision") decision: string, @Body() b: unknown): { ids: string[] } {
    if (decision !== "confirm" && decision !== "undo" && decision !== "reject") throw new NotFoundException(`unknown decision ${decision}`);
    const ids = b && typeof b === "object" && "ids" in b ? b.ids : undefined;
    if (!Array.isArray(ids) || !ids.length || !ids.every((x): x is string => typeof x === "string")) throw new BadRequestException("ids must be a non-empty list of finding ids");
    const moved = this.registry.decideTriage(decision, ids);
    for (const id of new Set(moved.map((m) => m.sessionId))) this.sup.refresh(id);
    if (moved.length) this.sup.publish({ type: "findings_changed" });
    return { ids: moved.map((m) => m.id) };
  }
}
