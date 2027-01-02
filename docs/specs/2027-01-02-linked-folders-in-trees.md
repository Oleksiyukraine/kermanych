# A symlink to a folder inside the tree is a folder

- **Date:** 2027-01-02
- **Branch:** `feature/contain-symlinks-to-reader-root`
- **Origin:** delegated by the session «Зроби загальний аналіз на наявність технічних проблем, пробл».
  Follows [the containment of documentation reads](./2026-12-31-docs-symlink-escape.md).

## Goal

The task asked that a symlink never leads the file readers out of their folder, so that a file such as
`.env` does not reach the cloud index or the documentation viewer.

## Context

The task describes `dev` at `cda84686` (2026-12-30). Pull requests #501 and #508 were merged after it and
already do this for the documentation index, the documentation viewer and a session's documents.
Two differences with the task were left:

- `listTree`, `readFileContent` and `readFileBytes`, which read «Файли», follow links out of the tree.
  That is decision 1 of the document above, and its tests state it. The task asked for the opposite.
- `listTree` gave a link to a folder as a `file`, so such a folder could not be opened anywhere, and the
  index did not go into it.

## Decisions

1. **«Файли» still opens links out of the tree** (the operator's choice, 2027-01-02). The content is shown
   to the operator on their own machine, and links such as a borrowed `node_modules` stay visible.
   Rejected: one boundary for all readers, as the task was written.
2. **A published folder that is a link out of the repository still lists as empty,** not as
   `invalid doc folder`: the same choice, decision 2 of the document above.
3. **A link to a folder inside the tree is listed as a `dir`.** A link to a folder outside is still a
   `file` in «Файли», and is not listed in the documentation.
4. **The index takes a linked folder under the link's own path,** as it does a linked file.
   It does not follow a link to a folder it is already in (`docs/loop -> .`), nor a link met inside a
   linked folder. Without the second rule, folders that link to each other multiply the files with every
   link. Nothing is lost: what such a link leads to is in the published folder and is indexed there.
   Links in `node_modules` are not followed either: pnpm links a package once per package that depends
   on it, and each link would index its README again.
5. **The diff of a file opened through a linked folder is that of the real file.** Git has nothing under
   the link's path, so «Файли» showed an unchanged file as added whole. `fileDiff` asks git about the
   path as given first: a folder the session replaced with a link has its deleted files there. A file
   behind a link out of the worktree has no diff.

## Changes

- `kermanych/apps/api/src/worktree/worktree.service.ts`: `listTree` resolves the links of a level;
  `fileDiff` resolves the linked folders of a path (decision 5).
- `kermanych/apps/api/src/docs/doc-index.service.ts`: `walk` knows where a folder really is (decision 4).
- `kermanych/apps/api/test/file-tree.spec.ts`, `docs-symlink.spec.ts`, `file-diff.spec.ts`: nine tests.

A project with such links gets their files in the index on its next refresh.

## Verification

- `vitest run --maxWorkers=4` over `worktree-docs`, `file-tree`, `doc-index`, `supervisor-docs`,
  `docs-raw-route`, `delegation`, `docs-symlink`, `session-doc-symlink`, `cross-repo`, `file-diff`:
  130 tests pass.
- `pnpm --filter @kermanych/api typecheck`: clean.

Not verified: the trees on screen (they need a signed-in user; both load a level only when it is opened),
and Windows.

## Documentation impact

`kermanych/README.md`, «Documentation index»: what happens to a link to a folder.
