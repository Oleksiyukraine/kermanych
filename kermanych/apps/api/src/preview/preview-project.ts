// apps/api/src/preview/preview-project.ts
import { previewProjectId, type Project, type Session } from "@kermanych/core";
import type { RegistryService } from "../registry/registry.service";

/**
 * The project a session's live preview follows, and with it its browser, its device and its
 * tester (core previewProjectId): its own, or for a multi-repo session — and for a discussion,
 * review or tester of one — the repository the preview runs from
 * (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7). Undefined when the registry no longer
 * has the project.
 */
export function previewProject(registry: Pick<RegistryService, "listProjects" | "listSessions">, session: Session): Project | undefined {
  const projects = registry.listProjects();
  const owner = session.extraRepos || !session.parentSessionId ? session : (registry.listSessions().find((x) => x.id === session.parentSessionId) ?? session);
  const id = previewProjectId(owner, (projectId) => projects.find((p) => p.id === projectId)?.platform);
  return projects.find((p) => p.id === id);
}
