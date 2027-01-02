# Documentation reads: a symlink does not lead out of the published folder

- **Date:** 2026-12-31
- **Branch:** `feature/block-docs-symlink-escape`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `c8cf6b10-4d0d-4de1-8603-214ce42602f0`.

## Goal

A file outside a published documentation folder must not reach the cloud index or the documentation
viewer through a symlink. A commit with `docs/setup.md -> ../.env` sent the local `.env` of whoever
pulled it to `docs-rag` and to `project_doc_chunks`, which every member of the project reads.

## Context

- `WorktreeService.listTree`, `readFileContent` and `readFileBytes` checked only the text of a path
  (`..`, absolute). A symlink was listed as a `file`, and `stat` and `readFile` followed it.
- `DocIndexService.walk` read every file with a documentation name through them, and
  `SupervisorService.docsTree`, `docsFile` and `docsRaw` served the viewer through them.
- The same three functions read «Файли» of a session and of a project.
- `DocIndexService.run` already deletes from the cloud every indexed file the walk no longer returns.

## Decisions

1. **The documentation has its own readers;** the shared three keep following links. A session's tree may
   hold links out of it (`node_modules`), and its content is shown to the operator on their own machine
   (decided in the task). A session's document is the exception, since its text goes into a card or an
   executor's branch: [its own check](./2026-12-31-session-doc-symlink-escape.md).
2. **The real path decides.** The real path of the folder must lie in the real path of the repository,
   and the real path of the file in that of the folder. Otherwise the listing leaves the file out, the
   content route answers 400 and the bytes route 404. A folder that is a link out lists as empty.
   A link that stays inside its folder is read, under its own path; a link to a folder too, since
   [2027-01-02](./2027-01-02-linked-folders-in-trees.md).
3. **The indexer also checks the name of the file it really reads.** Decision 2 alone leaves a way
   round: with `docs -> service` committed, the published folder is `service`, and
   `service/x.md -> .env` stays inside it. The indexer skips a link whose target is not a
   documentation file, so a link never adds a file the folder would not give the index on its own.
   The viewer does not have this check: it serves such a link, as the task asks.
4. **A link that leads nowhere is not listed either.** It could not be opened before.

## Changes

- `apps/api/src/worktree/worktree.service.ts`: `listDocs`, `readDoc`, `readDocBytes`, `realDocPath`
  over a `DocsRoot` (the repository and the folder). The text check of the shared three moved to one
  function, with the same result.
- `apps/api/src/supervisor/supervisor.service.ts`: `docsRoot` replaces `docsDir` and `resolveDocsDir`.
- `apps/api/src/docs/doc-index.service.ts`: reads through the new readers; decision 3.
- `apps/api/test/docs-symlink.spec.ts`: new; `apps/api/test/doc-index.spec.ts`: its stubs renamed.

No change to the cloud: a file indexed through a link goes with the next run.

## Verification

- `docs-symlink.spec.ts` uses a git repository with committed links, the real services and the
  routes over HTTP; only the two cloud calls are mocked. On the old code 6 of its 10 tests failed; the
  other 4 state what must not change. All 10 pass now.
- `vitest run --maxWorkers=4` over it and `doc-index`, `supervisor-docs`, `docs-raw-route`,
  `worktree-docs`, `file-tree`, `worktree`, `delegation`, `supervisor.docs-gate`: 92 tests pass.
- `pnpm --filter @kermanych/api typecheck`: clean.

Not verified: the deletion against a real cloud project (the test checks the request that is sent), and
Windows. The check and the read are two steps, so a file replaced by a link between them would still be
followed.

## Documentation impact

`kermanych/README.md`, «Documentation index»: which files are indexed and what happens to a symlink.
