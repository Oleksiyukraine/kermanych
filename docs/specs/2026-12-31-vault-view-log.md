# Storage vault: a log of who opened a secret, and no access after leaving

- **Date:** 2026-12-31
- **Branch:** `feature/storage-secret-view-audit-log`

## Goal

In «Менеджмент → Storage» the workspace owner and managers see who opened a secret and when, and a
person removed from the workspace loses access to its secrets at once. Before this the screen showed
only who had been given access, and an approved grant outlived the membership.

The owner decided on 31.12: **secrets are not encrypted**; the vault gets a view log instead.

## Context

- `getPasswordSecret` (`kermanych/packages/cloud/src/passwords.ts`) selected `secret` and `fields`
  straight from `workspace_password_secrets`. Create, edit and both file writes selected them back.
- `stores/passwords.ts` cached every revealed secret for the life of the page, so opening a password
  a second time never reached the database. A log written by the read would have missed those openings.
- The same cache was the only source of the file's path on delete: a password deleted without having
  been opened first left its object in the `password-files` bucket.
- `can_read_password_secret` accepted any approved row of `workspace_password_access`; removing a
  member deletes only the `workspace_members` row.
- `supabase db push` applies every pending file. Two files alone do not make two steps.

## Decisions

- **One function reads and logs.** `open_password_secret(p_password_id)` checks
  `can_read_password_secret`, inserts into `workspace_password_views` and returns the contents, in
  one transaction. A refusal returns null and logs nothing, like the vault's other refused reads.
- **It returns `jsonb`, not a row.** PostgREST casts returned columns on request. With a
  row-returning version, `?select=secret::int` answered `invalid input syntax for type integer:
  "<the secret>"` and rolled the log entry back. A scalar has no columns to cast.
- **The client keeps no copy of a secret.** The store's cache is gone; the page holds the contents
  while its dialog is open. Every opening is a request, so every opening is logged. The editor
  prefills through the same function and is logged as well.
- **Writes return nothing.** The caller has no use for the contents after saving, and returning them
  would need the closed columns or a logged read nobody asked for.
- **Direct `select` of `secret` and `fields` is closed by column grants.** The other columns stay
  selectable under the same RLS: writes filter on `password_id`, delete reads `file_path`.
- **The file's entry depends on the client.** `open_password_file` logs and returns the path, and
  the client then signs it. Storage does the signing, and a `SELECT` fires no trigger. Rejected:
  letting the bucket's read policy pass only shortly after a log entry. Storage needs the same policy
  to delete a file, so managers would have to be exempt, and one entry would cover any number of links.
- **The log goes with its password** (`on delete cascade`): an entry about a password that no longer
  exists names nothing. It outlives the viewer's membership with their name, and their account
  without it (`on delete set null`, shown as «видалений акаунт»).
- **`can_manage_workspace_passwords` decides who sees the log.** The table has no client grants at
  all; `list_password_views` returns the latest 50, or nothing to anyone else.
- **Leaving removes the ledger rows of every status**, by a trigger on `workspace_members`. The
  migration also deletes the rows of people removed earlier: with the membership check alone they
  would read again on being invited back.
- **The second migration checks the order itself.** It raises while secrets are stored and
  `min_app_version` is not above 1.8.0, the last release that reads the columns directly. Without
  that, the first `db push` would apply both files and break every installed app. A database with no
  stored secret passes, so `supabase db reset` works. The minimum is raised by hand, not in the same
  file as the README's general rule asks: the release's number is not known yet.
- **No fallback** to a direct read in the client when the function is missing.

## Changes

- **DB** (`kermanych/supabase/migrations`):
  - `20261231100000_workspace_password_views.sql`: table `workspace_password_views`; functions
    `open_password_secret`, `open_password_file`, `list_password_views`; membership in
    `can_read_password_secret`; trigger `workspace_members_drop_password_access`; clean-up of old rows.
  - `20261231110000_workspace_password_secret_columns.sql`: the order check, then column grants in
    place of the table-wide `select`.
- **Cloud** (`packages/cloud`): `getPasswordSecret` → `openPasswordSecret`; `signedPasswordFileUrl(path)`
  → `openPasswordFile(passwordId)`; new `listPasswordViews` and `PasswordView`.
  `createWorkspacePassword` returns the title row; `patchPasswordSecret`, `setPasswordFile` and
  `clearPasswordFile` return nothing; `deleteWorkspacePassword` finds the file's path itself, so the
  object is always removed.
- **UI**: store without the secret cache, with `views(passwordId)`; the view dialog shows «Хто
  відкривав» to the owner and managers (skeleton while loading, inline error); the delete
  confirmation names the log. Texts in uk and en.
- **Tests**: `packages/cloud/test/passwords-rls.spec.ts`.

## Rollout

First migration → client release → raise `min_app_version` → second migration. The commands are in
the README, «Who opened a password in Storage». Pushing another migration in between needs the second
file moved aside for that push.

## Verification

On a separate local Supabase stack (own `project_id` and ports) with every migration applied:

- **Rollout**, on a database with a stored secret, a grant of a member and a grant of a former member:
  - the first `supabase db push` applied the first file and stopped at the second;
  - in that state an old client's `select` and `update … returning` of `secret, fields` worked, and
    the former member's grant was gone;
  - a later migration went through with the second file moved aside;
  - with `min_app_version = 1.8.0` the second file was refused, with `1.10.0` it was applied, and the
    same `select` and `update … returning` then failed with `permission denied`.
- **Going around the function**, over HTTP: casts, JSON-path casts, filters, ordering, `Prefer:
  tx=rollback`, `max-affected`, an out-of-range `Range`, CSV and `GET`. Every answer that contained
  the secret was logged. The row-returning variant, tried for comparison, leaked it unlogged.
- `pnpm --filter @kermanych/cloud test` with the `SUPABASE_TEST_*` variables: 22 files, 356 tests
  passed. The 10 in `passwords-rls.spec.ts` run with both migrations applied.
- `pnpm --filter @kermanych/ui typecheck`: no errors.
- **UI**, the dev server against that stack, both migrations applied: the owner sees the log with her
  own opening on top; a delayed answer shows the skeleton; a failed one shows the error; a download
  adds a «файл» entry; editing and creating a password work; a developer with a grant sees the
  contents and no log; a developer removed while the page was open gets «У вас немає доступу до
  цього секрету».

Not verified: the hosted project (its owner applies the migrations) and the packaged desktop app.

## Documentation impact

`kermanych/README.md`: new subsection «Who opened a password in Storage» (protection model, the log,
what removal does, the rollout order).
