# Git accounts: sign in to GitHub, GitLab and Bitbucket once instead of a token per project

## Goal

Today Kermanych talks to a git host only with a personal token each member creates for each
project and puts into the project's `.env` as `GIT_TOKEN`. A member signs in once per provider
on their machine («Увійти через GitHub / GitLab / Bitbucket»), and every project on that
provider works without a token. The token Kermanych then uses is short-lived (2–8 hours) and
renews itself. Creating a project becomes: sign in → pick the repository → clone.

Source: the finding «Kermanych на GitHub» (`3149d42b`, competitor analysis of 2026-12-22) and
the operator's addition: GitLab and Bitbucket get the same, not only GitHub.

## Context

- **One door for the token.** `SupervisorService.gitToken(repoPath)`
  (`apps/api/src/supervisor/supervisor.service.ts:6980`) reads `GIT_TOKEN` from the bound
  checkout's `.env`. Every api-side reader uses it: the «Синергія» push, «Виправити» on a PR
  conflict, the merged-PR check, «Петля після ПР», the session PR tools
  (`git-host/pr-tools.ts`, with the `gh auth token` fallback for GitHub, decision 16 of
  `2026-12-07-git-providers.md`), and the wizard's clone (`git/git-credentials.ts`
  `credentialEnv`).
- **Agents get the token once, at spawn.** `lockSecrets` (`supervisor.service.ts:1589`) puts
  the token into `KERMANYCH_GIT_TOKEN_<n>` and a credential helper scoped to the repository's
  https `origin` (`originCredentialEnv`, `git-credentials.ts:56`). A token that expires after
  2–8 hours dies inside a long session, so the helper cannot carry the value any more.
- **Native sessions** (Claude Code, Codex in their own terminal) get no project token today;
  they push with the machine's own credentials.
- **Every session already holds a bearer to the local api** (`KERMANYCH_MCP_URL` /
  `KERMANYCH_MCP_TOKEN`, `runtime/omp-mcp-bridge.ts`; native sessions the same through
  `native-hooks.ts`). It names the session.
- **A secret-free OAuth sign-in already exists:** Slack release notes (`slack/slack-oauth.ts`,
  PKCE, redirect to the desktop loopback `http://localhost:53170/callback`,
  `apps/ui/src-electron/oauth-loopback.ts`), its tokens in the local registry
  (`slack_user_tokens`) and renewed by the api. **A cloud function already exists:**
  `supabase/functions/docs-rag`, its own secrets, run under the caller's JWT.
- **The wizard** (`ProjectWizard.vue`, README «The project wizard») has step 1 «Доступ до git»
  (provider switch + `GIT_TOKEN`) and step 2 «Репозиторій» listing what the token can read
  (`POST /api/git-host/repos`).
- **Kermanych sign-in** already has its own registrations on the three hosts (a GitHub OAuth
  App, a gitlab.com application, a Bitbucket consumer; README «Sign-in with GitLab and
  Bitbucket»), held by the Supabase project.

What the providers allow (checked 2026-12-22):

- **GitHub.** A GitHub App's user token from the **device flow** is issued and refreshed with
  the client id only — «client_secret: Required unless the user access token was generated
  using the device flow»
  (<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens>).
  The token (`ghu_…`) lives 8 hours, the refresh token (`ghr_…`) 6 months, and each refresh
  replaces both. It reaches only repositories where the App is installed and the user has
  access.
- **gitlab.com.** A non-confidential application with PKCE: code exchange and refresh with
  `client_id` only (<https://docs.gitlab.com/api/oauth2/>); the token lives 2 hours, a refresh
  replaces both tokens. The device grant returns no refresh token, so it is not used. An
  application registered on gitlab.com does not exist on a self-managed server.
- **Bitbucket Cloud.** An OAuth consumer exchanges and refreshes only with its secret; PKCE is
  not documented. The token lives 2 hours; since 2026-05-04 refresh tokens rotate on every use
  and an unused one expires after 3 months
  (<https://community.developer.atlassian.com/t/oauth-2-0-and-api-authentication-changes-for-bitbucket-cloud/99003>).
  Git over https takes the access token with username `x-token-auth`.

## Decisions

Settled with the operator.

1. **All three providers: GitHub, gitlab.com, Bitbucket Cloud.** (The operator's addition to
   the finding.)
2. **What exists keeps working unchanged.** `GIT_TOKEN` stays a full way in for every
   provider, not a fallback to be removed. A project with no connected account behaves exactly
   as today, the `gh auth token` fallback included.
3. **A project with `GIT_TOKEN` uses it.** The connected account is used only when the project
   has no `GIT_TOKEN`. Nothing switches by itself, so an existing project never starts working
   with other rights. Rejected: account first when it can see the repository — an App
   installed on part of an organisation would change a working project's rights silently.
4. **Existing `.env` files are left as they are.** Nothing is removed or rewritten; no step
   after the release. Moving a project to the account is the person's act: remove
   `GIT_TOKEN` in the project's settings → Git.
5. **The connection is stored on this machine**, in the local registry, like the Slack token;
   nothing reaches the cloud. Each member connects once per machine. Rejected: in the cloud —
   every member's refresh tokens in one database, whose breach opens every client's code.
6. **GitHub signs in with the device flow.** Kermanych opens `github.com/login/device` and
   shows the code with «Копіювати»; the person pastes it and approves. No secret anywhere, no
   cloud function; works in the desktop app and the browser build. Rejected: browser redirect
   with a cloud function holding the secret (one click less, a secret and a function to run);
   merging it into «Увійти через GitHub» (changes everyone's sign-in, and members who sign in
   with GitLab or Bitbucket would connect separately anyway).
7. **GitLab: gitlab.com only.** A self-managed server keeps `GIT_TOKEN` as today. Rejected:
   registering Kermanych on each company's server and storing its id per workspace — no such
   server in use.
8. **Bitbucket goes through a cloud function**, because the consumer's secret must not ship in
   the app («No secret key ever belongs on a machine running Kermanych», README). (Not a choice:
   the only way Bitbucket allows.)
9. **Creating a project: sign in, then pick the repository** (the operator's addition). Step 1
   «Доступ до git» leads with «Увійти через <provider>»; already connected on this machine →
   the step shows «Підключено як @login» and is skipped. «Або вставити токен» keeps today's
   token field. Step 2 lists the repositories the account sees; on GitHub, an organisation
   missing from the list is one «Встановити Kermanych в організацію…» away (GitHub's install
   page; a non-admin's install becomes a request to the organisation's owner); the list reloads
   on return. Step 4 writes no `GIT_TOKEN` for a project on the account. Connect mode (a
   teammate's new machine) is the same: sign in, clone.
10. **The registrations sit next to Kermanych's sign-in ones, under the same owner.** Three new
    registrations: a GitHub App «Kermanych», a gitlab.com application, a Bitbucket consumer.
    The sign-in ones cannot be reused: GitHub's is an OAuth App (classic `repo` scope, no
    per-organisation install, no «Checks»); GitLab's is confidential (its exchange needs the
    secret) with scope `read_user`; Bitbucket's would make every sign-in ask for write access to
    repositories, and a consumer has one callback URL (Supabase's).

### Decided in the spec (open to correction)

11. **Where you connect.** Settings → Застосунок → a new category «Git-акаунти» (`app-git`,
    after «Акаунт»): one row per provider — «Увійти» / «Підключено як @login · Відключити»,
    and «Потрібно увійти знову» when the host stopped accepting the refresh token. The wizard's
    step 1 uses the same connection. Settings → project → «Git» says what the project works
    with now: `GIT_TOKEN`, the account (@login), or nothing — and, for a GitHub project on the
    account whose repository the App cannot see, «Встановити Kermanych у <org>».
12. **GitHub App.** Repository permissions: Contents read/write, Pull requests read/write,
    Workflows read/write (a push that touches `.github/workflows/` is refused without it),
    Checks read, Actions read, Commit statuses read, Metadata read. No account permissions.
    «Expire user authorization tokens» on, «Enable Device Flow» on, «Request user
    authorization during installation» off. The client id and the App's slug are public and
    compiled into `packages/cloud` beside `DEFAULT_CLOUD`. Repositories for step 2:
    `GET /user/installations` + `GET /user/installations/:id/repositories`.
13. **gitlab.com application.** Non-confidential, scope `api` (a merge request needs it),
    redirect `http://localhost:53170/callback`, PKCE through the same loopback as Slack —
    desktop app only; the browser build offers the token. Client id compiled in.
14. **Bitbucket consumer.** Callback `http://localhost:53170/callback`; permissions Account
    read, Workspace membership read, Repositories write, Pull requests write, Pipelines read.
    The new Edge Function `git-oauth` does two actions, `exchange` (code → tokens) and
    `refresh`, holding `BITBUCKET_GIT_CLIENT_ID` / `BITBUCKET_GIT_SECRET` in its own secrets;
    it runs under the caller's JWT (a signed-in Kermanych user), stores nothing and logs no
    token, as `docs-rag` does. Neither the consent page's URL nor the exchange carries
    `redirect_uri` (Bitbucket then uses the client's callback); sending it only in the exchange
    is the likely cause of the `invalid_grant` on every sign-in seen on 2026-12-24. A refusal's
    `error` and `error_description` are logged, the code or token cut out. Desktop app only.
    Cost: Supabase includes 500K Edge Function
    invocations a month on Free and 2M on Pro (<https://supabase.com/pricing>); a refresh every
    2 hours of active work, ≈ 12 a day per member, is ≈ 4K a month for 10 members [estimate].
15. **One credential resolver in the api.** `GitCredentialService.forRepo(project, repoPath)`
    replaces `gitToken`: the project's `GIT_TOKEN`, else the connected account of the project's
    provider (gitlab.com only for GitLab), else nothing (the PR tools' `gh auth token` and the
    anonymous reads stay). Every reader listed in Context goes through it. A token within
    5 minutes of expiry is refreshed first. **Refreshes are single-flight per account**:
    rotating refresh tokens make two parallel refreshes invalidate each other, and the loser
    would sign the person out.
16. **Agents ask for the token at each git call.** A session on the account gets, scoped to
    each https `origin` as today, a credential helper that asks the local api
    (`KERMANYCH_MCP_URL` + the session's bearer) for the current token and the provider's
    username. The token is never in the agent's environment or `.omp/secrets.yml` (superseded for
    `.omp/secrets.yml` by `2026-12-31-mask-git-account-token.md`: the token is listed there, so omp
    hides it from the model). A session
    on `GIT_TOKEN` keeps today's helper unchanged. Native sessions on the account get the same
    helper (today they get nothing; a native session of a `GIT_TOKEN` project stays as today).
    When the api is not running the helper answers nothing and git falls back to the machine's
    own helpers.
17. **«Петля після ПР» on a GitHub App token reads check runs**, so checks of every GitHub App
    are seen; the Actions fallback and its tooltip stay for fine-grained tokens.
18. **Disconnect** forgets the tokens on this machine; the row links to the host's page where
    the authorisation can be revoked (GitHub: Settings → Applications; Bitbucket and GitLab:
    their equivalents).
19. **Errors in words.** A refresh the host refuses marks the account «Потрібно увійти знову»
    and the tools say so; a repository the GitHub App cannot see says «Kermanych не встановлено
    в <org>» with the install link, instead of «Repository not found». The project wizard says the
    same about a refused clone or URL check (`2026-12-26-wizard-github-app-access.md`).

### Out of scope

Screenshots on the PR (finding `bc0893ca`: GitHub's artifacts are a per-account preview, not a
token-type question); GitLab self-managed sign-in (decision 7); Bitbucket Data Center; `gh` /
`glab` logins for the agents' own CLI calls; removing `GIT_TOKEN` anywhere.

## Changes

- **`packages/core`.** `GitAccount` (`provider`, `host`, `login`, `expiresAt`, `state:
  "ok" | "relogin"`); the credential source of a project (`token` / `account` / `none`) for
  the UI.
- **`packages/cloud`.** Public constants: GitHub App client id and slug, gitlab.com client id,
  Bitbucket consumer key; the `git-oauth` call.
- **`supabase/functions/git-oauth`** (new) + `.env.example` entries; README «Why the backend is
  in the repository» table rows for the new values.
- **`apps/api`.**
  - `registry`: table `git_accounts` (`user_id`, `provider`, `login`, `access_token`,
    `refresh_token`, `expires_at`, `refresh_expires_at`, `state`), owner-only like the rest of
    the registry.
  - `git-account/` (new): `GitAccountService` — GitHub device flow (start, poll), GitLab PKCE,
    Bitbucket via `git-oauth`; refresh (single-flight); `GitCredentialService` (decision 15,
    `token`, `projectToken`, `accountProvider`, `askCredentials`, `source`). Routes
    (`http/git-account.controller.ts`): `GET /api/git-accounts`, `POST /api/git-accounts/github/device`,
    `POST /api/git-accounts/github/device/poll`, `POST /api/git-accounts/:provider/authorize`,
    `PUT /api/git-accounts/:provider` (`{ code }`), `DELETE /api/git-accounts/:provider`,
    `GET /api/projects/:id/git-source`.
  - `GET /api/git/credential?project=` (@Public, the session's MCP bearer) for the helper
    (decision 16); `originCredentialEnv` gains the asking helper (`ask` + `KERMANYCH_GIT_ASK_TOKEN`);
    `lockSecrets` and the native spawn use it.
  - The supervisor's `gitToken` goes through `GitCredentialService`; `pr-tools.ts` messages per
    decision 19.
  - The wizard's `git-host/token-check`, `git-host/repos`, `git/remote-head`, `git/clone` take
    `{ provider, account: true }` instead of a token (the api reads the account's token itself).
  - `git-host/github.ts`: the repository list from `/user/installations` for an App token (`ghu_`).
- **`apps/ui`.** «Git-акаунти» settings category; the wizard's step 1/2/4 (decision 9);
  project → «Git» shows the source; `uk` and `en`.
- **README.** The project wizard, a new «Git accounts» section, «Secrets under lock» (the asking
  helper), «PR feedback loop» (check runs on the App), «Sign-in with GitLab and Bitbucket»
  (the three new registrations and how to create them).

## Registrations

Public identifiers, compiled into `packages/cloud`:

| host | registration | owner | identifier |
|---|---|---|---|
| GitHub | GitHub App «Kermanych Git», <https://github.com/apps/kermanych-git> | @Oleksiyukraine | Client ID `Iv23ligCpF7hAx84JU3B` |
| gitlab.com | application «Kermanych», non-confidential, scope `api`, device grant off | the operator's gitlab.com user | Application ID `aad1c19dc5ce5828fe2dddabb5caaee825e6da243c769b5836644723cef677bc` |
| Bitbucket | OAuth client «Kermanych Git» (Bitbucket renamed consumers to «OAuth clients»), grant «Authorization code» + refresh token, no client credentials; scopes Account email/read, Workspace membership read, Repositories read/write, Pull requests read/write, Pipelines read | workspace `kermanuch` | Client ID `VLMQhumjsCvMfqckXQhWTSK8NvCa2PM9` |

Checked 2026-12-22: `POST github.com/login/device/code` with the Client ID answers with a device
code (the id is right and the device flow is on); `POST gitlab.com/oauth/token` with the
Application ID, no secret and a bogus code answers `invalid_grant` (an unknown id answers
`invalid_client`), so the application is known and takes no secret. Bitbucket's token endpoint,
asked with the client id and no secret, answers `unauthorized_client` «this request needs to be
authenticated with the OAuth client id and secret» — decision 8 confirmed. Its authorize page asks
for a Bitbucket sign-in before it says anything about the client, so the id is checked only by the
first live sign-in.

## Post-deploy steps (the operator, once)

1. Register the GitHub App, the gitlab.com application and the Bitbucket consumer (decisions
   12–14) under the owner of the sign-in registrations (done, see «Registrations»).
2. `supabase secrets set BITBUCKET_GIT_CLIENT_ID=… BITBUCKET_GIT_SECRET=…` and
   `supabase functions deploy git-oauth` on the team's project (done 2026-12-22; an anonymous
   call answers 401, `verify_jwt`).
3. Organisation admins install the GitHub App (all or selected repositories).

The client ids go into `packages/cloud` in this branch, so step 1 comes before the release.

## Verification

- Unit tests on fixtures: device-flow polling (`authorization_pending`, `slow_down`,
  `expired_token`, `access_denied`), PKCE exchange, refresh and its single-flight under parallel
  callers, a refused refresh → `relogin`, the resolver's order (`GIT_TOKEN` → account → none),
  the asking helper's environment, the GitHub repository list from installations.
- `tsc` / `vue-tsc`, the existing specs of the touched files (`git-setup`, `pr-loop`,
  `supervisor.pr*`, `session-secrets`, `browser-mcp`, `settings`, `i18n-*`).
- Live, once the registrations exist and the operator is signed in to the preview: connect
  each provider, create a project through the wizard on the account, an agent session pushes
  and opens a PR, the loop shows check runs; a project with `GIT_TOKEN` behaves as before.

## Risks

- Organisations of clients must install the GitHub App; until they do, their projects stay on
  `GIT_TOKEN` (decision 2 keeps them working).
- An agent could read a token by running `git credential fill` itself; omp hides `ghu_`-shaped
  values, not GitLab's or Bitbucket's. The token lives 2–8 hours.
- Bitbucket sign-in depends on the cloud function being up; renewals during an outage fail and
  the account asks to sign in again only after the refresh token is refused.
