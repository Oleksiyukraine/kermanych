# A user edits only the settings in their own profile

- **Date:** 2027-01-02
- **Branch:** `feature/restrict-profiles-column-updates`
- **Origin:** delegated by the session «Зроби загальний аналіз на наявність технічних проблем, пробл»;
  finding `0167a891-b0d0-433c-9a96-1f8fd9b4a9ec`.

## Goal

A user must not pass for a colleague by rewriting `github_username`, `display_name` or `avatar_url` in
their own `profiles` row.

## Context

- `20260821090200_team_cloud_rls.sql` grants UPDATE on the whole table to `authenticated`, and the
  policy `profiles_update_own` fixes only the row (`id = auth.uid()`). No later migration narrows it.
- Every signed-in user reads every profile: the member list, access requests and the view log of the
  vault, the archive of deleted cards, the game's leaderboard.
- `handle_new_user()` fills the three columns once, when the account is created.
- The client updates three columns, each through `packages/cloud/src/account.ts`: `agent_runtime`,
  `agent_language`, `skill_improvement_level`.

## Decisions

1. **Column grants, not a trigger.** `test_scenarios` and `test_runs` already work this way. The
   policy stays as it is.
2. **A new column is not editable by default.** A migration that adds a settings column also grants
   UPDATE on it.
3. **Existing rows are not corrected.** Changing data in the shared database is the operator's decision;
   the pull request has read-only queries that list the rows that differ.
4. **No new minimum app version.** No client ever updated another column.

## Changes

- `supabase/migrations/20270102100000_profiles_column_update.sql`: revokes the table's UPDATE and grants
  it on the three settings columns.
- `packages/cloud/test/rls.spec.ts`: the four other columns are refused with `42501` and keep their
  values; each setting is saved through its own helper; a colleague's row does not change.

## Verification

On a separate local Supabase stack (own project id and ports) with every migration applied:

- Before the migration the four refusal tests fail: the update passes. After it `rls.spec.ts` passes,
  88 tests.
- The whole `packages/cloud` suite: 385 tests pass with the stack; without it 251 pass and 134 are
  skipped.
- `information_schema.column_privileges` lists exactly the three settings columns for `authenticated`.
- Both queries for the operator ran on that stack. They list an edited name and an emptied avatar. A user can also
  rewrite `auth.users.raw_user_meta_data` with `auth.updateUser()`; the query over it then misses the
  row, and the one over `auth.identities` still lists it.

Not verified: the hosted project. The migration is not applied there, and the queries did not run there.

On a stack with email sign-up enabled, as in the local `config.toml`, a person chooses all three values
at sign-up, because `handle_new_user()` copies what the client sends. The hosted project has email
sign-up off (`GET /auth/v1/settings`, 2027-01-02); turning it on would reopen this hole.

## Documentation impact

`kermanych/README.md`, «Applying a migration to the team's project»: the new migration and the rule for
new columns. `kermanych/docs/superpowers/specs/2026-08-21-team-cloud-design.md`: the `profiles` row of the
RLS table.
