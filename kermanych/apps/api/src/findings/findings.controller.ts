// apps/api/src/findings/findings.controller.ts
// «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md, decision 2): the findings of every
// session of a scope in one list, for the board's «Знахідки» tab. A decision on one still goes
// through its session's routes (`POST /sessions/:id/findings/:findingId/filed|dismiss`), so the
// session's open counter moves as before.
import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import type { ProjectFinding } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";

@Controller("findings")
export class FindingsController {
  constructor(private registry: RegistryService) {}

  // `projectIds` absent = every project on this machine; present but empty = none, like
  // GET /analytics. `status` absent = `open`.
  @Get()
  list(@Query("projectIds") projectIds?: string, @Query("status") status?: string): ProjectFinding[] {
    const s = status ?? "open";
    if (s !== "open" && s !== "all") throw new BadRequestException(`status must be open or all, got ${JSON.stringify(status)}`);
    const ids = projectIds === undefined ? undefined : projectIds.split(",").map((x) => x.trim()).filter(Boolean);
    return this.registry.listProjectFindings(ids, s);
  }
}
