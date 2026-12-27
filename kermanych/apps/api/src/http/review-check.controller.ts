import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseIntPipe, Post, Put } from "@nestjs/common";
import type { ReviewCheckSettings } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { SupervisorService } from "../supervisor/supervisor.service";
import { sessionFailure } from "./session-failure";

// «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): the operator's moves on
// a session's check, and the per-project switch — machine local, like «Петля після ПР»'s. The
// check itself starts with «Створити ПР» (`POST /sessions/:id/pr`) or ⚖ (`POST /sessions/:id/review`).
@Controller()
export class ReviewCheckController {
  constructor(
    private sup: SupervisorService,
    private registry: RegistryService,
  ) {}

  // «Пропустити» on a running check: before a pull request, the PR turn goes out without it.
  @Post("sessions/:id/check/skip")
  async skip(@Param("id") id: string): Promise<{ ok: true }> {
    try {
      return await this.sup.skipCheck(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Передати незакрите виконавцю»: the findings a settled check left open go to the agent.
  @Post("sessions/:id/check/hand")
  async hand(@Param("id") id: string): Promise<{ ok: true }> {
    try {
      return await this.sup.handCheckFindings(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «У Знахідки» on a minor finding the agent did not fix. Idempotent: the same «Знахідка» again.
  @Post("sessions/:id/check/findings/:n/file")
  fileFinding(@Param("id") id: string, @Param("n", ParseIntPipe) n: number): { findingId: string } {
    try {
      return this.sup.fileCheckFinding(id, n);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Get("projects/:id/review-check")
  getSettings(@Param("id") id: string): ReviewCheckSettings {
    return this.registry.getReviewCheckSettings(this.projectId(id));
  }

  @Put("projects/:id/review-check")
  setSettings(@Param("id") id: string, @Body() b: { enabled?: unknown } = {}): ReviewCheckSettings {
    if (typeof b?.enabled !== "boolean") throw new BadRequestException(`invalid review check settings ${JSON.stringify(b)}`);
    const projectId = this.projectId(id);
    this.registry.setReviewCheckSettings(projectId, { enabled: b.enabled });
    return this.registry.getReviewCheckSettings(projectId);
  }

  private projectId(id: string): string {
    if (!this.registry.listProjects().some((p) => p.id === id)) throw new NotFoundException("project not found");
    return id;
  }
}
