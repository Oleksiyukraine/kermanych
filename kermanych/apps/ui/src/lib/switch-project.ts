// apps/ui/src/lib/switch-project.ts
// The operator's own switch to a project — the sidebar, the header switcher, ЦУК's «перемкни на
// проєкт» (docs/specs/2026-12-28-project-switch-opens-session.md). It opens the session that needs
// them most; `selectProject` alone is for the flows that pick the project on the way to something
// else (a board card, a settings page, a session of their own).
import { useOrchestrator } from '../stores/orchestrator';
import { useSeen } from '../stores/seen';
import { neediestSession } from './attention';

export function switchProject(id: string): void {
  const store = useOrchestrator();
  const switched = store.selectedProjectId !== id;
  store.selectProject(id);
  // A click on the project already selected still closes the open session, as it always has.
  if (switched) store.selectSession(neediestSession(store.sessions, id, store.sessionById, useSeen().isUnseen)?.id);
}
