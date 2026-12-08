-- Kermanych team cloud — the git provider a project's repository lives on.
--
-- docs/specs/2026-12-07-git-providers.md, decision 2.
--
--   projects.git_provider  NEW. 'github', 'gitlab' or 'bitbucket', set in settings → project →
--                          «Git» when the remote's host says nothing (`git.company.com`), or by
--                          the project wizard when the chosen provider differs from the remote.
--                          NULL means «detected from git_remote_url», which is what every existing
--                          project already gets — no backfill. Unlike projects.platform it HAS a
--                          check: the provider picks the API every PR feature calls, and a value
--                          this build does not know could only be read as «not set», silently
--                          overriding nothing while looking set; the three ids are the whole
--                          scope of the spec (Bitbucket Data Center and other hosts are out).
--
-- The grants in 20260821090200 are table-level and the projects policies predicate on rows
-- rather than on a column list, so the new column is covered by the existing RLS the moment it
-- exists: any workspace member edits it, like the rest of the project config. The client selects
-- this column on every project read: apply the migration before shipping a client that knows it.
alter table public.projects
  add column if not exists git_provider text null
    check (git_provider in ('github', 'gitlab', 'bitbucket'));
