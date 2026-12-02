# MCP mark in the sidebar's project rows

- **Date:** 2026-12-02
- **Scope:** `packages/core` (the mark's data), `apps/api` (`GET /api/mcp/summary`), `apps/ui`
  (`KRailItem`, a store, the tooltip directive, i18n, the kit gallery), `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-11-14-project-mcp-servers.md` (where a project's MCP servers
  live and which of them a session gets).

## Goal

The operator asked for an MCP icon in the left sidebar's project list, to the right of the
«Посіпака» icon. Hovering it lists the project's connected MCP servers. When no server is
connected, the icon is grey and its tooltip gives short advice on how to connect one.

## Context

- A project row is `KRailItem` (`apps/ui/src/components/kit/KRailItem.vue`): the «Посіпака» icon
  (when the minion is activated for the project on this machine), the name, and the attention
  badge. The whole row is one button with a `v-tip` tooltip.
- A project's MCP servers are the repository's own files, read at the git root of the bound
  checkout (spec of 2026-11-14, decisions 1 and 3). «ШІ-команда → MCP-сервери» reads them through
  `GET /api/projects/:id/mcp`, which also runs `git status` and `git check-ignore`, once per
  project.
- `v-tip` (`apps/ui/src/lib/tip.ts`) shows one line of text with `white-space: normal`, so a list
  rendered into it runs together.

## Decisions

1. **"Connected" means what a session gets:** servers in the MCP files at the checkout's git
   root. A server found only under a bound subfolder is not counted (no session's harness starts
   there), but the tooltip names it, because the fix is the section's «Перенести в корінь».
2. **One request for every project:** `GET /api/mcp/summary` answers
   `{ [projectId]: { servers, hidden, errors } }` for each project bound on this machine. It reads
   only the files, with no git commands, so polling it is cheap. *Rejected:* calling
   `GET /projects/:id/mcp` per row, which runs two git commands per project on every refresh.
3. **Three looks:**
   - servers connected, nothing wrong: the icon in the row's text colour;
   - a server needs a variable that is set nowhere, or an MCP file does not parse: the warning
     colour;
   - no server: the faint grey.
   An unbound project (no checkout here) and a project whose summary has not arrived get no icon,
   so «not loaded» never shows as «nothing connected».
4. **The icon is plug-shaped** (`KIcon name="integrations"`), the same mark `KToolCommandsRow`
   uses for MCP. The accent and the green stay with the attention badge.
5. **Tooltip:** the server names with the harnesses that see each (omp, claude, codex) and the
   unset variables. With no server: where to add one («ШІ-команда → MCP-сервери → Додати
   сервер», the catalog or a custom server), that it lands in `.mcp.json`, and that new sessions
   get it after a commit to the base branch. `v-tip` gets a `.lines` modifier that keeps the text's
   line breaks (`white-space: pre-line`). *Rejected:* a hover card component. The row is a
   `<button>`, nothing in it may be interactive, and the bubble already handles placement, the
   browser view and Escape.
6. **Freshness:** the store reads the summary after the first socket snapshot, whenever a project's
   binding changes, every minute while the window is visible, and on return after a longer hide
   (`installReconcile`). Every read or write in «ШІ-команда → MCP-сервери» updates that project's
   entry at once.
7. **Hidden in the collapsed rail,** like the «Посіпака» icon. The project switcher in the header
   does not get it: its rows are menu items that only select.

## Changes

- **core** (`packages/core/src/mcp.ts`): `McpRailEntry`, `McpSummary`, `mcpRailEntry(rows, errors)`.
- **api**: `McpService.summary()` (the row building of `view()` is shared, without the git
  reads); `McpSummaryController` (`GET /api/mcp/summary`) in `http/mcp.controller.ts`.
- **ui**:
  - `lib/tip.ts` + `css/app.scss`: `v-tip.lines`.
  - `stores/mcp-summary.ts`: the summary, its refresh triggers, `apply(projectId, view)`.
  - `components/kit/KRailItem.vue`: the `mcp` prop, the icon, its tooltip, and the button's
    `aria-label`.
  - `layouts/MainLayout.vue`: passes the entry; hides the icon in the collapsed rail.
  - `components/settings/McpServersPanel.vue`: hands every fresh view to the store.
  - `i18n` (uk, en): `kit.railItem.mcp*`; the kit gallery shows the three looks.
- **README**: the sidebar section and the MCP section's routes.

## Verification

- `pnpm typecheck` in `apps/api` and `apps/ui`: clean.
- `vitest run test/mcp.spec.ts` in `apps/api`: 14 passed, including the new summary test (a root
  server with an unset variable, a subfolder-only server in `hidden`, a broken `.cursor/mcp.json`
  in `errors`, an unbound project skipped). `packages/core` `test/mcp.spec.ts`: 17 passed.
  `apps/ui` `test/tip.spec.ts`, `test/mcp.spec.ts` and the three i18n tests: passed.
- Live preview (seeded projects): with no MCP files both rows showed the grey plug, and its
  tooltip gave the advice on three lines. After writing `.mcp.json` into the seeded checkouts and
  reloading, «Acme Web» showed the bright plug with «MCP-сервери: 2» and one server per line, and
  «Kermanych» the yellow plug with «не задано: DEV_DB_RO_URL_X». In the collapsed rail the plug
  is `display: none`.

Not verified: the plug beside an active «Посіпака» icon (the preview seed activates none), the
minute refresh and the refresh from «ШІ-команда → MCP-сервери» in the running app.

## Documentation impact

`kermanych/README.md`: the sidebar section describes the MCP icon; «MCP servers» lists
`GET /api/mcp/summary`.
