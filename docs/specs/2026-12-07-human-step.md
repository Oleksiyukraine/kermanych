# «Крок для людини»: a command the agent hands to the operator, run in Kermanych, output back to the agent

- **Date:** 2026-12-07
- **Branch:** `feature/human-step-terminal-handoff`
- **Origin:** the finding «Пропозиція фічі: «Крок для людини»» (`fb632205`) from the scheduled
  «Аналіз конкурентів» run of 2026-12-07 (a «Глибокий аналіз» card).
- **Builds on:** `docs/specs/2026-09-29-project-terminal.md` (the pty service),
  `docs/specs/2026-12-02-decision-questionnaire.md` (host tools, the pending-form pattern),
  `docs/specs/2026-10-05-native-sessions.md` (session-bound ptys).

## Goal

An agent often cannot or must not run a command itself: `terraform apply`, `aws rds
reboot-db-instance`, `supabase db push` to the cloud, `psql` with a password, `sudo` on a server
through SSM, `aws sso login`. Today it writes a command block and «запустіть і скиньте вивід»; the
operator looks for where to run it, copies it into an outside terminal, AWS console or DataGrip,
and pastes the output (or a screenshot) back.

Measured by the finding over `~/.omp/agent/sessions` (937 sessions, August – 6 December): 54
agent messages handing a command over (31 of them on 1–6 December), 69 operator messages with
pasted terminal output (`user@host … %` prompt), 21 of them `supabase …`. In two Platinum OS
infrastructure sessions (2–4.12): 25 hand-overs, 7 operator replies asking where or how to run the
command, one 32-minute stall on the `aws` pager; `activity_spans` `waiting` of 86, 135, 56, 40 and
32 minutes.

The agent should hand the operator a command as **one step**: the operator sees the command, why,
and where it runs, runs it in Kermanych with one click (typing a password or finishing SSO in the
same place), and the agent gets the command, its exit code and the tail of its output back by
itself.

## Context (read in the code)

- **The integrated terminal** (`apps/api/src/terminal/terminal.service.ts`) runs `$SHELL -l` in
  the project's checkout (`localRepoPath`), streams it over the authenticated `/terminal`
  socket.io namespace and keeps a headless xterm copy for replay. It sees only the exit of the
  whole shell, never the bounds or exit codes of single commands. `openSession` already runs a
  given `file args…` through the login shell (`-l -c 'exec "$@"'`) in a given `cwd` with extra
  `env`, bound to a `sessionId`; such a pty is kept out of the project panel (`panelTerminals`,
  `apps/ui/src/lib/native-session.ts`) and shown in the session's Лог by `KTerminalView`.
- **Host tools** (`set_host_tools`, `host_tool_call` → `host_tool_result`) are how
  `ask_decisions` reaches managed sessions (`supervisor.service.ts` `spawnOpts`, `onHostToolFrame`,
  `answerQuestionnaire`); the pending form is `Live.questionnaire`, shown as a synthesized
  `extension_ui_request` so the session reads `waiting_input` with `pendingUiRequest`; an operator
  message delivered while it waits (`deliverNow`, any surface) answers the host call instead of
  being steered. `onHostToolFrame` today refuses every tool name but `ask_decisions`.
- **omp 19.4.7 RPC `bash`** (`executeBash`, `excludeFromContext`) runs a command without a TTY:
  no password prompt, `sudo` or SSO flow can work there. Not used here.
- **«Пульт»** (`apps/remote/src/components/SessionScreen.vue:35`) renders `QuestionForm` for any
  `pendingUiRequest` whose method is in `INTERACTIVE_UI_METHODS`; an unknown method falls through
  to its free-text `<form>` (`QuestionForm.vue:91`). The voice bridge's `describeUiRequest`
  likewise reads an unknown method as «waits for a free answer».
- **Platforms:** the desktop app ships for macOS and Linux (README «Desktop app»); native sessions
  refuse Windows (`openSession`). The shell is the operator's login shell — zsh, bash or fish.
- Current screen with the candidate places marked:
  `docs/design/2026-12-07-human-step/screens/where-terminal-goes@1280.png`.

## Decisions

1. **Scope: the finding's points 1–3 only** — the tool, the step card with its terminal, the
   result back to the agent.
   *Rejected (filed as findings instead):* `!команда` and `@terminal` in the composer (point 4,
   finding `f73c619b`); post-merge steps on the board card (point 5, a cloud migration, finding
   `ad7a825e`).
2. **Each step runs in its own pty: `$SHELL -l -i -c '<command>'`**, through the same login shell and
   environment as the project terminal (`TERM_PROGRAM=kermanych`, no `ELECTRON_*` / `npm_*`), plus
   `PAGER=cat`, `GIT_PAGER=cat`, `AWS_PAGER=` so `aws …` / `git …` never stop on `:`. The process
   exit is the step's end and its exit code is exact. A real pty, so password prompts, `sudo`,
   SSO device flows, `psql` and `aws ssm start-session` work; an interactive session ends when the
   operator leaves it. Nothing is added to the operator's shell profile; zsh, bash and fish work
   alike. *Changed during implementation:* `-i` was added to the spec's `-l -c`. The project
   terminal is an interactive shell, so it reads `.zshrc`; measured on this machine,
   `zsh -l -c 'whence -p node'` found Homebrew's node and `zsh -l -i -c` nvm's — the one the
   operator's own terminal runs. A command killed by a signal is reported as `128 + signal`, the
   way a shell reports it: node-pty gives zsh's exec'd command as exit 0 with signal 2 and sh's as
   exit 130, and both reach the agent as 130.
   *Rejected:* pasting into a live shell with OSC 133 shell integration — Kermanych would inject
   prompt markers into zsh/bash (`ZDOTDIR` / `--init-file`, as VS Code does), which collides with
   p10k / starship / oh-my-zsh, needs a separate fish path, and still needs «Готово / Не вийшло»
   for when markers are missing. *Rejected:* omp RPC `bash` — no TTY.
3. **The terminal lives inside the step's card at the end of the Лог**, in the place
   «Анкета рішень» takes. Before the run the card shows the command, the directory, why, and the
   expected output; after «Запустити в терміналі» the terminal (`KTerminalView`, about 16 rows)
   opens in the card, with an «expand» control for long sessions such as `aws ssm`. Once the step
   ends, the card is the tool's row in the log with the result (decision 4's text).
   *Rejected:* a session «Термінал» tab (the operator leaves the Лог); a tab in the project's
   bottom panel (mixes session steps with the project's shells).
4. **The result goes to the agent as soon as the command ends, without a click.** The card says
   before the run that the output will be sent to the agent. The host tool result:
   the command as run (and «edited by the operator» when it differs from the agent's), the
   directory, the exit code (or the signal), and the last 200 lines of the screen as plain text
   (no ANSI), capped at 16 KB; a non-zero exit is a normal result, not `isError`.
   *Rejected:* a «Надіслати агенту» button after the run — one click more per step.
5. **Where it runs: the session's worktree by default, or the project's main checkout, or a
   sub-folder of either; in a multi-repo session, of any of its repositories.** The agent passes
   an absolute `cwd`; Kermanych accepts it only under one of these roots (the session's
   `worktreePath` / `SessionRepo.worktreePath` and their projects' `localRepoPath`) and refuses
   anything else with a tool error naming the allowed roots. The card shows «worktree сесії» or
   «основний checkout» with the full path. The checkout matters because `supabase link`
   (`supabase/.temp`) and `terraform init` (`.terraform/`) are git-ignored and live only there.
   A remote server is just the command (`aws ssm start-session …`, `ssh …`).
   *Rejected:* the worktree only (agents would prepend `cd /path/to/checkout &&`); any folder (the
   operator would have to vet every path).
6. **The command is editable on the card before the run.** The agent gets the command actually
   run and a note that the operator changed it.
   *Rejected:* read-only — a wrong profile or `instance-id` would cost an agent turn to fix.
7. **An operator message while the step waits:** before the run it closes the step and the tool
   returns «the operator did not run the command and wrote instead: <text>» (as decision 7 of the
   questionnaire); while the command runs, the message is queued and reaches the agent right
   after the step's result. Ctrl+C in the card's terminal stops the command; the agent then gets
   exit code 130 and the output so far.
   *Rejected:* a message always replacing the step — the agent would never see the final result
   of a command still running.
8. **Which sessions get the tool: the ones that get `ask_decisions`, regardless of its switch.**
   Managed operator sessions only: not «Посіпака», not a scheduled run in flight, not «Тестування»,
   not a discussion branch, not the Менеджмент / ЦУК chats, not native sessions (they have their own
   terminal). The «Анкета рішень» switch does not withhold this tool; without the tool an agent
   falls back to prose.
   *Rejected:* an own Settings switch (a table, a route and texts for no asked-for need); sharing
   the questionnaire's switch (two unrelated features).
9. **«Пульт» and the voice conversation get nothing new.** The session is `waiting_input`, so the
   phone notifies and lists it as «потребує уваги» as it does for any wait. The phone shows no
   step form; a message sent from the phone follows decision 7 like any other operator message.
   *Rejected:* a read-only step card on the phone with «run it on the computer».

### Defaults taken without a separate question

- **Tool:** `hand_to_operator`, label «Крок для людини», `loadMode: "essential"`, defined beside
  `askDecisionsTool` in core. Fields: `command` (string, may be several lines), `cwd` (absolute
  path, decision 5), `purpose` (why the operator should run it), `expected` (optional: what output
  means success). The description is the agent's whole instruction: use it only for a command the
  agent cannot or must not run itself (a password, SSO, `sudo`, credentials or production access
  the agent does not hold, an interactive client), never for one it could run with its own `bash`;
  one step per call; the result carries the exit code and the output tail; a message instead of a
  run means the operator declined — read it; if the call fails because the session was
  interrupted, hand the step over again. Fields are written in the operator's agent language like
  `ask_decisions`.
- **State:** `Live.humanStep` `{callId, toolCallId, step, terminalId?}`, shown as a synthesized
  `extension_ui_request {method: "human_step"}`; `human_step` joins `INTERACTIVE_UI_METHODS`, so the
  session is `waiting_input` both before and during the run (a password may be awaited).
  «Пульт» (`SessionScreen.vue`) skips this method when choosing a form to render (decision 9);
  `describeUiRequest` gives it one neutral line («the agent waits for the operator to run a
  command in Kermanych on the computer») instead of the misleading «free answer».
- **Run:** a new answer `POST …/answer` with `{id, run: {command}}` (`RpcExtensionUIResponse`
  gains it, never written to omp); the api checks the step is still pending
  (`human_step_closed`), opens the pty bound to the session (`TerminalInfo.stepOf` = the call id,
  so neither the project panel nor a native Лог picks it up) and records `terminalId`. The card
  attaches to it over the existing `/terminal` socket. «Запустити в терміналі» is `useAsyncAction`.
- **End:** on the pty's exit the api waits for the headless screen to parse what was printed, reads
  the tail from its buffer (`translateToString`), answers the host call (decision 4), then disposes
  the screen; a message queued during the run (decision 7) is delivered next.
- **Interruptions:** ■ / stopping the session kills the step's pty (SIGHUP) and the host call ends
  with it; an app quit or crash ends both — nothing is persisted, as with the questionnaire
  (decision 12 there): omp records «RPC client disconnected …» and the resumed agent hands the step
  over again. `host_tool_cancel` before the run drops the step; during the run it kills the pty.
- **One step at a time per session** (the agent is blocked on the call). No timeout.
- **No «Скасувати» / «Готово» / «Не вийшло» buttons:** the exit code is always known (decision 2),
  and the way to decline is a message (decision 7) or ■.

## Design of the change (as built)

- **core:** new `human-step.ts` — `HAND_TO_OPERATOR_TOOL`, `HUMAN_STEP_METHOD`, `readHumanStep(args)`
  (non-empty command and purpose, absolute `cwd` without `..`), `humanStepPlace(cwd, roots)` (the
  deepest root wins: a worktree sits inside its checkout), `humanStepTail(lines)` (ANSI stripped,
  last 200 lines, 16 KB from the end), `humanStepExitCode`, `humanStepResultText`,
  `humanStepMessageResultText`, `isHumanStep`; `handToOperatorTool(language)` beside
  `askDecisionsTool` in `decision-tool.ts` (its description also tells the agent the shell is
  usually zsh, after the live run below wrote bash's `read -p`); `types.ts` `HumanStep`,
  `HumanStepPlace`, `RpcExtensionUIRequest.step`, `RpcExtensionUIResponse` `{id, run: {command,
  cols?, rows?}}`, `TerminalInfo.stepOf`; `status.ts` `INTERACTIVE_UI_METHODS.human_step`;
  `voice-bridge.ts` `describeUiRequest` line; i18n codes `human_step_closed`, `human_step_empty`,
  `human_step_failed`.
- **api:** `terminal.service.ts` `openStep({sessionId, projectId, stepOf, cwd, command, cols, rows,
  onEnd})` and the screen's lines handed to `onEnd` once the headless screen has parsed the last
  output; `supervisor.service.ts`: `spawnOpts` (decision 8), `onHostToolFrame` dispatches by name,
  `onHumanStepCall` (roots check with symlinks resolved), `humanStepRoots`, `showHumanStep`,
  `runHumanStep` (from `answerUi`), `endHumanStep`, `dropHumanStep` (tool end, terminal
  `agent_end`, `host_tool_cancel`, the child's exit), `deliverNow` before-run replace; the supervisor
  takes `TerminalService` as an optional dependency. Nothing changed for a message during the run:
  it goes as the usual steer, which omp holds until the tool's result.
- **ui:** `KHumanStepCard.vue` in `KPanel.vue` after `KDecisionForm`; `AgentsPage.vue`'s answer
  pending mark ends for a `run` once the step carries its `terminalId`; `KitGalleryPage.vue` (the
  card before its run); `i18n/{uk,en}` `kit.humanStep`, `kit.gallery.humanStep`, the three codes.
  The step's pty carries `sessionId`, so `panelTerminals` already keeps it out of the project panel.
- **remote:** `SessionScreen.vue` renders no form for `human_step`; `readAnswer` already refuses a
  `run` from the phone.
- **docs:** README — the «Крок для людини» paragraph after «Анкета рішень», and a line in
  «Integrated terminal».

## Verification

- core `test/human-step.spec.ts` (14): the refusals, the deepest root and a sibling with a shared
  prefix, the tail's ANSI / line / byte cuts, the result text (edited command, Ctrl+C as 130, no
  output, the message). Whole core suite: 618 passed.
- api `test/human-step.spec.ts` (7, fake omp child, real pty with `SHELL=/bin/sh`): the tool is
  registered beside `ask_decisions`, alone with the questionnaire off, and not for a «Посіпака»;
  a `cwd` outside the roots is refused naming the checkout; the step waits on the operator; an
  edited command runs in the checkout (`pwd -P`), `AWS_PAGER` empty and `PAGER=cat`, exit 3 and its
  output reach the agent, a second run is `human_step_closed`; a message before the run replaces
  the step; a message during the run is steered and the result still arrives; Ctrl+C gives 130;
  the child's exit hangs the pty up and answers nobody. With `questionnaire.spec.ts` (updated tool
  lists), `terminal.spec.ts`, `rpc-session.host-tools.spec.ts`, `remote-server.spec.ts`: 40 passed.
- ui: `i18n-completeness`, `terminal-store`, `decision-form`, `voice-store` specs: 37 passed.
- `tsc --noEmit` (api), `vue-tsc --noEmit` (ui, remote): clean.
- Live omp 19.4.7 (`anthropic/claude-haiku-4-5`) through the real `RpcSession` with
  `hostTools: [handToOperatorTool()]` and a real `openStep`: the agent called `hand_to_operator`
  with valid fields; the first run showed it writing bash's `read -p`, which zsh refused (the
  description now names zsh); the second time it wrote `printf 'Password: '; read -s p`, the
  password typed into the pty was not echoed, and the agent reported «Exit code: 4, `ok-9`» from
  the result.
- Live preview: the card before the run on «Kit»
  (`docs/design/2026-12-07-human-step/screens/step-edited@640.png`: an edited command, «змінено»,
  ⌘Enter emitted `run` with the edited text) and in a seeded session (`step-waiting@1280.png`); the
  running state with a live pty of the preview's api in the card, «Розгорнути» 280 → 480 px and
  back (`step-running@640.png`; the seed has no agent, so the request was set in the page's store
  and the pty was a project shell).
- Not verified: a whole step through a real session in the preview (no omp agent in the seeded
  preview), and Linux.

## Measurement

Baseline as in the finding: agent messages with a fenced `bash|sh|sql` block and «запустіть |
виконайте | вставте | скиньте вивід | напишіть мені, коли» (54 in 20 sessions), and operator
messages matching `^\S+@\S+ .{0,80}[%$#] ` (69 in 34 sessions). Recount two weeks after the change
lands, over managed sessions started after it, together with completed `hand_to_operator` calls.
The change works when pasted-output messages per week fall below the 1–6 December rate while
`hand_to_operator` calls take their place. No script in the repository (as decision 14 of the
questionnaire).

## Documentation impact

`kermanych/README.md`: «Крок для людини» paragraph beside «Анкета рішень»; a line in «Integrated
terminal».
