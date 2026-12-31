-- Workspace password vault: a secret is read only through open_password_secret.
--
-- Step 2 of 2 (docs/specs/2026-12-31-vault-view-log.md; step 1 is
-- 20261231100000_workspace_password_views.sql). BREAKS every client up to and including 1.8.0:
-- they select `secret` and `fields` directly, also when they create or edit a password.
--
-- Order: push step 1 -> release the client that reads through the functions -> raise
-- app_release_policy.min_app_version to that release -> push this file. The minimum is raised
-- by hand and not here, because the release's number is not known when this file is written.
--
-- `supabase db push` applies every pending file, so without the check below it would apply this
-- one together with step 1. The check refuses while clients that need the direct read are still
-- served; the push stops here with step 1 already applied. A database with no stored secret (a
-- fresh `supabase db reset`) has no such client.
do $$
begin
  if exists (select 1 from public.workspace_password_secrets)
     and not exists (
       select 1 from public.app_release_policy
        where string_to_array(min_app_version, '.')::int[] > array[1, 8, 0]) then
    raise exception 'min_app_version still allows clients that read vault secrets directly'
      using hint = 'Release the client that uses open_password_secret, set app_release_policy.min_app_version to it, then push again. See README, «Who opened a password in Storage».';
  end if;
end;
$$;

-- A column-level REVOKE does nothing against a table-level grant, so the table grant goes and
-- the columns that are not contents come back. `password_id` is what a write filters on and
-- returns; `file_path` is what a delete needs to remove the object. RLS still decides the rows.
revoke select on table public.workspace_password_secrets from authenticated;
grant select (password_id, requires_two_factor, two_factor_owner, file_path, file_name, updated_by, updated_at)
  on table public.workspace_password_secrets to authenticated;

comment on table public.workspace_password_secrets is
  'The contents of a vault password. Not encrypted: protected by who may read (can_read_password_secret) and by the view log. `secret` and `fields` have no SELECT grant for clients; they are read only through open_password_secret, which records the opening.';
