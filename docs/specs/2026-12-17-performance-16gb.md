# Kermanych on a 16 GB Mac: main-thread stalls, renderer churn and resident memory

- **Date:** 2026-12-17
- **Branch:** `feature/optimize-kermanych-performance`
- **Mode:** «Глибокий аналіз» — decisions settled with the operator on 2026-12-17.
- **Scope:** `apps/api` (registry, supervisor, remote feed, chat pools, preview), `apps/ui/src`
  (orchestrator store, layout, «Агенти», ЦТ assistants, kit animations), `apps/ui/src-electron`
  (session browser, screen capture), `kermanych/README.md`.
- **Earlier work this builds on:** `2026-11-03-board-egress-and-lag.md` (board delta reconcile,
  shallow watchers), `2026-11-09-process-memory-disk-cleanup.md` (transcript cap, child ledger;
  its «Not in this change» list is partly closed here), `2026-10-21-machine-resource-profile.md`.

## Goal

On powerful machines Kermanych runs smoothly; on a MacBook Pro M3 with 16 GB it visibly stutters.
Remove the causes: the Electron main thread must not freeze while agents work, the window must not
re-render the world on every heartbeat, and the resident process tree must fit a 16 GB machine
without pushing it into swap.

## Context — what was measured

Measured on the operator's running app (dev build, Apple M4 Pro, 48 GB) with two agents working,
45 s CPU profiles taken through the inspector (main) and `webContents.debugger` (renderer).

**Electron main = the API.** `electron-main.ts:9,138` boots Nest in-process, so the API's
synchronous work runs on the browser process's UI thread (window input, IPC, the session browser
views).

| Electron main, 45 s | |
|---|---|
| busy | 10.0 s (22%) |
| tasks 16–50 ms / 50–100 ms / >100 ms | 84 / 66 / 17 (longest 286 ms) |
| inside `registry.listSessions()` | 9.1 s (91% of busy) |
| `onRpcEvent` → … (inclusive) | 7.3 s |
| `refreshState` / `pushUpdate` / remote feed (inclusive) | 1.8 s / 0.96 s / 0.5 s |
| `finishInfo` + git spawns | ~0.5 s |

- `listSessions()` (`registry.service.ts:1551`) reads every row (here 1024, 901 of them `merged`,
  856 kB of `task` text) with a correlated `COUNT(*)` per row and ~6 JSON column parses per row,
  through a statement prepared on every call. On a copy of the operator's registry one call costs
  **6.5 ms**; the same row read by primary key with a cached statement costs **16 µs**; the
  unfinished rows alone (14) cost 0.13 ms.
- It is used as «get by id» in 157 places (211 calls in all). The hottest:
  `supervisor.service.ts:3457` runs it for **every RPC frame of every agent** (streamed deltas
  included) only to read `taskId`; `refreshState` (every 2 s per running turn, `:3567`) runs it
  up to five times through `updateSession` (which scans first, `registry.service.ts:1655`), the
  effort/model checks and `pushUpdate`; the «Пульт» feed rescans all sessions per
  `session_update` (`remote-feed.ts:87`).
- Cost scales with *agents × total history*, so it grows every day the app is used and hits a
  slower, memory-pressured machine first.

**Renderer:** busy 7%, no task over 50 ms; 5461 style recalcs in 45 s.

- The store holds all 1025 sessions (1.96 MB JSON, deeply reactive). Every `session_update`
  rebuilds the array (`orchestrator.ts:270`), so every reader of `sessions` re-runs:
  `attentionByProject` twice in `MainLayout` (220 ms / 45 s), O(n²) `boardRows`/`sharedCounts` in
  `AgentsPage`, the whole 4889-line `AgentsPage` render.
- `AgentsPage.vue:2797-2809` refreshes `finishInfo` (6+ git processes in main) ~every 2.5 s while
  the selected agent runs, on any tab; `useNow(1000)` (`:3527`) re-renders the page every second.
- `KSessionCard` animates a registered custom property into a `conic-gradient` + mask (repaint per
  frame per running card); mascot blink and AgentMap `box-shadow` breathe repaint too;
  `KProgressBar` animates `left`.
- `lib/drafts.ts` stringifies every draft and writes `localStorage` synchronously per keystroke;
  ЦУК/Менеджмент answers re-render markdown and deep-watch the conversation per streamed chunk.

**Memory:** the Kermanych tree was 2.76 GB (3 omp children 1.32 GB, Electron helpers ~1 GB, main
380 MB). Each `omp --mode rpc` is 385–425 MB plus its MCP servers (docs-harness ~80 MB).

- Opening a settled session to read it resumes a full omp child (`open-session-history.ts`
  → `doResume`), kept 15 min.
- ЦУК and Менеджмент children (two per workspace) are swept only on the next ask
  (`rpc-chat-pool.ts:359-373`) — in practice they live until quit.
- The reaper (`supervisor.service.ts:968`) never stops `waiting_input`, `conflict` or `error`.
- Previews have no idle stop; up to 6 session-browser views run with `backgroundThrottling: false`
  and are not closed on finish or archive.
- «Ресурси машини» limits only running agent turns and only once the operator applied the profile.

## Decisions

Operator's decisions (2026-12-17 form):

1. **Scope:** all four stages below in this branch, one commit per stage, measured after each.
2. **Opening a settled session reads its log from omp's session file;** the omp child starts only
   when a message is sent (first message after opening waits for the child's start, ~1–2 s).
3. **Idle stop after 15 min of silence** for ЦУК / Менеджмент children (a real timer, not the
   next-ask sweep) and for agents in `waiting_input`, `conflict` and `error`. A form or
   «Крок для людини» open on such an agent survives exactly as through a restart
   (`2026-12-16-persist-decision-questionnaire.md`): it stays on screen and the answer reaches the
   agent as a message.
4. **«Ресурси машини» stays opt-in.** When the profile is applied, «Базова» (≤ 16 GB) also caps
   resident memory: at most 4 live omp children outside a running turn (the least recently active
   is stopped), at most 3 session-browser views, and a settled session's preview stops after
   15 min nobody views it. Other profiles get proportional caps (table below).
5. **The API stays in the Electron main process for now.** Re-measure after stage 1; if main is
   still busy > 5% or shows tasks > 50 ms under the same load, moving the API into a
   `utilityProcess` becomes its own task.

Delegated to the implementer (no behaviour the operator sees changes):

6. **Lookup by id, not a cache.** `registry.getSession(id)` (`WHERE id = ?`) and
   `listActiveSessions()` (every row not `merged`, closed forks of open parents, plus the parents
   of the forks it returns, so `bucketOf`/`isTracked` judge forks as today; archived rows stay in,
   because an archived `paused_limit` minion, an archived session with an open PR and an archived
   tester still count) with statements prepared once, backed by a partial index on unmerged rows'
   `created_at` and an index on `parent_session_id`. Every
   `listSessions().find/some(id)` moves to `getSession`; counters (`slotCounts`,
   `backgroundRunning`, `minionRunning`, `runsTask`, `limitTick`) and the «Пульт» feed read the
   active rows. *Rejected:* an in-memory row cache — 40+ writer methods would each have to keep it
   coherent, for a gain over 16 µs that no profile shows.
7. **`onRpcEvent`** reads `taskId` from the `Live` (set when it is wired) and parses task actions
   only from `assistant_text` entries.
8. **The 2 s poll writes only what changed.** `updateSession({ompSessionId, ompSessionFile})`,
   model and effort only on change; a full `session_update` only when a field other than the
   heartbeat moved (`contextPercent` and `todoPhases` included). The heartbeat (`lastEventAt`) travels as a small
   `session_heartbeat` event (`{ sessionId, lastEventAt }`, `packages/core` `ServerEvent`) the UI
   patches in place, so the silence clock in `KStatusRow` and the stall hint behave exactly as
   now. API subscribers that relied on the 2 s `session_update` as a pulse (cloud-sync keepalive)
   take the heartbeat as that pulse.
9. **`syncBranch`** reads the worktree's `HEAD` file instead of spawning `git symbolic-ref` on
   every tool call; `PRAGMA synchronous = NORMAL` (safe with WAL).
10. **Global mouse hook** (`screen-capture/index.ts:151-172`) subscribes to `mousemove` only while
    ⌥ is held; the gesture itself is unchanged. uiohook-napi still hands every move to JS, so
    this saves the recognizer's work only; replacing the hook is out of scope.
11. **UI store:** sessions are kept in a `shallowRef` array plus an id index, an update replaces
    one item in place (no move to the end); `attentionByProject` runs once per change for both
    views and reuses unchanged results; `AgentsPage` groups children by parent once (no O(n²));
    `finishInfo` refreshes only while «Зміни» or the finish sheet is open; the 1 s tick lives in
    the worktree-setup row only and only while that run is `running`.
12. **Typing:** drafts are saved with a 300 ms debounce (flushed on `pagehide`); ЦУК/Менеджмент
    streaming markdown is rendered at most once per animation frame and the log watches only the
    entry count and the last entry.
13. **Animations keep their look** but run on `transform`/`opacity` only: the card ring rotates a
    pre-drawn arc, AgentMap breathe animates a pseudo-element's opacity, `KProgressBar` uses
    `translateX`, the mascot's decorative loops pause while the window is hidden.
14. **Session-browser views** close when their session is finished or archived, and a parked view
    is throttled (`setBackgroundThrottling(true)`) while its agent is not using it — for every
    profile.

### Per-profile resident caps (decision 4; only when the profile is applied)

| Profile | Live omp children outside a turn | Session-browser views | Settled preview idle stop |
|---|---|---|---|
| Мінімальна (≤ 8 GB) | 2 | 2 | 15 min |
| Базова (≤ 16 GB) | 4 | 3 | 15 min |
| Середня (≤ 32 GB) | 8 | 4 | 30 min |
| Потужна / Максимальна | no cap | 6 (as today) | none (as today) |

A child in a running turn, one holding an open form or step, and the most recently active one are
never the one stopped by the cap, nor is a native TUI whose terminal a window shows
(`docs/specs/2027-01-02-native-startup-readiness.md`). Opening a session no longer needs a child (decision 2), so a
stopped child's log stays on screen and the next message respawns it. The three caps show in
«Ресурси машини» beside the other limits and can be changed there like them (`ResourceLimits`
`residentChildren`, `browserViews`, `previewIdleMin`; `null` = no cap). The resident cap counts
managed children outside a turn, native TUIs at rest (since
`docs/specs/2026-12-31-native-slot-by-turn.md`) and idle pool chats, and stops agents before chats
(an agent's log comes back from its file; a chat would lose its conversation). A web preview counts as viewed
while its session has a live session-browser view (parked or shown); a device preview while a
device pane watches it.

### Implementation notes (stage 4)

- **The log is read from omp's file** (`sessionTranscript`): `ompFileMessages` follows the path
  from omp's current leaf to the root (omp's own leaf rule; files without entry ids are read line
  by line). Compared on five of the operator's files against a live `get_messages_page`: identical
  without compaction; with compaction the file shows the whole conversation where the wake showed
  only what followed the last compaction. `doResume` builds its log the same way (falling back to
  `getAllMessages`, and always for a fork), so a compacted log does not shrink on the first send.
  `lib/open-session-history.ts` is gone: every open is a plain load; ↻ still wakes by hand.
- **Research** (`createChat`) starts no child; the first message does. Promoting a research with
  no message yet answers the existing «send a message first» refusal.
- **Idle stop of a form-holding agent** keeps the call first (`keepOnIdleStop`), so the form stays
  `restored`, the row stays `waiting_input`, and the log gets an `idle_questionnaire_kept` /
  `idle_human_step_kept` notice. omp's own dialogs cannot be kept: that turn ends `stopped`, as
  after a restart.
- **Session-browser views:** a parked view the agent has not used for 2 min (`AGENT_RECENT_MS`) is
  hidden *and* throttled — measured on Electron 43: throttling alone leaves a 1 px parked view
  `visible` at 120 frames/s, and hiding without throttling breaks CDP screenshots. It wakes before
  every agent call and when shown. Finish calls `close` (view and its state); archive calls the new
  `closeView` (view only), so a restored session still offers «Відкрити знову».

## Rejected alternatives

- **Move the API into a `utilityProcess` now** (decision 5) — the in-process calls into the
  session browser, screen capture and window would all become IPC; stage 1 removes ~90% of main's
  busy time without that risk.
- **Send only unfinished sessions to the UI and page «Завершені».** Visible change (the tab would
  load on demand) for a renderer cost the profile puts at 7%; decision 11 removes the churn
  without it. Revisit if the history keeps growing.
- **Turn the profile on by default on ≤ 16 GB** — the operator kept it opt-in.
- **Keep chats alive until quit / never stop waiting agents** — the operator chose the 15-min stop.

## Stages and files

1. **API hot path** — `registry/registry.service.ts` (`getSession`, `listActiveSessions`, cached
   statements, `synchronous`), every `listSessions().find/some` caller (`supervisor`,
   `browser-mcp`, `native-session`, `schedule`, `preview`, `pr-tools`, `outcome-tool`,
   `port-guide`, `skill-improvement`, `device`, `http/*`), `supervisor.service.ts`
   (`onRpcEvent`, `refreshState`, `pushUpdate`, `syncBranch`, counters, `session_heartbeat`),
   `remote/remote-feed.ts`, `packages/core` (event type), `apps/ui/src-electron/screen-capture`.
2. **Renderer** — `stores/orchestrator.ts`, `lib/attention.ts`, `layouts/MainLayout.vue`,
   `pages/AgentsPage.vue`, `lib/drafts.ts`, `components/assistant/*` (streamed answer,
   `CukAssistant`, `ManagementAssistant`), `KPanel.vue`, `useOverlayOpen.ts`.
3. **Animations** — `KSessionCard.vue`, `AssistantMascot.vue`, `AgentMap.vue`, `KProgressBar.vue`.
4. **Memory** — `lib/open-session-history.ts`, `AgentsPage.vue`, `ResearchAssistant.vue`,
   supervisor transcript read from the session file and resume-on-send, reaper statuses,
   `assistant/rpc-chat-pool.ts` (timer), `machine/machine-resources.service.ts` (caps),
   `preview/preview.service.ts` (idle stop), `src-electron/session-browser/browsers.ts`
   (close on finish/archive, throttling, cap).

## Verification

- **Main thread:** the same 45 s inspector profile of Electron main, two agents working, before and
  after stage 1 and at the end. Target: busy < 5%, no task > 50 ms from the registry; record the
  numbers here.
- **Renderer:** the same `webContents.debugger` profile and `Performance.getMetrics` (TaskDuration,
  RecalcStyleCount) before/after stages 2–3.
- **Registry benchmark** on a copy of the operator's registry (1024 rows): `getSession`,
  `listActiveSessions`, old `listSessions`.
- **Memory:** RSS of the Kermanych process tree after opening 5 settled sessions (before: 5 extra
  omp children; after: none), and after 15 min idle with a ЦУК/Менеджмент chat used once.
- **Tests:** `apps/api` and `apps/ui` typecheck; the spec files touching the changed code
  (registry, supervisor slots/reaper/resume, remote feed, orchestrator store, transcript
  residency, drafts, preview), `--maxWorkers=4`; new tests only for the edge cases: a fork of a
  merged parent stays out of «Пульт», a stopped `waiting_input` agent keeps its form and receives
  the answer, the cap never stops a running or on-screen child, the heartbeat moves the silence
  clock without a full update.
- **Not reachable here:** an M3 / 16 GB machine. Before merging, someone runs the packaged build
  on one with the profile applied and a few agents working.

### Results (2026-12-17)

- **Event-path A/B** (throwaway vitest harness, the real `SupervisorService` + `RegistryService`
  on a copy of the operator's registry, 1024 rows; two running agents fed 40 RPC frames/s each,
  a tool call per second, the real 2 s poll; 15 s; two runs each, same numbers ±1%):

  | | before (`91404f69`) | after |
  |---|---|---|
  | CPU of the API process | 75% | 1.4–2% |
  | event-loop delay p50 / p99 / max | 17.9 / 106–109 / 116 ms | 5.7 / 8 / 12–13 ms (5 ms resolution) |
  | frames handled (target 1200) | 1134–1136 (fell behind) | 1232–1234 |

- **Decision 5:** with the event path at ~2% CPU and no delay over 13 ms — under the 5% / 50 ms
  threshold — moving the API into a `utilityProcess` is not needed now.
- **Registry** on the same copy: `listSessions()` 9.4 ms, `getSession` 11 µs,
  `listActiveSessions` 252 µs (45 rows), `touchSession` 13 µs.
- **Tests after the last change:** `apps/api` `tsc --noEmit` and `vue-tsc --noEmit` clean;
  `vitest run --maxWorkers=4` — api 166 files / 1890 passed (4 skipped), ui 124 / 1317,
  core 48 / 702.
- **Live preview** (seeded registry): sidebar marks, «Агенти» list, the running card ring (now a
  rotating `::before`, transform only) render; opening a `done` and an `in_review` session
  started no omp child of the preview api.
- **Not measured:** the renderer and RSS in the operator's Electron build (it runs the main
  checkout, not this branch) and anything on an M3 / 16 GB machine — both remain for the check
  before merging.

## Documentation impact

`kermanych/README.md`: «Processes and disk housekeeping» (opening a session no longer wakes omp,
the 15-min stop for chats and waiting agents, browser views closed on finish/archive),
«Machine resources» (the resident caps table).
