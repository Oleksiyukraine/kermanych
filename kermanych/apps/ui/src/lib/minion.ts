// «Посіпака» as the UI words it (docs/specs/2026-10-23-minion-auto-run.md, decisions 12 and 14):
// when a card or a session wears «потрібне рішення» or «не потрібно», what its mark says, and the
// map strip's line.
// Pure, so the wording is tested without mounting a component; every code reaches the operator
// through i18n, never raw.
import type { MinionPause, MinionResult, MinionState, Session } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';

type Tr = (key: string, named?: Record<string, unknown>) => string;

// A card waits on the operator only while it sits «На ревʼю» with the minion's verdict on it:
// a relaunch or a move off the lane makes the stored report history, not a call to act.
export function cardNeedsDecision(task: Pick<Task, 'status' | 'sessionReport'>): boolean {
  return task.status === 'in_review' && task.sessionReport?.minion?.outcome === 'needs_decision';
}

// The session keeps the verdict of its last minion turn: an answer from the operator leads to a
// next turn, whose result replaces it.
export function sessionNeedsDecision(session: Pick<Session, 'minionResult'>): boolean {
  return session.minionResult?.outcome === 'needs_decision';
}

// «Продовжити зі мною» / «Продовжити як глибокий аналіз» (docs/specs/2026-12-14-minion-needs-
// decision-handoff.md): the composer command a button sends, so both reach the one api path.
export type TakebackMode = 'attended' | 'deep';
export function takebackCommand(mode: TakebackMode): string {
  return mode === 'deep' ? '/deep' : '/take';
}

// Kermanych's own reason in words, then the free text (the agent's summary, an error message).
// Neither present still names the state, so a tooltip is never empty.
export function minionReasonText(t: Tr, result: MinionResult): string {
  const parts = [result.code ? t(`minion.reason.${result.code}`) : '', result.reason?.trim() ?? ''].filter(Boolean);
  return parts.length ? parts.join(' — ') : t('minion.needsDecision');
}

// What a card's / a session's «потрібне рішення» mark says, or undefined when it wears none —
// the one value the board, «Задачі», «Агенти» and the map pass to the mark.
export function cardDecisionReason(t: Tr, task: Pick<Task, 'status' | 'sessionReport'>): string | undefined {
  const result = task.sessionReport?.minion;
  return result && cardNeedsDecision(task) ? minionReasonText(t, result) : undefined;
}

export function sessionDecisionReason(t: Tr, session: Pick<Session, 'minionResult'>): string | undefined {
  const result = session.minionResult;
  return result && sessionNeedsDecision(session) ? minionReasonText(t, result) : undefined;
}

// «Не потрібно» (decision 14): the run found nothing to change and closed the card at `done`.
// The card wears it only while it sits «Завершені» with that verdict on it — a relaunch replaces
// the report, a move off the lane makes it history — and the session while its last result says so.
export function cardNotNeeded(task: Pick<Task, 'status' | 'sessionReport'>): boolean {
  return task.status === 'done' && task.sessionReport?.minion?.outcome === 'not_needed';
}

export function sessionNotNeeded(session: Pick<Session, 'minionResult'>): boolean {
  return session.minionResult?.outcome === 'not_needed';
}

// What a card's / a session's «не потрібно» mark says — the agent's evidence (`path:line`, the
// card it repeats), or the state's own name when it left none — or undefined when it wears none.
export function cardNotNeededReason(t: Tr, task: Pick<Task, 'status' | 'sessionReport'>): string | undefined {
  return cardNotNeeded(task) ? task.sessionReport?.minion?.reason?.trim() || t('minion.notNeeded') : undefined;
}

export function sessionNotNeededReason(t: Tr, session: Pick<Session, 'minionResult'>): string | undefined {
  return sessionNotNeeded(session) ? session.minionResult?.reason?.trim() || t('minion.notNeeded') : undefined;
}

// Why the minion is paused, worded, with the api's detail (the provider's sign-in error, the
// last failure) after it.
export function minionPauseText(t: Tr, pause: MinionPause): string {
  const detail = pauseFailureText(t, pause) ?? pause.detail?.trim();
  const base = t(`minion.pause.${pause.code}`);
  return detail ? `${base} — ${detail}` : base;
}

// The failure that paused it, as the api now stores it: «card»: Kermanych's reason, with the
// launch's coded error worded in place of its raw message. Undefined for a pause stored before
// (a plain `detail` sentence), which then shows as it was written.
function pauseFailureText(t: Tr, pause: MinionPause): string | undefined {
  if (!pause.title || !pause.result) return undefined;
  const key = pause.error ? `errors.${pause.error.code}` : '';
  // vue-i18n answers a key it has no message for with the key: keep the api's message then.
  const worded = key ? t(key, { ...pause.error?.params }) : '';
  const result = worded && worded !== key ? { ...pause.result, reason: worded } : pause.result;
  return `«${pause.title}»: ${minionReasonText(t, result)}`;
}

// The active projects by name, in the order the api lists them. An id this machine has no row
// for (a project removed since) is left out rather than shown raw.
export function minionProjectNames(state: MinionState, nameOf: (id: string) => string | undefined): string[] {
  return state.projects.map(nameOf).filter((n): n is string => !!n);
}

// The strip above «Карта агентів»: «Посіпака · працює 1 з 1 · у черзі 3 · BE, FE», or
// «Посіпака на паузі: <причина>». Undefined while no project is active here — the strip hides.
export function minionStripText(t: Tr, state: MinionState, nameOf: (id: string) => string | undefined): string | undefined {
  if (!state.projects.length) return undefined;
  if (state.pause) return t('minion.strip.paused', { reason: minionPauseText(t, state.pause) });
  const names = minionProjectNames(state, nameOf);
  return [
    t('agents.role.minion'),
    t('minion.strip.running', { running: state.running, cap: state.cap }),
    t('minion.strip.waiting', { n: state.waiting }),
    ...(names.length ? [names.join(', ')] : []),
  ].join(' · ');
}
