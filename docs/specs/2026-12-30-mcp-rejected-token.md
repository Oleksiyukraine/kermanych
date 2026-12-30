# «MCP-сервери»: a rejected token is not a missing OAuth sign-in

- **Date:** 2026-12-30
- **Branch:** `feature/mcp-check-bearer-token-rejection`
- **Builds on:** `2026-11-14-project-mcp-servers.md` (decision 7), `2026-12-14-investigation-card.md`
  (decision 6).

## Goal

An HTTP MCP server that is sent an `Authorization` header (`Bearer ${SUPABASE_MCP_TOKEN}`) and
answers 401 or 403 was shown with «увійдіть через OAuth: /mcp в omp або claude, codex mcp login».
That advice cannot help: `.mcp.json` keeps sending the header. The service turned the token down,
and it has to be replaced in `.env`. The task was delegated by the session «дослідження 22».

## Context

- `checkHttp` (`apps/api/src/mcp/mcp-check.ts`) marked every 401/403 `auth: true`. It gets the
  definition with its variables expanded, so it cannot name the variable; `McpService.prepare` has
  the definition as written.
- `auth` is read by `McpServersPanel.vue`, `MarketerAnalyticsBlock.vue`, `InvestigationAccess.vue`
  and `gateRefusals` (the «Розслідування» gate, error `investigation_access`, worded in
  `apps/ui/src/lib/i18n-coded.ts`).
- «Задати» stood only next to an unset variable, so a stored token could not be replaced from the
  card.
- Asked with a wrong token on 2026-12-30, `mcp.supabase.com` answers 401 with
  `{"message":"Invalid access token"}` and `mcp.posthog.com` 401 with a plain-text body.

## Decisions

1. **The header decides.** With `Authorization` (any case) among the server's headers, 401/403 is
   `token: { var? }` in `McpCheckResult`; without it, `auth: true` as before. Never both.
2. **`mcpTokenVar` in core names the variable** from the definition as written, and
   `checkMcpServer` takes it as its last parameter (in place of `timeoutMs`, which no caller
   passed). `var` is absent for a literal token, and for a header built from several variables: the
   service does not say which one it turned down, so the hint names the header and both places the
   value may be in: the server's definition, or `.env` when the header takes it from variables.
3. **The variable is part of the remembered check's key**, so the gate does not reuse an answer that
   names a variable the header no longer uses.
4. **`error` carries the server's message** for both marks (`HTTP 401: Invalid access token`),
   through `apiMessage`.
5. **«Задати» stands next to every variable**, not only an unset one: the hint sends the operator
   to «Змінні» → «Задати», and a rejected token is always a set one. *Rejected:* the button only
   after a failed check on this page, since the hints of «Маркетолог» and «Розслідування» lead here
   before any check ran on it.
6. **The gate sends `tokens`** (`name=VAR`, or `name=`; `, `-joined) next to `oauth` in the
   `investigation_access` params, and the UI words them in its locale into the same list of
   refusals. The api's own Ukrainian message says it too.
7. **In the «Розслідування» form and in «Маркетолог» an unset variable goes first.** A server whose
   token variable is empty is turned down as well, and «не задано: VAR» is the right reason there.
   The card on «MCP-сервери» shows the variable's «не задано» state itself.

## Changes

- `packages/core`: `McpRejectedToken`, `McpCheckResult.token`, `mcpTokenVar`,
  `isAuthorizationHeader` (`mcp.ts`); `GateRefusal.token` (`investigation.ts`).
- `apps/api`: `mcp-check.ts`, `mcp.service.ts` (`prepare`), `supervisor.service.ts`
  (`investigationGate`).
- `apps/ui`: the three components and `i18n-coded.ts`; i18n (uk, en) `aiTeam.mcp.checkToken`,
  `aiTeam.marketer.token`, `taskEditor.investigation.token`, `errors.mcpServerToken`, each with a
  `…Literal` variant for a token without one variable; `aiTeam.marketer.unset`.
- Not changed: the stdio check with `checkSupabaseToken`, and the `.mcp.json` and
  `.codex/config.toml` formats.

## Verification

- `pnpm --filter '@kermanych/ui^...' build` passes (core, cloud, api). `tsc --noEmit` in `apps/api`
  and `vue-tsc --noEmit` in `apps/ui` and `apps/remote` are clean.
- `packages/core`: `mcp.spec.ts`, `investigation.spec.ts` — 25 passed. `apps/api`: `mcp.spec.ts`
  (a local HTTP server: 401 with the header from a variable, literal and absent; 403; a renamed
  variable with the same value in the gate), `supervisor.investigation.spec.ts` — 34 passed.
  `apps/ui`: the i18n suites and `mcp.spec.ts` — 60 passed.
- Live preview, a scratch repository, real servers with made-up tokens:
  - «MCP-сервери»: `supabase` shows `HTTP 401: Invalid access token` and the hint to replace
    `SUPABASE_MCP_TOKEN`; PostHog with a literal token names the `Authorization` header;
    `mcp.linear.app` without a header keeps the OAuth hint.
  - «Задати» next to a stored variable replaced its value in `.env`.
  - «Маркетолог» and the «Розслідування» form show the same two cases, and both say «не задано»
    for a token variable that is not set.
  - «Маркетолог», a header of two variables: the hint names the header and both places to replace
    the value in.
- **Not verified:** the gate's refusal text on screen. The form disables «Запустити» first, so only
  the tests cover the api's params and their wording. The English texts were not looked at on screen.

## Documentation impact

- `kermanych/README.md`: «MCP-сервери» («Змінні», «Перевірити») and «Розслідування».
- `docs/specs/2026-11-14-project-mcp-servers.md` (decision 7) and
  `docs/specs/2026-12-14-investigation-card.md` (decision 6).
