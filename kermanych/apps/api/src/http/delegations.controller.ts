// apps/api/src/http/delegations.controller.ts
// «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): a session's delegations, and the
// operator's decision on one. The board card is created by the UI, under the operator's account,
// before `filed` is called, and launched by `POST /sessions/from-task` after it, like any card.
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post } from "@nestjs/common";
import type { Delegation } from "@kermanych/core";
import { DelegationService, readFiledCard } from "../delegation/delegation.service";

// An unknown session or delegation is a 404, an already decided one a 400.
function failure(err: unknown): Error {
  const message = (err as Error).message;
  return message === "session not found" || message === "delegation not found" ? new NotFoundException(message) : new BadRequestException(message);
}

@Controller()
export class DelegationsController {
  constructor(private delegations: DelegationService) {}

  @Get("sessions/:id/delegations")
  list(@Param("id") id: string): Delegation[] {
    try {
      return this.delegations.list(id);
    } catch (err) {
      throw failure(err);
    }
  }

  @Post("delegations/:id/filed")
  filed(@Param("id") id: string, @Body() b: unknown): Delegation {
    const card = readFiledCard(b);
    if (typeof card === "string") throw new BadRequestException(card);
    try {
      return this.delegations.filed(id, card);
    } catch (err) {
      throw failure(err);
    }
  }

  @Post("delegations/:id/reject")
  reject(@Param("id") id: string): Delegation {
    try {
      return this.delegations.reject(id);
    } catch (err) {
      throw failure(err);
    }
  }
}
