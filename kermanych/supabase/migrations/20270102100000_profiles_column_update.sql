-- A user may update only the settings columns of their own profile
-- (docs/specs/2027-01-02-restrict-profiles-column-updates.md).
--
-- github_username, display_name and avatar_url come from the sign-in provider through
-- handle_new_user(), and every signed-in user reads them (profiles_select is `using (true)`).
-- 20260821090200_team_cloud_rls.sql granted UPDATE on the whole table and profiles_update_own
-- fixes only the row, so anyone could take a colleague's name and avatar in their own row.
--
-- A new column of this table is NOT editable by default: a migration that adds a settings column
-- must also `grant update (<column>) on table public.profiles to authenticated`, or the client's
-- save fails with 42501.
--
-- Existing rows are left as they are. The policies do not change, and no released client updates
-- any other column.

-- A column-level REVOKE does nothing against a table-level grant, so the table grant goes and the
-- settings columns come back.
revoke update on table public.profiles from authenticated;
grant update (agent_runtime, agent_language, skill_improvement_level) on table public.profiles to authenticated;
