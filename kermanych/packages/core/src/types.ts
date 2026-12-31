import type { DocsPolicy } from "./doc-policy";
import type { BranchPrefix } from "./worktree-names";
import type { Platform } from "./platform";
import type { GitProvider } from "./git-provider";
import type { PreviewState } from "./preview";
import type { ThinkingLevel } from "./thinking";
import type { Notice, NoticeCode, NoticeParams } from "./i18n-codes";
import type { NativeHarness } from "./runtime";
import type { MachineAlert } from "./machine-profile";
import type { MinionResult, MinionState } from "./minion";
import type { PortGuideVersion } from "./feature-port";
import type { Delegation } from "./delegation";
import type { FindingKind } from "./findings";
import type { GitCloneState } from "./git-setup";
import type { QaChecklist } from "./task-actions";
import type { ScheduledTask, ScheduleRun, ScheduleSlip } from "./schedules";
import type { Advice } from "./advice";
import type { PrLoopState } from "./pr-loop";
import type { RemoteState } from "./remote";
import type { SelfInstall, WorktreeSetupRun } from "./worktree-setup";
import type { TestRun } from "./testing";
import type { LimitPause } from "./usage-limit";
import type { RestartHold } from "./restart-resume";
import type { ReviewCheck } from "./review-check";

// `in_review` is the PR hand-off state: the operator asked for a pull request, the agent
// pushed it, and the work now waits on a HUMAN reviewer. It is settled (nothing moves on
// its own) but not closed — `merged` is still ahead of it.
// `paused_limit` («Пауза на ліміті», docs/specs/2026-12-03-usage-limit-pause.md): the plan's
// usage limit cut the turn. Settled — no turn runs, no agent slot is held — but not finished:
// `Session.limitPause` says when Kermanych continues it.
export type SessionStatus =
  | "backlog" | "queued" | "thinking" | "tool" | "waiting_input" | "done" | "in_review" | "error" | "stopped" | "merged" | "conflict" | "paused_limit";

export type TodoTask = { id: string; content: string; status: "pending" | "in_progress" | "completed" | string };
export type TodoPhase = { id: string; name: string; tasks: TodoTask[] };

// A project is a CLOUD entity (Supabase `projects`); this shape is the LOCAL row:
// `id` is the cloud project UUID, `localRepoPath` is THIS machine's binding ("" when
// unbound), and the rest is an offline cache of the cloud config so launching never
// needs the network (design D1 / Requirement 7).
// `docsRequired` is the documentation switch, `docsPolicy` its per-kind rules (doc-policy.ts).
// `platform` gates the session browser and the live preview (platform.ts); absent = «Не визначено».
// `gitProvider` is the provider set on the project (docs/specs/2026-12-07-git-providers.md,
// decision 2); absent = the one its remote says (gitProviderOf).
export type Project = { id: string; name: string; localRepoPath: string; workspaceId?: string; color?: string; platform?: Platform; carryFiles?: string[]; docFolders?: string[]; docsRequired?: boolean; docsPolicy?: DocsPolicy; defaultBranch?: string; defaultModel?: string; defaultEffort?: ThinkingLevel; conventions?: string; gitProvider?: GitProvider; createdAt: string };

export type EnvEntry = { key: string; value: string };
export type EnvFileView = { entries: EnvEntry[]; ignored: boolean };

// `hasSkill` is set only by a skills-mode listing (`?hidden=1`): the folder holds a SKILL.md.
// `file` only by a files listing (`?files=1`): the entry is not a folder.
export type DirEntry = { name: string; isRepo: boolean; hasSkill?: boolean; file?: true };
export type DirListing = { path: string; parent: string | null; entries: DirEntry[] };

// A file-manager entry — one level of a session's worktree. `type` is all the tree needs
// to draw a folder vs a file and to decide whether a click expands or opens.
export type TreeEntry = { name: string; type: "file" | "dir" };

// A file opened read-only in the Файли tab. `binary`/`truncated` mirror FileDiff: an
// oversized or binary blob reports a flag instead of a body, never a partial one.
export type FileContent = { path: string; content: string; binary: boolean; truncated: boolean };

// A session's document as «Задача →» hands it over (GET /sessions/:id/doc): its text, from the
// worktree or — once «Завершити» retired it — from the session's branch; the project of the
// repository it is in; and the commit it is at (abbreviated). No `sha` while the worktree's copy
// is edited or was never committed.
export type SessionDoc = FileContent & { projectId: string; sha?: string };

// A document the task form's «Документ» offers (GET /projects/handover-docs,
// docs/specs/2026-12-15-task-from-doc-picker.md, decision 1): a project of the workspace bound on
// this machine, the document's path in that repository, and where it is read from — the
// repository's default branch at the commit a session launched now would fork from, or a session
// of this machine that created or changed it (read then with GET /sessions/:id/doc).
export type HandoverDoc = {
  projectId: string;
  path: string;
  from:
    | { kind: "base"; branch: string; sha: string }
    | { kind: "session"; sessionId: string; branch: string; title: string; finished: boolean };
};

// A document of a project's default branch as the task form hands it over
// (GET /projects/:id/base-doc): its text, the branch and the commit that last touched it.
export type BaseDoc = FileContent & { projectId: string; branch: string; sha?: string };

// Whether a Project Documentation link's page may be drawn inside the app (GET
// /docs/embed-check). A site opts out of being framed with X-Frame-Options or a CSP
// `frame-ancestors` directive, and an iframe it refuses renders blank — so the screen asks
// first and offers the default browser instead. `embeddable: null` = the local api could not
// reach the page; the screen then tries the iframe anyway. `reason` names the header that
// refused; `status` is the final HTTP status, for the message only.
export type DocLinkEmbedCheck = {
  embeddable: boolean | null;
  reason?: "x-frame-options" | "frame-ancestors" | "unreachable";
  status?: number;
};

// One more repository of a multi-repo session (docs/specs/2026-12-05-multi-repo-tasks.md): another
// project of the card's workspace the session works in, on the same branch. The session's
// `projectId` / `worktreePath` and these rows together are its repositories, all equal; every
// worktree sits in the session folder (`sessionFolderOf`). `worktreePath` is "" once the session
// was finished (like `Session.worktreePath`); `baseBranch` is the base of THIS repository (its
// project's default, else its checkout's branch); `prUrl` is this repository's pull request once
// one surfaced in the session's output. `preview`: the operator picked this repository for the
// session's live preview (core previewProjectId); at most one row carries it, and none means the
// first repository that has a preview.
export type SessionRepo = { projectId: string; worktreePath: string; baseBranch?: string; prUrl?: string; preview?: boolean };

// What «Зміни» shows for one linked repository of a cross-repo session: the same figures
// `finishInfo` gives for the session's own repository.
export type RepoChanges = {
  projectId: string;
  name: string;
  path: string;
  branch: string;
  target: string;
  ahead: number;
  behind: number;
  dirty: boolean;
  conflicts: string[];
  files: { path: string; added: number; removed: number }[];
};

/** What an agent waiting for a reply in plain text needs from the operator (awaiting-reply.ts). */
export type AwaitingReply = { text: string; since: string };

// A message that waited for an agent slot or the worktree setup and could not be delivered
// (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md). `at`: when it was sent (ISO).
// `reason`: what the failure said. `images`: how many it carried; the api keeps them in memory only,
// so after a restart of the app the text goes alone. `launch`: it is the opening prompt of an agent
// that never started, so sending it again launches the agent.
export type UndeliveredMessage = { text: string; at: string; reason: string; images?: number; launch?: true };

export type Session = {
  id: string; projectId: string; name: string; task: string;
  // The cloud task this session executes, when it was launched from the board.
  taskId?: string;
  worktreePath: string; branch: string;
  worktree: boolean; baseBranch?: string;
  model?: string; prefix?: BranchPrefix; runtime?: NativeHarness;
  // A native session (docs/specs/2026-10-05-native-sessions.md): the harness `runtime` names
  // runs as its own interactive TUI in a pty, with nothing of Kermanych's in its context.
  // Kermanych only watches it — status from per-launch hooks, usage and history from the
  // harness's session file. Absent means the managed (headless) session every other one is.
  native?: boolean;
  // Launched from a «Глибокий аналіз» card (docs/specs/2026-10-08-deep-analysis-task.md): the
  // opening turn asked for the interview and the task document before any code. Stamped from
  // the card when the session is created and never changed. Absent means an ordinary task.
  deepAnalysis?: boolean;
  // Launched from a «Маркетолог» card (docs/specs/2026-12-02-marketer-agent.md, decision 4): the
  // opening turn is the marketer's instruction with the `product-analytics` and `analytics-setup`
  // skills. Stamped from the card when the session is created and never changed.
  marketer?: boolean;
  // Launched from a «Розслідування» card (docs/specs/2026-12-14-investigation-card.md): read-only,
  // in the project's checkout, no worktree and no branch, opening with the investigator's
  // instruction. Cleared by «Виправити», which promotes the same row into an ordinary agent.
  investigation?: boolean;
  // Launched from a «Перенесення фічі» card (docs/specs/2026-12-15-feature-port-guide.md): read-only,
  // in the project's checkout, no worktree and no branch, opening with the `port-guide` instruction.
  featurePort?: boolean;
  // Launched from the project's «Налаштувати підготовку worktree» card
  // (docs/specs/2026-12-03-project-worktree-setup.md, decision 2): the opening turn asks for
  // `.kermanych/worktree.json` alone, with the `worktree-config` skill. Stamped from the card when
  // the session is created and never changed.
  worktreeConfig?: boolean;
  // Launched by «Розібрати» in «Знахідки» (docs/specs/2026-12-30-findings-triage.md): reads the
  // code in its own worktree, writes nothing, and records a verdict per finding of its card's
  // selection. Stamped from the card when the session is created and never changed.
  findingsTriage?: boolean;
  // Run by «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md): the minion took the card and
  // runs it with nobody watching — no ask tool, a `report_outcome` verdict, a PR at the end.
  // Stamped when the session is created, or set later when the operator hands the session to
  // the minion with `/minion` (docs/specs/2026-11-09-minion-takeover.md); never cleared. Absent
  // means a session a person drives, even when its card allows auto-run.
  minion?: boolean;
  // A «Синергія» session (docs/specs/2026-11-06-synergy.md): fast prototyping on a
  // `synergy/<slug>` branch with a narrow toolset and a checkpoint after every turn. `page` is
  // the start path of «Змінити сторінку». Stamped at launch; «Імплементувати» clears it, turning
  // the row into an ordinary agent. Absent for every other session.
  synergy?: { page?: string };
  // A minion run of a card filed from a «Знахідка»: the finding's kind, stamped from the card
  // when the run is created, so its opening prompt — a relaunch's too — carries the per-kind rules
  // (docs/specs/2026-10-23-minion-auto-run.md, decision 14). Absent for every other session.
  findingKind?: FindingKind;
  // A «Тестувальник» run (docs/specs/2026-11-04-qa-tester-agent.md): a `review` child of the
  // doer that walks the card's QA checklist in its own temporary browser, drives the parent's
  // preview and records a verdict per item. Stamped at creation, never changed. Absent for
  // every other session, including an ordinary «Ревізор» fork.
  tester?: boolean;
  // A «Тестування» run (docs/specs/2026-12-02-testing-scenarios.md): the cloud run id this session
  // walks the scenario for. Such a session is also stamped `tester` — it is a `review` child that
  // drives its parent's preview in a temporary browser like a QA run — and its parent is either an
  // open agent session or a testing copy of a branch (not a session row). Stamped at creation,
  // never changed. Absent for every other session, a QA run included.
  testRun?: string;
  // A scheduled agent task's project run (docs/specs/2026-11-06-scheduled-tasks.md, decision 5):
  // the task it ran for, as it was named then — «Розклад · <назва>» on its row in «Агенти».
  // Stamped at creation, never changed. Absent for every other session.
  schedule?: { id: string; name: string };
  // How the minion's run ended so far: `needs_decision` keeps the «потрібне рішення» mark until
  // a later turn ends differently. Persisted; absent until the first turn of a minion run ends.
  minionResult?: MinionResult;
  // «Знахідки» (docs/specs/2026-10-13-agent-findings.md): how many of this session's findings
  // still wait for the operator (status `open`). Counted by the registry on every read, never
  // written through updateSession. Absent or 0 means nothing waits.
  openFindings?: number;
  // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): how many tasks this session's agent
  // handed over, and how many of them wait for the operator. Counted by the registry on every read
  // like `openFindings`; absent when there are none.
  delegations?: { total: number; proposed: number };
  // The session that delegated the card this one runs. Read by the card, never written through
  // updateSession; absent for every other session.
  delegatedBy?: string;
  // Live-only: «Секрети під замком» (docs/specs/2026-12-16-session-secrets.md). What Kermanych
  // registered with omp as reversible secrets for the running child — the labels only (a `.env`
  // variable name, «GIT_TOKEN», a test account's name, `git-account:github`), never a value; the
  // model sees each of them as a `$$…$$` placeholder. Set at every spawn of its omp child and kept
  // after the child exits; absent before the first spawn since the app started, for a native
  // session, and when none.
  hiddenSecrets?: string[];
  // Live-only, set alongside `hiddenSecrets`: the values Kermanych did NOT hide, by label, and
  // why — `in-code`: the session's repositories already have the value in tracked files; `weak`:
  // a short word or number (letters only or digits only). Absent when none.
  skippedSecrets?: { label: string; reason: "in-code" | "weak" }[];
  // Live-only: the pty (`TerminalInfo.id`) a native session's harness runs in, while it runs.
  terminalId?: string;
  // Live-only: this agent waits for a slot of the machine resource profile
  // (docs/specs/2026-10-21-machine-resource-profile.md). `position` is 1-based in the queue;
  // `running`/`limit` are the slots in use and the limit. Absent once it starts.
  slotWait?: { position: number; running: number; limit: number };
  // A message accepted while the session waits for a slot. Persisted, delivered when the
  // session gets one, then cleared.
  pendingPrompt?: string;
  // A message that waited and could not be delivered. Persisted until the operator sends it again
  // or puts it away; Kermanych never sends it by itself.
  undelivered?: UndeliveredMessage;
  // The latest run of the worktree's `.kermanych/worktree.json` setup
  // (docs/specs/2026-12-02-worktree-setup.md). Persisted; absent while none has run — a session
  // without a worktree, a project whose file has no `setup`, a row from before the feature.
  worktreeSetup?: WorktreeSetupRun;
  // The first time the agent installed dependencies itself, or borrowed `node_modules` from the
  // main checkout, in a worktree that ran no setup (docs/specs/2026-12-03-project-worktree-setup.md,
  // decisions 7–9). Written once; absent otherwise and on rows from before the feature.
  selfInstall?: SelfInstall;
  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md): set while the status is
  // `paused_limit` — when the limit resets and whether Kermanych continues the session itself.
  // Persisted. `limitResumes`: the automatic continues it got in a row since a human last wrote
  // to it (LIMIT_AUTO_RESUME_MAX caps them); absent means none.
  limitPause?: LimitPause;
  limitResumes?: number;
  // «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md).
  // `turnOpenAt`: a turn runs, since then (ISO) — still set after a start, it is a turn the
  // restart cut. `restartResumes`: the automatic continues it got in a row (RESTART_RESUME_MAX
  // caps them); absent means none. `restartHold`: why its last turn is unfinished — a cut turn not
  // continued, a child that died mid-turn, «Перезапустити», an error of the model's provider
  // (`turnFailed` in status.ts) — so a wake rests the session at `stopped` until the operator
  // writes to it. All persisted.
  turnOpenAt?: string;
  restartResumes?: number;
  restartHold?: RestartHold;
  // "task" is no longer produced: a task is a cloud card and `from-task` is the only way an
  // agent is born. Rows with this kind are pre-cutover backlog leftovers whose project is
  // not in the cloud, so lib/publish-backlog.ts could not move them; AgentsPage lists them
  // under «Задачі» as local-only until their project is published.
  // How hard omp is told to think, as omp itself reports it (`get_state.thinkingLevel`) or as
  // the operator set it from the composer. Absent means "not known yet" — a fresh child has
  // not answered its first state poll — never "off", which is a real setting.
  effort?: ThinkingLevel;
  kind: "agent" | "discussion" | "task" | "review" | "chat";
  parentSessionId?: string;
  ompSessionId?: string; ompSessionFile?: string;
  status: SessionStatus; currentTool?: string; error?: string;
  // The localizable cause of `error`, when the runtime recognised it — chiefly
  // `omp_not_authenticated`, which the UI shows as «Login required». Live-only like `error`:
  // cleared when the child respawns, absent after a restart.
  errorCode?: NoticeCode;
  // Durable "this session's branch already has an open pull request". Set once a PR URL
  // surfaces in a «Створити ПР» run and never cleared while the session lives. Distinct from
  // `status: in_review`, which is transient — a follow-up turn drives the card through
  // thinking/tool and settles it again — so the fact a PR EXISTS must be its own field. Drives
  // two things: the finish sheet's secondary action stays «Закоміти» (never reopens a PR), and
  // any later turn settles the card back on «На ревʼю» instead of `done`.
  prOpened?: boolean;
  // The pull request's URL: the first PR URL that surfaced together with `prOpened`. Absent on
  // sessions that opened their PR before it was stored; the merged-PR check then looks the PR up
  // by branch (docs/specs/2026-10-26-pr-merged-close-prompt.md, decision 4). A cross-repo session
  // stores here only a URL of its own repository; a linked repository's goes to its `extraRepos` row.
  prUrl?: string;
  // When `prOpened` was first set (ISO), for «Аналітика»'s «PR відкрито» (docs/specs/2026-11-07-developer-analytics.md,
  // decision 5). Absent on sessions that opened their PR before it was stored and whose harness
  // file the history import could not date it from.
  prOpenedAt?: string;
  // The other repositories of a multi-repo card (docs/specs/2026-12-05-multi-repo-tasks.md),
  // stamped at launch or when one is added to the running session. Absent for every
  // single-repository session.
  extraRepos?: SessionRepo[];
  // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): the latest check of this
  // session's branch by «Ревізор» — in flight, or how it ended. Read from `session_checks` and
  // attached by the supervisor, never written through updateSession. Absent when none ran.
  check?: ReviewCheck;
  // Live-only: the agent asked for its pull request before the branch was checked
  // (docs/specs/2026-12-24-self-opened-pr-review.md), so Kermanych goes on when its turn ends: that
  // end is not the operator's turn.
  prPending?: boolean;
  // Live-only: the running (or the last settled) turn was started by «Петля після ПР»
  // (docs/specs/2026-11-23-pr-feedback-loop.md, decision 10), so its settle at `in_review` is not
  // the operator's turn. Cleared by the operator's next message.
  loopTurn?: boolean;
  // The agent ended its turn on a question or a request to the operator, asked in plain text
  // (docs/specs/2026-12-29-awaiting-reply.md): what it needs, and since when (ISO). Persisted;
  // cleared by the operator's message, a new turn or «Відповідь не потрібна» — never by opening
  // the session. Read it through `awaitsReply` / `shownStatus` (status.ts), not on its own.
  awaitingReply?: AwaitingReply;
  todoPhases?: TodoPhase[]; contextPercent?: number;
  // The clock of a working turn's silence (`silentMs` in status.ts). Live-only.
  lastEventAt?: number;
  // The turn has been silent past STALL_NOTIFY_MS: set once per stall by the api's watchdog, gone
  // with the turn's next event or its end. Live-only.
  stalled?: true;
  // Lifetime accounting: every assistant turn this session ran, summed. Persisted by the
  // api, so a dormant or finished agent still states what it spent. Absent means "never
  // counted" — a zeroed shape would claim a free agent.
  usage?: Usage;
  pendingUiRequest?: RpcExtensionUIRequest; archived?: boolean; createdAt: string;
  lastActivityAt: string;
};

// The merged-PR check of a session (docs/specs/2026-10-26-pr-merged-close-prompt.md): the PR's
// state on its git host, or why it could not be learned. `unsupported` covers a remote whose
// provider is unknown and a session that is not eligible for the check. `leftover` is set only for
// `merged`: work on the local branch the merged PR does not carry (uncommitted changes, commits
// after its head).
export type PrCheckState = "open" | "merged" | "closed" | "not_found" | "unsupported" | "no_access" | "rate_limited" | "offline" | "error";
// One repository's pull request of a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md,
// decision 10). `projectId` is the session's own project for its own repository.
export type RepoPull = { projectId: string; state: PrCheckState; url?: string; number?: number; provider?: GitProvider };
// `pulls`: set for a cross-repo session — every repository that needs a pull request, the
// session's own first. `state` is then `merged` only when every one of them is merged. `provider`:
// the host that was asked (docs/specs/2026-12-07-git-providers.md), for the UI's wording.
export type PrCheck = { state: PrCheckState; url?: string; number?: number; leftover?: { dirty: boolean; unpushed: boolean }; pulls?: RepoPull[]; provider?: GitProvider };

// One selectable model, as the local omp catalog reports it (`omp models --json`): only
// providers this machine has credentials for appear, so the list is what can actually run
// here rather than everything a vendor publishes. `efforts` is the model's thinking ladder,
// empty for a model without reasoning.
export type ModelOption = { id: string; name: string; provider: string; efforts: ThinkingLevel[] };
export type ImageInput = { data: string; mimeType: string };

export type ToolStatus = "pending" | "ok" | "error";

// One classified line of tool detail. `n` is the source line number when the tool
// reports one. `gap` marks an elided diff hunk boundary; `head` a file/section title.
export type ToolLine =
  | { t: "ctx"; n?: string; text: string }
  | { t: "add"; n?: string; text: string }
  | { t: "del"; n?: string; text: string }
  | { t: "hit"; n?: string; text: string }
  | { t: "head"; text: string }
  | { t: "gap" };

// A clamped, display-ready slice of a tool result. The full line list stays on the
// API behind GET /sessions/:id/tools/:callId — it never rides the WebSocket.
export type ToolDetail = {
  lines: ToolLine[];
  totalLines: number;
  truncatedUpstream?: boolean;
};

// Token + money accounting, one shape at two scales: what a single assistant turn consumed
// (`turn` entries below) and — summed on `Session` — what the whole agent consumed.
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

// What the agent's PLAN has left, as the provider itself reports it. `Usage` above counts
// what Kermanych's own sessions spent; this is the other half of the same question — the
// subscription's rolling rate-limit windows (Anthropic: 5h and 7d), which also move when the
// same account is used outside Kermanych. Providers meter these in percent of the window's
// quota, never in tokens, so `usedPercent` is the figure and there is no token count to show.
export type UsageWindow = {
  // The provider's own window id (`5h`, `7d`, `monthly`) — the UI derives its short label
  // from this, so a window Kermanych has never heard of still renders.
  id: string;
  // The provider's label for the window, e.g. "5 Hour". Carried for the tooltip.
  label: string;
  usedPercent: number;
  // Absent when the provider states no reset instant for the window.
  resetsAt?: string;
};

// One provider's plan, aggregated over every account authenticated for it: with several
// accounts `usedPercent` is their mean, which is what "how much of my capacity is gone"
// means when omp balances turns across them.
export type ProviderUsage = { provider: string; accounts: number; windows: UsageWindow[] };

// The whole answer for this machine. `providers` is empty when nothing can be reported —
// no omp on PATH, no authenticated plan, a provider that meters nothing — and the UI shows
// no figure at all rather than a zero it cannot stand behind.
export type SubscriptionUsage = { fetchedAt: string; providers: ProviderUsage[] };

// A tool row's stat cell. A plain string when the reducer's own text is already
// language-neutral (line/byte/ms counts, a hub op); a key plus params when it names prose
// the UI renders through vue-i18n (a skill row's source badge too). See tool-display.ts.
export type ToolStat = string | { key: string; params?: Record<string, string | number | boolean> };

export type TranscriptEntry =
  // `via: "voice"`: said in a voice conversation (docs/specs/2026-11-02-voice-conversation.md) —
  // `text` is the operator's own words; the child received them under the voice note (voice-bridge.ts).
  // `from: "kermanych"`: one of Kermanych's own messages (a PR request, an added repository, a
  // resume), not words the operator typed; `text` is the instruction without its mark
  // (kermanych-message.ts). The log folds it to one line.
  // `undelivered`: it waited for a slot and never reached the agent (`Session.undelivered`).
  | { kind: "user_text"; id: string; at: number; text: string; images?: string[]; via?: "voice"; from?: "kermanych"; undelivered?: true }
  // `cut`: the provider's stream broke off inside this message (`stopReason: "error"`); omp goes on
  // with the text in its next message, from the character it stopped at (final-reply.ts).
  | { kind: "assistant_text"; id: string; at: number; text: string; cut?: true }
  | { kind: "assistant_thinking"; id: string; at: number; text: string; ms?: number; tokens?: number }
  // `images`: the screenshots (and any other image block) the result carried, as shot names the
  // api serves from GET /sessions/:id/shots/:name (docs/specs/2026-12-18-agent-screenshots.md).
  | {
      kind: "tool"; id: string; at: number; tool: string; status: ToolStatus;
      intent?: string; target?: string; stat?: ToolStat; count?: number; ms?: number; detail?: ToolDetail; images?: string[];
    }
  | { kind: "notice"; id: string; at: number; level: "info" | "warn" | "error"; text: string; code?: NoticeCode; params?: NoticeParams }
  | { kind: "turn"; id: string; at: number; model?: string; ms?: number; usage?: Usage };

// `questionnaire` and `human_step` are Kermanych's own methods, never sent by omp: the api builds
// them from an `ask_decisions` / `hand_to_operator` host tool call (decision-questionnaire.ts,
// human-step.ts) and carries the call's `questions` / `step`.
export type RpcExtensionUIRequest = {
  type: "extension_ui_request"; id: string;
  method: "select" | "confirm" | "input" | "editor" | "cancel" | "notify" | "questionnaire" | "human_step" | string;
  title?: string; message?: string; placeholder?: string; options?: string[]; timeout?: number;
  questions?: DecisionQuestion[];
  step?: HumanStep;
  // A questionnaire's answers as the operator left them, saved by the api so a reloaded window or
  // a restart opens the form where it was (docs/specs/2026-12-16-persist-decision-questionnaire.md).
  draft?: DecisionAnswer[];
  // The form or step outlived a restart of Kermanych: the agent no longer waits on its call, and
  // the answer reaches it as a message. The session has no child until something wakes it.
  restored?: boolean;
};
// `decisions` answers a `questionnaire`, `run` starts a `human_step`'s command (as the operator
// left it in the card, in a pty of `cols` × `rows`); the api handles both and never writes them
// to omp.
export type RpcExtensionUIResponse =
  | { type: "extension_ui_response"; id: string; value: string }
  | { type: "extension_ui_response"; id: string; confirmed: boolean }
  | { type: "extension_ui_response"; id: string; cancelled: true }
  | { type: "extension_ui_response"; id: string; decisions: DecisionAnswer[] }
  | { type: "extension_ui_response"; id: string; run: { command: string; cols?: number; rows?: number } };

// «Крок для людини» (docs/specs/2026-12-07-human-step.md): the command the agent handed over,
// where it runs and why. `place`: which of the session's roots `cwd` lies in. `terminalId` and
// `ran`: the pty the command runs in and the command as the operator ran it, once they started it.
export type HumanStepPlace = "worktree" | "checkout";
export type HumanStep = { command: string; cwd: string; place: HumanStepPlace; purpose: string; expected?: string; terminalId?: string; ran?: string };

// «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md).
export type DecisionOption = { label: string; description: string };
export type DecisionQuestion = { id: string; header: string; question: string; options: DecisionOption[]; recommended: number };
// One question's answer: `option` with an optional comment `text`, or no `option` and the
// operator's own answer in `text`.
export type DecisionAnswer = { option?: number; text?: string };

export type RpcEvent =
  | { type: "ready"; protocolVersion: number; supportedProtocolVersions?: number[] }
  | { type: "response"; id?: string; command: string; success: boolean; data?: any; error?: string }
  | { type: "agent_start" }
  | { type: "turn_start" }
  | { type: "message_start" }
  | { type: "message_update"; assistantMessageEvent?: { type: string; delta?: string } }
  | {
      type: "message_end";
      message?: {
        role?: string; model?: string; provider?: string; duration?: number; ttft?: number; stopReason?: string;
        // A turn omp could not finish (`stopReason: "error"`): the provider's error, its HTTP
        // status, and — on an attempt omp retried itself — how that retry went.
        errorMessage?: string; errorStatus?: number; timestamp?: number; retryRecovery?: { status?: string };
        toolCallId?: string; toolName?: string; content?: unknown[];
        usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
      };
    }
  | { type: "tool_execution_start"; toolName?: string; toolCallId?: string; args?: Record<string, unknown>; intent?: string }
  | {
      type: "tool_execution_end"; toolName?: string; toolCallId?: string; isError?: boolean;
      result?: { content?: { type?: string; text?: string; data?: string; mimeType?: string }[]; details?: Record<string, unknown> };
    }
  | { type: "agent_end"; isTerminal?: boolean }
  // omp's `emitNotice` forwards its own level verbatim: it spells a warning `"warning"` and
  // never `"warn"`. Left as an open string because the vocabulary is omp's, not ours — the
  // transcript reducer normalises it into `TranscriptEntry`'s closed `info | warn | error`.
  // `code`/`params`: only on a notice Kermanych itself raises on the stream (RpcSession's lost
  // frame), so the UI can word it in its locale; omp's own notices carry prose alone.
  | { type: "notice"; message?: string; level?: string; code?: NoticeCode; params?: NoticeParams }
  // omp subagent frames, gated by `set_subagent_subscription` (RpcSession sends "progress"
  // by default). omp documents only the frame `type`; the inner shape is undocumented, so
  // these stay open — the map reads identity via `subagentId` and pulls concrete rows from
  // the `get_subagents` / `get_subagent_messages` commands, whose payloads ARE typed below.
  | { type: "subagent_lifecycle"; subagentId?: string; [k: string]: unknown }
  | { type: "subagent_progress"; subagentId?: string; [k: string]: unknown }
  | { type: "subagent_event"; subagentId?: string; [k: string]: unknown }
  // omp's host-owned tools (`set_host_tools`): a call the host answers with `host_tool_result`,
  // and its withdrawal when the turn is aborted.
  | { type: "host_tool_call"; id: string; toolCallId: string; toolName: string; arguments: Record<string, unknown> }
  | { type: "host_tool_cancel"; id: string; targetId: string }
  | RpcExtensionUIRequest
  | { type: "rpc_chunk"; chunkId: string; index: number; count: number; byteLength: number; data: string }
  | { type: string; [k: string]: unknown };

// Server -> client WebSocket messages
export type ServerEvent =
  // `subagents`: every live session's subagent tree (non-empty only), so a reloaded UI has the
  // agent map without waiting for the next `subagents_update`.
  // `previews`: every session's live-preview state the api holds (preview.ts), so a reloaded UI
  // knows what runs without asking per session.
  | { type: "snapshot"; projects: Project[]; sessions: Session[]; subagents: Record<string, SubagentNode[]>; previews: Record<string, PreviewState> }
  | { type: "session_update"; session: Session }
  // A running turn's liveness tick (docs/specs/2026-12-17-performance-16gb.md, decision 8): only
  // the silence clock moved, so the client patches `lastEventAt` in place instead of receiving
  // the whole row every two seconds. Any other change still arrives as `session_update`.
  | { type: "session_heartbeat"; sessionId: string; lastEventAt: number }
  | { type: "transcript_append"; sessionId: string; entry: TranscriptEntry }
  | { type: "transcript_reset"; sessionId: string; entries: TranscriptEntry[] }
  // A tool row completing in place: the pending entry keeps its id and gains the reduced
  // display fields. `target` rides along because the result can improve on the one derived
  // at call time (an `edit` reporting an authoritative repo-relative path), and without it
  // the client would keep the call-time value while the server's transcript shows the better
  // one. The full line list stays on the API behind GET /sessions/:id/tools/:callId.
  | { type: "transcript_update"; sessionId: string; id: string; status: "ok" | "error"; target?: string; stat?: ToolStat; count?: number; ms?: number; detail?: ToolDetail; images?: string[] }
  // The session's subagent tree changed — a subagent started, progressed, or finished. Carries
  // the whole current list so the agent map re-renders from one frame, the same way
  // `transcript_reset` replaces a transcript wholesale.
  | { type: "subagents_update"; sessionId: string; subagents: SubagentNode[] }
  | { type: "project_update"; project: Project }
  | { type: "session_removed"; sessionId: string }
  | { type: "project_removed"; projectId: string }
  // The memory-pressure watchdog found something (docs/specs/2026-10-21-machine-resource-profile.md).
  | { type: "machine_alert"; alert: MachineAlert }
  // «Посіпака» on this machine changed: its cap, pause, running and waiting counts, projects.
  | { type: "minion_update"; state: MinionState }
  // A session's live preview changed state; `state: null` = it has none any more (session gone).
  | { type: "preview_update"; sessionId: string; state: PreviewState | null }
  // A «Синергія» session's steps changed (docs/specs/2026-11-06-synergy.md): a checkpoint or a
  // restore was committed. The UI re-reads `GET /sessions/:id/synergy/steps`.
  | { type: "synergy_steps"; sessionId: string }
  // A «Перенесення фічі» session's guide version was handed over or its checks moved on
  // (docs/specs/2026-12-15-feature-port-guide.md, decisions 4–7): the version as it is now.
  | { type: "port_guide_update"; sessionId: string; guide: PortGuideVersion }
  // A delegation of `sessionId`'s agent was proposed or moved on
  // (docs/specs/2026-12-24-agent-task-delegation.md): the delegation as it is now.
  | { type: "delegation_update"; sessionId: string; delegation: Delegation }
  // A triage recorded a verdict, or the operator decided on one
  // (docs/specs/2026-12-30-findings-triage.md): the lists of findings read theirs again.
  | { type: "findings_changed" }
  // The api wrote a card's QA checklist (docs/specs/2026-11-04-qa-tester-agent.md): a tester
  // verdict, a checklist the tester or «Створити ПР» composed, or verdicts cleared at a run's
  // start. Carries the checklist as written, so an open QA tab updates without re-reading the
  // card (the board's Realtime binding leaves this column out).
  | { type: "qa_checklist_update"; taskId: string; checklist: QaChecklist }
  // «Задачі за розкладом» (docs/specs/2026-11-06-scheduled-tasks.md): the whole task list after
  // any change (with `nextAt` and `running` fresh), a «Центр сповіщень» slip written — or
  // re-fired by a snooze — and one run's record as it starts and ends.
  | { type: "schedules_update"; tasks: ScheduledTask[] }
  | { type: "schedule_slip"; slip: ScheduleSlip }
  | { type: "schedule_run_update"; run: ScheduleRun }
  // «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the whole list of cards after
  // any change.
  | { type: "advice_update"; advice: Advice[] }
  // A project-wizard clone job (docs/specs/2026-11-18-first-run-and-project-wizard.md): every
  // progress step and the final phase. `POST /api/git/clone` answers with the first state.
  | { type: "git_clone"; state: GitCloneState }
  // «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md): a watched session's loop state
  // changed; `state: null` = it is not watched any more (session gone, retired, PR lost).
  | { type: "pr_loop_update"; sessionId: string; repo?: string; state: PrLoopState | null }
  // «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md): its switch, Tailscale checks, serve
  // phase or paired phones changed. The settings section and the bottom-bar mark redraw from it.
  | { type: "remote_update"; state: RemoteState }
  // «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): a run this machine drives changed
  // (queued, preparing, a verdict, a problem, its end). Carries the whole run as written to the cloud.
  | { type: "test_run_update"; run: TestRun }
  // «Виправити» on a PR conflict (docs/specs/2026-12-02-status-line-conflict-fix.md): the api's push
  // of the merged branch went through (`ok`) or failed. Every window toasts the notice; a managed
  // session's transcript gets it too, a native one's cannot.
  | { type: "conflict_fix"; sessionId: string; ok: boolean; notice: Notice }
  // The agent asked for its pull request and Kermanych could not start it
  // (docs/specs/2026-12-24-self-opened-pr-review.md, decision 11). The end of its turn was announced
  // to nobody (`prPending`), so this is the moment the session passes to the operator.
  | { type: "pr_ask_failed"; sessionId: string; notice: Notice }
  // A background documentation index left files out (`failed`), or did not run at all (`error`,
  // with no files). Every window toasts it; the next index retries those files.
  | { type: "docs_index_failed"; projectId: string; failed: DocIndexFailure[]; error?: string }
  // A background documentation index started or ended: «Документація» reads its index block again.
  | { type: "docs_index_changed"; projectId: string };

// A documentation file that could not be indexed, or whose removal could not be, and why.
export type DocIndexFailure = { folder: string; path: string; error: string };

// How much of omp's subagent activity a session subscribes to. "progress" streams lifecycle
// + coalesced progress (enough for the agent map); "events" adds every subagent tool/message
// event (the live drill-in transcript); "off" forwards nothing. See omp://rpc.md.
export type SubagentSubscriptionLevel = "off" | "progress" | "events";

// One row of omp's subagent registry snapshot (`get_subagents`), sorted by index then id.
// Modeled permissively: omp documents the sort keys and the registry status vocabulary, not
// the full row shape, so unknown fields pass through for the map to read.
export type SubagentInfo = {
  id: string;
  index?: number;
  status?: "running" | "idle" | "parked" | "aborted" | string;
  [k: string]: unknown;
};

// A byte-addressed slice of one subagent's transcript (`get_subagent_messages`). `messages`
// is the converted OmpMessage[] seam `messagesToTranscript` consumes; `entries` is omp's raw
// transcript. `nextByte`/`reset` drive incremental reads: `reset` means omp restarted from
// byte zero (the file shrank or `fromByte` overran it).
export type SubagentMessagesPage = {
  sessionFile?: string;
  fromByte?: number;
  nextByte?: number;
  reset?: boolean;
  entries?: unknown[];
  messages?: unknown[];
};

// One node of a session's subagent tree, as the agent map renders it. Merged from omp's
// `get_subagents` registry (id/index/status/agent/model) and the parent `task` tool's result
// details (tokens/duration/description). `parentId` is derived from the dotted id — a nested
// subagent is `Parent.Child` — and is absent for a top-level subagent. Every enrichment field
// is optional: a still-running subagent has a status long before it has a token count.
export type SubagentNode = {
  id: string;
  index?: number;
  parentId?: string;
  status?: string;
  agent?: string;
  model?: string;
  description?: string;
  task?: string;
  tokens?: number;
  durationMs?: number;
  startedAt?: number;
  toolCalls?: number;
};

// ── Integrated terminal (apps/api/src/ws/terminal.gateway.ts) ──────────────────
// One running shell. It lives in the api, not in a socket: a UI reload re-attaches to it.
export type TerminalInfo = {
  id: string;
  projectId: string;
  // The directory the shell started in — the project's checkout on this machine.
  cwd: string;
  // Basename of the shell executable (`zsh`), the tab's label.
  shell: string;
  pid: number;
  createdAt: string;
  // Set when the pty runs a native session's harness, or a «Крок для людини» of a managed
  // session, rather than a project shell. Such a terminal belongs to its session, never to the
  // project's terminal panel.
  sessionId?: string;
  // The `hand_to_operator` host call whose command this pty runs (docs/specs/2026-12-07-human-step.md).
  stepOf?: string;
};

// Why an `open` or `attach` was refused. The ui translates these (i18n `terminal.errors`).
export type TerminalErrorCode =
  | "project_not_found"
  | "project_not_bound"
  | "cwd_missing"
  | "spawn_failed"
  | "terminal_not_found";

export type TerminalError = { error: TerminalErrorCode; message: string };
export type TerminalOpenReply = { terminal: TerminalInfo } | TerminalError;
// `replay` repaints the terminal as it stands — its scrollback, the alternate screen and
// modes included — written before live data flows.
export type TerminalAttachReply = { terminal: TerminalInfo; replay: string } | TerminalError;

// How native sessions' TUIs are launched on this machine (machine-local, never synced).
// `claudeFullScreen`: claude draws on the terminal's alternate screen — its full-screen layout,
// input pinned at the bottom — which keeps no scrollback, so the Лог's find reaches only the
// rows on screen. Off (the default), claude prints inline and its history stays searchable.
export type NativeSettings = { claudeFullScreen: boolean };

// «Анкета рішень» on this machine (machine-local, never synced;
// docs/specs/2026-12-02-decision-questionnaire-switch.md). `enabled` (the default): an operator's
// managed session gets `ask_decisions`, and the prompts ask in waves of independent questions.
// Off: no tool, and every agent asks one question per message, as before the questionnaire.
export type QuestionnaireSettings = { enabled: boolean };

// «Пауза на ліміті» on this machine (machine-local, never synced;
// docs/specs/2026-12-03-usage-limit-pause.md). `autoResume` (the default): a session the plan's
// usage limit stopped is continued by Kermanych once the limit resets. Off: it still pauses, and
// waits for the operator.
export type LimitPauseSettings = { autoResume: boolean };

// «Продовжити після перезапуску» on this machine (machine-local, never synced;
// docs/specs/2026-12-05-resume-agents-after-restart.md). `autoResume` (the default): a turn the
// app's restart cut is continued by Kermanych after the start. Off: the session rests at
// `stopped` and waits for the operator.
export type RestartResumeSettings = { autoResume: boolean };
