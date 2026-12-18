# The sidebar's MCP plug opens the project's MCP servers

- **Date:** 2026-12-18
- **Scope:** `apps/ui` (`KRailItem`, `MainLayout`, i18n, the kit gallery), `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-12-02-sidebar-mcp-mark.md` (the plug and its tooltip),
  `docs/specs/2026-12-17-sidebar-minion-link.md` (the bot beside it, a button of its own).

## Goal

The card: a click on the MCP icon must take the operator to the MCP settings page.

## Context

- The plug was an `aria-hidden` span inside the row's `<button>`: a click on it only selected the
  project, like a click anywhere on the row.
- The project's MCP settings are «ШІ-команда» → «MCP-сервери» (`/ai-team/mcp`), shown only at the
  project scope; `AiTeamPage` takes a valid `?scope=` once and drops it.

## Decisions

1. **The same shape as the bot's link.** With `mcpLink` on, the row keeps an empty placeholder in
   the plug's place, and the plug is a sibling `<button>` laid absolutely over it (a button inside
   the row's button would be invalid HTML). Its left offset is the row's padding (48px when
   indented), plus the bot's slot and the row's gap when the bot stands before it.
2. **The click** selects the project and opens `/ai-team/mcp?scope=project`, so a page left at
   the workspace or user scope still lands on the project's servers.
3. **The tooltip** keeps the server list and gets one more line: a click opens the project's MCP
   server settings. The button's `aria-label` names the action and the project; the row's own
   label still carries the server names.
4. **Colours unchanged** (bright / yellow / faint grey); the faint plug lights up on hover and
   keyboard focus, like the faint bot.
5. **Only in the sidebar tree.** The header switcher gets no plug at all; the kit gallery's plain
   rail keeps the passive plug, its tree demo shows the link.
6. **Hidden in the collapsed rail,** placeholder and button alike (both carry `k-rail__mcp`).

## Changes

- `components/kit/KRailItem.vue`: `mcpLink` prop, `openMcp` event, placeholder + overlay button,
  the tooltip's hint line, the button's label, styles.
- `layouts/MainLayout.vue`: `mcp-link` on the tree's rows, `openMcp(id)`.
- `i18n` (uk, en): `kit.railItem.mcpOpenHint`, `kit.railItem.mcpOpen`.
- `pages/KitGalleryPage.vue`: the tree demo's rows carry the link.
- `kermanych/README.md`: the sidebar section.

## Documentation impact

`kermanych/README.md`, the sidebar section's paragraph on the plug.
