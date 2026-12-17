# «Посіпака» mark on every sidebar project row

- **Date:** 2026-12-17
- **Scope:** `apps/ui` (`KRailItem`, `MainLayout`, `AiTeamPage`, i18n, the kit gallery),
  `kermanych/README.md`.
- **Builds on:** `docs/specs/2026-10-23-minion-auto-run.md` (decision 6, activation per project
  on this machine), `docs/specs/2026-12-02-sidebar-mcp-mark.md` (the plug beside it).

## Goal

The operator asked for the «Посіпака» icon on every project in the sidebar, not only where the
minion is activated: grey (or red) where it is not, and a click on it opens the minion's page.

## Context

- `KRailItem` drew the bot icon inside the row's `<button>` only when the project was in
  `MinionState.projects`; nothing in the row except the row itself was clickable.
- The minion's page is «ШІ-команда» → «Агенти» → «Посіпака» (`/ai-team/agents/minion`). At the
  project scope it carries `MinionMachineBlock`, with «Активувати на цій машині».
- `AiTeamPage` keeps its scope (user / project / workspace) as local state, defaulting to
  project; the project is the sidebar's selection.

## Decisions

1. **Always there in the sidebar.** Active: the row's muted ink, as before. Not active: the faint
   grey at 60 % opacity, the MCP plug's «nothing connected» look. *Rejected:* red — on most
   projects the minion is off by choice, and red is the attention badge's «failed».
2. **A button of its own, a sibling of the row's button,** laid absolutely over a placeholder that
   keeps the icon's place in the row, so the name does not move. A button inside the row's
   button would be invalid HTML (the same reason the «⋮» is a sibling). Its tooltip and
   `aria-label` say the state and what the click does.
3. **The click** selects the project and opens `/ai-team/agents/minion?scope=project`.
   `AiTeamPage` takes a valid `scope` query once and replaces it away, so a page left at the
   workspace or user scope still lands on the project's block.
4. **Unbound projects get the mark too**, faint: the page says the project must be bound first.
5. **The header switcher is unchanged** (`minionLink` off): its rows are menu items that only
   select, so the mark there stays passive and shows only on active projects.
6. **Hidden in the collapsed rail,** placeholder and button alike (both carry `k-rail__minion`).

## Changes

- `components/kit/KRailItem.vue`: `minionLink` prop, `minion` event, placeholder + overlay
  button, its tooltip/label, styles.
- `layouts/MainLayout.vue`: `minion-link` on the tree's rows, `openMinion(id)`.
- `pages/AiTeamPage.vue`: reads and drops `?scope=`.
- `i18n` (uk, en): `kit.railItem.minionOn`, `kit.railItem.minionOff`.
- `pages/KitGalleryPage.vue`: the tree demo shows the link, active on one row.
- `kermanych/README.md`: the sidebar section; `docs/specs/2026-10-23-minion-auto-run.md`
  decision 6 points here.

## Verification

- `pnpm typecheck` in `apps/ui`: clean (after building the workspace packages).
- `vitest run test/i18n-compile.spec.ts test/i18n-completeness.spec.ts`: 12 passed.
- Live preview (seeded «Acme Web», «Kermanych»):
  - both rows showed the faint bot; the overlay button's centre matched the placeholder's
    (77, 243) and (77, 277);
  - from `/ai-team/agents/minion?scope=workspace` (the query was applied and dropped from the
    URL) a click on «Kermanych»'s bot selected it and showed «Посіпака» at the project scope;
  - after «Активувати на цій машині» its bot turned muted with the «активний» tooltip, Acme's
    stayed faint; deactivated again afterwards;
  - in the collapsed rail every `.k-rail__minion` is `display: none`.

Not verified: keyboard focus ring on the bot, the light and green themes.

## Documentation impact

`kermanych/README.md` (sidebar section) and decision 6 of
`docs/specs/2026-10-23-minion-auto-run.md`.
