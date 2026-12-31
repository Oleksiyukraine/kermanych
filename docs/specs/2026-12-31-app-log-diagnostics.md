# A log file for the desktop app, and diagnostics in feedback

## Goal

When something does not work for a user (a session does not start, «Розклад» fails, the app does not
update), there must be a place to look for the cause. In the packaged build everything the api and the
shell write to the console is lost, and «Надіслати відгук» carries only the version, the client, the
language and the screen. The task was delegated by the session «Зроби загальний аналіз функціоналу.».

## Context

- The desktop app hosts the api in Electron's main process (`startBackend` in
  `apps/ui/src-electron/electron-main.ts`), so one writer there covers the api and the shell.
- The api logs through `console.*` and through Nest's `Logger`. The latter does not use `console`: it
  writes to `process.stdout` / `process.stderr` itself.
- Probed on Electron 43.4.0 with a throwaway app:
  - `console.*` in the main process calls `process.stdout.write` / `process.stderr.write`.
  - Electron has its own `uncaughtException` listener (the error dialog). It is the only one at start.
  - An unhandled rejection does not end the process: Node writes `UnhandledPromiseRejectionWarning`
    with the reason's stack to stderr, as long as nobody listens for `unhandledRejection`.
- The form and its table: `docs/specs/2026-11-13-feedback-form.md`; the Telegram message:
  `docs/specs/2026-12-20-feedback-telegram.md`; the secrets hidden from the model:
  `docs/specs/2026-12-16-session-secrets.md`.

## Decisions

Given with the task: the log exists only in the desktop app; the renderer's console is not collected
(it holds conversations with agents); diagnostics go only by the user's explicit choice, with a view of
what goes; no new dependency.

1. **The writer hooks the two streams, not `console`.** That also catches Nest's `Logger` and the
   warnings about unhandled rejections. *Rejected:* wrapping `console.*` — it misses both. Uncaught
   exceptions are taken by `uncaughtExceptionMonitor`, which only observes. *Rejected:* plain
   `uncaughtException` / `unhandledRejection` listeners — the first switches Electron's dialog off, the
   second silences the warning, and the task asks to keep the behaviour.
2. **Files.** `kermanych.log` and `kermanych.1.log` … `kermanych.4.log` in `app.getPath('logs')`, 2 MB
   each, mode 0600. Every record is appended synchronously by path: the line that explains a crash is
   on disk before the process ends, and a second copy of the app or an emptied folder loses nothing.
   A failed write is ignored: logging must not take the app down.
3. **Masking, before the write.** In this order: the values Kermanych knows → `[secret]`; the password
   of a URL → `[secret]`; `Bearer …`, JWT, `github_pat_…`, `gh?_…`, `glpat-…`, `xox?-…`, `sk-…` →
   `[token]`; e-mail addresses → `[email]`; the home folder → `~`. Then the record is cut at 8000
   characters. Masking comes first, so a cut never leaves half of a secret that no pattern matches.
   - *Known values* are the sources «Секрети під замком» uses: the secret variables of the carried
     files and those MCP servers take, `GIT_TOKEN`, the test accounts' passwords. `known-secrets.ts` in
     the api gathers them for every bound project at the start (before any service runs) and from every
     session as it spawns. The tokens of the Git accounts join as they are issued or used
     (`2026-12-31-mask-git-account-token.md`). Values the lock leaves out as «weak» or «in the code» are masked too. Values
     shorter than 8 characters are not: they would hide ordinary words.
   - A value is also recognised URL-encoded, JSON-escaped and, for a multi-line key, line by line.
4. **Nest's start-up list is not written.** Modules, routes and socket messages it registers are about
   380 lines at each start, more than the 200 lines a report carries, so a report sent after a restart
   would hold nothing else.
5. **What the box sends.** The main process returns at most 200 lines and 32 KB, whole lines only, and
   masks them once more, for values learned after a line was written. The form shows that text and sends
   the same text, not a newer tail. The box is off each time the form opens: the draft survives a close,
   the consent does not.
6. **Cloud.** `app_feedback.diagnostics text`, at most 32768 bytes. The client names the column only
   when it sends diagnostics, so a report without them also works before the migration is applied.
   Telegram gets the line «Діагностика: є», never the content.

## Changes

- **ui, main process:** `src-electron/app-log/` (`redact.ts`, `log-file.ts`, `index.ts`), started first
  in `electron-main.ts`. A failed api start is also written to the console, hence to the log; the
  `dialog.showErrorBox` block is unchanged (since replaced by a window that offers this log:
  `docs/specs/2026-12-31-first-run-diagnostics.md`). The bridge gets `logs.open()` and `logs.tail()`.
- **ui, renderer:** «Відкрити теку журналів» in «Налаштування → Загальне»; «Додати діагностику» in the
  feedback form; both hidden without the bridge (the web build). Texts in `uk` and `en`. The row with
  the version and its buttons now wraps: the fourth item made a narrow pane scroll sideways.
- **api:** `secrets/known-secrets.ts`, exported from `main.ts` as `knownSecretValues`.
- **cloud:** `FeedbackInput.diagnostics`; migration `20261231090000_app_feedback_diagnostics.sql`.

## Verification

Run on 2026-12-31:

- `pnpm --filter @kermanych/api typecheck`, `pnpm --filter @kermanych/ui typecheck`: clean.
- `apps/ui`: `test/app-log.spec.ts` (each kind of secret, the cut, rotation, the tail),
  `test/feedback-store.spec.ts`, the i18n and settings specs. `apps/api`: `test/known-secrets.spec.ts`,
  `test/session-secrets.spec.ts` and the specs that touch the supervisor (60 files, 870 tests).
  `packages/cloud`: `test/feedback.spec.ts`. All pass.
- A separate local Supabase stack with every migration applied: `test/rls.spec.ts` «app feedback»
  passes (5), including diagnostics over 32 KB being refused. `app_feedback_telegram_text` gives
  «Діагностика: є» without the content, and no such line for a report without diagnostics.
- The log module in a throwaway Electron app: `console`, Nest's `Logger`, a rejection and an uncaught
  exception are in the file, masked, and stdout is as before.
- The desktop app in dev mode (`quasar dev -m electron`, a separate home folder and database, the demo
  api): the button opened the folder in Finder; the box was off; ticked, it showed the log; the request
  carried exactly the text shown; unticked, the request had no `diagnostics` key; after closing and
  opening the form the box was off and the draft was kept.
- Not verified: a packaged, signed build; Linux; a send from the app that lands in the table (the demo
  api has no signed-in user, so the local stack refused the row; the insert itself is covered by the RLS
  test); the migration on the team's project, which is not applied.

## Documentation impact

`kermanych/README.md`: «The app's log» under «Desktop app», «Feedback», and the migration note under
«Applying a migration to the team's project». `docs/specs/2026-11-13-feedback-form.md` and
`docs/specs/2026-12-20-feedback-telegram.md` point here.
