# Kermanych's PostHog key leaks into client previews; a large document drops out of the docs index

- **Date:** 2026-12-24
- **Branch:** `feature/stop-posthog-key-leak-to-previews`
- **Origin:** two findings of the scheduled «Аналіз проєкту» run of 2026-12-24, on one card.

## Goal

1. A project's preview or agent started from `pnpm dev:app` must not get the variables of
   Kermanych's own `apps/ui/.env`. With `VITE_POSTHOG_KEY` among them, fs-admin sent its users'
   email, name and role to Kermanych's PostHog project.
2. Indexing a large document must fit the 8 s statement timeout, never take the document out of
   search, not stop the other files, and tell the operator what was not indexed.

## Context

**The key.** Quasar's CLI reads `apps/ui/.env*` through `dotenv-expand`, which by default also
writes every parsed variable into `process.env` of the CLI. `quasar dev -m electron` spawns Electron
with that environment, the api runs inside Electron, and `shell-step.ts`, `rpc-session.ts` and the
terminal hand their children the whole `process.env`.

**The index.** The `docs-rag` Edge Function deleted a file's chunks and then inserted all the new
ones in one statement, which also updates the HNSW index. For BE's `schemas/shipping-core.md` that
insert passed `statement_timeout = 8s` of `authenticated`: the state row still says 133 chunks, the
table has 0. `DocIndexService` stopped at the first failed request, two runs of one project could
overlap, and a failure after a pull was only logged.

## Decisions

1. **Stop the leak where it starts: expand the `.env` files against a copy of `process.env`.** One
   line in the existing patch of `@quasar/app-vite`, the way Vite's own `loadEnv` does it. Every
   variable of every `.env` file is covered, also after `.env` is edited while the app runs.
   *Rejected:* deleting the names in the Electron main process (the finding's suggestion): main
   would have to parse the same files again or keep a list of names; filtering in `shell-step.ts`
   and `rpc-session.ts`: several places, and the next one to spawn a child would leak again.
2. **A variable the shell itself exported is still inherited.** It is the operator's environment, not
   Kermanych's `.env`.
3. **Write a file in statements of 20 rows, over the old rows.** Upsert by
   `(project_id, folder, path, chunk_ix)`, then delete the leftover tail. After a failure in the
   middle the file has some new and some old chunks, but it never leaves the search.
   *Rejected:* one transaction in a SQL function: a migration, and the 8 s limit would cover the
   whole file again.
4. **The state row gets an empty hash before the first write** and the real one after the last. An
   interrupted file therefore never looks indexed, and the next index retries it.
5. **The function answers 200 with `failed: [{ folder, path, error }]`** instead of an error for the
   whole request. The field is optional for the client, so the new app works with the function
   deployed today, which fails whole requests: then all files of that request count as failed.
   An app of 1.8.0 or older ignores `failed` and shows only the number of indexed files.
6. **Runs of one project queue inside the api; a later call does not join the running one**, which may
   have read the checkout before the pull. Two machines can still index one project at once. They
   write rows in the same order and in short statements. A lock across machines needs a migration
   and is out of this card's scope.
7. **After a pull the failure is a toast** (the `docs_index_failed` event): the pull has already
   answered by then. The manual «Переіндексувати» names the files under its button.

## Changes

- `kermanych/patches/@quasar__app-vite@2.3.0.patch` (and its hash in `pnpm-lock.yaml`): decision 1.
- `kermanych/supabase/functions/docs-rag/write-file.ts` (new), `index.ts`: decisions 3–5.
- `packages/core`: `DocIndexFailure`, the `docs_index_failed` server event; `packages/cloud`:
  `DocIndexResult.failed`.
- `apps/api`: `DocIndexService.reindex` queues per project, goes on after a failed request and
  returns `failed`; `POST /projects/:id/pull` publishes the event.
- `apps/ui`: the toast, and the message on «Проєктна документація». That message is now set after the
  index state is re-read: the re-read cleared it, so «Переіндексовано файлів…» was never seen.

## Verification

- `quasar dev -m electron` with a stand-in Electron binary that dumps its environment and a test key
  in `apps/ui/.env`. Without the patch the binary gets `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`;
  with it, neither. The renderer has both in both cases.
- `apps/ui/test/quasar-env.spec.ts` (new): failed on the package without the change («expected
  'phc_ours' to be undefined»), passes with it.
- A throwaway local Supabase stack with a stand-in for Voyage and a trigger that slows each chunk row
  down by 60 ms, `statement_timeout=8s`, a signed-in member:

  | Request | Function before | Function after |
  | --- | --- | --- |
  | new version of a 215-chunk file | 400 «canceling statement due to statement timeout» after 8.1 s; 0 chunks left, state says 215 | 200 after 29.2 s; 215 new chunks, state says 215 |
  | a file that fails at its 46th row, then a good one | 400; the good one not written | 200; the good one written, the bad one in `failed` |
  | a shorter version, then a deletion | works | works, no leftover chunks |

- `packages/cloud/test/docs-rag-write.spec.ts` (new) and `apps/api/test/doc-index.spec.ts` (failed
  requests, the queue): pass. `tsc --noEmit` in `apps/api` and `vue-tsc --noEmit` in `apps/ui`: clean.
- Live preview: a Pull whose index could not start showed the red toast with the reason beside «Pull:
  Already up to date.»; the text for five failed files was shown through the same toast call.
- Not verified: a real `pnpm dev:app` with an fs-admin preview; the hosted project, where the
  function is not deployed yet; the message under «Переіндексувати» on screen, because the preview has
  no cloud workspace and does not open that page.

## After the merge

These need the maintainer's access, and three acceptance criteria wait for them:

1. On every machine that runs `pnpm dev:app`: `pnpm install` (the patch changed), then restart the
   app from a terminal that does not have `VITE_POSTHOG_KEY` itself.
2. `supabase functions deploy docs-rag --project-ref uqqdudlfizfwqfegfrlh`, then «Переіндексувати» in
   BE, and compare `chunk_count` of `schemas/shipping-core.md` with its rows.
3. In PostHog project 834080 delete the persons that have no event with `app_version`, with their
   events. Then check on the following days that no event has `properties.app_version IS NULL`.

## Documentation impact

`kermanych/README.md`: «Product analytics (PostHog)» says where the `.env` values stay; the new
«Documentation index» describes how files are written, what a failure looks like and how the function
is deployed.
