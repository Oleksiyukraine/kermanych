# GitLab: the API token goes as `Authorization: Bearer`

- **Date:** 2026-12-31
- **Branch:** `feature/gitlab-bearer-auth-header`
- **Builds on:** `2026-12-07-git-providers.md` (decision 11), `2026-12-22-git-account-sign-in.md`
  (decision 15).

## Goal

A gitlab.com project that works through a connected Git account, without a `GIT_TOKEN`, must be able
to open a merge request, read its state and run «Петля після ПР». Delegated by the session «Зроби
загальний аналіз функціоналу.»; the defect was found by reading the code, not seen live.

## Context

- `GitlabHost.headers()` (`apps/api/src/git-host/gitlab.ts`) signed every request with
  `PRIVATE-TOKEN`.
- Its token is the project's `GIT_TOKEN`, else the connected account's one
  (`SupervisorService.gitToken`). For gitlab.com the latter is an OAuth token.
- GitLab documents OAuth tokens only in `Authorization: Bearer` or the `access_token` parameter, and
  personal, project and group access tokens in `PRIVATE-TOKEN` or `Authorization: Bearer`
  (<https://docs.gitlab.com/api/rest/authentication>).
- `GitAccountService.login` already asks gitlab.com with `Bearer`, so the account looks connected.

## Decisions

1. **One header for every kind of token:** `Authorization: Bearer`. A self-managed server with
   `GIT_TOKEN=glpat-…` accepts it too. *Rejected:* choosing the header by the token's prefix.

## Changes

- `apps/api/src/git-host/gitlab.ts`: `headers()` and the file's header comment.
- `apps/api/test/git-host-gitlab.spec.ts`: the header for an access token and for an OAuth token.

## Verification

- `vitest run test/git-host-gitlab.spec.ts test/git-host-evidence.spec.ts --maxWorkers=4` in
  `apps/api`: 28 passed. `pnpm --filter @kermanych/api typecheck`: clean.
- **Not verified live:** the environment has no GitLab token, so `GET /api/v4/user` was not asked
  with either header, on gitlab.com or on a self-managed server.

## Documentation impact

None — `kermanych/README.md` does not name the header, and it already says that a project without a
`GIT_TOKEN` works through the connected account.
