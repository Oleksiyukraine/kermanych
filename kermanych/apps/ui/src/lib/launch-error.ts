import { ASSIGNMENT_REFUSALS } from './cloud-errors';

const REFUSALS: Record<string, string> = {
  'task not found': 'taskEditor.launchError.notFound',
  'task already claimed': 'taskEditor.launchError.claimed',
  'task is already running': 'taskEditor.launchError.running',
  'not signed in': 'taskEditor.launchError.notSignedIn',
  'project not bound': 'agents.hints.bind',
};

/**
 * Every refusal `POST /sessions/from-task` can produce, phrased for the person who pressed the
 * button; anything else is shown as the api said it. A dropped connection is a TypeError whose
 * message is the browser's own English text.
 */
export function launchErrorText(t: (key: string) => string, e: unknown): string {
  if (e instanceof TypeError) return t('taskEditor.launchError.unreachable');
  const raw = e instanceof Error ? e.message : String(e);
  const key = ASSIGNMENT_REFUSALS[raw] ?? REFUSALS[raw];
  return key ? t(key) : raw;
}
