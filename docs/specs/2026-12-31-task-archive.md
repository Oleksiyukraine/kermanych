# A deleted card goes to the archive

- **Date:** 2026-12-31
- **Branch:** `feature/archive-deleted-board-cards`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.».

## Goal

Deleting a card must not lose it with its QA checklist and reports. It goes to an archive any member
can restore it from. Only the card's author or the workspace owner deletes it for good.

## Context (before the change)

- `tasks_delete_member` lets any member of the project delete a card; `tasks_guard()` refuses only an
  active one (`queued`, `thinking`, `tool`, `waiting_input`).
- The QA checklist and the reports are columns of `tasks`, so they went with the row.
- **Images were never deleted.** The card holds paths into the private bucket `task-images`. The only
  code that removed objects was the clean-up of a failed upload or a failed insert. A deleted card left
  its images in the bucket with nothing naming them.
- **What `task_id` in the tracker mirrors is for.** `jira_issues`, `linear_issues` and `plane_issues`
  hold the card a ticket was launched as. The tracker's view on «Дошка» reads the agent's status chip
  through it, and the ticket dialog tells by it whether the ticket has a session on this machine. It is
  `on delete set null`.
- **The routines are gone.** The task names `workspace_routine_runs.task_id`; the table was dropped by
  `20261019090000_drop_routines.sql`, so there is nothing to restore.
- Kermanych deletes cards itself in three places: a scheduled run, the worktree setup card and the
  findings triage card, each when its launch fails right after the card was filed.

## Decisions

Decided in the task: a separate table with a snapshot of the row, not an `archived_at` flag; any member
restores; the author or the workspace owner deletes for good; no automatic clean-up; an active card has
to be stopped first.

1. **The snapshot is `to_jsonb` of the whole row**, so a column added to `tasks` later is archived
   without touching the trigger.
2. **The trigger runs BEFORE the delete.** By the time an AFTER trigger runs, the mirrors' links are
   already null. A delete `tasks_guard` refuses rolls the snapshot back with it.
3. **A restore inserts only the columns the snapshot has.** One added since takes its default, one
   dropped since is ignored. A migration that makes an existing column `not null`, narrows a check or
   removes an enum value has to update `task_archive.snapshot` as it updates `tasks`.
4. **Four values are not the snapshot's**: auto-run is off; an assignee who left the workspace is
   cleared; an author whose account is gone is cleared (the live card gets the same from its foreign
   key, and the insert would fail otherwise); `updated_at` is now, so a board that still holds the old
   row sees that it changed.
5. **The tracker link comes back** when the ticket has no other card. The archive remembers the mirror
   rows by their own key (integration and issue id), since a ticket's key may repeat between boards.
6. **Restoring is one database function**, `restore_archived_task`, which takes the archive's row first:
   of two people pressing at once, one gets the card and the other is told it is no longer there.
7. **Images go after the archive's row does.** Only the row's policy knows who may delete, so removing
   the images first could strip a card that then stays. If Storage fails after that, the images stay as
   garbage and the console says so. Deleting a project still leaves the images of its cards, live and
   archived, in the bucket, as before.
8. **A card Kermanych takes back after a failed launch is not archived** (`discardTask`): nobody worked
   on it, and a scheduled task without a network would file one per retry.
9. **«Архів» is not remembered as the board's default view**, unlike the other tabs: it is an errand.
10. **The scope is the sidebar's**: a project, a workspace, or every project of the user with nothing
    picked. 100 rows a page.
11. **The migration is numbered before `20261231110000`.** That file stops `supabase db push` until its
    release is out (README, the password vault), so a later number would wait with it.

### What a restore does not bring back

- The ticket's link, when another card has taken the ticket, or when the tracker was disconnected and
  connected again (the mirror's rows are new). The restored card keeps its `jira_key` / `linear_key` /
  `plane_key`, and «Дошка» → «Задачі» leaves such cards out, so it is seen on no board.
- The state of a delegated task or a finding. Kermanych notes a deleted card within about two minutes
  and opens the findings again; that lives in the local registry, which this change does not touch.
- Another person's board that was offline at the restore shows a card older than its newest one only
  after it is opened anew: the reconcile asks for newer cards only. This is how the board treated old
  cards before.

## Changes

- `supabase/migrations/20261231105000_task_archive.sql`: table `task_archive`, its policies, the trigger
  `tasks_archive`, the function `restore_archived_task(uuid)`. Only adds.
- `packages/cloud/src/task-archive.ts`: `listArchivedTasks`, `restoreTask`, `deleteArchivedTask`,
  `discardTask`.
- `apps/api`: the scheduler and the supervisor use `discardTask` where they took back a card.
- `apps/ui/src/stores/board.ts`: `restoreTask` puts the card on the board and into its count at once and
  takes it out of `deletedCards`. A card that comes back over Realtime leaves `deletedCards` too.
- `apps/ui`: the tab «Архів» (`components/tasks/TaskArchive.vue`, `composables/useTaskArchive.ts`), the
  delete confirmation in both languages.

## Verification

- `packages/cloud`, whole suite on a local Supabase with every migration applied to a clean database: 374
  tests passed, 12 of them the new `task-archive-rls.spec.ts`. They cover every case the task lists, and
  the images, the three trackers, an author whose account is gone, paging and `discardTask`.
- `apps/ui`: `task-archive.spec.ts` (store and tab logic) with the other board-store and i18n tests, 68
  passed. `apps/api`: the three files whose cards are taken back, 70 passed.
- Typecheck of `cloud`, `ui` and `api`.
- In the browser, the app against the same local Supabase, signed in as a member who is not the owner:
  the list, «Видалити назавжди» missing on another author's card, a restore showing on the board at once
  with its QA checklist, a restore by another person arriving over Realtime, deleting for good with the
  confirmation, deleting from the task form with the new text, the scope of one project and the empty
  archive.
- **Not verified:** the repository's own live preview, which has no cloud (its archive is always empty);
  the hosted project, where the migration is not applied; a tracker's chip after a restore in the browser
  (the link itself is covered by the database tests); the English texts on screen.

## Documentation impact

- `kermanych/README.md`: the new section «Deleted tasks («Архів»)», the table of who may do what, and the
  migration in «Applying a migration to the team's project».
