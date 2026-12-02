# Worktree setup («Підготовка worktree»)

- **Date:** 2026-12-02
- **Scope:** `packages/core` (the config, the session's setup state, the default skill),
  `apps/api` (running setup and teardown, the launch and reopen paths, `removeWorktree`, routes),
  `apps/ui` (the status line's stage, its panel, the «Сесія» tab's `WORKTREE` row, i18n, the kit
  gallery), `kermanych/README.md`, `.kermanych/worktree.json` of this repository.
- **Builds on:** `docs/specs/2026-11-03-session-browser-preview.md` (`.kermanych/preview.json`,
  its `setup` step), `docs/specs/2026-11-25-status-line-pipeline.md` (the stages),
  `docs/specs/2026-10-21-machine-resource-profile.md` (agent slots).
- **Origin:** the «Аналіз конкурентів» scheduled run of 2026-11-30 (finding «Підготовка worktree»).

## Goal

Kermanych runs the project's own preparation command in a new worktree (installing
dependencies, generating files) before the agent's first prompt, and the project's cleanup
command before the worktree is removed. Projects that declare nothing behave as today.

## Context

- **The problem, measured.** omp's own history on the operator's machine has 570 worktree
  sessions (2026-08-06…2026-11-30). In 357 of them (63%) the agent ran `pnpm/npm install`,
  `npm ci` or similar itself, on average at its 8th bash call, about 6 minutes in. In 247 of
  those, 320 commands had already failed on missing dependencies (`ERR_MODULE_NOT_FOUND`,
  `Cannot find module`, `command not found`). Another 37 sessions hit such errors and never
  installed, and some of them borrowed `../../../node_modules` from the main checkout. The
  install itself is short (median 4.4 s, p90 12.6 s). What gets lost is turns, tokens and false
  red test signals, and the loss is worst in unattended runs (Посіпака, Розклад, Тестувальник).
- **Competitors.** Conductor has a Setup script and an Archive script
  (conductor.build/docs/reference/scripts). Cursor has `.cursor/worktrees.json` with
  `setup-worktree` and `$ROOT_WORKTREE_PATH` (cursor.com/docs/configuration/worktrees). Codex app
  has Local environments with per-OS setup scripts in `.codex/`
  (developers.openai.com/codex/app/local-environments). Claude Code has the `WorktreeCreate` and
  `WorktreeRemove` hooks (code.claude.com/docs/en/hooks).
- **Where worktrees are born** (each runs only `copyCarryFiles` after git):
  - `SupervisorService.launch` (`supervisor.service.ts:1733-1748`): board cards, Посіпака,
    Розклад, a chat promoted to an agent, and «Синергія» (`continueBranch`).
  - `reopenSession` (`:4171-4175`): the row lands on `done` without a child, and the agent
    starts with the next message.
  - Тестувальник, discussions and reviews run in their parent's directory, and in-place sessions
    run in the main checkout. None of them makes a worktree.
- **Where worktrees die.** Every removal goes through `WorktreeService.removeWorktree`
  (`worktree.service.ts:221`): «Завершити» and «Закрити задачу», deleting a session, retiring a
  scheduled run, the startup GC (`startup-gc.service.ts:306`), the rollback of a failed launch,
  and the leftover sweep before a reopen. It already stops the tree's omp services first.
- **The preview's `setup`** (`preview.service.ts:457, 617-647`) is `sh -c` in its own process
  group, with a 20-minute limit, a per-step log of 2 000 lines and the log's tail in the error.
  It runs only on ▶ or the agent's `preview_start`.
- **No earlier attempt.** Nothing about worktree setup appears in git history or `docs/specs`.
- **Platforms.** The desktop app runs on macOS and Linux, and the web build talks to the same
  local API. `sh -c` covers both, so per-OS commands are not needed.

## Decisions

Settled with the operator one question at a time (2026-12-02).

1. **A committed file, `.kermanych/worktree.json`:**

   ```json
   { "setup": "cd kermanych && pnpm install", "teardown": "…", "timeoutMinutes": 10 }
   ```

   Every field is optional. Kermanych reads the file from the worktree itself, after the
   checkout, so it travels with the branch the same way `preview.json` does. A file without
   `setup` has no preparation step. *Rejected:* a field in Settings → Проєкт (not versioned
   with the code, and it needs a cloud column); both sources (two sources of truth); a key in
   `preview.json` (Back-end projects have no preview).
2. **Setup takes no agent slot.** It starts right after the worktree exists, in parallel with
   any wait for a slot. The agent starts once both the slot and the setup are done. A batch
   launch therefore runs several setups at once, which is accepted because installs are short
   and pnpm shares its store. *Rejected:* setup inside the slot (the slot idles while the
   install runs); a separate limit on concurrent setups (one more queue to show).
   *Implementation:* the launch parks in the slot queue at once, keeping its FIFO place, and
   `drainSlots` skips a session whose setup still runs. «Запустити зараз» is hidden and refused
   until the setup ends.
3. **A «Підготовка» stage in the status line**, between «Задача» and «Агент»:
   `Задача → Підготовка → Агент → ПР → CI → Ревʼю → Злиття`. It shows only for agent sessions
   whose worktree ran a `setup`. Its states are running (spinner, `14 с`), done ✓
   (`14 с`) and failed ✗ (`код 1` / `тайм-аут`). Once the setup is done and the session still
   waits for a slot, the «черга» note sits on «Агент» (not on «Задача», which would sit behind a
   ✓). The stage keeps its state for the whole session. The session itself stays `queued`
   while it prepares, so no status, cloud column or tracker mapping changes. The list card's
   dots get the extra dot as well. *Rejected:* a note on «Задача» (it disappears once the agent
   starts, which leaves the retry button nowhere to live); a new status `preparing` (core,
   cloud and tracker changes, as with the `waiting_slot` rejected in the slots spec).
4. **The log lives in the stage's panel.** A click on «Підготовка» opens a details panel like
   CI's and «Ревʼю»'s. It shows the command, the duration, the exit code and the live log (the
   last 2 000 lines), together with «Запустити ще раз». The log is kept on disk under the session
   (`~/.kermanych/worktree-setup/<sessionId>.log`, deleted with the session), so it survives
   restarts. A successful run's log never enters the transcript. *Rejected:* a collapsible
   transcript entry; a tab in the preview's «Логи» (Back-end projects have no «Браузер» tab).
5. **«Запустити ще раз» only while the agent is not in a turn.** It is allowed in `done`,
   `waiting_input`, `stopped` and `error`, and before the agent has started. During a turn the
   button is disabled and its tooltip says why. The button is in the stage's panel, and it is
   also the status line's action on the right while the stage is ✗. A message sent while setup
   runs (first or repeated) waits for it to finish, just as the opening prompt does. The rerun
   reads the file as it is in the worktree now. *Rejected:* always allowed, with or without a
   confirmation (`node_modules` rewritten under a running turn's tests).
6. **A failure does not stop the agent; it tells it.** On a non-zero exit, a timeout or an
   invalid file, the transcript gets a warning notice
   (`Підготовка worktree впала: код 1` plus the last lines of the log). The model receives the
   same paragraph before the task text in its opening prompt: the command, the code, the last
   30 log lines, and the line «виправ підготовку в `.kermanych/worktree.json` або середовище,
   перш ніж братися до задачі». It rides the same mechanism as the co-author and doc-maintain
   directives. When a rerun fails after the agent has started, the notice goes to the transcript
   and the paragraph rides the operator's next message to the model. *Rejected:* a notice for
   the operator only; a separate message after the first turn.
7. **Native sessions get setup too.** The TUI starts after the setup. A failure prepends the
   same paragraph to the TUI's first prompt, which is a second exception to «nothing of
   Kermanych enters the context» beside «Глибокий аналіз»: the paragraph describes the folder's
   state, not Kermanych's scaffolding. Kermanych writes no notices into a native transcript, so
   the ✗ stage is what the operator sees. A rerun that fails while the TUI runs shows only on the
   stage. *Rejected:* setup without telling the agent; no setup for native sessions.
8. **Timeout: 10 minutes by default; `timeoutMinutes` (1–60) in the file overrides it.** Past
   the limit the process group gets SIGTERM, then SIGKILL, and the stage is ✗ `тайм-аут`.
   *Rejected:* a fixed 20 minutes like the preview (a hung install holds the agent that long); a
   fixed 10 minutes.
9. **Teardown runs inside `removeWorktree`, before every removal.** That covers «Завершити»,
   «Закрити задачу», delete, a retired scheduled run, the startup GC, a failed launch's rollback
   and the leftover sweep before a reopen. Kermanych reads it from the tree being removed, with
   the same environment as setup (decision 10) and a fixed 2-minute limit. A failure or timeout
   never blocks the removal, and the API log records it (`[worktree] teardown of … failed`).
   *Changed during implementation:* no transcript notice. Every removal happens when the
   session is retired or gone, its log closed (a finished session's chat closes, and its
   transcript is read back from omp's file, which a notice never reaches), so a notice would
   never be seen. The command must cope with a tree that was never prepared.
   *Rejected:* only «Завершити» and GC (delete and retire would leak what setup created);
   skipping the rollback and the leftover sweep (two special cases for little gain).
10. **Environment.** The working directory is the worktree. The command gets
    `KERMANYCH_ROOT_PATH` (the main checkout), `KERMANYCH_WORKTREE_PATH`, `KERMANYCH_BRANCH`,
    and the worktree's `.env`, filtered by the preview's rules (`previewDotenv`: keys also set
    in `.env.local` and friends, values with `$`, and `NODE_ENV` are not passed). The three
    `KERMANYCH_*` names cannot be overridden by `.env`. *Rejected:* paths only, with no `.env`
    (a private registry token in `.env` would not work); Cursor's `ROOT_WORKTREE_PATH` name.
11. **After an app restart or crash mid-setup, setup runs again from the start**, and then the
    agent starts as the interrupted launch would have. The command must be idempotent, which
    the retry button needs anyway. The setup process is written to `~/.kermanych/children/`
    like preview steps, so a crashed api's leftover group is stopped at the next start.
    *Rejected:* treating the interrupted run as failed; holding the agent until a manual retry.
12. **A default skill, `worktree-config`, and a button that hands it to the agent.** The skill
    covers finding the package manager and lockfile, installing and generating without dev
    servers, idempotency, `teardown`, and trying the file in a fresh worktree. It can be
    overridden like any skill. «Налаштувати» sends the session's agent a Kermanych prompt with
    that skill, as the preview's «Доручити агенту» does with `preview-config`. *Rejected:* the
    skill without a button; README only.
13. **The button sits in the «Сесія» tab's `WORKTREE` row**
    (`docs/design/2026-12-02-worktree-setup/screens/session-tab-marked@1280.png`). When the tree
    has no `setup`, the row reads `так · підготовка не налаштована  [Налаштувати]`. Otherwise it
    reads `так · підготовка ✓ 14 с` (or ✗ / running), and a click opens the stage's panel.
    Agent sessions with a worktree only. *Rejected:* an item in «⋯»
    (`more-menu-marked@1280.png`), which is easy to miss; both places.
14. **This repository gets `.kermanych/worktree.json`** with
    `{ "setup": "cd kermanych && pnpm install" }`. `preview.json` stays as it is: its `pnpm
    install` becomes a near no-op, and the UI packages' build stays where only the preview needs
    it. *Rejected:* moving the build into worktree setup (every session pays for it, and a
    changed `packages/` would still need a rebuild for the preview); adding nothing.
15. **No consent step.** Setup runs automatically, as in Cursor, Conductor and Codex. The trust
    boundary is the one the agent already crosses when it runs commands in the same tree, and
    `pnpm install` runs package `postinstall` scripts anyway. *Rejected:* per-project consent
    on this machine (it would stall Посіпака and Розклад until someone clicks); an opt-out
    switch in settings.

### After merging `dev` (2026-12-02)

Two features landed on `dev` while this one was in review and create worktrees of their own:
cross-repo cards (`docs/specs/2026-12-02-cross-repo-cards.md`) and «Тестування»
(`docs/specs/2026-12-02-testing-scenarios.md`). Settled with the operator one question at a time.

16. **A cross-repo session prepares every worktree, one after another, in one run.** First the
    main repository's `setup`, then each linked repository's (`Session.extraRepos`, in their
    order), each read from its own worktree's `.kermanych/worktree.json` and run in that worktree
    with its own variables (`KERMANYCH_ROOT_PATH` is that repository's main checkout,
    `KERMANYCH_WORKTREE_PATH` its worktree) and its own `.env`. A repository without the file
    or without `setup` is skipped; with none at all there is no run. The run stops at the first
    failure. It stays one `WorktreeSetupRun`, with one «Підготовка» stage, one log and one
    «Запустити ще раз»; each command keeps its own repository's `timeoutMinutes`. A cross-repo run's log heads
    each part with `── <project name> ──`, and a failed run names its repository
    (`WorktreeSetupRun.repo`) in the stage's tip, the transcript notice and the model's paragraph.
    A single-repository run looks as before. The «Сесія» tab's `WORKTREE` row and «Налаштувати»
    stay about the main repository. `teardown` already runs per worktree as each is removed.
    *Rejected:* parallel runs per repository with per-repository state, panel tabs and retries
    (faster, but a second state model and a heavier panel for installs that take seconds); the
    main repository only (the agent would install the linked repositories' dependencies itself,
    the problem this feature removes).
17. **«Тестування»'s testing copies run no worktree setup.** The agent there never edits code,
    and before every run Kermanych resets the copy and restarts its preview, whose own `setup`
    (`.kermanych/preview.json`) installs the dependencies. A branch run needs the preview anyway.
    A copy's `teardown` runs when it is removed («Очистити», the 7-day cleanup), because that
    goes through `removeWorktree`. *Rejected:* setup before every run (a second install and a
    second point of failure in front of the preview's); setup only when the copy is made (stale
    after a lockfile change, so the preview's `setup` is relied on anyway).

### Settled without a question

- **Where it applies:** only where Kermanych creates a worktree, which means `launch` (cards,
  Посіпака, Розклад, promoted chats, «Синергія») and `reopenSession`. In-place sessions,
  Тестувальник, discussions and reviews create no worktree, so none of them run setup.
  «Тестування»'s testing copies do create one; decision 17 leaves them to the preview's `setup`.
- **Launch timing.** When the tree has a `setup`, `launch` returns once git and `carryFiles` are
  done, with the row `queued`. The spawn happens after setup, on the deferred path (a failure
  lands on the row as `error` and keeps the worktree, as after a slot wait). Without `setup`,
  `launch` is unchanged, including its synchronous rollback.
- **An invalid `worktree.json`** (bad JSON, wrong types, `timeoutMinutes` out of range) counts as
  a failed setup that names the field. The agent starts with the failure paragraph, which is the
  agent's cue to fix the file.
- **The agent gets no setup tool.** It can run the command itself with `bash`, and the skill
  says so.

## Changes

- **`packages/core`**:
  - a new `worktree-setup.ts` with `WORKTREE_CONFIG_PATH`, `parseWorktreeConfig` (the same shape
    of result as `parsePreviewConfig`), the env var names, and the type
    `WorktreeSetupState = { config: "missing" | "invalid" | "ok"; run?: { state: "running" |
    "done" | "failed"; command; startedAt; finishedAt?; exitCode?; timedOut?; error? } }`;
  - `Session.worktreeSetup?: WorktreeSetupState`;
  - the default skill `worktree-config` in `skills.ts`;
  - the status line's stage key.
- **`apps/api`**:
  - the shell-step plumbing of `preview.service.ts` (spawn in a process group, group stop, log
    ring, children file) is extracted into a module both preview and setup use;
  - a new `WorktreeSetupService` (`apps/api/src/worktree/`) with `prepare(session)` (one run per
    session at a time; a second call returns the running one), `teardown(repo, wtDir)`, the log
    file and `logs(id, since)`;
  - a `worktree_setup` JSON column on `sessions` (`ALTER TABLE` like its siblings);
  - `SupervisorService.launch` and `reopenSession` start setup after `copyCarryFiles`. The spawn
    and parked messages wait for it. The failure paragraph rides the opening prompt (decisions 6
    and 7) or the next message. `relaunch` and the startup restore rerun setup for rows whose
    setup was `running`;
  - `WorktreeService.removeWorktree` runs teardown before `git worktree remove`;
  - routes: `POST /api/sessions/:id/worktree-setup` (rerun; refused with a coded error during a
    turn), `GET /api/sessions/:id/worktree-setup/logs?since=`,
    `POST /api/sessions/:id/worktree-setup/configure` (sends the `worktree-config` prompt). The
    state goes out on the socket with the session.
- **`apps/ui`**:
  - `lib/status-line.ts` and `KStatusLine` get the «Підготовка» stage and its panel (log,
    retry), and the stage's ✗ action;
  - the «Сесія» tab's `WORKTREE` row (decision 13);
  - the list card's dots;
  - i18n uk/en and the kit gallery.
  Async feedback follows README → Design → Async states (`useAsyncAction` for retry and
  configure, `useLoadPhase` + `KSkeleton` for the log).
- **Docs:**
  - `kermanych/README.md`: a «Worktree setup» section beside «Live preview», step 4 of «Cloud
    tasks and local sessions», the status line paragraph, the teardown line in «Processes and
    disk housekeeping», and the native exception;
  - not `CHANGELOG.md`: its sections are written at release time (`chore(release)`).
- **This repository:** `.kermanych/worktree.json` (decision 14).

## Verification

- Unit tests for `parseWorktreeConfig` (missing fields, wrong types, `timeoutMinutes` limits),
  for the stage in `status-line.ts` (running, done, failed, waiting for a slot, no file), and for
  the opening prompt with and without the failure paragraph.
- Supervisor and service tests against a temporary git repo:
  - setup runs after `carryFiles` and before the first prompt;
  - the env vars reach the command;
  - a failure starts the agent with the paragraph;
  - a timeout kills the group;
  - a message sent during setup waits;
  - retry is refused during a turn;
  - teardown runs on finish, delete and GC, and a failing teardown still removes the tree;
  - with no file, `launch` behaves as before.
- Live in the preview: a card launched in a project with the file shows «Підготовка» running and
  then ✓. A broken command shows ✗, the panel's log, the transcript notice and a working retry.
  A tree without the file shows «Налаштувати» in «Сесія».

## Risks

- **Parallel installs in batch launches** (decision 2). This is accepted. If a batch of 5+
  Посіпака runs proves heavy, a concurrency cap can come later.
- **A non-idempotent setup** breaks retry and the restart path. The skill and the README say
  the command must be idempotent.
- **The launch path changes shape for projects with a `setup`** (asynchronous spawn). The
  existing deferred-launch path already handles a failure without a caller, so the change
  reuses it instead of adding a new one.
