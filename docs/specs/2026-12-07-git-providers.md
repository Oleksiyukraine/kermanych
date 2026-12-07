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
    (<https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/>). Measured in the
    adapter tests («one poll costs»): a Bitbucket poll is 4 requests per PR (3 when the PR has no
    comments) ≈ 120 an hour per PR every 2 minutes, so about 8 open PRs on one token reach the
    limit; a GitLab poll is 5 plus one membership check per distinct human commenter. Same
    2-minute interval for every provider; a 429 shows the existing `rate_limited` state. Only
    GitHub keeps conditional requests (`GitHostEtagCache`). A Bitbucket PR also costs two
    `git fetch`es per poll for the local conflict check (`git merge-tree` itself runs once per new
    pair of commits).
14. **The minion prefix moves into the tool.** `open_pull_request` and `edit_pull_request`
    prefix `[Minion]` themselves in a minion session; the prompt rule about `--title` goes.
15. **Regex capture stays** for PRs opened by hand and old transcripts; the tool's result sets
    `prUrl`/`prOpened` directly.
16. **The machine's `gh` login stays a fallback for GitHub tools.** Today a project without
    `GIT_TOKEN` opens PRs with the machine's `gh` login. To keep that working, the PR tools of a
    GitHub project without `GIT_TOKEN` use `gh auth token`; GitLab and Bitbucket need the token.
    The merged-PR check and the loop keep their current token rules (anonymous / `no_token`).

### Out of scope

Bitbucket Data Center; GitLab or Bitbucket sign-in; Azure DevOps, Gitea and other hosts; PRs
from forks; new MCP-catalog entries for GitLab/Bitbucket.

## Changes

- **`packages/core`.** `git-provider.ts`: `GIT_PROVIDERS`, `GitProvider`, `isGitProvider`,
  `providerOfHost`, `detectGitProvider(url)`, `gitProviderOf(override, remote)`, `parseRemote`,
  `parsePullUrl`, `repoWebUrl`, `pullWebUrl`, `tokenUsername(provider)`. `agents.ts`:
  `gitWithToken(provider?)` (an inline credential helper, no `gh`) and `GIT_TOKEN_HOWTO`;
  `PULL_REQUEST` and `COMMIT` name no provider and no tool (holes unchanged, saved overrides stay
  valid); appended blocks `openPrBlock(provider?)` (push, then `open_pull_request` only) and
  `gitPushBlock(provider?)` («Закоміти»); `baseSyncBlock(base, provider?)`; tool names
  `PR_TOOL_OPEN/EDIT/REPLY/CI_LOG`. `pr-loop.ts`: `prFeedbackPrompt` names the provider, lists each
  failed check's id for `read_ci_log`, answers through `reply_to_review_comment`;
  `PrLoopCheck.id`, `PrLoopState.provider`, `review.trustUnknown`; `not_github` →
  `unsupported_host`. `minion.ts`: the title rule leaves the prompt (`minionPrTitle()` for the
  tool). `cross-repo.ts`: open/link through the tools with `repository`; a task whose repositories
  sit on different providers gets each one's push form. The built-in `kermanych-pull-request`
  skill opens the PR with the tool. `GithubRepo` → `GitRepo`.
- **`packages/cloud` + `supabase/migrations/20261207090000_project_git_provider.sql`.**
  `projects.git_provider text null` checked against the three ids; `CloudProject.gitProvider?`
  read and written with the rest of the project config (`""` clears). No backfill.
- **`apps/api`.** `git-host/`: `GitHost` (`user`, `repos`, `pull`, `pullsByBranch`, `checks`,
  `reviews`, `comments`, `openPull`, `editPull`, `reply`, `ciLog`) with `GithubHost` (the former
  `github/github-client.ts`, deleted), `GitlabHost`, `BitbucketHost`, `createGitHost`;
  `pr-tools.ts`: the four session tools, the `gh auth token` fallback (decision 16).
  `SupervisorService.prSource` replaces `githubPrSource`; the merged-PR check, the loop and
  «Виправити» read through it; `prMergeable` + `WorktreeService.mergeTreeConflict` for Bitbucket
  (cached per pair of commits); `recordPullRequest` shares the transcript capture's write path.
  The local registry mirrors `git_provider`; `PATCH /api/projects/:id` takes `gitProvider`.
  `http/git.controller.ts`: `POST /api/git-host/token-check` and `/api/git-host/repos`
  (`{ provider, server?, token }`) replace `/api/github/*`; `remote-head` and `clone` take
  `provider`. `credentialEnv(token, url?, provider?)`; `pushBranch`/`fetchBranch` take the
  provider («Синергія», conflict fix).
- **`apps/ui`.** `ProjectWizard.vue`: provider switch, «Сервер», per-provider token link and
  rights, the provider's repository tab; «За адресою» / «Вже є на цій машині» set the switch; the
  project gets `gitProvider` only when the remote says otherwise. Settings → project → «Git»:
  «Git-провайдер» (`Автоматично (<detected>)` or explicit), saved on change. Merged-PR, loop,
  status-line and CI-tooltip texts name the provider; the «other GitHub Apps» note is
  GitHub-only; a Bitbucket token without workspace access says why every comment waits.
  «ШІ-команда → Агенти» previews the push / PR-tool step after the base sync. `uk` and `en`.

## Verification

Run after the last change:

- `pnpm --filter @kermanych/core build`, `pnpm --filter @kermanych/cloud build`; `tsc --noEmit`
  in `apps/api` and `vue-tsc --noEmit` in `apps/ui`: clean.
- `packages/core`: `git-provider`, `agents`, `pr-loop`, `cross-repo`, `skills` specs — 96 passed.
  `packages/cloud`: `projects.spec` — 24 passed.
- `apps/api`: `git-host-github`, `git-host-gitlab`, `git-host-bitbucket`, `git-setup`,
  `pr-loop`, `supervisor.pr-merged`, `pr-conflict-fix`, `browser-mcp`, `supervisor.pr`, `minion`,
  `cross-repo`, `base-sync`, `finish`, `registry`, `supervisor.docs-gate` — 325 passed; `schedules`,
  `seed`, `sessions.from-task`, `supervisor.native`, `supervisor.synergy`, `tester`,
  `worktree-setup`, `native-session`, `triggers`, `management-prompt` — 231 passed.
- `apps/ui`: `status-line`, `settings`, `git-pull`, `i18n-*` — 102 passed.
- Live preview (no cloud account): the wizard's provider switch, GitLab «Сервер», Bitbucket
  rights and link; «Перевірити» with a fake GitLab token reached `/api/git-host/token-check` and
  showed GitLab's refusal; a `bitbucket.org` URL in «За адресою» moved the switch.

Not verified (decision 9): nothing ran against gitlab.com or bitbucket.org — the adapters are
tested on fixtures shaped from the providers' documentation only. Unconfirmed in particular:
Bitbucket's `GET /pipelines/{n}` taking the build number (`read_ci_log` on Bitbucket), GitLab's
job-status link shape for check ids, and the token scopes listed in decision 11. The settings
override's save and reload and a full wizard run with a real GitLab or Bitbucket account need a
signed-in cloud account. The `gh auth token` fallback with a real `gh` login is not unit-tested.

## Documentation impact

`kermanych/README.md`: the project wizard (provider switch, token permissions per provider,
routes) and «The git provider belongs to the project»; the session MCP tools list; «Git
providers» after «Size warning»; «Merged PR», «PR feedback loop», «Status line» and the
multi-repo «Pull requests» / «Done only when all are merged» — «GitHub only» becomes the three
providers.
