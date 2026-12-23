import { BadRequestException, Body, Controller, Delete, Get, HttpException, Param, Post } from "@nestjs/common";
import { readTestSteps, type DraftedSteps, type RefinedSteps, type TestRun, type TestRunMessage } from "@kermanych/core";
import { TestingService, type TestRunStart, type TestingCopyView } from "../testing/testing.service";
import { relay } from "../management/coded-error";

// «Тестування» on THIS machine (docs/specs/2026-12-02-testing-scenarios.md): starting and stopping
// the runs it drives — of a saved scenario, or exploratory ones
// (docs/specs/2026-12-06-exploratory-testing.md) —, drafting steps, and its testing copies.
// Scenarios, runs and filings are read and written by the UI straight from the cloud; only what
// needs this machine comes here.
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

  // A run deleted from the history (the UI deletes the cloud row): its agent session on this machine.
  @Delete("runs/:id/session")
  forgetRun(@Param("id") id: string): Promise<{ ok: true }> {
    return guard(() => this.testing.forgetRun(id));
  }

  // «Обговорення» of a finished run: a member's message and the tester agent's reply, which may
  // change a verdict (docs/specs/2026-12-14-testing-verdict-dispute.md).
  @Post("runs/:id/messages")
  discuss(@Param("id") id: string, @Body() b: unknown): Promise<{ message: TestRunMessage; reply: TestRunMessage; run: TestRun }> {
    const body = object(b);
    const stepId = body.stepId;
    if (stepId !== undefined && stepId !== null && typeof stepId !== "string") throw new BadRequestException("stepId must be a string");
    return guard(() => this.testing.discuss(id, { text: str(body.text, "text"), stepId: stepId || undefined }));
  }

  @Post("draft-steps")
  draft(@Body() b: unknown): Promise<DraftedSteps> {
    const body = object(b);
    return guard(() => this.testing.draftSteps(str(body.projectId, "projectId"), str(body.text, "text")));
  }

  // «Уточнити кроки за запуском»: the scenario as the editor holds it, unsaved edits included.
  @Post("refine-steps")
  refine(@Body() b: unknown): Promise<RefinedSteps> {
    const body = object(b);
    return guard(() =>
      this.testing.refineSteps({
        projectId: str(body.projectId, "projectId"),
        runId: str(body.runId, "runId"),
        scenarioId: str(body.scenarioId, "scenarioId"),
        title: typeof body.title === "string" ? body.title : "",
        description: typeof body.description === "string" ? body.description : "",
        steps: readTestSteps(body.steps),
        cleanup: readTestSteps(body.cleanup),
      }),
    );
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
  const from = object(body.target);
  const projectId = str(body.projectId, "projectId");
  let target: TestRunStart["target"];
  if (from.kind === "branch") target = { kind: "branch", branch: str(from.branch, "target.branch").trim() };
  else if (from.kind === "session") target = { kind: "session", sessionId: str(from.sessionId, "target.sessionId") };
  else throw new BadRequestException("target.kind must be branch or session");
  // «Дослідити застосунок»: no scenario — the agent builds the flow itself, from an optional hint.
  if (body.exploration === undefined) return { projectId, target, scenarioId: str(body.scenarioId, "scenarioId") };
  const hint = object(body.exploration).hint;
  if (hint !== undefined && typeof hint !== "string") throw new BadRequestException("exploration.hint must be a string");
  return { projectId, target, exploration: { hint: hint ?? "" } };
}
