import { BadRequestException, Body, Controller, Delete, Get, HttpException, Param, Post } from "@nestjs/common";
import type { TestRun, TestStep } from "@kermanych/core";
import { TestingService, type TestRunStart, type TestingCopyView } from "../testing/testing.service";
import { relay } from "../management/coded-error";

// «Тестування» on THIS machine (docs/specs/2026-12-02-testing-scenarios.md): starting and stopping
// the runs it drives, drafting steps, and its testing copies. Scenarios, runs and filings are read
// and written by the UI straight from the cloud; only what needs this machine comes here.
@Controller("testing")
export class TestingController {
  constructor(private testing: TestingService) {}

  @Post("runs")
  start(@Body() b: unknown): Promise<TestRun> {
    return guard(() => this.testing.start(readStart(b)));
  }

  @Post("runs/:id/stop")
  stop(@Param("id") id: string): Promise<{ ok: true }> {
    return guard(() => this.testing.stop(id));
  }

  @Post("draft-steps")
  draft(@Body() b: unknown): Promise<{ steps: TestStep[] }> {
    const body = object(b);
    return guard(() => this.testing.draftSteps(str(body.projectId, "projectId"), str(body.text, "text")));
  }

  @Get("projects/:id/copies")
  copies(@Param("id") id: string): TestingCopyView[] {
    return this.testing.listCopies(id);
  }

  @Delete("copies/:id")
  deleteCopy(@Param("id") id: string): Promise<{ ok: true }> {
    return guard(() => this.testing.deleteCopy(id));
  }
}

// The service's own 400/404s go out as they are; any other failure is an operator-readable 400.
async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof HttpException) throw err;
    relay(err);
  }
}

function object(b: unknown): Record<string, unknown> {
  if (!b || typeof b !== "object") throw new BadRequestException("body must be an object");
  return b as Record<string, unknown>;
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new BadRequestException(`${field} is required`);
  return v;
}

function readStart(b: unknown): TestRunStart {
  const body = object(b);
  const target = object(body.target);
  const projectId = str(body.projectId, "projectId");
  const scenarioId = str(body.scenarioId, "scenarioId");
  if (target.kind === "branch") return { projectId, scenarioId, target: { kind: "branch", branch: str(target.branch, "target.branch").trim() } };
  if (target.kind === "session") return { projectId, scenarioId, target: { kind: "session", sessionId: str(target.sessionId, "target.sessionId") } };
  throw new BadRequestException("target.kind must be branch or session");
}
