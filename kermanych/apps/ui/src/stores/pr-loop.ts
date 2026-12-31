// apps/ui/src/stores/pr-loop.ts
// «Петля після ПР» on this machine (docs/specs/2026-11-23-pr-feedback-loop.md): the api watches
// the CI and the review comments of every PR a session opened; this store mirrors the latest
// state per session for the status line (KStatusLine), and announces the events that need the
// operator (decision 10). Machine-local like «Посіпака» (stores/minion.ts): the local api only.
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { isReadyToMerge, type PrLoopSettings, type PrLoopState } from '@kermanych/core';
import { api } from '../lib/api';
import { bounceDock } from '../lib/dock';
import { globalTr } from '../boot/i18n';
import { useOrchestrator } from './orchestrator';

/**
 * The events of decision 10 and the merge (docs/specs/2026-12-31-auto-close-merged-sessions.md),
 * each worth one announcement on the transition into it.
 */
export type PrLoopEvent = 'paused' | 'ready' | 'manualReady' | 'ciStuck' | 'merged';

/**
 * What changed between two states of one session that the operator must hear about. Pure, so the
 * rule is testable: the loop paused; the PR became ready to merge; manual mode got feedback to
 * pass; the CI started hanging past the stuck limit; the PR was merged. The api tells a merge it
 * watched happen (`afterMerge`) from one it found: the PR's own state cannot, since a read the host
 * did not answer in between carries no PR.
 */
export function prLoopEvents(before: PrLoopState, next: PrLoopState): PrLoopEvent[] {
  const out: PrLoopEvent[] = [];
  if (next.loop.phase === 'paused' && before.loop.phase !== 'paused') out.push('paused');
  if (isReadyToMerge(next) && !isReadyToMerge(before)) out.push('ready');
  if (next.loop.phase === 'manual_ready' && before.loop.phase !== 'manual_ready') out.push('manualReady');
  if (next.ci.stuckMin !== undefined && before.ci.stuckMin === undefined) out.push('ciStuck');
  if (next.afterMerge && !before.afterMerge) out.push('merged');
  return out;
}

export const usePrLoop = defineStore('pr-loop', () => {
  const local = useOrchestrator();
  // Per session id, the session's own repository's PR (a state without `repo`). A session absent
  // here is not watched (or not read yet): the status line then shows the plain «На ревʼю».
  const states = ref<Record<string, PrLoopState>>({});
  // A cross-repo session's linked repositories' PRs (docs/specs/2026-12-02-cross-repo-cards.md,
  // decision 11): per session id, then per linked project id.
  const repos = ref<Record<string, Record<string, PrLoopState>>>({});

  function put(s: PrLoopState): void {
    if (!s.repo) {
      states.value = { ...states.value, [s.sessionId]: s };
      return;
    }
    repos.value = { ...repos.value, [s.sessionId]: { ...repos.value[s.sessionId], [s.repo]: s } };
  }
  function drop(id: string, repo: string | undefined): void {
    if (!repo) {
      if (!(id in states.value)) return;
      const next = { ...states.value };
      delete next[id];
      states.value = next;
      return;
    }
    const of = repos.value[id];
    if (!of || !(repo in of)) return;
    const rest = { ...of };
    delete rest[repo];
    const next = { ...repos.value };
    if (Object.keys(rest).length) next[id] = rest;
    else delete next[id];
    repos.value = next;
  }

  // Decision 10: a toast and, while the window is unfocused, a native notification with the Dock
  // bounce — the pair «Посіпака»'s pause uses (stores/minion.ts). The bounce follows the
  // «Підстрибувати» switch (lib/dock.ts). Both open the session. A linked repository's PR is named
  // after its project, so the operator knows which of the card's PRs it is.
  function announce(s: PrLoopState, event: PrLoopEvent): void {
    const session = local.sessions.find((x) => x.id === s.sessionId);
    const repoName = s.repo ? (local.projects.find((p) => p.id === s.repo)?.name ?? s.repo) : '';
    const name = [session?.name ?? (s.pr ? `#${s.pr.number}` : ''), repoName].filter(Boolean).join(' · ');
    const body = globalTr.t(
      // A merge says what became of the session, and why it stayed open.
      event === 'merged' ? `prLoop.notify.merged.${s.afterMerge}` : `prLoop.notify.${event}`,
      { n: s.loop.maxRounds, min: s.ci.stuckMin ?? 0, pr: s.pr ? `#${s.pr.number}` : '' },
      event === 'paused' ? s.loop.maxRounds : undefined,
    );
    const open = (): void => {
      if (!session) return;
      local.selectProject(session.projectId);
      local.selectSession(session.id);
    };
    local.notify(`${name}: ${body}`, 'info', 15_000, session ? { label: globalTr.t('prLoop.notify.open'), run: open } : undefined);
    bounceDock();
    if (typeof document !== 'undefined' && !document.hasFocus() && typeof Notification !== 'undefined') {
      const n = new Notification(name || globalTr.t('prLoop.notify.title'), { body });
      n.onclick = () => {
        window.kermanych?.focus();
        open();
      };
    }
  }

  // An event for a PR already known announces what changed. A read never does: the first one
  // has no «before», and a reconnect's re-read would announce what the operator may have seen.
  // `repo`: the linked repository the event is about; absent = the session's own.
  function onUpdate(sessionId: string, repo: string | undefined, next: PrLoopState | null): void {
    if (!next) return drop(sessionId, repo);
    const before = repo ? repos.value[sessionId]?.[repo] : states.value[sessionId];
    put(next);
    if (before) for (const event of prLoopEvents(before, next)) announce(next, event);
  }

  // Replies can overlap (a reconnect's snapshot while an event arrives); only the newest read
  // paints, and an event outdates a read still in flight.
  let readRun = 0;
  async function load(): Promise<void> {
    const run = ++readRun;
    try {
      const list = await api.prLoop();
      if (run !== readRun) return;
      const own: Record<string, PrLoopState> = {};
      const linked: Record<string, Record<string, PrLoopState>> = {};
      for (const s of list) {
        if (s.repo) (linked[s.sessionId] ??= {})[s.repo] = s;
        else own[s.sessionId] = s;
      }
      states.value = own;
      repos.value = linked;
    } catch {
      // The api is down or restarting: the next snapshot reads again. The status line keeps
      // what it had; a missing state only means the plain «На ревʼю».
    }
  }

  // Every socket (re)connect starts with a `snapshot`: the api may have moved while the socket was
  // down, so the whole list is read again. Between snapshots `pr_loop_update` carries each change.
  local.onServerEvent((e) => {
    if (e.type === 'snapshot') void load();
    else if (e.type === 'pr_loop_update') {
      readRun++;
      onUpdate(e.sessionId, e.repo, e.state);
    }
  });
  // Created after the first snapshot (a hot reload): read now rather than wait for a reconnect.
  if (local.snapshotReceived) void load();

  // The actions; the callers wrap them in useAsyncAction / useKeyedAction for the spinner and the
  // error toast. The api answers `send` with nothing to paint: the session's own turn and the next
  // `pr_loop_update` show the result. `repo`: a linked repository's PR; absent = the session's own.
  async function send(id: string, keys?: string[], repo?: string): Promise<void> {
    await api.prLoopSend(id, keys, repo);
  }
  async function resume(id: string, repo?: string): Promise<void> {
    readRun++;
    put(await api.prLoopResume(id, repo));
  }
  const settings = (projectId: string): Promise<PrLoopSettings> => api.prLoopSettings(projectId);
  const saveSettings = (projectId: string, patch: Partial<PrLoopSettings>): Promise<PrLoopSettings> =>
    api.setPrLoopSettings(projectId, patch);

  return { states, repos, load, send, resume, settings, saveSettings };
});
