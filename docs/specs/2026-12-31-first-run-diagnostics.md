# First run: why the app did not start, and which tool is missing

## Goal

A new person must not get stuck before their first session without a hint at what to do. Two dead ends:
a failed start showed a system dialog with an English title and a raw stack and closed the app; a
missing `omp` was named without a command or a link, and the top-bar pill did not appear at all. The
growth plan calls `omp` the largest onboarding risk. The task was delegated by the session «Зроби
загальний аналіз функціоналу.».

## Context

- `electron-main.ts` starts the api in the main process and shows the window in parallel. A failure of
  either ended in `dialog.showErrorBox` and `app.quit()`.
- **Most failures never got that far.** `NestFactory.create` without `abortOnError: false` answers a
  provider that cannot be built with `process.exit(1)`. Reproduced with a file that is not a database
  as `KERMANYCH_DB`: `bootstrap()` never rejected, the process exited with code 1. In the app that is a
  window that disappears without a word.
- The provider gate and the pill each asked `GET /account/runtime/check`, which asks only omp
  (`omp models --json`).
- **PATH was read once.** The packaged app takes the login shell's PATH before the api starts
  (`login-shell-path.ts`). A tool installed while the app runs, into a folder its installer has just
  added to the shell's profile, stayed invisible until a restart. The omp installer uses
  `~/.local/bin`, so «check again» alone would have kept saying «not found».
- On macOS `/usr/bin/git` always exists. Without the Command Line Tools it is a stub that fails and
  opens the system's install dialog.
- The app's log: `docs/specs/2026-12-31-app-log-diagnostics.md`.

## Decisions

Given with the task: Kermanych installs nothing, it shows the command; the commands live in one place,
not in the translations; no PostHog event for a failed start; the gate's check stays advisory.

1. **A window of its own for a failed start,** with its own page and preload, because the main window's
   page may be what failed. The page is one HTML string without a dependency on the api, the bundle or
   the messages. *Rejected:* loading the page into the main window: its preload and its full-screen
   state come along, and there may be no main window.
2. **The screen shows one line, the log holds the rest.** The first line of the message that says
   something, at most 300 characters. The main process writes the error with its stack to the console,
   hence to the log.
3. **`abortOnError: false`** in `bootstrap()`, so a failed start reaches its caller. A standalone api
   still exits with code 1 (an unhandled rejection).
4. **One table of tools and commands,** `packages/core/src/machine-tools.ts`: the api's answer, the
   gate, the pill, the messages of both locales and «Пульт» read it. In messages the command is a
   vue-i18n literal, because a bare `|` separates plural forms. Each command is the first one the
   tool's own page offers for macOS and Linux, checked on 2026-12-31.
   - For codex that is `curl -fsSL https://chatgpt.com/codex/install.sh | sh`, not the
     `npm i -g @openai/codex` the README named: it needs no Node on the machine.
   - git: `xcode-select --install` on macOS, `sudo apt-get install git` on Linux; the linked page lists
     the other distributions.
5. **One answer, one endpoint.** `GET /account/runtime/check` keeps `ok`, `code` and `reason` and gains
   `tools`: git, omp, claude and codex, each found (with a version) or missing (with its install
   command). `RuntimeCheckService` is unchanged, and so is the Посіпака preflight. Looking a tool up is
   a PATH search; its version is asked for once per installed file (omp 0.03 s, claude 0.15 s here).
   The gate and the pill read the same store (`stores/omp-check.ts`); the gate no longer asks by
   itself.
6. **«Перевірити знову» re-reads PATH.** `?fresh=1` runs the desktop app's own `adoptLoginShellPath`
   again when a tool is missing (`bootstrap({ refreshPath })`). Background checks do it only while omp
   is missing. An api started from a terminal keeps that terminal's PATH.
7. **What the gate lists:** git and omp for every provider, plus claude or codex for its own. Nothing is
   said about a harness that was not picked.
8. **The pill also shows for a missing omp** («omp не встановлено»). Decision 7 of
   `2026-11-05-remove-managed-claude-code.md` limited it to a sign-out without a reason, and that
   decision's own blocking notes already acted on a missing binary, so nothing stands against it.
9. **Apple's git stub counts as missing** while `xcode-select -p` fails, and is then never run.
10. **`runtime_check_failed`** says where the person was (`provider_gate`, `top_bar`), the cause, what
    the provider lacks and the provider. While the gate is up, or may still come up, only the gate
    reports.

## Changes

- **core:** `machine-tools.ts` (`toolInstall`, `providerTools`, `ToolStatus`, `RuntimeReport`), also
  exported as `@kermanych/core/machine-tools`.
- **api:** `runtime/machine-tools.service.ts`, `runtime/path-refresh.ts`, `runtime/find-executable.ts`
  (the PATH lookup moved out of `mcp/mcp-files.ts`); `account.controller.ts`; `main.ts`.
- **ui, main process:** `start-failure/` and `start-failure-preload.ts`; `startAppLog` returns the log's
  `tail` and `open`; `quasar.config.ts` lists the second preload.
- **ui, renderer:** `components/onboarding/ProviderTools.vue` with `lib/provider-tools.ts`; the gate is
  560 px wide, so a command fits on one line; the pill; `i18n/install.ts` and the texts
  `errors.runtime_omp_binary_missing`, `notices.omp_binary_missing`, `common.omp.missing`. «Перевірити
  ще раз» in the ЦУК and Менеджмент note shows that it is working: a check can now take as long as a
  shell start.
- **remote:** the text for a missing omp names the command.

## Verification

Run on 2026-12-31, macOS, Electron 43.4.0:

- `typecheck` of api, ui and remote: clean.
- api: `machine-tools`, `account.controller`, `runtime-check`, `mcp`, `auth-failure`, `minion` specs:
  101 tests pass. ui: `start-failure`, `provider-tools`, `omp-check-store`, `runtime-messages`,
  `i18n-*`, `app-log`, `telemetry` specs: 92 pass. remote: `i18n` spec: 9 pass.
- **Failed start,** `quasar dev -m electron` with a file that is not a database as `KERMANYCH_DB` and a
  separate `HOME`: the window appears in Ukrainian and in English, the splash is gone, the reason is
  «file is not a database». The clipboard got the log's tail with the stack; the folder opened in Finder;
  «Закрити» ended the process; «Спробувати ще раз», with Electron started directly, gave a new process.
  With a good database the app started as before.
- **Gate and pill,** an api with a PATH without omp, claude and codex: the gate named omp, then omp and
  claude once claude was picked; the button copied the command; the pill showed the command in its
  tooltip. After omp appeared on that PATH, «Перевірити знову» found it and the pill went away. The gate
  was raised by setting `auth.providerUnset` in the store, because the preview has no cloud profile.
- **PATH re-read,** the real `adoptLoginShellPath` with the real service: omp put into `~/.local/bin`
  together with a new `.zshrc` line was found by a fresh check and not by a background one.
- Not verified: a packaged, signed build; the restart of an AppImage and anything else on Linux; a Mac
  without the Command Line Tools (covered by the unit test only); the events arriving in PostHog.

## Documentation impact

`kermanych/README.md`: «Prerequisites», «Provider», «Signed out», «When the app does not start» under
«Desktop app», «Native sessions». `docs/analytics/tracking-plan.md`: `runtime_check_failed`.
`docs/specs/2026-11-05-remove-managed-claude-code.md` (decision 7) and
`docs/specs/2026-12-31-app-log-diagnostics.md` point here.
