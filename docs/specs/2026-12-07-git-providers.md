# Git providers: GitHub, GitLab and Bitbucket Cloud

## Goal

Teams whose repositories live on GitLab or Bitbucket want to use Kermanych. Today every flow
past `git commit` assumes GitHub. This task makes the git host a **provider**, the same way
the AI provider works (a fixed list of ids, a guard, one implementation per id behind a shared
interface), so that a GitLab or Bitbucket project can do everything a GitHub project can.
Sign-in stays GitHub-only (settled with the operator).

## Context

What breaks off GitHub today:

- **Opening a PR.** `PULL_REQUEST` (`packages/core/src/agents.ts:298`) tells the agent to run
  `gh pr create`. With a GitLab `origin`, `gh` 2.89 refuses: «none of the git remotes configured
  for this repository point to a known GitHub host». The minion title rule (`minion.ts:165`),
  the cross-repo `## Related pull requests` step (`cross-repo.ts:201`) and the PR-loop round
  (`pr-loop.ts:310`, `:340`) call `gh` too.
- **Pushing with `GIT_TOKEN`.** `GIT_WITH_TOKEN` (`agents.ts:285`) makes
  `gh auth git-credential` git's credential helper. For `host=gitlab.com` it returns nothing and
  exits 1 (checked locally), so push and fetch over HTTPS fail in «Створити ПР», «Закоміти»
  and the base sync. SSH remotes work, because the key authenticates.
- **The project wizard.** «Перевірити» and the «GitHub» repository list call the GitHub API
  (`POST /api/github/token-check`, `/api/github/repos`, `http/git.controller.ts`). «За URL»
  works for any host.
- **Merged-PR check, PR feedback loop, «Виправити» on a PR conflict, cross-repo «done when all
  are merged».** They read GitHub only (`GithubClient`, `github/github-client.ts`;
  `SupervisorService.githubPrSource`, `supervisor.service.ts:5654`; `PrLoopService`,
  `pr-loop.service.ts:285`). Other hosts end as `not_github` / unsupported.

What already works: PR URLs of all three hosts are recognised (`supervisor/pr-url.ts:9`); the
api's own clone and «Синергія» push pick the token username by host (`git/git-credentials.ts:13`:
`oauth2` for `gitlab.*`, `x-token-auth` for `bitbucket.org`, which Atlassian documents for API
tokens: <https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/>); every session
already has Kermanych's own MCP server `kermanych` (`browser/browser-mcp.service.ts`), consumed
by omp, Claude Code and Codex alike (`native/native-hooks.ts`, `codexConfigArgs`).

## Decisions

Settled with the operator in two rounds.

1. **Providers: GitHub, GitLab (gitlab.com and self-managed), Bitbucket Cloud.** Self-managed
   GitLab has the same `/api/v4`. Rejected: Bitbucket Data Center — a different API
   (`/rest/api/1.0`) and token model, i.e. a fourth adapter; GitLab only — leaves Bitbucket out.
2. **The provider belongs to the project and is detected from its remote.** `github.com` (and
   ssh aliases such as `github.com-work`) → GitHub, a host starting with `gitlab.` → GitLab,
   `bitbucket.org` → Bitbucket. A host that says nothing (`git.company.com`) takes an explicit
   choice in the project's settings → «Git». Stored as an optional override in the cloud
   project; existing projects are detected, no backfill. Rejected: per user like the AI
   provider — one person works on projects on different hosts; per workspace — a mixed
   workspace (back-end on GitLab, landing on GitHub) would not fit.
3. **Every host action goes through Kermanych tools, for every provider, GitHub included.**
   The session's `kermanych` MCP server gets `open_pull_request`, `edit_pull_request`,
   `reply_to_review_comment` and `read_ci_log`; the api calls the host's API with the project's
   `GIT_TOKEN`. The agent no longer needs `gh`/`glab`/curl or the token in its shell for
   anything but `git push`/`git fetch`. The PR URL comes back from the tool instead of being
   scraped from text. Rejected: a CLI per provider (`gh`/`glab`/curl) — three instruction
   variants, `glab` to install, agents error-prone with curl; tools only for GitLab/Bitbucket —
   two ways to do one thing. Cost: the working GitHub flow moves to the new path too.
4. **Everything in one task**, the PR feedback loop included (the operator's choice; the
   recommended two-stage split was rejected).
5. **Wizard: a provider switch above the token field.** `GitHub · GitLab · Bitbucket`; GitLab
   adds «Сервер» (default `gitlab.com`). The token link, the permissions list, «Перевірити»
   and the repository list on step 2 follow the chosen provider. «За URL» and «Вже є на цій
   машині» detect the provider from the remote and set the switch. Rejected: provider from the
   URL only — GitLab and Bitbucket users would get no repository list.
6. **Opening the PR is Kermanych's block, appended after any instruction.** The default
   `pull-request` template no longer names `gh`; like `baseSyncBlock`, a block appended after
   the rendered instruction (default or a saved override) says to open the PR with
   `open_pull_request`, never `gh`/`glab`/curl. An override keeps its conventions (title,
   description); only the mechanism is Kermanych's. Rejected: leaving overrides as they are —
   an override with `gh pr create` would keep failing on GitLab and Bitbucket.
7. **CI logs through `read_ci_log`.** Input: the check id from the round message. Output: the
   failed log's tail from GitHub Actions, a GitLab job trace or a Bitbucket Pipelines step. An
   external CI that reports only a commit status (Jenkins and the like) has no log in the API:
   the tool returns its link. Rejected: per-provider CLI/curl in the round text — the token in
   the shell again, `glab` required.
8. **Whose comments reach the agent.** GitHub unchanged (`OWNER`/`MEMBER`/`COLLABORATOR`, App
   bots). GitLab: project members with access level Developer (30) or higher, and project bots.
   Bitbucket: members of the repository's workspace; a token that cannot read the workspace
   sends every comment through «Передати», and the loop says why. Rejected: everything by hand
   on GitLab/Bitbucket — half the loop manual; everything automatic — prompt injection from
   anyone who can comment.
9. **Verification: unit tests on API fixtures only.** No live run against gitlab.com or
   bitbucket.org in this task (the operator's choice; the recommended live run on test
   repositories was rejected). Risk accepted: token-permission errors and API-shape surprises
   are found by the first GitLab/Bitbucket users.

### Decided in the spec (open to correction)

10. **Token username by provider, not host.** `tokenUsername` takes the project's provider, so a
    self-managed GitLab gets `oauth2` too. The agent's push form drops `gh`: the same inline
    helper `credentialEnv` uses (`!f() { test "$1" = get && echo username=<u> && echo
    "password=$TOKEN"; }; f`), with the provider's username rendered into the instruction.
11. **Tokens and permissions shown in the wizard.**
    - GitHub: unchanged (fine-grained; Contents, Pull requests read/write; Metadata, Actions,
      Commit statuses read).
    - GitLab: a personal, project or group access token with scope `api` (creating a merge
      request needs it; `read_api` + `write_repository` do not suffice), role Developer or
      higher. Link: `https://<server>/-/user_settings/personal_access_tokens?name=Kermanych&scopes=api`.
    - Bitbucket: an Atlassian API token with scopes `read:user`, `read:workspace`,
      `read:repository`, `write:repository`, `read:pullrequest`, `write:pullrequest`,
      `read:pipeline` (all `…:bitbucket`). Git authenticates as `x-token-auth`, the API with
      `Authorization: Bearer`. App passwords stopped working on 2026-06-09 and are not offered.
12. **API mapping.**

    | | GitLab (`/api/v4`) | Bitbucket Cloud (`/2.0`) |
    |---|---|---|
    | token check | `GET /user` | `GET /user` |
    | repositories | `GET /projects?membership=true` | `GET /repositories?role=member` |
    | repo id | URL-encoded path, subgroups allowed | `workspace/repo_slug` |
    | PR by URL | `/-/merge_requests/N` | `/pull-requests/N` |
    | PRs of a branch | `merge_requests?source_branch=` | `pullrequests?q=source.branch.name="…"` |
    | merged | `state: merged` | `state: MERGED` |
    | conflict | `detailed_merge_status: conflict` | none in the PR; local `git merge-tree` after the api's fetch [INFERENCE: confirm the PR diffstat does not report it first] |
    | CI | commit statuses of the head (pipeline jobs and external) | commit statuses of the head (Pipelines and external) |
    | CI log | `GET /projects/:id/jobs/:job/trace` | Pipelines step log |
    | reviews | approvals; reviewers' `requested_changes` | participants' `approved` / `changes_requested` |
    | comments | discussions (diff notes inline, `system` notes skipped) | `pullrequests/:id/comments` (`inline` set) |
    | reply | `POST discussions/:id/notes` | `POST comments` with `parent.id` |
    | trusted author | `members/all/:user_id` access ≥ 30, `bot` users | `workspaces/:ws/members` |

13. **Rate limits.** GitLab.com allows 2,000 authenticated requests a minute: no concern. Bitbucket
    Cloud allows 1,000 requests an hour for repository data
    (<https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/>). A loop poll is
    ~5 calls per PR every 2 minutes ≈ 150 an hour per PR (estimate), so about 6 open PRs on one
    token reach the limit. Same 2-minute interval for every provider; a 429 shows the existing
    `rate_limited` state. Measured in implementation by counting the calls one poll makes in the
    adapter test. Only GitHub keeps conditional requests (`GithubEtagCache`).
14. **The minion prefix moves into the tool.** `open_pull_request` and `edit_pull_request`
    prefix `[Minion]` themselves in a minion session; the prompt rule about `--title` goes.
15. **Regex capture stays** for PRs opened by hand and old transcripts; the tool's result sets
    `prUrl`/`prOpened` directly.

### Out of scope

Bitbucket Data Center; GitLab or Bitbucket sign-in; Azure DevOps, Gitea and other hosts; PRs
from forks; new MCP-catalog entries for GitLab/Bitbucket.

## Changes

- **`packages/core`.** `git-provider.ts`: `GIT_PROVIDERS = ["github","gitlab","bitbucket"]`,
  `GitProvider`, `isGitProvider`, `detectGitProvider(url)`, `gitProvider(project)` (override,
  else detected), remote and PR-URL parsing per provider, token username. `agents.ts`:
  `GIT_WITH_TOKEN`/`GIT_TOKEN_HOWTO` without `gh`, rendered per provider; `PULL_REQUEST` and
  `COMMIT` without `gh`; new appended `openPrBlock`. `minion.ts`, `cross-repo.ts`, `pr-loop.ts`:
  tool calls instead of `gh`; comment/CI inputs host-neutral; `PrLoopUnavailable` `not_github`
  → `unsupported_host` (provider unknown).
- **`packages/cloud` + `supabase/migrations`.** `projects.git_provider text null` with a check on
  the three ids; `CloudProject.gitProvider?`; read/write with the rest of the project config.
- **`apps/api`.** `git-host/`: `GitHost` interface (`user`, `repos`, `pull`, `pullsByBranch`,
  `checks`, `ciLog`, `reviews`, `comments`, `trusted`, `openPull`, `editPull`, `reply`) with
  `GithubHost` (today's `GithubClient`), `GitlabHost`, `BitbucketHost`; `githubPrSource` becomes
  a provider-neutral source. Merged check, PR loop, conflict fix and cross-repo read through it.
  `http/git.controller.ts`: `POST /api/git-host/token-check` and `/api/git-host/repos`
  (`{ provider, server?, token }`) replace the `/api/github/*` pair. The four tools on the
  `kermanych` MCP server, listed for agent sessions whose project has a known provider.
  `git-credentials.ts`: username by provider.
- **`apps/ui`.** `ProjectWizard.vue`: provider switch, «Сервер», per-provider token help, repo
  list. Settings → project → «Git»: «Git-провайдер» (`Автоматично (<detected>)` or explicit).
  Merged-PR, loop, status-line and CI-tooltip texts name the project's provider instead of
  GitHub; the «checks of other GitHub Apps» note stays GitHub-only. `uk` and `en` i18n.
- **Tests.** Per-adapter specs on recorded-shape fixtures (PR states, CI, comments, trust,
  conflict, errors 401/403/404/429, pagination); core specs for detection, parsing and the
  rendered instructions; existing GitHub specs updated, not re-pinned.

## Documentation impact

`kermanych/README.md`: the project wizard (step 1, routes), «Merged PR», «PR feedback loop»,
«Status line» and the cross-repo section — «GitHub only» becomes the three providers with their
token permissions; the settings → «Git» provider choice.
