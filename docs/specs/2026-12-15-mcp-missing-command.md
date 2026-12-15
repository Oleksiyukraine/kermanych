# «MCP-сервери»: a server whose command is not installed says how to install it

- **Date:** 2026-12-15
- **Branch:** `feature/fix-inactive-mcp-in-investigation`
- **Builds on:** `2026-11-14-project-mcp-servers.md`, `2026-11-16-mcp-servers-ux-redesign.md`
  («problems come with their fix»).

## Goal

A developer's «Розслідування» form marked `dev-db` and `cloudwatch` as «не запускається: spawn uvx
ENOENT», while the same project worked on the operator's machine. The cause was the machine: `uv`
was not installed, so no session there could start those servers. Nothing in Kermanych said so
before a check failed, and the error did not name the fix. `brew install uv` fixed it. The
operator asked for a hint on the «MCP-сервери» page to install `uv` (`brew install uv`, or the
Linux equivalent).

## Context

- Sessions (`rpc-session.ts`, `native-session.service.ts`) and «Перевірити» (`mcp-check.ts`)
  spawn a stdio server's `command` through the api's `PATH`. The packaged app takes that `PATH`
  from the login shell once, before the api boots (`src-electron/login-shell-path.ts`).
- `McpService.servers` builds every card of the page (and the sidebar's summary) from the files;
  it knew which variables were unset, not whether the command exists.

## Decisions

1. **The api decides, on every read of the page.** `McpService.servers` resolves each stdio
   server's `command` against `process.env.PATH` (a path with `/` against the server's folder) and
   marks the row `missingCommand`. A command holding `${VAR}` counts as found (its value is not
   known there); Windows is not checked (`PATHEXT`). Resolving costs a few `access`/`stat` calls
   per server, cheap enough for the minute's sidebar poll as well.
   *Rejected:* parsing «Перевірити»'s `ENOENT`: it says nothing until someone presses it.
2. **The install command comes from a fixed table in core** (`mcpInstallCommand`), by the
   command's runtime and the api's platform: `uv`/`uvx` → `brew install uv` on macOS,
   `curl -LsSf https://astral.sh/uv/install.sh | sh` on Linux; `bun`/`bunx` → Homebrew or
   bun's install script; `node`/`npx`/`npm` and `docker` → Homebrew on macOS only, since Linux
   distributions differ (and their packaged Node is often too old). The api's platform, not the
   browser's: the page may be open from «Пульт» on a phone. An unknown command gets the text
   without a command.
3. **The card shows it first among its problems**, with «Скопіювати» for the command and
   «Оновити», which reads the page again. The text says to restart Kermanych when the command is
   still not found: `PATH` is taken once at start, so a tool installed into a folder that `PATH`
   did not have yet (e.g. `~/.local/bin` created by the installer) shows up only after a restart.
   Homebrew's folder is already on `PATH`, so `brew install` needs no restart.

## Changes

- `packages/core/src/mcp.ts`: `McpServerRow.missingCommand`, `mcpInstallCommand`.
- `apps/api/src/mcp/mcp-files.ts`: `commandFound`; `mcp.service.ts` sets `missingCommand`.
- `apps/ui/src/components/settings/McpServersPanel.vue`: the notice with the command,
  «Скопіювати» and «Оновити»; i18n `aiTeam.mcp.missingCommand.*`, `copyCommand`,
  `commandCopied` (uk, en).
- Tests: `packages/core/test/mcp.spec.ts` (the table), `apps/api/test/mcp.spec.ts` (the mark
  appears and goes after install; paths, folders, non-executables, placeholders, Windows).

## Verification

- `pnpm --filter '@kermanych/api^...' build`; `packages/core`: `vitest run test/mcp.spec.ts` —
  18 passed; `apps/api`: `tsc --noEmit` clean, `vitest run test/mcp.spec.ts` — 18 passed;
  `apps/ui`: `vitest run` of `i18n-compile`, `i18n-completeness`, `mcp` — 27 passed; `vue-tsc
  --noEmit` — only the 4 existing TS2307 for the unbuilt `@kermanych/api` in `src-electron`.
- Live preview, with the api started on a `PATH` without Homebrew and a demo checkout whose
  `.mcp.json` held `uvx`, an unknown `kmq-internal-mcp` and `npx` servers: `uvx`'s card showed
  the text with `brew install uv`, «Скопіювати» put exactly that on the clipboard and showed
  «Команду скопійовано»; the unknown command's card showed the text without a command; `npx`'s
  card showed nothing. After the unknown command was put on `PATH`, «Оновити» removed its notice.

Not verified: the Linux install scripts were not run here, and the page was not seen on Linux.

## Documentation impact

`kermanych/README.md` → «MCP servers» → «Problems come with their fix» gains the missing-command
case.
