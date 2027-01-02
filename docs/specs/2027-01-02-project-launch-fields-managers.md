# A project's launch fields belong to the workspace's owner and managers

- **Date:** 2027-01-02
- **Branch:** `feature/restrict-project-launch-fields-managers`
- **Source:** delegated by the session «Зроби загальний аналіз на наявність технічних проблем, пробл»;
  finding `1d85fbaa`.
- **Supersedes in part:** `kermanych/docs/superpowers/specs/2026-08-27-workspaces-design.md` (who edits a
  project's config and who moves it).

## Goal

A workspace member without a management role must not decide what runs on a colleague's machine.

## Context (before the change)

- The policy `projects_update_member` lets any member update any column of a project, and no trigger
  guarded the table.
- Before a launch `cacheCloudConfig` copies the cloud row into the machine's own registry, the worktree
  forks from `task.branch || project.defaultBranch`, and the `setup` of that branch's
  `.kermanych/worktree.json` runs at once. So a developer who can push any branch and name it
  `default_branch` ran a command on every teammate's machine, also in an auto-run nobody watches.
- `conventions` goes into the agent's turns; `git_remote_url` is what a colleague clones.
- The project settings sent every field on each save, and the wizard set a new project's base branch
  with a second request, an update.

## Decisions

Decided by the operator in the task:

1. `default_branch`, `conventions` and `git_remote_url` change only by the workspace's owner or a member
   with the role `manager`, as «Сховище» and the risk register already work.
2. Changing `workspace_id` takes the same role in the **destination**. Otherwise rule 1 is walked
   around: take the project out, edit it, bring it back.
3. Any member may still take a project out of a workspace.
4. Creating a project stays open to every member, with any values.
5. A statement with no user (`auth.uid() is null`) passes.

Made here:

6. **A trigger, since RLS sees rows and not columns.** It compares with `is distinct from`, so an update
   that repeats the stored values passes for everyone. The role that counts for the three fields is the
   one in the workspace the project is in before the update.
7. **The settings send a launch field only when it was edited**, for every role. A developer's fields
   are locked, so theirs are never sent. *Rejected:* choosing by role: a manager demoted while the form
   is open would see «Збережено» over an edit that was dropped. Now they get the refusal, the roster is
   read again, and the locked fields return to their saved values.
8. **Until the roster answers, the fields are locked with no reason shown;** a failed read leaves them
   locked. The wizard waits for the role before its third step, since the stages depend on it.
9. **The wizard says when the remote will not be saved.** «Ця збережеться в ньому для всієї команди» is
   untrue for a developer, so they read who can save it instead.

### What stays open

- **Forced membership walks around rule 2.** `invite_workspace_member` seats a person without their
  consent. A developer can take a project to their own workspace, edit the branch there and invite the
  team: the same project, by the same id, is then readable to them with the edited fields. Reproduced on
  a local Supabase up to that read; a launch on the colleague's machine was not. The evidence is in
  finding `b8346eea`, already filed as a card.
- `gitProvider`, the carry files, the documentation folders and the default model stay open to every
  member, by the task.

## Changes

- `supabase/migrations/20270102090000_project_launch_fields_managers.sql`: `is_workspace_manager(w, u)`
  and the trigger `projects_guard_managers`, which raises `project_launch_fields_managers_only` or
  `project_move_in_managers_only`, both `42501`. It runs before the policy's `WITH CHECK`, so a move into
  a workspace the caller is not in gets the second error too.
- `apps/ui/src/lib/cloud-errors.ts`: both refusals have a text. A refused move shows it in the settings
  and as a toast after a drag or «Перемістити у воркспейс…».
- `ProjectSettings.vue`: the three fields are locked for a developer, with the note «Змінює власник або
  менеджер воркспейсу.»; `launchFieldsPatch` in `lib/settings.ts` picks what a save sends.
- `ProjectWizard.vue`, `stores/projects.ts`: the base branch goes into the creation itself; connecting
  skips the stage that saves the remote unless the operator may save it.

## Rollout

- **Nobody has applied the migration to the hosted project;** the operator does it after the merge.
- It acts on every installed version, so it goes out together with the release. An older app shows a
  developer the raw error when they create a project with a base branch in the wizard (the project
  itself is created by then), or save settings where one of the three values differs from the stored one.
- It is numbered after `20261231110000_workspace_password_secret_columns.sql`, as the task asks for the
  newest number. On 2027-01-02 the hosted project had `20261231105500` applied last, so that file is
  still pending and `supabase db push` stops at it until `min_app_version` is above 1.8.0. Releasing
  this change, raising the minimum to that release and pushing applies both files and also retires the
  older apps. README, «Who opened a password in Storage», has the order and the way around it.

## Verification

- `packages/cloud`, on a local Supabase with every migration applied to a clean database:
  `rls.spec.ts` 86 passed (the rewritten move test and four new ones on the launch fields),
  `doc-rag.spec.ts` and `task-archive-rls.spec.ts`, which update or create projects, 21 passed.
- `apps/ui`: typecheck; `cloud-errors`, `settings`, `projects-ensure-list`, `account-switch-cloud`,
  `scope` and the i18n tests, 127 passed.
- In the browser, the app against the same local Supabase, signed in as a developer: the three fields are
  locked with the note; renaming a project whose stored conventions end with blank lines saves and sends
  none of the three; a move to a workspace where they are a developer is refused with the text, from the
  settings and from the sidebar menu; the wizard creates a project with its base branch, and connects one
  without a remote, which stays empty. As a manager: the conventions save, the wizard saves the remote.
  Demoted with the form open: the refusal is shown and the fields lock.
- **Not verified:** the drag itself (it calls the same function as the menu); the English texts on
  screen; rule 5, which no test covers: the service role has no grant on `projects`, so only a migration
  or the SQL editor reaches it; the repository's own live preview, which has no cloud.

## Documentation impact

- `kermanych/README.md`: the table of who may do what, a paragraph under it, connect mode of the project
  wizard, and the migration in «Applying a migration to the team's project».
- `kermanych/docs/superpowers/specs/2026-08-27-workspaces-design.md`: marked superseded in part.
