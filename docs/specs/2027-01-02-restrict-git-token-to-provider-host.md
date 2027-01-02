# A git token reaches only the host it is for

- **Date:** 2027-01-02
- **Branch:** `feature/restrict-git-token-to-provider-host`
- **Builds on:** `2026-12-22-git-account-sign-in.md` (decisions 7, 9, 15), `2026-11-18-first-run-and-project-wizard.md`
  (decision 6), `2026-12-07-git-providers.md` (decision 10).

## Goal

The OAuth token of a connected Git account must reach no host but its provider's own. Delegated by
the session «Зроби загальний аналіз на наявність технічних проблем, пробл».

The case: any workspace member can set a project's remote to `https://evil.example/x.git`. A
teammate connects the project, git on their machine asks that host, gets a 401, and answers with the
token of their account. The same with any URL pasted into the project wizard, already at the step
that reads the default branch.

## Context

Before the change:

- `GitController.tokenOf` returned the account's token without looking at the URL of
  `git/remote-head` and `git/clone`.
- `credentialEnv` set a global `credential.helper`, which answered a 401 of any host, also after a
  redirect.
- `GitCredentialService.target` took the provider's own host for an origin `parseRemote` could not
  read, and `parseRemote` folds `github.com-work` into `github.com` for https too.
- `ProjectWizard.vue` sent `account: true` whenever an account was connected and no token was typed.

## Decisions

1. **One rule, `accountServesUrl(provider, url)` in `@kermanych/core`**, for the api and the UI: an
   `https://` URL whose literal host (`new URL().hostname`) is the provider's own.
   *Rejected:* `parseRemote`, which folds ssh aliases and `www.`.
2. **It also refuses a URL with a backslash or whitespace, or without `//`.** `new URL` alone is not
   enough: for `https://github.com\@evil.example/x.git` it says `github.com`, and git 2.54 connects
   to `evil.example`; `https:github.com/o/r.git` is ssh to a host `https` for git.
3. **The api refuses before it reads the token**: 400 `git_account_host_mismatch`.
4. **`credentialEnv` binds its helper to `<scheme>://<host[:port]>`, without the path.** A renamed
   repository redirects to another path of the same host and keeps working. No helper for an ssh
   URL, a local path, or no URL. This covers a project's own `GIT_TOKEN` as well.
5. **An origin that names no repository on the provider's host gets no account.** An http(s) origin
   is compared by rule 1; for ssh nothing changes, an alias is its host.
6. **The wizard sends no credentials to a URL the account does not serve**, as for a public
   repository. A refused clone without any credentials says that a token is needed; the former text
   said «this token» though none was sent.

Consequences:

- An `http://github.com/…` and an `https://www.github.com/…` origin no longer work through the
  account.
- With a `GIT_TOKEN` and an `http://` origin whose server redirects to `https://`, the helper does not
  answer for the https address: the scheme is part of the scope. The remote has to be `https://`.
- A project with a provider set and a token now gets batch-mode ssh for an ssh origin, as one
  without a provider set already did.

## Changes

- `packages/core/src/git-provider.ts`: `accountServesUrl`; `accountHostOf` takes a host, no default.
- `apps/api`: `git.controller.ts`, `git-credentials.ts`, `git-credential.service.ts` (`target`),
  `worktree.service.ts` (`remoteEnv` reads origin whenever there is a token).
- `apps/ui`: `ProjectWizard.vue`, the string `onboarding.wizard.create.tokenNeeded`.

## Verification

- `packages/core`: the whole suite, 848 passed.
- `apps/api`: `git-setup`, `git-account`, `git-token-host`: 81 passed; `session-secrets`,
  `supervisor.synergy`, `supervisor.pr` passed too. `git-token-host.spec.ts` runs real git against
  local servers that answer 401: no token for another host or after a redirect to one, the token for
  its own host and after a redirect within it. With the former `credentialEnv` its three leak tests
  fail, each with the token in `Authorization`.
- `apps/ui`: the i18n specs, 27 passed. `typecheck` of `api` and `ui` is clean.
- Live preview, a made-up GitHub account in its temporary database, connecting a project. A URL of a
  local 401 server: the clone request has no `account`, the server saw no `Authorization`, the
  wizard says a token is needed. A github.com URL: `account: true` is sent, the refusal names the
  account.
- **Not verified:** a clone with a real account token, and the wizard's «create» mode in the browser
  (it needs the cloud); its `remote-head` request uses the same value as the clone.

## Documentation impact

`kermanych/README.md`: the wizard's routes, «Git accounts» (which token a project uses, routes).
