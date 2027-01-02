# Leaving a workspace, and a limit on invitations

- **Date:** 2027-01-02
- **Branch:** `feature/workspace-self-leave-invite-rate-limit`
- **Source:** delegated by the session «Зроби загальний аналіз на наявність технічних проблем, пробл».

## Goal

1. A member can leave a workspace they were added to.
2. Invitations are limited per hour, so they cannot be used to find out quickly which addresses have a
   Kermanych account.

## Context (before the change)

- `invite_workspace_member` seats the holder of an address at once, without asking them. Only the owner
  could delete a membership row (`workspace_members_delete_owner`), so the person had no way out.
- The same function raised for an address without an account and seated one with it, with no limit on
  attempts. «Only the owner invites» stops nobody: any signed-in user can create a workspace.

## Decisions

1. **20 attempts per user per hour,** hits and misses together, across all their workspaces. A blank
   address and a call by someone who is not the owner are refused before the count. One kind of hit escapes
   the count: see «Known limit» in decision 2.
2. **An address without an account is no longer an exception.** An exception rolls the transaction back
   together with the attempt's row, and the misses are the attempts worth counting. The function returns
   `NULL`; the client turns it into «no Kermanych account for …».
   - PostgREST hands a `NULL` of a composite type over as an object whose every field is null, not as
     `null` (seen on PostgREST 14.15). `inviteMember` therefore checks `user_id`.
   - An already installed version takes that object for a membership and re-reads the row with
     `user_id=eq.null`. The database answers `invalid input syntax for type uuid: "null"`, and the app
     shows that text: still an error and no false success, but not a clear one until the app is updated.
     Returning a real `null` would need another return type, which the task rules out.
   - **Known limit: a hit can be made free.** PostgREST applies the client's `select` to the function's
     result in the same statement. A direct call with `?select=role::int` therefore fails on a hit, after the
     function has run (`invalid input syntax for type integer: "developer"`), and the rollback takes both the
     attempt's row and the membership. The error itself says that the account exists. A miss cannot escape
     this way: `NULL` casts without an error and the attempt is counted. So the limit holds back guessing at
     unknown addresses, but not confirming a list where most addresses do have accounts. Closing it means a
     result that is the same for a hit and a miss under any cast, which is another contract than the `NULL`
     the task asks for.
3. **One inviter's attempts run one at a time** (`pg_advisory_xact_lock`, as `nail_game_scores` does).
   Calls sent together would otherwise all count the ledger before any of them had committed.
4. **The owner cannot leave:** the invariant of `workspace_members_delete_owner` holds.
5. **After leaving, everything is as after a removal by the owner:** cards assigned to the person stay
   assigned; `workspace_members_drop_password_access` takes their grants in «Сховище».

Out of scope: invitations that wait for consent, a notice to the invited person, reassigning cards.

## Changes

- `supabase/migrations/20270102100000_workspace_leave_invite_limit.sql`: the policy
  `workspace_members_delete_self`; the table `workspace_invite_attempts` (who and when, never whom; no
  policy and no client grant); `invite_workspace_member` with the limit. The function also deletes the
  caller's ledger rows older than a day.
- `packages/cloud/src/workspaces.ts`: `inviteMember` as in decision 2; `leaveWorkspace(client, workspaceId)`
  deletes the caller's row and reads it back, because a refused `DELETE` matches zero rows without an error.
- `apps/ui/src/stores/projects.ts`: `leaveWorkspace` calls it and then `load()`, which already drops a
  workspace the person is no longer in: its projects, the selection, the cached tree, and the local rows
  without sessions. If that read fails, the message says that the exit landed and the list did not refresh.
- `WorkspaceSettings.vue`, «Небезпечна зона»: «Вийти з воркспейсу» for anyone but the owner, with a
  confirmation. `memberErrorText` has texts for the limit and for a refused exit, in both languages.

## Verification

Against a local Supabase stack of this branch's migrations, with its own project id and ports:

- `packages/cloud`, the whole suite with the three `SUPABASE_TEST_*` variables set: 388 tests pass, none
  skipped. The limit test sends 22 attempts at once after two others: 18 pass, 4 are refused.
- In `psql`: with the 20 rows moved 61 minutes back the next attempt passes, and rows 25 hours old are gone
  after it.
- The known limit of decision 2, over HTTP: 26 hits with `?select=role::int` all answered 400 and left no
  attempt and no membership; a miss with the same `select` answered 200 and was counted.
- `apps/ui`: typecheck clean; the 11 test files around the store, the settings and the texts, 164 tests, pass.
- The app itself, `quasar dev` and the local api on that stack, signed in with two test accounts:
  - A member with a project of the workspace selected left it. The settings closed, the message appeared,
    the workspace and its projects left the sidebar, and the board returned to «Виберіть воркспейс». The
    console got no new kind of error: only the 403 for `skill_improvements` that a fresh local stack gives
    before the exit too. The card assigned to them stayed assigned.
  - The owner has no exit button, and `leaveWorkspace` is refused with its text. Inviting the person again
    worked; further attempts showed «Немає акаунта…» up to the 20th, then «Забагато запрошень…».

Not verified: an installed older version of the app against the new function (decision 2 describes the two
requests it makes, each sent by hand), and GitHub sign-in, which the local accounts bypass.

## Documentation impact

`kermanych/README.md` → «Workspaces, projects and tasks»: the limit, the exit, and a row in the table of who
may do what.
