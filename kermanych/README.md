# Kermanych

Kermanych is a local, project-grouped orchestrator for running multiple
coding sessions in parallel. It is a NestJS API plus a
Quasar (Vue 3) UI. Each session gets its own git worktree and its own
agent runtime child, so several agents can work in isolation at the
same time and you drive them all from one board.

Kermanych drives one managed backend: a «Керманич» session's child is an `omp --mode rpc`
process. A session can instead run a harness's own TUI natively — `omp`, `claude` or `codex`
(see «Native sessions» below). Everything above the runtime seam — the board, transcripts,
worktrees, the RPC bridge — is shared.

- **API** — NestJS. Manages sessions, git worktrees, the SQLite registry, and
  the runtime bridge to each agent child. Speaks REST + WebSocket.
- **UI** — Quasar/Vue 3. A single dashboard for creating sessions, watching
  their turns stream in, and answering interactive prompts.
- **One session = one git worktree + one child**: an `omp` runtime for «Керманич», or the
  native harness's TUI. Worktrees live under
  the project's `.worktrees/<branch>` (older sessions keep theirs in `.gitworktree/<branch>`;
  new ones moved because Next.js's webpack watcher ignores any path with a segment starting
  with `.git`, so a Next app run from there never hot-reloads); the registry DB is
  `~/.kermanych/kermanych.sqlite`.

## Processes and disk housekeeping

- **Only your OS account can read the data.** `~/.kermanych` holds the tokens of the connected
  services in plain text (`kermanych.sqlite`), so every start of the api sets the folder (and the one
  `KERMANYCH_SKILLS_HOME` names, if it is set) to `0700`, and the database with its `-wal` and `-shm`
  to `0600`; an install made before this is corrected by its next start. A database `KERMANYCH_DB`
  puts elsewhere gets the same `0600`, but a folder that already existed there keeps its mode. When
  the mode cannot be changed (a file system without POSIX permissions, another owner), the api starts
  anyway and logs a `[data-dir]` warning.
- **The registry has copies** in `~/.kermanych/backups`, with the same tokens in plain text: see
  [Copies of the registry](#copies-of-the-registry).
- **Quitting waits for the agents, up to 15 s.** The api stops every `omp` child (the agents', the
  Менеджмент, ЦУК and scheduled chats') and preview before the app exits: stdin EOF, then SIGTERM
  after 1 s and SIGKILL after 4 s to the child's whole process group, so its MCP servers and
  workers go with it. A session caught mid-turn is continued after the next start
  ([«Продовжити після перезапуску»](#restart-продовжити-після-перезапуску)); a session waiting for
  a slot does not start during the quit.
- **After a crash.** Every `omp` child and preview step is written to
  `~/.kermanych/children/<api pid>.json` until it exits. At start, the groups an api that is no
  longer running left there are stopped — only when the pid and its start time still match, so a
  reused pid is never signalled. A managed child that does not greet within 60 s fails its start
  with `omp_launch_timeout`, and a hung `omp models` (the AI-login check) is killed.
- **At start** (the machine's own registry only — skipped when `KERMANYCH_DB` is set): a session
  whose launch was interrupted after its worktree was created gets the worktree's path back (and
  waits for a slot again); a clean worktree a finished session left at `.worktrees/<branch>` (or
  the older `.gitworktree/<branch>`) is removed (its branch stays; worktrees Kermanych did not
  make are never touched, nor any with uncommitted changes); leftovers of the old
  `~/.kermanych/worktrees/` layout no session names are
  removed, and so are their omp conversations (`~/.omp/agent/sessions/-.kermanych-worktrees-<id>`)
  no session reads; so are `$TMPDIR/kermanych-native/mcp-<id>.json` files of deleted sessions and
  the session-browser partitions of deleted projects; and the services agents started through
  omp's daemon (the `bash` tool's named services, `omp ps --all`) are stopped when they were
  started in a worktree Kermanych made that is no longer on disk. What an interrupted deletion left
  in `~/.kermanych/trash/` is deleted in the background.
- **A removed worktree** (finishing, deleting or retiring a session, and every sweep above) first
  runs the tree's own `teardown`, if its `.kermanych/worktree.json` has one (see
  [Worktree setup](#worktree-setup-підготовка-worktree)), and takes
  with it the services its agents started through omp's daemon: each running `proc` unit filed
  under that tree is stopped with `omp ps stop <id>` before the tree is deleted. These services
  outlive the agent by design and are in no agent's process group, so nothing else would stop
  them. Services the operator's own omp started from another directory, and in-place sessions'
  ones (their directory is the project's own checkout), are left alone. The tree itself is moved to
  `~/.kermanych/trash/` and deleted there by a background `rm`, so «Завершити» does not wait for its
  `node_modules`; a repository on another volume than the home folder has its tree deleted in place,
  and there the removal waits.
- **Opening a session reads its log without waking omp.** A session with no running `omp` child —
  finished, stopped, after a restart — shows its history from omp's own session file (the
  current branch of the conversation, its compacted part included); no child starts for it. The
  next message starts one (the first answer waits a second or two longer). A new «Дослідження»
  starts its child with its first message too.
- **Idle children stop after 15 minutes of silence.** An agent's `omp` child that runs no turn —
  finished, on review, paused on the plan's limit, stopped, at a conflict, after an error, or
  waiting for your answer — is stopped once it has been silent for 15 minutes; its log stays on
  screen, its status stays, and the next message starts it again. A «Анкета рішень» or «Крок для
  людини» it waited on stays on screen as after a restart
  ([kept forms](#restart-продовжити-після-перезапуску)), and your answer reaches the agent as a
  message; a step whose command is running keeps its agent. ЦУК, Менеджмент and the other chat
  children stop the same way after 15 idle minutes, without waiting for the next question; the
  next question starts a fresh one. The TUI of a [native session](#native-sessions) stops after an
  hour instead: no turn runs in it, its terminal had no input or output, and no window shows it.
- **Deleting a session** also deletes its omp conversation file (with its subagents' folder) and
  a native session's MCP config. A native agent's own harness transcript (claude's, codex's) stays,
  so it can still be resumed outside Kermanych. **Archiving** stops its omp child or its native
  TUI, frees its transcript from the api's memory and closes its session-browser page (the address is kept, so
  «Відкрити знову» works once it is restored); opening it again reads its log from the session
  file, and a message wakes it as after a restart. **Finishing** closes its session-browser page
  for good.
- **The window** keeps the transcripts of the sessions you opened — at most 12 besides the ones on
  screen — and ignores live output of sessions you have not opened; those load their full history
  when opened. Spec: `docs/specs/2026-11-09-process-memory-disk-cleanup.md`.

## Copies of the registry

Findings, schedules, analytics, tokens and the queue of unsent changes live only in the registry,
`~/.kermanych/kermanych.sqlite`. The app keeps copies of it in `~/.kermanych/backups` (for a database
`KERMANYCH_DB` names, in `backups` beside that file). Spec: `docs/specs/2026-12-31-registry-backups.md`.

- **Before an update:** the first start of another version of the installed app copies the registry before
  it changes the schema. `kermanych-before-update-<UTC time>-<version>.sqlite`, the version being the new
  one; the last 3 stay. A dev run and a standalone api have no version and make none.
- **Daily:** when the newest copy of either kind is a day old, right after the start and then while the
  app runs (it looks once an hour). `kermanych-daily-<UTC time>[-<version>].sqlite`; the last 7 stay.
- **A copy holds the tokens of the connected services in plain text,** as the registry does. The folder is
  `0700` and the files `0600`; do not send one to anybody. A token you disconnect stays in the older
  copies until newer ones replace them.
- **A copy that fails** (no space, a read-only folder, a damaged registry) does not stop the app: the log
  gets a `[backups]` warning, and the copies made earlier stay.

**Налаштування → Загальне → Копії даних** (the desktop app) shows when the last copy was made; «Відкрити
теку» opens the folder.

To restore a copy:

1. Quit Kermanych (<kbd>⌘</kbd><kbd>Q</kbd>; with a scheduled task on, closing the window leaves it
   running), and any other process that uses the same registry.
2. In `~/.kermanych`, move `kermanych.sqlite`, `kermanych.sqlite-wal` and `kermanych.sqlite-shm` (the
   last two are not always there) to another folder. They belong together: a `-wal` left behind can
   damage the restored file.
3. Copy the chosen file from `backups` to `~/.kermanych/kermanych.sqlite`.
4. Start Kermanych. What changed after the copy was made is not in it.

## Prerequisites

- **Node ≥22.12** — REQUIRED. `better-sqlite3` is pinned to v13, whose N-API
  prebuilt binary is ABI-stable across Node ≥22.12 and the bundled Electron, so
  no per-version rebuild is needed. Older Node (including 22.11) crashes the
  native addon.
- **`git` on your PATH.** macOS: `xcode-select --install`; Linux: your distribution's package.
- **`omp` on your PATH, authenticated.** «Керманич» sessions spawn `omp --mode rpc`, and
  Kermanych's own AI functions (Менеджмент, ЦУК, release notes, Slack answers, branch names,
  the Посіпака preflight) run on omp whatever your provider. If `omp` is missing or signed out,
  they cannot run — the app names which of the two it is (see «Signed out» below). Install it with
  `curl -fsSL https://omp.sh/install | sh` ([other ways](https://omp.sh/docs/install)), then run
  `omp login`.
- **`claude` / `codex` on your PATH** — only for native sessions of that harness, signed in
  the harness's own way. Install: `curl -fsSL https://claude.ai/install.sh | bash`
  ([Claude Code](https://code.claude.com/docs/en/setup)),
  `curl -fsSL https://chatgpt.com/codex/install.sh | sh`
  ([Codex](https://developers.openai.com/codex/cli)).
- **pnpm** (the repo pins its version via `packageManager` in
  `package.json`).

Node and pnpm are for running from source; the desktop app needs only the tools. Kermanych installs
none of them itself: it shows the command. The commands the app shows live in one table,
`packages/core/src/machine-tools.ts`; change them there and here.

### Provider

The provider — `omp`, `claude` or `codex` (stored as `omp | claude-code | codex`) — is a
per-user choice that sets the **default launch mode**: omp → «Керманич», claude → native
`claude`, codex → native `codex`. The UI applies it wherever you do not pick a mode yourself:
the Jira, Linear and Plane launch dialogs, ЦУК and the «Режим» the task form opens
with (it can still be changed per launch and does not remember the last pick).
«Синергія» cards, Посіпака, Тестувальник, Ревізор and branches always run in «Керманич». The api
itself keeps «no `native` = managed».

The value lives in `profiles.agent_runtime` (no migration; a stored `claude-code` now means
native claude by default) and is read and written by the UI directly. An onboarding gate with the
three choices shows only when that read succeeded and no value is set; a failed read means
«Керманич» and no gate. Change it later in Settings → «ШІ-провайдер». Spec:
`docs/specs/2026-11-05-remove-managed-claude-code.md`.

The gate shows what the choice still needs on this machine (spec:
`docs/specs/2026-12-31-first-run-diagnostics.md`): `git` and `omp` for every provider, plus `claude`
or `codex` for its own. Each missing tool comes with what it is, the command that installs it with
«Скопіювати», and a link to its install page. «Перевірити знову» looks again without a restart: the
packaged app re-reads the PATH of your login shell first, so a folder an installer has just added to
it counts. An api started from a terminal keeps that terminal's PATH.

The gate reads one advisory check, `GET /account/runtime/check` (`?fresh=1` re-reads PATH), and the
top-bar pill repeats it for omp (see «Signed out»), because every choice uses omp for Kermanych's AI
functions. `tools` in the answer lists git, omp, claude and codex: found with a version, or missing
with the install command. On a Mac without the Command Line Tools, Apple's `/usr/bin/git` stub counts
as missing. For omp the check goes further and asks it for the model catalog, which omp fills only
from providers it holds credentials for, so an empty one means signed out; an answer in a format
Kermanych does not know means an outdated omp. It reports either `{ ok: true }` or
`{ ok: false, code }` where `code` names the fix (signed out, binary missing, or `omp update`). The
check never blocks the choice: you may be about to install omp or run `omp login`.

If sessions refuse to start, that same code is what the error names. To see the raw reason
directly, the api logs it at `warn` — including the one line explaining an empty model picker,
which is the loudest symptom of an unusable omp.

The agent map («Карта агентів», see below) shows the subagents of «Керманич» sessions; TTSR
triggers, the skill-overlay config, subscription-plan spend and the plan/todo chip are omp
features too.

**Legacy rows.** Sessions created on the removed managed `claude-code` backend are fixed up at
every start: plain agents become native claude sessions continued in the same folder
with `claude --resume <id>`; researches, discussions, reviews, testers, designs and Посіпака runs are
archived. Any managed spawn of such a row is refused with `managed_claude_removed`.

Native claude reads your own Claude Code settings (`~/.claude/settings.json`, the project's
`.claude/settings*.json`); what you set there beats what Kermanych sets (next section); the same
knobs without Kermanych: [`docs/claude-resource-limits.md`](./docs/claude-resource-limits.md).

### Machine resources («Ресурси машини»)

Kermanych sizes its own load to the machine it runs on (spec:
`docs/specs/2026-10-21-machine-resource-profile.md`). On start the API reads the RAM, the cores and
the performance cores and picks a profile:

| RAM | Profile | Agents at once | Subagents per session | Background commands | Test workers |
|---|---|---|---|---|---|
| ≤ 8 GB | Мінімальна | 1 | 1 | off | 1 |
| ≤ 16 GB | Базова | 2 | 2 | off | 2 |
| ≤ 32 GB | Середня | 3 | 4 | on | 2 |
| ≤ 64 GB | Потужна | 5 | 6 | on | min(4, perf cores / 2) |
| > 64 GB | Максимальна | 8 | 8 | on | min(6, perf cores / 2) |

Resident memory (spec: `docs/specs/2026-12-17-performance-16gb.md`, decision 4):

| Profile | Agent processes outside a turn | Session-browser pages | Stop an unviewed preview after |
|---|---|---|---|
| Мінімальна | 2 | 2 | 15 min |
| Базова | 4 | 3 | 15 min |
| Середня | 8 | 4 | 30 min |
| Потужна, Максимальна | no cap | 6 | never |

Nothing is limited until you agree. A popup shows the detected machine and the profile on the
first start, after the hardware changes, and after «Визначити заново»: «Застосувати» turns the
limits on, «Налаштувати» opens the section with the profile as an unsaved draft, «Не зараз»
keeps today's behaviour and does not ask again until the hardware changes. Everything lives in
Settings → «Ресурси машини», stored on this machine only (SQLite
`machine_resources`), never in the cloud account.

With the limits on:

- **Agent slots.** Only agent sessions whose turn runs count; chats, reviews, discussions and
  finished sessions do not. A new launch, a message to a finished agent or «Продовжити» of a
  native agent beyond the limit waits in `queued` («чекає на слот · 2 з 2»), first in first
  out; the worktree is created at once, only the agent process waits. A waiting message is kept
  across a restart. «Запустити зараз» starts one session past the limit. A «Розклад» run waits
  behind every session of yours, whenever it was queued, and with a limit of 2 or more such runs
  hold at most limit − 1 slots, so one is always left for you; a message that still waits says
  how many slots they hold. A native agent holds a slot while it starts and while its turn runs, as
  its hooks report it; a TUI that rests at its prompt holds none. **A turn you start by typing into a
  native TUI cannot wait:** it runs even when every slot is taken and counts as one more, so the
  limit is exceeded for as long as it runs, and later launches wait.
- **A waiting message that could not be delivered** — omp did not start, the project's folder is
  gone, the branch is not checked out — stays in the log, marked «не доставлено», with the reason
  under it, and the session rests at «помилка» (spec:
  `docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md`). «Надіслати ще раз» sends it the
  same way: through the slots, and as a launch when it was an agent's opening prompt. «Прибрати» drops it.
  Kermanych never sends it by itself. The text survives a restart of the app; its images do not, and
  the log then says that only the text will go. Messages you wrote after it wait with it and go in
  the same order. A native session shows it above its terminal. A message still on its way when the
  app quits has not failed: it is sent after the next start.
  API: `POST /api/sessions/:id/undelivered/resend` (the answer still carries `undelivered` when it
  failed again) and `POST /api/sessions/:id/undelivered/discard`.
- **Inside each agent** (applied when its process starts): omp gets a second `--config` overlay
  with `task.maxConcurrency` and `bash.autoBackground.enabled`; claude gets
  `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` and `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`. A value you set
  yourself wins: a key your `~/.omp/agent/config.yml` or the project's `.omp/config.yml` changes
  is left out of the overlay, and claude's settings `env` beats the process environment anyway.
- **Priority.** Every agent process runs at nice 10, and so does everything it starts.
- **Prompt.** The system prompt asks for at most N test workers (`--maxWorkers=N`), one test
  run at a time, no watch mode. Jest and vitest have no environment variable for this.
- **Watchdog (macOS).** Every 5 s it reads `kern.memorystatus_vm_pressure_level`. At warn it
  names the heaviest command an agent started, with «Зупинити команду». At critical, twice in a
  row, it kills that command's process tree if it holds at least 1 GB, and tells the agent to
  rerun it with fewer workers; the agent itself keeps running. MCP servers and other processes
  the agent had when it became ready are never killed. A process that detached from its agent
  (a daemon) is invisible to it.
- **Resident processes.** When an agent's turn ends or a new `omp` child or native TUI starts and
  more of them than the cap run no turn — agents', native sessions' and the ЦУК / Менеджмент
  chats' — the one silent longest is stopped, an agent's before a chat's (an agent's log and
  conversation come back with its next message, a native one's with «Продовжити»; a chat's next
  message goes to a new assistant that is given the conversation's
  [last messages](#its-conversation)). Never one whose turn runs, one waiting on a
  form or a step, the most recently active, or a native TUI whose terminal a window shows. Such
  TUIs are not counted, so the cap may be exceeded by as many terminals as you have open. Empty in
  Settings = no cap.
- **Session-browser pages.** At most this many stay alive; past it, the one used longest ago
  closes and keeps its address for «Відкрити знову». Without the profile, 6.
- **Preview idle stop.** A running preview stops, as ◼ stops it, once its session runs no turn
  and nobody has looked at it for this many minutes — no session-browser page of the session is
  open (a device preview: no device pane watches it). Empty in Settings = never.

#### Signed out

A signed-out omp does not always stop a session from launching. Kermanych shows it in two
places:

- **The session.** Its status reads «login required» instead of «error» or
  «Launching…», and the panel's banner names the command (`omp login`). The child is
  stopped. Log in in a terminal and send the message again: the next send respawns the
  session on the new credentials. A research or a session in review that is signed out
  mid-conversation gets the same state.
- **The top bar.** A «Потрібен вхід в omp» pill appears beside the settings gear while
  omp is signed out, and «omp не встановлено» while it is not on PATH. Its tooltip names the command
  that fixes it. The app runs the omp check again every
  5 minutes while the window is visible, when the window regains focus, and when you click
  the pill, so it clears on its own once you have installed omp or logged in. ЦУК and the
  Менеджмент chat show a blocking note with the fix (install omp / `omp login`) while omp is missing
  or signed out.

The model lists («Модель» in the task form, the project settings → «Запуск задач», Синергія, the schedule
and the testing settings) are empty while omp is missing, signed out or too old to answer
`omp models --json`, which they come from. A line under the picker then names the cause, with
«Перевірити ще раз»; when the cause is unknown or omp answered in a format Kermanych does not know,
it suggests `omp update`. Once a check finds omp
working, the lists fill in without a restart.

Native sessions (the harness's own TUI) show the CLI's own login screen in their terminal;
only omp is checked.

#### Plan usage limit («Пауза на ліміті»)

When the subscription's rate-limit window runs out (Anthropic answers `429 rate_limit_error` with a
`retry-after`; omp itself retries waits of up to 5 minutes and gives up on longer ones), a managed
session's turn no longer settles at «готово» (spec: `docs/specs/2026-12-03-usage-limit-pause.md`).
Any other error of the provider stops the turn instead of pausing it
([interrupted turns](#interrupted-turns)):

- **It pauses.** The session rests at `paused_limit` («пауза на ліміті»), its card in «В роботі».
  It holds no agent slot, so other work can start. The log says when it continues; the status line
  says it too and offers «Продовжити зараз» and «Скасувати автопродовження».
- **It continues by itself.** The reset is the provider's `retry-after`; without one, the latest
  `resetsAt` of the plan windows `omp usage` reports as used up; without either, 30 minutes. A
  minute after it Kermanych sends the session «The plan's usage limit has reset. Continue the work
  from where you stopped.» — the sessions in the order they paused, each through the agent slots
  like any message. The pause survives a restart of the app.
- **At most 3 times in a row** without you. The fourth limit stop in a row waits for you, and so
  does every stop while Settings → ШІ-провайдер → «Пауза на ліміті» is off (on by
  default, this machine only). Any message you write, or «Продовжити зараз», starts the count over.
  «Скасувати автопродовження» keeps the pause without its timer; ■ ends it.
- **Unattended work.** A «Посіпака» run that pauses is not a failed run and its
  [time limits](#посіпака-autonomous-runs) stand still for the pause, as does the one of a
  «Тестування» run. A «Розклад» run with a project waits and continues the same way, its cap
  frozen too; when the limit resets only after the task's next occurrence, the run is recorded
  «пропущено» (`usage_limit`) and retired so that occurrence runs fresh. A one-shot «Розклад» run
  (no project) is recorded «пропущено» at once. «Петля після ПР» sends nothing into a paused session.
- **Native sessions.** Native Claude Code gets the same switch as `autoContinueAtUsageLimit` in
  the `--settings` file Kermanych passes (Claude Code 2.1.234+), applied at its next start; it then
  waits inside its own terminal. Native omp and Codex sessions are not paused.
- **The card.** The cloud `task_status` needs migration
  `supabase/migrations/20261203120000_task_status_paused_limit.sql` (see
  [Applying a migration](#applying-a-migration-to-the-teams-project)) before a build that writes it.
- **API.** `GET`/`PUT /api/account/limit-pause` (`{ autoResume }`); `POST /api/sessions/:id/limit/resume`
  and `POST /api/sessions/:id/limit/cancel`.

#### Restart («Продовжити після перезапуску»)

Quitting, updating or a crash of Kermanych cuts every turn that is running. After the next start
those turns go on by themselves (spec: `docs/specs/2026-12-05-resume-agents-after-restart.md`):

- **What counts as cut.** A session's row is marked from the first frame of a turn to its end. A
  mark still there when the api starts is a turn the restart cut — after a quit, an update, a crash
  or a `kill -9` alike. Your own ■, a turn that ended and a child that died on its own leave none:
  nothing continues those by itself ([interrupted turns](#interrupted-turns)).
- **It continues by itself.** Once the api listens, Kermanych wakes each such session on its saved
  conversation and sends it «Kermanych, the app that runs this session, was restarted while you
  were working… Check the state you left the work in, then continue from where you stopped.» — in
  the order the turns started, through the agent slots, ahead of the sessions that were already
  waiting for one. The log shows the message with a notice under it. A message of yours that
  waited for a slot goes in instead of it. A turn that waited on an «Анкета рішень» or a «Крок
  для людини» card is not continued: the form or the card is shown again, and your answer goes on
  with the turn (spec: `docs/specs/2026-12-16-persist-decision-questionnaire.md`).
- **At most 3 times in a row** without you. The fourth cut in a row is not continued, and nothing
  is while Settings → ШІ-провайдер → «Продовжити після перезапуску» is off (on by
  default, this machine only, read when the app starts). Such a session rests «зупинено», never
  «готово», and its log says why when you open it; your next message or «Продовжити» on the
  status line goes on from there. A turn that ends by itself, any message you write, or
  «Продовжити» starts the count over.
- **«Продовжити» of a stopped session.** On any «зупинено» agent (cut by a restart, stopped
  with ■, or [interrupted](#interrupted-turns) otherwise) the status line's «Продовжити» wakes it
  and sends Kermanych's continue: the restart's
  message above for a cut turn, else «Your turn was stopped earlier, and the operator now asks you
  to continue…». The log shows «продовжено за вашою командою» under it. A native session starts
  its harness on the saved conversation instead, and you go on in its terminal.
- **Unattended work.** A «Посіпака» run goes on in the phase it was in, with the verdict it had
  already reported and what was left of its time limit (the work's or the turn's): the clock stands
  still while the app is closed. A «Розклад» run with a project is continued the same way and ends like any run; one
  without a project runs again from the start, once. Either is recorded «пропущено»
  (`app_restart`) instead when the task's next occurrence is already due, so that one runs fresh.
  With the switch off they end as before: the minion run stopped, the scheduled run failed.
- **Native sessions.** A native harness the quit or crash caught mid-turn is started again on its
  saved conversation with the same message, in its own terminal.
- **Not continued.** A «Тестування» run (it is recorded as failed, its preview is gone), a hidden
  or finished session, and a turn started by a build older than this feature. A launch cut before
  omp saved its conversation starts again from its task.
- **API.** `GET`/`PUT /api/account/restart-resume` (`{ autoResume }`); `POST
  /api/sessions/:id/continue` («Продовжити» of a stopped session; refused unless it is `stopped`
  with no turn running).

#### Interrupted turns

Waking a session without a message (the composer's ↻, «Перезапустити») brings its agent process and
its log back, and does not finish the work (spec:
`docs/specs/2026-12-31-keep-interrupted-status-on-resume.md`; managed sessions):

- **A stopped session stays «зупинено»**, with «Продовжити» on the status line; «Синергія» and a
  «Дослідження», which have no status line, show the button under the log.
- **A conflict stays «конфлікт»** while the worktree, or a linked repository's, has unmerged files.
  Once they are resolved the session wakes as «готово».
- **The agent's process died mid-turn.** The session reads «помилка»; the wake after it rests it at
  «зупинено», and the log says that the process cut the turn and what it reported (its words are kept
  until the app restarts).
- **An error of the model's provider ended the turn** — a model it refuses, a provider that is down, a
  stream that broke once omp's own retries ran out (spec:
  `docs/specs/2026-12-31-stop-session-on-provider-error.md`). The session rests at «зупинено», not at
  «готово», with the provider's words in the log and in the status line's tooltip, and Kermanych does
  not try again by itself. It counts as a failure where you are told of one: the red dot, the top of
  «Агенти», the Dock and the pop-up, a notification on the phone. «Створити ПР» or «Закоміти» that
  was under way goes on with the next turn. A «Посіпака» or a «Розклад» run ends as failed with that
  text, «Ревізор»'s check ends like one whose reviewer crashed, and a «Тестування» run as an error.
- **«Перезапустити» on a [stalled turn](#stalled-turns)** starts a fresh process and rests the session at «зупинено»
  with a note in the log. Nothing goes on by itself: a turn that hangs every time would hang again.
- **A wake or a launch that failed with no turn cut** leaves «помилка», and the next successful wake
  «готово». A wake that failed on an interrupted session does not make it «готово» later.

Your next message or «Продовжити» goes on from there.

#### Stalled turns

A turn can hang: the model's provider keeps the connection open and sends nothing, or omp stops
answering. Kermanych measures how long a working turn gives no sign of life (spec:
`docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md`; one definition, `silentMs` in
`packages/core/src/status.ts`):

- **After 1 minute** the open session says so: the «Агент» stage turns red and the status line offers
  «Перезапустити».
- **After 5 minutes** the api marks the session, whether or not a window shows it, and you are told
  once: a toast, a system notification while the window is unfocused, a Dock bounce, and
  «Агент довго мовчить» on the phone. The list reads «завис», with a red dot, and puts the session at the top of
  «Агенти». «Посіпака», «Розклад» and «Тестування» runs are told of too. The mark goes with the
  turn's next event or its end; a new silence is a new notice.
- **Nothing is restarted by itself.** «Перезапустити» is yours, and the runs' own time limits stay
  as they are.
- **Not a stall:** a tool that runs, however long; a background job the agent waits for (omp moves a
  `bash` past a minute there by itself); a subagent; a compaction; omp's wait before it repeats a
  failed request; a question to you; a pause on the plan's limit; the time the computer slept.
  A command that hangs forever is therefore not noticed.
- **Not watched:** native sessions, a «Розклад» run without a project, the ЦУК and Менеджмент chats. A
  «Дослідження» and a «Синергія» prototype show it on their own screen only.
- omp gives up on a stream that broke off mid-answer after 5 minutes of its own and tries again; a request
  the provider never answered it may await for much longer.

### Agent communication language

The language the agent talks back in is a per-user choice too: «Мова спілкування агента» in
Settings → «ШІ-провайдер». It is stored on the cloud profile
(`profiles.agent_language`) and cached by the local API; `KERMANYCH_LANGUAGE` (any of the
codes, e.g. `uk` or `en-ste-80`) is a dev override. Unset means no preference: the agent keeps
its own default. The choice reaches every managed spawn — agents, chats, discussions, reviews,
resumes and the «Менеджмент» chat — as a system-prompt append (`--append-system-prompt`), read
fresh on each spawn. Native sessions get nothing, and neither does the release-notes generator:
its one reply is the note, and a note is always written in English.

Three entries are levels of [ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/),
the controlled English of aircraft maintenance manuals, rather than plain languages:
«English — ASD-STE100» (the full standard, dictionary included), «English — ASD-STE100 (80%)»
and «English — ASD-STE100 (60%)». The agent then replies in English with short sentences, one
instruction per sentence, the active voice and one meaning per term. What each level keeps,
softens or drops is one matrix, `STE_RULES` in `packages/core/src/ste.ts`: it builds the
directive and the table shown under the picker, so the two cannot disagree. The rules apply
only to the agent's messages to you — files, commits, PRs, code comments, tickets and release
notes follow the project's conventions — and no level may drop a fact or restyle code, paths
or commands. The codes (`en-ste`, `en-ste-80`, `en-ste-60`) need no migration; an older build
shows its picker empty for them and keeps the language it had cached. Spec:
`docs/specs/2026-10-08-agent-language-ste.md`.

### Interface language

The UK / EN button in the header (and the same control in Settings → «Загальне») switches the
interface language of this machine; it is separate from the agent communication language
above. With English on, no Ukrainian text should reach the screen:

- **Everything the app draws** comes from `apps/ui/src/i18n/{uk,en}`. ЦУК is «KCC» and ЦТ is
  «CT» in English. `apps/ui/test/i18n-completeness.spec.ts` fails when the two catalogues
  differ, when a server code has no message, or when an English message contains Cyrillic.
- **What the API words itself** — errors, notices, device and «Пульт» statuses — travels as a
  code with parameters, and the window words it in the current language.
- **What the API creates and stores** — names of research, branch, review, testing and
  «Синергія» sessions, «Розклад» run cards, the worktree-setup card — is named in the language
  the interface had at that moment. The window tells the local API its language on every
  connect and on every switch (`PUT /api/account/ui-locale`, kept in the machine-local
  `ui_locale_settings`). Names created earlier keep their language.
- **Text the operator sends** in the app's words follows the interface language too: the
  instruction a helper (`/el10`, `/plan-only`, …) adds to a message, and the message
  «Надіслати агенту» builds from picked elements.
- **The desktop shell** — the menu-bar tray, the page the browser shows after signing in, the
  session browser's pick banner — is told the language over IPC.
- **The phone page of «Пульт»** follows the phone's own language, not the desktop's.

## The shared board (cloud)

Kermanych's task board is shared through Supabase (auth, workspaces, projects,
membership, tasks, Realtime). Execution stays local — worktrees, `omp` children
and transcripts never leave your machine — but signing in and seeing the board go
through the team's Supabase project.

### Start here (no configuration)

```bash
git clone <repo> && cd kermanych
pnpm install
pnpm dev:app          # desktop app; hosts the API in-process
```

Then press **Увійти через GitHub**. That is the whole setup: **there are no
environment variables to set and no `.env` to create.** The team's Supabase
project is compiled into `packages/cloud` as `DEFAULT_CLOUD`, and both the API
and the UI fall back to it.

`pnpm dev:app` starts the API **in-process**, so one shell is enough — no second
terminal, no `pnpm dev:api`. (In a browser instead of the desktop window, run
`pnpm dev:api` and `pnpm dev:ui` in two terminals; see [Setup & run](#setup--run).)

You do **not** need `GITHUB_SECRET` either. The hosted project holds the team's
GitHub OAuth credentials in the Supabase dashboard; nobody has to send them to
you.

**Sign-in is open:** any GitHub account can sign in and there is no allowlist to
manage. What a new account is *not* given is content — it owns no workspace and
sees nothing at all until it creates one or is invited to one.

The login screen also offers **GitLab** and **Bitbucket** once the Supabase project
has them switched on (see [Sign-in with GitLab and Bitbucket](#sign-in-with-gitlab-and-bitbucket)):
it reads the enabled providers from the project's public `GET /auth/v1/settings` and
shows one button per provider. A GitLab or Bitbucket account whose verified email
matches an existing account signs in to that same account (Supabase links identities
by email). Such an account has no GitHub `@handle`: the UI shows its name instead.

**A start without a network does not sign you out** (spec:
`docs/specs/2027-01-02-keep-session-on-offline-startup.md`). When the saved session has expired and the
cloud cannot be reached — typically right after a wake — the login screen says «Немає звʼязку з хмарою» and
that your session is saved. It appears after about 25 seconds of tries behind the splash. The app signs in
by itself once the network is back and opens the page you were last on; «Спробувати зараз» tries at once.
The sign-in buttons stay below for another account. If the cloud refuses the saved session, the usual login
screen returns.

### Workspaces, projects and tasks

Three levels, and the first one is the newest:

```
workspace ──► project ──► task ──► session
```

- A **workspace** groups the projects of one product — `back-end`, `admin`,
  `mobile` — and holds its team. Membership lives here and nowhere else.
- A **project** is one git repository. It belongs to exactly one workspace and
  has no owner of its own. Its **platform** — Web, Back-end, Mobile or «Не визначено»,
  picked in «Новий проєкт» and changed in its settings → «Основне» — decides what its sessions
  get: Web and «Не визначено» the [session browser and the live preview](#session-browser),
  Mobile the [device and the live preview](#mobile-device-preview), Back-end neither.
- A **task** is a card on the shared board. Running one creates a **session** —
  a git worktree plus one `omp` child — on the machine of whoever runs it; see
  [Cloud tasks and local sessions](#cloud-tasks-and-local-sessions).

Press **+** beside «Воркспейси» in the sidebar to create a workspace, then **⋮ → «Новий проєкт…»**
on its row to create a project inside it — or follow the welcome screen below, which does the same.

#### The sidebar row menu

Hovering a workspace or project row in the sidebar shows **⋮** at its right end, in place of the
status mark; a click on it, or a right click anywhere on the row, opens the row's menu (spec:
`docs/specs/2026-12-12-sidebar-item-menu.md`). In the collapsed sidebar the right click is the
way in.

- **Project:** «Нова задача» (the task form with this repository), «Відкрити в редакторі»
  (`$KERMANYCH_EDITOR`, else `code`), «Показати в Finder» on macOS / «Відкрити теку» on Linux,
  «Копіювати шлях до теки», «Pull», «Термінал», «Файли», «Перемістити у воркспейс…» (the same
  move as dragging the row), «Стан налаштування» (how fully the project is set up, see
  [«Поради»](#поради--finishing-a-projects-setup-and-features-you-do-not-use)), «Налаштування» (every
  section of the project's settings, see [below](#three-kinds-of-settings)), and «Видалити проєкт…»,
  which opens the same settings on «Небезпечна зона». A project not connected on this machine offers
  «Підключити теку…» instead of the folder actions; one whose cloud project is gone offers neither
  a new task, nor a move, nor the setup status.
- **Workspace:** «Нова задача у воркспейсі», «Новий проєкт…», «Налаштування» and
  «Видалити воркспейс…» («Небезпечна зона»).

«Термінал» and «Файли» work on the selected project, so they select it first; every other
item leaves the selection as it is.

The keys shown right of an item work without the menu too, on the selected project (or the
selected workspace): <kbd>⌥⌘N</kbd> new task, <kbd>⇧⌘E</kbd> open in editor, <kbd>⌥⌘R</kbd>
show the folder, <kbd>⌥⌘C</kbd> copy its path, <kbd>⇧⌘P</kbd> Pull, <kbd>⌘,</kbd> its settings,
plus the existing <kbd>Ctrl</kbd>+<kbd>`</kbd> terminal and <kbd>⌘B</kbd> files. With
the menu open they act on that menu's row. On Linux ⌘ is <kbd>Ctrl</kbd> and ⌥ is <kbd>Alt</kbd>.
They do nothing while you type in a field (an empty session composer does not count) or while a
dialog is open, and the full list is in
Settings → «Гарячі клавіші». In a browser tab Chrome keeps <kbd>⌥⌘C</kbd> for its DevTools.

#### Three kinds of settings

Each kind has its own place (spec: `docs/specs/2026-12-27-settings-scopes-modal.md`):

| Settings of | Where | Sections |
|---|---|---|
| the app | the ⚙ gear in the header, always | «Загальне», «Сповіщення», «Пульт», «Гарячі клавіші», «ШІ-провайдер», «Голос», «Ресурси машини», «Акаунт», «Git-акаунти» |
| a project | **⋮ → «Налаштування»** on its sidebar row | «Основне», «Git Налаштування», «Файли сесії», «Запуск задач», «Змінні середовища», «Небезпечна зона» |
| a workspace | **⋮ → «Налаштування»** on its sidebar row | «Основне», «Учасники», «Небезпечна зона» |

In this document «Settings → …» is the app's; a project's and a workspace's are named as such.
The app's settings are a screen. A project's and a workspace's open in a modal over the current
screen, for the row they were opened from, whatever is selected. <kbd>⌘,</kbd> opens those of the
selected project, else of the selected workspace, and the folder path in the footer those of the
selected project; with the sidebar hidden (focus mode) these two are the way in. Closing the modal
with unsaved edits asks first.

#### First run: the welcome screen

Until there is something to work with, the centre of «Агенти» is a welcome screen instead of
an empty view (spec: `docs/specs/2026-11-18-first-run-and-project-wizard.md`). It changes by
itself as the account's workspaces and projects arrive:

- **No workspace.** «Створити воркспейс» creates one and opens the project wizard for it.
  «Мене запросили в команду» shows the email this account signed in with, to copy and give to
  the workspace owner, who adds it in the workspace's settings → «Учасники».
- **A workspace without projects.** «Створіть перший проєкт» opens the wizard.
- **Projects, none of them connected on this machine** (an invited teammate). The projects are
  listed by workspace, each with «Підключити», which opens the wizard in connect mode.

The «Розпочати» checklist no longer covers this setup and no longer opens by itself; it appears
in the sidebar once a project is connected on this machine and walks through the first agent,
skills and the team.

#### The project wizard

**⋮ → «Новий проєкт…»** on a workspace row opens a four-step wizard. «Швидке створення: без теки на цій машині»
on its first step opens the old short form instead (name, git remote, platform): a project in
the cloud that this machine does not connect.

1. **Доступ до git.** A switch picks the git provider — GitHub, GitLab or Bitbucket (Cloud) —
   and GitLab adds «Сервер» (`gitlab.com` by default, or your self-managed host). The main action
   is «Увійти через <provider>» — the [Git account](#git-accounts-git-акаунти) of this machine; an
   account already connected shows «Підключено як @login» and the step goes on without a token (a
   self-managed GitLab server offers only the token). «Або вставити токен» opens the token field:
   `GIT_TOKEN`, with a link to create one and the permissions it needs:
   - **GitHub:** a fine-grained token (Contents and Pull requests read/write, Metadata read; for
     the PR feedback loop also Actions and Commit statuses read — GitHub offers fine-grained
     tokens no «Checks» permission). A fine-grained token does not reach a repository on someone
     else's personal account where you are a collaborator: use a classic token with scope `repo`;
   - **GitLab:** a personal, project or group access token with scope `api` (creating a merge
     request needs it), role Developer or higher;
   - **Bitbucket:** an Atlassian API token with scopes `read:user`, `read:workspace`,
     `read:repository`, `write:repository`, `read:pullrequest`, `write:pullrequest`,
     `read:pipeline` (all `…:bitbucket`). App passwords no longer work.

   «Токен з іншого проєкту» is a searchable list that copies and checks the token of another project
   connected on this machine. Projects that share one token are a single row, and only projects on
   the host chosen above are listed: a self-managed GitLab's token is never offered for gitlab.com.
   Changing the host lets go of a picked token.
   «Перевірити» asks the provider whose token it is. «Пропустити» goes on without one: cloning a
   public repository or picking an existing folder works, but the agents cannot push or open pull
   requests until a token is set.
2. **Репозиторій.** The provider's tab («GitHub», «GitLab» or «Bitbucket») lists the
   repositories the token (or the account) can read, with a search. On a GitHub account those are
   the repositories of the organisations where Kermanych Git is installed; «Встановити Kermanych Git
   в організацію…» opens GitHub's install page, and the list reloads on return. «За URL» takes any https or ssh URL; «Вже є на
   цій машині» picks a folder that is already a clone and reads its `origin`, branch and name —
   nothing is cloned then. Both set the provider switch from the URL.
3. **Куди і як.** The parent folder (by default the one holding the last connected project,
   else `~/Projects`), the final path, the name, colour, platform and default branch (from the
   remote's `HEAD`). A path that exists and is not empty is refused.
4. **Створення.** Clone → project in the cloud → connect the folder → `GIT_TOKEN` into its
   `.env` (nothing is written on an account: the project works through it). A failed clone leaves nothing in the cloud; a credentials refusal offers the token
   step again. When GitHub refuses a repository to the connected account, the wizard says that
   Kermanych Git is probably not installed for it, names the owner who has to install it, gives the
   install link to open or copy, and offers «Спробувати ще раз» or «Вставити токен». In create mode
   an https URL typed on step 2 is checked there and gets the same explanation. A failed cloud write keeps the clone, and «Спробувати ще раз» does not clone
   again. «Скасувати» during the clone stops git and deletes only the folder the wizard created.

**Connect mode** is the same wizard for a project that already exists: the token, then «Склонувати»
the project's remote or «Вже є на цій машині» (warned when the folder's `origin` is another
repository), then the parent folder. Name, colour and platform belong to the project and are
shown read-only. A URL typed for a project that had no remote is saved to it. Connect mode opens
wherever a project not connected on this machine is first needed: the welcome screen, the first
«Запустити» on the board (the launch continues afterwards) and the project's settings: «Підключити
теку…» is the first row of «Основне» and stands above «Git Налаштування», «Файли сесії» and «Змінні
середовища» until the project is connected.
Re-binding a connected project to another folder keeps the plain folder picker.

**The token stays in the project's `.env`** — the file every agent reads it from. When git does
not ignore that file, writing `GIT_TOKEN` (from the wizard or the project settings) appends it to the
repository's `.git/info/exclude`, a local rule that is never committed, so an agent cannot
commit the token.

Routes: `POST /api/git/inspect` (`{ path }`), `POST /api/git/remote-head` (`{ url, token?, provider? }`),
`POST /api/git/clone` (`{ url, parentDir, dirName, token?, provider? }`; progress through the `git_clone`
socket event), `GET /api/git/clone/:jobId`, `POST /api/git/clone/:jobId/cancel`,
`POST /api/git-host/token-check` and `POST /api/git-host/repos` (`{ provider, server?, token }`; the
token is only ever in the request body). A clone authenticates the way a «Синергія» push does: the
token reaches git as a credential helper through the environment, never in the URL, the command
line or the clone's `origin`; the username it pairs with is the provider's (`x-access-token`,
`oauth2`, `x-token-auth`). The helper answers for the scheme and host of the remote's URL alone, so a
redirect to another host does not get the token.

**The git provider belongs to the project** (spec: `docs/specs/2026-12-07-git-providers.md`). It
is read from the project's remote — `github.com`, a host starting with `gitlab.`, `bitbucket.org` —
and the project settings → «Git» → «Git-провайдер» sets it for a host whose name says nothing (a
self-managed GitLab at `git.company.com`). The choice is the team's, stored on the project. Pull
requests, the merged-PR check, the PR feedback loop and «Виправити» on a PR conflict work the same
on all three; without a known provider they are unavailable and say so.

**Membership is per workspace.** In a workspace's settings its owner invites a
colleague by the email address their account signed in with, and that one
invitation opens every project in the workspace. There are no pending
invitations: the address must already belong to an account, so ask a newcomer to
press **Увійти через GitHub** once before inviting them. An owner has 20 invitation
attempts per hour across all their workspaces, an address without an account
included; past that the database refuses until the hour is out. Removing a member
is the owner's call too, and any other member can leave by themselves: the
workspace's settings → «Небезпечна зона» → «Вийти з воркспейсу». Either way the
person loses the projects, the tasks and every granted password at once, the
cards assigned to them stay assigned, and only a new invitation brings them back.

| action | who |
|---|---|
| create a workspace | anyone signed in — you become its owner |
| rename or delete a workspace; invite or remove a member | the workspace owner |
| leave a workspace | any member except its owner |
| set a workspace's colour or emoji marker | the workspace owner |
| reorder workspaces in your sidebar | any member — a per-account, per-machine view |
| create a project, edit its config, work the board | any workspace member |
| add, rename or remove a project's documentation links | any workspace member |
| delete a project | the workspace owner |
| create a task | any workspace member |
| claim an unassigned task | any workspace member |
| hand over or release an assigned task | its assignee, or the workspace owner |
| force a stuck task to `stopped` | its assignee, or the workspace owner |
| delete a task (it goes to the archive), restore one from it | any workspace member |
| delete an archived task forever | its author, or the workspace owner |
| move a project to another workspace | a member of **both** |

Nothing disappears by cascade: a workspace that still holds projects cannot be
deleted at all. Move a project by dragging it onto another workspace's row in the
sidebar, or — without a mouse — by picking the new workspace in the project's
settings. Both paths require membership of the source *and* the destination, and
it is the database that enforces that, not the UI.

**Each workspace carries a marker in the sidebar** — a coloured dot by default, or an
emoji its owner sets in the workspace's settings (a flag, a face, a thumbs-up, from an
iOS-style picker beside the colour). The emoji is part of the workspace and shared: every
member sees it, and the same marker stands in for the dot wherever the workspace is named as
the current scope — the Менеджмент and «Команда ШІ» rails. **Order is the opposite — yours alone.** Drag a workspace's row up or down
to arrange the sidebar; that order is kept per account on each machine, so rearranging your
own view never moves anyone else's.

**Clicking in the sidebar never navigates; it sets the scope.** A workspace scopes
the board to the tasks of every project it holds, and «Агенти» to the sessions and
cards of those same projects. A project scopes both the same way but the board
arrives with the «Проєкти» filter already set to that project. The board's other
filter, «Виконавці», narrows by assignee and offers «Не призначено» for unclaimed
cards.

**The header switcher sets the same scope.** Right after «Керманич» the header names where
you are — the project with its workspace's marker, «FS · усі проєкти» for a workspace, or
«Вибрати проєкт» — and a click opens the sidebar's tree as a list: a workspace row scopes to
the workspace, a project row to the project, each with the sidebar's mark and «Посіпака»
icon. It only selects; creating, moving and folding stay in the sidebar. Beside the name
sits one still (never pulsing) mark summed over every project **outside** the current
scope, so an agent asking a question in another project shows even when the sidebar is
hidden. The app version moved from the header to Settings → «Загальне».

**Switching to another project opens the session that needs you most.** This holds for the
sidebar, the header switcher and ЦУК («перемкни на проєкт…»). The order: a question to you (in a
form or in plain text, also one you have already read), a failure or a merge conflict, delegated tasks
that wait for your decision, a result you have not read, a working agent, then the rest; equals go by the
«Агенти» list, from the top. A project's only session therefore always opens. Archived and merged agents, backlog cards, «Синергія» prototypes and tasks of several repositories do not count,
because the project's «Агенти» tab does not list them. The tab you are on («Завершені», «Задачі»)
stays. A click on the project already selected closes the open session. (Spec:
`docs/specs/2026-12-28-project-switch-opens-session.md`.)

**Focus mode hides the sidebar.** The ⛶ button between «Керманич» and the switcher, or
<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>\</kbd> anywhere (also while typing in the composer;
matched by the physical key, so the Ukrainian layout works), slides the left sidebar off
screen on every page and gives its width to the work area; the footer stays. Press it again
to bring back the sidebar at the width it had — full or the collapsed rail. The choice is
kept per machine. Inside the integrated terminal <kbd>Ctrl</kbd>+<kbd>\</kbd> stays the
shell's (SIGQUIT); <kbd>⌘</kbd>+<kbd>\</kbd> still works there.
(Spec: `docs/specs/2026-10-29-agents-tab-and-focus-mode.md`.)

**Opening a session puts the caret in its composer.** Pick one on «Агенти» or «Синергія» and
type; if its log is still loading, the caret arrives once it has. A native session gets it in its
terminal. A text field you are already in, or an open dialog, keeps the keyboard. While the
composer is empty the ⌘ shortcuts still work, except ⌘⌫ (delete the agent): click outside the
field first. (Spec: `docs/specs/2026-12-24-focus-composer-on-session-select.md`.)

**The mark at the end of a sidebar row says whether the project needs you.** Only the
most urgent state shows, and hovering the row lists all of them:

| Mark | Meaning |
| --- | --- |
| pulsing orange pill with a number | agents waiting for your answer: an open form or step, or a turn that ended on a question in plain text |
| orange pill in outline with a number | agents whose [delegated tasks](#delegated-tasks-доручення) wait for your decision; a click on it opens them |
| blue pill with a number | agents running |
| red dot | an agent failed, was stopped by an error of the model's provider, hangs ([«завис»](#stalled-turns)), or hit a merge conflict |
| orange ring | an agent finished (`done` or a PR in review) without asking you anything, and you have not opened it since |
| nothing | nothing going on — no live agents, nothing unread |

The row's tooltip draws each state's mark before its count, and «Налаштування → Сповіщення» →
«Позначки біля проєктів» lists all of them. A state has one colour everywhere — the mark, the
status dot, the stages and ring of a card, the agent map, the phone: blue is running, orange needs
you, red failed, green is finished.

**A question in plain text waits until you answer it.** When an agent ends its turn on a question or
a request to you («Підтверджуєте документ?», «напишіть «готово», коли збережете ключ»), its session
reads «чекає відповіді» like an open «Анкета рішень»: in the project's number, at the top of
«Агенти», in the Dock, in the notification (which quotes the question), on the phone and in ЦУК.
Opening the session does not clear it, and it survives a restart. Your message clears it, a new turn
of the agent does, ■ does, and so does «Відповідь не потрібна» in the status line; the question
itself is in the tooltip of the «Агент» stage. The agent says what it needs with its `await_reply`
tool; when it did not, a reply whose last line ends with a question mark counts too. «Посіпака»,
scheduled runs in flight, «Тестувальник», chats, «Синергія» prototypes and turns Kermanych started
itself (a round of «Петля після ПР», «Ревізор»'s findings, a delegated task's result) are never
marked, nor are native sessions: Kermanych only watches those. (Spec:
`docs/specs/2026-12-29-awaiting-reply.md`.)

A failed agent never hides live ones: when a pill is the mark and something also failed,
the red dot sits on the pill's corner instead.

A workspace row wears the same mark summed over its projects, so a folded workspace still
shows that something inside it is waiting. Researches, «Синергія» prototypes (they are not listed in
«Агенти»; the «Синергія» rail shows their state), archived and merged agents, and agents you
stopped yourself never mark a row. A result counts as read once you open the agent in «Агенти»
while the window is visible. Read state is kept per machine, in
the browser's local storage; finished agents from before this feature shipped count as read.
The desktop app's Dock icon counts the same agents, except the running ones (see
[Desktop app](#desktop-app-macos)).

**The bot before a project's name is «Посіпака».** Every project row has it: muted where the
minion is activated for the project on this machine, faint grey where it is not. Click it to
open the project's «Посіпака» page («ШІ-команда» → «Агенти» → «Посіпака», project scope), where
it is activated. The header's project switcher shows the bot only on active projects, and it
is not clickable there. (Spec: `docs/specs/2026-12-17-sidebar-minion-link.md`.)

**The plug before a project's name lists its MCP servers.** It sits right of the «Посіпака»
icon, on every project bound on this machine. Hover it to see the servers the project's sessions
get (the MCP files at the checkout's git root, see [MCP servers](#mcp-servers-ші-команда--mcp-сервери)),
with the agents that see each and any variable set nowhere. It is bright when servers are
connected, yellow when a server lacks a variable or an MCP file does not parse, and grey when
there is none; the grey plug's tooltip says how to add one («ШІ-команда» → «MCP-сервери» →
«Додати сервер»). Servers found only in a bound subfolder are named but not counted, because
no session starts there. Click the plug to open the project's «ШІ-команда» → «MCP-сервери»
(project scope). The list is re-read every minute while the window is visible and at
once after a change in «MCP-сервери». (Specs: `docs/specs/2026-12-02-sidebar-mcp-mark.md`,
`docs/specs/2026-12-18-sidebar-mcp-link.md`.)

**The collapsed sidebar shows workspaces only.** Collapse it with « at the bottom and
the tree shrinks to one mark per workspace; its projects stay hidden until you click that
workspace's mark, which scopes to the workspace and opens its project icons beneath it.
Click the mark again to close it. Every workspace starts closed each time the sidebar is
collapsed, and a project selected from outside the sidebar (a notification, say) opens its
own workspace so the selection stays visible.

**«Агенти» has three tabs: «Агенти», «Завершені», «Задачі».** They sit on top of the list
they filter, not in the sidebar:

- «Агенти» — every agent that exists and is not closed out: working, asking you, finished
  but not merged or retired, stopped, crashed or in conflict. The ones that need you
  (`waiting_input`, `error`, `conflict`, a turn
  [the model's provider ended with an error](#interrupted-turns), or
  [delegated tasks](#delegated-tasks-доручення) that wait for your decision) come first, then the rest;
  both parts in launch order, so agents working at the same time never trade places. A discussion
  or review branch, and the executor of a [delegated task](#delegated-tasks-доручення), stays under its
  parent and lifts it to the top when it is the one asking. Under a workspace scope a project
  with such an agent leads.
- «Завершені» — merged and set-aside agents, the history; no count on the tab.
- «Задачі» — your backlog inbox (below).

A branch is always in its parent's tab, right under its parent, and its card is drawn as the
parent's fork: indented, tied to the parent by a line (lit while the branch is open), with
several branches of one agent sharing one bracket. A branch whose parent is not in the list
(another tab, or filtered out) is a plain card.

An agent that works on a delegated task is drawn the same way, under the session that delegated it,
so with several sessions delegating at once you see whose agent each one is. Its own discussions and
reviews go one level deeper. Unlike a branch it keeps a tab of its own: merged, it moves to
«Завершені» while its author stays in «Агенти». When the author is not in the list (a research,
another project or tab, a search), a row «Доручив …» above its agents names it and opens it. Under a
workspace scope an executor working in another project stays under its author, and its card names
that project.

The count on «Агенти» and «Задачі» is exactly the cards under it. The magnifier at the end of the
row drops a search field under the tabs; it stays open while it holds text, folds when you leave it
empty, and <kbd>Esc</kbd> or the magnifier again clears it. A tab or scope change clears it too.

A card is the name and time, the branch, and one row: the status on a single line (hover it for
the full text when it is cut short), the harness and the «аналіз» / «Посіпака» marks as icons
without their words (hover one for its name), and a coins icon whose tooltip gives the model,
tokens and cost. The card keeps its height while the
agent works. Every agent that is thinking or running a tool has light running around its card's
frame, in step with the others; the open agent's ring is the brightest. An agent queued for a
slot, waiting for you or finished has no ring. In «Задачі» the row shows the description as one
line of plain text, without its markdown.

#### One task form

Every place that files or edits a Kermanych card opens the same form: «Нова задача» on «Агенти»
(and its ▾ «Глибокий аналіз», «Маркетолог», «Розслідування» and «Перенесення фічі»), «Нова задача» and a card on «Дошка», a card in
«Задачі», a text selection in a transcript («Агенти», «Синергія», «Дослідження») and
«Дослідження»'s ⊕, «Задача →» on a document, «Синергія»'s «Задача →», «Створити задачу →» on a
finding or on a test run's problems, and a ЦТ slip's «Створити задачу». Spec:
`docs/specs/2026-12-08-unified-task-form.md`.

- **Left, what to do:** the task text (Хелпери, @Файл, images, dictation), the name (taken from
  the text's first line until you edit it), «Тип задачі», model and effort, and — on a card that
  has one — its QA checklist, whose ticks are saved at once. «Тип задачі» is one select, because a
  card has one mode at most: «Звичайна задача», «Глибокий аналіз», «Розслідування», «Перенесення
  фічі» or «Автовиконання (Посіпака)». It sits under the name, above the model, and stays in view
  when the launch parameters fold: the type decides which agent runs and what the right column
  asks for. «Маркетолог» appears in it only on a marketer's card, which cannot change its type
  there; on a colleague's card «Автовиконання (Посіпака)» is not offered, and the ⓘ says why.
  A click on an attached image opens it full size: ← / → step through the others, pinch or
  ⌘-scroll zooms, Esc or a click beside it closes. The same view opens from a chat composer's
  pending images, the images of a sent message, and the session's task brief on «Агенти».
- **Right, where it lands:** «Репозиторії й виконавець» (the repositories, and under them the
  assignee), «Гілка» with its worktree and base, «Оцінка, год», «Режим», «Приховати з дошки».
  Opened from a selection, a document, a
  prototype, a finding, a test run or a slip, everything from the model to «Приховати» folds into one line,
  «Параметри запуску ▸ fix/… · worktree від main · Керманич», which opens on a click.
- **Explanations sit behind ⓘ.** What a section, a checkbox or «Режим» means is in the ⓘ right of
  its name — hover, focus or click it — not in a caption under it. Only what has to be seen without
  asking stays visible: an invalid estimate, the branch a typed name turns into, «Джерело».
- **Who holds a new card:** you, when the form opened from «Агенти», a selection or a slip; nobody,
  when it opened from «Дошка», a document, a prototype, a finding or a test run. Pick anyone in the
  assignee list either way; on an existing card the pick is saved at once.
- **Buttons:** «Створити» (on a card, «Зберегти») and «Запустити ⌘⏎», which files or saves the card
  and starts its agent here. «Запустити» needs every repository bound on this machine — a single
  unbound one offers «Підключити теку…», the project wizard, with the form waiting under it — and a
  card that is nobody's or yours. A card filed before a failed launch is not filed again: the
  next press saves it and launches. Jira or Plane, and «Синергія»'s «Задача →», have «Створити» only.
- **Two people editing one card.** A save writes only the fields you changed since the form opened
  (an emptied one is a change), so a colleague's edits of other fields stay, without a question. When
  you both changed the same field, nothing is saved yet: «Картку змінили, поки форма була відкрита»
  shows their value and yours of every such field. «Зберегти моє» or «Залишити їхнє» answers for all
  of them, and the rest of your changes is saved either way; «Повернутися до форми» writes nothing.
  The same question comes when both changes cannot hold together (they added a repository, you made
  the card an investigation) and when you allow «Автовиконання» on a card whose content somebody
  changed meanwhile. The write goes only onto the version of the row it was computed from
  (`updated_at`), so a third edit in between is asked about too. «Запустити» asks more: it checks the
  card on the server, and when somebody changed what the agent is to do or where (name, text, model,
  effort, repositories, branch settings), the same question comes first, even if you changed
  nothing. After the answer the launch goes on with the values you kept. Their change of the
  estimate, «Приховати з дошки» or the type does not stop it by itself. Issues of Jira, Linear and
  Plane have editors of their own, without this check. Specs:
  `docs/specs/2026-12-31-concurrent-card-edits.md`,
  `docs/specs/2026-12-31-confirm-launch-on-concurrent-edits.md`.
- **After «Створити»** you stay where you were: «Агенти» switches to «Задачі», «Дошка» shows the
  card, anywhere else a toast offers «Відкрити».
- **«Куди: Дошка / Jira / Plane»** is at the top of the right column of every new task — an
  existing card stays where it is. With Jira or Plane the right column shows that tracker's
  board or project, type and priority, and «Створити» files the issue there instead of a card:
  a plain task as `Task`, a finding or a test run's problem by its kind, with its labels. Jira
  or Plane is offered when the workspace has one connected and your token for it is on this
  machine; the ⓘ says why one is off. Синергія's «Задача →» and a slip that takes its run are
  board-only: what they do after the create needs the card.

**«Задачі» in «Агенти» is your inbox, not a local list.** It shows the cloud cards in
`backlog` assigned to you within the current scope — including the ones a colleague
filed for you. Unclaimed team cards are deliberately absent: they live on «Дошка»
until somebody claims one. The one exception is a pre-cutover local backlog row that
could not be published because its project exists only on this machine; it stays in
the list under the note «Лише на цій машині: проєкт цих задач ще не у хмарі, тому
команда їх не бачить».

**«Приховати з дошки» keeps a card off «Дошка» without hiding it from you.** The
task form's checkbox, off by default, marks the card as yours alone to look at: it
never reaches the kanban columns, and neither does its status while it runs. It is
still an ordinary task in every other respect — it sits in your «Задачі» inbox and
in the «Задачі» tab's count, it launches a session the usual way, it pushes status back,
and every member of the workspace can still read the row. Hiding is a view, never a
permission. Un-hiding is the same checkbox: open the card from «Задачі», clear it,
«Зберегти». That is the only way back, because a hidden card has no card on the
board to click.

**«Глибокий аналіз» starts a task with a conversation instead of code.** «Нова задача» in
«Агенти» is a split button: its main half opens the task form, and ▾ lists
«Нова задача» and «Глибокий аналіз». A deep-analysis task runs the same agent, but its opening
prompt makes it study the code first, then interview you in waves — the independent questions
of one step together in one «Анкета рішень» (below), each with the options it sees and its
recommended answer, the questions that depend on them in the next wave — until every decision is settled, write the
task document (`docs/specs/YYYY-MM-DD-<topic>.md`, or wherever the project's documentation
policy says) and commit it. No code is written until you approve. By default the agent then
proposes the implementation as a [«Доручення»](#delegated-tasks-доручення) with that document
attached: you pick a cheaper model on the card, and «Запустити» is the approval. It offers to
implement the task itself, and waits for your go-ahead, when the change is small, when the result
is judged by eye, or when you ask for it; a native session always does, since it cannot delegate. The
choice is «Глибокий аналіз» in the task form's «Тип задачі», and it is stored on the card
(`tasks.deep_analysis`), so it survives «Створити»: launching the card later from «Задачі»,
from «Дошка» or by a teammate still starts with the interview. Such cards and agents carry
an «аналіз» mark (a magnifier) on «Агенти», on «Дошка» and in the agent's header. «Лог» shows
your task text as you wrote it; the method behind the prompt is the default skill
`deep-analysis`, which a project, workspace or repository can override by name («ШІ-команда →
Навички»). The card's form on «Дошка» shows the mode too — it is the same form. Migration
`20261008100000_task_deep_analysis.sql` adds the column; every task read
selects it, so apply it before shipping a client that knows it
([Applying a migration](#applying-a-migration-to-the-teams-project)). Spec:
`docs/specs/2026-10-08-deep-analysis-task.md`.

**«Анкета рішень»: an agent's questions in one form.** An agent of a «Керманич» session asks you
to decide through its `ask_decisions` tool: 1–6 independent questions at once, each with a
header, 2–4 options with a description, and its recommendation. The form opens at the end of
«Лог», where the «Потрібне рішення» block appears, and «Лог» shows it from its first line. It is
a list of the decisions — a row per question: its header and the chosen option, which is the
agent's recommendation («рек.») until you change it — and one open question: its text (Markdown,
like the agent's messages), the options with «рекомендовано» on the agent's pick, «Свій варіант»
and «+ коментар». The question stands beside the list when the form is at least 840 px wide and
under it otherwise; a form of one question has no list. The question's space is as tall as the
form's longest question, so opening another one does not move the list, the buttons or «Лог»;
the question's pane scrolls instead — the next question comes in from below, an earlier one from
above (a cross-fade with reduced motion). The options are a plain list like the decisions: the
chosen one sits on the same tint as the open row, its number the only accent mark.
«Надіслати» sends the form as it stands, so on an untouched form it accepts every recommendation,
and «Далі» opens the next question; both stay at the bottom of «Лог» while the form is in view.
Once the focus is in the form (click an option, or «Відповісти» in the status line)
<kbd>1</kbd>–<kbd>4</kbd> pick an option, the next digit picks «Свій варіант», <kbd>Enter</kbd>
opens the next question and <kbd>⌘Enter</kbd> sends.
«+ коментар» adds a comment to the chosen option; «Свій варіант» answers with your text alone.
The session waits as «потребує уваги» on «Агенти», on «Пульт» and in the voice conversation
meanwhile. A message you write instead — in the composer, from the phone or by voice — closes
the form and reaches the agent in its place, so you can ask what a question means or say that no
option fits. The agent replies to it in text and ends its turn: it opens a form again only after
your next message leaves a decision open, or at once when you ask it for new options. The form
leads there itself: «Жоден не підходить» beside «Надіслати» puts the caret in the composer, whose
placeholder asks what is wrong with the options while the form waits; once
the composer holds text, the form fades back (it reads in full again once the focus is in it)
and its bar says «Ваше повідомлення замінить анкету — агент отримає його замість
відповідей». «Пульт» does the same with its form and composer. There is no «Скасувати», ■ stops
the agent as usual. The form as you left it — the picks and the text typed in it — is kept by the
api a moment after each change, so a reloaded window and «Пульт» open it where it was. A form
still open when Kermanych quits, updates or crashes is shown again after the start, the same and
with your draft, in the session, on «Пульт» and in the voice conversation, with a notice in «Лог»
that the restart caught it; that session's turn is not continued by itself
([Restart](#restart-продовжити-після-перезапуску)), and «Надіслати» or a message written instead
reaches the agent as a new message that says the restart cut its form. ■ withdraws such a form.
A child that stops while the app runs (a crash of that child, `/minion`) takes its pending form
with it and the agent asks again. «Посіпака», a scheduled run in flight, discussion
branches and native sessions do not get the tool (native sessions ask through their harness's
own form in the terminal). The default `deep-analysis` skill, the «Глибокий аналіз» prompt and
the `/ask` helper tell agents to put independent questions into one form and to go back to one
question at a time when you ask for it; the tool's own description tells them how the form shows
what they write (no numbers in the labels: the form numbers the options; Markdown in the
question and the descriptions), to write findings and answers as text before a form rather than
inside its questions, to answer a question or a request for an explanation in text, never with a
form, and to ask in plain text once you ask for plain answers. Specs:
`docs/specs/2026-12-02-decision-questionnaire.md`,
`docs/specs/2026-12-05-decision-form-layout.md` (the form's layout),
`docs/specs/2026-12-15-decision-form-free-reply-hint.md` (the way out by a message),
`docs/specs/2026-12-15-decision-form-reply-in-text.md` (a reply in text, not the next form),
`docs/specs/2026-12-16-persist-decision-questionnaire.md` (a form kept through a restart).

**Switching «Анкета рішень» off.** «Налаштування → ШІ-провайдер → «Анкета рішень»» (on by default,
this machine only) brings back the way agents asked before the form: with it off, no session gets
`ask_decisions`, an operator's «Керманич» session is told to ask one question per message and
end its turn — over the `deep-analysis` skill (your library copy included) and the `/ask` helper —
and the «Глибокий аналіз» prompt asks one question per message in native sessions too. It applies
when a session next starts or resumes; a form already open stays until you answer it. Spec:
`docs/specs/2026-12-02-decision-questionnaire-switch.md`.

**«Крок для людини»: a command the agent cannot run, run by you in Kermanych.** When a «Керманич»
agent needs a command it cannot or must not run itself — a password at a prompt, `sudo`, an SSO
sign-in (`aws sso login`), `psql` or `aws ssm start-session`, `terraform apply` or `supabase db
push` to a shared project — it hands it over with its `hand_to_operator` tool instead of asking you
to run it elsewhere and paste the output back. A card opens at the end of «Лог», where «Анкета
рішень» does: why to run it, where (the session's worktree or the project's main checkout, with the
path — the checkout is where git-ignored state such as `supabase/.temp` or `.terraform/` lives), the
command in an editable field, and what output means it worked. «Запустити в терміналі»
(<kbd>⌘Enter</kbd> in the field) runs the command as you left it in a terminal inside the card:
your login shell (`$SHELL -l -i -c`, so your profile's `PATH` applies; dash runs without `-i`), in its own pty, with pagers
off (`PAGER=cat`, `AWS_PAGER=`) so `aws …` does not stop on `:`. You type a password or finish the
sign-in right there; «Розгорнути» gives the terminal most of the window for a long interactive
session, and <kbd>Ctrl</kbd>+<kbd>C</kbd> stops the command. Once the command ends, the agent gets
the command as run (and that you edited it, if you did), its exit code (130 after
<kbd>Ctrl</kbd>+<kbd>C</kbd>) and the last 200 lines of its output, at most 16 KB, by itself and
goes on. A message you write before running it closes the card and reaches the agent instead;
one written while the command runs reaches the agent after the result. A card whose command you
have not run yet survives a restart of Kermanych like «Анкета рішень» does: it is shown again,
and its result (or your message instead) reaches the agent as a new message. ■, a stopped child
(a crash of that child) or an aborted turn hang the command up, and a restart hangs up a command
that runs — that turn is then continued like any turn the restart cut. The tool goes to the
sessions that get «Анкета рішень», whether that switch is on or off; «Посіпака», scheduled runs in
flight, discussion branches and native sessions do not get it. «Пульт» shows the session as
«потребує уваги» but no card: the command runs only on the computer. Spec:
`docs/specs/2026-12-07-human-step.md`.

**«Маркетолог» analyses how people use the product, or sets its tracking up.** It is the third
item of the «Нова задача» ▾ menu (the task form itself has no checkbox for it), and it is stored on the card
(`tasks.marketer`), so any launch of the card runs it. Kermanych collects no user data itself: the
agent reads the project's own PostHog or Google Analytics through the analytics MCP servers in the
repository's `.mcp.json` («ШІ-команда → MCP-сервери» → «Додати сервер» → «Аналітика»). Its opening
turn is the «Маркетолог» agent's instruction (editable in «ШІ-команда → Агенти» like every agent),
told what the project ships and which analytics servers its MCP files define, followed by the
default skills `product-analytics` and `analytics-setup`. With a tracking plan
(`docs/analytics/tracking-plan.md`) and data, it analyses — aggregates only, no personal data —
answers with a report and files each proposal as a «Знахідка»; without them it drafts the plan
from the code, asks you about goals, audience and the tool, installs the SDK and opens a pull
request. It does not combine with «Глибокий аналіз» or «Автовиконання (Посіпака)» (it may ask you
something), so «Посіпака» never takes such a card. ЦУК files and starts one too («налаштуй
аналітику в …»), and a regular report is a «Розклад» agent task with the skill
`product-analytics`. Marketer cards and agents carry a chart mark where deep analysis has its
magnifier. The agent's page at project scope lists the project's analytics servers with
«Перевірити». Migration `20261203090000_task_marketer.sql` adds the column and the mode to
`tasks_guard()`'s list; every task read selects it, so apply it before shipping a client that
knows it. Spec: `docs/specs/2026-12-02-marketer-agent.md`.

**«Розслідування» finds out what happened to a record or an incident on a running environment.**
It is the fourth item of the «Нова задача» ▾ menu and a type in the task form's «Тип задачі», and
it is stored on the card as `tasks.kind = 'investigation'` (no migration), so any launch of the
card runs it. The session reads the project's checkout as it is: no worktree, no branch, the tools
`read`, `grep`, `glob` and `web_search` plus the repository's MCP servers, and the code of the
workspace's other bound projects; it runs in «Керманич» only. In this mode the form drops «Гілка»,
the worktree and «Режим», keeps one repository, and shows «Доступ до даних»: the repository's MCP
servers (the git root's and the base branch's), each ticked and checked on this machine with
«Перевірити»'s check — ✓, or ✗ with the reason (an unset variable, an OAuth sign-in, a rejected
token and the variable that holds it, the error); a stdio server whose keys the check could not
prove says «ключі не перевірено» next to its ✓.
«Запустити» waits until every ticked server works; a server this question does not need can be
unticked, and a repository without MCP servers cannot host an investigation. Under the list a
warning says when the checkout is behind or ahead of `origin/<base>`; the agent is told the same.
The launch request carries the ticked names, and the api checks them again (an answer of the last
five minutes for the same definition and variables is reused) before it claims the card. The
opening is the «Розслідувач» agent's instruction (editable in «ШІ-команда → Агенти») with the
checked servers and their tools, followed by the default skill `investigation`: hypotheses, then
evidence, reads only, and a conclusion of fixed sections — the checkout and sources, «Хронологія
запису», «Причина» with `path:line`, «Докази», «Вердикт» (баг, очікувана поведінка or проблема
даних). The session header has «Виправити» (the same session and card go on as an ordinary task on
a `fix/…` branch in a worktree, with the full toolset and the `promote` instruction; the card loses
its mode), «Знахідка» (the agent files the conclusion with `report_finding`) and ✓, which ends the
investigation without commits, documentation or a pull request. «Зміни», «Документація» and «QA»
are not shown. It does not combine with the other modes, «Посіпака» never takes such a card, and
ЦУК does not file one. Kermanych cannot stop an MCP tool from writing: «reads only» rests on the
instruction, the skill and the credentials a project gives its servers. Investigation cards and
agents carry a scan mark. Routes: `POST /sessions/from-task` takes `servers`,
`GET /projects/:id/checkout`, `POST /sessions/:id/investigation/fix`,
`POST /sessions/:id/investigation/finding`. Spec: `docs/specs/2026-12-14-investigation-card.md`.

**«Перенесення фічі» writes an anonymised guide for building a feature in another client's project.**
It is the fifth item of the «Нова задача» ▾ menu and a type in the task form's «Тип задачі», and it
is stored on the card as `tasks.kind = 'feature-port'` (no migration). The card lives in the project
that already has the feature; its text says which feature to carry over. The session reads like
«Розслідування»: the project's checkout as it is, no worktree, no branch, the tools `read`, `grep`,
`glob` and `web_search`, and the code of the workspace's other bound projects, so a feature split
across a back end and a front end is read whole; it runs in «Керманич» only. The form drops «Гілка»,
the worktree and «Режим», keeps one repository and warns when the checkout is behind or ahead of
`origin/<base>`. The opening is the «Перенесення фічі» agent's instruction (editable in «ШІ-команда
→ Агенти») followed by the default skill `feature-port-guide`: study the feature, write the guide in
fixed sections (how to use it, what we build, what to find out in the target, decisions to agree,
architecture and contract, phases with their checks, pitfalls, «Що зробити людині», how to verify),
with no name of the client, product, workspace, project, repository, domain or person — every file,
route or table name is an example. The agent hands each version over with its `submit_port_guide`
tool, and «Лог» shows it as the agent's answer with a section under it; an earlier version is marked
«застаріла». Kermanych checks each version twice:

- **Words.** The names that identify the source workspace — its name and its projects', each bound
  repository's `origin` owner and name and folder, the `name` of its root manifests, the host names in
  its `.env*` files and `package.json`'s `homepage` / `repository` (public hosts left out), and its
  members' names — searched ignoring case and separators (`Platinum-Commerce` = `platinum commerce`),
  whole words only, a place counted once for the longest word covering it; names of three characters
  or fewer and generic ones (`BE`, `FE`, `admin`, `web`) are skipped. The section lists each hit with
  how often and under which heading.
- **A model review.** The provider's fast model (`pi/smol`, no tools) reads the guide with those names
  and lists any other fragment that identifies the source, each a verbatim quote with a reason;
  quotes not in the text are dropped. A failed review says so with «Ще раз» and blocks nothing.

The section has «Попросити прибрати» (the agent gets the hits and notes and is asked for a whole new
version), «Копіювати» and «Створити задачу →». The last one asks «Створити попри N збігів?» while
anything is open, then opens the ordinary task form with no repository and no workspace picked, so
any project of any of your workspaces can be chosen (several repositories of one workspace too); the
title is the guide's first heading, the description a paragraph for the receiving agent (the
architecture and pitfalls are proven, the names are examples, study this project and agree the
decisions before code) followed by the guide, «Глибокий аналіз» is ticked, and the card carries no
«Джерело» and no line about where it came from. It can be pressed again for another target.
Remarks go into the chat as usual. The versions are kept on this machine only (SQLite `port_guides`),
nothing is committed to the source repository, and ✓ ends the session without commits,
documentation or a pull request; «Зміни», «Документація» and «QA» are not shown. It does not combine
with the other modes, «Посіпака» never takes such a card, and ЦУК does not file one. No check proves
anonymity: the operator's reading stays the last gate. Feature-port cards and agents carry their own
mark. Routes: `GET /sessions/:id/port-guides`, `POST /sessions/:id/port-guides/:version/review`,
`POST /sessions/:id/port-guides/:version/ask-fix`. Spec: `docs/specs/2026-12-15-feature-port-guide.md`.

**«Автовиконання (Посіпака)» lets «Посіпака» take a card by itself.** It is a type in the task
form's «Тип задачі», and it is stored on the
card (`tasks.auto_run`). Only the card's author can switch it on; anyone can switch it off; and
when anyone but the author changes what the card asks for (title, description, project, base
branch, branch name, model, effort, prefix, worktree, images, «Глибокий аналіз», «Маркетолог»,
the card's kind, linked repositories), the database switches it off. It does not combine with
«Глибокий аналіз» or «Маркетолог», which need a person to interview, nor with «Розслідування»,
which starts behind its access check in the form, nor with «Перенесення фічі», whose guide the
operator reads before it goes anywhere.
Such cards carry the «Посіпака» mark on «Дошка» and in «Задачі». What the minion does with them
is described under [Cloud tasks and local sessions](#cloud-tasks-and-local-sessions) →
«Посіпака».

### Jira

A workspace can mirror **up to ten Jira Cloud boards** onto «Дошка». The owner connects
each one in **Менеджмент → Integrations** (site → personal API token → board picker), and
may add more from the same card («Додати дошку») until the tenth; re-connecting a board
already present just refreshes it. After the first board the board page grows a «Задачі |
Jira» switcher, and the «Jira» view reproduces one board's own columns, tickets, labels,
comments, worklogs and attachment lists. With several boards connected, a board picker in
the «Jira» toolbar chooses which one you are looking at; the choice is remembered per
workspace. Each board works exactly as the single board does — its own sync, actions and
launches are independent, and its mirror is removed on its own «Відключити».

- **Tokens are personal and local.** Every member who wants to *act* (drag a ticket
  between columns, comment, log work, create/edit/delete tickets, upload files) adds their own
  Atlassian API token on the Integrations tab; it is stored in this machine's
  registry SQLite and never reaches the cloud. Actions land in Jira under that
  member's own account. A member without a token gets a read-only mirror.
- **Jira is the source of truth.** The mirror lives in Supabase behind workspace
  membership; whoever has the Jira view open polls Jira every ~30 s (a shared lease
  keeps N open boards to one poller), and your own actions are written to Jira
  immediately and reflected back at once.
  «Синхронізувати» in the Jira view's toolbar forces that poll now: it skips the
  shared lease and runs a full sweep, so tickets closed or moved in Jira — and any
  change to the board's columns — land immediately instead of at the next tick.
- **Text arrives in Jira formatted, not as markup.** Every body Kermanych writes to
  Jira — a description (from the ticket editor or the Менеджмент chat), a comment, a
  worklog note — is Markdown converted to Jira's own document format: `##` becomes a
  heading, `- [ ]`/`- [x]` become Jira action items (checkboxes), and lists, tables,
  code, quotes, bold/italic/strike and links become their Jira equivalents. The
  editor opens an existing ticket with its description read back as the same
  Markdown, and leaves the description untouched when you only change other fields —
  images, mentions and panels, which Markdown cannot carry, survive such an edit.
- **Work is logged where it is done.** The ticket dialog's «Ворклоги» tab reproduces
  Jira's own «Log work»: time spent in Jira's spelling («3h 20m»), when it started,
  an optional description, and what the entry does to the remaining estimate
  (subtract automatically, leave alone, set to, reduce by). The worklog is written to
  Jira under the acting member's own account — so it carries their name there — and
  the ticket's «Витрачено»/«Залишилось» move with it. An existing entry can be
  corrected or removed from the same list, with the estimate question Jira asks in
  each case; the «Редагувати»/«Видалити» controls appear only on the entries Jira
  says this member may touch (its own edit-own vs edit-all worklog permissions).
- **Tickets launch like tasks.** «Запустити» on a ticket asks which Kermanych
  project (repo) to run in — pre-selected from the sidebar — and which Jira status
  to move the ticket to (skipped when it is already in an In-Progress-category
  status). The session runs through the ordinary pipeline on a hidden shadow task;
  the ticket card wears the agent's live status chip. When the session is merged,
  Kermanych asks where the ticket should go next and applies that transition in
  Jira.

### Linear

A workspace can mirror **one Linear team** onto «Дошка». The owner connects it in
**Менеджмент → Integrations** in two steps: a personal API key (linear.app → Settings → API),
checked against Linear before it is accepted, then the team picker. Changing the team
(«Змінити команду») re-points the same connection; «Відключити Linear» removes the mirror. The
board page grows a «Linear» view next to «Задачі» (and Jira / Plane when they are connected).

- **Keys are personal and local.** Each member who wants to *act* adds their own Linear API
  key in the Linear card's settings on the Integrations tab. Acting means moving, commenting,
  creating/editing/deleting tickets and subtasks. The key is stored in this machine's registry
  SQLite (`linear_tokens`, keyed by the Linear organization and the member) and never reaches
  the cloud. Actions land in Linear under that member's own account. A member without a key
  gets a read-only mirror.
- **The columns are the team's workflow states.** Each state is one column, in Linear's order.
  Dragging a card to a column moves the ticket to that state; the card moves only once Linear
  accepts the change.
- **Linear is the source of truth.** The mirror lives in Supabase behind workspace membership.
  Whoever has the Linear view open polls Linear every ~30 s (a shared lease keeps N open boards
  to one poller), and a poll reads only the tickets changed since the last one, with their
  comments and attachments. The team's states, and tickets deleted in Linear, are reconciled by
  a full sweep every 10 minutes and on «Синхронізувати», which also skips the lease. Your own
  actions are written to Linear at once and reflected back immediately.
- **Text is Markdown both ways.** Linear stores descriptions and comments as Markdown, so they
  go through unchanged.
- **Fields:** the five Linear priorities (none, urgent, high, medium, low), the estimate in
  points, labels chosen by name (names the team does not define are dropped), the assignee,
  the due date and the parent. The start date is read-only: Linear sets it when work starts.
- **No worklogs, no uploads.** Linear has no time tracking, so the ticket dialog has no
  «Ворклоги» tab. Attachments are Linear's links, listed read-only.
- **Tickets launch like tasks.** «Запустити» asks for the Kermanych project (repo) and the
  Linear state to move the ticket to (skipped when it is already in a started state), and runs
  it on a hidden shadow task (`tasks.linear_key`); the card wears the agent's live status chip.
  If Linear refuses the state change, the session still runs and the refusal is shown beside
  it. After the merge, Kermanych asks the developer who ran it which state the ticket goes to
  next.

### Plane

A workspace can mirror **up to ten Plane projects** onto «Дошка», from Plane Cloud or a
self-hosted Plane. The owner connects each one in **Менеджмент → Integrations**: the Plane
address and workspace slug (pasting a workspace URL such as
`https://app.plane.so/my-team/projects/` fills both), then a personal API token (Plane →
Profile settings → Personal Access Tokens), then the project picker. More projects are added
from the same card until the tenth. The board page grows a «Plane» view next to «Задачі»
(and Jira / Linear when they are connected), with a project picker when several are connected.
Jira, Linear and Plane are independent and may all be connected at once.

- **The columns are the project's states.** Each state is one column, ordered by Plane's state
  groups (Backlog → Unstarted → Started → Completed → Cancelled). Dragging a card to a column
  moves the work item to that state. Plane has no workflow, so any state is allowed.
- **Tokens are personal and local.** Each member who wants to *act* adds their own Plane API
  token on the Integrations tab. Acting means moving, commenting, logging work,
  creating/editing/deleting work items, or uploading files. The token is stored in this
  machine's registry SQLite (`plane_tokens`, keyed by Plane address and workspace slug) and is
  checked against Plane before it is saved. Actions land in Plane under that member's own
  account. A member without a token gets a read-only mirror.
- **Plane is the source of truth, polled within its rate limit.** Plane allows 60 API requests
  a minute per token, so the mirror is kept differently from Jira's:
  - Whoever has the Plane view open polls every ~30 s, sharing one lease per project.
  - A poll reads only the work items changed since the last one.
  - Comments, attachments and worklogs are refreshed for at most five work items per poll, and
    at once for the ticket you open.
  - The project's states, and work items deleted or archived in Plane, are reconciled by a full
    sweep every 10 minutes and on «Синхронізувати».
  - If Plane answers «too many requests», the poll stops quietly, and the rest arrives with the
    next one.
- **Text is Markdown in, Plane formatting out.** Descriptions and comments written in Kermanych
  are converted to Plane's editor HTML. `- [ ]` / `- [x]` become Plane checklists. The editor
  opens an existing work item with its description read back as Markdown.
- **One assignee, Kermanych-side.** The card shows a work item's first assignee. Choosing an
  assignee in Kermanych replaces Plane's assignee list with that one person.
- **Fields:**
  - the five Plane priorities (urgent, high, medium, low, none);
  - labels, chosen by name;
  - the project's estimate points, when the project has estimates;
  - start and due dates;
  - the parent;
  - the work-item type, on editions that have types.
- **Work is logged where it is done, when the project tracks time.** Time tracking is a Plane
  Pro feature that a project turns on. With it on, the ticket dialog's «Ворклоги» tab logs a
  duration in the same spelling as Jira («3h 20m», «45m», «1.5h») with an optional note.
  - Plane has no work date and no remaining estimate, so neither is asked.
  - You may edit or delete your own entries, and a project admin may edit or delete anyone's.
  - Without time tracking, the tab is not shown.
- **Attachments** upload through Kermanych (Plane's default limit is 5 MB) and download through
  the local api, so your token never reaches the storage host.
- **Tickets launch like tasks.** «Запустити» asks for the Kermanych project and the Plane state
  to move the work item to, and runs it on a hidden shadow task (`tasks.plane_key`). After the
  merge, Kermanych asks which state the work item goes to next.
- **Beyond the board.**
  - The Менеджмент assistant reads and changes Plane with its own `plane_*` tools.
  - A finding can be filed as a Plane work item.
  - Team Capacity and the Home capacity and tasks tiles can read a Plane project, as described
    in their sections.

### Slack

A workspace can bind **one Slack channel** to a Slack app that answers questions about
the workspace's project documentation. The owner connects it in **Менеджмент →
Integrations** (create the Slack app → paste its two tokens → pick the channel); after
that, a message in the channel that @-mentions Kermanych is a question, and Kermanych
replies in a thread under it.

Setting up the Slack app, once per workspace:

1. On the Slack tile press «Connect», then «Copy manifest», and create an app **from a
   manifest** at <https://api.slack.com/apps?new_app=1> in your Slack workspace. The
   manifest enables Socket Mode, the bot scopes `channels:history`, `groups:history`,
   `channels:read`, `groups:read`, `chat:write`, and the `message.channels` /
   `message.groups` events. It also carries what release notes need (below): the user
   scopes `chat:write`, `channels:read`, `groups:read`, the redirect
   `http://localhost:53170/callback` and PKCE.
2. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-…`) from
   *OAuth & Permissions*.
3. In *Basic Information → App-Level Tokens* generate a token with the
   `connections:write` scope (`xapp-…`).
4. Invite the bot into the channel (`/invite @Kermanych`), paste both tokens on the tile,
   and pick the channel. Only channels the bot is a member of are offered.

- **Questions are answered from the documentation, nothing else.** The question is
  searched across every project of the workspace that has a documentation index (the
  same search as Project Documentation), and the reply is written only from what that
  search returns, citing the files it used. When the documentation does not describe
  what was asked, the reply says «We do not have such feature built yet.» A workspace
  with no indexed project gets a reply saying so instead of a guess.
- **Answers are in plain words.** The reply is written for someone who is not technical:
  it says what a feature does and how to use it — the screens, buttons and steps — not how
  it is built, and leaves out code, file names, endpoints and settings keys unless the
  question asks for them. The documentation questions in **Менеджмент → Project
  Documentation** are answered the same way.
- **Long answers arrive in parts.** Slack refuses to edit a message to more than 4,000
  characters, so an answer longer than about 3,500 continues as further replies in the same
  thread, in order. Parts break between paragraphs where possible, and a code block cut in
  two is closed and reopened so both halves still render as code. There is no upper limit
  on the answer's length.
- **Kermanych answers only when tagged.** A message — top-level or in a thread — is
  answered only when it @-mentions Kermanych. A message that tags another app (Jira,
  another bot), an agent or a person, or tags nobody, is left alone, as are messages in
  any other channel the bot was invited to. A message that tags Kermanych together with
  someone else is answered. Inside a thread, Kermanych reads the whole thread — the
  question, its earlier answers and the discussion — as the context for the new answer.
- **It answers while someone is online.** Slack delivers events over Socket Mode to
  the Kermanych app itself, because the local API is not reachable from the internet.
  The bot therefore answers only while a member whose machine holds the tokens has
  Kermanych open and signed in; the settings card shows whether this machine is
  connected to Slack. Any member can paste the same two tokens there to host the bot
  too — Slack hands each message to one connection, so nobody is answered twice. The
  documentation search runs under that member's own login, and the answer is generated
  through omp on their plan.
- **Tokens are local.** Both tokens are stored in this machine's registry SQLite and
  never reach the cloud; the cloud row (`workspace_slack_integrations`, created by the
  additive `20261005090000_slack_integration.sql` — push it before shipping this UI)
  holds only the Slack workspace and channel ids, readable by members and written by the
  owner. «Disconnect» removes the row and this machine's tokens.
- **One Slack app per Kermanych workspace.** Two workspaces sharing one app would split
  its messages between machines that cannot see each other's workspace.

#### Sending release notes to Slack

A release note opened on the **Release Notes** screen has a **«Send to Slack»** button. It
posts the note to the workspace's release-notes channel **under the Slack name of the
member who pressed it** — a real message from that person, not from the bot. This works
without the Q&A bot above; it only needs the same Slack app.

- **The channel is set by the owner**, in the **Slack** button of the Release Notes toolbar:
  paste the Slack app's **Client ID** (*Basic Information → App Credentials*), connect your
  own Slack account, and pick the channel. Only channels you are a member of are listed. The
  setting lives in the cloud row `workspace_release_notes_slack` (created by the additive
  `20261009090000_release_notes_slack.sql` — push it before shipping this UI): the Client
  ID, the Slack workspace and the channel, readable by members and written by the owner.
- **An app created before this feature needs the new manifest.** Copy it (Integrations →
  Slack, or the Release Notes Slack settings) and paste it into the app's *App Manifest*
  page. Enabling PKCE marks the app as a public client, which Slack does not let you undo.
- **Each member connects their own Slack account once**, on the first «Send to Slack» or in
  the same settings. Kermanych opens Slack's consent page in your browser (OAuth with PKCE,
  user scopes only, no client secret anywhere); the redirect comes back to the desktop app's
  loopback listener on port 53170. Desktop app only — the browser build cannot connect.
- **Your Slack token is local.** The user token (`xoxp-…`) is stored in this machine's
  registry SQLite (`slack_user_tokens`), never in the cloud. «Disconnect» forgets it. A Slack
  app with token rotation on (it cannot be switched off once on) hands out a rotating token
  (`xoxe.xoxp-…`) that lives 12 hours; its refresh token is stored beside it and the api renews
  it before it expires, so the connection lasts as long as it is used at least once in 30 days.
  A token Slack stops accepting — revoked, or no longer renewable — is forgotten on the next
  send or channel list, and Kermanych asks you to connect again.
- **You must be in the channel.** Slack posts a member's message only where they are a
  member; otherwise the send says to join the channel first.
- **Formatting.** Headings become bold lines, `**bold**` and links are converted to Slack's
  markup. A note longer than about 3,500 characters is one channel message continued as
  replies in its thread, in order.

### Why the backend is in the repository

The project URL and the publishable key are **public application configuration**,
not credentials, so they are committed:

| value | classification | where it lives |
|---|---|---|
| project URL | public | `DEFAULT_CLOUD` in `packages/cloud/src/client.ts` |
| `Publishable key` (`sb_publishable_…`, formerly `anon`) | public — shipped inside the browser bundle by design | same |
| `GITHUB_CLIENT_ID` | public | Supabase dashboard (hosted), `.env` (local stack only) |
| `GITHUB_SECRET` | **secret** | Supabase dashboard (hosted), your own `.env` (local stack only) |
| `GITLAB_CLIENT_ID` / `BITBUCKET_CLIENT_ID` | public | same as GitHub's, only when that provider is switched on |
| `GITLAB_SECRET` / `BITBUCKET_SECRET` | **secret** | same as GitHub's, only when that provider is switched on |
| `Secret key` (`sb_secret_…`, formerly `service_role`) | **secret** — never used by Kermanych | the dashboard, and nowhere else |
| Git account client ids (`GIT_APPS`: GitHub App, gitlab.com application, Bitbucket OAuth client) | public | `packages/cloud/src/git-apps.ts` |
| `BITBUCKET_GIT_SECRET` (with `BITBUCKET_GIT_CLIENT_ID`) | **secret** | the `git-oauth` Edge Function's secrets (hosted), `supabase/functions/.env` (local) |
| `SUPABASE_MCP_TOKEN` (`sbp_…`, personal access token) | **secret** — read by the agents' Supabase MCP server only, never by Kermanych | your own `.env` at the repository root (see [Agents reading the team's project](#agents-reading-the-teams-project)) |

What protects the project is not the obscurity of those two values but **RLS**,
verified against the live project: an anonymous read of any table is refused with
`42501 permission denied`, and the policies isolate each user to the workspaces
they are a member of — and so to the projects and tasks inside them. Sign-in is
open, so RLS is the sole authorization surface — every request runs under the
user's own JWT. **No secret
key ever belongs on a machine running Kermanych**, and nothing in this repo reads
one.

### Applying a migration to the team's project

`supabase/migrations/**` is the schema of record, and the hosted project is NOT
updated by merging a branch. A migration that is committed but never pushed
leaves the shipped UI calling something that does not exist: PostgREST answers
`PGRST202 Could not find the function … in the schema cache`, which is exactly
how an unpushed `invite_project_member` (20260823130000, since retired in favour
of `invite_workspace_member`) surfaced in the members panel — «Запросити» failed
for every address. Push from a clone linked to the project, with the CLI logged
in (`supabase login`):

```bash
supabase link --project-ref uqqdudlfizfwqfegfrlh   # once per clone
supabase migration list --linked                   # local vs remote history
supabase db push --linked --dry-run                # what would be applied
supabase db push --linked
```

`db push` applies only the versions missing from the remote history table, so
re-running it is a no-op. `db reset` is for the LOCAL stack only and never
touches the hosted database.

A migration that only *adds* is safe to push whenever. One that drops a column the
shipped client still selects needs a window and an announcement:
`20260827100000_workspaces.sql` is one of those, and
[`docs/cutover-workspaces.md`](./docs/cutover-workspaces.md) is its runbook.

Installed desktop apps update on their own schedule (see [Updates and «What's
new»](#updates-and-whats-new)), so some users run older versions for days. **A migration that
breaks older clients** — it renames or drops a table or column they read, or tightens a policy
they rely on — **must raise the minimum app version in the same file**, to the first release
that works with the new schema:

```sql
update public.app_release_policy set min_app_version = '1.4.0', updated_at = now();
```

Older apps then show «Потрібне оновлення» instead of failing screen by screen. Push such a
migration only after that release is published. The table itself comes from
`20261112090000_app_release_policy.sql` (one row, readable without signing in, written only
by migrations); push it before the first release.

`20261019090000_drop_routines.sql` removes the retired Routines feature: it drops
`workspace_routines`, `workspace_routine_runs` and `workspace_routine_cloud` with every row,
unschedules the `routines-cloud-tick` job and deletes the `routines_project_url` /
`routines_runner_secret` Vault secrets. Only a build that still has the Routines screen reads
those tables, and that screen is all it loses. If the `routines-runner` Edge Function was ever
deployed, delete it too: `supabase functions delete routines-runner --project-ref uqqdudlfizfwqfegfrlh`.

`20261019100000_drop_slack_cloud_answers.sql` removes the retired Slack cloud answers: it drops
`workspace_slack_cloud` and `slack_cloud_events` with every row — the stored Slack bot tokens,
signing secrets and AI keys — and the seven `*slack_cloud*` functions. Only a build that still
has the «Cloud answers» section on the Slack card calls them. Delete the Edge Function too:
`supabase functions delete slack-events --project-ref uqqdudlfizfwqfegfrlh`. A workspace that had
switched its Slack app to the cloud manifest must paste the desktop manifest back («Copy
manifest» on the Slack tile), or Slack keeps sending events to the deleted URL and no machine
gets the questions.

`20261023090000_task_auto_run.sql` adds `tasks.auto_run` and `tasks.finding_kind` and teaches
`tasks_guard()` the authorship rules «Посіпака» relies on: `created_by` and `finding_kind` keep
their inserted values, only the author switches `auto_run` on, and anyone else's edit of a card's
content switches it off. It only adds, but every task read selects the two columns, so push it
before shipping a client that knows them.

`20261104110000_task_branch_slug.sql` adds `tasks.branch_slug`, the card's own branch name from
the task form's «Гілка» field (NULL: the launch names the branch from the task), and adds it to
the content `tasks_guard()` watches for auto-run. It only adds, but every task read selects the
column, so push it before shipping a client that knows it.

`20261109090000_task_estimate.sql` adds `tasks.estimate_minutes`, the card's «Оцінка, год» in
minutes (NULL: not estimated; a check keeps it above zero). `tasks_guard()` is unchanged: an
estimate is not what the card asks for, so setting it never switches auto-run off. It only adds,
but every task read selects the column, so push it before shipping a client that knows it.

`20261223090000_task_assets.sql` adds `task_assets`, the documents each card names in its
description or was filed from (`docs/specs/2026-12-23-task-assets.md`). A trigger on `tasks` keeps
the rows, clients only read them, and the migration fills the table for existing cards. It only
adds, but «Документ» in the task form and a session's «Документація» read it to mark a document as
already taken, so push it before shipping a client that knows it: until then no document is marked.

`20261231105000_task_archive.sql` adds the [archive of deleted tasks](#deleted-tasks-архів): the table
`task_archive`, a trigger on `tasks` that fills it, and the function `restore_archived_task`. It only
adds, and deletes made by older clients are archived too. Push it before shipping a client that has
«Архів»: until then the tab shows an error, and a deleted card is lost as before.

`20261113090000_app_feedback.sql` adds the «Надіслати відгук» table `app_feedback` (insert-only
for the author, `select` for `service_role` only), its rate-limit trigger and the private bucket
`feedback-images` with own-folder policies (see [Feedback](#feedback-надіслати-відгук)). It only
adds, and no older client reads it, but push it before shipping a client that has the form:
until then «Надіслати» fails with the database's «table not found».

`20261220090000_app_feedback_telegram.sql` posts every new `app_feedback` row to the
maintainers' Telegram chat: the trigger `app_feedback_notify_telegram` and the message builder
`app_feedback_telegram_text` (see [Feedback](#feedback-надіслати-відгук)). It only adds, and no
client changes, so push it whenever. It sends nothing until the two Vault secrets are set.

`20261231090000_app_feedback_diagnostics.sql` adds `app_feedback.diagnostics`, the log lines a user
chose to attach (at most 32 KB), and the line «Діагностика: є» in the Telegram message. It only adds,
but push it before releasing a client that has «Додати діагностику»: until then a report with the box
ticked fails, and one without it is sent as before.

`20261118090000_nail_game.sql` adds «Кімната відпочинку» (the nail game): the table `nail_game_scores` (insert-only for the
player), its guard trigger and the function `nail_game_leaderboard` (see [Break game
(«Кімната відпочинку»)](#break-game-кімната-відпочинку)). It only adds, and no older client reads it, but push it
before shipping a client that has the game: until then its leaderboard and every save fail with
`PGRST202 Could not find the function`.

`20261123090000_lounge_realtime.sql` lets «Кімната відпочинку» play with colleagues: the
function `lounge_topic_workspace(text)` and two policies on `realtime.messages` that open the
private Realtime topics `lounge:<workspace>` and `lounge:<workspace>:room:<id>` to that
workspace's members only (see [Break game («Кімната відпочинку»)](#break-game-кімната-відпочинку)).
It only adds, and nothing older uses private channels. Push it before shipping a client that has
the lobby: until then «Колеги онлайн» says it cannot connect, and solo and AI rounds still work.

`20270102100000_profiles_column_update.sql` lets a user update only the settings columns of their own
`profiles` row (`agent_runtime`, `agent_language`, `skill_improvement_level`). The name, the handle and
the avatar come from the sign-in provider and cannot be edited. No released client writes any other
column, so push it whenever. It does not correct rows edited before it. A migration that adds a
settings column to `profiles` must also `grant update (<column>)` on it to `authenticated`, or the
save fails with `42501`.

### Agents reading the team's project

The repository's `.mcp.json` (and `.codex/config.toml` for codex) registers Supabase's hosted MCP
server for the team's project, so agents working in this repository can look at the live schema,
data, logs and advisors:

```
https://mcp.supabase.com/mcp?project_ref=uqqdudlfizfwqfegfrlh&read_only=true&features=database,debugging,development,docs,functions
```

- **Read-only, one project.** `project_ref` pins it to the team's project and turns the account
  tools off; `read_only=true` runs SQL as a read-only Postgres user and removes
  `apply_migration` and `deploy_edge_function`. Schema changes still go through
  `supabase/migrations/**` and `supabase db push` (above), never through the agent. The local stack
  is not registered.
- **Signing in.** It sends `Authorization: Bearer ${SUPABASE_MCP_TOKEN}`, not OAuth (OAuth
  needs an interactive `/mcp` sign-in in each harness, and its token is not limited to one
  project). Each person creates their own token at
  <https://supabase.com/dashboard/account/tokens>, scoped to the project
  `uqqdudlfizfwqfegfrlh` with these permissions, all **Read only**: Database, Migrations, Logs,
  Advisors, Project settings, API keys, Edge Functions. It goes into the repository's `.env`
  (gitignored) as `SUPABASE_MCP_TOKEN=sbp_…`, or through «ШІ-команда → MCP-сервери» →
  «Змінні» → «Задати». Without it the server answers 401 and agents go without Supabase.
  Not `SUPABASE_ACCESS_TOKEN`: the Supabase CLI reads that name from the `.env` of the folder it
  runs in and prefers it to `supabase login`, so this read-only token would make
  `supabase migration list` and `supabase db push` fail with 403 `database_write`.
- **Data is production data.** Rows are real users' workspaces and tasks: ask for the narrowest
  query that answers the question, and do not paste rows into issues, pull requests or chats.

### Running against a local stack or your own project

Everything below is for pointing Kermanych somewhere OTHER than the team's
project — a local Supabase stack or your own fork. Skip it otherwise.

A local stack needs Docker and the
[Supabase CLI](https://supabase.com/docs/guides/local-development):

```bash
supabase start        # from the repo root; prints the API URL and the local keys
supabase db reset     # apply supabase/migrations/*.sql to a clean database
supabase status       # re-print the URLs and keys at any time
```

This repo's `supabase/config.toml` pins the local stack to the **544xx** band
(API `http://127.0.0.1:54421`, database `postgresql://postgres:postgres@127.0.0.1:54422/postgres`),
not the CLI's default 543xx, so it can coexist with another Supabase project on
the same machine. Every URL below uses those ports.

**GitHub OAuth App** — GitHub allows one callback URL per app, so a local stack
and a hosted project need one each (<https://github.com/settings/developers>).
Create your OWN throwaway app; never reuse the team's:

| target | Authorization callback URL |
|---|---|
| local stack | `http://127.0.0.1:54421/auth/v1/callback` |
| hosted project | `https://<project-ref>.supabase.co/auth/v1/callback` |

For the local stack, put the app's credentials in `kermanych/.env` (copy
`.env.example`) or export them **before** `supabase start` — `supabase/config.toml`
substitutes them into `[auth.external.github]` under exactly these names:

```bash
export GITHUB_CLIENT_ID=Ov23li…
export GITHUB_SECRET=ghs_…
```

For your own hosted project, set the same pair under Authentication → Providers →
GitHub, and add both redirect URLs (`http://localhost:5317/**` and
`http://127.0.0.1:53170/callback`) under Authentication → URL Configuration.
The second one is the fixed loopback the desktop app listens on.

#### Sign-in with GitLab and Bitbucket

Optional. Each provider needs its own OAuth app with the same callback URL as GitHub's
(`https://<project-ref>.supabase.co/auth/v1/callback`, or
`http://127.0.0.1:54421/auth/v1/callback` for the local stack):

| provider | where to create the app | what it needs |
|---|---|---|
| GitLab | <https://gitlab.com/-/user_settings/applications> | scope `read_user`, «Confidential» on |
| Bitbucket | Workspace settings → OAuth consumers → Add consumer | permissions Account → Email and Read |

Hosted project: paste the app's key and secret under Authentication → Providers →
GitLab / Bitbucket and switch the provider on. Its button appears on the login screen
on the next launch, with no release. Local stack: export
`GITLAB_CLIENT_ID`/`GITLAB_SECRET` or `BITBUCKET_CLIENT_ID`/`BITBUCKET_SECRET` and set
`enabled = true` under `[auth.external.gitlab]` / `[auth.external.bitbucket]` in
`supabase/config.toml` before `supabase start`. A self-managed GitLab goes in the
provider's «GitLab URL» (dashboard) or `url` (config.toml); Supabase takes one
GitLab instance per project.

**Two consumers, two spellings** — the API and the UI each need the same URL and
the same public API key under different names, because Vite only inlines
`VITE_`-prefixed variables:

| variable | consumer | value |
|---|---|---|
| `SUPABASE_URL` | `apps/api` | the API URL |
| `SUPABASE_PUBLISHABLE_KEY` | `apps/api` | the publishable key |
| `SUPABASE_ANON_KEY` | `apps/api` | legacy name for the same value, still accepted |
| `VITE_SUPABASE_URL` | `apps/ui` | the same API URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `apps/ui` | the same publishable key |
| `VITE_SUPABASE_ANON_KEY` | `apps/ui` | legacy name for the same value, still accepted |

Export the api pair in the shell that runs `pnpm dev:api` (or `pnpm dev:app`,
which hosts the API in-process), and put the ui pair in `apps/ui/.env` (copy
`apps/ui/.env.example`; the real file is gitignored):

```bash
# apps/ui/.env — public values only, not committed
VITE_SUPABASE_URL=http://127.0.0.1:54421
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…   # or VITE_SUPABASE_ANON_KEY=<anon key>
```

**Set both halves of a pair, or neither.** With neither, the built-in default is
used. With exactly one, startup fails on purpose rather than mixing a custom URL
with the team's key: `cloud env missing: set SUPABASE_PUBLISHABLE_KEY (or the
legacy SUPABASE_ANON_KEY) too, or unset SUPABASE_URL to use the built-in
default`. Point both consumers at the same backend, or the board the UI reads
will not be the board the API writes.

Set one key name per consumer — whichever format your backend hands you. If both
are set, the publishable one wins.

**Expect both key shapes on the same machine, and do not try to unify them.** A
hosted dashboard offers only the new format (`Publishable key` / `Secret key`).
The local CLI stack keeps issuing the LEGACY JWTs: `supabase status` on a recent
CLI prints `ANON_KEY` and `SERVICE_ROLE_KEY` (the fixed local demo JWTs) next to
a `PUBLISHABLE_KEY` / `SECRET_KEY` pair, and an older CLI prints only the legacy
two. So a developer who works locally AND against the hosted project rightly has
an `eyJ…` anon JWT for one and an `sb_publishable_…` key for the other — same
public role, two formats, neither more correct than the other. Kermanych takes
either value under either variable name, so nothing has to be converted.

### Running the cloud tests

`packages/cloud`'s unit suite needs nothing. Its RLS/trigger integration suite is
skipped unless all three of these are set. They are LOCAL-STACK fixtures and keep
the legacy CLI spelling on purpose — that is what `supabase status` labels them —
and `SUPABASE_TEST_SERVICE_KEY` is a *test fixture only*: it mints throwaway
users through the admin API on your own local stack, is never read by shipped
code, and must never hold a hosted project's secret key. `SUPABASE_TEST_ANON_KEY`
takes either format — the suite passes with the local stack's `PUBLISHABLE_KEY`
in it just as it does with `ANON_KEY`:

```bash
supabase start && supabase db reset
export SUPABASE_TEST_URL=http://127.0.0.1:54421
export SUPABASE_TEST_ANON_KEY=<anon key>
export SUPABASE_TEST_SERVICE_KEY=<service_role key>
pnpm --filter @kermanych/cloud test
```

The suite mints its own users through the Supabase admin API (the service-role
key) — the same provisioning path GitHub OAuth drives — so it needs no `psql` and
no seeding. Every assertion still runs through a public-key client under a real
user JWT, exactly like the shipped app.

## Setup & run

```bash
pnpm install          # install all workspace deps

pnpm dev:api          # NestJS API on http://localhost:4317
pnpm dev:ui           # Quasar UI on  http://localhost:5317
```

Run the two dev commands in separate terminals, then open
<http://localhost:5317> in your browser. The UI talks to the API on `:4317`.

`pnpm test` (all packages, or one: `pnpm --filter @kermanych/api test`) first builds the
package's workspace dependencies (`@kermanych/core`, `@kermanych/cloud`), as `dev` and `build`
do: they resolve through `main: dist/index.js` and `dist/` is gitignored. Running bare
`vitest run` in a fresh worktree instead fails with «Failed to resolve entry for package»
until you run `pnpm --filter '@kermanych/ui^...' build` once.

Only the app's own UI can hand the API a signed-in session (`POST /api/auth/session`) and end it
(`DELETE /api/auth/session`). These are the two routes the API opens without a bearer it knows.
It accepts them when they carry the current bearer (a token refresh, a sign-out), the desktop
app's per-launch key, or — for a standalone `pnpm dev:api` — an
`Origin` of `http://localhost:5317` / `http://127.0.0.1:5317`. Any other page in your
browser gets `403`, even with a valid Supabase token. If you serve the dev UI from another
origin, list it in `KERMANYCH_UI_ORIGINS` (comma-separated) for the API.

When the API answers `401` to the token the UI holds (a sleep cut a token refresh, the API was
restarted without its session), the UI hands its current session over again and repeats the
request. It signs you out only when the API refuses that handoff too; an API that cannot be
reached, or cannot reach the cloud to check the token (`503`), signs nobody out.

The API's socket.io stream of session events (the default namespace: a snapshot on connect,
then every session's live updates) admits a handshake only with that same signed-in bearer
(`auth: { token }`), like the `/terminal` and `/device` namespaces; anything else is refused
with `unauthorized`.

A preview API (`KERMANYCH_PREVIEW=1`) has no sign-in and accepts only its own page, over REST and
over the sockets: the `Origin` must be `http://localhost:<port>` or `http://127.0.0.1:<port>`, where
the port is `KERMANYCH_PREVIEW_WEB_PORT`. Anything else gets `401` (a socket: `unauthorized`), and
without that variable every request does. To call it from a terminal, send the header yourself:
`curl -H 'Origin: http://localhost:<web port>' http://127.0.0.1:<api port>/api/projects`.

> **Note:** `better-sqlite3` v13 and `node-pty` 1.1 ship N-API prebuilt binaries, so
> switching Node versions (≥22.12) needs no rebuild.

### Checks on a pull request (CI)

`.github/workflows/ci.yml` runs on every pull request, whatever its base branch, and on every
push to `dev`. One job on Linux (`ubuntu-latest`), without secrets:

- builds `core` and `cloud` (`tsc`: this is their type check);
- runs `typecheck` in `api`, `remote` and `ui`; before `ui` it builds `api`, whose `dist/` holds
  the types `ui` imports;
- runs the tests of each package as a step of its own, so a red check names the package.

A failed step does not stop the others: only the steps that need a failed build are skipped.

The same locally, from `kermanych/`:

```bash
pnpm install --frozen-lockfile
pnpm --filter @kermanych/core --filter @kermanych/cloud build
pnpm --filter @kermanych/api typecheck             # then remote
pnpm --filter @kermanych/api exec nest build       # ui's typecheck needs it
pnpm --filter @kermanych/ui typecheck
pnpm --filter @kermanych/core exec vitest run --maxWorkers=4  # then cloud, remote, ui, api
```

CI does not cover:

- the types of the tests in `api`, `core` and `cloud`: their `tsconfig.json` includes only `src`,
  and vitest does not check types (the tests of `ui` and `remote` are type-checked);
- the RLS and trigger suites of `packages/cloud`: they are skipped without a local Supabase stack
  ([Running the cloud tests](#running-the-cloud-tests));
- `apps/api/test/skills.e2e.spec.ts`, which needs a real `omp` (`KERMANYCH_E2E_OMP=1`);
- anything only macOS does, the production builds of `ui` and `remote`, and packaging: the
  Release workflow builds the app;
- the interface itself: the `ui` tests render no page in a browser.

A test of behaviour that exists only on macOS is guarded with
`it.skipIf(process.platform !== 'darwin')` and a comment that says why. A test that fails only on
Linux is a real failure: Linux is a supported platform.

## Desktop app (macOS, Linux)

Kermanych also runs as a desktop app (Electron via Quasar): one window that
starts the API in-process — no browser, no separate dev servers.

The window opens as soon as the API's port is chosen, while the API is still starting. The
splash is the sign-in loader: the word КЕРМАНИЧ gathering from pixels and a random engineer's
quote (`boot/splash.ts`, spec `docs/specs/2026-11-15-sign-in-pixel-loader.md`). The quote is
picked once per launch: the sign-in screens after the splash show the same one. It stays at
least 3 seconds and fades out once the app has mounted. Screen readers hear what is happening
(«Запускаю локальний сервіс…», then «Входимо…»). The window background follows the last theme
you used (`window-theme.json` in Electron's `userData`), so a light-theme user does not get a
dark frame first. The `backend` boot file holds every request until the API is listening; the
web build shows the same splash.

**The Dock icon calls you when an agent needs you** (spec:
`docs/specs/2026-11-01-dock-attention.md`). Its number counts the agents whose turn it is, over
every project: waiting for an answer, failed or stopped on a merge conflict, with delegated tasks that
wait for your decision, or finished with a result you have not opened yet — the sidebar marks without
«працює», each agent once. A «Синергія» prototype is
not counted. A result leaves the number once you open the agent; a question stays until you answer
it, delegated tasks until you launch or reject the last one, and a failure until the agent is restarted,
archived or deleted. When another agent's turn comes
while you are in another app, the icon bounces once, and it bounces for a memory warning and a
«Посіпака» pause too. A click on the icon
brings the window back, also when it was minimised. **Налаштування → Сповіщення**
switches the number and the bounce («Число на іконці», «Підстрибувати»), per machine.

Pop-up notifications (an agent's turn, one that hangs, a memory warning, a «Посіпака» pause, while the window is
not focused) need an app signed by an Apple team: since Electron 42 macOS refuses them otherwise.
A release build (signed, see [Installing a release](#installing-a-release)) shows them; neither
`pnpm dev:app` (the stock `Electron.app` from `node_modules`) nor a local unsigned `pnpm build:app`
does. The «Сповіщення» settings page says whether the running build can.

Links never open inside the desktop window: every `http(s)`/`mailto` link — Jira
and Linear tickets, attachments, storage downloads and markdown links — opens in your
default browser (Chrome, Arc, Safari, …). The session live preview opens in the session's
own browser instead (see [Session browser](#session-browser)).

A link in an agent's log that names a file rather than a page — `docs/specs/x.md`,
`src/a.ts:280`, an absolute path or `file://` URL inside the session's tree — opens that file
full screen in the file manager (the dock opens if it is shut, and switches to the session's
tree). The desktop window never navigates away from the app itself: a link that would load
another page of the app's own origin is ignored.

The other deliberate exception is **Менеджмент → Project Documentation → Посилання**.
The screen splits documentation into two tabs, always both present, on two levels:
**Репозиторій** is per project (it opens on the sidebar's project, else the workspace's
first; browse the bound checkout's doc folders) and **Посилання** is per *workspace*
(pages outside any repository, shared by every project of the workspace — the project
switcher does not apply to it, and the tab is there even with no project selected or
bound); each tab keeps its own open item. Links
the team adds on the **Посилання** tab (a Google Doc, a Figma file, a published Claude
artifact, any page) are shown as preview cards and open *embedded* in the screen's
preview pane, with a full-screen toggle (`Esc` leaves it). Only the title and URL are
stored, in the cloud table `workspace_doc_links` (created per project by
`20260928110000_project_doc_links.sql`, moved to the workspace by
`20260929090000_workspace_doc_links.sql`, which re-homes existing links to their
project's workspace — push it before shipping this UI). Known providers are loaded through their embed form
(a Google Doc's `/edit` becomes `/preview`, a YouTube `/watch` becomes `/embed/…`).
Before drawing a page the local API asks its host whether it may be framed
(`GET /api/docs/embed-check?url=…` reads `X-Frame-Options` / CSP `frame-ancestors`);
a page that refuses — GitHub, or a private Google Doc that redirects to Google sign-in,
which the app's window is not signed in to — gets **Відкрити в браузері** instead of a
blank frame. That button always opens the stored URL in your default browser.

### When the app does not start

If the API or the window cannot start, a small window says so in the system's language (Ukrainian or
English) with the first line of the cause (spec: `docs/specs/2026-12-31-first-run-diagnostics.md`).
«Скопіювати журнал» copies the masked tail of [the app's log](#the-apps-log), where the full error
is; «Відкрити теку журналів» opens its folder; «Спробувати ще раз» restarts the app; «Закрити» quits
it. In `pnpm dev:app` a restart does not work: the dev server stops together with the first process.

### The app's log

Spec: `docs/specs/2026-12-31-app-log-diagnostics.md`. The desktop app writes what the API and the
shell print (`console.*`, Nest's `Logger`, Node's warnings), uncaught exceptions and unhandled
rejections to `kermanych.log`. **Налаштування → Загальне → Відкрити теку журналів** opens its folder:

- macOS: `~/Library/Logs/Kermanych`; a dev run (`pnpm dev:app`) has its own, `~/Library/Logs/Electron`;
- Linux: `~/.config/Kermanych/logs`.

A file holds 2 MB; the four before it are kept as `kermanych.1.log` (the newest) to `kermanych.4.log`.
Each record starts with the time (UTC) and `out`, `err` or `fatal`. Not in the log: the window's own
console, because it holds conversations with agents, and the list of routes Nest prints at every
start. Session names, branches and paths do appear.

Before a record is written:

- the secret values Kermanych knows become `[secret]`: the ones «Секрети під замком» hides (secret
  variables of the projects' carried files, `GIT_TOKEN`, MCP keys, test accounts' passwords) and the
  access and refresh tokens of the Git accounts, from 8 characters up, and the password inside a URL;
- strings that look like a token (`ghp_…`, `github_pat_…`, `glpat-…`, `xoxb-…`, `sk-…`, a JWT,
  `Bearer …`) become `[token]`, e-mail addresses `[email]`, and the home folder `~`;
- it is cut at 8000 characters.

A standalone API (`pnpm dev:api`) writes no file, only stdout.

### Capture into the session («Знімок у сесію»)

From any app, <kbd>⇧</kbd><kbd>⌘</kbd><kbd>2</kbd> (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>2</kbd> on
Linux), or a quick flick of the mouse up and to the right with <kbd>⌥</kbd> held (the capture starts
when you release <kbd>⌥</kbd>), opens the system's area selection — the same crosshair as
<kbd>⇧</kbd><kbd>⌘</kbd><kbd>4</kbd>; <kbd>Esc</kbd> cancels. The image goes to the clipboard, and
Kermanych comes to the front on the agent session you opened last, with the image attached to its
composer: type a comment and send. A native session gets the PNG's path typed at its prompt instead
(no Enter). With no session to open, or a merged one, the image only stays in the clipboard. Spec:
`docs/specs/2026-12-03-screenshot-to-session.md`.

**Налаштування → Загальне → Знімок у сесію** changes or removes the shortcut, switches the gesture
(on by default) and shows what this machine still needs:

- **macOS** asks for two permissions, only when you press «Дозволити» there: **Screen Recording**
  (without it the capture holds only the wallpaper) and **Accessibility** (the gesture reads ⌥ and
  the mouse over other apps through `uiohook-napi`; until it is granted the gesture does nothing).
  Both belong to the app's signature: `pnpm dev:app` (the stock `Electron.app`) asks for its own,
  and macOS gives the request to whatever launched it — your terminal when you run it there.
- **Linux** uses the first installed of `gnome-screenshot`, `spectacle`, `flameshot`, `grim` +
  `slurp` (Wayland) and `maim` (X11), the desktop's own tool first. The gesture works on X11 only;
  under Wayland the shortcut goes through the desktop's GlobalShortcuts portal.

Shots are PNGs in `<tmpdir>/kermanych-shots/`, removed a week later at the app's start. The settings
live in `screen-capture.json` in Electron's `userData`. The web build has none of this.

### Installing a release

People who only use Kermanych install it from
[the latest release](https://github.com/Oleksiyukraine/kermanych/releases/latest):

- **macOS** — `Kermanych-<version>-arm64.dmg`, a signed and notarized build. It needs a Mac
  with **Apple Silicon**; there is no Intel build. Open the dmg and drag Kermanych into
  Applications.
- **Linux (x64)** — `Kermanych-<version>.AppImage`: `chmod +x` it and run it. It needs glibc
  2.34 or newer (Ubuntu 22.04, Debian 12, Fedora 35 and later): the native `node-pty` and
  `better-sqlite3` modules are built against it. AppImages need
  FUSE 2, which recent Ubuntu does not install by default (`sudo apt install libfuse2t64` on
  24.04, `libfuse2` on 22.04). Ubuntu 24.04's AppArmor also blocks the Chromium sandbox of
  AppImages; if the app exits with a sandbox error, run it with `--no-sandbox` or give it an
  AppArmor profile that allows `userns`.

`omp` or `claude`, `git` and the rest of the toolchain are still the user's own installs. The
app takes `PATH` from the user's login shell when it starts (`src-electron/login-shell-path.ts`),
so whatever the terminal finds — Homebrew, bun, nvm, `~/.local/bin` — agents find too, also
when the app is opened from Finder, the Dock or the application menu.

### Updates and «What's new»

An installed app updates itself from GitHub Releases (`electron-updater`,
`src-electron/updater.ts`). It checks at launch and every hour and downloads a new version
in the background. A banner then says «Версія X готова» with **Що нового** (the notes of every
version between the running one and the new one) and **Перезапустити**. A real quit — ⌘Q, the app
menu's Quit or the menu-bar icon's «Завершити» — installs the update too; with a scheduled task
enabled, closing the window only hides it and installs nothing. The app never restarts on its own; «Перезапустити» while agents are working
asks first, because the restart cuts their turns: Kermanych continues them after the update, or —
with [«Продовжити після перезапуску»](#restart-продовжити-після-перезапуску) off — you continue
their conversations yourself.
On the first launch of a new version a toast «Kermanych оновлено до X» offers **Що нового**, and
the update stays as an entry in ЦУК's «Центр сповіщень» (see [ЦТ](#цт--the-avatars-central-terminal))
to reread later. The column's «Оновлення» tab lists this build's changelog, newest version on
top: each version as a slip with its heading, its first note and its date, the running one marked
«ця версія»; clicking a slip opens that version's full notes over the console, the way a
notification opens. Settings → «Загальне» shows the version and
opens the whole changelog.

**Checking by hand.** Settings → «Загальне» → «Версія» has **Перевірити оновлення**. The result shows
under the version: «У вас остання версія» with the time of the last check, «Завантажується X…», or
«Версія X готова» with **Перезапустити**. The hourly check updates the same line.

**When it fails.** The line says whether the check or the download failed, with a short reason, and
offers **Спробувати ще раз** and a link to the releases page. A failed automatic check shows only
there: no toast, and nothing is blocked. The whole error is in [the app's log](#the-apps-log).

On Linux only the AppImage updates itself. Any other Linux launch, and a dev run
(`pnpm dev:app`), never check: the button is off and the line says that automatic updates are not
available for this build, with the link to the releases page. The browser build has no button.

The cloud names the oldest version it still serves (`app_release_policy.min_app_version`, see
[Applying a migration to the team's project](#applying-a-migration-to-the-teams-project)). An
older packaged app shows a blocking «Потрібне оновлення» screen whose button installs the
update as soon as it is downloaded. The screen shows the same states as Settings: after an error it
gives the reason and **Спробувати ще раз**, and it always links to the releases page for a manual
download. When the policy cannot be read (offline, cloud down), the app is not blocked.

### Releasing a version

Spec: `docs/specs/2026-10-12-desktop-releases-and-updates.md`. Versions are semver
(`apps/ui/package.json`), tags are `v<version>`, notes live in [`CHANGELOG.md`](./CHANGELOG.md),
in English.

**The usual way: `/kermanych-release`.** Open a coding agent (omp or Claude Code) in the
repository root — the folder that contains `kermanych/`, not `kermanych/` itself — and type
`/kermanych-release`, or `/kermanych-release 1.4.0` to name the version. The agent:

- proposes the version from the commits since the last tag (`feat` → minor, otherwise patch,
  never a major on its own) and writes user-facing notes;
- runs the typecheck and every test suite;
- opens a `release/<version>` PR, then stops once and asks whether to publish.

After «yes» it merges the PR, tags `v<version>`, watches the workflow, and checks the published
release: the assets and their versions, the notarization of the dmg and zip downloaded as from
the internet, and the native modules in the AppImage. It fixes release failures itself through
PRs, at most twice. A published release that fails a check is put back to draft first, and the
fix ships as the next patch. It works in a temporary worktree, so your own checkout is never
touched. It reads `GIT_TOKEN` from `kermanych/.env`. The command is
`.claude/commands/kermanych-release.md`; spec: `docs/specs/2026-11-13-kermanych-release-command.md`.

What the command does, by hand:

1. `pnpm release:prepare 1.3.0` — refuses a version that is not higher than the current one,
   writes it into `apps/ui/package.json` and adds an empty `## 1.3.0 — <date>` section to
   `CHANGELOG.md`. Write the notes there (Менеджмент → «Реліз-ноти» can draft them), open a
   PR, merge it.
2. `git tag v1.3.0 && git push origin v1.3.0`.
3. `.github/workflows/release.yml` checks that the tag equals the package version and that the
   section has notes (`pnpm release:notes 1.3.0`), builds the signed, notarized macOS dmg + zip
   and the Linux AppImage, and publishes one GitHub Release with both and the notes. There is
   no draft step: installed apps see it on their next check. If either build fails, nothing is
   published.

Running the workflow by hand (Actions → Release → Run workflow) builds both platforms and
attaches them to the run without publishing — use it to try a build before tagging.

Notarization usually answers in minutes, but Apple holds the **first** submissions of a new
Developer ID team for an in-depth check that can last a day or more («In Progress» in
`xcrun notarytool history`). The build waits for the answer and a GitHub job stops after 6 hours,
so tag the first release only after a notarization of this team has come back `Accepted`.

The workflow signs with repository secrets: `CSC_LINK` (the Developer ID Application
certificate as base64 `.p12`), `CSC_KEY_PASSWORD`, and for notarization an App Store Connect
API key — `APPLE_API_KEY` (the `.p8` contents), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`. A tag
refuses to build without them: an unsigned build would reach every client and could not be
installed by the updater.

### Building locally

```bash
pnpm dev:app      # run the desktop app in dev
pnpm build:app    # build the dmg + zip (macOS) or AppImage (Linux) under apps/ui/dist/electron/Packaged
```

On macOS `pnpm dev:app` runs the stock `Electron.app` from `node_modules`. Before the launch it
writes `Kermanych` into that bundle's `Info.plist` (`CFBundleName`) and into every
`<lang>.lproj/InfoPlist.strings` (`CFBundleDisplayName`, with `LSHasLocalizedDisplayName` set),
then re-registers it with LaunchServices, so the application menu and the Dock tooltip say
«Kermanych» rather than «Electron» (`brandDevElectron` in `apps/ui/quasar.config.ts`). The
`Info.plist` `CFBundleDisplayName` stays `Electron`: macOS shows the localized name only while it
matches the bundle's file name. An Electron reinstall restores the stock bundle; the next
`pnpm dev:app` writes it again. A running dev app picks the name up on its next launch.

A local build is signed only when a **Developer ID Application** identity is in your login
keychain: electron-builder finds it by itself, and macOS asks once whether `codesign` may use the
key (answer **Always Allow**; a shell that cannot show that prompt fails with
`errSecInternalComponent`). `CSC_IDENTITY_AUTO_DISCOVERY=false pnpm build:app` builds unsigned on
such a Mac. It is notarized only with the `APPLE_API_KEY` / `APPLE_API_KEY_ID` /
`APPLE_API_ISSUER` variables set. An unsigned build is blocked by Gatekeeper on first open. Open
it with **right-click → Open** (once), or clear the quarantine flag:

```bash
xattr -cr /Applications/Kermanych.app
```

An unsigned build cannot update itself (Squirrel.Mac refuses it); it only logs the failed check.

Native module note: `better-sqlite3` is pinned to v13 (N-API) and `node-pty` to 1.1
(N-API prebuilds for macOS and Windows); one prebuilt binary works under both the Node
(≥22.12) and Electron ABIs, so no rebuild. Both are unpacked from the asar. `node-pty`
1.1's tarball ships `spawn-helper` without the exec bit, which makes every terminal fail
with `posix_spawnp failed`; the API restores it before the first shell and the app build
sets it in the bundle. There is no Linux prebuild of `node-pty`: on Linux the app build
compiles it in the packaged tree (`node-gyp`, so it needs `python3`, `make` and a C++
compiler) unless pnpm already left a build there.

## Feedback («Надіслати відгук»)

Spec: `docs/specs/2026-11-13-feedback-form.md`. The speech-balloon icon in the header, beside the
settings gear, opens the form. So does **Надіслати відгук** in Налаштування → «Загальне», beside
«Що нового». A report has a kind («Помилка», «Ідея», «Інше»), a text of up to
5000 characters and up to 3 screenshots (paste ⌘V, drag-and-drop or «Додати знімок», 10 MB each).
The form also sends the app version, `desktop` or `web`, the user agent, the UI language and the
name of the screen it was opened from (a route name, never ids), and says so under the text. The
draft stays when the form is closed and clears once the report is sent.

**«Додати діагностику»** (desktop app only, off each time the form opens) adds the end of [the app's
log](#the-apps-log): at most 200 lines and 32 KB, masked as described there. The form shows the text
and sends exactly that. Without the tick nothing from the log is sent.

Reports go to the team's cloud: one row in `public.app_feedback` (the author is the signed-in
account), screenshots in the private Storage bucket `feedback-images` under
`{user_id}/{uuid}-{name}`. A user may only insert their own reports and upload into their own
folder; no client reads either back. **Maintainers read them in the Supabase dashboard**: Table
Editor → `app_feedback`, Storage → `feedback-images`, or SQL:

```sql
select f.created_at, p.github_username, f.kind, f.message, f.app_version, f.client, f.screen, f.image_paths, f.diagnostics
from public.app_feedback f join public.profiles p on p.id = f.user_id
order by f.created_at desc;
```

**Telegram.** Spec: `docs/specs/2026-12-20-feedback-telegram.md`. The database also posts each
new report to the maintainers' Telegram chat through the team's bot
(`20261220090000_app_feedback_telegram.sql`, an `after insert` trigger calling the Bot API through
`pg_net`). The message is plain text: the kind and `@github-name`, the version, `desktop`/`web`,
the language and the screen, how many screenshots there are, the report (cut at 3500 characters)
and the row's `id`. Screenshots are not attached: open them in Storage → `feedback-images`. Of
diagnostics the message says only «Діагностика: є»: read them in `app_feedback.diagnostics`. The
request is sent after the commit and nothing waits for it, so a Telegram outage never loses or
delays a report; the table stays the full archive. The text and the GitHub name pass through
Telegram's servers, and a bot chat is not end-to-end encrypted.

Set it up once per project:

1. Create a bot with @BotFather (`/newbot`) and keep the token.
2. Add the bot to the maintainers' group and send `/start@<bot_name>` there. Open
   `https://api.telegram.org/bot<token>/getUpdates`; `message.chat.id` is the chat id (a group's
   is negative).
3. In the dashboard's SQL Editor:

   ```sql
   select vault.create_secret('<token>', 'feedback_telegram_bot_token');
   select vault.create_secret('<chat id>', 'feedback_telegram_chat_id');
   ```

To change a value, use `vault.update_secret((select id from vault.secrets where name = '…'), '<new value>')`.
To switch it off, use `delete from vault.secrets where name in ('feedback_telegram_bot_token', 'feedback_telegram_chat_id')`.
If a report did not arrive, the answers from Telegram are in
`select status_code, content, created from net._http_response order by created desc limit 5`
(`pg_net` keeps them for 6 hours): `401` is a wrong token, `400 chat not found` is a wrong chat id
or a bot that is not in the group.

A `before insert` trigger allows 10 reports per user per hour; the eleventh is refused with
`feedback_rate_limited`, which the form shows as «Забагато відгуків за годину».

## Product analytics (PostHog)

Spec: `docs/specs/2026-12-21-posthog-product-analytics.md`; every event, where it is sent and its
properties: `docs/analytics/tracking-plan.md`. The UI sends usage events to PostHog US Cloud
through one wrapper, `apps/ui/src/lib/telemetry.ts`, to show the team how new users get through
their first steps, which features are used, and where people hit errors.

**Off unless the build has a key.** `VITE_POSTHOG_KEY` (the PostHog project key, `phc_…`, public
by design) is compiled into the UI. The release workflow takes it from the repository
**variable** `POSTHOG_PROJECT_KEY` (Settings → Secrets and variables → Actions → Variables). With no
key — `pnpm dev`, a live preview, the tests, a release built without the variable — nothing is
sent. To try it locally, put `VITE_POSTHOG_KEY` (and optionally `VITE_POSTHOG_HOST`, by default
`https://us.i.posthog.com`) in `apps/ui/.env`, preferably for a separate PostHog project. The values
of `apps/ui/.env` stay in Kermanych's own build: the live previews and agents that `pnpm dev:app`
starts do not inherit them. A variable exported in the shell that runs it is inherited as usual.

**On by default, with a switch.** Налаштування → «Загальне» → «Надсилати статистику
використання» turns it off on this machine (`localStorage` `kermanych.telemetry`).

**What is sent.** A person is the Supabase user id, with `sign_in_provider` and `agent_provider`;
every event carries `app_version`, `client` (`desktop`/`web`), `ui_language` and `build` (`dev` from
`quasar dev`, `release` from a built app — count only `release` when reading the data). Screens are route
names (`$current_url` is `kermanych://app/<route>/<section>`), failed local api requests are path
templates (`/sessions/:id/preview`), error toasts are scrubbed of URLs, emails, paths and ids.
Autocapture records clicks, rage clicks and dead clicks with element text and attributes masked;
uncaught exceptions go to PostHog error tracking with home folders removed from stack paths.
Nothing loads from PostHog's CDN (`posthog-js/full/no-external`), there is no session recording,
no surveys and no feature flags. Names, emails, GitHub handles, task, message and prompt texts,
code, file paths, branch names and URLs are never sent.

**Adding an event.** Add its name to `TelemetryEvent` (or the feature to `Feature`) in
`lib/telemetry.ts`, send it with `track()` / `trackFeature()` from the store action or handler
where the action succeeds, and add its row to the tracking plan in the same change.

**Reading the data.** The repository's `.mcp.json` (and `.codex/config.toml` for codex) registers
PostHog's read-only MCP server (`https://mcp.posthog.com/mcp?readonly=true…`), so agents working in
this repository can query the events. It signs in with a personal API key, sent as
`Authorization: Bearer ${POSTHOG_PERSONAL_API_KEY}`: each person creates their own key at
<https://us.posthog.com/settings/user-api-keys?preset=mcp_server> with every scope set to **Read**
and access limited to the Kermanych project, and puts it in the project's `.env` (gitignored) as
`POSTHOG_PERSONAL_API_KEY=phx_…`. Without it the server answers 401 and agents simply go without
PostHog.

## Break game («Кімната відпочинку»)

Specs: `docs/specs/2026-11-18-nail-hammer-minigame.md`, `docs/specs/2026-11-19-nail-game-ai-opponents.md`,
`docs/specs/2026-11-23-lounge-multiplayer.md`.
A one-minute break, formerly «Гвіздки»: the «Кімната відпочинку» button in the header, left of
«Надіслати відгук», opens it. Nails
with eyes pop up right over the app and the cursor becomes a hammer; the player drives in as many
as they can in 60 seconds (after a 3-2-1 countdown). A straight nail takes 2 hits and scores 1, a
bent one takes 3 hits and scores 2. A swing counts within 18 px around the nail's sprite, the
same area for every blow. A driven nail stays on the board, flush with the ground, until the
round ends; a nail left alone hides again; misses cost nothing. Esc leaves at any time, and a
round left early is not saved. The sound is synthesised in the browser; its toggle is remembered
on this device (`localStorage`, `kermanych.nail-game.muted`). The round's rules live in
`apps/ui/src/lib/nail-game.ts`.

**AI opponents.** «Суперники (ШІ)» on the start screen picks up to 3 models from this machine's
omp catalogue (`GET /models`): one is a duel, two or three an arena where everyone plays on one
board. Each opponent is the real model: the api starts a tool-less omp child per model when the
round starts (`POST /nail-game/ai/warm`, thinking off), the window sends it the board whenever
its hammer is about to run out of planned strikes (`POST /nail-game/ai/move`), and the model
answers with up to 6 nail ids. Its hammer then strikes once every 180 ms in that order, the same
hand speed for every model; a nail gone by then is skipped. The children stop when the round
ends or the player leaves (`POST /nail-game/ai/release`), and the chat pool's idle sweep stops
any whose release was lost. The points of a nail go to whoever lands the blow that drives it
in; a driven nail is ringed in that player's colour. A round costs each model ~30–50 calls on
the operator's own plan; the result screen shows each opponent's moves, round trip and spend.
The choice is remembered on this device (`kermanych.nail-game.opponents`). The seat logic lives
in `apps/ui/src/lib/nail-game-ai.ts`, the prompt in `apps/api/src/nail-game/nail-game-prompt.ts`.

**Playing with colleagues.** «Колеги онлайн» on the start screen lists who of the workspace
selected in the sidebar has the game open, and the rooms they host. «Створити кімнату» opens a
room; colleagues press «Приєднатися» while it waits, up to 6 players. The host presses «Почати
раунд», and everyone in the room gets the same countdown and one board. A room's board is
1280 × 720 on every screen, scaled to fit the window. The host's window runs the round and
judges every blow in the order it arrives. A guest's window sends its blows and shows the
host's board: a batch of changes every 50 ms and the whole board every 500 ms. Colleagues'
hammers show where their blows land. The round pauses while the host's window is hidden. If
the host leaves, the round is cancelled for everyone. A guest who leaves keeps their score,
marked «вийшов». The header button shows a dot while a colleague's room waits for players.
Rounds with colleagues are not saved.

Everything goes through the team's Supabase Realtime, on private channels that only the
workspace's members can join (`supabase/migrations/20261123090000_lounge_realtime.sql`). No
table is written, and the local api is not involved. A preview has no team cloud, so the lobby
works in the app only. Realtime closes a channel whose window tracks presence more than 5
times in 30 s, so a window updates its lobby line at most once every 6 s
(`PRESENCE_MIN_GAP_MS`). Pings ride broadcast instead of presence. The transport lives in
`packages/cloud/src/lounge.ts`, the round protocol in `apps/ui/src/lib/nail-game-net.ts`, and
the lobby and room state in `apps/ui/src/stores/lounge.ts`.

Only a solo round is saved. A finished solo round with a score above 0 is one row in
`public.nail_game_scores` (the player is the signed-in account). Nobody reads the table directly. The leaderboard is
`nail_game_leaderboard(p_workspace, p_limit)`: each player's best score, the top 10 plus the
player's own row, ranked across everyone («Усі») or across the members of the workspace in the
sidebar's scope. The `profiles` name and avatar it shows are already visible to every signed-in
user. Scores can be forged from a client, so the table bounds them: 0…400 (perfect play reaches
less, and a test proves it), and a `before insert` trigger refuses a second score within 50
seconds with `nail_game_too_soon` (a real round takes 63).

## Integrated terminal

Every project can open a shell, like the terminal panel of VS Code: the **`>_`** button
in the status bar, or <kbd>Ctrl</kbd>+<kbd>`</kbd> (also from inside the terminal),
toggles a panel under the page. Opening it on a bound project with no terminal starts
one; **+** adds another tab, 🗑 ends the active one, ✕ hides the panel; drag its top
edge to resize (the height and whether it is open are remembered).

- The shell is your login shell (`$SHELL -l`, so the profile's `PATH` applies even in the
  desktop app) started in the project's bound folder. An unbound project has no terminal.
- Tabs belong to the selected project. Switching project shows that project's terminals;
  the others keep running.
- A «Крок для людини» (above) runs in a terminal of its own inside the session's card, not
  in this panel.
- Terminals live in the local API, not in the window: reloading the UI re-attaches to
  them and repaints the last 256 KiB of output. They end when the shell exits, when you
  kill them, or when the API (the desktop app) quits.
- Transport is the `/terminal` socket.io namespace of the API. Its handshake must carry
  the same bearer token the REST API accepts (`auth: { token }`) — a socket there can run
  commands, so no other page on the machine may connect to it.

## «Пульт» — agents from your phone

Spec: `docs/specs/2026-11-24-mobile-remote-control.md`. Your phone watches and steers the agents
running on this computer: the list of sessions with «потребує уваги» first, the live conversation,
a message to an agent (photos from the camera too), an answer to an agent's question or its whole
«Анкета рішень», «Зупинити».
Nothing else — no diff, PR, preview, terminal or settings — is reachable from the phone.

The phone opens a web page the computer serves; there is no app to install from a store. The
connection goes through **[Tailscale](https://tailscale.com/download)**, a private encrypted
network between your own devices, so it works from anywhere and nothing passes through the
team's cloud. macOS and Linux computers, iPhone and Android phones.

**Before you start**

- Install Tailscale on the computer and on the phone and sign in to the **same** account on both.
- In the Tailscale admin console → [DNS](https://login.tailscale.com/admin/dns), turn on
  **MagicDNS** and **HTTPS Certificates** (once per tailnet).
- Linux only: Tailscale lets only its operator change what it serves. «Надати дозвіл» in the
  section runs `pkexec tailscale set --operator=$USER` (the system asks for your password once);
  without `pkexec`, run `sudo tailscale set --operator=$USER` yourself.

**Turning it on.** Налаштування → «Пульт» → «Увімкнути пульт». Kermanych checks the
points above and says what is missing, then runs `tailscale serve` on its own HTTPS port of the
tailnet (8443, or the next free one up to 8453 if another service of yours holds it; the port is
kept for good, because the installed web app is bound to its address). Turning «Пульт» off, or
quitting the app, removes that `serve` rule; anything else you serve through Tailscale is left
alone. While «Пульт» is on, the bottom bar shows «Пульт · N телефонів» — a click opens the section.

**Not sure what is wrong?** The ✦ icon next to «Перевірити знову» runs the checks again and asks
the AI (the fast model, through `omp`) to explain in a few sentences what stands in the way and
how to fix it. The answer appears in the section until you close it. The model gets the section's
state and what `tailscale status --json` returned: the version, the daemon state, Tailscale's own
warnings, the other devices of the tailnet as OS / online / same account, and the CLI's words when
it did not answer JSON. It does not get device names, addresses, the tailnet name or your login.

**Pairing a phone.** «Підключити телефон» shows a QR code and a 6-digit code, valid 10 minutes.

- iPhone (iOS 16.4+): scan the QR with the camera, open the link in Safari, «Поділитися» → «На
  початковий екран», open Kermanych from the icon and type the 6-digit code. iOS keeps the
  home-screen app's storage apart from Safari, so the pairing happens in the installed app.
- Android: scan the QR; Chrome pairs straight away. Adding it to the home screen is optional.

Then «Увімкнути сповіщення» on the phone. A notification comes when an agent waits for your
answer — a question in a form or in plain text —, when it ends its turn with a result, stops with
an error, [has been silent for 5 minutes](#stalled-turns), or its pull request is merged, and not while you are using the computer (it was used within
the last 2 minutes and the screen is not locked; where the computer cannot tell, it notifies). Runs
nobody drives («Посіпака», «Розклад», «Тестувальник») notify only about errors, silence and merges. A session
that waits for your answer reads «потрібна відповідь» and goes first; one whose agent ended its turn
with a result is marked «потребує уваги» too and listed above the working ones, and so is one whose
[delegated tasks](#delegated-tasks-доручення) wait for your decision: its row and its conversation say how
many. You launch or reject them on the computer. Notifications carry
only the project, the session name and what happened, never the conversation.

**Native sessions** (`omp` / `claude` / `codex` in their own terminal) are listed and readable
and can be stopped; a message is accepted while the agent is idle. Their questions are answered
in the terminal on the computer — the phone says so, and still notifies.

**Security.** Whoever holds a paired phone steers this computer's agents, and agents run commands.

- Only a phone that scanned a code from this computer's screen gets a key; the computer stores
  only its hash. Five wrong codes withdraw the pairing.
- Requests from another Tailscale login than the computer's own (a colleague on a shared tailnet,
  a user a device was shared with) are refused.
- A phone unused for 30 days is disconnected by itself; «Відключити» in the section disconnects
  one at once.
- The phone talks to a separate local server (`127.0.0.1`, a random port behind `tailscale serve`)
  that has only the actions above; the main local API stays unreachable from the network.

While «Пульт» is on and an agent works or waits for an answer, the computer does not go to idle
sleep (as during a «Посіпака» run). A closed laptop lid without an external display still sleeps;
the phone then shows «Комп'ютер недоступний».

The phone client is `apps/remote` (Vue + Vite); the api serves its `dist/`
(`pnpm --filter @kermanych/remote build`, which the api's own build runs first).

## Native sessions

A task can also run in the harness's **own** interface instead of Kermanych's wrapper. In
«Нова задача», set **Режим** to `omp`, `claude` or `codex` and press «Запустити»: Kermanych
creates the worktree and branch as usual, then starts that harness's TUI there with the task
text as its first prompt. The session's «Лог» tab is that terminal — type into it as you would
in your own terminal. <kbd>⌘F</kbd> (<kbd>Ctrl</kbd>+<kbd>F</kbd> off macOS) or the magnifier on
the tab row searches its screen and scrollback: match case, whole word, <kbd>Enter</kbd> /
<kbd>Shift</kbd>+<kbd>Enter</kbd> to step, <kbd>Esc</kbd> back to the shell. claude starts
off its full-screen (alternate-screen) layout, which keeps no scrollback, so the whole history
stays searchable; «Налаштування → ШІ-провайдер → Повноекранний вигляд» turns it back on, with
find then reaching only the visible screen (from a session's next start or resume). (Specs: `docs/specs/2026-10-05-native-sessions.md`,
`docs/specs/2026-10-16-native-codex.md`.) Each harness must be on your login shell's `PATH`;
for how to install one see [Prerequisites](#prerequisites). The copy of codex inside the
ChatGPT app is not used. A missing binary shows `command not found` in the «Лог» tab.

- **Nothing of Kermanych enters the agent's context**: no project skills, triggers,
  language or documentation directives, co-author trailer, model or effort flags. Your own
  `~/.claude` / `~/.omp` / `~/.codex` configuration applies unchanged; switch model with the harness's
  own `/model`. Model, effort, images and Хелпери are blocked in the task form for this mode. The
  exceptions are the [session browser](#session-browser)'s tools, passed on the launch in the
  desktop app, and a «Глибокий аналіз» card's opening prompt: the TUI receives the task
  wrapped in the deep-analysis instructions, because that is the task you chose. A failed
  [worktree setup](#worktree-setup-підготовка-worktree) also goes in front of the first prompt,
  because it describes the folder the TUI starts in. The
  environment does get one thing: the variables the folder's MCP files reference, from its
  `.env` (see [MCP servers](#mcp-servers-ші-команда--mcp-сервери)).
- **What Kermanych still tracks.** Status on the board (working, tool, waiting for you,
  ready, on review, stopped) comes from hooks passed **on that launch only** —
  `claude --settings <file>`, `omp --hook <file>` and codex's `-c hooks.*` overrides, posting
  to the local API with a per-launch secret. Nothing is installed into your harness
  configuration. After every turn it reads the harness's own session file for token usage
  (claude's and codex's files have no cost, so none is shown), the model, a PR link opened by
  «Створити ПР», and the history that the «Сесія» and «Документація» tabs use.
- **Lifecycle.** Exiting the harness (`/exit`, <kbd>Ctrl</kbd>+<kbd>D</kbd>), «Зупинити», or
  quitting the app stops it; «Продовжити» in the «Лог» tab resumes the same conversation
  (`claude --resume <id>` / `omp launch --resume <file>` / `codex resume <id>`). A brand-new
  folder may show claude's trust dialog first, and a folder with a new `.mcp.json` its list of MCP
  servers — answer them in the terminal; Kermanych never does.
- **Until the harness is ready Kermanych types nothing into it** (spec:
  `docs/specs/2027-01-02-native-startup-readiness.md`): a paste would answer such a dialog. Claude
  Code and omp report that they are ready, usually within a second. A message sent meanwhile waits
  for that and then goes in. A harness that has not reported 30 seconds after its launch counts as
  waiting for you: a message is refused with «Термінал агента ще стартує або чекає відповіді в
  стартовому діалозі…», and a session launched with a prompt shows «потрібна відповідь» until
  you answer the dialog. Two limits: codex reports nothing before its first prompt, so it counts as ready at once;
  and omp reports itself ready while its own setup screen (first launch, or new steps after an
  update) still shows, so finish that screen before you send a message.
- **A resting TUI is stopped to free memory**: after an hour with no turn, no input and no output
  while no window shows its terminal, when the
  [resident cap](#machine-resources-ресурси-машини) needs its place, and when you archive the
  session. The session keeps its status (ready, on review, conflict), and its «Лог» tab offers
  «Продовжити», as after a restart of the app; text you typed and did not send is lost. A
  TUI whose terminal a window shows is stopped by neither the hour nor the cap.
- **Helpers** (create PR, commit, resolve conflict, documentation) paste their prompt into
  the terminal only while the agent is idle (or stopped at `conflict`); otherwise they are
  refused with «Агент зараз працює…» and you retry after the turn. On a stopped session they
  resume it with that prompt. While every agent slot is taken the prompt waits for one like any
  message, and if you start a turn in the TUI meanwhile it goes in after that turn (it is dropped if
  the harness exits during it). «Створити ПР» and «Закоміти» carry Kermanych's base sync, as for
  a managed session, and a turn that ends mid-merge settles the card at `conflict`. Kermanych
  writes no notices into a native transcript, so the stale-base note at launch and the
  post-PR warning (see «Cloud tasks and local sessions») are managed-only.
- **Not available** for native sessions: changing model or effort from Kermanych, harness
  commands from a composer, answering prompts outside the terminal, discussion branches,
  review and images; these controls stay visible but blocked with the reason «Лише в режимі
  «Керманич» (omp)». On the agent map a native session appears without subagents. Launches from
  «Дошка», the trackers and ЦУК follow your provider (see «Provider»).
- **codex specifics.** codex trusts hooks only after review and asks about every new folder;
  Kermanych passes both answers on the command line for that launch — the session's folder as
  trusted (`-c projects={…}`) and a `trusted_hash` for exactly its own hooks
  (`-c hooks.state={…}`) — so no dialog appears and `~/.codex/config.toml` is never written. If
  a future codex changes how it hashes hooks, its «Hooks need review» modal shows in the «Лог»
  tab instead. Esc ends a turn through codex's `Interrupt` hook (codex 0.163+; an older codex
  keeps the card busy until your next prompt). A turn that fails has no hook either way: the
  card stays busy, and holds its agent slot, until the next prompt or «Зупинити».
- **codex and git in a worktree.** A task's worktree keeps its git data in the main
  repository's `.git`, outside the folder codex's default sandbox lets it write. So a commit —
  including the one «Закоміти» and «Створити ПР» ask for — makes codex request escalation: the
  card shows «чекає», you approve in the «Лог» tab (answer «Yes, proceed» to approve only that
  command), and the commit goes through. Kermanych does not widen codex's sandbox for you.

## Voice conversation («Голосова розмова»)

Talk to a session's agent by voice, the way ChatGPT's voice mode works (spec:
`docs/specs/2026-11-02-voice-conversation.md`). OpenAI's GPT-Live (`gpt-live-1`) listens and
speaks full duplex and hands everything about the task to the session's own agent (omp / claude,
with the repository and its tools). GPT-Live is only the agent's voice: it never answers about
the code itself, and asks back only when it did not hear you. For speaking without a spoken
reply, see [Voice dictation](#voice-dictation-диктування) — free, local, and the default.

- **Where.** «Агенти» (agents, «Глибокий аналіз», discussions, reviews) and «Дослідження» in the avatar window: the ▾ beside
  🎤 in the composer picks «Live-розмова» or «Диктування»; 🎤 then starts the mode used last
  (dictation until you pick Live; spec: `docs/specs/2026-11-14-local-voice-dictation.md`).
  «Синергія», ЦУК and «Менеджмент» have dictation only. Not native sessions.
- **Interrupting.** Start speaking and GPT-Live goes quiet at once: the window mutes its voice
  and drops the rest of a retelling (sent to GPT-Live a part at a time for that reason); you are
  heard again 0.8 s after you stop.
- **The key.** Settings → «Голос»: your own OpenAI API key, stored in this machine's
  SQLite (`voice_keys`) like the Jira/Linear tokens — never in the cloud, never in the window;
  the local api exchanges the window's WebRTC offer with OpenAI (`POST /api/voice/session`).
  `OPENAI_API_KEY` in the api's environment wins over the stored key. «Перевірити» proves the key
  can use `gpt-live-1`. The same pane picks the voice (default `marin`); the conversation speaks
  the agent's language («Мова спілкування агента», an ASD-STE100 level is English), or the UI
  language when none is set.
- **What the agent gets.** Your last phrase before the hand-off — words before a pause of 3 s or
  more are dropped, so a TV heard while the agent worked never rides along — sent in the same
  mode typed text takes — so speaking during a running turn steers it — under a short voice note (a speech
  transcript, answer briefly, no tables). The log shows your own words with a 🎤 mark, after a
  restart too. When the turn ends GPT-Live retells the last reply (code blocks and tables become
  «shown in the chat»); while the agent works it gets silent progress, so «що він зараз робить?»
  has an answer.
- **Its questions.** A «Потрібне рішення» block is read aloud with numbered options. Answer with
  a number («другий», «варіант три»), «так» / «ні», or free text for an input; an unclear answer
  is asked again rather than guessed. The buttons keep working. An «Анкета рішень» is read question
  by question with each recommendation; «надсилай» or «приймаю» sends it as it stands on screen,
  and anything else you say goes to the agent as a message in its place.
- **One conversation per app**, bound to the session it started in: switch pages or agents and
  it keeps talking to that session; a pill beside the settings gear shows it with 🔇 and ✕.
  Starting one elsewhere asks first. It ends on «Завершити», when the session is archived,
  removed or errors, when you sign out, when the window closes, and after **3 minutes of silence** (GPT-Live silent,
  nothing handed to the agent, no running turn — background sound does not count). Ending it
  never stops the agent. A dropped connection is not re-established.
- **A noisy room** (spec: `docs/specs/2026-11-04-voice-background-noise.md`). GPT-Live is told
  that a TV, music or other people are not addressed to it. A noise gate lets GPT-Live hear the
  microphone only while you are louder than a threshold: Settings → «Голос» → «Поріг шуму
  мікрофона» (off / low / medium — the default / high), applied at once; the mark on the voice
  bar's level meter is the threshold, and the meter dims while GPT-Live does not hear you. The
  browser's automatic gain is off in a conversation, so a distant TV is not lifted to your
  level. A loud source right next to the microphone still passes: a headset helps most.
- **Cost.** $0.05 per minute of conversation, billed per second to your key, plus 15 s at each
  connection start; the agent runs on your usual Claude / omp plan.
- **macOS microphone.** The first conversation triggers the system prompt
  (`NSMicrophoneUsageDescription`). Release builds are signed and notarized (see
  [Installing a release](#installing-a-release)); a local unsigned build
  ([Building locally](#building-locally)) may be asked again after each rebuild. Refused once:
  System Settings → Privacy & Security → Microphone. The embedded session browser never gets
  the microphone.

### Voice dictation («Диктування»)

Speak instead of typing; a recogniser on this machine turns each phrase into text — free, no
key, nothing leaves the computer (spec: `docs/specs/2026-11-14-local-voice-dictation.md`; it
replaced the OpenAI-based `docs/specs/2026-11-03-voice-dictation.md`).

- **The recogniser.** macOS: Whisper large-v3-turbo through `whisper-server` (whisper.cpp,
  Metal), shipped inside the `.dmg`. Linux: NVIDIA Parakeet TDT 0.6B v3 through
  `sherpa-onnx-node`. The platform decides; `KERMANYCH_STT_ENGINE=whisper|parakeet` in the api's
  environment overrides it, and `KERMANYCH_WHISPER_SERVER` points at another `whisper-server`
  (otherwise the bundled one, then `kermanych/.whisper-build/bin/whisper-server` that
  `apps/ui/scripts/build-whisper-server.sh` builds for a dev run, then `PATH`).
- **The model** is downloaded on demand: Settings → «Голос» → «Локальне
  розпізнавання», or the button the first dictation offers (874 MB for Whisper, 670 MB for
  Parakeet). It lands in `~/.kermanych/models/`, is checked against its sha256, resumes after a
  broken download, and «Видалити модель» removes it. It is loaded (~1 GB of RAM) when 🎤 is
  pressed and released after 10 minutes without dictation.
- **In a chat composer** — «Синергія», ЦУК, the «Менеджмент» assistant (its dock and its panel in
  «ЦТ»), and «Агенти» / «Дослідження» in the «Диктування» mode: 🎤 or **⌥D**
  toggles it. Each phrase lands in the composer when you pause (~0.8 s); after 2.5 s of quiet a
  countdown sends it. Speak again to add to it, edit it by hand to keep it until Enter, Esc to
  cancel the send (the text stays; in «ЦТ» that Esc does not close the window). Dictation stays
  on between messages until you stop it, the page closes, or 10 minutes pass without speech. In
  ЦУК and «Менеджмент» words said while the assistant answers wait in the field and are sent
  after the answer, behind the same countdown. A «Потрібне рішення» block can be answered by
  voice: «другий», «варіант три», «так» / «ні» highlight the choice and send it after the same
  countdown; for a text answer the words go into the block's own field. An «Анкета рішень» is
  answered on screen: dictation writes into the composer as usual, and what it sends replaces the
  form like a typed message.
- **In task popups.** «Диктувати» under the text of the task form — every place that creates or
  edits a Kermanych card (see [One task form](#one-task-form)) — and in the Jira / Linear / Plane
  issue editors. **⌥D** in the text toggles it. Each phrase is inserted at the caret
  when you pause; the field stays editable. «Зупинити» or ⌥D waits up to 5 s for the last
  phrase, submitting lets it land first, closing the popup drops it, a minute of silence stops
  it. One dictation per app: starting another stops the current one.
- **What is heard.** The agent's language («Мова спілкування агента», else the UI language);
  Whisper is primed with English technical terms. Noise below «Поріг шуму мікрофона» is not
  sent, nor is a lone click (the 🎤 press, a key) shorter than 200 ms of sound, and Whisper's
  inventions on a cough or silence («Дякую за перегляд!», «*coughs*», «Музика») are dropped.
  «еее» / «ммм» do not come through. No other clean-up — the text is what was heard.
- **With a voice conversation.** Dictation mutes a running Live conversation's microphone and
  unmutes it afterwards (a conversation you muted stays muted), so the agent never gets the
  dictated text twice.

## Agent map («Карта агентів»)

Every agent on this machine as one tree (spec: `docs/specs/2026-10-22-agent-map.md`):
workspace → project → session → its discussion / review branches and the subagents it
spawned → their nested subagents.

- **Opening it.** The «◈ Карта агентів» button at the top of the «Агенти» list, beside «Нова
  задача» (its right side counts the agents active on the whole machine), swaps the chat pane
  for the map, pressed while open; press it again to go back. It opens fitted to the project
  or workspace currently selected. ◈ in a session's header (shown once it has subagents)
  opens it on that session, unfolded.
- **What is on it.** Chips choose the buckets, the same as the «Агенти» tabs: «Агенти» by
  default, «Завершені» on demand; the choice is remembered (a choice saved before the three
  agent buckets merged reads as «Агенти»). A fork follows its parent's bucket, as in the
  tabs. The executor of a delegated task hangs under its author, and names its project when that is
  another one; with the author off the map it hangs under its own project. Researches and backlog
  cards are never on the map. A project with nothing under the chips is not drawn; projects outside
  any workspace you can see hang under «Без воркспейсу».
- **Reading it.** Dashed lines mean «belongs to», solid ones «spawned». A working agent has a
  breathing blue frame, and the path down to it flows. A session or subagent whose subtree
  has finished starts folded (▸ +N hidden); ▾/▸ under a card folds it by hand until the window
  closes. Scroll pans, pinch or ⌘-scroll zooms; ⤢ fits everything; a minimap sits in the
  corner.
- **Clicks.** A session card opens its chat (the map closes); so does any card in the list. A
  subagent card opens its transcript and figures in a drawer over the map. Esc closes the
  drawer, then the map.
- **«Посіпака».** Its sessions carry the minion mark, «потрібне рішення» when they wait for
  you, and «не потрібно» when the run found nothing to change. A strip above the map shows the
  minion on this machine — working N of its cap, the cards waiting, the activated projects — or
  why it is paused, with ⏸ / ▶. It is hidden while no project is activated here.
- **Limit.** Subagent trees live in the api's memory while the session is live: they survive
  a UI reload (the socket snapshot carries them) but not an api or app restart, «Завершити»
  or deleting the session. A subagent's transcript opens only while its session is live.

## Session browser

In the desktop app every session on «Агенти» has its own browser (specs:
`docs/specs/2026-10-05-embedded-browser.md`, `docs/specs/2026-10-08-session-browser-rework.md`,
`docs/specs/2026-11-03-session-browser-preview.md`). It is a real Chromium page. The agent of
that session drives the same page, and you watch it live. The branch's
[live preview](#live-preview) runs from the same tab. Only projects whose platform is Web or
«Не визначено» have it: a Back-end project shows no Браузер tab, runs no preview and gives its
agents no browser tools; a Mobile project gets the [«Пристрій» tab](#mobile-device-preview)
instead. Switching a project away from Web stops its web previews and closes its pages.

- **Where it is.** The **Браузер** tab of the session, or — with ◫ **Поруч із логом** in its
  toolbar — beside the Лог behind a draggable seam (the Браузер tab then disappears; ◫ again
  puts it back). While the agent is using the browser, a dot pulses on the tab and ◎ on the
  session's card on the board; a second dot shows the preview: green while it runs, red when it
  crashed or failed to start.
- **Toolbar.** ← → ↻ (✕ while loading), the address (a URL, `localhost:5173`, or words to
  search), the viewport (**За розміром панелі**, or a fixed width — 390 / 768 / 1280 / 1440;
  wider than the pane, the page is laid out at that width and drawn scaled, with the
  percentage shown), **◎ Вказати**, **Увійти як**, **Агент** (pause the agent's control), ⤤ open in the
  system browser, `</>` devtools, the magnifier for find in page. A narrow pane wraps it into
  two rows and drops the labels.
  Keys: <kbd>⌘L</kbd> address, <kbd>⌘F</kbd> find in page, <kbd>⌘R</kbd> reload (the page,
  not the app), <kbd>⌘[</kbd> / <kbd>⌘]</kbd> back / forward; <kbd>⌘W</kbd> and zoom keys do
  nothing in the page.
- **Discussion and review branches** get a plain browser: no preview row and no browser tools.
- **Point at a problem.** Press **◎ Вказати** and click an element (the click does not reach
  the page; <kbd>Shift</kbd>+click keeps picking; <kbd>Esc</kbd> cancels). Same-origin iframes
  work too. Each pick lands in a tray above the page with a cropped screenshot, its selector
  and — on a Vue, React ≤18 or Svelte dev build — the component file. Comment each, optionally
  add a general comment, then **Надіслати агенту** (or <kbd>⌘↵</kbd>): one message with the
  comments, page URL, frame, viewport and scroll, element position, selector, text, trimmed
  HTML and computed styles. A managed session gets the crops as images; a native session gets
  their file paths (under `$TMPDIR/kermanych-browser/`) and, like any helper, accepts the
  message only while idle — a refusal keeps the tray. The tray survives an app reload and belongs to the
  signed-in account.
- **Sign in as a test account.** The session browser keeps no saved passwords, so **Увійти як**
  offers the project's test accounts («Тестування» → «⚙ Налаштування тестування», the same
  list the QA runs use) as a bar of buttons above the page (spec:
  `docs/specs/2026-11-08-synergy-login-and-session-env.md`). The bar opens by itself when the page
  reaches the «Тестувальник» login path, and from the toolbar anywhere. A click types the account's
  login and password into the page's sign-in form (its first visible password field and the text
  field before it), with real key input so the app's masks and handlers run, and presses Enter. A
  page with no such form first goes to the login path on the same origin; with no login path set
  it says so. A tester run's own browser does not open the bar by itself: its agent signs in.
- **Who drives.** Click **Агент** to pause the agent: its browser tools, `preview_start` and
  `preview_stop` refuse until you click **Повернути**. The agent's page loads never take the
  keyboard from whatever you are typing in.
- **Page dialogs.** `alert` / `confirm` show as a bar above the page; you or the agent answer
  it (the agent's action reports the dialog). «Leave site?» is always allowed; `prompt()` is
  not supported by Electron.
- **Agent tools.** Agent and research sessions (managed and native agents, not discussion/review
  branches) get an MCP server `kermanych`: `browser_navigate` (no URL → the running preview),
  `browser_snapshot` (page outline with `e1`, `e2`… refs, same-origin iframes included),
  `browser_click` (refuses, naming the cover, when another element covers the target),
  `browser_type`, `browser_press`, `browser_hover`, `browser_select` (native `<select>`),
  `browser_history` (back / forward / reload), `browser_wait_for`, `browser_resize`,
  `browser_screenshot` (viewport, full page or one element; the image also shows in your
  conversation, see «Screenshots in the conversation» below; with `path` — a worktree-relative
  `.png` under `docs/`, for the tester flow or a file you asked for — it writes the image into
  the worktree and answers with the path instead of the image), `browser_upload`,
  `browser_dialog`, `browser_console` (console, failed / 4xx / 5xx requests, downloads,
  popups, blocked links), `browser_network` (the request log) and `browser_evaluate`. Agent
  sessions also get the preview tools (see [Live preview](#live-preview)). A «Тестувальник» run,
  though a review-like branch, gets the browser tools, the preview tools (acting on its doer's
  preview) and its own `report_qa_result`, `set_qa_checklist` and `browser_type_credential`
  (see «Тестувальник» below).
  claude shows them as `mcp__kermanych__browser_*`. Managed sessions get them on launch and
  resume; native ones via `claude --mcp-config <file>` (a per-session `0600` file) or a
  second `omp --hook`. The endpoint is `POST /api/browser/mcp` on the local API with a
  per-session bearer; a session's calls run one at a time (dialog, console, network and the
  preview tools answer at once). The same server also carries the findings tools
  `report_finding`, `list_findings` and `read_findings` (see «Agent findings» below), for a triage of
  findings also `triage_next` and `record_triage`, `delegate_task` or
  `report_delegation` (see «Delegated tasks» below), and `search_documentation` (see
  [Documentation index](#documentation-index)); a Back-end project's
  sessions get only those, a Mobile project's get the preview and device tools instead of the
  browser ones. An API started without the desktop app still hands the server out, but it lists
  no browser tools. Agent sessions of a project with a known git provider also get the pull
  request tools `open_pull_request`, `edit_pull_request`, `reply_to_review_comment`,
  `read_ci_log` and `attach_evidence` (see «Git providers» under «Base sync» below).
- **Screenshots in the conversation.** Every image a tool result carries — `browser_screenshot`,
  `device_screenshot`, a `read` of a PNG, a native claude session's screenshot — shows as a
  thumbnail under its tool row, open or closed; a click opens it full size, and ← / → walk the
  row's other shots. Live and after a restart alike: the images come from omp's own conversation
  file. Each is a file in `~/.kermanych/shots/<session id>/`, named by its content (never git,
  never the cloud), served by `GET /api/sessions/:id/shots/:name`, and deleted with the session; the
  startup sweep removes folders whose session is gone. The screenshot tools answer with
  `Screenshot id: <name>`, which `attach_evidence` takes (spec: `docs/specs/2026-12-18-agent-screenshots.md`).
- **The agent signs in itself.** When the project has test accounts («Тестування» → «⚙ Налаштування
  тестування»), agent and research sessions — and «Посіпака» runs — get `browser_type_credential`
  too (a Mobile project's agent: `device_type_credential`), and a «Test accounts» section of their
  managed system prompt lists the accounts' names, logins and notes and the sign-in page, never a
  password (spec: `docs/specs/2026-12-07-test-accounts-for-session-agent.md`; a native session gets
  the tool, and its errors name the configured accounts). The agent signs in
  to the preview on its own instead of asking you to: the tool types the value on the api side,
  into the project's shared browser, the same one **Увійти як** signs in to, and neither the
  transcript nor the tool result carries it. Since that sign-in is shared with you, the prompt
  forbids signing out of a sign-in the agent did not make or changing an account. With no accounts
  the tool is not listed, and the prompt tells the agent to say where you add them. The list is
  read when the session starts or resumes: accounts added later reach a running session on its
  next resume.
- **Cookies** are kept per project (Electron partition `persist:kermanych-browser-<projectId>`):
  sessions of one project share logins, projects do not. A «Тестувальник» run is the exception:
  its page lives in a temporary in-memory partition of its own (`kermanych-tester-<sessionId>`),
  starts signed out and is gone when the run is closed. The page's user agent carries no
  `Electron/` token. `target=_blank` links load in the same page; a `window.open` popup (an
  OAuth sign-in) opens as a small window of its own that keeps `window.opener` — yours to
  complete, the agent cannot drive it. `mailto:` / `tel:` open in the OS only from your own
  click. HTTP sign-in (basic auth) asks you in a dialog; a self-signed certificate is accepted
  for local hosts only; downloads go to your Downloads folder. Permission prompts (camera,
  location, …) are refused.
- **The browser sits above the app's own UI**, so while a menu or dialog is open it is
  replaced by a still frame of the page, and toasts move beside it. A failed load or a crashed
  page shows a panel with **Спробувати ще**. A hidden session browser keeps running while its
  agent uses it — the agent can work in it while you look elsewhere; one the agent has not
  touched for 2 minutes is paused (hidden and throttled) until you show it or the agent calls it
  again. **✕** beside «Браузер» on the tab (shown while a page is open) closes it and the tab
  stays; archiving the session closes it the same way. Otherwise at most 6 stay alive — the «Ресурси машини»
  limit when it is applied (3 on «Базова») — and none idle for 20 minutes. A closed one
  remembers its last address, and the empty tab offers **Відкрити знову**; the agent's
  `browser_navigate` opens a new page, its other browser tools refuse until then and name the
  last address. Finishing the session closes it for good; it is deleted with its session.

### Live preview

The branch's own app, run from the session directory (the worktree, or the main checkout of an
in-place session) on free ports, so you see the work in progress without touching your own dev
servers (spec: `docs/specs/2026-11-03-session-browser-preview.md`). Agent sessions of Web and
«Не визначено» projects have it in the **Браузер** tab, Mobile projects in the
[**Пристрій**](#mobile-device-preview) tab: a row under the toolbar shows its state
(не налаштоване / setup… / запускається `web`… / працює / впало / зупинене), the services and
their ports, ▶ / ◼, ↻ (restart), **Змінні**, **Логи** and, while the config is missing or broken,
**Доручити агенту**. A finished session has no worktree, so it has no preview.

- **The config is a file in the repository, `.kermanych/preview.json`**, read from the session
  directory, so it travels with the branch whose code it builds. Kermanych's own:

  ```json
  {
    "setup": "cd kermanych && pnpm install && pnpm --filter '@kermanych/ui^...' build",
    "services": [
      { "name": "api", "command": "cd kermanych && pnpm --filter @kermanych/api start",
        "env": { "KERMANYCH_DB": "${PREVIEW_DIR}/kermanych.sqlite", "KERMANYCH_SEED": "1",
                 "KERMANYCH_SKILLS_HOME": "${PREVIEW_DIR}/home",
                 "KERMANYCH_PREVIEW": "1", "KERMANYCH_PREVIEW_WEB_PORT": "${PORT_WEB}" } },
      { "name": "web", "open": true, "command": "cd kermanych && pnpm --filter @kermanych/ui exec quasar dev",
        "env": { "VITE_API_BASE": "http://localhost:${PORT_API}/api", "VITE_KERMANYCH_PREVIEW": "1" } }
    ]
  }
  ```

  Its api keeps its database and everything else of `~/.kermanych` (dictation models, screenshots,
  schedules, …) in the preview's own directory, and accepts requests only from the preview's page.

  - `setup` (optional) runs before the services on every start, so it must be idempotent; it
    has 20 minutes.
  - `services` start in order; each gets 5 minutes to accept a connection on its `PORT` before
    the next one starts. Exactly one has `"open": true`: the page the browser opens. It also
    counts as ready when it prints a `http://localhost:<port>` URL whose port accepts, for dev
    servers that ignore `PORT`.
  - Every step gets `PORT_<NAME>` for every service (`web-app` → `PORT_WEB_APP`) and
    `PREVIEW_DIR`, a temp directory of the session (`$TMPDIR/kermanych-preview/<sessionId>/`,
    deleted when the session is finished or deleted); each service also gets its own `PORT`.
    `${VAR}` in `env` expands only these names, and they cannot be overridden.
  - Every step also gets the session directory's `.env` as environment variables, below the
    names above and a service's `env` (see **Змінні**).
  - A missing or invalid file shows in the row with the exact field. **Доручити агенту** sends
    the session's agent a Kermanych prompt with the default skill `preview-config` (override it
    like any skill): it writes the file, tries it and commits it with its work.
- **Starting.** ▶ in the row, **Запустити превʼю** on the empty page, or the agent's
  `preview_start`. Once it runs, the page opens it; a restart keeps the page's path on the new
  port, so `/settings` stays `/settings`. **Логи** opens a panel under the page with one tab per
  step (the last 2 000 lines each); after a failure it opens by itself on the failed step.
- **Змінні** opens the same panel on the session directory's `.env`, in the table of the project
  settings → «Змінні середовища» (spec: `docs/specs/2026-11-04-session-env-and-tester-preview-gate.md`).
  This is how a session picks its back end: the front end's own variable (`NEXT_PUBLIC_API_URL`,
  `VITE_API_BASE`, …) set for this worktree only. A new session starts from the project's `.env`,
  which Kermanych copies into its worktree; an in-place session edits the project's `.env` itself.
  Kermanych reads `.env` on every start and passes it to every step as environment variables, so a
  dev server that reads only `process.env` sees it too (Quasar app-vite 1's `build.env`, a plain
  Node server). A save under a running preview offers ↻ to apply it; nothing restarts by itself.
  A key is not passed when `.env.local`, `.env.development(.local)` or `.env.dev(.local)` also sets
  it, when its value refers to another variable (`$`), or when it is `NODE_ENV`: Next.js, Vite and
  Quasar read those files and expand those values themselves, and a passed variable would override
  them. So a key also set in `.env.local` keeps that value. A «Тестувальник» run uses the preview of
  the session it tests, values included.
- **Stopping.** ◼, the agent's `preview_stop`, or by itself on «Завершити», closing a merged
  session, deleting or archiving the session, a switch of the project to a platform the preview
  does not fit (a web preview on Back-end or Mobile, a device preview off Mobile), and
  quitting the app. Stopping the agent and closing the page (✕) do not stop it. A step that exits
  while the preview runs stops the rest and the row shows «Впало» with its exit code; nothing
  restarts by itself, and the page stays where it was. After an app restart the empty page
  offers **Запустити превʼю** instead of the dead address.
- **Agent tools** (agent sessions only): `preview_start` (`restart` optional; waits up to 60 s,
  and on a failure returns the step and its last log lines), `preview_status` (`wait` up to
  60 s), `preview_stop`, `preview_logs` (`step`, `lines`). Nothing tells the agent to use them
  by itself: ask it, or put it in a project skill.
- **Not limited.** Previews have no cap: each one runs until it is stopped.
- **The web build** has no embedded page. Its Браузер tab keeps the row and the logs, ▶ opens
  the preview in a new tab, and ⤤ opens it again.
- **API.** `GET` / `POST` (`{ restart?, platform?, base? }`) / `DELETE /api/sessions/:id/preview`,
  `GET /api/sessions/:id/preview/logs?step=&since=`, `POST /api/sessions/:id/preview/configure`,
  `GET` / `PUT` (`{ set?, remove? }`) `/api/sessions/:id/env`,
  `POST /api/sessions/:id/preview/app` (`{ action: "launch" | "terminate" | "restart" }`, Mobile);
  the state is pushed on the socket (`preview_update`, and `previews` in the snapshot).

### Mobile device preview

A Mobile project's agent sessions get a **Пристрій** tab in place of «Браузер» (spec:
`docs/specs/2026-11-03-mobile-device-preview.md`): the live preview boots the session's own copy
of an iOS Simulator or an Android Virtual Device without a window, installs the branch's app on
it and shows the screen live in the tab, in the desktop app and the web build alike.

- **Prerequisites.** Kermanych finds, and never installs: Xcode (`xcode-select -p`) for iOS, the
  Android SDK (`ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then `~/Library/Android/sdk` on macOS or `~/Android/Sdk` on Linux) with the
  emulator and `adb` for Android. A missing one shows in the tab with what to install. iOS runs on
  Apple Silicon only: the screen and input go through [serve-sim](https://github.com/EvanBacon/serve-sim),
  pinned in the api's dependencies; `KERMANYCH_SERVE_SIM=/path/to/serve-sim` uses another copy
  (for an Xcode update that breaks the pinned one). Android uses the emulator's own gRPC API.
- **The config** is a `device` block in `.kermanych/preview.json`:

  ```json
  {
    "setup": "flutter pub get",
    "services": [{ "name": "app", "device": true, "command": "flutter run -d $DEVICE_ID" }],
    "device": { "ios": { "app": "com.acme.app" }, "android": { "app": "com.acme.app" } }
  }
  ```

  - `device.ios` / `device.android`: `app` is the bundle id or package; `install` (optional) is a
    command that builds and installs it and must exit 0 within 20 minutes, after which Kermanych
    launches `app`.
  - A service with `"device": true` installs and launches the app itself and keeps running
    (`flutter run`); it is ready once the app's process runs (20 minutes). It and `install` are
    mutually exclusive. With a `device` block `services` may be empty, and no service may have
    `"open": true`.
  - Every step also gets `DEVICE_ID` (the simulator UDID or `emulator-<port>`),
    `DEVICE_PLATFORM` (`ios` / `android`) and, on Android, `ANDROID_SERIAL`.
  - A Mobile project's file without a `device` block, or a `device` block in any other project,
    is shown as invalid. The `preview-config` skill behind **Доручити агенту** covers Flutter,
    Expo / React Native and native builds, and hot reload (`kill -USR1` of `flutter run`).
- **Steps:** `device` (copy and boot) → `setup` → services → `install` → launch → **Працює**. The
  screen shows as soon as the device has booted, so the build and install are visible.
- **The session's device.** The first start copies the base device (APFS copy-on-write:
  `simctl clone`, or a clone of the `.avd` directory) into `kermanych-<sessionId>`; the copy keeps
  the base's sign-ins and apps and lives until «Завершити» or delete (archive keeps it). ◼ shuts
  it down and keeps its data; ↻ keeps it running and re-runs `setup`, the services, `install` and
  the launch. Kermanych shuts every device down when it quits; orphan copies are deleted at api
  start.
- **Choosing the device.** The toolbar's picker lists this machine's simulators and AVDs; the
  choice is kept per project on this machine only. Without one, iOS takes the first iPhone of
  the newest runtime and Android the first AVD by name. A session with a copy keeps its base;
  choosing another base or platform in its picker asks first, then deletes the copy and makes a
  new one. A booted base simulator or a running base AVD (Android Studio) cannot be copied: the
  start says which to close.
- **Using it.** Click = tap, drag = a live touch, wheel = scroll, typing while the screen has
  focus (non-ASCII goes through the device clipboard and a paste). The toolbar has Home, Back and
  Recents (Android), rotate, a PNG screenshot, **◎ Вказати** (the accessibility element under the
  click with a crop, into the same picks tray as the browser) and **Агент** (pause the agent's
  device and preview tools).
- **The app exits** (a crash, or closed): the row turns red with «Застосунок впав» and
  **Запустити застосунок**; the services and the device keep running. The device's own exit, or a
  crashed service, stops everything.
- **Agent tools** (agent sessions of Mobile projects, in both builds): `device_snapshot` (the
  accessibility tree with `e1`… refs, in points on iOS and pixels on Android), `device_screenshot`
  (`path` as for `browser_screenshot`), `device_tap` (ref, label / id or `x,y`; a stale ref is
  refused), `device_swipe`, `device_type`, `device_press`, `device_wait_for`, `device_open_url`,
  `device_app` (launch / terminate / restart) and `device_rotate`; `preview_start` takes
  `platform`, and `preview_logs` has the step `device` (the app's log).
- **«Тестувальник».** A tester run drives this session's device with the same tools and locks the
  doer out of it until the run ends; its first start clears the app's data
  (see [«Тестувальник»](#тестувальник-qa-runs)).
- **Not limited.** Devices have no cap; each costs about 2–3 GB of RAM while booted.
- **API.** `GET /api/sessions/:id/device`, `PUT /api/projects/:id/device-choice`,
  `PUT /api/sessions/:id/device/pause`, `POST /api/sessions/:id/device/pick`,
  `GET /api/sessions/:id/device/screenshot`, and the `/device` socket.io namespace (`watch`,
  `unwatch`, `input`, `frame`), authenticated like `/terminal`.

## Git accounts («Git-акаунти»)

Instead of a `GIT_TOKEN` per project, a person can sign in to GitHub, gitlab.com or Bitbucket Cloud
once on this machine, and every project of that provider without a `GIT_TOKEN` works with the
account (spec: `docs/specs/2026-12-22-git-account-sign-in.md`). `GIT_TOKEN` keeps working exactly as
before.

- **Where.** Налаштування → «Git-акаунти»: one row per provider — «Увійти»,
  «Підключено як @login · Відключити», or «Потрібно увійти знову» when the host stopped accepting
  the account's refresh token. The project wizard's first step offers the same sign-in.
- **How each one signs in.**
  - **GitHub** — Kermanych's GitHub App «Kermanych Git». Kermanych opens `github.com/login/device`
    and shows a code to enter there (GitHub's device flow): no secret is involved anywhere. The
    App reaches only repositories where it is installed: an organisation's admin installs it once
    (all or selected repositories) at <https://github.com/apps/kermanych-git>; a member who is not
    an admin sends the admin a request from the same page. On a repository of a personal account
    only that account's owner can install it: a collaborator signs in fine but gets a 403 («Write
    access to repository not granted») until the owner does. Its token lives 8 hours, the refresh
    token 6 months. Permissions: Contents, Pull requests and Workflows read/write; Checks, Actions,
    Commit statuses and Metadata read.
  - **gitlab.com** — the application «Kermanych» (scope `api`), through the desktop app's loopback
    `http://localhost:53170/callback` with PKCE, no secret. A self-managed GitLab server keeps
    `GIT_TOKEN`. Token: 2 hours.
  - **Bitbucket Cloud** — the OAuth client «Kermanych Git», through the same loopback. Bitbucket
    trades the code and renews the token only with the client's secret, so those two steps go
    through the Edge Function `git-oauth` (`supabase/functions/git-oauth`), the only holder of the
    secret; it needs a signed-in Kermanych user and keeps and logs no token. Token: 2 hours; an
    unused refresh token expires after 3 months.

  gitlab.com and Bitbucket sign in only in the desktop app (the browser build has no loopback).
- **Which token a project uses.** Its own `GIT_TOKEN` when it has one, always. Otherwise the
  connected account of its provider, when its remote is on github.com, gitlab.com or bitbucket.org
  (an https remote by its exact host; a remote Kermanych cannot read as a repository there gets no
  account).
  Otherwise nothing, as before (a GitHub project's PR tools still fall back to `gh auth token`).
  Nothing switches by itself: to move a project to the account, remove its `GIT_TOKEN` in the
  project's settings → «Git». That pane says what the project works with now — `GIT_TOKEN`, the
  account (@login), or nothing — and, for a GitHub repository the App cannot see, links the App's
  install page.
- **Tokens stay on this machine**, in the registry SQLite (`git_accounts`), never in the cloud and
  never in `.env`. They are not encrypted there: the file's access permissions are their only
  protection, so whoever can read the file has the tokens. The app's log masks them, refresh tokens
  included. Every use renews a token that expires within 5 minutes first; one renewal at a
  time per account, because each host replaces the refresh token on use. «Відключити» forgets them
  here; revoking the access itself is done on the host (GitHub → Settings → Applications, GitLab →
  Preferences → Applications, Bitbucket → Personal settings → App authorizations).
- **Agents ask for the token at each git call.** A session's repository on the account gets a
  credential helper scoped to its https `origin` that asks the local API
  (`GET /api/git/credential?project=<id>` with the session's own bearer) for the current token, so a
  session that outlives a token keeps pushing. The token is never in the agent's environment. An
  agent that asks for it itself (`git credential fill`) sees a placeholder, with one limit after a
  renewal: [Secrets under lock](#secrets-under-lock-секрети-під-замком).
  Native sessions (Claude Code, Codex) of such a project get the same helper;
  native sessions of a `GIT_TOKEN` project keep the machine's credentials as before.
- **«Петля після ПР» sees every check.** A GitHub App token may read check runs, so the loop reads
  the checks of every GitHub App, not only GitHub Actions.

Routes: `GET /api/git-accounts`, `POST /api/git-accounts/github/device`,
`POST /api/git-accounts/github/device/poll`, `POST /api/git-accounts/:provider/authorize` and
`PUT /api/git-accounts/:provider` (`{ code }`, gitlab and bitbucket), `DELETE /api/git-accounts/:provider`,
`GET /api/projects/:id/git-source`. The wizard's `POST /api/git-host/token-check`, `/api/git-host/repos`,
`/api/git/remote-head` and `/api/git/clone` take `{ provider, account: true }` instead of a token.
The last two accept it only for an `https://` URL on the provider's own host, and answer any other
URL with 400 `git_account_host_mismatch`; the wizard reads such a URL without credentials, like a
public repository.

**Setting it up on another Supabase project** (the team's already has it): the three registrations
are Kermanych's own and their public ids are compiled in (`GIT_APPS` in
`packages/cloud/src/git-apps.ts`); deploy the function and give it the Bitbucket client's secret:

```bash
supabase secrets set BITBUCKET_GIT_CLIENT_ID=<key> BITBUCKET_GIT_SECRET=<secret>
supabase functions deploy git-oauth
```

Locally both go into `supabase/functions/.env` (see `.env.example`).

## Secrets under lock («Секрети під замком»)

Kermanych puts secrets within the agent's reach itself: the carried `.env`, the project's
`GIT_TOKEN` or the token of the connected Git account, the variables its MCP servers take, its test
accounts. Each of them reaches the model only as an omp placeholder (`$$SEC1$$` in omp 19.9), even
when the agent runs `cat .env`. A command that uses the placeholder still gets the real value. Specs:
`docs/specs/2026-12-16-session-secrets.md`, `docs/specs/2026-12-31-mask-git-account-token.md`.

- **Every omp session Kermanych starts** (agents, chats, discussions, reviews, testers, «Синергія»)
  runs with omp's `secrets.enabled: "on"`, set through a `--config` overlay
  (`~/.kermanych/secrets/secrets-on.config.yml`). So does a scheduled run that has no project.
  omp then also hides secret-named variables of its own environment and credential-shaped tokens
  (GitHub, GitLab, OpenAI, Anthropic, AWS, Stripe, JWT, PEM keys and others).
- **The session's list is `.omp/secrets.yml` in the folder the agent starts in.** For a single
  repository that is its worktree, for several repositories the session folder, and for a chat the
  project's checkout. The list is rewritten at every start of the agent. It holds:
  - every value of a variable whose name ends in `KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `PASS`,
    `PWD`, `AUTH`, `CREDENTIAL`, `PRIVATE` or `OAUTH`, in each of the project's carried files;
  - the password of every connection URL in those files (`mongodb+srv://user:password@…`);
  - every variable a server in the project's MCP files takes;
  - the project's `GIT_TOKEN`;
  - without one, the current token of the connected Git account the repository works through
    ([Git accounts](#git-accounts-git-акаунти)), as `git-account:<provider>`;
  - the passwords of the project's test accounts;
  - for a research chat, a «Розслідування» or a «Перенесення фічі», the same secrets of the
    carried files (and MCP variables) of every other bound project of the workspace, whose
    checkouts its prompt lets it read. Their tokens get no credential helper, and their test
    accounts are not listed: neither is within that agent's reach.

  omp ignores values shorter than 8 characters, so Kermanych does not list them. Two more kinds of
  value stay unhidden, because omp would replace them in every file, path and URL the model reads
  (and in a tool's allowed values, such as `browser_type_credential`'s `field: password`):
  - a value that a tracked file of any of the session's repositories already contains, other
    than its carried files (`git grep -F`): hiding it protects nothing;
  - a weak one: at most 11 characters of letters only or digits only (`password`, `12345678`).

  The file is readable by its owner only and goes into the repository's `info/exclude`, so it
  never reaches a commit. When the folder already has an `.omp/secrets.yml` that Kermanych did not
  write, that file is left as it is.
- **git authenticates without the token in the conversation.** For each repository of the session
  whose project has a `GIT_TOKEN` and an https `origin`, the agent's environment gives git a
  credential helper scoped to that `origin`. It answers with the token and the provider's username.
  A plain `git push` or `git fetch` is then the project's account. A project without a token on a
  connected Git account gets a helper that asks the API for the account's current token instead
  ([Git accounts](#git-accounts-git-акаунти)). Other remotes, an ssh `origin` and a project with
  neither keep the machine's own credentials. The prompts of «Створити ПР»,
  «Закоміти», the base sync and «Петля після ПР» no longer tell the agent to read `GIT_TOKEN`.
- **A Git account's token renewed while the agent runs is hidden from the agent's next start on.**
  Such a token lives 2–8 hours, and omp reads the list only when it starts. Until then a new
  gitlab.com or Bitbucket token would reach the model as is if the agent printed it; omp recognises
  GitHub's by their shape. Kermanych does not restart a running agent for this.
- **The card shows it.** A lock with a number in the session card's marks row counts the hidden
  values; its tooltip names them (`GIT_TOKEN`, `git-account:github`, `DB_ATLAS_URI:password`,
  `tester:<account>`) and never shows a value. It also names each value left unhidden and why:
  «є в коді» (already in the code) or «слабкий пароль» (weak password — change it). The mark
  appears once the agent has started since the app launched.
- **Not covered:** native sessions (Claude Code, Codex in their own terminal), the Менеджмент chat
  and other helper calls. omp's own session files (`~/.omp/agent/sessions`) of a covered session
  keep the placeholders, not the values.

## Worktree setup («Підготовка worktree»)

A new worktree gets the branch's files and the project's `carryFiles`, but no `node_modules`,
generated files or built packages. A project can have Kermanych prepare each new worktree before
the agent starts, and clean it up before it is removed (spec:
`docs/specs/2026-12-02-worktree-setup.md`). Without the file nothing changes.

- **The config is a file in the repository, `.kermanych/worktree.json`**, read from the worktree
  itself, so it travels with the branch like `preview.json`. When either file is a symlink out of the
  repository, its text is not given to an agent: the setup card's agent is told there is none, and the
  error of an invalid one does not quote it. Its commands still run. Kermanych's own:

  ```json
  { "setup": "cd kermanych && pnpm install" }
  ```

  - `setup` (optional) runs through `sh -c` in the worktree. It must exit 0 within
    `timeoutMinutes` (optional, 1–60, default 10) and be idempotent: it runs again after an app
    restart and on «Запустити ще раз».
  - `teardown` (optional) runs before the worktree is removed, with 2 minutes. It must cope
    with a tree that was never prepared.
  - Both get `KERMANYCH_ROOT_PATH` (the project's main checkout), `KERMANYCH_WORKTREE_PATH`,
    `KERMANYCH_BRANCH`, and the worktree's `.env` by the preview's rules (keys also set in
    `.env.local` and similar files, values with `$`, and `NODE_ENV` are left out).
- **When it runs.** Every time Kermanych creates a worktree, after `carryFiles` and before the
  agent's first prompt: board cards, «Посіпака», «Розклад», a research promoted to an agent,
  «Синергія», native sessions, and a reopened session (whose next message waits for it).
  In-place sessions, «Тестувальник», discussions and reviews make no worktree and run none.
  «Тестування»'s testing copies run no setup either: before every run the copy's preview
  `setup` installs what it needs; their `teardown` still runs when a copy is removed.
  The launch answers at once; the session stays «в черзі» while setup runs. Setup takes no
  agent slot: the session keeps its place in the slot queue and starts once both the setup has
  ended and a slot is free.
- **Multi-repo sessions** prepare every worktree in one run, one after another, in the order of
  the card's repositories: each repository's `setup` from its own worktree's file, in that
  worktree, with its own checkout as `KERMANYCH_ROOT_PATH` and its own `.env` and
  `timeoutMinutes`. A repository without `setup` is skipped. The run stops at the first failure;
  the log heads each part `── <project> ──`, and the stage's tooltip, the notice and the agent's
  paragraph name the repository that failed. «Налаштувати» is about the card's first repository.
- **What you see.** The status line gets a «Підготовка» stage between «Задача» and «Агент»
  (only for sessions that ran a setup): spinner with the time, ✓ with the duration, or ✗ with
  `код N` / `тайм-аут`. A click opens its panel: the command, the duration, the exit code and the
  live log (the last 2 000 lines, kept across restarts in `~/.kermanych/worktree-setup/`).
  «Запустити ще раз» is in the panel and, after a failure, on the right of the line. It is
  refused while the agent's turn runs (`thinking` / `tool`); a message sent while setup runs
  waits for it («чекає на підготовку worktree»).
- **A failure never stops the agent.** The log gets «Підготовка worktree впала» with the
  output's last lines, and the agent's next prompt opens with the command, the reason and the
  last 30 lines, asking it to fix the setup or the environment first. A native session's TUI
  gets the same paragraph in its first prompt (the one more thing Kermanych adds there besides
  «Глибокий аналіз»); its log takes no notice, the ✗ stage shows it. An invalid file counts as a
  failure that names the field.
- **Teardown** runs before every removal: «Завершити», «Закрити задачу», deleting a session,
  a finished scheduled run, the startup cleanup, and a failed launch's rollback. A teardown that
  fails or runs out of time is logged by the api (`[worktree] teardown of … failed`) and the
  tree is removed anyway.
- **Per project: the project settings → «Файли сесії»** (spec:
  `docs/specs/2026-12-03-project-worktree-setup.md`). The «Підготовка worktree» block shows the
  file as a new worktree would get it: read with `git show` from the ref a launch forks from
  (`origin/<default branch>` after the same bounded fetch, or the local branch when it already
  holds origin's; the last fetch's state when origin does not answer). It reads «не налаштовано»
  (with the preview's `setup` as «Основа з preview.json», when `.kermanych/preview.json` has
  one), «налаштовується» (the open setup card, its session and PR), «з помилкою» (the field) or
  the `setup` command. **Налаштувати** / **Виправити** / **Змінити** (marked «ШІ») file a visible
  `chore` card «Налаштувати підготовку worktree» (`tasks.kind = worktree-setup`, branch
  `chore/worktree-setup`) and launch it at once. Its agent gets its own instruction instead of the
  card text: the base's state, the preview's `setup` as a starting point, the `worktree-config`
  skill, and the rule to commit only `.kermanych/worktree.json` and leave the PR to the operator
  («Створити ПР»). While that card is open (any status but merged or stopped) a second launch is
  refused; «Посіпака» never takes it.
- **«Сесія» tab.** The `WORKTREE` row says whether the worktree's file has a `setup`. Without one,
  or with an invalid file, **Налаштувати для проєкту** launches the project-level card above, and
  **У цій сесії** sends the session's agent a Kermanych prompt with the default skill
  `worktree-config` (override it like any skill): it writes the file, tries the command and
  commits it with its work. While the project's setup card is open the row links to it instead;
  when the base already has a `setup` this branch forked before, the row says to merge the base.
  When the agent of a worktree that ran no setup installs the dependencies itself (`npm ci`,
  `pnpm install`, `yarn`, `bun install`, `pip install -r`, `uv sync`, `poetry install`,
  `bundle install`, `composer install`) or borrows `node_modules` from the main checkout, the
  first such command shows under the row with its ordinal and time (`Session.selfInstall`; managed
  and native sessions alike, from the update on).
- **API.** `GET /api/sessions/:id/worktree-setup` (the file's state and the latest run),
  `GET /api/sessions/:id/worktree-setup/logs?since=`, `POST /api/sessions/:id/worktree-setup`
  (run again), `POST /api/sessions/:id/worktree-setup/configure`; the run rides the session
  (`worktreeSetup`) on the socket. Per project: `GET /api/projects/:id/worktree-setup`
  (`ProjectWorktreeSetup`) and `POST /api/projects/:id/worktree-setup/configure` (the launched
  session; `worktree_setup_card_open` while the card is open).

## Design folders (`docs/design/`)

A screen design is a **prototype built on the project's own UI kit with fixtures** plus a folder
that people and implementing agents read (spec: `docs/specs/2026-10-29-design-tab.md`). Any agent
session asked to design a screen follows the default skill `design-spec`: kit components only (a
missing one is a kit gap in the README), one dev-only route per screen
(`/__design/<design>/<screen>`), every state (data, empty, loading, error, long content, narrow),
and screenshots that are never files in the repository: you see each one in the conversation, and
the agent marks the accepted ones with `attach_evidence`, so the design's pull request carries them
(spec: `docs/specs/2026-12-18-agent-screenshots.md`). The «Дизайн» tab that ran such sessions
is gone: prototyping on the live app is «Синергія» below (spec:
`docs/specs/2026-11-09-merge-design-into-synergy.md`).

- **The folder.** `docs/design/YYYY-MM-DD-<topic>/README.md` (purpose, references, screens,
  states with their screenshots' captions, decisions, open questions, acceptance criteria,
  prototype files and routes, kit gaps). A folder made before 2026-12-18 may also keep
  `screens/<screen>-<state>@<width>.png`. The prototype code stays in the app's source; the task
  that implements the screen turns it into the real one and deletes it.
- **From design to implementation.** «Задача →» on a design's README in the session's
  «Документація» tab creates a card in the same project by default, with the README as the
  description and the design session's marked screenshots (then an older folder's `screens/`)
  attached as card images. A file of `screens/` that is really a symlink out of the repository, or
  to something that is not an image, is not attached: the form names it and the reason, and the
  README and the other images stay. An agent working from such a card follows the default skill
  `implement-from-design`: read the README and the card's images, reuse the prototype, build
  every state, compare and mark its own screenshots, delete the prototype.

## Prototyping («Синергія»)

The «Синергія» tab, right after «Дошка», is for building a feature by talking to the running
app: «прибери кнопку», «перемісти ліворуч», «перенеси пункт меню в іншу секцію», «додай сторінку
зі списком замовлень», by text, by dictation and with «◎ Вказати». Each change should land in seconds;
when the result is right, «Імплементувати» hands it to a regular agent, or «Задача →» files it as
a card for later or for a teammate (specs: `docs/specs/2026-11-06-synergy.md`,
`docs/specs/2026-11-09-merge-design-into-synergy.md`).

- **Starting.** «+ Нова фіча» asks for an optional topic; «+ Змінити сторінку» for the start
  path (e.g. `/users/42`). Both take the base branch, the model and the effort; the model defaults
  to `claude-sonnet-5-5` with effort `low` (the project default when this machine's catalogue
  lacks it), and the form remembers your last choice. No card is filed. The session runs on a
  `synergy/<slug>` branch in its own worktree; its [live preview](#live-preview) starts at once
  and opens on the start path. The agent sits idle until your first request. References (images,
  links to sites or mockups) go with a request: paste or attach images in the composer, paste links
  into the text.
- **Why it is fast.** The agent edits the real app code and the dev server's hot reload shows it.
  It runs with `read`, `edit`, `write`, `grep`, `glob` and the session browser / preview tools
  only (no shell, no subagents, no LSP), with no skills and no documentation policy, under the
  editable `synergy` instruction in «ШІ-команда → Агенти»: one change per request, frontend only
  (missing data is hardcoded and marked `synergy-mock`), no tests, checks, docs or commits, no
  questions. Synergy sessions never wait for an agent slot.
- **Requests.** Every request carries the preview's current address and the picks in the tray
  (then the tray empties), whether typed, sent with «Надіслати агенту» or
  [dictated](#voice-dictation-диктування) with 🎤, so «оце перемісти ліворуч» after a ◎ pick
  reaches the agent with the element. «Синергія» has no voice conversation, only dictation.
- **Steps.** After every turn that changed files, Kermanych commits the worktree itself
  (`synergy: <request>`, `--no-verify`, no model call). The strip under the browser lists the
  steps from «Початок»; «Повернутися сюди» brings a step's files back as a new commit
  (`synergy: повернуто до кроку N`), so nothing is lost and you can go back and forth.
- **«Імплементувати»** files a card on the board with the brief (the start page and your
  requests in order, without rolled-back steps) and turns the session into an ordinary agent in
  the same worktree: a fresh conversation on the project's default model, opened by the editable
  `synergy-implement` instruction: read `git diff <base>...HEAD` and every `synergy-mock`, keep
  what you saw, build the backend, tests, i18n and docs. The session moves to «Агенти»; PR and
  «Завершити» work as for any agent.
- **«Задача →»** hands the prototype over without starting the work now. It opens the task form
  filled in for you: the title is the session name, the description is the same brief (editable,
  with «Диктувати»), the assignee is nobody unless you pick a teammate or yourself, and the images
  are taken by Kermanych itself in the session browser: the start page and every page a surviving
  request was made on, at most 6, at the pane's width (the pane visibly walks them and comes
  back; each shot can be left out). There is no «Запустити» — «Імплементувати» does that. Nothing
  happens until «Створити», which then pushes the
  `synergy/<slug>` branch to origin (the project's `GIT_TOKEN` for an https origin, else this
  machine's credentials), files the card in the same project (`tasks.synergy_branch` names the
  branch, `tasks.branch` keeps the base, migration `20261109100000_task_synergy_branch.sql`) and
  closes the session like «Відкинути»; the branch stays on origin. Whoever launches the card, on
  any machine, continues that branch in a worktree with the `synergy-implement` instruction around
  the card's text, and the PR targets the base. Such a card always runs in «Керманич», and
  «Посіпака» never takes it. A refused push files nothing; a failed card or close keeps the session
  and «Створити» can be pressed again without a second card.
- **«Відкинути»** deletes the session: the agent, the preview, the worktree and the local branch.
- **Marks.** A prototype does not mark the project's sidebar row, the Dock icon or «Пульт»: its
  state (working, failed) is on its card in the «Синергія» rail. After «Імплементувати» it counts
  like any agent.
- **Limits.** Desktop app only (the session browser), and only for projects whose platform has a
  browser.
- **API.** `POST /api/sessions/synergy`, `GET /api/sessions/:id/synergy/steps`,
  `POST /api/sessions/:id/synergy/restore`, `POST /api/sessions/:id/synergy/implement`,
  `GET /api/sessions/:id/synergy/screens`, `POST /api/sessions/:id/synergy/push`, and the
  `synergy_steps` socket event.

## Monorepo layout

pnpm workspaces (`packages/*`, `apps/*`):

- **`packages/core`** — framework-agnostic domain logic: worktrees, the
  SQLite registry, RPC frame handling, session status. Unit-tested with
  vitest.
- **`packages/cloud`** — the Supabase client and the typed cloud surface (auth,
  workspaces, projects, membership, tasks, Realtime) shared by the API and the
  UI. Its RLS/trigger suite runs against a real local stack; see above.
- **`packages/tokens`** — the design tokens (colors, spacing, type) shared by
  the UI, generated from the design system.
- **`apps/api`** — the NestJS application: REST + WebSocket surface, session
  supervision, and the `omp` RPC bridge.
- **`apps/ui`** — the Quasar/Vue 3 dashboard.
- **`apps/remote`** — the «Пульт» phone client (Vue 3 + Vite, a web app the api serves
  through `tailscale serve`).

## Design

The visual source of truth lives in [`design/`](./design/):

- `design/design-system.html` — the rendered design system (colors, type,
  components). Open it in a browser.
- `design/design-v01.html` — an earlier full-screen design reference.
- `design/icon-prompt.svg` — the app-icon mark ("Промпт"): a `>` prompt
  chevron plus an input cursor. Regenerate the whole favicon/Electron icon
  set from it with `python3 scripts/gen-icons.py` (stdlib only; the macOS
  `.icns` step needs `iconutil`).

These HTML files are historical. New screen designs land in `docs/design/` (see «Design
folders» above).

Custom `K*` components implement this look; Quasar is used only for the
framework, layout, build, and state plumbing.

### Async states

Every wait in the UI must be visible, and nothing may look empty while it is still loading.
An async operation without feedback reads as a bug or a frozen app. Spec:
`docs/specs/2026-10-21-async-feedback.md`. The primitives live in `apps/ui/src`:

- **An action the operator starts** (click, Enter, ⌘ shortcut, menu item) goes through
  `useAsyncAction(fn)` (`composables/useAsyncAction.ts`), or `useKeyedAction` for per-row
  actions. Bind `busy` to the control's `:loading`. `KBtn`, `KIconButton`, `KSelect`,
  `KChipSelect`, `KCheckbox`, `KToggle` and `KSplitButton` all take `loading`: a spinner, a
  disabled control and `aria-busy`. `run` ignores a second press while the first is running,
  counts as foreground work for the top progress bar, and turns a failure into an error toast
  (or `onError`, when a modal renders the error itself). Never `void api.x()` or
  `.catch(() => {})` in a click handler.
- **Data that has not arrived** renders `KSkeleton` through `useLoadPhase(notLoaded)`. The
  skeleton appears after 150 ms and, once shown, stays at least 300 ms. Before that the area is
  blank. An empty-state text («Немає …», «Порожньо») renders only once the data for the
  current scope has loaded: keep «not loaded» (`undefined`) apart from «empty» (`[]`).
- **Switching workspace or project** clears the dependent state at once and shows the
  skeleton. Late replies for the previous scope are dropped. A refresh within the same scope
  keeps the data on screen.
- **Save-on-change controls** (a select, checkbox or chip that writes on change) use
  `useOptimisticValue`. The picked value shows at once, the control spins and is locked, and a
  failure rolls back with a toast.
- **Results that arrive with a socket or realtime echo** (stop, delete, archive, fork, rename,
  moving a ticket) mark the entity in `usePending()` (`stores/pending.ts`) until the store shows
  the result, for at most 15 s. Cards take `pending`, and every action on a pending entity is
  blocked, menu items and ⌘ shortcuts included.
- **Modals.** A short operation keeps the modal open and `persistent` while it runs, with
  `:loading` on the primary button. The modal closes only on success, and the error shows
  inside it. A long operation (creating a pull request) closes the modal and shows progress on
  the entity instead.
- **The top progress bar** (`KProgressBar`, `stores/activity.ts`) shows only foreground work:
  actions and the loads the operator triggered (`activity.trackLoad`). It appears after 300 ms.
  Polling, tickers, reconcile and realtime never light it.
- **Composer.** A sent message shows at once in the log as a muted «надсилаю…» bubble until
  the transcript records it (`orchestrator.outgoing`). A failed send returns the text and the
  images to the composer.

The `#/kit` gallery shows each of these states live.

### Drafts

Text you typed and did not send stays where you typed it, the way Slack keeps a draft per
channel. Switching to another agent, closing a form, leaving the screen or restarting the app
keeps it, and it comes back when the same target opens again. Sending or saving drops it.
Spec: `docs/specs/2026-11-14-persist-input-drafts.md`.

- **What keeps a draft:** each agent's or research's composer (per session), a new card in the
  task form opened from «Агенти» or «Дошка» (one draft per project; per workspace when the form
  opens under a workspace scope with no repository picked), a card being edited (per card), the
  task form of a document, a «Синергія» prototype and a finding (each its own), the ЦУК and
  Менеджмент assistants (Менеджмент per workspace), the Jira / Linear / Plane issue editors,
  comments and work-log notes (per issue), and «Надіслати відгук». A text selection keeps none.
- An agent or a backlog card with a draft carries a ✎ in the list. The open agent does not:
  its draft is in front of you.
- Drafts are text only and live on this device, apart for each account that signs in
  (`localStorage`, key `kermanych.drafts.<user id>`), never in the cloud. Signing out keeps them: another
  account in the same window does not see them, and they are back when you sign in again (spec:
  `docs/specs/2027-01-02-isolate-account-data-on-switch.md`). An attached image is not kept. A draft untouched for 30 days is dropped.
- A draft for an existing card or issue comes back only while the card still has the text it
  was typed over. If a teammate changed it since, the draft is dropped, so saving it cannot
  overwrite their edit.

A new free-text input binds its refs through `useDraft` (`apps/ui/src/stores/drafts.ts`): call
`bind(key, base)` when the form opens on a target, with the text it opens with as `base`, and
`discard()` after a successful save.

### Prompt history and word completion

The composers recall what you sent and complete the word you are typing, the way omp's terminal
does. Spec: `docs/specs/2026-12-14-composer-history-and-word-completion.md`.

- **History.** <kbd>↑</kbd> with the caret at the very start of the text brings back the previous
  message you sent, and each further <kbd>↑</kbd> an earlier one. <kbd>↓</kbd> with the caret at
  the very end goes forward, and past the newest message it returns what you had typed. Anywhere
  else in the text the arrows move the caret as usual, so in a one-line draft the first <kbd>↑</kbd>
  jumps to the start and the second recalls. Works in every composer: agents, research,
  «Синергія», ЦУК, Менеджмент.
- **Search.** <kbd>Ctrl</kbd>+<kbd>R</kbd> (not ⌘, which reloads the window) opens a search over
  the sent messages: type words to narrow the list, <kbd>⏎</kbd> puts the message in the
  composer in place of the draft, <kbd>Ctrl</kbd>+<kbd>R</kbd> or <kbd>↓</kbd> goes to the next
  match, <kbd>Esc</kbd> closes.
- The history is one list per account on this device (`localStorage`, key
  `kermanych.promptHistory.<user id>`), the 200 latest messages, newest first. A message sent again moves to the top. Messages over 8 000
  characters (pasted logs) are not kept.
- **Word completion.** In an agent's composer the end of the word you are typing shows in grey
  when the agent's omp has a guess. <kbd>Tab</kbd> takes it and adds a space, <kbd>→</kbd> takes it
  without one, <kbd>Esc</kbd> hides it; typing on past it just ignores it. The guess comes from
  omp's own word predictor (`predict_word` over RPC; the engine is omp's `spelling.autocomplete`
  setting, learned from your prompts), so it costs no model request. Only while the agent's omp
  is running: a dormant or native session shows none, and the first guess after omp starts can
  take a while as its predictor loads.

## Cloud tasks and local sessions

A **task** is a card in the shared cloud board; a **session** is its execution on one
developer's machine. The direction is always task → session.

1. **Create** — any member of the project's workspace creates a task, from the board
   (`/#/board`) or from «Агенти» / «Дослідження», with a title, a description and optional launch
   params (model, branch prefix, base branch) and an optional «Оцінка, год» — a person's
   estimate in hours (`1,5` or `1.5`), stored as `tasks.estimate_minutes`. A launch copies it
   onto the local session for «Аналітика» → «Оцінка vs факт»; a Jira or Plane launch takes the
   ticket's own time estimate instead (a points estimate is not hours and is left out). A card filed from the board is
   unassigned unless its author picks someone; a card filed from «Агенти» or «Дослідження» is
   assigned to its author, because that is the machine about to run it. Either way it is a
   row in the cloud `tasks` — there is no local-only task — so the whole workspace sees it.
   It starts in `backlog`, which exists only in the cloud. The task text (the description)
   takes Хелпери as a chat message does: <kbd>/</kbd> on an empty field or the «/ Хелпери»
   button opens the picker, the pick lands at the front of the text, and the launch expands it
   into the agent's opening prompt (the «Лог» keeps the slash plus a notice naming the helper).
   A native launch sends the text as it is.
   A project file is named the same way: <kbd>@</kbd> at the start of a word or the «@ Файл»
   button opens the project's tree (one folder at a time, its filter narrows the open folder),
   and the pick lands at the caret as `@path/from/repo/root` — plain text the agent reads as
   «this file», native launches included. «вибрати цю теку» names the open folder instead
   (`@path/`). The picker's «Комп'ютер» tab (<kbd>→</kbd> on an empty filter) browses this
   machine's whole filesystem for another project or folder the task points at: it opens
   where it was last left, shows dot-files once the filter starts with `.`, and its pick lands
   as an absolute `@/Users/…` path (a folder with a trailing `/`). A filter typed or pasted as
   a path (`/…`, `~/…`) jumps there: the folder up to the last `/` opens with the rest as the
   filter. «Проєкт» reads this machine's checkout of the project; with no checkout here (a
   project not bound on this machine, a multi-repo task) the picker opens on «Комп'ютер». The
   agent chat's composer does the same with the session's own tree (the worktree, or the
   checkout an in-place session runs in): <kbd>@</kbd> at a word start or the **@** button.
2. **Assign** — the assignee may hand a card over or release it, and the workspace owner
   may take one back from someone who is gone. Anyone may claim an UNASSIGNED card, and
   pressing «Запустити» on one self-assigns it atomically — in the same write that moves it
   to `queued`, guarded by the status the launch read, so two machines can never both start
   one card. Taking a card assigned to
   somebody else is refused by the database, not just by the UI — which is why the control
   is greyed out before the attempt rather than explaining afterwards. An active task
   (`queued`, `thinking`, `tool`, `waiting_input`) can be neither reassigned nor deleted.
3. **Bind** — a cloud project has no idea where its repo lives on your disk. The first
   «Запустити» for an unbound project opens the project wizard in connect mode — clone the
   project's remote or pick an existing clone, see [The project wizard](#the-project-wizard) —
   stores that path locally (it never reaches the cloud) and then runs the launch.
4. **Run** — `POST /api/sessions/from-task` creates a git worktree under
   the project's `.worktrees/<branch>`, copies the project's `carryFiles` (`.env` by
   default) into it, runs the worktree's `setup` when it has one (see
   [Worktree setup](#worktree-setup-підготовка-worktree)), and spawns one `omp --mode rpc`
   child. From here on the session is an
   ordinary local session: it appears on the Агенти board and you drive it there. The branch
   is named `<prefix>/<slug>`: the prefix is the card's (`feature` by default), picked in the
   task form from the ▾ chip at the start of the «Гілка» field. The slug is the
   card's own when the rest of that field was filled in, run through `slugify`
   (lowercase, Latin, `a-z0-9` joined with `-`, at most 40 characters; the form's
   hint shows the result when it differs from what was typed), and no model is asked. Left
   blank, the slug is a short English summary of the card's title and description written by
   omp's fast model (`pi/smol` role) in one tool-less call
   bounded at 15 s to start and 15 s to answer. When that call fails or times out, the slug is
   the title transliterated to Latin, cut at a whole word within 40 characters. A slug already
   taken in the project gets `-2`, `-3`, … (Specs: `docs/specs/2026-10-26-branch-name-from-task.md`,
   `docs/specs/2026-11-04-custom-branch-name.md`.) The model naming also applies to a research
   promoted to an agent and to a reopened session whose branch is
   gone. The branch starts from the session's base — the card's base branch, else the
   project's default branch, else the branch the project checkout is on, recorded on the
   session either way.
   Before the fork the API fetches `origin/<base>` with this machine's own git credentials
   (15 s timeout). When origin's copy contains the local `<base>` (the local branch is only
   behind), the branch starts from `origin/<base>`, without tracking it; when the local
   `<base>` is ahead or the two diverged, it starts from the local one. If origin cannot be
   asked, the same pick is made over the last fetched `origin/<base>` and the transcript says
   the base may not be the latest. (Spec: `docs/specs/2026-10-14-create-pr-base-sync.md`.)
5. **Status flows back** — the local API mirrors the session's coarse status
   (`queued → thinking → waiting_input → done | in_review | error | stopped |
   merged | conflict`) to the task, and everyone's board updates live over Supabase
   Realtime. A session running a tool is `thinking` on the card: the switch between the two
   happens on every tool call and stays local. While a turn runs, the machine re-pushes
   the unchanged status every 45 s (`TASK_STATUS_KEEPALIVE_MS`), so the card's
   `updated_at` stays fresh. Realtime and the board's list carry a card without its QA
   checklist and «Документація» report; the card dialog and «Агенти» read those for the card
   they show. «Дошка» reads the **selected workspace** only (a selected project means its
   workspace) and only its **100 newest cards**, hidden and Jira / Linear / Plane shadow cards
   included, so the columns may show fewer. While older cards remain, the heading says
   «Завантажено N з M» and «Завантажити ще» adds the next 100. With no workspace selected nothing
   is read and the columns say «Виберіть воркспейс у сайдбарі». «Агенти → Задачі», a session's
   card, the Jira / Linear / Plane views and ЦУК see the same cards, so a card older than what
   is loaded is absent there too. Realtime and the reconcile follow the selected workspace: a
   new card appears at once; once a minute while the window is visible, and when it returns
   after a long hide, the board asks for `id, updated_at` of the cards it holds and of the ones
   created since, and re-reads those that changed. (Specs:
   `docs/specs/2026-11-03-board-egress-and-lag.md`,
   `docs/specs/2026-12-02-board-window-and-slip-task-context.md`.)
   `in_review` is the pull-request outcome: «Завершити» → «Створити ПР» has the
   agent commit, bring the latest `origin/<base>` in, push and open the PR, and when that
   turn ends the card lands in the
   board's «На ревʼю» column — settled, but waiting on a human reviewer rather than
   closed. «Завершити» itself is the other exit: it retires the session — commits loose work,
   stops the agent, removes the worktree — and lands on `merged`; nothing is merged into the
   base branch, the branch stays for its PR. While it retires, the session takes no message and
   no wake (the API answers `session is being finished`), so nothing restarts the agent in the
   worktree being deleted. A session whose worktree is gone but which never reached `merged`
   still finishes: the sheet says so, and «Завершити» only stops the agent and settles the row.
   The moment a session lands on `merged` — from
   «Завершити» here, a merged discussion, a review that ended, or a finish in another window — its chat
   pane closes if it was open; an already finished session opened later from «Завершені»
   stays open. Once a session's branch has an open PR, that fact is
   durable: the finish sheet's secondary action stays «Закоміти» (never «Створити ПР», which
   would try to open a second PR and find nothing to push), and EVERY later turn settles the
   card back on «На ревʼю» — even the plain follow-up prompts you send to fix review findings,
   which drive the card through «в роботі» mid-turn. «Закоміти» has the agent commit and push
   that follow-up work onto the same branch, updating the open PR.

   **Kermanych's own messages in «Лог».** The instructions Kermanych sends the agent itself —
   «Створити ПР», «Закоміти», an added repository, a resume, a «Петля після ПР» round, the
   opening of a «Ревізор» or «Тестувальник» run — show as one line: a «Kermanych» mark and the
   instruction's first line. «Показати інструкцію» under it (or «розгорнути все») opens the full
   text. The agent receives each one under a one-line mark,
   `[Kermanych instruction] Sent by Kermanych, …`, so the log rebuilt after a wake or a restart
   folds them too; messages sent before this mark existed still show in full. The phone's
   «Пульт» folds them the same way. (Spec: `docs/specs/2026-12-22-collapse-kermanych-instructions.md`.)

   **Merged PR.** The PR feedback loop (below) watches for the merge, tells you about it and closes
   the sessions its setting names; every other one waits for you here. When you select a session in
   «Агенти» that opened a PR and is not running a turn, it asks the project's git provider about
   that PR: the URL the agent got back, or, for a session from before the URL was kept or when
   that PR was not merged, the closed PRs of the session's branch on `origin` (targeting its base,
   opened after the session started). It authenticates with the project's `GIT_TOKEN`, or
   anonymously when there is none (public repositories only); a project whose provider is
   unknown is not checked. «Сесія» shows the PR and the answer — open, merged, closed without
   merge, or why it could not tell (no access, the provider's API limit, no network). A merged PR opens «PR змерджено» with
   «Закрити задачу»: the API checks the merge again and retires the session as «Завершити»
   does, without the documentation gate (the code is already in the base), so the card lands
   in «Завершені». The popup warns when uncommitted changes or commits made after the PR's
   last push would stay only on the branch. «Не зараз» closes it until you select the session
   again. (Spec: `docs/specs/2026-10-26-pr-merged-close-prompt.md`.)

   **PR feedback loop.** While a session's PR is open, the local API polls it every
   2 minutes (on GitHub with conditional requests, so an unchanged PR does not spend the API
   limit): the CI of the PR's head commit and its review comments. It needs the project's
   `GIT_TOKEN`, or the connected Git account of its provider; with neither the loop says so and does
   nothing. CI is the head's check runs and
   commit statuses on GitHub, its commit statuses (pipeline jobs and external CI) on GitLab and
   Bitbucket. GitHub refuses a
   fine-grained token the check runs (it offers such tokens no «Checks» permission); the loop then
   reads the head's GitHub Actions jobs through the Actions API instead («Actions: read»), and the
   CI tooltip says checks of other GitHub Apps are not seen. A project on a connected GitHub
   account ([Git accounts](#git-accounts-git-акаунти)) reads check runs: its App has «Checks: read».
   A token that can read neither, or
   lacks «Commit statuses: read», still runs the loop on what it can read (the PR, reviews,
   comments): CI then reads «немає даних» (or only the part it can read), the tooltip and the CI
   details name the missing permissions, the PR is never called ready to merge, and a merged PR
   still shows «Злиття» ✓. A round is one
   message to the agent with the failed checks and every new comment: it goes once every check
   of the head has finished (a check running over 60 minutes counts as hung and holds nothing),
   no new comment came for 5 minutes, and the session is not running a turn. The agent fixes,
   pushes to the same branch, reads the failed jobs' logs with the `read_ci_log` tool, and answers
   each comment in its thread with `reply_to_review_comment`, which marks the reply with
   `<!-- kermanych -->` so the loop never feeds it back; it does not resolve threads. Only
   comments from people with write access reach the agent — on GitHub `OWNER`, `MEMBER`,
   `COLLABORATOR` and GitHub App bots, on GitLab project members with role Developer or higher and
   bots, on Bitbucket members of the repository's workspace (a token without `read:workspace`
   sees none, so every comment waits for you, and the tooltip says why); others are shown with
   «Передати» for you to pass by hand. Comments and CI results already there when the loop first
   sees a PR are not sent. After 3 rounds in a row without you the loop pauses and notifies you;
   writing to the session, passing feedback by hand or «Продовжити петлю» resets the count.
   The project settings → «Git» → «Петля після ПР» set, on this machine only, the mode («авто»,
   the default, or «вручну», where nothing is sent until you press «Передати агенту») and the
   round limit (1–10). A loop round does not notify you when it settles on «На ревʼю»; you are
   notified when the loop pauses, the PR is ready to merge (CI green, approved, no conflicts),
   manual mode has something to pass, CI hangs, or the PR is merged (below). A merged or closed PR
   ends the loop. Bitbucket does not say whether a PR conflicts with its base:
   the API fetches the base and the PR's branch and asks `git merge-tree` once per new pair of
   commits. (Specs: `docs/specs/2026-11-23-pr-feedback-loop.md`,
   `docs/specs/2026-12-07-git-providers.md`.)

   **After the merge.** When the loop sees that a PR it knew open is merged, you get «PR #N
   змерджено» like its other events (a toast, a system notification while the window is unfocused,
   «Відкрити» to go to the session) and a push on a phone paired with «Пульт». The project settings →
   «Git» → «Петля після ПР» → «Закривати сесію й картку після мерджу» say, on this machine only, what
   else happens: «Ніколи — лише сповістити», «Лише запуски Посіпаки», «Запуски Посіпаки і доручення»
   (the default: the runs and the executors of [delegated tasks](#delegated-tasks-доручення), not your
   own sessions) or «Завжди». A project whose «Петля після ПР» settings were saved with another
   choice keeps it. The API closes the session itself, with no window open on it, exactly as «Закрити
   задачу» does: it checks the merge again, removes the worktree (a session without one hands the
   project folder back to its base branch), keeps the branch, and moves the card to «Завершені».
   The session stays open, and the notification says why, when:
   - the worktree has uncommitted changes, or the branch has commits the merged PR does not;
   - work is going on in it (a turn, a pause on the usage limit, a branch check, a discussion or a
     tester of it), the agent waits for you (a form, a question in plain text, «потрібне рішення»),
     or a message to the agent is queued;
   - not every PR of a session in several repositories is merged: the last merge closes it;
   - it delegated tasks itself: a finished author does not get their results, so you close it
     yourself, whatever the setting. A delegated task's own session closes like any other, and its
     author still gets the result;
   - the close failed, for example because the host did not answer the second check.

   Nothing is tried again for the same merge: close such a session yourself, with the prompt above or
   «Завершити». A PR closed without a merge closes nothing. A merge that happened while Kermanych was
   not running closes the session on the next start without a notification. A PR the loop first sees
   already merged, and a session you finished and reopened after the merge, are left alone. (Spec:
   `docs/specs/2026-12-31-auto-close-merged-sessions.md`,
   `docs/specs/2027-01-02-auto-close-delegated-sessions.md`.)

   **Status line.** Under the session's tabs in «Агенти», on every tab, the task's stages run
   left to right like a GitLab pipeline: `Задача → Агент → ПР → CI → Ревʼю → Злиття`, with
   «Підготовка» between «Задача» and «Агент» when the worktree ran a setup, and «Перевірка»
   between «Агент» and «ПР» once the branch has been checked by «Ревізор» (below). Each
   stage is done ✓, running (a spinner), waiting ●, failed ✗ or not reached ○, and shows only
   its name; its short note (`bash: pnpm test · тиша 12 с`, `#41`, `1 з 4 впала`,
   `2 коментарі`) is in the stage's tooltip. On the right sits the
   action the status calls for (run now, restart a stalled turn
   ([it then rests «зупинено»](#interrupted-turns)), answer, sign in, resume,
   fix a conflict, continue the loop, pass to the agent), and ⌃ folds the line to a strip of thin
   coloured bars across the pane, one per stage, each with the same tooltip; a click on the
   strip unfolds it. The fold is one choice for the device (`kermanych.statusLine.minimized`
   in localStorage) and hides the action buttons. «Виправити» shows on either conflict the line
   marks ✗: a turn that ended mid-merge hands the unmerged files to «Вирішувач конфліктів»; an
   open PR that its git host reports (on Bitbucket, `git merge-tree` finds) conflicting with its base makes the api fetch `origin/<base>`
   with the project's `GIT_TOKEN` and merge it into the branch — a clean merge is committed and
   pushed at once, conflicts go to «Вирішувач конфліктів» and the api pushes after the turn that
   completes the merge, however many turns that takes. It refuses while the agent works or the
   branch has uncommitted changes («Закоміти» first); the push's outcome is a toast and, in a
   managed session, a transcript notice. (Spec: `docs/specs/2026-12-02-status-line-conflict-fix.md`.)
   A finished turn without a PR waits on
   «Агент» (`закінчив хід`): it ends the turn, not the task, so «ПР» moves only once
   a PR is opened. One that ended on a question reads `чекає відповіді`, with «Відповісти» and
   «Відповідь не потрібна» on the right. Once the PR is open, work on review feedback
   shows on «Ревʼю» (`агент виправляє · коло 2`), never back on «Агент». CI and «Ревʼю» come
   from the PR feedback loop; without it they read «немає даних», the reason in the tooltip.
   With the loop, a click on CI or «Ревʼю» opens their details: the failed checks with links,
   the review decision, comments held back with «Передати» on each, and the loop's mode and
   round. A narrow pane keeps the names only on the current stage and on a failed one. An
   agent's card in the list shows the same pipeline as dots and the current stage's name
   (`ПР`), its note in the tooltip; an agent that waits for your answer shows `чекає відповіді`
   instead of the name, and one whose turn [hangs](#stalled-turns) `завис`.
   Chats, discussions and reviews have no PR: their line has the one work stage, and their card
   keeps the status dot and word. The line is the only status in the session pane: the header
   names only the harness, and the live row over the composer and the stall banner in the log
   are gone there (the error banner stays). (Spec: `docs/specs/2026-11-25-status-line-pipeline.md`.)
6. **Reports flow back** — after every turn and on «Завершити» the local API also writes onto
   the card what the session's «Документація» and «Сесія» tabs show: the documentation it read
   and the documentation it created or changed (repository paths with +/− counts), and the
   session summary — harness, the model and effort it ran with, the working branch and its
   base, the skills it used, tokens and cost, and the provider's session id. Paths on your disk
   (the worktree, a native session's file) never go. Images attached in «Агенти» → «Нова
   задача» are uploaded to the card once the launch succeeds. The writes go through a local
   queue, like the status, so a session run offline publishes when the machine is back online.

   **Base sync.** Before it pushes, the agent run by «Створити ПР» or «Закоміти» fetches
   `origin/<base>` and merges it into the branch — a merge, never a rebase. It resolves the
   conflicts itself, commits the merge with the Kermanych co-author trailer and runs the
   project's checks for what the merge touched. It stops to ask only when the two sides
   changed the same behaviour in ways that cannot both hold. «Закоміти» on an open PR is
   therefore also the one-click update for a PR whose base moved. The step is Kermanych's
   own: it is appended after the «Провізор» / «Комітер» instruction even when a project
   overrides that instruction, and «ШІ-команда → Агенти» shows it read-only. Kermanych
   watches the outcome in three places:
   - the finish sheet says how many commits of `origin/<base>` the branch still lacks
     (against the last fetch, no network);
   - a turn that ends with the worktree mid-merge settles the card at `conflict` (the red dot,
     top of «Агенти», the finish sheet's conflict view with «Вирішити автоматично»). It clears when
     a later turn ends without unmerged files, or when the finish sheet or «Зміни» finds the
     merge resolved;
   - after the turn that lands on «На ревʼю», the API fetches `origin/<base>` and the pushed
     branch, and warns in the transcript when the PR still lacks commits of `origin/<base>`.

   «Зміни», the finish sheet's counts, the documentation gate and the reviewer's diff start at
   the newer of the branch's fork points with `<base>` and with `origin/<base>`, so a branch
   that merged a newer base does not list teammates' files as its own.

   **Size warning.** When the branch changes more than 400 lines against that fork point
   (added plus removed, committed or not, lockfiles not counted), «Створити ПР» tells the agent
   the measured size and asks for a `## Size` section in the PR body: the numbers and how the
   change could be split into smaller PRs. The PR still opens as it is; the warning is for the
   reviewer. Like the base sync, it rides any «Провізор» instruction, an override included.

   **Review before the PR («Перевірка перед ПР»).** «Створити ПР» does not send the PR turn at
   once: Kermanych first runs «Ревізор» on the branch, so a second agent with none of the
   doer's context reads the change before a person does. (Spec:
   `docs/specs/2026-12-22-agent-team-workflow.md`.)
   - **The reviewer.** A fresh `review` session in the doer's worktree with the read-only tools
     (`read`, `grep`, `glob`), on the doer's current model and effort. It gets the task and the
     branch's diff against its fork point — committed, uncommitted and new files — holds no
     agent slot and can ask nobody. Its instruction is the «Ревізор» agent's in «ШІ-команда»;
     how it reports is Kermanych's own step, appended after the instruction even when a project
     overrides it.
   - **The verdict is a tool call.** The reviewer reports with `report_review` of its
     `kermanych` MCP server: `approve` or `needs_changes`, and at most 10 findings, each
     `blocker`, `major` or `minor` with the file, what goes wrong, the evidence and its
     confidence. The server gives a reviewer these tools and the findings tools only — no
     browser, no preview, no PR tools. A turn that ends without the call counts as no review.
   - **One round.** All the findings go to the doer at once, in one message from Kermanych. A
     blocker or a major one it fixes or disputes with evidence; a minor one it fixes when it is
     about what the branch changes, or leaves with a one-line reason. Then the same reviewer
     checks the answers to the blockers and majors (`report_recheck`: fixed, not fixed, dispute
     accepted, dispute rejected), told the doer's answer and the files that moved. Nobody checks
     the minor ones again: with minor findings alone the check has passed when that turn ends.
     (Spec: `docs/specs/2026-12-26-minor-review-findings.md`.)
   - **Minor findings.** Each ends as fixed, left (with the reason) or without an answer, by the
     doer's own word, and is labelled so in the stage's details, in `## Review` and in
     «Аналітика». One left or unanswered never makes the stage ✗ and never holds the PR. «У
     Знахідки» beside it makes an open finding of it, with the doer's reason and a link to the PR;
     pressing it again makes no second one.
   - **The PR opens either way.** After the check the PR turn goes out with a `## Review`
     section Kermanych wrote, which the agent puts into the description unchanged: what was
     found, what was fixed, and first of all what stayed open. A reviewer that crashes, is
     stopped by an error of the model's provider, gives no verdict or runs past 30 minutes does
     not hold the PR back — it opens with a note that no review happened. Only your own move ends
     a check with nothing after it: a message to the agent, or ■ on either session. A restart of
     the app ends a running check as «не відбулася»; press «Створити ПР» again.
   - **A PR the agent opens by itself.** An agent whose task says «open a PR» calls
     `open_pull_request` in its first turn. On a branch the check is due for the tool opens
     nothing: it asks the agent to end its turn, and Kermanych then goes on exactly as if you had
     pressed «Створити ПР» — the documentation gate (with one «Доповнити документацію» turn when
     something is missing), the review, the PR turn with `## Review` and the QA checklist. The log
     says so. Your message, ■ or «Зупинити перевірку» on your own ⚖ before that drops the request.
     When the PR cannot be started (the documentation is still missing, say), you are notified
     as at the end of any turn, and a toast and the log give the reason. A PR turn that stopped to
     ask you (about a conflict with the base, say) still opens its PR after your answer; when the
     branch gets new commits besides the base merge, it goes through the check first. A «Посіпака» run that does
     it without a verdict goes on as after `ready`. With the check off, a branch of documents only,
     changes already checked or a PR already open, the tool answers at once. (Spec:
     `docs/specs/2026-12-24-self-opened-pr-review.md`.)
   - **Skipping.** A branch that changes only documents and images is not checked. «Без
     перевірки» beside «Створити ПР» in the finish sheet opens the PR at once, and «Пропустити
     перевірку» in the status line does the same for a check already running; the skip is
     written in the PR. While the doer answers minor findings alone, the review is already done:
     «Пропустити перевірку» then only ends the wait, and they stand as without an answer. The check is on for every project and switched off per project in
     the project settings → Git → «Перевірка перед ПР» — on this machine only, like «Петля після
     ПР». Native sessions are not checked.
   - **What you see.** The «Перевірка» stage: a spinner while the reviewer or the doer works
     on it, ✓ when no blocker or major is left open, ✗ when some are or when the review did
     not happen, grey when you skipped it. A PR Kermanych records with no check before it (found
     already open on the branch) is ✗ «ПР відкрито без перевірки». While a PR is open, the details
     of a check that did not happen offer «Запустити Ревізора». A click lists every finding with
     how it ended and opens the reviewer's session — it is stopped once the check ends, and its conversation stays
     readable; «Передати незакрите виконавцю» sends what stayed open to the agent
     again as an ordinary turn. A check that ends with open findings, or that did not happen,
     is also a toast. The «Сесія» tab and the card keep the result.
   - **By hand.** ⚖ «Ревізор» in the session menu (⌘D), or a trigger that names the agent, runs
     the same check with no PR after it. A later «Створити ПР» on the same, unchanged changes
     reuses that result instead of reviewing twice, and the finish sheet says so. A review has no ⤴: its findings reach the
     agent by themselves. `POST /sessions/:id/review` starts it; `POST /sessions/:id/pr` takes
     `{ skipCheck: true }`; `POST /sessions/:id/check/skip` and `/check/hand` are the status
     line's two moves; `POST /sessions/:id/check/findings/:n/file` is «У Знахідки»; `GET` / `PUT /projects/:id/review-check` is the switch (`{ enabled }`).
   - **Cost.** Measured on merged PRs of 1.5–7 thousand changed lines: 4–9 minutes and
     $1.7–3.3 a review on claude-opus-5-5, 12–16 minutes and $9–12 on claude-fable-5-2 (the
     spec has both runs and what each found). «Аналітика» shows what the checks of a period
     found and cost.

   **Git providers.** GitHub, GitLab (gitlab.com or self-managed) and Bitbucket Cloud work
   alike. The agent pushes with a plain `git push`: the session's environment gives git a
   credential helper scoped to each repository's https `origin` that answers with the project's
   `GIT_TOKEN` and the provider's username, so the agent never reads the token (an ssh `origin`
   uses the machine's key; spec: `docs/specs/2026-12-16-session-secrets.md`) — and opens
   the PR only with the `open_pull_request` tool of its `kermanych` MCP server, never `gh`,
   `glab` or curl: the local API asks the provider with the project's token and records the PR's
   URL on the session at once. That step is Kermanych's own, appended after the «Провізор»
   instruction even when a project overrides it. Without a `GIT_TOKEN`, the connected Git account
   of the project's provider is used ([Git accounts](#git-accounts-git-акаунти)); with neither, a
   GitHub project falls back to this machine's `gh` login (`gh auth token`), as before, and GitLab
   and Bitbucket need one of the two. (Spec: `docs/specs/2026-12-07-git-providers.md`.)

   **Screenshots in the pull request.** The agent marks the screenshots that prove a UI change
   (before and after, the variants) with `attach_evidence` (`shots: [{ shot, caption }]`,
   `remove`, at most 20); «Створити ПР» reminds it to. With a PR open they go to it at once,
   otherwise right after `open_pull_request`: on GitHub as the PR's «Artifacts» tab document
   `Screenshots` (tied to the head commit), on GitLab as one MR comment with project uploads, on
   Bitbucket as one PR comment linking repository downloads named `kermanych-<shot>`. Each change
   rewrites that one document and uploads only new shots. Nothing is committed. GitHub's
   artifacts are a public preview the token's owner turns on in GitHub → profile picture →
   Feature preview → «Pull Request Artifacts»; until then, and on any other refusal, the agent
   is told why and the conversation shows «Знімки не додано до ПР: …» — the next
   `attach_evidence` tries again. Only the session's own repository's PR gets them (spec:
   `docs/specs/2026-12-18-agent-screenshots.md`).

Nothing else leaves your machine. Transcripts, the current tool, context usage, todo
phases, interactive prompts and the provider-plan spend under the account name (read from
`omp usage` on this machine, never mirrored) are local-only by design — the board shows
THAT a task waits for input, and only the person running it can answer, on their own
machine.

### Tasks in several repositories («Репозиторії»)

A feature that touches both a front end and a back end is one card, one session and one branch,
even when the two live in separate repositories (separate projects of one workspace).

- **Pick the repositories on the card.** The task form has a
  «Репозиторії» field: the projects of the workspace, any number of them. One is an ordinary
  task; several make one agent work in all of them, and none of them is the main one. The
  projects need no set-up to be picked together: being in one workspace is enough. Under a
  project scope «Нова задача» opens with that project picked, under a workspace scope with
  nothing picked. The set is stored on the card (`tasks.project_id`, the first pick, which the
  row is filed under, and `tasks.linked_project_ids`), so a teammate's ▶ and «Посіпака» launch
  the same set, and it can be changed while the card is in the backlog. A project not bound on
  this machine can be picked, so the card can be filed for a teammate to run; «Запустити» is
  refused until every picked repository is bound here. A multi-repo card always runs in
  worktrees, forks each repository from its own default branch, and only in «Керманич» (native
  harnesses are refused). The launch refuses a project of another workspace or one not bound
  here before it touches git.
- **Where it shows.** The card and its session are listed under their workspace only, as one
  row, and never under one of their repositories: picking a project in the sidebar leaves them
  out of «Агенти» and «Задачі», and «Проєкти» on the board leaves the card out. Its marks count
  in the workspace's row (and the Dock), not beside a project. Where a project's view leaves
  some out, a line above the list says how many («Спільні задачі з іншими репозиторіями: N —
  у воркспейсі →») and opens the workspace. A notification, the voice pill, a launch or a
  «на дошці» link that opens such a session or card moves the scope to the workspace. The card
  names its repositories («FE · BE»).
- **The session folder.** The launch makes a worktree on the same branch in every repository
  and puts them side by side in one folder, the session folder, each under its repository's own
  folder name. Repositories that sit in one parent folder get `<parent>/.worktrees/<branch>/`
  (`shop/shop-api` and `shop/shop-web` give `shop/.worktrees/<branch>/{shop-api,shop-web}`);
  others get `~/.kermanych/multi-repo/<workspace id>/.worktrees/<branch>/`. The agent starts in
  that folder, so a relative path, a search and `git -C <repository>` reach every repository the
  same way, and an `AGENTS.md` kept in the parent folder still applies. Each worktree gets its
  project's `carryFiles`, and omp gets `--add-dir <worktree>` for each, which loads that
  repository's own `AGENTS.md`. The opening prompt and the agent's system prompt list the
  repositories: the folder, the role from the project's platform (web front end, back end,
  mobile app) and the base its PR targets. Discussions, reviews and tester runs of the session
  start in the same folder with the same directories.
- **«Додати репозиторій».** A task that turns out to need one more repository takes it without
  being relaunched: «Сесія» → «Репозиторії» lists the session's repositories and offers the
  workspace's other projects bound on this machine (`POST /sessions/:id/repos`). The new
  repository gets a worktree on the session's branch off its own default branch, its
  `carryFiles` and its worktree setup, and the agent is told the repositories as they are now.
  A session of one repository becomes a multi-repo one: its worktree is moved into a session
  folder with everything in it (`git worktree move`), its preview stops, and its agent starts
  again there with the same conversation. The card takes the new set, so a relaunch uses the
  same repositories. It works between the agent's turns: while a turn runs or waits on the
  operator, a worktree setup runs or a tester is at work, «Додати репозиторій…» is disabled and
  its tooltip says why. The api refuses the same, with the reason, and also refuses a
  native session, a session without a worktree of its own, a repository that already has the
  branch, and a project of another workspace or not bound here. Once the repository is added,
  the session switches to «Лог», where the agent's notice about it lands. If anything fails on
  the way, the session is left as it was. There is no «remove»: a repository the task did not
  change gets no PR, and its worktree goes with «Завершити».
- **«Файли».** A multi-repo session's file tree is its session folder: one folder per
  repository.
- **Skills.** The session's skill library is the libraries of its projects merged (the first
  repository's project wins a name two of them define, under the user's and above the
  workspace's), laid out in a directory of its own. omp discovers skill directories only in its
  working directory, so the launch names each repository's own skill directories (`.omp/skills`,
  `.claude/skills` and the rest) in the config overlay: a repository's skill still wins its name.
- **Documentation.** Each repository answers to its own project's documentation policy. The
  system prompt carries one policy section per repository whose project has the switch on,
  naming the repository and the folder its paths start in. The gate is evaluated per repository
  over that repository's changes: a document in one repository does not satisfy another, and a
  repository the task did not change needs nothing. «Завершити», «Створити ПР» and «Закоміти»
  are refused while any repository lacks a required document; the finish sheet lists what is
  missing under each repository's name, and «Доповнити документацію» asks for each repository's
  own. «Документація» lists the documents of every repository under their folders
  (`shop-api/docs/specs/…`); «Задача →» files the card from the project the document is in.
  «Написати хендоф» is written in the back-end repository and «Написати запит на API» in a web or
  mobile one (else in the first), and the prompt names it.
- **Live preview and «Тестувальник».** A session has one preview at a time, run from one of its
  repositories: the first whose project has a preview (not a back end), or the one picked in
  the preview row's «Репозиторій» switch, which stops the running preview. The «Браузер» or
  «Пристрій» tab, the preview and device tools, «Змінні», «Доручити агенту» and a tester run
  (its platform, accounts and sign-in page) follow that repository's project. A screenshot path
  starts with the repository's folder (`shop-web/docs/qa/…`).
- **PR and commit conventions.** When the repositories' projects do not share one text, the PR
  and commit prompts spell out each repository's own.
- **«Зміни» and finishing.** «Зміни» and the finish sheet show one section per repository: branch,
  base, commits, uncommitted work, conflicts and files; a file's diff opens from its own worktree.
  A conflict in any repository holds the session at `conflict`, and «Вирішити автоматично» names
  the files of all of them. «Завершити» commits loose work and removes every worktree and the
  session folder, keeping the branch in each repository; reopening brings them all back; deleting
  the session removes them and their branches.
- **Pull requests.** «Створити ПР» asks the agent for one PR per repository that has changes,
  each base-synced and pushed with that repository's own `GIT_TOKEN` (given to git by the
  session's environment for that repository's `origin`) and opened on that
  repository's own git provider, then a `## Related pull requests` section in each PR linking the
  others (`edit_pull_request` with `repository`). The PR URLs are matched to repositories by
  `origin`. After the turn, every repository's pushed branch is
  checked against its base. «Петля після ПР» watches every PR of the session separately: the
  status line lists each other repository's PR with its CI, review and its own «Продовжити
  петлю» / «Передати агенту»; a round for one of them tells the agent which repository to work
  in.
- **Done only when all are merged.** The merged-PR check asks each repository's git provider
  about every repository that needs a PR (one whose URL was captured, or whose branch carries
  work past its base).
  «Сесія» lists each PR with its state, so a partly merged card shows which are still open;
  «PR змерджено» / «Закрити задачу» appears only once all of them are merged, and only then does
  the card move to «Завершені», also when the PR feedback loop closes it by itself.

**The rest of the workspace, for reading.** A task of one repository often needs to know how
the other side works. Every agent Kermanych's own harness runs — and its reviews and tester
runs — gets a read-only copy of each other project of its workspace that is bound on this
machine and is not a repository of the task: one detached worktree per repository,
`<repo>/.worktrees/kermanych-read`, shared by all sessions, at the commit a session launched
now would fork from (the default branch, refreshed from origin). It is refreshed when a session
starts or wakes, at most once in two minutes per repository, and whatever a reader left in it
is thrown away; it gets no `.env` and no worktree setup, and where the repository's
`.gitignore` does not name `.worktrees`, a local rule in `.git/info/exclude` keeps the copy out
of your `git status` there. The agent is given the copy's
directory (`--add-dir`) and told, in its system prompt, each copy's path, role, branch and
commit; to read there and not in your own checkout of that repository; never to edit, commit
or switch branches there; how to look at a branch that is not merged yet (`git -C <copy> fetch
origin <branch>`, then `git show origin/<branch>:<file>`); and to tell you when the task needs
a change there, so that you add the repository with «Додати репозиторій». The log says once
which copies the agent has and at which commit, and warns when origin could not be asked. A
copy that cannot be made is left out and the session starts without it. The copy is removed
with its project. Native sessions, «Синергія» prototypes and discussion branches get none; a
research session keeps reading the workspace's checkouts as before.

(Spec: `docs/specs/2026-12-05-multi-repo-tasks.md`, which replaces
`docs/specs/2026-12-02-cross-repo-cards.md` and keeps its PR, loop and finish decisions.)

### Agent findings («Знахідки»)

Agents often notice problems outside their own task. A session's agent can report one
through the `report_finding` tool of its `kermanych` MCP server (spec:
`docs/specs/2026-10-13-agent-findings.md`). It gives a title (≤ 120 characters), a kind
(`bug`, `security`, `tech-debt`, `docs`), the context, evidence (`path:line` references or
reproduction commands), acceptance criteria and an optional suggested fix. It reports at once,
without asking you first, including in the middle of a «Глибокий аналіз» interview; it asks you
only about a part of the problem that overlaps its own task. Then it continues its task.
`list_findings` shows it the findings of every session of its project, in every state: its own
first, then the others newest first (the latest 50; its `search` finds older ones by words), each
with how many sessions saw it. That way a session does not report what another one already did
(spec: `docs/specs/2026-12-08-findings-inbox.md`). It tells apart a finding resolved by a merged
PR (named), one that is no longer relevant, one confirmed after a triage, and one that came back. It writes
the finding in the agent communication language («Мова спілкування агента»; English while none
is chosen, and for an ASD-STE100 level). The tool descriptions are the agent's whole
instruction, so every runtime gets the same rules, native sessions included. Discussion and
review branches have no such tools.

**Nothing is filed without you.** Findings are kept only on this machine (SQLite
`session_findings`) and are deleted with their session and with their project. There is no limit
on how many a session reports: an audit of an old project hands over every problem it confirmed,
each as its own finding (spec: `docs/specs/2026-12-27-no-findings-limit.md`).

- **Where.** The board's **Знахідки** tab (next to «Задачі», «Jira», «Linear» and «Plane») lists
  the findings of every session of the scope the sidebar selects — a workspace, a project, or all
  projects — including merged and archived sessions and «Посіпака» and «Розклад» runs, which you
  never open again. It shows the open ones by default, with «Усі» for the decided ones too, and
  filters by kind, project and age. The tab label counts the open ones, and «⚠ N» after the count
  names the open vulnerabilities among them. Open vulnerabilities
  come first, in their own «Відкриті вразливості» block above the rest, and a vulnerability's
  kind is marked in red in any state. Each row names its
  session (with a link to it on «Агенти») and opens to the full finding. The session's own
  **Знахідки** tab on «Агенти» lists that session's findings too (a research shows the same list
  behind «Знахідки N» in its panel, and a scheduled run's notification under its text). Its
  counter and the ⚑ mark on the agent's session card show how many are still open.
  A new report arrives live, and it does not change the session's status or interrupt the
  agent.
- **One problem, one finding.** When an agent reports something that looks like a finding the
  project already has (shared title words, and the same files in the evidence), Kermanych does
  not record it. It names up to three such findings to the agent instead. The agent calls again
  with `duplicateOf: <id>` when it is the same problem: its evidence joins that finding and no
  new one is made. It calls with `distinct: true` when the problem is a different one. A joined
  finding reads «бачили N сесій», shows the added evidence, and files with all of it plus the
  line «Seen again in N more sessions». The match only proposes: the agent decides. In the
  board's **Знахідки** tab an open finding that matches a filed one the same way reads «схожу
  подано»; opened, it names that finding and where it went, so you can dismiss the repeat.
- **Створити задачу →** opens one dialog for every target, prefilled and editable: the title,
  and a description with Context, Acceptance criteria, Evidence, Suggested fix and the origin
  (project, branch, session). A board card also records that it came from a finding and of
  which kind (`tasks.finding_kind`, kept as created, for later counts), and the dialog offers
  «Автовиконання (Посіпака)» in «Тип задачі», so «Посіпака» (below) can take the card.
  - **Дошка** creates a card under your account in any project of the session's workspace
    (the session's own by default). The assignee is optional, model and effort come from the
    project's defaults, and the branch prefix is `fix` for bugs and vulnerabilities, otherwise
    `feature`.
  - **Jira** creates an issue on a connected board through `POST /api/jira/issues/:integrationId`,
    signed with your personal Jira token. The issue type defaults to Bug for `bug` / `security`
    and to Task otherwise (or to the first type the project offers). The labels are
    `kermanych-finding` plus the kind. The option is disabled, with the reason, when the
    workspace has no connected board or this machine has no token for its site.
  - **Plane** creates a work item in a connected project through
    `POST /api/plane/issues/:integrationId`, signed with your personal Plane token. The project
    picker preselects the project the Plane board last showed. Priority defaults to High for
    `bug` / `security` and to None otherwise. The type is preselected only when the project
    has work-item types (Plane Pro) and one is named Bug / Task for the kind; otherwise the
    item is filed untyped. The labels are `kermanych-finding` plus the kind, created in the
    project when missing. The option is disabled, with the reason, when the workspace has no
    connected Plane project or this machine has no token for its address and Plane workspace.
  A tracker's «not connected» reason is shown only while the other tracker has nothing
  connected either.
- **A filed card opens from its finding.** «на дошці: <назва картки>» opens «Дошка» on that
  card: the board switches to the card's project when it shows another scope and reads the card
  by id when it is older than what is loaded.
- **Відхилити** marks a finding dismissed, and the agent sees it in `list_findings`. When another
  session reports the problem again, its evidence is added and the finding stays dismissed.
- **Вирішено.** A finding becomes `resolved` when (spec:
  `docs/specs/2026-12-31-findings-resolve-on-merge.md`):
  - the session of its board card is closed with «Закрити задачу», or by the PR feedback loop after the
    merge, once Kermanych confirmed that the pull requests are merged. Every finding filed as that card
    is resolved, and its row links to the PRs;
  - a delegated task («Delegated tasks» below) that names it is merged; its row links to the PRs too;
  - «Посіпака» took its card, answered `not_needed` and left no changes on the branch. The row reads
    «вже не актуально», and the opened finding gives the agent's reason;
  - a triage (below) found it already fixed, and you confirm it.

  Only a finding that is still filed as that card moves. Not covered: a finding filed to Jira or Plane;
  a card whose session is finished in another way (✓ asks no Git host about the merge); and a
  card done on another computer. Findings live on the machine that reported them, so such a finding
  stays filed here.
- **Повторилось.** When another session reports the problem of a resolved finding again (`duplicateOf`),
  the finding is open again, marked «повторилось». Opened, it says when, and after which PRs (or for
  what other reason) it was considered resolved. An earlier triage verdict is dropped. The agent is told
  to check first that the code it reads already has the fix, since an older branch still has the problem.
- **Повернути до відкритих** on a resolved or dismissed finding, in the board's tab and in the
  session's, puts it back among the open ones, whatever had closed it.
- **Reading one.** `read_findings` gives an agent up to 10 findings of its project in full, by id.
- **Routes.** `GET /api/findings?projectIds=a,b&status=open|all` lists the findings of those
  projects (all of this machine's when `projectIds` is absent), newest first, with each finding's
  project, session name and branch, and `sessionOrigin` `minion` or `schedule` for an unattended
  run; `status` defaults to `open`. A decision on one goes through its session:
  `GET /api/sessions/:id/findings`;
  `POST /api/sessions/:id/findings/:findingId/filed` with `{ "kind": "board", "taskId" }`,
  `{ "kind": "jira", "key", "url" }` or `{ "kind": "plane", "key", "url" }`;
  `POST /api/sessions/:id/findings/:findingId/dismiss`;
  `POST /api/sessions/:id/findings/:findingId/reopen`.
  An unknown session or finding answers 404. A finding that is no longer open answers 400, and so does
  `reopen` on one that is neither resolved nor dismissed.
  If the card or issue is created but recording it fails, the finding stays open with the error
  shown in the dialog. The card or issue already exists then: check before filing again.

#### Triage of findings («Розбір знахідок»)

**Розібрати · N** in the board's **Знахідки** tab starts a session that checks the open findings
against the base branch and prepares the work (spec: `docs/specs/2026-12-30-findings-triage.md`). N is
what the filters left of one project; with several projects in the list, pick one first. The
dialog names the count, the kinds and the model: the project's default one.

- **The session** is an ordinary card and session on a worktree fresh from the base. It has only
  `read`, `grep`, `glob` and `task` (subagents), runs no worktree setup, and has no «Зміни»,
  «Документація» or «QA»; ✓ ends it without commits or a pull request. The method is the default
  skill `findings-triage`, which you can override by name. While its turn runs, the button reads
  «Розбір триває →» and opens it: a project has one triage at work at a time.
- **A verdict per finding**: досі в коді, виправлено частково, виправлено, застаріла, з коду не
  перевірити. It stays on the finding: the row shows its day and verdict, the opened row the base
  commit, the proof, what is left and the question for you, if there is one. For «виправлено» and
  «застаріла» Kermanych itself checks that every `path:line` of the proof exists on the base branch, and
  the agent must pass the conclusion of a second agent that was not told the first one's.
- **What is still in the code** comes as [delegated tasks](#delegated-tasks-доручення) of 1 to 5 related
  findings, the most harmful first, in the session's conversation. At most 5 wait at once: decide on
  them and tell the agent to go on, and it proposes the next ones.
- **What is already fixed** comes in the tab's «Уже виправлені за розбором» block with its proof.
  «Підтвердити всі» or «Підтвердити» on a row makes them resolved; «Скасувати» beside the result, or
  «Повернути до відкритих» on a resolved row, takes it back. «Не виправлено» keeps the finding open.
- **The next triage** skips a finding when none of the files its evidence names changed since the last
  one: the verdict carries over with its date. It checks again a finding whose files changed, one
  another session saw since, one with no file in its evidence, and one you answered «Не виправлено».
- **Where.** The verdicts and the choice of findings are kept on this machine only (SQLite
  `session_findings.triage`, `finding_triage_runs`), so the card cannot be started on another one.
  «Посіпака» does not take it, and it does not run in native mode.
- **Routes.** `POST /api/projects/:id/findings-triage` with `{ findingIds }` files the card and
  answers the session. `POST /api/findings/triage/confirm`, `…/undo` and `…/reject` with `{ ids }` record
  your decision and answer `{ ids }`: the findings that moved.

### Delegated tasks («Доручення»)

An agent that has worked a task out can hand it to another agent, and gets the result back by
itself. You no longer carry the text and the report between sessions (spec:
`docs/specs/2026-12-24-agent-task-delegation.md`).

- **The proposal.** The agent calls `delegate_task` with a title, the whole task text, the
  repositories of the workspace to work in (its own by default) and the open findings the task
  closes. The proposal is a card in the conversation, at the call, and on the session's
  **Доручення** tab, which appears with the first one. Nothing starts without your click. At most
  5 proposals of a session wait at once.
- **While proposals wait** (spec: `docs/specs/2027-01-02-surface-pending-delegations.md`) their session
  needs you, whatever its agent does meanwhile. Its card in «Агенти» stands among the first with
  «чекає рішення» and their number, its project and workspace wear the outlined orange pill in the
  sidebar, and the Dock counts it. A click on either mark opens the **Доручення** tab, where the
  waiting ones come first. In the session a strip over the composer says how many wait; at 5 it adds
  that the agent cannot propose more until you decide one. Opening the session clears nothing: the
  marks go with the last decision (launched, filed through «Правити», rejected, or replaced by
  the agent's new version), or when the session is finished or archived. There is no notification of its own. «Пульт»
  shows the number too, but a task is launched on the computer only. A research has none of these marks: its
  proposals are the cards in its conversation.
- **The documents.** The agent can attach up to 5 prose files (Markdown and the like, 100,000
  characters each), such as the task document of a «Глибокий аналіз». A symlink that leaves the
  repository or leads to a file that is not a document is refused: no proposal is made, and the
  agent is told which document it was. The card lists them, and a click shows the text. The executor
  gets them as they were when proposed: Kermanych commits them to its branch at the launch («docs: add
  the task document»), so they merge with its pull request. When the branch already has another
  version, the file is left alone and the approved text goes into the executor's prompt; so does a
  document of a repository the executor does not work in.
- **The model.** «Модель виконавця» and «Рівень роздумів» are on the card, so the research can run
  on an expensive model and the work on a simpler one. The card offers what you last launched a
  delegation on in that project on this machine, and before the first one the project's default.
  It says so when no model is picked, and when the pick is the author's own model.
- **Запустити** files an ordinary board card, assigned to you, and starts it. **Правити** opens the
  task form with the same values; «Створити» there leaves a card you can start later, from the
  delegation or from the board. **Відхилити** drops the proposal. The findings the task names become
  filed with that card at once.
- **The executor** is an ordinary session. In the «Агенти» list it stands under its author, its
  header («↑ …») and its «Сесія» tab («Доручив») link to the author, and the
  card's description ends with the author's project, branch and session. It is told to report with
  `report_delegation`: a summary, and every departure from the text. It cannot delegate further.
  Once its pull requests are merged, its session and card close by themselves («After the merge» of
  the PR feedback loop); the author's session stays open.
- **The result.** Kermanych checks a launched task every 2 minutes and when its session changes:

  | The card says | When | The findings |
  |---|---|---|
  | злито | every pull request of the task is merged and the executor's turn is over | resolved, with the PRs |
  | ПР закрито без злиття | a pull request was closed without merging | open again |
  | завершено без підтвердженого злиття | the session was finished and no merge could be confirmed | stay filed |
  | зупинено | the executor was stopped or failed 2 minutes ago and nothing followed | stay filed |
  | картку чи сесію видалено | the card or the session was deleted | open again |

  The merge check needs the project's `GIT_TOKEN`, the connected Git account of its provider or, on
  GitHub, this machine's `gh` login (an unchanged PR does not spend the API limit there); with none
  the host is not asked, so
  finishing the session ends the task as «завершено без підтвердженого злиття».

  If the executor works again after such an end, the task is «в роботі» again and its next end is a
  new result. A turn cut by a restart of Kermanych is not a stop.
- **The author gets one message** with every result that waits for it: the pull requests, the
  executor's summary (its last reply when it reported nothing), the deviations, and the text as it
  ran when you edited it. The message is sent when the author's turn is over; it wakes a session
  whose process has stopped. Results that come while the author works wait and go together. A
  stopped or failed author is not woken: it gets them after its next turn. A finished author keeps
  them on its «Доручення» tab. When every agent slot is taken, the message waits for one; the
  results count as delivered only once the agent has them, so ■ on the waiting author or a failed
  start loses nothing. Undelivered results survive a restart.
- **Who can delegate.** Managed agent sessions and researches. Not an executor, «Посіпака», a
  scheduled run, «Синергія», «Перенесення фічі», «Ревізор», «Тестувальник», or a native session.
- **Storage and routes.** Delegations are kept on this machine only (SQLite `delegations`,
  `delegation_models`). `GET /api/sessions/:id/delegations` lists a session's;
  `POST /api/delegations/:id/filed` with `{ taskId, title, description, projectIds, model?, effort? }`
  records the card, and `POST /api/delegations/:id/reject` rejects. An unknown id answers 404, an
  already decided proposal 400. The launch itself is `POST /api/sessions/from-task`.

### «Посіпака» (autonomous runs)

«Посіпака» (code id `minion`) works your backlog while you do something else (spec:
`docs/specs/2026-10-23-minion-auto-run.md`). On a machine where you activated it for a project,
it takes **your own** cards that allow automatic execution and brings each one to a pull
request with nobody watching.

- **What it takes.** A card of an activated project, in `backlog`, of type «Автовиконання
  (Посіпака)», created by the account signed in on this machine, unassigned or assigned to
  it, neither a «Глибокий аналіз» nor a Jira/Linear ticket. The oldest one first, across all
  activated projects. Only your own cards, because the minion runs them with your account, your
  `.env` and your `GIT_TOKEN`: the database keeps a card's author as created, lets only the
  author switch automatic execution on, and switches it off when anyone else edits what the
  card asks for.
- **Activation.** «ШІ-команда» → project → «Агенти» → «Посіпака» (its page,
  `/ai-team/agents/minion`) → «Активувати на цій машині».
  It is stored on this machine only (SQLite `minion_projects`), for any number of projects, and
  needs the project bound to a local repository. Deactivating stops taking new cards; a run in
  progress goes on.
- **How many at once.** One cap for the whole machine, across its projects: 1 by default, up
  to 8, set on the same page. A minion run starts only on a free agent slot and only while none
  of your own sessions waits for one («Ресурси машини»), so your launches never queue behind it.
- **A run.** An ordinary agent session of the card's project in a fresh worktree, on your
  runtime, with the card's model and effort and every rule of the repository and the project
  (CLAUDE.md / AGENTS.md, skills, docs policy, `.env`). Its instruction and assigned skills are
  the «Посіпака» agent's in «ШІ-команда» → workspace → «Агенти». It cannot ask questions — the
  ask tool is off — so it decides within the card, checks its work against the card's
  acceptance criteria and the project's checks, and ends with a verdict through the
  `report_outcome` tool of its `kermanych` MCP server:
  - `ready` (or a try to open the PR itself, with no verdict): «Ревізор» checks the branch first
    («Перевірка перед ПР», above) and the run answers its findings once — nobody can
    skip a minion's check. Then Kermanych completes
    the documentation once if the project requires it and it is
    missing, and runs «Створити ПР» as usual — the PR is opened with the project's
    `GIT_TOKEN` from this machine, and its title starts with `[Minion]` (e.g.
    `[Minion] fix(api): handle an empty list`) — and the card lands on «На ревʼю». A `ready`
    with nothing changed on the branch lands there with «потрібне рішення: немає змін» instead,
    before any PR turn. A blocker the reviewer left open does not stop the PR: it opens with the
    blocker first in `## Review`, and the card waits on «На ревʼю» with «потрібне рішення:
    Ревізор лишив незакритий блокер» — a result for a person, not a failed run;
  - `not_needed`: the problem is already fixed, the card repeats another one, or the code it
    names is gone. The agent changes nothing and gives the evidence; when the branch has no
    changes, the card closes in «Завершені» with «не потрібно» and the evidence in its tooltip, and
    the finding it was filed from becomes resolved, «вже не актуально».
    Changes left on the branch put it on «На ревʼю» with «потрібне рішення» instead. The
    project's carry files (`.env`) do not count as changes;
  - `needs_decision`: the card lands on «На ревʼю» with «потрібне рішення» and the reason — in
    your agent language, its first sentence naming the decision needed. Answer the session in
    «Агенти» and the minion goes on under its own rules and opens the PR when it is done, or take
    the session back with «Продовжити зі мною» / «Глибокий аналіз» (below).
- **Old cards and findings.** Most of what it runs is findings and old backlog cards, so its
  default instruction has it check first that the card still applies (`not_needed` when it does
  not, `needs_decision` when the problem does not reproduce or the code exists only on another
  branch), make the smallest change that meets the acceptance criteria, stop with a plan instead
  of changing a public API or a schema, adding a migration or a dependency, or spreading over
  many files, and leave a check that already fails on the base to the PR's `## Testing` and a
  finding. A card filed from a «Знахідка» also gets a line naming its kind and the default skill
  `minion-findings`, with rules per kind: reproduce a bug and keep a test that fails without the
  fix; reproduce a security problem only locally, keep secrets and exploit steps out of the PR,
  and leave key rotation and access policy to a person; keep behaviour for tech debt; change only
  documentation for a docs finding. «Бібліотека» or a skill of that name in the repository
  overrides it, and switching it off drops it.
- **A finding that may be fixed already.** Before a run of a card filed from a «Знахідка» on
  this machine, Kermanych looks at the files the finding's evidence names and lists the commits of
  the base branch that changed them since the report (`git log --since`). The run gets them after
  the kind line, with the rule to check first whether the problem is still there and to finish
  with `not_needed`, naming the commit, when one of them fixed it. With no such commits it is told
  that the files did not change. The result stays on the finding, so its row in «Знахідки» (on
  the board and in the session) reads «Перед «Посіпакою» <дата>: файли з доказів змінено на базі —
  N комітів» with the commits. A finding whose evidence names no file gets no check.
- **Time limits.** The work has 2 hours, from the launch to the verdict. The turn that reported the
  verdict then has 30 minutes to end; a second report does not extend them. After it, each turn
  Kermanych starts has 30 minutes of its own: the answer to «Ревізор»'s findings, the
  documentation, the PR (spec: `docs/specs/2026-12-31-post-verdict-time-caps.md`). Past a limit the
  agent is told to stop and report; 10 minutes later the turn is stopped. The card waits on «На
  ревʼю» with «потрібне рішення» and what ran out of time, and the run counts as failed — also when
  its PR did open, which then stays the result. A pause on the plan's usage limit, a wait for an
  agent slot and the time the app is closed do not count. Once you write to the run or restart it,
  it has no limits. They are not settings.
- **When it pauses.** Two failed runs in a row pause it on this machine: a launch that fails,
  a crash, a turn an error of the model's provider ended, a turn that ends without a verdict, a
  `ready` with no changes or without a PR, a `not_needed` that left changes, or a run past one of
  its time limits. A turn the plan's usage limit cut is none of these: the session waits for the reset and continues
  ([«Пауза на ліміті»](#plan-usage-limit-пауза-на-ліміті)), and neither is a turn a restart of the
  app cut: the run goes on where it was
  ([«Продовжити після перезапуску»](#restart-продовжити-після-перезапуску)). A signed-out AI provider
  pauses it at once, before it takes a card. «Продовжити» on the «Посіпака» card or ▶ on «Карта
  агентів» resumes it. Stopping a minion session yourself is not a failure, and the minion does
  not take that card again.
- **After the merge.** Once a run's PR is merged, its session and card close by themselves and the
  worktree goes, so they do not pile up on a machine where nobody opens them. By default the sessions
  of [delegated tasks](#delegated-tasks-доручення) close the same way. The project setting
  that changes this, and what keeps a session open, are in «After the merge» of the PR feedback loop.
- **Where you see it.** The «Посіпака» mark on its cards and sessions, the `[Minion]` prefix of
  its PR titles (any PR opened from its session, «Створити ПР» by hand too; on GitHub,
  `is:pr Minion in:title` finds them), «потрібне рішення» on
  the cards that wait for you and «не потрібно» on the ones it closed, the outcome in the card's
  session report (`session_report.minion`, readable from every machine), the strip above «Карта
  агентів», and its bot icon beside each project in the left sidebar it is activated for on this
  machine. Routes: `GET /api/minion`, `PUT /api/minion` (`{ cap?, paused? }`),
  `PUT /api/minion/projects/:id` (`{ active }`); the socket event `minion_update`.
- **An always-on machine.** Install Kermanych there, sign in with **your own** account (a
  separate account would find no cards of its own), bind the projects, put `GIT_TOKEN` into
  their `.env`, log the AI provider in, and activate the minion. Keep the window open: closing
  it quits Kermanych, and its runs end as `stopped`. While a run is in progress the app keeps
  the Mac from idle sleep (the screen may turn off); otherwise the machine sleeps as usual, so
  set macOS not to sleep on a dedicated box. The desktop app keeps its sign-in fresh while the
  window is hidden. Signing out on one machine currently signs you out on all of them.
- **Hand a session over: `/minion`.** In a session of your own you can send the minion in
  yourself (spec: `docs/specs/2026-11-09-minion-takeover.md`): type `/minion` in the composer
  (it is in the `/` command list as «Передати Посіпаці») or press the bot icon left of «⋯» in
  the session header. Text after the command reaches the agent as your parting words. From then
  on the session is a minion run like the ones above: the agent finishes the task this
  conversation agreed on, decides the open questions itself (a question it was waiting on
  included) and lists those decisions in the PR, then reports a verdict, and Kermanych runs the
  docs and PR turns. The agent is restarted on the same conversation first, because only a fresh
  child gets the ask tool switched off and `report_outcome` — a turn in progress is cut, like ■.
  It works for an open agent session with a branch, also on a project where the minion is not
  activated; a research, discussion, review, design, «Синергія», scheduled or native session is
  refused. The run takes a place in the machine's minion cap and has the same time limits, but its
  result counts toward neither the failures nor the pause. Writing to the session goes on with
  the run, as with any minion run; `/minion` again hands it over again.
- **Take a session back: `/take`, `/deep`.** The reverse of `/minion` (spec:
  `docs/specs/2026-12-14-minion-needs-decision-handoff.md`). «Продовжити зі мною» (`/take`) and
  «Глибокий аналіз» (`/deep`, «Продовжити як глибокий аналіз» in the `/` list of a minion
  session; in any other session `/deep` stays the helper «Думай глибше») sit beside
  «потрібне рішення» in the session header, and on the «Дошка» card when its session is on this
  machine (the card button also opens the session). Either one keeps the conversation and the
  branch, and the session stops being a minion run: the agent is restarted on the same
  conversation with its tools for asking you back and without `report_outcome`, and is told that
  its analysis is the starting point and the card's minion rules (smallest change, stop before an
  API or schema change) no longer apply. `/take` has it ask the decision its report named before
  implementing it; `/deep` makes the session a «Глибокий аналіз» — the task document and your
  questions first, code after your approval. Text after the command reaches the agent as your
  words. «потрібне рішення» leaves the card at once and the card moves on with the session's new
  turn; the minion's report stays in the transcript. The run counts toward neither the failures
  nor the pause, and «Аналітика» counts the session as an ordinary agent session from then on.
  It works for any open minion session, a run still working on its own included (its turn is
  cut, like ■).

### «Тестувальник» (QA runs)

«Тестувальник» (code id `tester`) walks the card's QA checklist in the live browser — or, in a Mobile
project, on the session's device — item by item, and records a verdict for each (specs:
`docs/specs/2026-11-04-qa-tester-agent.md`, `docs/specs/2026-11-04-tester-mobile-device.md`).

- **Where it starts.** «Виконати» in the «Тестування» step of the «Завершити» sheet and «Виконати
  тестування» in the header of the session's **QA** tab. It is a separate child session `тестування: <name>` next to the doer, like
  a review: it reads the code but never edits or commits it. It needs a project with a browser (and
  then the desktop app) or a Mobile project (either build; a back-end project cannot be tested), a
  session started from a card, a valid `.kermanych/preview.json` in the doer's directory (the preview
  itself may be stopped: the tester starts it), and a doer that is not mid-turn; otherwise the button
  is disabled with the reason. One tester per session at a time: while it runs, the button reads
  «Тестування триває» and opens it. It takes an agent slot like any session.
- **Which items.** The first run checks every item. Once items carry verdicts, the button offers
  «Непройдені» (failed, blocked and untested — the default) or «Усі»; a run clears the old verdicts of
  the items it is about to check. When the card has no checklist yet, the tester composes one first
  (skill `qa-tester`), saves it to the card and walks it. A session without a card cannot be tested.
- **The browser.** It drives the doer's live preview (starting it when it is not running) from a
  browser of its own: a temporary partition, signed out on every run, so it never signs you out of the
  project's browser. The back end it talks to is whatever the doer's **Змінні** (`.env`) say. Watch it
  in the tester session's «Браузер» tab. A sign-in the agent cannot pass (OAuth, SSO) is yours to
  complete there.
- **A Mobile project.** The tester drives the doer's own device and preview, not a copy. Its first
  `preview_start` restarts the doer's preview with the app's data cleared — `pm clear` on Android;
  on iOS the app is uninstalled and the simulator's keychain reset — before `setup`, the services and
  `install`, which put the app back, so every run starts signed out on a fresh build of the worktree.
  The button says so: «Дані застосунку на пристрої сесії буде очищено, а превʼю перезапущено». Its
  device tools are refused until that start has run. Until the run is handed over or discarded, the
  doer's `device_*`, `preview_start` and `preview_stop` are refused (`preview_status` and
  `preview_logs` still answer); your own ▶ / ◼ and input are not locked. The tester session has a
  «Пристрій» tab with the doer's device (the same screen, controls and pause), and the doer's tab
  shows «Пристрій зайнятий тестуванням» with a link to the run. Logins and passwords are typed with
  `device_type_credential`, and a value pasted through the device clipboard is wiped from it
  afterwards. «Сторінка входу» takes a deep link there (`myapp://login`), which the tester opens on
  the device; a path such as `/login` is ignored.
- **Verdicts.** Each item gets ✓ passed, ✗ failed or ⏸ blocked with the agent's note (and a screenshot
  under `docs/qa/<date>-<branch>/` for a failure), next to the human checkbox, on the QA tab and in the
  board's card dialog. The checkbox keeps meaning «a person checked it»; the tester never ticks it.
  Verdicts are written item by item through the `report_qa_result` tool and show up live.
- **After the run.** ⤴ «Передати виконавцю» sends the doer one message with every failed and blocked
  item, its note and screenshot, then closes the run; when everything passed it just closes it.
  «Відкинути» closes it without a message. Screenshots are not committed by the tester. «Завершити» on
  the doer stops a running tester first.
- **Settings.** «⚙ Налаштування тестування» at the bottom of the «Тестування» rail opens them in the
  centre for the selected project (`/testing?settings=<projectId>`; spec:
  `docs/specs/2026-12-03-testing-settings-on-testing-page.md`): test accounts (name or role,
  login, password, note), the sign-in page path and notes for the tester (test data, what never to
  press). They are stored on this machine only (SQLite `tester_accounts`, `tester_settings`). The agent
  sees account names, logins and notes, never a password: the `browser_type_credential` tool types it
  into the page on the api side, and neither the transcript nor the tool result carries it. The
  instruction and skills are the «Тестувальник» agent's on the workspace scope, as for every agent.
  The same accounts and sign-in page serve your own **Увійти як** in every session browser of the
  project (see [Session browser](#session-browser)), and the agent and research sessions of the
  project, which sign in to the preview with them on their own.
- **Model and speed.** A run starts on Claude Sonnet 5.5 (`claude-sonnet-5-5`) at effort «Низький»
  (spec: `docs/specs/2026-11-18-faster-tester-runs.md`): it walks a known flow in many short turns, so
  its time is the model's per-turn latency. «Модель» and «Зусилля» on the same settings page choose
  another pair for the project on this machine (SQLite `tester_settings.model`, `.effort`); a model the
  machine's catalogue lacks falls back to the project's default model. The pair is stored on the
  tester's session row (`sessions.model`, `.effort`), so a run the slot queue replays after a restart
  starts on the same pair. Kermanych's appended contract also asks the agent to put an action and the
  check of its result into one step.
- **The checklist is kept.** «Створити ПР» asks for a QA checklist only when the card has none, so a
  second PR run no longer wipes ticks and verdicts. Ticks and verdicts are written per item in the
  database (`qa_checklist_patch_items`, `qa_checklist_set_if_empty`, migration
  `20261104090000_qa_checklist_item_functions.sql`).
- **Routes.** `POST /api/sessions/:id/qa-run` (`{ scope?: "all" | "open" }`),
  `GET` / `PUT /api/tester/projects/:id`; the socket event `qa_checklist_update`.

### «Тестування» (scenario runs)

The «Тестування» tab, right after «Синергія», keeps the project's key user flows as saved scenarios
and has an agent walk one in the live app (spec: `docs/specs/2026-12-02-testing-scenarios.md`).

- **A scenario** is a title, the flow in your own words («залогінитись → створити товар →
  активувати/деактивувати») and a list of steps, each an action with its expected result.
  «✦ Розбити на кроки» turns the words into steps with one model call (the «Тестувальник» model of
  the project, Claude Sonnet 5.5 by default) that reads the app's code in the project's checkout
  (`read`, `grep`, `glob`; no tools when the project has no checkout on this machine) and knows the
  test accounts by name and note, the sign-in page and the notes from the testing settings — never a
  login or a password (spec: `docs/specs/2026-12-04-ground-step-drafts.md`). A sign-in step names the
  account («увійдіть як «admin»»). What the operator has to act on — a role no test account has, a
  control the model could not find in the code — shows as a warning above the steps; edit the list or
  write the steps by hand. A step can also be another scenario of the project («↳ Залогінитись»): a
  run takes its current steps, any depth, and shows them as a group. A reference that leads back to
  the scenario itself is refused, and so is deleting a scenario another one uses; a scenario a run
  would walk more than once («Логін» directly and again inside another reference) is warned about in
  the editor. «Після запуску» holds clean-up steps that run always, also after a failure.
- **Shared with the team.** Scenarios, runs, verdicts, screenshots and runs' discussions are in the
  cloud (tables `test_scenarios`, `test_scenario_refs`, `test_runs`, `test_run_filings`,
  `test_run_messages`, private bucket `test-run-images`, migrations
  `20261202090000_testing_scenarios.sql`, `20261206090000_testing_explorations.sql` and
  `20261214090000_testing_verdict_disputes.sql`). Every member of the project
  reads, writes and deletes scenarios; during a run its verdicts are written only by the machine of
  the member who started it, and afterwards only by the tester's reply in «Обговорення» (below); a
  run is deleted by its author or the workspace owner. Test accounts and passwords
  stay on each machine («⚙ Налаштування тестування», the same settings «Тестувальник» uses): a step
  names an account, each machine types its own password.
- **Settings.** «⚙ Налаштування тестування», pinned at the bottom of the rail, opens the project's
  test accounts, sign-in page, notes, model and effort on this machine in the centre (see
  [«Тестувальник» → Settings](#тестувальник-qa-runs)). Leaving them with unsaved changes asks first,
  as the scenario editor does. A link to them from another project («ШІ-команда», **Увійти як**)
  switches to that project.
- **Running.** «▶ Запустити» asks what to test:
  - **Гілка** — a testing copy of `origin/<branch>` on this machine (a detached worktree under the
    project's worktrees folder, `kermanych-testing/<branch>`) with its own live preview. Each run
    fetches the branch, resets the copy to it (`git clean -fd`: ignored files such as
    `node_modules` stay, so a repeated `setup` is quicker) and restarts the preview. A copy unused for
    7 days, or whose branch is gone from origin, is removed by Kermanych; the project's copies can
    also be removed by hand. A removed copy takes the local agent sessions of the runs made on it
    along (their «Лог» and omp conversation files); the runs' results stay in the history. The back
    end the app talks to is whatever the project's `.env` says.
  - **Сесія** — an open agent session of the project: its worktree and preview, as «Тестувальник»
    uses them. Refused while the session is mid-turn or a QA run of it is open.
  One run at a time per branch copy and per session: the next waits in «Зараз» and starts when the
  first ends; different branches run side by side. A run takes no agent slot. The form also warns
  when the project has no test accounts on this machine (the agent then tests without signing in)
  and links to the settings.
- **The agent** («Тестування за сценарієм», instruction in «ШІ-команда → Агенти») works in its own
  temporary browser (or, in a Mobile project, on the device after a clean start), signs in with
  `browser_type_credential`, reports each step with `report_step_result` (✓ / ✗ / ⏸, a note,
  a screenshot Kermanych takes for a failure) and anything else it notices with
  `report_test_problem`. A step that names an account or a role is done with that account; with no
  such account it is blocked, never passed with another one, and a step done differently from how it
  is written says what differs in its note. It puts `[kermanych-test] <date time>` into the name of
  everything it creates. When a referenced scenario fails, the rest of the main steps are marked
  blocked and the clean-up still runs. It never asks: you can write to it during the run («я сам
  увійшов через Google»), and it goes on without waiting for an answer. «■ Зупинити» ends a run at once.
- **After a run.** The centre shows the agent's summary and every failed or blocked step and noticed
  problem with its screenshot. «Створити задачу» files one card / Jira issue / Plane work item for the
  issues you tick; «Створити задачу →» files one issue (the task form, as for «Знахідки»). A filed
  issue shows its card or key and cannot be filed again. «Видалити запуск» removes the run from the
  history and, when this machine ran it, its agent session (the «Лог» and the omp conversation file).
- **Disputing a verdict.** When the agent got a step wrong — marked a correct flow ✗, or passed a
  broken one — any member of the project, not only the one who ran it, opens «Оскаржити» on the step
  (in «Кроки» or on the issue) or the run's «Обговорення» tab, next to «Кроки» and «Лог» once the run
  has ended, and explains why (spec: `docs/specs/2026-12-14-testing-verdict-dispute.md`). The
  tester answers with one model call on the writer's machine (the testing settings' model; their
  effort, «Середній» when none is chosen; read-only tools in the project's checkout): it rereads the
  step, its note and screenshot, the summary and the discussion, and either changes the verdict or
  says why it keeps it — people do not change verdicts themselves. A changed verdict shows the
  agent's verdict from the run struck through, with who disputed it and when; the run's status
  follows (a run is ✓ once no step is ✗ or ⏸; a stopped run or one that ended in an error keeps its
  status). Only a verdict the agent gave can be disputed: not a
  step it never reached, and not one Kermanych blocked after a failed group — a rerun settles those.
  The correction changes this run only, not the scenario or later runs. The thread is read when the
  tab opens; teammates' new messages appear on the next opening.
- **Refining the steps.** Once a run has verdicts for a scenario's own steps, its editor offers
  «✦ Уточнити кроки за запуском» (also «✦ Уточнити кроки» on the run): the model rereads the code and
  rewrites the steps whose wording the run showed wrong — a control that is elsewhere, an account that
  does not exist, a step passed only in another way — from the agent's notes and summary. A step that
  failed because the app is broken stays. The editor lists each change («Було / Стане» and why);
  «Застосувати» changes the form and «Зберегти» saves it. A referenced scenario («Логін») learns from
  the newest run that walked it inside another scenario.
- **Exploring instead of writing a scenario.** «✦ Дослідити застосунок», under «+ Нове тестування»,
  starts a run with no scenario (spec: `docs/specs/2026-12-06-exploratory-testing.md`). The form asks
  for the same target (branch or session) and, optionally, «На що звернути увагу». The agent
  («Дослідницьке тестування», instruction in «ШІ-команда → Агенти») behaves like a person who sees
  the product for the first time: it follows the menus and buttons it sees, with no direct addresses
  and without reading the code to find its way, looks around, picks one user flow and walks it. It
  is told the project's saved scenarios and the flows earlier explorations built, and picks one they
  do not cover; your hint decides otherwise. Each step it performs is recorded at once with
  `record_flow_step` (the action, what the app showed, ✓ / ✗ / ⏸, a screenshot for a failure), so the
  «Кроки» column fills in live; `describe_flow` names the flow, and `report_test_problem` records
  what a newcomer would stumble over (an unclear label, a dead end, a control that is hard to find).
  One exploration builds one flow of at most 40 steps. It marks what it creates with
  `[kermanych-test]`, deletes or changes only what this run created, sends nothing to real people,
  leaves the account it signed in with alone, and records the steps that clean up after it apart:
  they become «Після запуску». The run queues, prepares and shows like a scenario run and takes no
  agent slot; the model is the testing settings' one, and the effort, when none is chosen there, is
  «Середній» rather than «Низький». Finished explorations of the whole team are listed in the rail
  under «Дослідження». «Зберегти як сценарій» opens the editor of a new scenario filled with the
  flow's title, description, steps and «Після запуску»; nothing is saved until you press «Зберегти».
  The saved scenario links back to its exploration (`test_scenarios.source_run_id`), and the
  exploration shows «Відкрити сценарій» instead. Failed steps and problems are filed as tasks like
  any run's. «↻ Дослідити ще раз» explores again with the same target and hint; a stopped
  exploration keeps the steps recorded so far, and one that ends without a single step ends as an
  error.
- **Limits.** As «Тестувальник»: a project with a browser runs in the desktop app only, a Mobile one
  in either build, a back-end project not at all — scenarios and history stay viewable and editable
  there. A run interrupted by quitting Kermanych ends as an error. So does one whose agent works
  longer than 60 minutes, a pause on the plan's usage limit aside: the agent is stopped, the run
  says «Перевищено ліміт часу» and keeps the steps reported so far, and the next run on the same
  branch or session starts (spec: `docs/specs/2026-12-31-post-verdict-time-caps.md`). Writing to the
  agent does not extend it.
- **Routes.** `POST /api/testing/runs` (`{ projectId, scenarioId, target: { kind: "branch", branch }
  | { kind: "session", sessionId } }`; an exploratory run sends `exploration: { hint }` instead of
  `scenarioId`), `POST /api/testing/runs/:id/stop`,
  `POST /api/testing/draft-steps` (`{ projectId, text }` → `{ steps, warnings }`),
  `POST /api/testing/refine-steps` (`{ projectId, runId, scenarioId, title, description, steps,
  cleanup }` → `{ changes, warnings }`), `POST /api/testing/runs/:id/messages` (`{ text, stepId? }`
  → `{ message, reply, run }`), `GET /api/testing/projects/:id/copies`,
  `DELETE /api/testing/copies/:id`, `DELETE /api/testing/runs/:id/session` (a deleted run's agent
  session on this machine; when another machine ran it, that machine's housekeeping removes its
  session, at start or within 6 h); the socket event `test_run_update`.

### Agents («ШІ-команда → Агенти»)

A short list of Kermanych's own agents (spec: `docs/specs/2026-11-03-ai-team-agent-pages.md`),
grouped by stage of work: «Виконання», «Синергія», «Перевірка і здача», and the two with no
instruction of their own. Each row has the agent's icon, one line on what it does, «переписано»
when its instruction is not Kermanych's default, and the number of assigned skills. A row opens
the agent's page, `/ai-team/agents/<id>` (deep-linkable; an unknown id lands on the list). The
page explains how the agent works: when it runs, what it does, what it gets (each `{{hole}}`),
what Kermanych appends that no override changes, and how it ends.

- **Workspace scope:** the page edits the agent's instruction and its skill sequence. Leaving the
  page with an unsaved instruction asks first; switching the project or workspace in the
  sidebar drops the draft.
- **Project scope:** the same list, and the page is read-only. It shows what this project's
  launch gets — the project's own row, else the workspace's, else the default (the source is
  named) — and links to the workspace scope. «Посіпака»'s page also has its machine block
  (activation, cap, pause); the pages of «Тестувальник», «Тестування за сценарієм» and
  «Дослідницьке тестування» link to
  «Тестування» → «⚙ Налаштування тестування», where the project's test accounts, sign-in page,
  notes and model are; «Маркетолог»'s page lists the project's analytics MCP servers
  (PostHog, Google Analytics) with «Перевірити», or links to «MCP-сервери» when there are none.
- **User scope:** no agent layer.

### Skills («ШІ-команда → Навички»)

A skill is a named instruction pack an agent can use. A session can get skills from three
places:

| Source | «Керманич» (omp) | native session |
| --- | --- | --- |
| the repository's `.omp/skills`, `.claude/skills`, `.agent(s)/skills`, `.codex/skills`, `.github/skills` | finds all of them itself | whatever the harness finds |
| your home folders (`~/.omp/agent/skills`, `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`) | finds them itself | whatever the harness finds |
| the Kermanych library (user, project and workspace rows plus the defaults) | as a library the model picks from | no |

A skill **assigned** in «Агенти» or «Тригери» is pasted into the agent's instruction. A
repository skill with the same name always wins over a library skill. When its `SKILL.md` is really a
symlink out of the repository (the file or its folder; for a multi-repo session, out of that one
repository), Kermanych does not add its text to the prompt and gives no library text instead: the
session's log, the «Розклад» run and the settings say why. A link that stays in the repository works,
and the harness still follows either one itself.

- **Import from disk.** «Імпортувати з диска…» lists the skills in the four home folders on this
  machine. «Інша тека…» browses any folder, hidden ones included, and takes either one skill
  folder or a folder of skills. Picking a skill opens the usual editor with its name, description
  and text filled in. Saving stores a **copy** at the scope you are on. The copy is a snapshot:
  later edits to the file do not reach it, and the skill's other files (`scripts/`, references)
  are not copied. The editor lists them. An import never overwrites a skill you already have.
  At project scope it refuses a name a repository skill owns, because that copy would never be
  used.
- **From the repository.** At project scope the pane shows a read-only «З репозиторію» block for
  the bound checkout's skills. «Агенти» and «Тригери» offer those names for assignment.
- **Where a library skill comes from.** A user, project or workspace row with a default's name
  replaces that default for every session it reaches. In a session's transcript a skill read is
  badged `бібліотека` for a default and `користувач`, `проєкт` or `воркспейс` for a library row.
  A row that replaces a default adds `· замість дефолту`, so you know which scope's row to delete
  to get the default back. The `SKILL.md` Kermanych writes for a library row opens with a comment
  that names the same scope, so the agent reading `skill://<name>` sees it too. «Редагувати» on a
  default you have not replaced yet opens on the default's own text; saving creates the row that
  replaces it. Saving a default's name with an empty text asks first, because every session would
  then get an empty skill under that name.
- **Routes.** `GET /api/skills/import/roots`, `GET /api/skills/import/scan?path=`,
  `GET /api/skills/import/read?dir=` (reads only `SKILL.md`), and `GET /api/fs/list?hidden=1`.
  Spec: `docs/specs/2026-10-22-skill-import.md`.

#### Agents improve your skills

A managed session's agent can improve a library skill it used, the way Hermes Agent does (specs:
`docs/specs/2026-11-04-skill-self-improvement.md`, `docs/specs/2026-11-06-skill-improvement-reflection.md`).
It calls the `improve_skill` tool of its `kermanych` MCP server. Nothing waits for approval: the
change applies at once, and you can roll it back.

- **When.** Kermanych ends «Створити ПР» and «Закоміти» with its own step,
  after the instruction (default or overridden) and every other block: the agent looks back over
  the session at the library skills it used and calls the tool for each lesson it has not
  recorded yet. A «Посіпака» run's PR goes through the same turn. The agent may also call the tool
  on its own at any point.
- **The level** in Settings → «ШІ-провайдер» → «Вдосконалювати навички» (per account) sets the
  bar, in the same words in the tool's description and in that step:
  - «Вимкнено» (`off`): no tool, no step, and a running session's call is refused;
  - «Обережно» (`conservative`): you corrected how the agent did a kind of task a skill
    describes, the skill proved wrong, outdated or missing a step, or a non-obvious method worked
    after failed attempts;
  - «Помірно» (`moderate`, the default): the same, plus repeated friction — the agent went wrong
    more than once on a step the skill should have foreseen, or you had to clarify something it
    could have said up front;
  - «Активно» (`active`): the agent reviews every skill it used and records each lesson an event
    in the session showed; a skill that served it well is left alone.

  At every level a lesson rests on something that happened in the session (a correction, a
  command that failed or was redone, a wrong step undone), and its reason names it; a risk that
  could have happened is not a lesson. Every level excludes one-offs, environment failures,
  attempts that never worked, claims that a tool does not work, facts about one repository,
  secrets, and flaws in Kermanych's own turn instructions (those go to a «Знахідка»; spec
  `docs/specs/2026-11-07-skill-improvement-review.md`). The step follows a new level at
  once; the tool's description follows it in sessions launched afterwards. Routes:
  `GET /api/account/skill-improvement` → `{ level }`, `POST /api/account/skill-improvement`
  (`{ level }`). «ШІ-команда» shows the step under the PR and commit agents.

- **Where it lands.** In your personal layer: a user-scope row with the skill's name, which outranks
  the project, workspace and default text in your next sessions on every runtime that receives
  the library. Teammates are not affected. The personal layer applies in all your projects, so
  the agent writes only general lessons; a fact about one repository goes to a «Знахідка» as a
  proposal for that repository's `AGENTS.md` or docs instead.
- **What it may change.** Existing library skills it saw in the session — yours, the project's, the
  workspace's and Kermanych's defaults — by exact replacements: each `find` must occur exactly once
  in the skill's current text. It creates no skills. Repository skills (they outrank the library,
  so a copy would never be used) and skills from home folders are refused.
- **A skill that changed under the session.** When the skill's text changed after the session was
  launched (another session's improvement, an edit in «Навички», a rollback), the session's first
  call for it is refused with the current text and the summaries of those changes, so two sessions
  do not record the same lesson; a second call goes through. The api keeps what each launch was
  handed in memory: after a restart no call is refused for this.
- **Limits.** At most 5 improvements per session; a skill may grow to 64 000 bytes. Each change is
  recorded in the cloud table `skill_improvements` (only you read it; the newest 100 are kept).
- **Who gets the tool and the step.** Managed agent sessions (deep analysis and
  «Посіпака» runs included) and researches (the tool only: a research has none of the three turns).
  Not native sessions, discussion and review forks, or tester runs. A session whose agent was
  launched while the level was `off` gets no step until it is relaunched with the tool.
- **Seeing and undoing it** happens in ЦУК's «Центр сповіщень» (below).
- **Before shipping the client** apply `supabase/migrations/20261104120000_skill_improvements.sql`
  and `supabase/migrations/20261106120000_skill_improvement_level.sql` to the team's project (see
  «Applying a migration to the team's project»). The second replaces `profiles.skill_improvement`
  with `profiles.skill_improvement_level` (`off` stays off, on becomes `moderate`); an older client
  then keeps its «unknown = on» fallback and cannot save its old switch until it is updated.

### MCP servers («ШІ-команда → MCP-сервери»)

The project's MCP servers live in its repository, and Kermanych shows and edits them there (spec:
`docs/specs/2026-11-14-project-mcp-servers.md`). It keeps no copy of its own and commits nothing.
The section exists at project scope only and reads the files at the git root of the bound
checkout, because that is where every session's harness starts. It also reads the same files in
the commit new sessions fork from — the base branch, or `origin/<base>` when the local branch is
only behind it, as of the last fetch — because a server merged there through a session's pull
request reaches every new session before the checkout is pulled.

| File | omp | claude | codex |
| --- | --- | --- | --- |
| `.mcp.json` | yes | yes | no |
| `mcp.json`, `.omp/mcp.json`, `.claude/mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json` | yes | no | no |
| `.codex/config.toml` (`[mcp_servers.*]`) | yes | no | yes |

- **The list** has one card per server name, merged across those files, in two groups:
  «Підключені» (the git root, what sessions get) and «Не підключені» (a bound subfolder, where no
  session starts; the group says so once). A card shows the command or URL, «Агенти» as omp /
  claude / codex chips (a harness that does not see the server is struck through, and its tooltip
  names the files it does not read), «Файли», and «Змінні» with where each value is (`.env`,
  Kermanych's environment, or not set). A variable can be set from the card, or its value in
  `.env` replaced («Задати», Enter saves, Escape cancels). The toolbar above the list holds the
  repository path and «Додати сервер». «не закомічено» marks `.mcp.json` or `.codex/config.toml` that
  `git status` lists: new sessions fork from the base branch, so they get a change once it is
  committed and pushed. Running sessions get it after a restart. A server the base branch has
  and the checkout's files do not shows in «Підключені» too, with its files named as
  `origin/<base>:.mcp.json`, and is read-only: «Перевірити» runs it as the base defines it, and
  when the checkout is on the base branch «Підтягнути» pulls it in (the footer's
  `git pull --ff-only`), after which it is edited as usual.
- **Problems come with their fix** on the card:
  - the server's command (`uvx`, `npx`, …) is not on Kermanych's `PATH` on this machine → the
    install command for this platform when one is known (Homebrew on macOS for `uv`, `node`,
    `bun` and Docker; on Linux the install scripts of `uv` and `bun`) with «Скопіювати», and
    «Оновити», which reads the card again. Kermanych takes `PATH` from the login shell once, at
    start: a command installed somewhere that `PATH` did not have yet is found after a restart;
  - codex has no table for the server → «Додати в codex» (the same definition saved again, which
    writes the table);
  - codex's table differs → «Порівняти» shows both tables and replaces only after you confirm;
  - the server cannot be written for codex → the reason, without an action;
  - the server is only in another root file (`.cursor/mcp.json`, …) → «Скопіювати в .mcp.json»;
  - a subfolder server whose name the root `.mcp.json` already has → «Видалити копію»; another
    subfolder server → «Перенести в корінь» or «Видалити».
- **The catalog.** «Додати сервер» opens a catalog of popular servers (spec:
  `docs/specs/2026-11-16-mcp-catalog.md`), by group: browser and tests (Playwright, Chrome
  DevTools), code and issues (GitHub, Linear, Atlassian, Sentry), docs (Context7, Notion), design
  (Figma), backend (Supabase, Neon, Vercel, Stripe), analytics (PostHog; Google Analytics through
  Stape's hosted server or Google's own local one) and web search (Brave Search, Firecrawl), with
  a search and «Власний сервер» for anything else. A card says how the service signs in: no key,
  a key (the form asks for it, links to where it is issued, and stores it in `.env`), or OAuth
  (sign in inside the agent after saving). A pick fills the form, which you review and save as
  usual; a name already in `.mcp.json` shows as «вже додано». Supabase is added read-only
  (`?read_only=true`); PostHog read-only and without persons or session recordings
  (`?readonly=true&features=…`); Google's GA4 server needs `uv` (`brew install uv`), a Google Cloud
  project with the Analytics Admin and Data APIs, and in `.env` the path to a credentials JSON and
  the project id. Local (`npx`, `uvx`) entries name an exact package version, never `@latest`, so a
  new release reaches agents only through a reviewed bump. The entries live in
  `apps/ui/src/lib/mcp-catalog.ts`, and a test holds each of them to saving cleanly, reaching
  codex and, for a local one, being pinned.
- **Editing.** «Додати сервер», «Змінити» and «Видалити» write the root `.mcp.json`. Unknown keys
  of a server (`timeout`, `oauth`, …) and the file's indentation are kept. Every write also sets
  the server's `[mcp_servers.<name>]` table in `.codex/config.toml`: env values of the form
  `${KEY}` become `env_vars`, `Authorization: Bearer ${T}` becomes `bearer_token_env_var`, a
  header that is one `${V}` becomes `env_http_headers`. Only that table changes; comments, other
  servers and its keys Kermanych does not manage (`startup_timeout_sec`, `tools.*`) stay. codex
  expands no `${VAR}`, so a server with a variable in its command, arguments or URL (or an SSE
  server) gets no codex table, and both the card and the form say so. The form shows the command
  line a session will run («Запуск»), and under a secret row the `.env` variable its value goes
  to («змінити» renames it).
- **Secrets.** A value marked «секрет» goes to the project's `.env`, and the file gets `${KEY}`
  (an env variable keeps its own name; a header is stored as `<SERVER>_<HEADER>`, and a pasted
  `Bearer …` token is stored without the scheme). At every launch in a project folder — managed
  sessions, native sessions and researches, «Посіпака», «Тестувальник», scheduled runs — Kermanych adds
  to the harness's environment the `.env` variables that folder's MCP files reference, and only
  those. A worktree has its own `.env` copy, so a value saved here reaches new sessions; change a
  running one through «Змінні» in its preview row.
- **«Перевірити»** starts the server in the git root with the api's environment plus the
  project's `.env`, asks `initialize` and `tools/list`, and stops its whole process group. The
  card shows one status line («Працює: N інструментів», or «Не запускається» and the error) with
  the tool list or the server's last stderr lines folded under it (60 s limit, because `npx -y`
  downloads on first use). A 401/403 from a URL server shows the server's own message and what to
  do. When the server is sent an `Authorization` header, its token was rejected (expired, revoked
  or wrong): the card names the variable that holds it, to replace in `.env` («Змінні» →
  «Задати»), since an OAuth sign-in would not change the header. Without that header the server
  signs in with OAuth: sign in inside the harness (`/mcp` in omp or claude, `codex mcp login`). A
  stdio server can list its tools without touching its keys, so one given `env` reads «Запускається: N
  інструментів» with «Ключі доступу не перевірено» under it: a bad key shows only when a tool is
  called. The Supabase server (`@supabase/mcp-server-supabase`) is the exception: the check also
  asks the Management API (`GET /v1/projects/<project-ref>`, or `/v1/projects`) with the token,
  project and `--api-url` the server would use, and a 401 (or a 403/404 for the project) fails the
  check with the reason; an accepted token adds «Ключ доступу перевірено». The api remembers each answer
  in memory, by the server's definition with its variables expanded, and a «Розслідування» launch
  reuses one of the last five minutes instead of starting the server again (see
  [«Розслідування»](#workspaces-projects-and-tasks)).
- **Routes.** `GET /api/projects/:id/mcp`, `POST /api/projects/:id/mcp` (`{ name, def, secrets? }`),
  `PUT /api/projects/:id/mcp/:name`, `DELETE /api/projects/:id/mcp/:name?location=root|subdir`
  (`subdir` removes the server from the bound subfolder's MCP files), `POST …/:name/copy`,
  `POST …/:name/move-to-root` (writes answer `{ view }`, or `{ conflict: { current, next } }` when
  a codex table differs; send again with `replaceCodex: true`), and
  `POST …/:name/check?location=root|subdir`. The view's `base` (`{ ref, branch, pullable }`)
  names the commit the base-branch servers (`onlyInBase: true`) come from. `GET /api/mcp/summary`
  answers the sidebar's MCP mark for every bound project at once
  (`{ [projectId]: { servers, hidden, errors } }`), from the files and the base branch's commit
  (local git reads, no fetch).

### Project documentation

A project can require that its tasks are documented in its repository. The rules live in the
framed «Документація» subsection of the project's «Основне» settings. The switch «Увімкнути
правила документації» is off by default, because it can block pull requests for the whole
project. Once it is on, every session of the project (researches, agents, discussions, reviews,
resumes) is told where documentation goes and which of it is required, whichever runtime it
uses, and Kermanych checks the required part before letting work leave the branch.

The layout is fixed and repository-relative. These folders override any skill or plugin
default, superpowers' `docs/superpowers/specs|plans` included. Each kind has its own rule:

| Group | Kind | Folder | Rules | Default |
| --- | --- | --- | --- | --- |
| Документація задачі | task document | `docs/specs/YYYY-MM-DD-<topic>.md` | off · optional · required | required |
| | plan | `docs/plans/YYYY-MM-DD-<topic>.md` | off · optional · required | optional |
| Жива документація | how the service works | `docs/schemas/` (or the project's own docs) | off · optional · required | required |
| Фронтенд ↔ бекенд | frontend handoff | `docs/handoffs/YYYY-MM-DD-<topic>.md` | off · optional · required | optional |
| | API extension request | `docs/api-requests/YYYY-MM-DD-<topic>.md` | off · optional | off |
| Екрани | design folder | `docs/design/YYYY-MM-DD-<topic>/` | off · optional | optional |

- **off** — the agent is not told about the kind; nothing is checked.
- **optional** («За потреби») — the agent writes it where it applies; nothing blocks.
- **required** — the document is required on every branch that changes the repository.

The defaults are what the single «Обовʼязкова документація» switch meant before the rules
existed, except the handoff: it used to be a checkbox in the finish sheet and is now written
where it applies. A handoff or an API request for one particular branch is asked for by name
from the session's «Документація» tab (see below), whatever the rule.

**API extension requests** are the answer to "the frontend needs something the API does not
have yet". With the kind on, the agent does not invent the backend side or fake it silently:
it writes `docs/api-requests/…` and names it in the handoff or PR. The request keeps what
binds apart from what is a guess: the client's **requirements** (the flow, the data and
events, the constraints, what the client code already relies on) bind; the **proposed
contract** is a sketch, and the **assumptions about the backend** it rests on are listed so
the backend can confirm or reject each. It also says what the client does until it ships.
A backend task that answers a request links it from its handoff and says where the built
contract departs from the proposal, and why. The handoff itself states that its contract binds
the client, marks what is not on the branch yet, and keeps its **suggestions for the client**
in a section of their own, as not binding.

«Створити ПР», «Закоміти» and «Завершити» are refused (by the API, not just the UI) until
every required document is on the branch:

- task document / plan / handoff: the branch changes a markup file in that folder;
- living documentation: if code changed, the living documentation changed too
  (`docs/schemas/` or the project's other docs). The one escape hatch is explicit: a task
  document has a `## Documentation impact` section whose first line starts with `None`,
  followed by the reason. The reviewer sees that reason in the diff.

The design rule never blocks: `optional` tells every session where designs live and that a task naming one is implemented with
`implement-from-design`; `off` keeps them from being told.

The finish sheet («Завершити сесію») lists whatever is still missing in plain language; it has
no documentation checkboxes. «Доповнити документацію» sends the agent one prompt naming
exactly the missing documents and closes the sheet. You watch the agent write and commit them
in the transcript, and it pushes them if the PR is already open. Changed documents appear in
the session's «Документація» tab tagged специфікація / план / схема / хендоф / запит API /
дизайн. Every path in the tab, read or changed, has a copy mark beside it that puts the path
on the clipboard as shown: repository-relative for a changed document, as the agent named it
for a read one. It works after «Завершити» too.

The tab survives an API restart and «Завершити». The documents a session read, the documents
it changed and the skills on «Сесія» are kept on its card (`tasks.docs_report`,
`tasks.session_report`; see «Reports flow back» above), and the session's own tabs fall back to
them once the transcript or the worktree is gone. Reads and skills only accumulate, so a
compacted context never drops one. After «Завершити» the changed documents are a plain list:
the diff and «Задача →» need the worktree, which «↻ Відновити» brings back. Sessions that
predate this are not backfilled, and the board does not show these reports yet. Migration
`20261013090000_task_reports.sql` must be applied before a client that reads the columns
ships: the client selects them by name.

**Mid-task: request and handoff without finishing.** An API request is usually needed while
the frontend work is still going, not at the end of it. The session's «Документація» tab has
«Написати запит на API» and «Написати хендоф» for that: each sends the agent one prompt for
that document, with its skill inlined. The prompt goes out whatever the project's rule for the
kind is, because the operator asked by name. The agent writes and commits the document,
changes no code in that turn, and the task goes on. Every changed Markdown document under
`docs/` in that tab has «Задача →». For an API request or a handoff it opens the task form for a
card in another project of the same workspace; any other document goes to its own project by
default. The projects of the opposite role come first, so the
default is usually right: a handoff describes what a back end built and goes to a web or mobile
project, an API request is what a client needs and goes to a back end (the role is the
project's platform); any other project of the workspace can be picked. The document sits as a
chip over «Завдання», read from the worktree so an uncommitted document works too, and the
card's title is its first heading. A document that is a symlink is read only when it leads to
another document of the same repository; any other link (to `.env`, out of the repository) is an
error in the form, and its content is not read. «Завдання» is for what you add to it, and may stay empty.
On «Створити» the description is your text, then the document: its first line says where it
is — the project, the branch, the path, the commit it is at and the pull request, when there
are any — and whether work on that branch is still going. Then comes a paragraph for the agent
on the other side: for a request, that the requirements bind and the contract and its
assumptions are a proposal to check against the backend's architecture; for a handoff, that the
contract is built and the client suggestions are not binding. Then the document's text.
«Глибокий аналіз» is ticked for a request (the backend agent
interviews you and writes the decisions before code) and clear for a handoff. The card is
nobody's unless you pick someone, and model and effort are the target project's defaults
(folded under «Параметри запуску ▸»). «Створити» files the card, and that side's agent starts
from it whenever it is launched; «Запустити» also starts it at once, here — when the target
project is bound on this machine and the card is not assigned to somebody else. This session
keeps working either way. «Копіювати текст» copies the same description for pasting into a
session that is already running. A design README's card gets no paragraph, and its screenshots
are the card's images; any other document that is neither a request nor a handoff gets no
paragraph either.

«Задача →» also works after «Завершити» and after the merge: the worktree is gone, so the
document is read from the session's branch, which finishing keeps (`GET /sessions/:id/doc`),
and the first line says the session on that branch is finished; once a merged branch is
deleted here, the document is read from the project's default branch.

Under a document a card has taken, «Документація» shows «у картці «…» · project», which opens
the card on «Дошка». A card has taken a document when the document is in its `source`, or when
its description names the document's path — the cards written by hand count too. The session's
own card does not.

**«Документ» in the task form.** The same handover works from the other side, where the card is
usually created — the client's «Нова задача» once the back end merged
(`docs/specs/2026-12-15-task-from-doc-picker.md`). «Документ», beside «@ Файл», lists the
Markdown under `docs/` of every project of the workspace bound on this machine, as each default
branch holds it now (`GET /projects/handover-docs`, the commit a session launched now would fork
from, one fetch per repository every two minutes), and the documents this machine's sessions in
those repositories created or changed, from the worktree or the finished session's branch. The
list opens on «Для цього проєкту»: the other repositories' handoffs when the card is for a web
or mobile project, their API requests when it is for a back end, those no card has taken first.
The button counts them: «Документ · 3». Every other document is found by the search. A document
some card took is dimmed, with the card's name, and can still be picked — the same handoff often
goes to a second client. Several documents can go into one card: each is a chip, read when it is
added (`GET /projects/:id/base-doc` for the default branch), and each becomes its own section of
the description with its own first line and paragraph. When «Завдання» names the path of a
listed document — the way cards were written by hand — «Підтягнути … як документ» under it
makes that path a chip. A document that could not be read blocks «Створити» until it is
removed. Picking an API request ticks «Глибокий аналіз» unless you already set that box. The
chips are kept in the form's draft. Editing a card shows no «Документ»: its documents are fixed.
With «Куди» on Jira or Plane, the documents go into the issue's description, without a source.

The card remembers where it came from (`tasks.source`: for each document the project, the
branch, the path, the commit and the card of the session that wrote it), set once when the card
is filed — one document as an object, as clients before 1.8 wrote it, several as an array, which
an older client does not read. «Сесія» and the task form of the card show it as «Джерело». When
such a card is launched, Kermanych asks origin for each source branch and ends the opening prompt
with where each document and the code it describes are now: on `origin/<branch>`, to be read in
that repository's read-only copy without checking it out; when origin no longer has the branch,
merged or deleted, so on the default branch; a document taken from the default branch is there
already. The column comes with migration `20261205090000_task_source.sql`, which must be applied
to the cloud before a client that knows it is shipped: the client selects the column by name.
Cards filed before it keep no source.

The instructions for each document are the default skills `task-spec`, `task-plan`,
`frontend-handoff` and `api-request`. Like any default skill, a project, workspace or
repository can override them by name («ШІ-команда → Навички»; the settings subsection links
there).

`POST /sessions/:id/pr|commit|finish|docs` take no documentation flags, and `GET
/sessions/:id/finish` no query: the gate reads only the project's rules. The mid-task prompt is
`POST /sessions/:id/docs/write { kind: "apiRequest" | "handoff" }` (agent sessions only). The
finish answer's `docsGate` is `{ enabled, failures }`. The rules
are stored in `projects.docs_policy` (migration `20260930090000_project_docs_policy.sql`, to be
applied before deploying the API, which selects the column); `projects.docs_required` stays
the switch. Migration `20261005100000_docs_policy_drop_ask.sql` rewrites the retired `ask` rule
to `optional` in the cloud, and the API does the same to its local SQLite rows on start.

**Superpowers and other plugins.** Kermanych does not depend on them: the policy, the skills
and the gate work with no plugin installed. When superpowers is present, its
`brainstorming` and `writing-plans` skills state that their `docs/superpowers/specs|plans`
paths are defaults that user instructions override, and the policy is exactly such an
instruction, so specs and plans land in `docs/specs` / `docs/plans`. Superpowers has no notion
of `docs/schemas`, `docs/handoffs` or `docs/api-requests` and does not add the
`## Documentation impact` section. Those come from the policy, the skills and the gate.

**Limits.** A session that was already running when the switch or a rule changed gets the new
policy in its system prompt on its next spawn (resume, restart). The gate applies to it
immediately, and the same way to a pull request opened by a trigger.

Design, decisions and rationale:
[`docs/specs/2026-09-28-mandatory-documentation-design.md`](../docs/specs/2026-09-28-mandatory-documentation-design.md),
per-kind rules:
[`docs/specs/2026-09-30-documentation-settings.md`](../docs/specs/2026-09-30-documentation-settings.md),
the finish sheet without documentation checkboxes:
[`docs/specs/2026-10-05-finish-sheet-without-doc-checkboxes.md`](../docs/specs/2026-10-05-finish-sheet-without-doc-checkboxes.md).

### Documentation index

The assistant of the Менеджмент tab, the Slack answers and the agents of the sessions search a cloud
index of each project's documentation folders. It refreshes by itself only for a project whose
documentation somebody searches (below), writing just the files that changed; «Переіндексувати» on
«Проєктна документація» always rewrites it in full. The API splits the files into chunks; the Edge
Function `docs-rag` embeds them with Voyage and writes them under the caller's own access.

When the index refreshes by itself:

- **After a Pull with the button** when the project was searched in the last 30 days, or when it has
  an index and this machine holds the Slack bot's tokens for its workspace. Otherwise the Pull leaves
  the index alone. When the record of searches cannot be read, the Pull refreshes.
- **When someone asks in «Проєктна документація»** on a machine where the project is bound: the
  question is answered from the index as it is, and a refresh starts in the background, at most once
  in 10 minutes per project. The assistant says when the index was behind the repository, or that the
  first index is being built and it is worth asking again in a few minutes. A question in Slack starts
  no refresh.
- **When an agent searches,** by the same rules as a question in «Проєктна документація», except that
  an agent never builds the first index. In a project without one it is told to read the files; a person
  builds the index with a question or «Переіндексувати».
- **Never from an unsuitable checkout.** The whole team shares the index, so older or unmerged
  documents must not overwrite it. When the project has a default branch and the checkout is on
  another one, neither a Pull, nor a question, nor an agent's search refreshes the index. When the
  checkout lacks commits of its base (as of the last fetch), a question or an agent's search does not
  refresh an existing index; press Pull. «Переіндексувати» works from any checkout.

A `git pull` in a terminal refreshes nothing by itself: the next question, agent's search or Pull
button does. The index block on «Проєктна документація» shows how many files the index is behind the
checkout, how often the documentation was searched and when it last was, and whether a Pull refreshes
the index, with the reason.

The searches are counted per project in `project_doc_search_usage` (migration
`20261231105500_project_doc_search_usage.sql`), from the assistant, Slack and the agents alike. Members
of the project read the count; only `record_project_doc_search()` writes it. Until the migration is
applied, every Pull on the default branch refreshes the index.

**The agents' search.** A session's agent searches the index with the `search_documentation` tool of its
`kermanych` MCP server: a question in words, optionally the name of another project of the workspace
(`repository`) and the number of excerpts (`limit`, 6 by default, at most 12). It gets excerpts of up to
1500 characters with the file, its lines and its headings, the paths counted from the root of the git
repository, and opens the file itself for the rest. The tool can search every project of the session's
workspace that is bound on this machine and has documentation folders; with no such project, or in a
project outside any workspace, it is not listed. A «Синергія» prototype, a «Тестування» run and a
«Ревізор» do not get it. Spec:
[`docs/specs/2027-01-02-agent-docs-search-tool.md`](../docs/specs/2027-01-02-agent-docs-search-tool.md).

- Only documentation files of the published folders are indexed (Markdown and the like, `README`,
  `CHANGELOG`…). A symlink counts by the file it leads to: one that leaves its folder is not
  indexed, and «Проєктна документація» neither lists nor opens it. A published folder that is
  itself a link out of the repository reads as empty. What was indexed through such a link before
  is deleted by the next refresh or «Переіндексувати». A link to a folder inside the published one
  opens as a folder, and its files are indexed under the link's path too; a link back to a folder it
  is in, one inside a linked folder, or one in `node_modules` adds nothing to the index.
- A chunk is one heading's section, at most 4000 characters. A longer section is split at blank
  lines, and a paragraph that is itself longer (a table, a code block, a list) between its lines.
  Only a single line over 4000 characters is cut inside. A heading without text of its own is not a
  chunk; the chunks under it carry it in their heading path.
- A file counts as changed when its content or the chunker changed: the stored hash starts with
  `DOC_CHUNKER_VERSION` (`packages/core/src/doc-chunk.ts`). Raise that number with every change to
  how files are split, and each project gets the new chunks on its next refresh. While some of a
  project's machines run a Kermanych with another version of the chunker, each refresh indexes the
  whole project again with its own.
- A file is written over its old chunks in small statements, so a write that fails leaves the file
  in the search, and the next index retries it.
- A file that fails does not stop the others. Its name and the reason are shown under
  «Переіндексувати», or in a toast when the index refreshed by itself.
- One project is indexed once at a time on a machine; a second run waits for the first.

Merging a change to `supabase/functions/docs-rag` does not deploy it:

```bash
supabase functions deploy docs-rag --project-ref uqqdudlfizfwqfegfrlh
```

### Offline behaviour

Local work never waits for the cloud:

- A session that already exists keeps running, answering, merging and finishing with no
  network at all — the local `projects` row caches the project config, so nothing on
  that path reads the cloud.
- CREATING a task and STARTING one are the two steps that need the cloud: a task is a cloud
  card, so Kermanych has to write it and claim it for you. Offline, «Створити» in the task form and
  «Запустити» fail with a clear error; researches, the sessions you already started, and every
  merge and finish keep working with no network at all.
- Every status change is written to a local `status_outbox` table (SQLite) before it is
  pushed. The pusher retries with exponential backoff (~2 s, doubling to a 60 s cap) and
  also retries immediately after a re-login, so a queue parked on an expired token
  resumes at sign-in.
- The outbox keeps ONE row per task: an offline burst of `thinking → waiting_input → thinking`
  collapses into the newest status, because the board has no use for the ones in between.
  A delivered push retires only the exact version it sent, so a status that arrives while
  that push is in flight survives and goes out on the next pass.
- A clean shutdown enqueues `stopped` for every running task, so the board never hangs on
  `thinking` after you quit Kermanych.
- On the board, a grey banner means THIS BROWSER lost the cloud; an accent pill
  («Статуси цієї машини ще не відправлені: N») means this machine still owes the cloud
  pushes; «⚠ давно без змін» on a card means the assignee's machine has gone quiet: a
  running card older than 90 s by its `updated_at`, while a live machine re-pushes it every
  45 s.

### A task stuck «in progress»

A task's status is written only by the machine running it, and only a live session keeps it
fresh — so a machine that crashes (rather than quitting cleanly) leaves its card active
forever, and an active task cannot be reassigned or deleted. Two people can free it with
«Позначити зупиненою» on the card: the **assignee**, from any machine, and the
**workspace owner**, for when the assignee is gone for good; the database refuses
everyone else, and refuses even the owner any status other than `stopped`. It only
corrects the board — it
cannot stop a session on a machine you do not control, and if that machine is still alive
it will simply push its real status again.

### Deleted tasks («Архів»)

Deleting a card, from «Агенти» or from its form, moves it to the archive with its text, images, QA
checklist and reports. An active task has to be stopped first. The board's last tab, **Архів**, lists the deleted
cards of the project or workspace picked in the sidebar (with nothing picked, of all your projects),
the last deleted first, with who deleted each and when. Spec: `docs/specs/2026-12-31-task-archive.md`.

- **Повернути**, for any member of the workspace, puts the card back with the same id, author, creation
  date and status. «Автовиконання» comes back off, so «Посіпака» does not take it, and an assignee who
  has left the workspace is cleared. A card launched from a Jira, Linear or Plane ticket is linked to the
  ticket again unless another card has taken it meanwhile.
- **Видалити назавжди**, for the card's author and the workspace owner, deletes it with its images.
- Nothing leaves the archive by itself, except with its project: deleting a project deletes its archive.
- The archive holds cards only. Sessions, branches and worktrees are not touched by a delete or a restore.
- A card Kermanych files itself and takes back because its launch failed is not archived.

## Analytics («Аналітика»)

The last tab of the top nav is the developer's own analytics of the agent work run on THIS machine
(spec: `docs/specs/2026-11-07-developer-analytics.md`). It is personal and local: it reads the
local SQLite only, nothing is sent to the cloud, and every signed-in user sees their own figures.

- **Scope** follows the switcher at the top: a project, a workspace's projects on this machine, or,
  with nothing picked, every project here. **Periods:** 7 / 30 / 90 days and 12 months, each ending
  now and compared with the previous period of the same length (▲/▼). Bars are by day up to 31 days,
  by week above.
- **What it shows:** spend, tokens and the cache share; agent working time and parallelism (the
  agents' summed working time ÷ the wall time with at least one of them working); how long agents
  waited for your answer (total and median); sessions launched; PRs opened, the cost of one and the
  median time from a session's start to its PR; «Динаміка» bars of spend, tokens or agent time
  by model, project or session type, and of «Час до PR» — the median time to PR of the PRs
  opened in each day (7 days) or week (longer periods), unsplit, since medians do not stack; a
  weekday × hour heat map; where the period's agent sessions are now; per-model and per-project
  tables; the ten dearest sessions (a row opens the session); «Оцінка vs факт» — over the
  period's PRs that carried an estimate at launch, how many there are, the median estimate, the
  median time to PR and the median of each PR's `estimate ÷ time to PR`, worded «швидше / повільніше
  за оцінку ×N» (spec: `docs/specs/2026-11-09-task-estimate.md`); «Зроблено без тебе» — Посіпака's
  runs by outcome, findings by kind and status, and the tasks Тестувальник tested (runs on the
  same task count once). These are counts only: nothing is converted into «saved hours», because
  nothing records how long the same work would take by hand. «Перевірка перед ПР» — the period's
  checks (reviewed, skipped, not happened), their findings by severity and how the serious ones
  ended (fixed, dispute accepted, not closed), the minor ones by the doer's word (fixed, left,
  no answer), what the reviewers' sessions cost and its share
  of the period's spend, and how many PRs were worked on again after opening, with a check
  before them and without (spec: `docs/specs/2026-12-22-agent-team-workflow.md`).
- **Where the figures come from.** A local ledger (`usage_hours`, `activity_spans`,
  `analytics_meta`, `sessions.pr_opened_at`, `sessions.estimate_minutes`, `session_checks`) recorded from the first start of this version: a
  managed session's turns where the «Сесія» total is counted, a native session's harness file
  after each turn, and the coarse status of every session (working, waiting for input, waiting for
  a slot). «Agents waited for you» also counts the pause from the end of an agent's turn to your
  next message, in the sessions you attend (not Посіпака, Розклад or Тестувальник); a pause ended
  by a turn Kermanych starts itself (the PR loop, a docs turn), or by finishing, stopping,
  archiving or deleting the session, is not counted. The ledger outlives a deleted session, goes with a removed project, and rows older than
  400 days are pruned at start. `GET /api/analytics?period=7d|30d|90d|12m&projectIds=…&tz=…`
  returns the aggregated report.
- **History import.** On the first start the api reads, in the background, every session file still
  on disk (omp, claude, codex) into the ledger for the time before recording began; a fork's
  inherited messages are skipped. omp files also give back the agents' working time and the moment
  each stored PR was opened. Waiting times cannot be rebuilt: they count from the day recording
  began, and the page says so. The import runs once; the page shows its progress.
- **Not counted:** cost of native claude and codex sessions (their files carry none — their tokens
  are named separately), and spend with no session behind it: ЦУК, the Менеджмент chat, release
  notes, branch naming.

## ЦТ — the avatar's central terminal

A small character — the logo's `›_` as a face — peeks out of the window's left edge on every tab.
Click it, press <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd> (matched by the physical key, so the
Ukrainian layout works; also inside a session's browser page), or draw a counter-clockwise circle
with the mouse, no button held, and a large window opens in the middle of the screen:
**ЦТ — «Центральний термінал»**. «Центр сповіщень» is on its left, a notepad on its right, and in
the middle, behind a curtain, **ЦУК — «Центр управління Керманича»** (a console for Kermanych
itself), «Дослідження» and the Менеджмент assistant. The character's tooltip names the window
and says when an assistant is thinking, has answered, or there are new notifications. (Specs:
`docs/specs/2026-11-04-cuk-control-console.md`, `docs/specs/2026-11-04-skill-self-improvement.md`,
`docs/specs/2026-11-17-central-terminal-curtain.md`.)

- **One conversation for the whole app.** ЦУК sees every workspace, project and session on this
  machine and the open board cards; whatever the header has selected is its default target
  («запусти агента» means the selected project). Switching workspace does not end the
  conversation, and «×» starts a new one. The transcript stays until you sign out, the window reloads
  or the app quits, longer than the assistant behind it: that process stops after 15 minutes without a
  message, when the resident cap needs its place, or when an answer times out. The next message
  then goes to a new assistant together with the last 8 messages, yours and its own, up to 2000
  characters each: text only, no files and no results of its actions. A quiet line above your
  message says that it restarted. (Spec: `docs/specs/2026-12-31-chat-history-after-restart.md`.)
- **It knows the state of the work.** «Що горить?» is answered from the sessions and also from their
  pull requests (the CI, the review's decision, new comments, a conflict, merged or closed, a
  «Петля після ПР» that waits for you), from how each scheduled task's last run ended and why, and
  from the open findings: of the selected workspace, or of every project here when none is selected, the
  newest 20 by title and the rest as a count per kind. «Скільки лишилось ліміту?» is answered
  from the plan's windows, the same figures as the chip at the bottom left, with each reset in
  your time. What Kermanych has not read — no token for the Git host, a provider that reports no
  limits — it calls unknown. All of this is for reading: filing or dismissing a finding, answering a
  review, rerunning a CI or merging stays with you, and ЦУК opens the place.
  (Spec: `docs/specs/2027-01-02-cuk-work-state-digest.md`.)
- **What it does.** Answers about the state («хто чекає на мою відповідь?», «що впало?», «що на
  дошці?», «що доналаштувати в цьому проєкті?», «що порадиш спробувати?»); opens a tab, the findings
  of every project on «Дошка» (this clears the selection above), a section of «ШІ-команда» or Менеджмент, the «Посіпака» or «Тестувальник» page, the
  selected project's testing settings, any settings pane, or «Розклад» and «Дослідження» in ЦТ itself;
  selects a workspace or a
  project; opens a session; files a card into the backlog or launches an agent on a task (plain or
  «Глибокий аналіз», with the project's defaults and your provider's launch mode); sends a message to an
  agent; stops, resumes, restarts, archives or unarchives a session; starts or stops its preview;
  writes to the notepad; schedules reminders and agent runs («Розклад», below). It has no file
  tools — it answers from the app's state, and the agent it
  launches reads the code — and runs on `claude-sonnet-5` with low thinking effort for speed,
  whatever effort your omp defaults to. It sees attached images, not
  documents.
- **The answer appears as it is written.** The first words usually show within a few seconds; a
  long explanation keeps growing in place. While the model writes an action, «готую дію…» stands in
  for it, and the card or the result line follows once the answer is complete. During an answer
  the send disc becomes «■»: it, or <kbd>Esc</kbd>, stops the answer; what was written stays,
  marked «зупинено», nothing from it runs, and the conversation goes on. An answer that breaks off
  (a timeout, omp exiting) keeps its text, marked «відповідь обірвано», with the error under it.
  (Spec: `docs/specs/2026-11-15-faster-assistant-answers.md`.)
- **«Шаблони» in an empty console.** Under the greeting, ready-made requests in five groups —
  Стан, Агенти й дошка, Навігація, Розклад, Записничок. A complete question («Хто чекає на мою
  відповідь?», «Що в мене в розкладі?») is sent on click; a template whose chip ends in «…» and is
  drawn dashed («Запусти агента в цьому проєкті: …», «Нагадай через 20 хвилин …») only goes into the
  field, for you to finish and send.
- **What waits for you.** Navigation, selection and the notepad happen at once (opening a screen
  also steps the window aside). Everything that spends the subscription or touches an agent — a
  launch, a card, a message, stop, resume, restart, archive, unarchive, preview — appears as a card
  under the answer: what will happen, the text editable, «Виконати» / «Скасувати». The line that
  says what happened is written by the app after the call answered, never by the model.
- **A card for someone else.** «Заведи картку … на Олю» files it with that assignee: a member of
  the project's workspace, by the name the board shows or by a first name only one of them has; the
  card under the answer names the person before you press «Виконати». A name nobody or several
  people have files nothing, and the line says who is there. Without a name the card is yours. An
  agent starts only on your own card, as in «Нова задача», so «запусти агента, виконавець — Оля» is
  refused.
- **What it does not do.** Nothing irreversible: deleting a session or a card, finish, a pull
  request, a merge, risks, release notes, Jira. Asked for one, it opens the screen with the button
  and names it. The one deletion it offers is a scheduled task of yours, and only on a card.
- **The notepad is «Список дій».** The ruled page on the right is the current workspace's Action
  List — the same list, on this machine, as the Менеджмент → Огляд tile, so a line written in one
  is in the other. Without a workspace it asks you to pick one. Below ~900 px of window width it
  hides behind 📝.
- **«Центр сповіщень» is the left column.** Built like the notepad — a clipboard with the
  notifications as slips on it, newest on top, a second tab, «Розклад» (below), and a third,
  «Оновлення», with the changelog of Kermanych. Besides
  scheduled reminders and runs, «Поради» and the updates of Kermanych (below), it lists changes agents made to your
  skills (see «Agents improve your skills» above). A new one also raises a toast in the bottom-right
  corner, «Я вдосконалив навичку X: …», with «Переглянути», on every machine where your Kermanych
  is open; the character wears its dot until you look. Opening an entry shows over the console the
  before / after diff, the agent's reason and the session, and two buttons:
  - **«Відкотити»** restores the skill to how it was before that change. Later changes of the same
    skill go with it, and the confirmation names them; if that change created your personal copy,
    the copy is deleted and the team or default text applies again.
  - **«Поширити на команду»** (the workspace owner only) writes your copy's text to the scope the
    skill came from — that project or that workspace; a default goes to the workspace — and deletes
    your copy. The confirmation warns when the team text changed after your copy was made.

  Updates of Kermanych itself (see [Updates and «What's new»](#updates-and-whats-new)): one entry
  per update this machine received, «Kermanych X · Оновлено з Y», kept in this machine's
  `localStorage` (the last 10), not in the cloud. Opening it shows that update's «Що нового».

  The feed shows the project selected in the header by default — or, with only a workspace
  selected, that workspace's projects — plus the entries that belong to no project (Kermanych
  updates, reminders without a project). «Цей проєкт» / «Цей воркспейс» | «Усі» at its top
  switches to every project; «Усі · N» says how many entries the scope hides, and the choice holds
  until the app restarts. With nothing selected the feed shows everything. The unread count and
  the character's dot count every project. «Переглянути» on a toast of another project's slip
  opens the feed on «Усі».

  Below ~1280 px of window width the column hides behind 🔔, which carries the count of new entries.
- **«Дослідження» is the second strip of the curtain**, for everyone (spec:
  `docs/specs/2026-11-16-research-mode.md`). An agent that only reads: ask how something works,
  where it lives, what a feature would take. It runs in the checkout of the selected project
  (or the open research's), with `read`, `grep`, `glob` and `web_search` — no tool that writes,
  so it changes neither code nor documentation — and its prompt lists the other projects of the
  workspace bound on this machine by absolute path, so it reads those too. Unlike ЦУК it is a
  real session: its log shows the tool rows, it survives a restart, it has its own model and
  effort chips, voice, Хелпери and `@` files, and it takes no agent slot.
  - **The bar.** «Історія N ▾» lists the workspace's researches (newest first, each with its
    project; ✕ archives one), «+» starts a new one (an empty one is reused), a double-click on
    the name renames it, «Знахідки N» shows what its agent reported.
  - **▶ «Продовжити агентом»** picks a bound project of the workspace (the research's own is
    preselected) and «Нова задача» or «Глибокий аналіз». Either files a card assigned to you and
    turns the research into that card's agent in place: same conversation, now in its own
    worktree with the full toolset — implementing what was discussed, or opening the
    deep-analysis interview. The window steps aside onto «Агенти».
  - **⊕** opens the task form with the opening question as the task; a text selection in the log
    does the same with the selection. The card is yours unless you pick someone else.
  - Only «Керманич» (omp): the «Чат» tab and its native (omp / claude / codex TUI) chats are
    gone. Old chats appear in the history of their workspace; native ones were archived.
- **The Менеджмент assistant is the third strip**, for the owner and managers of the current
  workspace. **The curtain** is a column of tall strips between the middle panel and the notepad,
  one per panel, stacked top to bottom and sharing the column's height, with the panel's name
  down each; the lit strip's panel is on the stage. A click on a strip rolls its panel onto the
  stage from above or below, the side its strip is on, and hands the keyboard to its field;
  <kbd>↑</kbd>/<kbd>↓</kbd> on a focused strip step through them. A strip
  whose assistant is answering pulses, even while its panel is hidden. The window opens on the
  panel used last (ЦУК on the first opening after a start). Each panel keeps its own draft,
  attachments and scroll position. The Менеджмент panel is the same conversation as the
  Менеджмент tab's dock, asked as the «Огляд» section. Developers see ЦУК and «Дослідження» only.

Esc, a click outside, <kbd>⌘K</kbd>, the character or another circle closes the window — except
that while the panel on the stage is answering, Esc stops that answer first and a second Esc
closes; a question in flight in a hidden panel, or one left when the window closes, keeps
running, the character shows it is thinking, then wears a dot until you look at
the answer. The circle can be switched off in Settings → «Загальне» if it fires by accident; it
does not work over a session's browser page, which the app cannot see the mouse over. The
character is yours to pick in the same pane, under «Персонаж ЦУК»: five drawings — the chevron
bot (the default), the logo, a spark, a cowboy and a Cossack; the
choice is kept on this computer. (docs/specs/2026-11-03-assistant-mascot-choice.md) The character
can also be dragged anywhere in the window: it stands there whole, keeps its place across restarts
and window resizes (on this computer), and a drop near the left edge docks it back, peeking out at
that height. In the right half of the window it turns round to look left, into the app. A short
press still opens the window.
(docs/specs/2026-12-11-draggable-assistant-mascot.md)

### «Поради» — finishing a project's setup, and features you do not use

Once a day Kermanych checks how fully the projects on this machine are set up and which of its
features you do not use, and now and then suggests one (spec:
`docs/specs/2026-12-25-cuk-setup-and-feature-advice.md`). The check is rules over local state, the git
host and the cloud; it calls no model and spends nothing. One check raises one card at most: a
feature tip when its 3 days have passed, otherwise a project's setup. The tip goes first so that a
machine with many unfinished projects, where a setup card is due every day, still gets tips.

#### A project's setup

- **The card.** «Налаштування · <проєкт>» in «Центр сповіщень»: «налаштовано на N з M» and what is
  missing, with a toast inside the app. There is no Dock bounce and no system notification; a card
  raised while the window has no focus shows its toast when you come back to it. «Пізніше» hides the
  card for 14 days, «Не цікаво» ends the cards of that project.
- **The list.** A click on the card, or **⋮ → «Стан налаштування»** on the project in the sidebar,
  opens it over the console, read fresh each time. Each missing item has a button that opens this
  project's settings or the screen that finishes it (a screen selects the project first), and «Не
  цікаво», which takes the item out of the count for this project («Повернути» brings it back).
  - **Обов'язкове:** the folder on this machine; access to git (`GIT_TOKEN`, or a signed-in Git
    account that can see the repository; one that cannot is missing, and the row names it).
  - **Рекомендоване:** a worktree `setup`; a live preview and test accounts (Web and Mobile projects
    only); MCP servers; the documentation policy.
  - **За потреби,** outside the count: «Посіпака», a tracker, Slack, the project's skills and
    triggers, «Пульт». A tracker or Slack nobody has connected is shown to the workspace owner only;
    a member sees the tracker when just their own token is missing.

  `.kermanych/worktree.json` and `.kermanych/preview.json` are read from the commit a new worktree
  would start from, not from your checkout. What cannot be read — the git host or the cloud does not
  answer — says «не вдалося перевірити» and is not counted as missing.
- **How often.** The first check runs 2 minutes after the start, the next ones when the last is 24
  hours old; a restart does not repeat it. At most one card a day over all projects and one in 7 days
  for a project, for projects connected here with a session in the last 30 days or with none yet.
  A card whose items are finished disappears at the next check or when you open its list.
- **ЦУК knows it too.** Ask «що доналаштувати в цьому проєкті?» and it names what is missing and opens
  the screen.

#### Unused features

A card «Порада» says what a feature does and why now, with one button to its place, «Пізніше» (14
days) and «Не цікаво» (for good). The toast is the setup card's. At most one tip in 3 days, and only
for a feature not used in the last 30.

- **With a reason, first.** Over the last 30 days: 3+ sessions of a project without a worktree `setup`
  installed the dependencies themselves; 5+ cards wait in the backlog and «Посіпака» is active nowhere;
  5+ sessions of Web or Mobile projects opened a pull request without «Тестувальник»; a Web or Mobile
  project has a live preview and 3+ sessions, and none was started; 10+ sessions came from a task, none
  with «Глибокий аналіз»; agents waited for you longer than half an hour 10+ times with «Пульт» off;
  50+ messages to agents, none dictated; 10+ findings wait for a decision; 20+ sessions and nothing in
  «Розклад». One left alone may come back after 30 days while its reason holds.
- **Introductions,** when no reason is due: «Синергія», «Тестування», «Дослідження», «Розслідування»,
  «Маркетолог», «Знімок у сесію» (desktop app only), the terminal, the session browser, native
  sessions, skill import. Each is shown once, and only if the feature was never used on this machine.
- **It goes by itself** once the feature is used or the reason is gone. A fact that cannot be read —
  the cloud does not answer — raises nothing.
- **The counter is local.** Kermanych counts which feature was used on which day in this machine's
  SQLite (`feature_use`, kept 400 days) and sends it nowhere. It counts whether or not «Надсилати
  статистику використання» is on. It starts empty, so the first tips can name a feature you already
  know. The rest is read from the sessions, findings and schedule already on this machine; only the
  backlog's size is asked of the cloud.
- **ЦУК** answers «що порадиш спробувати?» from the open tips and opens the place.

#### The switches

Settings → «Сповіщення»: «Пропонувати доналаштувати проєкти» and «Радити можливості
Керманича», both on by default. Off removes the cards of that kind and stops new ones; «Стан
налаштування» keeps working.

Everything here is kept per signed-in user in this machine's SQLite (`advice`, `advice_state`,
`advice_settings`, `feature_use`) and is never synced. Routes: `GET /api/advice`, `POST /api/advice/seen`,
`POST /api/advice/:id/later` and `/dismiss`, `GET /api/advice/setup` (the last check) and
`/setup/:projectId` (read now), `POST` / `DELETE /api/advice/setup/:projectId/items/:key/mute`,
`GET` / `PUT /api/advice/settings` (`{ setup?, feature? }`, only what changes),
`POST /api/advice/features/used` (`{ feature, client: "desktop" | "web" }`); the socket event `advice_update` carries the whole list.

### «Розклад» — reminders and agent runs on a schedule

Ask ЦУК in plain words and it schedules the task (spec: `docs/specs/2026-11-06-scheduled-tasks.md`):
«нагадай випити вітаміни о 19:00», «щовечора о 19:00 генеруй звіт по проєкту X навичкою Y»,
«щоранку о 9:00 пропонуй одне покращення для платформи», «нагадай через 20 хвилин про міт». Or
press «+» at the bottom right of «Центр сповіщень» → «Розклад» and fill in the form; «Змінити» in an
opened task edits it in the same form (spec: `docs/specs/2026-12-22-schedule-projects-and-form.md`).
Scheduled tasks are yours and live on this machine only (`~/.kermanych/kermanych.sqlite`); nobody
else sees them and nothing is written to the cloud apart from a run's hidden board card.

- **Two kinds.** A **reminder** spends nothing: at its time a slip lands in «Центр сповіщень» with
  a toast, a system notification and a Dock bounce. An **agent task** starts an agent with the
  skills you named. The kind is chosen when the task is created and does not change.
- **Projects.** A task is for none, one or several projects of one workspace, picked in the form's
  «Проєкти» (the same list as a card's «Репозиторії») or named to ЦУК; projects of two workspaces
  are refused. Projects can be added and removed later. A task with no project is personal.
  - With projects, every run of an agent task is one session in «Агенти» marked «Розклад · <назва>»,
    launched from a hidden card with the first project's defaults: one project gets a fresh
    worktree, several get one session folder with a worktree of each repository, as a multi-repo
    card does. When it ends, every worktree and its temporary branch are removed and the session
    keeps its transcript; a follow-up message reopens it. The sessions stay until you archive them.
  - Without a project, the run is a one-shot agent in `~/.kermanych/schedules/<id>/` with the
    skills, web search and page reading; its whole answer is stored in the slip, and «Обговорити в
    ЦУК» puts it into the console.
  - A reminder's projects only place it: it shows in that workspace's «Розклад», and its slip in
    the feed's scope of its first project.
- **A scheduled agent only analyses.** It reads, runs tests and the preview and reports; it never
  commits or opens a pull request, cannot ask you anything, and stops after 2 hours. A
  run the plan's usage limit stops waits for the reset, or is skipped when the next occurrence comes
  first ([«Пауза на ліміті»](#plan-usage-limit-пауза-на-ліміті)). A run another error of the model's
  provider ends is recorded as failed, with the provider's words. A run a restart of the app cut is
  continued — or, without a project, run again once — unless the next occurrence is already due
  ([«Продовжити після перезапуску»](#restart-продовжити-після-перезапуску)).
  The first line of its answer is the slip's summary; ideas and bugs arrive as findings. Each run
  starts in a fresh context but carries the task's memory
  (`docs/specs/2026-11-23-scheduled-task-run-memory.md`), so it neither repeats itself nor starts
  from zero:
  - the summaries of every kept finished run (up to 50), with their dates, your reaction and a
    «before the task was last changed» mark for results that answered an older wording;
  - the notes the previous run left: a run ends its answer with «## Notes for the next run» (what it
    checked, up to where, what is next), which Kermanych cuts out of the answer and hands to the
    next run only;
  - with a project, the findings earlier runs of the task already reported, so they are not filed
    again.
- **Schedules:** once (a date and time, or «через N хв»), daily, weekdays, chosen days of the
  week, a day of the month (the 31st means the month's last day), every N hours — always a wall
  clock in your time zone. Editing a schedule never fires a past time, and a one-off time that has
  already passed is refused.
- **What waits for you.** Through ЦУК, creating or changing a reminder and pausing anything happen
  at once, and the result line has «Скасувати». Creating, changing or resuming an agent task and
  «запусти зараз» show a card with the projects, the editable text, the skills and the next three
  firings. The form saves on «Створити» / «Зберегти» and opens the saved task; it sends only what
  you changed, so an untouched schedule is not re-armed. Deleting always asks.
- **Where to see them.** «Центр сповіщень» has three tabs. «Сповіщення» is the feed: skill changes,
  reminders (with «Готово» and «Відкласти» 10 хв / 1 год), finished runs and runs that were
  skipped or failed, with the reason. Clicking a slip opens its details over the console, the way
  a «Розклад» row opens its task: the kind, the project, the status, when it fired and for which
  time, and the text — the reminder, the run's whole answer or why it did not run. A project run's
  findings follow the text under «Знахідки · N», the same list as the session's «Знахідки» tab,
  each with «Створити задачу →» and «Відхилити»; while some are still open, the slip in the feed
  shows «⚑ N знахідок». Under it are two buttons. «Видалити сповіщення» removes the slip for good
  (the run stays in the task's history); while the run has open findings it asks first, and the
  findings stay in the session.
  «Створити задачу» closes ЦТ and opens the task form over the current screen in the slip's
  project (or the selected one; with neither the button is off), its description the text under a line saying
  which task and when, then each of the run's still open findings as its own card would describe
  it; once the card exists, those findings are marked filed on it and a card made from a
  finished run marks that run «Взято в роботу». Slips written before a project run kept its
  whole answer show only its first line. A
  finished agent run takes your reaction in its slip and in the task's run history: «Взято в
  роботу» (the next runs may build on it) or «Не цікаво» (they drop it); press it again to take
  it back. «Розклад» lists the tasks with their next firing and a pause
  switch; opening one shows its projects, text, skills, «Нотатки для наступного запуску» with
  «Очистити нотатки» (the next run starts without them; the history keeps them), the run history,
  «Видалити», «Змінити» and «Запустити зараз». Like
  the notepad beside it, «Розклад» shows the workspace picked in the switcher: the tasks of its
  projects plus the personal ones, which belong to no workspace. With no workspace picked, it
  shows every task.
  «Оновлення» is the changelog (see [Updates and «What's new»](#updates-and-whats-new)).
- **When Kermanych is closed or the Mac sleeps.** Nothing fires then. While at least one enabled
  task has a firing ahead (or a run going), closing the window keeps Kermanych running with an
  icon in the menu bar («Відкрити Керманич», the next firing, «Завершити»); ⌘Q quits. A missed
  reminder lands once, marked «пропущено». A missed agent run is caught up once if it is still
  within half its period (between 2 and 12 hours) — a 19:00 daily report runs at 22:00, not the
  next morning; past that you get a «Пропущено» slip with «Запустити зараз».
- **Limits.** One run per occurrence; an occurrence that comes while the previous run of the same
  task is still going is skipped. A project run takes an agent slot and waits in the queue like any
  launch; the precondition checks (signed in, every project bound here, skills found) fail it
  before anything is spent. A launch the network broke, or one whose sign-in token had expired, is
  tried again after 1, 2 and 5 minutes. If it still fails, the slip says there was no connection to the
  cloud — or that you are not signed in, when the token expired over 5 minutes ago and nothing
  refreshed it. The latest 50 runs per task and 200 slips are kept.

## The Менеджмент tab and its assistant

Менеджмент is the non-code half of the product: seven workspace-scoped sections
(`packages/core/src/management.ts` is the one table that names them) plus a chat
field docked to the foot of the page. Owners and managers also reach the same conversation as
the third panel of the central terminal (above).

Wherever it is opened, that chat is a real assistant, and it is deliberately narrow:

- **It only reads code, and it writes in exactly five places.** Its file tools are the
  read-only subset (`read`, `grep`, `glob`) — it can look at your repositories but it cannot
  edit a file, create a branch or start a session. The Менеджмент sections it can WRITE are
  the ones the section table marks `read_write`: the Risk Registry, Release Notes, and the
  Home overview — the last through create, update and delete on its Action List tile (below).
  Everywhere else in Менеджмент it reads, explains and refuses, and says which it is doing.
  The fourth write target is not a section at all — it is «Дошка», where it files tickets and
  sets a card's assignee (below) — and the fifth is Jira itself, through its live Jira tools
  (below).
- **It keeps the risk register.** Ask it to file a risk and it emits a `risk.create`
  action carrying that schema's own vocabulary — threat or opportunity, one of the
  fourteen categories, cause·event·consequence, 1–5 probability × impact, a PMI
  response strategy with the actions that make it one. `risk.update` changes a row you
  name by its register code (`R-003`). The write runs in your browser under your own
  JWT, so RLS decides whether it lands, and the line you read afterwards
  («Ризик R-004 занесено…») is written by the app after Postgres answered — never by
  the model. Every turn also carries the current register, so it updates R-004 instead
  of filing it twice. Owners are not something it can set: `risk_owner` and
  `action_owner` are profile ids, and those are assigned on the register screen. It also
  exports the register as PDF or Excel on request (`risk.export`, see *Exporting the risk
  register* below).
- **It writes release notes from the chat.** Type «зроби реліз-ноти по main за останній
  тиждень» into that field and it emits a `release.notes` action naming the project, the
  branch and the period — there is no button to press and no form to fill. A relative
  period is resolved by the model against the `Сьогодні:` line every turn carries, and a
  date that is not a date («останній тиждень» left in the field) is refused in your browser
  with the value quoted back, not as a 400 one round trip later. The project is named the
  way the prompt showed it to you — by NAME, never by id — and an ambiguous name is a
  question rather than a guess, because a note generated against the wrong repository is a
  document about somebody else's work. What happens next is literally the same job the
  section screen's own form starts — the chat hands it to the same store — so the run
  outlives the turn that asked for it: the local API reads that branch's commits on THIS
  machine (it is the only party that can) and spends a second, one-shot `omp` child to write
  the document; your browser then stores it in `workspace_release_notes` under your own JWT,
  so it is on the Release Notes screen for every member. The chat does not sit and wait, and
  neither do you: it records that it started the generation, and the toast at the end names
  the title and the commit count wherever you have walked to — a note written from three
  commits reads very differently from one written from ninety, and that number is your first
  clue the range or the branch was not the one you meant. A failed run keeps a row on the
  section screen with its reason and a retry. Signing out drops a run that has not finished: it is
  never stored under the next account. Editing, copying and deleting a stored note
  stay on the screen; the assistant has no verb for them and the prompt says so.
  By default the note groups changes by meaning («New», «Improvements», «Fixes», and
  «Maintenance» for work a user does not see) and names nobody. Tick «Звіт по людях» in the
  form — or ask the chat to split the note by person («хто що зробив»), which adds
  `"groupBy": "person"` to the action — and the note gets one section per commit author in
  the period, headed by their name, saying in the same plain language what that person
  completed: their visible changes first, then a «Smaller changes» list for the rest.
  Authors are read as git's `%aN`, so a repository's `.mailmap` folds one person's aliases
  into one section; bots get a closing sentence naming what they updated, not a section of
  their own.
  With «Звіт по людях» ticked the form also shows a «People» picker: the commit authors the
  picked projects have on their branches in the period, with their commit counts, read from
  this machine's clones by `POST /management/release-notes/authors` (git only, no model
  turn) and re-read whenever a project, branch or date changes. It starts at «Whole team»;
  untick people — or clear «Whole team» and tick one — to write the report about just them.
  The pick travels as `"authors": [...]` on the generation request: only those people's
  commits reach the model, the note's heading says it covers selected contributors, and a
  picked project none of them committed to is left out of the note rather than refused
  (`no_commits_by_authors` when none of them committed anywhere). `authors` is refused
  without `"groupBy": "person"` (`authors_need_person`) or when it is not a non-empty list of
  names (`authors_invalid`). The chat's `release.notes` action has no `authors` field: the
  chat cannot see the commit authors, so a pick is made in the form.
  **Every change of the period is named, however long the period.** The note never writes
  «and 45 other changes»: related commits are merged into one bullet that says what changed,
  small ones become a short bullet of a few words, and a count is never a substitute. Every
  commit's subject always reaches the model; when a busy period's commit messages exceed the
  prompt budget, only the longest commit descriptions are left out, never a commit. A period
  with so many commits that their subjects alone would not fit (roughly 1,500 and more) is
  refused before any model turn with `too_many_commits` and the count — pick a shorter
  period.
  The form can also write one note over several projects of the workspace — the back-end
  and the front-end, say. Pick more than one project in its «Projects» picker and each
  picked project gets its own branch picker, preselected with that project's default branch,
  so the back-end can be read from `dev` while the front-end is read from `main`. The note
  then has one section per project, headed by the project's name, in the order you picked
  them; the «New» / «Improvements» / «Fixes» groups (or the per-person sections) sit inside
  each project's section, and each section is written only from that project's commits. One
  child writes the whole note: it starts in the first project's repository and is told
  where every other picked repository is on this machine, and the commit budget is split
  evenly between the projects. Every picked project must be bound on this machine and have
  commits on its branch in the period — a project with none refuses the whole generation and
  names the project, because an empty range is usually the wrong branch. The chat's
  `release.notes` action still names one project. The note row and the note header show one
  tag per project with its branch; the cloud stores the list in
  `workspace_release_notes.sources` (additive migration
  `20261012090000_release_notes_sources.sql` — push it before shipping this UI), and the old
  `project_name` / `branch` columns keep a « + »-joined summary for builds that predate it.
  Every note is written in English — from the form and from the chat alike, whatever the
  interface language, the agent communication language or the language the commits are
  written in. Commits in another language are translated; names of people, the product and
  interface labels stay as they are.
- **It reads the team's capacity.** Team Capacity is the one section marked `read`: the
  screen adds up the tracker's remaining estimates (spread over business days up to
  each ticket's due date) and its worklogs against 8 h per person per business day, for a
  date range you pick. The range, the hours you set and the people you left out are kept in your
  browser under your account. The tracker is the workspace's Jira board or Plane project. A «Джерело»
  marker at the top of the screen and on the Home capacity and tasks tiles names it: the tracker,
  then the board's or project's key and name (on the tiles, in the tip). With both connected,
  the tracker name in the marker is a «Jira | Plane» switch that picks one (remembered per
  workspace, Jira by default). A Plane item counts as estimated only
  with a time-type estimate. The screen shows the range as a chart or a table, for the whole
  team or the people you tick
  in the roster picker — the chart, the table and the totals all show that same selection. The
  browser hands the assistant the same numbers by week — two weeks back, six ahead — as
  `context.capacity` on every turn, so «what's Marina's load for the next two weeks» is
  answered from the figures on the screen, never from the model's memory. Nothing there is
  writable: load changes by editing tickets in Jira, and the assistant says so. A
  workspace without a Jira board has no capacity to show — the native board carries no
  estimates — and both the screen and the context block state that.
- **It sees your Home overview, and it keeps your Action List.** The dashboard the
  Менеджмент tab lands on — the tile layout exactly as you arranged it, your Action List,
  today's tasks per person and the recent release notes — travels to the assistant as
  `context.home` on every turn, computed by the same functions the tiles render
  (`apps/ui/src/lib/home-digest.ts`), so «проаналізуй мою головну» is answered from the
  dashboard you are looking at: what is overdue, whose day is overloaded, which items
  are still open. It edits the Action List with full CRUD: «додай у список: …» emits a
  `todo.create` action (plain-text items, checkbox or numbered), «зміни пункт 2 …» a
  `todo.update` and «прибери пункт 3» a `todo.delete`. Update and delete address a row by the
  `#N` position the digest prints beside it — the list's ids never leave the browser — and the
  executor lands the change in the same store the tile renders, so it is on the dashboard
  before the confirmation line prints. Moving and resizing the tiles stay on the tile
  (every mirror tile is owned by the section it snapshots), and the list itself is your own
  scratch pad, stored only in your browser under your account (the next one to sign in there has
  its own) — the assistant says so instead of promising the team will see it.
- **It sees the workspace's own board and hands cards over.** The cards of «Дошка» → «Задачі» travel
  with every turn as `context.board`: title, project, status and assignee, the 60 with the latest
  change, the rest as a number. So «що в нас у роботі?» and «хто чим зайнятий?» are answered from the
  board on your screen, also in a workspace with no tracker. Hidden cards, the shadow cards of Jira,
  Linear and Plane tickets and the deleted ones («Архів») are left out, and so are the older cards the
  board has not loaded («Завантажити ще»); the assistant says when it does not see everything.
  - «Передай картку про експорт Олені» or «зніми виконавця з …» emits `ticket.assign`. It runs at once,
    without a confirmation, and the chat prints «Виконавця картки … змінено на …». A name that fits
    nobody in the team, or several people, changes nothing and the chat lists the team.
  - The board's own rules decide who may: anyone in the workspace can assign a card nobody has; a taken
    card is handed over by its assignee or the workspace owner; a card an agent is working on, or
    waiting for an answer on, by nobody until the agent ends or is stopped. A refusal is said in the
    chat, never reported as done.
  - It does not move cards between columns, and neither does anybody else: the column is the state of
    the agent's work. Asked to, it says so and points to launching the card. The title, the text and the
    deletion of a card stay on «Дошка» too. Tickets of Jira and Plane are not touched by this action —
    they have tools of their own (below).
    (Spec: `docs/specs/2027-01-02-management-assistant-native-board.md`.)
- **It files and edits tickets on «Дошка».** Say «створи тікет: …» and the ticket appears on the
  board — the board is not a Менеджмент section, so this works from any section, and «створи
  тікет» (or «зміни KRM-101») is never answered with a refusal. What makes it worth having:
  - **The default board is the workspace's own.** «Задачі» is the board that always exists,
    needs no integration and no personal token, so a request that does not name a board lands
    there (`ticket.create`). Jira is opt-in BY NAME: only «створи в Jira…» routes there (the
    `jira_create_issue` tool), and when the workspace has several boards the request names the
    project or board (or the assistant asks); a workspace with one Jira board needs no naming.
    Naming Jira in a workspace that has none — or on a machine with no personal Jira token — is
    refused with the reason, and NOT quietly filed on the native board instead: you named a
    board, and a card on the other one is a card you will not find where you looked. Plane
    follows the same rule: only «створи в Plane…» (or a Plane key or project) routes to
    `plane_create_issue`, and with several connected Plane projects the request names one.
  - **The ticket is written as a project manager writes one, and the app owns its shape.**
    The action carries five named slots — a business context, an optional user flow,
    acceptance criteria, an optional out-of-scope list, and the title — and
    `renderTicketDescription` turns them into the card body. So every ticket from this chat
    has the same headings in the same order, and there is no field in which a schema, an
    endpoint or a library could be specified: WHAT and WHY are the ticket's, HOW stays the
    team's. Before writing, the assistant reads the workspace's repositories to ground the
    ticket in what the product actually does today — but only the business conclusion reaches
    the card.
  - **The ticket is written in English, whatever language you asked in.** A card is read by
    whoever picks it up, and that is rarely only the person who dictated it — so the ticket's
    own text (title, context, user flow, acceptance criteria, out of scope) is English, and
    the app's headings above them are English for the same reason. Asking «створи тікет про
    історію змін» gets you an English ticket, not a Ukrainian one: the language of the request
    carries no instruction about the language of the card. Another language is opt-in BY NAME
    — «тікет українською» — exactly like the second board. Interface labels the product shows
    in Ukrainian stay quoted as they are («the «Історія» tab»), because a translated label is
    a label nobody can find on the screen. The chat's own prose, and the questions below,
    stay in your language: those you are the one reading.
  - **A ticket never ships an open question.** If something is missing that only you can
    decide — the scope, an edge case, the assignee, which project — the assistant emits
    `ticket.questions` instead: the chat prints the numbered questions and states that the
    ticket was NOT created. Answer in the next message and it files the ticket; do not answer
    and there is no ticket. Belt and braces: a NEW ticket whose text still contains «TBD», «to
    be decided», «needs clarification», «at the developer's discretion» — or their Ukrainian
    counterparts, for the tickets you asked in Ukrainian — a `<placeholder>`, a code fence or
    an acceptance criterion phrased as a question is refused (in your browser for the native
    board, by the Jira tool for Jira) with the offending fragment quoted back.
  - **Each board has its own people, and neither list is guessed.** They are not the same set.
    For the workspace's own board, `tasks.assignee_id` is a profile id, so every turn carries
    the workspace roster by the same name the app shows you and the browser matches the name
    back to that id. For Jira the roster has no say at all: a Jira assignee is an Atlassian
    account, so the name you said goes to the Jira tool, which resolves it against the people
    Jira itself will accept for that project — someone with a Jira seat and no Kermanych
    account is assigned exactly as you would assign them by hand, and an ambiguous or unknown
    name comes back to the assistant with the candidates instead of landing in nobody's queue.
  - **Several tickets in one request.** «Розбий це на тікети» or «створи п'ять тікетів на …»
    files every ticket, each held to the same rules as a single ticket. On the native board a
    series is several `ticket.create` actions; on Jira it is a real hierarchy (below).
- **It works in Jira live, with the same reach as a Jira MCP server.** The assistant is given
  a set of `jira_*` tools, served by the local API as an MCP endpoint
  (`POST /api/management/mcp`, `apps/api/src/jira/jira-tools.service.ts`) and called DURING
  the turn — so it sees Jira's answer, including a refusal, and can fix and retry before it
  replies. Every call runs under your own personal Jira token and reaches only the sites of
  the boards the workspace connected; each chat's agent child gets its own bearer secret,
  revoked with the conversation. omp, which reads MCP servers only from config files, gets it
  through a small generated extension (`apps/api/src/runtime/omp-mcp-bridge.ts`) with the URL
  and secret in its environment. What that covers:
  - **Reading the whole picture.** JQL search across the site (any project, open or done,
    paged), a full issue read (every field with custom fields by name, description and
    comments as markdown, parent, subtasks, issue links, attachments, time tracking, and on
    request changelog, worklogs, transitions, remote links and watchers), attachment download
    for the read tool, and the vocabularies: projects, boards, issue types with hierarchy,
    the create and edit screens (required fields and allowed values), field ids, statuses,
    transitions, link types, users, sprints, versions and components.
  - **Writing.** Create (issue type required — taken from the project's own list — plus
    priority, assignee, labels, components, fix versions, parent, dates, estimate and any
    custom field by id), update (only what is named; `description` replaces the whole body,
    so it is read first; labels can be added or removed one at a time), transition by status
    or transition name (with transition-screen fields and a comment), comments (add, edit,
    delete), worklogs, issue links and web links, watchers, attachments (the files you
    attached to this conversation, images included, by the exact names the turn lists),
    delete, sprints (create, update, start/close, add issues, move to backlog) and versions
    (create, update, release, archive). New Jira tickets use the same five slots, English
    rule and open-question refusal as native ones.
  - **Sequences that hold together.** An epic and its stories — or a story and its sub-tasks —
    are filed one at a time, parent first, each child created with the key Jira just returned
    as its parent; ordering and dependencies become real issue links («KRM-1 blocks KRM-2»).
    A write Jira accepted is always reported with its key, even when the board mirror could not
    be refreshed afterwards (the mirror catches up on its next sync), so a series never stalls
    or duplicates on a mirror hiccup.
  - **What you see.** Every Jira write prints its own line in the chat («Jira: створено KRM-215
    — …», «Jira: KRM-101 → Done»), the board mirror is refreshed so «Дошка» shows the change
    at once, and the assistant's prose summarises only what the tools confirmed. Deleting an
    issue, a comment or a link happens only when you asked for exactly that.
  - **Not covered** (present in some Jira MCP servers): Jira Service Management queues and
    customer requests, ProForma forms, development info (PRs/commits), moving an issue to
    another project, entity properties, dashboards and saved filters.
- **It works in Plane live too, through `plane_*` tools on the same endpoint.** The one MCP
  server (`kermanych-trackers`) lists the Jira tools and then the Plane tools
  (`apps/api/src/plane/plane-tools.service.ts`) and routes each call by its name. Every Plane
  call runs under your own Plane API key and reaches ONLY the Plane projects the workspace
  connected — a key from any other project is refused. What that covers:
  - **Reading.** Search (Plane's own search by name or number, narrowed on the board mirror by
    state group, state, assignee, labels and priority; one page), a full work-item read
    (fields by name, description and comments as markdown, attachments, links, parent,
    sub-items, and on request worklogs and the activity log), attachment download, and the
    vocabularies: projects, states, labels, project members, estimate points, cycles, modules.
  - **Writing.** Create (the same five ticket slots, English rule and open-question refusal;
    priority, labels by name, an assignee resolved among the project's members with the
    candidates named when a name is ambiguous, estimate point, dates, parent, state,
    attachments), update, a move to any state (`plane_set_state` — Plane has no workflow),
    comments (add, edit, delete), worklogs (a duration like `3h 20m`, on projects with time
    tracking), web links, attachments and delete. Plane has no sprints or versions: cycles and
    modules stand in for them (create, add work items, remove one).
  - **What you see.** Each Plane write prints its own line («Plane: створено WEB-12 — …»), the
    board mirror is refreshed for items, comments, worklogs and attachments, and a write Plane
    accepted is reported with its key even when that refresh failed. Reads stay inside
    Plane's 60-requests-a-minute budget: the vocabularies are cached and search reads the
    mirror.
- **It spends the same subscription your agents spend.** It runs through the same
  `omp` on your PATH, the same provider account and the same plan; there is no second
  key to configure and no separate budget. The mono pill on the right of the field is
  that plan's tightest rolling window, read from `omp usage` — the same figure the
  sidebar shows.
- **It answers as it writes, and says what it is doing.** The reply streams in like ЦУК's; while
  it searches the code or calls Jira or Plane, the line under the transcript names the step with a
  seconds count («Шукаю в коді: `pricing` · 12 с», «Читаю `README.md`», «Звертаюся до Jira»).
  «■» or <kbd>Esc</kbd> (with the focus in the dock, or the panel on the central terminal's stage)
  stops the answer: what was written stays, marked «зупинено», and none of its actions run — a
  tracker write it already made through its tools did happen and is still listed. Documentation
  questions (Проєктна документація) run on `claude-sonnet-5` with low thinking effort, since they
  answer from passages found before the turn; every other question keeps your omp model and
  effort.
- **It is scoped to the Воркспейс, and so is the tab it lives in.** Every turn carries the
  repositories of that Воркспейс — name, remote, default branch, conventions and
  the local path where each is bound on this machine — so «which of our repos does this
  affect» is answerable. Unbound projects are listed as unbound rather than guessed at.
- **It says why when it cannot act.** Ask it to change Team Capacity or Integrations and it
  refuses with that section's stated limitation. The refusal is not the model being polite:
  the model reports only WHICH section was asked for, and the sentence you read is looked
  up in the section table by the app (`ManagementAction` `unsupported`,
  `packages/core/src/management-actions.ts`). A model that would rather agree with you
  cannot make that sentence disappear — and a refusal aimed at a section that IS writable
  is reported as the prompt malfunction it is, not dressed in a limitation the table does
  not have.

### Who sees the risk register

The Risk Registry belongs to the workspace owner and its managers. A member with the
**developer** role does not get the section in the Менеджмент rail, a link to
`/management/risk-registry` sends them to Home, and Home has no Risk Registry tile for them.
The Менеджмент chat does not show them the register either: their turns carry no risks, and a
risk action the assistant emits anyway (file, edit, delete, export) is refused with «The risk
register is open to the workspace owner and managers only». The owner changes a member's
role in the workspace settings → «Учасники».

The database enforces the same rule: `workspace_risks` and `workspace_risk_events` are read
and written only by the owner or a manager (`can_access_workspace_risks`); deleting a risk
stays owner-only. A developer who queries the tables directly gets no rows and cannot insert
or update one. This needs migration `20261103090000_workspace_risks_managers.sql` — push it
before shipping this UI ([Applying a migration](#applying-a-migration-to-the-teams-project)).
Spec: `docs/specs/2026-11-03-risk-registry-managers-only.md`.

### Exporting the risk register

The Risk Registry screen exports to **PDF** or **Excel (.xlsx)** from the **Export** button in
its toolbar. The dialog asks for two things:

- **Which risks.** *Whole register* is every risk in the workspace, whatever the filters
  show. *Selected rows* is the rows ticked in the table's first column; the header box ticks
  every row the current filter shows, and a selection survives filter changes, so you can
  search, tick, and search again. The selection is dropped when you switch workspaces. Rows
  come out in the table's current sort order.
- **Which format.** The PDF is for reading: landscape A4, one row per risk with the
  statement, both scores banded like the screen, the response and its owner, and rows over
  tolerance marked. The Excel sheet is for working with the data: every field, one row per
  risk, scores and money as numbers, a frozen header and a filter.

The desktop app renders the PDF itself (Chromium's `printToPDF` in the main process,
`apps/ui/src-electron/print-pdf.ts`) and both formats end in the usual Save dialog. In a
plain browser tab there is no way to write a PDF file, so the document opens in the print
dialog instead, and you choose «Save as PDF» there. Both files are built in the browser from
the register already on screen (`apps/ui/src/lib/risk-export.ts`), so exporting never goes
back to Supabase.

You can also ask for the file in the Менеджмент chat, from any section: «експортуй реєстр у
PDF», «вивантаж відкриті загрози в Excel». The assistant emits a `risk.export` action with
the format (`pdf` or `xlsx`) and, for part of the register, the codes of the rows it picked
from the register every turn carries — a description like «все з експозицією від 12» is
turned into codes by the model, never interpreted by the app. If you did not name a format it
asks which one. Your browser then builds the file through the same function the Export button
uses (`saveRiskRegister` in `apps/ui/src/lib/export-file.ts`), rows in the screen's default
order (by exposure), and the chat line names the file — or, in a plain browser tab, says the
PDF opened in the print dialog. A code the register does not hold exports nothing: a file
quietly missing a row you asked for would be forwarded as complete.

### Sharing a password in Storage

In the Storage section, the person who filed a password — and the workspace owner and every
manager — can hand it to colleagues with the 👥 button, no access request needed. The dialog's
«Share with» picker takes several members at once, and they are granted together: if one of
them cannot receive it, nobody does and the dialog says why. Under the picker, «People with
access» lists everyone who can read the password and how — workspace owner, manager, or
shared (a share or an approved request). A shared grant has a «Remove access» button: the
member stops being able to read the secret and its file, and can request access again. The
workspace owner and managers read every password through their role, so their access is
changed in the members panel, not here.

This needs migration `20261016100000_workspace_password_revoke.sql`
(`share_password_with_members`, `revoke_password_access`, and the `via` column of
`list_password_holders`) — push it before shipping this UI
([Applying a migration](#applying-a-migration-to-the-teams-project)). Spec:
`docs/specs/2026-10-16-vault-multi-share-and-revoke.md`.

### Who opened a password in Storage

**Secrets are not encrypted.** Storage keeps a password's secret, extra fields and file in the
cloud as they were typed. Two things protect them: who may read, and a log of who did. Anyone
with administrative access to the Supabase project can read them past both.

- **Who may read.** The workspace owner, every manager, and a member with a shared or approved
  grant, while they are a member of the workspace.
- **What is logged.** Every opening of a secret, in the view dialog or in the editor, by anyone,
  managers included: who, which password, when. The database writes the entry in the same
  function that returns the secret (`open_password_secret`), and the `secret` and `fields`
  columns cannot be selected directly, so there is no reading without an entry. Looking at the
  list of titles is not logged.
- **The file is different.** «Download» is logged too, but **that entry depends on the client**:
  the app calls `open_password_file` and then asks Supabase Storage to sign the link. Storage
  signs for anyone who may read the file, so someone who calls its API directly leaves no entry.
- **Who sees the log.** The workspace owner and managers, in the password's view dialog under
  «Opened by»: the latest 50 openings, newest first. A developer does not see it. Nobody can edit
  or clear it; it is deleted together with its password.
- **When a member is removed** from the workspace, their grants and requests in it are deleted in
  the same step, and neither the secret nor the file opens for them any more. Invited back, they
  start with no access. Their earlier openings stay in the log. A file link signed just before the
  removal works until it expires (5 minutes), and nothing takes back a secret already copied:
  change the password itself.

Rolling this out takes two migrations with a release between them. In this order:

1. Push `20261231100000_workspace_password_views.sql` (the log, the functions, the membership
   rule). It only adds; installed apps keep working, but what they read is not logged yet.
   `supabase db push` then stops with an error at the second file. That is intended: the file
   refuses to run while `min_app_version` is 1.8.0 or lower and secrets are stored.
2. Release the app version that contains this change.
3. Raise the minimum to that version by hand, not in a new migration, which would queue behind
   the second file: `supabase db query --linked "update public.app_release_policy set min_app_version = '<version>', updated_at = now();"`
4. Run `supabase db push --linked` again. It applies
   `20261231110000_workspace_password_secret_columns.sql`, which closes direct reading. Apps older
   than the minimum could no longer open, create or edit a password.

To push some other, later migration between steps 1 and 4, move the second file out of
`supabase/migrations` for that push, put it back, and add `--include-all` in step 4. Spec:
`docs/specs/2026-12-31-vault-view-log.md`.

### Giving another section something it can write

The Risk Registry and Release Notes are wired end to end; Team Capacity is `read` (a screen
and a context digest, nothing to write); every remaining section is `none`, and the chat
has no write path into them on purpose. Adding one is three edits,
and they belong to the branch that owns the screen being written to:

1. flip that section's row in `packages/core/src/management.ts` to `capability:
   "read_write"` and drop its `limitation`;
2. add the action kind to `ManagementAction` in
   `packages/core/src/management-actions.ts`, with the vocabulary that section's table
   actually enforces — `validateManagementAction` is what stops the model inventing a
   value the database would reject, and the prompt in
   `apps/api/src/management/management-prompt.ts` prints that same vocabulary so the
   two cannot drift;
3. give the executor in `apps/ui/src/stores/management-chat.ts` a branch for it.

Release Notes is the worked example of a write that is not a row insert: its executor
branch calls the local API for the document before it stores anything, and its protocol
block states which of the screen's operations it deliberately does NOT have. A `read_write`
row carries no `limitation` — a limitation is printed as a refusal — so a partial vocabulary
has to say so in the prompt instead.

Step 3 stays in the **browser**, under your own JWT — the API must never gain a write
path of its own. That is what makes RLS, rather than trust in the model, the thing that
decides what lands: an action aimed at a workspace you are not a member of is refused by
Postgres. The app refuses earlier too, and twice: an action block that does not
type-check is reported in the chat and never executed, and an unknown `kind` is named
back to you instead of silently dropped.

### Its conversation

One conversation per Воркспейс (`management:<workspaceId>`), held open as a git-free child
on omp in the first bound repository of the group
— or in your home directory when none is bound — with no worktree, no branch and no row on
the Агенти board. Switching workspace in
the sidebar switches conversation; «Новий чат» drops the child so the next question starts
from nothing. «Проєктна документація» is answered by a second child of the same conversation.

A child stops after 15 minutes without a message, when the resident cap needs its place, or when
an answer times out; the transcript on screen stays until you sign out, the window reloads or the
app quits. The browser sends the last 8 messages of the transcript with every question (yours and
the assistant's, up to 2000 characters each, text only),
and the API uses them only when it has just started a new child: they go into its first prompt
after the contract, and a quiet line above your message says that the assistant restarted. The new
child does not have the files you attached before, nor the results of its earlier actions. Each of
the two children is given only the messages it took part in. The API stores no transcript, so this
also works after the API alone restarts. ЦУК works the same way.
(Spec: `docs/specs/2026-12-31-chat-history-after-restart.md`.)
