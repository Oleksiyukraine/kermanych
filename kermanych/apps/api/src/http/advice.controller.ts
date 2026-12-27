// apps/api/src/http/advice.controller.ts
// «Поради» over REST (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the cards of «Центр
// сповіщень» and their answers, a project's setup list, the switches in Settings → «Сповіщення»,
// and the local counter of feature use. Guarded by the global SupabaseAuthGuard; every route acts for `req.user.id`. The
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

// A name in the ui's own list (telemetry.ts `Feature`), which the api does not repeat.
const FEATURE_NAME = /^[a-z][a-z_]{0,39}$/;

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

  // Changes the switches it names, so two of them flipped at once cannot undo each other.
  @Put("settings")
  setSettings(@Body() b: { setup?: unknown; feature?: unknown }, @Req() req: Authed): AdviceSettings {
    const { setup, feature } = b ?? {};
    if (setup === undefined && feature === undefined) throw new BadRequestException("setup or feature is required");
    if (setup !== undefined && typeof setup !== "boolean") throw new BadRequestException("setup must be true or false");
    if (feature !== undefined && typeof feature !== "boolean") throw new BadRequestException("feature must be true or false");
    return this.advice.setSettings(req.user.id, { ...(setup === undefined ? {} : { setup }), ...(feature === undefined ? {} : { feature }) });
  }

  // The ui used a feature: counted on this machine, whatever the product analytics switch says.
  @Post("features/used")
  @HttpCode(200)
  used(@Body() b: { feature?: unknown; client?: unknown }, @Req() req: Authed): { ok: true } {
    if (typeof b?.feature !== "string" || !FEATURE_NAME.test(b.feature)) throw new BadRequestException("feature must be a feature's name");
    if (b.client !== "desktop" && b.client !== "web") throw new BadRequestException("client must be desktop or web");
    this.advice.used(req.user.id, b.feature, b.client);
    return { ok: true };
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
