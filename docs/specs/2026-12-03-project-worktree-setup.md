# Worktree setup per project («Підготовка worktree» у налаштуваннях проєкту)

- **Date:** 2026-12-03
- **Scope:** `packages/core` (the project-level state type, the self-install detector, the
  session's new field), `packages/cloud` (the setup card lookup), `apps/api` (reading the base
  branch, the project routes, the card launch and its opening prompt, recording self-installs in
  managed and native sessions), `apps/ui` (Settings → Проєкт → «Файли сесії», the «Сесія» tab's
  `WORKTREE` row, i18n, the kit gallery), `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-12-02-worktree-setup.md` (the file, the run, the
  `worktree-config` skill, the session's «Налаштувати»).
- **Origin:** the «Аналіз фічі проєкту» scheduled run of 2026-12-03 (finding `49233b99`).
- **Screens:** `docs/design/2026-12-03-project-worktree-setup/screens/`, taken from the
  implementation in the preview (`settings-missing`, `settings-invalid`, `settings-ready`,
  `session-worktree-row`, all `@1280.png`). They replaced the proposal mockups the interview
  used.

## Goal

A project's worktree setup can be seen and configured from the project's settings, by a
session of its own whose pull request carries only `.kermanych/worktree.json` (and the
documentation the project's documentation policy requires for it). A session
that started without setup shows when its agent installed dependencies itself and leads to
that project-level setup.

## Context

- **The problem, measured** (omp transcripts on the operator's machine, 2026-11-03…12-03).
  BE, FE, Platinum OS - FE and Platinum OS - BE had 214 worktree sessions. In 113 of them (53%)
  the agent ran `npm ci` / `npm install` itself, at a median 7th bash command. 86 sessions hit
  145 `Cannot find module` / `ERR_MODULE_NOT_FOUND` / `command not found` results before that
  install. In 50 sessions the agent borrowed `node_modules` from the main checkout
  (`ln -s …/fs-back-end/node_modules`, `require('../../../node_modules/mongodb')`), so the tests
  ran on `dev`'s dependencies rather than the task's lockfile. 118 of the 214 were «Посіпака»
  and «Розклад» runs, where nobody presses a button. Only Multiagent-app has
  `.kermanych/worktree.json`.
- **Today the only entry is the session's «Налаштувати»** (`AgentsPage.vue:778-784` →
  `SupervisorService.configureWorktreeSetup`, `supervisor.service.ts:4639`). It sends the
  running agent `worktreeConfigPrompt` (`worktree-prompt.ts:35-45`), which says «Commit the file
  on this branch». The file then lands in the PR of an unrelated feature.
- **Settings → Проєкт → «Файли сесії»** (`SettingsPage.vue:325-358`) holds only the carry list.
  The section is a cloud-saved draft, so the new block saves nothing there: it reads state and
  launches a session.
- **Worktrees fork from `origin/<base>`** after a bounded single-branch fetch
  (`WorktreeService.fetchBranch` / `forkStart`, `worktree.service.ts:739, 779`). The file a new
  session gets is therefore the one on `origin/<default branch>`, which is what the project
  status must read.
- **`preview.json` already knows the install** in FE (`npm ci --no-audit --no-fund`) and
  Platinum OS - FE (`npm install --no-audit --no-fund && …`). Decision 1 of the 2026-12-02 spec
  rejected using it as a second source of the setup command.
- **The existing mechanisms this reuses:**
  - A cloud card launched at once, like «Розклад» does with its hidden card
    (`schedule.service.ts:446-495`: `createTask` → `claimTaskForLaunch` → launch). A card
    blocks a second launch on another machine (`claimTaskForLaunch`, «task is already running»)
    and shows its status and PR on the board.
  - An opening prompt chosen by a card flag in `openingPrompt` (`supervisor.service.ts:2177`),
    as «Маркетолог» and «Глибокий аналіз» do, with a skill block resolved by name.
  - `tasks.kind`: a free-text cloud column (`packages/cloud/src/tasks.ts:16, 134`) that no flow
    uses today, so it can mark the card without a migration.
  - Bash tool entries carry the command in `target` (`packages/core/src/tool-display.ts:192-202`)
    for both readers: the managed event stream and the native session file
    (`native-session.service.ts`, the same path that finds PR URLs).
- **Platforms.** The desktop app runs on macOS and Linux, and the web build talks to the same
  local API. Everything here runs in that local API, through git, so nothing is per-OS.

## Decisions

Settled with the operator in three waves of questions (2026-12-03).

1. **All four parts in this task:** the project status, the project-level «Налаштувати», the
   `preview.json` hint, and the self-install hint in the `WORKTREE` row. *Rejected:* parts 1–3
   now and the row later (the row is where the problem shows, and it leads to part 2).
2. **«Налаштувати» launches an ordinary attended session from a card.** It starts at once and
   appears in «Агенти». The agent writes `.kermanych/worktree.json`, runs its `setup` in the
   worktree until it exits 0, and commits only that file, with the task document the project's
   documentation policy requires (amended 2026-12-08, `docs/specs/2026-12-08-worktree-config-docs-conflict.md`). The operator sees which command it
   chose and presses «Створити ПР» as for any card. This mirrors how «Доручити агенту» works
   for the preview. *Rejected:* an unattended run like «Посіпака» with the PR opened by
   Kermanych (its rules, cap and statistics would apply to an operator's click); a card with
   «Дозволити автовиконання» left for «Посіпака» (when the work starts is unknown, and it
   depends on «Посіпака» being on).
3. **The card is visible on the board.** Title «Налаштувати підготовку worktree», prefix
   `chore`, branch `chore/worktree-setup` (typed slug, de-duplicated by the launch as usual),
   `kind: "worktree-setup"`, worktree always, assignee the operator, the project's default model
   and effort. Colleagues see that the setup is in progress, and the claim keeps a second machine
   from launching it. *Rejected:* a hidden card like «Розклад» (a colleague would press the
   button again); no card like «Синергія» (no cross-machine guard and no board status).
4. **The status lives in Settings → Проєкт → «Файли сесії»**, as a block «Підготовка worktree»
   under the carry list (`settings-missing@1280.png` and its siblings). The section's subtitle
   becomes «що копіюється й запускається в робочій теці». The block's states:
   1. **Не налаштовано:** no file on `origin/<base>`, or a file without `setup`. Text
      «Сесії стартують без встановлених залежностей», plus the `preview.json` hint
      (decision 5), and the button «Налаштувати».
   2. **Налаштовується:** a `worktree-setup` card of this project is open (decision 3; see
      «Settled without a question»). Text with the card's branch, status and PR link. Button
      «Відкрити сесію» when this machine runs its session, «Відкрити картку» otherwise.
   3. **З помилкою:** the file on `origin/<base>` fails `parseWorktreeConfig`. Text with the
      error, button «Виправити»: the same launch, with the error in the prompt.
   4. **Налаштовано:** the `setup` command, whether a `teardown` exists, and the timeout. Button
      «Змінити»: the same launch, with the current file in the prompt; the agent asks the
      operator what to change.
   *Rejected:* a section of its own in the project list (one more section with one block).
5. **The `preview.json` hint goes both to the agent and on screen.** When `origin/<base>` has
   a `.kermanych/preview.json` whose `setup` parses, state 1 shows «Основа з preview.json:
   `<setup>`». The opening prompt gives it to the agent as a starting point, and tells it to drop
   what only the preview needs (app builds, dev servers). Kermanych never runs the preview's
   `setup` as worktree setup. *Rejected:* prompt only (the operator would not see what the agent
   starts from); falling back to the preview's `setup` while `worktree.json` is missing (two
   sources of truth, which decision 1 of 2026-12-02 rejected, and preview builds would run in
   every worktree).
6. **«Налаштувати» carries an «ШІ» mark.** The project-level buttons («Налаштувати»,
   «Виправити», «Змінити», and «Налаштувати для проєкту» in the row) show the mark because each
   of them hands the work to an agent. Behaviour is the same as decision 2, with no new mode.
   *Rejected (other readings of the operator's comment):* a separate button that commits the
   preview's `setup` without an agent (the command goes unchecked, and preview builds come
   with it); a separate unattended-agent button beside «Налаштувати» (two buttons with nearly
   the same action).
7. **The `WORKTREE` row when the worktree has no `setup`**
   (`session-worktree-row@1280.png`):
   - The text stays «так · підготовка не налаштована». The main button «Налаштувати для
     проєкту» runs the decision 2 launch. The existing button, renamed «У цій сесії», keeps
     today's prompt for edits in the middle of a task.
   - When the agent has installed dependencies itself (decision 8), a line under the row reads
     «агент сам запустив `<command>`» or «агент підключив node_modules з основного checkout»,
     with the command's ordinal number and time.
   - When a project-level setup is already in progress, both buttons give way to «Сесія
     налаштування ↗», or «Картка налаштування ↗» when the session runs on another machine.
   *Rejected:* dropping the session-level button whenever the file is missing; keeping the
   button as is and only adding the hint.
8. **What counts as installing dependencies itself.** These count:
   - package-manager installs: `npm ci`, `npm install` / `npm i`, `pnpm install` / `pnpm i`,
     bare `yarn` and `yarn install`, `bun install`, `pip install -r`, `uv sync`,
     `poetry install`, `bundle install`, `composer install`;
   - borrowing: a bash command that links or copies `node_modules` from outside the worktree,
     through `$KERMANYCH_ROOT_PATH`, the main checkout's absolute path, or a relative path that
     climbs out of the worktree (`require('../../../node_modules/…')` included).

   Only the first occurrence is recorded. Borrowing has its own text (decision 7).
   A shell chain is split on `&&`, `;` and `|`, so `cd x && npm ci` counts. *Rejected:*
   installs only; JS package managers only.
9. **Native sessions get the hint too.** Their harness file is already read for PR URLs, and
   the same detector runs on the tool entries it yields. The row is the same for every agent
   session with a worktree. *Rejected:* Kermanych-managed sessions only.
10. **No backfill.** The hint records commands seen after the update. Existing sessions are not
    rescanned, and there is no step after the update. *Rejected:* reading a session's
    transcript once when its «Сесія» tab opens (a second code path, and large files to read).

### Settled without a question

- **Which branch the status reads.** `GET` asks `WorktreeService.forkStart` for the ref a new
  worktree would fork from. That is the existing bounded `fetchBranch` of the default branch,
  then `origin/<base>`, or the local `<base>` when it already holds origin's. It reads
  `git show <ref>:.kermanych/worktree.json` (and `preview.json`) and validates them with
  `parseWorktreeConfig` / `parsePreviewConfig`. When the fetch fails, the ref is the
  last-known one and the block says «за станом на останній fetch». Without an `origin`, it is
  the local `<base>`. The block shows a `KSkeleton` while loading (`useLoadPhase`).
  *Changed during implementation:* the first draft read `refs/remotes/origin/<base>` every time.
  `forkStart` gives the same answer except when the local branch is ahead, and then it matches
  what the next session actually gets.
- **The section is read-only apart from the launch.** The block does not join the section's
  draft or its «Зберегти»: nothing it shows is saved in the cloud.
- **When a setup card counts as open.** It is the newest card of the project with
  `kind = "worktree-setup"`, in any status except `merged` and `stopped`. A launch is refused
  while one is open («Налаштування вже йде»), and the block shows state 2 instead of
  «Налаштувати». Closing the card («Закрити задачу») allows a fresh start. A file on
  `origin/<base>` that is valid wins over an open card: once the PR merges, the block shows
  state 4.
- **Preconditions for the launch.** The project must be bound on this machine and the cloud
  must answer. Otherwise the button is disabled and its tooltip names the reason, the same rule
  the board's ▶ follows. Any workspace member who can file a card can press it; there is no new
  role or permission.
- **The opening prompt** (`projectWorktreeConfigPrompt`, English like the other Kermanych
  prompts) is rebuilt at every launch of the card from what `origin/<base>` holds then. It
  carries:
  - the state: missing, invalid with its error, or the current file for «Змінити»;
  - the preview hint;
  - the instruction: write or fix only `.kermanych/worktree.json`, run its `setup` in this
    worktree until it exits 0, commit this file on this branch together with the documents
    the project's documentation policy requires (no other file), and leave the pull
    request to the operator;
  - the `worktree-config` skill block, resolved by name as the session button does now.

  The card's description holds a short human-readable summary for the board. A launch of a
  `worktree-setup` card from the board's ▶ gets the same prompt. «Посіпака» skips such cards,
  as it skips «Маркетолог» ones: `autoRun` stays off.
- **The session-level «У цій сесії» prompt does not change.** It still says «Commit the file on
  this branch», because it serves edits made in the middle of a task.
- **A branch older than the base's file.** When `origin/<base>` has a valid `setup` but this
  worktree has none (the branch forked before the merge), the row reads «на `<base>` уже
  налаштовано — підтягни базу в гілку» with no buttons. A rerun would read the same old file.
- **Where the self-install is recorded.** A new nullable JSON column `self_install` on
  `sessions` (`ALTER TABLE` like its siblings) holds
  `Session.selfInstall = { kind: "install" | "borrow"; command; nth; at }`. It is written once,
  only for agent sessions with a worktree whose file has no `setup`. It goes out on the socket
  with the session.
- **Linked projects.** Each project has its own block and its own card. A cross-repo session's
  `WORKTREE` row stays about its main repository (decision 16 of 2026-12-02).

## Changes

- **`packages/core`:**
  - `worktree-setup.ts`: `ProjectWorktreeSetup` (the `GET` shape: `base`, `ref`, `stale`,
    `config` with its fields, `previewSetup?`, `card?: { taskId, status, branch?, sessionId?,
    prUrl? }`, `cloud`), `WORKTREE_SETUP_CARD_KIND`, `SelfInstall`, and
    `detectSelfInstall(command, { rootPath, worktreePath })`, a pure function;
  - `Session.selfInstall?` and `Session.worktreeConfig?` (the setup card's session, stamped at
    creation from `task.kind` so its opening prompt survives a relaunch).
- **`packages/cloud`:** `findOpenTaskOfKind(client, projectId, kind)`, the newest card of that
  `kind` with a status other than `merged` / `stopped`; the minion's candidate and claim queries
  skip `kind = worktree-setup`.
- **`apps/api`:**
  - `WorktreeService.showFile(repo, ref, path)` (`git show`); `worktree-config.ts`:
    `projectWorktreeConfig`, `previewSetupOf`, `readProjectSetupFiles`;
    `worktree/self-install.ts`: the eligibility rule, recording, and the native file's shell
    commands;
  - `GET /api/projects/:id/worktree-setup` and `POST /api/projects/:id/worktree-setup/configure`.
    The `POST` creates the card, claims it and launches it through `launchTask`, and answers
    with the session. It is refused with a coded error when a card is open, the project is
    unbound or the cloud is down;
  - `openingPrompt`: the `worktree-setup` card's prompt (decision 2, «Settled»);
    `worktree-prompt.ts`: `projectWorktreeConfigPrompt`;
  - self-install recording in the managed event stream (tool entries with `tool: "bash"`) and
    in `NativeSessionService`'s file read; the `self_install` and `worktree_config` columns.
- **`apps/ui`:**
  - `SettingsPage.vue`, «Файли сесії»: the «Підготовка worktree» block with four states.
    `useLoadPhase` + `KSkeleton` for the read, `useAsyncAction` for the launch. «Відкрити
    сесію» goes through `cuk.openSession`, «Відкрити картку» to the board;
  - `AgentsPage.vue`, the `WORKTREE` row: «Налаштувати для проєкту» + «У цій сесії», the hint
    line, the in-progress link, and the older-branch text. The project status is read once per
    project while the tab is open;
  - the «ШІ» mark on the four agent-launching buttons. A kit element (icon or tag) is added
    and shown in the kit gallery if the kit has none;
  - i18n uk/en.
- **Docs:** `kermanych/README.md`, section «Worktree setup»: the settings block, the
  project-level launch and its card, the row's hint. `CHANGELOG.md` is not touched: its
  sections are written at release time.

## Verification

- Unit tests:
  - `detectSelfInstall`: every listed manager; chains (`cd x && npm ci`); look-alikes
    (`npm run install-deps`, `npm i`-in-a-string, `pnpm install` inside `echo`); borrowing
    through `$KERMANYCH_ROOT_PATH`, an absolute root path, `../../node_modules`, and a
    `node_modules` path inside the worktree (not counted);
  - `projectWorktreeConfigPrompt` with and without the preview hint, and for the invalid and
    «Змінити» states.
- API tests against a temporary git repository with an `origin`:
  - status `missing` / `invalid` / `ok` read from `origin/<base>`, not from the working tree;
  - a failed fetch falls back to the last-known ref;
  - the preview's `setup` is picked up;
  - the launch is refused while a card is open;
  - the self-install is recorded once and only without `setup`.
- Live in the preview (seeded, signed in):
  - the block's four states on a seeded project;
  - «Налаштувати» starts a session on `chore/worktree-setup` with the prompt and the skill;
  - the `WORKTREE` row with the two buttons, the hint after a seeded `npm ci` tool entry, and
    the in-progress link.

  Screenshots go to the mockup folder, replacing the proposals.

## Risks

- **An open card blocks a new launch until it is closed.** That is intended (decision 3), and
  the block names the card and links to it.
- **The fetch on opening the section** costs a network round trip per open. It is bounded by
  the existing timeout and shares the per-repository lock, and the last-known ref keeps the
  block usable offline.
- **Detector false positives / negatives.** The list is explicit and tested. A miss only drops
  a hint, and a false positive only offers configuring the project.
