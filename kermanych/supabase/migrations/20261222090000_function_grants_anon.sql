-- Functions the anonymous role has no business calling.
--
-- Supabase's default privileges grant EXECUTE on every new public function to PUBLIC, anon and
-- authenticated, so anyone with the publishable key could call the SECURITY DEFINER RLS helpers
-- through /rest/v1/rpc with any uuid and learn who belongs to which workspace or project and who
-- may read which password (Supabase linter 0028, anon_security_definer_function_executable).
--
-- RLS helpers: every policy that calls them is `to authenticated` (no policy of anon's uses one),
-- and anon holds no privilege on the tables they guard, so only anon and PUBLIC lose them;
-- authenticated keeps its own grant, which the policies need. Trigger functions: a trigger fires
-- without checking EXECUTE, and no client calls one, so nobody keeps it.
--
-- The three functions without a fixed search_path (linter 0011) get the one the rest use; their
-- bodies qualify every name already.

-- ── RLS helpers ──────────────────────────────────────────────────────────────
revoke all on function public.is_workspace_member(uuid, uuid)             from public, anon;
revoke all on function public.is_workspace_owner(uuid, uuid)              from public, anon;
revoke all on function public.is_project_member(uuid, uuid)               from public, anon;
revoke all on function public.ai_can_read(uuid, uuid, uuid)               from public, anon;
revoke all on function public.ai_can_write(uuid, uuid, uuid)              from public, anon;
revoke all on function public.can_access_workspace_risks(uuid, uuid)      from public, anon;
revoke all on function public.can_manage_password(uuid, uuid)             from public, anon;
revoke all on function public.can_manage_workspace_passwords(uuid, uuid)  from public, anon;
revoke all on function public.can_read_password_secret(uuid, uuid)        from public, anon;
revoke all on function public.can_share_password(uuid, uuid)              from public, anon;

grant execute on function public.is_workspace_member(uuid, uuid)            to authenticated;
grant execute on function public.is_workspace_owner(uuid, uuid)             to authenticated;
grant execute on function public.is_project_member(uuid, uuid)              to authenticated;
grant execute on function public.ai_can_read(uuid, uuid, uuid)              to authenticated;
grant execute on function public.ai_can_write(uuid, uuid, uuid)             to authenticated;
grant execute on function public.can_access_workspace_risks(uuid, uuid)     to authenticated;
grant execute on function public.can_manage_password(uuid, uuid)            to authenticated;
grant execute on function public.can_manage_workspace_passwords(uuid, uuid) to authenticated;
grant execute on function public.can_read_password_secret(uuid, uuid)       to authenticated;
grant execute on function public.can_share_password(uuid, uuid)            to authenticated;

-- ── Trigger functions ────────────────────────────────────────────────────────
revoke all on function public.handle_new_user()                      from public, anon, authenticated;
revoke all on function public.handle_new_workspace()                 from public, anon, authenticated;
revoke all on function public.ai_team_touch()                        from public, anon, authenticated;
revoke all on function public.project_skills_touch()                 from public, anon, authenticated;
revoke all on function public.skill_improvements_prune()             from public, anon, authenticated;
revoke all on function public.workspace_doc_links_touch()            from public, anon, authenticated;
revoke all on function public.workspace_jira_integrations_limit()    from public, anon, authenticated;
revoke all on function public.workspace_jira_integrations_touch()    from public, anon, authenticated;
revoke all on function public.workspace_linear_integrations_touch()  from public, anon, authenticated;
revoke all on function public.workspace_password_secrets_touch()     from public, anon, authenticated;
revoke all on function public.workspace_passwords_touch()            from public, anon, authenticated;
revoke all on function public.workspace_plane_integrations_limit()   from public, anon, authenticated;
revoke all on function public.workspace_plane_integrations_touch()   from public, anon, authenticated;
revoke all on function public.workspace_release_notes_slack_touch()  from public, anon, authenticated;
revoke all on function public.workspace_release_notes_touch()        from public, anon, authenticated;
revoke all on function public.workspace_risks_log()                  from public, anon, authenticated;
revoke all on function public.workspace_risks_touch()                from public, anon, authenticated;
revoke all on function public.workspace_slack_integrations_touch()   from public, anon, authenticated;
revoke all on function public.projects_unlink_deleted()              from public, anon, authenticated;
revoke all on function public.tasks_guard()                          from public, anon, authenticated;

-- ── Fixed search_path ────────────────────────────────────────────────────────
revoke all on function public.set_project_links(uuid, uuid[]) from public, anon;
grant execute on function public.set_project_links(uuid, uuid[]) to authenticated;

alter function public.projects_unlink_deleted()       set search_path = public;
alter function public.set_project_links(uuid, uuid[]) set search_path = public;
alter function public.tasks_guard()                   set search_path = public;
