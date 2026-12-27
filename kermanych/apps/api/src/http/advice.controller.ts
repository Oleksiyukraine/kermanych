// apps/api/src/http/advice.controller.ts
// «Поради» over REST (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the cards of «Центр
// сповіщень» and their answers, a project's setup list, and the switch in Settings →
// «Сповіщення». Guarded by the global SupabaseAuthGuard; every route acts for `req.user.id`. The
// cards also arrive over the socket (`advice_update`).
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put, Req } from "@nestjs/common";
import { isSetupItemKey, type Advice, type AdviceSettings, type ProjectSetup, type SetupItemKey } from "@kermanych/core";
import { AdviceNotFound, AdviceService } from "../advice/advice.service";

type Authed = { user: { id: string } };

function relay(err: unknown): never {
  if (err instanceof AdviceNotFound) throw new NotFoundException(err.message);
  throw err;
}

function itemKey(raw: string): SetupItemKey {
  if (!isSetupItemKey(raw)) throw new BadRequestException("unknown setup item");
  return raw;
}

@Controller("advice")
export class AdviceController {
  constructor(private advice: AdviceService) {}

  @Get()
  list(@Req() req: Authed): { advice: Advice[] } {
    return { advice: this.advice.list(req.user.id) };
  }

  @Post("seen")
  @HttpCode(200)
  seen(@Body() b: { ids?: unknown }, @Req() req: Authed): { ok: true } {
    const ids = b?.ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw new BadRequestException("ids must be a list of advice ids");
    this.advice.markSeen(req.user.id, ids);
    return { ok: true };
  }

  @Get("settings")
  settings(@Req() req: Authed): AdviceSettings {
    return this.advice.settings(req.user.id);
  }

  @Put("settings")
  setSettings(@Body() b: { setup?: unknown }, @Req() req: Authed): AdviceSettings {
    if (typeof b?.setup !== "boolean") throw new BadRequestException("setup must be true or false");
    return this.advice.setSettings(req.user.id, { setup: b.setup });
  }

  // The last check's answers, for ЦУК's context.
  @Get("setup")
  setups(@Req() req: Authed): { setups: ProjectSetup[] } {
    return { setups: this.advice.setups(req.user.id) };
  }

  // Read now, for the open list.
  @Get("setup/:projectId")
  setup(@Param("projectId") projectId: string, @Req() req: Authed): Promise<ProjectSetup> {
    return this.advice.setup(req.user.id, projectId).catch(relay);
  }

  @Post("setup/:projectId/items/:key/mute")
  @HttpCode(200)
  mute(@Param("projectId") projectId: string, @Param("key") key: string, @Req() req: Authed): Promise<ProjectSetup> {
    return this.advice.mute(req.user.id, projectId, itemKey(key), true).catch(relay);
  }

  @Delete("setup/:projectId/items/:key/mute")
  unmute(@Param("projectId") projectId: string, @Param("key") key: string, @Req() req: Authed): Promise<ProjectSetup> {
    return this.advice.mute(req.user.id, projectId, itemKey(key), false).catch(relay);
  }

  @Post(":id/later")
  @HttpCode(200)
  later(@Param("id") id: string, @Req() req: Authed): { ok: true } {
    try {
      this.advice.later(req.user.id, id);
    } catch (err) {
      relay(err);
    }
    return { ok: true };
  }

  @Post(":id/dismiss")
  @HttpCode(200)
  dismiss(@Param("id") id: string, @Req() req: Authed): { ok: true } {
    try {
      this.advice.dismiss(req.user.id, id);
    } catch (err) {
      relay(err);
    }
    return { ok: true };
  }
}
