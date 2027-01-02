# A session's document: a symlink does not carry another file into a card or a branch

- **Date:** 2026-12-31
- **Branch:** `feature/block-session-doc-symlink-escape`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `68ad01ce-6dff-4a28-87c4-11179de09cff`. Follows
  [the same fix for documentation reads](./2026-12-31-docs-symlink-escape.md).

## Goal

A session's document that is really a symlink to a file outside the repository, or to a file that is
not a document (`docs/specs/x.md -> ../../.env`), must not reach a card's description or the branch of
a delegated task's executor.

## Context

- `SupervisorService.sessionDoc` read the document from the worktree with `readFileContent`, which
  checks only the text of the path and follows a symlink. `.env` is a carry file by default, so a
  worktree normally has a copy.
- Its text leaves the machine in two ways: «Задача →» and the task form's «Документ» put it into a
  card (`useDocChips.ts`); `delegate_task` stores it in the proposal, and `handDocuments` commits it to
  the executor's branch.
- `DelegationService.documents` answered every failed read with «there is no document …».
- Both ways only ask for Markdown and other prose names (`canTaskFromDoc`, `MARKDOWN_RE`,
  `isMarkupPath`), so the name of the link says nothing about the file.

## Decisions

1. **`sessionDoc` judges the file it really reads,** with `realDocPath` of the documentation readers and
   the session's repository as the root. A real path outside the repository is refused, and so is a real
   file that is not a document by `isDocPath`. A link to another document of the repository is read,
   under its own path.
2. **For a link, `isDocPath` is asked about the file's name alone.** With the whole path it accepts
   every file under a `docs/` folder, so `docs/x.md -> .env` next to a `docs/.env` (a documentation site
   keeps one) would pass. An ordinary file is still judged by its whole path: a name such as
   `docs/issue#12.md` is a document only because of its folder.
3. **The refusal has a code,** `session_doc_refused` with the path. The form shows it in the operator's
   language, and `delegate_task` tells it from a missing file: the proposal is not created and the answer
   names the document and the reason.
4. **The read from git stays as it was.** Once the worktree is retired, `git show <branch>:<path>` gives
   the link's own text (`../../.env`), not the content of its target, and finds nothing through a linked
   folder. The same holds for `baseDoc`, which reads through the same `showFile`.
5. **«Файли» and `readFileContent` are unchanged:** they show the content to the operator on their own
   machine.

## Changes

- `apps/api/src/supervisor/supervisor.service.ts`: `refuseNonDoc`, called by `sessionDoc` before the read.
- `apps/api/src/worktree/worktree.service.ts`: `realDocPath` throws `DocOutsideError`, same message.
- `apps/api/src/delegation/delegation.service.ts`: `documents` names the reason.
- `packages/core/src/i18n-codes.ts` and both UI catalogues: `session_doc_refused`.
- `apps/api/test/session-doc-symlink.spec.ts`: new; `apps/api/test/delegation.spec.ts`: one test.

The form needed no change: a chip that was not read carries its error and no text, and «Створити» stays
off until it is removed; «Задача →» opens the form with the error and without the document.

## Verification

- `session-doc-symlink.spec.ts` uses a real repository with a worktree and the real services: links out
  of the repository, to `.env` inside it, to `docs/.env`, through a linked folder and through another
  link; a link to a document; ordinary and missing documents; «Файли»; the read from git. With the
  check taken out, its three refusal tests and the new one of `delegation.spec.ts` fail.
- `vitest run --maxWorkers=4` over it and `delegation`, `cross-repo`, `docs-symlink`, `doc-index`,
  `supervisor-docs`, `worktree-docs`: 78 tests pass.
- UI: `i18n-coded`, `i18n-completeness`, `i18n-compile` (27 tests) and core's `i18n-codes` (5) pass. A
  throwaway test ran `useDocChips` and `useDocTaskRequest` against the route's 400: the error is the
  Ukrainian sentence, the description and the card's `source` do not have the document.
- Typecheck of `api` and `ui`: clean.

Not verified: the form on screen (it needs a signed-in user) and Windows. The check and the read are two
steps, so a file replaced by a link between them would still be followed. A proposal made before this
change keeps the text it was created with. A design's `screens/*.png`, which «Задача →» attaches to the
card, were read by another route that followed links: closed by
[its own task](./2027-01-02-design-screens-symlink-escape.md).

## Documentation impact

`kermanych/README.md`: «Mid-task: request and handoff without finishing» and «Delegated tasks»
(what happens to a symlink). `docs/specs/2026-12-31-docs-symlink-escape.md`: a pointer here.
