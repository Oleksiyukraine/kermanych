import { useRouter } from 'vue-router';
import type { Session } from '@kermanych/core';
import { useAssistantOverlay } from 'stores/assistant-overlay';
import { useOrchestrator } from 'stores/orchestrator';
import { useResearch } from 'stores/research';

/**
 * Opens a session where it lives, from wherever the link is: a research in the avatar's window,
 * an agent on «Агенти» with that window out of the way, on `tab` of its pane when one is named.
 */
export function useOpenSession(): (s: Session, tab?: string) => void {
  const store = useOrchestrator();
  const research = useResearch();
  const overlay = useAssistantOverlay();
  const router = useRouter();
  return (s, tab) => {
    if (s.kind === 'chat') {
      research.open(s.id);
      return;
    }
    overlay.close();
    store.revealSession(s, tab);
    if (router.currentRoute.value.name !== 'agents') void router.push({ name: 'agents' });
  };
}
