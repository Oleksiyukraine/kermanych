# «ШІ-команда → MCP-сервери»: show the servers new sessions get from the base branch

- **Date:** 2026-12-03
- **Builds on:** `docs/specs/2026-11-14-project-mcp-servers.md`,
  `docs/specs/2026-12-02-sidebar-mcp-mark.md`, `docs/specs/2026-10-14-create-pr-base-sync.md`
  (decision 4: where a session branch forks).

## Goal

Platinum OS - BE got a new MCP server, `cloudwatch`. Agents use it, but «ШІ-команда → MCP» does
not list it, so the operator thinks it has to be added again. Show it there without manual steps.

## Context

- The server came through a session's pull request: commit `57419ab3`
  («feat(infra): give agents read-only cloudwatch access…») added it to `.mcp.json` on
  `origin/dev`.
- Session worktrees fork from `origin/<base>` when the local base is only behind it
  (`WorktreeService.forkStart`), so every new session got `cloudwatch`.
- The section read only the working tree of the bound checkout
  (`McpService.servers` → `readMcpFile`). That checkout was on `dev`, 16 commits behind
  `origin/dev`, so its `.mcp.json` had no `cloudwatch`. The sidebar mark (`GET /api/mcp/summary`)
  read the same files and missed it too.
- Adding it again through «Додати сервер» would write an uncommitted copy into the checkout's
  `.mcp.json` and make the next `git pull` refuse.

## Decisions

1. **Read the commit sessions fork from, as well as the checkout.** `WorktreeService.forkRef`
   is `forkStart`'s pick without the fetch: `origin/<base>` when it contains the local `<base>`,
   else the local `<base>`. The base is the project's default branch, else the branch the
   checkout is on. The view reads the MCP files of that commit (`git ls-tree` + `git cat-file`)
   and lists every server the checkout's root lacks, with `onlyInBase: true`.
   *Rejected:* pulling the checkout automatically. It moves the operator's branch and working
   tree without asking. *Rejected:* fetching on every read. The footer already fetches every
   5 minutes while the window is visible, and each launch fetches the base, so the last fetch is
   recent enough. A read stays local.
2. **A base-only server is read-only and says why.** It sits in «Підключені» (sessions get it),
   its files are named `origin/dev:.mcp.json`, it has no «Змінити» / «Видалити» and no codex
   notice. «Перевірити» runs the base's definition in the git root. Variables are matched
   against the checkout's `.env` and can be filled in, because new worktrees copy that `.env`.
3. **«Підтягнути» when a pull brings it in.** When the checkout is on the base branch and the
   server comes from `origin/<base>` (`view.base.pullable`), the card offers «Підтягнути». It is
   the footer's `POST /projects/:id/pull` (`git pull --ff-only`), followed by a fresh read. A
   refusal shows git's reason. On any other branch the card says that sessions get the server
   and that it becomes editable once it is in the folder.
4. **The catalog treats a base-only name as added**, so the operator does not write a copy that
   would stop the pull.
5. **A file that does not parse at the base is skipped.** The checkout's own read reports
   broken files, and the base copy is not the operator's to fix from here.

Not covered: a server present in both whose definition differs between the checkout and the
base. The checkout's definition is shown.

## Changes

- **core** `packages/core/src/mcp.ts`: `McpServerRow.onlyInBase?: true`;
  `McpProjectView.base?: { ref, branch, pullable }`.
- **api**
  - `worktree/worktree.service.ts`: `forkRef(repoDir, base)` (forkStart now uses it after its
    fetch); `filesAt(repoDir, ref, paths)`.
  - `mcp/mcp-files.ts`: `parseMcpFile(file, text)`, split out of `readMcpFile`.
  - `mcp/mcp.service.ts`: `base(place)` reads the fork commit's servers; `servers()` appends the
    base-only rows; `view()` returns `base`; `summary()` includes them and reads projects in
    parallel; `check()` falls back to the base definition for a root server.
- **ui** `components/settings/McpServersPanel.vue`: the base notice with «Підтягнути», files
  named with the ref, base-only names counted as existing; i18n `aiTeam.mcp.onlyInBase`,
  `onlyInBaseElsewhere`, `pull` (uk, en).
- **docs** `kermanych/README.md` → «MCP servers»: the base read, the card, the `base` and
  `onlyInBase` fields, and the summary now reading git.

## Verification

- `pnpm --filter @kermanych/core build`: OK. `apps/api` `pnpm typecheck`: OK. `apps/ui`
  `pnpm typecheck`: no errors except the existing `@kermanych/api` imports in `src-electron`,
  which fail because that package is not built in this worktree.
- `vitest run test/mcp.spec.ts test/base-sync.spec.ts test/supervisor.base-branch.spec.ts`
  (`--maxWorkers=4`): 29/29 passed. The new case in `mcp.spec.ts` covers a server committed on
  `origin/<base>` that the checkout lacks: it is listed as `onlyInBase`, not editable, and with
  its harness chips; the summary has it; «Перевірити» runs it; on another branch it is not
  pullable; after a fast-forward it is an ordinary editable row. `base-sync.spec.ts` covers
  `forkStart` after the extraction.
- Preview smoke: a scratch clone of Platinum OS - BE with local `dev` 10 commits behind an
  `origin/dev` that has `cloudwatch`, bound to a preview project with base `dev`. The list showed
  `cloudwatch` with `origin/dev:.mcp.json`, both `CLOUDWATCH_AWS_*` variables «не задано», and
  «Підтягнути». The sidebar mark listed it. «Підтягнути» fast-forwarded the clone
  (`dev...origin/dev`), and the card became editable from `.mcp.json`.
- Not verified: the operator's real checkout. It was not pulled or changed, and the smoke ran
  on a copy. The not-pullable notice text was checked by the api test only, not on screen.

## Documentation impact

`kermanych/README.md` → «MCP servers («ШІ-команда → MCP-сервери»)»: the base-branch read, the
read-only card with «Підтягнути», the `base` / `onlyInBase` fields of the view, and that
`GET /api/mcp/summary` now reads local git.
