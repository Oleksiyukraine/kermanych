// A research with its omp child up. createChat starts none — the first message does
// (docs/specs/2026-12-17-performance-16gb.md, decision 2) — so a test that drives a chat's child
// wakes it by hand, the composer's ↻.
import type { Session } from "@kermanych/core";
import type { SupervisorService } from "../src/supervisor/supervisor.service";

export async function liveChat(sup: SupervisorService, projectId: string): Promise<Session> {
  const chat = await sup.createChat(projectId);
  await sup.resume(chat.id);
  return chat;
}
