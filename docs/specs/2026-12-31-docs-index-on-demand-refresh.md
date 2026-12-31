# The documentation index refreshes where somebody searches it

- **Date:** 2026-12-31
- **Branch:** `feature/docs-index-on-demand-refresh`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.»; findings
  `f33ddc92-46cb-4df4-8add-e29dc58fcf91` (the index is written far more than it is read) and
  `b280ea84-40d0-4be3-b7d6-55d8f072057c` (only the Pull button refreshes it).

## Goal

The cloud documentation index is no longer rewritten after every Pull in projects nobody searches. A
project that is searched stays fresh, because the search itself starts a refresh. Owner's decision of
2026-12-31: refresh on demand first, a search for session agents later, as a task of its own.

The finding counts 41 searches since September against 36,699 file writes, and `project_doc_chunks` at
323 MB of a 376 MB database. These are the finding's numbers; they were not queried again here.

## Context

- `ProjectsController.pull` ran `DocIndexService.reindex` after every successful Pull.
- `searchProjectDocs` (`packages/cloud`) has two callers: `docsDigest` of the management chat and
  `SlackService.answer`, which searches every indexed project of the workspace per question.
- The index is one per project for the whole team, and is written from one machine's main checkout:
  whatever that checkout lacks is deleted from the cloud.
- `getDocIndexState` read one page, and PostgREST cuts a page at 1000 rows without an error
  (finding `344f50b8-af1a-4588-a4fa-6ed74f092400`).

## Decisions

Decided in the task:

1. **Searches are counted in the cloud,** per project: a count and the time of the last one.
   `searchProjectDocs` records a search that answered, through a database function a member may call. A
   failed record does not fail the search. Both callers are counted alike, and `docs-rag` is not redeployed.
2. **A Pull refreshes** when the project was searched within 30 days, or when this machine holds the
   Slack tokens of the project's workspace and the project has an index. Otherwise it leaves the index alone.
3. **When the count cannot be read, a Pull refreshes** as before.
4. **A question in «Проєктна документація»** on a machine with the project bound starts an incremental
   refresh in the background, at most once in 10 minutes per project. The answer does not wait for it.
5. **Automatic refreshes run only from the default branch,** when the project has one.
6. Existing indexes stay, nothing is backfilled.
7. The two periods are constants in `packages/core`.

Made here:

8. **A question does not refresh an existing index from a checkout that lacks commits of its base** (as of
   the last fetch). This narrows decision 4, for the reason of decision 5: before, only a Pull wrote the
   index, so the checkout was fresh. A question can come from a machine that has not pulled for a week; its
   run would write a week-old state over a teammate's and delete the documents added since. A Pull is not
   held back by this, and neither is the first index of a project.
9. **The difference from such a checkout, or from another branch, is not called a lag.** The index may be
   the newer of the two. The assistant is told nothing about it, and the page says «differs».
10. **The assistant promises an update only while one is running.** Between a finished run and the end of
    the 10 minutes the index can be behind again; the block then says that the newest changes are not in it.
11. **`getDocIndexState` reads all pages.** Otherwise a project with more than 1000 files would always be
    «behind», and every question would start a run.
12. **The page asks the api for the whole index block,** instead of reading the state from the cloud
    itself: the lag needs the checkout. A failed read now shows an error; it used to show «not indexed yet».
13. **A `docs_index_changed` event** marks the start and the end of a background run, so the block beside
    the chat does not keep an old lag.

## Changes

- `supabase/migrations/20261231105500_project_doc_search_usage.sql`: table `project_doc_search_usage`
  (members read, nobody writes), function `record_project_doc_search(uuid)`. Only adds. Its number is below
  `20261231110000`, which stops `supabase db push` until its own release is out.
- `packages/core`: `doc-index.ts` (the constants, `DocPullRule`, `DocIndexHold`, `DocSearchRefresh`,
  `DocIndexStatus`); `ManagementDocs` has the status `indexing` and `behind`; event `docs_index_changed`.
- `packages/cloud`: `searchProjectDocs` records the search without waiting for it; `getDocSearchUsage`;
  paging in `getDocIndexState`.
- `apps/api`: `DocIndexService.afterPull`, `refreshForSearch`, `status`; routes
  `POST /projects/:id/docs/refresh` and `GET /projects/:id/docs/index`; the documentation block and its
  protocol in the management prompt.
- `apps/ui`: `docsDigest`; `useDocIndexStatus` and `docIndexLines` for the index block of
  «Проєктна документація»; both locales.

The 10 minutes are counted in the api's memory, per machine: a restart of Kermanych starts them anew, and
two machines can each start a run.

## Verification

- `packages/cloud` against a local Supabase with every migration applied: 379 tests pass. New: a member
  records and the count grows; an outsider and an anonymous caller neither record nor read; nobody writes
  the table directly; 2300 rows are read whole.
- `apps/api`: `doc-index.spec.ts` covers each row of decisions 2, 3, 5 and 8, the one run in 10 minutes, two
  questions at once, and a branch switched while the run waits its turn. Also passing: `docs-symlink`,
  `docs-raw-route`, `management-prompt`, `management-controller`, the Slack specs.
- `apps/ui`: `management-docs-digest.spec.ts` (no index, behind, current, held back, not bound) and
  `doc-index-status.spec.ts` (the lines of the block, late replies); the whole ui suite passes.
- Typecheck of `core`, `cloud`, `api` and `ui`: clean.
- Live: this branch's api and ui over a local Supabase, a git checkout with an `origin`, a throwaway user.
  `docs-rag` served the searches; its `index` action was a stand-in that writes the rows without embeddings,
  because there is no Voyage key here.
  - A Pull in a project never searched sent nothing. A refresh request built the first index and answered
    in 66 ms, before the run ended. After a recorded search a Pull wrote the one new file and deleted the
    removed one.
  - A checkout one commit behind, and one on `feature/x`, sent nothing on a refresh request.
  - The page went «behind, files: 1» → «being refreshed…» → «matches the checkout» after the Pull
    button, without a reload, and explained the other branch.
  - The comparison of 1802 files took 0.32 s.

Not verified: the wording of the assistant's answer, since no model turn was run (the prompt text is
covered by tests); a real Slack question; embedding through Voyage; the hosted database, where the migration
is not applied.

## After the merge

The maintainer applies the migration (`supabase db push`). Until then Pulls behave as before on the default
branch, and the page says that the number of searches is unknown. A push that finds a later migration
already applied refuses this one without `--include-all`.

What this closes of finding `b280ea84`:

| Criterion | State |
| --- | --- |
| After a terminal `git pull` the index refreshes without the operator | Partly: on the next question in the chat, not by itself. A question in Slack does not start it |
| «Документація» says that the index is behind the checkout | Done, with the number of files, when the page is opened, after a Pull and after a refresh |
| Files deleted from the checkout leave the search after such a refresh | Done |
| A checkout without documentation changes sends no index requests | Done |

Finding `344f50b8` (more than 1000 files) is fixed by decision 11.

## Documentation impact

`kermanych/README.md`, «Documentation index»: when the index refreshes by itself, the count of searches
and its migration, and the three lines that named the next Pull.
