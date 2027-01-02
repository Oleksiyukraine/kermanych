import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Put } from "@nestjs/common";
import { normalizePrLoopSettings, type PrLoopSettings, type PrLoopState } from "@kermanych/core";
import { PrLoopService } from "../pr-loop/pr-loop.service";
import { sessionFailure } from "./session-failure";

// An unknown session or project is a 404; everything else the loop refuses (busy, nothing to
// send, not watched) a 400 carrying its message, and its code when it has one.
function loopFailure(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return message === "session not found" || message === "project not found" ? new NotFoundException(message) : sessionFailure(err);
}

// «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md): the watched sessions' states, the
// operator's manual pass and «Продовжити петлю», and the per-project mode and round limit — machine
// local, like «Посіпака»'s switches.
@Controller()
export class PrLoopController {
  constructor(private loop: PrLoopService) {}

  @Get("pr-loop")
  list(): PrLoopState[] {
    return this.loop.list();
  }

  // `repo`: a linked repository's PR of a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md).
  @Post("sessions/:id/pr-loop/send")
  async send(@Param("id") id: string, @Body() b: { keys?: unknown; repo?: unknown }): Promise<{ sent: true }> {
    const keys = b?.keys;
    if (keys !== undefined && (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")))
      throw new BadRequestException("keys must be an array of strings");
    try {
      return await this.loop.send(id, keys ?? [], repoOf(b));
    } catch (err) {
      throw loopFailure(err);
    }
  }

  @Post("sessions/:id/pr-loop/resume")
  async resume(@Param("id") id: string, @Body() b?: { repo?: unknown }): Promise<PrLoopState> {
    try {
      return await this.loop.resume(id, repoOf(b));
    } catch (err) {
      throw loopFailure(err);
    }
  }

  @Get("projects/:id/pr-loop-settings")
  getSettings(@Param("id") id: string): PrLoopSettings {
    try {
      return this.loop.getSettings(id);
    } catch (err) {
      throw loopFailure(err);
    }
  }

  @Put("projects/:id/pr-loop-settings")
  setSettings(@Param("id") id: string, @Body() b: unknown): PrLoopSettings {
    let current: PrLoopSettings;
    try {
      current = this.loop.getSettings(id);
    } catch (err) {
      throw loopFailure(err);
    }
    const next = normalizePrLoopSettings(b, current);
    if (!next) throw new BadRequestException(`invalid pr loop settings ${JSON.stringify(b)}`);
    return this.loop.setSettings(id, next);
  }
}

function repoOf(b: { repo?: unknown } | undefined): string | undefined {
  const repo = b?.repo;
  if (repo === undefined || repo === null || repo === "") return undefined;
  if (typeof repo !== "string") throw new BadRequestException("repo must be a project id");
  return repo;
}
