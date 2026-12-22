# Supabase MCP for agents in this repository

- **Date:** 2026-12-21
- **Scope:** `.mcp.json`, `.codex/config.toml`, `kermanych/README.md`.

## Goal

Agents working in this repository should be able to read the team's Supabase project (schema,
data, logs, advisors, Edge Functions) through Supabase's MCP server.

## Context

- The repository's MCP servers live in `.mcp.json` (omp, claude) and `.codex/config.toml`
  (codex): `project-docs` and `posthog`. PostHog signs in with a personal key from the gitignored
  `.env` (`docs/specs/2026-12-21-posthog-product-analytics.md`, decision 11).
- The team's hosted project is `uqqdudlfizfwqfegfrlh` (`DEFAULT_CLOUD` in
  `packages/cloud/src/client.ts`). Its schema of record is `supabase/migrations/**`, applied with
  `supabase db push` (README → «Applying a migration to the team's project»).
- The MCP catalog's Supabase entry (`apps/ui/src/lib/mcp-catalog.ts`) is generic: OAuth,
  `?read_only=true`, no project.

## Decisions

The operator chose these in the decision form.

1. **Hosted project only.** The local stack (`http://127.0.0.1:54421/mcp`) is not registered.
2. **Read-only.** `read_only=true`: SQL runs as a read-only Postgres user, and `apply_migration`
   and `deploy_edge_function` are not offered. Write access was rejected: it is production
   data, schema changes must stay in `supabase/migrations/**`, and a write-capable agent makes
   prompt injection from row data dangerous.
3. **Personal access token from `.env`**, as `Authorization: Bearer ${SUPABASE_MCP_TOKEN}`.
   Not `SUPABASE_ACCESS_TOKEN` (renamed 2026-12-22): the Supabase CLI reads that name from the
   `.env` of the folder it runs in and prefers it to `supabase login`, so the read-only token
   broke `supabase migration list` with 403 `database_write`.
   OAuth was rejected: it needs an interactive `/mcp` sign-in in each harness, which Kermanych's
   UI does not offer, and the OAuth token is not limited to one project. Each person creates
   their own token, scoped to the project and set to Read only.
4. **Feature groups** `database,debugging,development,docs,functions`, and `project_ref` pins the
   project, which also turns the account tools off. Branching, storage and notebooks are left
   out.

## Changes

- `.mcp.json`: the `supabase` HTTP server
  `https://mcp.supabase.com/mcp?project_ref=uqqdudlfizfwqfegfrlh&read_only=true&features=database,debugging,development,docs,functions`
  with the bearer header.
- `.codex/config.toml`: `[mcp_servers.supabase]` with the same URL and
  `bearer_token_env_var = "SUPABASE_MCP_TOKEN"`.
- `kermanych/README.md`: a `SUPABASE_MCP_TOKEN` row in «Why the backend is in the repository»,
  and a new «Agents reading the team's project» section: what the server can do, how to create
  the token and its permissions, and where to put it.

## Verification

- `jq` and `tomllib` parse `.mcp.json` and `.codex/config.toml`, and both have the `supabase`
  entry.
- The operator's scoped token (`sbp_fc…`) is in `.env`. Against the server URL:
  - `initialize` answered 200, `serverInfo.version` 0.22.0;
  - `tools/list` returned 13 tools: `search_docs`, `list_tables`, `list_extensions`,
    `list_migrations`, `execute_sql`, `query_logs`, `get_issues`, `get_advisors`,
    `get_project_url`, `get_publishable_keys`, `generate_typescript_types`,
    `list_edge_functions`, `get_edge_function`. No `apply_migration` or `deploy_edge_function`;
  - `list_tables` (`public`) returned the project's tables;
  - `execute_sql` with `create temp table …` was refused:
    `25006: cannot execute CREATE TABLE in a read-only transaction`.

Not verified here: the server inside a running omp, claude or codex session. The harness loads
MCP files at start, so this session does not see the new server. Also not verified: a token with
narrower permissions than the dashboard's «Read-only» preset.

## Documentation impact

`kermanych/README.md`: the secrets table and the new «Agents reading the team's project»
section.
